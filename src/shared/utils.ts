/** 通用工具（移植自 Python 标准库在业务中的用法） */

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'

/** 启动浏览器前清理 profile：删除锁文件 + 杀掉占用该 profile 的残留 Edge 进程。
 *  解决：自动化异常退出后残留 msedge 进程/锁文件，导致下次 launchPersistentContext
 *  启动即退出（Target page, context or browser has been closed / 白屏）。 */
export function prepareBrowserProfile(profileDir: string): void {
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
  // 杀掉命令行引用该 profile 的残留 msedge 进程（异步执行，不阻塞浏览器启动）
  const marker = path.basename(profileDir)
  if (!marker) return
  try {
    execFile(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${marker}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
      ],
      { windowsHide: true, timeout: 10000 },
      () => undefined
    )
  } catch {
    // 忽略杀进程失败
  }
}

/** 等价于 urllib.parse.quote（requests.utils.quote）。 */
export function quote(s: string): string {
  return encodeURIComponent(s)
}

/** 等价于 urllib.parse.unquote（requests.utils.unquote）。 */
export function unquote(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 等价于 random.randint(lo, hi)（闭区间）。 */
export function randInt(lo: number, hi: number): number {
  if (hi < lo) {
    const t = lo
    lo = hi
    hi = t
  }
  return Math.floor(Math.random() * (hi - lo + 1)) + lo
}

/** 等价于 random.choice。 */
export function choice<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]
}

/** 等价于 random.sample(list, len(list)) 的乱序遍历。 */
export function shuffled<T>(items: readonly T[]): T[] {
  const arr = [...items]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const t = arr[i]
    arr[i] = arr[j]
    arr[j] = t
  }
  return arr
}

/** uuid4().hex.upper()（32 位大写十六进制）。 */
export function uuidHexUpper(): string {
  return randomUUID().replace(/-/g, '').toUpperCase()
}

/** uuid4().hex + uuid4().hex[:24]（小写 56 位）。 */
export function uuidHexLowerPair(): string {
  const a = randomUUID().replace(/-/g, '').toLowerCase()
  const b = randomUUID().replace(/-/g, '').toLowerCase().slice(0, 24)
  return a + b
}

function randomUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // 兜底（测试环境）：不依赖全局 crypto
  let d = Date.now()
  const chars = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
  return chars.replace(/[xy]/g, (c) => {
    const r = (d + Math.random() * 16) % 16 | 0
    d = Math.floor(d / 16)
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

/** 等价于 time.strftime('%Y%m%d')（本地时区）。 */
export function todayNum(): number {
  const d = new Date()
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return Number(`${y}${m}${day}`)
}

/** 等价于 time.strftime('%H:%M:%S')。 */
export function nowHMS(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((v) => String(v).padStart(2, '0'))
    .join(':')
}

/** 等价于 time.strftime('%Y-%m-%d %H:%M:%S')。 */
export function nowFull(): string {
  const d = new Date()
  const p = (v: number): string => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 等价于 Python -int(time.timezone / 60)（分钟，东区为正）。 */
export function timezoneOffsetMin(): number {
  return -new Date().getTimezoneOffset()
}

/** 等价于 time.time()（秒级 Unix 时间戳）。 */
export function nowUnix(): number {
  return Math.floor(Date.now() / 1000)
}

/** 解析 JSON 字符串；失败返回 null。 */
export function tryJson<T = unknown>(s: string): T | null {
  try {
    return JSON.parse(s) as T
  } catch {
    return null
  }
}

/** 判断字符串是否为 JSON 对象/数组。 */
export function isJsonText(s: string): boolean {
  const j = tryJson(s)
  return j !== null && (typeof j === 'object')
}

/** 睡眠（可被停止信号提前唤醒）。resolve(true) 表示被停止。 */
export function waitMs(ms: number, isStopped: () => boolean): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(isStopped())
  return new Promise((resolve) => {
    const deadline = Date.now() + ms
    const timer = setInterval(() => {
      if (isStopped() || Date.now() >= deadline) {
        clearInterval(timer)
        resolve(isStopped())
      }
    }, 50)
  })
}

/** 简单睡眠（无停止信号）。 */
export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
