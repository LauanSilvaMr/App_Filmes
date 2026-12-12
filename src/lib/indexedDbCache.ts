// L4 Browser Cache using IndexedDB with TTL, LRU cap, and graceful fallback

interface CacheRecord<T = unknown> {
  key: string;
  value: T;
  createdAt: number;
  expiresAt: number;
  lastAccessAt: number;
}

const DB_NAME = 'lumina_play_l4_cache';
const STORE_NAME = 'entries';
const DB_VERSION = 1;
const MAX_ENTRIES = 300;

class IndexedDbL4Cache {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memFallback = new Map<string, CacheRecord>();
  private hits = 0;
  private misses = 0;

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = window.indexedDB.open(DB_NAME, DB_VERSION);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              db.createObjectStore(STORE_NAME, { keyPath: 'key' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  async get<T>(key: string): Promise<{ value: T; isStale: boolean } | null> {
    const now = Date.now();
    const mem = this.memFallback.get(key);
    if (mem) {
      mem.lastAccessAt = now;
      if (now <= mem.expiresAt) {
        this.hits++;
        return { value: mem.value as T, isStale: false };
      }
      if (now <= mem.expiresAt + 120_000) {
        this.hits++;
        return { value: mem.value as T, isStale: true };
      }
    }

    const db = await this.openDb();
    if (!db) {
      this.misses++;
      return null;
    }

    try {
      const record = await new Promise<CacheRecord<T> | undefined>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => resolve(req.result as CacheRecord<T> | undefined);
        req.onerror = () => resolve(undefined);
      });

      if (!record) {
        this.misses++;
        return null;
      }

      if (now > record.expiresAt + 300_000) {
        this.misses++;
        return null;
      }

      record.lastAccessAt = now;
      this.memFallback.set(key, record);
      this.hits++;
      return { value: record.value, isStale: now > record.expiresAt };
    } catch {
      this.misses++;
      return null;
    }
  }

  async set<T>(key: string, value: T, ttlSeconds = 300): Promise<void> {
    const now = Date.now();
    const record: CacheRecord<T> = {
      key,
      value,
      createdAt: now,
      expiresAt: now + ttlSeconds * 1000,
      lastAccessAt: now,
    };

    this.memFallback.set(key, record);
    if (this.memFallback.size > MAX_ENTRIES) {
      const oldest = this.memFallback.keys().next().value;
      if (oldest) this.memFallback.delete(oldest);
    }

    const db = await this.openDb();
    if (!db) return;

    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore quota errors cleanly
    }
  }

  async getOrSetSWR<T>(key: string, ttlSeconds: number, fetcher: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached && !cached.isStale) {
      return cached.value;
    }
    if (cached && cached.isStale) {
      void fetcher()
        .then((fresh) => this.set(key, fresh, ttlSeconds))
        .catch(() => {});
      return cached.value;
    }
    const fresh = await fetcher();
    void this.set(key, fresh, ttlSeconds);
    return fresh;
  }

  async clear(): Promise<void> {
    this.memFallback.clear();
    const db = await this.openDb();
    if (!db) return;
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {
      // Ignore
    }
  }

  getStats(): { hits: number; misses: number; hitRate: number; memEntries: number } {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? Math.round((this.hits / total) * 100) : 0,
      memEntries: this.memFallback.size,
    };
  }
}

export const l4Cache = new IndexedDbL4Cache();
