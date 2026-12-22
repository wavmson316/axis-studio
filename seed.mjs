import * as T from "three";
import { OBJExporter } from "three/addons/exporters/OBJExporter.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const gullwingParts = [
  ["body", "车身外覆盖件", "车身外饰"],
  ["chrome", "镀铬饰件", "车身外饰"],
  ["glass", "车窗及灯罩", "车身外饰"],
  ["grille", "前格栅", "车身外饰"],
  ["inserts", "黑色饰板", "车身外饰"],
  ["seals", "密封条", "车身外饰"],
  ["wheels", "车轮总成", "底盘与车轮"],
  ["chassis", "底盘", "底盘与车轮"],
  ["interior", "座舱内饰", "内饰与仪表"],
  ["gauges", "仪表盘", "内饰与仪表"],
  ["details", "仪表饰件", "内饰与仪表"],
];

export function gullwing(installation, filesDir) {
  const folder = path.join(installation, "demo", "300sl");
  // An older installation may receive the application update without the bundled assets.
  if (!fs.existsSync(folder)) return [];
  return gullwingParts.map(([part, name, system], i) => {
    const data = fs.readFileSync(path.join(folder, `${part}.glb`));
    const hash = createHash("sha256").update(data).digest("hex");
    const target = path.join(filesDir, hash);
    if (!fs.existsSync(target)) fs.writeFileSync(target, data, { flag: "wx" });
    return {
      project: "300 SL Gullwing", demo: "300sl", code: `SL-${String(i+1).padStart(3, "0")}`,
      name, system, type: system === "底盘与车轮" ? "工程" : "CAS", v: 1,
      author: "Nic Cheung", time: new Date(), variant: "通用",
      note: "300 SL · CC BY 4.0 · 按材质拆分的展示模型，非工程尺寸",
      src: { file: hash, hash, label: `300sl-${part}.glb`, size: data.length },
    };
  });
}
export function seed(dir, save) {
  let g = new T.Group(),
    i = 0;
  function part(name, type = "CAS", v = 1) {
    const code = "A01-" + String(++i).padStart(3, "0"),
      label = code + ".obj";
    g.updateMatrixWorld();
    fs.writeFileSync(dir + "/" + label, new OBJExporter().parse(g));
    for (let n = 1; n <= v; n++)
      save({
        project: "A01 演示车型",
        code,
        name,
        type,
        author: type === "CAS" ? "林川" : "周宁",
        v: n,
        note: n === 1 ? "初次发布 · 示例模型" : "复用示例几何验证升版",
        time: new Date(Date.now() - (10 - i + v - n) * 3600000),
        src: { file: label, label, size: fs.statSync(dir + "/" + label).size },
      });
    g = new T.Group();
  }
  function mesh(geo, x, y, z, c) {
    const a = new T.Mesh(geo);
    a.position.set(x, y, z);
    a.name = c;
    g.add(a);
    return a;
  }
  function box(x, y, z, l, h, w, c, r = 12) {
    return mesh(new RoundedBoxGeometry(l, h, w, 3, r), x, y, z, c);
  }
  function loft(rows, c) {
    const p = [],
      idx = [];
    for (const [x, b, t, w, d] of rows) {
      const start = p.length / 3;
      for (const [z, y] of [
        [-w, b],
        [-w, t - 65],
        [-d - 40, t - 12],
        [-d, t],
        [0, t + 18],
        [d, t],
        [d + 40, t - 12],
        [w, t - 65],
        [w, b],
        [0, b],
      ])
        p.push(x, y, z);
      if (start)
        for (let j = 0; j < 10; j++) {
          const a = start + j,
            k = start + ((j + 1) % 10);
          idx.push(a - 10, a, k, k, k - 10, a - 10);
        }
    }
    for (const a of [0, p.length / 3 - 10])
      for (let j = 1; j < 9; j++) idx.push(a, a + j, a + j + 1);
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(p, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    mesh(geo, 0, 0, 0, c);
  }
  loft(
    [
      [-2220, 300, 690, 820, 680],
      [-2000, 240, 810, 930, 800],
      [-1440, 220, 870, 948, 815],
      [-800, 190, 897, 920, 800],
      [650, 190, 930, 920, 795],
      [1410, 220, 960, 953, 820],
      [2050, 285, 900, 912, 800],
      [2190, 350, 850, 850, 720],
    ],
    "paint",
  );
  part("车身外覆盖件", "CAS", 3);
  loft(
    [
      [-1150, 840, 935, 827, 740],
      [-360, 879, 1385, 823, 622],
      [0, 880, 1430, 820, 630],
      [670, 889, 1410, 823, 630],
      [1040, 890, 1310, 825, 650],
      [1740, 920, 960, 825, 755],
    ],
    "glass",
  );
  for (const z of [-820, 820]) box(250, 1130, z, 85, 460, 18, "dark");
  part("风挡及侧窗");
  loft(
    [
      [-460, 1320, 1350, 700, 600],
      [-310, 1360, 1410, 710, 635],
      [0, 1410, 1455, 730, 637],
      [690, 1395, 1435, 720, 630],
      [1070, 1270, 1325, 704, 622],
    ],
    "paint",
  );
  part("车顶总成");
  box(-2110, 355, 0, 330, 315, 1810, "paint", 105);
  box(-2270, 322, 0, 55, 161, 1350, "dark", 25);
  box(-2210, 206, 0, 190, 55, 1800, "dark");
  part("前保险杠", "CAS", 2);
  box(-2220, 624, 0, 40, 95, 1570, "dark");
  for (const z of [-595, 595]) {
    box(-2243, 637, z, 12, 30, 348, "light");
    box(-2100, 675, z * 1.5, 370, 40, 65, "light");
  }
  part("前灯组");
  for (const z of [-1015, 1015]) {
    box(-640, 940, z, 136, 42, 260, "dark");
    box(-654, 993, z * 1.07, 190, 111, 208, "paint", 52);
  }
  part("外后视镜");
  for (const x of [-1420, 1420]) {
    for (const s of [-1, 1]) {
      const disk = (r, h, z, c) =>
        mesh(new T.CylinderGeometry(r, r, h, 64), x, 373, s * z, c).rotateX(
          Math.PI / 2,
        );
      disk(384, 68, 948, "dark");
      disk(372, 250, 905, "rubber");
      disk(274, 22, 1031, "metal");
      disk(250, 23, 1034, "dark");
      disk(74, 35, 1047, "metal");
      for (let j = 0; j < 10; j++)
        box(x, 373, s * 1051, 35, 510, 15, "metal").rotateZ((j * Math.PI) / 10);
    }
    part(x < 0 ? "前轮总成" : "后轮总成", "工程");
  }
  for (const z of [-925, 925]) box(0, 211, z, 2060, 95, 115, "dark");
  part("侧裙总成", "工程");
}
