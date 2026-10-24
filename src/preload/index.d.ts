/** 渲染进程全局类型声明：window.msApi */

import type { MsApi } from '../shared/types'

declare global {
  interface Window {
    msApi: MsApi
  }
}

export {}
