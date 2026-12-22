import express from "express";
import archive from "archiver";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { seed, gullwing } from "./seed.mjs";
import { convert } from "./wire.mjs";
import { parentPort, workerData } from "node:worker_threads";

const app = express();
const root = process.env.APP_ROOT || path.dirname(fileURLToPath(import.meta.url));
const installation = workerData?.installation || root;
const dir = process.env.TRIAL_DIR || path.join(installation, "data");
const filesDir = path.join(dir, "files");
const uploadsDir = path.join(dir, "uploads");
let port = Number(process.env.PORT || 5186);
const bind = process.env.HOST || "127.0.0.1";
const allowAnyHost = process.env.ALLOW_ANY_HOST === "1" || bind !== "127.0.0.1";
const allowedHosts = new Set(String(process.env.ALLOWED_HOSTS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
const CHUNK_SIZE = 8 * 1024 * 1024;
const MAX_UPLOAD = 1024 ** 3;
const SESSION_DAYS = 14;
const workerToken = process.env.AXIS_WORKER_TOKEN || "";
const allowRegistration = process.env.AXIS_ALLOW_REGISTRATION !== "0";
for (const folder of [dir, filesDir, uploadsDir]) fs.mkdirSync(folder, { recursive: true });

const db = new DatabaseSync(path.join(dir, "catalog.db"));
db.exec(`
  CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS snaps(id INTEGER PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, name TEXT, department TEXT, role TEXT, password_hash TEXT, active INTEGER DEFAULT 1, created_at TEXT);
  CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, user_id INTEGER, expires_at TEXT);
  CREATE TABLE IF NOT EXISTS project_members(project TEXT, user_id INTEGER, role TEXT, created_at TEXT, PRIMARY KEY(project, user_id));
  CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS deliveries(id INTEGER PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS annotations(id INTEGER PRIMARY KEY, doc TEXT);
  CREATE TABLE IF NOT EXISTS revision_links(id INTEGER PRIMARY KEY, from_id INTEGER, to_id INTEGER, relation TEXT, created_by INTEGER, created_at TEXT, UNIQUE(from_id, to_id, relation));
  CREATE TABLE IF NOT EXISTS subscriptions(user_id INTEGER, project TEXT, code TEXT, type TEXT, created_at TEXT, seen_revision_id INTEGER DEFAULT 0, PRIMARY KEY(user_id, project, code, type));
  CREATE INDEX IF NOT EXISTS revision_links_from ON revision_links(from_id);
  CREATE INDEX IF NOT EXISTS revision_links_to ON revision_links(to_id);
`);

// Forward-compatible account migration for databases created by the previous local build.
const userColumns = new Set(db.prepare("PRAGMA table_info(users)").all().map((x) => x.name));
const usersHadStatus = userColumns.has("status");
for (const [name, definition] of [
  ["email", "TEXT"], ["status", "TEXT DEFAULT 'active'"], ["must_change_password", "INTEGER DEFAULT 0"],
  ["approved_at", "TEXT"], ["approved_by", "INTEGER"], ["registration_note", "TEXT"],
]) if (!userColumns.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${definition}`);
db.exec("UPDATE users SET email=username || '@local' WHERE email IS NULL OR email=''");
db.exec(`UPDATE users SET status=CASE WHEN active=1 THEN 'active' ELSE 'disabled' END ${usersHadStatus ? "WHERE status IS NULL OR status=''" : ""}`);

const now = () => new Date().toISOString();
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const hashFile = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash("sha256");
  const stream = fs.createReadStream(file);
  stream.on("data", (chunk) => h.update(chunk));
  stream.on("error", reject);
  stream.on("end", () => resolve(h.digest("hex")));
});
const safe = (x) => typeof x === "string" && /^[\p{L}\p{N}_. ()-]{1,80}$/u.test(x) && !/^\.+$/.test(x);
const safeLabel = (x) => typeof x === "string" && path.basename(x) === x && x.length <= 180 && !/[\x00-\x1f]/.test(x);
const safeNote = (x, max = 1200) => typeof x === "string" && x.trim().length > 0 && x.length <= max;
const finiteVec = (x) => Array.isArray(x) && x.length === 3 && x.every((n) => Number.isFinite(Number(n)) && Math.abs(Number(n)) < 1e7);

function normalize(doc, id, table) {
  if (table === "revisions") {
    doc.status ||= "已发布";
    if (doc.status === "已发布") doc.releasedAt ||= doc.time;
    doc.reviewNote ||= "";
    doc.locked = doc.locked === true || doc.status === "冻结";
    if (doc.status === "冻结") doc.status = "已发布";
  }
  return { ...doc, id };
}
const TABLES = new Set(["revisions", "snaps", "activity", "uploads", "deliveries", "annotations"]);
const all = (table) => {
  if (!TABLES.has(table)) throw Error("invalid table");
  return db.prepare(`SELECT * FROM ${table} ORDER BY id DESC`).all().map((row) => normalize(JSON.parse(row.doc), row.id, table));
};
const getDoc = (table, id) => {
  if (!TABLES.has(table)) throw Error("invalid table");
  const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  return row ? normalize(JSON.parse(row.doc), row.id, table) : null;
};
const putDoc = (table, id, doc) => {
  if (!TABLES.has(table)) throw Error("invalid table");
  const clean = { ...doc }; delete clean.id;
  db.prepare(`UPDATE ${table} SET doc=? WHERE id=?`).run(JSON.stringify(clean), id);
};
const add = (table, doc) => {
  if (!TABLES.has(table)) throw Error("invalid table");
  if (table === "uploads") return db.prepare("INSERT INTO uploads(id,doc) VALUES (?,?)").run(doc.id, JSON.stringify(doc));
  return db.prepare(`INSERT INTO ${table}(doc) VALUES (?)`).run(JSON.stringify(doc));
};
const initialRows = all("revisions");
const classicDemo = initialRows.some(r => r.project === "A01 演示车型" && r.src?.file === "A01-001.obj");
if (!initialRows.length || (classicDemo && !initialRows.some(r => r.project === "300 SL Gullwing"))) {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!initialRows.length) seed(dir, (r) => add("revisions", r));
    for (const part of gullwing(installation, filesDir)) add("revisions", part);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return `scrypt$${salt}$${crypto.scryptSync(password, salt, 64).toString("hex")}`;
}
function checkPassword(password, stored) {
  const [type, salt, expected] = String(stored || "").split("$");
  if (type !== "scrypt" || !salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64), wanted = Buffer.from(expected, "hex");
  return wanted.length === actual.length && crypto.timingSafeEqual(wanted, actual);
}
if (!db.prepare("SELECT COUNT(*) AS n FROM users").get().n) {
  db.prepare("INSERT INTO users(username,email,name,department,role,password_hash,active,created_at,status,must_change_password) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run("admin", "admin@local", "系统管理员", "信息部", "admin", hashPassword("admin"), 1, now(), "active", 1);
}
const parseCookies = (header = "") => Object.fromEntries(String(header).split(";").map((part) => {
  const i = part.indexOf("="); if (i < 0) return ["", ""];
  return [part.slice(0, i).trim(), decodeURIComponent(part.slice(i + 1).trim())];
}));
function sessionUser(req) {
  const token = parseCookies(req.headers.cookie).axis_session;
  if (!token) return null;
  return db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>? AND u.active=1").get(sha256(token), now()) || null;
}
const publicUser = (user) => user && ({ id: user.id, username: user.username, email: user.email, name: user.name, department: user.department, role: user.role, status: user.status, mustChangePassword: !!user.must_change_password });
function setSession(req, res, user) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  db.prepare("INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)").run(sha256(token), user.id, expires);
  const secure = req.secure || req.headers["x-forwarded-proto"] === "https" || process.env.AXIS_SECURE_COOKIE === "1";
  res.setHeader("Set-Cookie", `axis_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`);
}
function clearSession(req, res) {
  const token = parseCookies(req.headers.cookie).axis_session;
  if (token) db.prepare("DELETE FROM sessions WHERE id=?").run(sha256(token));
  res.setHeader("Set-Cookie", "axis_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
}
function memberRole(user, project) {
  if (!user) return null;
  if (user.role === "admin") return "admin";
  const own = db.prepare("SELECT role FROM project_members WHERE project=? AND user_id=?").get(project, user.id);
  if (own) return own.role;
  const restricted = db.prepare("SELECT COUNT(*) AS n FROM project_members WHERE project=?").get(project).n > 0;
  return restricted ? null : user.role || "viewer";
}
function canAccessProject(user, project) {
  return !!memberRole(user, project);
}
const canEdit = (user, project) => ["admin", "manager", "editor"].includes(memberRole(user, project));
const canReview = (user, project) => ["admin", "manager", "reviewer"].includes(memberRole(user, project));
const canSource = (user, project) => ["admin", "manager", "editor", "reviewer"].includes(memberRole(user, project));
const canManage = (user, project) => ["admin", "manager"].includes(memberRole(user, project));
const ownsSubmission = (user, r) => !!r && (user.role === "admin" || user.id === r.authorId) && canEdit(user, r.project);
const canReadRevision = (user, r) => !!r && !r.trashedAt && canAccessProject(user, r.project) &&
  (r.status === "已发布" || user.role === "admin" || user.id === r.authorId);
function log(req, action, data = {}) {
  return add("activity", { action, time: now(), actorId: req.user?.id || null, actorName: req.user?.name || data.actorName || "系统", ...data });
}

let maintenance = !!workerData?.trial;
app.use((req, res, next) => {
  if (maintenance) return res.status(503).send("AXIS updating");
  const requestHost = String(req.headers.host || "").toLowerCase(), origin = String(req.headers.origin || "");
  let originHost = "";
  try { originHost = origin ? new URL(origin).host.toLowerCase() : ""; } catch {}
  const localHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `0.0.0.0:${port}`]);
  const hostAllowed = allowAnyHost || localHosts.has(requestHost) || allowedHosts.has(requestHost) || [...allowedHosts].some((x) => x === requestHost.split(":")[0]);
  const originAllowed = !origin || originHost === requestHost || localHosts.has(originHost) || allowedHosts.has(originHost) || [...allowedHosts].some((x) => x === originHost.split(":")[0]);
  if (!hostAllowed || !originAllowed) return res.sendStatus(403);
  res.set("Content-Security-Policy", req.path === "/cad-worker.js" && req.headers["sec-fetch-dest"] === "worker"
    ? "default-src 'none'; script-src 'self' 'unsafe-eval'; connect-src 'self'"
    : "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:;object-src 'none';frame-ancestors 'none'");
  if (req.path === "/cad-worker.js") res.vary("Sec-Fetch-Dest");
  req.user = sessionUser(req); next();
});

const publicDir = path.join(root, "public");
app.get(["/", "/index.html"], (req, res) => !req.user ? res.redirect("/login.html") : req.user.must_change_password ? res.redirect("/password.html") : res.sendFile("index.html", { root: publicDir }));
app.use(express.static(publicDir, { index: false }));
for (const lib of ["three", "occt-import-js", "lucide"]) app.use("/" + lib, express.static(path.join(installation, "node_modules", lib)));
app.use(express.json({ limit: "1mb" }));
app.get("/health", (req, res) => res.json({ ok: true }));

app.get("/api/auth/status", (req, res) => res.json({
  allowRegistration,
  defaultAdminPending: !!db.prepare("SELECT 1 FROM users WHERE username='admin' AND must_change_password=1 AND active=1").get(),
  user: publicUser(req.user),
}));
const validEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || "")) && String(value).length <= 120;
app.post("/api/auth/register", (req, res) => {
  if (!allowRegistration) return res.status(403).send("服务器已关闭自助注册");
  const email = String(req.body?.email || "").trim().toLowerCase(), { name, department = "未分配", password } = req.body || {};
  if (!validEmail(email) || !safe(name || "") || !safe(department || "") || String(password || "").length < 8)
    return res.status(400).send("请填写有效邮箱、姓名、部门和至少 8 位密码");
  const exists = db.prepare("SELECT 1 FROM users WHERE lower(username)=lower(?) OR lower(email)=lower(?)").get(email, email);
  if (exists) return res.status(409).send("这个邮箱已经注册或已创建账号");
  const result = db.prepare("INSERT INTO users(username,email,name,department,role,password_hash,active,created_at,status,must_change_password) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(email, email, name, department, "editor", hashPassword(password), 0, now(), "pending", 0);
  req.user = null;
  log(req, "提交邮箱注册申请", { actorName: name, registrationEmail: email, requestedRole: "editor", registrationId: Number(result.lastInsertRowid) });
  res.json({ ok: true, id: Number(result.lastInsertRowid), message: "注册申请已提交，管理员批准后即可登录" });
});
const attempts = new Map();
app.post("/api/auth/login", (req, res) => {
  const identifier = String(req.body?.username || "").trim(), key = `${req.ip}|${identifier.toLowerCase()}`, item = attempts.get(key);
  if (item && item.until > Date.now() && item.count >= 6) return res.status(429).send("尝试次数过多，请稍后再登录");
  const user = db.prepare("SELECT * FROM users WHERE lower(username)=lower(?) OR lower(email)=lower(?) ORDER BY id LIMIT 1").get(identifier, identifier);
  if (!user || !checkPassword(String(req.body?.password || ""), user.password_hash)) {
    attempts.set(key, { count: (item?.until > Date.now() ? item.count : 0) + 1, until: Date.now() + 300000 });
    return res.status(401).send("账号或密码不正确");
  }
  if (!user.active || user.status !== "active") {
    const message = user.status === "pending" ? "注册申请正在等待管理员批准" : user.status === "rejected" ? "注册申请未通过，请联系管理员" : "账号已停用，请联系管理员";
    return res.status(403).send(message);
  }
  attempts.delete(key); setSession(req, res, user); req.user = user;
  log(req, "登录"); res.json({ ok: true, user: publicUser(user) });
});
app.post("/api/auth/change-password", (req, res) => {
  if (!req.user) return res.status(401).send("请先登录");
  const { currentPassword, newPassword } = req.body || {};
  if (!checkPassword(String(currentPassword || ""), req.user.password_hash)) return res.status(400).send("当前密码不正确");
  if (String(newPassword || "").length < 8) return res.status(400).send("新密码至少 8 位");
  if (currentPassword === newPassword) return res.status(400).send("新密码不能与当前密码相同");
  db.prepare("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?").run(hashPassword(newPassword), req.user.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(req.user.id);
  const updated = { ...req.user, must_change_password: 0 };
  setSession(req, res, updated); req.user = updated;
  log(req, "修改登录密码"); res.json({ ok: true, user: publicUser(updated) });
});
app.post("/api/auth/logout", (req, res) => {
  if (req.user) log(req, "退出登录");
  clearSession(req, res); res.json({ ok: true });
});
const requireReady = (req, res, next) => !req.user ? res.status(401).send("请先登录") : req.user.must_change_password ? res.status(428).send("请先修改初始密码") : next();
const workerAllowed = (req) => !!workerToken && req.originalUrl.startsWith("/api/converter") &&
  crypto.timingSafeEqual(Buffer.from(sha256(String(req.headers["x-axis-worker-token"] || ""))), Buffer.from(sha256(workerToken)));
app.use("/api/converter", (req, res, next) => workerAllowed(req) ? next() : res.sendStatus(401));
app.use("/api", (req, res, next) => workerAllowed(req) ? next() : requireReady(req, res, next));
for (const prefix of ["/catalog", "/activity", "/review", "/publish", "/mesh", "/file", "/pack", "/snap"]) app.use(prefix, requireReady);
app.get("/api/session", (req, res) => res.json({ user: publicUser(req.user) }));

const listProjects = () => [...new Set([...all("revisions").map((r) => r.project), ...db.prepare("SELECT DISTINCT project FROM project_members").all().map((r) => r.project)])];
const accessibleRows = (user) => all("revisions").filter((r) => canReadRevision(user, r));
function revisionHeads(rows) {
  const heads = new Map();
  for (const r of rows) {
    const k = `${r.project}|${r.code}|${r.type}`;
    if (!heads.has(k) || r.v > heads.get(k).v) heads.set(k, r);
  }
  return heads;
}
function isHead(r) {
  return revisionHeads(all("revisions")).get(`${r.project}|${r.code}|${r.type}`)?.id === r.id;
}
function enrichRows(user, rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const publishedHeads = revisionHeads(rows.filter((r) => r.status === "已发布"));
  const links = db.prepare("SELECT * FROM revision_links ORDER BY id").all().filter((l) => byId.has(l.from_id) && byId.has(l.to_id));
  const deliveries = all("deliveries").filter((d) => d.state === "已采用" && (user.role === "admin" || d.recipientId === user.id || d.senderId === user.id));
  const annotations = all("annotations");
  return rows.map((r) => {
    const relation = (x, forward) => {
      const other = byId.get(x), head = other && publishedHeads.get(`${other.project}|${other.code}|${other.type}`);
      return other && { id: other.id, code: other.code, name: other.name, type: other.type, v: other.v, latestId: head?.id, latestV: head?.v, hasNewer: !!head && head.id !== other.id };
    };
    return { ...r,
      upstreams: links.filter((l) => l.from_id === r.id).map((l) => relation(l.to_id, true)).filter(Boolean),
      downstreams: links.filter((l) => l.to_id === r.id).map((l) => relation(l.from_id, false)).filter(Boolean),
      adoptions: deliveries.flatMap((d) => d.items.filter((x) => x.id === r.id).map(() => ({ deliveryId: d.id, title: d.title, recipientName: d.recipientName, acceptedAt: d.acceptedAt, note: d.acceptNote || "" }))),
      openIssues: annotations.filter((a) => a.revisionId === r.id && a.state === "待处理").length };
  });
}
app.get("/catalog", (req, res) => {
  const rows = enrichRows(req.user, accessibleRows(req.user));
  const available = new Set(rows.map(r => r.id));
  const projects = listProjects().filter(p => canAccessProject(req.user, p)).map(name => ({ name, role: memberRole(req.user, name) }));
  res.json({ projects, rows, snaps: all("snaps").filter((s) => canAccessProject(req.user, s.project) && s.ids.every(id => available.has(id))) });
});
app.get("/api/projects", (req, res) => res.json({ projects: listProjects().filter((p) => canAccessProject(req.user, p)).map((p) => ({ name: p, role: memberRole(req.user, p) })) }));

const pending = new Set();
function convertible(r) {
  return r && !r.trashedAt && ["待评审", "已发布"].includes(r.status);
}
function previewWire(r) {
  if (!convertible(r)) return;
  if (r.view || !/\.wire$/i.test(r.src.label) || pending.has(r.id)) return;
  pending.add(r.id);
  const update = (patch) => { const current = getDoc("revisions", r.id); if (current) putDoc("revisions", r.id, { ...current, ...patch }); };
  update({ previewStatus: "WIRE 转换排队中", previewMeta: { type: "wire-pending", sourceHash: r.src.hash || null } });
  if (workerToken) {
    update({ previewStatus: "等待 Windows 转换节点", previewMeta: { type: "转换队列", sourceHash: r.src.hash || null } });
    pending.delete(r.id);
    return;
  }
  convert(dir, r.src).then(async (view) => {
    const hash = await hashFile(path.join(dir, view.file)), current = getDoc("revisions", r.id);
    if (!current) return;
    putDoc("revisions", r.id, { ...current, view: { ...view, hash, sourceHash: current.src.hash || null },
      previewStatus: "已生成 OBJ 预览", previewMeta: { type: "自动转换", method: "Alias AlToObj", sourceHash: current.src.hash || null, generatedAt: now(), verified: true } });
  }).catch(() => update({ previewStatus: "WIRE 未能转出网格，请附带 OBJ、STL 或 GLB", previewMeta: { type: "转换失败", sourceHash: r.src.hash || null } }))
    .finally(() => pending.delete(r.id));
}
if (!maintenance) all("revisions").forEach(previewWire);
const previewExt = /\.(obj|stl|glb|step|stp|igs|iges)$/i;
const sourceExt = /\.(prt|wire|catpart|catproduct|zip|jt|x_t|obj|stl|glb|step|stp|igs|iges)$/i;

app.post("/api/uploads", (req, res) => {
  const { project, filename, size, purpose } = req.body || {};
  if (!safe(project) || !canEdit(req.user, project) || !safeLabel(filename) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_UPLOAD || !["source", "preview"].includes(purpose))
    return res.status(400).send("上传参数无效或没有上传权限");
  if (purpose === "source" ? !sourceExt.test(filename) : !previewExt.test(filename)) return res.status(400).send("文件格式不支持");
  const id = crypto.randomUUID(), count = Math.ceil(size / CHUNK_SIZE);
  const doc = { id, project, filename, size, purpose, count, userId: req.user.id, createdBy: req.user.name, createdAt: now(), completed: false };
  add("uploads", doc); fs.mkdirSync(path.join(uploadsDir, id), { recursive: true }); res.json({ ...doc, chunkSize: CHUNK_SIZE });
});
app.get("/api/uploads/:id", (req, res) => {
  const doc = getDoc("uploads", req.params.id);
  if (!doc || doc.userId !== req.user.id) return res.sendStatus(404);
  const folder = path.join(uploadsDir, doc.id), received = fs.existsSync(folder) ? fs.readdirSync(folder).map((x) => Number(x.match(/^(\d+)\.part$/)?.[1])).filter(Number.isInteger) : [];
  res.json({ ...doc, chunkSize: CHUNK_SIZE, received });
});
app.post("/api/uploads/:id/chunks/:index", express.raw({ type: () => true, limit: CHUNK_SIZE + 1 }), async (req, res) => {
  const doc = getDoc("uploads", req.params.id), index = Number(req.params.index);
  if (!doc || doc.completed || doc.userId !== req.user.id || !Number.isInteger(index) || index < 0 || index >= doc.count || !Buffer.isBuffer(req.body)) return res.status(400).send("分片参数无效");
  const expected = index === doc.count - 1 ? doc.size - CHUNK_SIZE * index : CHUNK_SIZE;
  if (req.body.length !== expected) return res.status(400).send("分片长度不一致");
  try { await fs.promises.writeFile(path.join(uploadsDir, doc.id, `${index}.part`), req.body); res.json({ ok: true, index }); }
  catch { res.status(500).send("分片写入失败"); }
});
app.post("/api/uploads/:id/complete", async (req, res) => {
  const doc = getDoc("uploads", req.params.id);
  if (!doc || doc.userId !== req.user.id) return res.sendStatus(404);
  if (doc.completed) return res.json({ ok: true, upload: doc });
  const folder = path.join(uploadsDir, doc.id);
  for (let i = 0; i < doc.count; i++) if (!fs.existsSync(path.join(folder, `${i}.part`))) return res.status(409).send(`缺少分片 ${i + 1}/${doc.count}`);
  const assembled = path.join(folder, "assembled.bin");
  try {
    await fs.promises.writeFile(assembled, Buffer.alloc(0));
    for (let i = 0; i < doc.count; i++) {
      const data = await fs.promises.readFile(path.join(folder, `${i}.part`));
      await fs.promises.appendFile(assembled, data);
    }
    const hash = await hashFile(assembled), target = path.join(filesDir, hash);
    if (fs.existsSync(target)) await fs.promises.unlink(assembled); else await fs.promises.rename(assembled, target);
    const completed = { ...doc, completed: true, hash, file: hash, completedAt: now() };
    putDoc("uploads", doc.id, completed); await fs.promises.rm(folder, { recursive: true, force: true });
    res.json({ ok: true, upload: completed });
  } catch (error) { res.status(500).send("文件合并或校验失败：" + error.message); }
});

app.post("/api/converter/claim", (req, res) => {
  const worker = String(req.body?.worker || req.headers["x-axis-worker"] || "Windows-Converter").slice(0, 80);
  const candidates = all("revisions").filter((r) => !r.view && /\.wire$/i.test(r.src.label) && convertible(r));
  const nowMs = Date.now();
  const job = candidates.find((r) => {
    const claimedAt = new Date(r.conversionClaim?.at || 0).getTime();
    return !r.conversionClaim || nowMs - claimedAt > 15 * 60 * 1000;
  });
  if (!job) return res.status(204).end();
  putDoc("revisions", job.id, { ...job, conversionClaim: { worker, at: now() }, previewStatus: "转换节点处理中", previewMeta: { type: "转换中", sourceHash: job.src.hash || null, worker } });
  res.json({ id: job.id, project: job.project, filename: job.src.label, hash: job.src.hash || null });
});
app.get("/api/converter/jobs/:id/source", (req, res) => {
  const r = getDoc("revisions", req.params.id);
  if (!convertible(r) || !/\.wire$/i.test(r.src.label)) return res.sendStatus(404);
  const physical = fs.existsSync(path.join(filesDir, r.src.file)) ? path.join(filesDir, r.src.file) : path.join(dir, r.src.file);
  res.download(path.relative(dir, physical), r.src.label, { root: dir });
});
app.post("/api/converter/jobs/:id/complete", async (req, res) => {
  const r = getDoc("revisions", req.params.id), upload = getDoc("uploads", req.body?.uploadId);
  if (!convertible(r) || r.view || !r.conversionClaim || !/\.wire$/i.test(r.src.label) || !upload?.completed || upload.purpose !== "preview" || upload.project !== r.project) return res.status(400).send("转换结果或任务无效");
  const view = { file: upload.file, label: upload.filename, size: upload.size, hash: upload.hash, sourceHash: r.src.hash || null };
  putDoc("revisions", r.id, { ...r, view, previewStatus: "已生成 OBJ 预览", conversionClaim: null,
    previewMeta: { type: "自动转换", method: req.body?.method || "Alias AlToObj", sourceHash: r.src.hash || null, generatedAt: now(), verified: true, worker: r.conversionClaim?.worker || "转换节点" } });
  log(req, "转换节点回传预览", { actorName: r.conversionClaim?.worker || "转换节点", project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id, hash: upload.hash });
  res.json({ ok: true });
});

function createRevision(req, body) {
  const { project, code, name, type, note, base = 0, srcUploadId, viewUploadId,
    upstreamIds = [], system, variant = "通用", assemblyPath = "" } = body || {};
  if (!safe(project) || !safe(code) || !safe(name) || !safe(system || "未分类") || !["CAS", "工程", "A面"].includes(type) || !safeNote(note) || !canEdit(req.user, project))
    return { status: 403, message: "字段无效或没有上传权限" };
  const srcUpload = getDoc("uploads", srcUploadId), viewUpload = viewUploadId ? getDoc("uploads", viewUploadId) : null;
  if (!srcUpload?.completed || srcUpload.userId !== req.user.id || srcUpload.purpose !== "source" || srcUpload.project !== project) return { status: 400, message: "源文件尚未完成上传" };
  if (viewUploadId && (!viewUpload?.completed || viewUpload.userId !== req.user.id || viewUpload.purpose !== "preview" || viewUpload.project !== project)) return { status: 400, message: "预览文件尚未完成上传" };
  const catalog = all("revisions");
  const history = catalog.filter((r) => r.project === project && r.code === code && r.type === type);
  const old = history[0];
  const newProject = !catalog.some((r) => r.project === project);
  if (old?.status === "待评审") return { status: 409, message: "该零件已有待评审版本，请等待管理员处理" };
  const visibleBase = history.find(r => canReadRevision(req.user, r));
  if ((visibleBase?.id || 0) !== Number(base)) return { status: 409, message: "版本已变化或编号已存在，请刷新后从该零件升版" };
  const validUpstream = [...new Set((Array.isArray(upstreamIds) ? upstreamIds : []).map(Number))];
  if (validUpstream.some(id => !catalog.some(r => r.id === id && r.project === project && r.status === "已发布")))
    return { status: 400, message: "只能引用本项目已发布的版本" };
  const transform = {
    position: finiteVec(body.transform?.position) ? body.transform.position.map(Number) : [0, 0, 0],
    rotation: finiteVec(body.transform?.rotation) ? body.transform.rotation.map(Number) : [0, 0, 0],
  };
  const src = { file: srcUpload.file, label: srcUpload.filename, size: srcUpload.size, hash: srcUpload.hash };
  const view = viewUpload && { file: viewUpload.file, label: viewUpload.filename, size: viewUpload.size, hash: viewUpload.hash, sourceHash: src.hash };
  const direct = previewExt.test(src.label);
  const result = add("revisions", {
    project, code, name, type, note: note.trim(), author: req.user.name, authorId: req.user.id, authorDept: req.user.department, src, view,
    previewStatus: view ? "已附预览件" : direct ? "源文件可直接预览" : /\.wire$/i.test(src.label) ? "等待 WIRE 转换" : "缺少预览件",
    previewMeta: view ? { type: "附带预览件", sourceHash: src.hash, verified: false } : null,
    v: (old?.v || 0) + 1, time: now(), status: "待评审", locked: false,
    system: system || "未分类", variant: safe(variant) ? variant : "通用", assemblyPath: String(assemblyPath || "").slice(0, 180), transform,
  });
  const id = Number(result.lastInsertRowid);
  for (const toId of validUpstream)
    db.prepare("INSERT OR IGNORE INTO revision_links(from_id,to_id,relation,created_by,created_at) VALUES(?,?,?,?,?)").run(id, toId, "基于", req.user.id, now());
  if (newProject) db.prepare("INSERT OR IGNORE INTO project_members(project,user_id,role,created_at) VALUES(?,?,?,?)").run(project, req.user.id, "manager", now());
  log(req, "上传新版本", { project, code, type, revision: (old?.v || 0) + 1, revisionId: id, hash: src.hash });
  const created = getDoc("revisions", id); previewWire(created);
  return { status: 200, revision: created };
}
app.post(["/publish", "/api/publish"], (req, res) => {
  const result = createRevision(req, req.body);
  if (result.status !== 200) return res.status(result.status).send(result.message);
  res.json({ ok: true, id: result.revision.id });
});

// A withdrawn submission retains its version number. Restoring a file never queues a review.
app.get("/api/recycle-bin", (req, res) => {
  const items = all("revisions").filter(r => r.trashedAt && ownsSubmission(req.user, r))
    .map(({ id, project, name, code, type, v, src, status, trashedAt }) =>
      ({ id, project, name, code, type, v, filename: src.label, status, trashedAt }));
  res.json({ items });
});
app.post("/api/revisions/:id/submission", (req, res) => {
  const r = getDoc("revisions", req.params.id);
  if (!ownsSubmission(req.user, r)) return res.sendStatus(403);
  const action = req.body?.action;
  if (r.locked || r.status === "已发布") return res.status(409).send("已发布或锁定的版本不能撤回或删除");
  const at = now();
  let operation;
  if (action === "withdraw" && !r.trashedAt && r.status === "待评审") {
    operation = "撤回提交";
    Object.assign(r, { status: "已撤回", withdrawnAt: at, withdrawnBy: req.user.name });
  } else if (action === "trash" && !r.trashedAt && ["已撤回", "已退回"].includes(r.status)) {
    operation = "移入回收站";
    r.trashedAt = at;
  } else if (action === "restore" && r.trashedAt && ["已撤回", "已退回"].includes(r.status)) {
    operation = "恢复版本";
    delete r.trashedAt;
  } else return res.status(409).send("版本状态已变化，请刷新后重试");
  putDoc("revisions", r.id, r);
  log(req, operation, { project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id });
  res.json({ ok: true });
});
app.post("/review/:id", (req, res) => {
  const r = getDoc("revisions", req.params.id), { status, note = "", baseReview } = req.body || {};
  if (req.user.role !== "admin") return res.status(403).send("只有系统管理员可以批准发布或退回");
  if (!r) return res.sendStatus(404);
  if (r.trashedAt || r.status !== "待评审" || !isHead(r)) return res.status(409).send("评审已被更新，请刷新后重新打开评审。");
  if (r.locked) return res.status(409).send("该版本已锁定，请先由项目负责人解锁");
  if (!["已发布", "已退回"].includes(status) || typeof note !== "string" || note.length > 1000) return res.status(400).send("请检查评审状态和说明");
  if (status === "已退回" && !note.trim()) return res.status(400).send("请输入退回原因");
  if (baseReview !== undefined && baseReview !== (r.reviewedAt || "")) return res.status(409).send("评审已被更新，请刷新后重新打开评审。");
  const revisedAt = now(), doc = { ...r, status, reviewer: req.user.name, reviewerId: req.user.id, reviewNote: String(note), reviewedAt: revisedAt };
  if (status === "已发布") doc.releasedAt = revisedAt;
  putDoc("revisions", r.id, doc);
  log(req, "更新评审状态", { project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id, previousStatus: r.status, note: String(note), status });
  res.json({ ok: true });
});
app.post("/api/revisions/:id/lock", (req, res) => {
  const r = getDoc("revisions", req.params.id), locked = Boolean(req.body?.locked);
  if (!canReadRevision(req.user, r) || !canManage(req.user, r.project)) return res.status(403).send("只有项目负责人可以锁定或解锁");
  if (locked && r.status !== "已发布") return res.status(409).send("只能锁定已发布版本");
  putDoc("revisions", r.id, { ...r, locked, lockedAt: locked ? now() : null, lockedBy: locked ? req.user.name : null });
  log(req, locked ? "锁定版本" : "解锁版本", { project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id });
  res.json({ ok: true, locked });
});
app.post("/api/revisions/:id/links", (req, res) => {
  const r = getDoc("revisions", req.params.id);
  if (!canReadRevision(req.user, r) || !canEdit(req.user, r.project)) return res.status(403).send("没有编辑权限");
  if (r.locked || r.status !== "待评审") return res.status(409).send("请通过升版修改上游依据");
  const ids = [...new Set((Array.isArray(req.body?.upstreamIds) ? req.body.upstreamIds : []).map(Number))];
  const allowed = new Set(all("revisions").filter(x => x.id !== r.id && x.project === r.project && x.status === "已发布").map(x => x.id));
  if (ids.some(id => !allowed.has(id))) return res.status(400).send("只能引用本项目已发布的版本");
  db.prepare("DELETE FROM revision_links WHERE from_id=? AND relation='基于'").run(r.id);
  for (const toId of ids) db.prepare("INSERT OR IGNORE INTO revision_links(from_id,to_id,relation,created_by,created_at) VALUES(?,?,?,?,?)").run(r.id, toId, "基于", req.user.id, now());
  log(req, "更新工程引用", { project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id, count: ids.length });
  res.json({ ok: true, count: ids.length });
});

app.get("/api/deliveries", (req, res) => res.json({ items: all("deliveries").filter((d) => canAccessProject(req.user, d.project) && (req.user.role === "admin" || canManage(req.user, d.project) || d.senderId === req.user.id || d.recipientId === req.user.id)) }));
app.post("/api/deliveries", (req, res) => {
  const { project, title, recipientId, note, dueAt = null, ids } = req.body || {};
  if (!safe(project) || !canAccessProject(req.user, project) || !["admin", "manager", "editor", "reviewer"].includes(memberRole(req.user, project)) || !safe(title) || !safeNote(note)) return res.status(400).send("请检查交付信息或权限");
  const recipient = db.prepare("SELECT * FROM users WHERE id=? AND active=1").get(Number(recipientId));
  if (!recipient) return res.status(400).send("接收人不存在");
  if (!canAccessProject(recipient, project)) return res.status(400).send("接收人尚未加入该项目，请先由项目负责人添加成员");
  const revisionIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number))];
  if (!revisionIds.length) return res.status(400).send("请至少选择一个零件版本");
  const revisions = revisionIds.map((id) => getDoc("revisions", id));
  if (revisions.some((r) => !r || r.project !== project || r.status !== "已发布")) return res.status(400).send("正式交付只能包含当前项目的已发布版本");
  const items = revisions.map((r) => ({ id: r.id, code: r.code, name: r.name, type: r.type, v: r.v, system: r.system || "未分类", variant: r.variant || "通用", sourceLabel: r.src.label, sourceHash: r.src.hash || null, previewLabel: r.view?.label || null, previewHash: r.view?.hash || null }));
  const base = { project, title, senderId: req.user.id, senderName: req.user.name, recipientId: recipient.id, recipientName: recipient.name, recipientDepartment: recipient.department, note, dueAt: dueAt ? String(dueAt).slice(0, 40) : null, items, state: "待确认", createdAt: now(), updatedAt: now(), history: [{ state: "待确认", byName: req.user.name, at: now(), note }] };
  base.packageHash = sha256(JSON.stringify({ project, title, senderId: req.user.id, recipientId: recipient.id, items }));
  const id = Number(add("deliveries", base).lastInsertRowid);
  log(req, "发起正式交付", { project, deliveryId: id, title, recipient: recipient.name, count: items.length, hash: base.packageHash });
  res.json({ ok: true, id, packageHash: base.packageHash });
});
app.post("/api/deliveries/:id/respond", (req, res) => {
  const delivery = getDoc("deliveries", req.params.id), decision = req.body?.decision;
  if (!delivery || delivery.recipientId !== req.user.id) return res.status(403).send("只有指定接收人可以确认");
  if (delivery.state !== "待确认" || !["accepted", "rejected"].includes(decision)) return res.status(409).send("交付单已处理");
  const note = String(req.body?.note || "").slice(0, 1000);
  if (decision === "rejected" && !note.trim()) return res.status(400).send("退回时请填写原因");
  const state = decision === "accepted" ? "已采用" : "已退回", at = now();
  putDoc("deliveries", delivery.id, { ...delivery, state, updatedAt: at,
    ...(decision === "accepted" ? { acceptedAt: at, acceptNote: note } : { rejectedAt: at, rejectNote: note }),
    history: [...delivery.history, { state, byName: req.user.name, at, note }] });
  log(req, decision === "accepted" ? "确认采用交付包" : "退回交付包", { project: delivery.project, deliveryId: delivery.id, title: delivery.title, note });
  res.json({ ok: true, state });
});
app.post("/api/deliveries/:id/withdraw", (req, res) => {
  const delivery = getDoc("deliveries", req.params.id);
  if (!delivery || (delivery.senderId !== req.user.id && !canManage(req.user, delivery.project))) return res.status(403).send("没有权限撤回");
  if (delivery.state !== "待确认") return res.status(409).send("只有待确认的交付包可以撤回");
  const at = now(); putDoc("deliveries", delivery.id, { ...delivery, state: "已撤回", updatedAt: at, history: [...delivery.history, { state: "已撤回", byName: req.user.name, at, note: "" }] });
  log(req, "撤回交付包", { project: delivery.project, deliveryId: delivery.id, title: delivery.title });
  res.json({ ok: true });
});

app.get("/api/annotations", (req, res) => {
  const r = getDoc("revisions", Number(req.query.revisionId));
  if (!canReadRevision(req.user, r)) return res.sendStatus(404);
  res.json({ items: all("annotations").filter((a) => a.revisionId === r.id) });
});
app.post("/api/annotations", (req, res) => {
  const { revisionId, text, point = null } = req.body || {}, r = getDoc("revisions", revisionId);
  if (!canReadRevision(req.user, r) || !safeNote(text, 1000)) return res.status(400).send("请填写批注内容");
  if (point != null && !finiteVec(point)) return res.status(400).send("三维位置无效");
  const id = Number(add("annotations", { revisionId: r.id, project: r.project, code: r.code, type: r.type, revision: r.v, authorId: req.user.id, author: req.user.name, text, point: point?.map(Number) || null, state: "待处理", createdAt: now(), closedAt: null }).lastInsertRowid);
  log(req, "添加三维批注", { project: r.project, code: r.code, type: r.type, revision: r.v, revisionId: r.id, annotationId: id });
  res.json({ ok: true, id });
});
app.post("/api/annotations/:id/close", (req, res) => {
  const a = getDoc("annotations", req.params.id);
  if (!a || !canReadRevision(req.user, getDoc("revisions", a.revisionId))) return res.sendStatus(404);
  if (a.authorId !== req.user.id && !canReview(req.user, a.project)) return res.status(403).send("没有关闭权限");
  putDoc("annotations", a.id, { ...a, state: "已关闭", closedAt: now(), closedBy: req.user.name });
  log(req, "关闭批注", { project: a.project, code: a.code, type: a.type, revision: a.revision, revisionId: a.revisionId, annotationId: a.id });
  res.json({ ok: true });
});

app.get("/api/subscriptions", (req, res) => res.json({ items: db.prepare("SELECT * FROM subscriptions WHERE user_id=?").all(req.user.id) }));
app.post("/api/subscriptions/toggle", (req, res) => {
  const { project, code, type } = req.body || {}, history = accessibleRows(req.user).filter((r) => r.project === project && r.code === code && r.type === type);
  if (!history.length) return res.sendStatus(404);
  const latest = history.find(r => r.status === "已发布");
  const existing = db.prepare("SELECT 1 FROM subscriptions WHERE user_id=? AND project=? AND code=? AND type=?").get(req.user.id, project, code, type);
  if (existing) db.prepare("DELETE FROM subscriptions WHERE user_id=? AND project=? AND code=? AND type=?").run(req.user.id, project, code, type);
  else db.prepare("INSERT INTO subscriptions(user_id,project,code,type,created_at,seen_revision_id) VALUES(?,?,?,?,?,?)").run(req.user.id, project, code, type, now(), latest?.id || 0);
  res.json({ subscribed: !existing });
});
app.post("/api/subscriptions/seen", (req, res) => {
  const { project, code, type, revisionId } = req.body || {};
  db.prepare("UPDATE subscriptions SET seen_revision_id=? WHERE user_id=? AND project=? AND code=? AND type=?").run(Number(revisionId) || 0, req.user.id, project, code, type);
  res.json({ ok: true });
});

app.get("/api/inbox", (req, res) => {
  const rows = accessibleRows(req.user), heads = revisionHeads(rows), items = [];
  const publishedHeads = revisionHeads(rows.filter((r) => r.status === "已发布"));
  for (const d of all("deliveries")) {
    if (d.recipientId === req.user.id && d.state === "待确认") items.push({ type: "delivery", at: d.createdAt, deliveryId: d.id, title: d.title, project: d.project, senderName: d.senderName, count: d.items.length, note: d.note });
    if (d.senderId === req.user.id && d.state === "已退回") items.push({ type: "returned", at: d.rejectedAt || d.updatedAt, deliveryId: d.id, title: d.title, project: d.project, recipientName: d.recipientName, count: d.items.length, note: d.rejectNote || "" });
  }
  for (const r of rows.filter((x) => x.status === "待评审")) {
    if (req.user.role === "admin" && heads.get(`${r.project}|${r.code}|${r.type}`)?.id === r.id) items.push({ type: "review", at: r.time, revisionId: r.id, project: r.project, code: r.code, dataType: r.type, v: r.v, name: r.name, author: r.author });
  }
  const links = db.prepare("SELECT * FROM revision_links").all();
  for (const r of rows) {
    if (heads.get(`${r.project}|${r.code}|${r.type}`)?.id !== r.id || r.authorId !== req.user.id) continue;
    for (const link of links.filter((l) => l.from_id === r.id)) {
      const upstream = getDoc("revisions", link.to_id), head = upstream && publishedHeads.get(`${upstream.project}|${upstream.code}|${upstream.type}`);
      if (upstream && head && head.id !== upstream.id) items.push({ type: "upstream", at: head.time, revisionId: r.id, upstreamId: head.id, project: r.project, code: r.code, dataType: r.type, v: r.v, name: r.name, upstreamName: upstream.name, upstreamType: upstream.type, upstreamOldV: upstream.v, upstreamNewV: head.v });
    }
  }
  for (const s of db.prepare("SELECT * FROM subscriptions WHERE user_id=?").all(req.user.id)) {
    const head = publishedHeads.get(`${s.project}|${s.code}|${s.type}`);
    if (head && head.id !== s.seen_revision_id) items.push({ type: "subscription", at: head.time, revisionId: head.id, project: s.project, code: s.code, dataType: s.type, v: head.v, name: head.name, status: head.status });
  }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  res.json({ items });
});

app.get("/api/users", (req, res) => {
  const rows = db.prepare("SELECT id,username,email,name,department,role,active,status,must_change_password,created_at,approved_at,registration_note FROM users ORDER BY id").all();
  if (req.user.role !== "admin") return res.json({ items: rows.filter((u) => u.active && u.status === "active").map(({ id, name, department, role }) => ({ id, name, department, role })) });
  res.json({ items: rows });
});
app.get("/api/admin/reviews", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const pending = revisionHeads(all("revisions"));
  res.json({
    items: [...pending.values()].filter(r => r.status === "待评审")
      .sort((a, b) => String(b.time).localeCompare(String(a.time)))
      .map((r) => ({
        id: r.id,
        project: r.project,
        code: r.code,
        name: r.name,
        type: r.type,
        v: r.v,
        author: r.author,
        department: r.authorDept || "",
        note: r.note,
        time: r.time,
        locked: r.locked, reviewedAt: r.reviewedAt || "",
        previewStatus: r.previewStatus || "",
      })),
  });
});
app.get("/api/admin/storage", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  res.json({ database: path.join(dir, "catalog.db"), files: filesDir });
});
app.post("/api/users", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const { username, name, department = "未分配", role = "editor", password } = req.body || {};
  const email = String(req.body?.email || `${username}@local`).trim().toLowerCase();
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username || "") || !safe(name || "") || !safe(department || "") || !["admin", "editor", "reviewer", "viewer"].includes(role) || String(password || "").length < 8) return res.status(400).send("账号信息或密码不符合要求");
  try {
    const id = Number(db.prepare("INSERT INTO users(username,email,name,department,role,password_hash,active,created_at,status,must_change_password) VALUES(?,?,?,?,?,?,?,?,?,?)").run(username, email, name, department, role, hashPassword(password), 1, now(), "active", 0).lastInsertRowid);
    log(req, "创建成员账号", { username, name, role }); res.json({ ok: true, id });
  } catch { res.status(409).send("账号已存在"); }
});
app.patch("/api/users/:id", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id));
  if (!user) return res.sendStatus(404);
  if (req.body?.password && String(req.body.password).length < 8) return res.status(400).send("密码至少 8 位");
  const role = ["admin", "editor", "reviewer", "viewer"].includes(req.body?.role) ? req.body.role : user.role;
  const active = req.body?.active === undefined ? user.active : Number(Boolean(req.body.active));
  if (user.id === req.user.id && !active) return res.status(400).send("不能停用当前账号");
  const status = active ? "active" : "disabled";
  db.prepare("UPDATE users SET role=?,active=?,status=? WHERE id=?").run(role, active, status, user.id);
  if (req.body?.password) {
    db.prepare("UPDATE users SET password_hash=?,must_change_password=1 WHERE id=?").run(hashPassword(req.body.password), user.id);
    db.prepare("DELETE FROM sessions WHERE user_id=?").run(user.id);
  }
  log(req, "修改成员账号", { username: user.username, role, active: !!active }); res.json({ ok: true });
});
app.post("/api/users/:id/approve", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id));
  if (!user) return res.sendStatus(404);
  const role = ["admin", "editor", "reviewer", "viewer"].includes(req.body?.role) ? req.body.role : user.role || "editor";
  db.prepare("UPDATE users SET role=?,active=1,status='active',approved_at=?,approved_by=?,registration_note=? WHERE id=?")
    .run(role, now(), req.user.id, String(req.body?.note || "").slice(0, 500), user.id);
  log(req, "批准成员注册", { username: user.username, email: user.email, name: user.name, role });
  res.json({ ok: true });
});
app.post("/api/users/:id/reject", (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id));
  if (!user) return res.sendStatus(404);
  db.prepare("UPDATE users SET active=0,status='rejected',registration_note=? WHERE id=?")
    .run(String(req.body?.note || "管理员未批准该注册申请").slice(0, 500), user.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(user.id);
  log(req, "拒绝成员注册", { username: user.username, email: user.email, name: user.name, note: String(req.body?.note || "").slice(0, 500) });
  res.json({ ok: true });
});
app.get("/api/projects/:project/members", (req, res) => {
  if (!canManage(req.user, req.params.project)) return res.sendStatus(403);
  res.json({ items: db.prepare("SELECT pm.user_id,pm.role,u.name,u.department FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project=?").all(req.params.project) });
});
app.post("/api/projects/:project/members", (req, res) => {
  if (!canManage(req.user, req.params.project)) return res.sendStatus(403);
  const { userId, role } = req.body || {};
  if (!["manager", "editor", "reviewer", "viewer"].includes(role) || !db.prepare("SELECT 1 FROM users WHERE id=?").get(Number(userId))) return res.status(400).send("成员或项目角色无效");
  db.prepare("INSERT INTO project_members(project,user_id,role,created_at) VALUES(?,?,?,?) ON CONFLICT(project,user_id) DO UPDATE SET role=excluded.role").run(req.params.project, Number(userId), role, now());
  log(req, "设置项目成员", { project: req.params.project, userId: Number(userId), role }); res.json({ ok: true });
});
app.delete("/api/projects/:project/members/:userId", (req, res) => {
  if (!canManage(req.user, req.params.project)) return res.sendStatus(403);
  db.prepare("DELETE FROM project_members WHERE project=? AND user_id=?").run(req.params.project, Number(req.params.userId)); res.json({ ok: true });
});

function visibleActivity(user, rows) {
  const visible = new Set(rows.map(r => r.id));
  return all("activity").filter(x => user.role === "admin" || (x.project &&
    (x.revisionId ? visible.has(x.revisionId) : canAccessProject(user, x.project))));
}
app.get("/activity", (req, res) => {
  res.json({ items: visibleActivity(req.user, accessibleRows(req.user)).slice(0, 200) });
});
app.get("/api/health", (req, res) => {
  const rows = accessibleRows(req.user), heads = [...revisionHeads(rows).values()];
  res.json({ totalParts: heads.length, totalRevisions: rows.length, pendingReview: heads.filter((r) => r.status === "待评审").length,
    rejected: heads.filter((r) => r.status === "已退回").length, missingPreview: heads.filter((r) => !r.view && !previewExt.test(r.src.label) && !/\.wire$/i.test(r.src.label)).length,
    missingHash: rows.filter((r) => !r.src.hash).length, pendingDeliveries: all("deliveries").filter((d) => canAccessProject(req.user, d.project) && d.state === "待确认").length,
    openIssues: all("annotations").filter((a) => a.state === "待处理" && rows.some(r => r.id === a.revisionId)).length,
    projects: new Set(rows.map((r) => r.project)).size, lastActivity: visibleActivity(req.user, rows)[0] || null });
});

const meshJobs = new Map();
app.post("/mesh/:id/:level", async (req, res) => {
  const r = getDoc("revisions", req.params.id), level = req.params.level;
  if (!canReadRevision(req.user, r) || !r.view || r.previewStatus !== "已生成 OBJ 预览" || !["fast", "fine"].includes(level)) return res.sendStatus(400);
  const file = path.join(dir, `preview-${r.id}-${level}.obj`);
  try {
    if (!fs.existsSync(file)) {
      if (!meshJobs.has(file)) meshJobs.set(file, convert(dir, r.src, level === "fine" ? 0.005 : 0.2).then((mesh) => fs.promises.rename(path.join(dir, mesh.file), file)).finally(() => meshJobs.delete(file)));
      await meshJobs.get(file);
    }
    res.download(path.relative(dir, file), path.basename(file), { root: dir });
  } catch { res.status(503).send("预览转换失败"); }
});

app.get("/file/:id/:kind", (req, res) => {
  const r = getDoc("revisions", req.params.id), kind = req.params.kind;
  if (!canReadRevision(req.user, r)) return res.sendStatus(404);
  const f = kind === "src" ? r.src : r.view || r.src;
  if (!f) return res.sendStatus(404);
  const previewing = req.query.preview === "1";
  if (!previewing && kind === "src" && !canSource(req.user, r.project)) return res.status(403).send("当前角色只能查看预览，不能下载源文件");
  const physical = fs.existsSync(path.join(filesDir, f.file)) ? path.join(filesDir, f.file) : path.join(dir, f.file);
  if (!fs.existsSync(physical)) return res.status(404).send("文件不存在");
  if (!previewing) log(req, "下载文件", { project: r.project, revisionId: r.id, code: r.code, type: r.type, revision: r.v, kind });
  res.download(path.relative(dir, physical), f.label, { root: dir });
});

app.get("/pack", (req, res) => {
  const ids = String(req.query.ids || "").split(",").map(Number), rows = ids.map((id) => getDoc("revisions", id)).filter(Boolean);
  if (!ids.length || rows.length !== ids.length || rows.some((r) => r.project !== rows[0].project || !canReadRevision(req.user, r) || !canSource(req.user, r.project))) return res.status(403).send("没有下载源文件的权限");
  const zip = archive("zip", { store: true, forceZip64: true });
  const manifest = { generatedAt: now(), project: rows[0].project, generatedBy: req.user.name,
    items: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, type: r.type, v: r.v, status: r.status, hash: r.src.hash || null, source: r.src.label, preview: r.view?.label || null })) };
  res.attachment(`AXIS三维数据中心-${rows[0].project}-${Date.now()}.zip`); zip.on("error", () => res.destroy()); zip.pipe(res);
  zip.append(JSON.stringify(manifest, null, 2), { name: "manifest.json" });
  for (const r of rows) for (const kind of ["src", "view"]) {
    const f = r[kind]; if (!f) continue;
    const physical = fs.existsSync(path.join(filesDir, f.file)) ? path.join(filesDir, f.file) : path.join(dir, f.file);
    if (fs.existsSync(physical)) zip.file(physical, { name: `${r.code}/${r.type}-V${r.v}/${kind}/${f.label}` });
  }
  log(req, "下载版本组合", { project: rows[0].project, count: rows.length }); zip.finalize();
});

app.post("/snap", (req, res) => {
  const { ids, name, section } = req.body || {};
  const vec = (x) => Array.isArray(x) && x.length === 3 && x.every((n) => Number.isFinite(n) && Math.abs(n) < 1e12);
  if (section != null && (!vec(section.normal) || !vec(section.origin) || Math.abs(Math.hypot(...section.normal) - 1) > 1e-6 || typeof section.flipped !== "boolean")) return res.status(400).send("剖面参数无效");
  const revisions = Array.isArray(ids) ? ids.map((id) => getDoc("revisions", id)).filter(Boolean) : [];
  if (!safe(name) || revisions.length !== new Set(ids).size || !revisions.length || revisions.some((r) => r.project !== revisions[0].project || !canReadRevision(req.user, r))) return res.sendStatus(400);
  const id = Number(add("snaps", { ids, name, section: section ? { origin: section.origin, normal: section.normal, flipped: section.flipped } : null, time: now(), project: revisions[0].project, createdBy: req.user.name }).lastInsertRowid);
  log(req, "保存装配视图", { project: revisions[0].project, name, count: ids.length }); res.json({ ok: true, id });
});

app.get("/api/admin/backup", async (req, res) => {
  if (req.user.role !== "admin") return res.sendStatus(403);
  const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "axis-backup-")), snapshot = path.join(temp, "catalog.db");
  try {
    db.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    res.attachment(`AXIS三维数据中心-备份-${new Date().toISOString().replaceAll(":", "-")}.zip`);
    const zip = archive("zip", { zlib: { level: 6 } });
    zip.on("error", () => res.destroy());
    zip.on("close", () => fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {}));
    zip.pipe(res); zip.file(snapshot, { name: "catalog.db" });
    zip.append(`AXIS三维数据中心完整备份\n© 胸口睡大石\n时间: ${now()}\n恢复：停止服务，将 catalog.db 和 files 目录放回 TRIAL_DIR 后重新启动。\n`, { name: "恢复说明.txt" });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "catalog.db" || entry.name.startsWith("catalog.db-") || entry.name === "uploads" || entry.name === "tmp") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) zip.directory(full, entry.name); else zip.file(full, { name: entry.name });
    }
    log(req, "下载完整备份"); zip.finalize();
  } catch (error) {
    await fs.promises.rm(temp, { recursive: true, force: true }).catch(() => {});
    if (!res.headersSent) res.status(500).send("备份生成失败：" + error.message);
  }
});

if (workerData?.installation) {
  const { registerUpdates } = await import(pathToFileURL(path.join(installation, "updates.mjs")));
  registerUpdates(app, workerData, log, (release) => {
    maintenance = true;
    server.close(async () => {
      while (pending.size) await new Promise(resolve => setTimeout(resolve, 500));
      db.close();
      parentPort.postMessage({ release });
    });
  });
  parentPort.on("message", msg => {
    if (msg === "activate") {
      maintenance = false;
      all("revisions").forEach(previewWire);
    }
  });
}
export const server = app.listen(port, bind);
await new Promise((resolve, reject) => {
  server.once("listening", resolve); server.once("error", reject);
});
port = server.address().port;
if (workerData?.installation) parentPort.postMessage({ ready: port });
else console.log(`http://${bind}:${port}`);
