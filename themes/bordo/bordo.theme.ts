// The bordo theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in bordo.settings.json and the generated bordo.settings.ts;
// change them with `astryx experimental theme editor set bordo ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {bordoSettings} from './bordo.settings';

export const bordoTheme = defineTheme({
  extends: bordoSettings,
  name: 'bordo',
});
