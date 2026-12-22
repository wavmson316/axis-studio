import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { gzipSync } from "node:zlib";
import { allowed, hash, validVersion, runtime } from "./updates.mjs";

const root = import.meta.dirname;
const privateFile = path.join(os.homedir(),".axis-publisher","signing.pem");
const publicFile = path.join(root,"update-public.pem");
const [version, notes] = process.argv.slice(2);
if (version === "--init") {
  if (fs.existsSync(publicFile) || fs.existsSync(privateFile)) throw Error("Signing key already exists");
  const keys = crypto.generateKeyPairSync("ed25519");
  fs.mkdirSync(path.dirname(privateFile),{recursive:true,mode:0o700});
  fs.writeFileSync(privateFile,keys.privateKey.export({format:"pem",type:"pkcs8"}),{flag:"wx",mode:0o600});
  fs.writeFileSync(publicFile,keys.publicKey.export({format:"pem",type:"spki"}),{flag:"wx"});
  console.log("AXIS publisher initialized");
} else {
  if (!validVersion(version) || !notes || notes.length > 3000) throw Error('npm run release:server -- 0.2.1 "更新说明"');
  const files = {};
  for (const name of ["application.mjs","seed.mjs","wire.mjs", ...fs.readdirSync(path.join(root,"public")).map(f => "public/"+f)]) {
    if (allowed(name)) files[name] = fs.readFileSync(path.join(root,name)).toString("base64");
  }
  for (const name of fs.readdirSync(path.join(root,"demo","300sl"))) {
    const relative = `demo/300sl/${name}`;
    if (allowed(relative)) files[relative] = fs.readFileSync(path.join(root,relative)).toString("base64");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root,"package.json")));
  files["package.json"] = Buffer.from(JSON.stringify({...pkg, version})).toString("base64");
  const bundle = gzipSync(JSON.stringify(files),{level: 3});
  const payload = JSON.stringify({ product:"axis-server",version,notes,runtime:runtime(root),sha256:hash(bundle),published:new Date().toISOString() });
  const signature = crypto.sign(null,Buffer.from(payload),fs.readFileSync(privateFile)).toString("base64");
  if (!crypto.verify(null,Buffer.from(payload),fs.readFileSync(publicFile),Buffer.from(signature,"base64"))) throw Error("Incorrect publisher key");
  const out = path.join(root,"update-release");
  fs.mkdirSync(out,{recursive:true});
  fs.writeFileSync(path.join(out,`axis-${version}.gz`),bundle,{flag:"wx"});
  fs.writeFileSync(path.join(out,"latest.json"),JSON.stringify({payload,signature}));
  console.log(out);
}
