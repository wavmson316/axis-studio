import { notify as alert, ask as prompt } from "./i18n.js";
import { setupUpdates } from "./updates.js";
const app = window.axisApp;
const esc = (x) => String(x ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const stamp = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const ver = (r) => "V" + String(r.v).padStart(2, "0");
const $ = (id) => document.getElementById(id);
const roleNames = { admin: "系统管理员", manager: "项目负责人", editor: "上传编辑", reviewer: "评审员", viewer: "只读预览" };
let roles = new Map(), inbox = [], subscriptions = [];

async function api(url, options = {}) {
  const init = { ...options, headers: { ...(options.headers || {}), ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}) } };
  if (options.body && !(options.body instanceof FormData) && typeof options.body !== "string") init.body = JSON.stringify(options.body);
  const response = await fetch(url, init);
  if (response.status === 401) { location.replace("/login.html"); throw Error("登录已失效"); }
  if (!response.ok) throw Error((await response.text()).slice(0, 180));
  const type = response.headers.get("content-type") || "";
  return type.includes("json") ? response.json() : response.text();
}
const effectiveRole = (project = app.project) => app.user?.role === "admin" ? "admin" : roles.get(project) || app.user?.role || "viewer";
const canEdit = (project) => ["admin", "manager", "editor"].includes(effectiveRole(project));
const canReview = (project) => ["admin", "manager", "reviewer"].includes(effectiveRole(project));
const canManage = (project) => ["admin", "manager"].includes(effectiveRole(project));
async function refreshTeam() {
  roles = new Map((await api("/api/projects")).projects.map((p) => [p.name, p.role]));
  subscriptions = (await api("/api/subscriptions")).items;
  await app.refresh();
  app.render(false, false);
  await loadInbox();
}
async function loadInbox() {
  try {
    inbox = (await api("/api/inbox")).items;
    const badge = $("inboxCount");
    if (badge) { badge.textContent = inbox.length || ""; badge.hidden = !inbox.length; }
    $("teamInbox").title = inbox.length ? `${inbox.length} 项待处理` : "没有待办";
  } catch { /* 自动刷新静默失败 */ }
}
function openInbox() {
  const displayed = inbox;
  const labels = { delivery: "交付待确认", returned: "交付被退回", review: "版本待评审", upstream: "上游版本已更新", subscription: "关注零件有更新" };
  app.showModal("我的待办", inbox.length
    ? `<div class="team-list">${inbox.map((x, i) => `<article class="team-card ${x.type === "returned" ? "danger" : ""}">
        <div><span class="team-tag">${labels[x.type] || x.type}</span><small>${stamp(x.at)}</small></div>
        <strong>${esc(x.title || `${x.code} · ${x.name} ${x.dataType || ""} ${ver(x)}`)}</strong>
        <p>${x.type === "delivery" ? `${esc(x.senderName)} 发来 ${x.count} 组数据：${esc(x.note)}` : x.type === "returned" ? `${esc(x.recipientName)} 退回：${esc(x.note)}` : x.type === "review" ? `${esc(x.author)} 提交待评审` : x.type === "upstream" ? `基于 ${esc(x.upstreamName)} ${esc(x.upstreamType)} V${String(x.upstreamOldV).padStart(2, "0")}，现已有 V${String(x.upstreamNewV).padStart(2, "0")}` : `${esc(x.project)} · ${esc(x.status || "")}`}</p>
        <button type="button" data-inbox="${i}">${x.type === "delivery" ? "确认接收" : x.type === "review" ? "打开评审" : x.type === "subscription" ? "查看并标为已读" : "查看相关版本"}</button>
      </article>`).join("")}</div>`
    : "<p>目前没有需要处理的事项。新的交付、评审、上游更新和关注零件变化会出现在这里。</p>");
  document.querySelectorAll("[data-inbox]").forEach((button) => button.onclick = async () => {
    const item = displayed[Number(button.dataset.inbox)];
    if (item.type === "delivery" || item.type === "returned") return openDeliveries(item.deliveryId);
    if (item.type !== "review") document.querySelector("dialog").close();
    if (item.type === "subscription") await api("/api/subscriptions/seen", { method: "POST", body: { project: item.project, code: item.code, type: item.dataType, revisionId: item.revisionId } });
    if (item.type === "review") return openReviews(item.revisionId);
    await app.refresh();
    const current = app.focusRevision(item.revisionId);
    if (current) app.message(item.type === "upstream" ? `此版本仍引用 ${item.upstreamName} V${String(item.upstreamOldV).padStart(2, "0")}，上游已有 V${String(item.upstreamNewV).padStart(2, "0")}` : `已打开 ${current.name} ${ver(current)}`);
    loadInbox();
  });
}

const deliveryStateClass = (state) => state === "已采用" ? "ok" : state === "已退回" ? "danger" : state === "已撤回" ? "muted" : "warn";
async function openDeliveries(focusId = null) {
  const source = document.querySelector("dialog[open] form");
  const { items } = await api("/api/deliveries");
  if (source !== document.querySelector("dialog[open] form")) return;
  const visible = items.filter((d) => d.project === app.project || d.senderId === app.user.id || d.recipientId === app.user.id);
  app.showModal("交付中心 · 正式版本交付与采用", `<div class="team-toolbar"><p>交付包锁定具体版本、文件哈希和接收人。接收人确认后才记为“工程已采用”。</p>${app.choice.size && canEdit(app.project) ? `<button type="button" class="primary" id="newDelivery">新建交付包 · 当前 ${app.choice.size} 组</button>` : ""}</div>
    <div class="team-list">${visible.length ? visible.map((d) => `<article class="team-card ${d.id === focusId ? "focus" : ""}">
      <div><span class="team-tag ${deliveryStateClass(d.state)}">${esc(d.state)}</span><small>#${d.id} · ${stamp(d.createdAt)}</small></div>
      <strong translate="no">${esc(d.title)}</strong>
      <p>${esc(d.project)} · ${esc(d.senderName)} → ${esc(d.recipientName)}（${esc(d.recipientDepartment)}） · ${d.items.length} 组${d.dueAt ? ` · 期望 ${stamp(d.dueAt)}` : ""}</p>
      <p translate="no">${esc(d.note)}</p>
      <details><summary>版本清单与哈希</summary><ul>${d.items.map((x) => `<li>${esc(x.code)} · ${esc(x.name)} · ${esc(x.type)} V${String(x.v).padStart(2, "0")}${x.sourceHash ? ` · <code>${esc(x.sourceHash.slice(0, 12))}</code>` : " · 旧数据未记录哈希"}</li>`).join("")}</ul></details>
      <div class="team-actions"><button type="button" data-load-delivery="${d.id}">载入此交付包</button>${d.recipientId === app.user.id && d.state === "待确认" ? `<button type="button" class="primary" data-respond-delivery="${d.id}">确认或退回</button>` : ""}${d.senderId === app.user.id && d.state === "待确认" ? `<button type="button" data-withdraw-delivery="${d.id}">撤回</button>` : ""}</div>
    </article>`).join("") : "<p>当前项目还没有交付包。</p>"}</div>`);
  $("newDelivery") && ($("newDelivery").onclick = () => createDelivery());
  document.querySelectorAll("[data-load-delivery]").forEach((button) => button.onclick = () => {
    const delivery = visible.find((d) => d.id === Number(button.dataset.loadDelivery));
    const revisions = delivery.items.map((x) => app.rows.find((r) => r.id === x.id)).filter(Boolean);
    document.querySelector("dialog").close();
    app.loadRevisions(revisions); app.message(`已载入交付包：${delivery.title}`);
  });
  document.querySelectorAll("[data-respond-delivery]").forEach((button) => button.onclick = () => respondDelivery(Number(button.dataset.respondDelivery), visible));
  document.querySelectorAll("[data-withdraw-delivery]").forEach((button) => button.onclick = async () => {
    try { await api(`/api/deliveries/${button.dataset.withdrawDelivery}/withdraw`, { method: "POST" }); app.message("交付包已撤回"); await refreshTeam(); openDeliveries(); }
    catch (error) { alert(error.message); }
  });
}
async function createDelivery() {
  const source = $("form");
  const selected = [...app.choice.values()];
  if (!selected.length) return alert("请先在左侧装配区勾选要交付的零件");
  const notReady = selected.filter((r) => r.status !== "已发布");
  if (notReady.length) return alert(`正式交付只能包含已发布版本。请先处理：${notReady.map((r) => r.code + " " + r.type + " " + ver(r)).join("、")}`);
  const { items: users } = await api("/api/users");
  if (source !== document.querySelector("dialog[open] form")) return;
  const recipients = users.filter((u) => u.id !== app.user.id && u.active !== 0);
  if (!recipients.length) return alert("请先由管理员创建接收人账号");
  app.showModal(`新建交付包 · ${selected.length} 组`, `<label>接收人<select name="recipientId" required>${recipients.map((u) => `<option value="${u.id}">${esc(u.name)} · ${esc(u.department || "")}</option>`).join("")}</select></label>
    <label>交付标题<input name="title" required maxlength="80" placeholder="例如：电池上盖外观面 V08"></label>
    <label>用途与变更说明<textarea name="note" required maxlength="1000" placeholder="说明用途、变更内容、影响范围和希望确认的时间"></textarea></label>
    <label>期望确认日期（选填）<input type="date" name="dueAt"></label>
    <div class="choice-list"><strong>包含版本</strong>${selected.map((r) => `<span>${esc(r.code)} · ${esc(r.name)} · ${esc(r.type)} ${ver(r)}</span>`).join("")}</div><button class="primary">签发交付包</button>`, async (form) => {
    const result = await api("/api/deliveries", { method: "POST", body: { project: app.project, title: form.get("title"), recipientId: Number(form.get("recipientId")), note: form.get("note"), dueAt: form.get("dueAt") || null, ids: selected.map((r) => r.id) } });
    await refreshTeam(); app.message(`交付包 #${result.id} 已签发，包校验 ${result.packageHash.slice(0, 12)}…`);
  });
}
function respondDelivery(id, deliveries) {
  const delivery = deliveries.find((d) => d.id === id);
  app.showModal(`确认交付 · ${delivery.title}`, `<p>${esc(delivery.senderName)} 发来 ${delivery.items.length} 组已发布版本。</p><label>处理结果<select name="decision"><option value="accepted">确认收到并采用</option><option value="rejected">退回，要求修改</option></select></label><label>说明<textarea name="note" maxlength="1000" placeholder="确认采用可直接提交；退回必须填写原因"></textarea></label><button class="primary">提交签收结果</button>`, async (form) => {
    await api(`/api/deliveries/${id}/respond`, { method: "POST", body: { decision: form.get("decision"), note: form.get("note") } });
    await refreshTeam(); app.message(`交付包 #${id} 已${form.get("decision") === "accepted" ? "确认采用" : "退回"}`);
  });
}

async function decorateDetails(r) {
  if (!r) return;
  const hook = $("annotationHook");
  if (!hook) return;
  let notes = [], watched = subscriptions.some((s) => s.project === r.project && s.code === r.code && s.type === r.type);
  try { notes = (await api(`/api/annotations?revisionId=${r.id}`)).items; } catch {}
  if (app.selected?.id !== r.id || !$("annotationHook")) return;
  app.setAnnotationPoints(notes.filter((a) => a.state === "待处理" && a.point).map((a) => a.point));
  const role = effectiveRole(r.project), canSource = ["admin", "manager", "editor", "reviewer"].includes(role);
  if (!canSource) document.querySelectorAll('#details .file-card[href*="/src"]').forEach((link) => link.remove());
  const versions = app.versionsFor(`${r.code}|${r.type}`), previous = versions.find((x) => x.v < r.v);
  const actionButtons = [
    previous ? `<button type="button" id="compareVersion">与 ${ver(previous)} 叠加比较</button>` : "",
    canEdit(r.project) && !r.locked && r.status === "待评审" ? `<button type="button" id="editLinks">编辑上游依据</button>` : "",
    canManage(r.project) && (r.status === "已发布" || r.locked) ? `<button type="button" id="toggleLock">${r.locked ? "解除锁定" : "锁定此版本"}</button>` : "",
    `<button type="button" id="watchPart" aria-pressed="${watched}">${watched ? "取消关注" : "关注零件更新"}</button>`,
  ].filter(Boolean).join("");
  hook.innerHTML = `<div class="right-section"><h3>版本协作</h3><div class="team-actions wrap">${actionButtons}</div></div>
    <div class="right-section"><h3>批注 ${notes.filter((a) => a.state === "待处理").length ? `<span class="issue-count">${notes.filter((a) => a.state === "待处理").length}</span>` : ""}</h3>
      <div class="team-actions"><button type="button" class="primary" id="addPointNote">在模型上批注</button><button type="button" id="addTextNote">文字批注</button></div>
      <div class="note-list">${notes.length ? notes.map((a) => `<article class="note-card ${a.state === "已关闭" ? "closed" : ""}"><div><b>${esc(a.author)}</b><small>${stamp(a.createdAt)} · ${esc(a.state)}</small></div><p>${esc(a.text)}</p>${a.point ? `<code>X ${a.point[0].toFixed(1)} · Y ${a.point[1].toFixed(1)} · Z ${a.point[2].toFixed(1)} mm</code>` : ""}${a.state === "待处理" && (a.authorId === app.user.id || canReview(a.project)) ? `<button type="button" data-close-note="${a.id}">标记已解决</button>` : ""}</article>`).join("") : "<p class=\"empty-note\">这个版本还没有批注。</p>"}</div></div>`;
  $("compareVersion") && ($("compareVersion").onclick = () => app.compareRevisions(previous, r));
  $("watchPart") && ($("watchPart").onclick = async () => {
    const result = await api("/api/subscriptions/toggle", { method: "POST", body: { project: r.project, code: r.code, type: r.type } });
    await refreshTeam(); app.focusRevision(r.id); app.message(result.subscribed ? "已关注，零件有新版本时会进入待办" : "已取消关注");
  });
  $("toggleLock") && ($("toggleLock").onclick = async () => {
    try { await api(`/api/revisions/${r.id}/lock`, { method: "POST", body: { locked: !r.locked } }); await refreshTeam(); app.focusRevision(r.id); app.message(r.locked ? "版本已解锁" : "版本已锁定"); }
    catch (error) { alert(error.message); }
  });
  $("editLinks") && ($("editLinks").onclick = () => editLinks(r));
  $("addTextNote") && ($("addTextNote").onclick = () => openAnnotation(r, null));
  $("addPointNote") && ($("addPointNote").onclick = () => {
    document.querySelector("dialog[open]")?.close();
    app.pickAnnotation(({ revisionId, point }) => openAnnotation(app.rows.find((x) => x.id === revisionId) || r, point));
  });
  document.querySelectorAll("[data-close-note]").forEach((button) => button.onclick = async () => {
    try { await api(`/api/annotations/${button.dataset.closeNote}/close`, { method: "POST" }); await app.refresh(); app.render(false, false); app.focusRevision(r.id); }
    catch (error) { alert(error.message); }
  });
}
function openAnnotation(r, point) {
  app.showModal(`批注 · ${r.name} ${r.type} ${ver(r)}`, `${point ? `<p>已绑定模型表面坐标：X ${point[0].toFixed(1)} · Y ${point[1].toFixed(1)} · Z ${point[2].toFixed(1)} mm。批注归属于 ${ver(r)}，后续升版不会覆盖这条记录。</p>` : "<p>文字批注同样绑定当前版本。</p>"}<label>批注内容<textarea required maxlength="1000" name="text" placeholder="描述问题、修改要求或需要确认的内容"></textarea></label><button class="primary">保存批注</button>`, async (form) => {
    await api("/api/annotations", { method: "POST", body: { revisionId: r.id, text: form.get("text"), point } });
    await refreshTeam(); app.focusRevision(r.id);
  });
}
async function editLinks(r) {
  const candidates = app.rows.filter((x) => x.project === r.project && x.id !== r.id && x.status === "已发布" &&
    !app.rows.some((y) => y.project === x.project && y.code === x.code && y.type === x.type && y.status === "已发布" && y.v > x.v));
  app.showModal(`上游依据 · ${r.name} ${r.type} ${ver(r)}`, `<p>记录这一版工程数据基于哪些造型或 A 面版本。上游升版后，负责人会收到待办提醒。</p>${candidates.length ? `<fieldset class="choice-list"><legend>选择上游版本</legend>${candidates.map((x) => `<label><input type="checkbox" name="${x.id}" ${r.upstreams?.some((u) => u.id === x.id) ? "checked" : ""}> ${esc(x.code)} · ${esc(x.name)} · ${esc(x.type)} ${ver(x)}</label>`).join("")}</fieldset>` : "<p>当前没有可关联的已发布上游版本。</p>"}<button class="primary">保存引用关系</button>`, async () => {
    const upstreamIds = candidates.filter((x) => document.querySelector(`input[name="${x.id}"]`)?.checked).map((x) => x.id);
    await api(`/api/revisions/${r.id}/links`, { method: "POST", body: { upstreamIds } });
    await refreshTeam(); app.focusRevision(r.id);
  });
}

async function openAccount() {
  app.showModal(`当前账号 · ${app.user.name}`, `<dl class="property-grid"><dt>账号</dt><dd>${esc(app.user.username)}</dd><dt>邮箱</dt><dd>${esc(app.user.email || "未填写")}</dd><dt>姓名</dt><dd>${esc(app.user.name)}</dd><dt>部门</dt><dd>${esc(app.user.department)}</dd><dt>系统角色</dt><dd>${esc(roleNames[app.user.role] || app.user.role)}</dd></dl><div class="team-actions wrap"><a class="button-like" href="/password.html">修改登录密码</a>${app.user.role === "admin" ? `<button type="button" id="openAdmin" class="primary">服务器管理系统</button><a class="button-like" href="/api/admin/backup">下载完整备份</a>` : ""}<button type="button" id="logout">退出登录</button></div>`);
  $("openAdmin") && ($("openAdmin").onclick = openAdmin);
  $("logout").onclick = async () => { await api("/api/auth/logout", { method: "POST" }); location.replace("/login.html"); };
}
async function openReviews(focusId) {
  try {
    if (app.user.role === "admin") return await openAdmin(focusId);
    await app.refresh();
    const mine = app.rows.filter(r => r.authorId === app.user.id && r.status !== "已发布");
    app.showModal("我的提交", `<p>新零件和升版须由系统管理员批准后发布。</p>` + (mine.map(r =>
      `<article class="team-card"><strong translate="no">${esc(r.project)} / ${esc(r.code)} · ${esc(r.name)} ${ver(r)}</strong><p>${esc(r.status)}</p><p translate="no">${esc(r.reviewNote)}</p><button type="button" data-inspect="${r.id}">查看版本</button></article>`).join("") || "<p>没有未发布的提交</p>"));
    bindInspection();
  } catch (error) { alert(error.message); }
}
function bindInspection() {
  document.querySelectorAll("[data-inspect]").forEach(button => button.onclick = async () => {
    await app.refresh();
    document.querySelector("dialog").close();
    app.focusRevision(+button.dataset.inspect);
  });
}
async function openAdmin(focusId = null) {
  const source = document.querySelector("dialog[open] form");
  const [{ items: users }, { projects }, { items: reviews }, storage] = await Promise.all([
    api("/api/users"),
    api("/api/projects"),
    api("/api/admin/reviews"),
    api("/api/admin/storage"),
  ]);
  if (source !== document.querySelector("dialog[open] form")) return;
  const statusNames = { pending: "待批准", active: "已启用", rejected: "已拒绝", disabled: "已停用" };
  const pendingUsers = users.filter((u) => u.status === "pending"), managedUsers = users.filter((u) => u.status !== "pending");
  app.showModal("服务器管理系统 · 成员与访问权限", `<section class="admin-section"><h3>发布审批 <span class="issue-count">${reviews.length}</span></h3><p>新零件和升版须由系统管理员批准后发布。</p>${reviews.length ? `<div class="pending-list">${reviews.map((r) => `<article class="pending-user release-request ${r.id === focusId ? "target" : ""}"><div><b>${esc(r.name)} · ${esc(r.type)} ${ver(r)}</b><small>${esc(r.project)} · ${esc(r.code)} · ${esc(r.author)} · ${stamp(r.time)}</small><small translate="no">${esc(r.note)}</small><small>${esc(r.previewStatus)}</small></div><button type="button" data-inspect="${r.id}">查看版本</button><button type="button" class="primary" data-admin-review="${r.id}" data-review-status="已发布">批准发布</button><button type="button" data-admin-review="${r.id}" data-review-status="已退回">退回</button></article>`).join("")}</div>` : "<p class=muted>目前没有待审核的版本。</p>"}</section>
    <section class="admin-section"><h3>注册审批 <span class="issue-count">${pendingUsers.length}</span></h3><p>邮箱注册申请在批准前不能登录，也看不到任何项目数据。批准时同时确定系统角色。</p>${pendingUsers.length ? `<div class="pending-list">${pendingUsers.map((u) => `<article class="pending-user"><div><b>${esc(u.name)}</b><small>${esc(u.email)} · ${esc(u.department)}</small></div><select data-approve-role="${u.id}">${["editor", "reviewer", "viewer"].map((role) => `<option value="${role}">${roleNames[role]}</option>`).join("")}</select><button type="button" class="primary" data-approve-user="${u.id}">批准</button><button type="button" data-reject-user="${u.id}">拒绝</button></article>`).join("")}</div>` : "<p class=muted>目前没有待审批的注册申请。</p>"}</section>
    <section class="admin-section"><h3>直接创建成员账号</h3><div class="triple-fields"><label>账号<input name="newUsername" placeholder="英文账号"></label><label>姓名<input name="newName"></label><label>部门<input name="newDepartment"></label></div><div class="triple-fields"><label>系统角色<select name="newRole"><option value="editor">上传编辑</option><option value="reviewer">评审员</option><option value="viewer">只读预览</option><option value="admin">系统管理员</option></select></label><label>初始密码<input name="newPassword" type="password" minlength="8"></label><label>&nbsp;<button type="button" id="createUser">创建账号</button></label></div></section>
    <section class="admin-section"><h3>全部成员与系统权限</h3><table class="audit"><tr><th>成员 / 邮箱</th><th>部门</th><th>系统角色</th><th>访问状态</th><th>账号操作</th></tr>${managedUsers.map((u) => `<tr><td>${esc(u.name)}<small> · ${esc(u.email || u.username)}</small></td><td>${esc(u.department)}</td><td><select data-user-role="${u.id}">${["admin", "editor", "reviewer", "viewer"].map((role) => `<option value="${role}" ${u.role === role ? "selected" : ""}>${roleNames[role]}</option>`).join("")}</select></td><td>${statusNames[u.status] || (u.active ? "已启用" : "已停用")}</td><td><div class="team-actions"><button type="button" data-reset-user="${u.id}">重置密码</button><button type="button" data-toggle-user="${u.id}" data-active="${u.active}">${u.active ? "停用" : "启用"}</button></div></td></tr>`).join("")}</table></section>
    <section class="admin-section"><h3>项目成员</h3><p>项目一旦设置成员，只有管理员和项目成员能访问。项目负责人可继续分配成员角色。</p><div class="triple-fields"><label>项目<select id="memberProject">${projects.map((p) => `<option>${esc(p.name)}</option>`).join("")}</select></label><label>成员<select id="memberUser">${users.filter((u) => u.active).map((u) => `<option value="${u.id}">${esc(u.name)} · ${esc(u.department)}</option>`).join("")}</select></label><label>项目角色<select id="memberRole"><option value="manager">项目负责人</option><option value="editor">上传编辑</option><option value="reviewer">评审员</option><option value="viewer">只读预览</option></select></label></div><button type="button" id="addMember">设置项目成员</button><div id="memberList" class="member-list"></div></section>
    <section class="admin-section"><h3>数据库与文件存储</h3><p>数据库使用 SQLite，所有版本元数据、审批记录和审计记录都保存在数据库中，三维源文件和预览文件保存在 files 目录。</p><dl class="property-grid"><dt>数据库</dt><dd><code>${esc(storage.database)}</code></dd><dt>文件目录</dt><dd><code>${esc(storage.files)}</code></dd></dl><p>完整备份包含数据库快照、全部版本文件、交付与审计记录。</p><a class="button-like" href="/api/admin/backup">下载当前完整备份</a></section>`);
  updates?.mount($("form"));
  const reloadMembers = async () => {
    try { const { items } = await api(`/api/projects/${encodeURIComponent($("memberProject").value)}/members`); $("memberList").innerHTML = items.map((m) => `<span>${esc(m.name)} · ${roleNames[m.role] || m.role}</span>`).join("") || "<span class=\"muted\">尚未单独设置成员，当前所有登录用户可见。</span>"; }
    catch { $("memberList").textContent = "没有查看成员权限"; }
  };
  $("memberProject").onchange = reloadMembers; reloadMembers();
  bindInspection();
  document.querySelector(".release-request.target")?.scrollIntoView({block:"nearest"});
  document.querySelectorAll("[data-admin-review]").forEach((button) => button.onclick = async () => {
    const id = Number(button.dataset.adminReview);
    const status = button.dataset.reviewStatus;
    const note = status === "已退回" ? (prompt("请输入退回原因") || "") : "管理员批准发布";
    if (status === "已退回" && !note.trim()) return;
    try {
      const target = reviews.find(r => r.id === id);
      await api(`/review/${id}`, { method: "POST", body: { status, note, baseReview: target.reviewedAt } });
      await refreshTeam();
      if (document.querySelector("dialog[open] form") === button.form) await openAdmin();
      app.message(status === "已发布" ? "已批准发布" : "已退回升版");
    } catch (error) { alert(error.message); }
  });
  $("createUser").onclick = async () => {
    const form = document.querySelector("dialog form");
    try {
      await api("/api/users", { method: "POST", body: { username: form.newUsername.value, name: form.newName.value, department: form.newDepartment.value || "未分配", role: form.newRole.value, password: form.newPassword.value } });
      alert("成员账号已创建"); openAdmin();
    } catch (error) { alert(error.message); }
  };
  document.querySelectorAll("[data-approve-user]").forEach((button) => button.onclick = async () => {
    const id = button.dataset.approveUser, role = document.querySelector(`[data-approve-role="${id}"]`).value;
    try { await api(`/api/users/${id}/approve`, { method: "POST", body: { role } }); await openAdmin(); await refreshTeam(); }
    catch (error) { alert(error.message); }
  });
  document.querySelectorAll("[data-reject-user]").forEach((button) => button.onclick = async () => {
    try { await api(`/api/users/${button.dataset.rejectUser}/reject`, { method: "POST", body: { note: "管理员未批准该注册申请" } }); await openAdmin(); }
    catch (error) { alert(error.message); }
  });
  document.querySelectorAll("[data-toggle-user]").forEach((button) => button.onclick = async () => {
    try { await api(`/api/users/${button.dataset.toggleUser}`, { method: "PATCH", body: { active: button.dataset.active === "1" ? false : true } }); await openAdmin(); await refreshTeam(); }
    catch (error) { alert(error.message); }
  });
  document.querySelectorAll("[data-reset-user]").forEach((button) => button.onclick = async () => {
    const password = prompt("输入至少 8 位临时密码。该成员下次登录时必须修改密码。"); if (!password) return;
    try { await api(`/api/users/${button.dataset.resetUser}`, { method: "PATCH", body: { password } }); alert("临时密码已设置"); await openAdmin(); }
    catch (error) { alert(error.message); }
  });
  document.querySelectorAll("[data-user-role]").forEach((select) => select.onchange = async () => {
    try { await api(`/api/users/${select.dataset.userRole}`, { method: "PATCH", body: { role: select.value } }); }
    catch (error) { alert(error.message); }
  });
  $("addMember").onclick = async () => {
    try { await api(`/api/projects/${encodeURIComponent($("memberProject").value)}/members`, { method: "POST", body: { userId: Number($("memberUser").value), role: $("memberRole").value } }); await reloadMembers(); await refreshTeam(); }
    catch (error) { alert(error.message); }
  };
}

$("accountName").textContent = app.user?.name || "账号";
const updates = app.user?.role === "admin" && !document.body.classList.contains("desktop") ? setupUpdates(api,openAdmin) : null;
$("account").onclick = openAccount;
$("teamInbox").onclick = async () => { await loadInbox(); openInbox(); };
$("teamDeliveries").onclick = () => openDeliveries().catch((error) => alert(error.message));
window.axisTeam = { decorateDetails, openReviews, loadInbox };
await refreshTeam();

lucide.createIcons();
setInterval(loadInbox, 15000);
