/** HTTP 会话封装：替代 requests.Session（fetch + 简易 Cookie 罐）。
 *
 * 行为对齐 Python requests 的关键语义：
 * - 跨请求自动携带 Cookie（按域名/路径匹配）；
 * - 响应 Set-Cookie 自动入库；
 * - 支持超时中止；
 * - 表单 / JSON / 原始字符串三种 body。
 */

export interface HttpResponse {
  status: number
  text: string
  headers: Headers
}

export interface RequestOptions {
  headers?: Record<string, string>
  body?: string
  timeout?: number
}

export class HttpError extends Error {
  readonly status: number
  readonly url: string

  constructor(message: string, status: number, url: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.url = url
  }
}

interface StoredCookie {
  name: string
  value: string
  domain: string
  path: string
  expires: number | null // Unix 秒；null 表示会话 Cookie
  secure: boolean
  hostOnly: boolean
}

/** 简易 Cookie 罐（RFC 6265 子集，足以覆盖 Bing/微软接口场景）。 */
export class CookieJar {
  private cookies: StoredCookie[] = []

  /** 从响应头解析并写入 Cookie。 */
  setFromResponse(requestUrl: string, setCookieHeaders: string[]): void {
    let host = ''
    let urlPath = '/'
    try {
      const u = new URL(requestUrl)
      host = u.hostname.toLowerCase()
      urlPath = u.pathname || '/'
    } catch {
      return
    }
    for (const raw of setCookieHeaders) {
      const parsed = parseSetCookie(raw)
      if (!parsed) continue
      let domain = parsed.domain
      let hostOnly = false
      if (!domain) {
        domain = host
        hostOnly = true
      } else {
        domain = domain.toLowerCase()
        if (domain.startsWith('.')) domain = domain.slice(1)
      }
      // 域名合法性检查：Cookie 域必须为主机本身或其父域
      if (!host.endsWith(domain)) continue
      // 路径默认
      const cookiePath = parsed.path || defaultPath(urlPath)
      this.remove(parsed.name, domain, cookiePath, hostOnly)
      this.cookies.push({
        name: parsed.name,
        value: parsed.value,
        domain,
        path: cookiePath,
        expires: parsed.expires,
        secure: parsed.secure,
        hostOnly
      })
    }
    // 清理过期 Cookie
    const now = Math.floor(Date.now() / 1000)
    this.cookies = this.cookies.filter((c) => c.expires === null || c.expires > now)
  }

  private remove(name: string, domain: string, path: string, hostOnly: boolean): void {
    this.cookies = this.cookies.filter(
      (c) => !(c.name === name && c.domain === domain && c.path === path && c.hostOnly === hostOnly)
    )
  }

  /** 生成目标 URL 的 Cookie 头（按域名/路径/安全/过期过滤）。 */
  getCookieHeader(requestUrl: string): string {
    let host = ''
    let urlPath = '/'
    let secure = false
    try {
      const u = new URL(requestUrl)
      host = u.hostname.toLowerCase()
      urlPath = u.pathname || '/'
      secure = u.protocol === 'https:'
    } catch {
      return ''
    }
    const now = Math.floor(Date.now() / 1000)
    const pairs: string[] = []
    for (const c of this.cookies) {
      if (c.expires !== null && c.expires <= now) continue
      if (c.secure && !secure) continue
      if (!domainMatch(host, c.domain, c.hostOnly)) continue
      if (!pathMatch(urlPath, c.path)) continue
      pairs.push(`${c.name}=${c.value}`)
    }
    return pairs.join('; ')
  }

  get size(): number {
    return this.cookies.length
  }
}

function domainMatch(host: string, domain: string, hostOnly: boolean): boolean {
  if (hostOnly) return host === domain
  return host === domain || host.endsWith('.' + domain)
}

function pathMatch(urlPath: string, cookiePath: string): boolean {
  if (cookiePath === '/' || cookiePath === '') return true
  if (urlPath === cookiePath) return true
  return urlPath.startsWith(cookiePath) && (cookiePath.endsWith('/') || urlPath[cookiePath.length] === '/')
}

function defaultPath(urlPath: string): string {
  if (!urlPath || urlPath[0] !== '/') return '/'
  const idx = urlPath.lastIndexOf('/')
  if (idx <= 0) return '/'
  return urlPath.slice(0, idx) || '/'
}

interface ParsedCookie {
  name: string
  value: string
  domain?: string
  path?: string
  expires: number | null
  secure: boolean
}

function parseSetCookie(raw: string): ParsedCookie | null {
  const parts = raw.split(';')
  const first = parts.shift()
  if (!first) return null
  const eq = first.indexOf('=')
  if (eq <= 0) return null
  const name = first.slice(0, eq).trim()
  const value = first.slice(eq + 1).trim()
  if (!name) return null
  let domain: string | undefined
  let cookiePath: string | undefined
  let expires: number | null = null
  let secure = false
  for (const part of parts) {
    const idx = part.indexOf('=')
    const key = (idx >= 0 ? part.slice(0, idx) : part).trim().toLowerCase()
    const val = idx >= 0 ? part.slice(idx + 1).trim() : ''
    switch (key) {
      case 'domain':
        domain = val
        break
      case 'path':
        cookiePath = val
        break
      case 'expires': {
        const t = Date.parse(val)
        if (!Number.isNaN(t)) expires = Math.floor(t / 1000)
        break
      }
      case 'max-age': {
        const n = Number(val)
        if (Number.isFinite(n)) expires = Math.floor(Date.now() / 1000) + n
        break
      }
      case 'secure':
        secure = true
        break
      default:
        break
    }
  }
  return { name, value, domain, path: cookiePath, expires, secure }
}

/** HTTP 会话（替代 requests.Session）。 */
export class HttpSession {
  private readonly jar = new CookieJar()
  defaultHeaders: Record<string, string> = {}

  constructor(defaultHeaders: Record<string, string> = {}) {
    this.defaultHeaders = { ...defaultHeaders }
  }

  cookieHeaderFor(url: string): string {
    return this.jar.getCookieHeader(url)
  }

  cookieCount(): number {
    return this.jar.size
  }

  async request(method: string, url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    const headers: Record<string, string> = { ...this.defaultHeaders, ...(opts.headers ?? {}) }
    const cookieHeader = this.jar.getCookieHeader(url)
    if (cookieHeader) headers['cookie'] = cookieHeader
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), (opts.timeout ?? 20) * 1000)
    try {
      const resp = await fetch(url, {
        method,
        headers,
        body: opts.body,
        signal: controller.signal,
        redirect: 'follow'
      })
      let setCookies: string[] = []
      try {
        setCookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : []
      } catch {
        const single = resp.headers.get('set-cookie')
        setCookies = single ? [single] : []
      }
      this.jar.setFromResponse(url, setCookies)
      const text = await resp.text()
      return { status: resp.status, text, headers: resp.headers }
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError'
      throw new HttpError(
        aborted ? `请求超时（${opts.timeout ?? 20}s）: ${url}` : `请求失败: ${url} · ${(err as Error).message}`,
        aborted ? -1 : 0,
        url
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async get(url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    return this.request('GET', url, opts)
  }

  async post(url: string, opts: RequestOptions = {}): Promise<HttpResponse> {
    return this.request('POST', url, opts)
  }
}

/** 表单编码辅助（等价于 requests 的 data=dict 序列化）。 */
export function formEncode(obj: Record<string, string | number>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(obj)) {
    sp.append(k, String(v))
  }
  return sp.toString()
}
