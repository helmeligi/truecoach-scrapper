const path = require("path");
const { app, BrowserWindow, safeStorage } = require("electron");
const { createApp } = require("./appFactory");
const { createCredentialStore } = require("./credentialStore");

let server;
let mainWindow;

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 900,
    minWidth: 980,
    minHeight: 760,
    backgroundColor: "#efe7d7",
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.loadURL(`http://localhost:${port}`);
}

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath("userData"), "truecoach-data");
  const credentialStore = createCredentialStore({
    safeStorage,
    baseDir: dataDir,
  });
  const expressApp = createApp({ dataDir, credentialStore });

  server = expressApp.listen(0, () => {
    const { port } = server.address();
    createWindow(port);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  if (server) {
    server.close();
  }
});
