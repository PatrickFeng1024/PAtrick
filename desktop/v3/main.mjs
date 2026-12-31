import {
  app,
  BrowserWindow,
  ipcMain,
  powerMonitor,
  safeStorage,
  dialog,
  session,
  Notification,
  shell,
} from "electron";
import { notes } from "./agent-updates.mjs";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, delimiter } from "node:path";
import { pathToFileURL } from "node:url";
import { trusted, capabilities } from "./policy.mjs";
import { readFile, writeFile, rename, lstat, realpath } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { migrateWorkspace, verifyWorkspace } from "./workspace.mjs";
import { runtime } from "./runtime.mjs";
import { createDictation } from "./dictation.mjs";
import { resolveV34DataDir } from "./v34-clean-slate.mjs";
const dictate = createDictation();
function cancelDictation() {
  void dictate({ action: "cancel" }).catch(() => {});
}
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
const v34Paths = resolveV34DataDir({
  appDataDir: app.getPath("appData"),
  legacyUserDataDir: app.getPath("userData"),
});
app.setPath("userData", v34Paths.userDataDir);
let moving = false,
  inflight = 0;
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
    cancelDictation();
    if (moving) return e.preventDefault();
    if (!stopping && host) {
      stopping = true;
      e.preventDefault();
      Promise.resolve(host.close()).finally(() => app.quit());
    }
  });
  app
    .whenReady()
    .then(async () => {
      // Installed apps inherit the signed bundle icon, including during launch.
      if (process.platform === "darwin" && !app.isPackaged)
        app.dock.setIcon(join(import.meta.dirname, "patrick.png"));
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
      // Do not cancel on blur: the system permission prompt itself can take focus.
      win.on("hide", cancelDictation);
      win.on("minimize", cancelDictation);
      win.webContents.on("render-process-gone", cancelDictation);
      win.webContents.on("did-start-loading", cancelDictation);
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
      const profile = app.getPath("userData");
      const pointer = join(profile, "patrick-workspace.json");
      let binding = { dir: profile, previous: [] };
      if (existsSync(pointer)) {
        const st = await lstat(pointer);
        if (!st.isFile() || st.nlink !== 1 || st.size > 65536)
          throw Error("个人工作区配置不可用");
        binding = JSON.parse(await readFile(pointer, "utf8"));
        const target = await lstat(binding.dir, { bigint: true });
        if (
          !target.isDirectory() ||
          [target.dev, target.ino, target.birthtimeNs].join(":") !==
            binding.id ||
          (await realpath(binding.dir)) !== binding.dir ||
          !existsSync(join(binding.dir, "events.db"))
        )
          throw Error("个人工作区已移动或被替换");
      }
      let preview;
      const firstSnapshot = Promise.withResolvers();
      const startHost = async (config) => {
        const instance = await runtime({
          dir: config.dir,
          legacyDir: v34Paths.legacyDir,
          openInFinder: (p) => shell.showItemInFolder(p),
          trashItem: (p) => shell.trashItem(p),
          onPreview(titles) {
            if (host || moving || stopping || preview) return;
            preview = { preview: titles, seq: -1 };
            firstSnapshot.resolve();
          },
          previous: config.previous,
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
          changed: (event) => {
            if (host && !moving && !stopping)
              win.webContents.send("change", event?.flow ? event : {});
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
        if (instance.readOnly) return instance;
        instance.api.dictate = (data) => {
          if (
            data?.action === "start" &&
            (!win.isVisible() || win.isMinimized() || !win.isFocused())
          )
            throw Error("请先回到当前工作再开始听写");
          return dictate(data);
        };
        instance.api.unlock = async () => {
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
          if (caps.secure) {
            await instance.api.mobile({ action: "resume" });
            await instance.api.v34VerifyAuditAnchor?.();
          }
          return caps.secure;
        };
        instance.api.moveWorkspace = async ({ rev }) => {
          const state = instance.api.snapshot({ compact: true });
          if (
            inflight !== 1 ||
            state.error ||
            state.learning ||
            state.settings.rev !== rev ||
            state.works.some((w) => w.status === "active")
          )
            throw Error("请等待任务停止并保存设置后重试");
          moving = true;
          let closed = false,
            candidate;
          try {
            const selection = await dialog.showOpenDialog(win, {
              properties: ["openDirectory", "createDirectory"],
            });
            if (selection.canceled || !selection.filePaths[0]) return false;
            const to = selection.filePaths[0];
            const { response } = await dialog.showMessageBox(win, {
              type: "question",
              buttons: ["取消", "复制并切换"],
              defaultId: 0,
              cancelId: 0,
              message: "复制个人资料至空目录并切换？",
              detail:
                to +
                "\n原目录会保留备份。如有与旧路径绑定的工作副本，本次切换会取消。",
            });
            if (response !== 1) return false;
            await instance.close();
            closed = true;
            const receipt = await migrateWorkspace({
              from: binding.dir,
              to,
              expectedSettingsRev: rev,
              maxBytes: Math.floor(state.settings.capacity * 1024 ** 2),
            });
            await verifyWorkspace(receipt);
            const next = {
              dir: receipt.dir,
              id: receipt.id,
              previous: [...binding.previous, binding.dir],
            };
            const tmp = pointer + "." + randomUUID();
            await writeFile(tmp, JSON.stringify(next), {
              flag: "wx",
              mode: 0o600,
              flush: true,
            });
            candidate = await startHost(next);
            if (candidate.api.snapshot({ compact: true }).error)
              throw Error("新目录校验未通过");
            await rename(tmp, pointer);
            binding = next;
            host = candidate;
            return true;
          } catch (error) {
            if (candidate) await candidate.close();
            if (closed) host = await startHost(binding);
            throw Error(
              "未切换，原目录保留。请检查空目录、访问权限和历史副本。" +
                (error.code || ""),
              { cause: error },
            );
          } finally {
            moving = false;
          }
        };
        instance.api.releaseNotes = ({ agent }) => {
          if (typeof agent !== "string" || !Object.hasOwn(notes, agent))
            throw Error("未知渠道");
          return shell.openExternal(notes[agent]);
        };
        return instance;
      };
      ipcMain.handle("patrick", async (e, name, data = {}) => {
        if (
          !trusted(e.sender, e.senderFrame, win.webContents, url) ||
          (!host && name !== "snapshot") ||
          stopping ||
          moving
        )
          throw Error("拒绝未授权的请求");
        if (!host && !preview) await firstSnapshot.promise;
        if (!host) return preview;
        if (host.readOnly && name !== "snapshot") throw Error("资料库只读");
        if (!Object.hasOwn(host.api, name)) throw Error("拒绝未授权的请求");
        inflight++;
        try {
          return await host.api[name](data);
        } finally {
          inflight--;
        }
      });
      // Overlap loading the local shell with opening the exclusive journal.
      // Only snapshot can wait here. Commands are rejected, never queued.
      powerMonitor.on("suspend", () => host?.suspendLearning?.("sleep"));
      powerMonitor.on("resume", () => host?.onPowerResume?.());
      const loading = win.loadFile(entry);
      host = await startHost(binding);
      firstSnapshot.resolve();
      await loading;
      if (preview) {
        preview = null;
        win.webContents.send("change", {});
      }
    })
    .catch((e) => {
      console.error(e);
      dialog.showErrorBox(
        "PAtrick",
        "工作区未能安全打开。请检查原目录、权限与磁盘空间。",
      );
      app.exit(1);
    });
}
