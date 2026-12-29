'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('usPrintingsDesktop', {
  isDesktop: true,
  getInfo: () => ipcRenderer.invoke('erp:get-desktop-info'),
  openDataFolder: () => ipcRenderer.invoke('erp:open-data-folder'),
  openBackupsFolder: () => ipcRenderer.invoke('erp:open-backups-folder'),
});
