/** 通知模块：渠道识别与消息体格式（含原版各平台格式对齐）。 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Config } from '@shared/config'
import { Notifier } from '@shared/notifier'

function setup(notice: Record<string, string>): { cfg: Config; notifier: Notifier } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-notify-'))
  const cfg = new Config(path.join(dir, 'data', 'config.json'))
  for (const [k, v] of Object.entries(notice)) {
    cfg.set('notice', k, v)
  }
  const notifier = new Notifier(cfg)
  return { cfg, notifier }
}

describe('Notifier', () => {
  it('configuredChannels 只包含已填写的渠道', () => {
    const { notifier } = setup({ wework: 'KEY1', bark: 'BARK2' })
    expect(notifier.configuredChannels()).toEqual(['企业微信', 'Bark'])
  })

  it('企业微信消息体', () => {
    const { notifier } = setup({})
    const b = notifier.body('wework', '每日日报', '内容行') as { msgtype: string; text: { content: string } }
    expect(b.msgtype).toBe('text')
    expect(b.text.content).toContain('## 每日日报')
    expect(b.text.content).toContain('内容行')
  })

  it('钉钉消息体', () => {
    const { notifier } = setup({})
    const b = notifier.body('dingding', '每日日报', '内容行') as {
      msgtype: string
      markdown: { title: string; text: string }
    }
    expect(b.msgtype).toBe('markdown')
    expect(b.markdown.title).toBe('每日日报')
    expect(b.markdown.text).toContain('内容行')
  })

  it('飞书消息体（交互卡片）', () => {
    const { notifier } = setup({})
    const b = notifier.body('feishu', '每日日报', '内容行') as {
      msg_type: string
      card: { header: { title: { content: string } } }
    }
    expect(b.msg_type).toBe('interactive')
    expect(b.card.header.title.content).toBe('每日日报')
  })

  it('PushMe 消息体', () => {
    const { notifier } = setup({})
    const b = notifier.body('pushme', '每日日报', '内容行') as { type: string; title: string; content: string }
    expect(b.type).toBe('markdown')
    expect(b.title).toContain('每日日报')
  })

  it('Bark 消息体', () => {
    const { notifier } = setup({})
    const b = notifier.body('bark', '每日日报', '内容行') as { group: string; title: string; markdown: string }
    expect(b.group).toBe('rewards')
    expect(b.title).toBe('每日日报')
  })
})
