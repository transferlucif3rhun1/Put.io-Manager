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
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.LOGS]);
    const logs = storage[CONFIG.STORAGE.KEYS.LOGS] || [];
    
    logs.push(entry);
    
    if (logs.length > CONFIG.STORAGE.MAX_LOGS) {
      logs.splice(0, logs.length - CONFIG.STORAGE.MAX_LOGS);
    }
    
    await chrome.storage.local.set({ 
      [CONFIG.STORAGE.KEYS.LOGS]: logs 
    });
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
  
  static async getLogs(filters = {}) {
    if (!this.isValidContext()) return [];
    
    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.LOGS]);
      let logs = storage[CONFIG.STORAGE.KEYS.LOGS] || [];
      
      if (filters.level) {
        logs = logs.filter(log => log.level === filters.level);
      }
      
      if (filters.component) {
        logs = logs.filter(log => log.component === filters.component);
      }
      
      if (filters.startTime) {
        logs = logs.filter(log => log.timestamp >= filters.startTime);
      }
      
      if (filters.endTime) {
        logs = logs.filter(log => log.timestamp <= filters.endTime);
      }
      
      const limit = filters.limit || 50;
      return logs.slice(-limit).reverse();
      
    } catch (error) {
      console.error('Failed to get logs:', error);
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
    
    const match = link.match(CONFIG.REGEX.MAGNET_HASH);
    if (!match) {
      return { valid: false, error: 'Invalid magnet format' };
    }
    
    const hash = match[1].toLowerCase();
    if (hash.length !== 40) {
      return { valid: false, error: 'Invalid hash length' };
    }
    
    if (!/^[a-f0-9]{40}$/.test(hash)) {
      return { valid: false, error: 'Invalid hash characters' };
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

class Utils {
  static duplicateCache = new Map();
  static cacheMaxAge = 60000; // 1 minute cache
  static lastStorageCheck = 0;
  static storageCheckInterval = 30000; // Check storage every 30 seconds

  static extractMagnetHash(link) {
    const validation = Validators.magnet(link);
    return validation.valid ? validation.hash : null;
  }
  
  static extractMagnetFromUrl(url) {
    if (!url) return null;
    
    const matches = url.match(CONFIG.REGEX.MAGNET_EXTRACT);
    if (!matches || matches.length === 0) return null;
    
    const magnet = matches[0];
    const validation = Validators.magnet(magnet);
    
    return validation.valid ? magnet : null;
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

    if (!magnetHash || magnetHash.length !== 40) {
      throw new ExtensionError('Invalid magnet hash', 'INVALID_HASH');
    }

    // Check cache first
    const cached = this.duplicateCache.get(magnetHash);
    if (cached && Date.now() - cached.timestamp < this.cacheMaxAge) {
      return cached.isDuplicate;
    }

    try {
      const storage = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.TRANSFERS,
        'retentionDays'
      ]);

      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const retentionDays = storage.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
      const expirationTime = retentionDays * 24 * 60 * 60 * 1000;
      const now = Date.now();

      let isDuplicate = false;

      if (transfers[magnetHash]) {
        const age = now - transfers[magnetHash].timestamp;

        if (age < expirationTime) {
          isDuplicate = true;
        } else {
          delete transfers[magnetHash];
          await chrome.storage.local.set({
            [CONFIG.STORAGE.KEYS.TRANSFERS]: transfers
          });
        }
      }

      // Update cache
      this.duplicateCache.set(magnetHash, {
        isDuplicate,
        timestamp: now
      });

      // Periodically clean cache
      if (this.duplicateCache.size > 1000) {
        this.cleanDuplicateCache();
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

    if (!magnetHash || magnetHash.length !== 40) {
      throw new ExtensionError('Invalid magnet hash', 'INVALID_HASH');
    }

    try {
      const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.TRANSFERS]);
      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};

      transfers[magnetHash] = {
        timestamp: Date.now(),
        source
      };

      // Invalidate cache for this hash
      this.duplicateCache.delete(magnetHash);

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

  static async checkStorageUsage() {
    const now = Date.now();
    if (now - this.lastStorageCheck < this.storageCheckInterval) {
      return; // Don't check too frequently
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
    } catch (error) {
      Logger.error('Utils', 'Failed to check storage usage', error);
    }
  }
  
  static async cleanExpiredTransfers() {
    if (!chrome.runtime?.id) return 0;

    try {
      const storage = await chrome.storage.local.get([
        CONFIG.STORAGE.KEYS.TRANSFERS,
        'retentionDays'
      ]);

      const transfers = storage[CONFIG.STORAGE.KEYS.TRANSFERS] || {};
      const retentionDays = storage.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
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
    
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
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
  
  static throttle(func, limit) {
    let inThrottle;
    let lastFunc;
    let lastRan;
    
    return function throttled(...args) {
      if (!inThrottle) {
        func.apply(this, args);
        lastRan = Date.now();
        inThrottle = true;
      } else {
        clearTimeout(lastFunc);
        lastFunc = setTimeout(() => {
          if ((Date.now() - lastRan) >= limit) {
            func.apply(this, args);
            lastRan = Date.now();
          }
        }, Math.max(limit - (Date.now() - lastRan), 0));
      }
    };
  }
  
  static async retry(func, maxAttempts = 3, delayMs = 1000) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await func();
      } catch (error) {
        if (attempt === maxAttempts) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, delayMs * attempt));
      }
    }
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
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ExtensionError, Logger, Validators, Utils };
}

if (typeof window !== 'undefined') {
  window.ExtensionError = ExtensionError;
  window.Logger = Logger;
  window.Validators = Validators;
  window.Utils = Utils;
}