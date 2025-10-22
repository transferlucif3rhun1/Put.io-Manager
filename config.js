const CONFIG = Object.freeze({
  API: {
    BASE_URL: 'https://api.put.io/v2',
    TIMEOUT: 30000,
    RETRY_ATTEMPTS: 3,
    RETRY_DELAY: 1000,
    ENDPOINTS: {
      TRANSFERS_ADD: '/transfers/add',
      TRANSFERS_LIST: '/transfers/list',
      TRANSFERS_CANCEL: '/transfers/cancel'
    }
  },
  
  STORAGE: {
    MAX_LOGS: 500,
    MAX_TRANSFERS: 1000,
    RETENTION_DAYS: 7,
    KEYS: {
      API_KEY: 'putioApiKey',
      SETTINGS: 'settings',
      DOMAINS: 'whitelistedDomains',
      TRANSFERS: 'transfers',
      WATCHED: 'watchedTransfers',
      LOGS: 'logs',
      AUTO_CANCEL: 'autoCancelSeeding'
    }
  },
  
  TIMERS: {
    NOTIFICATION_DURATION: 2000,
    ICON_REMOVAL_DELAY: 1000,
    ICON_ERROR_RETRY: 1500,
    DEBOUNCE_DELAY: 200,
    TRANSFER_CHECK_FAST: 5000,
    TRANSFER_CHECK_SLOW: 10000,
    STORAGE_PERSIST_DELAY: 1000,
    STATUS_UPDATE_INTERVAL: 5000
  },
  
  LIMITS: {
    MAX_CONCURRENT_REQUESTS: 3,
    MAX_DOMAIN_LENGTH: 253,
    MAX_NOTIFICATION_QUEUE: 10,
    MIN_API_KEY_LENGTH: 10,
    MIN_RETENTION_DAYS: 1,
    MAX_RETENTION_DAYS: 30,
    MAX_URL_LENGTH: 2048,
    PAGE_FETCH_SIZE: 3145728
  },
  
  REGEX: {
    MAGNET: /^magnet:\?xt=urn:btih:[a-f0-9]{40}(&[a-z]+=[^&]+)*$/i,
    MAGNET_EXTRACT: /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"<>]*/gi,
    MAGNET_HASH: /xt=urn:btih:([a-f0-9]{40})/i,
    DOMAIN: /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/,
    URL: /^https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)$/,
    API_KEY: /^[A-Za-z0-9_\-]{10,}$/
  },
  
  UI: {
    ANIMATION_DURATION: 150,
    FADE_DURATION: 200,
    SLIDE_DURATION: 150,
    SPIN_DURATION: 600,
    BOUNCE_DURATION: 200,
    SHAKE_DURATION: 200
  },
  
  ALARMS: {
    TRANSFER_CHECK: 'checkTransfers',
    CLEANUP: 'cleanup',
    SYNC: 'sync'
  },
  
  MESSAGES: {
    SUCCESS: {
      SENT: 'Sent successfully',
      SAVED: 'Settings saved',
      CLEARED: 'Data cleared',
      ADDED: 'Domain added',
      REMOVED: 'Domain removed',
      ENABLED: 'Auto-cancel enabled',
      DISABLED: 'Auto-cancel disabled'
    },
    ERROR: {
      API_KEY_REQUIRED: 'API key required',
      API_KEY_INVALID: 'Invalid API key',
      DOMAIN_INVALID: 'Invalid domain format',
      DOMAIN_EXISTS: 'Domain already exists',
      MAGNET_INVALID: 'Invalid magnet link',
      NETWORK_ERROR: 'Network error',
      TIMEOUT: 'Request timeout',
      EXTENSION_RELOAD: 'Extension reloaded - refresh page'
    },
    WARNING: {
      DUPLICATE: 'Already submitted',
      NOT_WHITELISTED: 'Domain not whitelisted',
      NO_MAGNETS: 'No magnet links found'
    }
  },
  
  HTTP_STATUS: {
    OK: 200,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    RATE_LIMIT: 429,
    SERVER_ERROR: 500,
    TIMEOUT: 408
  }
});

if (typeof module !== 'undefined' && module.exports) {
  module.exports = CONFIG;
}