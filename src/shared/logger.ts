/** 日志模块：文件日志 + 回调（GUI 实时显示）双通道（移植自 rewards/logger.py） */

import fs from 'node:fs'
import path from 'node:path'
import { nowHMS } from './utils'

export type LogCallback = (line: string) => void

/** 线程安全日志器（主进程单线程；每条日志同时写入文件与回调）。 */
export class Logger {
  private callback: LogCallback | null = null
  private file: fs.WriteStream | null = null

  constructor(logDir = '', callback: LogCallback | null = null) {
    this.callback = callback
    if (logDir) {
      try {
        fs.mkdirSync(logDir, { recursive: true })
        const filePath = path.join(logDir, 'rewards.log')
        this.file = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf-8' })
      } catch {
        this.file = null
      }
    }
  }

  setCallback(cb: LogCallback | null): void {
    this.callback = cb
  }

  private write(line: string): void {
    if (this.file) {
      try {
        this.file.write(line + '\n')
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
    if (this.file) {
      try {
        this.file.end()
      } catch {
        // 忽略
      }
      this.file = null
    }
  }
}
