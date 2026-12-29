(function initSportBetContentScript() {
  const INIT_KEY = "__sportBetContentScriptInitialized";
  if (globalThis[INIT_KEY]) return;
  globalThis[INIT_KEY] = true;

  // Report only this browser's finder version, never collector credentials.
  if (window.location.origin === "https://sport.weienwong.online" && window.location.pathname === "/tipico-phase-2") {
    document.documentElement.dataset.fdFinder = chrome.runtime.getManifest().version;
    window.dispatchEvent(new Event("fd-finder-ready"));
  }

  const FAN_DUEL_HOST = "sportsbook.fanduel.com";
  const FAN_DUEL_EXPANDABLE_SELECTOR = "main ul li [aria-expanded]";
  const EXPAND_TIMEOUT_MS = 8000;

  function isFanDuelPage() {
    return window.location.hostname === FAN_DUEL_HOST;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * FanDuel: expandable accordions for player markets.
   * Stake odds are loaded on the backend (Odds Data API); extension does not scrape Stake for odds.
   */
  async function runTargetInteraction(skipClicks) {
    let targetHitCount = 0;

    if (isFanDuelPage()) {
      const nodes = document.querySelectorAll(FAN_DUEL_EXPANDABLE_SELECTOR);
      targetHitCount += nodes.length;
      if (!skipClicks && nodes.length > 0) {
        await expandMarkets();
      }
    }

    return targetHitCount;
  }

  // Opening an accordion mounts its "Show more" button asynchronously. Query the
  // current DOM after each render, including when a button loads another batch.
  async function expandMarkets() {
    const deadline = Date.now() + EXPAND_TIMEOUT_MS;
    let settleUntil = Date.now() + 400;
    const clicked = new WeakMap();
    do {
      const list = findMarketList();
      if (list) {
        const buttons = list.querySelectorAll('[aria-expanded="false"], [aria-label="Show more"]');
        if (!buttons.length && Date.now() >= settleUntil) return;
        for (const button of buttons) {
          if (!button.isConnected || button.getAttribute("aria-disabled") === "true") continue;
          const more = button.getAttribute("aria-label") === "Show more";
          // A previous click may have changed another button in this batch.
          if (!more && button.getAttribute("aria-expanded") !== "false") continue;
          const now = Date.now();
          if (now - (clicked.get(button) ?? -Infinity) < 1000) continue;
          clicked.set(button, now);
          button.click();
          settleUntil = Math.max(settleUntil, now + (more ? 1000 : 2000));
        }
      }
      await sleep(250);
    } while (Date.now() < deadline);
  }

  // The list of markets on a game page. FanDuel's class names change with every release, so the old
  // class-based selector is tried first and, if it no longer matches, the list with the most markets is used.
  function findMarketList() {
    const exact = document.querySelector(
      "main div:nth-of-type(1) div:nth-of-type(1) div:nth-of-type(1) div:nth-of-type(5) ul.af.s.h.i.j.ah.ai.m.aj.o.ak.q.al"
    );
    if (exact) return exact;
    let best = null;
    let bestCount = 0;
    for (const ul of document.querySelectorAll("main ul")) {
      const count = ul.querySelectorAll(":scope > li [aria-expanded]").length;
      if (count > bestCount) {
        best = ul;
        bestCount = count;
      }
    }
    return best;
  }

  // Only inspect the current game's header/scoreboard, not the live navigation or other games.
  function gameInProgress() {
    const header = document.querySelector('main [data-testid="scoreboard"], main [data-testid="event-header"], main [data-event-status], main [aria-label*="scoreboard" i]');
    const status = header?.getAttribute?.("data-event-status") ?? "";
    const label = [header?.getAttribute?.("aria-label"), header?.innerText].filter(Boolean).join(" ");
    return /^(live|in.?play|in.?progress|finished|final)$/i.test(status) ||
      /\b(?:Q[1-4]|[1-4](?:st|nd|rd|th) (?:quarter|qtr)|halftime|overtime [1-9]|final score|live now)\b/i.test(label);
  }

  function explicitPregame() {
    const marker = document.querySelector('main [data-event-status],main [data-testid="event-header"],main [data-testid="scoreboard"]');
    const state = marker?.getAttribute?.("data-event-status") ?? "";
    return /^(pre[- ]?(?:match|game)|delayed|not[- ]?started)$/i.test(state) ||
      /\b(?:start delayed|delayed start|game delayed)\b/i.test(marker?.innerText || "");
  }

  const liveNotice = '<span data-phase2-live="true"></span>';
  let watching = false;
  let watchingList = false;
  function watchFixtures() {
    if (watchingList || typeof MutationObserver === "undefined" || !document.body ||
        location.pathname.replace(/\/$/,"")!=="/navigation/nba") return;
    const links=()=>new Set([...document.querySelectorAll('a[href*="/basketball/nba/"][href*="-@-"]')].map(el=>el.pathname));
    let known=links();
    watchingList=true;
    const observer=new MutationObserver(()=>{
      if (!location.pathname.startsWith("/navigation/nba")) {observer.disconnect();watchingList=false;return;}
      const current=links();
      if (!current.size) return;
      const added=[...current].some(url=>!known.has(url));
      known=current;
      if (added) chrome.runtime.sendMessage({type:"FD_LIST_CHANGED"}).catch(()=>{});
    });
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:["href"]});
  }
  const watchedMarket = /^(?:Player Points|Player Double Double|Player Triple Double|.+ - Alt Points|[1-9]\d*\+ Points)$/;

  // Only collector tabs receiving GET_PAGE_HTML are monitored. Use rendered
  // labels rather than a timer or a remote request per price change.
  function watchPrices() {
    if (watching || typeof MutationObserver === "undefined" || !document.body) return;
    watching = true;
    const path = location.pathname;
    let previous = "";
    const emit = html => chrome.runtime.sendMessage({type:"FD_MARKETS",path,html}).catch(()=>{});
    const attempted=new WeakSet();
    const observer = new MutationObserver(() => {
      if (location.pathname !== path) { observer.disconnect(); watching=false; return; }
      if (gameInProgress()) {
        observer.disconnect();
        emit(liveNotice);
        return;
      }
      // Only expand market headers on tabs monitored by the collector.
      for (const head of document.querySelectorAll('main li [role="button"][aria-expanded="false"][aria-label]')) {
        if (!watchedMarket.test(head.getAttribute("aria-label")) || attempted.has(head) ||
            head.closest('a,form,[aria-selected],[aria-pressed],[data-testid*="betslip" i]')) continue;
        attempted.add(head);
        head.click();
      }
      const main = document.querySelector('main li [aria-label="Player Points"][aria-expanded="true"]')?.closest("li");
      if (!main || main.querySelector('[aria-label="Show more" i],[aria-busy="true"]')) return;
      const labels = [...main.querySelectorAll('[aria-selected][aria-label]')].map(e=>e.getAttribute("aria-label"));
      const list=main.closest("ul");
      if (!list || !labels.length) return;
      const signature=labels.concat([...(list.querySelectorAll?.(":scope > li [aria-expanded][aria-label]") ?? [])]
        .filter(h=>watchedMarket.test(h.getAttribute("aria-label")) && h.getAttribute("aria-label")!=="Player Points")
        .flatMap(h=>[...h.closest("li").querySelectorAll("[aria-selected][aria-label]")].map(q=>q.getAttribute("aria-label")))).join("|");
      if (signature===previous) return;
      const lines = new Map();
      for (const label of labels) {
        const quote = label.match(/^(.+), (Over|Under) (\d+(?:\.\d+)?), /i);
        if (!quote) continue;
        if (!lines.has(quote[1])) lines.set(quote[1],quote[3]);
        else if (lines.get(quote[1])!==quote[3]) return;
      }
      if (!lines.size) return;
      previous = signature;
      const copy = list.cloneNode(true);
      copy.querySelectorAll(":scope > li").forEach(li=>{
        const title=li.querySelector("[aria-expanded][aria-label]")?.getAttribute("aria-label") || "";
        if (!watchedMarket.test(title)) li.remove();
      });
      copy.querySelectorAll("svg,img,script,iframe,input").forEach(el=>el.remove());
      copy.querySelectorAll("*").forEach(el=>{el.removeAttribute("class");el.removeAttribute("style");});
      if (explicitPregame()) copy.setAttribute("data-phase2-pregame","true");
      emit(copy.outerHTML);
    });
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true,
      attributeFilter:["aria-label","data-event-status","aria-expanded"]});
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void sender;

    if (isFanDuelPage() && !message.isMain && (message.type==="COUNT_TARGETS" || message.type==="GET_PAGE_HTML") &&
        gameInProgress()) {
      sendResponse({html:liveNotice,targetHitCount:1});
      return true;
    }
    if (message?.type === "COUNT_TARGETS") {
      (async () => {
        const targetHitCount = await runTargetInteraction(true);
        sendResponse({ targetHitCount });
      })().catch(() => {
        sendResponse({ targetHitCount: 0 });
      });
      return true;
    }
    if (message?.type !== "GET_PAGE_HTML") return false;

    (async () => {
      if (isFanDuelPage() && !message.isMain && !message.research) watchPrices();
      const skipTargetClicks = message.skipTargetClicks === true;
      const targetHitCount = await runTargetInteraction(skipTargetClicks);
      let data;

      if (isFanDuelPage()) {
        if (message.isMain === true) {
          watchFixtures();
          // The game list as JSON-LD; the whole page if FanDuel stops sending it (the server reads both).
          const tag = document.querySelector('script[type="application/ld+json"][data-react-helmet="true"]');
          data = tag ? tag.innerHTML : document.documentElement.outerHTML;
        } else {
          if (gameInProgress()) { sendResponse({html:liveNotice,targetHitCount});return; }
          const tag = findMarketList();
          if (!tag) {
            const prefix = gameInProgress() ? '<span data-phase2-live="true"></span>' : "";
            sendResponse({ html: prefix + document.documentElement.outerHTML, targetHitCount });
            return;
          }
          const clone = tag.cloneNode(true);
          if (message.research) clone.setAttribute("data-research-market","true");

          clone.querySelectorAll("svg, img").forEach(el => el.remove());
          clone.querySelectorAll("*").forEach(el => el.removeAttribute("class"));
          clone.querySelectorAll("*").forEach(el => el.removeAttribute("style"));
          if (explicitPregame()) clone.setAttribute("data-phase2-pregame", "true");
          data = clone.outerHTML;
        }
      } else {
        data = document.documentElement.outerHTML;
      }

      sendResponse({
        html: data,
        targetHitCount
      });
    })().catch(() => {
      sendResponse({ html: document.documentElement.outerHTML, targetHitCount: 0 });
    });

    return true;
  });
})();
