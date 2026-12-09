// The ozgurce theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in ozgurce.settings.json and the generated ozgurce.settings.ts;
// change them with `astryx experimental theme editor set ozgurce ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {ozgurceSettings} from './ozgurce.settings';

export const ozgurceTheme = defineTheme({
  extends: ozgurceSettings,
  name: 'ozgurce',
});
