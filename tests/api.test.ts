/** API 模块纯函数测试：Server Action 识别、日报构建等（不依赖网络）。 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Config } from '@shared/config'
import { Logger } from '@shared/logger'
import { AuthManager } from '@shared/auth'
import { BrowserSession } from '@shared/session'
import { RewardsAPI } from '@shared/api'
import { Notifier } from '@shared/notifier'
import { TaskManager } from '@shared/tasks'
import type { AccountInfo, ServerStats } from '@shared/types'

function makeTasks(): TaskManager {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-api-'))
  const cfg = new Config(path.join(dir, 'data', 'config.json'))
  const log = new Logger('')
  const auth = new AuthManager(cfg, log)
  const account: AccountInfo = {
    id: 'acc_test00000001',
    name: '测试账号',
    refresh_token: '',
    token_time: 0,
    created: 0
  }
  const session = new BrowserSession(cfg, log, account)
  const api = new RewardsAPI(cfg, log, auth, session, account)
  const notifier = new Notifier(cfg, log)
  return new TaskManager(cfg, log, auth, api, session, notifier)
}

describe('RewardsAPI resolveServerActions', () => {
  it('从 Next.js flight 数据中识别 reportActivity / reportClaimAllPoints', () => {
    const { api } = makeApi()
    const filler = 'x'.repeat(400)
    const html = `
      self.__next_f.push([1,"a"])
      createServerReference("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "callServer")${filler}
      createServerReference("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "findSourceMapURL")${filler}
      createServerReference("cccccccccccccccccccccccccccccccccccccccccccccccc",
        "reportActivity")${filler}
      createServerReference("dddddddddddddddddddddddddddddddddddddddddddddddd",
        "reportClaimAllPoints")
    `
    const r = api.resolveServerActions(html, true)
    expect(r.reportActivity).toContain('cccc')
    expect(r.reportClaimAllPoints).toContain('dddd')
    expect(r.all.length).toBeGreaterThanOrEqual(4)
  })

  it('无匹配时返回空（不崩溃）', () => {
    const { api } = makeApi()
    const r = api.resolveServerActions('<html><body>hello</body></html>', true)
    expect(r.reportActivity).toBe('')
    expect(r.all).toEqual([])
  })
})

describe('日报构建（buildReport）', () => {
  it('输出含核心指标行', () => {
    const tasks = makeTasks()
    const stats: ServerStats = {
      balance: 19305,
      earnedToday: 100,
      totalPoints: 19305,
      read: { progress: 15, max: 15, known: true },
      search: { progress: 30, max: 30, known: true },
      checkin: { streak: 3, done: true, known: true },
      signApp: { done: true, known: true },
      signPC: { done: true, known: true },
      dailySet: { done: 2, total: 2, known: true },
      punchcard: { done: 1, total: 3, known: true },
      evergreen: { done: 0, total: 0, known: true },
      claimable: 0,
      promoTotal: 4,
      completedOfferIds: []
    }
    tasks.signAppPoint = 5
    tasks.signPcPoint = 5
    const report = tasks.buildReport(stats, 'final')
    expect(report).toContain('💰 19305')
    expect(report).toContain('📖 阅读')
    expect(report).toContain('🔍 搜索')
    expect(report).toContain('✅ 15/15')
    expect(report).toContain('30/30')
    expect(report).toContain('3天')
  })
})

describe('模块可加载性', () => {
  it('核心类型可构造（不含网络调用）', () => {
    expect(typeof RewardsAPI).toBe('function')
    expect(typeof BrowserSession).toBe('function')
    expect(typeof AuthManager).toBe('function')
  })
})

function makeApi(): { api: RewardsAPI } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-api-'))
  const cfg = new Config(path.join(dir, 'data', 'config.json'))
  const log = new Logger('')
  const auth = new AuthManager(cfg, log)
  const account: AccountInfo = {
    id: 'acc_test00000001',
    name: '测试账号',
    refresh_token: '',
    token_time: 0,
    created: 0
  }
  const session = new BrowserSession(cfg, log, account)
  return { api: new RewardsAPI(cfg, log, auth, session, account) }
}
