import {createSignal} from 'solid-js';
import type * as Sync from '../../esitle/esitleme';

/** Hesap kodu ağırdır; ayarlarda Hesap açılana dek yüklenmez. */
const [sync, setSync] = createSignal<typeof Sync>();
const [account, setAccount] = createSignal<Sync.EsitlemeDurumu>();
export {account, sync};

let loading: Promise<typeof Sync> | undefined;
/** Her çağrıda açılışı yeniden ister: öteki pencere kapandıysa hesap şimdi açılabilir. */
export async function loadAccount(): Promise<void> {
  loading ??= import('../../esitle/esitleme').then(module => {
    setSync(() => module);
    setAccount(module.anlik());
    module.dinle(() => setAccount(module.anlik()));
    return module;
  }).catch(error => {
    loading = undefined;
    throw error;
  });
  return (await loading).basla();
}
