(function initSportBetContentScript() {
  const INIT_KEY = "__sportBetContentScriptInitialized";
  if (globalThis[INIT_KEY]) return;
  globalThis[INIT_KEY] = true;

  const FAN_DUEL_HOST = "sportsbook.fanduel.com";
  const FAN_DUEL_EXPANDABLE_SELECTOR = "main ul li [aria-expanded]";
  const FAN_DUEL_EXPANDABLE_SELECTOR_2ND = "main ul li [aria-expanded='false']";
  const FAN_DUEL_SHOW_SELECTOR = "div [aria-label='Show more']";
  const CLICK_TAG_TIME_MS = 2000;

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
        const nodesToOpen = document.querySelectorAll(FAN_DUEL_EXPANDABLE_SELECTOR_2ND);
        for (const element of nodesToOpen) {
          element.click();
        }
        const showToOpen = document.querySelectorAll(FAN_DUEL_SHOW_SELECTOR);
        for (const element of showToOpen) {
          element.click();
        }
        if (nodesToOpen.length > 0 || showToOpen.length > 0) {
          await sleep(CLICK_TAG_TIME_MS);
        }
      }
    }

    return targetHitCount;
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

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    void sender;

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
      const skipTargetClicks = message.skipTargetClicks === true;
      const targetHitCount = await runTargetInteraction(skipTargetClicks);
      let data;

      if (isFanDuelPage()) {
        if (message.isMain === true) {
          // The game list as JSON-LD; the whole page if FanDuel stops sending it (the server reads both).
          const tag = document.querySelector('script[type="application/ld+json"][data-react-helmet="true"]');
          data = tag ? tag.innerHTML : document.documentElement.outerHTML;
        } else {
          const tag = findMarketList();
          if (!tag) throw new Error("FanDuel market list not found");
          const clone = tag.cloneNode(true);

          clone.querySelectorAll("svg, img").forEach(el => el.remove());
          clone.querySelectorAll("*").forEach(el => el.removeAttribute("class"));
          clone.querySelectorAll("*").forEach(el => el.removeAttribute("style"));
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
