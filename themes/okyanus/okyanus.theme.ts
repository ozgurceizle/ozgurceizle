// The okyanus theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in okyanus.settings.json and the generated okyanus.settings.ts;
// change them with `astryx experimental theme editor set okyanus ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {okyanusSettings} from './okyanus.settings';

export const okyanusTheme = defineTheme({
  extends: okyanusSettings,
  name: 'okyanus',
});
