class ExtensionError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'ExtensionError';
    this.code = code;
    this.details = details;
    this.timestamp = Date.now();
  }
}

class Logger {
  static levels = {
    ERROR: 0,
    WARN: 1,
    INFO: 2,
    DEBUG: 3
  };

  // Batching for log persistence (reduces storage writes)
  static pendingLogs = [];
  static flushTimeout = null;

  static currentLevel = Logger.levels.INFO;

  static async log(level, component, message, data = null) {
    if (!this.isValidContext()) return;

    const levelValue = this.levels[level];
    if (levelValue === undefined || levelValue > this.currentLevel) return;

    const entry = {
      timestamp: Date.now(),
      level,
      component,
      message,
      data: this.sanitizeData(data),
      url: this.getCurrentUrl()
    };

    this.consoleLog(level, component, message, data);

    try {
      await this.persistLog(entry);
    } catch (error) {
      console.error('Logger persistence failed:', error);
    }
  }

  static consoleLog(level, component, message, data) {
    const formatted = `[${component}] ${message}`;
    const consoleMethod = level.toLowerCase();

    if (typeof console[consoleMethod] === 'function') {
      if (data !== null && data !== undefined) {
        console[consoleMethod](formatted, data);
      } else {
        console[consoleMethod](formatted);
      }
    } else {
      if (data !== null && data !== undefined) {
        console.log(`[${level}]`, formatted, data);
      } else {
        console.log(`[${level}]`, formatted);
      }
    }
  }

  static async persistLog(entry) {
    // Queue the log entry instead of writing immediately
    this.pendingLogs.push(entry);

    // Schedule a flush if not already scheduled
    if (!this.flushTimeout) {
      this.flushTimeout = setTimeout(() => this.flushLogs(), 1000);
    }
  }

  static async flushLogs() {
    this.flushTimeout = null;
    if (this.pendingLogs.length === 0) return;

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.LOGS]);
      const logs = storage[CONFIG.STORAGE.KEYS.LOGS] || [];

      logs.push(...this.pendingLogs);
      this.pendingLogs = [];

      // Trim to max if needed
      if (logs.length > CONFIG.STORAGE.MAX_LOGS) {
        logs.splice(0, logs.length - CONFIG.STORAGE.MAX_LOGS);
      }

      await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.LOGS]: logs });
    } catch (error) {
      console.error('Logger flush failed:', error);
    }
  }

  static sanitizeData(data) {
    if (data === null || data === undefined) return null;

    try {
      if (data instanceof Error) {
        return {
          name: data.name,
          message: data.message,
          stack: data.stack?.substring(0, 500)
        };
      }

      const str = typeof data === 'string' ? data : JSON.stringify(data);
      return str.length > 500 ? str.substring(0, 497) + '...' : str;
    } catch {
      return '[Non-serializable]';
    }
  }

  static getCurrentUrl() {
    if (typeof window !== 'undefined' && window.location) {
      return window.location.href;
    }
    return 'background';
  }

  static isValidContext() {
    return typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.id;
  }

  static error(component, message, data) {
    return this.log('ERROR', component, message, data);
  }

  static warn(component, message, data) {
    return this.log('WARN', component, message, data);
  }

  static info(component, message, data) {
    return this.log('INFO', component, message, data);
  }

  static debug(component, message, data) {
    return this.log('DEBUG', component, message, data);
  }

  static async getLogs() {
    try {
      // Flush any pending logs before reading
      if (this.pendingLogs.length > 0) {
        await this.flushLogs();
      }
      const result = await chrome.storage.local.get(CONFIG.STORAGE.KEYS.LOGS);
      return result[CONFIG.STORAGE.KEYS.LOGS] || [];
    } catch (e) {
      return [];
    }
  }

  static async clearLogs() {
    if (!this.isValidContext()) return;

    await chrome.storage.local.set({
      [CONFIG.STORAGE.KEYS.LOGS]: []
    });

    this.info('Logger', 'Logs cleared');
  }

  static setLevel(level) {
    if (this.levels[level] !== undefined) {
      this.currentLevel = this.levels[level];
      this.info('Logger', `Log level set to ${level}`);
    }
  }
}

class Validators {
  static magnet(link) {
    if (!link || typeof link !== 'string') {
      return { valid: false, error: 'Invalid input type' };
    }

    // Extract hash from magnet link (supports both 40-char hex and 32-char Base32)
    const match = link.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
    if (!match) {
      return { valid: false, error: 'Invalid magnet format' };
    }

    const hash = Utils.normalizeInfoHash(match[1]);
    if (!hash) {
      return { valid: false, error: 'Invalid magnet hash' };
    }

    return { valid: true, hash };
  }

  static domain(input) {
    if (!input || typeof input !== 'string') {
      return { valid: false, error: 'Invalid input type' };
    }

    const normalized = this.normalizeDomain(input);
    if (!normalized) {
      return { valid: false, error: 'Cannot normalize domain' };
    }

    if (normalized.length > CONFIG.LIMITS.MAX_DOMAIN_LENGTH) {
      return { valid: false, error: 'Domain too long' };
    }

    if (!CONFIG.REGEX.DOMAIN.test(normalized)) {
      return { valid: false, error: 'Invalid domain format' };
    }

    return { valid: true, normalized };
  }

  static url(url) {
    if (!url || typeof url !== 'string') {
      return { valid: false, error: 'Invalid input type' };
    }

    if (url.length > CONFIG.LIMITS.MAX_URL_LENGTH) {
      return { valid: false, error: 'URL too long' };
    }

    try {
      const parsed = new URL(url);

      if (!['http:', 'https:'].includes(parsed.protocol)) {
        return { valid: false, error: 'Invalid protocol' };
      }

      return { valid: true, parsed };

    } catch {
      return { valid: false, error: 'Invalid URL format' };
    }
  }

  static apiKey(key) {
    if (!key || typeof key !== 'string') {
      return { valid: false, error: 'Invalid input type' };
    }

    const trimmedKey = key.trim();

    if (trimmedKey.length < CONFIG.LIMITS.MIN_API_KEY_LENGTH) {
      return { valid: false, error: 'API key too short' };
    }

    if (!CONFIG.REGEX.API_KEY.test(trimmedKey)) {
      return { valid: false, error: 'Invalid API key format' };
    }

    return { valid: true, key: trimmedKey };
  }

  static normalizeDomain(input) {
    if (!input) return null;

    try {
      return input
        .trim()
        .toLowerCase()
        .replace(/^(https?:\/\/)?(www\.)?/, '')
        .split('/')[0]
        .split(':')[0]
        .split('?')[0]
        .split('#')[0];
    } catch {
      return null;
    }
  }
}

/**
 * Circuit Breaker Pattern
 * Prevents cascading failures by stopping requests to failing services
 */
class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold || 5;
    this.resetTimeout = options.resetTimeout || 60000;
    this.state = 'CLOSED'; // CLOSED, OPEN, HALF_OPEN
    this.failures = 0;
    this.lastFailure = 0;
    this.successCount = 0;
  }

  async execute(fn) {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailure > this.resetTimeout) {
        this.state = 'HALF_OPEN';
        Logger.info('CircuitBreaker', 'Entering HALF_OPEN state');
      } else {
        throw new ExtensionError('Service temporarily unavailable', 'CIRCUIT_OPEN');
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  onSuccess() {
    this.failures = 0;
    if (this.state === 'HALF_OPEN') {
      this.successCount++;
      if (this.successCount >= 3) {
        this.state = 'CLOSED';
        this.successCount = 0;
        Logger.info('CircuitBreaker', 'Circuit recovered to CLOSED state');
      }
    }
  }

  onFailure() {
    this.failures++;
    this.lastFailure = Date.now();
    
    if (this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
      this.successCount = 0;
      Logger.warn('CircuitBreaker', 'Circuit re-opened from HALF_OPEN');
    } else if (this.failures >= this.failureThreshold) {
      this.state = 'OPEN';
      Logger.warn('CircuitBreaker', 'Circuit opened due to failures', {
        failures: this.failures,
        threshold: this.failureThreshold
      });
    }
  }

  reset() {
    this.failures = 0;
    this.state = 'CLOSED';
    this.lastFailure = 0;
    this.successCount = 0;
    Logger.info('CircuitBreaker', 'Circuit manually reset');
  }

  getState() {
    return {
      state: this.state,
      failures: this.failures,
      lastFailure: this.lastFailure
    };
  }
}

/**
 * Request Deduplicator
 * Prevents duplicate in-flight requests
 */
class RequestDeduplicator {
  constructor() {
    this.pending = new Map();
    this.maxPending = 100;
  }

  async dedupe(key, fn) {
    // Check if request is already in flight
    if (this.pending.has(key)) {
      Logger.debug('RequestDeduplicator', 'Reusing in-flight request', { key: key.substring(0, 50) });
      return this.pending.get(key);
    }

    // Clean old entries if too many pending
    if (this.pending.size > this.maxPending) {
      this.pending.clear();
    }

    const promise = fn().finally(() => {
      this.pending.delete(key);
    });

    this.pending.set(key, promise);
    return promise;
  }

  has(key) {
    return this.pending.has(key);
  }

  clear() {
    this.pending.clear();
  }
}

// Global deduplicator instance
const requestDeduplicator = new RequestDeduplicator();

class Utils {
  static duplicateCache = new Map();
  static cacheMaxAge = 60000;
  static lastStorageCheck = 0;
  static storageCheckInterval = 30000;
  static lastCacheClean = 0;
  static cacheCleanInterval = 60000;
  static trackingParams = new Set([
    'fbclid', 'gclid', 'igshid', 'mc_cid', 'mc_eid',
    'ref', 'ref_src', 'source'
  ]);
  static _hashEncoder = new TextEncoder();

  /**
   * Save processing state for recovery after service worker termination
   */
  static async saveProcessingState(state) {
    if (!chrome.runtime?.id) return false;
    
    try {
      await chrome.storage.local.set({
        _processingState: {
          ...state,
          timestamp: Date.now()
        }
      });
      return true;
    } catch (error) {
      Logger.error('Utils', 'Failed to save processing state', error);
      return false;
    }
  }

  /**
   * Get processing state for recovery
   */
  static async getProcessingState() {
    if (!chrome.runtime?.id) return null;
    
    try {
      const { _processingState } = await chrome.storage.local.get('_processingState');
      return _processingState;
    } catch (error) {
      Logger.error('Utils', 'Failed to get processing state', error);
      return null;
    }
  }

  /**
   * Clear processing state
   */
  static async clearProcessingState() {
    if (!chrome.runtime?.id) return;
    
    try {
      await chrome.storage.local.remove('_processingState');
    } catch (error) {
      Logger.error('Utils', 'Failed to clear processing state', error);
    }
  }

  static normalizeInfoHash(hash) {
    if (!hash || typeof hash !== 'string') return null;
    const clean = hash.trim().toLowerCase();

    if (/^[a-f0-9]{40}$/.test(clean)) {
      return clean;
    }

    if (/^[a-z2-7]{32}$/.test(clean)) {
      return this.base32ToHex(clean);
    }

    return null;
  }

  static base32ToHex(base32) {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = '';

    for (const ch of base32.toLowerCase()) {
      const idx = alphabet.indexOf(ch);
      if (idx === -1) return null;
      bits += idx.toString(2).padStart(5, '0');
    }

    bits = bits.slice(0, 160); // 20 bytes => 40 hex chars
    let hex = '';
    for (let i = 0; i < bits.length; i += 4) {
      hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    }

    if (!/^[a-f0-9]{40}$/.test(hex)) return null;
    return hex;
  }

  static canonicalizeUrl(inputUrl) {
    const validation = Validators.url(inputUrl);
    if (!validation.valid) return null;

    try {
      const parsed = validation.parsed;
      const protocol = parsed.protocol.toLowerCase();
      const hostname = parsed.hostname.toLowerCase();
      const isDefaultPort = (protocol === 'http:' && parsed.port === '80') ||
        (protocol === 'https:' && parsed.port === '443');
      const port = parsed.port && !isDefaultPort ? `:${parsed.port}` : '';
      const pathnameRaw = parsed.pathname || '/';
      let pathname = pathnameRaw.replace(/\/{2,}/g, '/');
      if (pathname.length > 1 && pathname.endsWith('/')) {
        pathname = pathname.slice(0, -1);
      }

      const filteredParams = [];
      parsed.searchParams.forEach((value, key) => {
        const normalizedKey = key.toLowerCase();
        if (normalizedKey.startsWith('utm_')) return;
        if (this.trackingParams.has(normalizedKey)) return;
        filteredParams.push([key, value]);
      });

      filteredParams.sort((a, b) => {
        if (a[0] === b[0]) return a[1].localeCompare(b[1]);
        return a[0].localeCompare(b[0]);
      });

      const query = filteredParams
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&');

      return `${protocol}//${hostname}${port}${pathname}${query ? `?${query}` : ''}`;
    } catch {
      return null;
    }
  }

  static async hashString(value) {
    const input = value || '';
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = this._hashEncoder.encode(input);
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }

    // Fallback for rare contexts without WebCrypto.
    let hash = 0;
    for (let i = 0; i < input.length; i++) {
      hash = ((hash << 5) - hash + input.charCodeAt(i)) | 0;
    }
    return Math.abs(hash).toString(16).padStart(64, '0').slice(0, 64);
  }

  static async hashUrl(url) {
    const canonicalUrl = this.canonicalizeUrl(url);
    if (!canonicalUrl) return null;
    const hash = await this.hashString(canonicalUrl);
    return {
      canonicalUrl,
      hash,
      key: `url:${hash}`
    };
  }

  static async computePageFingerprint(html, pageUrl = '') {
    if (!html || typeof html !== 'string') return null;

    const titleMatch = html.match(/<title[^>]*>([\s\S]{0,400})<\/title>/i);
    const canonicalMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i);
    const ogUrlMatch = html.match(/<meta[^>]+property=["']og:url["'][^>]*content=["']([^"']+)["']/i);
    const condensed = html
      .replace(/\s+/g, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .slice(0, 2000);

    const canonicalUrl = this.canonicalizeUrl(pageUrl) || pageUrl || '';
    const payload = [
      canonicalUrl,
      titleMatch?.[1]?.trim() || '',
      canonicalMatch?.[1]?.trim() || '',
      ogUrlMatch?.[1]?.trim() || '',
      condensed
    ].join('|');

    const hash = await this.hashString(payload);
    return {
      hash,
      key: `fp:${hash}`,
      payload
    };
  }

  static identityKindFromKey(identityKey) {
    if (!identityKey || typeof identityKey !== 'string') return 'unknown';
    if (identityKey.startsWith('ih:')) return 'magnet';
    if (identityKey.startsWith('url:')) return 'url';
    if (identityKey.startsWith('fp:')) return 'fingerprint';
    return 'unknown';
  }

  static extractMagnetHash(link) {
    if (!link || typeof link !== 'string') return null;
    const match = link.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
    if (!match) return null;
    return this.normalizeInfoHash(match[1]);
  }

  static extractMagnetFromUrl(url) {
    if (!url) return null;

    const matches = url.match(CONFIG.REGEX.MAGNET_EXTRACT);
    if (!matches || matches.length === 0) return null;

    const magnet = matches[0];
    if (!magnet) return null;
    const validation = Validators.magnet(magnet);

    return validation.valid ? magnet : null;
  }

  static async getRetentionMs() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.SETTINGS]);
    const settings = storage[CONFIG.STORAGE.KEYS.SETTINGS] || {};
    const retentionDays = settings.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
    return retentionDays * 24 * 60 * 60 * 1000;
  }

  static async getIdentityRegistry() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY]);
    const existing = storage[CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY];
    if (existing && existing.identities && typeof existing.identities === 'object') {
      return existing;
    }

    return {
      schema: CONFIG.SCHEMA.VERSION,
      identities: {},
      updatedAt: Date.now()
    };
  }

  static async saveIdentityRegistry(registry) {
    const safeRegistry = registry || { identities: {} };
    safeRegistry.schema = CONFIG.SCHEMA.VERSION;
    safeRegistry.updatedAt = Date.now();
    await this.safeWrite(CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY, safeRegistry);
    return safeRegistry;
  }

  static async getUrlLinks() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.URL_LINKS]);
    return storage[CONFIG.STORAGE.KEYS.URL_LINKS] || {};
  }

  static async saveUrlLinks(urlLinks) {
    await this.safeWrite(CONFIG.STORAGE.KEYS.URL_LINKS, urlLinks || {});
  }

  static async addUrlLink(urlKey, identityKey) {
    if (!urlKey || !identityKey) return;
    const links = await this.getUrlLinks();
    const current = new Set(links[urlKey] || []);
    current.add(identityKey);
    links[urlKey] = Array.from(current);
    await this.saveUrlLinks(links);
  }

  static async isIdentityDuplicate(identityKey, retentionMs = null) {
    if (!identityKey) return false;
    const registry = await this.getIdentityRegistry();
    const entry = registry.identities[identityKey];
    if (!entry) return false;

    const now = Date.now();
    const retention = retentionMs ?? await this.getRetentionMs();
    const anchor = entry.lastSeen || entry.firstSeen || 0;

    if (anchor && now - anchor > retention) {
      delete registry.identities[identityKey];
      await this.saveIdentityRegistry(registry);
      return false;
    }

    return entry.status === 'success' || entry.status === 'duplicate';
  }

  static async markIdentitySubmitted(identityKey, metadata = {}) {
    if (!identityKey) return false;

    const registry = await this.getIdentityRegistry();
    const now = Date.now();
    const existing = registry.identities[identityKey] || {
      key: identityKey,
      kind: this.identityKindFromKey(identityKey),
      firstSeen: now,
      linkedKeys: []
    };

    const linked = new Set(existing.linkedKeys || []);
    (metadata.linkedKeys || []).forEach(key => linked.add(key));

    registry.identities[identityKey] = {
      ...existing,
      key: identityKey,
      kind: metadata.kind || existing.kind || this.identityKindFromKey(identityKey),
      source: metadata.source || existing.source || 'unknown',
      status: metadata.status || 'success',
      firstSeen: existing.firstSeen || now,
      lastSeen: now,
      linkedKeys: Array.from(linked)
    };

    await this.saveIdentityRegistry(registry);
    return true;
  }

  static async linkIdentityKeys(primaryKey, linkedKeys = []) {
    if (!primaryKey || linkedKeys.length === 0) return;
    const registry = await this.getIdentityRegistry();
    const now = Date.now();
    const entry = registry.identities[primaryKey] || {
      key: primaryKey,
      kind: this.identityKindFromKey(primaryKey),
      firstSeen: now,
      lastSeen: now,
      status: 'success',
      linkedKeys: []
    };

    const set = new Set(entry.linkedKeys || []);
    linkedKeys.forEach(key => {
      if (key && key !== primaryKey) set.add(key);
    });

    entry.linkedKeys = Array.from(set);
    entry.lastSeen = now;
    registry.identities[primaryKey] = entry;
    await this.saveIdentityRegistry(registry);
  }

  static async cleanExpiredIdentityRegistry() {
    const registry = await this.getIdentityRegistry();
    const retention = await this.getRetentionMs();
    const now = Date.now();
    let deleted = 0;

    for (const [identityKey, entry] of Object.entries(registry.identities || {})) {
      const anchor = entry.lastSeen || entry.firstSeen || 0;
      if (!anchor || now - anchor > retention) {
        delete registry.identities[identityKey];
        deleted++;
      }
    }

    if (deleted > 0) {
      await this.saveIdentityRegistry(registry);
    }

    const urlLinks = await this.getUrlLinks();
    let cleanedLinks = false;
    for (const [urlKey, links] of Object.entries(urlLinks)) {
      if (!registry.identities[urlKey]) {
        delete urlLinks[urlKey];
        cleanedLinks = true;
        continue;
      }

      const filtered = (links || []).filter(linkedKey => !!registry.identities[linkedKey]);
      if (filtered.length !== (links || []).length) {
        urlLinks[urlKey] = filtered;
        cleanedLinks = true;
      }
    }

    if (cleanedLinks) {
      await this.saveUrlLinks(urlLinks);
    }

    return deleted;
  }

  static async recordForensicEvent(event) {
    const payload = {
      timestamp: Date.now(),
      ...event
    };

    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.FORENSIC_EVENTS]);
    const events = storage[CONFIG.STORAGE.KEYS.FORENSIC_EVENTS] || [];
    events.push(payload);
    if (events.length > CONFIG.STORAGE.MAX_FORENSIC_EVENTS) {
      events.splice(0, events.length - CONFIG.STORAGE.MAX_FORENSIC_EVENTS);
    }
    await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.FORENSIC_EVENTS]: events });
  }

  static async getForensicEvents(limit = 50) {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.FORENSIC_EVENTS]);
    const events = storage[CONFIG.STORAGE.KEYS.FORENSIC_EVENTS] || [];
    if (limit <= 0) return events;
    return events.slice(-limit);
  }

  /**
   * Check if domain is whitelisted using pre-normalized cache
   * @param {string} hostname - The hostname to check
   * @param {Set} normalizedDomains - Pre-normalized domains set from StateManager
   */
  static isDomainWhitelistedWithCache(hostname, normalizedDomains) {
    if (!hostname || !normalizedDomains) return false;

    const validation = Validators.domain(hostname);
    if (!validation.valid) return false;

    // Check using pre-normalized set
    if (normalizedDomains.has(validation.normalized)) return true;
    
    // Check subdomain matches
    for (const domain of normalizedDomains) {
      if (validation.normalized.endsWith('.' + domain)) {
        return true;
      }
    }
    
    return false;
  }

  static async isDomainWhitelisted(hostname = null) {
    if (!chrome.runtime?.id) return false;

    const targetHostname = hostname || window?.location?.hostname;
    if (!targetHostname) return false;

    const validation = Validators.domain(targetHostname);
    if (!validation.valid) return false;

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.DOMAINS]);
      const domains = storage[CONFIG.STORAGE.KEYS.DOMAINS] || [];

      return domains.some(domain => {
        const normalized = Validators.normalizeDomain(domain);
        return validation.normalized === normalized ||
          validation.normalized.endsWith('.' + normalized);
      });

    } catch (error) {
      Logger.error('Utils', 'Failed to check domain whitelist', error);
      return false;
    }
  }

  static async getWhitelistedDomains() {
    if (!chrome.runtime?.id) return [];

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.DOMAINS]);
      return storage[CONFIG.STORAGE.KEYS.DOMAINS] || [];

    } catch (error) {
      Logger.error('Utils', 'Failed to get whitelisted domains', error);
      return [];
    }
  }

  static async updateWhitelistedDomains(domains) {
    if (!chrome.runtime?.id) return false;

    if (!Array.isArray(domains)) {
      throw new ExtensionError('Domains must be an array', 'INVALID_INPUT');
    }

    try {
      const validDomains = domains
        .map(domain => Validators.domain(domain))
        .filter(result => result.valid)
        .map(result => result.normalized);

      const uniqueDomains = [...new Set(validDomains)];

      await chrome.storage.local.set({
        [CONFIG.STORAGE.KEYS.DOMAINS]: uniqueDomains
      });

      Logger.info('Utils', 'Updated whitelisted domains', {
        count: uniqueDomains.length
      });

      return true;

    } catch (error) {
      Logger.error('Utils', 'Failed to update whitelisted domains', error);
      return false;
    }
  }

  static async isDuplicateMagnet(magnetHash) {
    if (!chrome.runtime?.id) return false;

    const normalizedHash = this.normalizeInfoHash(magnetHash);
    if (!normalizedHash) {
      throw new ExtensionError('Invalid magnet hash', 'INVALID_HASH');
    }

    const identityKey = `ih:${normalizedHash}`;
    if (await this.isIdentityDuplicate(identityKey)) {
      return true;
    }

    // Check cache first
    const cached = this.duplicateCache.get(normalizedHash);
    if (cached && Date.now() - cached.timestamp < this.cacheMaxAge) {
      return cached.isDuplicate;
    }

    try {
      const storage = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.TRANSFERS,
        CONFIG.STORAGE.KEYS.SETTINGS
      ]);

      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const settings = storage[CONFIG.STORAGE.KEYS.SETTINGS] || {};
      const retentionDays = settings.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
      const expirationTime = retentionDays * 24 * 60 * 60 * 1000;
      const now = Date.now();

      let isDuplicate = false;

      if (transfers[normalizedHash]) {
        const age = now - transfers[normalizedHash].timestamp;

        if (age < expirationTime) {
          isDuplicate = true;
        } else {
          delete transfers[normalizedHash];
          await chrome.storage.local.set({
            [CONFIG.STORAGE.KEYS.TRANSFERS]: transfers
          });
        }
      }

      // Update cache
      this.duplicateCache.set(normalizedHash, {
        isDuplicate,
        timestamp: now
      });

      // Periodically clean cache (size or time based)
      if (this.duplicateCache.size > 1000 || now - this.lastCacheClean > this.cacheCleanInterval) {
        this.cleanDuplicateCache();
        this.lastCacheClean = now;
      }

      return isDuplicate;

    } catch (error) {
      Logger.error('Utils', 'Failed to check duplicate', error);
      return false;
    }
  }

  static cleanDuplicateCache() {
    const now = Date.now();
    const toDelete = [];

    this.duplicateCache.forEach((value, key) => {
      if (now - value.timestamp > this.cacheMaxAge) {
        toDelete.push(key);
      }
    });

    toDelete.forEach(key => this.duplicateCache.delete(key));
  }

  static async markMagnetSubmitted(magnetHash, source = 'unknown') {
    if (!chrome.runtime?.id) return false;

    const normalizedHash = this.normalizeInfoHash(magnetHash);
    if (!normalizedHash) {
      throw new ExtensionError('Invalid magnet hash', 'INVALID_HASH');
    }

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.TRANSFERS]);
      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};

      transfers[normalizedHash] = {
        timestamp: Date.now(),
        source
      };

      // Invalidate cache for this hash
      this.duplicateCache.delete(normalizedHash);
      await this.markIdentitySubmitted(`ih:${normalizedHash}`, {
        source,
        kind: 'magnet',
        status: 'success'
      });

      const transferCount = Object.keys(transfers).length;

      if (transferCount > CONFIG.STORAGE.MAX_TRANSFERS) {
        const sorted = Object.entries(transfers)
          .sort((a, b) => a[1].timestamp - b[1].timestamp);

        const toKeep = sorted.slice(-CONFIG.STORAGE.MAX_TRANSFERS);
        const newTransfers = Object.fromEntries(toKeep);

        await chrome.storage.local.set({
          [CONFIG.STORAGE.KEYS.TRANSFERS]: newTransfers
        });

        Logger.info('Utils', `Trimmed transfers to ${CONFIG.STORAGE.MAX_TRANSFERS}`);
      } else {
        await chrome.storage.local.set({
          [CONFIG.STORAGE.KEYS.TRANSFERS]: transfers
        });
      }

      // Check storage usage periodically
      await this.checkStorageUsage();

      return true;

    } catch (error) {
      Logger.error('Utils', 'Failed to mark magnet submitted', error);
      return false;
    }
  }

  /**
   * Check storage usage with detailed metrics
   */
  static async checkStorageUsage() {
    const now = Date.now();
    if (now - this.lastStorageCheck < this.storageCheckInterval) {
      return null;
    }

    this.lastStorageCheck = now;

    try {
      const storage = await chrome.storage.local.get(null);
      const size = new Blob([JSON.stringify(storage)]).size;
      const maxSize = 5242880; // 5MB limit for chrome.storage.local
      const usagePercent = (size / maxSize) * 100;

      if (usagePercent > 90) {
        Logger.warn('Utils', `Storage usage critical: ${usagePercent.toFixed(1)}% (${(size / 1024).toFixed(2)} KB)`);
      } else if (usagePercent > 75) {
        Logger.warn('Utils', `Storage usage high: ${usagePercent.toFixed(1)}% (${(size / 1024).toFixed(2)} KB)`);
      }

      return { size, maxSize, usagePercent };

    } catch (error) {
      Logger.error('Utils', 'Failed to check storage usage', error);
      return null;
    }
  }

  /**
   * Proactive storage cleanup - triggers at usage thresholds
   */
  static async proactiveCleanup() {
    try {
      const usage = await this.checkStorageUsage();
      if (!usage) return { cleaned: false };

      // Trigger cleanup at 75%
      if (usage.usagePercent > 75) {
        Logger.info('Utils', `Storage at ${usage.usagePercent.toFixed(1)}%, running proactive cleanup`);
        await this.cleanExpiredTransfers();
        await this.cleanExpiredIdentityRegistry();
        await this.trimOldLogs();
      }

      // Aggressive cleanup at 90%
      if (usage.usagePercent > 90) {
        Logger.warn('Utils', `Storage critical at ${usage.usagePercent.toFixed(1)}%, running aggressive cleanup`);
        await this.aggressiveCleanup();
      }

      return { cleaned: true, beforePercent: usage.usagePercent };

    } catch (error) {
      Logger.error('Utils', 'Proactive cleanup failed', error);
      return { cleaned: false, error: error.message };
    }
  }

  /**
   * Aggressive cleanup - reduces all collections to 50%
   */
  static async aggressiveCleanup() {
    try {
      const data = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.HISTORY,
        CONFIG.STORAGE.KEYS.TRANSFERS,
        CONFIG.STORAGE.KEYS.LOGS,
        CONFIG.STORAGE.KEYS.FORENSIC_EVENTS
      ]);

      // Reduce history to 50 items
      if (data[CONFIG.STORAGE.KEYS.HISTORY]?.length > 50) {
        const trimmed = data[CONFIG.STORAGE.KEYS.HISTORY].slice(0, 50);
        await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.HISTORY]: trimmed });
        Logger.info('Utils', 'Aggressive cleanup: trimmed history to 50 items');
      }

      // Trim transfers to 500
      const transfers = data[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const entries = Object.entries(transfers);
      if (entries.length > 500) {
        const sorted = entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
        const trimmed = Object.fromEntries(sorted.slice(0, 500));
        await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.TRANSFERS]: trimmed });
        Logger.info('Utils', 'Aggressive cleanup: trimmed transfers to 500 items');
      }

      // Trim logs to 250
      if (data[CONFIG.STORAGE.KEYS.LOGS]?.length > 250) {
        const trimmed = data[CONFIG.STORAGE.KEYS.LOGS].slice(-250);
        await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.LOGS]: trimmed });
        Logger.info('Utils', 'Aggressive cleanup: trimmed logs to 250 items');
      }

      // Trim forensic events to 100
      if (data[CONFIG.STORAGE.KEYS.FORENSIC_EVENTS]?.length > 100) {
        const trimmed = data[CONFIG.STORAGE.KEYS.FORENSIC_EVENTS].slice(-100);
        await chrome.storage.local.set({ [CONFIG.STORAGE.KEYS.FORENSIC_EVENTS]: trimmed });
        Logger.info('Utils', 'Aggressive cleanup: trimmed forensic events to 100 items');
      }

      await this.cleanExpiredIdentityRegistry();

    } catch (error) {
      Logger.error('Utils', 'Aggressive cleanup failed', error);
    }
  }

  /**
   * Trim old logs
   */
  static async trimOldLogs() {
    try {
      const data = await chrome.storage.local.get(CONFIG.STORAGE.KEYS.LOGS);
      const logs = data[CONFIG.STORAGE.KEYS.LOGS] || [];
      if (logs.length > 250) {
        await chrome.storage.local.set({
          [CONFIG.STORAGE.KEYS.LOGS]: logs.slice(-250)
        });
        Logger.info('Utils', 'Trimmed logs to 250 entries');
      }
    } catch (error) {
      Logger.error('Utils', 'Failed to trim logs', error);
    }
  }

  /**
   * Safe write with fallback - retries after cleanup on quota error
   */
  static async safeWrite(key, value, retries = 2) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        await chrome.storage.local.set({ [key]: value });
        return true;
      } catch (error) {
        const isQuotaError = error.message?.includes('QUOTA_BYTES') || 
                            error.message?.includes('quota');
        
        if (isQuotaError && attempt < retries) {
          Logger.warn('Utils', 'Storage quota exceeded, running cleanup', { attempt });
          await this.aggressiveCleanup();
          continue;
        }
        
        throw new ExtensionError(
          `Failed to save data: ${error.message}`,
          'STORAGE_ERROR',
          { key, error: error.message }
        );
      }
    }
    return false;
  }

  static async cleanExpiredTransfers() {
    if (!chrome.runtime?.id) return 0;

    try {
      const storage = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.TRANSFERS,
        CONFIG.STORAGE.KEYS.SETTINGS
      ]);

      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const settings = storage[CONFIG.STORAGE.KEYS.SETTINGS] || {};
      const retentionDays = settings.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
      const expirationTime = retentionDays * 24 * 60 * 60 * 1000;
      const now = Date.now();

      let cleanedCount = 0;
      const toDelete = [];

      // Collect hashes to delete (more efficient than deleting in loop)
      for (const [hash, data] of Object.entries(transfers)) {
        if (now - data.timestamp > expirationTime) {
          toDelete.push(hash);
          cleanedCount++;
        }
      }

      if (cleanedCount > 0) {
        // Delete in batch
        toDelete.forEach(hash => {
          delete transfers[hash];
          // Clear from cache too
          this.duplicateCache.delete(hash);
        });

        await chrome.storage.local.set({
          [CONFIG.STORAGE.KEYS.TRANSFERS]: transfers
        });

        Logger.info('Utils', `Cleaned ${cleanedCount} expired transfers`);
      }

      await this.cleanExpiredIdentityRegistry();

      return cleanedCount;

    } catch (error) {
      Logger.error('Utils', 'Failed to clean expired transfers', error);
      return 0;
    }
  }

  static async getTransferStats() {
    if (!chrome.runtime?.id) return null;

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.TRANSFERS]);
      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};

      const stats = {
        total: Object.keys(transfers).length,
        oldest: null,
        newest: null,
        sources: {}
      };

      for (const [hash, data] of Object.entries(transfers)) {
        if (!stats.oldest || data.timestamp < stats.oldest) {
          stats.oldest = data.timestamp;
        }
        if (!stats.newest || data.timestamp > stats.newest) {
          stats.newest = data.timestamp;
        }

        stats.sources[data.source] = (stats.sources[data.source] || 0) + 1;
      }

      return stats;

    } catch (error) {
      Logger.error('Utils', 'Failed to get transfer stats', error);
      return null;
    }
  }

  static sanitizeHTML(str) {
    if (!str) return '';

    // Efficient string-based escaping (avoids DOM manipulation)
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  static debounce(func, delay) {
    let timeoutId;

    return function debounced(...args) {
      clearTimeout(timeoutId);

      return new Promise((resolve) => {
        timeoutId = setTimeout(() => {
          resolve(func.apply(this, args));
        }, delay);
      });
    };
  }

  static async retry(func, maxAttempts = 3, delayMs = 1000) {
    let lastError;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await func();
      } catch (error) {
        lastError = error;

        // Don't retry if it's a shutdown/abort error
        if (error.name === 'AbortError' || error.code === 'SHUTDOWN') {
          throw error;
        }

        if (attempt === maxAttempts) {
          throw error;
        }

        // Exponential backoff with jitter
        const backoff = delayMs * Math.pow(2, attempt - 1);
        const jitter = Math.random() * 200;
        await new Promise(resolve => setTimeout(resolve, backoff + jitter));
      }
    }
    throw lastError;
  }

  /**
   * Universal fetch with built-in retry logic and timeout
   * @param {string} url 
   * @param {Object} options 
   * @param {Object} retryConfig 
   */
  static async fetchWithRetry(url, options = {}, retryConfig = {}) {
    const {
      maxAttempts = CONFIG.API.RETRY_ATTEMPTS || 3,
      baseDelay = CONFIG.API.RETRY_DELAY || 1000,
      timeout = CONFIG.API.TIMEOUT || 30000,
      retriableErrors = null // Array of error codes/messages or function
    } = retryConfig;

    return this.retry(async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeout);

      try {
        const fetchOptions = {
          ...options,
          signal: controller.signal
        };

        const response = await fetch(url, fetchOptions);
        clearTimeout(timeoutId);

        // Handle HTTP 429 Rate Limit specifically if needed, or 5xx server errors
        if (response.status === 429 || response.status >= 500) {
          // Try to read Retry-After header for 429
          if (response.status === 429) {
            const retryAfter = response.headers.get('Retry-After');
            if (retryAfter) {
              Logger.warn('Utils', `Rate limited, Retry-After: ${retryAfter}s`);
            }
          }
          throw new ExtensionError(`HTTP ${response.status}`, 'RETRYABLE_HTTP_ERROR');
        }

        return response;
      } catch (error) {
        clearTimeout(timeoutId);

        // Enhance timeout error
        if (error.name === 'AbortError') {
          throw new ExtensionError('Request timeout', 'TIMEOUT');
        }

        // Check if we should retry based on error type
        if (retriableErrors) {
          // If mechanism provided to check retriable, use it
          // For now, we retry standard network errors naturally via the retry wrapper
          // unless explicitly filtered out here if we implemented that logic.
        }

        // Rethrow to trigger retry in Utils.retry
        throw error;
      }
    }, maxAttempts, baseDelay);
  }

  static formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';

    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));

    return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
  }

  static formatTimestamp(timestamp) {
    const date = new Date(timestamp);
    return date.toLocaleString();
  }
  
  /**
   * Format relative time (e.g., "2 hours ago")
   */
  static formatTimeAgo(timestamp) {
    const seconds = Math.floor((Date.now() - timestamp) / 1000);
    
    const intervals = [
      { label: 'year', seconds: 31536000 },
      { label: 'month', seconds: 2592000 },
      { label: 'day', seconds: 86400 },
      { label: 'hour', seconds: 3600 },
      { label: 'minute', seconds: 60 }
    ];
    
    for (const interval of intervals) {
      const count = Math.floor(seconds / interval.seconds);
      if (count >= 1) {
        return `${count} ${interval.label}${count > 1 ? 's' : ''} ago`;
      }
    }
    
    return 'just now';
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ExtensionError, Logger, Validators, Utils, CircuitBreaker, RequestDeduplicator, requestDeduplicator };
}

if (typeof window !== 'undefined') {
  window.ExtensionError = ExtensionError;
  window.Logger = Logger;
  window.Validators = Validators;
  window.Utils = Utils;
  window.CircuitBreaker = CircuitBreaker;
  window.RequestDeduplicator = RequestDeduplicator;
  window.requestDeduplicator = requestDeduplicator;
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onSuspend) {
  chrome.runtime.onSuspend.addListener(() => {
    Logger.flushLogs();
  });
}

/**
 * Hash Index for O(1) duplicate detection with large datasets
 * Maintains an in-memory index of all submitted hashes
 */
class HashIndex {
  static hashToTransfers = null; // Map: identity/hash -> transfer data
  static lastBuildTime = 0;
  static buildInterval = 30000; // Rebuild every 30 seconds
  
  /**
   * Get or build the hash index
   * @returns {Promise<Map>} Map of hash -> transfer data
   */
  static async getIndex() {
    const now = Date.now();
    
    // Build or rebuild index if stale
    if (this.hashToTransfers === null || now - this.lastBuildTime > this.buildInterval) {
      await this.rebuildIndex();
    }
    
    return this.hashToTransfers;
  }
  
  /**
   * Rebuild the hash index from storage
   * This is O(n) but only runs periodically
   */
  static async rebuildIndex() {
    try {
      const storage = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.TRANSFERS,
        CONFIG.STORAGE.KEYS.HISTORY,
        CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY
      ]);
      
      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const history = storage[CONFIG.STORAGE.KEYS.HISTORY] || [];
      const registry = storage[CONFIG.STORAGE.KEYS.IDENTITY_REGISTRY] || { identities: {} };
      
      // Build hash map from transfers
      this.hashToTransfers = new Map(Object.entries(transfers));

      // Index identity registry keys
      for (const [identityKey, value] of Object.entries(registry.identities || {})) {
        this.hashToTransfers.set(identityKey, value);
      }
      
      // Also index hashes from history items
      for (const item of history) {
        if (item.status === 'success') {
          // Extract hash from value if it's a magnet
          if (item.value && item.value.startsWith('magnet:')) {
            const hash = Utils.extractMagnetHash(item.value);
            if (hash && !this.hashToTransfers.has(hash)) {
              this.hashToTransfers.set(hash, {
                timestamp: item.timestamp,
                source: item.source,
                fromHistory: true
              });
            }
          }
          // Also check meta.hash
          if (item.meta?.hash && !this.hashToTransfers.has(item.meta.hash)) {
            this.hashToTransfers.set(item.meta.hash, {
              timestamp: item.timestamp,
              source: item.source,
              fromHistory: true
            });
          }
        }
      }
      
      this.lastBuildTime = Date.now();
      Logger.debug('HashIndex', `Index rebuilt with ${this.hashToTransfers.size} entries`);
      
    } catch (error) {
      Logger.error('HashIndex', 'Failed to rebuild index', error);
      this.hashToTransfers = new Map();
    }
  }
  
  /**
   * Check if a hash exists - O(1)
   */
  static async has(hash) {
    const index = await this.getIndex();
    if (index.has(hash)) return true;
    const normalizedHash = Utils.normalizeInfoHash(hash);
    if (!normalizedHash) return false;
    return index.has(normalizedHash) || index.has(`ih:${normalizedHash}`);
  }
  
  /**
   * Add a hash to the index - O(1)
   */
  static add(hash, data = {}) {
    if (this.hashToTransfers) {
      this.hashToTransfers.set(hash, {
        timestamp: Date.now(),
        ...data
      });
    }
  }
  
  /**
   * Get hash data - O(1)
   */
  static async get(hash) {
    const index = await this.getIndex();
    if (index.has(hash)) return index.get(hash);
    const normalizedHash = Utils.normalizeInfoHash(hash);
    if (!normalizedHash) return null;
    return index.get(normalizedHash) || index.get(`ih:${normalizedHash}`) || null;
  }
  
  /**
   * Get index size
   */
  static size() {
    return this.hashToTransfers?.size || 0;
  }
}

// Make HashIndex available globally
if (typeof window !== 'undefined') {
  window.HashIndex = HashIndex;
}
