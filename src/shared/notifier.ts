/** 多端推送：企业微信 / 钉钉 / 飞书 / PushMe / Bark（移植自 rewards/notifier.py，消息格式一致） */

import type { Config } from './config'
import type { Logger } from './logger'
import { APP_NAME } from './constants'
import { nowFull } from './utils'
import { HttpSession } from './http'
import type { NoticeKey } from './types'

interface ChannelDef {
  key: NoticeKey
  name: string
  prefix: string
}

export class Notifier {
  /** 渠道定义（与原版一致） */
  static readonly CHANNELS: ChannelDef[] = [
    { key: 'wework', name: '企业微信', prefix: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=' },
    { key: 'dingding', name: '钉钉', prefix: 'https://oapi.dingtalk.com/robot/send?access_token=' },
    { key: 'feishu', name: '飞书', prefix: 'https://open.feishu.cn/open-apis/bot/v2/hook/' },
    { key: 'pushme', name: 'PushMe', prefix: 'https://push.i-i.me/?push_key=' },
    { key: 'bark', name: 'Bark', prefix: 'https://api.day.app/' }
  ]

  private readonly cfg: Config
  private readonly log: Logger | null
  private readonly http: HttpSession

  constructor(cfg: Config, log: Logger | null = null) {
    this.cfg = cfg
    this.log = log
    this.http = new HttpSession()
  }

  /** 已配置渠道名称列表 */
  configuredChannels(): string[] {
    return Notifier.CHANNELS.filter((c) => this.cfg.get<string>('notice', c.key, '')).map((c) => c.name)
  }

  /** 单条渠道消息体（与原版格式一致） */
  body(key: NoticeKey, title: string, content: string): Record<string, unknown> {
    const ts = nowFull()
    switch (key) {
      case 'wework':
        return {
          msgtype: 'text',
          text: { content: `> ${ts}\n\n## ${title}\n ${content}` }
        }
      case 'dingding':
        return {
          msgtype: 'markdown',
          markdown: { title, text: `> ${ts}\n### ${title}\n ${content}` }
        }
      case 'feishu':
        return {
          msg_type: 'interactive',
          card: {
            schema: '2.0',
            header: { title: { tag: 'plain_text', content: title }, template: 'orange' },
            body: {
              elements: [
                { tag: 'markdown', text_align: 'center', content: `#### ${ts}\n ${content}` }
              ]
            }
          }
        }
      case 'pushme':
        return {
          type: 'markdown',
          title: `${title}[#rewards!https://rewards.bing.com/rewards.png]`,
          content: `\n ${content}`
        }
      case 'bark':
        return {
          group: 'rewards',
          icon: 'https://rewards.bing.com/rewards.png',
          title,
          markdown: `\n ${content}`
        }
      default:
        return {}
    }
  }

  private rawKey(key: NoticeKey): string {
    return String(this.cfg.get('notice', key, '') ?? '').trim()
  }

  /** 向所有已配置渠道推送；单渠道失败不影响其他。 */
  async send(title: string, content: string): Promise<void> {
    for (const ch of Notifier.CHANNELS) {
      const raw = this.rawKey(ch.key)
      if (!raw) continue
      const url = raw.startsWith('http') ? raw : ch.prefix + raw
      try {
        const resp = await this.http.post(url, {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(this.body(ch.key, title, content)),
          timeout: 15
        })
        if (resp.status < 300) {
          if (this.log) this.log.info(`🔵「${ch.name}」消息推送完成`)
        } else {
          if (this.log) this.log.warn(`「${ch.name}」推送失败 HTTP ${resp.status}: ${resp.text.slice(0, 120)}`)
        }
      } catch (e) {
        if (this.log) this.log.warn(`「${ch.name}」推送出错: ${(e as Error).message}`)
      }
    }
  }

  /** 发送测试消息，返回 [成功渠道] 列表。 */
  async sendTest(): Promise<string[]> {
    const ok: string[] = []
    const content = '🧪 这是一条测试消息\n如果你看到这条消息，说明通知接口配置成功！'
    for (const ch of Notifier.CHANNELS) {
      const raw = this.rawKey(ch.key)
      if (!raw) continue
      const url = raw.startsWith('http') ? raw : ch.prefix + raw
      try {
        const resp = await this.http.post(url, {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(this.body(ch.key, APP_NAME, content)),
          timeout: 15
        })
        if (resp.status < 300) ok.push(ch.name)
      } catch {
        // 静默（与原版一致）
      }
    }
    return ok
  }
}
