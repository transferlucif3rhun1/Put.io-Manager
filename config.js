const CONFIG = Object.freeze({
  API: {
    BASE_URL: 'https://api.put.io/v2',
    TIMEOUT: 30000,
    RETRY_ATTEMPTS: 3,
    RETRY_DELAY: 1000,
    RETRY_ENDPOINT: '/transfers/retry',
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
    SESSION_KEYS: {
      PROCESSING_INPUTS: 'smartHandler_processingInputs',
      IN_FLIGHT_IDENTITIES: 'smartHandler_inFlightIdentities',
      CIRCUIT_BREAKER_STATE: 'circuitBreakerState',
      SW_LAST_SUSPEND: 'swLastSuspend',
      LOGGER_FLUSH_ALARM: '__logger_flush__'
    },
    KEYS: {
      API_KEY: 'putioApiKey',
      HISTORY: 'putio_history',
      SETTINGS: 'putio_settings',
      DOMAINS: 'putio_domains',
      TRANSFERS: 'transfers',
      WATCHED: 'watchedTransfers',
      LOGS: 'logs',
      IDENTITY_REGISTRY: 'putio_identity_registry',
      URL_LINKS: 'putio_url_links'
    }
  },

  DB: {
    NAME: 'putio_manager',
    VERSION: 1,
    STORES: {
      KV: 'kv',
      HISTORY: 'history',
      IDENTITIES: 'identities',
      URL_LINKS: 'urlLinks',
      TRANSFERS: 'transfers',
      LOGS: 'logs'
    }
  },
  
  // Schema version for migrations
  SCHEMA: {
    VERSION: 2,
    KEY: '_schemaVersion'
  },

  TIMERS: {
    NOTIFICATION_DURATION: 2000,
    ICON_REMOVAL_DELAY: 1000,
    ICON_ERROR_RETRY: 1500,
    DEBOUNCE_DELAY: 200,
    TRANSFER_CHECK_FAST: 5000,
    TRANSFER_CHECK_SLOW: 10000,
    STORAGE_PERSIST_DELAY: 1000,
    STATUS_UPDATE_INTERVAL: 5000,
    POPUP_REFRESH_INTERVAL: 15000  // Increased from 5s to 15s
  },

  LIMITS: {
    MAX_CONCURRENT: 3,  // Max parallel magnet processing
    MAX_CONCURRENT_REQUESTS: 3,
    MAX_DOMAIN_LENGTH: 253,
    MAX_NOTIFICATION_QUEUE: 100,
    MIN_API_KEY_LENGTH: 10,
    MIN_RETENTION_DAYS: 1,
    MAX_RETENTION_DAYS: 30,
    MAX_URL_LENGTH: 2048,
    PAGE_FETCH_SIZE: 3145728,
    HISTORY_ITEMS: 100 // Maximum history entries to prevent unbounded growth
  },

  REGEX: {
    MAGNET: /^magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}/i,
    MAGNET_EXTRACT: /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"']*/gi,
    HASH: /[a-fA-F0-9]{40}/,
    BARE_HASH: /\b([a-fA-F0-9]{40}|[A-Z2-7]{32})\b/g,
    LABELLED_HASH: /(?:info[\s_-]?hash|torrent[\s_-]?hash|magnet[\s_-]?hash|hash)[\s:=]+([a-fA-F0-9]{40}|[A-Z2-7]{32})\b/gi,
    DATA_ATTR_SELECTORS: [
      '[data-magnet]',
      '[data-torrent]',
      '[data-magnet-link]',
      '[data-hash]',
      '[data-torrent-hash]',
      '[data-info-hash]'
    ],
    YT_DL_SUPPORTED: /(youtube|youtu\.be|twitch\.tv|vimeo\.com|soundcloud\.com|mixcloud\.com|dailymotion\.com|tiktok\.com|facebook\.com|instagram\.com|twitter\.com|x\.com|bandcamp\.com|deviantart\.com|bbc\.co\.uk)/i,
    DOMAIN: /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/,
    API_KEY: /^[A-Za-z0-9_\-]{10,}$/
  },

  // Common YTDL supported domains for "Direct Send" decision
  // Note: Domains are deduplicated and sorted for maintainability
  YTDL_DOMAINS: [
    'adultswim.com', 'archive.org', 'arte.tv', 'audioboom.com', 'audiomack.com',
    'bandcamp.com', 'bbc.co.uk', 'bilibili.com', 'biqle.ru', 'bitchute.com',
    'blogger.com', 'box.com', 'break.com', 'brightcove.com', 'buzzfeed.com',
    'cbs.com', 'cbssports.com', 'cctv.com', 'cloudy.ec', 'clubic.com',
    'comedycentral.com', 'coub.com', 'cracked.com', 'crunchyroll.com',
    'culturebox.francetvinfo.fr', 'dailymail.co.uk', 'dailymotion.com',
    'deviantart.com', 'discovery.com', 'dropbox.com', 'dump.com',
    'ebaumsworld.com', 'engadget.com', 'escapistmagazine.com', 'espn.com', 'extremetube.com',
    'facebook.com', 'flickr.com', 'foxnews.com', 'foxsports.com', 'francetvinfo.fr',
    'funnyordie.com', 'gamespot.com', 'gamotrailers.com', 'gfycat.com',
    'giphy.com', 'godtube.com', 'google.com/drive', 'googledrive.com',
    'hbo.com', 'hearthis.at', 'heavy-r.com', 'hypem.com',
    'ign.com', 'imdb.com', 'imgur.com', 'ina.fr', 'instagram.com', 'internetarchive.org',
    'itv.com', 'jamendo.com',
    'kaltura.com', 'khanacademy.org', 'kickstarter.com',
    'libsyn.com', 'liveleak.com', 'livestream.com', 'lynda.com',
    'magentamusik.de', 'metacafe.com', 'mixcloud.com', 'mlb.com',
    'motherless.com', 'mtv.com', 'myspace.com', 'myvidster.com',
    'nba.com', 'nbc.com', 'nbcnews.com', 'nbcsports.com', 'ndtv.com',
    'newgrounds.com', 'nfl.com', 'nhl.com', 'nick.com', 'nintendo.com',
    'npr.org', 'nytimes.com',
    'odnoklassniki.ru', 'ok.ru', 'onedrive.live.com', 'ora.tv',
    'pbs.org', 'periscope.tv', 'pinkbike.com', 'pladform.ru', 'play.fm',
    'plays.tv', 'podbean.com', 'pornhub.com',
    'redtube.com', 'reverbnation.com', 'roosterteeth.com', 'rte.ie', 'rutube.ru', 'ruv.is',
    'schooloftap.com', 'screencast.com', 'seeker.com', 'slideshare.net',
    'soundcloud.com', 'soundgasm.net', 'spankwire.com', 'spiegel.de',
    'sport5.co.il', 'srgssr.ch', 'streamable.com', 'streamcloud.eu', 'sunporno.com',
    'teamcoco.com', 'ted.com', 'theonion.com', 'theplatform.com',
    'thisoldhouse.com', 'thisvid.com', 'tiktok.com', 'tmz.com',
    'traileraddict.com', 'trending.com', 'tube8.com', 'tumblr.com', 'tunein.com',
    'twitch.tv', 'twitter.com',
    'udemy.com', 'urort.no', 'ustream.tv',
    'vbox7.com', 'veoh.com', 'vevo.com', 'vice.com', 'viddler.com',
    'videodetective.com', 'videfyme.com', 'vimeo.com', 'vine.co', 'vk.com',
    'voanews.com', 'vrt.be',
    'washingtonpost.com', 'wat.tv', 'wimp.com', 'worldstarhiphop.com', 'wsj.com',
    'x.com', 'xboxclips.com', 'xhamster.com', 'xnxx.com', 'xtube.com', 'xvideos.com',
    'yahoo.com', 'yandex.ru', 'youku.com', 'youtube.com', 'youtu.be', 'youporn.com',
    'zdf.de'
  ],

  ALARMS: {
    TRANSFER_CHECK: 'checkTransfers',
    CLEANUP: 'cleanup',
    PERIODIC_CLEANUP: 'periodicCleanup'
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

  RESULTS: {
    ACCEPTED: 'accepted',
    ACCEPTED_PARTIAL: 'accepted_partial',
    DUPLICATE: 'duplicate',
    DUPLICATE_ALL: 'duplicate_all',
    IN_FLIGHT: 'in_flight',
    ERROR: 'error'
  },

  DEFAULTS: {
    SETTINGS: {
      autoCancel: false,
      retentionDays: 7,
      watchedTransfers: {},
      autoCancelStats: {
        total: 0,
        completed: 0,
        seeding: 0,
        cancelled: 0,
        lastCheck: 0
      }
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

// Configuration validation
(function validateConfig() {
  const errors = [];
  
  // Validate API settings
  if (!CONFIG.API.BASE_URL) errors.push('API.BASE_URL is required');
  if (CONFIG.API.TIMEOUT < 1000) errors.push('API.TIMEOUT should be at least 1000ms');
  
  // Validate limits
  if (CONFIG.LIMITS.MAX_CONCURRENT_REQUESTS < 1) errors.push('MAX_CONCURRENT_REQUESTS must be at least 1');
  if (CONFIG.LIMITS.HISTORY_ITEMS < 10) errors.push('HISTORY_ITEMS must be at least 10');
  
  // Validate storage keys
  Object.values(CONFIG.STORAGE.KEYS).forEach(key => {
    if (!key || typeof key !== 'string') errors.push('Invalid storage key');
  });
  
  if (errors.length > 0) {
    console.error('Configuration validation failed:', errors);
  }
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = CONFIG;
}
