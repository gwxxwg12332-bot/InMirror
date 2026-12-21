'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);
const subscribe = (channel, callback) => {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld('inmirror', {
  app: {
    info: () => invoke('app:info'),
    openExternal: (url) => invoke('app:openExternal', url),
    openPath: (target) => invoke('app:openPath', target),
    showItemInFolder: (target) => invoke('app:showItemInFolder', target),
    copy: (text) => invoke('app:copy', text)
  },
  settings: {
    get: () => invoke('settings:get'),
    update: (patch) => invoke('settings:update', patch)
  },
  dialog: {
    pick: (payload) => invoke('dialog:pick', payload)
  },
  engine: {
    info: (force) => invoke('engine:info', force),
    install: () => invoke('engine:install'),
    chooseDir: () => invoke('engine:chooseDir'),
    onProgress: (cb) => subscribe('engine:progress', cb)
  },
  devices: {
    list: () => invoke('devices:list'),
    refresh: () => invoke('devices:refresh'),
    onUpdate: (cb) => subscribe('devices:update', cb)
  },
  wireless: {
    pair: (payload) => invoke('wireless:pair', payload),
    connect: (payload) => invoke('wireless:connect', payload),
    disconnect: (payload) => invoke('wireless:disconnect', payload),
    enable: (payload) => invoke('wireless:enable', payload),
    hotspot: (payload) => invoke('wireless:hotspot', payload)
  },
  mirror: {
    start: (payload) => invoke('mirror:start', payload),
    stop: (payload) => invoke('mirror:stop', payload),
    list: () => invoke('mirror:list'),
    onUpdate: (cb) => subscribe('mirror:update', cb)
  },
  tools: {
    screenshot: (payload) => invoke('tools:screenshot', payload),
    push: (payload) => invoke('tools:push', payload),
    installApk: (payload) => invoke('tools:installApk', payload),
    pull: (payload) => invoke('tools:pull', payload),
    onTransfer: (cb) => subscribe('transfer:update', cb)
  },
  reverse: {
    status: () => invoke('reverse:status'),
    start: (payload) => invoke('reverse:start', payload),
    stop: () => invoke('reverse:stop'),
    onUpdate: (cb) => subscribe('reverse:update', cb)
  },
  logs: {
    list: () => invoke('logs:list'),
    clear: () => invoke('logs:clear'),
    onEntry: (cb) => subscribe('log:entry', cb)
  },
  theme: {
    onChange: (cb) => subscribe('theme:changed', cb)
  },
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch (err) {
      return '';
    }
  }
});
