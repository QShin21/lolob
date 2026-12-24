const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('riftcastEngine', Object.freeze({
  prepareCapture: source => ipcRenderer.invoke('riftcast-engine:prepare', source),
  releaseCapture: () => ipcRenderer.invoke('riftcast-engine:release'),
}));
