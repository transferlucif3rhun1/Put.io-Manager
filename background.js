importScripts('config.js', 'shared.js');

class APIService {
  constructor() {
    this.activeRequests = new Set();
    this.requestQueue = [];
    this.retryDelays = [1000, 2000, 4000];
    this.abortControllers = new Map();
    this.isShuttingDown = false;
  }

  async request(endpoint, options = {}) {
    if (this.isShuttingDown) {
      throw new ExtensionError('Service is shutting down', 'SHUTDOWN');
    }

    const apiKey = await this.getApiKey();

    if (!apiKey) {
      throw new ExtensionError(
        CONFIG.MESSAGES.ERROR.API_KEY_REQUIRED,
        'AUTH_ERROR'
      );
    }

    await this.waitForSlot();
    const requestId = this.generateRequestId();

    try {
      this.activeRequests.add(requestId);

      const url = this.buildUrl(endpoint, apiKey);
      const response = await this.executeRequest(url, requestId, {
        ...options,
        headers: {
          'Accept': 'application/json',
          ...options.headers
        }
      });

      if (!response.ok) {
        await this.handleErrorResponse(response, endpoint);
      }

      const data = await response.json();

      if (data.status === 'ERROR') {
        throw new ExtensionError(
          data.error_message || 'API request failed',
          'API_ERROR',
          { endpoint, response: data }
        );
      }

      return data;

    } finally {
      this.activeRequests.delete(requestId);
      this.abortControllers.delete(requestId);
      this.processQueue();
    }
  }

  buildUrl(endpoint, apiKey) {
    const url = new URL(`${CONFIG.API.BASE_URL}${endpoint}`);
    url.searchParams.set('oauth_token', apiKey);
    return url.toString();
  }

  async executeRequest(url, requestId, options, attempt = 1) {
    const controller = new AbortController();
    this.abortControllers.set(requestId, controller);

    const timeoutId = setTimeout(
      () => controller.abort(),
      CONFIG.API.TIMEOUT
    );

    try {
      const response = await fetch(url, {
        ...options,
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      return response;

    } catch (error) {
      clearTimeout(timeoutId);

      if (error.name === 'AbortError') {
        if (this.isShuttingDown) {
          throw new ExtensionError('Request aborted due to shutdown', 'SHUTDOWN');
        }

        if (attempt < this.retryDelays.length + 1) {
          const delay = this.retryDelays[attempt - 1];
          Logger.warn('APIService', `Request timeout, retrying in ${delay}ms (attempt ${attempt})`, { url });
          await new Promise(resolve => setTimeout(resolve, delay));
          return this.executeRequest(url, requestId, options, attempt + 1);
        }

        throw new ExtensionError(
          CONFIG.MESSAGES.ERROR.TIMEOUT,
          'TIMEOUT',
          { url, attempts: attempt }
        );
      }

      if (attempt < this.retryDelays.length + 1 && this.isRetryableError(error)) {
        const delay = this.retryDelays[attempt - 1];
        Logger.warn('APIService', `Network error, retrying in ${delay}ms (attempt ${attempt})`, { url, error: error.message });
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.executeRequest(url, requestId, options, attempt + 1);
      }

      throw new ExtensionError(
        CONFIG.MESSAGES.ERROR.NETWORK_ERROR,
        'NETWORK_ERROR',
        { url, error: error.message, attempts: attempt }
      );
    }
  }

  isRetryableError(error) {
    return error.message.includes('Failed to fetch') ||
           error.message.includes('Network request failed') ||
           error.message.includes('ERR_CONNECTION') ||
           error.message.includes('ERR_NETWORK');
  }

  async handleErrorResponse(response, endpoint) {
    let errorData = {};
    let errorText = '';

    try {
      const contentType = response.headers.get('content-type') || '';

      if (contentType.includes('application/json')) {
        errorData = await response.json();
        errorText = errorData.error_message || '';
      } else {
        errorText = await response.text();
        errorText = errorText.substring(0, 200);
      }
    } catch (e) {
      Logger.debug('APIService', 'Failed to parse error response', e);
    }

    const errorMessages = {
      [CONFIG.HTTP_STATUS.UNAUTHORIZED]: CONFIG.MESSAGES.ERROR.API_KEY_INVALID,
      [CONFIG.HTTP_STATUS.FORBIDDEN]: CONFIG.MESSAGES.ERROR.API_KEY_INVALID,
      [CONFIG.HTTP_STATUS.RATE_LIMIT]: 'Rate limit exceeded. Please wait and try again.',
      [CONFIG.HTTP_STATUS.SERVER_ERROR]: 'Put.io server error. Please try again later.'
    };

    const message = errorData.error_message ||
                   errorMessages[response.status] ||
                   errorText ||
                   `HTTP ${response.status} error`;

    throw new ExtensionError(message, 'API_ERROR', {
      status: response.status,
      endpoint,
      response: errorData,
      statusText: response.statusText
    });
  }

  async waitForSlot() {
    while (this.activeRequests.size >= CONFIG.LIMITS.MAX_CONCURRENT_REQUESTS) {
      await new Promise(resolve => {
        this.requestQueue.push(resolve);
      });
    }
  }

  processQueue() {
    const resolve = this.requestQueue.shift();
    if (resolve) resolve();
  }

  async getApiKey() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.API_KEY]);
    const apiKey = storage[CONFIG.STORAGE.KEYS.API_KEY];

    if (apiKey) {
      return apiKey.trim();
    }

    return null;
  }

  generateRequestId() {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  async shutdown() {
    Logger.info('APIService', 'Shutting down, aborting active requests');
    this.isShuttingDown = true;

    // Abort all active requests
    this.abortControllers.forEach((controller, requestId) => {
      try {
        controller.abort();
      } catch (error) {
        Logger.debug('APIService', 'Failed to abort request', { requestId });
      }
    });

    this.abortControllers.clear();
    this.activeRequests.clear();
    this.requestQueue = [];
  }

  async sendMagnet(magnetLink) {
    const validation = Validators.magnet(magnetLink);

    if (!validation.valid) {
      throw new ExtensionError(
        CONFIG.MESSAGES.ERROR.MAGNET_INVALID,
        'VALIDATION_ERROR',
        { error: validation.error }
      );
    }

    const response = await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_ADD, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        url: magnetLink,
        save_parent_id: '0'
      }).toString()
    });

    return response;
  }

  async getTransfers() {
    const response = await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_LIST);
    return response.transfers || [];
  }

  async cancelTransfer(transferId) {
    const response = await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_CANCEL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        transfer_ids: String(transferId)
      }).toString()
    });

    return response;
  }
}

class TransferMonitor {
  constructor(api, notifications) {
    this.api = api;
    this.notifications = notifications;
    this.watchedTransfers = new Map();
    this.isActive = false;
    this.consecutiveErrors = 0;
    this.stats = {
      total: 0,
      completed: 0,
      seeding: 0,
      cancelled: 0,
      lastCheck: null
    };
  }
  
  async start() {
    if (this.isActive) return;

    this.isActive = true;
    this.consecutiveErrors = 0;
    await this.loadWatchedTransfers();
    await this.loadStats();
    await this.check();

    chrome.alarms.create(CONFIG.ALARMS.TRANSFER_CHECK, {
      periodInMinutes: CONFIG.TIMERS.TRANSFER_CHECK_SLOW / 60000
    });

    Logger.info('TransferMonitor', 'Started monitoring');
  }
  
  async stop() {
    this.isActive = false;
    this.consecutiveErrors = 0;
    this.watchedTransfers.clear();
    this.stats = {
      total: 0,
      completed: 0,
      seeding: 0,
      cancelled: 0,
      lastCheck: null
    };

    await chrome.alarms.clear(CONFIG.ALARMS.TRANSFER_CHECK);
    await chrome.storage.local.set({
      [CONFIG.STORAGE.KEYS.WATCHED]: {},
      'autoCancelStats': this.stats
    });

    Logger.info('TransferMonitor', 'Stopped monitoring');
  }
  
  async check() {
    if (!this.isActive) return;

    try {
      const transfers = await this.api.getTransfers();
      let hasFinishing = false;

      this.stats.total = transfers.length;
      this.stats.completed = 0;
      this.stats.seeding = 0;

      for (const transfer of transfers) {
        if (transfer.status === 'COMPLETED') {
          this.stats.completed++;
        } else if (transfer.status === 'SEEDING') {
          this.stats.seeding++;
        } else if (transfer.status === 'FINISHING') {
          hasFinishing = true;
        }

        await this.processTransfer(transfer);
      }

      this.stats.lastCheck = Date.now();
      this.consecutiveErrors = 0;
      await this.saveWatchedTransfers();
      await this.saveStats();
      await this.updateCheckInterval(hasFinishing);

    } catch (error) {
      this.consecutiveErrors = (this.consecutiveErrors || 0) + 1;
      Logger.error('TransferMonitor', `Check failed (${this.consecutiveErrors} consecutive errors)`, error);

      if (this.consecutiveErrors >= 5) {
        Logger.warn('TransferMonitor', 'Too many consecutive errors, pausing for 5 minutes');
        await this.notifications.sendSilent(
          'Transfer monitoring paused due to repeated errors. Will retry in 5 minutes.',
          'warning'
        );

        // Pause monitoring but don't stop completely - retry after 5 minutes
        this.isActive = false;
        await chrome.alarms.clear(CONFIG.ALARMS.TRANSFER_CHECK);

        setTimeout(async () => {
          if (!this.isActive) {
            Logger.info('TransferMonitor', 'Attempting to restart after error pause');
            this.consecutiveErrors = 0;
            this.isActive = true;
            await this.check();
            await chrome.alarms.create(CONFIG.ALARMS.TRANSFER_CHECK, {
              periodInMinutes: CONFIG.TIMERS.TRANSFER_CHECK_SLOW / 60000
            });
          }
        }, 300000); // 5 minutes
      } else {
        // Increase check interval when experiencing errors
        await this.updateCheckInterval(false);
      }
    }
  }
  
  async processTransfer(transfer) {
    const id = String(transfer.id);

    switch (transfer.status) {
      case 'FINISHING':
        if (!this.watchedTransfers.has(id)) {
          this.watchedTransfers.set(id, {
            name: transfer.name,
            timestamp: Date.now()
          });
          Logger.info('TransferMonitor', `Watching: ${transfer.name}`);
        }
        break;

      case 'SEEDING':
        // Cancel ALL seeding transfers, not just watched ones
        // This ensures we cancel torrents that are already 100% complete when monitoring starts
        if (!this.watchedTransfers.has(id)) {
          this.watchedTransfers.set(id, {
            name: transfer.name,
            timestamp: Date.now()
          });
          Logger.info('TransferMonitor', `Found already-seeding transfer: ${transfer.name}`);
        }
        await this.cancelSeeding(transfer);
        this.watchedTransfers.delete(id);
        break;

      case 'COMPLETED':
        // Transfer completed without seeding, just remove from watched list
        if (this.watchedTransfers.has(id)) {
          Logger.info('TransferMonitor', `Transfer completed: ${transfer.name}`);
          this.watchedTransfers.delete(id);
        }
        break;
    }
  }
  
  async cancelSeeding(transfer) {
    try {
      await this.api.cancelTransfer(transfer.id);
      this.stats.cancelled++;
      await this.saveStats();
      await this.notifications.sendSilent(`Cancelled seeding: ${transfer.name}`, 'info');
      Logger.info('TransferMonitor', `Cancelled seeding: ${transfer.name}`);

    } catch (error) {
      Logger.error('TransferMonitor', `Failed to cancel: ${transfer.name}`, error);

      if (error.code === 'AUTH_ERROR' || error.code === 'API_ERROR') {
        Logger.warn('TransferMonitor', 'Authentication/API error during cancel, stopping monitor');
        await this.stop();
      }
    }
  }
  
  async updateCheckInterval(hasFinishing) {
    const interval = hasFinishing ?
      CONFIG.TIMERS.TRANSFER_CHECK_FAST :
      CONFIG.TIMERS.TRANSFER_CHECK_SLOW;
    
    await chrome.alarms.clear(CONFIG.ALARMS.TRANSFER_CHECK);
    await chrome.alarms.create(CONFIG.ALARMS.TRANSFER_CHECK, {
      periodInMinutes: interval / 60000
    });
  }
  
  async loadWatchedTransfers() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.WATCHED]);
    const watched = storage[CONFIG.STORAGE.KEYS.WATCHED] || {};
    
    this.watchedTransfers = new Map(Object.entries(watched));
  }
  
  async saveWatchedTransfers() {
    const watched = Object.fromEntries(this.watchedTransfers);
    
    await chrome.storage.local.set({
      [CONFIG.STORAGE.KEYS.WATCHED]: watched
    });
  }
  
  async loadStats() {
    const storage = await chrome.storage.local.get(['autoCancelStats']);
    if (storage.autoCancelStats) {
      this.stats = { ...this.stats, ...storage.autoCancelStats };
    }
  }
  
  async saveStats() {
    await chrome.storage.local.set({
      'autoCancelStats': this.stats
    });
  }
  
  getStats() {
    return this.stats;
  }
}

class NotificationService {
  constructor() {
    this.activeNotifications = new Map();
    this.notificationCounter = 0;
    this.queue = [];
    this.isProcessing = false;
    this.lastSent = 0;
    this.minInterval = 800;
    this.batchWindow = 2000;
    this.pendingBatch = new Map();
    this.batchTimer = null;
  }
  
  async broadcast(message, type = 'info', originTabId = null) {
    if (!message) return;
    
    const key = `${type}-${message}`;
    const now = Date.now();
    
    if (this.pendingBatch.has(key)) {
      const existing = this.pendingBatch.get(key);
      existing.count++;
      existing.tabIds.add(originTabId);
      return;
    }
    
    this.pendingBatch.set(key, {
      message,
      type,
      tabIds: new Set([originTabId]),
      count: 1,
      timestamp: now
    });
    
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
    }
    
    this.batchTimer = setTimeout(() => {
      this.processBatch();
    }, 300);
  }
  
  async sendSilent(message, type = 'info', originTabId = null) {
    try {
      const tabs = await chrome.tabs.query({});
      
      for (const tab of tabs) {
        if (!tab.id) continue;

        chrome.tabs.sendMessage(tab.id, {
          action: 'showNotification',
          message: String(message),
          type: String(type),
          duration: 2000
        }).catch((error) => {
          // Tab might not have content script loaded - this is expected and safe to ignore
          Logger.debug('NotificationService', `Could not send notification to tab ${tab.id}:`, error.message);
        });
      }
    } catch (error) {
      Logger.error('NotificationService', 'Tab messaging failed', error);
    }
  }
  
  async processBatch() {
    this.batchTimer = null;
    
    if (this.pendingBatch.size === 0) return;
    
    const batch = Array.from(this.pendingBatch.values());
    this.pendingBatch.clear();
    
    for (const item of batch) {
      let displayMessage = item.message;
      
      if (item.count > 1) {
        displayMessage = `${item.message} (×${item.count})`;
      }
      
      await this.sendNotification(displayMessage, item.type, Array.from(item.tabIds)[0]);
      
      await new Promise(resolve => setTimeout(resolve, this.minInterval));
    }
  }
  
  async sendNotification(message, type, originTabId) {
    const iconMap = {
      success: '✅',
      error: '❌',
      warning: '⚠️',
      info: 'ℹ️'
    };
    
    const icon = iconMap[type] || '📢';
    const notificationId = `putio-${Date.now()}-${++this.notificationCounter}`;
    
    try {
      await chrome.notifications.create(notificationId, {
        type: 'basic',
        iconUrl: 'icon.png',
        title: 'Put.io Manager',
        message: `${icon} ${message}`,
        priority: type === 'error' ? 2 : 1,
        requireInteraction: false,
        silent: false
      });
      
      this.activeNotifications.set(notificationId, {
        tabId: originTabId,
        timestamp: Date.now(),
        message,
        type
      });
      
      setTimeout(() => {
        this.clearNotification(notificationId);
      }, 4000);
      
    } catch (error) {
      Logger.error('NotificationService', 'Chrome notification failed', error);
    }
    
    try {
      const tabs = await chrome.tabs.query({});
      
      for (const tab of tabs) {
        if (!tab.id) continue;

        chrome.tabs.sendMessage(tab.id, {
          action: 'showNotification',
          message: String(message),
          type: String(type),
          duration: 2000
        }).catch((error) => {
          // Tab might not have content script loaded - this is expected and safe to ignore
          Logger.debug('NotificationService', `Could not send notification to tab ${tab.id}:`, error.message);
        });
      }
    } catch (error) {
      Logger.error('NotificationService', 'Tab messaging failed', error);
    }
    
    Logger.debug('NotificationService', 'Notification sent', {
      message,
      type,
      originTabId
    });
  }
  
  clearNotification(notificationId) {
    chrome.notifications.clear(notificationId);
    this.activeNotifications.delete(notificationId);
  }
  
  clearAllNotifications() {
    if (this.batchTimer) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    
    this.pendingBatch.clear();
    
    this.activeNotifications.forEach((_, notificationId) => {
      chrome.notifications.clear(notificationId);
    });
    this.activeNotifications.clear();
  }
}

class PageFetcher {
  async fetchPageContent(url) {
    const validation = Validators.url(url);
    
    if (!validation.valid) {
      throw new ExtensionError('Invalid URL', 'INVALID_URL');
    }
    
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CONFIG.API.TIMEOUT);
    
    try {
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      
      clearTimeout(timeoutId);
      
      if (!response.ok) {
        throw new ExtensionError(`HTTP ${response.status}`, 'HTTP_ERROR');
      }
      
      const contentType = response.headers.get('content-type');
      if (!contentType || !contentType.includes('text/html')) {
        throw new ExtensionError('Not an HTML page', 'INVALID_CONTENT');
      }
      
      const arrayBuffer = await response.arrayBuffer();
      
      if (arrayBuffer.byteLength > CONFIG.LIMITS.PAGE_FETCH_SIZE) {
        throw new ExtensionError('Page too large', 'SIZE_LIMIT');
      }
      
      const text = new TextDecoder('utf-8').decode(arrayBuffer);
      return text;
      
    } catch (error) {
      clearTimeout(timeoutId);
      
      if (error.name === 'AbortError') {
        throw new ExtensionError('Request timeout', 'TIMEOUT');
      }
      
      if (error instanceof ExtensionError) {
        throw error;
      }
      
      throw new ExtensionError('Failed to fetch page', 'FETCH_ERROR', {
        original: error.message
      });
    }
  }
  
  extractMagnetsFromHTML(html) {
    const magnets = new Set();
    const matches = html.match(CONFIG.REGEX.MAGNET_EXTRACT) || [];
    
    for (const match of matches) {
      const validation = Validators.magnet(match);
      if (validation.valid) {
        magnets.add(match);
      }
    }
    
    return Array.from(magnets);
  }
}

class BackgroundService {
  constructor() {
    this.api = new APIService();
    this.notifications = new NotificationService();
    this.monitor = new TransferMonitor(this.api, this.notifications);
    this.fetcher = new PageFetcher();
    this.initialized = false;
  }
  
  async initialize() {
    if (this.initialized) return;
    
    try {
      Logger.info('BackgroundService', 'Initializing');
      
      await this.createContextMenus();
      this.setupListeners();
      await this.loadAutoCancelState();
      this.startCleanupInterval();
      
      this.initialized = true;
      Logger.info('BackgroundService', 'Initialized successfully');
      
    } catch (error) {
      Logger.error('BackgroundService', 'Initialization failed', error);
    }
  }
  
  async createContextMenus() {
    await chrome.contextMenus.removeAll();
    
    await chrome.contextMenus.create({
      id: 'sendToPutio',
      title: 'Send to Put.io',
      contexts: ['link', 'selection', 'page'],
      documentUrlPatterns: ['https://*/*', 'http://*/*']
    });
    
    Logger.info('BackgroundService', 'Context menus created');
  }
  
  setupListeners() {
    chrome.runtime.onInstalled.addListener(() => this.handleInstall());
    chrome.runtime.onStartup.addListener(() => this.handleStartup());
    chrome.contextMenus.onClicked.addListener((info, tab) => this.handleContextMenu(info, tab));
    chrome.alarms.onAlarm.addListener((alarm) => this.handleAlarm(alarm));
    
    chrome.notifications.onClicked.addListener((notificationId) => {
      this.notifications.clearNotification(notificationId);
    });
    
    chrome.notifications.onClosed.addListener((notificationId) => {
      this.notifications.activeNotifications.delete(notificationId);
    });
    
    chrome.tabs.onRemoved.addListener((tabId) => {
      const tabNotifications = Array.from(this.notifications.activeNotifications.entries())
        .filter(([_, data]) => data.tabId === tabId);
      
      tabNotifications.forEach(([notificationId, _]) => {
        this.notifications.clearNotification(notificationId);
      });
    });
    
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      this.handleMessage(request, sender)
        .then(sendResponse)
        .catch(error => {
          Logger.error('BackgroundService', 'Message handler error', error);
          sendResponse({
            success: false,
            error: error.message
          });
        });
      return true;
    });
  }
  
  async handleInstall() {
    Logger.info('BackgroundService', 'Extension installed');
    await this.initialize();
  }
  
  async handleStartup() {
    Logger.info('BackgroundService', 'Extension started');
    await this.initialize();
  }
  
  async handleAlarm(alarm) {
    switch (alarm.name) {
      case CONFIG.ALARMS.TRANSFER_CHECK:
        await this.monitor.check();
        break;
        
      case CONFIG.ALARMS.CLEANUP:
        await Utils.cleanExpiredTransfers();
        break;
    }
  }
  
  async handleContextMenu(info, tab) {
    if (info.menuItemId !== 'sendToPutio' || !tab?.url) return;
    
    try {
      const url = new URL(tab.url);
      const isWhitelisted = await Utils.isDomainWhitelisted(url.hostname);
      
      if (!isWhitelisted) {
        await this.notifications.broadcast(
          CONFIG.MESSAGES.WARNING.NOT_WHITELISTED,
          'warning',
          tab.id
        );
        return;
      }
      
      const magnetLinks = await this.extractMagnetLinks(info, tab);
      
      if (magnetLinks.length === 0) {
        await this.notifications.broadcast(
          CONFIG.MESSAGES.WARNING.NO_MAGNETS,
          'warning',
          tab.id
        );
        return;
      }
      
      const results = await this.processMagnetLinks(magnetLinks);
      await this.notifyResults(results, magnetLinks.length, tab.id);
      
    } catch (error) {
      Logger.error('BackgroundService', 'Context menu error', error);
      await this.notifications.broadcast(
        error.message || 'An error occurred',
        'error',
        tab.id
      );
    }
  }
  
  async extractMagnetLinks(info, tab) {
    const magnetLinks = [];
    
    if (info.linkUrl) {
      const magnet = Utils.extractMagnetFromUrl(info.linkUrl);
      if (magnet) {
        magnetLinks.push(magnet);
        return [...new Set(magnetLinks)];
      }
      
      const validation = Validators.url(info.linkUrl);
      if (validation.valid && (validation.parsed.protocol === 'http:' || validation.parsed.protocol === 'https:')) {
        try {
          await this.notifications.sendSilent('Fetching page...', 'info', tab.id);
          const html = await this.fetcher.fetchPageContent(info.linkUrl);
          const pageMagnets = this.fetcher.extractMagnetsFromHTML(html);
          magnetLinks.push(...pageMagnets);
        } catch (error) {
          Logger.error('BackgroundService', 'Failed to fetch link URL', error);
        }
      }
    }
    
    if (info.selectionText) {
      const matches = info.selectionText.match(CONFIG.REGEX.MAGNET_EXTRACT) || [];
      magnetLinks.push(...matches.filter(m => Validators.magnet(m).valid));
    }
    
    if (magnetLinks.length === 0 && info.pageUrl) {
      try {
        // Check if we can execute scripts on this tab
        if (tab.url && (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://') || tab.url.startsWith('about:'))) {
          Logger.debug('BackgroundService', 'Cannot extract from restricted page', { url: tab.url });
          return magnetLinks;
        }

        const [result] = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            try {
              const magnets = new Set();
              const regex = /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"<>]*/gi;

              // Search in visible text content (more efficient)
              const textContent = document.body.textContent || '';
              const textMatches = textContent.match(regex) || [];
              textMatches.forEach(m => magnets.add(m));

              // Search in links
              const links = document.querySelectorAll('a[href*="magnet:"]');
              links.forEach(link => {
                const matches = link.href.match(regex) || [];
                matches.forEach(m => magnets.add(m));
              });

              return Array.from(magnets);
            } catch (e) {
              console.error('Magnet extraction error:', e);
              return [];
            }
          }
        });

        if (result?.result && Array.isArray(result.result)) {
          magnetLinks.push(...result.result.filter(m => Validators.magnet(m).valid));
        }
      } catch (error) {
        Logger.error('BackgroundService', 'Failed to extract from current page', error);
      }
    }
    
    return [...new Set(magnetLinks)];
  }
  
  async processMagnetLinks(magnetLinks) {
    const results = { success: 0, duplicate: 0, error: 0 };
    
    for (const magnetLink of magnetLinks) {
      const hash = Utils.extractMagnetHash(magnetLink);
      
      if (!hash) {
        results.error++;
        continue;
      }
      
      if (await Utils.isDuplicateMagnet(hash)) {
        results.duplicate++;
        continue;
      }
      
      try {
        await this.api.sendMagnet(magnetLink);
        await Utils.markMagnetSubmitted(hash, 'context_menu');
        results.success++;
        
      } catch (error) {
        Logger.error('BackgroundService', 'Failed to send magnet', error);
        results.error++;
      }
    }
    
    return results;
  }
  
  async notifyResults(results, total, tabId = null) {
    let message, type;
    
    if (total === 1) {
      if (results.success === 1) {
        message = CONFIG.MESSAGES.SUCCESS.SENT;
        type = 'success';
      } else if (results.duplicate === 1) {
        message = CONFIG.MESSAGES.WARNING.DUPLICATE;
        type = 'warning';
      } else {
        message = 'Failed to send';
        type = 'error';
      }
    } else {
      const parts = [];
      if (results.success > 0) parts.push(`${results.success} sent`);
      if (results.duplicate > 0) parts.push(`${results.duplicate} duplicates`);
      if (results.error > 0) parts.push(`${results.error} failed`);
      
      message = parts.join(', ');
      type = results.success > 0 ? 'success' :
             results.duplicate > 0 ? 'warning' : 'error';
    }
    
    await this.notifications.broadcast(message, type, tabId);
  }
  
  async handleMessage(request, sender) {
    const handlers = {
      sendToPutio: () => this.handleSendToPutio(request, sender),
      toggleAutoCancel: () => this.handleToggleAutoCancel(request),
      getAutoCancelStatus: () => this.handleGetAutoCancelStatus(),
      updateWhitelist: () => this.handleUpdateWhitelist(request),
      getWhitelist: () => this.handleGetWhitelist(),
      getLogs: () => this.handleGetLogs(request),
      clearLogs: () => this.handleClearLogs(),
      getStorageInfo: () => this.handleGetStorageInfo(),
      notify: () => this.handleNotify(request, sender)
    };
    
    const handler = handlers[request.action];
    
    if (!handler) {
      throw new ExtensionError(`Unknown action: ${request.action}`, 'INVALID_ACTION');
    }
    
    return await handler();
  }
  
  async handleNotify(request, sender) {
    const tabId = sender.tab?.id || null;
    await this.notifications.broadcast(request.message, request.type || 'info', tabId);
    return { success: true };
  }
  
  async handleSendToPutio(request, sender) {
    const hash = Utils.extractMagnetHash(request.magnetLink);
    const tabId = sender.tab?.id || null;
    
    if (!hash) {
      throw new ExtensionError(
        CONFIG.MESSAGES.ERROR.MAGNET_INVALID,
        'VALIDATION_ERROR'
      );
    }
    
    if (await Utils.isDuplicateMagnet(hash)) {
      await this.notifications.broadcast(
        CONFIG.MESSAGES.WARNING.DUPLICATE,
        'warning',
        tabId
      );
      return { success: false, error: CONFIG.MESSAGES.WARNING.DUPLICATE };
    }
    
    try {
      await this.api.sendMagnet(request.magnetLink);
      await Utils.markMagnetSubmitted(hash, 'content_script');
      await this.notifications.broadcast(
        CONFIG.MESSAGES.SUCCESS.SENT,
        'success',
        tabId
      );
      
      return { success: true };
      
    } catch (error) {
      await this.notifications.broadcast(
        error.message || 'Failed to send',
        'error',
        tabId
      );
      throw error;
    }
  }
  
  async handleToggleAutoCancel(request) {
    await chrome.storage.local.set({
      [CONFIG.STORAGE.KEYS.AUTO_CANCEL]: request.enabled
    });
    
    if (request.enabled) {
      await this.monitor.start();
    } else {
      await this.monitor.stop();
    }
    
    await this.notifications.broadcast(
      request.enabled ? CONFIG.MESSAGES.SUCCESS.ENABLED : CONFIG.MESSAGES.SUCCESS.DISABLED,
      'success'
    );
    
    return { success: true, enabled: request.enabled };
  }
  
  async handleGetAutoCancelStatus() {
    const storage = await chrome.storage.local.get([
      CONFIG.STORAGE.KEYS.AUTO_CANCEL,
      CONFIG.STORAGE.KEYS.WATCHED,
      'autoCancelStats'
    ]);
    
    return {
      success: true,
      enabled: storage[CONFIG.STORAGE.KEYS.AUTO_CANCEL] || false,
      watchedCount: Object.keys(storage[CONFIG.STORAGE.KEYS.WATCHED] || {}).length,
      stats: storage.autoCancelStats || {
        total: 0,
        completed: 0,
        seeding: 0,
        cancelled: 0,
        lastCheck: null
      }
    };
  }
  
  async handleUpdateWhitelist(request) {
    const result = await Utils.updateWhitelistedDomains(request.domains);
    
    if (result) {
      this.broadcastReloadWhitelist();
      await this.notifications.broadcast('Domain list updated', 'success');
    }
    
    return { success: result };
  }
  
  async handleGetWhitelist() {
    const domains = await Utils.getWhitelistedDomains();
    return { success: true, domains };
  }
  
  async handleGetLogs(request) {
    const logs = await Logger.getLogs({
      level: request.level,
      component: request.component,
      limit: request.limit
    });
    
    return { success: true, logs };
  }
  
  async handleClearLogs() {
    await Logger.clearLogs();
    await this.notifications.broadcast('Logs cleared', 'success');
    return { success: true };
  }
  
  async handleGetStorageInfo() {
    const storage = await chrome.storage.local.get(null);
    const size = new Blob([JSON.stringify(storage)]).size;
    
    return {
      success: true,
      size,
      items: Object.keys(storage).length
    };
  }
  
  async loadAutoCancelState() {
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.AUTO_CANCEL]);
    
    if (storage[CONFIG.STORAGE.KEYS.AUTO_CANCEL]) {
      await this.monitor.start();
    }
  }
  
  startCleanupInterval() {
    chrome.alarms.create(CONFIG.ALARMS.CLEANUP, {
      periodInMinutes: 30
    });
  }
  
  broadcastReloadWhitelist() {
    chrome.tabs.query({}, (tabs) => {
      tabs.forEach(tab => {
        if (tab.id) {
          chrome.tabs.sendMessage(tab.id, {
            action: 'reloadWhitelist'
          }).catch((error) => {
            // Tab might not have content script loaded - this is expected and safe to ignore
            Logger.debug('BackgroundService', `Could not reload whitelist in tab ${tab.id}:`, error.message);
          });
        }
      });
    });
  }
}

const service = new BackgroundService();
service.initialize();