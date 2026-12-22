// AXIS Windows 转换节点：领取 WIRE 任务，调用本机 Alias AlToObj，分片回传 OBJ 预览。
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { convert } from "./wire.mjs";

const base = String(process.env.AXIS_SERVER || "http://127.0.0.1:5186").replace(/\/$/, "");
const token = process.env.AXIS_WORKER_TOKEN || "";
const username = process.env.AXIS_WORKER_USER || "";
const password = process.env.AXIS_WORKER_PASSWORD || "";
const worker = process.env.AXIS_WORKER_NAME || os.hostname();
const once = process.argv.includes("--once");
if (!token || !username || !password) {
  console.error("需要设置 AXIS_WORKER_TOKEN、AXIS_WORKER_USER、AXIS_WORKER_PASSWORD。");
  process.exit(2);
}
let cookie = "";
async function login() {
  const response = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password }) });
  if (!response.ok) throw Error("转换节点账号登录失败：" + await response.text());
  cookie = (response.headers.get("set-cookie") || "").split(";")[0];
  if (!cookie) throw Error("服务器没有返回登录会话");
}
async function uploadPreview(file, project, filename) {
  if (!cookie) await login();
  const { size } = await fs.stat(file);
  const initResponse = await fetch(base + "/api/uploads", { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" }, body: JSON.stringify({ project, filename, size, purpose: "preview" }) });
  if (initResponse.status === 401) { await login(); return uploadPreview(file, project, filename); }
  if (!initResponse.ok) throw Error("初始化预览上传失败：" + await initResponse.text());
  const upload = await initResponse.json(), handle = await fs.open(file, "r");
  try {
    for (let index = 0; index < upload.count; index++) {
      const start = index * upload.chunkSize, length = Math.min(upload.chunkSize, size - start), buffer = Buffer.allocUnsafe(length);
      await handle.read(buffer, 0, length, start);
      const response = await fetch(`${base}/api/uploads/${upload.id}/chunks/${index}`, { method: "POST", headers: { Cookie: cookie, "Content-Type": "application/octet-stream" }, body: buffer });
      if (!response.ok) throw Error(`回传分片 ${index + 1}/${upload.count} 失败：` + await response.text());
    }
  } finally { await handle.close(); }
  const complete = await fetch(`${base}/api/uploads/${upload.id}/complete`, { method: "POST", headers: { Cookie: cookie } });
  if (!complete.ok) throw Error("完成预览上传失败：" + await complete.text());
  return (await complete.json()).upload;
}
async function claim() {
  const response = await fetch(base + "/api/converter/claim", { method: "POST", headers: { "x-axis-worker-token": token, "Content-Type": "application/json" }, body: JSON.stringify({ worker }) });
  if (response.status === 204) return null;
  if (!response.ok) throw Error("领取任务失败：" + await response.text());
  return response.json();
}
async function processJob(job) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "axis-converter-"));
  try {
    console.log(`[${worker}] 领取 #${job.id} ${job.filename}`);
    const response = await fetch(`${base}/api/converter/jobs/${job.id}/source`, { headers: { "x-axis-worker-token": token } });
    if (!response.ok) throw Error("下载源文件失败：" + await response.text());
    const source = path.join(temp, `source-${job.id}.wire`);
    await fs.writeFile(source, Buffer.from(await response.arrayBuffer()));
    const result = await convert(temp, { file: path.basename(source), label: job.filename });
    const upload = await uploadPreview(path.join(temp, result.file), job.project, result.label);
    const complete = await fetch(`${base}/api/converter/jobs/${job.id}/complete`, { method: "POST", headers: { "x-axis-worker-token": token, "Content-Type": "application/json" }, body: JSON.stringify({ uploadId: upload.id, method: "Alias AlToObj" }) });
    if (!complete.ok) throw Error("提交转换结果失败：" + await complete.text());
    console.log(`[${worker}] 完成 #${job.id}，预览 ${upload.size} 字节，SHA-256 ${upload.hash.slice(0, 12)}…`);
  } finally { await fs.rm(temp, { recursive: true, force: true }).catch(() => {}); }
}
let stopping = false;
process.on("SIGINT", () => { stopping = true; });
process.on("SIGTERM", () => { stopping = true; });
console.log(`[${worker}] 转换节点已启动：${base}`);
do {
  try {
    const job = await claim();
    if (job) await processJob(job);
    else if (once) break;
    else await new Promise((resolve) => setTimeout(resolve, 4000));
  } catch (error) {
    console.error(`[${worker}] ${new Date().toLocaleTimeString("zh-CN", { hour12: false })} ${error.message}`);
    if (once) process.exitCode = 1;
    else await new Promise((resolve) => setTimeout(resolve, 8000));
  }
} while (!stopping && !once);
