class Component {
  constructor(selector, state) {
    this.element = typeof selector === 'string' ? 
      document.querySelector(selector) : selector;
    this.state = state;
    this.listeners = [];
  }
  
  $(selector) {
    return this.element.querySelector(selector);
  }
  
  $$(selector) {
    return Array.from(this.element.querySelectorAll(selector));
  }
  
  on(element, event, handler) {
    const el = typeof element === 'string' ? this.$(element) : element;
    if (!el) return;
    
    const boundHandler = handler.bind(this);
    el.addEventListener(event, boundHandler);
    this.listeners.push({ element: el, event, handler: boundHandler });
  }
  
  show() {
    if (this.element) this.element.style.display = '';
  }
  
  hide() {
    if (this.element) this.element.style.display = 'none';
  }
  
  destroy() {
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
      this.statsInterval = null;
    }
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    if (this.storageInterval) {
      clearInterval(this.storageInterval);
      this.storageInterval = null;
    }
    if (this.statusInterval) {
      clearInterval(this.statusInterval);
      this.statusInterval = null;
    }
    this.listeners.forEach(({ element, event, handler }) => {
      element.removeEventListener(event, handler);
    });
    this.listeners = [];
  }
}

class TabManager extends Component {
  constructor(state) {
    super('.tabs', state);
    this.panels = {};
    this.activeTab = null;
  }
  
  initialize() {
    this.$$('.tab').forEach(tab => {
      const name = tab.dataset.tab;
      this.panels[name] = document.getElementById(name);
      this.on(tab, 'click', () => this.switchTo(name));
    });
    
    this.switchTo('settings');
    return this;
  }
  
  switchTo(name) {
    if (this.activeTab === name) return;
    
    this.$$('.tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.tab === name);
    });
    
    Object.entries(this.panels).forEach(([panelName, panel]) => {
      panel.classList.toggle('active', panelName === name);
    });
    
    this.activeTab = name;
    this.state.set('ui.activeTab', name);
    
    if (this.state.tabHandlers[name]) {
      this.state.tabHandlers[name]();
    }
  }
}

class SettingsComponent extends Component {
  constructor(state) {
    super('#settings', state);
    this.autoSaveTimer = null;
    this.hasApiKey = false;
    this.statsInterval = null;
    this.lastCancelledCount = 0;
  }
  
  initialize() {
    this.elements = {
      apiKey: this.$('#apiKey'),
      retentionDays: this.$('#retentionDays'),
      clearButton: this.$('#clearTransfers'),
      storageInfo: this.$('#storageInfo'),
      autoCancel: this.$('#autoCancelToggle'),
      autoCancelStatus: this.$('#autoCancelStatus'),
      apiKeyStatus: this.$('#apiKeyStatus'),
      transferStats: this.$('#transferStats'),
      statTotal: this.$('#statTotal'),
      statCompleted: this.$('#statCompleted'),
      statSeeding: this.$('#statSeeding'),
      statCancelled: this.$('#statCancelled')
    };

    this.attachListeners();
    this.load();

    // Store interval IDs for cleanup
    this.storageInterval = setInterval(() => this.updateStorageInfo(), 5000);
    this.statusInterval = setInterval(() => this.updateAutoCancelStatus(), 5000);

    return this;
  }
  
  attachListeners() {
    this.on(this.elements.apiKey, 'input', () => this.handleApiKeyChange());
    this.on(this.elements.retentionDays, 'change', () => this.autoSave());
    this.on(this.elements.clearButton, 'click', this.clearTransfers);
    this.on(this.elements.autoCancel, 'change', this.toggleAutoCancel);
    
    this.on(this.elements.apiKey, 'focus', () => {
      if (this.hasApiKey && this.elements.apiKey.placeholder === '••••••••••••••••') {
        this.elements.apiKey.placeholder = 'Enter new API key to replace';
      }
    });
    
    this.on(this.elements.apiKey, 'blur', () => {
      if (!this.elements.apiKey.value && this.hasApiKey) {
        this.elements.apiKey.placeholder = '••••••••••••••••';
      }
    });
  }
  
  async load() {
    const storage = await chrome.storage.local.get([
      CONFIG.STORAGE.KEYS.API_KEY,
      'retentionDays',
      CONFIG.STORAGE.KEYS.AUTO_CANCEL
    ]);
    
    if (storage[CONFIG.STORAGE.KEYS.API_KEY]) {
      this.hasApiKey = true;
      this.elements.apiKey.placeholder = '••••••••••••••••';
      this.elements.apiKey.value = '';
      this.updateApiKeyStatus(true);
    } else {
      this.hasApiKey = false;
      this.elements.apiKey.placeholder = 'Enter your Put.io API key';
      this.updateApiKeyStatus(false);
    }
    
    this.elements.retentionDays.value = storage.retentionDays || CONFIG.STORAGE.RETENTION_DAYS;
    this.elements.autoCancel.checked = storage[CONFIG.STORAGE.KEYS.AUTO_CANCEL] || false;
    
    await this.updateStorageInfo();
    await this.updateAutoCancelStatus();
  }
  
  handleApiKeyChange() {
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
    }
    
    this.autoSaveTimer = setTimeout(() => {
      this.autoSave();
    }, 1000);
  }
  
  async autoSave() {
    const apiKey = this.elements.apiKey.value.trim();
    const retentionDays = parseInt(this.elements.retentionDays.value);
    
    if (retentionDays < CONFIG.LIMITS.MIN_RETENTION_DAYS || 
        retentionDays > CONFIG.LIMITS.MAX_RETENTION_DAYS) {
      this.state.notify(
        `Retention must be ${CONFIG.LIMITS.MIN_RETENTION_DAYS}-${CONFIG.LIMITS.MAX_RETENTION_DAYS} days`,
        'error'
      );
      this.elements.retentionDays.value = CONFIG.STORAGE.RETENTION_DAYS;
      return;
    }
    
    try {
      const updates = { retentionDays };
      
      if (apiKey) {
        const validation = Validators.apiKey(apiKey);
        if (!validation.valid) {
          this.state.notify(validation.error, 'error');
          return;
        }
        updates[CONFIG.STORAGE.KEYS.API_KEY] = apiKey;
        this.hasApiKey = true;
        this.updateApiKeyStatus(true);
        
        this.elements.apiKey.value = '';
        this.elements.apiKey.placeholder = '••••••••••••••••';
        
        this.state.notify('API key saved', 'success');
      }
      
      await chrome.storage.local.set(updates);
      
      Logger.info('Settings', 'Settings auto-saved', { retentionDays });
      
    } catch (error) {
      this.state.notify('Failed to save settings', 'error');
      Logger.error('Settings', 'Auto-save failed', error);
    }
  }
  
  updateApiKeyStatus(hasKey) {
    if (this.elements.apiKeyStatus) {
      if (hasKey) {
        this.elements.apiKeyStatus.innerHTML = '<span style="color: #38a169;">✓ API key configured</span>';
      } else {
        this.elements.apiKeyStatus.innerHTML = '<span style="color: #e53e3e;">✗ No API key set</span>';
      }
    }
  }
  
  async clearTransfers() {
    if (!confirm('Clear all transfer history? This cannot be undone.')) return;
    
    this.setLoading(this.elements.clearButton, true);
    
    try {
      await chrome.storage.local.remove([CONFIG.STORAGE.KEYS.TRANSFERS]);
      this.state.notify(CONFIG.MESSAGES.SUCCESS.CLEARED, 'success');
      await this.updateStorageInfo();
      
    } catch (error) {
      this.state.notify('Failed to clear transfers', 'error');
    } finally {
      this.setLoading(this.elements.clearButton, false);
    }
  }
  
  async toggleAutoCancel() {
    const enabled = this.elements.autoCancel.checked;
    
    const storage = await chrome.storage.local.get([CONFIG.STORAGE.KEYS.API_KEY]);
    
    if (enabled && !storage[CONFIG.STORAGE.KEYS.API_KEY]) {
      this.state.notify(CONFIG.MESSAGES.ERROR.API_KEY_REQUIRED, 'error');
      this.elements.autoCancel.checked = false;
      return;
    }
    
    this.elements.autoCancel.disabled = true;
    this.elements.autoCancelStatus.textContent = 'Updating...';
    
    if (enabled && this.elements.transferStats) {
      this.elements.transferStats.style.display = 'grid';
      this.elements.statTotal.textContent = '...';
      this.elements.statCompleted.textContent = '...';
      this.elements.statSeeding.textContent = '...';
      this.elements.statCancelled.textContent = '...';
    } else if (this.elements.transferStats) {
      this.elements.transferStats.style.display = 'none';
    }
    
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'toggleAutoCancel',
        enabled
      });
      
      if (response && response.success) {
        await this.updateAutoCancelStatus();
      } else {
        throw new Error(response?.error || 'Failed to toggle');
      }
      
    } catch (error) {
      this.elements.autoCancel.checked = !enabled;
      this.state.notify('Failed to toggle auto-cancel', 'error');
      if (this.elements.transferStats) {
        this.elements.transferStats.style.display = 'none';
      }
    } finally {
      this.elements.autoCancel.disabled = false;
    }
  }
  
  async updateStorageInfo() {
    if (this.isUpdatingStorage) return;
    this.isUpdatingStorage = true;

    try {
      const response = await chrome.runtime.sendMessage({ action: 'getStorageInfo' });

      if (response && response.success) {
        const sizeKB = (response.size / 1024).toFixed(2);
        const sizeClass = response.size > 4500000 ? 'warning' : 'ok';

        if (this.elements.storageInfo) {
          this.elements.storageInfo.innerHTML = `
            <span>Storage: ${sizeKB} KB (${response.items} items)</span>
            <span class="storage-${sizeClass}">${response.size > 4500000 ? '⚠️' : '✅'}</span>
          `;
        }
      }
    } catch (error) {
      Logger.error('Settings', 'Failed to get storage info', error);
    } finally {
      this.isUpdatingStorage = false;
    }
  }
  
  async updateAutoCancelStatus() {
    if (this.isUpdatingStatus) return;
    this.isUpdatingStatus = true;

    try {
      const response = await chrome.runtime.sendMessage({ action: 'getAutoCancelStatus' });

      if (response && response.success) {
        this.elements.autoCancel.checked = response.enabled;
        
        if (response.enabled) {
          let statusText = 'Active - Monitoring transfers';
          
          if (response.stats && response.stats.lastCheck) {
            const secondsAgo = Math.floor((Date.now() - response.stats.lastCheck) / 1000);
            if (secondsAgo < 60) {
              statusText = `Active - Updated ${secondsAgo}s ago`;
            } else {
              const minutesAgo = Math.floor(secondsAgo / 60);
              statusText = `Active - Updated ${minutesAgo}m ago`;
            }
          }
          
          this.elements.autoCancelStatus.textContent = statusText;
          this.elements.autoCancelStatus.className = 'status-text active';
          
          if (this.elements.transferStats && response.stats) {
            this.elements.transferStats.style.display = 'grid';
            this.elements.statTotal.textContent = response.stats.total || 0;
            this.elements.statCompleted.textContent = response.stats.completed || 0;
            this.elements.statSeeding.textContent = response.stats.seeding || 0;
            
            const newCancelledCount = response.stats.cancelled || 0;
            if (newCancelledCount > this.lastCancelledCount) {
              this.elements.statCancelled.textContent = newCancelledCount;
              this.elements.statCancelled.style.animation = 'flash 0.5s';
              setTimeout(() => {
                if (this.elements.statCancelled) {
                  this.elements.statCancelled.style.animation = '';
                }
              }, 500);
            } else {
              this.elements.statCancelled.textContent = newCancelledCount;
            }
            this.lastCancelledCount = newCancelledCount;
          }
          
          if (!this.statsInterval) {
            this.statsInterval = setInterval(() => this.updateAutoCancelStatus(), 3000);
          }
        } else {
          this.elements.autoCancelStatus.textContent = 'Inactive';
          this.elements.autoCancelStatus.className = 'status-text';
          
          if (this.elements.transferStats) {
            this.elements.transferStats.style.display = 'none';
          }
          
          if (this.statsInterval) {
            clearInterval(this.statsInterval);
            this.statsInterval = null;
          }
        }
      }
    } catch (error) {
      Logger.error('Settings', 'Failed to get auto-cancel status', error);
    } finally {
      this.isUpdatingStatus = false;
    }
  }
  
  setLoading(button, loading) {
    if (loading) {
      button.disabled = true;
      button.dataset.text = button.textContent;
      button.innerHTML = '<span class="loading"></span>Loading...';
    } else {
      button.disabled = false;
      button.textContent = button.dataset.text || button.textContent;
    }
  }
}

class DomainsComponent extends Component {
  constructor(state) {
    super('#domains', state);
    this.domains = new Set();
  }
  
  initialize() {
    this.elements = {
      input: this.$('#domainInput'),
      addButton: this.$('#addDomainBtn'),
      magicButton: this.$('#magicDomainBtn'),
      tags: this.$('#domainTags'),
      domainCount: this.$('#domainCount')
    };
    
    this.attachListeners();
    this.load();
    
    return this;
  }
  
  attachListeners() {
    this.on(this.elements.addButton, 'click', this.add);
    this.on(this.elements.magicButton, 'click', this.addCurrentDomain);
    this.on(this.elements.input, 'keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.add();
      }
    });
    
    this.on(this.elements.input, 'paste', (e) => {
      setTimeout(() => this.handlePaste(), 10);
    });
  }
  
  async load() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getWhitelist' });
      
      if (response.success) {
        this.domains.clear();
        this.elements.tags.innerHTML = '';
        
        if (response.domains.length === 0) {
          this.showEmpty();
        } else {
          response.domains.forEach(domain => {
            this.domains.add(domain);
            this.createTag(domain);
          });
        }
        
        this.updateCount();
      }
    } catch (error) {
      this.state.notify('Failed to load domains', 'error');
    }
  }
  
  async addCurrentDomain() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

      if (!tab?.url) {
        this.state.notify('Cannot detect current domain', 'error');
        return;
      }

      // Check for special URLs that can't be whitelisted
      if (tab.url.startsWith('chrome://') ||
          tab.url.startsWith('chrome-extension://') ||
          tab.url.startsWith('edge://') ||
          tab.url.startsWith('about:') ||
          tab.url.startsWith('file://')) {
        this.state.notify('Cannot whitelist browser pages', 'error');
        return;
      }

      const url = new URL(tab.url);
      const domain = url.hostname.replace(/^www\./, '');

      if (!domain) {
        this.state.notify('Invalid domain detected', 'error');
        return;
      }

      const validation = Validators.domain(domain);

      if (!validation.valid) {
        this.state.notify('Invalid domain detected', 'error');
        return;
      }
      
      if (this.domains.has(validation.normalized)) {
        this.state.notify('Domain already in list', 'warning');
        const existingTag = this.elements.tags.querySelector(`[data-domain="${validation.normalized}"]`);
        if (existingTag) {
          existingTag.classList.add('highlight');
          setTimeout(() => existingTag.classList.remove('highlight'), 1000);
        }
        return;
      }
      
      this.domains.add(validation.normalized);
      
      if (this.domains.size === 1) {
        this.elements.tags.innerHTML = '';
      }
      
      this.createTag(validation.normalized);
      await this.save();
      
      this.state.notify(`Added ${validation.normalized}`, 'success');
      this.updateCount();
      
      this.elements.magicButton.classList.add('magic-success');
      setTimeout(() => {
        this.elements.magicButton.classList.remove('magic-success');
      }, 500);
      
    } catch (error) {
      this.state.notify('Failed to detect domain', 'error');
      Logger.error('Domains', 'Magic add failed', error);
    }
  }
  
  async add() {
    const input = this.elements.input.value.trim();
    if (!input) return;
    
    const validation = Validators.domain(input);
    
    if (!validation.valid) {
      this.state.notify(validation.error, 'error');
      return;
    }
    
    if (this.domains.has(validation.normalized)) {
      this.state.notify(CONFIG.MESSAGES.ERROR.DOMAIN_EXISTS, 'warning');
      return;
    }
    
    this.domains.add(validation.normalized);
    
    if (this.domains.size === 1) {
      this.elements.tags.innerHTML = '';
    }
    
    this.createTag(validation.normalized);
    this.elements.input.value = '';
    
    await this.save();
    this.state.notify(CONFIG.MESSAGES.SUCCESS.ADDED, 'success');
    this.updateCount();
  }
  
  async remove(domain, tagElement) {
    this.domains.delete(domain);
    
    tagElement.classList.add('removing');
    setTimeout(() => {
      tagElement.remove();
      if (this.domains.size === 0) {
        this.showEmpty();
      }
    }, 200);
    
    await this.save();
    this.state.notify(CONFIG.MESSAGES.SUCCESS.REMOVED, 'success');
    this.updateCount();
  }
  
  createTag(domain) {
    const tag = document.createElement('div');
    tag.className = 'domain-tag';
    tag.dataset.domain = domain;
    
    const icon = document.createElement('span');
    icon.className = 'domain-icon';
    icon.textContent = '🌐';
    
    const text = document.createElement('span');
    text.className = 'domain-text';
    text.textContent = domain;
    
    const removeBtn = document.createElement('button');
    removeBtn.className = 'domain-tag-remove';
    removeBtn.innerHTML = '×';
    removeBtn.title = 'Remove';
    
    removeBtn.addEventListener('click', () => this.remove(domain, tag));
    
    tag.appendChild(icon);
    tag.appendChild(text);
    tag.appendChild(removeBtn);
    this.elements.tags.appendChild(tag);
    
    setTimeout(() => tag.classList.add('show'), 10);
  }
  
  showEmpty() {
    this.elements.tags.innerHTML = '<span class="empty-text">No domains added yet. Add domains to enable Put.io icons on those sites.</span>';
  }
  
  updateCount() {
    if (this.elements.domainCount) {
      const count = this.domains.size;
      this.elements.domainCount.textContent = count > 0 ? `(${count})` : '';
    }
  }
  
  async save() {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'updateWhitelist',
        domains: Array.from(this.domains)
      });
      
      if (!response.success) {
        throw new Error('Failed to update domains');
      }
    } catch (error) {
      this.state.notify('Failed to save domains', 'error');
      throw error;
    }
  }
  
  async handlePaste() {
    const text = this.elements.input.value;
    const delimiters = /[\n,;|\s]+/;

    if (delimiters.test(text)) {
      const domains = text.split(delimiters).filter(d => d.trim());
      let added = 0;

      domains.forEach(domain => {
        const validation = Validators.domain(domain);
        if (validation.valid && !this.domains.has(validation.normalized)) {
          this.domains.add(validation.normalized);

          if (this.domains.size === 1) {
            this.elements.tags.innerHTML = '';
          }

          this.createTag(validation.normalized);
          added++;
        }
      });

      if (added > 0) {
        this.elements.input.value = '';
        await this.save();
        this.state.notify(`Added ${added} domain${added !== 1 ? 's' : ''}`, 'success');
        this.updateCount();
      }
    }
  }
}

class LogsComponent extends Component {
  constructor(state) {
    super('#logs', state);
    this.filters = {
      level: null,
      component: null,
      limit: 30
    };
  }
  
  initialize() {
    this.elements = {
      level: this.$('#logLevel'),
      component: this.$('#logComponent'),
      limit: this.$('#logLimit'),
      container: this.$('#logsContainer'),
      refreshButton: this.$('#refreshLogs'),
      clearButton: this.$('#clearLogs')
    };
    
    this.attachListeners();
    
    return this;
  }
  
  attachListeners() {
    this.on(this.elements.level, 'change', () => this.load());
    this.on(this.elements.component, 'change', () => this.load());
    this.on(this.elements.limit, 'change', () => this.load());
    this.on(this.elements.refreshButton, 'click', () => this.load());
    this.on(this.elements.clearButton, 'click', () => this.clear());
  }
  
  async load() {
    this.setLoading(this.elements.refreshButton, true);
    
    this.filters = {
      level: this.elements.level.value || null,
      component: this.elements.component.value || null,
      limit: parseInt(this.elements.limit.value) || 30
    };
    
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'getLogs',
        ...this.filters
      });
      
      if (response.success) {
        this.render(response.logs);
      }
    } catch (error) {
      this.elements.container.innerHTML = '<div class="log-entry log-level-ERROR">Failed to load logs</div>';
    } finally {
      this.setLoading(this.elements.refreshButton, false);
    }
  }
  
  render(logs) {
    if (logs.length === 0) {
      this.elements.container.innerHTML = '<div class="log-entry">No logs found</div>';
      return;
    }
    
    this.elements.container.innerHTML = '';
    
    logs.forEach(log => {
      const entry = document.createElement('div');
      entry.className = `log-entry log-level-${log.level}`;
      
      const time = new Date(log.timestamp).toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
      
      const levelSpan = document.createElement('span');
      levelSpan.className = 'log-level';
      levelSpan.textContent = `[${time}] [${log.level}]`;
      
      const componentSpan = document.createElement('span');
      componentSpan.className = 'log-component';
      componentSpan.textContent = `[${log.component}]`;
      
      const messageSpan = document.createElement('span');
      messageSpan.className = 'log-message';
      messageSpan.textContent = log.message;
      
      entry.appendChild(levelSpan);
      entry.appendChild(componentSpan);
      entry.appendChild(messageSpan);
      
      if (log.data) {
        const dataSpan = document.createElement('span');
        dataSpan.className = 'log-data';
        const dataStr = typeof log.data === 'string' ? log.data : JSON.stringify(log.data);
        dataSpan.textContent = dataStr.substring(0, 100) + (dataStr.length > 100 ? '...' : '');
        entry.appendChild(dataSpan);
      }
      
      this.elements.container.appendChild(entry);
    });
  }
  
  async clear() {
    if (!confirm('Clear all logs? This cannot be undone.')) return;
    
    this.setLoading(this.elements.clearButton, true);
    
    try {
      const response = await chrome.runtime.sendMessage({ action: 'clearLogs' });
      
      if (response.success) {
        this.elements.container.innerHTML = '<div class="log-entry">Logs cleared</div>';
        this.state.notify(CONFIG.MESSAGES.SUCCESS.CLEARED, 'success');
      }
    } catch (error) {
      this.state.notify('Failed to clear logs', 'error');
    } finally {
      this.setLoading(this.elements.clearButton, false);
    }
  }
  
  setLoading(button, loading) {
    if (loading) {
      button.disabled = true;
      button.dataset.text = button.textContent;
      button.innerHTML = '<span class="loading"></span>Loading...';
    } else {
      button.disabled = false;
      button.textContent = button.dataset.text || button.textContent;
    }
  }
}

class PopupApp {
  constructor() {
    this.state = {
      ui: { activeTab: 'settings' },
      tabHandlers: {},
      notify: (msg, type) => {
        chrome.runtime.sendMessage({
          action: 'notify',
          message: msg,
          type: type || 'info'
        }).catch((error) => {
          // Log if message sending fails
          console.warn('Failed to send notification to background:', error.message);
        });
      },
      set: (key, value) => {
        const keys = key.split('.');
        let target = this.state;
        
        for (let i = 0; i < keys.length - 1; i++) {
          if (!target[keys[i]]) target[keys[i]] = {};
          target = target[keys[i]];
        }
        
        target[keys[keys.length - 1]] = value;
      }
    };
    
    this.components = {};
  }
  
  async initialize() {
    this.components.tabs = new TabManager(this.state).initialize();
    this.components.settings = new SettingsComponent(this.state).initialize();
    this.components.domains = new DomainsComponent(this.state).initialize();
    this.components.logs = new LogsComponent(this.state).initialize();
    
    this.state.tabHandlers = {
      settings: () => {
        this.components.settings.updateStorageInfo();
        this.components.settings.updateAutoCancelStatus();
      },
      domains: () => this.components.domains.load(),
      logs: () => this.components.logs.load()
    };
    
    Logger.info('PopupApp', 'Initialized');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const app = new PopupApp();
  app.initialize();

  // Cleanup on popup close
  window.addEventListener('unload', () => {
    Object.values(app.components).forEach(component => {
      if (component && typeof component.destroy === 'function') {
        component.destroy();
      }
    });
  });
});