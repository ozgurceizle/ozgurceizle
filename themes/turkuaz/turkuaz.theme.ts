// The turkuaz theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in turkuaz.settings.json and the generated turkuaz.settings.ts;
// change them with `astryx experimental theme editor set turkuaz ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {turkuazSettings} from './turkuaz.settings';

export const turkuazTheme = defineTheme({
  extends: turkuazSettings,
  name: 'turkuaz',
});
