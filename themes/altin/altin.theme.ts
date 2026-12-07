// The altin theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in altin.settings.json and the generated altin.settings.ts;
// change them with `astryx experimental theme editor set altin ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {altinSettings} from './altin.settings';

export const altinTheme = defineTheme({
  extends: altinSettings,
  name: 'altin',
});
