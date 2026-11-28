import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';

import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Theme} from '@astryxdesign/core/theme';
import {themes, defaultThemeSlug} from './astryx-themes';
import {App} from './App';
import {TvApp} from './TvApp';
import {installTvNavigation, isAndroid} from './tv';

installTvNavigation();

// The Android build is the TV app; `?tv` previews the TV layout on desktop.
const useTvLayout = isAndroid || new URLSearchParams(window.location.search).has('tv');

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Theme theme={themes[defaultThemeSlug]} mode="dark">
        {useTvLayout ? <TvApp /> : <App />}
      </Theme>
    </StrictMode>,
  );
}
