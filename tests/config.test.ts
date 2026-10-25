/** 配置模块单元测试：默认值 / 读写 / 多账号 / 与旧版 JSON 兼容。 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Config } from '@shared/config'

function tempConfig(): Config {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-cfg-'))
  return new Config(path.join(dir, 'data', 'config.json'))
}

describe('Config', () => {
  it('默认值与原版一致', () => {
    const c = tempConfig()
    expect(c.get('app', 'keep', null)).toBe(true)
    expect(c.get('app', 'lock', null)).toBe(true)
    expect(c.get('app', 'span', null)).toBe(30)
    expect(c.get('app', 'api_mode', null)).toBe('offline')
    expect(c.get('app', 'notify_bro', null)).toBe(true)
    expect(c.get('tasks', 'sign', null)).toBe(true)
    expect(c.get('tasks', 'read', null)).toBe(true)
    expect(c.get('tasks', 'promos', null)).toBe(true)
    expect(c.get('tasks', 'quiz', null)).toBe(true)
    expect(c.get('tasks', 'search', null)).toBe(true)
    for (const k of ['wework', 'dingding', 'feishu', 'pushme', 'bark']) {
      expect(c.get('notice', k, 'x')).toBe('')
    }
    expect(c.listAccounts()).toEqual([])
  })

  it('写入后落盘并可重读（含未知键保留）', () => {
    const c = tempConfig()
    c.set('app', 'theme', 'dark')
    c.set('notice', 'bark', 'ABC123')
    const d = new Config(c.path)
    expect(d.get('app', 'theme', '')).toBe('dark')
    expect(d.get('notice', 'bark', '')).toBe('ABC123')
  })

  it('兼容旧版格式：缺少新字段时自动补默认', () => {    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-cfg-'))
    const p = path.join(dir, 'data', 'config.json')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    // 模拟原版早期 config.json（无 theme/accent 等新字段）
    fs.writeFileSync(
      p,
      JSON.stringify({
        app: { keep: false, lock: false, span: 20, api_mode: 'hot.baiwumm.com', notify_bro: false },
        tasks: { sign: false, read: false, promos: false, quiz: false, search: false },
        notice: { wework: 'K1', dingding: '', feishu: '', pushme: '', bark: '' },
        accounts: [],
        current_account: '',
        runtime: {}
      }),
      'utf-8'
    )
    const c = new Config(p)
    expect(c.get('app', 'keep', null)).toBe(false)
    expect(c.get('app', 'theme', 'system')).toBe('system') // 默认补齐
    expect(c.get('app', 'points_threshold', 0)).toBe(19305)
    expect(c.get('notice', 'wework', '')).toBe('K1')
  })

  it('回归：含 accounts 数组的配置重载后仍是数组（防白屏缺陷）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-cfg-'))
    const p = path.join(dir, 'data', 'config.json')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    // 真实用户配置形态：accounts 为元素数组（原版 dict 迁移后的数组格式）
    fs.writeFileSync(
      p,
      JSON.stringify({
        app: { keep: true, lock: true, span: 30, api_mode: 'offline', notify_bro: true },
        tasks: { sign: true, read: true, promos: true, quiz: true, search: true },
        notice: { wework: '', dingding: '', feishu: '', pushme: '', bark: '' },
        accounts: [{ id: 'acc_38096a126df7', name: 'a3025363852@outlook.com', refresh_token: 'TK', token_time: 0, created: 0 }],
        current_account: 'acc_38096a126df7',
        runtime: {}
      }),
      'utf-8'
    )
    const c = new Config(p)
    const list = c.listAccounts()
    expect(Array.isArray(list)).toBe(true)
    expect(list).toHaveLength(1)
    expect(list[0]?.id).toBe('acc_38096a126df7')
    expect(c.currentAccount()?.name).toBe('a3025363852@outlook.com')
    // 空数组同样保持数组形态
    const p2 = path.join(dir, 'data2', 'config.json')
    fs.mkdirSync(path.dirname(p2), { recursive: true })
    fs.writeFileSync(p2, JSON.stringify({ accounts: [] }), 'utf-8')
    const c2 = new Config(p2)
    expect(Array.isArray(c2.listAccounts())).toBe(true)
  })

  it('账号增删改与切换', () => {
    const c = tempConfig()
    const a1 = c.addAccount('账号A')
    expect(a1.id).toMatch(/^acc_[0-9a-f]{12}$/)
    expect(c.currentAccount()?.id).toBe(a1.id)
    const a2 = c.addAccount('账号B')
    expect(c.listAccounts()).toHaveLength(2)
    c.setCurrentAccount(a2.id)
    expect(c.currentAccount()?.name).toBe('账号B')
    c.updateAccount(a2.id, { refresh_token: 'TOKEN' })
    expect(c.getAccount(a2.id)?.refresh_token).toBe('TOKEN')
    c.removeAccount(a1.id)
    expect(c.listAccounts().map((a) => a.id)).toEqual([a2.id])
  })

  it('runtime 状态持久化', () => {
    const c = tempConfig()
    c.setRuntime('tasks_date', { sign: 20261025 })
    const d = new Config(c.path)
    expect((d.runtime('tasks_date', {}) as { sign?: number }).sign).toBe(20261025)
  })

  it('损坏的 JSON 不崩溃，回退默认值', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-cfg-'))
    const p = path.join(dir, 'data', 'config.json')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, '{broken json', 'utf-8')
    const c = new Config(p)
    expect(c.get('app', 'keep', null)).toBe(true)
  })
})
