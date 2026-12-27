/**
 * Builds the Windows setup wizard: npm run installer
 * Works on Linux, macOS and Windows. Needs NSIS (makensis), and unzip outside Windows.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// The Node.js that goes into the installer. To update, change both; hashes are in https://nodejs.org/dist/<version>/SHASUMS256.txt
const NODE = { version: "v22.24.0", sha256: "4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366" };

const ROOT = resolve(import.meta.dirname, ".."), HERE = import.meta.dirname, DIST = join(ROOT, "dist");
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "village-setup-")), stage = join(work, "stage"), app = join(stage, "app");
const windows = process.platform === "win32";
const run = (command, args, cwd = ROOT) => execFileSync(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"], shell: windows && command === "npm" });

try {
  mkdirSync(app, { recursive: true });
  mkdirSync(DIST, { recursive: true });

  const name = `node-${NODE.version}-win-x64`, zip = join(DIST, `${name}.zip`);
  if (!existsSync(zip)) {
    console.log(`Downloading Node.js ${NODE.version} for Windows`);
    const res = await fetch(`https://nodejs.org/dist/${NODE.version}/${name}.zip`);
    if (!res.ok) throw new Error(`nodejs.org answered ${res.status}`);
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  }
  if (createHash("sha256").update(readFileSync(zip)).digest("hex") !== NODE.sha256) {
    rmSync(zip);
    throw new Error("The Node.js download does not match its known checksum, so it was thrown away.");
  }
  const wanted = [`${name}/node.exe`, `${name}/LICENSE`];
  if (windows) run("tar", ["-xf", zip, "-C", work, ...wanted]);
  else run("unzip", ["-q", zip, ...wanted, "-d", work]);
  renameSync(join(work, name, "node.exe"), join(stage, "node.exe"));
  renameSync(join(work, name, "LICENSE"), join(stage, "node-license.txt"));

  for (const f of ["src", "public", "package.json", "package-lock.json", "island.json", "village.config.json"]) cpSync(join(ROOT, f), join(app, f), { recursive: true });
  for (const f of ["launcher.mjs", "icon.ico"]) cpSync(join(HERE, f), join(stage, f));
  run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], app);
  slim(join(app, "node_modules"));

  const out = join(DIST, `AI-Village-Island-Setup-${version}.exe`);
  run("makensis", ["-V2", `-DVERSION=${version}`, `-DSTAGE=${stage}`, `-DOUT=${out}`, join(HERE, "setup.nsi")], HERE);
  console.log(`${out} (${Math.round(statSync(out).size / 1e6)} MB)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

/** Leaves out what only developers need. Licences stay. */
function slim(modules) {
  const three = join(modules, "three"), needed = ["build/three.module.js", "build/three.core.js", "examples/jsm/controls/OrbitControls.js", "package.json", "LICENSE"];
  const kept = join(modules, ".three");
  for (const f of needed) { mkdirSync(dirname(join(kept, f)), { recursive: true }); cpSync(join(three, f), join(kept, f)); }
  rmSync(three, { recursive: true });
  renameSync(kept, three);
  rmSync(join(modules, "@anthropic-ai", "sdk", "src"), { recursive: true, force: true });
  for (const f of readdirSync(modules, { recursive: true })) if (/\.(map|d\.[cm]?ts)$/.test(f)) rmSync(join(modules, f), { force: true });
}
