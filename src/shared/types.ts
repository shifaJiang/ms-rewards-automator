/** 跨进程共享类型定义（主进程业务模块 / 渲染进程 UI 共用） */

/** 账号记录（config.json accounts 数组元素，格式与原版 Python 完全一致） */
export interface AccountInfo {
  id: string
  name: string
  refresh_token: string
  token_time: number
  created: number
}

/** 应用配置整体结构（config.json，兼容原版） */
export interface AppConfig {
  app: {
    keep: boolean
    lock: boolean
    span: number
    api_mode: string
    notify_bro: boolean
    theme?: string
    accent?: string
    search_min?: number
    search_max?: number
    read_min?: number
    read_max?: number
    points_threshold?: number
    [k: string]: unknown
  }
  tasks: {
    sign: boolean
    read: boolean
    promos: boolean
    quiz: boolean
    search: boolean
    run_all?: boolean
  }
  notice: {
    wework: string
    dingding: string
    feishu: string
    pushme: string
    bark: string
  }
  accounts: AccountInfo[]
  current_account: string
  runtime: Record<string, unknown>
}

/** 积分总览（UI 展示） */
export interface PointsInfo {
  balance: number | null
  totalPoints: number | null
  pc: { progress: number; max: number }
  read: { progress: number; max: number; known: boolean; points?: number; pointsMax?: number; offerId?: string }
}

/** 服务端汇总（推送/日报唯一数据源） */
export interface ServerStats {
  balance: number | null
  earnedToday: number | null
  totalPoints: number | null
  read: { progress: number; max: number; known: boolean; points?: number; pointsMax?: number; offerId?: string }
  search: { progress: number; max: number; known: boolean }
  checkin: { streak: number; done: boolean; known: boolean }
  signApp: { done: boolean; known: boolean }
  signPC: { done: boolean; known: boolean }
  dailySet: { done: number; total: number; known: boolean }
  punchcard: { done: number; total: number; known: boolean }
  evergreen: { done: number; total: number; known: boolean }
  claimable: number
  promoTotal: number
  completedOfferIds: string[]
}

/** 活动卡片 */
export interface RewardCard {
  title: string
  points: number
  offerId: string
  hash: string
  kind: string
  destination: string
  url: string
  source: string
}

/** 运行状态（渲染进程轮询/订阅） */
export interface TaskRunStatus {
  running: boolean
}

/** 「运行全部账号」切换当前账号时广播给渲染层的事件载荷 */
export interface AccountChangedInfo {
  id: string
  name: string
}

/** 应用基础信息 */
export interface AppInfo {
  name: string
  version: string
  platform: string
  dataDir: string
}

/** 通知渠道 key */
export type NoticeKey = 'wework' | 'dingding' | 'feishu' | 'pushme' | 'bark'

/** Preload 暴露给渲染进程的 API 面 */
export interface MsApi {
  getAppInfo(): Promise<AppInfo>
  getConfig(): Promise<AppConfig>
  setConfig(section: string, key: string, value: unknown): Promise<boolean>
  listAccounts(): Promise<AccountInfo[]>
  addAccount(name: string): Promise<{ ok: boolean; message: string }>
  removeAccount(id: string): Promise<{ ok: boolean; message: string }>
  setCurrentAccount(id: string): Promise<boolean>
  refreshPoints(): Promise<PointsInfo>
  refreshSession(): Promise<{ ok: boolean; message: string }>
  startTasks(): Promise<{ ok: boolean; message: string }>
  startAllTasks(): Promise<{ ok: boolean; message: string }>
  stopTasks(): Promise<boolean>
  getTaskStatus(): Promise<TaskRunStatus>
  testNotify(): Promise<string[]>
  openRedeem(): Promise<void>
  onLog(cb: (line: string) => void): () => void
  onAuthProgress(cb: (message: string) => void): () => void
  onAuthDone(cb: (result: { ok: boolean; message: string }) => void): () => void
  onTaskStatus(cb: (status: TaskRunStatus) => void): () => void
  onAccountsChanged(cb: (info: AccountChangedInfo) => void): () => void
  onPointsThreshold(cb: (hit: { balance: number; threshold: number; message: string }) => void): () => void
}
