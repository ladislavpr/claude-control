const { app, BrowserWindow, shell, utilityProcess, dialog, ipcMain, session } = require("electron");
const { execFileSync } = require("child_process");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const os = require("os");
// Shared with src/lib/api-guard.ts and electron/server-entry.js.
const { port: PORT, host: HOST, tokenCookie: TOKEN_COOKIE, devTokenFileEnv } = require("./api-constants.json");

// Bind and connect to the IPv4 loopback only: never reachable from the network.
const SERVER_URL = `http://${HOST}:${PORT}`;
// Per-launch secret the API requires. Only this process, the server it starts and
// this app's renderer (through an HttpOnly cookie) ever see it.
const API_TOKEN = crypto.randomBytes(32).toString("hex");
let nextProcess = null;

// Electron apps launched from Finder/dock get a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin).
// Resolve the user's real shell PATH once at startup so every child process inherits it.
const EXTRA_PATHS = [
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".claude", "bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/opt/homebrew/sbin",
];

function getLoginShell() {
  // process.env.SHELL can be stale (launchd caches it from login time).
  // Query dscl for the authoritative value, fall back to $SHELL.
  try {
    const out = execFileSync("dscl", [".", "-read", `/Users/${os.userInfo().username}`, "UserShell"], {
      timeout: 2000,
      encoding: "utf-8",
    });
    const match = out.match(/UserShell:\s*(.+)/);
    if (match) return match[1].trim();
  } catch {
    // dscl unavailable (Linux, etc.)
  }
  return process.env.SHELL || "/bin/zsh";
}

function resolveShellPath() {
  const loginShell = getLoginShell();
  // Try non-interactive login shell first (avoids TTY-dependent plugins),
  // then interactive as fallback for users who set PATH only in .zshrc/.bashrc.
  for (const flags of ["-lc", "-ilc"]) {
    try {
      const stdout = execFileSync(loginShell, [flags, "printenv PATH"], {
        timeout: 3000,
        encoding: "utf-8",
        env: { ...process.env, TERM: "dumb", HOME: os.homedir() },
      });
      const shellPath = stdout.trim();
      if (shellPath && shellPath.includes("/")) return shellPath;
    } catch {
      // Next attempt
    }
  }
  return null;
}

const shellPath = resolveShellPath();
if (shellPath) {
  const parts = shellPath.split(":");
  for (const p of EXTRA_PATHS) {
    if (!parts.includes(p)) parts.push(p);
  }
  process.env.PATH = parts.join(":");
} else {
  // Fallback: merge extras into whatever PATH we have
  const existing = (process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
  for (const p of EXTRA_PATHS) {
    if (!existing.includes(p)) existing.push(p);
  }
  process.env.PATH = existing.join(":");
}
let mainWindow = null;
let isQuitting = false;

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function getNextAppDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "next-app");
  }
  return path.join(__dirname, "..");
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close();
      resolve(true);
    });
    server.listen(port, HOST);
  });
}

function checkServerReady(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://${HOST}:${port}/`, (res) => {
      resolve(res.statusCode === 200);
      res.resume();
    });
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startNextServer() {
  const appDir = getNextAppDir();

  if (app.isPackaged) {
    // Use Electron's bundled Node.js via utilityProcess — no system Node required
    const serverPath = path.join(appDir, "server.js");
    console.log(`Starting standalone server via utilityProcess: ${serverPath}`);

    // server-entry.js receives the token over the parent port before loading the server,
    // so the token never appears in the environment that `ps eww` shows other processes.
    nextProcess = utilityProcess.fork(path.join(__dirname, "server-entry.js"), [serverPath], {
      env: {
        ...process.env,
        PORT: String(PORT),
        HOSTNAME: HOST,
        NODE_ENV: "production",
      },
      stdio: "pipe",
    });
    nextProcess.postMessage({ token: API_TOKEN });

    nextProcess.stdout?.on("data", (data) => {
      try {
        process.stdout.write(`[next] ${data}`);
      } catch {
        /* ignore EPIPE */
      }
    });

    nextProcess.stderr?.on("data", (data) => {
      try {
        process.stderr.write(`[next] ${data}`);
      } catch {
        /* ignore EPIPE */
      }
    });

    nextProcess.on("exit", (code) => {
      nextProcess = null;
      if (!isQuitting) {
        console.error(`Next.js server exited with code ${code}`);
      }
    });
  } else {
    const nextBin = path.join(appDir, "node_modules", ".bin", "next");
    // Development only: `next dev` has no message port, and an env var would show in `ps eww`
    // for the server's whole life. Hand the token over in a private temp file instead; the
    // server reads and deletes it at startup (src/instrumentation.ts) and keeps only the path's
    // env var, which it drops too.
    const tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-control-"));
    const tokenFile = path.join(tokenDir, "token");
    fs.writeFileSync(tokenFile, API_TOKEN, { mode: 0o600, flag: "wx" });
    nextProcess = spawn(nextBin, ["dev", "-p", String(PORT), "-H", HOST], {
      cwd: appDir,
      env: { ...process.env, PORT: String(PORT), [devTokenFileEnv]: tokenFile },
      stdio: ["ignore", "pipe", "pipe"],
    });

    nextProcess.stdout?.on("data", (data) => {
      try {
        process.stdout.write(`[next] ${data}`);
      } catch {
        /* ignore EPIPE */
      }
    });

    nextProcess.stderr?.on("data", (data) => {
      try {
        process.stderr.write(`[next] ${data}`);
      } catch {
        /* ignore EPIPE */
      }
    });

    nextProcess.on("error", (err) => {
      console.error("Failed to start Next.js server:", err.message);
    });

    nextProcess.on("close", (code) => {
      nextProcess = null;
      if (!isQuitting) {
        console.error(`Next.js server exited with code ${code}`);
      }
    });
  }
}

async function waitForServer(maxAttempts = 30) {
  for (let i = 0; i < maxAttempts; i++) {
    // If our server died (e.g. another process took the port first), don't keep waiting,
    // and never take another server's answer as ours.
    if (nextProcess === null) return false;
    const ready = await checkServerReady(PORT);
    if (ready) return nextProcess !== null;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

ipcMain.handle("dialog:pickFolder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
    title: "Select your code directory",
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { cancelled: true };
  }
  return { path: result.filePaths[0] };
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: "#050508",
    // Raising a session's iTerm window (useRaiseSelectedSession) makes that window key inside
    // iTerm, and macOS then treats the next click here as one that only activates the window.
    // Let that click through, or every other click on a session card would be lost.
    acceptFirstMouse: true,
    icon: path.join(__dirname, "..", "public", "icon.png"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
    show: false,
  });

  mainWindow.loadURL(SERVER_URL);

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Only hand web links to the OS; file:, custom app schemes etc. could launch programs.
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.on("ready", async () => {
  // A second launch only focuses the first window (see "second-instance") and quits;
  // it must not start a server or complain that the first instance holds the port.
  if (!gotTheLock) return;

  // Never reuse a server that is already listening: it does not know this launch's token,
  // and it may not be ours at all.
  if (!(await isPortAvailable(PORT))) {
    dialog.showErrorBox(
      "Claude Control",
      `Port ${PORT} is already in use. Quit the other Claude Control instance or whatever holds the port, then try again.`,
    );
    app.quit();
    return;
  }

  await startNextServer();
  console.log("Waiting for Next.js server to be ready...");
  const ready = await waitForServer();
  if (!ready) {
    console.error("Next.js server failed to start. Quitting.");
    app.quit();
    return;
  }
  console.log("Next.js server is ready.");

  // Session cookie (no expiry, so never written to disk), sent only to our own server.
  await session.defaultSession.cookies.set({
    url: SERVER_URL,
    name: TOKEN_COOKIE,
    value: API_TOKEN,
    httpOnly: true,
    sameSite: "strict",
  });

  createWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});

app.on("before-quit", () => {
  isQuitting = true;
  if (nextProcess) {
    nextProcess.kill();
    nextProcess = null;
  }
});

app.on("activate", () => {
  if (mainWindow === null) {
    createWindow();
  }
});
