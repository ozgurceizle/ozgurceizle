import {useMemo, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Section} from '@astryxdesign/core/Section';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Button} from '@astryxdesign/core/Button';
import {List, ListItem} from '@astryxdesign/core/List';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Lightning, PlayCircle, Screencast} from '@phosphor-icons/react';

import {looksLikeHls, playableSources} from './api';
import type {MediaItem, StreamResult, StreamVariant} from './api';
import {AddToListButton} from './ListMenu';
import {MetaInfo} from './MetaInfo';
import {CastDialog} from './CastDialog';

interface SourcePickerProps {
  title: string;
  /** `null` while the sources are being resolved. */
  stream: StreamResult | null;
  isLoading: boolean;
  /** The movie or series; shows the "Listeye ekle" button. */
  item?: MediaItem | null;
  /** Where to start when sent to a TV (the saved position). */
  castStartAt?: number;
  onChoose: (index: number) => void;
  onClose: () => void;
}

/** "[HDFilm VIP] Türkçe Dublaj" → provider + label. */
function splitLabel(label: string): {provider: string | null; name: string} {
  const m = /^\[([^\]]+)\]\s*(.*)$/.exec(label);
  return m ? {provider: m[1], name: m[2] || 'Kaynak'} : {provider: null, name: label || 'Kaynak'};
}

function kindOf(v: StreamVariant): string {
  return v.isHls || v.streamUrl.toLowerCase().includes('.m3u8') ? 'HLS' : 'MP4';
}

function audioOf(name: string): string | null {
  if (/dublaj|dub|dual/i.test(name)) return 'Dublaj';
  if (/altyaz|sub/i.test(name)) return 'Altyazılı';
  return null;
}

/**
 * Shown before playback: every working source with its provider, audio
 * (dub / subtitles) and format. The first one is the verified, recommended
 * pick; choosing nothing special is a single click on it.
 */
export function SourcePicker({title, stream, isLoading, item, castStartAt = 0, onChoose, onClose}: SourcePickerProps) {
  const [isCastOpen, setIsCastOpen] = useState(false);
  const sources = useMemo(() => playableSources(stream), [stream]);

  const subtitle = isLoading
    ? 'Kaynaklar aranıyor ve test ediliyor…'
    : sources.length > 0
      ? `${sources.length} çalışan kaynak • izlemek istediğini seç`
      : 'Çalışan kaynak bulunamadı';

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={620} maxHeight="88dvh">
      <DialogHeader title={title} subtitle={subtitle} onOpenChange={open => !open && onClose()} />
      <Section variant="transparent" paddingInline={6} paddingBlockStart={4} paddingBlockEnd={6}>
        <VStack gap={4}>
        {/* Shown while sources resolve too: something to read during the wait. */}
        {item && item.mediaType === 'movie' && <MetaInfo item={item} />}
        {isLoading ? (
          <Center padding={8}>
            <VStack gap={3} hAlign="center">
              <Spinner size="lg" label="Kaynaklar hazırlanıyor" />
              <Text type="supporting" color="secondary">
                Siteler taranıyor, bozuk yayınlar eleniyor…
              </Text>
            </VStack>
          </Center>
        ) : sources.length === 0 ? (
          <EmptyState
            isCompact
            title="Oynatılabilir kaynak yok"
            description="Bu içerik için şu an çalışan bir yayın bulunamadı. Biraz sonra yeniden deneyebilirsin."
          />
        ) : (
          <VStack gap={4}>
            <HStack gap={2} wrap="wrap">
              <Button
                label="Önerilen kaynakla hemen izle"
                variant="primary"
                size="lg"
                icon={<Icon icon={Lightning} />}
                onClick={() => onChoose(0)}
              />
              <Button
                label="Televizyonda aç"
                variant="secondary"
                size="lg"
                icon={<Icon icon={Screencast} />}
                onClick={() => setIsCastOpen(true)}
              />
              {item && <AddToListButton item={item} />}
            </HStack>
            <List hasDividers density="compact">
              {sources.map((s, i) => {
                const {provider, name} = splitLabel(s.label);
                const audio = audioOf(name);
                const subs = s.subtitles.length;
                return (
                  <ListItem
                    key={s.streamUrl}
                    label={name}
                    description={[
                      s.quality || 'HD',
                      (s.quality || '').toUpperCase().includes(kindOf(s)) ? null : kindOf(s),
                      subs > 0 ? `${subs} altyazı` : null,
                    ]
                      .filter(Boolean)
                      .join(' • ')}
                    startContent={<Icon icon={PlayCircle} color={i === 0 ? 'accent' : 'secondary'} />}
                    endContent={
                      <HStack gap={1}>
                        {i === 0 && <Token label="Önerilen" size="sm" color="green" />}
                        {audio && <Token label={audio} size="sm" color={audio === 'Dublaj' ? 'purple' : 'blue'} />}
                        {provider && <Token label={provider} size="sm" />}
                      </HStack>
                    }
                    onClick={() => onChoose(i)}
                  />
                );
              })}
            </List>
          </VStack>
        )}
        </VStack>
      </Section>
      {isCastOpen && sources[0] && (
        <CastDialog
          request={{
            url: sources[0].streamUrl,
            title,
            poster: item?.poster ?? '',
            isHls: looksLikeHls(sources[0]),
            startAt: castStartAt,
          }}
          onStarted={onClose}
          onClose={() => setIsCastOpen(false)}
        />
      )}
    </Dialog>
  );
}
