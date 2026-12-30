import {useState} from 'react';
import type {MouseEvent} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {useToast} from '@astryxdesign/core/Toast';
import {DownloadSimple} from '@phosphor-icons/react';

import type {MediaItem, StreamVariant} from './api';
import {api, errorText, playableSources, subtitlesFor} from './api';
import type {StreamResult} from './api';
import {DownloadChoiceDialog} from './DownloadChoiceDialog';
import type {DownloadChoice} from './downloads';
import {getDownloadSettings, rememberDownloadPoster} from './downloads';
import {isDesktopTauri} from './player/miniPlayer';
import {useHoverPreview} from './HoverPreview';
import styles from './card.module.css';

/** Kart üstünden film indirme: yayın bulunur, kalite sorulur, indirme başlar. Diziler bölüm seçimi ister, burada yok. */
export function QuickDownloadButton({item, hasPreview = false}: {item: MediaItem; /** Kart üzerine gelince önizleme açıyorsa. */ hasPreview?: boolean}) {
  const showToast = useToast();
  const hover = useHoverPreview();
  const [isBusy, setIsBusy] = useState(false);
  const [found, setFound] = useState<{stream: StreamResult; variant: StreamVariant} | null>(null);
  if (item.mediaType === 'series' || !isDesktopTauri()) return null;

  const open = async () => {
    setIsBusy(true);
    try {
      const stream = await api.movieStream(item);
      const variant = playableSources(stream)[0];
      if (!stream || !variant) throw new Error('İndirilebilir kaynak bulunamadı');
      setFound({stream, variant});
    } catch (err) {
      showToast({body: `İndirme hazırlanamadı: ${errorText(err)}`, type: 'error', uniqueID: 'quick-download'});
    } finally {
      setIsBusy(false);
    }
  };

  const start = async (choice: DownloadChoice) => {
    if (!found) return;
    const {stream, variant} = found;
    setFound(null);
    try {
      const {maxMb, deleteAfterWatch} = getDownloadSettings();
      const id = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      rememberDownloadPoster(id, item.poster);
      await invoke('download_start', {
        id,
        title: item.title,
        url: variant.streamUrl,
        referer: variant.referer || undefined,
        subtitleUrl: subtitlesFor(variant, stream)[0]?.file || undefined,
        maxMb,
        deleteAfterWatch,
        choice,
      });
      showToast({body: `İndirme başlatıldı: ${item.title}`, uniqueID: 'quick-download'});
    } catch (err) {
      showToast({body: `İndirme başlatılamadı: ${errorText(err)}`, type: 'error', uniqueID: 'quick-download'});
    }
  };

  return (
    // Düğmenin üstündeyken kartın önizlemesi açılmaz; karta dönünce yeniden sayılır.
    <div
      className={styles.quickDownload}
      // Yayın aranırken ya da kalite sorulurken kart ekrandan kayıp sökülmesin (gridWindow.ts).
      data-keep={isBusy || found ? '' : undefined}
      onMouseEnter={hover ? () => hover.leave() : undefined}
      onMouseLeave={hover && hasPreview ? (event: MouseEvent<HTMLElement>) => {
        const card = (event.relatedTarget as Element | null)?.closest<HTMLElement>('[data-card]');
        if (card) hover.enter(item, card);
      } : undefined}>
      <Button
        label="İndir"
        tooltip="İndir"
        variant="secondary"
        size="sm"
        isIconOnly
        isLoading={isBusy}
        icon={<Icon icon={DownloadSimple} />}
        onClick={() => {
          hover?.leave();
          void open();
        }}
      />
      {found && (
        <DownloadChoiceDialog
          title={item.title}
          streamUrl={found.variant.streamUrl}
          referer={found.variant.referer || undefined}
          sidecarSubtitles={subtitlesFor(found.variant, found.stream)}
          onConfirm={choice => void start(choice)}
          onClose={() => setFound(null)}
        />
      )}
    </div>
  );
}
