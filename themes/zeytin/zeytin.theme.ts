// The zeytin theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in zeytin.settings.json and the generated zeytin.settings.ts;
// change them with `astryx experimental theme editor set zeytin ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {zeytinSettings} from './zeytin.settings';

export const zeytinTheme = defineTheme({
  extends: zeytinSettings,
  name: 'zeytin',
});
