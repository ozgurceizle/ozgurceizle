import {useState} from 'react';
import type {JSX} from 'react';

import type {LiveChannel} from '../api';
import {clockLabel, useNowNext} from '../liveChannels';
import {channelLogo} from '../liveMatches';
import styles from './liveBanner.module.css';

export interface LiveBannerProps {
  channel: LiveChannel;
  /** 'splash' = shown while the new channel is connecting (centered logo + name + number, over black),
   *  'banner' = shown for ~5 s after the picture starts / after a zap (bottom-left info bar). */
  mode: 'splash' | 'banner';
  /** Device scale: TV is viewed from 3 m (big type), mobile touch, desktop compact. */
  scale: 'large' | 'touch' | 'compact';
  isLive?: boolean;
}

function channelMonogram(name: string): string {
  const tokens = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (tokens.length >= 2) {
    return `${tokens[0]![0]!}${tokens[1]![0]!}`.toLocaleUpperCase('tr-TR');
  }
  if (tokens.length === 1) {
    return tokens[0]!.slice(0, 2).toLocaleUpperCase('tr-TR');
  }
  return 'TV';
}

export function LiveBanner({channel, mode, scale, isLive = false}: LiveBannerProps): JSX.Element {
  const guide = useNowNext(channel.id);
  const logoUrl = (channelLogo(channel) || '').trim();
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const showLogo = Boolean(logoUrl) && failedLogo !== logoUrl;

  const current = guide?.now ?? null;
  const next = guide?.next ?? null;
  const hasGuide = Boolean(current || next);
  const progress = current
    ? Math.min(100, Math.max(0, Math.round(Number.isFinite(guide?.progress) ? guide!.progress : 0)))
    : 0;
  const hasMeta = Boolean(isLive || channel.group || channel.quality);

  return (
    <section
      className={styles.root}
      data-mode={mode}
      data-scale={scale}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <div className={styles.content}>
        {showLogo ? (
          <div className={styles.logoPlate}>
            <img
              className={styles.logoImage}
              src={logoUrl}
              alt=""
              decoding="async"
              onError={() => setFailedLogo(logoUrl)}
            />
          </div>
        ) : (
          <div className={styles.monogramPlate} aria-hidden="true">
            {channelMonogram(channel.name)}
          </div>
        )}

        <div className={styles.body}>
          <div className={styles.headingRow}>
            {channel.chno != null && (
              <span className={styles.channelNumber}>{channel.chno}</span>
            )}
            <h2 className={styles.name}>{channel.name}</h2>
          </div>

          {hasMeta && (
            <div className={styles.metaRow}>
              {isLive && (
                <span className={styles.liveBadge}>
                  <span className={styles.liveDot} aria-hidden="true" />
                  CANLI
                </span>
              )}
              {channel.group && <span className={styles.metaItem}>{channel.group}</span>}
              {channel.quality && <span className={styles.qualityTag}>{channel.quality}</span>}
            </div>
          )}

          {hasGuide && (
            <div className={styles.guide}>
              {current && (
                <>
                  <p className={styles.nowLine}>
                    {`Şu an: ${current.title} · ${clockLabel(current.start)}–${clockLabel(current.stop)}`}
                  </p>
                  <div
                    className={styles.progressTrack}
                    role="progressbar"
                    aria-label="Yayın ilerlemesi"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progress}
                  >
                    <div
                      className={styles.progressFill}
                      style={{transform: `scaleX(${progress / 100})`}}
                    />
                  </div>
                </>
              )}
              {next && (
                <p className={styles.nextLine}>
                  {`Sonra: ${clockLabel(next.start)} · ${next.title}`}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
