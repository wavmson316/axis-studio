import {execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const url = `http://127.0.0.1:${process.env.PORT || 5186}`;
async function ready() {
  try {
    const response = await fetch(url + '/health', {signal: AbortSignal.timeout(1500)});
    return response.ok && (await response.json()).ok === true;
  } catch {
    return false;
  }
}
if (!await ready()) {
  await import('./server.mjs');
  const deadline = Date.now() + 30000;
  while (!await ready()) {
    if (Date.now() >= deadline) throw new Error(`AXIS 服务启动超时：${url}`);
    await delay(200);
  }
}
execFile('explorer.exe', [url]);
