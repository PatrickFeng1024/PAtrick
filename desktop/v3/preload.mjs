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
  "confirm",
  "control",
  "probe",
  "releaseNotes",
  "history",
  "item",
  "mobile",
  "accept",
  "deliver",
];
contextBridge.exposeInMainWorld("patrick", {
  ...Object.fromEntries(
    methods.map((name) => [
      name,
      (data) => ipcRenderer.invoke("patrick", name, data),
    ]),
  ),
  subscribe(cb) {
    const update = (_, v) => cb(v);
    ipcRenderer.on("change", update);
    return () => ipcRenderer.off("change", update);
  },
});
