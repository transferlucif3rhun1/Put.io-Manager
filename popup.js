/**
 * Put.io Manager - Popup Application
 * 
 * Features:
 * - Real-time connection status
 * - Auto-load logs when switching tabs
 * - Optimized rendering with document fragments
 * - Visibility-based polling (only when visible)
 * - Empty states and loading skeletons
 * - Improved history display with magnet name extraction
 * - Keyboard navigation support
 * - Hash-based duplicate detection display
 */
class PopupApp {
  constructor() {
    this.elements = {};
    this.state = null;
    this.stats = null;
    this.historyData = [];
    this.dataSizeKB = 0;
    this.autoRefreshInterval = null;
    this.currentTab = 'dashboard';
    this.hasLoadedLogs = false;
    this.currentOperationId = null;
    this.currentPhase = 'IDLE';
    this._active = true;
    this._loadPromise = null;
    this._loadVersion = 0;
    this._messageListener = null;
    this._visibilityChangeHandler = null;
    this._unloadHandler = null;
  }

  async init() {
    try {
      this.cacheElements();
      this.injectDynamicStyles();
      this.bindEvents();
      this.setupKeyboardNavigation();
      this.setOperationState('IDLE');
      
      await this.loadState();
      this.setupAutoRefresh();
      
      Logger.info('Popup', 'Initialized');
    } catch (e) {
      console.error('PopupApp init failed', e);
      document.body.innerHTML = `
        <div class="error-state" style="padding:40px;text-align:center;color:#ef4444;">
          <div style="font-size:32px;margin-bottom:16px;">⚠️</div>
          <div style="font-size:14px;margin-bottom:8px;">Failed to initialize</div>
          <div style="font-size:12px;color:#888;">Please reload the extension</div>
        </div>
      `;
    }
  }

  cacheElements() {
    this.elements = {
      // Navigation
      navBar: document.querySelector('.nav-bar'),
      navItems: document.querySelectorAll('.nav-item'),
      views: document.querySelectorAll('.view'),
      
      // Header
      connectionStatus: document.getElementById('connectionStatus'),
      
      // Dashboard
      quickAddInput: document.getElementById('quickAddInput'),
      quickAddBtn: document.getElementById('quickAddBtn'),
      dashWandBtn: document.getElementById('dashWandBtn'),
      operationState: document.getElementById('operationState'),
      addStatus: document.getElementById('addStatus'),
      historyList: document.getElementById('historyList'),
      clearHistoryBtn: document.getElementById('clearHistoryBtn'),
      
      // Stats
      statTotal: document.getElementById('statTotal'),
      statSuccess: document.getElementById('statSuccess'),
      statCancelled: document.getElementById('statCancelled'),
      statStorage: document.getElementById('statStorage'),
      topSourcesList: document.getElementById('topSourcesList'),
      
      // Logs
      logsContainer: document.getElementById('logsContainer'),
      refreshLogs: document.getElementById('refreshLogs'),
      
      // Settings
      apiKeyInput: document.getElementById('apiKeyInput'),
      saveApiKey: document.getElementById('saveApiKey'),
      apiStatus: document.getElementById('apiStatus'),
      whitelistInput: document.getElementById('whitelistInput'),
      addWhitelistBtn: document.getElementById('addWhitelistBtn'),
      whitelistContainer: document.getElementById('whitelistContainer'),
      magicWandBtn: document.getElementById('magicWandBtn'),
      autoCancelToggle: document.getElementById('autoCancelToggle'),
      retentionInput: document.getElementById('retentionInput'),
      settingsStatus: document.getElementById('settingsStatus')
    };
  }

  bindEvents() {
    // Navigation
    this.elements.navItems.forEach(item => {
      item.addEventListener('click', (e) => this.switchTab(e.target.dataset.tab));
    });

    // Dashboard
    this.elements.quickAddBtn.addEventListener('click', () => this.handleAdd());
    this.elements.quickAddInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.handleAdd();
    });
    this.elements.dashWandBtn.addEventListener('click', () => this.grabCurrentPage());
    this.elements.clearHistoryBtn.addEventListener('click', () => this.toggleHistoryFilter());

    // Settings
    this.elements.saveApiKey.addEventListener('click', () => this.saveApiKey());
    this.elements.addWhitelistBtn.addEventListener('click', () => this.addDomain());
    this.elements.whitelistInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.addDomain();
    });
    this.elements.magicWandBtn.addEventListener('click', () => this.addCurrentSite());
    this.elements.autoCancelToggle.addEventListener('change', (e) => this.toggleAutoCancel(e.target.checked));
    this.elements.retentionInput.addEventListener('change', (e) => this.updateRetention(e.target.value));

    // Logs
    this.elements.refreshLogs.addEventListener('click', () => this.loadLogs());

    this._messageListener = (request) => {
      if (!this._active) return;
      if (request.action === 'operationPhase') {
        this.handleOperationPhase(request);
      }
    };

    chrome.runtime.onMessage.addListener(this._messageListener);
  }

  injectDynamicStyles() {
    if (document.getElementById('popup-dynamic-styles')) {
      return;
    }

    const style = document.createElement('style');
    style.id = 'popup-dynamic-styles';
    style.textContent = `
      .transfer-retry-btn {
        background: rgba(255, 107, 107, 0.15);
        border: 1px solid rgba(255, 107, 107, 0.3);
        color: #ff6b6b;
        padding: 2px 8px;
        border-radius: 4px;
        cursor: pointer;
        font-size: 11px;
        transition: all 0.2s;
      }

      .transfer-retry-btn:hover:not(:disabled),
      .transfer-retry-btn:focus-visible:not(:disabled) {
        background: rgba(255, 107, 107, 0.25);
      }

      .transfer-retry-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
    `;

    document.head.appendChild(style);
  }

  setOperationState(phase, operationId = null) {
    this.currentPhase = phase || 'IDLE';
    if (operationId) this.currentOperationId = operationId;

    if (!this.elements.operationState) return;

    const displayMap = {
      IDLE: 'IDLE',
      VALIDATING: 'VALIDATING INPUT',
      FETCHING_PAGE: 'FETCHING PAGE',
      EXTRACTING: 'EXTRACTING LINKS',
      CHECKING_DUPES: 'CHECKING DUPLICATES',
      SENDING: 'SENDING TO PUT.IO',
      DUPLICATE: 'ALREADY ADDED',
      SUCCESS: 'COMPLETED',
      ERROR: 'FAILED'
    };

    this.elements.operationState.textContent = displayMap[this.currentPhase] || this.currentPhase;
  }

  handleOperationPhase(payload) {
    const phase = payload.phase || 'IDLE';
    this.setOperationState(phase, payload.operationId || null);

    if (phase === 'DUPLICATE') {
      this.showStatus(payload.message || 'Already added', 'info');
    } else if (phase === 'ERROR') {
      this.showStatus(payload.message || 'Request failed', 'error');
    } else if (phase === 'SUCCESS') {
      this.showStatus(payload.message || 'Done', 'success');
    }
  }

  /**
   * Setup keyboard navigation for tabs
   */
  setupKeyboardNavigation() {
    const tabs = Array.from(this.elements.navItems);
    
    tabs.forEach((tab, index) => {
      // Set initial tabindex
      tab.setAttribute('tabindex', tab.classList.contains('active') ? '0' : '-1');
      
      tab.addEventListener('keydown', (e) => {
        let newIndex = index;
        
        switch (e.key) {
          case 'ArrowRight':
          case 'ArrowDown':
            newIndex = (index + 1) % tabs.length;
            break;
          case 'ArrowLeft':
          case 'ArrowUp':
            newIndex = (index - 1 + tabs.length) % tabs.length;
            break;
          case 'Home':
            newIndex = 0;
            break;
          case 'End':
            newIndex = tabs.length - 1;
            break;
          default:
            return;
        }
        
        e.preventDefault();
        this.switchTab(tabs[newIndex].dataset.tab);
        tabs[newIndex].focus();
      });
    });
  }

  switchTab(tabName) {
    this.currentTab = tabName;
    
    // Update tab states
    this.elements.navItems.forEach(tab => {
      const isActive = tab.dataset.tab === tabName;
      tab.classList.toggle('active', isActive);
      tab.setAttribute('aria-selected', isActive);
      tab.setAttribute('tabindex', isActive ? '0' : '-1');
    });

    // Update views
    this.elements.views.forEach(view => {
      view.classList.toggle('active', view.id === tabName);
    });
    
    // Auto-load logs when switching to logs tab
    if (tabName === 'logs' && !this.hasLoadedLogs) {
      this.loadLogs();
    }
    
    // Refresh stats when switching to stats tab
    if (tabName === 'stats') {
      this.updateStats();
    }
  }

  /**
   * Setup visibility-based auto-refresh
   */
  setupAutoRefresh() {
    // Use visibility API to poll only when visible
    this._visibilityChangeHandler = () => {
      if (!this._active) return;

      if (document.hidden) {
        this.stopAutoRefresh();
      } else {
        this.loadState();
        this.startAutoRefresh();
      }
    };

    document.addEventListener('visibilitychange', this._visibilityChangeHandler);

    // Start only if visible
    if (!document.hidden) {
      this.startAutoRefresh();
    }
    
    // Cleanup on unload
    this._unloadHandler = () => {
      this._active = false;
      this.stopAutoRefresh();

      if (this._messageListener) {
        chrome.runtime.onMessage.removeListener(this._messageListener);
      }

      if (this._visibilityChangeHandler) {
        document.removeEventListener('visibilitychange', this._visibilityChangeHandler);
      }
    };

    window.addEventListener('unload', this._unloadHandler);
  }

  startAutoRefresh() {
    if (this.autoRefreshInterval || document.hidden || !this._active) {
      return;
    }

    this.autoRefreshInterval = setInterval(() => {
      if (!document.hidden && this._active) {
        this.loadState();
      }
    }, CONFIG.TIMERS.POPUP_REFRESH_INTERVAL);
  }

  stopAutoRefresh() {
    if (!this.autoRefreshInterval) {
      return;
    }

    clearInterval(this.autoRefreshInterval);
    this.autoRefreshInterval = null;
  }

  async loadState() {
    if (!this._active) {
      return;
    }

    this._loadVersion += 1;

    if (this._loadPromise) {
      return this._loadPromise;
    }

    this._loadPromise = (async () => {
      let processedVersion = 0;

      while (this._active && processedVersion < this._loadVersion) {
        processedVersion = this._loadVersion;
        await this._doLoad();
      }
    })();

    try {
      return await this._loadPromise;
    } finally {
      this._loadPromise = null;
    }
  }

  async _doLoad() {
    try {
      const res = await chrome.runtime.sendMessage({ action: 'getPopupState' });
      const state = res?.success ? res.state : null;
      if (!state) {
        throw new Error('Failed to get popup state');
      }

      if (!this._active) {
        return;
      }

      this.state = state;
      this.historyData = state.history || [];
      const settings = state.settings || CONFIG.DEFAULTS.SETTINGS;
      const domains = state.domains || [];

      // Update UI
      this.updateConnectionStatus(!!state.apiKeySet);
      this.renderHistory();
      this.elements.autoCancelToggle.checked = settings.autoCancel || false;
      this.elements.retentionInput.value = settings.retentionDays || 7;
      this.renderWhitelist(domains);

      // Update stats
      await this.updateStats(state);
    } catch (e) {
      console.error('Load state error', e);
    }
  }

  /**
   * Update connection status in header - DYNAMIC
   */
  updateConnectionStatus(apiKeySet) {
    const statusEl = this.elements.connectionStatus;
    const apiStatusEl = this.elements.apiStatus;
    const apiKeyInput = this.elements.apiKeyInput;

    if (apiKeySet) {
      statusEl.textContent = 'ONLINE';
      statusEl.style.borderColor = '#10b981';
      statusEl.style.color = '#10b981';

      apiStatusEl.textContent = 'SET';
      apiStatusEl.className = 'status-badge success';

      // Show masked placeholder so user knows a key is saved
      if (!apiKeyInput.value) {
        apiKeyInput.placeholder = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (saved)';
      }
    } else {
      statusEl.textContent = 'OFFLINE';
      statusEl.style.borderColor = '#ef4444';
      statusEl.style.color = '#ef4444';

      apiStatusEl.textContent = 'NOT SET';
      apiStatusEl.className = 'status-badge error';

      apiKeyInput.value = '';
      apiKeyInput.placeholder = 'Oauth Token';
    }
  }

  /**
   * Render history with document fragment for performance
   */
  renderHistory() {
    const container = this.elements.historyList;
    
    if (this.historyData.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📥</div>
          <div class="empty-title">No transfers yet</div>
          <div class="empty-desc">Add a magnet link to get started</div>
        </div>
      `;
      return;
    }

    // Use document fragment for batch DOM update
    const fragment = document.createDocumentFragment();
    
    this.historyData.forEach(item => {
      fragment.appendChild(this.createHistoryItem(item));
    });
    
    container.innerHTML = '';
    container.appendChild(fragment);
  }

  /**
   * Create history item element with improved display
   */
  createHistoryItem(item) {
    const div = document.createElement('div');
    div.className = 'history-item';
    
    const name = this.extractMagnetName(item.value);
    const timeAgo = Utils.formatTimeAgo(item.timestamp);
    const isDuplicate = !!item.meta?.isDuplicate;
    const retryTransferId = item.meta?.transferId || item.transferId || item.id || null;
    const isRetryable = !isDuplicate && retryTransferId && ['failed', 'error'].includes(item.status);
    const statusIcon = isDuplicate ? '≈' : (item.status === 'success' ? '✓' : '✕');
    const hash = item.meta?.hash ? item.meta.hash.substring(0, 8) : null;
    
    // Build meta text with hash info
    let metaText = timeAgo;
    if (item.source) metaText += ` • ${item.source}`;
    if (hash && item.status === 'success') metaText += ` • ${hash}`;
    if (item.meta?.resultCode) metaText += ` • ${item.meta.resultCode.toUpperCase()}`;
    if (isDuplicate) metaText += ' • DUPLICATE';
    
    div.innerHTML = `
      <div class="item-icon ${item.status}">${statusIcon}</div>
      <div class="item-content">
        <span class="item-title" title="${Utils.sanitizeHTML(item.value)}">${Utils.sanitizeHTML(name)}</span>
        <span class="item-meta">${metaText}</span>
      </div>
      <div class="item-actions">
        <button class="action-btn copy-btn" title="Copy" data-value="${Utils.sanitizeHTML(item.value)}">📋</button>
        ${isRetryable ? `<button class="action-btn retry-btn transfer-retry-btn" title="Retry transfer" type="button">↻ Retry</button>` : ''}
      </div>
    `;
    
    // Bind copy button
    const copyBtn = div.querySelector('.copy-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(item.value);
        this.showStatus('Copied to clipboard', 'success');
      });
    }
    
    // Bind retry button
    const retryBtn = div.querySelector('.retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        retryBtn.disabled = true;
        retryBtn.textContent = 'Retrying...';

        try {
          const response = await chrome.runtime.sendMessage({
            type: 'retryTransfer',
            transferId: retryTransferId
          });

          if (response?.success) {
            retryBtn.textContent = 'Retried ✓';
            await this.loadState();
          } else {
            retryBtn.textContent = 'Failed ✗';
            retryBtn.disabled = false;
            this.showStatus(response?.error || 'Retry failed', 'error');
          }
        } catch (error) {
          retryBtn.textContent = 'Error ✗';
          retryBtn.disabled = false;
          this.showStatus(error?.message || 'Retry failed', 'error');
        }
      });
    }
    
    return div;
  }

  /**
   * Extract display name from magnet link
   */
  extractMagnetName(magnetLink) {
    try {
      // Try to get dn parameter
      const url = new URL(magnetLink);
      const dn = url.searchParams.get('dn');
      if (dn) return decodeURIComponent(dn);
      
      // Fallback to hash
      const match = magnetLink.match(/btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
      if (match) return `Transfer ${match[1].substring(0, 8)}...`;
      
      // Truncate URL
      return magnetLink.substring(0, 40) + '...';
    } catch {
      return magnetLink.substring(0, 40) + '...';
    }
  }

  setQuickAddBusy(isBusy) {
    this.elements.quickAddBtn.disabled = isBusy;
    this.elements.quickAddInput.disabled = isBusy;
    this.elements.dashWandBtn.disabled = isBusy;
    this.elements.quickAddBtn.style.opacity = isBusy ? '0.7' : '1';
  }

  async handleAdd(value = null) {
    const input = value || this.elements.quickAddInput.value.trim();
    if (!input) return;

    const operationId = `popup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.currentOperationId = operationId;
    this.setOperationState('VALIDATING', operationId);
    this.setQuickAddBusy(true);
    this.showStatus('Processing...', 'info', 0);

    try {
      const res = await chrome.runtime.sendMessage({
        action: 'sendToPutio',
        magnetLink: input,
        source: 'popup_manual',
        operationId
      });

      if (res.success && (res.resultCode === CONFIG.RESULTS.ACCEPTED || res.resultCode === CONFIG.RESULTS.ACCEPTED_PARTIAL)) {
        const message = res.resultCode === CONFIG.RESULTS.ACCEPTED_PARTIAL
          ? `Added ${res.count || 0} items (${res.duplicateCount || 0} duplicates skipped)`
          : (res.count > 1 ? `Added ${res.count} items` : CONFIG.MESSAGES.SUCCESS.SENT);
        this.setOperationState('SUCCESS', res.operationId || operationId);
        this.showStatus(message, 'success');
        this.elements.quickAddInput.value = '';
      } else if (res.success && (res.resultCode === CONFIG.RESULTS.DUPLICATE || res.resultCode === CONFIG.RESULTS.DUPLICATE_ALL)) {
        this.setOperationState('DUPLICATE', res.operationId || operationId);
        this.showStatus(res.message || 'Already added', 'info');
      } else if (res.resultCode === CONFIG.RESULTS.IN_FLIGHT) {
        this.setOperationState('CHECKING_DUPES', res.operationId || operationId);
        this.showStatus(res.message || 'Already processing', 'info');
      } else {
        this.setOperationState('ERROR', res.operationId || operationId);
        this.showStatus(res.message || res.error || 'Failed to add', 'error');
      }

      await this.loadState();
    } catch (e) {
      this.setOperationState('ERROR', operationId);
      this.showStatus(e.message || 'Request failed', 'error');
    } finally {
      this.setQuickAddBusy(false);
      setTimeout(() => {
        if (this.currentOperationId === operationId) {
          this.setOperationState('IDLE');
        }
      }, 1200);
    }
  }

  async grabCurrentPage() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && tab.url) {
        this.elements.quickAddInput.value = tab.url;
      }
    } catch (e) {
      this.showStatus('Could not get page URL', 'error');
    }
  }

  toggleHistoryFilter() {
    const btn = this.elements.clearHistoryBtn;
    const isShowingAll = btn.textContent === 'Show All';
    
    if (isShowingAll) {
      // Show all items
      btn.textContent = 'Active Only';
      this.renderHistoryFiltered(this.historyData);
    } else {
      // Show only non-duplicate items
      btn.textContent = 'Show All';
      const filtered = this.historyData.filter(h => !h.meta?.isDuplicate);
      this.renderHistoryFiltered(filtered);
    }
  }

  renderHistoryFiltered(data) {
    const container = this.elements.historyList;
    
    if (data.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📥</div>
          <div class="empty-title">No items</div>
        </div>
      `;
      return;
    }

    const fragment = document.createDocumentFragment();
    data.forEach(item => fragment.appendChild(this.createHistoryItem(item)));
    container.innerHTML = '';
    container.appendChild(fragment);
  }

  computeHistoryStats(history = this.historyData) {
    const stats = {
      total: 0,
      magnets: 0,
      urls: 0,
      files: 0,
      pages: 0,
      success: 0,
      failed: 0,
      pending: 0,
      duplicate: 0,
      today: 0,
      week: 0,
      month: 0,
      sources: {}
    };

    const now = Date.now();
    const ONE_DAY = 86400000;
    const ONE_WEEK = 7 * ONE_DAY;
    const ONE_MONTH = 30 * ONE_DAY;

    for (const entry of history || []) {
      stats.total += 1;

      switch (entry.type) {
        case 'magnet':
          stats.magnets += 1;
          break;
        case 'url':
        case 'direct_url':
          stats.urls += 1;
          break;
        case 'file':
          stats.files += 1;
          break;
        case 'page':
        case 'page_parse':
          stats.pages += 1;
          break;
        default:
          break;
      }

      const isDuplicate = !!entry.meta?.isDuplicate || entry.status === 'duplicate';

      if (isDuplicate) {
        stats.duplicate += 1;
      } else if (entry.status === 'success') {
        stats.success += 1;
      } else if (entry.status === 'pending') {
        stats.pending += 1;
      } else if (entry.status === 'failed' || entry.status === 'error') {
        stats.failed += 1;
      }

      const timestamp = entry.timestamp || entry.ts || 0;
      if (timestamp) {
        const age = now - timestamp;
        if (age <= ONE_DAY) stats.today += 1;
        if (age <= ONE_WEEK) stats.week += 1;
        if (age <= ONE_MONTH) stats.month += 1;
      }

      const source = entry.source || 'unknown';
      stats.sources[source] = (stats.sources[source] || 0) + 1;
    }

    return stats;
  }

  async updateStats(popupState = null) {
    try {
      const historyStats = this.computeHistoryStats(popupState?.history || this.historyData);
      this.stats = historyStats;

      let stats = popupState?.stats || null;
      let storageInfo = popupState?.storageInfo || null;

      if (!storageInfo) {
        const storageRes = await chrome.runtime.sendMessage({ action: 'getStorageInfo' });
        if (storageRes.success) {
          storageInfo = storageRes;
        }
      }

      if (storageInfo) {
        this.dataSizeKB = (storageInfo.size / 1024).toFixed(2);
        const modeLabel = storageInfo.mode === 'indexeddb' ? 'IDB' : 'CHROME';
        this.elements.statStorage.textContent = `${this.dataSizeKB} KB (${modeLabel})`;
      }

      if (!stats) {
        const autoCancelRes = await chrome.runtime.sendMessage({ action: 'getAutoCancelStatus' });
        if (autoCancelRes.success) {
          stats = autoCancelRes.stats;
        }
      }

      this.elements.statTotal.textContent = historyStats.total;
      this.elements.statCancelled.textContent = stats?.cancelled || 0;

      const activeCount = historyStats.total - historyStats.duplicate;
      this.elements.statSuccess.textContent = activeCount > 0
        ? Math.round((historyStats.success / activeCount) * 100) + '%'
        : '--';

      // Render top sources from the same pass
      this.renderTopSources(historyStats.sources);

    } catch (e) {
      console.error('Stats update error', e);
    }
  }

  renderTopSources(sourceMap = this.stats?.sources || {}) {
    const sorted = Object.entries(sourceMap)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);

    const container = this.elements.topSourcesList;
    
    if (sorted.length === 0) {
      container.innerHTML = '<div style="color:#888;font-size:12px;">No data yet</div>';
      return;
    }

    container.innerHTML = sorted.map(([source, count]) => `
      <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #222;">
        <span style="color:#ddd;">${source}</span>
        <span style="color:#888;">${count}</span>
      </div>
    `).join('');
  }

  async loadLogs() {
    try {
      // Show loading state
      this.elements.logsContainer.innerHTML = `
        <div class="skeleton-item" style="background:#000;">
          <div class="skeleton skeleton-line" style="width:100%;"></div>
        </div>
        <div class="skeleton-item" style="background:#000;">
          <div class="skeleton skeleton-line" style="width:80%;"></div>
        </div>
        <div class="skeleton-item" style="background:#000;">
          <div class="skeleton skeleton-line" style="width:90%;"></div>
        </div>
      `;
      
      const res = await chrome.runtime.sendMessage({ action: 'getLogs' });
      if (res.success) {
        this.renderLogs(res.logs);
        this.hasLoadedLogs = true;
      }
    } catch (e) {
      this.elements.logsContainer.textContent = 'Failed to load logs';
    }
  }

  renderLogs(logs) {
    if (logs.length === 0) {
      this.elements.logsContainer.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📋</div>
          <div class="empty-title">No logs yet</div>
          <div class="empty-desc">Activity will be logged here</div>
        </div>
      `;
      return;
    }

    this.elements.logsContainer.innerHTML = logs.slice(-100).reverse().map(log => {
      const time = new Date(log.timestamp).toLocaleTimeString();
      const levelColor = log.level === 'ERROR' ? '#ef4444' : log.level === 'WARN' ? '#fcd34d' : '#888';
      return `<div style="margin-bottom:4px;">
        <span style="color:#666;">${time}</span>
        <span style="color:${levelColor};">[${log.level}]</span>
        <span style="color:#aaa;">[${log.component}]</span>
        <span>${Utils.sanitizeHTML(log.message)}</span>
      </div>`;
    }).join('');
  }

  async saveApiKey() {
    const key = this.elements.apiKeyInput.value.trim();
    if (!key) {
      this.showStatus('Please enter an API key', 'error');
      return;
    }

    const validation = Validators.apiKey(key);
    if (!validation.valid) {
      this.showStatus(validation.error, 'error');
      return;
    }

    try {
      const res = await chrome.runtime.sendMessage({
        action: 'saveApiKey',
        apiKey: validation.key
      });
      if (!res?.success) {
        throw new Error(res?.error || 'Failed to save API key');
      }
      this.elements.apiKeyInput.value = '';
      this.updateConnectionStatus(true);
      this.showStatus(CONFIG.MESSAGES.SUCCESS.SAVED, 'success');
    } catch (e) {
      this.showStatus('Failed to save API key', 'error');
    }
  }

  async addDomain() {
    const domain = this.elements.whitelistInput.value.trim();
    if (!domain) return;

    const validation = Validators.domain(domain);
    if (!validation.valid) {
      this.showStatus(validation.error, 'error');
      return;
    }

    try {
      const res = await chrome.runtime.sendMessage({ action: 'getWhitelist' });
      const domains = res.success ? res.domains : [];
      
      if (domains.includes(validation.normalized)) {
        this.showStatus('Domain already exists', 'error');
        return;
      }

      domains.push(validation.normalized);
      await chrome.runtime.sendMessage({ action: 'updateWhitelist', domains });
      this.renderWhitelist(domains);
      this.elements.whitelistInput.value = '';
      this.showStatus(CONFIG.MESSAGES.SUCCESS.ADDED, 'success');
    } catch (e) {
      this.showStatus('Failed to add domain', 'error');
    }
  }

  async addCurrentSite() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && tab.url) {
        const url = new URL(tab.url);
        this.elements.whitelistInput.value = url.hostname;
        await this.addDomain();
      }
    } catch (e) {
      this.showStatus('Could not add current site', 'error');
    }
  }

  renderWhitelist(domains) {
    if (!domains || domains.length === 0) {
      this.elements.whitelistContainer.innerHTML = `
        <div style="color:#888;font-size:12px;padding:8px 0;">No domains whitelisted</div>
      `;
      return;
    }

    this.elements.whitelistContainer.innerHTML = domains.map(domain => `
      <span class="chip">
        ${Utils.sanitizeHTML(domain)}
        <span class="chip-remove" data-domain="${Utils.sanitizeHTML(domain)}">×</span>
      </span>
    `).join('');

    // Bind remove buttons
    this.elements.whitelistContainer.querySelectorAll('.chip-remove').forEach(btn => {
      btn.addEventListener('click', () => this.removeDomain(btn.dataset.domain));
    });
  }

  async removeDomain(domain) {
    try {
      const res = await chrome.runtime.sendMessage({ action: 'getWhitelist' });
      const domains = res.success ? res.domains : [];
      const filtered = domains.filter(d => d !== domain);
      
      await chrome.runtime.sendMessage({ action: 'updateWhitelist', domains: filtered });
      this.renderWhitelist(filtered);
      this.showStatus(CONFIG.MESSAGES.SUCCESS.REMOVED, 'success');
    } catch (e) {
      this.showStatus('Failed to remove domain', 'error');
    }
  }

  async toggleAutoCancel(enabled) {
    try {
      await chrome.runtime.sendMessage({ action: 'toggleAutoCancel', enabled });
      this.showStatus(enabled ? CONFIG.MESSAGES.SUCCESS.ENABLED : CONFIG.MESSAGES.SUCCESS.DISABLED, 'success');
    } catch (e) {
      this.showStatus('Failed to update setting', 'error');
      this.elements.autoCancelToggle.checked = !enabled;
    }
  }

  async updateRetention(days) {
    const value = parseInt(days, 10);
    if (isNaN(value) || value < 1 || value > 30) {
      this.showStatus('Retention must be 1-30 days', 'error');
      this.elements.retentionInput.value = 7;
      return;
    }

    try {
      await chrome.runtime.sendMessage({
        action: 'updateSettings',
        settings: { retentionDays: value }
      });
      this.showStatus(CONFIG.MESSAGES.SUCCESS.SAVED, 'success');
    } catch (e) {
      this.showStatus('Failed to update retention', 'error');
    }
  }

  showStatus(message, type = 'info', duration = 3000) {
    const statusEl = this.currentTab === 'settings'
      ? this.elements.settingsStatus
      : this.elements.addStatus;

    statusEl.textContent = message;
    statusEl.style.color = type === 'error' ? 'var(--error)' :
                           type === 'success' ? 'var(--success)' :
                           'var(--text-muted)';

    // Clear after duration (if not 0)
    if (duration > 0) {
      setTimeout(() => {
        statusEl.textContent = '';
      }, duration);
    }
  }
}

// Initialize popup
const app = new PopupApp();
document.addEventListener('DOMContentLoaded', () => app.init());
