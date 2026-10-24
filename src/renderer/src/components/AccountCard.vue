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
    <div class="row">
      <select
        class="input"
        style="flex: 1"
        :value="currentId"
        @change="emit('change', ($event.target as HTMLSelectElement).value)"
      >
        <option value="" disabled>— 选择账号 —</option>
        <option v-for="acc in accounts" :key="acc.id" :value="acc.id">{{ label(acc) }}</option>
      </select>
      <button class="btn btn-primary" @click="emit('add')">➕ 添加账号</button>
      <button class="btn btn-danger" :disabled="!current" @click="emit('remove')">🗑 删除</button>
    </div>
    <div class="hint" style="margin-top: 6px">
      点击「添加账号」后将在系统 Edge 中打开微软登录授权窗口，完成后自动保存登录状态
    </div>
    <div class="hint" v-if="current && !current.refresh_token">当前账号尚未完成授权，请重新添加</div>
  </div>
</template>

<style scoped>
.row {
  display: flex;
  gap: 6px;
}
</style>
