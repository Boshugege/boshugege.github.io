import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import { unified } from "@astrojs/markdown-remark";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";

// 正文字体: rename the self-hosted fallback fonts and make each face try the
// system font first, so devices that already have Times New Roman / 宋体-简
// (macOS, iOS, and Windows for Latin) download nothing. For Chinese, an
// installed Noto Serif CJK / Source Han Serif (思源宋体) — the same design as
// the self-hosted Noto Serif SC — also counts, which covers many Linux and
// some Android and Windows readers. Without local(),
// Chrome fetches fallback web fonts even when an earlier system font is used.
const READING_FONT_SPECS = [
  {
    specifier: "@fontsource/tinos/latin-400.css",
    family: "PNC Times",
    local: {
      "400 normal": ["Times New Roman", "TimesNewRomanPSMT"],
    },
  },
  {
    specifier: "@fontsource/tinos/latin-400-italic.css",
    family: "PNC Times",
    local: {
      "400 italic": ["Times New Roman Italic", "TimesNewRomanPS-ItalicMT"],
    },
  },
  {
    specifier: "@fontsource/tinos/latin-700.css",
    family: "PNC Times",
    local: {
      "700 normal": ["Times New Roman Bold", "TimesNewRomanPS-BoldMT"],
    },
  },
  {
    specifier: "@fontsource/noto-serif-sc/400.css",
    family: "PNC Song",
    local: {
      "400 normal": [
        "Songti SC Regular", "STSongti-SC-Regular",
        "Noto Serif CJK SC", "Noto Serif CJK SC Regular", "NotoSerifCJKsc-Regular",
        "Source Han Serif SC", "Source Han Serif SC Regular", "SourceHanSerifSC-Regular", "思源宋体",
        "Noto Serif SC", "Noto Serif SC Regular", "NotoSerifSC-Regular",
      ],
    },
  },
  {
    specifier: "@fontsource/noto-serif-sc/700.css",
    family: "PNC Song",
    local: {
      "700 normal": [
        "Songti SC Bold", "STSongti-SC-Bold",
        "Noto Serif CJK SC Bold", "NotoSerifCJKsc-Bold",
        "Source Han Serif SC Bold", "SourceHanSerifSC-Bold", "思源宋体 Bold",
        "Noto Serif SC Bold", "NotoSerifSC-Bold",
      ],
    },
  },
];

const STYLES_DIR = fileURLToPath(new URL("./src/styles", import.meta.url));
const require = createRequire(import.meta.url);

function buildReadingFontCss() {
  return READING_FONT_SPECS.map(({ specifier, family, local: localMap }) => {
    const resolved = require.resolve(specifier);
    const filesDir = path.join(path.dirname(resolved), "files");
    const relFilesDir = path.relative(STYLES_DIR, filesDir).split(path.sep).join("/");
    const raw = fs.readFileSync(resolved, "utf8");
    return raw.replace(/@font-face \{[^}]*\}/g, (face) => {
      const weight = /font-weight: (\d+)/.exec(face)?.[1];
      const style = /font-style: (\w+)/.exec(face)?.[1];
      const local = (localMap[`${weight} ${style}`] || []).map((name) => `local("${name}"), `).join("");
      return face
        .replace(/font-family: '[^']+'/, `font-family: '${family}'`)
        // Every browser that runs this site reads woff2; dropping the woff
        // fallback keeps ~200 unused files (8 MB) out of dist/_astro.
        .replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, "")
        .replace(/url\(\.\/files\//g, `url(${relFilesDir}/`)
        .replace("src: ", `src: ${local}`);
    });
  }).join("\n");
}

function readingFont() {
  return {
    name: "pnc-reading-font",
    enforce: "pre",
    transform(_code, id) {
      if (/(?:\?|&)url(?:&|$)/.test(id)) return;
      const file = id.split("?")[0];
      if (!file.endsWith("/src/styles/reading-font-faces.css")) return;
      return buildReadingFontCss();
    },
  };
}

// notes.md is read with fs, outside Vite's module graph, so the dev server
// would not notice edits. Reload the page when it changes.
function notesReload() {
  return {
    name: "pnc-notes-reload",
    apply: "serve",
    configureServer(server) {
      // The notes and the link previews shown in them (src/lib/link-cards.ts).
      const files = ["./src/content/notes.md", "./src/data/link-previews.json"].map((file) => fileURLToPath(new URL(file, import.meta.url)));
      server.watcher.add(files);
      server.watcher.on("change", (file) => {
        if (files.includes(file)) server.ws.send({ type: "full-reload" });
      });
    },
  };
}

export default defineConfig({
  site: "https://parityncsvt.top",
  output: "static",
  publicDir: "./src/static",
  prefetch: false,
  integrations: [mdx()],
  vite: {
    plugins: [readingFont(), notesReload()],
    build: {
      // Browsers the CSS must keep working in. Without targets the CSS
      // minifier drops prefixed fallbacks (-webkit-backdrop-filter,
      // -webkit-mask-image) that Safari before 18 still needs.
      cssTarget: ["chrome107", "edge107", "firefox104", "safari15.4", "ios15.4"],
    },
  },
  markdown: {
    processor: unified({
      remarkPlugins: [remarkMath],
      rehypePlugins: [rehypeKatex],
    }),
    syntaxHighlight: "shiki",
    shikiConfig: {
      // Colors are emitted as --shiki-light / --shiki-dark and picked by
      // the site theme in content.css.
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
    },
  },
  build: {
    format: "file",
  },
});
