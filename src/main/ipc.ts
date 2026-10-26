/** IPC 通道注册与输入校验。
 *
 * 安全策略：
 * - 所有通道显式注册，未知通道直接拒绝；
 * - 配置写入仅允许白名单 section/key，并按类型/取值范围校验；
 * - 账号 ID 采用严格格式校验；名称限制长度；
 * - 渲染进程无法触达 Node.js / 文件系统 / 任意网络能力。
 */

import { ipcMain, shell } from 'electron'
import type { BrowserContext } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { AppRuntime, broadcast } from './runtime'
import { COOKIE_DOMAINS, BrowserSession } from '@shared/session'
import { AuthManager, extractLoggedEmail } from '@shared/auth'
import type { AccountInfo, AppConfig, PointsInfo, TaskRunStatus } from '@shared/types'

const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const MAX_NAME = 64
const MAX_NOTICE = 2048

/** 配置写白名单：section -> key -> 校验函数 */
const CONFIG_SCHEMA: Record<string, Record<string, (v: unknown) => boolean>> = {
  app: {
    theme: (v) => v === 'light' || v === 'dark' || v === 'system',
    accent: (v) => v === 'blue' || v === 'green' || v === 'dark-blue',
    keep: (v) => typeof v === 'boolean',
    lock: (v) => typeof v === 'boolean',
    notify_bro: (v) => typeof v === 'boolean',
    api_mode: (v) => typeof v === 'string' && v.length > 0 && v.length <= 64,
    span: (v) => typeof v === 'number' && v >= 5 && v <= 300,
    search_min: (v) => typeof v === 'number' && v >= 5 && v <= 120,
    search_max: (v) => typeof v === 'number' && v >= 5 && v <= 300,
    read_min: (v) => typeof v === 'number' && v >= 1 && v <= 60,
    read_max: (v) => typeof v === 'number' && v >= 1 && v <= 120,
    points_threshold: (v) => typeof v === 'number' && v >= 0 && v <= 1000000
  },
  tasks: {
    sign: (v) => typeof v === 'boolean',
    read: (v) => typeof v === 'boolean',
    promos: (v) => typeof v === 'boolean',
    quiz: (v) => typeof v === 'boolean',
    search: (v) => typeof v === 'boolean',
    run_all: (v) => typeof v === 'boolean'
  },
  notice: {
    wework: (v) => typeof v === 'string' && v.length <= MAX_NOTICE,
    dingding: (v) => typeof v === 'string' && v.length <= MAX_NOTICE,
    feishu: (v) => typeof v === 'string' && v.length <= MAX_NOTICE,
    pushme: (v) => typeof v === 'string' && v.length <= MAX_NOTICE,
    bark: (v) => typeof v === 'string' && v.length <= MAX_NOTICE
  }
}

function validConfigWrite(section: string, key: string, value: unknown): boolean {
  const sec = CONFIG_SCHEMA[section]
  if (!sec) return false
  const check = sec[key]
  if (!check) return false
  return check(value)
}

export function registerIpc(rt: AppRuntime): void {
  // ---------- 应用信息 ----------
  ipcMain.handle('app:info', () => rt.appInfo())

  // ---------- 配置 ----------
  ipcMain.handle('config:get', () => rt.cfg.toJSON() as AppConfig)

  ipcMain.handle('config:set', (_e, section: unknown, key: unknown, value: unknown) => {
    if (typeof section !== 'string' || typeof key !== 'string') return false
    if (!validConfigWrite(section, key, value)) return false
    rt.cfg.set(section, key, value)
    return true
  })

  // ---------- 账号 ----------
  ipcMain.handle('accounts:list', () => rt.cfg.listAccounts())

  ipcMain.handle('accounts:setCurrent', (_e, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) return false
    if (!rt.cfg.getAccount(id)) return false
    rt.cfg.setCurrentAccount(id)
    rt.rebuildRuntime()
    rt.log.raw('👤', `已切换账号：${id}`)
    return true
  })

  ipcMain.handle('accounts:add', async (_e, name: unknown) => {
    if (typeof name !== 'string' || name.length > MAX_NAME) {
      return { ok: false, message: '备注名不合法（长度需 ≤ 64）' }
    }
    const display = name.trim() || `账号 ${rt.cfg.listAccounts().length + 1}`
    const acc = rt.cfg.addAccount(display)
    rt.log.raw('🟢', `正在为「${display}」打开授权窗口，请在 Edge 中登录微软账号...`)
    // 后台执行授权（Edge 窗口由主进程拉起，不阻塞 IPC）
    void runAuthorizeFlow(rt, acc)
    return { ok: true, message: `正在为「${display}」打开授权窗口` }
  })

  ipcMain.handle('accounts:remove', (_e, id: unknown) => {
    if (typeof id !== 'string' || !ACCOUNT_ID_RE.test(id)) return { ok: false, message: '账号 ID 不合法' }
    const acc = rt.cfg.getAccount(id)
    if (!acc) return { ok: false, message: '账号不存在' }
    removeAccountFiles(rt, id)
    rt.cfg.removeAccount(id)
    if (rt.taskManager?.api.accountId === id) {
      rt.rebuildRuntime()
    }
    rt.log.raw('🗑', `已删除账号：${acc.name}`)
    return { ok: true, message: '已删除' }
  })

  // ---------- 积分 ----------
  ipcMain.handle('points:refresh', async () => {
    const info: PointsInfo = await rt.refreshPoints()
    if (info.balance !== null) {
      await rt.maybeNotifyThreshold(info.balance)
    }
    return info
  })

  // ---------- 会话 ----------
  // 重新登录 Bing：打开当前账号的 Edge profile 访问 Bing 同步网页会话（搜索计分依赖该会话）
  ipcMain.handle('session:refresh', async () => {
    const tm = rt.taskManager
    if (!tm || !tm.api) return { ok: false, message: '当前没有可用账号，请先添加账号' }
    if (tm.running) return { ok: false, message: '任务正在运行，请先停止任务再重新登录' }
    const progress = (msg: string): void => broadcast('auth:progress', msg)
    const ok = await tm.api.session.refreshCookies(progress)
    if (ok) {
      // 手动确认登录成功：解除搜索冷却期，立即恢复搜索
      rt.cfg.setRuntime('search_blocked_until', 0)
      rt.rebuildRuntime()
      rt.log.raw('🟢', 'Bing 网页会话已刷新，搜索可正常计分')
      return { ok: true, message: 'Bing 网页会话已刷新，搜索可正常计分' }
    }
    rt.log.raw('🟡', '会话同步未确认登录：请在 Edge 中登录微软账号后重试')
    return { ok: false, message: '会话同步未完成：请在弹出的 Edge 窗口中登录微软账号（看到 Bing 首页即可），然后重试' }
  })

  // ---------- 任务 ----------
  ipcMain.handle('tasks:start', async () => {
    const account = rt.cfg.currentAccount()
    if (!account) return { ok: false, message: '请先点击「添加账号」完成授权登录' }
    if (!account.refresh_token) return { ok: false, message: `账号「${account.name}」尚未完成授权，请先授权` }
    if (rt.taskManager?.running) return { ok: false, message: '任务已在运行' }
    // 确保运行时绑定当前账号
    if (!rt.taskManager || rt.taskManager.api.accountId !== account.id) {
      rt.rebuildRuntime()
    }
    const tm = rt.taskManager
    if (!tm) return { ok: false, message: '运行时未就绪' }
    tm.stopEvent = false
    tm.running = false
    rt.log.step('开始执行全部任务（后台运行，可在日志查看进度）')
    broadcast('task:status', { running: true } satisfies TaskRunStatus)
    void tm.runAll().finally(() => {
      broadcast('task:status', { running: false } satisfies TaskRunStatus)
    })
    return { ok: true, message: '任务已启动' }
  })

  ipcMain.handle('tasks:startAll', async () => {
    // 「单账号模式」：run_all 关闭时拒绝运行全部账号（仅当前账号的一键运行可用）
    if (!(rt.cfg.get<boolean>('tasks', 'run_all', true) ?? true)) {
      return { ok: false, message: '当前为单账号模式（任务设置中「运行全部账号」已关闭），请使用「一键运行」或重新开启' }
    }
    const accs = rt.cfg.listAccounts().filter((a) => Boolean(a.refresh_token))
    if (accs.length === 0) return { ok: false, message: '没有已授权的账号，请先「添加账号」完成登录' }
    if (rt.taskManager?.running) return { ok: false, message: '任务已在运行' }
    rt.stopAllRequested = false
    rt.log.step(`开始按序执行全部账号任务（${accs.length} 个账号）`)
    broadcast('task:status', { running: true } satisfies TaskRunStatus)
    void (async () => {
      try {
        for (const acc of accs) {
          if (rt.stopAllRequested) break
          rt.cfg.setCurrentAccount(acc.id)
          rt.rebuildRuntime()
          const tm = rt.taskManager
          if (!tm) continue
          // 广播当前账号变更，让前端立即切换到新账号显示（账号卡/积分总览/状态栏）
          broadcast('accounts:changed', { id: acc.id, name: acc.name })
          rt.log.raw('👤', `━━━ 账号「${acc.name}」开始运行 ━━━`)
          await tm.runAll()
          rt.log.raw('✅', `━━━ 账号「${acc.name}」本轮结束 ━━━`)
        }
        if (rt.stopAllRequested) rt.log.raw('⏹', '已停止全部账号任务')
      } finally {
        rt.stopAllRequested = false
        broadcast('task:status', { running: false } satisfies TaskRunStatus)
      }
    })()
    return { ok: true, message: `已启动 ${accs.length} 个账号的顺序任务` }
  })

  ipcMain.handle('tasks:stop', () => {
    const tm = rt.taskManager
    if (tm) {
      tm.stop()
      rt.stopAllRequested = true
      rt.log.raw('⏹', '已发送停止指令，任务将在当前步骤结束后停止')
    }
    return true
  })

  ipcMain.handle('tasks:status', () => ({ running: rt.taskManager?.running ?? false }) as TaskRunStatus)

  // ---------- 通知 ----------
  ipcMain.handle('notice:test', async () => {
    // 重新读取一遍配置值（确保渲染进程输入已落盘）
    const n = rt.notifier
    return n.sendTest()
  })

  // ---------- 兑换页面 ----------
  ipcMain.handle('redeem:open', () => {
    void shell.openExternal('https://rewards.bing.com/redeem')
    rt.log.raw('🎁', '已打开积分兑换页面：https://rewards.bing.com/redeem')
  })
}

/** 后台授权流程：打开 Edge → 捕获授权码 → 导出 Cookie → 换 Token。 */
async function runAuthorizeFlow(rt: AppRuntime, account: AccountInfo): Promise<void> {
  const progress = (msg: string): void => broadcast('auth:progress', msg)
  let context: BrowserContext | null = null
  let code: string | null = null
  try {
    const profileDir = rt.cfg.accountProfileDir(account.id)
    const result = await AuthManager.authorizeWithBrowser(profileDir, 240000, progress)
    code = result.code
    context = result.context
    // 导出 Cookie（会话持久化）
    const session = new BrowserSession(rt.cfg, rt.log, account)
    let cookies: Awaited<ReturnType<typeof context.cookies>> = []
    try {
      cookies = await context.cookies(COOKIE_DOMAINS)
    } catch {
      // 忽略
    }
    if (cookies.length > 0) {
      session.saveCookies(cookies as never)
    }
    progress(`已保存登录会话 Cookie ${cookies.length} 项`)
    // 通过 MSPPre Cookie 校验实际登录的账号邮箱，防止「沿用旧登录态导致新账号拿到旧账号 Token」
    const loggedEmail = extractLoggedEmail(cookies)
    if (loggedEmail.includes('@')) {
      const dup = rt.cfg.listAccounts().find((a) => a.id !== account.id && a.name === loggedEmail)
      if (dup) {
        removeAccountFiles(rt, account.id)
        rt.cfg.removeAccount(account.id)
        rt.log.raw('🔴', `弹窗中登录的是已有账号「${loggedEmail}」，已取消本次添加`)
        broadcast('auth:done', {
          ok: false,
          message: `弹窗中登录的是已存在账号「${loggedEmail}」，已取消本次添加。\n\n请在重新添加时选择【新】的微软账号登录。`
        })
        return
      }
      // 用户声明了目标邮箱时强校验：不一致说明被电脑默认微软账户带出，直接取消
      const expectEmail = account.name.includes('@') ? account.name.trim() : ''
      if (expectEmail && loggedEmail.toLowerCase() !== expectEmail.toLowerCase()) {
        removeAccountFiles(rt, account.id)
        rt.cfg.removeAccount(account.id)
        rt.log.raw('🔴', `期望添加 ${expectEmail}，但弹窗实际登录 ${loggedEmail}，已取消本次添加`)
        broadcast('auth:done', {
          ok: false,
          message: `你声明添加「${expectEmail}」，但弹窗中实际登录的是「${loggedEmail}」（电脑默认微软账户），两者不一致，已取消。\n\n请重新添加，并在弹窗中点击「使用其他账户」，用「${expectEmail}」登录。`
        })
        return
      }
      if (/^账号 \d+$/.test(account.name)) {
        rt.cfg.updateAccount(account.id, { name: loggedEmail })
        progress(`账号备注名已更新为邮箱：${loggedEmail}`)
      }
    }
  } catch (e) {
    rt.log.raw('🔴', `授权失败：${(e as Error).message}`)
    removeAccountFiles(rt, account.id)
    rt.cfg.removeAccount(account.id)
    broadcast('auth:done', { ok: false, message: `授权失败：${(e as Error).message}\n\n已移除该账号，请重试。` })
    return
  } finally {
    if (context) await AuthManager.closeBrowserContext(context).catch(() => undefined)
  }
  // 换 Token
  let ok = false
  try {
    ok = await new AuthManager(rt.cfg, rt.log).renew(account, code)
  } catch (e) {
    rt.log.raw('🔴', `Token 获取异常：${(e as Error).message}`)
  }
  if (ok) {
    rt.log.raw('✅', `账号「${account.name}」授权成功`)
    broadcast('auth:done', { ok: true, message: `账号「${account.name}」授权成功` })
  } else {
    rt.log.raw('🔴', '授权码换 Token 失败，请重试')
    broadcast('auth:done', { ok: false, message: '授权码换 Token 失败，请重试' })
  }
  rt.rebuildRuntime()
}

/** 删除账号对应的 Cookie 文件与会话目录（与 accounts:remove 一致）。 */
function removeAccountFiles(rt: AppRuntime, id: string): void {
  try {
    const profileDir = rt.cfg.accountProfileDir(id)
    const cookieFile = path.join(path.dirname(rt.cfg.path), 'cookies', `${id}.json`)
    for (const p of [cookieFile, profileDir]) {
      if (fs.existsSync(p)) {
        if (fs.statSync(p).isDirectory()) {
          fs.rmSync(p, { recursive: true, force: true })
        } else {
          fs.unlinkSync(p)
        }
      }
    }
  } catch {
    // 忽略清理失败
  }
}
