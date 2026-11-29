import {useCallback, useEffect, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Card} from '@astryxdesign/core/Card';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {List, ListItem} from '@astryxdesign/core/List';
import {Banner} from '@astryxdesign/core/Banner';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Icon} from '@astryxdesign/core/Icon';
import {Pause, Play, Screencast, Stop, Television} from '@phosphor-icons/react';

import {errorText} from './api';
import {formatTime} from './player/playerUtils';
import {castApi, useCastStatus} from './cast';
import type {CastDevice, CastRequest} from './cast';

/** Picks a Chromecast / Google TV on the local network and starts playback there. */
export function CastDialog({
  request,
  onStarted,
  onClose,
}: {
  request: CastRequest;
  onStarted?: (device: CastDevice) => void;
  onClose: () => void;
}) {
  const [devices, setDevices] = useState<CastDevice[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scan = useCallback(() => {
    setDevices(null);
    setError(null);
    castApi
      .discover()
      .then(setDevices)
      .catch(err => {
        setDevices([]);
        setError(errorText(err));
      });
  }, []);
  useEffect(() => scan(), [scan]);

  const start = async (device: CastDevice) => {
    setBusyId(device.id);
    setError(null);
    try {
      await castApi.play(device, request);
      onStarted?.(device);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={480}>
      <Layout
        header={
          <DialogHeader title="Televizyona gönder" subtitle={request.title} onOpenChange={open => !open && onClose()} />
        }
        content={
          <LayoutContent>
            <VStack gap={4}>
              {devices === null ? (
                <Center padding={6}>
                  <Spinner size="lg" label="Ağdaki Chromecast'ler aranıyor…" />
                </Center>
              ) : devices.length === 0 ? (
                <EmptyState
                  isCompact
                  icon={<Icon icon={Television} size="lg" />}
                  title="Cihaz bulunamadı"
                  description="Televizyon ya da Chromecast açık ve bu cihazla aynı Wi-Fi ağında olmalı. İşyeri ve misafir ağları cihazların birbirini görmesini engelleyebilir."
                />
              ) : (
                <List hasDividers>
                  {devices.map(d => (
                    <ListItem
                      key={d.id}
                      label={d.name}
                      description={[d.model, d.host].filter(Boolean).join(' • ')}
                      startContent={busyId === d.id ? <Spinner size="md" /> : <Icon icon={Screencast} />}
                      onClick={() => void start(d)}
                    />
                  ))}
                </List>
              )}
              {error && <Banner status="error" title="Gönderilemedi" description={error} collapsible={false} />}
              <Text type="supporting" color="secondary">
                Altyazı şimdilik televizyona gitmiyor. Bilgisayarda ilk seferde Windows güvenlik duvarı izin sorabilir;
                “Özel ağlar” için izin ver.
              </Text>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label="Yeniden ara" variant="ghost" isDisabled={devices === null} onClick={scan} />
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
              {`${s.device}: ${STATE_LABELS[s.state] ?? s.state.toLocaleLowerCase('tr-TR')}${time}`}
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
