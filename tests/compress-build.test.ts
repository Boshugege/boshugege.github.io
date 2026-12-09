import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { compressAssets } from "../scripts/compress-build.mjs";

test("build compression preserves assets and produces decodable sidecars", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pnc-compression-"));
  try {
    const script = Buffer.from("export const colors = ['red', 'green', 'blue'];\n".repeat(100));
    await fs.mkdir(path.join(directory, "nested"));
    await fs.writeFile(path.join(directory, "scene.js"), script);
    await fs.writeFile(path.join(directory, "nested", "scene.css"), "body { color: red; }\n".repeat(100));
    await fs.writeFile(path.join(directory, "page.html"), "<!doctype html><p>Hello world</p>\n".repeat(100));
    await fs.writeFile(path.join(directory, "data.json"), JSON.stringify({ items: Array(300).fill("abc") }));
    await fs.writeFile(path.join(directory, "feed.xml"), "<rss><item>test</item></rss>\n".repeat(100));
    await fs.writeFile(path.join(directory, "icon.svg"), '<svg viewBox="0 0 10 10"></svg>\n'.repeat(100));
    await fs.writeFile(path.join(directory, "small.js"), "export {};");
    await fs.writeFile(path.join(directory, "image.webp"), script);
    assert.equal(await compressAssets(directory), 6);
    assert.deepEqual(await fs.readFile(path.join(directory, "scene.js")), script);
    for (const file of ["scene.js", "nested/scene.css", "page.html", "data.json", "feed.xml", "icon.svg"]) {
      const raw = await fs.readFile(path.join(directory, file));
      const br = await fs.readFile(path.join(directory, `${file}.br`));
      const gz = await fs.readFile(path.join(directory, `${file}.gz`));
      assert.deepEqual(brotliDecompressSync(br), raw);
      assert.deepEqual(gunzipSync(gz), raw);
      assert.ok(br.length < raw.length);
      assert.ok(gz.length < raw.length);
    }
    await assert.rejects(fs.access(path.join(directory, "small.js.br")));
    await assert.rejects(fs.access(path.join(directory, "image.webp.br")));
    assert.equal(await compressAssets(directory), 6);
    await assert.rejects(fs.access(path.join(directory, "scene.js.br.br")));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
