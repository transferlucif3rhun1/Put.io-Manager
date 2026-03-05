/**
 * Put.io Manager - UI Constants
 * Centralized storage for icons, animations, and other repeated values
 */

const ICONS = Object.freeze({
    // Green checkmark SVG (success state)
    SUCCESS: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjMTBiOTgxIiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBvbHlsaW5lIHBvaW50cz0iMjAgNiA5IDE3IDQgMTIiPjwvcG9seWxpbmU+PC9zdmc+',

    // Red X SVG (error state)
    ERROR: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZWY0NDQ0IiBzdHJva2Utd2lkdGg9IjMiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGxpbmUgeDE9IjE4IiB5MT0iNiIgeDI9IjYiIHkyPSIxOCI+PC9saW5lPjxsaW5lIHgxPSI2IiB5MT0iNiIgeDI9IjE4IiB5Mj0iMTgiPjwvbGluZT48L3N2Zz4',

    // Transparent 1x1 pixel (loading placeholder)
    TRANSPARENT: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
});

const ANIMATIONS = Object.freeze({
    // Icon state transitions
    ICON_FADE_DURATION: 500,      // Duration for icon fade-out animation (ms)
    SUCCESS_DISPLAY: 1000,        // How long to show success state before fading (ms)
    ERROR_RESET: 2000,            // How long to show error before resetting to original (ms)

    // Toast notifications
    TOAST_DISPLAY: 3500,          // How long to display toast notifications (ms)
    TOAST_FADE: 300,              // Toast fade-in/out duration (ms)

    // Popup feedback
    BUTTON_FEEDBACK: 1500,        // Button state change duration (e.g., "Saved!" feedback)
    STATUS_CLEAR: 3000,           // How long before status messages auto-clear

    // Processing
    DEBOUNCE_DELAY: 100,          // Debounce delay for MutationObserver (ms)
    AUTO_REFRESH_INTERVAL: 5000   // Popup auto-refresh interval (ms)
});

// Export for module systems (if needed in the future)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { ICONS, ANIMATIONS };
}
