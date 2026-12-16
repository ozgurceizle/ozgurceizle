import {useCallback, useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {getVersion} from '@tauri-apps/api/app';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Section} from '@astryxdesign/core/Section';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {ScrollableArea} from '@astryxdesign/core/ScrollableArea';
import {Icon} from '@astryxdesign/core/Icon';
import {ArrowClockwise, DownloadSimple} from '@phosphor-icons/react';

import {ReleaseNotesView} from './ReleaseNotesView';
import {isAndroid} from './tv';

/** Native side of the Android build (MainActivity.UpdateBridge). */
interface AndroidBridge {
  abi(): string;
  canInstall(): boolean;
  openInstallSettings(): void;
  download(url: string, name: string): number;
  progress(id: number): number;
  install(name: string): boolean;
}

interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

interface LatestRelease {
  version: string;
  notes: string;
  pageUrl: string;
  assets: ReleaseAsset[];
}

type Phase = 'available' | 'downloading' | 'ready' | 'installing' | 'permission' | 'error';

interface UpdateState {
  current: string;
  version: string;
  notes: string;
  phase: Phase;
  progress: number;
  error?: string;
}

const CHECK_DELAY_MS = 4_000;
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

function bridge(): AndroidBridge | null {
  return (window as unknown as {OzgurceizleAndroid?: AndroidBridge}).OzgurceizleAndroid ?? null;
}

function isNewer(latest: string, current: string): boolean {
  const parse = (v: string) => v.replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const a = parse(latest);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** The APK built for this device's CPU, falling back to the universal one. */
function pickApk(assets: ReleaseAsset[], abi: string): ReleaseAsset | undefined {
  const key = {'arm64-v8a': 'arm64', 'armeabi-v7a': 'arm', x86: 'x86', x86_64: 'x86_64'}[abi];
  const apks = assets.filter(a => a.name.endsWith('.apk'));
  return (
    (key && apks.find(a => a.name.includes(`-Android-${key}-`))) ||
    apks.find(a => a.name.includes('universal')) ||
    apks[0]
  );
}

function shortNotes(notes: string): string {
  return notes.replace(/\r/g, '').trim();
}

/**
 * Checks GitHub for a newer release on start (and every few hours), then
 * updates itself: desktop downloads the signed update in the background and
 * restarts into it; Android downloads the matching APK and opens the system
 * installer.
 */
export function UpdateNotice() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const desktopUpdate = useRef<import('@tauri-apps/plugin-updater').Update | null>(null);
  const apkName = useRef<string>('');
  const androidAsset = useRef<ReleaseAsset | null>(null);
  const busy = useRef(false);
  // Android indirme ilerlemesi yoklayıcısı: "Tekrar dene" ikinci bir yoklayıcı açmasın, kapanınca da sızmasın.
  const pollTimer = useRef<number | undefined>(undefined);
  // Masaüstünde indirme sürerken "Tekrar dene"ye art arda basmak aynı dosyayı iki kez indirmesin.
  const downloading = useRef(false);

  useEffect(() => () => window.clearInterval(pollTimer.current), []);

  const patch = useCallback((next: Partial<UpdateState>) => setState(s => (s ? {...s, ...next} : s)), []);

  const startAndroid = useCallback(
    (asset: ReleaseAsset) => {
      const native = bridge();
      if (!native) return;
      window.clearInterval(pollTimer.current);
      if (!native.canInstall()) {
        patch({phase: 'permission'});
        return;
      }
      const id = native.download(asset.url, asset.name);
      if (id < 0) {
        patch({phase: 'error', error: 'İndirme başlatılamadı.'});
        return;
      }
      apkName.current = asset.name;
      patch({phase: 'downloading', progress: 0});
      const timer = window.setInterval(() => {
        const p = native.progress(id);
        if (p < 0) {
          window.clearInterval(timer);
          patch({phase: 'error', error: 'Güncelleme indirilemedi. Bağlantını kontrol edip yeniden dene.'});
        } else if (p >= 100) {
          window.clearInterval(timer);
          patch({phase: 'installing', progress: 100});
          native.install(asset.name);
        } else {
          patch({progress: p});
        }
      }, 700);
      pollTimer.current = timer;
    },
    [patch],
  );

  const startDesktop = useCallback(async () => {
    const update = desktopUpdate.current;
    if (!update || downloading.current) return;
    downloading.current = true;
    patch({phase: 'downloading', progress: 0, error: undefined});
    let total = 0;
    let done = 0;
    try {
      await update.download(event => {
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        if (event.event === 'Progress') {
          done += event.data.chunkLength;
          if (total > 0) patch({progress: Math.min(99, Math.round((done / total) * 100))});
        }
      });
      patch({phase: 'ready', progress: 100});
    } catch (err) {
      patch({phase: 'error', error: `Güncelleme indirilemedi: ${String(err)}`});
    } finally {
      downloading.current = false;
    }
  }, [patch]);

  const check = useCallback(async () => {
    if (busy.current || !('__TAURI_INTERNALS__' in window)) return;
    busy.current = true;
    let found = false;
    try {
      const current = await getVersion();
      if (isAndroid) {
        const native = bridge();
        if (!native) return;
        const latest = await invoke<LatestRelease>('latest_release');
        if (!isNewer(latest.version, current)) return;
        const asset = pickApk(latest.assets, native.abi());
        if (!asset) return;
        found = true;
        androidAsset.current = asset;
        setState({current, version: latest.version, notes: shortNotes(latest.notes), phase: 'available', progress: 0});
        setIsOpen(true);
        startAndroid(asset);
      } else {
        const {check: checkUpdate} = await import('@tauri-apps/plugin-updater');
        const update = await checkUpdate();
        if (!update) return;
        found = true;
        desktopUpdate.current = update;
        setState({current, version: update.version, notes: shortNotes(update.body ?? ''), phase: 'available', progress: 0});
        setIsOpen(true);
        void startDesktop();
      }
    } catch {
      // Offline or GitHub unreachable: the next round tries again.
    } finally {
      // Once an update is underway there is nothing more to look for.
      if (!found) busy.current = false;
    }
  }, [startAndroid, startDesktop]);

  useEffect(() => {
    const first = window.setTimeout(() => void check(), CHECK_DELAY_MS);
    const again = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(again);
    };
  }, [check]);

  const restart = useCallback(async () => {
    const update = desktopUpdate.current;
    if (!update) return;
    patch({phase: 'installing'});
    try {
      await update.install();
      const {relaunch} = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      patch({phase: 'error', error: `Kurulum başarısız: ${String(err)}`});
    }
  }, [patch]);

  const retryAndroid = useCallback(() => {
    if (androidAsset.current) startAndroid(androidAsset.current);
  }, [startAndroid]);

  if (!state) return null;

  const {phase} = state;
  const status: Record<Phase, string> = {
    available: 'Yeni sürüm bulundu, indiriliyor…',
    downloading: 'Güncelleme arka planda indiriliyor; izlemeye devam edebilirsin.',
    ready: 'Güncelleme hazır. Yeniden başlatınca yeni sürüm açılır.',
    installing: isAndroid ? 'Kurulum ekranı açıldı, "Güncelle"ye bas.' : 'Güncelleme kuruluyor…',
    permission: 'Güncellemeyi kurmak için bu uygulamaya "bilinmeyen uygulamaları yükleme" izni ver.',
    error: state.error ?? 'Güncelleme başarısız oldu.',
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={setIsOpen} width="min(520px, calc(100vw - 24px))" maxHeight="calc(100dvh - 24px)">
      <DialogHeader
        title={`Yeni sürüm: v${state.version}`}
        subtitle={`Şu an kullandığın: v${state.current}`}
        onOpenChange={setIsOpen}
      />
      <Section variant="transparent" paddingInline={6} paddingBlockStart={4} paddingBlockEnd={6}>
        <VStack gap={4}>
          {/* Notlar (görsellerle) uzun olabilir: kısa ekranda düğmeler dışarıda kalmasın diye
              yalnız notlar kayar; durum yazısı ve düğmeler her zaman görünür. */}
          {state.notes && (
            <ScrollableArea label="Sürüm notları" height="min(38dvh, 360px)" overscroll="contain" paddingInlineEnd={2}>
              <ReleaseNotesView notes={state.notes} compact />
            </ScrollableArea>
          )}
          <Text>{status[phase]}</Text>
          {phase === 'error' && isAndroid && (
            <Text type="supporting" color="secondary">
              Elle de güncelleyebilirsin: yeni APK'yı indirip mevcut uygulamanın üstüne kur. Uygulamayı
              kaldırma; kaldırırsan izlediklerin ve listelerin silinir.
            </Text>
          )}
          {(phase === 'downloading' || phase === 'available') && (
            <ProgressBar label="İndirme" value={state.progress} max={100} hasValueLabel />
          )}
          <HStack gap={2} hAlign="end" wrap="wrap">
            <Button label="Sonra" variant="secondary" onClick={() => setIsOpen(false)} />
            {phase === 'ready' && (
              <Button
                label="Yeniden başlat ve güncelle"
                variant="primary"
                icon={<Icon icon={ArrowClockwise} />}
                onClick={() => void restart()}
              />
            )}
            {phase === 'permission' && (
              <>
                <Button label="İzin ver" variant="secondary" onClick={() => bridge()?.openInstallSettings()} />
                <Button label="Tekrar dene" variant="primary" icon={<Icon icon={DownloadSimple} />} onClick={retryAndroid} />
              </>
            )}
            {phase === 'error' && (
              <Button
                label="Tekrar dene"
                variant="primary"
                icon={<Icon icon={DownloadSimple} />}
                onClick={() => (isAndroid ? retryAndroid() : void startDesktop())}
              />
            )}
            {phase === 'installing' && isAndroid && (
              <Button
                label="Kurulumu yeniden aç"
                variant="primary"
                onClick={() => apkName.current && bridge()?.install(apkName.current)}
              />
            )}
          </HStack>
        </VStack>
      </Section>
    </Dialog>
  );
}
