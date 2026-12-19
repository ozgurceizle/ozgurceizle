import {useEffect, useState} from 'react';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Text} from '@astryxdesign/core/Text';
import {X} from '@phosphor-icons/react';
import {bufferedUntil} from './playerUtils';

function sample(video: HTMLVideoElement) {
  const {videoWidth, videoHeight, playbackRate, buffered, currentTime} = video;
  const ahead = bufferedUntil(buffered, currentTime) - currentTime;
  const dimensions = videoWidth && videoHeight ? `${videoWidth} × ${videoHeight}` : 'Çözünürlük bekleniyor';
  let frames = 'Kare bilgisi yok';
  try {
    const quality = video.getVideoPlaybackQuality?.();
    if (quality) frames = `Atlanan kare: ${quality.droppedVideoFrames} / ${quality.totalVideoFrames}`;
  } catch { /* Bazı TV tarayıcıları bu API'yi sunuyor ama uygulamıyor. */ }
  return {
    dimensions,
    frames,
    buffer: `Tampon: ${ahead.toFixed(1).replace('.', ',')} sn`,
    speed: playbackRate > 0 ? ` · ${String(playbackRate).replace('.', ',')}×` : '',
  };
}

export function PlaybackStats({video, onClose}: {video: HTMLVideoElement; onClose: () => void}) {
  const [stats, setStats] = useState(() => sample(video));
  useEffect(() => {
    const tick = () => setStats(sample(video));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [video]);

  return (
    <aside
      aria-label="Yayın istatistikleri"
      style={{
        position: 'absolute', zIndex: 7,
        top: 'max(var(--spacing-3), env(safe-area-inset-top))',
        right: 'max(var(--spacing-3), env(safe-area-inset-right))',
        maxWidth: 'calc(100% - var(--spacing-12) - var(--spacing-6))',
        display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto',
        alignItems: 'center', columnGap: 'var(--spacing-2)',
        background: 'var(--color-background-surface)', borderRadius: 'var(--radius-element)',
        padding: 'var(--spacing-2) var(--spacing-3)', fontVariantNumeric: 'tabular-nums',
        cursor: 'auto',
      }}>
      <Text type="label" weight="semibold">{stats.dimensions}{stats.speed}</Text>
      <IconButton variant="ghost" size="sm" label="Yayın istatistiklerini kapat" icon={<X />} onClick={onClose} />
      <Text type="supporting">{stats.buffer}</Text>
      <Text type="supporting" style={{gridColumn: '1 / -1'}}>{stats.frames}</Text>
    </aside>
  );
}
