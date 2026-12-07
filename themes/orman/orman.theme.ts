// The orman theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in orman.settings.json and the generated orman.settings.ts;
// change them with `astryx experimental theme editor set orman ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {ormanSettings} from './orman.settings';

export const ormanTheme = defineTheme({
  extends: ormanSettings,
  name: 'orman',
});
