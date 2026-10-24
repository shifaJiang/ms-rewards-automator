<script setup lang="ts">
import { reactive, watch } from 'vue'

const props = defineProps<{
  notice: { wework: string; dingding: string; feishu: string; pushme: string; bark: string }
  notifyBro: boolean
}>()

const emit = defineEmits<{
  toggle: [key: string, value: boolean]
  saved: [key: string, value: string]
}>()

const form = reactive({
  wework: '',
  dingding: '',
  feishu: '',
  pushme: '',
  bark: ''
})

watch(
  () => props.notice,
  (v) => {
    form.wework = String(v.wework ?? '')
    form.dingding = String(v.dingding ?? '')
    form.feishu = String(v.feishu ?? '')
    form.pushme = String(v.pushme ?? '')
    form.bark = String(v.bark ?? '')
  },
  { immediate: true }
)

function save(key: keyof typeof form): void {
  emit('saved', key, form[key])
}

function onBro(v: boolean): void {
  emit('toggle', 'notify_bro', v)
}
</script>

<template>
  <div class="card">
    <div class="card-title">🔔 消息推送</div>
    <div class="line">
      <label class="switch">
        <input type="checkbox" :checked="notifyBro" @change="onBro(($event.target as HTMLInputElement).checked)" />
        <span class="slider"></span>
      </label>
      <span>桌面通知</span>
      <span class="hint">运行结果弹窗提示</span>
    </div>
    <div class="line">
      <span class="label">企业微信</span>
      <input
        class="input"
        type="password"
        v-model="form.wework"
        placeholder="群机器人 Webhook key"
        @blur="save('wework')"
      />
    </div>
    <div class="line">
      <span class="label">钉钉</span>
      <input
        class="input"
        type="password"
        v-model="form.dingding"
        placeholder="机器人 Access Token"
        @blur="save('dingding')"
      />
    </div>
    <div class="line">
      <span class="label">飞书</span>
      <input
        class="input"
        type="password"
        v-model="form.feishu"
        placeholder="机器人 Webhook key"
        @blur="save('feishu')"
      />
    </div>
    <div class="line">
      <span class="label">PushMe</span>
      <input class="input" type="password" v-model="form.pushme" placeholder="PushMe Key" @blur="save('pushme')" />
    </div>
    <div class="line">
      <span class="label">Bark</span>
      <input class="input" type="password" v-model="form.bark" placeholder="Bark Key" @blur="save('bark')" />
    </div>
    <div class="hint" style="margin-top: 4px">发送半程进度 / 每日日报 / 异常提醒；填入后点击底部「测试通知」验证</div>
  </div>
</template>

<style scoped>
.line {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
}
.label {
  width: 60px;
  font-size: 13px;
  flex-shrink: 0;
}
.line .input {
  flex: 1;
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
