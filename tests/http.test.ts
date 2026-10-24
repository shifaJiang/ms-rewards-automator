/** HTTP Cookie 罐与请求封装测试。 */

import { describe, expect, it } from 'vitest'
import { CookieJar, formEncode, HttpSession } from '@shared/http'

describe('CookieJar', () => {
  it('解析 Set-Cookie 并按域名/路径匹配', () => {
    const jar = new CookieJar()
    jar.setFromResponse('https://login.live.com/login', [
      'MUID=ABC; domain=.live.com; path=/; expires=Wed, 01 Jan 2030 00:00:00 GMT',
      'session=xyz; path=/; HttpOnly'
    ])
    // 子域可访问父域 Cookie
    expect(jar.getCookieHeader('https://www.live.com/')).toContain('MUID=ABC')
    // 其他域不可见
    expect(jar.getCookieHeader('https://example.com/')).toBe('')
    // 路径限制
    expect(jar.getCookieHeader('https://www.live.com/other/path')).toContain('MUID=ABC')
  })

  it('会话 Cookie 不设置过期时间时长期有效', () => {
    const jar = new CookieJar()
    jar.setFromResponse('https://cn.bing.com/', ['MUID=xyz; path=/'])
    expect(jar.getCookieHeader('https://cn.bing.com/')).toBe('MUID=xyz')
  })

  it('过期 Cookie 被清理', () => {
    const jar = new CookieJar()
    jar.setFromResponse('https://cn.bing.com/', [
      'old=1; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    ])
    expect(jar.getCookieHeader('https://cn.bing.com/')).toBe('')
  })

  it('同域同路径重名 Cookie 覆盖', () => {
    const jar = new CookieJar()
    jar.setFromResponse('https://cn.bing.com/', ['MUID=one; path=/'])
    jar.setFromResponse('https://cn.bing.com/', ['MUID=two; path=/'])
    expect(jar.getCookieHeader('https://cn.bing.com/')).toBe('MUID=two')
  })
})

describe('formEncode', () => {
  it('等价于 requests 表单编码', () => {
    expect(formEncode({ a: 1, b: 'x y' })).toBe('a=1&b=x+y')
  })
})

describe('HttpSession', () => {
  it('请求失败（超时/网络）抛出 HttpError', async () => {
    const s = new HttpSession()
    await expect(s.get('https://127.0.0.1:9/', { timeout: 1 })).rejects.toThrow(/请求失败/)
  })
})
