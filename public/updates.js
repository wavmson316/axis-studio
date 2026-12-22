const messages = {
  idle: "未设置更新地址",
  checking: "正在检查更新…",
  current: "已是最新版本",
  available: "发现新版本",
  incompatible: "此版本需要手动升级服务器运行环境",
  checkFailed: "检查失败，请核对地址、网络和版本签名。",
  installing: "正在校验更新并重启服务，请稍候…",
  installFailed: "安装失败，当前版本未改变。请重新检查更新。",
};
export function setupUpdates(api, openAdmin) {
  const base = "/api/admin/updates";
  const badge = document.createElement("button");
  badge.id = "updateBadge";
  badge.hidden = true;
  badge.textContent = "有更新";
  badge.onclick = openAdmin;
  document.querySelector("#language").after(badge);
  let state, panel, timer, waitingUntil = 0, sequence = 0;
  function render() {
    badge.hidden = state.phase !== "available";
    if (!panel?.isConnected) return;
    const get = id => panel.querySelector("#"+id);
    const busy = ["checking","installing"].includes(state.phase);
    get("updateVersion").textContent = "v" + state.current;
    get("updateStatus").textContent = messages[state.phase];
    get("updateTime").textContent = state.checked ? new Date(state.checked).toLocaleString() : "";
    get("updateResult").textContent = state.result === "rolledBack" ? "上次启动失败，已恢复旧版和数据库" : state.result === "installed" ? "上次更新已安装" : "";
    get("updateSave").disabled = busy;
    get("updateCheck").disabled = busy || !state.url || get("updateUrl").value.trim() !== state.url;
    get("updateInstall").hidden = state.phase !== "available" || get("updateCheck").disabled;
    get("updateInstall").disabled = busy;
    get("updateNotes").textContent = ["available","incompatible","installing"].includes(state.phase) ? `v${state.latest.version} · ${state.latest.notes}` : "";
  }
  async function request(action = "", body) {
    const ticket = ++sequence;
    clearTimeout(timer);
    try {
      const next = await api(base+action, body ? {method:"POST",body} : {});
      if (ticket !== sequence) return;
      const changed = state?.phase === "installing" && next.current !== state.current;
      state = next;
      if (state.phase === "installing" && !waitingUntil) waitingUntil = Date.now()+240000;
      if (state.phase !== "installing") waitingUntil = 0;
      const field = panel?.querySelector("#updateUrl");
      if (field && (action === "/source" || !field.dataset.loaded)) {
        field.value = state.url;
        field.dataset.loaded = "true";
      }
      render();
      if (changed && panel?.isConnected) { location.reload(); return; }
    } catch (error) {
      if (ticket !== sequence) return;
      if (panel?.isConnected && Date.now() > waitingUntil) {
        panel.querySelector("#updateStatus").textContent = action === "/source" ? error.message : "暂时无法连接更新服务";
        panel.querySelector("#updateSave").disabled = false;
      }
    }
    timer = setTimeout(() => request(), Date.now() < waitingUntil || state?.phase === "checking" ? 1500 : 60000);
  }
  request();
  return { mount(form) {
    panel = document.createElement("section");
    panel.className = "admin-section update-panel";
    panel.innerHTML = `<div class="team-actions"><h3>系统更新</h3><code id="updateVersion"></code><small id="updateTime"></small></div>
      <div class="team-actions"><b id="updateStatus" role="status"></b><small id="updateResult"></small></div>
      <p id="updateNotes" translate="no"></p>
      <label>HTTPS 更新目录<input id="updateUrl" type="url" placeholder="https://updates.example.com/axis/" autocomplete="off"></label>
      <p>每 30 分钟自动检查，留空保存可关闭提醒。仅管理员可安装更新。</p>
      <div class="team-actions"><button type="button" id="updateSave">保存地址</button><button type="button" id="updateCheck" disabled>检查更新</button><button type="button" id="updateInstall" class="primary" hidden>立即更新</button></div>`;
    form.prepend(panel);
    const field = panel.querySelector("#updateUrl");
    field.oninput = () => { field.dataset.loaded = "true"; if (state) render(); };
    panel.querySelector("#updateSave").onclick = () => request("/source",{url:field.value.trim()});
    panel.querySelector("#updateCheck").onclick = () => request("/check",{});
    panel.querySelector("#updateInstall").onclick = event => {
      const message = document.documentElement.lang === "en" ? "Back up the database and restart AXIS? Active users may be disconnected briefly." : "更新前将备份数据库并重启服务，在线同事可能短暂断开。确定更新吗？";
      if (!confirm(`AXIS v${state.latest.version}\n${message}`)) return;
      event.currentTarget.disabled = true;
      request("/install",{sha256:state.latest.sha256});
    };
    if (state) { field.value = state.url; field.dataset.loaded = "true"; render(); }
    request();
  }};
}
