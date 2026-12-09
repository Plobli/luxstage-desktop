const { contextBridge, ipcRenderer } = require('electron')

// Schnittstelle für Web-App und Startseite.
// eos.*: Pult-Sync (OSC im Hauptprozess, siehe eos-sync.js).
// offlineMirror.*: zweite Ablage des Offline-Datenstands als Datei (siehe offline-mirror.js).
contextBridge.exposeInMainWorld('luxstageDesktop', {
  isDesktop: true,
  platform: process.platform,
  getInfo: () => ipcRenderer.invoke('app:info'),
  openRegister: () => ipcRenderer.invoke('app:open-register'),
  openDemo: () => ipcRenderer.invoke('app:open-demo'),
  setServer: (value) => ipcRenderer.invoke('app:set-server', value),
  onMenu: (callback) => {
    const handler = (_event, action) => callback(action)
    ipcRenderer.on('menu:action', handler)
    return () => ipcRenderer.removeListener('menu:action', handler)
  },
  setBadge: (count) => ipcRenderer.invoke('app:set-badge', count),
  offlineMirror: {
    write: (key, text) => ipcRenderer.invoke('offline-mirror:write', key, text),
    read: (key) => ipcRenderer.invoke('offline-mirror:read', key),
    remove: (key) => ipcRenderer.invoke('offline-mirror:remove', key),
  },
  eos: {
    getHost: () => ipcRenderer.invoke('eos:get-host'),
    fetchPatch: (host, port) => ipcRenderer.invoke('eos:fetch-patch', { host, port }),
    fetchGroups: (host, port) => ipcRenderer.invoke('eos:fetch-groups', { host, port }),
    // Show-Export (CSV) per OSC; Ergebnis { ok, csv: Uint8Array, size } oder { ok: false, error }.
    fetchCsv: (host, port) => ipcRenderer.invoke('eos:fetch-csv', { host, port }),
    onProgress: (callback) => {
      const handler = (_event, data) => callback(data)
      ipcRenderer.on('eos:progress', handler)
      return () => ipcRenderer.removeListener('eos:progress', handler)
    },
  },
})

// Fenster ohne Fokus: Klasse "window-blurred" am <html> (Web-App kann Farben dämpfen, wie native Mac-Apps).
ipcRenderer.on('window:focus', (_event, focused) => {
  document.documentElement.classList.toggle('window-blurred', !focused)
})
