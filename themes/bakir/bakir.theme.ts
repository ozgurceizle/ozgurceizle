// The bakir theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in bakir.settings.json and the generated bakir.settings.ts;
// change them with `astryx experimental theme editor set bakir ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {bakirSettings} from './bakir.settings';

export const bakirTheme = defineTheme({
  extends: bakirSettings,
  name: 'bakir',
});
