class IndexedDbStore {
  constructor(config) {
    this.config = config;
    this.db = null;
  }

  open() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.config.DB.NAME, this.config.DB.VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains(this.config.DB.STORES.KV)) {
          db.createObjectStore(this.config.DB.STORES.KV, { keyPath: 'key' });
        }

        if (!db.objectStoreNames.contains(this.config.DB.STORES.HISTORY)) {
          const history = db.createObjectStore(this.config.DB.STORES.HISTORY, { keyPath: 'id' });
          history.createIndex('timestamp', 'timestamp', { unique: false });
          history.createIndex('status', 'status', { unique: false });
          history.createIndex('resultCode', 'meta.resultCode', { unique: false });
          history.createIndex('identityKey', 'meta.identityKey', { unique: false });
        }

        if (!db.objectStoreNames.contains(this.config.DB.STORES.IDENTITIES)) {
          const identities = db.createObjectStore(this.config.DB.STORES.IDENTITIES, { keyPath: 'key' });
          identities.createIndex('kind', 'kind', { unique: false });
          identities.createIndex('lastSeen', 'lastSeen', { unique: false });
          identities.createIndex('status', 'status', { unique: false });
        }

        if (!db.objectStoreNames.contains(this.config.DB.STORES.URL_LINKS)) {
          db.createObjectStore(this.config.DB.STORES.URL_LINKS, { keyPath: 'urlKey' });
        }

        if (!db.objectStoreNames.contains(this.config.DB.STORES.TRANSFERS)) {
          const transfers = db.createObjectStore(this.config.DB.STORES.TRANSFERS, { keyPath: 'hash' });
          transfers.createIndex('timestamp', 'timestamp', { unique: false });
        }

        if (!db.objectStoreNames.contains(this.config.DB.STORES.LOGS)) {
          const logs = db.createObjectStore(this.config.DB.STORES.LOGS, {
            keyPath: 'logId',
            autoIncrement: true
          });
          logs.createIndex('timestamp', 'timestamp', { unique: false });
          logs.createIndex('level', 'level', { unique: false });
          logs.createIndex('component', 'component', { unique: false });
        }
      };

      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db.close();
        };
        resolve(this.db);
      };

      request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB'));
    });
  }

  _tx(storeNames, mode = 'readonly') {
    if (!this.db) throw new Error('IndexedDB not initialized');
    return this.db.transaction(storeNames, mode);
  }

  _promisifyRequest(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
    });
  }

  _promisifyTx(transaction) {
    return new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
    });
  }

  async getFromStore(storeName, key) {
    const tx = this._tx([storeName], 'readonly');
    const store = tx.objectStore(storeName);
    return this._promisifyRequest(store.get(key));
  }

  async getAllFromStore(storeName) {
    const tx = this._tx([storeName], 'readonly');
    const store = tx.objectStore(storeName);
    return this._promisifyRequest(store.getAll());
  }

  async putToStore(storeName, value) {
    const tx = this._tx([storeName], 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(value);
    await this._promisifyTx(tx);
    return true;
  }

  async addToStore(storeName, value) {
    const tx = this._tx([storeName], 'readwrite');
    const store = tx.objectStore(storeName);
    store.add(value);
    await this._promisifyTx(tx);
    return true;
  }

  async clearStore(storeName) {
    const tx = this._tx([storeName], 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    await this._promisifyTx(tx);
    return true;
  }

  async deleteFromStore(storeName, key) {
    const tx = this._tx([storeName], 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(key);
    await this._promisifyTx(tx);
    return true;
  }

  async getKv(key) {
    const entry = await this.getFromStore(this.config.DB.STORES.KV, key);
    return entry ? entry.value : undefined;
  }

  async setKv(key, value) {
    return this.putToStore(this.config.DB.STORES.KV, { key, value, updatedAt: Date.now() });
  }

  async removeKv(key) {
    return this.deleteFromStore(this.config.DB.STORES.KV, key);
  }

  async getAllKv() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.KV);
    const out = {};
    rows.forEach((row) => {
      out[row.key] = row.value;
    });
    return out;
  }

  async getHistoryArray() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.HISTORY);
    return rows.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  }

  async replaceHistoryArray(history) {
    const tx = this._tx([this.config.DB.STORES.HISTORY], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.HISTORY);
    store.clear();
    (history || []).forEach((item) => {
      if (item && item.id) store.put(item);
    });
    await this._promisifyTx(tx);
    return true;
  }

  async getTransfersObject() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.TRANSFERS);
    const out = {};
    rows.forEach((row) => {
      out[row.hash] = {
        timestamp: row.timestamp,
        source: row.source
      };
    });
    return out;
  }

  async replaceTransfersObject(transfers) {
    const tx = this._tx([this.config.DB.STORES.TRANSFERS], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.TRANSFERS);
    store.clear();
    Object.entries(transfers || {}).forEach(([hash, data]) => {
      store.put({ hash, ...(data || {}) });
    });
    await this._promisifyTx(tx);
    return true;
  }

  async getLogsArray() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.LOGS);
    return rows.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
  }

  async replaceLogsArray(logs) {
    const tx = this._tx([this.config.DB.STORES.LOGS], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.LOGS);
    store.clear();
    (logs || []).forEach((entry) => {
      const copy = { ...entry };
      delete copy.logId;
      store.add(copy);
    });
    await this._promisifyTx(tx);
    return true;
  }

  async appendLogs(logs) {
    if (!logs || logs.length === 0) return true;
    const tx = this._tx([this.config.DB.STORES.LOGS], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.LOGS);
    logs.forEach((entry) => {
      const copy = { ...entry };
      delete copy.logId;
      store.add(copy);
    });
    await this._promisifyTx(tx);
    return true;
  }

  async getIdentityRegistry() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.IDENTITIES);
    const identities = {};
    rows.forEach((row) => {
      identities[row.key] = row;
    });

    const schema = await this.getKv('identityRegistrySchema');
    const updatedAt = await this.getKv('identityRegistryUpdatedAt');

    return {
      schema: schema || this.config.SCHEMA.VERSION,
      identities,
      updatedAt: updatedAt || Date.now()
    };
  }

  async replaceIdentityRegistry(registry) {
    const tx = this._tx([this.config.DB.STORES.IDENTITIES], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.IDENTITIES);
    store.clear();
    const identities = registry?.identities || {};
    Object.values(identities).forEach((entry) => {
      if (entry?.key) store.put(entry);
    });
    await this._promisifyTx(tx);
    await this.setKv('identityRegistrySchema', registry?.schema || this.config.SCHEMA.VERSION);
    await this.setKv('identityRegistryUpdatedAt', registry?.updatedAt || Date.now());
    return true;
  }

  async getUrlLinksObject() {
    const rows = await this.getAllFromStore(this.config.DB.STORES.URL_LINKS);
    const out = {};
    rows.forEach((row) => {
      out[row.urlKey] = row.links || [];
    });
    return out;
  }

  async replaceUrlLinksObject(urlLinks) {
    const tx = this._tx([this.config.DB.STORES.URL_LINKS], 'readwrite');
    const store = tx.objectStore(this.config.DB.STORES.URL_LINKS);
    store.clear();
    Object.entries(urlLinks || {}).forEach(([urlKey, links]) => {
      store.put({ urlKey, links: links || [], updatedAt: Date.now() });
    });
    await this._promisifyTx(tx);
    return true;
  }

  async clearAllStores() {
    const stores = Object.values(this.config.DB.STORES);
    const tx = this._tx(stores, 'readwrite');
    stores.forEach((storeName) => tx.objectStore(storeName).clear());
    await this._promisifyTx(tx);
    return true;
  }

  async exportLegacyShape(config) {
    const kv = await this.getAllKv();
    const history = await this.getHistoryArray();
    const transfers = await this.getTransfersObject();
    const logs = await this.getLogsArray();
    const identityRegistry = await this.getIdentityRegistry();
    const urlLinks = await this.getUrlLinksObject();

    return {
      [config.STORAGE.KEYS.API_KEY]: kv.apiKey || null,
      [config.STORAGE.KEYS.SETTINGS]: kv.settings || config.DEFAULTS.SETTINGS,
      [config.STORAGE.KEYS.DOMAINS]: kv.domains || [],
      [config.STORAGE.KEYS.HISTORY]: history,
      [config.STORAGE.KEYS.TRANSFERS]: transfers,
      [config.STORAGE.KEYS.LOGS]: logs,
      [config.STORAGE.KEYS.IDENTITY_REGISTRY]: identityRegistry,
      [config.STORAGE.KEYS.URL_LINKS]: urlLinks,
      [config.SCHEMA.KEY]: kv.schemaVersion || config.SCHEMA.VERSION,
      _processingState: kv.processingState || null,
      migrationMeta: kv.migrationMeta || null
    };
  }

  async importFromLegacy(config, data) {
    const settings = data[config.STORAGE.KEYS.SETTINGS] || config.DEFAULTS.SETTINGS;

    await this.setKv('apiKey', data[config.STORAGE.KEYS.API_KEY] || null);
    await this.setKv('settings', settings);
    await this.setKv('domains', data[config.STORAGE.KEYS.DOMAINS] || []);
    await this.setKv('schemaVersion', data[config.SCHEMA.KEY] || config.SCHEMA.VERSION);

    if (data._processingState) {
      await this.setKv('processingState', data._processingState);
    }

    await this.replaceHistoryArray(data[config.STORAGE.KEYS.HISTORY] || []);
    await this.replaceTransfersObject(data[config.STORAGE.KEYS.TRANSFERS] || {});

    const baseLogs = data[config.STORAGE.KEYS.LOGS] || [];
    const forensicEvents = data[StorageRouter.LEGACY_FORENSIC_KEY] || [];
    const forensicAsLogs = forensicEvents.map((event) => ({
      timestamp: event.timestamp || Date.now(),
      level: 'INFO',
      component: 'Pipeline',
      message: event.stage ? `${event.stage}: ${event.decision || 'event'}` : 'Pipeline event',
      data: JSON.stringify(event),
      url: 'background'
    }));

    await this.replaceLogsArray([...baseLogs, ...forensicAsLogs]);

    const identityRegistry = data[config.STORAGE.KEYS.IDENTITY_REGISTRY] || {
      schema: config.SCHEMA.VERSION,
      identities: {},
      updatedAt: Date.now()
    };
    await this.replaceIdentityRegistry(identityRegistry);

    const urlLinks = data[config.STORAGE.KEYS.URL_LINKS] || {};
    await this.replaceUrlLinksObject(urlLinks);
  }
}

class ChromeStore {
  async get(keys) {
    return chrome.storage.local.get(keys);
  }

  async set(values) {
    return chrome.storage.local.set(values);
  }

  async remove(keys) {
    return chrome.storage.local.remove(keys);
  }

  async clear() {
    return chrome.storage.local.clear();
  }

  async getAll() {
    return chrome.storage.local.get(null);
  }

  async estimateUsage() {
    const all = await chrome.storage.local.get(null);
    const size = new Blob([JSON.stringify(all)]).size;
    return {
      mode: 'chrome',
      size,
      items: Object.keys(all).length
    };
  }
}

class StorageRouter {
  static LEGACY_FORENSIC_KEY = 'putio_forensic_events';

  constructor(config) {
    this.config = config;
    this.idb = new IndexedDbStore(config);
    this.chrome = new ChromeStore();
    this.mode = 'chrome';
    this.ready = false;
    this.initError = null;
    this.lastFallbackError = null;
  }

  async initialize() {
    try {
      await this.idb.open();
      await this.runMigrationIfNeeded();
      this.mode = 'indexeddb';
      this.ready = true;
      this.lastFallbackError = null;
      return true;
    } catch (error) {
      this.mode = 'chrome';
      this.ready = true;
      this.initError = error;
      return false;
    }
  }

  async runMigrationIfNeeded() {
    const migrationMeta = await this.idb.getKv('migrationMeta');
    if (migrationMeta) return;

    const legacy = await this.chrome.getAll();
    await this.idb.importFromLegacy(this.config, legacy);
    await this.idb.setKv('migrationMeta', {
      migratedAt: Date.now(),
      source: 'chrome.storage.local'
    });
  }

  async _fallback(methodName, args, error) {
    this.mode = 'chrome';
    this.lastFallbackError = error?.message || 'unknown';
    console.warn('[StorageRouter] Falling back to chrome storage', {
      method: methodName,
      reason: this.lastFallbackError
    });
    try {
      await this.chrome.set({
        _idbFallback: {
          timestamp: Date.now(),
          reason: this.lastFallbackError
        }
      });
    } catch (e) {
      // Ignore fallback marker failures.
    }
    return this.chrome[methodName](...args);
  }

  async get(keys) {
    if (this.mode !== 'indexeddb') {
      return this.chrome.get(keys);
    }

    try {
      return await this._idbGet(keys);
    } catch (error) {
      return this._fallback('get', [keys], error);
    }
  }

  async set(values) {
    if (this.mode !== 'indexeddb') {
      return this.chrome.set(values);
    }

    try {
      await this._idbSet(values);
      return true;
    } catch (error) {
      return this._fallback('set', [values], error);
    }
  }

  async remove(keys) {
    if (this.mode !== 'indexeddb') {
      return this.chrome.remove(keys);
    }

    try {
      await this._idbRemove(keys);
      return true;
    } catch (error) {
      return this._fallback('remove', [keys], error);
    }
  }

  async clear() {
    if (this.mode !== 'indexeddb') {
      return this.chrome.clear();
    }

    try {
      await this.idb.clearAllStores();
      return true;
    } catch (error) {
      return this._fallback('clear', [], error);
    }
  }

  async getAll() {
    if (this.mode !== 'indexeddb') {
      return this.chrome.getAll();
    }

    try {
      return this.idb.exportLegacyShape(this.config);
    } catch (error) {
      return this._fallback('getAll', [], error);
    }
  }

  async estimateUsage() {
    if (this.mode !== 'indexeddb') {
      return this.chrome.estimateUsage();
    }

    try {
      const data = await this.idb.exportLegacyShape(this.config);
      const size = new Blob([JSON.stringify(data)]).size;
      return {
        mode: 'indexeddb',
        size,
        items: Object.keys(data).length
      };
    } catch (error) {
      return this._fallback('estimateUsage', [], error);
    }
  }

  _isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  _normalizeKeys(keys) {
    if (keys === null || keys === undefined) return null;
    if (Array.isArray(keys)) return keys;
    if (typeof keys === 'string') return [keys];
    if (this._isObject(keys)) return Object.keys(keys);
    return [];
  }

  async _idbGet(keys) {
    const all = keys === null;
    const requested = this._normalizeKeys(keys);

    if (all) {
      return this.idb.exportLegacyShape(this.config);
    }

    const out = {};
    for (const key of requested) {
      const value = await this._readLogicalKey(key, this._isObject(keys) ? keys[key] : undefined);
      if (value !== undefined) out[key] = value;
    }
    return out;
  }

  async _readLogicalKey(key, defaultValue = undefined) {
    const K = this.config.STORAGE.KEYS;
    const schemaKey = this.config.SCHEMA.KEY;

    if (key === K.API_KEY) {
      const value = await this.idb.getKv('apiKey');
      return value !== undefined ? value : defaultValue;
    }

    if (key === K.SETTINGS) {
      const value = await this.idb.getKv('settings');
      return value !== undefined ? value : (defaultValue !== undefined ? defaultValue : this.config.DEFAULTS.SETTINGS);
    }

    if (key === K.DOMAINS) {
      const value = await this.idb.getKv('domains');
      return value !== undefined ? value : (defaultValue !== undefined ? defaultValue : []);
    }

    if (key === schemaKey) {
      const value = await this.idb.getKv('schemaVersion');
      return value !== undefined ? value : this.config.SCHEMA.VERSION;
    }

    if (key === '_processingState') {
      const value = await this.idb.getKv('processingState');
      return value !== undefined ? value : null;
    }

    if (key === K.HISTORY) {
      return this.idb.getHistoryArray();
    }

    if (key === K.TRANSFERS) {
      return this.idb.getTransfersObject();
    }

    if (key === K.LOGS) {
      return this.idb.getLogsArray();
    }

    if (key === K.IDENTITY_REGISTRY) {
      return this.idb.getIdentityRegistry();
    }

    if (key === K.URL_LINKS) {
      return this.idb.getUrlLinksObject();
    }

    if (key === StorageRouter.LEGACY_FORENSIC_KEY) {
      // Deprecated; represented as normal logs now.
      return [];
    }

    const value = await this.idb.getKv(key);
    return value !== undefined ? value : defaultValue;
  }

  async _idbSet(values) {
    const K = this.config.STORAGE.KEYS;
    const schemaKey = this.config.SCHEMA.KEY;

    for (const [key, value] of Object.entries(values || {})) {
      if (key === K.API_KEY) {
        await this.idb.setKv('apiKey', value);
        continue;
      }

      if (key === K.SETTINGS) {
        await this.idb.setKv('settings', value);
        continue;
      }

      if (key === K.DOMAINS) {
        await this.idb.setKv('domains', value);
        continue;
      }

      if (key === schemaKey) {
        await this.idb.setKv('schemaVersion', value);
        continue;
      }

      if (key === '_processingState') {
        await this.idb.setKv('processingState', value);
        continue;
      }

      if (key === K.HISTORY) {
        await this.idb.replaceHistoryArray(value);
        continue;
      }

      if (key === K.TRANSFERS) {
        await this.idb.replaceTransfersObject(value);
        continue;
      }

      if (key === K.LOGS) {
        await this.idb.replaceLogsArray(value);
        continue;
      }

      if (key === K.IDENTITY_REGISTRY) {
        await this.idb.replaceIdentityRegistry(value);
        continue;
      }

      if (key === K.URL_LINKS) {
        await this.idb.replaceUrlLinksObject(value);
        continue;
      }

      if (key === StorageRouter.LEGACY_FORENSIC_KEY) {
        const forensicAsLogs = (value || []).map((event) => ({
          timestamp: event.timestamp || Date.now(),
          level: 'INFO',
          component: 'Pipeline',
          message: event.stage ? `${event.stage}: ${event.decision || 'event'}` : 'Pipeline event',
          data: JSON.stringify(event),
          url: 'background'
        }));
        await this.idb.appendLogs(forensicAsLogs);
        continue;
      }

      await this.idb.setKv(key, value);
    }
  }

  async _idbRemove(keys) {
    const K = this.config.STORAGE.KEYS;
    const schemaKey = this.config.SCHEMA.KEY;
    const list = this._normalizeKeys(keys) || [];

    for (const key of list) {
      if (key === K.API_KEY) {
        await this.idb.removeKv('apiKey');
        continue;
      }
      if (key === K.SETTINGS) {
        await this.idb.removeKv('settings');
        continue;
      }
      if (key === K.DOMAINS) {
        await this.idb.removeKv('domains');
        continue;
      }
      if (key === schemaKey) {
        await this.idb.removeKv('schemaVersion');
        continue;
      }
      if (key === '_processingState') {
        await this.idb.removeKv('processingState');
        continue;
      }
      if (key === K.HISTORY) {
        await this.idb.clearStore(this.config.DB.STORES.HISTORY);
        continue;
      }
      if (key === K.TRANSFERS) {
        await this.idb.clearStore(this.config.DB.STORES.TRANSFERS);
        continue;
      }
      if (key === K.LOGS || key === StorageRouter.LEGACY_FORENSIC_KEY) {
        await this.idb.clearStore(this.config.DB.STORES.LOGS);
        continue;
      }
      if (key === K.IDENTITY_REGISTRY) {
        await this.idb.clearStore(this.config.DB.STORES.IDENTITIES);
        continue;
      }
      if (key === K.URL_LINKS) {
        await this.idb.clearStore(this.config.DB.STORES.URL_LINKS);
        continue;
      }

      await this.idb.removeKv(key);
    }
  }
}

if (typeof self !== 'undefined') {
  self.IndexedDbStore = IndexedDbStore;
  self.ChromeStore = ChromeStore;
  self.StorageRouter = StorageRouter;
}
