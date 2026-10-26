/** Preload 安全桥接：contextIsolation 下仅暴露白名单 API。
 *
 * 渲染进程无 Node.js 权限；所有能力经由显式注册的 IPC 通道，
 * 通道名与参数在主进程 ipc.ts 中二次校验。
 */

import { contextBridge, ipcRenderer } from 'electron'
import type {
  AccountChangedInfo,
  AccountInfo,
  AppConfig,
  AppInfo,
  MsApi,
  PointsInfo,
  TaskRunStatus
} from '../shared/types'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: MsApi = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke('config:get'),
  setConfig: (section: string, key: string, value: unknown): Promise<boolean> =>
    ipcRenderer.invoke('config:set', section, key, value),
  listAccounts: (): Promise<AccountInfo[]> => ipcRenderer.invoke('accounts:list'),
  addAccount: (name: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('accounts:add', name),
  removeAccount: (id: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('accounts:remove', id),
  setCurrentAccount: (id: string): Promise<boolean> => ipcRenderer.invoke('accounts:setCurrent', id),
  refreshPoints: (): Promise<PointsInfo> => ipcRenderer.invoke('points:refresh'),
  refreshSession: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('session:refresh'),
  startTasks: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('tasks:start'),
  startAllTasks: (): Promise<{ ok: boolean; message: string }> => ipcRenderer.invoke('tasks:startAll'),
  stopTasks: (): Promise<boolean> => ipcRenderer.invoke('tasks:stop'),
  getTaskStatus: (): Promise<TaskRunStatus> => ipcRenderer.invoke('tasks:status'),
  testNotify: (): Promise<string[]> => ipcRenderer.invoke('notice:test'),
  openRedeem: (): Promise<void> => ipcRenderer.invoke('redeem:open'),
  onLog: (cb: (line: string) => void): (() => void) => subscribe<string>('log:line', cb),
  onAuthProgress: (cb: (message: string) => void): (() => void) => subscribe<string>('auth:progress', cb),
  onAuthDone: (cb: (result: { ok: boolean; message: string }) => void): (() => void) =>
    subscribe<{ ok: boolean; message: string }>('auth:done', cb),
  onTaskStatus: (cb: (status: TaskRunStatus) => void): (() => void) => subscribe<TaskRunStatus>('task:status', cb),
  onAccountsChanged: (cb: (info: AccountChangedInfo) => void): (() => void) =>
    subscribe<AccountChangedInfo>('accounts:changed', cb),
  onPointsThreshold: (cb: (hit: { balance: number; threshold: number; message: string }) => void): (() => void) =>
    subscribe<{ balance: number; threshold: number; message: string }>('points:threshold', cb)
}

contextBridge.exposeInMainWorld('msApi', api)
