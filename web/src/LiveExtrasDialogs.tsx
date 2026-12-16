import {useEffect, useMemo, useRef, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutHeader} from '@astryxdesign/core/Layout';
import {HStack, StackItem} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Selector} from '@astryxdesign/core/Selector';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Center} from '@astryxdesign/core/Center';
import {useToast} from '@astryxdesign/core/Toast';
import {ArrowsOut, SpeakerHigh, X} from '@phosphor-icons/react';
import type Hls from 'hls.js';

import type {LiveChannel, Programme} from './api';
import {clockLabel, useGuide} from './liveChannels';
import {hasReminder, toggleReminder, useReminders} from './liveExtras';
import {limitMessage, watchLimit} from './parental';
import {addWatchTime} from './stats';
import styles from './live.module.css';

/* ───────────────────────── Rehber ızgarası ───────────────────────── */

const PX_PER_MINUTE = 5;
const BEFORE_MINUTES = 30;
const AFTER_MINUTES = 6 * 60;
const MAX_ROWS = 80;

/**
 * Yayın rehberi: kanallar satırda, saatler sütunda. Yayındaki programa
 * basınca kanal açılır, sonraki programa basınca hatırlatıcı kurulur.
 * Arka uç kanal başına yaklaşan birkaç programı verdiği için ızgara
 * önümüzdeki saatleri gösterir.
 */
export function GuideDialog({
  channels,
  onPlay,
  onClose,
}: {
  channels: LiveChannel[];
  onPlay: (channel: LiveChannel) => void;
  onClose: () => void;
}) {
  const guide = useGuide();
  const reminders = useReminders();
  const showToast = useToast();
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const start = Math.floor((now - BEFORE_MINUTES * 60) / 1800) * 1800;
  const end = start + (BEFORE_MINUTES + AFTER_MINUTES) * 60;
  const width = ((end - start) / 60) * PX_PER_MINUTE;
  const x = (time: number) => ((Math.min(end, Math.max(start, time)) - start) / 60) * PX_PER_MINUTE;
  const rows = useMemo(
    () =>
      channels
        .map(channel => ({channel, programmes: (guide[channel.id] ?? []).filter(p => p.stop > start && p.start < end)}))
        .filter(row => row.programmes.length > 0)
        .slice(0, MAX_ROWS),
    [channels, guide, start, end],
  );
  const ticks = useMemo(() => {
    const list: number[] = [];
    for (let time = start; time < end; time += 1800) list.push(time);
    return list;
  }, [start, end]);

  const press = (channel: LiveChannel, programme: Programme) => {
    if (programme.start <= now && now < programme.stop) {
      onPlay(channel);
      return;
    }
    const on = toggleReminder({
      channelId: channel.id,
      channelName: channel.name,
      title: programme.title || 'Program',
      start: programme.start,
    });
    showToast({
      body: on ? `${channel.name} · ${clockLabel(programme.start)} ${programme.title}: 5 dakika önce hatırlatılacak` : 'Hatırlatıcı kaldırıldı',
      uniqueID: 'live-reminder',
    });
  };

  return (
    <Dialog isOpen width={1200} maxHeight="92dvh" onOpenChange={open => !open && onClose()}>
      <Layout
        header={<DialogHeader title="Yayın rehberi" onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={0}>
            {rows.length === 0 ? (
              <Center padding={6}>
                <EmptyState
                  isCompact
                  title="Rehber bilgisi yok"
                  description="Listelerinde yayın rehberi (XMLTV) adresi yoksa “Listeler” penceresinden ekleyebilirsin."
                />
              </Center>
            ) : (
              <div className={styles.guide}>
                <div className={styles.guideInner} style={{width: width + 180}}>
                  <div className={styles.guideHead}>
                    <div className={styles.guideCorner}>Kanal</div>
                    <div className={styles.guideTicks} style={{width}}>
                      {ticks.map(time => (
                        <span key={time} className={styles.guideTick} style={{left: x(time)}}>
                          {clockLabel(time)}
                        </span>
                      ))}
                    </div>
                  </div>
                  {rows.map(({channel, programmes}) => (
                    <div key={channel.id} className={styles.guideRow}>
                      <button type="button" className={styles.guideChannel} onClick={() => onPlay(channel)}>
                        {channel.chno != null ? `${channel.chno}. ` : ''}
                        {channel.name}
                      </button>
                      <div className={styles.guideLane} style={{width}}>
                        {programmes.map(programme => {
                          const isNow = programme.start <= now && now < programme.stop;
                          const left = x(programme.start);
                          const blockWidth = Math.max(8, x(programme.stop) - left - 2);
                          return (
                            <button
                              key={programme.start}
                              type="button"
                              className={styles.guideProgramme}
                              data-now={isNow}
                              data-reminder={hasReminder(reminders, channel.id, programme.start)}
                              style={{left, width: blockWidth}}
                              title={`${clockLabel(programme.start)}–${clockLabel(programme.stop)} ${programme.title}${programme.desc ? `\n${programme.desc}` : ''}`}
                              aria-label={`${channel.name}, ${clockLabel(programme.start)}, ${programme.title}. ${isNow ? 'Kanalı aç' : 'Hatırlatıcı kur'}`}
                              onClick={() => press(channel, programme)}>
                              <strong>{programme.title || 'Program'}</strong>
                              <span>{clockLabel(programme.start)}</span>
                            </button>
                          );
                        })}
                        <span className={styles.guideNow} style={{left: x(now)}} aria-hidden="true" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </LayoutContent>
        }
      />
    </Dialog>
  );
}

/* ───────────────────────── Çoklu ekran ───────────────────────── */

function Tile({
  channel,
  options,
  isActive,
  onActivate,
  onChange,
  onOpen,
}: {
  channel: LiveChannel;
  options: Array<{value: string; label: string}>;
  isActive: boolean;
  onActivate: () => void;
  onChange: (id: string) => void;
  onOpen: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  // Seçici ilk 500 kanalı listeler; bu pencerenin kanalı o listede yoksa başa eklenir (yoksa seçici boş görünür).
  const tileOptions = useMemo(
    () => (options.some(o => o.value === channel.id) ? options : [{value: channel.id, label: channel.name}, ...options]),
    [options, channel.id, channel.name],
  );

  useEffect(() => {
    const element = video.current;
    if (!element) return undefined;
    let cancelled = false;
    let hls: Hls | null = null;
    setHasFailed(false);
    void import('hls.js').then(({default: HlsClass}) => {
      if (cancelled) return;
      if (HlsClass.isSupported()) {
        // Dört yayın birden: küçük arabellek, en çok 720p.
        hls = new HlsClass({maxBufferLength: 12, maxMaxBufferLength: 20, backBufferLength: 5, capLevelToPlayerSize: true});
        hls.on(HlsClass.Events.ERROR, (_event, data) => {
          if (data.fatal) setHasFailed(true);
        });
        hls.loadSource(channel.url);
        hls.attachMedia(element);
      } else {
        element.src = channel.url;
      }
      void element.play().catch(() => {});
    });
    return () => {
      cancelled = true;
      hls?.destroy();
      element.removeAttribute('src');
      element.load();
    };
  }, [channel.url]);

  return (
    <div className={styles.tile} data-active={isActive}>
      {/* Ses yalnızca seçili pencereden gelir. */}
      <video
        ref={video}
        className={styles.tileVideo}
        muted={!isActive}
        playsInline
        autoPlay
        onClick={onActivate}
        onError={() => setHasFailed(true)}
      />
      {hasFailed && <span className={styles.tileError}>Yayın açılmadı</span>}
      <div className={styles.tileBar}>
        {isActive && <Icon icon={SpeakerHigh} size="sm" />}
        <StackItem size="fill">
          <Selector
            label="Kanal"
            isLabelHidden
            size="sm"
            options={tileOptions}
            value={channel.id}
            onChange={value => value && onChange(value)}
          />
        </StackItem>
        <IconButton label={`${channel.name} kanalını tam oynatıcıda aç`} tooltip="Tam oynatıcıda aç" variant="ghost" size="sm" icon={<Icon icon={ArrowsOut} />} onClick={onOpen} />
      </div>
    </div>
  );
}

/** İzleme süresi bu aralıkla sayılır ve sınır bu aralıkla denetlenir (sn). */
const TICK_SECONDS = 5;

/** Aynı anda 2 ya da 4 kanal; ses seçili pencereden. */
export function MultiViewDialog({
  channels,
  initial,
  onOpenChannel,
  onClose,
}: {
  channels: LiveChannel[];
  initial: LiveChannel[];
  onOpenChannel: (channel: LiveChannel) => void;
  onClose: () => void;
}) {
  const [count, setCount] = useState<2 | 4>(initial.length > 2 ? 4 : 2);
  const [ids, setIds] = useState<string[]>(() => {
    const picked = initial.map(c => c.id);
    for (const channel of channels) {
      if (picked.length >= 4) break;
      if (!picked.includes(channel.id)) picked.push(channel.id);
    }
    return picked;
  });
  const [active, setActive] = useState(0);
  // Çocuk profili: burada izlenen süre de günlük sınıra sayılır; sınır dolunca yayınlar kapanır.
  const [limit, setLimit] = useState(() => limitMessage(watchLimit()));
  const surface = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const videos = Array.from(surface.current?.querySelectorAll('video') ?? []);
      if (videos.some(v => !v.paused && !v.ended && v.readyState > 2)) addWatchTime(TICK_SECONDS, 'live', 'Çoklu ekran');
      setLimit(limitMessage(watchLimit()));
    }, TICK_SECONDS * 1000);
    return () => window.clearInterval(timer);
  }, []);
  const options = useMemo(() => channels.slice(0, 500).map(c => ({value: c.id, label: c.name})), [channels]);
  const byId = useMemo(() => new Map(channels.map(c => [c.id, c])), [channels]);
  const tiles = ids
    .slice(0, count)
    .map(id => byId.get(id))
    .filter((c): c is LiveChannel => Boolean(c));

  return (
    <Dialog isOpen variant="fullscreen" padding={0} aria-label="Çoklu ekran" onOpenChange={open => !open && onClose()}>
      <Layout
        header={
          <LayoutHeader hasDivider padding={3}>
            <HStack gap={3} vAlign="center">
              <StackItem size="fill">
                <Heading level={3}>Çoklu ekran</Heading>
                <Text type="supporting" color="secondary">
                  Ses, tıkladığın pencereden gelir.
                </Text>
              </StackItem>
              <Button label="2 ekran" variant={count === 2 ? 'primary' : 'secondary'} onClick={() => setCount(2)} />
              <Button
                label="4 ekran"
                variant={count === 4 ? 'primary' : 'secondary'}
                isDisabled={channels.length < 4}
                onClick={() => setCount(4)}
              />
              <IconButton label="Kapat" tooltip="Kapat (Esc)" variant="secondary" icon={<Icon icon={X} />} onClick={onClose} />
            </HStack>
          </LayoutHeader>
        }
        content={
          <LayoutContent padding={0} isScrollable={false}>
            {limit ? (
              <EmptyState title={limit.title} description={limit.description} actions={<Button label="Kapat" variant="primary" onClick={onClose} />} />
            ) : (
            <div ref={surface} className={styles.multi} data-count={count}>
              {tiles.map((channel, index) => (
                <Tile
                  key={index}
                  channel={channel}
                  options={options}
                  isActive={index === Math.min(active, tiles.length - 1)}
                  onActivate={() => setActive(index)}
                  onChange={id => setIds(list => list.map((x, i) => (i === index ? id : x)))}
                  onOpen={() => onOpenChannel(channel)}
                />
              ))}
            </div>
            )}
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
