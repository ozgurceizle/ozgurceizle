// The safir theme. `astryx experimental theme editor` wrote this file once and never changes it again.
// The checked settings live in safir.settings.json and the generated safir.settings.ts;
// change them with `astryx experimental theme editor set safir ...`. Add your own changes below: they win over the settings.
import {defineTheme} from '@astryxdesign/core/theme';
import {safirSettings} from './safir.settings';

export const safirTheme = defineTheme({
  extends: safirSettings,
  name: 'safir',
});
