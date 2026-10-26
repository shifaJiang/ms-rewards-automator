/** 配置管理：应用配置 + 多账号（移植自 rewards/config.py，数据格式完全兼容） */

import fs from 'node:fs'
import path from 'node:path'
import { nowUnix } from './utils'
import type { AccountInfo, AppConfig } from './types'

/** 配置默认值（与原版 config.py DEFAULTS + 首次保存补齐的默认一致） */
function defaults(): AppConfig {
  return {
    app: {
      keep: true, // 全部完成后是否持续检测
      lock: true, // 锁定国区（非大陆 IP 自动停止）
      span: 30, // 搜索间隔（秒）
      api_mode: 'offline', // 搜索词接口：offline / hot 接口名
      notify_bro: true, // 桌面通知
      theme: 'system',
      accent: 'blue',
      search_min: 15,
      search_max: 45,
      read_min: 3,
      read_max: 8,
      points_threshold: 19305
    },
    tasks: {
      sign: true, // 每日签入
      read: true, // 新闻阅读
      promos: true, // 活动卡片（含打卡）
      quiz: true, // Quiz 自动答题
      search: true, // PC 搜索
      run_all: true // 运行全部账号（关闭后仅运行当前账号）
    },
    notice: {
      wework: '', // 企业微信群机器人 key
      dingding: '', // 钉钉机器人 token
      feishu: '', // 飞书机器人 key
      pushme: '', // PushMe key
      bark: '' // Bark key
    },
    accounts: [],
    current_account: '',
    runtime: {}
  }
}

/** 基于 JSON 的配置存储，顺序执行以保证一致性（主进程单线程）。 */
export class Config {
  readonly path: string
  private data: AppConfig

  constructor(configPath: string) {
    this.path = configPath
    this.data = defaults()
    this.load()
  }

  // ---------- 基础读写 ----------
  load(): void {
    if (!fs.existsSync(this.path)) return
    try {
      const raw = fs.readFileSync(this.path, 'utf-8')
      const loaded = JSON.parse(raw) as Partial<AppConfig>
      if (loaded && typeof loaded === 'object') {
        const base = defaults()
        // 逐层合并默认值，保证新增字段有默认
        for (const section of Object.keys(base) as (keyof AppConfig)[]) {
          const def = base[section] as Record<string, unknown>
          const cur = loaded[section]
          if (cur === undefined || cur === null) {
            // 保持默认值结构（account/runtime 用深拷贝语义重建）
            loaded[section] =
              section === 'app' || section === 'tasks' || section === 'notice'
                ? ({ ...def } as never)
                : (JSON.parse(JSON.stringify(def)) as never)
          } else if (typeof def === 'object' && typeof cur === 'object') {
            // 数组段（accounts 等）不做展开合并：`{ ...def, ...cur }` 会把数组变成
            // 以数字为键的普通对象，导致 listAccounts() 返回非数组，渲染端
            // accounts.value.find(...) 抛 TypeError → Vue 挂载失败 → 白屏。
            if (Array.isArray(def) || Array.isArray(cur)) {
              loaded[section] = cur as never
            } else {
              loaded[section] = { ...def, ...cur } as never
            }
          }
        }
        this.data = loaded as AppConfig
      }
    } catch {
      // 读取失败时保留默认值（与原版一致）
    }
  }

  save(): void {
    try {
      fs.mkdirSync(path.dirname(this.path), { recursive: true })
      const tmp = this.path + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8')
      fs.renameSync(tmp, this.path)
    } catch {
      // 保存失败静默（与原版一致）
    }
  }

  // ---------- 通用访问 ----------
  get<T = unknown>(section: string, key: string, defaultVal: T | null = null): T {
    const sec = this.data[section as keyof AppConfig]
    if (sec && typeof sec === 'object') {
      const v = (sec as Record<string, unknown>)[key]
      if (v !== undefined) return v as T
    }
    return defaultVal as T
  }

  set(section: string, key: string, value: unknown): void {
    const sec = this.data[section as keyof AppConfig]
    if (sec && typeof sec === 'object') {
      ;(sec as Record<string, unknown>)[key] = value
    } else {
      ;(this.data as unknown as Record<string, unknown>)[section] = { [key]: value }
    }
    this.save()
  }

  section<T = Record<string, unknown>>(name: string): T {
    const sec = this.data[name as keyof AppConfig]
    if (sec === undefined) {
      ;(this.data as unknown as Record<string, unknown>)[name] = {}
      return {} as T
    }
    return sec as T
  }

  // ---------- 账号管理 ----------
  listAccounts(): AccountInfo[] {
    return this.data.accounts
  }

  getAccount(accountId: string): AccountInfo | undefined {
    return this.data.accounts.find((a) => a.id === accountId)
  }

  addAccount(name: string, refreshToken = '', tokenTime = 0): AccountInfo {
    const acc: AccountInfo = {
      id: 'acc_' + randomHex(12),
      name: name || '未命名账号',
      refresh_token: refreshToken,
      token_time: tokenTime,
      created: nowUnix()
    }
    this.data.accounts.push(acc)
    if (!this.data.current_account) {
      this.data.current_account = acc.id
    }
    this.save()
    return acc
  }

  updateAccount(accountId: string, fields: Partial<AccountInfo>): void {
    const acc = this.data.accounts.find((a) => a.id === accountId)
    if (acc) {
      Object.assign(acc, fields)
      this.save()
    }
  }

  removeAccount(accountId: string): void {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== accountId)
    if (this.data.current_account === accountId) {
      this.data.current_account = this.data.accounts[0]?.id ?? ''
    }
    this.save()
  }

  setCurrentAccount(accountId: string): void {
    this.data.current_account = accountId
    this.save()
  }

  currentAccount(): AccountInfo | undefined {
    const cid = this.data.current_account
    return cid ? this.getAccount(cid) : undefined
  }

  // ---------- 账号私有目录 ----------
  accountProfileDir(accountId: string): string {
    const base = path.join(path.dirname(this.path), 'profiles')
    return path.join(base, accountId)
  }

  // ---------- 运行时状态 ----------
  runtime<T = unknown>(key: string, defaultVal: T | null = null): T {
    const r = this.data.runtime
    const v = r ? r[key] : undefined
    return (v !== undefined ? v : defaultVal) as T
  }

  setRuntime(key: string, value: unknown): void {
    this.data.runtime[key] = value
    this.save()
  }

  /** 暴露完整配置给渲染进程（含敏感字段，仅在本机 UI 使用） */
  toJSON(): AppConfig {
    return this.data
  }
}

function randomHex(len: number): string {
  const buf = Buffer.alloc(Math.ceil(len / 2))
  for (let i = 0; i < buf.length; i++) {
    buf[i] = Math.floor(Math.random() * 256)
  }
  return buf.toString('hex').slice(0, len)
}
