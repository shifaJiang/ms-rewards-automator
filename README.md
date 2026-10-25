# 微软积分助手（Electron 桌面版）

基于 Python 版「微软积分助手」
迁移重构的 **Electron + Vue 3 + TypeScript** 桌面应用。功能与数据格式与原版完全兼容：
一键自动完成 Microsoft Rewards 全部日常任务（PC/App 签到、新闻阅读、活动卡片、
PC 搜索、每日活动、连签、待领取积分），并按服务端真实数据推送「半程进度 / 每日日报 /
异常提醒」到企业微信、钉钉、飞书、PushMe、Bark。

## 下载安装

Windows x64 安装包（便携版 / NSIS 安装包）请前往
**[GitHub Releases](https://github.com/shifaJiang/ms-rewards-automator/releases)** 下载。

> ⚠️ 风险提示：微软服务条款禁止自动化完成积分任务，自动化操作存在账号被封禁或
> 积分被回收的风险。本程序仅用于个人学习与研究，请自行评估并承担风险。
> 建议控制单账号每日任务量（搜索间隔已默认随机 15~45 秒）。

## 环境要求

- Windows 10/11 x64
- Node.js 18+（开发构建需要，运行 exe 不需要）
- 系统已安装 Microsoft Edge（登录流程使用系统 Edge，`channel="msedge"`）

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm install` | 安装依赖 |
| `npm run typecheck` | 严格 TypeScript 类型检查 |
| `npm run test` | 单元测试（vitest） |
| `npm run dev` | 开发模式启动（热更新） |
| `npm run build` | 类型检查 + 生产构建 |
| `npm run build:win` | 类型检查 + 生产构建 + 打包 Windows x64 exe |
| `npm start` | 预览已构建产物 |

## 数据与兼容性

- 运行数据保存在 **exe 同目录 `data\`**（开发模式为项目根目录 `data\`），与原版布局一致：
  - `data\config.json`：应用配置 + 多账号 OAuth 令牌（结构与原版完全一致）
  - `data\cookies\<account_id>.json`：每账号 Bing 会话 Cookie
  - `data\profiles\<account_id>\`：每账号独立 Edge 浏览器 profile
  - `data\logs\rewards.log`：运行日志
- 原版 `data\` 文件夹可直接整体拷贝到新程序目录使用（格式兼容）。
- 程序不保存密码；OAuth refresh_token 为长期凭证。`data\` 已加入 `.gitignore`。

## 目录结构

```
├── src/
│   ├── main/        # Electron 主进程：窗口、生命周期、IPC、运行时编排
│   ├── preload/     # 安全桥接（contextIsolation 下暴露受限 API）
│   ├── shared/      # 业务模块（config/logger/http/notifier/auth/session/api/tasks）
│   └── renderer/    # Vue 3 + TypeScript 渲染进程
├── tests/           # vitest 单元测试
├── resources/       # 应用图标
└── electron-builder.yml
```

## 安全架构

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`
- 渲染进程无任何 Node.js 权限，仅通过 preload 暴露的白名单 API 通信
- IPC 通道、配置键、账号 ID 等输入均做类型与取值校验

## 免责声明

本项目仅为个人学习研究用途，与微软公司无关。使用本程序产生的任何后果
（包括但不限于账号封禁、积分回收）由使用者自行承担。
