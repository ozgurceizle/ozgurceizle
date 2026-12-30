import {createSignal} from 'solid-js';
import type * as Sync from '../../esitle/esitleme';

/** Hesap kodu ağırdır; ayarlarda Hesap açılana dek yüklenmez. */
const [sync, setSync] = createSignal<typeof Sync>();
const [account, setAccount] = createSignal<Sync.EsitlemeDurumu>();
export {account, sync};

let loading: Promise<void> | undefined;
export function loadAccount(): Promise<void> {
  return loading ??= import('../../esitle/esitleme').then(module => {
    setSync(() => module);
    setAccount(module.anlik());
    module.dinle(() => setAccount(module.anlik()));
    return module.basla();
  }).catch(error => {
    loading = undefined;
    throw error;
  });
}
