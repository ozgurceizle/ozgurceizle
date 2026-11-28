import { forwardRef, useCallback, useMemo, useState } from 'react';
import type { PlayerStageProps } from './player.types.ts';
import { PlayerChromeContext } from './PlayerChromeContext.ts';
import type { PlayerChrome } from './PlayerChromeContext.ts';
import { useAutoHide } from './useAutoHide.ts';
import styles from './stage.module.css';

/**
 * Oynatıcı için tek fullscreen yüzeyi.
 *
 * Fullscreen durumunu bu bileşen üretmez; App tarafından yönetilen durum yalnızca
 * görsel yüzeye uygulanır. Böylece HLS, YouTube ve fallback aynı DOM hedefini
 * kullanır ve oda kabuğuyla z-index yarışına girmez.
 *
 * `controls` (YouTube kontrol çubuğu) verildiğinde sahne onu oynatma sırasında
 * kendiliğinden gizler; fare hareketi, odak ya da dokunuş geri getirir.
 */
const PlayerStage = forwardRef<HTMLElement, PlayerStageProps>(({ children, controls, label, fullscreenMode = null }, ref) => {
  const fullscreen = Boolean(fullscreenMode);
  const [state, setState] = useState({ playing: false, menuOpen: false, scrubbing: false });
  const auto = useAutoHide(state.playing && !state.menuOpen && !state.scrubbing);

  const report = useCallback<PlayerChrome['report']>((next) => {
    setState((prev) => {
      const merged = { ...prev, ...next };
      return merged.playing === prev.playing && merged.menuOpen === prev.menuOpen && merged.scrubbing === prev.scrubbing ? prev : merged;
    });
  }, []);

  const chrome = useMemo<PlayerChrome>(() => ({
    visible: auto.visible, show: auto.show, hide: auto.hide, toggle: auto.toggle, report,
  }), [auto, report]);

  return (
    <PlayerChromeContext.Provider value={controls ? chrome : null}>
      <section
        ref={ref}
        className={styles.stage}
        data-fullscreen={fullscreen ? fullscreenMode ?? undefined : undefined}
        data-player-fullscreen={fullscreen ? fullscreenMode ?? undefined : undefined}
        data-player-stage=""
        aria-label={label || 'Ortak video oynatıcı'}
        onPointerMove={controls ? (event) => { if (event.pointerType === 'mouse') auto.show(); } : undefined}
        onMouseLeave={controls ? auto.hide : undefined}
      >
        <div className={styles.area}>
          <div className={styles.frame}>{children}</div>
        </div>
        {controls && (
          <div className={styles.dock} data-visible={auto.visible} onFocus={auto.show}>
            {controls}
          </div>
        )}
      </section>
    </PlayerChromeContext.Provider>
  );
});

PlayerStage.displayName = 'PlayerStage';
export default PlayerStage;
