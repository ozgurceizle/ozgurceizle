import {createRoot, createSignal} from 'solid-js';
import {describe, expect, it, vi} from 'vitest';
import {createResource} from './resource';

// Node koşulunda solid-js tepkimesiz sunucu sürümüne çözülür; burada tarayıcı sürümü gerekir.
vi.mock('solid-js', async () => await import('../../../../node_modules/solid-js/dist/solid.js' as string));

const tick = () => new Promise(resolve => setTimeout(resolve));

describe('createResource', () => {
  it('yüklenirken eski değeri korur ve geç gelen yanıtı atar', async () => {
    const waiting: Record<string, (v: string) => void> = {};
    const [key, setKey] = createSignal('a');
    const {data, dispose} = createRoot(dispose => {
      const [data] = createResource(key, k => new Promise<string>(resolve => { waiting[k] = resolve; }));
      return {data, dispose};
    });
    expect(data.loading).toBe(true);
    waiting.a!('A');
    await tick();
    expect([data(), data.loading]).toEqual(['A', false]);
    setKey('b');
    setKey('c');
    expect([data(), data.loading]).toEqual(['A', true]);
    waiting.c!('C');
    waiting.b!('B');
    await tick();
    expect(data()).toBe('C');
    dispose();
  });

  it('hata okurken fırlatmaz, yeniden denenince temizlenir', async () => {
    let fail = true;
    const {data, refetch, dispose} = createRoot(dispose => {
      const [data, {refetch}] = createResource(async () => {
        if (fail) throw new Error('ağ');
        return 1;
      });
      return {data, refetch, dispose};
    });
    await tick();
    expect(data()).toBeUndefined();
    expect(data.error).toBeInstanceOf(Error);
    fail = false;
    refetch();
    await tick();
    expect([data(), data.error]).toEqual([1, undefined]);
    dispose();
  });

  it('kaynak false iken istek atmaz', () => {
    let calls = 0;
    createRoot(dispose => {
      createResource(() => false as const, () => ++calls);
      dispose();
    });
    expect(calls).toBe(0);
  });
});
