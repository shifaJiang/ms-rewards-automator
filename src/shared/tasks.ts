/** 任务编排：一键运行全部微软积分任务（移植自 rewards/tasks.py）。
 *
 * 流程：网络就绪 → 初始余额 → 地区检测 → Token → 启动预检 →
 * 签到 → 阅读 → 活动卡片 → PC 搜索 → 连签 → 每日活动 → 待领取积分 →
 * 二次扫描 → 日报推送。支持中途停止、半程/日报推送、异常去重。
 */

import type { Config } from './config'
import type { Logger } from './logger'
import type { AuthManager } from './auth'
import type { RewardsAPI } from './api'
import type { BrowserSession } from './session'
import type { Notifier } from './notifier'
import { FALLBACK_KEYWORDS, HOT_API_CONFIG, KIND_TEXT, SEARCH_POOL, UA_PC } from './constants'
import { choice, isJsonText, randInt, shuffled, todayNum, tryJson, uuidHexUpper, waitMs } from './utils'
import type { ServerStats } from './types'

/** 受限检测阈值：连续 N 轮搜索进度未增长则暂停 */
export const RESTRICT_LIMIT = 8

/** 搜索会话被拒后的冷却时长（毫秒）：冷却期内跳过搜索，避免反复触发风控 */
export const SEARCH_COOLDOWN_MS = 2 * 60 * 60 * 1000

/** 任务被用户手动停止 */
export class StopRequested extends Error {
  constructor() {
    super('StopRequested')
    this.name = 'StopRequested'
  }
}

export function reHasResults(html: string): boolean {
  if (!html) return false
  return /b_results|b_algo/i.test(html)
}

export class TaskManager {
  stopEvent = false
  running = false

  // 当日完成标记（持久化）
  tasksDate: Record<string, unknown> = {}
  streakDays = 0
  signAppPoint = -1
  signPcPoint = -1
  promoStats = { ok: 0, fail: 0 }
  dailySetStats = { ok: 0, fail: 0 }
  searchProgress = -1
  restrictedTimes = 0
  pc401 = false
  /** 本轮搜索是否已尝试过自动恢复会话（仅尝试一次，避免反复弹窗） */
  searchAutoRefreshed = false
  precheckData: ServerStats | null = null

  private readonly cfg: Config
  private readonly log: Logger
  private readonly auth: AuthManager
  readonly api: RewardsAPI
  private readonly session: BrowserSession
  private readonly notifier: Notifier

  constructor(
    cfg: Config,
    log: Logger,
    auth: AuthManager,
    api: RewardsAPI,
    session: BrowserSession,
    notifier: Notifier
  ) {
    this.cfg = cfg
    this.log = log
    this.auth = auth
    this.api = api
    this.session = session
    this.notifier = notifier
  }

  // ================= 工具 =================
  private today(): number {
    return todayNum()
  }

  private logRaw(icon: string, msg: string): void {
    this.log.raw(icon, msg)
  }

  private async delay(ms: number): Promise<void> {
    if (await waitMs(ms, () => this.stopEvent)) {
      throw new StopRequested()
    }
  }

  private async randomDelay(lo = 3000, hi = 8000): Promise<void> {
    await this.delay(randInt(lo, hi))
  }

  private loadState(): void {
    const td = (this.cfg.runtime('tasks_date', {}) ?? {}) as Record<string, unknown>
    this.tasksDate = { ...td }
    this.streakDays = Number(this.cfg.runtime('streakDays', 0) ?? 0)
    const detail = (this.cfg.runtime('sign_detail', {}) ?? {}) as Record<string, unknown>
    if (detail.date === this.today()) {
      this.signAppPoint = Number(detail.app ?? -1)
      this.signPcPoint = Number(detail.pc ?? -1)
    }
  }

  private saveState(): void {
    this.cfg.setRuntime('tasks_date', this.tasksDate)
    this.cfg.setRuntime('streakDays', this.streakDays)
  }

  // ================= 通知去重 =================
  private notifyState(): { date: number; half: boolean; summary: boolean; errors: string[] } {
    const today = this.today()
    const st = (this.cfg.runtime('notify_state', {}) ?? {}) as {
      date?: number
      half?: boolean
      summary?: boolean
      errors?: string[]
    }
    if (st.date !== today) {
      return { date: today, half: false, summary: false, errors: [] }
    }
    return { date: today, half: st.half ?? false, summary: st.summary ?? false, errors: st.errors ?? [] }
  }

  private saveNotifyState(st: { date: number; half: boolean; summary: boolean; errors: string[] }): void {
    this.cfg.setRuntime('notify_state', st)
  }

  private markNotify(kind: 'half' | 'summary'): boolean {
    const st = this.notifyState()
    if (st[kind]) return false
    st[kind] = true
    this.saveNotifyState(st)
    return true
  }

  private notifyError(key: string, msg: string): void {
    const st = this.notifyState()
    if (st.errors.includes(key)) {
      this.logRaw('🔴', `[今日已推送过该异常，静默] ${msg}`)
      return
    }
    st.errors.push(key)
    this.saveNotifyState(st)
    void this.notifier.send('异常提醒', msg)
  }

  // ================= 搜索 =================
  private async searchPage(query: string): Promise<string> {
    const mkt = this.cfg.get<boolean>('app', 'lock', true) ? '&mkt=zh-CN' : ''
    const url = `https://${this.api.host}/search?q=${encodeURIComponent(query)}&form=QBLH${mkt}`
    const headers = {
      'user-agent': UA_PC,
      referer: `https://${this.api.host}/?form=QBLH`,
      ...this.cookieHeaders()
    }
    return this.api.xhrSafe('GET', url, headers)
  }

  private async reportSearch(query: string): Promise<boolean> {
    const ig = uuidHexUpper()
    const mkt = this.cfg.get<boolean>('app', 'lock', true) ? '&mkt=zh-CN' : ''
    const host = this.api.host
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'user-agent': UA_PC,
      referer: `https://${host}/?form=QBLH`,
      ...this.cookieHeaders()
    }
    try {
      await this.api.xhrSafe(
        'POST',
        `https://${host}/rewardsapp/ncheader?ver=88888888&IID=SERP.5047&IG=${ig}&ajaxreq=1`,
        headers,
        'wb=1;i=1;v=1',
        15
      )
      const act = await this.api.xhrSafe(
        'POST',
        `https://${host}/rewardsapp/reportActivity?IG=${ig}&IID=SERP.5047&q=${encodeURIComponent(query)}&form=QBLH${mkt}&ajaxreq=1`,
        headers,
        `url=${encodeURIComponent(`https://${host}/search?q=${encodeURIComponent(query)}&form=QBLH${mkt}`)}&V=web`,
        15
      )
      if (act.includes('IsAuthenticated')) {
        const after = act.split('IsAuthenticated')[1]?.slice(0, 80) ?? ''
        if (after.includes('false')) {
          // 先标记会话失效，不立即推送：若页面内兜底上报成功则视为误报
          this.pc401 = true
          // 会话被拒后进入冷却期：2 小时内不再执行搜索/自动恢复，避免反复触发风控
          this.cfg.setRuntime('search_blocked_until', Date.now() + SEARCH_COOLDOWN_MS)
          return false
        }
      }
      return true
    } catch {
      return false
    }
  }

  private cookieHeaders(): Record<string, string> {
    const ck = this.session.cookieString()
    return ck ? { cookie: ck } : {}
  }

  /** 搜索词：offline 随机池；否则轮流调用热搜接口。 */
  private async hotWord(): Promise<string> {
    const mode = this.cfg.get<string>('app', 'api_mode', 'offline')
    if (mode === 'offline') return choice(SEARCH_POOL)
    let word = ''
    for (const entry of shuffled(HOT_API_CONFIG)) {
      try {
        const src = choice(entry.sources)
        const resp = await this.api.xhrSafe('GET', entry.url + src)
        if (resp && isJsonText(resp)) {
          const data = tryJson<{ code?: number; data?: Array<{ title?: string }> }>(resp)
          if (data && data.code === 200 && Array.isArray(data.data) && data.data.length > 0) {
            const titles = data.data
              .map((x) => x.title)
              .filter((t): t is string => Boolean(t))
            if (titles.length > 0) {
              word = choice(titles).slice(0, randInt(20, 32))
              break
            }
          }
        }
      } catch {
        continue
      }
    }
    if (!word) {
      word = choice(FALLBACK_KEYWORDS) + ' ' + choice(SEARCH_POOL).slice(0, 8)
    }
    return word
  }

  // ================= 子任务 =================
  async doSign(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'sign', true)) return
    const today = this.today()
    if (this.tasksDate.sign === today && this.signAppPoint >= 0 && this.signPcPoint >= 0) {
      this.logRaw('✅', '签入已完成（PC/APP 均已确认）')
      return
    }
    const server = await this.api.getSignStatus()
    if (server) {
      if (server.app && this.signAppPoint < 0) this.signAppPoint = 0
      if (server.pc && this.signPcPoint < 0) this.signPcPoint = 0
      if (server.app && server.pc) {
        this.tasksDate.sign = today
        this.saveState()
        this.logRaw('✅', 'PC/APP 签到均由服务端确认，跳过重复签入')
        return
      }
      this.logRaw(
        'ℹ️',
        `服务端签到状态: PC ${server.pc ? '已签' : '未签'} / APP ${server.app ? '已签' : '未签'}`
      )
    }
    let total = 0
    let ok = false
    if (this.signAppPoint >= 0) {
      ok = true
    } else {
      const pt = await this.api.signApp()
      this.signAppPoint = pt
      if (pt >= 0) {
        ok = true
        this.logRaw('📱', pt > 0 ? `App 签入成功 +${pt} 积分` : 'App 签入已确认，无新增积分')
        total += Math.max(pt, 0)
      } else {
        this.logRaw('🟡', 'App 签入失败')
      }
    }
    await this.randomDelay(3000, 8000)
    if (this.signPcPoint >= 0) {
      ok = true
    } else {
      const pt = await this.api.signPc()
      this.signPcPoint = pt
      if (pt >= 0) {
        ok = true
        this.logRaw('💻', `PC 签入成功 +${pt} 积分`)
        total += Math.max(pt, 0)
      } else {
        this.logRaw('🟡', 'PC 签入失败（稍后由搜索行为复核）')
      }
    }
    if (ok) {
      this.tasksDate.sign = today
      this.cfg.setRuntime('sign_detail', { date: today, app: this.signAppPoint, pc: this.signPcPoint })
      this.saveState()
      this.logRaw('🔵', `签入任务完成！PC ${this.signPcPoint} / APP ${this.signAppPoint}`)
    }
  }

  /** 搜索后复核 PC 签到（搜索行为本身会触发服务端签到计数器）。 */
  async recheckPcSign(): Promise<void> {
    if (this.signPcPoint >= 0) return
    const server = await this.api.getSignStatus()
    if (server && server.pc) {
      this.signPcPoint = 0
      this.tasksDate.sign = this.today()
      this.cfg.setRuntime('sign_detail', { date: this.today(), app: this.signAppPoint, pc: 0 })
      this.saveState()
      this.logRaw('✅', 'PC 签到已由服务端计数器确认（搜索行为已完成签到）')
    }
  }

  async doRead(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'read', true)) return
    const today = this.today()
    if (this.tasksDate.read === today) {
      const rp = await this.api.getReadProgress()
      if (rp && rp.progress >= (rp.max || 0)) {
        this.logRaw('✅', `阅读任务已完成（已验证 ${rp.progress}/${rp.max}）`)
        return
      }
      if (rp) {
        this.logRaw('🟡', `阅读标记有误（${rp.progress}/${rp.max}），重置并继续`)
        this.tasksDate.read = 0
        this.saveState()
      } else {
        this.logRaw('🟡', '无法验证阅读进度，跳过')
        return
      }
    }
    const rp = await this.api.getReadProgress()
    if (!rp) {
      this.logRaw('🟡', '无法获取阅读进度，稍后重试')
      return
    }
    const cur = rp.progress
    const maxv = rp.max || 0
    this.logRaw('📖', `阅读进度: ${cur}/${maxv}`)
    if (cur >= maxv) {
      this.tasksDate.read = today
      this.saveState()
      this.logRaw('✅', '阅读任务已完成')
      return
    }
    const remaining = Math.min(maxv - cur, 10)
    this.logRaw('📖', `今日还可阅读 ${remaining} 篇（上限 10 篇/天）`)
    let okCount = 0
    let rMin = Number(this.cfg.get('app', 'read_min', 3) ?? 3)
    let rMax = Number(this.cfg.get('app', 'read_max', 8) ?? 8)
    if (rMax < rMin) {
      const t = rMin
      rMin = rMax
      rMax = t
    }
    for (let i = 0; i < remaining; i++) {
      if (this.stopEvent) return
      const r = await this.api.doRead(rp.offerId ?? null)
      if (r.points < 0) {
        this.logRaw('🟡', `阅读第 ${i + 1} 篇失败，中止`)
        break
      }
      okCount++
      this.logRaw('📖', `阅读文章 ${i + 1}/${remaining} +${r.points} 积分`)
      await this.randomDelay(rMin * 1000, rMax * 1000)
    }
    const verify = await this.api.getReadProgress()
    if (verify && verify.progress >= (verify.max || 0)) {
      this.tasksDate.read = today
      this.saveState()
      this.logRaw('🔵', `阅读任务完成！共 ${okCount} 篇`)
    }
  }

  async doPromos(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'promos', true)) return
    const today = this.today()
    if (this.tasksDate.promos === today) {
      this.logRaw('✅', '活动卡片已完成')
      return
    }
    let ok = 0
    let fail = 0
    // DAPI 任务优先
    const claimable = (await this.api.getDapiPromos()).filter(
      (p) =>
        !p.complete &&
        !(p.hidden && p.type !== 'checkin') &&
        ['urlreward', 'msnreadearn', 'checkin', 'streak'].includes(p.type)
    )
    this.logRaw('🧩', `DAPI 发现 ${claimable.length} 个可执行任务`)
    for (const p of claimable) {
      if (this.stopEvent) return
      if (p.type === 'msnreadearn') continue // 由 doRead 处理
      this.logRaw('  ', `[DAPI:${p.type}] ${p.title} +${p.points}p`)
      await this.randomDelay(3000, 8000)
      const r = await this.api.claimDapi(p.offerId)
      if (r && (r.points > 0 || r.isDuplicate)) {
        ok++
        this.logRaw('🟢', `任务完成: ${p.title} +${r.points}p`)
      } else {
        fail++
      }
    }
    // 卡片发现与领取
    const doneIds = new Set<string>(this.precheckData?.completedOfferIds ?? [])
    const cards = (await this.api.discoverCards()).filter((c) => !doneIds.has(c.offerId))
    if (cards.length === 0) {
      this.logRaw('✅', '未发现待处理活动卡片')
    } else {
      this.logRaw('🧩', `发现 ${cards.length} 个卡片`)
      for (const card of cards) {
        if (this.stopEvent) return
        if (card.kind === 'quiz' && !this.cfg.get<boolean>('tasks', 'quiz', true)) continue
        this.logRaw('  ', `[${KIND_TEXT[card.kind] ?? card.kind}] ${card.title} +${card.points}p（${card.offerId}）`)
        await this.randomDelay(3000, 8000)
        if (await this.api.claimCard(card)) ok++
        else fail++
      }
    }
    this.tasksDate.promos = today
    this.promoStats = { ok, fail }
    this.saveState()
    this.logRaw('🔵', `活动完成: ${ok} 成功 / ${fail} 失败`)
  }

  private async notifyHalfIfNeeded(pc: { progress: number; max: number }): Promise<void> {
    if (!pc || pc.max <= 0) return
    if (pc.progress < pc.max * 0.5 || pc.progress >= pc.max) return
    if (!this.markNotify('half')) return
    const stats = await this.api.getServerStats()
    await this.notifier.send('半程进度', this.buildReport(stats, 'half'))
  }

  async doSearch(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'search', true)) return
    // 每轮搜索重置「已自动恢复」标记
    this.searchAutoRefreshed = false
    // 冷却期检查：会话被拒后 2 小时内跳过搜索（账号被风控标记时反复尝试只会加剧问题）
    const blockedUntil = Number(this.cfg.runtime('search_blocked_until', 0) ?? 0)
    if (blockedUntil > Date.now()) {
      const t = new Date(blockedUntil)
      const hh = String(t.getHours()).padStart(2, '0')
      const mm = String(t.getMinutes()).padStart(2, '0')
      this.logRaw('🟡', `搜索会话处于冷却期（至 ${hh}:${mm}），本轮跳过搜索。可在「账号管理」点击「重新登录 Bing」手动恢复`)
      return
    }
    const info = await this.api.getRewardsInfo()
    if (!info) {
      this.logRaw('🔴', '无法获取积分信息')
      return
    }
    let cur = info.pc.progress
    const maxv = info.pc.max
    this.logRaw('🔍', `搜索配额: PC ${cur}/${maxv}`)
    if (cur >= maxv) {
      this.tasksDate.search = this.today()
      this.saveState()
      this.logRaw('✅', `搜索配额已满 PC: ${cur}/${maxv}`)
      return
    }
    if (this.tasksDate.search === this.today()) {
      this.logRaw('🟡', '搜索配额未满，继续执行搜索任务')
      this.tasksDate.search = 0
    }
    // 受限检测
    if (this.searchProgress >= 0) {
      if (cur === this.searchProgress) this.restrictedTimes++
      else this.restrictedTimes = 0
    }
    this.searchProgress = cur
    this.cfg.setRuntime('last_search_progress', cur)
    if (this.restrictedTimes >= RESTRICT_LIMIT) {
      this.notifyError(
        'searchRestricted',
        `连续 ${this.restrictedTimes} 轮搜索进度未增长（PC ${cur}/${maxv}），本轮暂停`
      )
      this.restrictedTimes = 0
      this.cfg.setRuntime('restricted_times', 0)
      this.tasksDate.search = this.today()
      this.saveState()
      return
    }
    const remain = Math.max(0, maxv - cur)
    const limit = Math.min(15, Math.max(8, remain))
    let sMin = Number(this.cfg.get('app', 'search_min', 15) ?? 15)
    let sMax = Number(this.cfg.get('app', 'search_max', 45) ?? 45)
    if (sMax < sMin) {
      const t = sMin
      sMin = sMax
      sMax = t
    }
    const used = new Set<string>()
    // 连续被拒计数：微软反作弊偶尔拒收自动搜索上报，先换词重试 1 次再结束，避免单次拒收就提前结束
    let rejectStreak = 0
    for (let i = 0; i < limit; i++) {
      if (this.stopEvent) return
      if (this.pc401) {
        // 会话失效时自动尝试恢复一次：打开 Edge 同步登录（用户在电脑前可即时确认登录）
        if (!this.searchAutoRefreshed) {
          this.searchAutoRefreshed = true
          this.logRaw('🟡', 'PC 会话失效，自动打开 Edge 同步登录（若未登录请在浏览器中完成登录）...')
          const progress = (msg: string): void => this.logRaw('🟢', `会话同步：${msg}`)
          const restored = await this.session.refreshCookies(progress, 90000)
          if (restored) {
            this.pc401 = false
            this.logRaw('🟢', '会话已恢复，继续搜索...')
            continue
          }
          this.logRaw('🟡', '会话同步未能确认登录，停止本轮搜索（可稍后在「账号管理」点击「重新登录 Bing」）')
          break
        }
        this.logRaw('🟡', 'PC 会话失效，停止本轮搜索')
        break
      }
      let query = ''
      for (let tries = 0; tries < 5; tries++) {
        const q = await this.hotWord()
        if (q && !used.has(q)) {
          query = q
          break
        }
      }
      if (!query) continue
      used.add(query)
      this.logRaw('🔍', `[PC] 搜索 ${i + 1}/${limit}: ${query}`)
      let accepted = false
      // 主路径：浏览器页面内搜索 + 上报（cookie 域与请求域天然匹配，与油猴脚本同机制，实测稳定）
      accepted = await this.session.searchViaPage(query)
      if (accepted) {
        this.pc401 = false
      } else {
        // 兜底：无头 HTTP 搜索 + 上报（页面内环境不可用时）
        this.logRaw('🟡', `页面内上报被拒（第 ${i + 1}/${limit} 次），切换到无头上报...`)
        const html = await this.searchPage(query)
        if (reHasResults(html)) {
          accepted = await this.reportSearch(query)
          if (accepted) this.pc401 = false
        } else {
          this.logRaw('🟡', '搜索页无结果内容，本次不计入进度')
        }
      }
      if (accepted) {
        cur++
        rejectStreak = 0
        await this.notifyHalfIfNeeded({ progress: cur, max: maxv })
      } else {
        if (this.pc401) {
          this.notifyError(
            'loginExpired',
            '网页会话未登录（IsAuthenticated:false），搜索不会计分。请在「账号管理」中点击「重新登录 Bing」同步会话'
          )
        }
        rejectStreak++
        this.logRaw('🟡', `搜索上报未被接受（第 ${i + 1}/${limit} 次，连续 ${rejectStreak} 次）`)
        if (rejectStreak >= 2) {
          this.logRaw('🟡', '连续 2 次上报未被接受，本轮提前结束（避免触发风控）')
          break
        }
        // 换词重试前稍作停顿，降低被服务端拒收的概率
        await this.delay(randInt(8000, 15000))
        continue
      }
      const wait = randInt(sMin * 1000, sMax * 1000)
      this.logRaw('⏳', `等待 ${Math.round(wait / 1000)} 秒（区间 ${sMin}~${sMax} 秒随机）`)
      await this.delay(wait)
    }
    const final = await this.api.getRewardsInfo()
    if (final) {
      if (final.pc.progress >= final.pc.max) {
        this.tasksDate.search = this.today()
        this.restrictedTimes = 0
        this.cfg.setRuntime('restricted_times', 0)
        this.saveState()
        this.logRaw('🔵', `🔍 搜索任务完成！PC: ${final.pc.progress}/${final.pc.max}`)
      } else {
        this.logRaw('🟡', `搜索已执行，配额未满 PC: ${final.pc.progress}/${final.pc.max}`)
      }
      await this.notifyHalfIfNeeded(final.pc)
    }
  }

  async doStreak(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'promos', true)) return
    this.logRaw('📅', '开始检测连签任务...')
    const html = await this.api.xhrSafe(
      'GET',
      'https://rewards.bing.com/earn',
      this.api.webHeaders('https://rewards.bing.com/earn')
    )
    if (!html) {
      this.logRaw('🟡', '无法获取 earn 页面')
      return
    }
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')
    const m = text.match(/每日连续打卡\s*(\d+)/)
    if (m) {
      this.streakDays = Number(m[1])
      this.logRaw('📅', `每日连续打卡：${this.streakDays} 天`)
      this.cfg.setRuntime('streakDays', this.streakDays)
    }
    // 视觉搜索打卡
    const vs = text.match(/视觉搜索连续打卡[\s\S]*?(\d+)\s*\/\s*(\d+)/)
    if (vs && Number(vs[1]) < Number(vs[2])) {
      this.logRaw('📅', '视觉搜索未完成，尝试后台打卡...')
      try {
        await this.api.xhrSafe(
          'GET',
          'https://www.bing.com/?features=vsstreak,vstooltip&form=ML2XES',
          { 'user-agent': UA_PC, referer: 'https://www.bing.com/' }
        )
        this.logRaw('✅', '视觉搜索打卡请求已发送（后台）')
      } catch {
        // 忽略
      }
    }
    this.logRaw('📅', '连签任务检测完成，未完成任务将由活动卡片模块处理')
  }

  async doDailySet(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'promos', true)) return
    const today = this.today()
    const processed: string[] = []
    for (const x of (this.cfg.runtime('daily_set_processed', []) ?? []) as Array<{ date?: number; offerId?: string }>) {
      if (x.date === today && x.offerId) processed.push(x.offerId)
    }
    const processedSet = new Set<string>(processed)
    if (this.precheckData) {
      for (const id of this.precheckData.completedOfferIds) processedSet.add(id)
    }
    this.logRaw('📅', `开始执行每日活动（已处理 ${processedSet.size} 个）...`)
    await this.randomDelay(2000, 5000)
    let ok = 0
    let fail = 0
    try {
      const cards = (await this.api.discoverCards()).filter(
        (c) =>
          (c.kind === 'daily' || c.offerId.includes('DailySet')) &&
          !processedSet.has(c.offerId)
      )
      this.logRaw('📅', `发现 ${cards.length} 个待处理每日活动`)
      for (const card of cards) {
        if (this.stopEvent) return
        this.logRaw('📅', `领取每日活动: ${card.title} +${card.points}p`)
        await this.randomDelay(3000, 6000)
        if (await this.api.claimCard(card)) {
          ok++
          processedSet.add(card.offerId)
        } else {
          fail++
        }
      }
    } catch (e) {
      this.logRaw('🔴', `每日活动执行异常: ${(e as Error).message}`)
    }
    this.cfg.setRuntime('daily_set_processed', [...processedSet].map((offerId) => ({ date: today, offerId })))
    this.dailySetStats = { ok, fail }
    this.logRaw(
      '🔵',
      ok || fail ? `每日活动完成: ${ok} 成功 / ${fail} 失败` : '✅ 无待处理的每日活动'
    )
  }

  async doClaimPoints(): Promise<void> {
    if (!this.cfg.get<boolean>('tasks', 'promos', true)) return
    try {
      const stats = await this.api.getServerStats()
      const amount = stats.claimable
      if (amount <= 0) {
        this.logRaw('✅', '无可领取积分')
        return
      }
      this.logRaw('🎁', `发现 ${amount} 积分待领取，尝试领取...`)
      const [acked, gained] = await this.api.claimAllPoints()
      if (gained > 0) {
        this.logRaw('🎁', `待领取积分已领取，+${gained} 积分`)
      } else if (acked) {
        this.logRaw('🟡', '领取请求已被服务端受理，但余额未变化，请稍后在 dashboard 确认')
      } else {
        this.notifyError('claimPoints', `有 ${amount} 积分待领取但未能自动领取，请手动前往 dashboard 领取`)
      }
    } catch (e) {
      this.logRaw('🟡', `检测/领取积分失败: ${(e as Error).message}`)
    }
  }

  // ================= 日报 =================
  buildReport(stats: ServerStats, scope: 'half' | 'final'): string {
    const fmtGroup = (item: { done: number; total: number; known: boolean }): string => {
      if (!item.known) return '—'
      const ok = item.total > 0 && item.done >= item.total
      return `${ok ? '✅' : '⏳'} ${item.done}/${item.total}`
    }
    const mark = (v: boolean): string => (v ? '✅' : '⏳')
    const progressText = (item: { progress: number; max: number; known: boolean }): string => {
      if (!item.known) return '—'
      return `${mark(item.progress >= item.max)} ${item.progress}/${item.max}`
    }
    const signText = (server: { done: boolean; known: boolean }, localPoint: number): string => {
      if (server.done) return localPoint > 0 ? `✅ +${localPoint}` : '✅'
      if (localPoint >= 0) return localPoint > 0 ? `✅ +${localPoint}` : '✅'
      return server.known ? '❌' : '—'
    }
    const day = this.today()
    const dateStr = `${String(Math.floor(day / 100) % 100).padStart(2, '0')}/${String(day % 100).padStart(2, '0')}`
    const execOk = this.promoStats.ok + this.dailySetStats.ok
    const execFail = this.promoStats.fail + this.dailySetStats.fail
    const lines = [
      `${scope === 'half' ? '📊 半程' : '📊 日报'} ${dateStr}`,
      `💰 ${stats.balance ?? '—'} · 今日 ${stats.earnedToday ?? '—'}`,
      `✍️ 签到 PC${signText(stats.signPC, this.signPcPoint)} APP${signText(stats.signApp, this.signAppPoint)}`,
      `📖 阅读 ${progressText(stats.read)} · 🔍 搜索 ${progressText(stats.search)}`,
      `🎯 日常 ${fmtGroup(stats.dailySet)} · 任务卡 ${fmtGroup(stats.punchcard)}`,
      `🎴 活动 ${fmtGroup(stats.evergreen)} · 打卡 ${stats.checkin.known ? `${stats.checkin.streak}天` : '—'}`,
      `⚡ 成功 ${execOk} · 失败 ${execFail} · 待领 ${stats.claimable > 0 ? String(stats.claimable) : '0'}`
    ]
    return lines.join('\n')
  }

  // ================= 主流程 =================
  async precheck(): Promise<void> {
    try {
      const stats = await this.api.getServerStats()
      this.precheckData = stats
      if (!stats) return
      const fmt = (item: { done?: number; total?: number; progress?: number; max?: number; known: boolean }): string => {
        if (!item || !item.known) return '—'
        if ('total' in item) return `${item.done}/${item.total}`
        return `${item.progress}/${item.max}`
      }
      const parts = [
        `签到 PC${stats.signPC.done ? '✓' : '·'} APP${stats.signApp.done ? '✓' : '·'}`,
        `阅读 ${fmt(stats.read)}`,
        `搜索 ${fmt(stats.search)}`,
        `日常 ${fmt(stats.dailySet)}`,
        `任务卡 ${fmt(stats.punchcard)}`,
        `活动 ${fmt(stats.evergreen)}`,
        `待领取 ${stats.claimable > 0 ? '+' + String(stats.claimable) : '0'}`
      ]
      this.logRaw('🧭', '启动预检: ' + parts.join(' · '))
    } catch {
      // 忽略
    }
  }

  async checkRegion(): Promise<boolean> {
    if (!this.cfg.get<boolean>('app', 'lock', true)) return true
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const html = await this.api.xhrSafe('GET', `https://${this.api.host}/`)
        const compact = (html ?? '').replace(/\s+/g, '')
        const m = compact.match(/Region:"(.*?)"(.*?)RevIpCC:"(.*?)"/)
        if (m) {
          const region = m[3].toUpperCase()
          if (region !== 'CN') {
            this.logRaw('🔴', `IP 非大陆(${region})，已停止全部任务`)
            return false
          }
          this.logRaw('🟢', `地区检测通过: ${region}`)
          this.api.region = region
          this.api.host = 'cn.bing.com'
          return true
        }
      } catch {
        // 忽略
      }
      this.logRaw('🟡', `地区检测异常，第 ${attempt + 1} 次重试...`)
      await this.randomDelay(3000, 8000)
    }
    this.logRaw('🔴', '地区检测失败（格式不匹配）')
    return false
  }

  async runAll(): Promise<void> {
    if (this.running) {
      this.logRaw('🟡', '任务正在运行中，请勿重复触发')
      return
    }
    this.running = true
    this.stopEvent = false
    const started = Date.now()
    try {
      this.logRaw('🚀', '启动全能自动化任务...')
      // 网络就绪探测
      if (!(await this.networkReady())) {
        this.logRaw('🔴', '网络持续未就绪，本轮中止')
        return
      }
      this.loadState()
      const startBalance = await this.api.getBalance()
      this.logRaw('📊', `初始积分: ${startBalance ?? '—'}`)
      // 记录今日初始余额，供积分总览「今日获得」兜底计算（跨天重置）
      if (this.cfg.runtime<number>('day_start_date', 0) !== this.today()) {
        if (startBalance !== null) {
          this.cfg.setRuntime('day_start_balance', startBalance)
          this.cfg.setRuntime('day_start_date', this.today())
        }
      }
      if (!(await this.checkRegion())) return
      const account = this.cfg.currentAccount()
      if (!account) {
        this.logRaw('🔴', '尚未添加账号，请先点击「添加账号」完成授权')
        return
      }
      if (!(await this.auth.renew(account))) {
        this.notifyError('token', 'Token 获取失败，已跳过签入/阅读任务')
      }
      if (this.auth.getAccessToken(account.id)) {
        await this.precheck()
        await this.doSign()
        await this.randomDelay()
        if (!this.pc401) {
          await this.doRead()
          await this.randomDelay()
        }
      }
      await this.doPromos()
      await this.randomDelay()
      await this.doSearch()
      await this.recheckPcSign()
      await this.doStreak()
      await this.randomDelay()
      await this.doDailySet()
      await this.doClaimPoints()
      // 二次扫描
      this.logRaw('🔄', '二次扫描：检查是否有新解锁的卡片...')
      await this.randomDelay(3000, 8000)
      const newCards = await this.api.discoverCards()
      if (newCards.length > 0) {
        this.logRaw('🧩', `二次扫描发现 ${newCards.length} 个新卡片`)
        let ok = 0
        let fail = 0
        for (const card of newCards) {
          if (this.stopEvent) break
          if (card.kind === 'quiz') {
            if (!this.cfg.get<boolean>('tasks', 'quiz', true)) continue
          } else if (!this.cfg.get<boolean>('tasks', 'promos', true)) {
            continue
          }
          this.logRaw('  ', `[${KIND_TEXT[card.kind] ?? card.kind}] ${card.title} +${card.points}p（${card.offerId}）`)
          await this.randomDelay(3000, 8000)
          if (await this.api.claimCard(card)) ok++
          else fail++
        }
        this.logRaw('🔵', `二次扫描完成: ${ok} 成功 / ${fail} 失败`)
      } else {
        this.logRaw('✅', '二次扫描：无新卡片')
      }
      const elapsed = (Date.now() - started) / 1000
      const stats = await this.api.getServerStats()
      const allDone =
        this.tasksDate.sign === this.today() &&
        stats.read.known &&
        stats.read.progress >= stats.read.max &&
        stats.search.known &&
        stats.search.progress >= stats.search.max &&
        (!stats.dailySet.known || stats.dailySet.done >= stats.dailySet.total) &&
        (!stats.punchcard.known || stats.punchcard.done >= stats.punchcard.total)
      const report = this.buildReport(stats, 'final')
      const hour = new Date().getHours()
      if (allDone || hour >= 22) {
        if (this.markNotify('summary')) {
          await this.notifier.send('每日日报', report)
        } else {
          this.logRaw('📊', '今日日报已推送过，本轮仅记录')
        }
      } else {
        this.logRaw(
          '📊',
          `今日任务尚未全部完成，暂不推送日报（阅读 ${stats.read.progress}/${stats.read.max} · 搜索 ${stats.search.progress}/${stats.search.max}）`
        )
      }
      // 本轮积分汇总（以服务端余额变化为准）
      const endBalance = await this.api.getBalance()
      if (startBalance !== null && endBalance !== null) {
        const gained = endBalance - startBalance
        this.logRaw('💰', `本轮积分变化: ${startBalance} → ${endBalance}（净增 ${gained >= 0 ? '+' : ''}${gained}）`)
      } else if (endBalance !== null) {
        this.logRaw('💰', `当前总积分: ${endBalance}`)
      }
      this.logRaw('⏱️', `本轮用时 ${elapsed.toFixed(1)} 秒`)
    } catch (e) {
      if (e instanceof StopRequested) {
        this.logRaw('🟡', '任务已被用户停止')
      } else {
        this.logRaw('🔴', `任务异常: ${(e as Error).message}`)
      }
    } finally {
      this.running = false
      // 释放搜索用的惰性浏览器实例（页面内上报），下次任务按需重建
      await this.session.closePageContext().catch(() => undefined)
    }
  }

  private async networkReady(maxWait = 90): Promise<boolean> {
    const deadline = Date.now() + maxWait * 1000
    let attempt = 0
    while (Date.now() < deadline) {
      if (this.stopEvent) return false
      attempt++
      try {
        const html = await this.api.xhrSafe('GET', 'https://cn.bing.com/', {}, undefined, 25)
        if (html && html.length > 200) {
          if (attempt > 1) this.logRaw('🟢', `网络已就绪（第 ${attempt} 次探测）`)
          return true
        }
      } catch {
        // 忽略
      }
      this.logRaw('🟡', `网络未就绪（第 ${attempt} 次探测）`)
      const wait = Math.min(15, 5 * attempt)
      if (await waitMs(wait * 1000, () => this.stopEvent)) return false
    }
    return false
  }

  stop(): void {
    this.stopEvent = true
  }
}
