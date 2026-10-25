/** 路径解析：数据目录（兼容原版“exe 同目录 data\”的便携布局）。 */

import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

/** 应用基准目录：portable 为便携 exe 所在目录；打包后为 exe 所在目录；开发模式为项目根目录。 */
export function baseDir(): string {
  // electron-builder portable 目标会设置该变量：便携 exe 所在目录（数据应持久化在其旁）
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR
  if (typeof portableDir === 'string' && portableDir.trim() !== '') {
    return path.resolve(portableDir)
  }
  if (app.isPackaged) {
    return path.dirname(app.getPath('exe'))
  }
  // out/main -> 项目根
  return path.resolve(__dirname, '..', '..')
}

/** 数据目录。优先 exe 同目录（与原版一致，方便整体拷贝迁移）；
 * 若该目录不可写（如安装到受保护目录），回退到系统 userData。 */
export function dataDir(): string {
  const base = baseDir()
  const data = path.join(base, 'data')
  if (app.isPackaged) {
    try {
      fs.accessSync(base, fs.constants.W_OK)
      return data
    } catch {
      return path.join(app.getPath('userData'), 'data')
    }
  }
  return data
}

export function configPath(): string {
  return path.join(dataDir(), 'config.json')
}

export function logsDir(): string {
  return path.join(dataDir(), 'logs')
}

/** 应用图标路径：优先 exe 同级 resources（原版布局），其次 asar 内 resources（electron-builder 打包）。 */
export function iconPath(): string {
  const candidates = [path.join(baseDir(), 'resources', 'icon.ico'), path.join(app.getAppPath(), 'resources', 'icon.ico')]
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p
    } catch {
      // 忽略并尝试下一个候选
    }
  }
  return candidates[0]!
}
