export interface FetchedPage {
  html: string;
  mediaType: "text/html" | "application/xhtml+xml";
  redirected?: string;
}

export interface NavCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

interface CacheEntry {
  promise: Promise<FetchedPage | null>;
  createdAt: number;
}

const NON_HTML_EXTENSION = /\.(?:xml|json|txt|webmanifest|png|jpe?g|webp|gif|svg|ico|woff2?|css|js|pdf|zip|gz|br)$/i;

/** Returns true for paths that serve HTML pages suitable for client-side caching. */
export function isCacheablePath(pathname: string): boolean {
  if (!pathname) return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  if (pathname === "/404") return false;
  return !NON_HTML_EXTENSION.test(pathname);
}

/** Normalizes a same-origin URL into a cache key (pathname + search, without hash). */
export function normalizeCacheKey(rawUrl: string | URL, origin: string): string | null {
  try {
    const url = rawUrl instanceof URL ? rawUrl : new URL(rawUrl, origin);
    if (url.origin !== origin) return null;
    if (!isCacheablePath(url.pathname)) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}

/** Extracts unique local stylesheet hrefs (/_astro/*.css) from an HTML string. */
export function extractStylesheetHrefs(html: string): string[] {
  const seen = new Set<string>();
  const hrefs: string[] = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    const raw = tag[0];
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(raw);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("stylesheet")) continue;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(raw);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "";
    if (!href.startsWith("/_astro/") || seen.has(href)) continue;
    seen.add(href);
    hrefs.push(href);
  }
  return hrefs;
}

/** Creates an LRU + TTL promise cache that deduplicates in-flight fetches and auto-evicts failures. */
export function createNavCache(options: NavCacheOptions = {}) {
  const maxEntries = options.maxEntries ?? 15;
  const ttlMs = options.ttlMs ?? 5 * 60 * 1000;
  const now = options.now ?? Date.now;
  const entries = new Map<string, CacheEntry>();

  function get(key: string): Promise<FetchedPage | null> | undefined {
    const entry = entries.get(key);
    if (!entry) return undefined;
    if (now() - entry.createdAt > ttlMs) {
      entries.delete(key);
      return undefined;
    }
    // Refresh LRU order on read.
    entries.delete(key);
    entries.set(key, entry);
    return entry.promise;
  }

  function set(key: string, promise: Promise<FetchedPage | null>): void {
    entries.delete(key);
    entries.set(key, { promise, createdAt: now() });
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value;
      if (oldestKey === undefined) break;
      entries.delete(oldestKey);
    }
    void promise.then(
      (result) => {
        if (result === null && entries.get(key)?.promise === promise) {
          entries.delete(key);
        }
      },
      () => {
        if (entries.get(key)?.promise === promise) {
          entries.delete(key);
        }
      },
    );
  }

  function getOrFetch(key: string, fetcher: () => Promise<FetchedPage | null>): Promise<FetchedPage | null> {
    const existing = get(key);
    if (existing) return existing;
    const promise = fetcher();
    set(key, promise);
    return promise;
  }

  return {
    get,
    set,
    getOrFetch,
    delete: (key: string) => entries.delete(key),
    clear: () => entries.clear(),
    size: () => entries.size,
  };
}
