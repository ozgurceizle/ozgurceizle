// The leylak theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in leylak.settings.json and the generated leylak.settings.ts;
// change them with `astryx experimental theme editor set leylak ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {leylakSettings} from './leylak.settings';

export const leylakTheme = defineTheme({
  extends: leylakSettings,
  name: 'leylak',
});
