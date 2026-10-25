<script setup lang="ts">
import { ref, watch } from 'vue'
import type { PointsInfo } from '@shared/types'

const props = defineProps<{
  points: PointsInfo | null
  threshold: number
  running: boolean
}>()

const emit = defineEmits<{
  refresh: []
  redeem: []
  thresholdSaved: [value: number]
}>()

const thresholdInput = ref(props.threshold)
watch(
  () => props.threshold,
  (v) => {
    thresholdInput.value = v
  }
)

function clampNum(v: number): number {
  if (!Number.isFinite(v)) return 0
  return Math.max(0, Math.min(1000000, Math.floor(v)))
}

function saveThreshold(): void {
  emit('thresholdSaved', clampNum(Number(thresholdInput.value)))
}

function fmt(v: number | null | undefined): string {
  return v === null || v === undefined ? '—' : String(v)
}
</script>

<template>
  <div class="card">
    <div class="card-title">💰 积分总览</div>
    <div class="balance-row">
      <div>
        <div class="balance-label">可用余额</div>
        <div class="balance">{{ fmt(points?.balance) }}</div>
      </div>
      <div class="buttons">
        <button class="btn btn-primary" @click="emit('refresh')">🔄 刷新</button>
        <button class="btn" @click="emit('redeem')">🎁 积分兑换</button>
      </div>
    </div>
    <div class="stats">
      <div class="stat">
        <div class="stat-label">今日获得</div>
        <div class="stat-value">{{ fmt(points?.totalPoints) }}</div>
      </div>
      <div class="stat">
        <div class="stat-label">PC 搜索</div>
        <div class="stat-value">
          {{ points ? `${points.pc.progress}/${points.pc.max}` : '—' }}
        </div>
      </div>
      <div class="stat">
        <div class="stat-label">新闻阅读</div>
        <div class="stat-value">
          {{ points && points.read.known ? `${points.read.progress}/${points.read.max}` : '—' }}
        </div>
      </div>
      <div class="stat">
        <div class="stat-label">阅读积分</div>
        <div class="stat-value">{{ points && points.read.known && points.read.points !== undefined ? points.read.points : '—' }}</div>
      </div>
    </div>
    <div class="threshold-row">
      <span class="hint">兑换目标积分</span>
      <input
        class="input"
        style="width: 120px"
        type="number"
        v-model.number="thresholdInput"
        @blur="saveThreshold"
        @keyup.enter="saveThreshold"
      />
      <span class="hint">达到后每天提醒一次</span>
    </div>
    <div v-if="running" class="auto-refresh-hint">⏳ 任务运行中，积分总览每 60 秒自动刷新</div>
  </div>
</template>

<style scoped>
.balance-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.balance-label {
  font-size: 12px;
  color: var(--text-secondary);
}
.balance {
  font-size: 34px;
  font-weight: 800;
  color: var(--accent);
}
.buttons {
  display: flex;
  gap: 6px;
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 6px;
  margin-bottom: 8px;
}
.stat {
  background: var(--input-bg);
  border-radius: 8px;
  padding: 6px;
  text-align: center;
}
.stat-label {
  font-size: 11px;
  color: var(--text-secondary);
}
.stat-value {
  font-size: 15px;
  font-weight: 700;
}
.threshold-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.auto-refresh-hint {
  margin-top: 6px;
  font-size: 11px;
  color: var(--accent);
}
</style>
