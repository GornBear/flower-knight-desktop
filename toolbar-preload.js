const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fkg', {
  getState: () => ipcRenderer.invoke('fkg:state'),
  setVolume: (v) => ipcRenderer.send('fkg:volume', v),
  setMuted: (m) => ipcRenderer.send('fkg:muted', m),
  setOnTop: (b) => ipcRenderer.send('fkg:ontop', b),
  reload: () => ipcRenderer.send('fkg:reload'),
  home: () => ipcRenderer.send('fkg:home'),
  wiki: () => ipcRenderer.send('fkg:wiki'),
  focusGame:() => ipcRenderer.send('fkg:focus-game'),
  shotSave: () => ipcRenderer.invoke('fkg:shot-save'),
  shotCopy: () => ipcRenderer.invoke('fkg:shot-copy'),
  onState: (cb) => ipcRenderer.on('fkg:state', (_e, s) => cb(s)),
  onStalled: (cb) => ipcRenderer.on('fkg:stalled', (_e, v) => cb(v)),
});
