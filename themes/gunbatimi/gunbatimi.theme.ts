// The gunbatimi theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in gunbatimi.settings.json and the generated gunbatimi.settings.ts;
// change them with `astryx experimental theme editor set gunbatimi ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {gunbatimiSettings} from './gunbatimi.settings';

export const gunbatimiTheme = defineTheme({
  extends: gunbatimiSettings,
  name: 'gunbatimi',
});
