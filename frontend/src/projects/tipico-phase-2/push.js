// Check the actual APIs available to this page. A browser tab and the installed
// Home Screen app can have different capabilities on the same phone.
export function pushSetup(browser = window) {
  const nav = browser.navigator;
  const appleMobile = /iPhone|iPad|iPod/i.test(nav.userAgent) ||
    (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  const standalone = nav.standalone === true || browser.matchMedia?.("(display-mode: standalone)").matches;
  if (!browser.isSecureContext) return "insecure";
  if (appleMobile && !standalone) return "install";
  if (!nav.serviceWorker?.register || !browser.Notification) return "unsupported";
  if (browser.Notification.permission === "denied") return appleMobile ? "apple-blocked" : "blocked";
  return "ready";
}

// Provide a byte array for browsers that do not accept a base64url string.
export function applicationKey(value) {
  const raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, char => char.charCodeAt(0));
}
