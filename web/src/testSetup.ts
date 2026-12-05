/**
 * Testlerde bellekte duran bir `localStorage`: Node'un kendi (dosya isteyen) deposu
 * jsdom'unkinin önüne geçebiliyor; sürümden bağımsız, her testte temizlenebilir bir depo.
 */
class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }
}

const storage = new MemoryStorage();
Object.defineProperty(window, 'localStorage', {value: storage, configurable: true});
Object.defineProperty(globalThis, 'localStorage', {value: storage, configurable: true});
