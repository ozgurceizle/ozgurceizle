import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '../../web/src/themes/ozgurce/ozgurce.css';
import '../../web/src/themes/ozgurce/ozgurce.fonts.css';

import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Theme} from '@astryxdesign/core/theme';
import {ozgurceTheme} from '../../web/src/themes/ozgurce/ozgurce.js';
import Landing from './Landing';
import Yasal from './Yasal';

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Theme theme={ozgurceTheme} mode="dark">
        {location.pathname.endsWith('/yasal.html') ? <Yasal /> : <Landing />}
      </Theme>
    </StrictMode>,
  );
}
