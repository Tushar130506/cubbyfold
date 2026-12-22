const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cubbyfold', {
  ask: async (name, ...args) => {
    const { value, error } = await ipcRenderer.invoke('cubbyfold', name, ...args);
    if (error) throw new Error(error);
    return value;
  },
  onChanged: (fn) => { ipcRenderer.on('changed', () => fn()); },
});
