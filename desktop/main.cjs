const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

let mainWindow, server;
app.setAppUserModelId("com.axis.studio");
if (!app.commandLine.hasSwitch("user-data-dir"))
  app.setPath("userData", path.join(app.getPath("appData"), "axis-studio"));

async function startServer() {
  const root = path.resolve(__dirname, "..");
  const dataDir = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.APP_ROOT = root;
  process.env.TRIAL_DIR = dataDir;
  process.env.HOST = "127.0.0.1";
  process.env.PORT = "0";
  process.env.ALLOW_ANY_HOST = "0";
  process.env.ALLOWED_HOSTS = "";
  ({ server } = await import(
    pathToFileURL(path.join(root, "server.mjs")).href
  ));
  return `http://127.0.0.1:${server.address().port}`;
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1000,
    minHeight: 620,
    show: false,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#212627", symbolColor: "#d5dede", height: 52 },
    backgroundColor: "#212627",
    webPreferences: {
      preload: path.join(__dirname, "preferences.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow.removeMenu();
  const prefs = path.join(app.getPath("userData"), "preferences.json");
  ipcMain.on("axis:preferences", (event, settings) => {
    let result = null;
    try {
      if (
        event.sender !== mainWindow?.webContents ||
        event.senderFrame?.url !== url + "/"
      )
        return;
      if (settings && ["fast", "standard", "fine"].includes(settings.quality))
        fs.writeFileSync(
          prefs,
          JSON.stringify({ quality: settings.quality, sync: !!settings.sync }),
        );
      if (fs.existsSync(prefs))
        result = JSON.parse(fs.readFileSync(prefs, "utf8"));
    } catch (error) {
      console.error(error);
    } finally {
      event.returnValue = result;
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event, target) => {
    if (new URL(target).origin !== url) event.preventDefault();
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  return mainWindow.loadURL(url);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(async () => {
    try {
      await createWindow(await startServer());
    } catch (error) {
      await dialog.showMessageBox({
        type: "error",
        title: "AXIS三维数据中心",
        message: "工作台启动失败",
        detail: error.stack || String(error),
      });
      app.quit();
    }
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => server?.close());
}
