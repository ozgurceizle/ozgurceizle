// The nane theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in nane.settings.json and the generated nane.settings.ts;
// change them with `astryx experimental theme editor set nane ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {naneSettings} from './nane.settings';

export const naneTheme = defineTheme({
  extends: naneSettings,
  name: 'nane',
});
