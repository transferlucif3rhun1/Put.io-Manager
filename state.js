/**
 * Put.io Manager - State Manager
 *
 * Centralized state management with:
 * - In-memory caching
 * - Mutex locks for all mutations
 * - Lock timeout to prevent deadlocks
 * - Debounced persistence to chrome.storage
 * - Schema migration support
 */
class StateManager {
    constructor() {
        this.state = {
            apiKey: null,
            history: [],
            settings: CONFIG.DEFAULTS.SETTINGS,
            domains: [],
            identityRegistry: { schema: CONFIG.SCHEMA.VERSION, identities: {}, updatedAt: Date.now() },
            urlLinks: {}
        };
        this.listeners = new Set();

        this.stateMutex = {
            locked: false,
            queue: []
        };

        this.historyIndex = new Map();
        this.normalizedDomains = new Set();
        this.lockTimeout = 5000;

        this.historyPersistTimer = null;
        this.historyPersistPromise = null;
        this.historyPersistResolver = null;
        this.historyPersistRejecter = null;
        this.historyDirty = false;
    }

    async _acquireLock() {
        return new Promise((resolve, reject) => {
            const timeoutId = setTimeout(() => {
                const index = this.stateMutex.queue.indexOf(wrappedResolve);
                if (index > -1) {
                    this.stateMutex.queue.splice(index, 1);
                }
                reject(new ExtensionError('Lock acquisition timeout', 'LOCK_TIMEOUT'));
            }, this.lockTimeout);

            const wrappedResolve = () => {
                clearTimeout(timeoutId);
                resolve();
            };

            if (!this.stateMutex.locked) {
                this.stateMutex.locked = true;
                clearTimeout(timeoutId);
                resolve();
            } else {
                this.stateMutex.queue.push(wrappedResolve);
            }
        });
    }

    _releaseLock() {
        const next = this.stateMutex.queue.shift();
        if (next) {
            next();
        } else {
            this.stateMutex.locked = false;
        }
    }

    _rebuildHistoryIndex() {
        this.historyIndex = new Map(
            this.state.history.map((item, index) => [item.id, index])
        );
    }

    _rebuildDomainCache() {
        this.normalizedDomains = new Set(
            this.state.domains.map(d => Validators.normalizeDomain(d)).filter(Boolean)
        );
    }

    async _migrateToV2(storage) {
        Logger.info('State', 'Running schema migration to v2');

        const migratedRegistry = storage[CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY] || {
            schema: CONFIG.SCHEMA.VERSION,
            identities: {},
            updatedAt: Date.now()
        };
        const migratedLinks = storage[CONFIG.STORAGE.KEYS.URL_LINKS] || {};
        const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
        const history = storage[CONFIG.STORAGE.KEYS.HISTORY] || [];

        const ensureIdentity = (identityKey, kind, meta = {}) => {
            if (!identityKey) return;
            const now = Date.now();
            const existing = migratedRegistry.identities[identityKey] || {
                key: identityKey,
                kind,
                firstSeen: meta.timestamp || now,
                linkedKeys: []
            };

            const linked = new Set(existing.linkedKeys || []);
            (meta.linkedKeys || []).forEach((k) => linked.add(k));

            migratedRegistry.identities[identityKey] = {
                ...existing,
                key: identityKey,
                kind: existing.kind || kind,
                source: meta.source || existing.source || 'migration',
                status: meta.status || existing.status || 'success',
                firstSeen: existing.firstSeen || meta.timestamp || now,
                lastSeen: meta.timestamp || existing.lastSeen || now,
                linkedKeys: Array.from(linked)
            };
        };

        for (const [hash, data] of Object.entries(transfers)) {
            const normalized = Utils.normalizeInfoHash(hash);
            if (!normalized) continue;
            ensureIdentity(`ih:${normalized}`, 'magnet', {
                timestamp: data?.timestamp,
                source: data?.source || 'legacy_transfers',
                status: 'success'
            });
        }

        for (const item of history) {
            if (item.status !== 'success') continue;
            const linkedKeys = [];

            const magnetHashFromValue = Utils.extractMagnetHash(item.value || '');
            const magnetHashFromMeta = Utils.normalizeInfoHash(item.meta?.hash || '');
            const magnetHash = magnetHashFromMeta || magnetHashFromValue;

            let urlKey = null;
            if (item.value && !magnetHash) {
                const hashedUrl = await Utils.hashUrl(item.value);
                if (hashedUrl) {
                    urlKey = hashedUrl.key;
                    ensureIdentity(urlKey, 'url', {
                        timestamp: item.timestamp,
                        source: item.source || 'legacy_history',
                        status: 'success'
                    });
                }
            }

            if (magnetHash) {
                const ihKey = `ih:${magnetHash}`;
                ensureIdentity(ihKey, 'magnet', {
                    timestamp: item.timestamp,
                    source: item.source || 'legacy_history',
                    status: item.meta?.isDuplicate ? 'duplicate' : 'success',
                    linkedKeys: urlKey ? [urlKey] : []
                });
                linkedKeys.push(ihKey);
            }

            if (urlKey && linkedKeys.length > 0) {
                const existingLinks = new Set(migratedLinks[urlKey] || []);
                linkedKeys.forEach(key => existingLinks.add(key));
                migratedLinks[urlKey] = Array.from(existingLinks);

                ensureIdentity(urlKey, 'url', {
                    timestamp: item.timestamp,
                    source: item.source || 'legacy_history',
                    linkedKeys
                });
            }
        }

        migratedRegistry.schema = CONFIG.SCHEMA.VERSION;
        migratedRegistry.updatedAt = Date.now();

        await chrome.storage.local.set({
            [CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY]: migratedRegistry,
            [CONFIG.STORAGE.KEYS.URL_LINKS]: migratedLinks,
            [CONFIG.SCHEMA.KEY]: CONFIG.SCHEMA.VERSION
        });

        Logger.info('State', 'Schema migration complete', {
            identities: Object.keys(migratedRegistry.identities || {}).length,
            urlLinks: Object.keys(migratedLinks || {}).length
        });
    }

    async initialize() {
        let storage = await chrome.storage.local.get([
            CONFIG.STORAGE.KEYS.API_KEY,
            CONFIG.STORAGE.KEYS.HISTORY,
            CONFIG.STORAGE.KEYS.SETTINGS,
            CONFIG.STORAGE.KEYS.DOMAINS,
            CONFIG.STORAGE.KEYS.TRANSFERS,
            CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY,
            CONFIG.STORAGE.KEYS.URL_LINKS,
            CONFIG.SCHEMA.KEY
        ]);

        const schemaVersion = storage[CONFIG.SCHEMA.KEY] || 1;
        if (schemaVersion < CONFIG.SCHEMA.VERSION) {
            await this._migrateToV2(storage);
            storage = await chrome.storage.local.get([
                CONFIG.STORAGE.KEYS.API_KEY,
                CONFIG.STORAGE.KEYS.HISTORY,
                CONFIG.STORAGE.KEYS.SETTINGS,
                CONFIG.STORAGE.KEYS.DOMAINS,
                CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY,
                CONFIG.STORAGE.KEYS.URL_LINKS
            ]);
        }

        this.state.apiKey = storage[CONFIG.STORAGE.KEYS.API_KEY] || null;
        this.state.history = storage[CONFIG.STORAGE.KEYS.HISTORY] || [];
        this.state.settings = { ...CONFIG.DEFAULTS.SETTINGS, ...storage[CONFIG.STORAGE.KEYS.SETTINGS] };
        this.state.domains = storage[CONFIG.STORAGE.KEYS.DOMAINS] || [];
        this.state.identityRegistry = storage[CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY] || {
            schema: CONFIG.SCHEMA.VERSION,
            identities: {},
            updatedAt: Date.now()
        };
        this.state.urlLinks = storage[CONFIG.STORAGE.KEYS.URL_LINKS] || {};

        this._rebuildHistoryIndex();
        this._rebuildDomainCache();

        Logger.info('State', 'Initialized', {
            historyCount: this.state.history.length,
            domains: this.state.domains.length,
            identities: Object.keys(this.state.identityRegistry.identities || {}).length
        });
    }

    getApiKey() {
        return this.state.apiKey;
    }

    getHistory() {
        return this.state.history;
    }

    getSettings() {
        return this.state.settings;
    }

    getDomains() {
        return this.state.domains;
    }

    getNormalizedDomains() {
        return this.normalizedDomains;
    }

    getHistoryIndex() {
        return this.historyIndex;
    }

    getIdentityRegistry() {
        return this.state.identityRegistry;
    }

    getUrlLinks() {
        return this.state.urlLinks;
    }

    async setApiKey(key) {
        await this._acquireLock();
        try {
            this.state.apiKey = key;
            await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.API_KEY]: key });
            this.notifyListeners('apiKey');
        } finally {
            this._releaseLock();
        }
    }

    _ensureHistoryPersistPromise() {
        if (this.historyPersistPromise) return;
        this.historyPersistPromise = new Promise((resolve, reject) => {
            this.historyPersistResolver = resolve;
            this.historyPersistRejecter = reject;
        });
    }

    _resolveHistoryPersistPromise(error = null) {
        if (!this.historyPersistPromise) return;
        if (error) {
            this.historyPersistRejecter?.(error);
        } else {
            this.historyPersistResolver?.();
        }
        this.historyPersistPromise = null;
        this.historyPersistResolver = null;
        this.historyPersistRejecter = null;
    }

    _scheduleHistoryPersist() {
        this.historyDirty = true;
        this._ensureHistoryPersistPromise();

        if (this.historyPersistTimer) return;

        this.historyPersistTimer = setTimeout(async () => {
            this.historyPersistTimer = null;
            if (!this.historyDirty) {
                this._resolveHistoryPersistPromise();
                return;
            }

            this.historyDirty = false;
            try {
                await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.HISTORY]: this.state.history });
                this._resolveHistoryPersistPromise();
            } catch (error) {
                this._resolveHistoryPersistPromise(error);
                Logger.error('StateManager', 'Failed to persist history', error);
            }
        }, CONFIG.TIMERS.STORAGE_PERSIST_DELAY || 1000);
    }

    async persistHistory(immediate = false) {
        if (immediate) {
            if (this.historyPersistTimer) {
                clearTimeout(this.historyPersistTimer);
                this.historyPersistTimer = null;
            }
            this.historyDirty = false;
            await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.HISTORY]: this.state.history });
            this._resolveHistoryPersistPromise();
            return;
        }

        this._scheduleHistoryPersist();
    }

    async flushHistoryPersistence() {
        if (this.historyDirty) {
            await this.persistHistory(true);
            return;
        }

        if (this.historyPersistPromise) {
            await this.historyPersistPromise;
        }
    }

    async addHistoryItem(item) {
        await this._acquireLock();
        try {
            const newItem = {
                ...item,
                timestamp: Date.now()
            };

            this.state.history.unshift(newItem);

            this.historyIndex.forEach((idx, id) => {
                this.historyIndex.set(id, idx + 1);
            });
            this.historyIndex.set(newItem.id, 0);

            if (this.state.history.length > CONFIG.LIMITS.HISTORY_ITEMS) {
                const removed = this.state.history.pop();
                this.historyIndex.delete(removed.id);
            }

            this.persistHistory(false);
            this.notifyListeners('history');
            Logger.debug('StateManager', 'History item added', { total: this.state.history.length });
        } finally {
            this._releaseLock();
        }
    }

    async updateHistoryItem(id, updates) {
        await this._acquireLock();
        try {
            const index = this.historyIndex.get(id);
            if (index !== undefined) {
                const existingMeta = this.state.history[index].meta || {};
                const mergedMeta = updates.meta
                    ? { ...existingMeta, ...updates.meta }
                    : existingMeta;

                this.state.history[index] = {
                    ...this.state.history[index],
                    ...updates,
                    meta: mergedMeta
                };
                this.persistHistory(false);
                this.notifyListeners('history');
            }
        } finally {
            this._releaseLock();
        }
    }

    async updateSettings(newSettings) {
        await this._acquireLock();
        try {
            const previousSettings = { ...this.state.settings };
            this.state.settings = { ...this.state.settings, ...newSettings };
            await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.SETTINGS]: this.state.settings });
            Logger.debug('StateManager', 'Settings updated', {
                previous: previousSettings,
                new: newSettings,
                merged: this.state.settings
            });
            this.notifyListeners('settings');

            if (typeof newSettings.retentionDays === 'number' &&
                newSettings.retentionDays !== previousSettings.retentionDays) {
                Utils.cleanExpiredTransfers().catch(() => { });
                Utils.cleanExpiredIdentityRegistry().catch(() => { });
            }
        } finally {
            this._releaseLock();
        }
    }

    async updateDomains(domains) {
        await this._acquireLock();
        try {
            this.state.domains = domains;
            this._rebuildDomainCache();
            await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.DOMAINS]: domains });
            Logger.debug('StateManager', 'Domains updated', { count: domains.length });
            this.notifyListeners('domains');
        } finally {
            this._releaseLock();
        }
    }

    subscribe(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    notifyListeners(changeType) {
        this.listeners.forEach(listener => {
            try {
                listener(this.state, changeType);
            } catch (e) {
                Logger.error('StateManager', 'Listener error', e);
            }
        });
    }
}
