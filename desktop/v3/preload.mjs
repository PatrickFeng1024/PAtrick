import { contextBridge, ipcRenderer } from "electron";
const methods = [
  "snapshot",
  "unlock",
  "moveWorkspace",
  "measure",
  "pick",
  "attachments",
  "dictate",
  "project",
  "draft",
  "chat",
  "preferences",
  "preview",
  "submit",
  "reply",
  "questionGrant",
  "markComplete",
  "confirm",
  "control",
  "probe",
  "releaseNotes",
  "history",
  "historyRange",
  "historyFollow",
  "learningTask",
  "workStudy",
  "learningProviders",
  "item",
  "mobile",
  "accept",
  "deliver",
  "v34",
  "v34VerifyAuditAnchor",
];
contextBridge.exposeInMainWorld("patrick", {
  ...Object.fromEntries(
    methods.map((name) => [
      name,
      async (data) => {
        try {
          return await ipcRenderer.invoke("patrick", name, data);
        } catch (error) {
          const message = String(error?.message || "").replace(
            /^Error invoking remote method ['"]patrick['"]:\s*(?:Error:\s*)?/,
            "",
          );
          throw new Error(message || "操作未完成，请重试", { cause: error });
        }
      },
    ]),
  ),
  subscribe(cb) {
    const update = (_, v) => cb(v);
    ipcRenderer.on("change", update);
    return () => ipcRenderer.off("change", update);
  },
});
