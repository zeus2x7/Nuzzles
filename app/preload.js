/* Nuzzles — preload bridge. Licensed under the Apache License, Version 2.0 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bat', {
  onUpdate: (cb) => ipcRenderer.on('bat:update', (_e, payload) => cb(payload)),
  ready: () => ipcRenderer.send('bat:ready'),
  dragStart: () => ipcRenderer.send('bat:follow-start', 'move'),
  dragEnd: () => ipcRenderer.send('bat:follow-end'),
  resizeStart: () => ipcRenderer.send('bat:follow-start', 'resize'),
  resizeEnd: () => ipcRenderer.send('bat:follow-end'),
  toggleMini: () => ipcRenderer.send('bat:toggle-mini'),
  hide: () => ipcRenderer.send('bat:hide'),
  contextMenu: () => ipcRenderer.send('bat:context-menu'),
  opacityStep: (dir) => ipcRenderer.send('bat:opacity-step', dir > 0 ? 1 : -1),
});
