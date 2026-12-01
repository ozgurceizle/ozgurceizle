import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './tv.css';

import {StrictMode, Suspense, lazy} from 'react';
import type {ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {Theme} from '@astryxdesign/core/theme';
import {Center} from '@astryxdesign/core/Center';
import {Spinner} from '@astryxdesign/core/Spinner';
import {themes, defaultThemeSlug} from './astryx-themes';
import {UpdateNotice} from './UpdateNotice';
import {ProfileGate} from './ProfileGate';
import {installTvNavigation, isTv} from './tv';
import {useThemeMode} from './settings';
import {installErrorLog} from './errorLog';

installErrorLog();

// Uygulama modülleri (geçmiş, listeler…) yüklenirken localStorage'dan okur.
// Bu yüzden profil seçilmeden içe aktarılmazlar: önce "Kim izliyor?".
const App = lazy(() => import('./App').then(m => ({default: m.App})));
const TvApp = lazy(() => import('./TvApp').then(m => ({default: m.TvApp})));

// Düz tarayıcıda geliştirme (`npm run dev`): sahte arka uç. Sürüm paketine girmez.
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  (await import('./devMock')).installDevMock();
}

installTvNavigation();

// TVs get the remote-driven layout, phones and desktops the regular one;
// `?tv` previews the TV layout on desktop.
const useTvLayout = isTv || new URLSearchParams(window.location.search).has('tv');
if (useTvLayout) document.documentElement.dataset.tv = '';

/** Ayarlardaki temayı (açık / koyu / sistem) uygular. */
function ThemedRoot({children}: {children: ReactNode}) {
  const mode = useThemeMode();
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={mode}>
      {children}
    </Theme>
  );
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <ThemedRoot>
        <ProfileGate>
          {() => (
            <Suspense
              fallback={
                <Center minHeight="100dvh">
                  <Spinner size="xl" label="Açılıyor…" />
                </Center>
              }>
              {useTvLayout ? <TvApp /> : <App />}
            </Suspense>
          )}
        </ProfileGate>
        <UpdateNotice />
      </ThemedRoot>
    </StrictMode>,
  );
}
