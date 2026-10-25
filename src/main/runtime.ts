/** 应用运行时单例：装配 Config / Logger / Auth / Session / API / Notifier / TaskManager。
 *
 * 业务逻辑全部运行于主进程；渲染进程通过 IPC 与事件访问受限能力。
 */

import { BrowserWindow } from 'electron'
import { Config } from '@shared/config'
import { Logger } from '@shared/logger'
import { AuthManager } from '@shared/auth'
import { BrowserSession } from '@shared/session'
import { RewardsAPI } from '@shared/api'
import { Notifier } from '@shared/notifier'
import { TaskManager } from '@shared/tasks'
import { APP_NAME, APP_VERSION } from '@shared/constants'
import type { AccountInfo, PointsInfo } from '@shared/types'
import { configPath, logsDir } from './paths'

/** 向所有渲染窗口广播事件。 */
export function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

export class AppRuntime {
  readonly cfg: Config
  readonly log: Logger
  readonly auth: AuthManager
  readonly notifier: Notifier

  /** 当前账号的运行时（切换账号时重建；任务运行中不重建）。 */
  taskManager: TaskManager | null = null

  /** 「运行全部账号」的停止请求标志（由 tasks:stop 设置）。 */
  stopAllRequested = false

  constructor() {
    this.cfg = new Config(configPath())
    this.log = new Logger(logsDir(), (line) => broadcast('log:line', line))
    this.auth = new AuthManager(this.cfg, this.log)
    this.notifier = new Notifier(this.cfg, this.log)
    this.rebuildRuntime()
  }

  appInfo() {
    return {
      name: APP_NAME,
      version: APP_VERSION,
      platform: process.platform,
      dataDir: this.cfg.path
    }
  }

  /** 重建当前账号对应的运行时（切换账号后调用）。 */
  rebuildRuntime(): void {
    if (this.taskManager?.running) {
      this.log.warn('任务运行中，暂不切换运行时')
      return
    }
    const account = this.cfg.currentAccount()
    if (account) {
      this.taskManager = this.buildForAccount(account)
      this.log.raw('🔄', `运行时已绑定账号：${account.name}`)
    } else {
      this.taskManager = null
    }
  }

  private buildForAccount(account: AccountInfo): TaskManager {
    const session = new BrowserSession(this.cfg, this.log, account)
    const api = new RewardsAPI(this.cfg, this.log, this.auth, session, account)
    return new TaskManager(this.cfg, this.log, this.auth, api, session, this.notifier)
  }

  /** 刷新积分总览（对应原版 _points_worker）。 */
  async refreshPoints(): Promise<PointsInfo> {
    const empty: PointsInfo = {
      balance: null,
      totalPoints: null,
      pc: { progress: 0, max: 0 },
      read: { progress: 0, max: 30, known: false }
    }
    try {
      if (!this.taskManager) this.rebuildRuntime()
      const tm = this.taskManager
      if (!tm) return empty
      const acc = tm.api.account
      if (!this.auth.getAccessToken(acc.id)) {
        await this.auth.renew(acc)
      }
      const info = await tm.api.getRewardsInfo()
      if (!info) return empty
      return {
        balance: info.balance,
        totalPoints: info.totalPoints,
        pc: info.pc,
        read: info.read
      }
    } catch {
      return empty
    }
  }

  /** 积分达到兑换目标的提示（每天最多一次：桌面弹窗事件 + 推送）。 */
  async maybeNotifyThreshold(balance: number): Promise<void> {
    try {
      const threshold = this.currentThreshold()
      if (threshold <= 0 || balance < threshold) return
      const now = new Date()
      const dateNum = Number(
        `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
      )
      if (this.cfg.runtime('threshold_notify_date') === dateNum) return
      this.cfg.setRuntime('threshold_notify_date', dateNum)
      const msg = `积分已达 ${balance}，超过兑换目标 ${threshold}，可前往兑换页面领取奖励`
      this.log.raw('🎉', msg)
      broadcast('points:threshold', { balance, threshold, message: msg })
      void this.notifier.send('积分达标提醒', msg)
    } catch {
      // 忽略
    }
  }

  currentThreshold(): number {
    try {
      const v = this.cfg.get<number>('app', 'points_threshold', 19305)
      return Math.max(0, Math.floor(Number(v)))
    } catch {
      return 19305
    }
  }
}

export { APP_NAME, APP_VERSION }
