import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const distDir = path.resolve(process.argv[2] || "dist-ota");
const outFile = path.resolve(process.argv[3] || "ota-manifest.json");
const appJson = JSON.parse(fs.readFileSync(path.resolve("app.json"), "utf-8"));
const metadata = JSON.parse(fs.readFileSync(path.join(distDir, "metadata.json"), "utf-8"));

const androidMeta = metadata?.fileMetadata?.android;
if (!androidMeta?.bundle) {
  throw new Error("Missing fileMetadata.android.bundle in expo export metadata.json");
}

function fileInfo(relPath) {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const fullPath = path.join(distDir, normalized);
  const bytes = fs.readFileSync(fullPath);
  const sha256Url = crypto.createHash("sha256").update(bytes).digest("base64url");
  const md5Hex = crypto.createHash("md5").update(bytes).digest("hex");
  return { normalized, sha256Url, md5Hex };
}

function mimeForExt(ext) {
  switch ((ext || "").toLowerCase()) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "svg":
      return "image/svg+xml";
    case "ttf":
      return "font/ttf";
    case "otf":
      return "font/otf";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

function toDeterministicUuid(hexStr) {
  const h = hexStr.padEnd(32, "0").slice(0, 32).split("");
  h[12] = "4";
  h[16] = ["8", "9", "a", "b"][parseInt(h[16], 16) % 4];
  return `${h.slice(0, 8).join("")}-${h.slice(8, 12).join("")}-${h.slice(12, 16).join("")}-${h.slice(16, 20).join("")}-${h.slice(20, 32).join("")}`;
}

const bundleInfo = fileInfo(androidMeta.bundle);
const bundleIdSeed = crypto.createHash("sha256").update(bundleInfo.sha256Url + (process.env.GITHUB_SHA || "")).digest("hex");
const commitMsg = (process.env.OTA_RELEASE_NOTES || "").trim();

const assets = (androidMeta.assets || []).map((item) => {
  const info = fileInfo(item.path);
  const cleanExt = String(item.ext || "").replace(/^\./, "");
  return {
    hash: info.sha256Url,
    key: path.basename(info.normalized) || info.md5Hex,
    contentType: mimeForExt(cleanExt),
    fileExtension: cleanExt ? `.${cleanExt}` : undefined,
    relativePath: info.normalized,
  };
});

const manifest = {
  id: toDeterministicUuid(bundleIdSeed),
  createdAt: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z"),
  platform: "android",
  runtimeVersion: String(appJson.expo?.runtimeVersion || appJson.expo?.version || "1.0.1"),
  bundleUrl: "https://github.com/Prem6232/ResQAi/releases/download/ota-latest/ota-bundle-android.zip",
  launchAsset: {
    hash: bundleInfo.sha256Url,
    key: bundleInfo.md5Hex,
    contentType: "application/javascript",
    fileExtension: ".bundle",
    relativePath: bundleInfo.normalized,
  },
  assets,
  metadata: {},
  extra: {
    versionName: String(appJson.expo?.version || "1.0.1"),
    commitSha: (process.env.GITHUB_SHA || "local").slice(0, 7),
    releaseNotes:
      commitMsg ||
      "New ResQAi improvements & bug fixes are ready. Only changed files download without reinstalling the full app.",
  },
};

fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));
console.log(`Generated ${outFile} (update id=${manifest.id}, assets=${assets.length})`);
