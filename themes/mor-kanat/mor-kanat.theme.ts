// The mor-kanat theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in mor-kanat.settings.json and the generated mor-kanat.settings.ts;
// change them with `astryx experimental theme editor set mor-kanat ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {morKanatSettings} from './mor-kanat.settings';

export const morKanatTheme = defineTheme({
  extends: morKanatSettings,
  name: 'mor-kanat',
});
