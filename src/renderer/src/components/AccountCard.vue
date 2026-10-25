<script setup lang="ts">
import type { AccountInfo } from '@shared/types'

defineProps<{
  accounts: AccountInfo[]
  currentId: string
  current: AccountInfo | undefined
}>()

const emit = defineEmits<{
  add: []
  remove: []
  change: [id: string]
}>()

function label(acc: AccountInfo): string {
  return `${acc.name}（${acc.refresh_token ? '✅ 已授权' : '⏳ 未授权'}）`
}
</script>

<template>
  <div class="card">
    <div class="card-title">👤 账号管理</div>
    <div class="acct-row">
      <select
        class="input acct-select"
        :value="currentId"
        @change="emit('change', ($event.target as HTMLSelectElement).value)"
      >
        <option value="" disabled>— 选择账号 —</option>
        <option v-for="acc in accounts" :key="acc.id" :value="acc.id">{{ label(acc) }}</option>
      </select>
      <button class="btn btn-primary acct-btn" @click="emit('add')">➕ 添加账号</button>
      <button class="btn btn-danger acct-btn" :disabled="!current" @click="emit('remove')">🗑 删除</button>
    </div>
    <div class="acct-hint">点击「添加账号」后将打开微软登录授权窗口：请务必点「使用其他账户」登录要添加的【新】账号（避免默认登录电脑上的微软账户）。每个账号独立保存登录令牌与会话，切换账号无需重新登录</div>
    <div class="acct-hint" v-if="current && !current.refresh_token">当前账号尚未完成授权，请重新添加</div>
  </div>
</template>

<style scoped>
/* 添加账号区：全部尺寸以 vw 为基准自适应（随窗口宽度等比缩放），并设最小可读下限 */
.acct-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: clamp(4px, 0.6vw, 10px);
}
.acct-select {
  flex: 1 1 clamp(140px, 26vw, 320px);
  font-size: clamp(12px, 1.05vw, 14px);
  min-width: 0;
}
.acct-btn {
  flex: 0 1 auto;
  font-size: clamp(12px, 1.05vw, 14px);
  padding: clamp(4px, 0.55vw, 9px) clamp(10px, 1.3vw, 20px);
  white-space: nowrap;
}
.acct-hint {
  margin-top: clamp(5px, 0.7vw, 8px);
  font-size: clamp(11px, 0.9vw, 12px);
}
</style>
