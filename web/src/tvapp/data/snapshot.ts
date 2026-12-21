// Shared selectors are synchronous reads. Solid callers supply the reactive
// dependencies (catalog, profile and mutation signals).
export function useMemo<T>(read: () => T): T { return read(); }
export function useSyncExternalStore<T>(_subscribe: unknown, read: () => T): T { return read(); }

// Effect-based hooks cannot be used as snapshot readers.
export function useEffect(): never {
  throw new Error('TV ekranında Solid createEffect kullanın');
}
export {useEffect as useRef, useEffect as useState};
