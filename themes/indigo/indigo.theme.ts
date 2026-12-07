// The indigo theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in indigo.settings.json and the generated indigo.settings.ts;
// change them with `astryx experimental theme editor set indigo ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {indigoSettings} from './indigo.settings';

export const indigoTheme = defineTheme({
  extends: indigoSettings,
  name: 'indigo',
});
