/** 工具函数与正则移植测试（含原版油猴正则行为的对齐验证）。 */

import { describe, expect, it } from 'vitest'
import {
  isJsonText,
  quote,
  randInt,
  shuffled,
  timezoneOffsetMin,
  todayNum,
  tryJson,
  unquote,
  uuidHexUpper,
  waitMs
} from '@shared/utils'
import { AuthManager } from '@shared/auth'
import { reHasResults, RESTRICT_LIMIT, TaskManager } from '@shared/tasks'

describe('utils', () => {
  it('quote/unquote 对齐 urllib', () => {
    expect(quote('a b/中')).toBe('a%20b%2F%E4%B8%AD')
    expect(unquote('a%20b%2F%E4%B8%AD')).toBe('a b/中')
    // 非标准编码不崩溃
    expect(unquote('%zz')).toBe('%zz')
  })

  it('randInt 闭区间', () => {
    for (let i = 0; i < 100; i++) {
      const v = randInt(3, 5)
      expect(v).toBeGreaterThanOrEqual(3)
      expect(v).toBeLessThanOrEqual(5)
    }
  })

  it('shuffled 保持元素集合', () => {
    const src = [1, 2, 3, 4, 5]
    const out = shuffled(src)
    expect(out.slice().sort((a, b) => a - b)).toEqual(src)
  })

  it('todayNum/nowHMS 格式', () => {
    expect(String(todayNum())).toMatch(/^\d{8}$/)
    expect(timezoneOffsetMin()).toBe(-new Date().getTimezoneOffset())
  })

  it('uuidHexUpper 为 32 位大写 hex', () => {
    expect(uuidHexUpper()).toMatch(/^[0-9A-F]{32}$/)
  })

  it('isJsonText/tryJson', () => {
    expect(isJsonText('{"a":1}')).toBe(true)
    expect(isJsonText('[1,2]')).toBe(true)
    expect(isJsonText('hello')).toBe(false)
    expect(tryJson<{ a: number }>('{"a":1}')?.a).toBe(1)
    expect(tryJson('nope')).toBe(null)
  })

  it('waitMs 超时返回 false', async () => {
    let stopped = false
    const r = await waitMs(60, () => stopped)
    expect(r).toBe(false)
  })
  it('waitMs 停止信号立即返回 true', async () => {
    let stopped = true
    const r = await waitMs(5000, () => stopped)
    expect(r).toBe(true)
  })
})

describe('auth 授权码提取（油猴脚本同款）', () => {
  it('URL 中的 code 参数', () => {
    const url = 'https://login.live.com/oauth20_desktop.srf?lc=2052&code=M.Abcd1234efgh-ijkl-2026&error=0'
    expect(AuthManager.extractAuthCode(url)).toBe('M.Abcd1234efgh-ijkl-2026')
  })
  it('裸授权码', () => {
    expect(AuthManager.extractAuthCode('M.Abcdef1234-efgh-ijkl-mnop-2026')).toBe(
      'M.Abcdef1234-efgh-ijkl-mnop-2026'
    )
  })
  it('无码返回 null', () => {
    expect(AuthManager.extractAuthCode('https://rewards.bing.com/')).toBeNull()
  })
})

describe('任务层辅助', () => {
  it('reHasResults 判定', () => {
    expect(reHasResults('<div id="b_results">x</div>')).toBe(true)
    expect(reHasResults('<html><body>blocked</body></html>')).toBe(false)
    expect(reHasResults('')).toBe(false)
  })

  it('受限阈值常量与类型', () => {
    expect(RESTRICT_LIMIT).toBe(8)
    expect(typeof TaskManager).toBe('function')
  })
})
