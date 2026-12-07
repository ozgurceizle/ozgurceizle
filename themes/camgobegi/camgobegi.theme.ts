// The camgobegi theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in camgobegi.settings.json and the generated camgobegi.settings.ts;
// change them with `astryx experimental theme editor set camgobegi ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {camgobegiSettings} from './camgobegi.settings';

export const camgobegiTheme = defineTheme({
  extends: camgobegiSettings,
  name: 'camgobegi',
});
