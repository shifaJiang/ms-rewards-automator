<script setup lang="ts">
import { reactive, watch } from 'vue'

const props = defineProps<{
  appCfg: Record<string, unknown>
}>()

const emit = defineEmits<{
  toggle: [key: string, value: boolean]
  intervalsSaved: [intervals: { searchMin: number; searchMax: number; readMin: number; readMax: number }]
}>()

const form = reactive({
  lock: true,
  keep: true,
  searchMin: 15,
  searchMax: 45,
  readMin: 3,
  readMax: 8
})

watch(
  () => props.appCfg,
  (v) => {
    form.lock = Boolean(v.lock ?? true)
    form.keep = Boolean(v.keep ?? true)
    form.searchMin = num(v.search_min, 15, 5, 120)
    form.searchMax = num(v.search_max, 45, 5, 300)
    form.readMin = num(v.read_min, 3, 1, 60)
    form.readMax = num(v.read_max, 8, 1, 120)
  },
  { immediate: true }
)

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.max(lo, Math.min(hi, Math.floor(n)))
}

function onLock(v: boolean): void {
  form.lock = v
  emit('toggle', 'lock', v)
}
function onKeep(v: boolean): void {
  form.keep = v
  emit('toggle', 'keep', v)
}

function clampAndSave(): void {
  form.searchMin = num(form.searchMin, 15, 5, 120)
  form.searchMax = num(form.searchMax, 45, 5, 300)
  if (form.searchMax < form.searchMin) form.searchMax = form.searchMin
  form.readMin = num(form.readMin, 3, 1, 60)
  form.readMax = num(form.readMax, 8, 1, 120)
  if (form.readMax < form.readMin) form.readMax = form.readMin
  emit('intervalsSaved', {
    searchMin: form.searchMin,
    searchMax: form.searchMax,
    readMin: form.readMin,
    readMax: form.readMax
  })
}
</script>

<template>
  <div class="card">
    <div class="card-title">🔧 运行参数</div>
    <div class="line">
      <label class="switch">
        <input type="checkbox" :checked="form.lock" @change="onLock(($event.target as HTMLInputElement).checked)" />
        <span class="slider"></span>
      </label>
      <span>锁定国区</span>
      <span class="hint">非大陆 IP 自动停止，避免违规</span>
    </div>
    <div class="line">
      <label class="switch">
        <input type="checkbox" :checked="form.keep" @change="onKeep(($event.target as HTMLInputElement).checked)" />
        <span class="slider"></span>
      </label>
      <span>持续检测</span>
      <span class="hint">全部完成后继续监测新任务</span>
    </div>
    <div class="line">
      <span class="label">搜索间隔（秒）</span>
      <input class="input num" type="number" v-model.number="form.searchMin" @blur="clampAndSave" />
      <span class="hint">~</span>
      <input class="input num" type="number" v-model.number="form.searchMax" @blur="clampAndSave" />
      <span class="hint">随机</span>
    </div>
    <div class="line">
      <span class="label">阅读间隔（秒）</span>
      <input class="input num" type="number" v-model.number="form.readMin" @blur="clampAndSave" />
      <span class="hint">~</span>
      <input class="input num" type="number" v-model.number="form.readMax" @blur="clampAndSave" />
      <span class="hint">随机</span>
    </div>
  </div>
</template>

<style scoped>
.line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}
.label {
  width: 96px;
  font-size: 13px;
}
.num {
  width: 68px;
}
.switch {
  position: relative;
  width: 38px;
  height: 21px;
  flex-shrink: 0;
}
.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}
.slider {
  position: absolute;
  inset: 0;
  background: var(--input-border);
  border-radius: 21px;
  transition: background 0.2s;
  cursor: pointer;
}
.slider::before {
  content: '';
  position: absolute;
  width: 17px;
  height: 17px;
  left: 2px;
  top: 2px;
  background: #fff;
  border-radius: 50%;
  transition: transform 0.2s;
}
.switch input:checked + .slider {
  background: var(--accent);
}
.switch input:checked + .slider::before {
  transform: translateX(17px);
}
</style>
