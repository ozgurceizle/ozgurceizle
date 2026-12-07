// The zumrut theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in zumrut.settings.json and the generated zumrut.settings.ts;
// change them with `astryx experimental theme editor set zumrut ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {zumrutSettings} from './zumrut.settings';

export const zumrutTheme = defineTheme({
  extends: zumrutSettings,
  name: 'zumrut',
});
