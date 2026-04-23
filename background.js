importScripts('config.js', 'constants.js', 'idb_store.js', 'shared.js', 'state.js', 'smart_handler.js');

// --- Global Services Container ---
const Services = {
  storageRouter: null,
  storageMode: 'chrome',
  api: null,
  notifications: null,
  fetcher: null,
  monitor: null,
  state: null,
  smartHandler: null,
  initialized: false,
  stateRecovered: false,
  trackedStateWired: false,

  async _getSessionState(key) {
    if (typeof SessionState !== 'undefined' && SessionState && typeof SessionState.get === 'function') {
      return SessionState.get(key);
    }

    if (chrome?.storage?.session?.get) {
      const result = await chrome.storage.session.get(key);
      return result?.[key];
    }

    return undefined;
  },

  async _setSessionState(key, value) {
    if (typeof SessionState !== 'undefined' && SessionState && typeof SessionState.set === 'function') {
      return SessionState.set(key, value);
    }

    if (chrome?.storage?.session?.set) {
      return chrome.storage.session.set({ [key]: value });
    }

    return undefined;
  },

  async _collectTrackedValues(targetSet, fallbackKey) {
    if (targetSet && typeof targetSet._ensureLoaded === 'function') {
      await targetSet._ensureLoaded();
    }

    if (targetSet?._cache instanceof Set) {
      return Array.from(targetSet._cache);
    }

    if (targetSet instanceof Set) {
      return Array.from(targetSet);
    }

    const fallback = await this._getSessionState(fallbackKey);
    return Array.isArray(fallback) ? fallback : [];
  },

  async _restoreTrackedSet(targetSet, values, primaryStorageKey) {
    if (!targetSet) return;

    const restoreValues = Array.isArray(values) ? values : [];

    if (typeof targetSet._ensureLoaded === 'function') {
      await targetSet._ensureLoaded();
    }

    if (targetSet?._cache instanceof Set) {
      targetSet._cache = new Set(restoreValues);
      if (typeof targetSet._persist === 'function') {
        await targetSet._persist();
      } else if (primaryStorageKey) {
        await this._setSessionState(primaryStorageKey, restoreValues);
      }
      return;
    }

    if (!(targetSet instanceof Set)) {
      if (primaryStorageKey) {
        await this._setSessionState(primaryStorageKey, restoreValues);
      }
      return;
    }

    targetSet.clear();

    for (const value of restoreValues) {
      targetSet.add(value);
    }
  },

  _wireTrackedState() {
    if (!this.smartHandler || this.trackedStateWired) return;
    this.trackedStateWired = true;
  },

  async _snapshotRuntimeState() {
    try {
      const snapshotTasks = [];

      if (this.smartHandler) {
        const [processing, inFlight] = await Promise.all([
          this._collectTrackedValues(this.smartHandler.processingInputs, 'smartHandler_processingInputs'),
          this._collectTrackedValues(this.smartHandler.inFlightIdentities, 'smartHandler_inFlightIdentities')
        ]);

        snapshotTasks.push(this._setSessionState('processingInputs', processing));
        snapshotTasks.push(this._setSessionState('inFlightIdentities', inFlight));
      }

      if (this.api?.circuitBreaker?.getState) {
        snapshotTasks.push(this._setSessionState('circuitBreakerState', this.api.circuitBreaker.getState()));
      }

      await Promise.allSettled(snapshotTasks);
    } catch (error) {
      Logger.warn('[SW]', 'Failed to snapshot runtime state', error.message);
    }
  },

  async _recoverState() {
    if (this.stateRecovered) return;

    try {
      const [processing, persistedProcessing, inFlight, persistedInFlight, breakerState] = await Promise.all([
        this._getSessionState('processingInputs'),
        this._getSessionState('smartHandler_processingInputs'),
        this._getSessionState('inFlightIdentities'),
        this._getSessionState('smartHandler_inFlightIdentities'),
        this._getSessionState('circuitBreakerState')
      ]);

      const processingValues = Array.isArray(processing)
        ? processing
        : (Array.isArray(persistedProcessing) ? persistedProcessing : []);
      const inFlightValues = Array.isArray(inFlight)
        ? inFlight
        : (Array.isArray(persistedInFlight) ? persistedInFlight : []);

      if (this.smartHandler) {
        await this._restoreTrackedSet(this.smartHandler.processingInputs, processingValues, 'smartHandler_processingInputs');
        await this._restoreTrackedSet(this.smartHandler.inFlightIdentities, inFlightValues, 'smartHandler_inFlightIdentities');
      }

      if (breakerState && this.api?.circuitBreaker) {
        this.api.circuitBreaker.state = breakerState.state || 'CLOSED';
        this.api.circuitBreaker.failures = breakerState.failures || 0;
        this.api.circuitBreaker.lastFailure = breakerState.lastFailure || 0;
        this.api.circuitBreaker.successCount = 0;
      }

      if ((processingValues.length || 0) || (inFlightValues.length || 0)) {
        Logger.info('[SW]', `Recovered state: ${processingValues.length || 0} processing, ${inFlightValues.length || 0} in-flight`);
      }
    } catch (e) {
      console.warn('[SW] State recovery failed:', e.message);
    } finally {
      this.stateRecovered = true;
    }
  }
};

// --- Service Classes ---

class PersistentCircuitBreaker extends CircuitBreaker {
  async _persistState() {
    await Services._setSessionState('circuitBreakerState', {
      state: this.state,
      failures: this.failures,
      lastFailure: this.lastFailure
    });
  }

  _persistStateSafely() {
    this._persistState().catch((error) => {
      Logger.warn('CircuitBreaker', 'Failed to persist state', error.message);
    });
  }

  async execute(fn) {
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailure > this.resetTimeout) {
        this.state = 'HALF_OPEN';
        Logger.info('CircuitBreaker', 'Entering HALF_OPEN state');
        this._persistStateSafely();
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
    super.onSuccess();
    this._persistStateSafely();
  }

  onFailure() {
    super.onFailure();
    this._persistStateSafely();
  }

  reset() {
    super.reset();
    this._persistStateSafely();
  }
}

class APIService {
  constructor() {
    this.activeRequests = new Set();
    this.requestQueue = [];
    this.circuitBreaker = new PersistentCircuitBreaker({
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

  async _request(endpoint, options = {}) {
    return this.request(endpoint, options);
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

  async retryTransfer(transferId) {
    return await this._request(CONFIG.API.ENDPOINTS.TRANSFERS_RETRY || '/transfers/retry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: transferId })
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
      chrome.alarms.create(CONFIG.ALARMS.TRANSFER_CHECK, {
        periodInMinutes: CONFIG.TIMERS.TRANSFER_CHECK_SLOW / 60000
      });
    }
    // Run an immediate check so user sees results without waiting for alarm
    this.check().catch(e => Logger.error('TransferMonitor', 'Initial check failed', e));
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
      // Increment in-memory stats; check() will persist at the end of the cycle
      Services.state.getSettings().autoCancelStats.cancelled++;
      Logger.info('TransferMonitor', `Cancelled seeding: ${transfer.name}`);
      await Services.notifications.sendNotification(`Auto-cancelled seeding: ${transfer.name}`, 'success');
    } catch (error) {
      Logger.error('TransferMonitor', `Failed to cancel: ${transfer.name}`, error);
      await Services.notifications.sendNotification(`Failed to cancel seeding: ${transfer.name}`, 'error');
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
  static MAX_QUEUE_SIZE = 100;
  static ALARM_PREFIX = 'notif_';

  constructor() {
    this.queue = [];
    this.activeNotifications = 0;
  }

  enqueue(notification) {
    if (this.queue.length >= NotificationService.MAX_QUEUE_SIZE) {
      this.queue.shift();
      Logger.warn('[Notifications]', 'Queue capped, dropped oldest notification');
    }

    this.queue.push(notification);
  }

  getAlarmName(notificationId) {
    return `${NotificationService.ALARM_PREFIX}${notificationId}`;
  }

  isNotificationAlarm(alarmName) {
    return typeof alarmName === 'string' && alarmName.startsWith(NotificationService.ALARM_PREFIX);
  }

  async sendNotification(message, type = 'info', originTabId = null) {
    const notification = {
      id: `putio-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      message,
      type,
      originTabId
    };

    this.enqueue(notification);
    await this.processQueue();
  }

  async processQueue() {
    if (this.queue.length === 0 || this.activeNotifications >= CONFIG.LIMITS.MAX_NOTIFICATION_QUEUE) {
      return;
    }

    const notification = this.queue.shift();
    if (!notification) return;

    await this._deliver(notification);
  }

  async _deliver(notification) {
    this.activeNotifications++;
    let created = false;

    try {
      await chrome.notifications.create(notification.id, {
        type: 'basic', iconUrl: 'icon.png', title: 'Put.io Manager',
        message: notification.message,
        priority: notification.type === 'error' ? 2 : 1,
        silent: false
      });
      created = true;
    } catch (e) {
      Logger.error('NotificationService', 'Failed to create notification', e);
    }

    if (notification.originTabId) {
      await this.sendToTab(notification.originTabId, notification.message, notification.type);
    } else {
      const tabs = await chrome.tabs.query({ active: true });
      for (const tab of tabs) {
        await this.sendToTab(tab.id, notification.message, notification.type);
      }
    }

    if (!created) {
      this.activeNotifications = Math.max(0, this.activeNotifications - 1);
      await this.processQueue();
      return;
    }

    try {
      chrome.alarms.create(this.getAlarmName(notification.id), {
        delayInMinutes: CONFIG.TIMERS.NOTIFICATION_DURATION / 60000
      });
    } catch (e) {
      Logger.error('NotificationService', 'Failed to schedule notification expiry', e);
      this.activeNotifications = Math.max(0, this.activeNotifications - 1);
      await this.processQueue();
    }
  }

  async handleAlarm(alarm) {
    if (!this.isNotificationAlarm(alarm?.name)) return false;

    const notificationId = alarm.name.slice(NotificationService.ALARM_PREFIX.length);
    this.activeNotifications = Math.max(0, this.activeNotifications - 1);

    try {
      await chrome.notifications.clear(notificationId);
    } catch (e) {
      Logger.warn('NotificationService', `Could not clear notification ${notificationId}`, e.message);
    }

    await this.processQueue();
    return true;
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

async function initializeStorageRouter() {
  if (Services.storageRouter) return Services.storageRouter;

  const router = new StorageRouter(CONFIG);
  const initialized = await router.initialize();
  Services.storageRouter = router;
  Services.storageMode = router.mode;
  self.__storageRouter = router;

  if (!initialized) {
    Logger.warn('Storage', 'IndexedDB unavailable, using chrome fallback', {
      reason: router.initError?.message || 'unknown'
    });
  } else {
    Logger.info('Storage', 'IndexedDB backend active');
  }

  return router;
}

async function getStorageInfoSnapshot() {
  const estimate = await StorageBridge.estimateUsage();
  const mode = Services.storageRouter?.mode || estimate.mode || Services.storageMode || 'chrome';
  return {
    mode,
    size: estimate.size || 0,
    items: estimate.items || 0,
    fallback: mode === 'chrome',
    fallbackReason: Services.storageRouter?.lastFallbackError || Services.storageRouter?.initError?.message || null
  };
}

async function getSuccessfulIdentities() {
  const registry = await Utils.getIdentityRegistry();
  return Object.values(registry.identities || {})
    .filter((entry) => entry?.status === 'success' || entry?.status === 'duplicate')
    .map((entry) => entry.key)
    .filter(Boolean);
}

async function getPopupStatePayload() {
  const settings = Services.state.getSettings();
  const domains = Services.state.getDomains();
  const history = Services.state.getHistory();
  const apiKey = Services.state.getApiKey();
  const storageInfo = await getStorageInfoSnapshot();
  const stats = {
    ...settings.autoCancelStats,
    historyTotal: history.length
  };

  return {
    apiKeySet: !!apiKey,
    settings,
    domains,
    history,
    stats,
    storageInfo
  };
}

async function handleStorageProxyAction(request) {
  if (!Services.storageRouter) {
    throw new Error('Storage router not initialized');
  }

  const { method, args = [] } = request || {};
  const allowedMethods = new Set(['get', 'set', 'remove', 'clear', 'getAll', 'estimateUsage']);
  if (!allowedMethods.has(method)) {
    throw new Error('Unsupported storage proxy method');
  }

  const result = await Services.storageRouter[method](...(args || []));
  return { success: true, data: result };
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
      await initializeStorageRouter();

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
      await Services._recoverState();
      Services._wireTrackedState();
      Services.monitor = new TransferMonitor(Services.api, Services.notifications);
      Services.storageMode = Services.storageRouter?.mode || 'chrome';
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

async function ensureServicesReady() {
  await initializeServices();
  await Services._recoverState();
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
    const storageInfo = await getStorageInfoSnapshot();
    const usage = await Utils.checkStorageUsage();
    health.services.storage = {
      ...storageInfo,
      usage: usage?.usagePercent || 0,
      healthy: !usage || usage.usagePercent < 90
    };
    
    if (storageInfo.fallback || (usage && usage.usagePercent >= 90)) {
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
chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    await ensureServicesReady();
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: 'sendToPutio', title: 'Send to Put.io',
      contexts: ['link', 'selection', 'page'],
      documentUrlPatterns: ['<all_urls>']
    });
  } catch (e) {
    console.error('[onInstalled] Error:', e);
    Logger.error('[onInstalled]', e.message, { stack: e.stack, reason: details?.reason });
  }
});

// 2. Startup
chrome.runtime.onStartup.addListener(async () => {
  try {
    await ensureServicesReady();
  } catch (e) {
    console.error('[onStartup] Error:', e);
    Logger.error('[onStartup]', e.message, { stack: e.stack });
  }
});

// 3. Messages
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      await ensureServicesReady();
      const action = request.action || request.type;

      switch (action) {
        case 'storageProxy':
          return await handleStorageProxyAction(request);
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
        case 'getPopupState':
          return {
            success: true,
            state: await getPopupStatePayload()
          };
        case 'saveApiKey':
          await Services.state.setApiKey(request.apiKey || '');
          return { success: true };
        case 'getStorageInfo':
          return {
            success: true,
            ...(await getStorageInfoSnapshot())
          };
        case 'toggleAutoCancel':
          await Services.state.updateSettings({ autoCancel: request.enabled });
          if (request.enabled) await Services.monitor.start(); else await Services.monitor.stop();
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
        case 'getHistory':
          return { success: true, history: Services.state.getHistory() };
        case 'getSuccessfulIdentities':
          return { success: true, identities: await getSuccessfulIdentities() };
        case 'updateSettings':
          await Services.state.updateSettings(request.settings);
          return { success: true, settings: Services.state.getSettings() };
        case 'healthCheck':
          const health = await performHealthCheck();
          return { success: true, health };
        case 'importData':
          await Services.storageRouter.clear();
          await Services.storageRouter.set(request.data || {});
          // Re-initialize state
          await Services.state.initialize();
          return { success: true };
        case 'exportData':
          const exportData = await Services.storageRouter.getAll();
          return { success: true, data: exportData };
        case 'runCleanup':
          await performPeriodicCleanup();
          return { success: true };
        case 'retryTransfer':
          return {
            success: true,
            data: await Services.api.retryTransfer(request.transferId)
          };
        default:
          return { success: false, error: 'Unknown action' };
      }
    } catch (error) {
      Logger.error('MessageHandler', 'Request failed', { action: request.action || request.type, error: error.message });
      return { success: false, error: error.message };
    }
  })().then(sendResponse);
  return true;
});

// 4. Alarms
chrome.alarms.onAlarm.addListener(async (alarm) => {
  try {
    await ensureServicesReady();

    if (await Services.notifications.handleAlarm(alarm)) {
      return;
    }

    if (alarm.name === CONFIG.ALARMS.TRANSFER_CHECK) {
      if (Services.state.getSettings().autoCancel) {
        await Services.monitor.check();
      }
    }

    if (alarm.name === CLEANUP_ALARM) {
      await performPeriodicCleanup();
    }
  } catch (e) {
    console.error('[onAlarm] Error:', e);
    Logger.error('[onAlarm]', e.message, { stack: e.stack, alarmName: alarm?.name });
  }
});

// 5. Context Menu (Hybrid Scraping Implemented Here)
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  try {
    if (info?.menuItemId !== 'sendToPutio') return;

    await ensureServicesReady();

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
  } catch (e) {
    console.error('[contextMenus.onClicked] Error:', e);
    Logger.error('[contextMenus.onClicked]', e.message, { stack: e.stack, menuItemId: info?.menuItemId });
  }
});

chrome.runtime.onSuspend.addListener(() => {
  Services._snapshotRuntimeState().catch(() => {});
  Logger.flushLogs().catch(() => {});
  Services._setSessionState('swLastSuspend', Date.now()).catch(() => {});
});

// Initialize on load
ensureServicesReady().catch((error) => {
  console.error('[Background] Initial eager initialization failed:', error);
  Logger.error('Background', 'Initial eager initialization failed', {
    message: error.message,
    stack: error.stack
  });
});
