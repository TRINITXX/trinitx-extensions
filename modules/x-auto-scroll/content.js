(() => {
  // Guard: avoid running twice if the module gets re-injected (toggle / reload)
  // while an x.com tab is already open.
  if (window.__xAutoScrollLoaded) return;
  window.__xAutoScrollLoaded = true;

  const TWEET_SELECTOR = 'article[data-testid="tweet"]';
  const BUTTON_TEXT_REGEX = /voir \d+ nouveau/i;
  const DEBOUNCE_MS = 400;
  const SCROLL_OFFSET = 60;
  const LOG_PREFIX = "[X-AutoScroll]";
  const STORAGE_KEY = "lastSeenTweetHref";

  // --- Save tuning ---
  const SAVE_DEBOUNCE_MS = 1500; // persist 1.5s after the user stops scrolling
  const MIN_ENGAGE_SCROLL = 400; // px scrolled before we start saving (anti-clobber)
  // Hold off the first save for 5 min after landing on x.com so the previous
  // session's saved position (served by the scroll-to-last-seen button) stays
  // reachable long enough to actually jump back to it before we overwrite it.
  // Exception: once we've actually jumped back to it (the scroll-to-last-seen
  // button found the tweet), the saved position has served its purpose, so we
  // start tracking immediately instead of waiting out the delay — see
  // `jumpedToLastSeen`.
  const INITIAL_SAVE_DELAY_MS = 5 * 60 * 1000;

  // --- Scroll-to-last-seen tuning ---
  // Budget of *active* search time (see below): time spent while the tab was
  // hidden doesn't count, so leaving the tab mid-search never burns the budget.
  const AUTOSCROLL_MAX_ACTIVE_MS = 180000; // 3 min of actual scrolling
  const AUTOSCROLL_STEP_FRACTION = 0.7; // scroll < 1 viewport per step (no skip)
  const RENDER_SETTLE_MS = 80; // short pause for X to render after a step
  const AUTOSCROLL_STEP_WAIT_MS = 2000; // max wait for lazy-load when stuck
  const AUTOSCROLL_POLL_MS = 100; // lazy-load poll interval
  const STUCK_LIMIT = 4; // consecutive "bottom & no growth" before giving up
  const RESUME_TRACKING_DELAY_MS = 2500; // resume tracking after a jump

  // --- Landing on a tweet (both features) ---
  const LAND_MIN_MS = 2000; // hold at least this long: X may reset the scroll late
  const LAND_QUIET_MS = 600; // then stop once the tweet hasn't drifted for this long
  const LAND_MAX_MS = 10000; // hard stop (search included)
  const LANDED_TOLERANCE_PX = 1;

  let lastSeenHref = null;
  let isAutoScrolling = false;
  let trackingPaused = false;
  let hasScrolledSinceLoad = false;
  // User scrolled since the last successful save (see saveOnLeave).
  let hasUnsavedScroll = false;
  // Set once the scroll-to-last-seen button actually found & jumped to the saved
  // tweet: the saved position has served its purpose, so the INITIAL_SAVE_DELAY_MS
  // grace window no longer needs to be honoured (we can start tracking right away).
  let jumpedToLastSeen = false;
  let scrollButton = null;
  let saveDebounceTimer = null;
  // Teardown of the auto-scroll run in progress (set by startAutoScroll), so
  // cancelling from the outside also drops its listeners and timers.
  let stopCurrentRun = null;
  // Same for the landing in progress (set by landOnTweet).
  let stopLanding = null;
  const pageLoadTime = Date.now(); // when this x.com tab was loaded (for INITIAL_SAVE_DELAY_MS)

  function log(...args) {
    console.log(LOG_PREFIX, ...args);
  }

  // --- Page & tab detection ---

  function isOnHomePage() {
    return /^https?:\/\/x\.com\/home\b/.test(location.href);
  }

  function isOnForYouTab() {
    const activeTab = document.querySelector(
      '[role="tab"][aria-selected="true"]',
    );
    if (!activeTab) return false;
    const text = activeTab.textContent.trim().toLowerCase();
    return text.includes("pour vous") || text.includes("for you");
  }

  // --- Tweet helpers ---

  function getTweetHref(tweet) {
    const link = tweet.querySelector('a[href*="/status/"]');
    return link ? link.getAttribute("href") : null;
  }

  // A tweet hidden by an ad blocker or another module (display: none) stays in
  // the DOM without a box: it can't tell where we are.
  function isDisplayed(tweet) {
    return tweet.getClientRects().length > 0;
  }

  function findNextTweetAfterButton(button) {
    let cell = button;
    while (cell && cell.parentElement) {
      const parent = cell.parentElement;
      if (parent.children.length > 2) {
        let sibling = cell.nextElementSibling;
        while (sibling) {
          const tweet = sibling.querySelector(TWEET_SELECTOR);
          if (tweet && isDisplayed(tweet)) return tweet;
          sibling = sibling.nextElementSibling;
        }
      }
      cell = cell.parentElement;
    }
    return null;
  }

  // Lowest match on the page: when a new post repeats the tweet (repost, reply
  // shown under it), that copy sits above the one we were reading.
  function findTweetByHref(href) {
    const links = document.querySelectorAll('a[href*="/status/"]');
    for (let i = links.length - 1; i >= 0; i--) {
      if (links[i].getAttribute("href") === href) {
        const tweet = links[i].closest(TWEET_SELECTOR);
        if (tweet) return tweet;
      }
    }
    return null;
  }

  // Hrefs of the displayed tweets sitting below `tweet`.
  function getHrefsBelow(tweet) {
    const tweets = [...document.querySelectorAll(TWEET_SELECTOR)];
    return tweets
      .slice(tweets.indexOf(tweet) + 1)
      .filter(isDisplayed)
      .map(getTweetHref)
      .filter(Boolean);
  }

  // Topmost tweet currently sitting at the reading line (deterministic
  // "where am I"). Returns its status href, or null.
  function getCurrentTopTweetHref() {
    const tweets = document.querySelectorAll(TWEET_SELECTOR);
    for (const tweet of tweets) {
      const rect = tweet.getBoundingClientRect();
      // first tweet still below the header line and not fully scrolled past
      if (rect.bottom > SCROLL_OFFSET + 8 && rect.top < window.innerHeight) {
        return getTweetHref(tweet);
      }
    }
    return null;
  }

  // --- DOM stability ---

  function waitForDomStable(callback) {
    let timer = null;
    let called = false;

    function done() {
      if (called) return;
      called = true;
      observer.disconnect();
      clearTimeout(timer);
      clearTimeout(safetyTimer);
      callback();
    }

    const observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(done, DEBOUNCE_MS);
    });

    observer.observe(document.body, { childList: true, subtree: true });
    const safetyTimer = setTimeout(done, 2000);
  }

  // --- Landing on a tweet ---

  // Bring `href` to `desiredTop` px from the top of the viewport and hold it
  // there until the layout settles. X only guesses the height of the tweets it
  // hasn't rendered yet and fixes its guess as they render, which moves
  // everything below them: a position computed once ends up several tweets off,
  // so it is measured again on every frame.
  // If the tweet isn't rendered, walk towards it: down, or up when several of
  // `hrefsBelow` (tweets known to be under it) show up first. A single one
  // proves nothing: a new post can repeat it higher up. For the same reason, a
  // copy of the tweet only counts once one of `hrefsBelow` is seen under it.
  // Any scroll input from the user stops it.
  function landOnTweet(href, desiredTop, { hrefsBelow = [], onEnd } = {}) {
    if (stopLanding) stopLanding();

    const docEl = document.documentElement;
    const below = new Set(hrefsBelow);
    const USER_INPUTS = ["wheel", "touchstart", "keydown", "mousedown"];
    // Time is counted in rendered frames: a hidden tab renders nothing, so the
    // landing resumes where it was when the tab comes back.
    let elapsed = 0;
    let lastFrame = null;
    let lastMove = 0;
    let lastStep = 0;
    let landedTop = null; // scrollTop of the last frame that saw the tweet
    let landedTweet = null; // its element, already told apart from a copy
    let rafId = null;

    function end(reason) {
      cancelAnimationFrame(rafId);
      for (const type of USER_INPUTS) {
        window.removeEventListener(type, onUserInput, true);
      }
      stopLanding = null;
      log("landing ended:", reason);
      if (onEnd) onEnd(reason);
    }

    function onUserInput(e) {
      // Ctrl+Tab and the like don't scroll the page.
      if (e.type === "keydown" && (e.ctrlKey || e.altKey || e.metaKey)) return;
      end("user input");
    }

    function findTarget() {
      const tweet = findTweetByHref(href);
      if (!tweet || tweet === landedTweet || !below.size) return tweet;
      return getHrefsBelow(tweet).some((h) => below.has(h)) ? tweet : null;
    }

    function frame(now) {
      if (!isOnHomePage()) {
        end("left the timeline");
        return;
      }
      if (lastFrame !== null) elapsed += Math.min(now - lastFrame, 100);
      lastFrame = now;

      const tweet = findTarget();
      if (tweet && !isDisplayed(tweet)) {
        end("tweet hidden");
        return;
      }
      if (tweet) {
        landedTweet = tweet;
        const before = docEl.scrollTop;
        const drift = tweet.getBoundingClientRect().top - desiredTop;
        if (Math.abs(drift) > LANDED_TOLERANCE_PX) {
          docEl.scrollTop = before + drift;
          // Unchanged = already at the very top or bottom of the page.
          if (docEl.scrollTop !== before) lastMove = elapsed;
        }
        landedTop = docEl.scrollTop;
        if (elapsed >= LAND_MIN_MS && elapsed - lastMove >= LAND_QUIET_MS) {
          end("landed");
          return;
        }
      } else if (landedTop !== null && docEl.scrollTop < landedTop / 2) {
        // X scrolled back to the top after we landed: return to where we were.
        docEl.scrollTop = landedTop;
        lastMove = lastStep = elapsed;
      } else if (elapsed - lastStep >= RENDER_SETTLE_MS) {
        const tooLow =
          [...document.querySelectorAll(TWEET_SELECTOR)].filter((el) =>
            below.has(getTweetHref(el)),
          ).length >= 2;
        const step = window.innerHeight * AUTOSCROLL_STEP_FRACTION;
        docEl.scrollTop += tooLow ? -step : step;
        lastMove = lastStep = elapsed;
      }

      if (elapsed >= LAND_MAX_MS) {
        end(tweet ? "landed" : "not found");
        return;
      }
      rafId = requestAnimationFrame(frame);
    }

    for (const type of USER_INPUTS) {
      window.addEventListener(type, onUserInput, {
        capture: true,
        passive: true,
      });
    }
    stopLanding = () => end("replaced");
    rafId = requestAnimationFrame(frame);
  }

  // --- Feature 1: Keep reading position when loading "voir X nouveaux" ---

  // After X prepends the new posts (and scrolls to top, virtualizing the tweet
  // we were on), jump back to that tweet. The click on "voir X nouveaux" always
  // happens at the top of the timeline, so the height of the inserted posts is
  // a first guess of where it now sits; landOnTweet does the rest.
  function repositionToReadingTweet(href, desiredTop, beforeHeight, hrefsBelow) {
    if (isAutoScrolling) return; // scroll-to-last-seen started meanwhile
    const docEl = document.documentElement;
    const heightDelta = docEl.scrollHeight - beforeHeight;
    if (heightDelta > 0) docEl.scrollTop = heightDelta;
    log("teleported by height delta:", heightDelta);
    const start = docEl.scrollTop;
    landOnTweet(href, desiredTop, {
      hrefsBelow,
      onEnd: (reason) => {
        if (reason !== "not found") return;
        docEl.scrollTop = start;
        showToast("Position de lecture introuvable");
      },
    });
  }

  function handleClick(e) {
    if (!isOnHomePage() || isOnForYouTab() || isAutoScrolling) {
      return;
    }

    let button = e.target;
    while (button && button !== document.body) {
      if (
        button.tagName === "BUTTON" ||
        button.getAttribute("role") === "button"
      )
        break;
      button = button.parentElement;
    }
    if (!button || button === document.body) return;

    if (!BUTTON_TEXT_REGEX.test(button.textContent)) return;

    log("click detected on:", button.textContent.trim());

    const targetTweet = findNextTweetAfterButton(button);
    if (!targetTweet) {
      log("no tweet found below button");
      return;
    }

    const href = getTweetHref(targetTweet);
    if (!href) {
      log("tweet has no status href");
      return;
    }

    // Remember where the tweet we're reading sits (viewport offset and total
    // timeline height), then let X prepend the new posts natively before we
    // teleport back to it via the height delta.
    const beforeTop = targetTweet.getBoundingClientRect().top;
    const beforeHeight = document.documentElement.scrollHeight;
    const hrefsBelow = getHrefsBelow(targetTweet);

    waitForDomStable(() =>
      repositionToReadingTweet(href, beforeTop, beforeHeight, hrefsBelow),
    );
  }

  // --- Feature 2: Last seen tweet tracking & scroll-to button ---

  function isContextValid() {
    try {
      return !!chrome.runtime.id;
    } catch {
      return false;
    }
  }

  function saveLastSeenTweet() {
    if (!lastSeenHref || !isContextValid()) return;
    chrome.storage.local.set({ [STORAGE_KEY]: lastSeenHref }, () => {
      log("saved last seen tweet:", lastSeenHref);
      // Only refresh visibility when the button isn't already shown — avoids
      // touching the DOM on every save while the user is scrolling.
      if (scrollButton && scrollButton.style.display === "none") {
        updateButtonVisibility();
      }
    });
  }

  function loadLastSeenTweet(callback) {
    if (!isContextValid()) return;
    chrome.storage.local.get(STORAGE_KEY, (result) => {
      callback(result[STORAGE_KEY] || null);
    });
  }

  function canSaveNow() {
    return (
      isOnHomePage() &&
      !isOnForYouTab() &&
      hasScrolledSinceLoad &&
      !trackingPaused &&
      !isAutoScrolling &&
      (jumpedToLastSeen || Date.now() - pageLoadTime >= INITIAL_SAVE_DELAY_MS)
    );
  }

  // Update lastSeenHref from the current viewport and persist it.
  function captureAndSave() {
    if (!canSaveNow()) return;
    const href = getCurrentTopTweetHref();
    if (!href) return;
    lastSeenHref = href;
    hasUnsavedScroll = false;
    saveLastSeenTweet();
  }

  // Leaving the tab (hidden / closed) only saves a position the user scrolled
  // to and that isn't saved yet: merely passing through an older x.com tab
  // (Ctrl+Tab) must not overwrite the position saved by the tab being read.
  function saveOnLeave() {
    if (hasUnsavedScroll) captureAndSave();
  }

  function onUserScroll() {
    if (isAutoScrolling) return; // ignore programmatic scrolling
    if (
      !hasScrolledSinceLoad &&
      document.documentElement.scrollTop > MIN_ENGAGE_SCROLL
    ) {
      hasScrolledSinceLoad = true;
    }
    if (!hasScrolledSinceLoad) return;
    hasUnsavedScroll = true;
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(captureAndSave, SAVE_DEBOUNCE_MS);
  }

  // --- Scroll button UI ---

  function createScrollButton() {
    // Remove stale elements from previous injection
    document.getElementById("x-autoscroll-btn")?.remove();
    document.getElementById("x-autoscroll-toast")?.remove();
    document.getElementById("x-autoscroll-style")?.remove();

    const btn = document.createElement("div");
    btn.id = "x-autoscroll-btn";
    btn.title = "Scroll to last position";
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
        <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 14l-4-4h3V8h2v4h3l-4 4z"/>
      </svg>
    `;

    const style = document.createElement("style");
    style.id = "x-autoscroll-style";
    style.textContent = `
      #x-autoscroll-btn {
        position: fixed;
        top: 8px;
        left: 8px;
        z-index: 999999;
        width: 32px;
        height: 32px;
        border-radius: 50%;
        background: rgba(255, 255, 255, 0.08);
        color: rgba(255, 255, 255, 0.4);
        display: none;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        transition: background 0.2s, color 0.2s, transform 0.2s;
        user-select: none;
      }
      #x-autoscroll-btn:hover {
        background: rgba(29, 155, 240, 0.8);
        color: white;
        transform: scale(1.1);
      }
      #x-autoscroll-btn.scrolling {
        background: rgba(224, 36, 94, 0.8);
        color: white;
      }
      #x-autoscroll-btn.scrolling svg {
        animation: x-autoscroll-spin 1s linear infinite;
      }
      @keyframes x-autoscroll-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      /* Search suspended because the tab is in the background: Chrome freezes
         rendering there, so nothing can progress until the tab is visible. */
      #x-autoscroll-btn.paused {
        background: rgba(255, 173, 31, 0.85);
        color: white;
      }
      #x-autoscroll-btn.paused svg {
        animation: x-autoscroll-pulse 1.4s ease-in-out infinite;
      }
      @keyframes x-autoscroll-pulse {
        0%, 100% { opacity: 1; }
        50% { opacity: 0.35; }
      }
      #x-autoscroll-btn.found {
        background: rgba(23, 191, 99, 0.8);
        color: white;
      }
      #x-autoscroll-btn.not-found {
        background: rgba(244, 93, 34, 0.8);
        color: white;
      }
      #x-autoscroll-toast {
        position: fixed;
        top: 56px;
        left: 8px;
        z-index: 999999;
        background: rgba(29, 155, 240, 0.95);
        color: white;
        padding: 8px 14px;
        border-radius: 8px;
        font-size: 13px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-shadow: 0 2px 8px rgba(0,0,0,0.3);
        opacity: 0;
        transition: opacity 0.3s;
        pointer-events: none;
      }
      #x-autoscroll-toast.visible {
        opacity: 1;
      }
    `;

    document.head.appendChild(style);
    document.body.appendChild(btn);

    // Toast element
    const toast = document.createElement("div");
    toast.id = "x-autoscroll-toast";
    document.body.appendChild(toast);

    btn.addEventListener("click", onScrollButtonClick);

    return btn;
  }

  function showToast(message, duration = 3000) {
    const toast = document.getElementById("x-autoscroll-toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("visible");
    setTimeout(() => toast.classList.remove("visible"), duration);
  }

  function updateButtonVisibility() {
    // Re-create button if SPA hydration removed it from DOM
    if (scrollButton && !document.body.contains(scrollButton)) {
      scrollButton = createScrollButton();
    }
    if (!scrollButton) return;

    // Never hide while actively scrolling to a position
    if (isAutoScrolling) return;

    // Hide if not on home page, on "Pour vous" tab, or if tabs aren't loaded yet
    const tablist = document.querySelector('[role="tablist"]');
    if (!isOnHomePage() || !tablist || isOnForYouTab()) {
      scrollButton.style.display = "none";
      return;
    }

    loadLastSeenTweet((href) => {
      if (isAutoScrolling) return;
      scrollButton.style.display = href ? "flex" : "none";
    });
  }

  function onScrollButtonClick() {
    if (isAutoScrolling) {
      cancelAutoScroll();
      return;
    }

    loadLastSeenTweet((href) => {
      if (!href) {
        showToast("No saved position found");
        return;
      }
      log("starting auto-scroll to find:", href);
      startAutoScroll(href);
    });
  }

  // --- Auto-scroll to last seen ---

  function startAutoScroll(targetHref) {
    isAutoScrolling = true;
    scrollButton.classList.remove("found", "not-found");
    scrollButton.classList.add("scrolling");
    scrollButton.title = "Recherche en cours — cliquer pour annuler";
    showToast("Scrolling to last position...");

    // Chrome freezes the whole rendering pipeline of a hidden tab: no rAF, no
    // scroll events, and X never renders nor lazy-loads anything. Verified: no
    // API can opt out of it. So instead of fighting it, the search pauses when
    // the tab goes away and resumes untouched when it comes back — progress
    // (everything already loaded) is kept, and the time budget below only
    // counts time actually spent scrolling.
    let activeElapsed = 0;
    let activeSince = Date.now();
    let paused = false;
    let stuckCount = 0;
    let rafId = null;
    let stepTimer = null;

    function activeMs() {
      return activeElapsed + (paused ? 0 : Date.now() - activeSince);
    }

    function clearTimers() {
      if (rafId) cancelAnimationFrame(rafId);
      if (stepTimer) clearTimeout(stepTimer);
      rafId = null;
      stepTimer = null;
    }

    function stop() {
      isAutoScrolling = false;
      paused = false;
      stopCurrentRun = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      scrollButton.classList.remove("scrolling", "paused");
      scrollButton.title = "Scroll to last position";
      clearTimers();
    }

    function pause() {
      if (paused) return;
      paused = true;
      activeElapsed += Date.now() - activeSince;
      clearTimers();
      scrollButton.classList.remove("scrolling");
      scrollButton.classList.add("paused");
      scrollButton.title =
        "Recherche en pause — revenez sur cet onglet pour la reprendre";
      log(
        "paused (tab hidden) — progress kept, active time so far:",
        Math.round(activeMs() / 1000) + "s",
      );
    }

    function resume() {
      if (!paused) return;
      paused = false;
      activeSince = Date.now();
      scrollButton.classList.remove("paused");
      scrollButton.classList.add("scrolling");
      scrollButton.title = "Recherche en cours — cliquer pour annuler";
      showToast("Reprise de la recherche...");
      log("resumed (tab visible again)");
      detectLoop();
      step();
    }

    function onVisibilityChange() {
      if (!isAutoScrolling) return;
      if (document.visibilityState === "hidden") pause();
      else resume();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    stopCurrentRun = stop;

    function onFound(tweet) {
      stop();
      trackingPaused = true; // don't re-save while we settle on the target

      landOnTweet(targetHref, SCROLL_OFFSET);

      // Highlight the found tweet briefly
      tweet.style.outline = "2px solid #1d9bf0";
      tweet.style.outlineOffset = "-2px";
      tweet.style.borderRadius = "12px";
      setTimeout(() => {
        tweet.style.outline = "";
        tweet.style.outlineOffset = "";
        tweet.style.borderRadius = "";
      }, 4000);

      log("found last seen tweet");
      showToast("Position found!");

      // We've reached the saved position: it has served its purpose, so lift the
      // initial 5-min grace window and let tracking start as soon as the user
      // scrolls again (even if less than 5 min elapsed since landing).
      jumpedToLastSeen = true;

      // Keep the saved key; resume tracking shortly so new positions save.
      setTimeout(() => {
        trackingPaused = false;
        log("tracking resumed after scroll-to-last-seen");
      }, RESUME_TRACKING_DELAY_MS);
    }

    function giveUp(reason) {
      stop();
      scrollButton.classList.add("not-found");
      setTimeout(() => scrollButton.classList.remove("not-found"), 3000);
      showToast(
        reason === "bottom"
          ? "Bas de la timeline atteint — tweet introuvable"
          : `Position non trouvée après ${Math.round(AUTOSCROLL_MAX_ACTIVE_MS / 60000)} min de recherche`,
      );
      log("auto-scroll gave up:", reason);
      updateButtonVisibility(); // keep the key & button for a retry
    }

    // Continuous detection: catch the target even if it is rendered only
    // briefly between virtualization passes (fixes the ~1/4 intermittent miss).
    function detectLoop() {
      if (!isAutoScrolling || paused) return;
      const tweet = findTweetByHref(targetHref);
      if (tweet) {
        onFound(tweet);
        return;
      }
      rafId = requestAnimationFrame(detectLoop);
    }

    // Bottom of *loaded* content: poll until X lazy-loads more (scrollHeight
    // grows) or we time out. Only used when a step couldn't advance.
    function waitForGrowth(prevHeight, done) {
      const t0 = Date.now();
      function check() {
        if (!isAutoScrolling || paused) return;
        const grew = document.documentElement.scrollHeight > prevHeight + 4;
        if (grew || Date.now() - t0 >= AUTOSCROLL_STEP_WAIT_MS) {
          done(grew);
          return;
        }
        stepTimer = setTimeout(check, AUTOSCROLL_POLL_MS);
      }
      stepTimer = setTimeout(check, AUTOSCROLL_POLL_MS);
    }

    function step() {
      if (!isAutoScrolling || paused) return;

      if (activeMs() >= AUTOSCROLL_MAX_ACTIVE_MS) {
        giveUp("timeout");
        return;
      }

      const docEl = document.documentElement;
      const beforeTop = docEl.scrollTop;
      const beforeHeight = docEl.scrollHeight;

      // Step less than one viewport so no tweet is skipped between positions.
      docEl.scrollTop =
        beforeTop + window.innerHeight * AUTOSCROLL_STEP_FRACTION;

      // Short settle for render; detectLoop() (rAF) catches the target in the
      // meantime. Only wait long for lazy-load when the step couldn't advance.
      stepTimer = setTimeout(() => {
        if (!isAutoScrolling || paused) return;
        const moved = document.documentElement.scrollTop > beforeTop + 4;
        if (moved) {
          stuckCount = 0;
          step(); // content already loaded -> keep moving fast
          return;
        }
        // Couldn't advance: at the bottom of loaded content -> wait for more.
        waitForGrowth(beforeHeight, (grew) => {
          if (!isAutoScrolling || paused) return;
          if (grew) {
            stuckCount = 0;
            step();
            return;
          }
          stuckCount++;
          if (stuckCount >= STUCK_LIMIT) {
            giveUp("bottom");
            return;
          }
          step();
        });
      }, RENDER_SETTLE_MS);
    }

    // Normally we start from a click, so the tab is visible; guard anyway —
    // both loops bail out on `paused` and resume() restarts them on return.
    if (document.visibilityState === "hidden") pause();

    detectLoop();
    step();
  }

  function cancelAutoScroll() {
    // Drops the run's visibilitychange listener and pending timers too.
    if (stopCurrentRun) stopCurrentRun();
    isAutoScrolling = false;
    if (scrollButton) {
      scrollButton.classList.remove("scrolling", "paused");
    }
    log("auto-scroll cancelled by user");
    showToast("Scroll cancelled");
    updateButtonVisibility();
  }

  // --- Tab change detection ---

  function watchTabChanges() {
    let currentTablist = null;
    let tabObserver = null;

    function check() {
      const tablist = document.querySelector('[role="tablist"]');
      if (tablist && tablist !== currentTablist) {
        if (tabObserver) tabObserver.disconnect();
        currentTablist = tablist;
        tabObserver = new MutationObserver(() => updateButtonVisibility());
        tabObserver.observe(tablist, {
          childList: true,
          subtree: true,
          attributes: true,
        });
        log("watching tab changes");
      }
      updateButtonVisibility();
      setTimeout(check, 2000);
    }

    check();
  }

  // --- Init ---

  function init() {
    // Feature 1: click handler (restricted to non-"Pour vous" tabs)
    document.addEventListener("click", handleClick, true);

    // Feature 2: scroll button + tracking
    scrollButton = createScrollButton();
    updateButtonVisibility();
    watchTabChanges();

    // Track reading position from the scroll event (debounced).
    window.addEventListener("scroll", onUserScroll, { passive: true });

    // Persist immediately when the tab is hidden / closed (reliable on tab
    // switch, minimize, window close — unlike beforeunload).
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") saveOnLeave();
    });
    // Closing a background x.com tab (or the whole window) still fires
    // beforeunload in it: its position is stale — already saved when it got
    // hidden — and would overwrite the one saved by the tab actually being read.
    window.addEventListener("beforeunload", () => {
      if (document.visibilityState === "visible") saveOnLeave();
    });

    // Handle SPA navigation (URL changes without page reload)
    let lastUrl = location.href;
    const urlObserver = new MutationObserver(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        log("URL changed to", lastUrl);
        updateButtonVisibility();
      }
    });
    urlObserver.observe(document.body, { childList: true, subtree: true });

    log("initialized — features: tab restriction + scroll-to-last-seen");
  }

  init();
})();
