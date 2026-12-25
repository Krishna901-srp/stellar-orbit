// Warden desktop app: the Electron main process.
//
// No server and no open port. The window loads warden://app/, a scheme that only
// this app's own window can reach, and every /api request is answered by calling
// the dashboard code directly (app/src/web/server.ts createDashboard). Keys live in
// this user's app folder, encrypted with the operating system's key store
// (Keychain on macOS, DPAPI on Windows, the Secret Service on Linux). The only
// network traffic is Warden's own: Stellar testnet, Circle's testnet service, the
// destination test chains, and the AI provider and mailbox the user connects.
import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, dialog, Menu, protocol, safeStorage, session, shell, type MenuItemConstructorOptions } from "electron";
import { flushSecretFiles, loadConfig, readSecretFile, storeName, unlockSecretFiles, useStore, writeSecretFile, type SecretCodec } from "../app/src/config.ts";
import { InboxRunner } from "../app/src/mail/runner.ts";
import { demoPossible, runDemo } from "../app/src/ops/demo.ts";
import { readState } from "../app/src/ops/state.ts";
import { friendlyError } from "../app/src/stellar/errors.ts";
import { createFirstRun, isReady, vaultGone, type FirstRun } from "../app/src/web/firstrun.ts";
import { createDashboard, errorReply, HttpError, parseBody, reply, staticFile, type Dashboard, type InboxControl, type Reply } from "../app/src/web/server.ts";

const SCHEME = "warden";
const ORIGIN = `${SCHEME}://app`;

// For automated tests only: a separate app folder, and a debugging port on this computer.
if (process.env.WARDEN_HOME) app.setPath("userData", path.resolve(process.env.WARDEN_HOME));
if (process.env.WARDEN_DEBUG_PORT && /^\d{4,5}$/.test(process.env.WARDEN_DEBUG_PORT)) app.commandLine.appendSwitch("remote-debugging-port", process.env.WARDEN_DEBUG_PORT);

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

const home = () => app.getPath("userData");
const dataDir = () => path.join(home(), "data");
const envFile = () => path.join(home(), "warden.env");

// ---- a small log file for "what happened?", never with secrets in it
function log(line: string): void {
  const file = path.join(home(), "warden.log");
  try {
    fs.mkdirSync(home(), { recursive: true, mode: 0o700 });
    if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.1`);
    fs.appendFileSync(file, `${new Date().toISOString()}  ${line}\n`, { mode: 0o600 });
  } catch {
    // logging must never stop the app
  }
  if (!app.isPackaged) console.log(line);
}

// ---- the key store
async function keyStore(): Promise<SecretCodec | null> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
  let name = process.platform === "darwin" ? "macOS Keychain" : process.platform === "win32" ? "Windows data protection (DPAPI)" : "your desktop's key store";
  if (process.platform === "linux") {
    const backend = safeStorage.getSelectedStorageBackend();
    if (backend === "basic_text" || backend === "unknown") return null; // no real key store: say so instead of pretending
    name = backend.startsWith("gnome") ? "GNOME Keyring" : backend.startsWith("kwallet") ? "KDE Wallet" : name;
  }
  return {
    name,
    encrypt: (s) => safeStorage.encryptStringAsync(s),
    decrypt: async (b) => (await safeStorage.decryptStringAsync(b)).result,
  };
}

/** Files written by an older version, or before a key store existed: seal them now. */
function sealOldFiles(codec: SecretCodec | null): void {
  if (!codec) return;
  for (const f of [envFile(), path.join(dataDir(), "ai.json")]) {
    if (!fs.existsSync(f)) continue;
    if (fs.readFileSync(f).subarray(0, 15).toString() === "WARDEN-SEALED-1") continue;
    writeSecretFile(f, readSecretFile(f));
    log(`Sealed ${path.basename(f)} with ${codec.name}.`);
  }
}

// ---- the parts of Warden this process runs
let win: BrowserWindow | null = null;
let dashboard: Dashboard | null = null;
let firstRun: FirstRun | null = null;
const runner = new InboxRunner((s) => log(`inbox: ${s}`));
const inbox: InboxControl = {
  status: () => runner.status(),
  restart: async () => {
    await runner.stop();
    try {
      return runner.start();
    } catch (e) {
      return friendlyError(e);
    }
  },
  stop: () => runner.stop(),
};

interface DemoJob {
  state: "idle" | "running" | "done" | "failed";
  lines: string[];
  ok: number | null;
  total: number | null;
  error: string | null;
}
const demo: DemoJob = { state: "idle", lines: [], ok: null, total: null, error: null };

function vaultId(): string | null {
  try {
    const cfg = loadConfig("setup");
    return readState(cfg.dataDir, cfg.networkPassphrase).vault?.id ?? null;
  } catch {
    return null;
  }
}

async function openDashboard(): Promise<void> {
  dashboard?.close();
  dashboard = await createDashboard({ inbox, quiet: true });
  let why: string | null = null;
  try {
    why = runner.status().running ? null : runner.start();
  } catch (e) {
    why = friendlyError(e);
  }
  log(`Dashboard ready for vault ${vaultId()}${why ? ` (${why})` : ""}.`);
}

function startDemo(): void {
  if (demo.state === "running") throw new HttpError(409, "The sample invoices are already playing.");
  const cfg = loadConfig("setup");
  if (!demoPossible(cfg.dataDir, cfg.networkPassphrase)) throw new HttpError(409, "This vault was set up with your own rules, so the sample story (which needs the sample supplier Acme) can't run on it.");
  Object.assign(demo, { state: "running", lines: [], ok: null, total: null, error: null });
  const before = vaultId();
  const push = (s: string) => {
    demo.lines.push(s);
    if (demo.lines.length > 400) demo.lines.shift();
  };
  void runDemo({ log: push, setup: { step: (_id, title) => push(`[setup] ${title}`), info: (t) => push(`    ${t}`) } }).then(
    async (r) => {
      Object.assign(demo, { state: "done", ok: r.ok, total: r.total });
      if (vaultId() !== before) await openDashboard(); // the demo moved to a fresh vault
      log(`Demo ${r.runId}: ${r.ok}/${r.total} as expected.`);
    },
    (e: unknown) => {
      Object.assign(demo, { state: "failed", error: friendlyError(e) });
      log(`Demo stopped: ${friendlyError(e)}`);
    },
  );
}

/** Routes only the desktop app has. */
async function desktopRoute(method: string, url: URL): Promise<Reply | null> {
  const route = `${method} ${url.pathname}`;
  if (route === "GET /api/desktop") {
    let mode: string | null = null;
    try {
      const cfg = loadConfig("setup");
      mode = readState(cfg.dataDir, cfg.networkPassphrase).mode ?? "demo";
    } catch {
      mode = null;
    }
    return reply(200, { version: app.getVersion(), folder: home(), store: storeName(), mode, demo: { ...demo, lines: demo.lines.slice(-200) } });
  }
  if (route === "POST /api/desktop/demo") {
    startDemo();
    return reply(200, { ok: true });
  }
  if (route === "POST /api/desktop/open-folder") {
    const err = await shell.openPath(home());
    if (err) throw new HttpError(500, err);
    return reply(200, { ok: true });
  }
  return null;
}

// ---- warden://app/…: the app's own pages and its API, with no network in between
function toResponse(r: Reply): Response {
  return new Response(r.body.length ? r.body : null, { status: r.status, headers: r.headers });
}

async function serve(req: Request): Promise<Response> {
  try {
    const url = new URL(req.url);
    if (url.host !== "app") throw new HttpError(404, "Not found");
    if (!url.pathname.startsWith("/api/")) {
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "Method not allowed");
      const page = url.pathname === "/" ? (dashboard ? "/index.html" : "/setup.html") : url.pathname;
      return toResponse(staticFile(page));
    }
    let body: Record<string, unknown> = {};
    if (req.method === "POST") {
      if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new HttpError(415, "POST bodies must be JSON");
      body = parseBody(Buffer.from(await req.arrayBuffer()));
    } else if (req.method !== "GET") throw new HttpError(405, "Method not allowed");
    if (url.pathname === "/api/setup" || url.pathname.startsWith("/api/setup/")) return toResponse(await (firstRun as FirstRun).handle(req.method, url, body));
    const own = await desktopRoute(req.method, url);
    if (own) return toResponse(own);
    if (!dashboard) throw new HttpError(409, "Finish setting up Warden first.", { error: "Finish setting up Warden first.", setup: true });
    return toResponse(await dashboard.handle(req.method, url, body));
  } catch (e) {
    return toResponse(errorReply(e, true));
  }
}

// ---- the window: no Node, no navigation away, links open in the browser
const outside = (url: string) => {
  if (/^https:\/\//i.test(url)) void shell.openExternal(url);
};

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 560,
    title: "Warden",
    backgroundColor: "#0D1117",
    show: false,
    icon: path.join(app.getAppPath(), "desktop/build/icon.png"),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, devTools: !app.isPackaged || Boolean(process.env.WARDEN_DEBUG_PORT) },
  });
  win.once("ready-to-show", () => win?.show());
  const wc = win.webContents;
  wc.on("will-navigate", (e, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) {
      e.preventDefault();
      outside(url);
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    outside(url);
    return { action: "deny" };
  });
  win.on("closed", () => (win = null));
  void win.loadURL(`${ORIGIN}/`);
}

function menu(): Menu {
  const mac = process.platform === "darwin";
  const template: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: "appMenu" as const }] : []),
    { label: "File", submenu: [{ label: "Open Warden's folder", click: () => void shell.openPath(home()) }, { type: "separator" }, mac ? { role: "close" } : { role: "quit" }] },
    // Without these, paste (of an API key, say) does not work on macOS.
    { role: "editMenu" },
    { label: "View", submenu: [{ role: "reload" }, { type: "separator" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" }, { role: "togglefullscreen" }] },
    { role: "windowMenu" },
    { role: "help", submenu: [{ label: "What is Stellar testnet?", click: () => void shell.openExternal("https://developers.stellar.org/docs/learn/fundamentals/networks") }] },
  ];
  return Menu.buildFromTemplate(template);
}

app.on("second-instance", () => {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (e) => e.preventDefault());
});

app.whenReady().then(async () => {
  const codec = await keyStore();
  useStore({ envFile: envFile(), codec, fixed: { DATA_DIR: dataDir() } });
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
  await unlockSecretFiles([envFile(), path.join(dataDir(), "ai.json")]);
  sealOldFiles(codec);
  await flushSecretFiles();
  log(`Started Warden ${app.getVersion()}; keys kept in: ${storeName()}.`);

  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  protocol.handle(SCHEME, serve);
  Menu.setApplicationMenu(menu());

  let reset = false;
  if (isReady()) {
    reset = await vaultGone().catch(() => false); // offline: open anyway, the dashboard says "reconnecting"
    if (reset) log("The saved vault is gone from testnet (a testnet reset). Setup will make a new one.");
    else await openDashboard().catch((e: unknown) => log(`Dashboard could not start: ${friendlyError(e)}`));
  }
  firstRun = createFirstRun({ onReady: openDashboard, reset });
  createWindow();
  app.on("activate", () => {
    if (!win) createWindow();
  });
}).catch((e: unknown) => {
  dialog.showErrorBox("Warden could not start", friendlyError(e));
  app.quit();
});

let quitting = false;
app.on("before-quit", (e) => {
  if (quitting) return;
  e.preventDefault();
  quitting = true;
  void runner
    .stop()
    .then(flushSecretFiles)
    .finally(() => {
      dashboard?.close();
      app.quit();
    });
});

app.on("window-all-closed", () => app.quit());
