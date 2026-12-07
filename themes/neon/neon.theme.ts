// The neon theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in neon.settings.json and the generated neon.settings.ts;
// change them with `astryx experimental theme editor set neon ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {neonSettings} from './neon.settings';

export const neonTheme = defineTheme({
  extends: neonSettings,
  name: 'neon',
});
