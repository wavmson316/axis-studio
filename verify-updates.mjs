import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import https from "node:https";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";

// Separate application, signing identity, TLS endpoint and catalog for this test.
fs.mkdirSync(path.join(import.meta.dirname, ".taste-skill"), { recursive: true });
const root = fs.mkdtempSync(path.join(import.meta.dirname, ".taste-skill", "update-test-"));
const tls = fs.mkdtempSync(path.join(os.tmpdir(),"axis-local-tls-"));
const env = {...process.env, HOST:"127.0.0.1",PORT:"0",TRIAL_DIR:path.join(root,"data"),
  USERPROFILE:tls, HOME:tls, NODE_EXTRA_CA_CERTS:path.join(tls,"cert.pem")};
const run = (...args) => execFileSync(process.execPath,args,{cwd:root,env});
let server, feed, browser;
try {
  for (const name of ["package.json","package-lock.json","server.mjs","application.mjs","seed.mjs","wire.mjs","updates.mjs","publish-update.mjs","public","demo"]) {
    fs.cpSync(path.join(import.meta.dirname,name),path.join(root,name),{recursive:true});
  }
  fs.symlinkSync(path.join(import.meta.dirname,"node_modules"),path.join(root,"node_modules"),"junction");
  fs.writeFileSync(path.join(tls,"openssl.cnf"),"[req]\ndistinguished_name=dn\n[dn]\n");
  execFileSync("openssl",["req","-config","openssl.cnf","-x509","-newkey","rsa:2048","-nodes","-keyout","key.pem","-out","cert.pem","-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{cwd:tls,stdio:"pipe"});
  run("publish-update.mjs","--init");
  const build = v => run("publish-update.mjs",v,"AXIS test release");
  build("0.2.1");
  let fault = "signature";
  feed = https.createServer({key:fs.readFileSync(path.join(tls,"key.pem")),cert:fs.readFileSync(env.NODE_EXTRA_CA_CERTS)},(req,res)=>{
    const filename=path.basename(req.url);
    const bytes=fs.readFileSync(path.join(root,"update-release",filename));
    if (filename === "latest.json" && fault === "signature") res.end(bytes.toString().replace("test release","changed"));
    else if (filename.endsWith(".gz") && fault === "bundle") res.end("invalid");
    else res.end(bytes);
  }).listen(0,"127.0.0.1");
  await once(feed,"listening");
  server = spawn(process.execPath,["server.mjs"],{cwd:root,env});
  server.stderr.pipe(process.stderr);
  const url=(await once(server.stdout,"data"))[0].toString().trim();
  browser = await chromium.launch({channel:"chrome",args:["--enable-unsafe-swiftshader"]});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const api=page.request, base=url+"/api/admin/updates";
  assert.equal((await api.get(base)).status(),401);
  await api.post(url+"/api/auth/login",{data:{username:"admin",password:"admin"}});
  assert.equal((await api.get(base)).status(),428);
  await api.post(url+"/api/auth/change-password",{data:{currentPassword:"admin",newPassword:"TemporaryTest42"}});
  const parts=(await (await api.get(url+"/catalog")).json()).rows.length;
  assert.equal((await api.post(base+"/source",{data:{url:"http://localhost/"}})).status(),400);
  async function until(test) {
    let state;
    for(let i=0;i<120;i++) {
      try { state=await (await api.get(base,{timeout:1000})).json(); } catch {}
      if(state && test(state)) return state;
      await delay(250);
    }
    throw Error(JSON.stringify(state));
  }
  await page.goto(url);
  await page.click("#account");
  await page.click("#openAdmin");
  await page.fill("#updateUrl",`https://127.0.0.1:${feed.address().port}/axis/`);
  await page.click("#updateSave");
  await until(s=>s.phase==="checkFailed");
  fault="bundle";
  const check=async()=> (await api.post(base+"/check",{data:{}})).json();
  const install=async state=>assert.equal((await api.post(base+"/install",{data:{sha256:state.latest.sha256}})).status(),202);
  await install(await check());
  await until(s=>s.phase==="installFailed");
  fault="";
  await check();
  await page.reload();
  await page.click("#updateBadge");
  await page.waitForSelector("#updateInstall");
  await page.screenshot({path:".taste-skill/axis-update-test.png"});
  page.on("dialog",d=>d.accept());
  await page.click("#updateInstall");
  const installed=await until(s=>s.current==="0.2.1" && s.phase==="current");
  assert(installed.backup);
  await page.reload();
  await page.waitForSelector("#list .row");
  await page.waitForFunction(()=>document.querySelector("#info").textContent.includes("已显示 11 / 11"),null,{timeout:10000});
  assert.equal((await (await api.get(url+"/catalog")).json()).rows.length,parts);
  fs.writeFileSync(path.join(root,"application.mjs"),'throw Error("intentional startup failure");');
  build("0.2.2");
  await install(await check());
  const restored=await until(s=>s.result==="rolledBack");
  assert.equal(restored.current,"0.2.1");
  assert.equal((await (await api.get(url+"/catalog")).json()).rows.length,parts);
  console.log("HTTPS update: permissions, signature, integrity, browser install, catalog retention and rollback OK");
} finally {
  await browser?.close();
  if (server?.exitCode===null) { const closed=once(server,"exit");server.kill();await closed; }
  feed?.close();
  if(fs.existsSync(path.join(root,"node_modules"))) fs.unlinkSync(path.join(root,"node_modules"));
  for (const [target, parent, prefix] of [[root,path.join(import.meta.dirname,".taste-skill"),"update-test-"],[tls,os.tmpdir(),"axis-local-tls-"]]) {
    if (path.dirname(fs.realpathSync(target))===fs.realpathSync(parent) && path.basename(target).startsWith(prefix)) fs.rmSync(target,{recursive:true,force:true});
  }
}
