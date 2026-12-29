import {batch, createComputed, createSignal, onCleanup, untrack} from 'solid-js';

/**
 * Solid'in createResource'unun Suspense'e dokunmayan karşılığı. Yerleşik sürüm,
 * yüklenen veri her okunduğunda en yakın Suspense'i yedeğe düşürüyor; TV kabuğu
 * tek Suspense içinde olduğundan kartlar arasında gezerken bütün ekran
 * "Açılıyor…" yazısına dönüyordu. Burada eski ekran durur, `loading` okunur.
 */
export interface Resource<T> {
  (): T | undefined;
  readonly loading: boolean;
  readonly error: unknown;
}
export interface FetchInfo { refetching: boolean }
type Loaded<T> = [Resource<T>, {refetch: () => void}];

export function createResource<T>(fetcher: (key: true, info: FetchInfo) => T | Promise<T>): Loaded<T>;
export function createResource<S, T>(source: () => S | false | null | undefined, fetcher: (key: S, info: FetchInfo) => T | Promise<T>): Loaded<T>;
export function createResource<S, T>(first: unknown, second?: unknown): Loaded<T> {
  const fetcher = (second ?? first) as (key: S, info: FetchInfo) => T | Promise<T>;
  const source = (second ? first : () => true) as () => S | false | null | undefined;
  const [value, setValue] = createSignal<T>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<unknown>();
  let run = 0;
  function settle(id: number, next: T | undefined, failure?: unknown) {
    if (id !== run) return;
    batch(() => {
      if (failure === undefined) setValue(() => next);
      setError(() => failure);
      setLoading(false);
    });
  }
  function load(key: S | false | null | undefined, refetching: boolean) {
    const id = ++run;
    if (key === null || key === undefined || key === false) {
      setLoading(false);
      return;
    }
    batch(() => { setLoading(true); setError(undefined); });
    untrack(() => {
      try {
        void Promise.resolve(fetcher(key, {refetching}))
          .then(next => settle(id, next), reason => settle(id, undefined, reason ?? new Error('Yüklenemedi')));
      } catch (reason) { settle(id, undefined, reason); }
    });
  }
  createComputed(() => load(source(), false));
  onCleanup(() => { run++; });
  const read = (() => value()) as Resource<T>;
  Object.defineProperties(read, {loading: {get: loading}, error: {get: error}});
  return [read, {refetch: () => load(untrack(source), true)}];
}
