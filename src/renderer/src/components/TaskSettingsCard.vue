<script setup lang="ts">
const props = defineProps<{
  tasks: { sign: boolean; read: boolean; promos: boolean; quiz: boolean; search: boolean; run_all?: boolean }
}>()

const emit = defineEmits<{
  toggle: [key: string, value: boolean]
}>()

interface Item {
  key: 'sign' | 'read' | 'promos' | 'quiz' | 'search' | 'run_all'
  label: string
  desc: string
}

const items: Item[] = [
  { key: 'sign', label: '每日签入', desc: 'PC + App 双端签到，最多 10 积分' },
  { key: 'read', label: '新闻阅读', desc: '15 篇 × 2 积分，自动阅读上报' },
  { key: 'promos', label: '活动卡片', desc: '含打卡、每日任务、桌面专享等' },
  { key: 'quiz', label: 'Quiz 自动答题', desc: '自动完成 Quiz 类活动卡片' },
  { key: 'search', label: 'PC 搜索', desc: '随机搜索词自动搜索计分（60 积分）' },
  { key: 'run_all', label: '运行全部账号', desc: '开：底部「运行全部账号」可用（按序跑所有账号）；关：仅运行当前账号' }
]

function onToggle(item: Item, value: boolean): void {
  emit('toggle', item.key, value)
}

function checked(item: Item): boolean {
  return Boolean(props.tasks[item.key])
}
</script>

<template>
  <div class="card">
    <div class="card-title">⚙️ 任务设置</div>
    <div v-for="item in items" :key="item.key" class="item">
      <label class="switch">
        <input type="checkbox" :checked="checked(item)" @change="onToggle(item, ($event.target as HTMLInputElement).checked)" />
        <span class="slider"></span>
      </label>
      <div class="item-text">
        <div class="item-label">{{ item.label }}</div>
        <div class="item-desc">{{ item.desc }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
}
.item-text {
  flex: 1;
}
.item-label {
  font-size: 13px;
  font-weight: 600;
}
.item-desc {
  font-size: 11px;
  color: var(--text-secondary);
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
