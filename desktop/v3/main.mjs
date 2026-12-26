import {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  dialog,
  session,
  Notification,
} from "electron";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, delimiter } from "node:path";
import { pathToFileURL } from "node:url";
import { trusted, capabilities } from "./policy.mjs";
import { runtime } from "./runtime.mjs";
process.umask(0o077);
const nvm = join(homedir(), ".nvm/versions/node");
const extra = [
  join(homedir(), ".local/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  ...(existsSync(nvm)
    ? readdirSync(nvm)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((v) => join(nvm, v, "bin"))
    : []),
];
process.env.PATH = [process.env.PATH, ...extra].filter(Boolean).join(delimiter);
app.setName("PAtrick");
if (process.env.PATRICK_V3_HOME)
  app.setPath("userData", process.env.PATRICK_V3_HOME);
let win,
  stopping = false,
  host;
function show() {
  if (win && !win.isDestroyed()) {
    win.show();
    win.restore();
    win.focus();
  }
}
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  app.on("activate", show);
  app.on("before-quit", (e) => {
    if (!stopping && host) {
      stopping = true;
      e.preventDefault();
      Promise.resolve(host.close()).finally(() => app.quit());
    }
  });
  app
    .whenReady()
    .then(async () => {
      session.defaultSession.setPermissionRequestHandler((_a, _b, cb) =>
        cb(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      const entry = join(import.meta.dirname, "index.html"),
        url = pathToFileURL(entry).href;
      win = new BrowserWindow({
        title: "PAtrick",
        width: 1440,
        height: 960,
        minWidth: 620,
        minHeight: 530,
        backgroundColor: "#121416",
        titleBarStyle:
          process.platform === "darwin" ? "hiddenInset" : "default",
        webPreferences: {
          preload: join(import.meta.dirname, "preload.cjs"),
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          webviewTag: false,
          devTools:
            !app.isPackaged ||
            (!!process.env.PATRICK_V3_HOME &&
              app.commandLine.hasSwitch("remote-debugging-port")),
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.on("close", (e) => {
        if (!stopping) {
          e.preventDefault();
          if (process.platform === "darwin") win.hide();
          else win.minimize();
        }
      });
      // Reading the Keychain may require an interactive password prompt.
      // Never do it on the offline startup path.
      const caps = capabilities(process.platform, false, null);
      caps.checked = false;
      host = await runtime({
        dir: app.getPath("userData"),
        caps,
        safeStorage,
        notify(id) {
          if (Notification.isSupported() && !win.isFocused()) {
            const n = new Notification({
              title: "PAtrick",
              body: "有工作需要你确认",
            });
            n.on("click", () => {
              show();
              win.webContents.send("change", { focus: id });
            });
            n.show();
          }
        },
        changed: () => {
          if (!stopping) win.webContents.send("change", {});
        },
        async pick(files = false) {
          return (
            await dialog.showOpenDialog(win, {
              properties: [
                files ? "openFile" : "openDirectory",
                "multiSelections",
              ],
            })
          ).filePaths;
        },
      });
      host.api.unlock = async () => {
        caps.checked = true;
        try {
          const encrypted = await safeStorage.isAsyncEncryptionAvailable();
          const backend =
            process.platform === "linux"
              ? safeStorage.getSelectedStorageBackend()
              : null;
          caps.secure = capabilities(
            process.platform,
            encrypted,
            backend,
          ).secure;
        } catch {
          caps.secure = false;
        }
        return caps.secure;
      };
      ipcMain.handle("patrick", async (e, name, data = {}) => {
        if (
          !trusted(e.sender, e.senderFrame, win.webContents, url) ||
          !Object.hasOwn(host.api, name) ||
          stopping
        )
          throw Error("拒绝未授权的请求");
        return host.api[name](data);
      });
      await win.loadFile(entry);
    })
    .catch((e) => {
      console.error(e);
      app.exit(1);
    });
}
