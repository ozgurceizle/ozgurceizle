// The komur theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in komur.settings.json and the generated komur.settings.ts;
// change them with `astryx experimental theme editor set komur ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {komurSettings} from './komur.settings';

export const komurTheme = defineTheme({
  extends: komurSettings,
  name: 'komur',
});
