importScripts('config.js', 'constants.js', 'shared.js', 'state.js', 'smart_handler.js');

// --- Global Services Container ---
const Services = {
  api: null,
  notifications: null,
  fetcher: null,
  monitor: null,
  state: null,
  smartHandler: null,
  initialized: false // Track initialization state
};

// --- Service Classes ---

class APIService {
  constructor() {
    this.activeRequests = new Set();
    this.requestQueue = [];
    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: 5,
      resetTimeout: 60000
    });
  }

  async request(endpoint, options = {}) {
    return this.circuitBreaker.execute(async () => {
      const apiKey = Services.state.getApiKey();

      if (!apiKey) {
        throw new ExtensionError(CONFIG.MESSAGES.ERROR.API_KEY_REQUIRED, 'AUTH_ERROR');
      }

      await this.waitForSlot();
      const requestId = this.generateRequestId();
      this.activeRequests.add(requestId);

      try {
        const url = this.buildUrl(endpoint, apiKey);

        const response = await Utils.fetchWithRetry(url, {
          ...options,
          headers: {
            'Accept': 'application/json',
            ...options.headers
          }
        }, {
          maxAttempts: CONFIG.API.RETRY_ATTEMPTS,
          baseDelay: CONFIG.API.RETRY_DELAY,
          timeout: CONFIG.API.TIMEOUT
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
        this.processQueue();
      }
    });
  }

  buildUrl(endpoint, apiKey) {
    const url = new URL(`${CONFIG.API.BASE_URL}${endpoint}`);
    url.searchParams.set('oauth_token', apiKey);
    return url.toString();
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
    } catch (e) { }

    const message = errorData.error_message || `HTTP ${response.status} error`;
    throw new ExtensionError(message, 'API_ERROR', {
      status: response.status,
      endpoint,
      response: errorData
    });
  }

  async waitForSlot() {
    const MAX_QUEUE_SIZE = 20;
    
    if (this.requestQueue.length >= MAX_QUEUE_SIZE) {
      throw new ExtensionError(
        'Too many pending requests. Please try again later.',
        'QUEUE_FULL'
      );
    }
    
    while (this.activeRequests.size >= CONFIG.LIMITS.MAX_CONCURRENT_REQUESTS) {
      await new Promise(resolve => this.requestQueue.push(resolve));
    }
  }

  processQueue() {
    const resolve = this.requestQueue.shift();
    if (resolve) resolve();
  }

  generateRequestId() {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }

  async sendMagnet(magnetLink) {
    return await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_ADD, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ url: magnetLink, save_parent_id: '0' }).toString()
    });
  }

  async getTransfers() {
    const response = await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_LIST);
    return response.transfers || [];
  }

  async cancelTransfer(transferId) {
    return await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_CANCEL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ transfer_ids: String(transferId) }).toString()
    });
  }
  
  /**
   * Batch cancel multiple transfers
   */
  async batchCancelTransfers(transferIds) {
    if (!transferIds || transferIds.length === 0) return { success: true, cancelled: 0 };
    
    return await this.request(CONFIG.API.ENDPOINTS.TRANSFERS_CANCEL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ transfer_ids: transferIds.join(',') }).toString()
    });
  }
  
  /**
   * Get circuit breaker state for health checks
   */
  getCircuitBreakerState() {
    return this.circuitBreaker.getState();
  }
}

class TransferMonitor {
  constructor(api, notifications) {
    this.api = api;
    this.notifications = notifications;
    this.consecutiveErrors = 0;
    this.isChecking = false;
    this.errorBackoff = CONFIG.TIMERS.TRANSFER_CHECK_SLOW;
  }

  async start() {
    const alarm = await chrome.alarms.get(CONFIG.ALARMS.TRANSFER_CHECK);
    if (!alarm) {
      chrome.alarms.create(CONFIG.ALARMS.TRANSFERS_CHECK, {
        periodInMinutes: CONFIG.TIMERS.TRANSFER_CHECK_SLOW / 60000
      });
    }
  }

  async stop() {
    await chrome.alarms.clear(CONFIG.ALARMS.TRANSFER_CHECK);
    this.isChecking = false;
  }

  async check() {
    if (this.isChecking) return;
    this.isChecking = true;

    try {
      const transfers = await this.api.getTransfers();
      let hasFinishing = false;
      const settings = Services.state.getSettings();
      const stats = settings.autoCancelStats;
      const watched = settings.watchedTransfers;

      stats.total = transfers.length;
      stats.completed = 0;
      stats.seeding = 0;

      for (const transfer of transfers) {
        if (transfer.status === 'COMPLETED') stats.completed++;
        else if (transfer.status === 'SEEDING') stats.seeding++;
        else if (transfer.status === 'FINISHING') hasFinishing = true;

        await this.processTransfer(transfer, watched);
      }

      stats.lastCheck = Date.now();
      this.consecutiveErrors = 0;
      
      // Reset backoff on success
      this.errorBackoff = CONFIG.TIMERS.TRANSFER_CHECK_SLOW;
      
      await Services.state.updateSettings({ watchedTransfers: watched, autoCancelStats: stats });
      await this.updateCheckInterval(hasFinishing, false);

    } catch (error) {
      this.consecutiveErrors = (this.consecutiveErrors || 0) + 1;
      Logger.error('Monitor', 'Check failed', error);
      
      // Exponential backoff on error, max 5 minutes
      this.errorBackoff = Math.min(this.errorBackoff * 2, 300000);
      await this.updateCheckInterval(false, true);
      
      if (this.consecutiveErrors === 5) {
        await Services.notifications.sendNotification(
          'Transfer monitor encountered repeated errors. Will retry automatically.',
          'error'
        );
      }
    } finally {
      this.isChecking = false;
    }
  }

  async processTransfer(transfer, watchedTransfers) {
    const id = String(transfer.id);
    switch (transfer.status) {
      case 'FINISHING':
        if (!watchedTransfers[id]) watchedTransfers[id] = { name: transfer.name, timestamp: Date.now() };
        break;
      case 'SEEDING':
        if (!watchedTransfers[id]) watchedTransfers[id] = { name: transfer.name, timestamp: Date.now() };
        await this.cancelSeeding(transfer);
        delete watchedTransfers[id];
        break;
      case 'COMPLETED':
        if (watchedTransfers[id]) delete watchedTransfers[id];
        break;
    }
  }

  async cancelSeeding(transfer) {
    try {
      await this.api.cancelTransfer(transfer.id);
      const stats = Services.state.getSettings().autoCancelStats;
      stats.cancelled++;
      await Services.state.updateSettings({ autoCancelStats: stats });
      Logger.info('TransferMonitor', `Cancelled seeding: ${transfer.name}`);
      await Services.notifications.sendNotification(`Auto-cancelled seeding: ${transfer.name}`, 'success');
    } catch (error) {
      Logger.error('TransferMonitor', `Failed to cancel: ${transfer.name}`, error);
    }
  }

  async updateCheckInterval(hasFinishing, hasError) {
    let interval;
    
    if (hasError) {
      // Use backoff interval
      interval = this.errorBackoff;
    } else if (hasFinishing) {
      interval = CONFIG.TIMERS.TRANSFER_CHECK_FAST;
    } else {
      interval = CONFIG.TIMERS.TRANSFER_CHECK_SLOW;
    }
    
    await chrome.alarms.create(CONFIG.ALARMS.TRANSFER_CHECK, { periodInMinutes: interval / 60000 });
  }
}

class NotificationService {
  constructor() {
    this.queue = [];
    this.activeNotifications = 0;
  }

  async sendNotification(message, type = 'info', originTabId = null) {
    if (this.activeNotifications >= CONFIG.LIMITS.MAX_NOTIFICATION_QUEUE) {
      this.queue.push({ message, type, originTabId });
      return;
    }

    this.activeNotifications++;
    const notificationId = `putio-${Date.now()}`;
    try {
      await chrome.notifications.create(notificationId, {
        type: 'basic', iconUrl: 'icon.png', title: 'Put.io Manager',
        message: message, priority: type === 'error' ? 2 : 1, silent: false
      });
    } catch (e) {
      Logger.error('NotificationService', 'Failed to create notification', e);
    }

    setTimeout(() => {
      this.activeNotifications--;
      this.processQueue();
    }, CONFIG.TIMERS.NOTIFICATION_DURATION);

    if (originTabId) this.sendToTab(originTabId, message, type);
    else {
      const tabs = await chrome.tabs.query({ active: true });
      for (const tab of tabs) this.sendToTab(tab.id, message, type);
    }
  }

  processQueue() {
    if (this.queue.length > 0 && this.activeNotifications < CONFIG.LIMITS.MAX_NOTIFICATION_QUEUE) {
      const item = this.queue.shift();
      this.sendNotification(item.message, item.type, item.originTabId);
    }
  }

  async sendToTab(tabId, message, type) {
    try {
      await chrome.tabs.sendMessage(tabId, { action: 'showNotification', message, type });
    } catch (e) {
      Logger.warn('NotificationService', `Could not send message to tab ${tabId}`, e.message);
    }
  }
}

// --- Periodic Cleanup ---

const CLEANUP_ALARM = 'periodicCleanup';

async function emitOperationPhase(phasePayload, tabId = null) {
  const message = { action: 'operationPhase', ...phasePayload };

  if (tabId) {
    try {
      await chrome.tabs.sendMessage(tabId, message);
    } catch (e) {
      // Tab may not have a content script; ignore.
    }
  }

  try {
    await chrome.runtime.sendMessage(message);
  } catch (e) {
    // No popup/runtime listener currently connected.
  }
}

function formatResultMessage(result) {
  if (!result) return 'Unknown result';

  switch (result.resultCode) {
    case CONFIG.RESULTS.ACCEPTED_PARTIAL:
      return `Added ${result.count || 0} items (${result.duplicateCount || 0} duplicates skipped)`;
    case CONFIG.RESULTS.ACCEPTED:
      return result.count > 1 ? `Added ${result.count} items` : CONFIG.MESSAGES.SUCCESS.SENT;
    case CONFIG.RESULTS.DUPLICATE:
      return 'Already added';
    case CONFIG.RESULTS.DUPLICATE_ALL:
      return 'All extracted items were already added';
    case CONFIG.RESULTS.IN_FLIGHT:
      return 'Already processing this item';
    default:
      return result.message || 'Request failed';
  }
}

async function performPeriodicCleanup() {
  Logger.info('Background', 'Running periodic cleanup');
  
  try {
    // Check storage usage
    const usage = await Utils.checkStorageUsage();
    
    // Clean expired transfers
    const cleanedTransfers = await Utils.cleanExpiredTransfers();
    const cleanedIdentities = await Utils.cleanExpiredIdentityRegistry();
    
    // Clean orphaned watched transfers (older than 24 hours)
    const settings = Services.state.getSettings();
    const watched = settings.watchedTransfers || {};
    const now = Date.now();
    const maxAge = 24 * 60 * 60 * 1000; // 24 hours
    
    let cleanedWatched = 0;
    for (const [id, data] of Object.entries(watched)) {
      if (now - data.timestamp > maxAge) {
        delete watched[id];
        cleanedWatched++;
      }
    }
    
    if (cleanedWatched > 0) {
      await Services.state.updateSettings({ watchedTransfers: watched });
    }
    
    // Proactive cleanup if storage is high
    if (usage && usage.usagePercent > 75) {
      await Utils.proactiveCleanup();
    }
    
    Logger.info('Background', `Cleanup complete: ${cleanedTransfers} transfers, ${cleanedIdentities} identities, ${cleanedWatched} watched`);
    
  } catch (error) {
    Logger.error('Background', 'Periodic cleanup failed', error);
  }
}

// --- Initialization ---

let initializationPromise = null;

async function initializeServices() {
  // Prevent concurrent initialization
  if (initializationPromise) {
    return initializationPromise;
  }

  // Already initialized
  if (Services.initialized) {
    return;
  }

  initializationPromise = (async () => {
    try {
      Services.state = new StateManager();
      await Services.state.initialize();
      
      // Check for interrupted operations
      const pendingState = await Utils.getProcessingState();
      if (pendingState && Date.now() - pendingState.timestamp < 300000) {
        Logger.info('Background', 'Found interrupted operation', pendingState);
        // Create notification service early to notify
        Services.notifications = new NotificationService();
        await Services.notifications.sendNotification(
          'Previous operation may have been interrupted. Please retry if needed.',
          'warning'
        );
      }
      await Utils.clearProcessingState();
      
      Services.api = new APIService();
      Services.notifications = Services.notifications || new NotificationService();
      Services.smartHandler = new SmartLinkHandler(Services.api);
      Services.monitor = new TransferMonitor(Services.api, Services.notifications);
      Services.initialized = true;

      if (Services.state.getSettings().autoCancel) {
        Services.monitor.start().catch(e => Logger.error('Background', 'Monitor start failed', e));
      }
      
      // Setup periodic cleanup alarm
      chrome.alarms.create(CLEANUP_ALARM, {
        periodInMinutes: 60 // Every hour
      });
      
      Logger.info('Background', 'Services initialized successfully');
    } catch (error) {
      Logger.error('Background', 'Failed to initialize services', error);
      throw error;
    } finally {
      initializationPromise = null;
    }
  })();

  return initializationPromise;
}

// --- Health Check ---

async function performHealthCheck() {
  const health = {
    status: 'healthy',
    timestamp: Date.now(),
    services: {
      api: Services.api?.getCircuitBreakerState?.() || { state: 'unknown' },
      monitor: Services.monitor?.isChecking ? 'checking' : 'idle',
      storage: null
    },
    version: chrome.runtime.getManifest().version
  };
  
  try {
    const usage = await Utils.checkStorageUsage();
    health.services.storage = {
      usage: usage?.usagePercent || 0,
      healthy: !usage || usage.usagePercent < 90
    };
    
    if (usage && usage.usagePercent >= 90) {
      health.status = 'degraded';
    }
  } catch (e) {
    health.services.storage = { error: e.message };
    health.status = 'degraded';
  }
  
  if (health.services.api.state === 'OPEN') {
    health.status = 'degraded';
  }
  
  return health;
}

// 1. Installation
chrome.runtime.onInstalled.addListener(async () => {
  await initializeServices();
  chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'sendToPutio', title: 'Send to Put.io',
    contexts: ['link', 'selection', 'page'],
    documentUrlPatterns: ['<all_urls>']
  });
});

// 2. Startup
chrome.runtime.onStartup.addListener(async () => await initializeServices());

// 3. Messages
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (!Services.initialized) await initializeServices();

      switch (request.action) {
        case 'sendToPutio':
          if (!request.magnetLink) throw new Error('No link provided');
          const operationId = request.operationId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const source = request.source || 'extension_msg';
          const result = await Services.smartHandler.process(request.magnetLink, source, {
            operationId,
            onPhase: (phasePayload) => {
              emitOperationPhase({
                ...phasePayload,
                input: request.magnetLink,
                source
              }, sender?.tab?.id);
            }
          });
          return result;
        case 'getStorageInfo':
          const storage = await chrome.storage.local.get(null);
          const size = new Blob([JSON.stringify(storage)]).size;
          return { success: true, size, items: Object.keys(storage).length };
        case 'toggleAutoCancel':
          await Services.state.updateSettings({ autoCancel: request.enabled });
          if (request.enabled) Services.monitor.start(); else Services.monitor.stop();
          return { success: true, enabled: request.enabled };
        case 'getAutoCancelStatus':
          const s = Services.state.getSettings();
          return { success: true, enabled: s.autoCancel, stats: s.autoCancelStats };
        case 'getWhitelist':
          return { success: true, domains: Services.state.getDomains() };
        case 'updateWhitelist':
          await Services.state.updateDomains(request.domains);
          return { success: true, domains: request.domains };
        case 'getLogs':
          const logs = await Logger.getLogs();
          return { success: true, logs };
        case 'getForensicEvents':
          const events = await Utils.getForensicEvents(request.limit || 80);
          return { success: true, events };
        case 'getHistory':
          return { success: true, history: Services.state.getHistory() };
        case 'updateSettings':
          await Services.state.updateSettings(request.settings);
          return { success: true, settings: Services.state.getSettings() };
        case 'healthCheck':
          const health = await performHealthCheck();
          return { success: true, health };
        case 'importData':
          // Clear existing data
          await chrome.storage.local.clear();
          // Import new data
          await chrome.storage.local.set(request.data);
          // Re-initialize state
          await Services.state.initialize();
          return { success: true };
        case 'exportData':
          const exportData = await chrome.storage.local.get(null);
          return { success: true, data: exportData };
        case 'runCleanup':
          await performPeriodicCleanup();
          return { success: true };
        default:
          return { success: false, error: 'Unknown action' };
      }
    } catch (error) {
      Logger.error('MessageHandler', 'Request failed', { action: request.action, error: error.message });
      return { success: false, error: error.message };
    }
  })().then(sendResponse);
  return true;
});

// 4. Alarms
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === CONFIG.ALARMS.TRANSFER_CHECK) {
    if (!Services.initialized) await initializeServices();
    if (Services.state.getSettings().autoCancel) await Services.monitor.check();
  }
  
  if (alarm.name === CLEANUP_ALARM) {
    if (!Services.initialized) await initializeServices();
    await performPeriodicCleanup();
  }
});

// 5. Context Menu (Hybrid Scraping Implemented Here)
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info?.menuItemId !== 'sendToPutio') return;
    if (!Services.initialized) await initializeServices();

    let target = info.linkUrl || info.selectionText || info.pageUrl;

    if (target) {
      target = target.trim();
      try {
        await Services.notifications.sendNotification('Processing...', 'info', tab?.id);

        // --- HYBRID ROBUSTNESS CHECK ---
        // If it's a PAGE interaction (not a specific link click) and NOT a YTDL site
        // We try Client-Side Scraping first for max coverage (JS-rendered sites)
        let handled = false;

        if (info.pageUrl && target === info.pageUrl && !Services.smartHandler.isYtDlSupported(target)) {
          if (tab?.id) {
            try {
              const scrapeRes = await chrome.tabs.sendMessage(tab.id, { action: 'scrapeMagnets' });
              if (scrapeRes && scrapeRes.success && scrapeRes.magnets.length > 0) {
                Logger.info('ContextMenu', `Scraped ${scrapeRes.magnets.length} magnets from tab DOM`);

                // Process magnets in parallel
                const results = await Services.smartHandler.handleMagnetsParallel(
                  scrapeRes.magnets,
                  'dom_scrape'
                );
                
                const added = results.filter(r => r.success).length;
                const duplicates = results.filter(r => r.resultCode === CONFIG.RESULTS.DUPLICATE).length;
                let msg = 'Found items but failed to add';
                let type = 'error';
                if (added > 0) {
                  msg = duplicates > 0
                    ? `Added ${added} items (${duplicates} duplicates skipped)`
                    : `Added ${added} items`;
                  type = 'success';
                } else if (duplicates > 0) {
                  msg = 'All scraped items were already added';
                  type = 'info';
                }
                await Services.notifications.sendNotification(msg, type, tab.id);
                handled = true;
              }
            } catch (e) {
              // Scrape failed (maybe content script not loaded or protected page)
              // Fallback to server-side fetch below
            }
          }
        }

        if (!handled) {
          // Standard Path: SmartHandler (checks YTDL -> Fetches Page -> Parses)
          const res = await Services.smartHandler.process(target, 'context_menu', {
            onPhase: (phasePayload) => emitOperationPhase({
              ...phasePayload,
              input: target,
              source: 'context_menu'
            }, tab?.id)
          });

          const msg = formatResultMessage(res);
          const notificationType = res.resultCode === CONFIG.RESULTS.IN_FLIGHT
            ? 'info'
            : res.success ? (
            res.resultCode === CONFIG.RESULTS.DUPLICATE ||
            res.resultCode === CONFIG.RESULTS.DUPLICATE_ALL
              ? 'info'
              : 'success'
          ) : 'error';

          await Services.notifications.sendNotification(msg, notificationType, tab?.id);
        }

      } catch (error) {
        await Services.notifications.sendNotification(error.message, 'error', tab?.id);
      }
    }
});

// Initialize on load
initializeServices().catch(console.error);
