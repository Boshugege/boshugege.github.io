import assert from "node:assert/strict";
import test from "node:test";
import { createNavCache, extractStylesheetHrefs, isCacheablePath, normalizeCacheKey, type FetchedPage } from "../src/lib/nav-cache.ts";

test("isCacheablePath and normalizeCacheKey exclude non-HTML and external URLs", () => {
  const origin = "https://parityncsvt.top";
  assert.equal(normalizeCacheKey("/posts/2022-wwdc.html#section", origin), "/posts/2022-wwdc.html");
  assert.equal(normalizeCacheKey("/index.html?tag=AI", origin), "/index.html?tag=AI");
  assert.equal(normalizeCacheKey("/", origin), "/");
  assert.equal(normalizeCacheKey("https://example.com/posts/a.html", origin), null);
  assert.equal(normalizeCacheKey("/api/views", origin), null);
  assert.equal(normalizeCacheKey("/404", origin), null);
  assert.equal(normalizeCacheKey("/rss.xml", origin), null);
  assert.equal(normalizeCacheKey("/search.json", origin), null);
  assert.equal(isCacheablePath("/notes.html"), true);
});

test("extractStylesheetHrefs finds unique /_astro/*.css links regardless of attribute order", () => {
  const html = `
    <head>
      <link rel="stylesheet" href="/_astro/content.123.css">
      <link href="/_astro/mdx.456.css" rel="stylesheet">
      <link rel="stylesheet" href="/_astro/content.123.css">
      <link rel="icon" href="/favicon.svg">
      <link rel="stylesheet" href="https://cdn.example/a.css">
    </head>
  `;
  assert.deepEqual(extractStylesheetHrefs(html), [
    "/_astro/content.123.css",
    "/_astro/mdx.456.css",
  ]);
});

test("navCache deduplicates in-flight fetches, enforces LRU and TTL, and evicts failures", async () => {
  let time = 1_000;
  const cache = createNavCache({ maxEntries: 2, ttlMs: 5_000, now: () => time });
  const page = (label: string): FetchedPage => ({ html: label, mediaType: "text/html" });

  // Deduplicates concurrent callers for the same key.
  let calls = 0;
  let resolveFetch!: (value: FetchedPage | null) => void;
  const fetcher = () => {
    calls++;
    return new Promise<FetchedPage | null>((resolve) => {
      resolveFetch = resolve;
    });
  };
  const p1 = cache.getOrFetch("/a.html", fetcher);
  const p2 = cache.getOrFetch("/a.html", fetcher);
  assert.equal(calls, 1);
  assert.equal(p1, p2);
  resolveFetch(page("A"));
  assert.deepEqual(await p1, page("A"));

  // LRU eviction keeps recently read entries.
  await cache.getOrFetch("/b.html", async () => page("B"));
  assert.ok(cache.get("/a.html")); // touch /a.html so /b.html becomes oldest
  await cache.getOrFetch("/c.html", async () => page("C"));
  assert.equal(cache.size(), 2);
  assert.equal(cache.get("/b.html"), undefined);
  assert.ok(cache.get("/a.html"));

  // TTL expiry drops stale entries.
  time += 5_001;
  assert.equal(cache.get("/a.html"), undefined);

  // Null / rejected results are automatically evicted.
  const failed = await cache.getOrFetch("/fail.html", async () => null);
  assert.equal(failed, null);
  assert.equal(cache.get("/fail.html"), undefined);

  const rejected = cache.getOrFetch("/reject.html", async () => {
    throw new Error("network");
  });
  await assert.rejects(rejected);
  assert.equal(cache.get("/reject.html"), undefined);
});
