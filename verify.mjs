import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { unzipSync } from "fflate";
import assert from "node:assert/strict";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "axis-team-"));
const server = spawn(process.execPath, ["server.mjs"], {
  env: { ...process.env, PORT: "0", HOST: "127.0.0.1", TRIAL_DIR: dir, ALLOW_ANY_HOST: "0", AXIS_WORKER_TOKEN: "test-worker-token" },
});
server.stderr.pipe(process.stderr);
class Client {
  constructor() { this.cookie = ""; }
  async request(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (this.cookie) headers.Cookie = this.cookie;
    if (options.json !== undefined) { headers["Content-Type"] = "application/json"; options.body = JSON.stringify(options.json); }
    const response = await fetch(url, { ...options, headers, redirect: options.redirect || "follow" });
    const cookie = response.headers.get("set-cookie");
    if (cookie) this.cookie = cookie.split(";")[0];
    return response;
  }
  async json(url, options = {}) {
    const response = await this.request(url, options);
    if (!response.ok) throw Error(`${response.status} ${await response.text()}`);
    return response.json();
  }
}
const sha256 = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
async function upload(client, url, project, filename, buffer, purpose) {
  const init = await client.json(url + "/api/uploads", { method: "POST", json: { project, filename, size: buffer.length, purpose } });
  for (let index = 0; index < init.count; index++) {
    const part = buffer.subarray(index * init.chunkSize, Math.min(buffer.length, (index + 1) * init.chunkSize));
    const response = await client.request(`${url}/api/uploads/${init.id}/chunks/${index}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: part });
    assert.equal(response.status, 200);
  }
  return (await client.json(`${url}/api/uploads/${init.id}/complete`, { method: "POST" })).upload;
}
fs.mkdirSync(".taste-skill/axis-tree",{recursive:true});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    server.stdout.once("data", (chunk) => resolve(chunk.toString().trim()));
    server.once("exit", () => reject(new Error("测试服务启动失败")));
  });
  const guest = new Client();
  assert.equal((await guest.request(url + "/catalog")).status, 401);
  assert.equal((await guest.request(url + "/", { redirect: "manual" })).status, 302);
  const initialStatus = await guest.json(url + "/api/auth/status");
  assert.equal(initialStatus.defaultAdminPending, true);
  assert.equal(initialStatus.allowRegistration, true);
  const admin = new Client();
  const defaultLogin = await admin.json(url + "/api/auth/login", { method: "POST", json: { username: "admin", password: "admin" } });
  assert.equal(defaultLogin.user.role, "admin");
  assert.equal(defaultLogin.user.mustChangePassword, true);
  const blockedRoot = await admin.request(url + "/", { redirect: "manual" });
  assert.equal(blockedRoot.status, 302);
  assert.match(blockedRoot.headers.get("location"), /password\.html/);
  assert.equal((await admin.request(url + "/catalog")).status, 428);
  const changed = await admin.json(url + "/api/auth/change-password", { method: "POST", json: { currentPassword: "admin", newPassword: "AdminPass123" } });
  assert.equal(changed.user.mustChangePassword, false);

  let catalog = await admin.json(url + "/catalog");
  assert.equal(catalog.rows.length, 23);
  assert.equal(catalog.rows.filter((r) => r.project === "A01 演示车型").length, 12);
  const gullwing = catalog.rows.filter((r) => r.project === "300 SL Gullwing");
  assert.equal(gullwing.length, 11);
  assert(gullwing.every((r) => r.demo === "300sl" && r.status === "已发布" && r.src.label.endsWith(".glb")));
  for (const row of gullwing) {
    const file = fs.readFileSync(path.join(dir, "files", row.src.file));
    assert.equal(file.toString("ascii", 0, 4), "glTF");
    assert.equal(file.readUInt32LE(8), file.length);
    assert.equal(sha256(file), row.src.hash);
  }
  assert.equal(new Set(catalog.rows.filter((r) => r.project === "A01 演示车型").map((r) => r.project + r.code + r.type)).size, 9);
  const project = "A01 演示车型";
  const createdUsers = {};
  for (const [username, name, department, role] of [
    ["designer", "设计师", "造型设计", "editor"], ["engineer", "工程师", "工程部", "editor"],
    ["reviewer", "评审员", "研发质量", "reviewer"], ["viewer", "只读访客", "项目管理", "viewer"],
    ["outsider", "未授权人员", "外部", "editor"],
  ]) {
    const email = `${username}@example.com`;
    const result = await guest.json(url + "/api/auth/register", { method: "POST", json: { email, name, department, password: "TestPass123" } });
    createdUsers[username] = result.id;
    const pending = new Client(), pendingLogin = await pending.request(url + "/api/auth/login", { method: "POST", json: { username: email, password: "TestPass123" } });
    assert.equal(pendingLogin.status, 403);
    assert.match(await pendingLogin.text(), /等待管理员批准/);
    await admin.json(`${url}/api/users/${result.id}/approve`, { method: "POST", json: { role } });
  }
  for (const [username, role] of [["designer", "editor"], ["engineer", "editor"], ["reviewer", "reviewer"], ["viewer", "viewer"]]) {
    await admin.json(`${url}/api/projects/${encodeURIComponent(project)}/members`, { method: "POST", json: { userId: createdUsers[username], role } });
    await admin.json(`${url}/api/projects/${encodeURIComponent("300 SL Gullwing")}/members`, { method: "POST", json: { userId: createdUsers[username], role } });
  }
  const login = async (username) => {
    const client = new Client();
    await client.json(url + "/api/auth/login", { method: "POST", json: { username: `${username}@example.com`, password: "TestPass123" } });
    return client;
  };
  const designer = await login("designer"), engineer = await login("engineer"), reviewer = await login("reviewer"), viewer = await login("viewer"), outsider = await login("outsider");
  assert.equal((await outsider.json(url + "/catalog")).rows.length, 0);
  const viewerCatalog = await viewer.json(url + "/catalog");
  const directPart = viewerCatalog.rows.find((r) => r.code === "A01-001");
  assert.equal((await viewer.request(`${url}/file/${directPart.id}/src`)).status, 403);
  assert.equal((await viewer.request(`${url}/file/${directPart.id}/view?preview=1`)).status, 200);

  const target = catalog.rows.find((r) => r.code === "A01-004" && r.type === "CAS");
  const original = fs.readFileSync(path.join(dir, target.src.file));
  const large = Buffer.concat([original, Buffer.from("\n# " + "x".repeat(8 * 1024 * 1024) + "\n")]);
  const init = await designer.json(url + "/api/uploads", { method: "POST", json: { project, filename: "A01-004-large.obj", size: large.length, purpose: "source" } });
  assert.equal(init.count, 2);
  const lastChunk = large.subarray(init.chunkSize);
  await designer.request(`${url}/api/uploads/${init.id}/chunks/1`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: lastChunk });
  assert.deepEqual((await designer.json(`${url}/api/uploads/${init.id}`)).received, [1]);
  await designer.request(`${url}/api/uploads/${init.id}/chunks/0`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: large.subarray(0, init.chunkSize) });
  const completed = (await designer.json(`${url}/api/uploads/${init.id}/complete`, { method: "POST" })).upload;
  assert.equal(completed.hash, sha256(large));
  const publishedCAS = await designer.json(url + "/api/publish", { method: "POST", json: {
    project, code: target.code, name: target.name, type: "CAS", note: "调整外观面并验证分片与引用", base: target.id,
    srcUploadId: completed.id, system: "外覆盖件", variant: "高配", assemblyPath: "整车/前舱/保险杠", transform: { position: [10, 20, 30], rotation: [0, 2, 0] },
  } });
  catalog = await designer.json(url + "/catalog");
  const newCAS = catalog.rows.find((r) => r.id === publishedCAS.id);
  assert.equal(newCAS.author, "设计师");
  assert.equal(newCAS.src.hash, sha256(large));
  assert.deepEqual(newCAS.transform.position, [10, 20, 30]);
  assert.equal((await designer.request(`${url}/review/${newCAS.id}`, { method: "POST", json: { status: "已发布", note: "自审" } })).status, 403);
  const review = (client,id,status="已发布",note="") => client.request(`${url}/review/${id}`,{method:"POST",json:{status,note}});
  const submission = (client,id,action) => client.request(`${url}/api/revisions/${id}/submission`,{method:"POST",json:{action}});
  await admin.json(`${url}/api/projects/${encodeURIComponent(project)}/members`, {method:"POST",json:{userId:createdUsers.engineer,role:"manager"}});
  for (const client of [engineer, reviewer, viewer]) {
    assert.equal((await review(client,newCAS.id)).status,403);
    assert.equal((await client.request(url+"/api/admin/reviews")).status,403);
    assert.equal((await client.request(url+"/api/admin/storage")).status,403);
    assert(!(await client.json(url+"/catalog")).rows.some(x=>x.id===newCAS.id));
    assert(!(await client.json(url+"/activity")).items.some(x=>x.revisionId===newCAS.id));
    assert.equal((await client.request(`${url}/file/${newCAS.id}/src?preview=1`)).status,404);
    assert.equal((await client.request(`${url}/pack?ids=${newCAS.id}`)).status,403);
    assert.equal((await submission(client,newCAS.id,"withdraw")).status,403);
  }
  assert.equal((await admin.json(url+"/api/admin/storage")).database,path.join(dir,"catalog.db"));
  assert((await admin.json(url+"/api/admin/reviews")).items.some(x=>x.id===newCAS.id));
  assert.equal((await review(admin,newCAS.id,"已退回"," ")).status,400);
  assert.equal((await designer.request(url+"/api/publish",{method:"POST",json:{project,code:target.code,type:target.type,name:target.name,note:"重复提交",srcUploadId:completed.id,base:newCAS.id}})).status,409);
  await admin.json(`${url}/review/${newCAS.id}`, { method: "POST", json: { status: "已发布", note: "外观面确认通过", baseReview: "" } });
  await admin.json(`${url}/api/revisions/${newCAS.id}/lock`, { method: "POST", json: { locked: true } });
  assert.equal((await admin.request(`${url}/review/${newCAS.id}`, { method: "POST", json: { status: "已退回", note: "锁定测试" } })).status, 409);
  await admin.json(`${url}/api/revisions/${newCAS.id}/lock`, { method: "POST", json: { locked: false } });

  assert.equal((await submission(admin,newCAS.id,"trash")).status,409);
  assert.equal((await submission(designer,newCAS.id,"withdraw")).status,409);
  assert.equal((await review(admin,newCAS.id)).status,409);
  const correction = {project, code:"WRONG", name:"误传测试", type:"CAS", note:"误传", srcUploadId:completed.id, base:0};
  const wrong = await designer.json(url+"/api/publish",{method:"POST",json:correction});
  assert.equal((await submission(designer,wrong.id,"withdraw")).status,200);
  assert.equal((await review(admin,wrong.id)).status,409);
  assert.equal((await submission(designer,wrong.id,"trash")).status,200);
  assert(!(await engineer.json(url+"/api/recycle-bin")).items.some(x=>x.id===wrong.id));
  assert.equal((await submission(engineer,wrong.id,"restore")).status,403);
  const corrected = await designer.json(url+"/api/publish",{method:"POST",json:{...correction,note:"重新提交"}});
  assert.equal((await submission(designer,wrong.id,"restore")).status,200);
  assert.equal((await designer.json(url+"/catalog")).rows.find(x=>x.id===corrected.id).v,2);
  assert.equal((await submission(designer,wrong.id,"trash")).status,200);
  const smallBuffer = original;
  const engSource = await upload(engineer, url, project, "E-NEW.obj", smallBuffer, "source");
  const publishedENG = await engineer.json(url + "/api/publish", { method: "POST", json: {
    project, code: "E-NEW", name: "工程安装支架", type: "工程", note: "基于新 CAS 建立工程结构", base: 0,
    srcUploadId: engSource.id, upstreamIds: [newCAS.id], system: "车身结构",
  } });
  await admin.json(`${url}/review/${publishedENG.id}`, { method: "POST", json: { status: "已发布", note: "工程版通过" } });
  const casNextSource = await upload(designer, url, project, "A01-004-next.obj", smallBuffer, "source");
  const nextCAS = await designer.json(url + "/api/publish", { method: "POST", json: { project, code: target.code, name: target.name, type: "CAS", note: "上游再次调整", base: newCAS.id, srcUploadId: casNextSource.id, system: "外覆盖件", variant: "高配" } });
  await admin.json(`${url}/review/${nextCAS.id}`, { method: "POST", json: { status: "已发布", note: "上游新版确认发布" } });
  const engineerInbox = (await engineer.json(url + "/api/inbox")).items;
  assert(engineerInbox.some((x) => x.type === "upstream" && x.revisionId === publishedENG.id && x.upstreamId === nextCAS.id));

  const delivery = await designer.json(url + "/api/deliveries", { method: "POST", json: { project, title: "前保险杠外观面交付", recipientId: createdUsers.engineer, note: "请确认采用 V" + newCAS.v + " 用于工程深化", ids: [newCAS.id] } });
  assert.equal(delivery.packageHash.length, 64);
  assert.equal((await reviewer.request(`${url}/api/deliveries/${delivery.id}/respond`, { method: "POST", json: { decision: "accepted", note: "" } })).status, 403);
  await engineer.json(`${url}/api/deliveries/${delivery.id}/respond`, { method: "POST", json: { decision: "accepted", note: "已按此版采用" } });
  catalog = await admin.json(url + "/catalog");
  assert(catalog.rows.find((r) => r.id === newCAS.id).adoptions.some((x) => x.recipientName === "工程师" && x.title === "前保险杠外观面交付"));

  const noteResult = await engineer.json(url + "/api/annotations", { method: "POST", json: { revisionId: publishedENG.id, text: "安装点需要复核", point: [10.5, 20.5, 30.5] } });
  assert.equal((await engineer.json(`${url}/api/annotations?revisionId=${publishedENG.id}`)).items[0].point[0], 10.5);
  await engineer.json(`${url}/api/annotations/${noteResult.id}/close`, { method: "POST" });
  await viewer.json(url + "/api/subscriptions/toggle", { method: "POST", json: { project, code: "A01-001", type: "CAS" } });
  const firstPart = catalog.rows.find((r) => r.code === "A01-001" && r.type === "CAS");
  const watchSource = await upload(designer, url, project, "A01-001-watch.obj", smallBuffer, "source");
  const watched = await designer.json(url + "/api/publish", { method: "POST", json: { project, code: "A01-001", name: firstPart.name, type: "CAS", note: "关注通知测试", base: firstPart.id, srcUploadId: watchSource.id, system: "外覆盖件" } });
  assert(!(await viewer.json(url + "/api/inbox")).items.some(x=>x.type==="subscription"));
  assert.equal((await review(admin,watched.id)).status,200);
  assert((await viewer.json(url + "/api/inbox")).items.some((x) => x.type === "subscription" && x.code === "A01-001"));
  const wireSource = await upload(designer, url, project, "W-TEST.wire", Buffer.from("fake alias wire for queue validation"), "source");
  const wireRevision = await designer.json(url + "/api/publish", { method: "POST", json: { project, code: "W-TEST", name: "转换节点测试面", type: "CAS", note: "验证独立 Windows 转换节点队列", base: 0, srcUploadId: wireSource.id, system: "转换测试" } });
  assert.equal((await guest.request(url + "/api/converter/claim", { method: "POST", json: { worker: "unauthorised" } })).status, 401);
  const claimed = await (await designer.request(url + "/api/converter/claim", { method: "POST", headers: { "x-axis-worker-token": "test-worker-token" }, json: { worker: "test-converter" } })).json();
  assert.equal(claimed.id, wireRevision.id);
  assert.equal((await designer.request(`${url}/api/converter/jobs/${claimed.id}/source`, { headers: { "x-axis-worker-token": "test-worker-token" } })).status, 200);
  const previewUpload = await upload(designer, url, project, "W-TEST.obj", smallBuffer, "preview");
  await designer.json(`${url}/api/converter/jobs/${claimed.id}/complete`, { method: "POST", headers: { "x-axis-worker-token": "test-worker-token" }, json: { uploadId: previewUpload.id, method: "test worker" } });
  const converted = (await designer.json(url + "/catalog")).rows.find((r) => r.id === claimed.id);
  assert.equal(converted.previewMeta.verified, true);
  assert.equal(converted.view.sourceHash, converted.src.hash);
  const ranged = await viewer.request(`${url}/file/${directPart.id}/view?preview=1`, { headers: { Range: "bytes=0-9" } });
  assert.equal(ranged.status, 206);

  const backup = await admin.request(url + "/api/admin/backup");
  assert.equal(backup.status, 200);
  const archive = unzipSync(new Uint8Array(await backup.arrayBuffer()));
  assert(archive["catalog.db"]);
  assert(Object.keys(archive).some((name) => name.startsWith("files/") && !name.endsWith("/")));
  const activity = await admin.json(url + "/activity");
  assert(activity.items.some((x) => x.action === "上传新版本" && x.actorName === "设计师"));
  console.log("API: auth, roles, resumable hash uploads, review, links, delivery adoption, annotations, subscriptions, converter queue, range and backup OK");

  browser = await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-swiftshader"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", (error) => { console.error(error.stack); errors.push(error.message); });
  page.on("dialog", async (dialog) => {
    if (dialog.type() === "prompt" && dialog.message() === "请输入退回原因") return dialog.accept("需要重新核实");
    errors.push(dialog.message());
    await dialog.dismiss();
  });
  await page.goto(url);
  await page.waitForURL(/\/login\.html$/);
  await page.waitForSelector("#nameField", { state: "hidden" });
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [[390,844],[1000,620],[1366,768],[1440,900]]) {
    await page.setViewportSize({ width, height });
    const card = page.locator(".login-card");
    const bounds = await card.boundingBox();
    for (const lang of ["en","zh-CN"]) {
      await page.click("#language");
      assert.equal(await page.getAttribute("html","lang"), lang);
      await page.click("#registerTab");
      assert.deepEqual(await card.boundingBox(), bounds);
      assert(await card.evaluate(el => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1), `${width} ${lang} registration overflow`);
      await page.click("#loginTab");
      assert.deepEqual(await card.boundingBox(), bounds);
    }
  }
  await page.screenshot({ path: ".taste-skill/team-login.png" });
  await page.click("#registerTab");
  await page.fill("[name=email]", "ui-pending@example.com");
  await page.fill("[name=name]", "界面注册成员");
  await page.fill("[name=department]", "造型设计");
  await page.fill("[name=password]", "TestPass123");
  await page.fill("[name=confirm]", "TestPass123");
  await page.click("#language");
  assert.equal(await page.inputValue("[name=name]"), "界面注册成员");
  assert.equal(await page.innerText("#submit"), "Request access");
  await page.click("#language");
  await page.screenshot({ path: ".taste-skill/team-register.png" });
  await page.click("#submit");
  await page.waitForFunction(() => document.querySelector("#success")?.textContent.includes("管理员批准后"));
  assert.equal(await page.inputValue("[name=username]"), "ui-pending@example.com");
  await page.fill("[name=username]", "admin");
  await page.fill("[name=password]", "AdminPass123");
  await page.fill("[name=username]", "admin");
  await page.click("#submit");
  await page.waitForURL(/\/$/);
  await page.waitForSelector("#list .row");
  await page.waitForSelector("#annotationHook .right-section");
  assert.equal(await page.locator("#projects").inputValue(), "300 SL Gullwing");
  const materialCheck = await page.evaluate(async () => {
    const rows = (await (await fetch("/catalog")).json()).rows.filter((r) => r.demo === "300sl");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const loader = new GLTFLoader();
    const meshes = [];
    for (const row of rows) {
      const response = await fetch(`/file/${row.id}/view?preview=1`);
      if (!response.ok) throw Error("Demo GLB preview unavailable");
      const model = await loader.parseAsync(await response.arrayBuffer(), "");
      model.scene.traverse((o) => {
        if (o.isMesh) meshes.push({ name: o.material?.name, map: !!o.material?.map });
      });
    }
    return { rows: rows.length, meshes: meshes.length, textured: meshes.filter((x) => x.map).length };
  });
  assert.equal(materialCheck.rows, 11);
  assert(materialCheck.meshes >= 11 && materialCheck.textured >= 3, JSON.stringify(materialCheck));
  assert.equal(await page.innerText("#accountName"), "系统管理员");
  await page.click("#language");
  await page.reload();
  await page.waitForSelector("#list .row");
  await page.selectOption("#projects", { label: "A01 演示车型" });
  await page.waitForFunction(() => document.querySelector("#projects")?.value === "A01 演示车型");
  assert.equal(await page.getAttribute("html", "lang"), "en");
  await page.click('[data-filter="工程"]');
  assert.equal(await page.innerText("#tabs .active"), "Engineering");
  await page.click('[data-filter="全部"]');
  await page.waitForFunction(() => document.querySelector("#projects")?.value === "A01 演示车型");
  await page.screenshot({ path: ".taste-skill/team-en.png" });
  await page.click("#publish");
  await page.selectOption("select[name=type]", {label:"Engineering"});
  assert.equal(await page.inputValue("select[name=type]"),"工程");
  await page.locator("#form").click({position:{x:5,y:5}});
  assert(await page.isVisible("dialog"));
  await page.mouse.down();
  await page.mouse.move(8,8);
  await page.mouse.up();
  assert(await page.isVisible("dialog"));
  await page.mouse.click(8,8);
  assert.equal(await page.isVisible("dialog"),false);
  await page.click("#language");
  await page.click("#teamDeliveries");
  await page.waitForSelector("dialog[open]");
  assert.match(await page.innerText("#form"), /交付中心|交付/);
  await page.click("#closeBtn");
  await page.click("#teamInbox");
  await page.waitForSelector("dialog[open]");
  assert.match(await page.innerText("#form"), /待办|待确认|评审/);
  await page.click("#closeBtn");
  await page.locator("#list .row", { hasText: "车身外覆盖件" }).locator(".part-link").click();
  await page.waitForSelector("#compareVersion");
  await page.click("#compareVersion");
  await page.waitForFunction(() => document.querySelector("#info")?.textContent.includes("版本叠加"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("#info")?.textContent.includes("退出版本叠加"));
  await page.click("#section");
  await page.waitForSelector("#sliceBar:not([hidden])");
  await page.click("#language");
  assert.equal(await page.innerText("#turnPlane"), "Rotate");
  assert(await page.isVisible("#sliceBar"));
  await page.click("#section");
  await page.click("#account");
  await page.waitForSelector("#openAdmin");
  await page.click("#openAdmin");
  await page.waitForSelector(".admin-section");
  assert.match(await page.innerText("#title"), /Server admin/);
  await page.mouse.click(8,8);
  assert(await page.isVisible("#openAdmin"));
  await page.click("#openAdmin");
  await page.waitForSelector(".admin-section");
  await page.screenshot({path: ".taste-skill/team-admin-en.png"});
  const pendingCard = page.locator(".pending-user", { hasText: "ui-pending@example.com" });
  assert.equal(await pendingCard.count(), 1);
  await pendingCard.locator("select").selectOption("reviewer");
  await page.screenshot({ path: ".taste-skill/team-admin.png" });
  await pendingCard.locator("[data-approve-user]").click();
  await page.waitForSelector('.pending-user:has-text("ui-pending@example.com")', { state: "detached" });
  const approvedUIUser = (await admin.json(url + "/api/users")).items.find((u) => u.email === "ui-pending@example.com");
  assert.equal(approvedUIUser.status, "active");
  assert.equal(approvedUIUser.role, "reviewer");
  await page.mouse.click(8,8);
  assert(await page.isVisible("#openAdmin"));
  await page.keyboard.press("Escape");
  await page.waitForSelector("dialog", {state:"hidden"});
  await page.click("#language");
  await page.goto(url + "/password.html");
  await page.waitForSelector("#passwordForm");
  assert.match(await page.innerText("#passwordHeading"), /修改.*密码/);
  await page.goto(url);
  await page.waitForSelector("#list .row");
  await page.waitForSelector("#annotationHook .right-section");

  await page.click("#publish");
  await page.fill("[name=project]", "T 浏览器测试");
  await page.fill("[name=code]", "T-001");
  await page.fill("[name=name]", "网页上传测试件");
  await page.fill("[name=system]", "测试总成");
  await page.fill("[name=variant]", "通用");
  await page.fill("[name=note]", "端到端验证网页分片上传和发布");
  await page.setInputFiles("[name=src]", path.join(dir, "A01-001.obj"));
  await page.click("form .primary");
  await page.waitForSelector("dialog", { state: "hidden" });
  await page.waitForFunction(() => document.querySelector("#projects")?.value === "T 浏览器测试");
  await page.waitForSelector('#list .row:has-text("网页上传测试件")');
  await page.waitForSelector("#withdrawRevision");
  const created = (await admin.json(url + "/catalog")).rows.find((r) => r.project === "T 浏览器测试" && r.code === "T-001");
  assert.equal(created.author, "系统管理员");
  assert.equal(created.src.hash.length, 64);
  assert.equal(created.status,"待评审");
  assert.equal(await page.evaluate(()=>axisApp.choice.size),0);
  await page.click("#withdrawRevision");
  await page.click("#form .primary");
  await page.waitForSelector("#trashRevision");
  assert.equal((await review(admin,created.id)).status,409);
  await page.click("#trashRevision");
  await page.click("#form .primary");
  await page.waitForSelector("#list .row",{state:"detached"});
  assert.equal((await admin.request(`${url}/file/${created.id}/src`)).status,404);
  await page.click("#recycleBin");
  await page.click(`[data-restore="${created.id}"]`);
  await page.waitForSelector("#trashRevision");
  assert.equal(await page.evaluate(()=>axisApp.selected.status),"已撤回");
  await page.click('.tree-root[data-project="A01 演示车型"]');
  await page.waitForFunction(()=>axisApp.project==="A01 演示车型");
  assert(await page.evaluate(()=>[...axisApp.choice.values()].every(r=>r.status==="已发布")));
  await page.click("#collapseTree");
  assert.equal(await page.locator("#list .row:visible").count(), 0);
  await page.click("#expandTree");
  assert.equal(await page.locator("#list .row:visible").count(), await page.locator("#list .row").count());
  await page.click("#collapseTree");
  await page.locator(".tree-branch-toggle", {hasText:"外覆盖件"}).first().click();
  const part = page.locator(".tree-part").filter({has:page.locator(`[data-tree-version][data-id="${newCAS.id}"]`)});
  if (!await part.locator(".tree-versions").isVisible()) await part.locator("[data-expand]").click();
  await part.locator(`[data-tree-version][data-id="${newCAS.id}"]`).click();
  await page.waitForFunction(id=>axisApp.selected?.id===id && axisApp.choice.get("A01-004|CAS")?.id===id,newCAS.id);
  assert.match(await page.innerText("#details"),/调整外观面并验证分片与引用/);
  assert(await page.locator(".tree-branch-toggle", {hasText:"前舱"}).isVisible());
  await page.click('[data-nav="review"]');
  await page.click(`[data-admin-review="${corrected.id}"][data-review-status="已退回"]`);
  await page.waitForSelector(`[data-admin-review="${corrected.id}"]`, {state:"detached"});
  assert.equal((await designer.json(url+"/catalog")).rows.find(r=>r.id===corrected.id).reviewNote,"需要重新核实");
  await page.click(`[data-admin-review="${wireRevision.id}"][data-review-status="已发布"]`);
  await page.waitForSelector(`[data-admin-review="${wireRevision.id}"]`, {state:"detached"});
  assert((await viewer.json(url+"/catalog")).rows.some(r=>r.id===wireRevision.id));
  await page.click("#closeBtn");
  await page.selectOption("#projects", { label: "A01 演示车型" });
  await page.click("#expandTree");
  await page.locator(`.part-link[data-id="${nextCAS.id}"]`).click();
  await page.locator(".part-link", {hasText:"A01-002"}).click({modifiers:["Shift"]});
  const downloaded = page.waitForEvent("download");
  await page.click("#exportSelected");
  const glb = fs.readFileSync(await (await downloaded).path());
  assert.equal(glb.toString("ascii",0,4),"glTF");
  const gltf = JSON.parse(glb.toString("utf8",20,20+glb.readUInt32LE(12)));
  assert.equal(gltf.nodes.filter(n=>n.extras?.revisionId).length,2);
  assert(gltf.nodes.some(n=>n.extras?.revisionId===nextCAS.id));
  await page.locator(".part-link", {hasText:"A01-002"}).click({modifiers:["Control"]});
  assert.equal(await page.locator("#list .row.active").count(),1);

  for (const [width, height] of [[1000, 620], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.screenshot({path:`.taste-skill/axis-tree/tree-${width}.png`});
    for (const lang of ["en","zh-CN"]) {
    await page.click("#language");
    await page.waitForTimeout(250);
    const layout = await page.evaluate(() => {
      const bar = document.querySelector(".titlebar"), toolbar = document.querySelector(".toolbar");
      return { documentOverflow: document.documentElement.scrollWidth - innerWidth, titlebarOverflow: bar.scrollWidth - bar.clientWidth, toolbarOverflow: toolbar.scrollWidth - toolbar.clientWidth, publishRight: document.querySelector("#publish").getBoundingClientRect().right, viewport: innerWidth };
    });
    assert(layout.documentOverflow <= 1, JSON.stringify({ width, ...layout }));
    assert(layout.titlebarOverflow <= 1, JSON.stringify({ width, ...layout }));
    assert(layout.toolbarOverflow <= 1, JSON.stringify({ width, ...layout }));
    assert(layout.publishRight <= layout.viewport, JSON.stringify({ width, ...layout }));
    assert(await page.locator("#list").evaluate(el => el.scrollWidth <= el.clientWidth + 1),`tree overflow ${width} ${lang}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: ".taste-skill/team-main.png" });
  if (process.env.AXIS_INSPECT_TREE) {
    const tree = await page.locator("#sidebar").evaluate(el=>el.outerHTML);
    const css = fs.readFileSync("public/style.css","utf8").replace('/NotoSansSC-VF.ttf','../../public/NotoSansSC-VF.ttf');
    fs.writeFileSync(".taste-skill/axis-tree/snapshot.html",`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css} #sidebar{height:100%;width:min(100%,350px);position:static} h1{margin:0;font-size:13px}</style><body>${tree.replace('项目结构','<h1>项目结构</h1>')}</body></html>`);
  }
  await page.click("#teamDeliveries");
  await page.waitForSelector("dialog[open]");
  await page.screenshot({ path: ".taste-skill/team-deliveries.png" });
  await page.click("#closeBtn");
  assert.deepEqual(errors, []);
  console.log("Browser: login, inbox, delivery UI, version overlay, section retention, admin UI and resumable publish OK");
} finally {
  await browser?.close();
  server.kill();
}
