import fs from "node:fs/promises";
import path from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const root = process.cwd();
const dist = path.join(root, "dist");

async function read(relativePath) {
  return fs.readFile(path.join(dist, relativePath), "utf8");
}

async function assertFile(relativePath) {
  try {
    await fs.access(path.join(dist, relativePath));
  } catch {
    throw new Error(`Missing build output: ${relativePath}`);
  }
}

async function assertMissing(relativePath) {
  try {
    await fs.access(path.join(dist, relativePath));
  } catch {
    return;
  }
  throw new Error(`Unexpected build output: ${relativePath}`);
}

for (const file of [
  "index.html",
  "about.html",
  "notes.html",
  "404.html",
  "index.json",
  "search.json",
  "rss.xml",
  "sitemap.xml",
]) {
  await assertFile(file);
}

async function isDraft(file) {
  const frontmatter = (await fs.readFile(file, "utf8")).match(/^---\n([\s\S]*?)\n---/)?.[1] || "";
  return /^draft:\s*true\s*$/m.test(frontmatter);
}

async function collectPostSources(directory, prefix = "") {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const sources = [];
  for (const entry of entries) {
    const relativePath = path.posix.join(prefix, entry.name);
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) sources.push(...await collectPostSources(fullPath, relativePath));
    else if (/\.mdx?$/.test(entry.name) && !await isDraft(fullPath)) sources.push(relativePath);
  }
  return sources;
}

const postSources = await collectPostSources(path.join(root, "src/content/posts"));
for (const source of postSources) {
  await assertFile(`posts/${source.replace(/\/index\.mdx?$/, ".html").replace(/\.mdx?$/, ".html")}`);
}

const indexHtml = await read("index.html");
const aboutHtml = await read("about.html");
const notesHtml = await read("notes.html");
const notFoundHtml = await read("404.html");
// Checks pick posts by what they contain, not by name, so any post can be
// renamed or deleted without breaking the build. A check whose feature no
// post uses is skipped.
const postHtml = await Promise.all((await fs.readdir(path.join(dist, "posts")))
  .filter((file) => file.endsWith(".html"))
  .map(async (file) => ({ file, html: await read(`posts/${file}`) })));
const findPost = (test) => postHtml.find(({ html }) => test(html));
const anyPost = postHtml[0].html;
const imagePost = findPost((html) => /<div class="post-content"[\s\S]*<img /.test(html));
const coverPost = findPost((html) => /property="og:image" content="[^"]+\/_astro\//.test(html));
const updatedPost = findPost((html) => html.includes('property="article:modified_time"'));
const globalCss = await fs.readFile(path.join(root, "src/styles/global.css"), "utf8");

for (const marker of ["data-impossible-404", "data-404-terminal", "data-404-status", "data-404-canvas", "data-404-fallback", "data-404-pause", "data-404-align"]) {
  if (!notFoundHtml.includes(marker)) throw new Error(`404 page is missing ${marker}`);
}
if (!notFoundHtml.includes('name="robots" content="noindex, follow"') || !notFoundHtml.includes("返回首页")) {
  throw new Error("404 page is missing its indexing policy or home link");
}
if (indexHtml.includes("data-impossible-404")) {
  throw new Error("The 404 scene must not appear on the homepage");
}
const animationScript = notFoundHtml.match(/src="(\/_astro\/404\.[^"]+\.js)"/)?.[1];
if (!animationScript || notFoundHtml.indexOf(animationScript) > notFoundHtml.indexOf("</head>")) {
  throw new Error("The 404 animation script must be discovered in the document head");
}
const animationPath = path.join(dist, animationScript.slice(1));
const animation = await fs.readFile(animationPath);
for (const [suffix, decompress] of [["br", brotliDecompressSync], ["gz", gunzipSync]]) {
  const compressed = await fs.readFile(`${animationPath}.${suffix}`);
  if (compressed.length >= animation.length || !decompress(compressed).equals(animation)) {
    throw new Error(`The 404 animation has an invalid ${suffix} sidecar`);
  }
}
for (const textAsset of ["index.html", "search.json", "rss.xml"]) {
  const raw = await fs.readFile(path.join(dist, textAsset));
  for (const [suffix, decompress] of [["br", brotliDecompressSync], ["gz", gunzipSync]]) {
    const compressed = await fs.readFile(path.join(dist, `${textAsset}.${suffix}`));
    if (compressed.length >= raw.length || !decompress(compressed).equals(raw)) {
      throw new Error(`${textAsset} has an invalid ${suffix} sidecar`);
    }
  }
}
for (const [name, html] of [["index.html", indexHtml], ["about.html", aboutHtml], ["notes.html", notesHtml], ...postHtml.map(({ file, html }) => [`posts/${file}`, html])]) {
  const head = html.slice(0, html.indexOf("</head>"));
  if (/<link\b[^>]+rel="stylesheet"[^>]+reading-font/.test(head)) {
    throw new Error(`${name}: reading-font stylesheet must load asynchronously instead of blocking head`);
  }
}
const readingFontFile = (await fs.readdir(path.join(dist, "_astro"))).find((file) => /^reading-font-faces\.[^.]+\.css$/.test(file));
if (!readingFontFile) {
  throw new Error("Missing built reading-font-faces.*.css asset");
}
const readingFontCss = await read(`_astro/${readingFontFile}`);
for (const expected of ["PNC Times", "PNC Song", "Times New Roman", "Songti SC Regular"]) {
  if (!readingFontCss.includes(expected)) {
    throw new Error(`${readingFontFile} is missing expected font rule: ${expected}`);
  }
}
if (/\.woff\)/.test(readingFontCss)) {
  throw new Error(`${readingFontFile} must not include .woff fallback URLs`);
}
const readingFontRaw = await fs.readFile(path.join(dist, "_astro", readingFontFile));
for (const [suffix, decompress] of [["br", brotliDecompressSync], ["gz", gunzipSync]]) {
  const compressed = await fs.readFile(path.join(dist, "_astro", `${readingFontFile}.${suffix}`));
  if (compressed.length >= readingFontRaw.length || !decompress(compressed).equals(readingFontRaw)) {
    throw new Error(`${readingFontFile} has an invalid ${suffix} sidecar`);
  }
}

if (!indexHtml.includes("data-post-list") || !indexHtml.includes("data-post-search")) {
  throw new Error("Home page is missing its progressively enhanced post directory");
}
const aboutIndex = indexHtml.search(/class="about[\s"]/);
const sidebarToolsIndex = indexHtml.indexOf('class="sidebar-home-tools"');
const contentIndex = indexHtml.indexOf('class="content"');
if (aboutIndex < 0 || sidebarToolsIndex < aboutIndex || contentIndex < sidebarToolsIndex) {
  throw new Error("Home search and tags must appear below About Me in the desktop sidebar");
}
// Phones keep search and tags (a compact toolbar), so the mobile breakpoint
// must not hide them again.
const mobileCss = globalCss.slice(globalCss.indexOf("@media (max-width: 800px)"));
const mobileTools = /\.sidebar-home-tools\s*\{([^}]*)\}/.exec(mobileCss)?.[1];
if (!mobileTools || /display:\s*none/.test(mobileTools)) {
  throw new Error("Home search and tags must stay available on mobile");
}
for (const marker of ["data-filter-status", "data-filter-status-text", "data-filter-clear", "data-tag-strip"]) {
  if (!indexHtml.includes(marker)) throw new Error(`Home page is missing ${marker}`);
}
const yearHeadings = [...indexHtml.matchAll(/<h3 class="dir-year"[^>]*>(\d{4})</g)].map((match) => match[1]);
if (yearHeadings.length === 0 || yearHeadings.join() !== [...yearHeadings].sort().reverse().join()) {
  throw new Error("Home post list must be grouped under descending year headings");
}
if (!/<header class="site-header"[^>]*>[\s\S]*?data-theme-toggle[\s\S]*?<\/header>/.test(indexHtml)) {
  throw new Error("The theme toggle must sit inside the site header");
}
if (!indexHtml.includes("data-post-list-view") || !indexHtml.includes("次阅读")) {
  throw new Error("Home article metadata is missing dynamic view counts");
}
if (!aboutHtml.includes("站点侧写") || !aboutHtml.includes("resume-content")) {
  throw new Error("About page is missing resume or site statistics content");
}
for (const key of ["totalViews", "siteAge", "mostViewed", "commentCount"]) {
  if (!aboutHtml.includes(`data-stat-key="${key}"`)) {
    throw new Error(`About page is missing dynamic statistic: ${key}`);
  }
}
for (const entry of JSON.parse(await read("notes.json")).entries) {
  if (!notesHtml.includes(`id="${entry.url.split("#")[1]}"`)) throw new Error(`Notes page is missing anchor for ${entry.url}`);
  const shareHtml = await read(`notes/${entry.url.split("#")[1]}.html`);
  if (!shareHtml.includes(`http-equiv="refresh"`) || !shareHtml.includes('property="og:description"')) {
    throw new Error(`Share page for ${entry.url} is missing its redirect or preview tags`);
  }
}
// Link previews (src/lib/link-cards.ts): thumbnails are local files, and a
// player is named in the markup, never loaded by it.
for (const [, src] of notesHtml.matchAll(/<img class="link-(?:card-thumb|card-avatar|embed-thumb)" src="([^"]*)"/g)) {
  if (!/^\/assets\/notes\/[^/"]+\.webp$/.test(src)) throw new Error(`notes.html: link preview image is not a local note asset: ${src}`);
  await assertFile(src.slice(1));
}
for (const [, src] of notesHtml.matchAll(/data-embed-src="([^"]*)"/g)) {
  if (!/^https:\/\/(?:www\.youtube-nocookie\.com|player\.bilibili\.com|platform\.twitter\.com)\//.test(src)) {
    throw new Error(`notes.html: unexpected embed player: ${src}`);
  }
}
if (/<iframe\b/.test(notesHtml)) throw new Error("notes.html: players must load on click, not with the page");
if (!notesHtml.includes("notes-timeline")) {
  throw new Error("Notes page is missing the notes timeline");
}
// src/scripts/lightbox.ts only zooms images inside a data-lightbox-root.
if (!notesHtml.includes("data-lightbox-root") || (imagePost && !imagePost.html.includes("data-lightbox-root"))) {
  throw new Error("Notes and post bodies must be marked data-lightbox-root for the image lightbox");
}
for (const { file, html } of postHtml) {
  const hasMath = html.includes('class="katex"');
  const hasKatexCss = /href="\/_astro\/katex-local\.[^"]+\.css"/.test(html);
  if (hasMath !== hasKatexCss) {
    throw new Error(`${file}: KaTeX CSS must load exactly when the post has formulas`);
  }
  if (!html.includes("post-content") || !html.includes("data-post-view") || !html.includes("data-post-view-count") || !html.includes("次阅读")) {
    throw new Error(`${file}: article markup or dynamic view count is missing`);
  }
}
if (imagePost && !/<img[^>]+loading="lazy"[^>]+decoding="async"[^>]+width="\d+"[^>]+height="\d+"/.test(imagePost.html)) {
  throw new Error(`${imagePost.file}: article images are missing lazy loading or intrinsic dimensions`);
}
if (indexHtml.includes("katex.min") || aboutHtml.includes("katex.min")) {
  throw new Error("KaTeX must not load on pages without formulas");
}
if ([indexHtml, aboutHtml, notesHtml, ...postHtml.map(({ html }) => html)].some((html) => html.includes("cdn.jsdelivr.net/npm/katex"))) {
  throw new Error("KaTeX CSS must be bundled locally instead of loaded from a CDN");
}
if (coverPost && (coverPost.html.includes("src/content/posts") || !coverPost.html.includes('property="og:image:alt"') || !/property="og:image" content="https:\/\/parityncsvt\.top\/_astro\/[^"]+\.jpg"/.test(coverPost.html) || !coverPost.html.includes('property="og:image:width"'))) {
  throw new Error(`${coverPost.file}: cover metadata is not using an optimized Astro image`);
}
if (updatedPost && !updatedPost.html.includes('"dateModified"')) {
  throw new Error(`${updatedPost.file}: article metadata is missing modified-time fields`);
}

function getAttributeValues(html, attribute) {
  return [...html.matchAll(new RegExp(`${attribute}="([^"]+)"`, "g"))].map((match) => match[1]);
}

// Every rendered table of contents must have matching inline and rail links
// that point at real headings.
for (const { file, html } of postHtml) {
  const tocSlugs = getAttributeValues(html, "data-toc-link");
  if (tocSlugs.length === 0) continue;
  const uniqueSlugs = [...new Set(tocSlugs)];
  if (tocSlugs.length !== uniqueSlugs.length * 2 || !html.includes("post-toc-inline") || !html.includes("post-toc-rail")) {
    throw new Error(`${file}: table of contents does not render matching inline and rail links`);
  }
  for (const slug of uniqueSlugs) {
    if (!html.includes(`id="${slug}"`)) {
      throw new Error(`${file}: table of contents points to a missing heading: ${slug}`);
    }
  }
}

for (const { file, html } of postHtml) {
  if (!html.includes("data-back-to-top")) throw new Error(`${file}: missing the back-to-top button`);
}

// Writing-year chart runs without gaps from the latest post year down.
const chartYears = [...aboutHtml.matchAll(/class="about-year-row[^"]*"[^>]*>\s*<span[^>]*>(\d{4})</g)].map((match) => Number(match[1]));
if (chartYears.some((year, index) => index > 0 && year !== chartYears[index - 1] - 1)) {
  throw new Error(`About writing-year chart skips years: ${chartYears.join(", ")}`);
}

// Full-text RSS 2.0: every post carries its rendered HTML with absolute URLs
// whose site assets exist.
const rssXml = await read("rss.xml");
const rssItems = [...rssXml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
if (rssItems.length !== postSources.length || !rssXml.includes('xmlns:content="http://purl.org/rss/1.0/modules/content/"')) {
  throw new Error(`rss.xml must list all ${postSources.length} posts with the content namespace`);
}
if (rssXml.includes("<updated>") || rssXml.includes("静态 HTML 技术博客 RSS") || !rssXml.includes("<lastBuildDate>")) {
  throw new Error("rss.xml must use standard RSS 2.0 channel fields and the site description");
}
const decodeXml = (value) => value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
for (const item of rssItems) {
  const title = /<title>([\s\S]*?)<\/title>/.exec(item)?.[1];
  const encoded = /<content:encoded>([\s\S]*?)<\/content:encoded>/.exec(item)?.[1];
  const content = decodeXml(encoded?.startsWith("<![CDATA[") ? encoded.slice(9, -3) : encoded || "");
  if (content.length < 100) throw new Error(`rss.xml: ${title} has no full-text content`);
  if (/\s(?:src|href|poster)="(?!https?:|mailto:|data:)/.test(content) || /<(?:script|style)\b|data-astro-/.test(content)) {
    throw new Error(`rss.xml: ${title} has relative URLs or page-only markup`);
  }
  for (const match of content.matchAll(/https:\/\/parityncsvt\.top\/(_astro\/[^"\s?#]+)/g)) await assertFile(match[1]);
}

// 观测 buttons: every post and every note has one, hidden until the API
// answers, keyed by the same targets the reactions API whitelists.
for (const { file, html } of postHtml) {
  const button = /<button\b[^>]*\bdata-observe\b[^>]*>/.exec(html)?.[0] || "";
  if (!button.includes(`data-observe-target="/posts/${file}"`) || !/\shidden(?=[\s>])/.test(button)) {
    throw new Error(`${file}: missing its hidden observe button for /posts/${file}`);
  }
}
for (const entry of JSON.parse(await read("notes.json")).entries) {
  if (!notesHtml.includes(`data-observe-target="note:${entry.url.split("#")[1]}"`)) {
    throw new Error(`notes.html: missing the observe button for ${entry.url}`);
  }
}

// <Compare mode="slider">: two images, a keyboard-operable handle, and UI
// that stays hidden until the script takes over (no-JS shows the pair).
// Figures nest, so each slider is cut out by counting <figure> tags.
function sliderFigures(html) {
  const figures = [];
  for (const start of html.matchAll(/<figure\b[^>]*\bdata-compare-slider\b[^>]*>/g)) {
    const tags = /<figure\b[^>]*>|<\/figure>/g;
    tags.lastIndex = start.index;
    let depth = 0;
    for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
      depth += tag[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        figures.push(html.slice(start.index, tags.lastIndex));
        break;
      }
    }
  }
  return figures;
}
let sliderCount = 0;
for (const { file, html } of postHtml) {
  const declared = html.match(/<figure\b[^>]*\bdata-compare-slider\b/g)?.length || 0;
  const figures = sliderFigures(html);
  if (figures.length !== declared) throw new Error(`${file}: could not read every compare slider`);
  for (const figure of figures) {
    const images = figure.match(/<img\b/g)?.length || 0;
    if (images !== 2 || !/role="slider"/.test(figure) || !/data-compare-ui\b[^>]*\shidden/.test(figure) || !/aria-valuenow="\d+"/.test(figure)) {
      throw new Error(`${file}: a compare slider is missing its images, handle or hidden UI`);
    }
  }
  sliderCount += figures.length;
}

// Server-side reference code under ops/ never ships with the site.
await assertMissing("ops");

// The CSS minifier keeps prefixed fallbacks for older Safari (cssTarget in
// astro.config.mjs): the lightbox blur and the mobile tag-strip fade.
const builtCss = (await Promise.all((await fs.readdir(path.join(dist, "_astro")))
  .filter((file) => file.endsWith(".css"))
  .map((file) => read(`_astro/${file}`)))).join("\n");
for (const declaration of ["-webkit-backdrop-filter", "-webkit-mask-image"]) {
  if (!builtCss.includes(declaration)) throw new Error(`Built CSS lost its ${declaration} fallback`);
}

// Reading fonts ship as woff2 only.
const astroAssets = await fs.readdir(path.join(dist, "_astro"));
if (astroAssets.some((file) => file.endsWith(".woff")) || !astroAssets.some((file) => file.endsWith(".woff2"))) {
  throw new Error("dist/_astro must contain woff2 fonts and no woff fallbacks");
}

const searchSize = (await fs.stat(path.join(dist, "search.json"))).size;
const indexSize = (await fs.stat(path.join(dist, "index.html"))).size;
if (searchSize > 200_000) throw new Error(`search.json exceeds 200 KB: ${searchSize}`);
if (indexSize > 40_000) throw new Error(`index.html exceeds 40 KB: ${indexSize}`);

console.log(`Verified ${postSources.length} posts and core static outputs.`);

// Identity assets and references must ship together on every branded route.
const manifest = JSON.parse(await read("manifest.webmanifest"));
for (const icon of manifest.icons) await assertFile(icon.src.split("?")[0].replace(/^\//, ""));
for (const file of ["favicon.svg", "apple-touch-icon.png", "assets/img/avatar.png"]) await assertFile(file);
await assertMissing("assets/img/icon.jpg");
for (const html of [indexHtml, aboutHtml, notesHtml, anyPost, notFoundHtml]) {
  for (const backing of ["rear-x", "rear-y", "bottom"]) {
    if (!html.includes(`data-pnc-backing="${backing}"`)) throw new Error(`Missing PNC ${backing} backing`);
  }
  for (const face of ["frame", "top", "left", "right"]) {
    if (!html.includes(`data-pnc-face="${face}"`)) throw new Error(`Missing PNC ${face} face`);
  }
  if (!html.includes('href="/favicon.svg?v=cube"') || !html.includes('href="/apple-touch-icon.png?v=cube"') || html.includes("/assets/img/icon.jpg")) {
    throw new Error("Page has stale or missing identity icon references");
  }
  for (const match of html.matchAll(/(?:src|href)="(\/(?:assets\/img\/[^"?#]+|favicon\.svg|apple-touch-icon\.png))(?:\?[^"]*)?"/g)) {
    await assertFile(match[1].slice(1));
  }
}
console.log(`Verified PNC identity assets; index.html is ${indexSize} / 40,000 bytes.`);
console.log(`Verified ${sliderCount} compare sliders and the observe buttons.`);

if (!aboutHtml.includes("data-pnc-wordmark") || aboutHtml.indexOf("data-pnc-wordmark") > aboutHtml.indexOf('class="resume-content"')) {
  throw new Error("About page is missing its introductory PNC wordmark");
}
