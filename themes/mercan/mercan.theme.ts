// The mercan theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in mercan.settings.json and the generated mercan.settings.ts;
// change them with `astryx experimental theme editor set mercan ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {mercanSettings} from './mercan.settings';

export const mercanTheme = defineTheme({
  extends: mercanSettings,
  name: 'mercan',
});
