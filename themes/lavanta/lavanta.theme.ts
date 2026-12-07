// The lavanta theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in lavanta.settings.json and the generated lavanta.settings.ts;
// change them with `astryx experimental theme editor set lavanta ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {lavantaSettings} from './lavanta.settings';

export const lavantaTheme = defineTheme({
  extends: lavantaSettings,
  name: 'lavanta',
});
