// Shrinks a GLB's textures so the 3D viewer loads fast. Geometry is copied
// unchanged; each embedded image is downscaled and re-encoded as JPEG with
// macOS `sips` (no extra dependencies).
//
//   node scripts/compress-glb.mjs <in.glb> <out.glb> [maxSize=2048] [--tiny-base]
//
// --tiny-base: shrink base-colour maps to 256px. Use it for models the viewer
// dyes itself (MODELS[..].dyeable), where that map is discarded anyway.
// Images with transparency are kept as PNG (only resized).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const [input, output, maxArg, ...flags] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/compress-glb.mjs <in.glb> <out.glb> [maxSize] [--tiny-base]");
  process.exit(1);
}
const MAX = Number(maxArg) || 2048;
const tinyBase = flags.includes("--tiny-base") || maxArg === "--tiny-base";

const glb = fs.readFileSync(input);
if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error("not a GLB file");
const jsonLen = glb.readUInt32LE(12);
const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString("utf8"));
const binStart = 20 + jsonLen + 8;
const binLen = glb.readUInt32LE(20 + jsonLen);
const bin = glb.subarray(binStart, binStart + binLen);

// Which images are base-colour / normal maps (normals get a higher quality)
const role = new Map();
const mark = (texInfo, r) => {
  if (texInfo == null) return;
  const src = json.textures[texInfo.index].source;
  if (!role.has(src) || r === "normal") role.set(src, r);
};
for (const m of json.materials ?? []) {
  mark(m.pbrMetallicRoughness?.baseColorTexture, "base");
  mark(m.pbrMetallicRoughness?.metallicRoughnessTexture, "data");
  mark(m.occlusionTexture, "data");
  mark(m.normalTexture, "normal");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "glb-"));
const sips = (...args) => execFileSync("sips", args, { encoding: "utf8" });

const newImages = new Map(); // bufferView index -> { bytes, mimeType }
(json.images ?? []).forEach((img, i) => {
  if (img.bufferView == null) return;
  const bv = json.bufferViews[img.bufferView];
  const src = path.join(tmp, `in_${i}`);
  fs.writeFileSync(src, bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
  const hasAlpha = /hasAlpha: yes/.test(sips("-g", "hasAlpha", src));
  const r = role.get(i) ?? "data";
  const size = r === "base" && tinyBase ? 256 : MAX;
  const asPng = hasAlpha;
  const out = path.join(tmp, `out_${i}.${asPng ? "png" : "jpg"}`);
  const args = ["-Z", String(size), "-s", "format", asPng ? "png" : "jpeg"];
  if (!asPng) args.push("-s", "formatOptions", r === "normal" ? "92" : "85");
  sips(...args, src, "--out", out);
  const bytes = fs.readFileSync(out);
  newImages.set(img.bufferView, { bytes, mimeType: asPng ? "image/png" : "image/jpeg" });
  img.mimeType = asPng ? "image/png" : "image/jpeg";
  console.log(`  image ${i} (${r}): ${(bv.byteLength / 1e6).toFixed(1)}MB -> ${(bytes.length / 1e6).toFixed(2)}MB`);
});

// Rebuild the binary chunk, keeping every buffer view 4-byte aligned
const parts = [];
let offset = 0;
json.bufferViews.forEach((bv, i) => {
  const data = newImages.get(i)?.bytes ?? bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength);
  const pad = (4 - (offset % 4)) % 4;
  if (pad) parts.push(Buffer.alloc(pad));
  offset += pad;
  bv.byteOffset = offset;
  bv.byteLength = data.length;
  parts.push(data);
  offset += data.length;
});
const padEnd = (4 - (offset % 4)) % 4;
if (padEnd) parts.push(Buffer.alloc(padEnd));
const newBin = Buffer.concat(parts);
json.buffers[0].byteLength = newBin.length;

let jsonBuf = Buffer.from(JSON.stringify(json), "utf8");
const jpad = (4 - (jsonBuf.length % 4)) % 4;
if (jpad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jpad, 0x20)]);

const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + newBin.length, 8);
const chunk = (len, type) => {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(len, 0);
  b.writeUInt32LE(type, 4);
  return b;
};
fs.writeFileSync(output, Buffer.concat([header, chunk(jsonBuf.length, 0x4e4f534a), jsonBuf, chunk(newBin.length, 0x004e4942), newBin]));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${input}: ${(glb.length / 1e6).toFixed(1)}MB -> ${output}: ${(fs.statSync(output).size / 1e6).toFixed(1)}MB`);
