// The buz theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in buz.settings.json and the generated buz.settings.ts;
// change them with `astryx experimental theme editor set buz ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {buzSettings} from './buz.settings';

export const buzTheme = defineTheme({
  extends: buzSettings,
  name: 'buz',
});
