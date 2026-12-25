import {useEffect, useMemo, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Center} from '@astryxdesign/core/Center';
import {RadioList, RadioListItem} from '@astryxdesign/core/RadioList';
import {CheckboxList, CheckboxListItem} from '@astryxdesign/core/CheckboxList';
import {Icon} from '@astryxdesign/core/Icon';
import {MetadataList, MetadataListItem} from '@astryxdesign/core/MetadataList';
import {DownloadSimple} from '@phosphor-icons/react';

import type {SubtitleTrack} from './api';
import {errorText} from './api';
import {formatBytes, getDownloadOptions} from './downloads';
import type {DownloadChoice, DownloadOptions} from './downloads';

/** Son seçilen indirme kalitesi (ör. "1080p"); bir dahaki indirmede o seçili gelir. */
const QUALITY_KEY = 'ozgurceizle.downloadQuality';

function readSavedQuality(): string {
  try {
    return window.localStorage.getItem(QUALITY_KEY) ?? '';
  } catch {
    return '';
  }
}

/**
 * İndirmeden önce: kalite, ses (dublaj / orijinal) ve altyazı seçimi.
 * Yayının kendi altyazıları (`sidecarSubtitles`) da listelenir.
 */
export function DownloadChoiceDialog({
  title,
  streamUrl,
  referer,
  durationSec,
  sidecarSubtitles,
  onConfirm,
  onClose,
}: {
  title: string;
  streamUrl: string;
  referer?: string;
  /** Biliniyorsa boyut tahmini için (sn). */
  durationSec?: number;
  sidecarSubtitles: SubtitleTrack[];
  onConfirm: (choice: DownloadChoice) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<DownloadOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [variant, setVariant] = useState('');
  const [audio, setAudio] = useState<string[]>([]);
  const [subs, setSubs] = useState<string[]>([]);
  // Oynatıcı her karede yeni bir altyazı dizisi verir; içerik değişmedikçe aynı
  // diziyi kullan ki seçenekler yeniden okunup kullanıcının seçimleri sıfırlanmasın.
  const sidecarKey = sidecarSubtitles.map(s => `${s.file}\u0000${s.label}\u0000${s.language}`).join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const sidecar = useMemo(() => sidecarSubtitles, [sidecarKey]);

  useEffect(() => {
    let cancelled = false;
    getDownloadOptions(streamUrl, referer).then(
      opts => {
        if (cancelled) return;
        setOptions(opts);
        const saved = readSavedQuality();
        const preferred = (saved && opts.variants.find(v => v.label === saved)) || opts.variants[0];
        setVariant(preferred?.url ?? '');
        // Ses: hepsi (dublaj + orijinal) seçili gelir; dosyada ses parçası olarak durur.
        setAudio(opts.audio.map(a => a.url));
        // Altyazı: Türkçe olanlar seçili gelir.
        const all = [...opts.subtitles.map(s => ({url: s.url, lang: s.language, name: s.name})), ...sidecar.map(s => ({url: s.file, lang: s.language, name: s.label}))];
        setSubs(all.filter(s => /^tr|türk/i.test(`${s.lang} ${s.name}`)).map(s => s.url));
      },
      err => !cancelled && setError(errorText(err)),
    );
    return () => {
      cancelled = true;
    };
  }, [streamUrl, referer, sidecar]);

  const subtitleChoices = useMemo(() => {
    const fromHls = options?.subtitles.map(s => ({url: s.url, name: s.name, language: s.language})) ?? [];
    const fromStream = sidecar
      .filter(s => !fromHls.some(h => h.url === s.file))
      .map(s => ({url: s.file, name: s.label || 'Altyazı', language: s.language}));
    return [...fromHls, ...fromStream];
  }, [options, sidecar]);

  const estimate = (bandwidth: number) =>
    durationSec && bandwidth > 0 ? `≈ ${formatBytes((bandwidth / 8) * durationSec)}` : undefined;

  const chosen = options?.variants.find(x => x.url === variant) ?? (options?.variants.length === 1 ? options.variants[0] : undefined);

  const confirm = () => {
    if (!options) return;
    const v = options.variants.find(x => x.url === variant);
    if (v?.label && options.variants.length > 1) {
      try {
        window.localStorage.setItem(QUALITY_KEY, v.label);
      } catch {
        // Depolama kapalıysa seçim yalnızca bu indirme için geçerli olur.
      }
    }
    onConfirm({
      variantUrl: options.kind === 'hls' ? variant || undefined : undefined,
      quality: v?.label,
      audio: options.audio.filter(a => audio.includes(a.url)).map(a => ({url: a.url, name: a.name, language: a.language})),
      subtitles: subtitleChoices.filter(s => subs.includes(s.url)),
    });
  };

  return (
    <Dialog isOpen width={520} maxHeight="88dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="İndirme seçenekleri" subtitle={title} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent>
            {error ? (
              <Banner status="error" title="Seçenekler alınamadı" description={error} collapsible={false} />
            ) : !options ? (
              <Center padding={8}>
                <Spinner size="lg" label="Kalite ve ses seçenekleri okunuyor…" />
              </Center>
            ) : (
              <VStack gap={5}>
                <MetadataList label={{width: 120}}>
                  <MetadataListItem label="Kalite">
                    <Text>{chosen?.label || (options.kind === 'hls' ? 'Kaynağın tek kalitesi' : 'Orijinal dosya')}</Text>
                  </MetadataListItem>
                  {chosen && estimate(chosen.bandwidth) && (
                    <MetadataListItem label="Tahmini boyut">
                      <Text hasTabularNumbers>{estimate(chosen.bandwidth)}</Text>
                    </MetadataListItem>
                  )}
                  <MetadataListItem label="Ses">
                    <Text>{options.audio.length > 1 ? `${audio.length} / ${options.audio.length} parça seçili` : options.audio[0]?.name || 'Varsayılan'}</Text>
                  </MetadataListItem>
                  <MetadataListItem label="Altyazı">
                    <Text color={subtitleChoices.length ? undefined : 'secondary'}>
                      {subtitleChoices.length ? `${subs.length} / ${subtitleChoices.length} seçili` : 'Bu kaynakta yok'}
                    </Text>
                  </MetadataListItem>
                  <MetadataListItem label="Kayıt biçimi">
                    <Text>{options.kind === 'hls' ? 'MP4 (tek dosya)' : 'Olduğu gibi'}</Text>
                  </MetadataListItem>
                </MetadataList>
                {options.kind === 'hls' && options.variants.length > 1 && (
                  <RadioList label="Kalite seç" value={variant} onChange={setVariant}>
                    {options.variants.map(v => (
                      <RadioListItem key={v.url} value={v.url} label={v.label} description={estimate(v.bandwidth)} />
                    ))}
                  </RadioList>
                )}
                {options.audio.length > 1 && (
                  <CheckboxList
                    label="Ses parçaları"
                    description="Seçilenler tek dosyada ayrı ses parçaları olur; oynatırken değiştirilebilir."
                    value={audio}
                    onChange={setAudio}>
                    {options.audio.map(a => (
                      <CheckboxListItem key={a.url} value={a.url} label={a.name} description={a.isDefault ? 'Varsayılan' : undefined} />
                    ))}
                  </CheckboxList>
                )}
                {subtitleChoices.length > 0 && (
                  <CheckboxList label="Altyazılar" description="Video ile birlikte .vtt olarak kaydedilir." value={subs} onChange={setSubs}>
                    {subtitleChoices.map(s => (
                      <CheckboxListItem key={s.url} value={s.url} label={s.name} description={s.language || undefined} />
                    ))}
                  </CheckboxList>
                )}
                <Text type="supporting" color="secondary">
                  {options.kind === 'hls'
                    ? 'Parçalar indirilip yeniden kodlanmadan tek dosyada birleştirilir; kalite kaybı olmaz.'
                    : 'Bağlantı koparsa indirme kaldığı yerden devam eder.'}
                  {' '}İlerlemeyi menü çubuğundan ve İndirilenler'den izleyebilirsin.
                </Text>
              </VStack>
            )}
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end" wrap="wrap">
              <Button label="Vazgeç" variant="ghost" onClick={onClose} />
              <Button
                label="İndir"
                variant="primary"
                icon={<Icon icon={DownloadSimple} />}
                isDisabled={!options}
                onClick={confirm}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
