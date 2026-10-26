/** OAuth 授权与多账号令牌管理（移植自 rewards/auth.py）。
 *
 * 每个账号保存独立的 refresh_token（长期凭证），首次添加账号时通过系统 Edge
 * 完成一次微软登录授权，之后切换账号直接使用对应令牌，无需重复输入账号密码。
 * 密码本身不落盘。
 */

import type { BrowserContext } from 'playwright'
import { chromium } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import type { Config } from './config'
import type { Logger } from './logger'
import { AUTH_URL_SELECT_ACCOUNT, CLIENT_ID, REDIRECT_URI, SCOPE, TOKEN_URL } from './constants'
import { formEncode, HttpSession } from './http'
import { nowUnix, unquote } from './utils'
import type { AccountInfo } from './types'

/** refresh_token 超过该天数则提前续期（油猴脚本同款策略） */
export const TOKEN_MAX_AGE_DAYS = 7

export class AuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthError'
  }
}

/** 多账号令牌管理器。 */
export class AuthManager {
  private readonly cfg: Config
  private readonly log: Logger | null
  private readonly http: HttpSession
  private readonly accessTokens = new Map<string, string>()

  constructor(cfg: Config, log: Logger | null = null) {
    this.cfg = cfg
    this.log = log
    this.http = new HttpSession()
  }

  private logRaw(icon: string, msg: string): void {
    if (this.log) this.log.raw(icon, msg)
  }

  /** 从完整跳转 URL / 裸授权码中提取 OAuth code。 */
  static extractAuthCode(text: string): string | null {
    if (!text) return null
    const s = String(text).trim()
    const m = s.match(/[?&]code=([^&\s"'\\]+)/i)
    if (m) {
      try {
        return unquote(m[1])
      } catch {
        return m[1]
      }
    }
    const m2 = s.match(/M\.[\w.+-]+(?:-[\w+-]+){4}/)
    return m2 ? m2[0] : null
  }

  // ---------- 令牌交换 ----------
  private async tokenRequest(data: Record<string, string>): Promise<[string, string]> {
    const resp = await this.http.post(TOKEN_URL, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formEncode(data),
      timeout: 20
    })
    const payload = JSON.parse(resp.text) as Record<string, unknown>
    if (payload.error) {
      throw new AuthError(`Token错误: ${String(payload.error)} - ${String(payload.error_description ?? '')}`)
    }
    const access = payload.access_token
    const refresh = payload.refresh_token
    if (!access) throw new AuthError('Token 接口未返回 access_token')
    return [String(access), refresh ? String(refresh) : '']
  }

  async exchangeCode(code: string): Promise<[string, string]> {
    return this.tokenRequest({
      client_id: CLIENT_ID,
      code,
      redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code'
    })
  }

  async refreshToken(refreshToken: string): Promise<[string, string]> {
    return this.tokenRequest({
      client_id: CLIENT_ID,
      refresh_token: refreshToken,
      scope: SCOPE,
      grant_type: 'REFRESH_TOKEN'
    })
  }

  // ---------- 账号令牌状态 ----------
  getAccessToken(accountId: string): string {
    return this.accessTokens.get(accountId) ?? ''
  }

  setAccessToken(accountId: string, token: string): void {
    this.accessTokens.set(accountId, token)
  }

  tokenAgeDays(account: AccountInfo): number {
    const t = account.token_time || 0
    if (!t) return 0
    return (nowUnix() - t) / 86400
  }

  // ---------- 续期 / 首次授权 ----------
  /** 确保账号拥有可用 access_token；成功返回 true。 */
  async renew(account: AccountInfo, code: string | null = null): Promise<boolean> {
    const accountId = account.id
    const refresh = account.refresh_token || ''

    if (refresh) {
      // 超过 7 天提前用授权码续期（油猴策略），否则直接刷新
      if (this.tokenAgeDays(account) <= TOKEN_MAX_AGE_DAYS) {
        try {
          const [access, newRefresh] = await this.refreshToken(refresh)
          this.accessTokens.set(accountId, access)
          if (newRefresh) {
            this.cfg.updateAccount(accountId, {
              refresh_token: newRefresh,
              token_time: nowUnix()
            })
          }
          this.logRaw('🟢', `Token 刷新成功（账号 ${account.name}）`)
          return true
        } catch (e) {
          this.logRaw('🟡', `Token 刷新失败: ${(e as Error).message}`)
          // 继续走授权码分支
        }
      } else {
        this.logRaw('🟡', `Token 已 ${Math.floor(this.tokenAgeDays(account))} 天，提前续期`)
      }
    }

    if (!code) return false
    try {
      const [access, newRefresh] = await this.exchangeCode(code)
      this.accessTokens.set(accountId, access)
      this.cfg.updateAccount(accountId, {
        refresh_token: newRefresh || refresh,
        token_time: nowUnix()
      })
      this.logRaw('🟢', '授权码换 Token 成功')
      return true
    } catch (e) {
      this.logRaw('🔴', `授权码换 Token 失败: ${(e as Error).message}`)
      return false
    }
  }

  // ---------- 授权码获取（Playwright 自动捕获） ----------
  /** 打开系统 Edge 完成微软登录授权，自动捕获跳转授权码。 */
  static async authorizeWithBrowser(
    profileDir: string,
    timeoutMs = 180000,
    progress: (phase: string) => void = () => undefined
  ): Promise<{ code: string; context: BrowserContext }> {
    const note = (msg: string): void => {
      try {
        progress(msg)
      } catch {
        // 回调异常忽略
      }
    }

    note('正在打开 Edge 授权窗口：请点击「使用其他账户」，输入要添加的新账号邮箱和密码登录（不要直接选默认账户）...')
    // 清理该账号 profile 中可能残留的登录态（上次中断/失败），保证本次从全新选择页开始
    try {
      for (const f of ['Cookies', 'Login Data', 'Login Data For Account', 'Default/Cookies', 'Default/Login Data']) {
        const p = path.join(profileDir, f)
        if (fs.existsSync(p)) fs.rmSync(p, { force: true })
      }
      // 清理残留的浏览器实例锁，避免 Edge 检测到锁后启动即退出（白屏）
      for (const f of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
        const p = path.join(profileDir, f)
        if (fs.existsSync(p)) {
          const st = fs.statSync(p)
          if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true })
          else fs.unlinkSync(p)
        }
      }
    } catch {
      // 忽略清理失败
    }
    const context = await chromium.launchPersistentContext(profileDir, {
      channel: 'msedge',
      headless: false,
      // 强制直连：登录/授权同样避开系统代理，避免出口 IP 异常被微软判定风控
      args: ['--no-proxy-server'],
      viewport: { width: 1100, height: 780 }
    })
    try {
      const page = await context.newPage()
      // 「选择帐户」页：显示已登录账户 + 「使用其他账户」入口。
      // 不用 prompt=login —— 本机 Windows Hello 会优先弹出设备验证，用户无法切换到新账号。
      await page.goto(AUTH_URL_SELECT_ACCOUNT)
      // 等待跳转到 oauth20_desktop.srf 且带 code 参数
      await page.waitForURL(/oauth20_desktop\.srf.*[?&]code=/, { timeout: timeoutMs })
      const code = AuthManager.extractAuthCode(page.url())
      if (!code) {
        await context.close().catch(() => undefined)
        throw new AuthError('授权页未返回有效授权码')
      }
      note('授权成功，正在同步 Bing 登录会话...')
      // 访问 bing.com 一次，种下登录 Cookie（持久化到 profile 目录）
      try {
        await page.goto('https://cn.bing.com/', { timeout: 30000 })
        await page.waitForTimeout(2500)
      } catch {
        // 忽略
      }
      return { code, context }
    } catch (e) {
      await context.close().catch(() => undefined)
      if (e instanceof AuthError) throw e
      throw new AuthError(`授权流程中断: ${(e as Error).message}`)
    }
  }

  static async closeBrowserContext(context: BrowserContext): Promise<void> {
    try {
      await context.close()
    } catch {
      // 忽略
    }
  }
}

/** 从授权后导出的 Cookie 中提取实际登录的微软邮箱。
 *
 * MSPPre 的 value 为 URL 编码格式 `邮箱%7C会话标识%7C%7C`（也可能未编码 `邮箱|hex||`）。
 * 必须【先整体解码、再按 | 分段】取第一段；顺序颠倒会把 `|hex||` 后缀带进邮箱导致校验失败。
 */
export function extractLoggedEmail(
  cookies: ReadonlyArray<{ name: string; domain: string; value: string }>
): string {
  const msp = cookies.find((c) => c.name === 'MSPPre' && c.domain.includes('live.com'))
  if (!msp) return ''
  const raw = msp.value
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    // 非编码格式直接使用
  }
  const first = (decoded.split('|')[0] ?? '').trim()
  return first.includes('@') ? first : ''
}
