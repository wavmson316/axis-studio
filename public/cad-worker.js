importScripts("/occt-import-js/dist/occt-import-js.js");
self.onmessage = async ({data}) => {
  try {
    const occt = await occtimportjs({
      locateFile: name => "/occt-import-js/dist/" + name,
    });
    self.postMessage(occt.ReadFile(data.format, data.buffer, data.params));
  } catch {
    self.postMessage({success:false});
  }
};
