'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captureApi', {
  ready: () => ipcRenderer.send('reverse:capture-ready'),
  error: (message) => ipcRenderer.send('reverse:capture-error', String(message || '')),
  sendFrame: (bytes, width, height) => ipcRenderer.send('reverse:frame', bytes, width, height),
  onConfig: (cb) => {
    if (typeof cb !== 'function') return;
    ipcRenderer.on('reverse:capture-config', (event, cfg) => {
      try { cb(cfg || {}); } catch (err) { /* ignore */ }
    });
  }
});
