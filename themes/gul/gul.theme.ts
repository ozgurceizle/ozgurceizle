// The gul theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in gul.settings.json and the generated gul.settings.ts;
// change them with `astryx experimental theme editor set gul ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {gulSettings} from './gul.settings';

export const gulTheme = defineTheme({
  extends: gulSettings,
  name: 'gul',
});
