// Stable entry point. Only versioned application workers are replaced on update.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

export let server;
if (process.versions.electron) {
  ({ server } = await import("./application.mjs"));
} else {
  const installation = path.dirname(fileURLToPath(import.meta.url));
  const data = path.resolve(process.env.TRIAL_DIR || path.join(installation, "data"));
  const store = path.join(installation, ".axis-updates", createHash("sha256").update(data).digest("hex").slice(0, 24));
  const stateFile = path.join(store, "state.json");
  const catalog = path.join(data, "catalog.db");
  let state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile)) : {};
  let port = process.env.PORT || "5186";
  function save(value) {
    fs.writeFileSync(stateFile + ".tmp", JSON.stringify(value));
    fs.renameSync(stateFile + ".tmp", stateFile);
    state = value;
  }
  function rollback() {
    const temp = catalog + ".restore";
    fs.copyFileSync(path.join(store, state.backup), temp);
    fs.renameSync(temp, catalog);
    save({ active: state.active, backup: state.backup, result: "rolledBack" });
  }
  if (state.trial) rollback();
  function start(trial = false) {
    const root = trial ? path.join(store, state.trial) : state.active ? path.join(store, state.active) : installation;
    const worker = new Worker(path.join(root, "application.mjs"), {
      workerData: { installation, store, root, trial, result: state.result, backup: state.backup },
      env: { ...process.env, TRIAL_DIR: data, APP_ROOT: root, PORT: String(port) },
    });
    let switching = false;
    const timer = trial ? setTimeout(() => worker.terminate(), 60000) : null;
    worker.on("error", error => console.error("AXIS:", error.message));
    worker.on("exit", code => {
      clearTimeout(timer);
      if (switching) return;
      if (trial && state.trial) { rollback(); start(); }
      else process.exitCode = code || 1;
    });
    worker.on("message", async ({ ready, release }) => {
      if (ready) {
        port = ready;
        if (trial) {
          try {
            save({ active: state.trial, previous: state.active, backup: state.backup, result: "installed" });
          } catch { await worker.terminate(); return; }
          clearTimeout(timer);
          worker.postMessage("activate");
        }
        console.log(`http://${process.env.HOST || "127.0.0.1"}:${port}`);
      } else if (release) {
        switching = true;
        await worker.terminate();
        try {
          const backup = `catalog-${Date.now()}.db`;
          fs.copyFileSync(catalog, path.join(store, backup), fs.constants.COPYFILE_EXCL);
          save({ active: state.active, trial: release, backup });
          start(true);
        } catch (error) {
          console.error("AXIS backup/start:", error.message);
          if (state.trial) rollback();
          start();
        }
      }
    });
  }
  start();
}
