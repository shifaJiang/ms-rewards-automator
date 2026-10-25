/** Rewards 接口层：DAPI（App 后台接口）与 rewards.bing.com 网页接口封装。
 *
 * 移植自 rewards/api.py。请求参数、offerId、上报格式与原版（油猴脚本）一致。
 * 后台任务使用无头 HTTP 请求 + 注入浏览器会话 Cookie。
 */

import type { Config } from './config'
import type { Logger } from './logger'
import type { AuthManager } from './auth'
import type { BrowserSession } from './session'
import {
  CHANNEL,
  DESKTOP_APP_HEADERS,
  GET_USERINFO,
  KIND_TEXT,
  OFFER_IDS,
  READ_MAX,
  REPORT_ACTIVITY_API,
  REWARDS_APP_ID,
  REWARDS_DASHBOARD,
  REWARDS_EARN,
  REWARDS_ROOT,
  SEARCH_MAX,
  SKIP_HREFS,
  SKIP_PATTERNS,
  UA_APP,
  UA_PC
} from './constants'
import { formEncode, HttpError, HttpSession } from './http'
import {
  isJsonText,
  sleepMs,
  timezoneOffsetMin,
  todayNum,
  tryJson,
  uuidHexLowerPair,
  uuidHexUpper
} from './utils'
import type { AccountInfo, RewardCard, ServerStats } from './types'

/** 每篇新闻阅读的积分（国区 15 篇 = 30 分） */
export const READ_POINTS_PER = 2

interface DapiPromo {
  offerId: string
  title: string
  type: string
  complete: boolean
  hidden: boolean
  progress: number
  max: number
  points: number
  destination: string
  hash: string
}

interface PointsInfoShape {
  balance: number | null
  totalPoints: number | null
  pc: { progress: number; max: number }
  read: { progress: number; max: number; known: boolean; points?: number; pointsMax?: number; offerId?: string }
}

/** Rewards 接口封装（绑定当前账号）。 */
export class RewardsAPI {
  readonly cfg: Config
  readonly log: Logger
  readonly auth: AuthManager
  readonly session: BrowserSession
  readonly account: AccountInfo
  readonly accountId: string

  region = 'CN'
  host = 'cn.bing.com'

  private readonly http: HttpSession
  private dashboardCache: { at: number; data: Record<string, unknown> } | null = null
  private serverActions: Record<string, unknown> | null = null
  private readOfferId: string | null = null

  constructor(
    cfg: Config,
    log: Logger,
    auth: AuthManager,
    session: BrowserSession,
    account: AccountInfo
  ) {
    this.cfg = cfg
    this.log = log
    this.auth = auth
    this.session = session
    this.account = account
    this.accountId = account.id
    this.http = new HttpSession({
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8'
    })
  }

  // ================= 基础请求 =================
  private logRaw(icon: string, msg: string): void {
    this.log.raw(icon, msg)
  }

  private cookieHeaders(): Record<string, string> {
    const ck = this.session.cookieString()
    return ck ? { cookie: ck } : {}
  }

  /** 通用请求。非 2xx 抛 HttpError。 */
  async xhr(
    method = 'GET',
    url = '',
    headers: Record<string, string> = {},
    body?: string,
    timeout = 20
  ): Promise<string> {
    const resp = await this.http.request(method, url, { headers, body, timeout })
    if (resp.status >= 400) {
      throw new HttpError(`HTTP ${resp.status} for ${url}`, resp.status, url)
    }
    return resp.text
  }

  async xhrSafe(
    method = 'GET',
    url = '',
    headers: Record<string, string> = {},
    body?: string,
    timeout = 20
  ): Promise<string> {
    try {
      return await this.xhr(method, url, headers, body, timeout)
    } catch {
      return ''
    }
  }

  // ================= DAPI（需 OAuth Token） =================
  private dapiHeaders(): Record<string, string> {
    const region = this.cfg.get<boolean>('app', 'lock', true) ? 'cn' : this.region.toLowerCase()
    return {
      'content-type': 'application/json; charset=UTF-8',
      'user-agent': UA_APP,
      authorization: `Bearer ${this.auth.getAccessToken(this.accountId)}`,
      'x-rewards-appid': REWARDS_APP_ID,
      'x-rewards-ismobile': 'true',
      'x-rewards-country': region,
      'x-rewards-language': 'zh'
    }
  }

  /** DAPI 请求：401 时刷新 Token 重试一次。 */
  private async dapi<T = Record<string, unknown>>(
    method: string,
    url: string,
    body: Record<string, unknown> | null = null,
    retried = false
  ): Promise<T | null> {
    const token = this.auth.getAccessToken(this.accountId)
    if (!token) {
      this.logRaw('🔴', '无可用 access_token，请先完成授权')
      return null
    }
    const headers = this.dapiHeaders()
    try {
      const resp = await this.http.request(method, url, {
        headers,
        body: body !== null ? JSON.stringify(body) : undefined,
        timeout: 20
      })
      if (resp.status === 401 && !retried) {
        this.logRaw('🟡', 'DAPI 401，Token 可能过期，刷新后重试...')
        if (await this.auth.renew(this.account)) {
          return this.dapi<T>(method, url, body, true)
        }
        return null
      }
      if (resp.status >= 400) return null
      if (!isJsonText(resp.text)) return null
      return JSON.parse(resp.text) as T
    } catch {
      return null
    }
  }

  async dapiMe(options = 511): Promise<Record<string, unknown> | null> {
    const data = await this.dapi<{ response?: Record<string, unknown> }>(
      'GET',
      `https://prod.rewardsplatform.microsoft.com/dapi/me?channel=${CHANNEL}&options=${options}`
    )
    if (!data) return null
    return data.response ?? {}
  }

  async dapiPostActivity(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const data = await this.dapi<{ response?: Record<string, unknown> }>(
      'POST',
      'https://prod.rewardsplatform.microsoft.com/dapi/me/activities',
      body
    )
    if (!data) return null
    return data.response ?? {}
  }

  // ================= 网页接口（需会话 Cookie） =================
  /** 网页请求头（referer/UA/Cookie 装配）；供任务层复用。 */
  webHeaders(referer = REWARDS_ROOT, ua = UA_PC): Record<string, string> {
    return {
      'user-agent': ua,
      referer,
      'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
      ...this.cookieHeaders()
    }
  }

  /** getuserinfo?type=1 —— 搜索配额/积分余额/活动卡片主数据源。 */
  async getUserInfo(): Promise<Record<string, unknown> | null> {
    const url = `${GET_USERINFO}?type=1&X-Requested-With=XMLHttpRequest&_=${Date.now()}`
    try {
      const resp = await this.http.get(url, {
        headers: {
          'user-agent': UA_PC,
          referer: REWARDS_ROOT,
          'x-requested-with': 'XMLHttpRequest',
          ...this.cookieHeaders()
        },
        timeout: 20
      })
      if (resp.status !== 200 || !isJsonText(resp.text)) return null
      const data = tryJson<Record<string, unknown>>(resp.text)
      if (!data) return null
      const dashboard = data.dashboard as Record<string, unknown> | undefined
      return dashboard ?? data
    } catch {
      return null
    }
  }

  async getRequestVerificationToken(pageUrl = REWARDS_ROOT): Promise<string> {
    try {
      const html = (await this.http.get(pageUrl, { headers: this.webHeaders(REWARDS_ROOT), timeout: 20 })).text
      const patterns: RegExp[] = [
        /name=["']__RequestVerificationToken["'][^>]*value=["']([^"']+)["']/i,
        /RequestVerificationToken.*?value=["']([^"']+)["']/i,
        /"verificationToken"\s*:\s*"([^"]+)"/i,
        /"__RequestVerificationToken"\s*:\s*"([^"]+)"/i
      ]
      for (const re of patterns) {
        const m = html.match(re)
        if (m) return m[1].replace(/&amp;/g, '&')
      }
      return ''
    } catch {
      return ''
    }
  }

  /** 老版 reportactivity 上报（PC 签入 / 卡片领取）。 */
  async reportActivity(
    offerId: string,
    hashVal = '1',
    referer = REWARDS_ROOT
  ): Promise<Record<string, unknown> | null> {
    const token = await this.getRequestVerificationToken(referer)
    const params: Record<string, string> = {
      id: offerId,
      hash: hashVal,
      activityAmount: '1'
    }
    if (token) params['__RequestVerificationToken'] = token
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'user-agent': UA_PC,
      referer,
      origin: 'https://rewards.bing.com',
      'x-requested-with': 'XMLHttpRequest',
      ...this.cookieHeaders()
    }
    if (token) headers['RequestVerificationToken'] = token
    try {
      const resp = await this.http.post(
        `${REPORT_ACTIVITY_API}?X-Requested-With=XMLHttpRequest`,
        { headers, body: formEncode(params), timeout: 20 }
      )
      if (resp.status === 401) throw new HttpError('HTTP 401', 401, REPORT_ACTIVITY_API)
      if (isJsonText(resp.text)) return JSON.parse(resp.text) as Record<string, unknown>
    } catch {
      return null
    }
    return null
  }

  /** 访问型卡片：访问目标链接并触发 cn.bing.com/rewardsapp/reportActivity。 */
  async reportDailyActivity(searchUrl: string): Promise<boolean> {
    try {
      const fullUrl = searchUrl.startsWith('http') ? searchUrl : `https://cn.bing.com${searchUrl}`
      const ig = uuidHexUpper().slice(0, 32)
      let cnUrl = fullUrl.replace(/^https?:\/\/www\.bing\.com/, 'https://cn.bing.com')
      cnUrl = cnUrl.replace(/^https:\/\/bing\.com/, 'https://cn.bing.com')
      const parsed = new URL(cnUrl)
      const sp = parsed.searchParams
      const reportQs = new URLSearchParams({ IG: ig, IID: 'commerce.5067' })
      const form = sp.get('form')
      if (form) reportQs.set('form', form)
      const ocid = sp.get('ocid') ?? sp.get('OCID')
      if (ocid) reportQs.set('ocid', ocid)
      const rnoreward = sp.get('rnoreward')
      if (rnoreward) reportQs.set('rnoreward', rnoreward)
      // 仅访问 bing 域内落地页（第三方域不在计划内，访问无益）
      const hostname = parsed.hostname ?? ''
      const headers: Record<string, string> = {
        'user-agent': UA_PC,
        referer: REWARDS_ROOT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...this.cookieHeaders()
      }
      if (/(^|\.)bing\.com$/.test(hostname)) {
        try {
          await this.http.get(cnUrl, { headers, timeout: 15 })
        } catch {
          // 忽略
        }
      }
      const ncheaderQs = new URLSearchParams({
        ver: String(Math.floor(Date.now() / 1000)).slice(0, 8),
        IID: 'commerce.5057',
        IG: ig
      })
      try {
        await this.http.post(`https://cn.bing.com/rewardsapp/ncheader?${ncheaderQs.toString()}`, {
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'user-agent': UA_PC,
            referer: cnUrl,
            origin: 'https://cn.bing.com',
            accept: '*/*',
            ...this.cookieHeaders()
          },
          body: 'wb=1;i=1;v=1',
          timeout: 15
        })
      } catch {
        // 忽略
      }
      await this.http.post(`https://cn.bing.com/rewardsapp/reportActivity?${reportQs.toString()}`, {
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': UA_PC,
          referer: cnUrl,
          origin: 'https://cn.bing.com',
          accept: '*/*',
          ...this.cookieHeaders()
        },
        body: formEncode({ url: cnUrl, V: 'web' }),
        timeout: 15
      })
      return true
    } catch {
      return false
    }
  }

  // ================= 业务接口 =================
  async getBalance(): Promise<number | null> {
    // 余额：优先 DAPI balance，兜底 getuserinfo availablePoints
    const overview = await this.dapiMe(105)
    if (overview && overview.balance !== null && overview.balance !== undefined) {
      const b = Number(overview.balance)
      if (Number.isFinite(b)) return b
    }
    const info = await this.getUserInfo()
    if (info) {
      const us = (info.userStatus as Record<string, unknown> | undefined) ?? {}
      const v = us.availablePoints ?? info.availablePoints
      if (v !== null && v !== undefined) {
        const b = Number(v)
        if (Number.isFinite(b)) return b
      }
    }
    return null
  }

  async getRewardsInfo(): Promise<PointsInfoShape | null> {
    const out: PointsInfoShape = {
      balance: null,
      totalPoints: null,
      pc: { progress: 0, max: 0 },
      read: { progress: 0, max: READ_MAX, known: false }
    }
    // 1) getuserinfo：搜索配额最可靠
    const info = await this.getUserInfo()
    if (info) {
      const us = (info.userStatus as Record<string, unknown> | undefined) ?? {}
      const counters = (us.counters as Record<string, unknown> | undefined) ?? {}
      const pcList = (counters.pcSearch as Array<Record<string, unknown>> | undefined) ?? []
      if (pcList.length > 0) {
        const progress = Number(pcList[0].pointProgress ?? 0)
        const maxv = Number(pcList[0].pointProgressMax ?? 0)
        if (maxv > 0) out.pc = { progress, max: maxv }
      }
      const av = us.availablePoints ?? info.availablePoints
      if (av !== null && av !== undefined) out.balance = Number(av)
    }
    // 2) DAPI 兜底
    if (out.pc.max === 0) {
      const overview = await this.dapiMe(613)
      if (overview) {
        const counters = (overview.counters as Record<string, unknown> | undefined) ?? {}
        const pcList = (counters.pcSearch as Array<Record<string, unknown>> | undefined) ?? []
        if (pcList.length > 0) {
          const progress = Number(pcList[0].pointProgress ?? 0)
          const maxv = Number(pcList[0].pointProgressMax ?? 0)
          if (maxv > 0) out.pc = { progress, max: maxv }
        }
        if (overview.balance !== null && overview.balance !== undefined) out.balance = Number(overview.balance)
      }
    }
    // 2.5) DAPI(511) promotions 中 search 类型条目兜底（服务端有时仅在此暴露 PC 搜索配额）
    if (out.pc.max === 0) {
      const overview = await this.dapiMe(511)
      if (overview) {
        const promotions = (overview.promotions as Array<Record<string, unknown>> | undefined) ?? []
        for (const p of promotions) {
          if (!p || typeof p !== 'object') continue
          const a = (p.attributes as Record<string, unknown> | undefined) ?? {}
          if (String(a.type ?? '').toLowerCase() !== 'search') continue
          const progress = Number(a.progress ?? a.activityprogress ?? 0)
          const maxv = Number(a.max ?? a.activitymax ?? 0)
          if (maxv > 0) {
            out.pc = { progress, max: maxv }
            break
          }
        }
      }
    }
    // 3) 阅读进度（今日阅读积分 = 已读篇数 × 2 分）
    const rp = await this.getReadProgress()
    if (rp) {
      const progress = rp.progress
      const mx = rp.max ?? READ_MAX
      out.read = {
        progress,
        max: mx,
        points: progress * READ_POINTS_PER,
        pointsMax: mx * READ_POINTS_PER,
        known: true,
        offerId: rp.offerId
      }
      if (rp.offerId) this.readOfferId = rp.offerId
    }
    if (out.balance === null) out.balance = await this.getBalance()
    // 4) earn 页今日获得总积分（pointsCounters.totalPoints，页面改版后常缺失）
    out.totalPoints = await this.earnPageTotal()
    if (out.totalPoints === null && out.balance !== null) {
      const dsd = this.cfg.runtime<number>('day_start_date', 0)
      const dsb = this.cfg.runtime<number>('day_start_balance', 0)
      if (dsd === todayNum() && dsb > 0) {
        // earn 页解析失败时以「当日净增积分」兜底（今日获得 = 余额 − 今日初始余额）
        out.totalPoints = Math.max(0, out.balance - dsb)
      }
    }
    return out
  }

  /** 解析 earn 页 pointsCounters.totalPoints（账户总积分，尽力而为）。 */
  private async earnPageTotal(): Promise<number | null> {
    try {
      const html = await this.xhrSafe('GET', REWARDS_EARN, this.webHeaders(REWARDS_EARN))
      if (!html) return null
      const clean = html.replace(/\\"/g, '"')
      const idx = clean.indexOf('"pointsCounters":{')
      if (idx === -1) return null
      const start = idx + '"pointsCounters":{'.length
      let depth = 0
      let end = start
      for (let i = start; i < Math.min(start + 600, clean.length); i++) {
        if (clean[i] === '{') depth++
        else if (clean[i] === '}') {
          depth--
          if (depth === 0) {
            end = i + 1
            break
          }
        }
      }
      const data = tryJson<Record<string, unknown>>(clean.slice(start, end))
      const tp = data?.totalPoints
      return tp !== null && tp !== undefined ? Number(tp) : null
    } catch {
      return null
    }
  }

  /** 阅读任务进度：动态识别 DAPI 阅读任务（兼容各区域 offerid）。 */
  async getReadProgress(): Promise<{ progress: number; max: number; offerId: string; complete?: boolean } | null> {
    const promos = await this.getDapiPromos()
    if (promos.length > 0) {
      for (const p of promos) {
        if (p.type === 'msnreadearn' || /readarticle/i.test(p.offerId)) {
          this.readOfferId = p.offerId
          return { progress: p.progress, max: p.max ?? READ_MAX, offerId: p.offerId, complete: p.complete }
        }
      }
    }
    // 兜底：固定 offerid
    const overview = await this.dapiMe(613)
    if (overview) {
      const promotions = (overview.promotions as Array<Record<string, unknown>> | undefined) ?? []
      for (const p of promotions) {
        const a = (p.attributes as Record<string, unknown> | undefined) ?? {}
        if (a.offerid === OFFER_IDS.readArticle) {
          return {
            progress: Number(a.progress ?? 0),
            max: Number(a.max ?? READ_MAX),
            offerId: OFFER_IDS.readArticle
          }
        }
      }
    }
    return null
  }

  /** 上报一篇阅读。返回 {points, duplicate} 或 {points: -1}。 */
  async doRead(offerId: string | null = null): Promise<{ points: number; duplicate: boolean }> {
    const oid = offerId ?? this.readOfferId ?? OFFER_IDS.readArticle
    const region = this.cfg.get<boolean>('app', 'lock', true) ? 'cn' : this.region.toLowerCase()
    const body: Record<string, unknown> = {
      amount: 1,
      country: region,
      id: uuidHexLowerPair(),
      type: 101,
      channel: CHANNEL,
      attributes: { offerid: oid }
    }
    const resp = await this.dapiPostActivity(body)
    if (resp !== null) {
      const act = (resp.activity as Record<string, unknown> | undefined) ?? {}
      return {
        points: Number(act.p ?? 0),
        duplicate: Boolean(resp.isDuplicate ?? false)
      }
    }
    return { points: -1, duplicate: false }
  }

  /** APP 签入。返回积分（>=0 成功，-1 失败）。 */
  async signApp(): Promise<number> {
    const region = this.cfg.get<boolean>('app', 'lock', true) ? 'cn' : this.region.toLowerCase()
    const body: Record<string, unknown> = {
      amount: 1,
      country: region,
      id: uuidHexUpper() + uuidHexUpper().slice(0, 24),
      type: 103,
      channel: CHANNEL
    }
    const headers = this.dapiHeaders()
    headers['x-rewards-partnerid'] = 'startapp'
    headers['x-rewards-flights'] = 'rwgobig'
    try {
      const resp = await this.http.post('https://prod.rewardsplatform.microsoft.com/dapi/me/activities', {
        headers,
        body: JSON.stringify(body),
        timeout: 20
      })
      if (resp.status === 401) {
        if (await this.auth.renew(this.account)) return this.signApp()
        return -1
      }
      if (resp.status >= 400) return -1
      const data = isJsonText(resp.text) ? (JSON.parse(resp.text) as Record<string, unknown>) : {}
      const response = (data.response as Record<string, unknown> | undefined) ?? {}
      const act = response.activity
      if (act !== null && act !== undefined) {
        if (typeof act === 'object') {
          const a = act as Record<string, unknown>
          return Number(a.p ?? a.points ?? 0)
        }
        return 0
      }
      if (response.isDuplicate || response.activity === null) return 0
      return -1
    } catch {
      return -1
    }
  }

  /** PC 签入（reportactivity）。返回积分（>=0 成功，-1 失败）。 */
  async signPc(): Promise<number> {
    const data = await this.reportActivity('Gamification_DailyCheckIn', '1', REWARDS_ROOT)
    if (data) {
      const v =
        data.points ??
        ((data.response as Record<string, unknown> | undefined)?.activity as Record<string, unknown> | undefined)?.p
      return Number(v ?? 0)
    }
    return -1
  }

  /** 服务端签到状态（DAPI counters 当日前缀判断）。 */
  async getSignStatus(): Promise<{ app: boolean; pc: boolean } | null> {
    const overview = await this.dapiMe(511)
    if (overview === null) return null
    const counters = (overview.counters as Record<string, unknown> | undefined) ?? {}
    const keys = Object.keys(counters)
    const today = String(todayNum())
    const has = (prefix: string): boolean => keys.some((k) => k === `${prefix}${today}`)
    return {
      app: has('DailyCheckIn_Sapphire'),
      pc: has('DailyCheckIn_Bing_CompletionCheck') || has('DailyCheckIn_Bing_ClaimingFlight')
    }
  }

  // ================= 任务卡 / 活动卡片 =================
  async getDapiPromos(): Promise<DapiPromo[]> {
    const overview = await this.dapiMe(511)
    if (overview === null) return []
    const out: DapiPromo[] = []
    const promotions = (overview.promotions as Array<Record<string, unknown>> | undefined) ?? []
    for (const p of promotions) {
      if (!p || typeof p !== 'object') continue
      const a = (p.attributes as Record<string, unknown> | undefined) ?? {}
      const offerId = String(a.offerid ?? p.name ?? '')
      if (!offerId) continue
      const complete =
        String(a.complete).toLowerCase() === 'true' || p.complete === true
      const hidden = String(a.hidden).toLowerCase() === 'true'
      out.push({
        offerId,
        title: String(a.title ?? p.name ?? offerId),
        type: String(a.type ?? '').toLowerCase(),
        complete,
        hidden,
        progress: Number(a.progress ?? a.activityprogress ?? 0),
        max: Number(a.max ?? a.activitymax ?? 0),
        points: Number(p.pointProgressMax ?? a.pointmax ?? 0),
        destination: String(a.destination ?? p.destinationUrl ?? ''),
        hash: String(p.hash ?? '')
      })
    }
    return out
  }

  /** 服务端真实数据汇总（推送/日报唯一数据源）。 */
  async getServerStats(): Promise<ServerStats> {
    const info = await this.getRewardsInfo()
    const overview = await this.dapiMe(511)
    const stats: ServerStats = {
      balance: null,
      earnedToday: null,
      totalPoints: null,
      read: { progress: 0, max: READ_MAX, known: false },
      search: { progress: 0, max: 0, known: false },
      checkin: { streak: 0, done: false, known: false },
      signApp: { done: false, known: false },
      signPC: { done: false, known: false },
      dailySet: { done: 0, total: 0, known: false },
      punchcard: { done: 0, total: 0, known: false },
      evergreen: { done: 0, total: 0, known: false },
      claimable: 0,
      promoTotal: 0,
      completedOfferIds: []
    }
    if (info) {
      if (info.balance !== null) stats.balance = info.balance
      if (info.totalPoints !== null) stats.totalPoints = info.totalPoints
      if (info.read.known) stats.read = info.read
      if (info.pc.max > 0) stats.search = { ...info.pc, known: true }
    }
    if (overview !== null) {
      if (overview.balance !== null && overview.balance !== undefined) stats.balance = Number(overview.balance)
      const promotions = (overview.promotions as Array<Record<string, unknown>> | undefined) ?? []
      stats.promoTotal = promotions.length
      const counters = (overview.counters as Record<string, unknown> | undefined) ?? {}
      const keys = Object.keys(counters)
      const today = String(todayNum())
      const has = (prefix: string): boolean => keys.some((k) => k === `${prefix}${today}`)
      const knownSign = keys.some((k) => String(k).startsWith('DailyCheckIn_'))
      stats.signApp = { done: has('DailyCheckIn_Sapphire'), known: knownSign }
      stats.signPC = {
        done: has('DailyCheckIn_Bing_CompletionCheck') || has('DailyCheckIn_Bing_ClaimingFlight'),
        known: knownSign
      }
      let dDone = 0
      let dTotal = 0
      let pDone = 0
      let pTotal = 0
      let eDone = 0
      let eTotal = 0
      const dateTag = `_${today}_`
      for (const p of promotions) {
        if (!p || typeof p !== 'object') continue
        const a = (p.attributes as Record<string, unknown> | undefined) ?? {}
        const offerId = String(a.offerid ?? p.name ?? '')
        const ptype = String(a.type ?? '').toLowerCase()
        const progress = Number(a.progress ?? a.activityprogress ?? 0)
        const maxv = Number(a.max ?? a.activitymax ?? 0)
        const complete = String(a.complete).toLowerCase() === 'true' || p.complete === true
        const done = complete || (maxv > 0 && progress >= maxv)
        if (done && offerId) stats.completedOfferIds.push(offerId)
        if (ptype === 'msnreadearn' || /readarticle/i.test(offerId)) {
          stats.read = { progress, max: maxv || READ_MAX, known: true }
          continue
        }
        if (ptype === 'search') {
          if (maxv > 0) stats.search = { progress, max: maxv, known: true }
          continue
        }
        if (ptype === 'checkin') {
          stats.checkin = { streak: progress, done: progress > 0, known: true }
          continue
        }
        if (ptype === 'streak') continue
        if (offerId.startsWith('Gamification_DailySet_')) {
          if (!offerId.includes(dateTag) || !/_[Cc]hild\d+$/.test(offerId)) continue
          dTotal++
          if (done) dDone++
          continue
        }
        if (/punchcard|quest/i.test(offerId)) {
          pTotal++
          if (done) pDone++
          continue
        }
        if (offerId.includes('DailyGlobalOffer_Evergreen')) {
          eTotal++
          if (done) eDone++
          continue
        }
        if (
          String(a.hidden).toLowerCase() !== 'true' &&
          maxv > 0 &&
          progress >= maxv &&
          !complete &&
          Number(p.pointProgressMax ?? 0) > 0
        ) {
          stats.claimable += Number(p.pointProgressMax ?? 0)
        }
      }
      stats.dailySet = { done: dDone, total: dTotal, known: dTotal > 0 }
      stats.punchcard = { done: pDone, total: pTotal, known: pTotal > 0 }
      stats.evergreen = { done: eDone, total: eTotal, known: eTotal > 0 }
    }
    if (stats.balance === null) stats.balance = await this.getBalance()
    return stats
  }

  // ================= 卡片发现 =================
  private inferKind(offerId: string, title = ''): string {
    const text = `${offerId} ${title}`.toLowerCase()
    if (/quiz|trivia|question|测验|答案/.test(text)) return 'quiz'
    if (/puzzle|拼图/.test(text)) return 'puzzle'
    if (/image|图片|设计/.test(text)) return 'image_creator'
    if (/explore|search|浏览|探索/.test(text)) return 'explore_search'
    if (/dailyset|daily|每日/.test(text)) return 'daily'
    if (/streak|打卡|连续/.test(text)) return 'streak'
    return 'open_only'
  }

  private skip(title: string, offerId: string, href = ''): boolean {
    const t = title.toLowerCase()
    const o = offerId.toLowerCase()
    if (SKIP_PATTERNS.some((p) => t.includes(p) || o.includes(p))) return true
    const h = href.toLowerCase()
    return SKIP_HREFS.some((s) => h.includes(s))
  }

  async discoverCards(): Promise<RewardCard[]> {
    const cards: RewardCard[] = []
    const seen = new Set<string>()
    const push = (card: RewardCard | null): void => {
      if (!card || !card.offerId || !card.hash) return
      if (card.points <= 0 && !card.offerId.includes('DailySet')) return
      const key = `${card.offerId}:${card.hash}`
      if (seen.has(key)) return
      seen.add(key)
      cards.push(card)
    }

    // 1) DAPI 任务
    try {
      for (const p of await this.getDapiPromos()) {
        if (p.complete || p.hidden) continue
        if (p.type === 'search') continue
        if (this.skip(p.title, p.offerId)) continue
        push({
          title: p.title,
          points: p.points || 10,
          offerId: p.offerId,
          hash: p.hash || '1',
          kind: this.inferKind(p.offerId, p.title),
          destination: p.destination,
          url: REWARDS_ROOT,
          source: 'dapi'
        })
      }
    } catch {
      // 忽略
    }

    // 2) getuserinfo 活动
    try {
      const info = await this.getUserInfo()
      if (info) {
        const now = new Date()
        const todayKeys = new Set([
          `${String(now.getMonth() + 1).padStart(2, '0')}/${String(now.getDate()).padStart(2, '0')}/${now.getFullYear()}`,
          `${now.getMonth() + 1}/${now.getDate()}/${now.getFullYear()}`
        ])
        const daily = (info.dailySetPromotions as Record<string, unknown> | undefined) ?? {}
        for (const dateKey of todayKeys) {
          const items = (daily[dateKey] as Array<Record<string, unknown>> | undefined) ?? []
          for (const item of items) this.pushDashboardCard(item, push, 'daily')
        }
        const more = (info.morePromotions as Array<Record<string, unknown>> | undefined) ??
          (info.promotions as Array<Record<string, unknown>> | undefined) ?? []
        for (const item of more) this.pushDashboardCard(item, push)
      }
    } catch {
      // 忽略
    }

    // 3) earn 页 Flight 解析
    try {
      const html = await this.xhrSafe('GET', REWARDS_EARN, this.webHeaders(REWARDS_EARN))
      if (html) {
        const clean = html.replace(/\\"/g, '"')
        const chunks: string[] = []
        const flightRe = /self\.__next_f\.push\(\[\d+,\s*"(.*?)"\]\)/gs
        for (const m of clean.matchAll(flightRe)) {
          const parsed = tryJson<string>(`"${m[1]}"`)
          if (parsed !== null) chunks.push(parsed)
        }
        const full = chunks.length > 0 ? chunks.join('') : clean
        const offerRe = /\{[^{}]*?"offerId"\s*:\s*"([^"]+)"[^{}]*?\}/gs
        for (const m of full.matchAll(offerRe)) {
          try {
            let frag = m[0].replace(/:\$undefined/g, ':null').replace(/:\$D/g, ':null')
            // 修正残留的 $ 转义，保证 JSON 可解析
            frag = frag.replace(/:\$[A-Za-z0-9]+/g, ':null')
            const item = JSON.parse(frag) as Record<string, unknown>
            if (!item.offerId || !item.hash) continue
            if (item.isCompleted === true || item.isLocked === true) continue
            const title = String(item.title ?? item.name ?? item.offerId)
            if (this.skip(title, String(item.offerId))) continue
            push({
              title,
              points: Number(item.points ?? 10),
              offerId: String(item.offerId),
              hash: String(item.hash),
              kind: this.inferKind(String(item.offerId), title),
              destination: String(item.destination ?? item.destinationUrl ?? ''),
              url: REWARDS_EARN,
              source: 'flight'
            })
          } catch {
            continue
          }
        }
      }
    } catch {
      // 忽略
    }
    return cards
  }

  private pushDashboardCard(
    item: Record<string, unknown>,
    push: (card: RewardCard | null) => void,
    kind: string | null = null
  ): void {
    if (!item || typeof item !== 'object') return
    const offerId = item.offerId ?? item.offerid ?? item.id ?? item.name
    const hashVal = item.hash ?? item.activityId
    if (!offerId || !hashVal) return
    const title = String(item.title ?? item.name ?? item.description ?? '')
    const points = Number(item.points ?? item.pointProgressMax ?? item.max ?? 0)
    if (points <= 0 || item.isCompleted === true || item.complete === true) return
    if (this.skip(title, String(offerId))) return
    push({
      title,
      points,
      offerId: String(offerId),
      hash: String(hashVal),
      kind: kind ?? this.inferKind(String(offerId), title),
      destination: String(item.destinationUrl ?? item.destination ?? ''),
      url: REWARDS_ROOT,
      source: 'userinfo'
    })
  }

  // ================= 卡片领取 =================
  async claimCard(card: RewardCard): Promise<boolean> {
    const isVisit =
      ['explore_search', 'daily', 'open_only'].includes(card.kind) ||
      /explore|search|浏览|探索|learn|了解/.test(`${card.offerId} ${card.title}`)
    const dest = card.destination
    if (dest.startsWith('http') && isVisit) {
      const startedAt = Date.now()
      if (await this.reportDailyActivity(dest)) {
        return this.settleCard(card, '访问上报', startedAt)
      }
    }
    // DAPI
    if (card.offerId) {
      const resp = await this.claimDapi(card.offerId)
      if (resp && (resp.points > 0 || resp.isDuplicate)) {
        this.logRaw(
          '🟢',
          `DAPI 领取成功(${card.offerId}) ${resp.points > 0 ? '+' + String(resp.points) : '已重复'}`
        )
        return true
      }
    }
    // Server Action
    if (await this.claimViaServerAction(card)) return true
    // 老版 reportactivity
    if (dest.startsWith('http')) {
      const startedAt = Date.now()
      if (await this.reportDailyActivity(dest)) {
        return this.settleCard(card, '链接访问上报', startedAt)
      }
    }
    const data = await this.reportActivity(card.offerId, card.hash || '1', card.url || REWARDS_ROOT)
    if (data !== null) return this.settleCard(card, '老版 reportactivity')
    this.logRaw('🟡', `卡片领取未确认(${card.offerId})`)
    return false
  }

  private async settleCard(card: RewardCard, how: string, startedAt = 0): Promise<boolean> {
    const done = await this.verifyCardCompleted(card.offerId, startedAt)
    const label = `${card.title || '未命名任务'}（${card.offerId}）`
    if (done === true) {
      this.logRaw('✅', `${label} 已计分 · ${how}`)
      return true
    }
    if (done === false) {
      this.logRaw('🟡', `${label} 上报已受理但卡片仍未完成 · ${how}`)
      return false
    }
    this.logRaw('🟢', `${label} 已上报（暂无法回查状态） · ${how}`)
    return true
  }

  async verifyCardCompleted(offerId: string, notBefore = 0): Promise<boolean | null> {
    if (!offerId) return null
    const dashboard = await this.dashboardCached(!notBefore)
    if (!dashboard) return null
    const buckets: Array<Record<string, unknown>> = []
    const dailySet = (dashboard.dailySetPromotions as Record<string, unknown> | undefined) ?? {}
    for (const v of Object.values(dailySet)) {
      if (Array.isArray(v)) buckets.push(...(v as Array<Record<string, unknown>>))
    }
    const more = (dashboard.morePromotions as Array<Record<string, unknown>> | undefined) ??
      (dashboard.promotions as Array<Record<string, unknown>> | undefined) ?? []
    for (const v of more) {
      if (v && typeof v === 'object') buckets.push(v)
    }
    const hit = buckets.find(
      (x) => x.offerId === offerId || x.offerid === offerId
    )
    if (!hit) return null
    if (hit.complete === true || hit.isCompleted === true) return true
    const maxv = Number(hit.pointProgressMax ?? 0)
    const cur = Number(hit.pointProgress ?? 0)
    if (maxv > 0 && cur >= maxv) return true
    return false
  }

  private async dashboardCached(force = false): Promise<Record<string, unknown> | null> {
    const now = Date.now()
    if (!force && this.dashboardCache && now - this.dashboardCache.at < 300000) {
      return this.dashboardCache.data
    }
    const info = await this.getUserInfo()
    if (info) {
      this.dashboardCache = { at: now, data: info }
      return info
    }
    return null
  }

  async claimDapi(offerId: string, atype = 101): Promise<{ points: number; isDuplicate: boolean; balance: number } | null> {
    const region = this.cfg.get<boolean>('app', 'lock', true) ? 'cn' : this.region.toLowerCase()
    const body: Record<string, unknown> = {
      amount: 1,
      country: region,
      id: uuidHexLowerPair(),
      type: atype,
      channel: CHANNEL,
      attributes: { offerid: offerId }
    }
    const resp = await this.dapiPostActivity(body)
    if (resp === null) return null
    const act = (resp.activity as Record<string, unknown> | undefined) ?? {}
    return {
      points: Number(act.p ?? 0),
      isDuplicate: Boolean(resp.isDuplicate ?? false),
      balance: Number(resp.balance ?? 0)
    }
  }

  // ================= Server Action（Next.js） =================
  resolveServerActions(html: string, force = false): {
    reportActivity: string
    reportClaimAllPoints: string
    all: string[]
    names: Record<string, string>
  } {
    const cached = this.serverActions as
      | { reportActivity?: string; reportClaimAllPoints?: string; all?: string[]; names?: Record<string, string> }
      | null
    if (!force && cached && cached.reportActivity && cached.reportClaimAllPoints) {
      return {
        reportActivity: cached.reportActivity,
        reportClaimAllPoints: cached.reportClaimAllPoints,
        all: cached.all ?? [],
        names: cached.names ?? {}
      }
    }
    const result: { reportActivity: string; reportClaimAllPoints: string; all: string[]; names: Record<string, string> } = {
      reportActivity: cached?.reportActivity ?? '',
      reportClaimAllPoints: cached?.reportClaimAllPoints ?? '',
      all: [...(cached?.all ?? [])],
      names: { ...(cached?.names ?? {}) }
    }
    const known = new Set(['callServer', 'findSourceMapURL', 'encodeFormAction', 'default'])
    const hexId = '[a-f0-9]{40,64}'
    const patterns: RegExp[] = [
      new RegExp(`createServerReference\\s*\\)?\\s*\\(\\s*"(${hexId})"([\\s\\S]{0,800}?)\\)`, 'gs'),
      new RegExp(`registerServerReference\\s*\\)?\\s*\\([^,]+,\\s*"(${hexId})"([\\s\\S]{0,800}?)\\)`, 'gs')
    ]
    const strLit = /"([A-Za-z_$][\w$]*)"/g
    for (const pat of patterns) {
      for (const m of html.matchAll(pat)) {
        const aid = m[1]
        if (!result.all.includes(aid)) result.all.push(aid)
        const block = m[2] ?? ''
        const names: string[] = []
        for (const nm of block.matchAll(strLit)) {
          if (!known.has(nm[1]) && nm[1].length > 3) names.push(nm[1])
        }
        if (names.length > 0) result.names[aid] = names[names.length - 1]
        const name = names.length > 0 ? names[names.length - 1] : ''
        if (name === 'reportActivity' && !result.reportActivity) result.reportActivity = aid
        if (name === 'reportClaimAllPoints' && !result.reportClaimAllPoints) result.reportClaimAllPoints = aid
        const tail = html.slice(m.index, m.index + m[0].length + 240)
        if (!result.reportActivity && tail.includes('reportActivity')) result.reportActivity = aid
        if (!result.reportClaimAllPoints && tail.includes('reportClaimAllPoints')) result.reportClaimAllPoints = aid
      }
    }
    if (!result.reportActivity && result.all.length > 0) result.reportActivity = result.all[0]
    this.serverActions = result
    return result
  }

  private async claimViaServerAction(card: RewardCard): Promise<boolean> {
    try {
      const earnHtml = await this.xhrSafe('GET', REWARDS_EARN, this.webHeaders(REWARDS_EARN))
      if (!earnHtml) return false
      const actions = this.resolveServerActions(earnHtml)
      const nextAction = actions.reportActivity
      if (!nextAction) return false
      const dm =
        earnHtml.match(/[?&](?:amp;)?dpl=([A-Za-z0-9._-]+)/) ??
        earnHtml.match(/"buildId":"([A-Za-z0-9._-]+)"/)
      const deployId = dm ? dm[1] : ''
      const tree = ['', { children: ['(nav)', { children: ['earn', { children: ['PAGE', {}, null, null, 4096] }, null, null, 4096] }, null, null, 4096] }, null, null, 4096 + 16]
      const headers: Record<string, string> = {
        accept: 'text/x-component',
        'content-type': 'text/plain;charset=UTF-8',
        'next-action': nextAction,
        'next-router-state-tree': encodeURIComponent(JSON.stringify(tree)),
        referer: REWARDS_EARN,
        origin: 'https://rewards.bing.com',
        ...this.cookieHeaders()
      }
      if (deployId) headers['x-deployment-id'] = deployId
      if (card.kind === 'desktop_app') Object.assign(headers, DESKTOP_APP_HEADERS)
      const data = JSON.stringify([
        card.hash || '1',
        11,
        {
          offerid: card.offerId,
          isPromotional: '$undefined',
          timezoneOffset: String(timezoneOffsetMin())
        }
      ])
      const resp = await this.http.post(REWARDS_EARN, { headers, body: data, timeout: 20 })
      if (/^\d+:true\s*$/m.test(resp.text)) {
        this.logRaw('🟢', `Server Action 领取成功(${card.offerId})`)
        return true
      }
    } catch {
      // 忽略
    }
    return false
  }

  /** 领取待领取积分（reportClaimAllPoints Server Action），以余额变化为证。 */
  async claimAllPoints(): Promise<[boolean, number]> {
    const before = await this.getBalance()
    if (before === null || before <= 0) return [false, 0]
    let acked = false
    try {
      const dashboardHtml = await this.xhrSafe('GET', REWARDS_DASHBOARD, this.webHeaders(REWARDS_DASHBOARD))
      const actions = this.resolveServerActions(dashboardHtml)
      const claimAction = actions.reportClaimAllPoints
      if (claimAction) {
        const dm =
          dashboardHtml.match(/[?&](?:amp;)?dpl=([A-Za-z0-9._-]+)/) ??
          dashboardHtml.match(/"buildId":"([A-Za-z0-9._-]+)"/)
        const tree = ['', { children: ['(nav)', { children: ['dashboard', { children: ['PAGE', {}, null, null, 4096] }, null, null, 4096] }, null, null, 4096] }, null, null, 4096 + 16]
        const headers: Record<string, string> = {
          accept: 'text/x-component',
          'content-type': 'text/plain;charset=UTF-8',
          'next-action': claimAction,
          'next-router-state-tree': encodeURIComponent(JSON.stringify(tree)),
          referer: REWARDS_DASHBOARD,
          origin: 'https://rewards.bing.com',
          ...this.cookieHeaders()
        }
        if (dm) headers['x-deployment-id'] = dm[1]
        const resp = await this.http.post(REWARDS_DASHBOARD, { headers, body: '[]', timeout: 20 })
        acked = /^\d+:true\s*$/m.test(resp.text)
      }
    } catch {
      acked = false
    }
    await sleepMs(4000)
    const after = await this.getBalance()
    const gained = after !== null && after > before ? after - before : 0
    return [acked, gained]
  }
}

export { KIND_TEXT, SEARCH_MAX }
