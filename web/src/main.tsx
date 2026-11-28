import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';

import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Theme} from '@astryxdesign/core/theme';
import {themes, defaultThemeSlug} from './astryx-themes';
import {App} from './App';
import {TvApp} from './TvApp';
import {UpdateNotice} from './UpdateNotice';
import {installTvNavigation, isTv} from './tv';

installTvNavigation();

// TVs get the remote-driven layout, phones and desktops the regular one;
// `?tv` previews the TV layout on desktop.
const useTvLayout = isTv || new URLSearchParams(window.location.search).has('tv');

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Theme theme={themes[defaultThemeSlug]} mode="dark">
        {useTvLayout ? <TvApp /> : <App />}
        <UpdateNotice />
      </Theme>
    </StrictMode>,
  );
}
