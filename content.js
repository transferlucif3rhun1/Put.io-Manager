class IconManager {
  constructor() {
    this.icons = new Map();
    this.processing = new Set();
    this.styles = null;
    this.cleanupInterval = null;
    this.startPeriodicCleanup();
  }

  startPeriodicCleanup() {
    // Clean up orphaned icons every 30 seconds
    this.cleanupInterval = setInterval(() => {
      this.cleanupOrphanedIcons();
    }, 30000);
  }

  cleanupOrphanedIcons() {
    let removed = 0;
    this.icons.forEach((icon, hash) => {
      // Check if icon is still in the DOM
      if (icon && !document.body.contains(icon)) {
        this.icons.delete(hash);
        this.processing.delete(hash);
        removed++;
      }
    });
    if (removed > 0) {
      console.debug(`[Put.io] Cleaned up ${removed} orphaned icons`);
    }
  }
  
  injectStyles() {
    if (this.styles) return;
    
    this.styles = document.createElement('style');
    this.styles.id = 'putio-styles';
    this.styles.textContent = `
      .putio-icon {
        display: inline-block;
        width: 18px;
        height: 18px;
        margin-left: 4px;
        vertical-align: middle;
        cursor: pointer;
        border-radius: 4px;
        transition: transform 0.1s ease, opacity 0.1s ease;
        opacity: 0.9;
      }
      
      .putio-icon:hover {
        transform: translateY(-1px) scale(1.05);
        opacity: 1;
        filter: drop-shadow(0 3px 12px rgba(102, 126, 234, 0.4));
      }
      
      .putio-loading {
        width: 18px;
        height: 18px;
        border: 2px solid #e2e8f0;
        border-top: 2px solid #667eea;
        border-radius: 50%;
        animation: putio-spin 0.6s linear infinite;
        display: inline-block;
        vertical-align: middle;
        margin-left: 4px;
      }
      
      .putio-success {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
        margin-left: 4px;
        border-radius: 4px;
        background: linear-gradient(135deg, #48bb78 0%, #38a169 100%);
        color: white;
        font-weight: 700;
        font-size: 11px;
        vertical-align: middle;
        animation: putio-bounce 0.2s ease;
      }
      
      .putio-error {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 18px;
        height: 18px;
        margin-left: 4px;
        border-radius: 4px;
        background: linear-gradient(135deg, #fc8181 0%, #e53e3e 100%);
        color: white;
        font-weight: 700;
        font-size: 11px;
        vertical-align: middle;
        animation: putio-shake 0.2s ease;
      }
      
      .putio-notification {
        position: fixed;
        top: 24px;
        right: 24px;
        padding: 14px 18px;
        border-radius: 10px;
        color: white;
        font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        font-size: 14px;
        font-weight: 500;
        z-index: 2147483647;
        box-shadow: 0 6px 24px rgba(0, 0, 0, 0.15);
        max-width: 280px;
        word-wrap: break-word;
        cursor: pointer;
        animation: putio-slide-in 0.15s ease;
        pointer-events: auto;
      }
      
      .putio-notification.success {
        background: linear-gradient(135deg, rgba(72, 187, 120, 0.98) 0%, rgba(56, 161, 105, 0.98) 100%);
      }
      
      .putio-notification.info {
        background: linear-gradient(135deg, rgba(66, 153, 225, 0.98) 0%, rgba(49, 130, 206, 0.98) 100%);
      }
      
      .putio-notification.warning {
        background: linear-gradient(135deg, rgba(245, 173, 85, 0.98) 0%, rgba(255, 152, 0, 0.98) 100%);
      }
      
      .putio-notification.error {
        background: linear-gradient(135deg, rgba(252, 129, 129, 0.98) 0%, rgba(229, 62, 62, 0.98) 100%);
      }
      
      .putio-notification.slide-out {
        animation: putio-slide-out 0.15s ease forwards;
      }
      
      @keyframes putio-spin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
      
      @keyframes putio-bounce {
        0% { transform: scale(0); opacity: 0; }
        50% { transform: scale(1.1); }
        100% { transform: scale(1); opacity: 1; }
      }
      
      @keyframes putio-shake {
        0%, 100% { transform: translateX(0); }
        25% { transform: translateX(-2px); }
        75% { transform: translateX(2px); }
      }
      
      @keyframes putio-slide-in {
        from { transform: translateX(100%); opacity: 0; }
        to { transform: translateX(0); opacity: 1; }
      }
      
      @keyframes putio-slide-out {
        from { transform: translateX(0); opacity: 1; }
        to { transform: translateX(100%); opacity: 0; }
      }
    `;
    
    document.head.appendChild(this.styles);
  }
  
  create(magnetHash) {
    const icon = document.createElement('img');
    icon.className = 'putio-icon';
    icon.src = chrome.runtime.getURL('icon.png');
    icon.title = 'Send to Put.io';
    icon.alt = 'Put.io';
    icon.dataset.magnetHash = magnetHash;
    
    icon.onerror = () => this.createFallback(icon, magnetHash);
    
    return icon;
  }
  
  createFallback(icon, magnetHash) {
    if (!icon.parentNode) return;
    
    const fallback = document.createElement('div');
    fallback.innerHTML = '⬇';
    fallback.className = 'putio-icon';
    fallback.title = 'Send to Put.io';
    fallback.dataset.magnetHash = magnetHash;
    fallback.style.cssText = `
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border-radius: 4px;
      text-align: center;
      font-size: 11px;
      margin-left: 4px;
      vertical-align: middle;
      cursor: pointer;
      font-weight: 600;
      opacity: 0.9;
      transition: all 0.1s ease;
    `;
    
    icon.parentNode.replaceChild(fallback, icon);
  }
  
  setState(element, state) {
    if (!element?.parentNode) return null;
    
    const magnetHash = element.dataset.magnetHash;
    let newElement;
    
    switch (state) {
      case 'loading':
        newElement = document.createElement('div');
        newElement.className = 'putio-loading';
        break;
        
      case 'success':
        newElement = document.createElement('div');
        newElement.className = 'putio-success';
        newElement.innerHTML = '✓';
        break;
        
      case 'error':
        newElement = document.createElement('div');
        newElement.className = 'putio-error';
        newElement.innerHTML = '✕';
        break;
        
      default:
        return element;
    }
    
    newElement.dataset.magnetHash = magnetHash;
    element.parentNode.replaceChild(newElement, element);
    
    return newElement;
  }
  
  remove(element) {
    if (!element) return;
    
    const hash = element.dataset.magnetHash;
    
    if (hash) {
      this.icons.delete(hash);
      this.processing.delete(hash);
    }
    
    if (element.parentNode) {
      element.parentNode.removeChild(element);
    }
  }
  
  has(magnetHash) {
    return this.icons.has(magnetHash);
  }
  
  get(magnetHash) {
    return this.icons.get(magnetHash);
  }
  
  set(magnetHash, element) {
    this.icons.set(magnetHash, element);
  }
  
  isProcessing(magnetHash) {
    return this.processing.has(magnetHash);
  }
  
  startProcessing(magnetHash) {
    this.processing.add(magnetHash);
  }
  
  stopProcessing(magnetHash) {
    this.processing.delete(magnetHash);
  }
  
  cleanup() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }

    this.icons.forEach(icon => this.remove(icon));
    this.icons.clear();
    this.processing.clear();

    if (this.styles?.parentNode) {
      this.styles.parentNode.removeChild(this.styles);
      this.styles = null;
    }
  }
}

class NotificationDisplay {
  constructor() {
    this.active = null;
    this.queue = [];
    this.lastShown = 0;
    this.minInterval = 500;
    this.maxQueueSize = 20; // Increased from 5 for bulk operations
  }
  
  show(message, type = 'info', duration = 2000) {
    if (!message || typeof message !== 'string') {
      console.warn('Invalid notification message:', message);
      return;
    }
    
    if (!['success', 'error', 'warning', 'info'].includes(type)) {
      type = 'info';
    }
    
    const notification = { 
      message: String(message), 
      type: String(type), 
      duration: parseInt(duration) || 2000 
    };
    
    if (this.queue.length >= this.maxQueueSize) {
      this.queue.shift();
    }
    
    if (this.active) {
      this.queue.push(notification);
    } else {
      const now = Date.now();
      const timeSinceLast = now - this.lastShown;
      
      if (timeSinceLast < this.minInterval) {
        setTimeout(() => this.display(notification), this.minInterval - timeSinceLast);
      } else {
        this.display(notification);
      }
    }
  }
  
  display(notification) {
    if (!notification || typeof notification !== 'object') {
      console.error('Invalid notification object:', notification);
      this.next();
      return;
    }
    
    const existing = document.querySelector('.putio-notification');
    if (existing) {
      existing.classList.add('slide-out');
      setTimeout(() => {
        if (existing.parentNode) {
          existing.remove();
        }
      }, 150);
    }
    
    const element = document.createElement('div');
    element.className = `putio-notification ${notification.type || 'info'}`;
    element.textContent = notification.message || 'Notification';
    
    element.addEventListener('click', () => {
      element.classList.add('slide-out');
      setTimeout(() => {
        if (element.parentNode) {
          element.remove();
        }
      }, 150);
      this.next();
    });
    
    try {
      document.body.appendChild(element);
      this.active = notification;
      this.lastShown = Date.now();
      
      setTimeout(() => {
        if (element.parentNode) {
          element.classList.add('slide-out');
          setTimeout(() => {
            if (element.parentNode) {
              element.remove();
            }
          }, 150);
        }
        this.next();
      }, notification.duration || 2000);
    } catch (error) {
      console.error('Failed to display notification:', error);
      this.next();
    }
  }
  
  next() {
    this.active = null;
    
    if (this.queue.length > 0) {
      const nextNotification = this.queue.shift();
      setTimeout(() => {
        this.display(nextNotification);
      }, 200);
    }
  }
  
  cleanup() {
    document.querySelectorAll('.putio-notification').forEach(el => {
      if (el.parentNode) {
        el.remove();
      }
    });
    this.active = null;
    this.queue = [];
    this.lastShown = 0;
  }
}

class MagnetScanner {
  constructor(iconManager) {
    this.iconManager = iconManager;
    this.observer = null;
    this.scanDebounced = this.debounce(this.scan.bind(this), 200);
    this.mutationCount = 0;
    this.lastScanTime = 0;
    this.scanThrottleMs = 500; // Minimum time between scans
  }
  
  scan() {
    const now = Date.now();
    if (now - this.lastScanTime < this.scanThrottleMs) {
      return; // Skip scan if called too frequently
    }
    this.lastScanTime = now;
    this.mutationCount = 0;

    this.scanLinks();
    this.scanText();
  }
  
  scanLinks() {
    const links = document.querySelectorAll('a[href*="magnet:"]');
    
    links.forEach(link => {
      const magnetLink = this.extractMagnet(link.href);
      if (!magnetLink) return;
      
      const hash = this.extractHash(magnetLink);
      if (!hash || this.iconManager.has(hash)) return;
      
      if (link.querySelector('.putio-icon, .putio-loading, .putio-success, .putio-error')) return;
      
      this.inject(link, magnetLink, hash);
    });
  }
  
  scanText() {
    // Quick check if there are any magnets on the page first
    if (!document.body.textContent.includes('magnet:?xt=urn:btih:')) {
      return;
    }

    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: node => {
          if (!node.textContent.includes('magnet:')) {
            return NodeFilter.FILTER_REJECT;
          }

          const parent = node.parentNode;
          if (parent.tagName === 'SCRIPT' ||
              parent.tagName === 'STYLE' ||
              parent.tagName === 'NOSCRIPT' ||
              parent.classList?.contains('putio-icon') ||
              parent.classList?.contains('putio-notification')) {
            return NodeFilter.FILTER_REJECT;
          }

          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    const textNodes = [];
    let node;
    let nodeCount = 0;
    const maxNodes = 500; // Limit processing on very large pages

    while (node = walker.nextNode()) {
      textNodes.push(node);
      nodeCount++;
      if (nodeCount >= maxNodes) {
        console.debug('[Put.io] Text scan limited to first 500 nodes');
        break;
      }
    }

    textNodes.forEach(textNode => {
      if (!textNode.parentNode) return;

      const matches = textNode.textContent.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"]*/gi);
      if (!matches) return;

      matches.forEach(magnetLink => {
        const hash = this.extractHash(magnetLink);
        if (!hash || this.iconManager.has(hash)) return;

        this.inject(textNode.parentNode, magnetLink, hash);
      });
    });
  }
  
  inject(element, magnetLink, hash) {
    const icon = this.iconManager.create(hash);
    
    icon.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.send(magnetLink, icon);
    });
    
    if (element.parentNode) {
      element.parentNode.insertBefore(icon, element.nextSibling);
    } else {
      element.appendChild(icon);
    }
    
    this.iconManager.set(hash, icon);
  }
  
  async send(magnetLink, icon) {
    const hash = this.extractHash(magnetLink);

    if (!hash) return;

    // Check if extension context is valid
    if (!chrome.runtime?.id) {
      console.warn('[Put.io] Extension context invalid - may have been reloaded');
      this.iconManager.setState(icon, 'error');
      return;
    }

    if (this.iconManager.isProcessing(hash)) return;

    this.iconManager.startProcessing(hash);

    let currentIcon = icon;

    try {
      currentIcon = this.iconManager.setState(currentIcon, 'loading');

      const response = await chrome.runtime.sendMessage({
        action: 'sendToPutio',
        magnetLink: magnetLink
      });

      if (response && response.success) {
        currentIcon = this.iconManager.setState(currentIcon, 'success');

        setTimeout(() => {
          this.iconManager.remove(currentIcon);
        }, 1000);
      } else {
        currentIcon = this.iconManager.setState(currentIcon, 'error');

        setTimeout(() => {
          const newIcon = this.iconManager.create(hash);

          newIcon.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.send(magnetLink, newIcon);
          });

          if (currentIcon.parentNode) {
            currentIcon.parentNode.replaceChild(newIcon, currentIcon);
          }

          this.iconManager.set(hash, newIcon);
        }, 1500);
      }
    } catch (error) {
      // Check if error is due to extension reload
      if (error.message && (error.message.includes('Extension context') ||
                            error.message.includes('message port') ||
                            error.message.includes('Receiving end does not exist'))) {
        console.warn('[Put.io] Extension appears to have been reloaded');
        this.iconManager.setState(currentIcon, 'error');
        this.iconManager.stopProcessing(hash);
        return;
      }

      console.error('[Put.io] Failed to send magnet:', error);
      currentIcon = this.iconManager.setState(currentIcon, 'error');

      setTimeout(() => {
        const newIcon = this.iconManager.create(hash);

        newIcon.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          this.send(magnetLink, newIcon);
        });

        if (currentIcon.parentNode) {
          currentIcon.parentNode.replaceChild(newIcon, currentIcon);
        }

        this.iconManager.set(hash, newIcon);
      }, 1500);
    } finally {
      this.iconManager.stopProcessing(hash);
    }
  }
  
  startObserving() {
    if (this.observer) return;

    this.observer = new MutationObserver(mutations => {
      this.mutationCount += mutations.length;

      // If too many mutations too quickly, throttle more aggressively
      if (this.mutationCount > 100) {
        this.scanDebounced();
        return;
      }

      let shouldScan = false;

      for (const mutation of mutations) {
        if (mutation.type === 'childList' && mutation.addedNodes.length > 0) {
          for (const node of mutation.addedNodes) {
            // Skip our own elements
            if (node.nodeType === Node.ELEMENT_NODE) {
              if (node.classList?.contains('putio-icon') ||
                  node.classList?.contains('putio-notification') ||
                  node.classList?.contains('putio-loading') ||
                  node.classList?.contains('putio-success') ||
                  node.classList?.contains('putio-error')) {
                continue;
              }

              if (this.containsMagnet(node)) {
                shouldScan = true;
                break;
              }
            } else if (node.nodeType === Node.TEXT_NODE) {
              if (node.textContent?.includes('magnet:')) {
                shouldScan = true;
                break;
              }
            }
          }
        }
        if (shouldScan) break;
      }

      if (shouldScan) {
        this.scanDebounced();
      }
    });

    this.observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }
  
  stopObserving() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }
  
  containsMagnet(element) {
    return element.querySelector?.('a[href*="magnet:"]') || 
           element.textContent?.includes('magnet:');
  }
  
  extractMagnet(url) {
    if (!url) return null;
    const match = url.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"]*/i);
    return match ? match[0] : null;
  }
  
  extractHash(magnetLink) {
    if (!magnetLink) return null;
    const match = magnetLink.match(/xt=urn:btih:([a-zA-Z0-9]+)/i);
    return match ? match[1].toLowerCase() : null;
  }
  
  debounce(func, delay) {
    let timeout;
    return function(...args) {
      clearTimeout(timeout);
      timeout = setTimeout(() => func.apply(this, args), delay);
    };
  }
}

class ContentScript {
  constructor() {
    this.isActive = false;
    this.iconManager = new IconManager();
    this.notifications = new NotificationDisplay();
    this.scanner = new MagnetScanner(this.iconManager);
  }
  
  async initialize() {
    if (!chrome.runtime?.id) {
      console.warn('Extension context invalid');
      return;
    }
    
    try {
      const isWhitelisted = await this.checkWhitelist();
      
      if (isWhitelisted) {
        this.activate();
      }
      
      this.setupListeners();
      
    } catch (error) {
      console.error('Failed to initialize:', error);
    }
  }
  
  async checkWhitelist() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getWhitelist' });
      
      if (!response || !response.domains) {
        return false;
      }
      
      const domains = response.domains;
      const hostname = window.location.hostname;
      
      return domains.some(domain => {
        return hostname === domain || hostname.endsWith('.' + domain);
      });
    } catch (error) {
      console.error('Failed to check whitelist:', error);
      return false;
    }
  }
  
  activate() {
    if (this.isActive) return;
    
    this.isActive = true;
    this.iconManager.injectStyles();
    this.scanner.scan();
    this.scanner.startObserving();
  }
  
  deactivate() {
    if (!this.isActive) return;
    
    this.isActive = false;
    this.scanner.stopObserving();
    this.iconManager.cleanup();
    this.notifications.cleanup();
  }
  
  setupListeners() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      try {
        if (!request || typeof request !== 'object') {
          return;
        }
        
        switch (request.action) {
          case 'showNotification':
            if (request.message) {
              this.notifications.show(
                String(request.message), 
                request.type || 'info',
                request.duration || 2000
              );
            }
            break;
            
          case 'reloadWhitelist':
            this.reload();
            break;
        }
      } catch (error) {
        console.error('Message handler error:', error);
      }
    });
    
    window.addEventListener('beforeunload', () => this.cleanup());
    
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.scanner.stopObserving();
      } else if (this.isActive) {
        this.scanner.startObserving();
      }
    });
  }
  
  async reload() {
    this.deactivate();
    
    const isWhitelisted = await this.checkWhitelist();
    
    if (isWhitelisted) {
      this.activate();
    }
  }
  
  cleanup() {
    this.deactivate();
  }
}

const contentScript = new ContentScript();

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => contentScript.initialize());
} else {
  contentScript.initialize();
}