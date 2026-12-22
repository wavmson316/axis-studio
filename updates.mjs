import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";

export const hash = data => crypto.createHash("sha256").update(data).digest("hex");
export const validVersion = v => typeof v === "string" && /^(0|[1-9]\d{0,6})(\.(0|[1-9]\d{0,6})){2}$/.test(v);
export const allowed = name => /^(application\.mjs|seed\.mjs|wire\.mjs|package\.json|public\/[a-zA-Z0-9_-]+\.(js|css|html|woff2|ttf|txt)|demo\/300sl\/[a-z]+\.glb)$/.test(name);
export const runtime = root => hash(["server.mjs","updates.mjs","package-lock.json"].map(file => hash(fs.readFileSync(path.join(root,file),"utf8").replaceAll("\r\n","\n"))).join(":"));
function baseURL(input) {
  const url = new URL(input);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw Error("HTTPS required");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}
async function read(url, max, timeout) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(timeout), cache: "no-store" });
  if (!response.ok || !response.body) throw Error("Unavailable");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw Error("Size limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function newer(a,b) {
  const parts = b.split(".").map(Number);
  for (const [i, n] of a.split(".").map(Number).entries()) if (n !== parts[i]) return n > parts[i];
  return false;
}
export function registerUpdates(app, context, log, restart) {
  const { store, installation, root } = context;
  const config = path.join(store, "feed.json");
  const current = JSON.parse(fs.readFileSync(path.join(root, "package.json"))).version;
  const key = fs.readFileSync(path.join(installation, "update-public.pem"));
  const versionRuntime = runtime(installation);
  const state = {
    current, url: fs.existsSync(config) ? JSON.parse(fs.readFileSync(config)).url : "",
    phase: "idle", result: context.trial ? "installed" : context.result, backup: context.backup,
  };
  const busy = () => ["checking","installing"].includes(state.phase);
  async function manifest() {
    const { payload, signature } = JSON.parse(await read(new URL("latest.json",state.url), 32768, 12000));
    if (!crypto.verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64"))) throw Error("Signature");
    const meta = JSON.parse(payload);
    if (meta.product !== "axis-server" || !validVersion(meta.version) || !/^[a-f0-9]{64}$/.test(meta.sha256) ||
        typeof meta.notes !== "string" || meta.notes.length > 3000) throw Error("Invalid manifest");
    return meta;
  }
  async function check() {
    if (!state.url || busy()) return;
    state.phase = "checking";
    state.latest = null;
    try {
      const meta = await manifest();
      state.latest = meta;
      state.phase = !newer(meta.version, current) ? "current" : meta.runtime === versionRuntime ? "available" : "incompatible";
    } catch { state.phase = "checkFailed"; }
    state.checked = new Date().toISOString();
  }
  async function stage(meta) {
    const confirmed = await manifest();
    if (confirmed.sha256 !== meta.sha256 || confirmed.version !== meta.version || confirmed.runtime !== versionRuntime) throw Error("Release changed");
    const bundle = await read(new URL(`axis-${meta.version}.gz`,state.url), 64*1024**2, 120000);
    if (hash(bundle) !== meta.sha256) throw Error("Checksum");
    const files = JSON.parse(await promisify(gunzip)(bundle, {maxOutputLength: 128*1024**2}));
    for (const name of ["application.mjs","package.json","seed.mjs","wire.mjs","public/index.html","public/login.html","public/app.js"]) {
      if (!files[name]) throw Error("Incomplete release");
    }
    if (JSON.parse(Buffer.from(files["package.json"],"base64")).version !== meta.version) throw Error("Version");
    const target = fs.mkdtempSync(path.join(store, `v${meta.version}-`));
    fs.mkdirSync(path.join(target,"public"));
    fs.mkdirSync(path.join(target,"demo","300sl"), { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      if (!allowed(name)) throw Error("Unexpected file");
      await fs.promises.writeFile(path.join(target,name),Buffer.from(text,"base64"),{flag:"wx"});
    }
    return path.basename(target);
  }
  const route = "/api/admin/updates";
  app.use(route, (req,res,next) => {
    res.set("Cache-Control","no-store");
    if (req.user?.role !== "admin" || (req.method !== "GET" && !req.is("application/json"))) return res.sendStatus(403);
    next();
  });
  app.get(route, (req,res) => res.json(state));
  app.post(route+"/source", (req,res) => {
    if (busy()) return res.sendStatus(409);
    let url;
    try { url = req.body.url === "" ? "" : baseURL(req.body.url); }
    catch { return res.status(400).send("请填写有效的 HTTPS 目录地址"); }
    fs.mkdirSync(store,{recursive:true});
    fs.writeFileSync(config+".tmp",JSON.stringify({url}));
    fs.renameSync(config+".tmp",config);
    Object.assign(state,{url,latest:null,checked:null,phase:"idle"});
    log(req, "设置更新地址");
    check();
    res.json(state);
  });
  app.post(route+"/check", async (req,res) => { await check(); res.json(state); });
  app.post(route+"/install", (req,res) => {
    const meta = state.latest;
    if (state.phase !== "available" || req.body.sha256 !== meta.sha256) return res.sendStatus(409);
    state.phase = "installing";
    log(req,"安装系统更新",{name:meta.version});
    res.status(202).json(state);
    stage(meta).then(restart).catch(() => { state.phase = "installFailed"; });
  });
  check();
  setInterval(check, 30*60*1000).unref();
}
