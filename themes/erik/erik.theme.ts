// The erik theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in erik.settings.json and the generated erik.settings.ts;
// change them with `astryx experimental theme editor set erik ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {erikSettings} from './erik.settings';

export const erikTheme = defineTheme({
  extends: erikSettings,
  name: 'erik',
});
