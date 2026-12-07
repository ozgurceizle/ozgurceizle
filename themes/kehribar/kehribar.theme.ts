// The kehribar theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in kehribar.settings.json and the generated kehribar.settings.ts;
// change them with `astryx experimental theme editor set kehribar ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {kehribarSettings} from './kehribar.settings';

export const kehribarTheme = defineTheme({
  extends: kehribarSettings,
  name: 'kehribar',
});
