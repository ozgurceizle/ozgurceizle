// The hafif theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in hafif.settings.json and the generated hafif.settings.ts;
// change them with `astryx experimental theme editor set hafif ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {hafifSettings} from './hafif.settings';

export const hafifTheme = defineTheme({
  extends: hafifSettings,
  name: 'hafif',
});
