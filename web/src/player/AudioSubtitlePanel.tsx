import { useState } from 'react';
import type { ReactNode } from 'react';
import { Popover } from '@astryxdesign/core/Popover';
import { IconButton } from '@astryxdesign/core/IconButton';
import { List, ListItem } from '@astryxdesign/core/List';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Check } from '@phosphor-icons/react';
import type { SettingsSection } from './PlayerSettings.tsx';
import { formatTime, type SubtitleCue } from './playerUtils';
import { delayLabel, nearbyLines } from './subtitleSync';
import styles from './player.module.css';

export interface AudioSubtitlePanelProps {
  /** Sol sütun: kaynak / dublaj ve yayının ses izleri. */
  audio: SettingsSection[];
  /** Sağ sütun: altyazı seçenekleri. */
  subtitles: SettingsSection | null;
  sync?: {
    video: HTMLVideoElement;
    cues: SubtitleCue[];
    delay: number;
    apply: (seconds: number) => void;
  };
  label: string;
  icon: ReactNode;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Netflix'teki gibi tek panel: solda ses (dublaj/kaynak), sağda altyazı.
 * Fareyle düğmenin üstünde açılır; telefonda alttan sayfa olur.
 */
export default function AudioSubtitlePanel({ audio, subtitles, sync, label, icon, onOpenChange }: AudioSubtitlePanelProps) {
  const [open, setOpen] = useState(false);
  // Kaynak veya altyazı değişince eski repliği yeni satırlarla eşleştirme.
  const [capture, setCapture] = useState<{video: HTMLVideoElement; cues: SubtitleCue[]; time: number; delay: number} | null>(null);
  const anchor = sync && capture && capture.video === sync.video && capture.cues === sync.cues && capture.delay === sync.delay
    ? capture.time : null;
  const audioSections = audio.filter((section) => section.options.length > 0);
  if (!audioSections.length && !subtitles?.options.length) return null;

  const change = (next: boolean) => { setOpen(next); setCapture(null); onOpenChange?.(next); };
  const lines = sync && anchor != null ? nearbyLines(sync.cues, anchor, sync.delay) : [];
  const apply = (seconds: number) => { sync?.apply(seconds); change(false); };
  const choose = (section: SettingsSection, value: string) => {
    section.onChange(value);
    change(false);
  };
  const options = (section: SettingsSection) => (
    <List density="compact">
      {section.options.map((option) => {
        const selected = option.value === section.value;
        return (
          <ListItem
            key={option.value}
            label={option.label}
            description={option.description}
            isSelected={selected}
            endContent={selected ? <Check size={16} weight="bold" aria-hidden="true" /> : undefined}
            onClick={() => choose(section, option.value)}
          />
        );
      })}
    </List>
  );

  const content = (
    <div className={styles.avPanel}>
      <div className={styles.avColumn}>
        <Heading level={4}>Ses</Heading>
        {audioSections.length ? audioSections.map((section) => (
          <div key={section.id} className={styles.avGroup}>
            {audioSections.length > 1 && <Text type="supporting" color="secondary">{section.label}</Text>}
            {options(section)}
          </div>
        )) : <Text type="supporting" color="secondary">Tek ses seçeneği var</Text>}
      </div>
      <div className={styles.avColumn}>
        <Heading level={4}>Altyazı</Heading>
        {sync && (
          <List density="compact">
            {anchor == null ? (
              <ListItem
                label="Satırla eşleştir"
                description="Replik başladığında dokun"
                onClick={() => setCapture({video: sync.video, cues: sync.cues, time: sync.video.currentTime, delay: sync.delay})}
              />
            ) : (
              <ListItem
                label={`${formatTime(anchor)} anında duyduğun satırı seç`}
                description={lines.length ? 'Seçmeden geri dön' : 'Yakında satır yok, geri dön'}
                onClick={() => setCapture(null)}
              />
            )}
            {lines.map(({ cue, offset }, index) => (
              <ListItem key={index} label={cue.text} description={delayLabel(offset)} onClick={() => apply(offset)} />
            ))}
            {sync.delay !== 0 && (
              <ListItem label="Zamanlamayı sıfırla" description={delayLabel(sync.delay)} onClick={() => apply(0)} />
            )}
          </List>
        )}
        {(!sync || anchor == null) && (subtitles?.options.length ? options(subtitles) : <Text type="supporting" color="secondary">Altyazı yok</Text>)}
      </div>
    </div>
  );

  return (
    <Popover
      isOpen={open}
      onOpenChange={change}
      content={content}
      label={label}
      placement="above"
      alignment="end"
      width={520}
      padding={3}
      presentation="adaptive"
    >
      {(trigger) => (
        <IconButton {...trigger} className={styles.control} variant="ghost" size="lg" label={label} tooltip={label} icon={icon} />
      )}
    </Popover>
  );
}
