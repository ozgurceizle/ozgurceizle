// The yakut theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in yakut.settings.json and the generated yakut.settings.ts;
// change them with `astryx experimental theme editor set yakut ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {yakutSettings} from './yakut.settings';

export const yakutTheme = defineTheme({
  extends: yakutSettings,
  name: 'yakut',
});
