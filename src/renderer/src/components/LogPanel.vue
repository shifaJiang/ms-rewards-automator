<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

const props = defineProps<{
  lines: string[]
}>()

const MAX_LINES = 2000
const box = ref<HTMLElement | null>(null)
const showClear = ref(false)

watch(
  () => props.lines.length,
  async () => {
    if (props.lines.length > MAX_LINES) {
      props.lines.splice(0, props.lines.length - MAX_LINES)
    }
    showClear.value = props.lines.length > 0
    await nextTick()
    if (box.value) box.value.scrollTop = box.value.scrollHeight
  }
)

function clearLogs(): void {
  props.lines.length = 0
  showClear.value = false
}
</script>

<template>
  <div class="log-panel">
    <div class="log-header">
      <span>📋 运行日志</span>
      <button class="btn btn-sm" v-if="showClear" @click="clearLogs">清空</button>
    </div>
    <div ref="box" class="log-box">
      <div v-for="(line, i) in lines" :key="i" class="log-line">{{ line }}</div>
      <div v-if="lines.length === 0" class="log-empty">暂无日志，点击「🚀 一键运行」开始任务</div>
    </div>
  </div>
</template>

<style scoped>
.log-panel {
  flex: 1;
  min-width: 0;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--card-radius);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.log-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 15px;
  font-weight: 700;
  margin-bottom: 8px;
}
.btn-sm {
  padding: 3px 10px;
  font-size: 12px;
}
.log-box {
  flex: 1;
  overflow-y: auto;
  background: var(--input-bg);
  border-radius: 8px;
  padding: 8px 10px;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
  -webkit-user-select: text;
  cursor: text;
}
.log-empty {
  color: var(--text-secondary);
  text-align: center;
  padding-top: 40px;
}
</style>
