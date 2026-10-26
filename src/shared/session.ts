/** 浏览器会话与 Cookie 管理（移植自 rewards/session.py）。
 *
 * 后台任务使用无头 HTTP 请求（快、无窗口），需要携带 Bing 登录会话 Cookie。
 * Cookie 通过系统 Edge 登录后导出到本地文件；会话过期时调用 refreshCookies()
 * 重新打开 Edge 同步登录态（每个账号独立浏览器 profile，切换账号互不影响）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'
import type { BrowserContext, Page } from 'playwright'
import type { Config } from './config'
import type { Logger } from './logger'
import { AuthManager } from './auth'
import type { AccountInfo } from './types'

/** 需要导出的 Bing 相关域（与原版一致） */
export const COOKIE_DOMAINS: string[] = [
  'https://cn.bing.com/',
  'https://www.bing.com/',
  'https://rewards.bing.com/',
  'https://login.live.com/'
]

/** 清理 Chromium/Edge profile 锁文件。
 * 自动化流程异常退出后会在 profile 目录残留 SingletonLock/SingletonSocket/SingletonCookie，
 * 导致下次 launchPersistentContext 启动的 Edge 检测到锁后立即退出（“Target … closed”）或白屏。
 * 每次启动浏览器前调用，幂等且只影响本程序自己的 profile。
 */
export function clearProfileLocks(profileDir: string): void {
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
    try {
      const p = path.join(profileDir, name)
      if (!fs.existsSync(p)) continue
      const st = fs.statSync(p)
      if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true })
      else fs.unlinkSync(p)
    } catch {
      // 忽略清理失败
    }
  }
}

export interface CookieRecord {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite: string
}

/** 单账号的浏览器会话（Cookie 存取 + 刷新）。 */
export class BrowserSession {
  readonly account: AccountInfo
  readonly accountId: string
  readonly cookiePath: string

  private readonly cfg: Config
  private readonly log: Logger | null

  constructor(cfg: Config, log: Logger | null, account: AccountInfo) {
    this.cfg = cfg
    this.log = log
    this.account = account
    this.accountId = account.id
    const base = path.join(path.dirname(cfg.path), 'cookies')
    this.cookiePath = path.join(base, `${this.accountId}.json`)
  }

  private logRaw(icon: string, msg: string): void {
    if (this.log) this.log.raw(icon, msg)
  }

  // ---------- Cookie 存取 ----------
  private loadCookies(): CookieRecord[] {
    if (!fs.existsSync(this.cookiePath)) return []
    try {
      const raw = fs.readFileSync(this.cookiePath, 'utf-8')
      const data = JSON.parse(raw)
      return Array.isArray(data) ? (data as CookieRecord[]) : []
    } catch {
      return []
    }
  }

  saveCookies(cookies: CookieRecord[]): void {
    fs.mkdirSync(path.dirname(this.cookiePath), { recursive: true })
    fs.writeFileSync(this.cookiePath, JSON.stringify(cookies), 'utf-8')
  }

  cookieDict(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const c of this.loadCookies()) {
      if (c.name && c.value !== undefined) out[c.name] = c.value
    }
    return out
  }

  cookieString(): string {
    return Object.entries(this.cookieDict())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }

  hasCookies(): boolean {
    return Object.keys(this.cookieDict()).length > 0
  }

  // ---------- 会话刷新（打开 Edge 同步登录态） ----------
  /** 打开 Edge（复用账号 profile）访问 Bing 同步登录，导出 Cookie。
   * 返回 true 表示已确认登录态（页面停留在 Bing 且未跳转登录页）。
   */
  async refreshCookies(
    progress: (msg: string) => void = () => undefined,
    timeoutMs = 150000
  ): Promise<boolean> {
    const note = (msg: string): void => {
      try {
        progress(msg)
      } catch {
        // 忽略
      }
    }
    const profileDir = this.cfg.accountProfileDir(this.accountId)
    clearProfileLocks(profileDir)
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null
    try {
      note('正在打开 Edge 同步登录会话，请确认浏览器已登录微软账号...')
      context = await chromium.launchPersistentContext(profileDir, {
        channel: 'msedge',
        headless: false,
        // 强制直连：不走系统代理（代理出口 IP 与国家区域不符/节点轮换会触发微软风控，导致搜索会话被拒）
        args: ['--no-proxy-server'],
        viewport: { width: 1100, height: 780 }
      })
      const page = await context.newPage()
      await page.goto('https://cn.bing.com/', { timeout: Math.min(timeoutMs, 45000) })
      // 等待页面加载完成，避免白屏时误判未登录
      await page.waitForLoadState('domcontentloaded', { timeout: 15000 }).catch(() => undefined)
      await page.waitForTimeout(4000)
      // 登录态判定：页面停留于 Bing（未跳转 login.live.com）视为已登录。
      // 若停留在登录页，则在剩余时限内轮询等待用户手动完成登录，一旦回到 Bing 即成功。
      let loggedIn = false
      let loginHintShown = false
      const loginDeadline = Date.now() + Math.max(0, Math.min(timeoutMs, 120000) - 4000)
      while (Date.now() < loginDeadline) {
        try {
          const url = page.url()
          if (url.includes('login.live.com')) {
            if (!loginHintShown) {
              loginHintShown = true
              note('检测到登录页：请在 Edge 中登录微软账号（登录完成后自动继续）...')
            }
          } else {
            const probe = await page.evaluate(
              "() => document.body ? document.body.innerText.slice(0, 2000) : ''"
            )
            loggedIn = ['签到', 'Rewards', 'Points', '积分'].some((k) => String(probe ?? '').includes(k))
            if (loggedIn) break
          }
        } catch {
          // 页面切换中，继续等待
        }
        await page.waitForTimeout(3000)
      }
      // 登录确认后导出 Cookie（含登录/刷新后的最新会话）
      const cookies = (await context.cookies(COOKIE_DOMAINS)) as unknown as CookieRecord[]
      this.saveCookies(cookies)
      note(`Cookie 已导出 ${cookies.length} 项${loggedIn ? '' : '（未确认登录）'}`)
      await AuthManager.closeBrowserContext(context)
      context = null
      if (!loggedIn) {
        this.logRaw('🟡', 'Bing 会话未确认登录（停留在登录页），请在 Edge 中登录微软账号')
      }
      return loggedIn && cookies.length > 0
    } catch (e) {
      this.logRaw('🔴', `同步登录会话失败: ${(e as Error).message}`)
      if (context) await AuthManager.closeBrowserContext(context).catch(() => undefined)
      return false
    }
  }

  // ---------- 浏览器内执行（兜底：requests 会话失效时） ----------
  async pageExecute(script: string, url = 'https://cn.bing.com/', timeoutMs = 60000): Promise<string | null> {
    const profileDir = this.cfg.accountProfileDir(this.accountId)
    clearProfileLocks(profileDir)
    let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | null = null
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        channel: 'msedge',
        headless: true,
        args: ['--no-proxy-server']
      })
      const page = await context.newPage()
      await page.goto(url, { timeout: timeoutMs })
      const result = await page.evaluate(script)
      await context.close().catch(() => undefined)
      context = null
      return result !== null && result !== undefined ? String(result) : ''
    } catch {
      if (context) await context.close().catch(() => undefined)
      return null
    }
  }

  // ---------- 搜索页兜底：页面内完成搜索请求 + 上报 ----------
  // 惰性复用的浏览器实例：首次使用时创建，多次搜索共用，任务结束后 closePageContext() 释放
  private pageContext: BrowserContext | null = null
  private page: Page | null = null

  private async getPageHolder(): Promise<{ context: BrowserContext; page: Page } | null> {
    try {
      if (!this.pageContext || !this.page || this.page.isClosed()) {
        await this.closePageContext()
        clearProfileLocks(this.cfg.accountProfileDir(this.accountId))
        this.pageContext = await chromium.launchPersistentContext(
          this.cfg.accountProfileDir(this.accountId),
          {
            channel: 'msedge',
            headless: true,
            args: ['--no-proxy-server']
          }
        )
        this.page = await this.pageContext.newPage()
      }
      return { context: this.pageContext, page: this.page }
    } catch {
      await this.closePageContext()
      return null
    }
  }

  /** 释放惰性复用的浏览器实例（任务结束/停止时调用，幂等）。 */
  async closePageContext(): Promise<void> {
    const ctx = this.pageContext
    this.pageContext = null
    this.page = null
    if (ctx) await ctx.close().catch(() => undefined)
  }

  /** 页面内执行搜索（携带完整浏览器指纹），并触发 rewardsapp 上报。 */
  async searchViaPage(query: string, host = 'cn.bing.com'): Promise<boolean> {
    const holder = await this.getPageHolder()
    if (!holder) return false
    const { context, page } = holder
    const q = JSON.stringify(query)
    const script = `
(async () => {
  const q = ${q};
  const url = 'https://${host}/search?q=' + encodeURIComponent(q) + '&form=QBLH&mkt=zh-CN';
  const res = await fetch(url, {headers: {'accept': 'text/html'}});
  const text = await res.text();
  const ig = (crypto.randomUUID ? crypto.randomUUID().replace(/-/g,'').toUpperCase()
              : Math.random().toString(36).slice(2, 12));
  await fetch('https://${host}/rewardsapp/ncheader?ver=88888888&IID=SERP.5047&IG=' + ig + '&ajaxreq=1',
    {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'},
      body:'wb=1;i=1;v=1'});
  const act = await fetch('https://${host}/rewardsapp/reportActivity?IG=' + ig + '&IID=SERP.5047&q=' + encodeURIComponent(q) + '&form=QBLH&mkt=zh-CN&ajaxreq=1',
    {method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'},
      body:'url=' + encodeURIComponent('https://${host}/search?q=' + encodeURIComponent(q) + '&form=QBLH&mkt=zh-CN') + '&V=web'});
  return (await act.text()).slice(0, 500);
})()
`
    try {
      await page.goto(`https://${host}/`, { timeout: 45000 })
      const raw = await page.evaluate(script)
      const result = raw === null || raw === undefined ? '' : String(raw)
      // 页面内请求会刷新/轮换登录 Cookie，回写文件保持会话持久（下次任务/切换账号仍有效）
      try {
        const cookies = (await context.cookies(COOKIE_DOMAINS)) as unknown as CookieRecord[]
        if (cookies.length > 0) this.saveCookies(cookies)
      } catch {
        // 忽略回写失败
      }
      // 会话未登录时上报响应含 IsAuthenticated:false
      if (result.includes('IsAuthenticated')) {
        const after = result.split('IsAuthenticated')[1]?.slice(0, 80) ?? ''
        if (after.includes('false')) return false
      }
      return true
    } catch {
      // 页面异常（崩溃/超时）→ 丢弃实例，下次调用重建
      await this.closePageContext()
      return false
    }
  }
}
