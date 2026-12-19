import {useEffect, useState} from 'react';
import {Button} from '@astryxdesign/core/Button';
import {Text} from '@astryxdesign/core/Text';
import styles from './player.module.css';

interface LiveEdgeProps {
  video: HTMLVideoElement;
  getSyncPosition: () => number | null;
}

// Native HLS may expose only a sliding seekable window. Leave a little headroom
// at its end rather than seeking into the segment still being written.
export function liveTarget(video: HTMLVideoElement, getSyncPosition: () => number | null) {
  try {
    const ranges = video.seekable;
    const last = ranges.length - 1;
    if (last < 0 || !Number.isFinite(video.currentTime)) return null;
    const start = ranges.start(last);
    const end = ranges.end(last);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 1) return null;
    const sync = getSyncPosition();
    const target = sync != null && sync >= start && sync < end
      ? sync
      : Math.max(start, end - 3);
    return target - video.currentTime >= 10 ? target : null;
  } catch {
    // The source can be detached while the player is recovering.
    return null;
  }
}

export function LiveEdge({video, getSyncPosition}: LiveEdgeProps) {
  const [behind, setBehind] = useState(false);
  useEffect(() => {
    const update = () => setBehind(liveTarget(video, getSyncPosition) !== null);
    update();
    const timer = window.setInterval(update, 2000);
    video.addEventListener('seeked', update);
    video.addEventListener('emptied', update);
    return () => {
      window.clearInterval(timer);
      video.removeEventListener('seeked', update);
      video.removeEventListener('emptied', update);
    };
  }, [video, getSyncPosition]);

  function jump() {
    const target = liveTarget(video, getSyncPosition);
    if (target !== null) {
      try {
        video.currentTime = target;
        video.play().catch(() => {});
      } catch { return; }
    }
    setBehind(false);
  }

  return behind
    ? <Button label="Canlıya dön" onClick={jump} size="sm" variant="secondary" />
    : <Text type="label" className={styles.live}>CANLI</Text>;
}
