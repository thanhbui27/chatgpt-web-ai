import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopAPI, DesktopState } from './api';
const api: DesktopAPI = {
  snapshot: () => ipcRenderer.invoke('workbench:snapshot'),
  chooseWorkspace: () => ipcRenderer.invoke('workbench:choose-workspace'),
  connect: () => ipcRenderer.invoke('workbench:connect'),
  openLoginBrowser: () => ipcRenderer.invoke('workbench:manual-login'),
  start: (request) => ipcRenderer.invoke('workbench:start', request),
  cancel: () => ipcRenderer.invoke('workbench:cancel'),
  answer: (id, value) => ipcRenderer.invoke('workbench:answer', id, value),
  loadSession: id => ipcRenderer.invoke('workbench:load-session', id),
  openConversation: () => ipcRenderer.invoke('workbench:open-conversation'),
  subscribe: listener => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopState) => listener(state);
    ipcRenderer.on('workbench:state', handler);
    return () => { ipcRenderer.removeListener('workbench:state', handler); };
  },
};
contextBridge.exposeInMainWorld('workbench', api);
