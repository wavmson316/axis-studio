import { english } from "./english.js";

const key = "axis-language";
let en = localStorage.getItem(key) === "en";
const label = text => Object.hasOwn(english, text) ? english[text] : text;
const patterns = [
  [/^(直线距离|[XYZ] 轴距离) (.+)　· (.+)$/, (_,mode,values,snap) => `${label(mode)} ${values} · ${label(snap)}`],
  [/^已选(.+)，再点选终点$/, (_,kind) => `${label(kind)} selected. Pick the second point`],
  [/^吸附：(.+)$/, (_,kind) => `Snap: ${label(kind)}`],
  [/^正在导出 (\d+) 个选中零件$/, "Exporting $1 parts"],
  [/^提交升版 · (.+)$/, "Submit revision · $1"],
  [/^(V\d+) 最新$/, "$1 Latest"],
  [/^(.+) · (.+) → (.+)（(.*)） · (\d+) 组(?: · 期望 (.*))?$/, (_, project, from, to, dept, n, due) => `${project} · ${from} → ${to} (${dept}) · ${n} parts${due ? " · Due " + due : ""}`],
  [/^(.+) · (工程|A面) (V\d+) · (当前|已有 V\d+)$/, (_, code, type, v, status) => `${code} · ${label(type)} ${v} · ${label(status).replace("已有 ", "Latest: ")}`],
  [/^(.+) · CAS (V\d+) · 已有 (V\d+)$/, "$1 · CAS $2 · Latest: $3"],
  [/^(.+) 已采用 · (.+)$/, "$1 accepted · $2"],
  [/^(.+) · 引用的版本缺失，无法恢复$/, "$1 · Cannot restore: missing revision"],
  [/^基于 (.+) (V\d+)，现已有 (V\d+)$/, "Based on $1 $2 · Latest: $3"],
  [/^此版本仍引用 (.+) (V\d+)，上游已有 (V\d+)$/, "Still references $1 $2 · Latest: $3"],
  [/^(.+) · 旧数据未记录哈希$/, "$1 · No legacy hash"],
  [/^上传中断：(.+)$/, (_, error) => "Upload interrupted: " + label(error)],
  [/^注册申请已提交，管理员批准后即可登录。管理员批准后可用 (.+) 登录。$/, "Request submitted. Once approved, sign in with $1."],
  [/^服务器已同步\s+(.+)$/, "Synced $1"],
  [/^已选 (.*)$/, "Selected $1"],
  [/^已显示 ([\d /]+) 组(.*)$/, (_, n, errors) => `Showing ${n}` + errors.replace(/ · ([^，·]+)(?=，|$)/g, (s, reason) => " · " + label(reason))],
  [/^(.+) 个三角面(.*)$/, (_, n, extra) => `${n} triangles${extra ? extra.includes("部分") ? " · Some fixed meshes" : " · Original mesh" : ""}`],
  [/^(.+) · (\d+) 组非发布$/, (_, mode, n) => `${label(mode)} · ${n} unreleased`],
  [/^(.*)　(\d+)$/, (_, group, n) => `${label(group)}　${n}`],
  [/^(\d+) 项待处理$/, "$1 pending"],
  [/^装配(.+)$/, "Assemble $1"],
  [/^载入 (\d+) 组已发布零件$/, "Load $1 released parts"],
  [/^载入 (.+)$/, "Loading $1"],
  [/^可装配 (.+) 组。仅采用状态为“已发布”的版本。$/, "$1 available. Only released revisions will be loaded."],
  [/^(当前装配|保存快照|新建交付包) · (?:当前 )?(\d+) 组$/, (_, name, n) => `${label(name)} · ${n}`],
  [/^与 (V\d+) 叠加比较$/, "Compare with $1"],
  [/^恢复后会有 (\d+) 处变化$/, "$1 changes on restore"],
  [/^(.+) · (\d+) 组( · 含剖切)?$/, (_, name, n, cut) => `${name} · ${n} parts${cut ? " · Section" : ""}`],
  [/^(当前账号|批注|上游依据|确认交付|评审|单独查看|最新已发布) · (.+)$/, (_, prefix, text) => `${label(prefix)} · ${text.replace(/(工程|A面) (V\d+)$/, (_, type, v) => label(type)+" "+v)}`],
  [/^(源文件上传|预览件上传) (.+)$/, (_, kind, n) => `${kind.startsWith("源") ? "Source" : "Preview"} upload ${n}`],
  [/^下载(源文件|预览件) · (.+?)( · 可直接预览)?$/, (_, kind, size, direct) => `Download ${kind === "源文件" ? "source" : "preview"} · ${size}${direct ? " · Viewable" : ""}`],
  [/^沿(.+)的绝对坐标：(.+) 至 (.+) mm$/, (_, axis, a, b) => `${label(axis)} coordinate: ${a} to ${b} mm`],
  [/^版本叠加：蓝色旧版 (.+) · 橙色新版 (.+) · Esc 退出$/, "Overlay: blue $1 · orange $2 · Esc to exit"],
  [/^(已选择|已打开|发布) (.+)$/, (_, action, text) => `${label(action)} ${text}`],
  [/^已载入交付包：(.+)$/, "Loaded: $1"],
  [/^(.+) 发来 (\d+) 组数据：(.+)$/, "$1 sent $2 items: $3"],
  [/^(.+) 退回：(.+)$/, "$1 returned: $2"],
  [/^(.+) 提交待评审$/, "$1 requested review"],
  [/^(.+) 发来 (\d+) 组已发布版本。$/, "$1 sent $2 released revisions."],
  [/^交付包 #(\d+) 已签发，包校验 (.+)$/, "Package #$1 issued · Checksum $2"],
  [/^交付包 #(\d+) 已(确认采用|退回)$/, (_, id, state) => `Package #${id} ${state === "退回" ? "returned" : "accepted"}`],
  [/^已绑定模型表面坐标：(.+)。批注归属于 (.+)，后续升版不会覆盖这条记录。$/, "Surface point: $1. This note stays with $2 across revisions."],
  [/^正式交付只能包含已发布版本。请先处理：(.+)$/, "Only released revisions can be delivered. Check: $1"],
];

function translate(text) {
  const value = text.trim();
  if (!en || !/[一-龥]/.test(value)) return text;
  let result = label(value);
  if (result === value) {
    const rule = patterns.find(([re]) => re.test(value));
    if (rule) result = value.replace(...rule);
    else result = value.replace(/(^| · |　)(工程|A面|已发布|待评审|已退回|当前|已采用|冻结)(?=$| · |　| V\d+)/g,
      (_, sep, token) => sep + label(token));
  }
  return text.replace(value, () => result);
}

export const notify = text => window.alert(translate(text));
export const ask = text => window.prompt(translate(text));

// Preserve the original string per node, including when the application updates it.
const originals = new WeakMap();
const attrs = ["title", "aria-label", "placeholder"];
function localize(node, attr) {
  const current = attr ? node.getAttribute(attr) : node.data;
  if (!current) return;
  const saved = originals.get(node) || {};
  const prior = saved[attr];
  const source = prior?.shown === current ? prior.source : current;
  const shown = translate(source);
  if (shown === current) return;
  if (attr) node.setAttribute(attr, shown);
  else {
    const option = node.parentElement;
    if (option.tagName === "OPTION" && !option.hasAttribute("value")) option.value = option.textContent;
    node.data = shown;
  }
  saved[attr] = { source, shown };
  originals.set(node, saved);
}
const skip = [
  "script","style","textarea","svg","[translate=no]","#projects","#memberProject","#memberUser",
  "#accountName",".detail-name",".detail-code",".file-card b",".note-card p",".note-card b",".pending-user b",
  "#history td:nth-child(3)", "#history td:nth-child(4)", ".admin-section td:nth-child(-n+2)",
  "#form > .property-grid dd:nth-child(-n+8)", ".review-actor b", "select[name=recipientId]",
].join(",");
function visit(node) {
  if (node.nodeType === 3) {
    if (node.parentElement && !node.parentElement.matches(".row button div") && !node.parentElement.closest(skip)) localize(node);
    return;
  }
  if (node.nodeType !== 1 || node.matches(skip)) return;
  for (const attr of attrs) if (node.hasAttribute(attr)) localize(node, attr);
  for (const child of node.childNodes) visit(child);
}
const observer = new MutationObserver(records => {
  for (const record of records) {
    if (record.type === "attributes") localize(record.target, record.attributeName);
    else if (record.type === "characterData") visit(record.target);
    else for (const node of record.addedNodes) if (node.isConnected) visit(node);
  }
});
const button = document.querySelector("#language");
function apply() {
  observer.disconnect();
  document.documentElement.lang = en ? "en" : "zh-CN";
  button.textContent = en ? "中文" : "English";
  button.title = en ? "切换至中文" : "Switch to English";
  visit(document.querySelector("title"));
  visit(document.body);
  if (en) observer.observe(document.body, { childList: true, characterData: true, subtree: true, attributeFilter: attrs });
}
button.onclick = () => {
  en = !en;
  localStorage.setItem(key, en ? "en" : "zh-CN");
  apply();
};
apply();
