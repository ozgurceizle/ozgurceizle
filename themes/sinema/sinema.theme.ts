// The sinema theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in sinema.settings.json and the generated sinema.settings.ts;
// change them with `astryx experimental theme editor set sinema ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {sinemaSettings} from './sinema.settings';

export const sinemaTheme = defineTheme({
  extends: sinemaSettings,
  name: 'sinema',
});
