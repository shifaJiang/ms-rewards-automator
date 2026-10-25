import { describe, expect, it } from 'vitest'
import { extractLoggedEmail } from '../src/shared/auth'

const ck = (name: string, domain: string, value: string) => ({ name, domain, value })

describe('extractLoggedEmail', () => {
  it('URL 编码的 MSPPre：先解码再分段，取邮箱首段', () => {
    const cookies = [ck('MSPPre', 'login.live.com', 'shifa.jiang18%40hotmail.com%7C24abfedeb4755f7e%7C%7C')]
    expect(extractLoggedEmail(cookies)).toBe('shifa.jiang18@hotmail.com')
  })

  it('未编码的 MSPPre：邮箱|hex|| 直接分段', () => {
    const cookies = [ck('MSPPre', 'login.live.com', 'a3025363852@outlook.com|24abfedeb4755f7e||')]
    expect(extractLoggedEmail(cookies)).toBe('a3025363852@outlook.com')
  })

  it('无 MSPPre 或值不含 @ 时返回空串', () => {
    expect(extractLoggedEmail([])).toBe('')
    expect(extractLoggedEmail([ck('Other', 'live.com', 'x')])).toBe('')
    expect(extractLoggedEmail([ck('MSPPre', 'live.com', '|hex||')])).toBe('')
  })

  it('解码失败（非法编码）时回退原值分段', () => {
    const cookies = [ck('MSPPre', 'login.live.com', 'user%ZZ@outlook.com|hex||')]
    expect(extractLoggedEmail(cookies)).toBe('user%ZZ@outlook.com')
  })

  it('忽略非 live.com 域的同名 Cookie', () => {
    const cookies = [ck('MSPPre', 'example.com', 'fake@x.com|hex||'), ck('MSPPre', 'login.live.com', 'real%40ok.com%7Chex%7C%7C')]
    expect(extractLoggedEmail(cookies)).toBe('real@ok.com')
  })
})
