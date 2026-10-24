/** 日志模块：文件日志 + 回调（GUI 实时显示）双通道（移植自 rewards/logger.py）。 */

import fs from 'node:fs'
import path from 'node:path'
import { nowHMS } from './utils'

export type LogCallback = (line: string) => void

/** 日志器：每条日志同步写入文件与回调（主进程单线程，写量低，采用同步追加保证落盘）。 */
export class Logger {
  private callback: LogCallback | null = null
  private filePath: string | null = null

  constructor(logDir = '', callback: LogCallback | null = null) {
    this.callback = callback
    if (logDir) {
      try {
        fs.mkdirSync(logDir, { recursive: true })
        this.filePath = path.join(logDir, 'rewards.log')
      } catch {
        this.filePath = null
      }
    }
  }

  setCallback(cb: LogCallback | null): void {
    this.callback = cb
  }

  private write(line: string): void {
    if (this.filePath) {
      try {
        fs.appendFileSync(this.filePath, line + '\n', 'utf-8')
      } catch {
        // 写入失败静默
      }
    }
    if (this.callback) {
      try {
        this.callback(line)
      } catch {
        // 回调异常静默
      }
    }
  }

  private emit(icon: string, msg: string): void {
    this.write(`${nowHMS()} ${icon} ${msg}`)
  }

  // ---- 语义化接口 ----
  info(msg: string): void {
    this.emit('ℹ️', msg)
  }

  ok(msg: string): void {
    this.emit('✅', msg)
  }

  warn(msg: string): void {
    this.emit('🟡', msg)
  }

  error(msg: string): void {
    this.emit('🔴', msg)
  }

  step(msg: string): void {
    this.emit('🚀', msg)
  }

  raw(icon: string, msg: string): void {
    this.emit(icon, msg)
  }

  close(): void {
    // 同步追加模式无需资源释放；保留接口以兼容调用方
    this.callback = null
  }
}
