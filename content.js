/**
 * Put.io Manager - Content Script
 * 
 * Responsibilities:
 * 1. Read whitelist from background (via storage/message).
 * 2. Scan for magnet links on whitelisted domains.
 * 3. Smart Inject: Check history to avoid duplicate icons.
 * 4. Interactive UI: Handle clicks with animations (Spinner -> Tick/Cross).
 */

// Constants for memory management
const MAX_ICONS = 200;
const ICON_CLEANUP_INTERVAL = 60000; // 1 minute

class IconManager {
  constructor() {
    this.icons = new Map(); // magnetLink -> element
    this.boundHandlers = new Map(); // magnetLink -> bound handler
    this.lastCleanup = Date.now();
    this.injectStyles();
  }

  injectStyles() {
    if (document.getElementById('putio-styles')) return;
    const style = document.createElement('style');
    style.id = 'putio-styles';
    // Use ANIMATIONS constants if available
    const fadeDuration = (typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.ICON_FADE_DURATION : 500) + 'ms';
    
    // Check for reduced motion preference
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    
    style.textContent = `
            @keyframes putio-spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
            }
            @keyframes putio-fade-out {
                0% { opacity: 1; transform: scale(1); }
                100% { opacity: 0; transform: scale(0.5); }
            }
            @keyframes putio-pop {
                0% { transform: scale(0.8); }
                50% { transform: scale(1.2); }
                100% { transform: scale(1); }
            }
            .putio-icon {
                display: inline-block;
                width: 16px;
                height: 16px;
                margin-left: 6px;
                vertical-align: middle;
                cursor: pointer;
                transition: transform 0.2s;
                z-index: 9999;
            }
            .putio-icon:hover {
                transform: scale(1.2);
            }
            .putio-icon.loading {
                border: 2px solid rgba(99, 102, 241, 0.3);
                border-top: 2px solid #6366f1;
                border-radius: 50%;
                width: 12px;
                height: 12px;
                animation: ${reducedMotion ? 'none' : 'putio-spin 1s linear infinite'};
                background: transparent;
                padding: 0;
            }
            .putio-icon.success {
                animation: ${reducedMotion ? 'none' : 'putio-pop 0.3s ease-out'};
            }
            .putio-icon.vanish {
                animation: ${reducedMotion ? 'none' : 'putio-fade-out ' + fadeDuration + ' forwards'};
            }
        `;
    document.head.appendChild(style);
  }

  createIcon(magnetLink) {
    // Enforce icon pool limit to prevent memory bloat
    if (this.icons.size >= MAX_ICONS) {
      const oldest = this.icons.keys().next().value;
      this.removeIcon(oldest);
    }
    
    if (this.icons.has(magnetLink)) return this.icons.get(magnetLink);

    const img = document.createElement('img');
    img.src = chrome.runtime.getURL('icon.png');
    img.className = 'putio-icon';
    img.title = 'Send to Put.io';
    img.dataset.magnet = magnetLink;
    img.dataset.processing = 'false';

    const boundHandler = (e) => this.handleClick(e, magnetLink, img);
    img.addEventListener('click', boundHandler);
    this.boundHandlers.set(magnetLink, boundHandler);
    this.icons.set(magnetLink, img);
    
    // Periodic cleanup of orphaned icons
    this.maybeCleanup();
    
    return img;
  }

  removeIcon(magnetLink) {
    const img = this.icons.get(magnetLink);
    const handler = this.boundHandlers.get(magnetLink);
    if (img) {
      if (handler) {
        img.removeEventListener('click', handler);
      }
      img.remove();
      this.icons.delete(magnetLink);
    }
    if (handler) {
      this.boundHandlers.delete(magnetLink);
    }
  }

  /**
   * Clean up orphaned icons (elements removed from DOM but still in Map)
   */
  cleanOrphanedIcons() {
    const toRemove = [];
    this.icons.forEach((element, magnetLink) => {
      if (!document.body.contains(element)) {
        toRemove.push(magnetLink);
      }
    });
    toRemove.forEach(key => this.removeIcon(key));
    
    if (toRemove.length > 0) {
      console.log('[Put.io] Cleaned', toRemove.length, 'orphaned icons');
    }
  }

  maybeCleanup() {
    const now = Date.now();
    if (now - this.lastCleanup > ICON_CLEANUP_INTERVAL) {
      this.cleanOrphanedIcons();
      this.lastCleanup = now;
    }
  }

  /**
   * Clear all icons (used on SPA navigation)
   */
  clearAllIcons() {
    const keys = Array.from(this.icons.keys());
    keys.forEach(key => this.removeIcon(key));
  }

  async handleClick(e, magnetLink, imgElement) {
    e.preventDefault();
    e.stopPropagation();

    // Atomic processing check using dataset
    if (imgElement.dataset.processing === 'true') return;
    imgElement.dataset.processing = 'true';

    // State: Loading - Use ICONS constant if available
    const originalSrc = imgElement.src;
    const transparentIcon = typeof ICONS !== 'undefined' ? ICONS.TRANSPARENT : 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    imgElement.src = transparentIcon;
    imgElement.classList.add('loading');

    // Get animation timings from constants if available
    const successDisplay = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.SUCCESS_DISPLAY : 1000;
    const fadeDuration = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.ICON_FADE_DURATION : 500;
    const errorReset = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.ERROR_RESET : 2000;

    try {
      const res = await chrome.runtime.sendMessage({
        action: 'sendToPutio',
        magnetLink: magnetLink,
        source: window.location.hostname
      });

      // Remove loading state
      imgElement.classList.remove('loading');

      if (res.success) {
        const successIcon = typeof ICONS !== 'undefined' ? ICONS.SUCCESS : 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMTBiOTgxIiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBvbHlsaW5lIHBvaW50cz0iMjAgNiA5IDE3IDQgMTIiPjwvcG9seWxpbmU+PC9zdmc+';
        imgElement.src = successIcon;
        imgElement.classList.add('success');
        const duplicateResult = res.resultCode === CONFIG.RESULTS.DUPLICATE || res.resultCode === CONFIG.RESULTS.DUPLICATE_ALL;
        Toaster.show(duplicateResult ? 'Already added' : (res.message || 'Sent to Put.io'), duplicateResult ? 'info' : 'success');

        setTimeout(() => {
          imgElement.classList.add('vanish');
          setTimeout(() => {
            this.removeIcon(magnetLink);
          }, fadeDuration);
        }, successDisplay);

      } else {
        if (res.resultCode === CONFIG.RESULTS.IN_FLIGHT) {
          Toaster.show(res.message || 'Already processing', 'info');
          imgElement.src = originalSrc;
          imgElement.dataset.processing = 'false';
          return;
        }
        throw new Error(res.message || res.error || 'Failed');
      }
    } catch (err) {
      console.error('[Put.io] Transfer failed', err);

      imgElement.classList.remove('loading');
      const errorIcon = typeof ICONS !== 'undefined' ? ICONS.ERROR : 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZWY0NDQ0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGxpbmUgeDE9IjE4IiB5MT0iNiIgeDI9IjYiIHkyPSIxOCI+PC9saW5lPjxsaW5lIHgxPSI2IiB5MT0iNiIgeDI9IjE4IiB5Mj0iMTgiPjwvbGluZT48L3N2Zz4=';
      imgElement.src = errorIcon;
      Toaster.show(err.message || 'Transfer failed', 'error');

      // Reset after delay
      setTimeout(() => {
        imgElement.src = originalSrc;
        imgElement.dataset.processing = 'false';
      }, errorReset);
    }
  }
}

class MagnetScanner {
  static observer = null;
  static iconMgr = null;
  static activeTransfers = new Set();
  static lastUrl = location.href;
  static urlObserver = null;

  static historyItemToIdentity(item) {
    if (!item || item.status !== 'success') return null;
    if (item.meta?.identityKey) return item.meta.identityKey;

    const hash = Utils.extractMagnetHash(item.value || '');
    if (hash) return `ih:${hash}`;
    return null;
  }

  static async start() {
    // Fetch current history hashes/urls for deduplication
    const historyData = await chrome.storage.local.get(['putio_history']);
    const history = historyData.putio_history || [];

    // Create lookup set (checking magnet strings directly)
    // We only care about SUCCESSFUL transfers.
    this.activeTransfers = new Set(
      history
        .map(h => this.historyItemToIdentity(h))
        .filter(Boolean)
    );

    // Listen for history updates to keep the cache fresh
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.putio_history) {
        this.activeTransfers = new Set(
          (changes.putio_history.newValue || [])
            .map(h => this.historyItemToIdentity(h))
            .filter(Boolean)
        );
      }
    });

    this.iconMgr = new IconManager();
    
    const process = () => {
      // Early exit if extension context is invalid
      if (!chrome.runtime?.id) return;

      const links = document.querySelectorAll('a[href^="magnet:"]');
      links.forEach(link => {
        const magnet = link.href;

        // 1. Skip if already processing/injected
        if (link.dataset.putioInjected === 'true') return;

        // 2. Skip if we already transferred this successfully
        const magnetHash = Utils.extractMagnetHash(magnet);
        if (magnetHash && this.activeTransfers.has(`ih:${magnetHash}`)) return;

        // 3. Inject
        const icon = this.iconMgr.createIcon(magnet);
        if (!link.parentNode) return;
        link.parentNode.insertBefore(icon, link.nextSibling);
        link.dataset.putioInjected = 'true';
      });
    };

    // Initial scan
    process();

    // Get debounce delay from constants if available
    const debounceDelay = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.DEBOUNCE_DELAY : 100;

    // Debounced process function to avoid excessive calls on heavy sites
    let debounceTimeout = null;
    const debouncedProcess = () => {
      if (debounceTimeout) clearTimeout(debounceTimeout);
      debounceTimeout = setTimeout(process, debounceDelay);
    };

    // Observe DOM for dynamic content (SPAs, infinite scroll)
    this.observer = new MutationObserver(debouncedProcess);
    this.observer.observe(document.body, { childList: true, subtree: true });
    
    // Setup SPA navigation detection
    this.setupNavigationDetection();
  }
  
  /**
   * Detect client-side navigation (SPA) and clean up icons
   */
  static setupNavigationDetection() {
    // Use MutationObserver to detect URL changes (common in SPAs)
    this.urlObserver = new MutationObserver(() => {
      if (location.href !== this.lastUrl) {
        this.lastUrl = location.href;
        // Clear all icons on navigation
        if (this.iconMgr) {
          this.iconMgr.clearAllIcons();
        }
        // Clear injection markers
        document.querySelectorAll('[data-putio-injected]').forEach(el => {
          delete el.dataset.putioInjected;
        });
      }
    });
    
    this.urlObserver.observe(document.body, { childList: true, subtree: true });
  }

  static stop() {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.urlObserver) {
      this.urlObserver.disconnect();
      this.urlObserver = null;
    }
  }
}


// --- Helper: Toast Notifications ---
class NotificationDisplay {
  constructor() {
    this.container = null;
  }

  createContainer() {
    if (this.container) return;
    this.container = document.createElement('div');
    this.container.id = 'putio-toast-container';
    Object.assign(this.container.style, {
      position: 'fixed',
      top: '20px',
      right: '20px',
      zIndex: '2147483647',
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      pointerEvents: 'none'
    });
    document.body.appendChild(this.container);
  }

  show(message, type = 'info') {
    this.createContainer();

    const toast = document.createElement('div');
    const bgColor = type === 'success' ? '#10b981' : (type === 'error' ? '#ef4444' : '#3b82f6');

    Object.assign(toast.style, {
      background: '#1f2937',
      color: '#fff',
      padding: '12px 16px',
      borderRadius: '8px',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
      borderLeft: `4px solid ${bgColor}`,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '13px',
      opacity: '0',
      transform: 'translateY(-10px)',
      transition: 'all 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      maxWidth: '300px'
    });

    const icon = type === 'success' ? '✓' : (type === 'error' ? '✕' : 'ℹ');
    toast.innerHTML = `<span style="color:${bgColor}; font-weight:bold;">${icon}</span> <span>${message}</span>`;

    this.container.appendChild(toast);

    // Animate In
    requestAnimationFrame(() => {
      toast.style.opacity = '1';
      toast.style.transform = 'translateY(0)';
    });

    // Animate Out & Remove
    const toastDisplay = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.TOAST_DISPLAY : 3500;
    const toastFade = typeof ANIMATIONS !== 'undefined' ? ANIMATIONS.TOAST_FADE : 300;
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-10px)';
      setTimeout(() => toast.remove(), toastFade);
    }, toastDisplay);
  }
}

// Global Notification Instance
const Toaster = new NotificationDisplay();

// Message Listener for Background Events
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'showNotification') {
    Toaster.show(request.message, request.type);
  }
  if (request.action === 'scrapeMagnets') {
    const magnets = [];
    document.querySelectorAll('a[href^="magnet:"]').forEach(link => {
      magnets.push(link.href);
    });
    // Also try to find magnets in page source
    const pageContent = document.documentElement.innerHTML;
    const matches = pageContent.match(/magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"']*/gi) || [];
    matches.forEach(m => {
      if (!magnets.includes(m)) magnets.push(m);
    });
    sendResponse({ success: true, magnets });
    return true;
  }
});

// Entry Point
async function init() {
  if (!chrome.runtime?.id) return; // Orphaned check

  try {
    const res = await chrome.runtime.sendMessage({ action: 'getWhitelist' });

    let shouldInject = false;
    if (res && res.success && Array.isArray(res.domains)) {
      const hostname = window.location.hostname;
      shouldInject = res.domains.some(d => hostname.includes(d));
    }

    // --- DEBUG OVERRIDE ---
    // shouldInject = true; 
    // ----------------------

    if (shouldInject) {
      console.log('[Put.io] Whitelisted. Starting Scanner...');
      MagnetScanner.start();
    }
  } catch (e) {
    console.error('[Put.io] Init error:', e);
  }
}

// Check periodically if extension context is still valid
let orphanCheckInterval = setInterval(() => {
  if (!chrome.runtime?.id) {
    console.log('[Put.io] Extension context invalidated, stopping scanner');
    MagnetScanner.stop();
    clearInterval(orphanCheckInterval);
    orphanCheckInterval = null;
  }
}, 5000);

window.addEventListener('pagehide', () => {
  MagnetScanner.stop();
  if (orphanCheckInterval) {
    clearInterval(orphanCheckInterval);
    orphanCheckInterval = null;
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
