import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';

const tool=process.env.ALIAS_OBJ_EXE || String.raw`D:\Program Files\Autodesk\AliasAutoStudio2023.0\AliasAutoStudio2027.0\bin\AlToObj.exe`;
let queue=Promise.resolve();
export function convert(dir,src,tolerance=0.02){
  const job=queue.then(async()=>{
    const cwd=await fs.mkdtemp(path.join(os.tmpdir(),'axis-'));
    const tag=randomUUID();
    const file=tag+'.obj';
    try {
      const source=path.join(dir,src.file);
      const stored=await fs.access(source).then(()=>source).catch(()=>path.join(dir,'files',src.file));
      await fs.copyFile(stored,path.join(cwd,tag+'.wire'));
      await promisify(execFile)(tool,['-i',tag+'.wire','-o',file,'-u','2','-t',String(tolerance)],{cwd,windowsHide:true,timeout:240000});
      const out=path.join(cwd,file);
      let faces=false;
      for await(const line of createInterface({input:createReadStream(out)})){
        if(/^f\s/.test(line)){faces=true;break}
      }
      if(!faces)throw Error('No mesh');
      const {size}=await fs.stat(out);
      await fs.copyFile(out,path.join(dir,file));
      return {file,size,label:src.label.replace(/\.wire$/i,'.obj')};
    } finally {
      await fs.rm(cwd,{recursive:true,force:true,maxRetries:3}).catch(()=>{});
    }
  });
  queue=job.catch(()=>{});
  return job;
}
