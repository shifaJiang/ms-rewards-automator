<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { AccountInfo, AppConfig, AppInfo, PointsInfo, TaskRunStatus } from '@shared/types'
import PointsCard from './components/PointsCard.vue'
import AccountCard from './components/AccountCard.vue'
import TaskSettingsCard from './components/TaskSettingsCard.vue'
import RuntimeCard from './components/RuntimeCard.vue'
import NoticeCard from './components/NoticeCard.vue'
import LogPanel from './components/LogPanel.vue'

const THEME_OPTIONS = ['浅色', '深色', '跟随系统']
const THEME_VALUES: Record<string, string> = { 浅色: 'light', 深色: 'dark', 跟随系统: 'system' }
const THEME_DISPLAY: Record<string, string> = { light: '浅色', dark: '深色', system: '跟随系统' }
const ACCENT_OPTIONS = ['蓝色', '绿色', '暗蓝']
const ACCENT_VALUES: Record<string, string> = { 蓝色: 'blue', 绿色: 'green', 暗蓝: 'dark-blue' }
const ACCENT_COLORS: Record<string, string> = { blue: '#2A9DF4', green: '#2CC985', 'dark-blue': '#1F6AA5' }

const appInfo = ref<AppInfo | null>(null)
const cfg = ref<AppConfig | null>(null)
const accounts = ref<AccountInfo[]>([])
const currentAccount = computed(() =>
  cfg.value ? (accounts.value ?? []).find((a) => a.id === cfg.value?.current_account) : undefined
)
const points = ref<PointsInfo | null>(null)
const taskRunning = ref(false)
const userStopped = ref(false)
const statusText = ref('就绪')
const themeValue = ref('跟随系统')
const accentValue = ref('蓝色')
/** 「单账号模式」：任务设置中「运行全部账号」关闭时，底部按钮禁用 */
const runAllEnabled = computed(() => Boolean(cfg.value?.tasks?.run_all ?? true))

// ---------- 模态框（Electron 渲染进程不支持原生 prompt/confirm） ----------
interface ModalState {
  type: 'prompt' | 'confirm' | 'info'
  title: string
  message: string
  value: string
  onOk: (value: string) => void
}
const modal = reactive<{ visible: boolean; state: ModalState | null }>({ visible: false, state: null })

function openPrompt(title: string, message: string, onOk: (value: string) => void): void {
  modal.visible = true
  modal.state = { type: 'prompt', title, message, value: '', onOk }
}
function openConfirm(title: string, message: string, onOk: (value: string) => void): void {
  modal.visible = true
  modal.state = { type: 'confirm', title, message, value: '', onOk }
}
function openInfo(title: string, message: string): void {
  modal.visible = true
  modal.state = { type: 'info', title, message, value: '', onOk: () => undefined }
}
function closeModal(): void {
  modal.visible = false
  modal.state = null
}
function modalOk(): void {
  if (!modal.state) return
  const st = modal.state
  closeModal()
  st.onOk(st.value)
}

// ---------- 事件订阅 ----------
const unsubscribers: Array<() => void> = []

function subscribeAll(): void {
  unsubscribers.push(
    window.msApi.onLog((line) => logs.value.push(line)),
    window.msApi.onAuthProgress((msg) => logs.value.push(`${timeHMS()} 🟢 ${msg}`)),
    window.msApi.onAuthDone((r) => {
      if (!r.ok) openInfo('授权失败', r.message)
      else {
        openInfo('授权成功', r.message)
        void refreshAll()
      }
    }),
    window.msApi.onTaskStatus((s: TaskRunStatus) => {
      const wasRunning = taskRunning.value
      taskRunning.value = s.running
      if (s.running) {
        statusText.value = '运行中...'
        startPointsPolling()
      } else {
        stopPointsPolling()
        if (wasRunning) {
          // 原版语义：运行结束 / 已停止，并自动刷新积分总览
          statusText.value = userStopped.value ? '已停止' : '运行结束'
          void refreshPoints()
          if (Boolean(cfg.value?.app.notify_bro ?? true)) {
            openInfo('运行结束', userStopped.value ? '任务已停止。' : '本次任务已执行完毕，详见日志面板。')
          }
        }
      }
    }),
    window.msApi.onAccountsChanged((info) => {
      // 「运行全部账号」每切换一个账号时广播：立即更新当前账号与积分显示，不再等待任务结束
      void refreshConfig()
      void refreshAccounts().then(() => {
        statusText.value = `正在运行账号：${info.name}`
      })
      void refreshPoints()
    }),
    window.msApi.onPointsThreshold((hit) => openInfo('🎉 积分达标', `${hit.message}\n\n点击「积分兑换」按钮前往兑换页面`))
  )
}

const logs = ref<string[]>([])
function timeHMS(): string {
  const d = new Date()
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':')
}

// ---------- 初始化 ----------
async function refreshConfig(): Promise<void> {
  cfg.value = await window.msApi.getConfig()
  const appCfg = cfg.value.app
  themeValue.value = THEME_DISPLAY[String(appCfg.theme ?? 'system')] ?? '跟随系统'
  accentValue.value = ACCENT_DISPLAY(String(appCfg.accent ?? 'blue'))
  applyTheme(String(appCfg.theme ?? 'system'), String(appCfg.accent ?? 'blue'))
}

function ACCENT_DISPLAY(v: string): string {
  for (const [k, val] of Object.entries(ACCENT_VALUES)) {
    if (val === v) return k
  }
  return '蓝色'
}

function applyTheme(theme: string, accent: string): void {
  const mode = ['light', 'dark', 'system'].includes(theme) ? theme : 'system'
  document.documentElement.setAttribute('data-theme', mode)
  document.documentElement.style.setProperty('--accent', ACCENT_COLORS[accent] ?? ACCENT_COLORS['blue'])
  document.documentElement.style.setProperty('--accent-hover', ACCENT_COLORS[accent] ?? ACCENT_COLORS['blue'])
}

async function refreshAccounts(): Promise<void> {
  accounts.value = await window.msApi.listAccounts()
  const cur = cfg.value?.current_account ?? ''
  const acc = (accounts.value ?? []).find((a) => a.id === cur)
  statusText.value = acc
    ? `当前账号：${acc.name}（${acc.refresh_token ? '已授权' : '未授权'}）`
    : '未添加账号，请先添加'
}

async function refreshPoints(): Promise<void> {
  if (pointsRefreshing) return
  pointsRefreshing = true
  try {
    points.value = await window.msApi.refreshPoints()
  } finally {
    pointsRefreshing = false
  }
}

// ---------- 运行中节流刷新积分总览（每 60 秒，任务运行期间启用） ----------
const POINTS_POLL_MS = 60000
let pointsTimer: ReturnType<typeof setInterval> | null = null
let pointsRefreshing = false

function startPointsPolling(): void {
  stopPointsPolling()
  pointsTimer = setInterval(() => {
    void refreshPoints()
  }, POINTS_POLL_MS)
}

function stopPointsPolling(): void {
  if (pointsTimer !== null) {
    clearInterval(pointsTimer)
    pointsTimer = null
  }
}

async function refreshAll(): Promise<void> {
  await refreshConfig()
  await refreshAccounts()
  await refreshPoints()
}

onMounted(async () => {
  subscribeAll()
  appInfo.value = await window.msApi.getAppInfo()
  logs.value.push(`ℹ️ ${appInfo.value.name} v${appInfo.value.version} 已启动`)
  await refreshAll()
  // 启动后自动刷新一次积分（对应原版 after(800, refresh_points)）
  setTimeout(() => void refreshPoints(), 800)
})

onBeforeUnmount(() => {
  stopPointsPolling()
  for (const off of unsubscribers) off()
})

// ---------- 事件处理 ----------
function onThemeChange(value: string): void {
  const mode = THEME_VALUES[value] ?? 'system'
  void window.msApi.setConfig('app', 'theme', mode)
  void refreshConfig()
  logs.value.push(`${timeHMS()} 🎨 主题已切换为：${value}`)
}

function onAccentChange(value: string): void {
  const accent = ACCENT_VALUES[value] ?? 'blue'
  void window.msApi.setConfig('app', 'accent', accent)
  const mode = cfg.value?.app.theme ?? 'system'
  applyTheme(String(mode), accent)
  logs.value.push(`${timeHMS()} 🎨 强调色已设为：${value}`)
}

async function onAddAccount(): Promise<void> {
  openPrompt(
    '添加微软账号',
    '请输入该账号的【微软邮箱】，用于校验登录身份（必填，例如 newaccount@outlook.com）:\n弹窗打开后请点击「使用其他账户」，用该邮箱登录（不要直接选默认账户）。',
    async (name) => {
      const r = await window.msApi.addAccount(name)
      if (!r.ok) openInfo('添加失败', r.message)
      else logs.value.push(`${timeHMS()} 🟢 ${r.message}`)
      await refreshAccounts()
    }
  )
}

function onDeleteAccount(): void {
  const acc = currentAccount.value
  if (!acc) {
    openInfo('提示', '当前没有账号')
    return
  }
  openConfirm('确认删除', `确定删除账号「${acc.name}」吗？\n将同时移除其登录令牌与本地会话数据。`, async () => {
    await window.msApi.removeAccount(acc.id)
    await refreshAll()
  })
}

function onAccountChange(id: string): void {
  if (!id) return
  // 立即回显新账号（本地读取，快），积分总览并行后台刷新，避免串行等待网络
  void window.msApi.setCurrentAccount(id).then(() => {
    void refreshConfig()
    void refreshAccounts()
    void refreshPoints()
  })
}

async function onStartTasks(): Promise<void> {
  userStopped.value = false
  const r = await window.msApi.startTasks()
  if (!r.ok) openInfo('提示', r.message)
}

async function onStartAllTasks(): Promise<void> {
  userStopped.value = false
  const r = await window.msApi.startAllTasks()
  if (!r.ok) openInfo('提示', r.message)
}

async function onStopTasks(): Promise<void> {
  userStopped.value = true
  await window.msApi.stopTasks()
}

async function onTestNotify(): Promise<void> {
  const ok = await window.msApi.testNotify()
  if (ok.length > 0) {
    logs.value.push(`${timeHMS()} ✅ 测试通知已发送成功：${ok.join('、')}`)
    openInfo('测试通知', `发送成功：${ok.join('、')}`)
  } else {
    logs.value.push(`${timeHMS()} 🟡 没有已配置的通知渠道，或发送失败`)
    openInfo('测试通知', '未配置任何通知渠道，或发送失败')
  }
}

function onOpenRedeem(): void {
  void window.msApi.openRedeem()
}

async function onReloginSession(): Promise<void> {
  const r = await window.msApi.refreshSession()
  if (!r.ok) openInfo('会话刷新', r.message)
  else {
    logs.value.push(`${timeHMS()} 🟢 ${r.message}`)
    openInfo('会话刷新', r.message)
  }
  await refreshPoints()
}

function onTaskToggled(key: string, value: boolean): void {
  void window.msApi.setConfig('tasks', key, value)
}

function onAppToggled(key: string, value: boolean): void {
  void window.msApi.setConfig('app', key, value)
}

function onIntervalsSaved(intervals: { searchMin: number; searchMax: number; readMin: number; readMax: number }): void {
  const cfgApi = window.msApi
  void cfgApi.setConfig('app', 'search_min', intervals.searchMin)
  void cfgApi.setConfig('app', 'search_max', intervals.searchMax)
  void cfgApi.setConfig('app', 'read_min', intervals.readMin)
  void cfgApi.setConfig('app', 'read_max', intervals.readMax)
  void cfgApi.setConfig('app', 'span', Math.floor((intervals.searchMin + intervals.searchMax) / 2))
  logs.value.push(
    `${timeHMS()} ⏱️ 随机间隔已保存：搜索 ${intervals.searchMin}~${intervals.searchMax}s，阅读 ${intervals.readMin}~${intervals.readMax}s`
  )
}

function onThresholdSaved(value: number): void {
  void window.msApi.setConfig('app', 'points_threshold', value)
  logs.value.push(`${timeHMS()} 🎯 兑换目标积分已保存：${value}`)
}

function onNoticeSaved(key: string, value: string): void {
  void window.msApi.setConfig('notice', key, value)
}
</script>

<template>
  <div class="app-shell">
    <!-- 顶部标题栏 -->
    <header class="header">
      <div>
        <div class="app-title">{{ appInfo?.name ?? '微软积分助手' }}</div>
        <div class="app-subtitle">v{{ appInfo?.version ?? '--' }} · 一键完成微软积分任务</div>
      </div>
      <div class="header-controls">
        <span class="hint">主题</span>
        <div class="seg">
          <button
            v-for="opt in THEME_OPTIONS"
            :key="opt"
            class="seg-btn"
            :class="{ active: themeValue === opt }"
            @click="onThemeChange(opt)"
          >
            {{ opt }}
          </button>
        </div>
        <select class="input" :value="accentValue" @change="onAccentChange(($event.target as HTMLSelectElement).value)">
          <option v-for="opt in ACCENT_OPTIONS" :key="opt" :value="opt">{{ opt }}</option>
        </select>
      </div>
    </header>

    <!-- 主体：左侧设置 / 右侧日志 -->
    <div class="body">
      <aside class="settings">
        <PointsCard
          :points="points"
          :threshold="Number(cfg?.app.points_threshold ?? 19305)"
          :running="taskRunning"
          @refresh="refreshPoints"
          @redeem="onOpenRedeem"
          @threshold-saved="onThresholdSaved"
        />
        <AccountCard
          :accounts="accounts"
          :current-id="cfg?.current_account ?? ''"
          :current="currentAccount"
          @add="onAddAccount"
          @remove="onDeleteAccount"
          @change="onAccountChange"
          @relogin="onReloginSession"
        />
        <TaskSettingsCard
          :tasks="cfg?.tasks ?? { sign: true, read: true, promos: true, quiz: true, search: true, run_all: true }"
          @toggle="onTaskToggled"
        />
        <RuntimeCard
          :app-cfg="cfg?.app ?? {}"
          @toggle="onAppToggled"
          @intervals-saved="onIntervalsSaved"
        />
        <NoticeCard
          :notice="cfg?.notice ?? { wework: '', dingding: '', feishu: '', pushme: '', bark: '' }"
          :notify-bro="Boolean(cfg?.app.notify_bro ?? true)"
          @toggle="onAppToggled"
          @saved="onNoticeSaved"
        />
      </aside>
      <LogPanel :lines="logs" />
    </div>

    <!-- 底部操作栏 -->
    <footer class="footer">
      <button class="btn btn-primary run-btn" :disabled="taskRunning" @click="onStartTasks">🚀 一键运行</button>
      <button
        class="btn btn-primary run-btn"
        :disabled="taskRunning || !runAllEnabled"
        :title="runAllEnabled ? '' : '单账号模式已开启（任务设置 → 运行全部账号 关闭），请用「一键运行」'"
        @click="onStartAllTasks"
      >👥 运行全部账号</button>
      <button class="btn btn-danger" :disabled="!taskRunning" @click="onStopTasks">⏹ 停止</button>
      <button class="btn" @click="onTestNotify">🧪 测试通知</button>
      <span class="status">{{ statusText }}</span>
    </footer>

    <!-- 模态框 -->
    <div v-if="modal.visible && modal.state" class="modal-mask" @click.self="closeModal">
      <div class="modal">
        <div class="modal-title">{{ modal.state.title }}</div>
        <div class="modal-message">{{ modal.state.message }}</div>
        <input
          v-if="modal.state.type === 'prompt'"
          v-model="modal.state.value"
          class="input"
          placeholder="备注名（可留空）"
          @keyup.enter="modalOk"
        />
        <div class="modal-actions">
          <button v-if="modal.state.type !== 'info'" class="btn" @click="closeModal">取消</button>
          <button class="btn btn-primary" @click="modalOk">确定</button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 20px 6px;
}
.app-title {
  font-size: 22px;
  font-weight: 700;
}
.app-subtitle {
  font-size: 12px;
  color: var(--text-secondary);
}
.header-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.seg {
  display: inline-flex;
  border: 1px solid var(--input-border);
  border-radius: var(--btn-radius);
  overflow: hidden;
}
.seg-btn {
  border: none;
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  padding: 5px 12px;
  cursor: pointer;
}
.seg-btn.active {
  background: var(--accent);
  color: #fff;
}

.body {
  flex: 1;
  display: flex;
  gap: 14px;
  padding: 4px 16px 8px;
  min-height: 0;
}
.settings {
  /* 导航栏（左侧设置区）：vw 自适应并加宽，窗口拉伸时按视口比例缩放 */
  width: clamp(380px, 38vw, 560px);
  overflow-y: auto;
  padding-right: 2px;
  flex-shrink: 0;
}

.footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 20px 14px;
}
.run-btn {
  width: 140px;
  height: 38px;
}
.footer .btn {
  height: 38px;
}
.status {
  margin-left: auto;
  color: var(--text-secondary);
  font-size: 12px;
}

.modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.modal {
  width: 380px;
  max-width: 90vw;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--card-radius);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.modal-title {
  font-size: 15px;
  font-weight: 700;
}
.modal-message {
  white-space: pre-line;
  color: var(--text);
  font-size: 13px;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
