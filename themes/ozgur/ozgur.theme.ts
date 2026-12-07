// The ozgur theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in ozgur.settings.json and the generated ozgur.settings.ts;
// change them with `astryx experimental theme editor set ozgur ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {ozgurSettings} from './ozgur.settings';

export const ozgurTheme = defineTheme({
  extends: ozgurSettings,
  name: 'ozgur',
});
