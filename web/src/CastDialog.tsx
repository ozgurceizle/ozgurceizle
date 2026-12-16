import {useCallback, useEffect, useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Card} from '@astryxdesign/core/Card';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {List, ListItem} from '@astryxdesign/core/List';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Switch} from '@astryxdesign/core/Switch';
import {Icon} from '@astryxdesign/core/Icon';
import {Browser, Pause, Play, Screencast, Stop} from '@phosphor-icons/react';

import {errorText} from './api';
import {formatTime} from './player/playerUtils';
import {castApi, setTvPageEnabled, useCastStatus, useTvPage} from './cast';
import type {CastDevice, CastRequest, CastTarget, TvClient} from './cast';

/**
 * The TV page's address and on/off switch: shown in the send dialog and in
 * the settings. A TV opens this address in its browser once (saved as a web
 * service / bookmark) and from then on shows up in "Televizyona gönder".
 */
export function TvPageSetup() {
  const tv = useTvPage();
  return (
    <VStack gap={3}>
      <Switch
        label="TV sayfası"
        description="Chromecast'i olmayan akıllı televizyonlar (Samsung, LG…) için: televizyonun tarayıcısında açılan oynatıcı."
        value={tv.enabled}
        onChange={on => void setTvPageEnabled(on)}
      />
      {tv.enabled && tv.url && (
        <Card padding={4}>
          <VStack gap={2}>
            <Text type="supporting" color="secondary">
              Televizyonun tarayıcısında bu adresi aç ve web servisi ya da yer imi olarak kaydet:
            </Text>
            <Heading level={3} wordBreak="break-all">
              {tv.url}
            </Heading>
            <Text type="supporting" color="secondary">
              Sayfa açık kaldıkça televizyon aşağıdaki listede görünür. Adres, bu bilgisayarın ağ adresi değişirse
              değişebilir. Televizyon sayfayı açamazsa bilgisayardaki güvenlik duvarı (Windows ya da antivirüsün, ör. Kaspersky) bu ağdan gelen bağlantıyı engelliyor olabilir; ağı “yerel/özel ağ” yap ya da Özgürce İzle’ye izin ver.
            </Text>
          </VStack>
        </Card>
      )}
      {tv.enabled && tv.error && (
        <Banner status="error" title="TV sayfası açılamadı" description={tv.error} collapsible={false} />
      )}
    </VStack>
  );
}

/** Picks a Chromecast or a TV with the TV page open, and starts playback there. */
export function CastDialog({
  request,
  onStarted,
  onClose,
}: {
  request: CastRequest;
  onStarted?: (target: CastTarget) => void;
  onClose: () => void;
}) {
  const tv = useTvPage();
  const [devices, setDevices] = useState<CastDevice[] | null>(null);
  const [tvClients, setTvClients] = useState<TvClient[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Yeniden aramada eski taramanın geç gelen sonucu yenisinin yerine geçmesin;
  // pencere kapandıktan sonra gelen yanıtlar da durumu değiştirmesin.
  const scanRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const scan = useCallback(() => {
    const id = ++scanRef.current;
    setDevices(null);
    setError(null);
    castApi
      .discover()
      .then(list => mountedRef.current && id === scanRef.current && setDevices(list))
      .catch(() => mountedRef.current && id === scanRef.current && setDevices([]));
  }, []);
  useEffect(() => scan(), [scan]);

  // TVs with the page open come and go; check every couple of seconds.
  useEffect(() => {
    if (!tv.enabled) {
      setTvClients([]);
      return undefined;
    }
    let alive = true;
    // Liste değişmediyse durum güncellenmez: iki saniyede bir boşuna yeniden çizim olmasın.
    const sameClients = (a: TvClient[], b: TvClient[]) =>
      a.length === b.length && a.every((c, i) => c.id === b[i].id && c.name === b[i].name);
    const load = () =>
      void castApi
        .tvClients()
        .then(list => alive && setTvClients(prev => (sameClients(prev, list) ? prev : list)))
        .catch(() => {});
    load();
    const t = window.setInterval(load, 2000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [tv.enabled]);

  const start = async (target: CastTarget, id: string) => {
    // Bir cihaza gönderilirken ikinci bir tıklama yeni bir yayın başlatmasın.
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      await castApi.play(target, request);
      if (!mountedRef.current) return;
      onStarted?.(target);
      onClose();
    } catch (err) {
      if (mountedRef.current) setError(errorText(err));
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const nothing = devices !== null && devices.length === 0 && tvClients.length === 0;

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={540} maxHeight="88dvh">
      <Layout
        header={
          <DialogHeader title="Televizyona gönder" subtitle={request.title} onOpenChange={open => !open && onClose()} />
        }
        content={
          <LayoutContent>
            <VStack gap={5}>
              {(tvClients.length > 0 || (devices && devices.length > 0)) && (
                <List hasDividers>
                  {tvClients.map(c => (
                    <ListItem
                      key={`tv-${c.id}`}
                      label={c.name}
                      description="TV sayfası açık"
                      startContent={busyId === c.id ? <Spinner size="md" /> : <Icon icon={Browser} />}
                      onClick={() => void start({kind: 'tv', client: c}, c.id)}
                    />
                  ))}
                  {(devices ?? []).map(d => (
                    <ListItem
                      key={`cc-${d.id}`}
                      label={d.name}
                      description={['Chromecast', d.model, d.host].filter(Boolean).join(' • ')}
                      startContent={busyId === d.id ? <Spinner size="md" /> : <Icon icon={Screencast} />}
                      onClick={() => void start({kind: 'chromecast', device: d}, d.id)}
                    />
                  ))}
                </List>
              )}
              {devices === null && (
                <HStack gap={2} vAlign="center">
                  <Spinner size="sm" />
                  <Text type="supporting" color="secondary">
                    Ağdaki Chromecast'ler aranıyor…
                  </Text>
                </HStack>
              )}
              {nothing && (
                <Text color="secondary">
                  Henüz cihaz yok. Chromecast ya da Google TV aynı Wi-Fi'da açıksa yukarıda görünür. Samsung, LG gibi
                  televizyonlar için aşağıdaki TV sayfasını aç.
                </Text>
              )}
              {error && <Banner status="error" title="Gönderilemedi" description={error} collapsible={false} />}
              <TvPageSetup />
              <Text type="supporting" color="secondary">
                Altyazı şimdilik televizyona gitmiyor. Bunların hiçbiri olmuyorsa bilgisayarda Windows + K ile ekranı
                yansıtabilirsin.
              </Text>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Chromecast'leri yeniden ara" variant="ghost" isDisabled={devices === null} onClick={scan} />
              <Button label="Kapat" variant="secondary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

const STATE_LABELS: Record<string, string> = {
  PLAYING: 'oynatılıyor',
  PAUSED: 'duraklatıldı',
  BUFFERING: 'yükleniyor',
  LOADING: 'açılıyor',
  IDLE: 'bekliyor',
  '': 'başlatılıyor',
};

/** Shown while something plays on a TV: what, where, and pause / resume / stop. */
export function CastBar() {
  const s = useCastStatus();
  if (!s.active && !s.error) return null;
  if (!s.active && s.error) {
    return <Banner status="warning" title="Televizyon yayını bitti" description={s.error} collapsible={false} />;
  }
  const time = s.duration > 0 ? ` • ${formatTime(s.position)} / ${formatTime(s.duration)}` : '';
  return (
    <Card padding={3}>
      <HStack gap={3} vAlign="center">
        <Icon icon={Screencast} color="accent" />
        <StackItem size="fill">
          <VStack gap={0}>
            <Text weight="semibold" maxLines={1}>
              {s.title}
            </Text>
            <Text type="supporting" color="secondary" maxLines={1}>
              {`${s.device}: ${STATE_LABELS[s.state] ?? s.state.toLocaleLowerCase('tr-TR')}${time}${s.error ? ` • ${s.error}` : ''}`}
            </Text>
          </VStack>
        </StackItem>
        {s.state === 'PAUSED' ? (
          <IconButton label="Devam et" icon={<Icon icon={Play} />} onClick={() => void castApi.command('play')} />
        ) : (
          <IconButton label="Duraklat" icon={<Icon icon={Pause} />} onClick={() => void castApi.command('pause')} />
        )}
        <IconButton label="Televizyonda durdur" icon={<Icon icon={Stop} />} onClick={() => void castApi.command('stop')} />
      </HStack>
    </Card>
  );
}
