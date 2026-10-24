/** 日志模块：文件输出 + 回调双通道。 */

import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Logger } from '@shared/logger'

describe('Logger', () => {
  it('写入文件与回调', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msr-log-'))
    const received: string[] = []
    const logger = new Logger(dir, (line) => received.push(line))
    logger.info('测试信息')
    logger.ok('成功')
    logger.close()
    const content = fs.readFileSync(path.join(dir, 'rewards.log'), 'utf-8')
    expect(content).toContain('ℹ️ 测试信息')
    expect(content).toContain('✅ 成功')
    expect(received[0]).toContain('ℹ️ 测试信息')
  })

  it('无目录时（回调模式）不崩溃', () => {
    const received: string[] = []
    const logger = new Logger('', (line) => received.push(line))
    logger.warn('warn')
    expect(received[0]).toContain('🟡 warn')
    logger.close()
  })
})
