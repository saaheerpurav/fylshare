const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('fylshare', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  selectSaveFolder: () => ipcRenderer.invoke('app:select-save-folder'),
  openSaveFolder: () => ipcRenderer.invoke('app:open-save-folder'),
  copyConnectUrl: () => ipcRenderer.invoke('app:copy-connect-url'),
  refreshPairing: () => ipcRenderer.invoke('app:refresh-pairing'),
  addOutgoingFiles: () => ipcRenderer.invoke('app:add-outgoing-files'),
  addOutgoingDroppedFiles: (paths) => ipcRenderer.invoke('app:add-outgoing-dropped-files', paths),
  addOutgoingText: (text) => ipcRenderer.invoke('app:add-outgoing-text', text),
  removeOutgoing: (id) => ipcRenderer.invoke('app:remove-outgoing', id),
  revealReceived: (id) => ipcRenderer.invoke('app:reveal-received', id),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('app:state', listener);
    return () => ipcRenderer.removeListener('app:state', listener);
  }
});
