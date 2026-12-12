const {contextBridge, ipcRenderer} = require('electron')

// Only the application view has this preload; the connection page uses it to
// read and set the server address.
contextBridge.exposeInMainWorld('agentboardDesktop', {
  invoke: (message) => ipcRenderer.invoke('desktop-app', message),
})
