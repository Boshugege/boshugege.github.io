import { createNavCache, extractStylesheetHrefs, normalizeCacheKey, type FetchedPage } from "../lib/nav-cache";

interface BeforePreparationEvent extends Event {
  from: URL;
  to: URL;
  signal: AbortSignal;
  formData?: FormData;
  newDocument: Document;
  loader: () => Promise<void>;
}

interface BeforeSwapEvent extends Event {
  newDocument: Document;
}

interface NetworkInfo {
  saveData?: boolean;
  effectiveType?: string;
}

const READING_SELECTOR = ".post-body, .note-body, .resume-content";
const HOVER_DELAY_MS = 40;
const PROGRESS_DELAY_MS = 120;

const navCache = createNavCache({ maxEntries: 15, ttlMs: 5 * 60 * 1000 });
const prefetchedStyles = new Set<string>();
let loadedFontStyleHref: string | undefined;

let domParser: DOMParser | undefined;
let hoverTimer: number | undefined;
let hoverTarget: HTMLAnchorElement | undefined;
let idleWarmupStarted = false;
let navigationInFlight = false;

// Top navigation progress bar state.
let progressBar: HTMLDivElement | undefined;
let progressDelayTimer: number | undefined;
let progressTrickleTimer: number | undefined;
let progressHideTimer: number | undefined;
let progressVisible = false;
let progressValue = 0;

function isSlowConnection(): boolean {
  const conn = (navigator as Navigator & { connection?: NetworkInfo }).connection;
  return Boolean(conn?.saveData || /(?:^|-)2g$/.test(conn?.effectiveType || ""));
}

function getEligibleUrl(anchor: Element | null): string | null {
  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if (anchor.dataset.astroReload !== undefined || anchor.hasAttribute("download")) return null;
  if (anchor.target && anchor.target !== "_self") return null;
  if (!anchor.href) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, location.href);
  } catch {
    return null;
  }
  const key = normalizeCacheKey(url, location.origin);
  if (!key) return null;
  if (url.pathname === location.pathname && url.search === location.search) return null;
  return url.href;
}

function warmStylesheets(html: string): void {
  for (const href of extractStylesheetHrefs(html)) {
    prefetchStylesheet(href);
  }
}

async function fetchHtml(href: string, signal?: AbortSignal): Promise<FetchedPage | null> {
  try {
    const response = await fetch(href, { credentials: "same-origin", signal });
    if (!response.ok) return null;
    const mediaType = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
    if (mediaType !== "text/html" && mediaType !== "application/xhtml+xml") return null;
    const html = await response.text();
    warmStylesheets(html);
    return {
      html,
      mediaType,
      redirected: response.redirected ? response.url : undefined,
    };
  } catch {
    return null;
  }
}

function prefetchUrl(href: string): Promise<FetchedPage | null> | undefined {
  if (!navigator.onLine) return undefined;
  const key = normalizeCacheKey(href, location.origin);
  if (!key) return undefined;
  return navCache.getOrFetch(key, () => fetchHtml(href));
}

function preloadDocumentStylesheets(newDocument: Document): Promise<unknown>[] {
  const waits: Promise<unknown>[] = [];
  for (const node of newDocument.querySelectorAll('head link[rel="stylesheet"]')) {
    const href = node.getAttribute("href");
    if (!href) continue;
    const persist = node.getAttribute("data-astro-transition-persist");
    const exists = persist
      ? document.querySelector(`[data-astro-transition-persist="${CSS.escape(persist)}"]`)
      : document.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`);
    if (exists) continue;
    const link = document.createElement("link");
    link.rel = "preload";
    link.as = "style";
    link.href = href;
    waits.push(new Promise((resolve) => {
      link.addEventListener("load", resolve, { once: true });
      link.addEventListener("error", resolve, { once: true });
      document.head.append(link);
    }));
  }
  return waits;
}

function getReadingFontHref(): string {
  return document.querySelector('meta[name="pnc-reading-font"]')?.getAttribute("content") || "";
}

function prefetchStylesheet(href: string): void {
  if (!href || prefetchedStyles.has(href)) return;
  prefetchedStyles.add(href);
  const existing = document.head.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"], link[rel="prefetch"][href="${CSS.escape(href)}"]`);
  if (existing) return;
  const link = document.createElement("link");
  link.rel = "prefetch";
  link.as = "style";
  link.href = href;
  document.head.append(link);
}

/** Loads @fontsource reading fonts asynchronously without blocking initial paint or page swaps. */
export function ensureReadingFonts(): void {
  const href = getReadingFontHref();
  if (!href) return;
  if (loadedFontStyleHref === href || document.head.querySelector(`link[rel="stylesheet"][href="${CSS.escape(href)}"]`)) {
    loadedFontStyleHref = href;
    return;
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.append(link);
  loadedFontStyleHref = href;
}

function preserveLoadedFontStyles(newDocument: Document): void {
  if (!loadedFontStyleHref) return;
  if (!newDocument.head.querySelector(`link[rel="stylesheet"][href="${CSS.escape(loadedFontStyleHref)}"]`)) {
    const link = newDocument.createElement("link");
    link.rel = "stylesheet";
    link.href = loadedFontStyleHref;
    newDocument.head.append(link);
  }
}

function getProgressBar(): HTMLDivElement {
  if (progressBar && progressBar.isConnected) return progressBar;
  progressBar = document.createElement("div");
  progressBar.className = "nav-progress";
  progressBar.setAttribute("aria-hidden", "true");
  document.documentElement.append(progressBar);
  return progressBar;
}

function setProgress(value: number, opacity: string): void {
  const bar = getProgressBar();
  progressValue = value;
  bar.style.transform = `scaleX(${value})`;
  bar.style.opacity = opacity;
}

function startProgress(): void {
  clearProgressTimers();
  progressDelayTimer = window.setTimeout(() => {
    progressVisible = true;
    setProgress(0.18, "1");
    progressTrickleTimer = window.setInterval(() => {
      if (!progressVisible) return;
      const next = progressValue + (0.85 - progressValue) * 0.22;
      setProgress(Math.min(next, 0.85), "1");
    }, 180);
  }, PROGRESS_DELAY_MS);
}

function finishProgress(): void {
  window.clearTimeout(progressDelayTimer);
  window.clearInterval(progressTrickleTimer);
  progressDelayTimer = undefined;
  progressTrickleTimer = undefined;
  if (!progressVisible) return;
  progressVisible = false;
  setProgress(1, "1");
  progressHideTimer = window.setTimeout(() => {
    setProgress(1, "0");
    progressHideTimer = window.setTimeout(() => {
      if (progressBar) progressBar.style.transform = "scaleX(0)";
      progressValue = 0;
    }, 180);
  }, 120);
}

function clearProgressTimers(): void {
  window.clearTimeout(progressDelayTimer);
  window.clearInterval(progressTrickleTimer);
  window.clearTimeout(progressHideTimer);
  progressDelayTimer = undefined;
  progressTrickleTimer = undefined;
  progressHideTimer = undefined;
}

function waitIdle(timeoutMs = 1500): Promise<void> {
  return new Promise((resolve) => {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof ric === "function") {
      ric(() => resolve(), { timeout: timeoutMs });
    } else {
      window.setTimeout(resolve, 250);
    }
  });
}

async function runIdleWarmup(): Promise<void> {
  if (idleWarmupStarted || isSlowConnection() || !navigator.onLine) return;
  idleWarmupStarted = true;

  await waitIdle(1500);
  if (navigationInFlight) return;

  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (anchor: Element | null) => {
    const href = getEligibleUrl(anchor);
    if (!href || seen.has(href)) return;
    seen.add(href);
    candidates.push(href);
  };

  // On the homepage, warm the latest 3 posts plus About and Notes sequentially.
  const postLinks = document.querySelectorAll("[data-post-list] a.dir-item-title");
  for (let i = 0; i < Math.min(3, postLinks.length); i++) {
    addCandidate(postLinks[i]);
  }
  addCandidate(document.querySelector('a[href="/notes.html"]'));
  addCandidate(document.querySelector('a[href="/about.html"]'));

  for (const href of candidates) {
    if (navigationInFlight || isSlowConnection()) break;
    await prefetchUrl(href);
    await waitIdle(800);
  }

  if (!navigationInFlight && !isSlowConnection()) {
    prefetchStylesheet(getReadingFontHref());
  }
}

function handlePageLoad(): void {
  navigationInFlight = false;
  finishProgress();
  if (document.querySelector(READING_SELECTOR)) {
    ensureReadingFonts();
  }
  if (document.querySelector("[data-post-list]")) {
    if (document.readyState === "complete") {
      void runIdleWarmup();
    } else {
      window.addEventListener("load", () => void runIdleWarmup(), { once: true });
    }
  }
}

function installNavigationEnhancements(): void {
  document.addEventListener("astro:before-preparation", (rawEvent) => {
    const event = rawEvent as BeforePreparationEvent;
    navigationInFlight = true;
    startProgress();

    if (event.formData || event.to.origin !== location.origin) return;
    const key = normalizeCacheKey(event.to, location.origin);
    if (!key) return;

    const originalLoader = event.loader;
    event.loader = async () => {
      let cached = navCache.get(key);
      if (!cached) {
        // Wait briefly for in-flight or new fetch; only reuse cache without aborting an existing prefetch.
        cached = navCache.getOrFetch(key, () => fetchHtml(event.to.href, event.signal));
      }
      const page = await cached;
      if (event.signal.aborted) return;
      if (!page) {
        await originalLoader();
        return;
      }

      if (page.redirected) {
        const redirectedUrl = new URL(page.redirected, location.href);
        if (redirectedUrl.origin !== event.to.origin) {
          event.preventDefault();
          return;
        }
        const hash = event.to.hash;
        event.to = redirectedUrl;
        event.to.hash = hash;
      }

      domParser ||= new DOMParser();
      const parsed = domParser.parseFromString(page.html, page.mediaType);
      parsed.querySelectorAll("noscript").forEach((node) => node.remove());
      if (!parsed.querySelector('[name="astro-view-transitions-enabled"]')) {
        event.preventDefault();
        return;
      }

      event.newDocument = parsed;
      const waits = preloadDocumentStylesheets(parsed);
      if (waits.length && !event.signal.aborted) {
        await Promise.all(waits);
      }
    };
  });

  document.addEventListener("astro:before-swap", (rawEvent) => {
    const event = rawEvent as BeforeSwapEvent;
    preserveLoadedFontStyles(event.newDocument);
  });

  document.addEventListener("astro:after-swap", () => {
    navigationInFlight = false;
    finishProgress();
  });

  document.addEventListener("astro:page-load", handlePageLoad);

  // Desktop hover (40ms debounce).
  document.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const anchor = (event.target as Element | null)?.closest("a");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const href = getEligibleUrl(anchor);
    if (!href) return;
    if (hoverTarget === anchor) return;
    window.clearTimeout(hoverTimer);
    hoverTarget = anchor;
    hoverTimer = window.setTimeout(() => {
      hoverTarget = undefined;
      void prefetchUrl(href);
    }, HOVER_DELAY_MS);
  }, { passive: true });

  document.addEventListener("pointerout", (event) => {
    if (!hoverTarget) return;
    const anchor = (event.target as Element | null)?.closest("a");
    if (anchor === hoverTarget && (!event.relatedTarget || !anchor.contains(event.relatedTarget as Node))) {
      window.clearTimeout(hoverTimer);
      hoverTimer = undefined;
      hoverTarget = undefined;
    }
  }, { passive: true });

  // Keyboard focus.
  document.addEventListener("focusin", (event) => {
    const href = getEligibleUrl((event.target as Element | null)?.closest("a") || null);
    if (href) void prefetchUrl(href);
  }, { passive: true });

  // Immediate press / mobile tap-down (100-150ms head start before click).
  document.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" && event.button !== 0) return;
    const href = getEligibleUrl((event.target as Element | null)?.closest("a") || null);
    if (href) void prefetchUrl(href);
  }, { passive: true });

  handlePageLoad();
}

if (typeof document !== "undefined") {
  installNavigationEnhancements();
}
