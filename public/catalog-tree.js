// Expansion is local to a project and independent of the assembled revisions.
const collapsed = new Set(), expanded = new Set();
const icon = name => lucide.createElement(lucide.icons[name]).outerHTML;
const folder = icon("Folder"), projectIcon = icon("Boxes"), cube = icon("Box");
const revision = icon("Files"), documentIcon = icon("File"), preview = icon("Eye");
const partId = (project, k) => JSON.stringify([project, k]);
export function openProject(name) { collapsed.delete(name); }
export function revealPart(project, k) {
  openProject(project);
  const id = partId(project, k);
  expanded.add(id);
  collapsed.delete(id);
}
export function toggleBranch(button) {
  const { expand, treeToggle, project } = button.dataset;
  const id = expand ?? treeToggle ?? project;
  const open = button.getAttribute("aria-expanded") !== "true";
  const branch = expand ? button.parentElement.nextElementSibling : button.nextElementSibling;
  branch.hidden = !open;
  button.setAttribute("aria-expanded", open);
  if (expand) open ? expanded.add(id) : expanded.delete(id);
  open ? collapsed.delete(id) : collapsed.add(id);
}
export function expandTree(list, open) {
  for (const button of list.querySelectorAll(".tree-root.current,[data-tree-toggle],[data-expand]")) {
    const target = open || button.hasAttribute("data-project");
    if (button.getAttribute("aria-expanded") !== String(target)) toggleBranch(button);
  }
}
export function renderTree(list, { projects, project, visible, versions, choice,
  selected, focus, groupOf, key, ver, esc, searching }) {
  function part(r) {
    const k = key(r), history = versions.get(k), assembled = choice.get(k);
    const id = partId(project, k), focused = history.some(x => x.id === focus);
    const open = expanded.has(id) || searching || (focused && !collapsed.has(id));
    const active = selected.has(assembled?.id) || focused;
    const label = r, latest = history[0];
    return `<div class="tree-part">
      <div class="tree-part-head row ${active ? "active" : ""}">
        <button class="tree-disclosure" data-expand="${esc(id)}" aria-expanded="${open}" aria-label="版本历史"></button>
        <input type="checkbox" aria-label="装配${esc(r.name)}" ${assembled ? "checked" : ""} data-id="${label.id}">
        <button class="part-link" data-id="${label.id}" title="${esc(r.code)} · ${esc(r.name)} · ${r.type} · ${esc(r.variant || '通用')} · ${esc(r.status)}">
          ${cube}<span translate="no">${esc(r.code)} · ${esc(r.name)}</span><small>${r.type}</small>
        </button>
        <em title="${esc(label.status)}">${ver(label)}${latest.status === '待评审' ? '<i title="待评审"></i>' : ''}</em>
      </div>
      <div class="tree-versions tree-children" ${open ? "" : "hidden"}>${history.map(item => {
        const current = focus === item.id, used = assembled?.id === item.id;
        const state = item.status === '已发布' ? 'released' : item.status === '待评审' ? 'pending' : item.status === '已退回' ? 'rejected' : 'withdrawn';
        return `<button class="tree-version ${current ? 'current' : ''}" data-tree-version data-id="${item.id}" title="${esc(item.src.label)} · ${esc(item.author)}">
          ${revision}<span>${ver(item)}</span>${used ? '<small>已装配</small>' : ''}<small class="${state}">${esc(item.status)}</small>
        </button>${current ? `<div class="tree-children">${[item.src,item.view].filter(Boolean).map((file,i) =>
          `<button class="tree-file" data-id="${item.id}" title="${esc(file.label)}">${i ? preview : documentIcon}<span translate="no">${esc(file.label)}</span></button>`).join('')}</div>` : ''}`;
      }).join("")}</div>
    </div>`;
  }
  function group() { return { children: new Map(), parts: [], count: 0 }; }
  const root = group();
  let depth = 2;
  for (const item of visible) {
    const assembly = groupOf(item);
    const paths = (item.assemblyPath || '').split(/[\\/]+/).map(x => x.trim()).filter(Boolean);
    while (paths.length && [assembly,project,'整车'].includes(paths[0])) paths.shift();
    depth = Math.max(depth, paths.length + 2);
    let parent = root;
    for (const name of [assembly, ...paths]) {
      if (!parent.children.has(name)) parent.children.set(name, group());
      parent = parent.children.get(name);
      parent.count++;
    }
    parent.parts.push(item);
  }
  function contents(node, path = []) {
    return [...node.children].map(([name, child]) => {
      const segments = [...path, name], id = JSON.stringify([project,segments]);
      const open = !collapsed.has(id) || searching;
      return `<section class="tree-branch"><button class="tree-branch-toggle" data-tree-toggle="${esc(id)}" aria-expanded="${open}">
        ${folder}<span title="${esc(name)}">${esc(name)}</span><small>${child.count}</small>
      </button><div class="tree-children" ${open ? '' : 'hidden'}>${contents(child, segments)}</div></section>`;
    }).join('') + node.parts.map(part).join('');
  }
  list.style.setProperty("--tree-min", `${174 + depth * 15}px`);
  list.innerHTML = `<div class="catalog-tree">${projects.map(name => {
    const current = project === name;
    const open = current && (!collapsed.has(name) || searching);
    return `<button class="tree-root ${current ? 'current' : ''}" data-project="${esc(name)}" aria-expanded="${open}">
      ${projectIcon}<span translate="no" title="${esc(name)}">${esc(name)}</span>${current ? `<small>${visible.length}</small>` : ''}
    </button>${current ? `<div class="project-contents tree-children" ${open ? '' : 'hidden'}>${contents(root) || '<p>没有匹配的零件</p>'}</div>` : ''}`;
  }).join('') || '<p>没有匹配的零件</p>'}</div>`;
}
