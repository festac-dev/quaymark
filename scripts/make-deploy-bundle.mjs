// Build the exact folder that gets deployed to Vercel: a public
// allowlist only. This exists because deploying the repo root would
// upload .local-secrets.json (testnet seed keys), tests, screenshots
// and the video build. The bundle is verified after copying: any
// unexpected file, or any file whose name looks like a secret, fails.
//
// Usage: node scripts/make-deploy-bundle.mjs [outDir]
// Then deploy that folder only (see DEPLOY.md).
import { cp, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2] || join(root, "dist-deploy");

export const PUBLIC_FILES = [
  "index.html",
  "styles.css",
  "app.js",
  "preview.js",
  "verify.mjs",
  "qr.mjs",
  "qr-vendor.mjs",
  "demo.json",
  "vercel.json",
  "logo.svg",
  "logo.png",
  "favicon.png",
  "login.html",
  "login.css",
  "auth.js",
  "api/auth/_lib.js",
  "api/auth/github.js",
  "api/auth/google.js",
  "api/auth/me.js",
  "api/auth/logout.js",
  "api/auth/callback/github.js",
  "api/auth/callback/google.js",
];

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const file of PUBLIC_FILES) {
  await mkdir(dirname(join(out, file)), { recursive: true });
  await cp(join(root, file), join(out, file));
}

const shipped = (await readdir(out, { recursive: true }))
  .filter((f) => PUBLIC_FILES.includes(f.split("\\").join("/")))
  .sort();
const expected = [...PUBLIC_FILES].sort();
if (JSON.stringify(shipped) !== JSON.stringify(expected)) {
  throw new Error(`bundle mismatch: shipped ${shipped} expected ${expected}`);
}
for (const file of shipped) {
  if (/secret|private|\.env|key/i.test(file)) {
    throw new Error(`refusing to ship suspicious file: ${file}`);
  }
  const body = await readFile(join(out, file));
  if (/S[A-Z2-7]{55}/.test(body.toString("utf8"))) {
    throw new Error(`refusing to ship ${file}: contains a Stellar secret-key-shaped string`);
  }
  const { size } = await stat(join(out, file));
  const sha = createHash("sha256").update(body).digest("hex").slice(0, 16);
  console.log(`${file.padEnd(16)} ${String(size).padStart(7)} bytes  sha256:${sha}`);
}
console.log(`\nBundle ready in ${out} (${shipped.length} files, allowlist verified).`);
console.log("Deploy THIS folder only — see DEPLOY.md. Nothing has been deployed by this script.");
