// The kagit theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in kagit.settings.json and the generated kagit.settings.ts;
// change them with `astryx experimental theme editor set kagit ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {kagitSettings} from './kagit.settings';

export const kagitTheme = defineTheme({
  extends: kagitSettings,
  name: 'kagit',
});
