/** Electron 主进程入口：窗口创建、生命周期、安全配置、运行时装配。 */

import { app, BrowserWindow, shell } from 'electron'
import path from 'node:path'
import { AppRuntime } from './runtime'
import { registerIpc } from './ipc'
import { APP_NAME, APP_VERSION } from './runtime'
import { iconPath } from './paths'

// 单实例锁：避免重复启动
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  let runtime: AppRuntime | null = null

  app.setAppUserModelId('com.msrewards.automator')

  function createWindow(): void {
    const win = new BrowserWindow({
      width: 1020,
      height: 660,
      minWidth: 900,
      minHeight: 580,
      title: `${APP_NAME} v${APP_VERSION}`,
      icon: iconPath(),
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true
      }
    })

    // 禁止渲染进程新开任意窗口：外部链接一律交给系统浏览器
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//.test(url)) {
        void shell.openExternal(url)
      }
      return { action: 'deny' }
    })
    win.webContents.on('will-navigate', (e, url) => {
      const current = win.webContents.getURL()
      if (url !== current && /^https?:\/\//.test(url)) {
        e.preventDefault()
        void shell.openExternal(url)
      }
    })

    win.once('ready-to-show', () => win.show())

    // 冒烟测试模式：验证 preload 桥接 / IPC / nodeIntegration 关闭
    if (process.env['SMOKE_TEST'] === '1') {
      // 物化配置目录，便于验证数据路径解析（portable 应落在 PORTABLE_EXECUTABLE_DIR\data）
      try {
        runtime?.cfg.save()
      } catch {
        // 冒烟模式下数据目录不可写时也允许继续
      }
      win.webContents.once('did-finish-load', () => {
        void win.webContents
          .executeJavaScript(
            `(async () => {
              const info = await window.msApi.getAppInfo()
              return {
                bridge: typeof window.msApi,
                name: info.name,
                version: info.version,
                nodeIntegration: typeof require,
                processType: typeof process
              }
            })()`
          )
          .then((probe) => {
            console.log('SMOKE_RESULT ' + JSON.stringify(probe))
            console.log('SMOKE_READY')
          })
          .catch((err) => console.log('SMOKE_ERROR ' + String(err?.message ?? err)))
          .finally(() => {
            setTimeout(() => app.quit(), 1200)
          })
      })
    }

    // 开发模式加载 Vite Dev Server；生产加载打包后的 HTML
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      void win.loadURL(devUrl)
    } else {
      void win.loadFile(path.join(__dirname, '../renderer/index.html'))
    }
  }

  app.on('second-instance', () => {
    const wins = BrowserWindow.getAllWindows()
    if (wins.length > 0) {
      const w = wins[0]
      if (w.isMinimized()) w.restore()
      w.focus()
    }
  })

  app.whenReady().then(() => {
    runtime = new AppRuntime()
    registerIpc(runtime)
    createWindow()

    app.on('activate', () => {
      // macOS 重新激活时恢复窗口
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => {
    runtime?.taskManager?.stop()
    runtime?.log.close()
  })

  // 全局异常兜底：记录而非崩溃
  process.on('uncaughtException', (err) => {
    try {
      runtime?.log.error(`未捕获异常: ${err?.stack ?? String(err)}`)
    } catch {
      // 忽略
    }
  })
  process.on('unhandledRejection', (reason) => {
    try {
      runtime?.log.error(`未处理的 Promise 拒绝: ${String(reason)}`)
    } catch {
      // 忽略
    }
  })
}
