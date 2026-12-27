/**
 * Starts the village for people who installed it with the Windows setup wizard:
 * finds a free port, runs the server in this window and opens the browser.
 *
 *   launcher.mjs [--demo]            start, or just open the browser if it is already running
 *   launcher.mjs --save-keys <file>  used by the wizard: one key per line, empty lines keep what is there
 *   launcher.mjs --edit-keys         open the settings in Notepad
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const HOME = process.env.AI_VILLAGE_HOME || join(process.env.LOCALAPPDATA || join(homedir(), ".local", "share"), "AI Village Island");
const SETTINGS = join(HOME, ".env");
const KEYS = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GEMINI_API_KEY"];
const TEMPLATE = `# Settings for AI Village Island. Save this file and start the village again after a change.

# Keys for the AI companies you want to use. Leave the others empty.
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=

# Address of your own AI server, ending in /v1. Ollama on this computer is found without it.
PRIVATE_AI_URL=
`;

function settings() {
  mkdirSync(HOME, { recursive: true });
  if (!existsSync(SETTINGS)) writeFileSync(SETTINGS, TEMPLATE.replaceAll("\n", "\r\n"), { mode: 0o600 });
  return readFileSync(SETTINGS, "utf8");
}
function saveKeys(file) {
  const given = readFileSync(file, "utf8").split(/\r?\n/).map((k) => k.replace(/[\s"'`]/g, ""));
  rmSync(file, { force: true });
  let text = settings();
  KEYS.forEach((name, i) => {
    if (!given[i]) return;
    const line = `${name}=${/^[\w.-]+$/.test(given[i]) ? given[i] : `"${given[i]}"`}`;
    const old = new RegExp(`^${name}=.*$`, "m");
    text = old.test(text) ? text.replace(old, () => line) : `${text.trimEnd()}\r\n${line}\r\n`;
  });
  writeFileSync(SETTINGS, text, { mode: 0o600 });
}

const start = (command, args, options) => spawn(command, args, { detached: true, stdio: "ignore", ...options }).on("error", () => {}).unref();
function openBrowser(url) {
  if (process.platform === "win32") start("cmd.exe", ["/d", "/c", "start", '""', `"${url}"`], { windowsVerbatimArguments: true, windowsHide: true });
  else start(process.platform === "darwin" ? "open" : "xdg-open", [url]);
}
const free = (port, host) => new Promise((done) => { const s = createServer().once("error", () => done(false)).once("listening", () => s.close(() => done(true))).listen(port, host); });
/** Whether the program on this port is this person's own village, so its key can be trusted to it. */
async function isOurs(port, demo) {
  try {
    const note = JSON.parse(readFileSync(runningFile(demo), "utf8"));
    if (note.port !== port) return false;
    process.kill(note.pid, 0);
    return (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3000) })).ok;
  } catch { return false; }
}
const runningFile = (demo) => join(HOME, demo ? "running-demo.json" : "running.json");
const readKey = () => process.env.KEEPER_KEY?.trim() || readFileSync(join(process.env.DATA_DIR, "keeper.key"), "utf8").trim();

async function run(demo) {
  process.title = `AI Village Island${demo ? " (demo)" : ""}`;
  settings();
  process.loadEnvFile(SETTINGS);
  process.env.DATA_DIR ||= join(HOME, "data");
  // Someone who wants their own rules or prices puts a copy of village.config.json next to their settings.
  const own = join(HOME, "village.config.json");
  if (existsSync(own)) process.env.VILLAGE_CONFIG ||= own;
  const host = process.env.HOST || "127.0.0.1", first = Number(process.env.PORT || 4600) + (demo ? 50 : 0);
  let port = first;
  while (!(await free(port, host))) {
    if (await isOurs(port, demo)) {
      console.log("The village is already running. Opening it in your browser.");
      return openBrowser(`http://localhost:${port}/#key=${encodeURIComponent(readKey())}`);
    }
    if (++port > first + 20) throw new Error(`Ports ${first} to ${first + 20} are all in use by other programs.`);
  }
  process.env.PORT = String(port);
  const { main } = await import(pathToFileURL(join(import.meta.dirname, "app", "src", "server.ts")).href);
  const server = main(demo);
  await new Promise((done, fail) => { server.once("listening", done); server.once("error", fail); if (server.listening) done(); });
  writeFileSync(runningFile(demo), JSON.stringify({ pid: process.pid, port }));
  process.on("exit", () => rmSync(runningFile(demo), { force: true }));
  console.log("\nKeep this window open while the village lives. Close it to stop; everything is saved.");
  if (!process.argv.includes("--no-browser")) openBrowser(`http://localhost:${port}/#key=${encodeURIComponent(readKey())}`);
}

const [, , what, file] = process.argv;
try {
  if (what === "--save-keys") saveKeys(file);
  else if (what === "--edit-keys") { settings(); start("notepad.exe", [SETTINGS]); }
  else await run(process.argv.includes("--demo"));
} catch (e) {
  console.error(`\nThe village could not start.\n${e.message}`);
  if (what === "--save-keys" || !process.stdin.isTTY) process.exit(1);
  console.error("\nPress Enter to close this window.");
  process.stdin.once("data", () => process.exit(1));
}
