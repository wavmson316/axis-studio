const {contextBridge, ipcRenderer} = require("electron");
// The loopback port changes at each launch, so localStorage alone is insufficient.
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("axisPreferences", {
    read: () => ipcRenderer.sendSync("axis:preferences"),
    save: (quality,sync) => ipcRenderer.sendSync("axis:preferences", {quality,sync}),
  });
}
