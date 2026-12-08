import Module from 'module';

const store = new Map<string, string>();
let failSetItemPredicate: ((key: string, value: string) => boolean) | null = null;

export const mockAsyncStorage = {
  async getItem(key: string): Promise<string | null> {
    return store.has(key) ? store.get(key)! : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    if (failSetItemPredicate && failSetItemPredicate(key, value)) {
      throw new Error('QuotaExceededError: simulated storage limit');
    }
    store.set(key, value);
  },
  async removeItem(key: string): Promise<void> {
    store.delete(key);
  },
  async multiRemove(keys: string[]): Promise<void> {
    for (const k of keys) {
      store.delete(k);
    }
  },
  async clear(): Promise<void> {
    store.clear();
  },
  _reset(): void {
    store.clear();
    failSetItemPredicate = null;
  },
  _setFailOnSetItem(fn: ((key: string, value: string) => boolean) | null): void {
    failSetItemPredicate = fn;
  },
  _dump(): Record<string, string> {
    return Object.fromEntries(store.entries());
  },
};

const resolved = require.resolve('@react-native-async-storage/async-storage');
const mod = new Module(resolved);
mod.filename = resolved;
mod.loaded = true;
mod.exports = {
  __esModule: true,
  default: mockAsyncStorage,
};
require.cache[resolved] = mod;
