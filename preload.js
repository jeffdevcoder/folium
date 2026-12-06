const { contextBridge, ipcRenderer } = require('electron');

// Erros de ipcRenderer.invoke chegam como "Error invoking remote method 'x': Error: msg" — limpamos isso.
const call = async (ch, ...args) => {
  try {
    return await ipcRenderer.invoke(ch, ...args);
  } catch (e) {
    const msg = String(e && e.message ? e.message : e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
    throw new Error(msg);
  }
};

contextBridge.exposeInMainWorld('api', {
  platform: process.platform,
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
  },
  pickPdf: () => call('pdf:pick'),
  book: {
    begin: () => call('book:begin'),
    page: (jobId, page) => call('book:page', jobId, page),
    finish: (jobId, meta) => call('book:finish', jobId, meta),
    cancel: (jobId) => call('book:cancel', jobId),
  },
  library: {
    list: () => call('library:list'),
    remove: (id) => call('library:remove', id),
    reveal: (id) => call('library:reveal', id),
    export: (id) => call('library:export', id),
  },
  kindle: {
    status: () => call('kindle:status'),
    send: (bookId, documentsDir) => call('kindle:send', bookId, documentsDir),
    eject: (documentsDir) => call('kindle:eject', documentsDir),
  },
  settings: {
    get: () => call('settings:get'),
    set: (s) => call('settings:set', s),
  },
  mail: {
    test: () => call('mail:test'),
    send: (bookId) => call('mail:send', bookId),
  },
  update: {
    check: () => call('update:check'),
    download: (url) => call('update:download', url),
  },
  openExternal: (url) => call('open:external', url),
});
