import {useEffect, useMemo, useRef, useState} from 'react';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {Broadcast, X} from '@phosphor-icons/react';

import type {LiveChannel} from '../api';
import {clockLabel, useNowNext} from '../liveChannels';
import styles from './episodes.module.css';

/** Çok büyük listelerde bir grupta en çok bu kadar satır çizilir. */
const MAX_ROWS = 400;

function ChannelRow({
  channel,
  number,
  isCurrent,
  rowRef,
  onSelect,
}: {
  channel: LiveChannel;
  number: number;
  isCurrent: boolean;
  rowRef?: React.Ref<HTMLButtonElement>;
  onSelect: () => void;
}) {
  const guide = useNowNext(channel.id);
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <button ref={rowRef} type="button" className={styles.row} aria-current={isCurrent || undefined} title={channel.name} onClick={onSelect}>
      <span className={`${styles.still} ${styles.logoBox}`}>
        {channel.logo && !logoFailed ? (
          <img src={channel.logo} alt="" loading="lazy" decoding="async" onError={() => setLogoFailed(true)} />
        ) : (
          <Broadcast aria-hidden="true" />
        )}
      </span>
      <span className={styles.text}>
        <span className={styles.name}>
          {channel.chno ?? number}. {channel.name}
        </span>
        {isCurrent && <span className={styles.now}>Şu an açık</span>}
        {guide?.now && <span className={styles.overview}>{guide.now.title}</span>}
        {guide?.next && (
          <span className={styles.overview}>
            Sonra {clockLabel(guide.next.start)} · {guide.next.title}
          </span>
        )}
      </span>
    </button>
  );
}

/**
 * Canlı yayında oynatıcının sağında açılan kanal listesi: grup sekmeleri ve
 * kanallar (yayın rehberi varsa şimdi / sonra). Yayın arkada sürer.
 */
export function ChannelsPanel({
  channels,
  current,
  onSelect,
  onClose,
}: {
  channels: LiveChannel[];
  current: LiveChannel | null;
  onSelect: (channel: LiveChannel) => void;
  onClose: () => void;
}) {
  const groups = useMemo(() => [...new Set(channels.map(c => c.group).filter(Boolean))], [channels]);
  const [group, setGroup] = useState<string>('all');
  const rows = useMemo(
    () =>
      channels
        .map((channel, index) => ({channel, number: index + 1}))
        .filter(row => group === 'all' || row.channel.group === group)
        .slice(0, MAX_ROWS),
    [channels, group],
  );

  const currentRow = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    currentRow.current?.scrollIntoView({block: 'center'});
    currentRow.current?.focus();
  }, [group]);
  // Açık kanal listede yoksa (kumanda/klavye) odak ilk kanala otursun; panelin arkasında kalmasın.
  useEffect(() => {
    if (!currentRow.current) listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return (
    <div className={styles.panel} role="dialog" aria-label="Kanallar">
      <div className={styles.header}>
        <strong>Kanallar</strong>
        <IconButton label="Kanal listesini kapat" tooltip="Kapat (Esc)" variant="ghost" icon={<Icon icon={X} />} onClick={onClose} />
      </div>
      {groups.length > 1 && (
        <div className={styles.seasons} role="tablist" aria-label="Grup">
          {['all', ...groups].map(g => (
            <button key={g} type="button" role="tab" className={styles.season} aria-selected={g === group} onClick={() => setGroup(g)}>
              {g === 'all' ? 'Tümü' : g}
            </button>
          ))}
        </div>
      )}
      <div ref={listRef} className={styles.list}>
        {rows.length === 0 && <span className={styles.overview}>Bu grupta kanal yok</span>}
        {rows.map(({channel, number}) => {
          const isCurrent = Boolean(current && channel.id === current.id && channel.url === current.url);
          return (
            <ChannelRow
              key={channel.id + channel.url}
              channel={channel}
              number={number}
              isCurrent={isCurrent}
              rowRef={isCurrent ? currentRow : undefined}
              onSelect={() => (isCurrent ? onClose() : onSelect(channel))}
            />
          );
        })}
      </div>
    </div>
  );
}
