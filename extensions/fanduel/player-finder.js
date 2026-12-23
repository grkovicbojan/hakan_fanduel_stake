// Odds Monitor: locate a posted line. Also usable as a Safari webpage shortcut.
// Local DOM only: no downloads, account data, network requests or odds clicks.
(() => {
  const shortcut = typeof completion === "function";
  const finish = message => { if (shortcut) completion(message); };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const clean = text => String(text || "").normalize("NFKC").replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ").trim().toLowerCase();
  const visible = el => el && el.isConnected && el.getClientRects().length > 0 &&
    !el.closest('[hidden],[aria-hidden="true"]') && getComputedStyle(el).visibility !== "hidden";
  const safe = el => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
    !el.closest('form,[aria-pressed],[data-testid*="betslip" i],[data-testid*="selection" i]') &&
    !/\bOdds$|, (Over|Under) \d/i.test(el.getAttribute("aria-label") || "");

  function notice(message) {
    const box = document.createElement("div");
    box.setAttribute("role", "status");
    box.textContent = message;
    box.style.cssText = "position:fixed;top:max(10px,env(safe-area-inset-top));left:50%;transform:translateX(-50%);z-index:2147483647;width:max-content;max-width:90vw;box-sizing:border-box;border-radius:9px;background:#13294b;color:white;padding:10px 14px;font:600 14px/1.45 system-ui;pointer-events:none;text-align:center;box-shadow:0 2px 12px #0003";
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 3200);
    return message;
  }

  let generation = 0;
  async function locate(url, id) {
    const path = url.pathname;
    const match = path.match(/^\/basketball\/nba\/[^/]+-(\d+)\/?$/i);
    const args = new URLSearchParams(url.hash.slice(1).split(":~:")[0]);
    if (url.origin !== "https://sportsbook.fanduel.com" || !match ||
        args.get("omfd") !== "1" || match[1] !== args.get("game")) {
      return "Open a player link from Odds Monitor in Safari first.";
    }
    const name = args.get("player");
    const kind = args.get("market");
    const side = args.get("side");
    const line = args.get("line");
    if (!name || name.length > 100 || !/^(main|alt)$/.test(kind) ||
        !/^(over|under|both)$/.test(side) || !/^\d{1,3}(?:\.5)?$/.test(line)) return "Invalid player link.";
    const heading = kind === "main" ? "Player Points" : name + " - Alt Points";
    const label = kind.toUpperCase() + " · " + name + " · " + (side === "both" ? "" : side.toUpperCase() + " ") + line;
    // Read the selection at document_start, before the site rewrites the URL.
    // Wait for the page before looking for interactive market controls.
    if (!shortcut && document.readyState === "loading") {
      await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
    }
    const deadline = Date.now() + (shortcut ? 7500 : 22000);
    let lastGroup = null;
    let scans = 0;
    const lastClick = new WeakMap();
    let tabTried = false;
    let sectionSeen = false;
    let offered = null;
    let clicks = 0;
    while (Date.now() < deadline && clicks < 20) {
      if (generation !== id || location.pathname !== path ||
          (location.hash && location.hash.split(":~:")[0] !== url.hash.split(":~:")[0])) {
        return "Game or selection changed. Open the link again.";
      }
      const root = document.querySelector("main") || document;
      const tab = [...root.querySelectorAll('[role="tab"],a[href],button,[role="button"]')].find(el =>
        !el.hasAttribute("aria-expanded") && !el.closest('li [aria-selected][role="button"]') &&
        clean(el.getAttribute("aria-label") || el.textContent) === "player points" && safe(el));
      if (tab && !tabTried && tab.getAttribute("aria-selected") !== "true" &&
          !tab.hasAttribute("aria-current") && !tab.closest('a[href^="javascript:"]')) {
        const anchor = tab.closest("a[href]");
        const dest = anchor && new URL(anchor.href, location.href);
        const marketButton = !anchor && (tab.getAttribute("role") === "tab" || !tab.hasAttribute("aria-selected"));
        const marketLink = dest && dest.origin === url.origin && dest.pathname === path &&
          dest.searchParams.get("tab") === "player-points" && dest.search !== location.search;
        if (marketButton || marketLink) {
          tabTried = true;
          tab.click();
          await delay(300);
          continue;
        }
      }
      const head = [...root.querySelectorAll('[aria-expanded][aria-label]')].find(el =>
        clean(el.getAttribute("aria-label")) === clean(heading) && visible(el));
      const section = head?.closest('li,[data-testid="market"]');
      if (!section) {
        // Some layouts mount later markets only when the list scrolls.
        // Step past milestones without expanding them or touching their odds.
        const groups = [...root.querySelectorAll('li [aria-expanded][aria-label]')].filter(visible);
        const last = groups.at(-1);
        if (last && last !== lastGroup && scans < 16 && groups.some(el =>
            /^\d+\+ points$/.test(clean(el.getAttribute("aria-label"))))) {
          lastGroup = last;
          scans++;
          last.scrollIntoView({ block: "center", inline: "nearest" });
        }
        await delay(250);
        continue;
      }
      sectionSeen = true;
      const closed = head.getAttribute("aria-expanded") === "false";
      if (!closed) {
        const quotes = [...section.querySelectorAll('[role="button"][aria-selected][aria-label]')].filter(visible);
        const hits = quotes.filter(el => {
          const raw = clean(el.getAttribute("aria-label"));
          const prefix = clean(kind === "main" ? name : heading) + ", ";
          if (!raw.startsWith(prefix)) return false;
          const tail = raw.slice(prefix.length);
          const parts = kind === "main" ? tail.match(/^(over|under) (\d+(?:\.\d+)?), /) :
            tail.match(/^(\d+(?:\.\d+)?) (over|under), /);
          if (!parts || el.getAttribute("aria-disabled") === "true") return false;
          const dir = parts[kind === "main" ? 1 : 2];
          const threshold = parts[kind === "main" ? 2 : 1];
          if (side !== "both" && side !== dir) return false;
          if (kind === "main") offered = threshold;
          return Number(threshold) === Number(line);
        });
        if (hits.length === 1 || (side === "both" && hits.length === 2)) {
          const target = hits[0];
          const price = clean(target.getAttribute("aria-label")).replace(/−/g, "-").match(/, ([+-]?\d+|even) odds$/)?.[1];
          const changed = price && args.get("price") && Number(price === "even" ? 100 : price) !== Number(args.get("price"));
          const expected = target.getAttribute("aria-label");
          target.scrollIntoView({ block: "center", inline: "nearest" });
          // A late layout shift (e.g. a promotion loading) can undo the first scroll.
          if (!shortcut) {
            await delay(450);
            if (generation !== id || location.pathname !== path) return "Game or selection changed.";
            if (!visible(target) || target.getAttribute("aria-label") !== expected) continue;
            const rect = target.getBoundingClientRect();
            if (rect.top < 90 || rect.bottom > window.innerHeight - 40) {
              target.scrollIntoView({ block: "center", inline: "nearest" });
            }
          }
          return notice(label + (changed ? " · Price changed. Verify before capture." : " · Located"));
        }
      }
      const control = closed ? head : [...section.querySelectorAll('[aria-label="Show more" i],button,[role="button"]')].find(el =>
        clean(el.getAttribute("aria-label") || el.textContent) === "show more" && safe(el));
      if (safe(control) && !control.hasAttribute("aria-selected") && !control.closest("a[href]") &&
          Date.now() - (lastClick.get(control) ?? -Infinity) >= 1100) {
        lastClick.set(control, Date.now());
        control.scrollIntoView({ block: "center" });
        control.click();
        clicks++;
      }
      await delay(250);
    }
    if (location.pathname !== path) return "Game changed.";
    if (offered && Number(offered) !== Number(line)) return notice(label + " · Main line is now " + offered);
    return notice(label + (sectionSeen ? " · Exact line not found" : " · Market not found"));
  }

  const run = () => locate(new URL(location.href), ++generation).then(finish, () => {
    if (shortcut) finish("Could not locate this market.");
    else if (document.body) notice("Could not locate this market. Check the player and line manually.");
  });
  if (shortcut) run();
  else {
    if (location.hash.startsWith("#omfd=1&")) run();
    window.addEventListener("hashchange", () => {
      if (location.hash.startsWith("#omfd=1&")) run();
    });
  }
})();
