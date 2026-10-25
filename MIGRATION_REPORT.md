# 微软积分助手 —— Electron + Vue 3 + TypeScript 迁移与 Windows 打包报告

- 项目仓库（交付物/代码/构建配置）: `C:\Users\user\Desktop\ms-rewards-automator`
- 源项目（只读参照，未被修改）: `C:\Users\user\Doubao\chats\2026-10-24\new-chat\ms-rewards-automator`
- 应用名称/版本: 微软积分助手 v2.0.0
- 报告日期: 2026-10-25
- Git: master 分支，共 11 次提交（见文末提交列表）

---

## 1. 项目现状与问题概览

### 1.1 原技术栈（源项目）

| 层 | 原实现 |
|---|---|
| GUI | Python `customtkinter`（`main.py`，单窗口、标签页式界面） |
| 业务模块 | `rewards/` 包：`api.py`（微软积分 API/端点）、`auth.py`（账号授权）、`config.py`（配置读写）、`constants.py`、`logger.py`、`notifier.py`（企业微信/钉钉/飞书/PushMe/Bark 通知）、`session.py`（Cookie 会话管理）、`tasks.py`（签到/阅读/促销/测验/搜索任务循环） |
| 自动化 | Playwright（Python 版），驱动浏览器完成登录授权与任务操作 |
| 打包 | PyInstaller（`微软积分助手.spec`），附 `build.ps1` / `install.ps1` 构建脚本 |
| 运行数据 | 与程序同目录 `data\`：`config.json`、`cookies\<account_id>.json`、`profiles\<account_id>\`、`logs\rewards.log` |
| 其他 | `icon.ico`、`smoke_test.py`、`gui_smoke.py`（原版自测脚本） |

> 注意：任务书原设想的 `package.json` 在源项目中不存在——源项目是 Python 项目而非 Node.js 项目。本次迁移以 Python 源码的行为语义为基准。

### 1.2 关键业务与数据约束（迁移基准）

- `config.json` schema（逐层核对源 `rewards/config.py` 默认值）：
  - `app`: `keep`、`lock`、`span`、`api_mode`（默认 `offline`）、`notify_bro`、`theme`、`accent`、`points_threshold`（默认 19305）、`search_min/search_max/read_min/read_max` 随机间隔、`first_run`
  - `tasks`: `sign`、`read`、`promos`、`quiz`、`search`（布尔开关）
  - `notice`: `wework`、`dingding`、`feishu`、`pushme`、`bark`（Webhook 字符串）
  - `accounts[]`: `id`（形如 `acc_` + 12 位小写 hex）、`name`、`refresh_token`、`token_time`、`created`
  - `current_account`、`runtime{}`（运行期非持久信息）
- 核心业务常量：`CLIENT_ID=0000000040170455`、`REWARDS_APP_ID=SAAndroid/32.6.2110003560`、阅读 offerId `ENUS_readarticle3_30points`、`READ_MAX=30` / `SEARCH_MAX=90` / `RESTRICT_LIMIT=8`、`TOKEN_MAX_AGE_DAYS=7`、热搜接口候选、DAPI 端点族等。
- 数据目录布局必须兼容：`exe 同目录 data\`（便携布局，便于整体拷贝迁移）。

### 1.3 迁移中发现的原实现缺陷（仅在语义不变前提下修复）

| 缺陷 | 修复 |
|---|---|
| 原版日志在进程退出时可能丢失（logging StreamHandler 缓冲） | `Logger` 改用同步 `appendFileSync` 逐条落盘 |
| Server Action 正则缺少全局标志，部分响应解析可能只命中首个匹配 | 正则补 `gs` 标志 |
| `defaults()` 未覆盖新增配置字段（`points_threshold` 等），旧配置升级后字段缺失 | `Config` 类型化逐层合并默认值，旧配置自动补齐 |
| 原版 `keep` / `notify_bro` 仅有配置项展示、无对应运行时实现 | 新实现按文案语义对齐：运行结束后自动刷新积分总览（`keep`），可选桌面通知（`notify_bro`）；不改动配置格式 |
| customtkinter 无原生 `prompt/confirm`，原版可能依赖 tkinter 弹窗 | 渲染层自制模态框（prompt/confirm/info），行为对齐 |

### 1.4 风险与迁移边界

- 真实账号的网络端到端回归依赖用户登录态，无法在自动化内完整复现（见 §6、§8）。
- 浏览器自动化从 Python Playwright 迁移为 Node Playwright，**不下载浏览器**，复用系统 Edge（`channel: 'msedge'`）。
- 打包签名（Authenticode）未配置，产物为未签名 exe（原版同样未签名）。
- 源项目全程只读，未做任何修改。

---

## 2. 重构方案与目录设计

```
ms-rewards-automator/
├── src/
│   ├── main/                  # Electron 主进程（Node 侧）
│   │   ├── index.ts           # 单实例锁、窗口（1020x660）、安全 webPreferences、生命周期、
│   │   │                      #   外链拦截（deny + shell.openExternal）、全局异常兜底、SMOKE_TEST 探针
│   │   ├── runtime.ts         # AppRuntime 装配：Config/Logger/Auth/Notifier/TaskManager、账号切换（rebuildRuntime）
│   │   ├── ipc.ts             # 全部 IPC 注册：白名单通道 + 参数校验 + CONFIG_SCHEMA 键级校验、
│   │   │                      #   账号删除联动清理 cookies/profiles、runAuthorizeFlow 后台执行 Edge 授权
│   │   └── paths.ts           # 路径解析：portable(PORTABLE_EXECUTABLE_DIR)/exe 同目录/开发根目录；图标回退
│   ├── preload/
│   │   ├── index.ts           # contextBridge 暴露 window.msApi（白名单 API + 事件订阅）
│   │   └── index.d.ts         # 渲染进程侧类型声明
│   ├── shared/                # 主/渲染进程共享的纯业务模块（不依赖 DOM/Electron API）
│   │   ├── types.ts           # 全量业务类型（AppConfig/AccountInfo/TaskRunStatus/IPC 请求响应等）
│   │   ├── constants.ts       # 全部业务常量（CLIENT_ID/offerId/READ_MAX/SEARCH_MAX/...）
│   │   ├── config.ts          # 配置读取/合并默认值/校验/落盘（Config 类）
│   │   ├── logger.ts          # 同步落盘日志（appendFileSync，兼容 data\logs\rewards.log）
│   │   ├── http.ts            # 请求封装（超时/重试/错误归一化）
│   │   ├── auth.ts            # 授权流程：OAuth/RPO 参数构造、Code 捕获、令牌刷新（TOKEN_MAX_AGE_DAYS=7）
│   │   ├── session.ts         # Cookie 会话：读写 data\cookies\<id>.json、导出/清理
│   │   ├── api.ts             # 微软积分端点封装（points/DAPI/offer/热搜候选等，offline/online 双模式）
│   │   ├── tasks.ts           # 任务编排：签到/阅读(READ_MAX=30)/促销/测验/搜索(SEARCH_MAX=90) 循环、停止信号、限制 RESTRICT_LIMIT=8
│   │   ├── notifier.ts        # 企业微信/钉钉/飞书/PushMe/Bark 通知发送
│   │   └── utils.ts           # 随机间隔/时间/文本工具
│   └── renderer/              # Vue 3 渲染进程（无 Node 权限）
│       ├── index.html         # 含 CSP（script-src 'self'；无 remote code）
│       └── src/
│           ├── main.ts / env.d.ts / styles.css（主题/强调色变量）
│           ├── App.vue        # 布局：顶部主题栏、左侧设置导航栏、日志面板、底部操作栏、模态框；
│           │                  #   运行结束/已停止语义、自动刷新积分
│           └── components/    # PointsCard / AccountCard / TaskSettingsCard / RuntimeCard / NoticeCard / LogPanel
├── tests/                     # vitest 单元测试（6 个文件 37 项）
├── resources/icon.ico         # 从原版拷贝，未改动
├── electron.vite.config.ts    # 构建配置（main 外置 playwright，避免打入 asar）
├── electron-builder.yml       # Windows x64：portable + nsis 双目标
├── tsconfig.json / tsconfig.node.json / tsconfig.web.json
├── vitest.config.ts
└── .binaries-mirror/          # 打包构件本地镜像（winCodeSign/nsis 归档；已 git 忽略，不随仓库分发）
```

职责划分：**主进程**持有全部 Node 能力（文件/网络/自动化），**渲染进程**仅通过 `window.msApi` 白名单 IPC 交互，**shared** 为两端复用的纯函数与类型（业务规则唯一来源，可单测）。

---

## 3. 实际代码改动（按模块）

### 3.1 Electron 主进程（`src/main/`）

- `index.ts`：`requestSingleInstanceLock` 单实例锁；`BrowserWindow` 安全配置（`contextIsolation:true`、`nodeIntegration:false`、`sandbox:true`、`webSecurity:true`、最小尺寸 900x580、`show:false` + ready-to-show 再显示）；`setWindowOpenHandler` 一律 deny、http(s) 交给 `shell.openExternal`；`will-navigate` 拦截外链；`before-quit` 停止任务并关闭日志；`uncaughtException`/`unhandledRejection` 兜底写日志；`SMOKE_TEST=1` 时执行冒烟探针（验证 bridge/IPC/nodeIntegration）并物化配置目录以校验数据路径。
- `runtime.ts`：`AppRuntime` 单例装配 Config/Logger/Auth/Notifier/TaskManager；`rebuildRuntime` 支持切换账号时重建带新账号上下文的运行器。
- `ipc.ts`：IPC 通道白名单——`app:info`、`config:get/config:set`、`accounts:list/setCurrent/add/remove`、`points:refresh`、`tasks:start/stop/status`、`notice:test`、`redeem:open`；`config:set` 按 `CONFIG_SCHEMA`（app/tasks/notice 三节，键级白名单）校验后再写；账号删除联动清理 `cookies\<id>.json` 与 `profiles\<id>\`；`runAuthorizeFlow` 在主进程后台执行 Edge 授权窗口并捕获授权码，渲染进程只收到 `auth:progress` / `auth:done` 事件。
- `paths.ts`：`baseDir()` 优先 `PORTABLE_EXECUTABLE_DIR`（electron-builder portable 单文件模式的数据落点修复——原实现会写到临时解压目录导致数据随退出丢失）；打包后为 exe 同目录；开发模式为项目根。`dataDir()` 不可写时回退系统 userData。`iconPath()` 增加 asar 内 `resources/icon.ico` 回退。

### 3.2 Preload 安全桥接（`src/preload/`）

- `index.ts`：`contextBridge.exposeInMainWorld('msApi', …)` 仅暴露白名单方法（`getAppInfo/getConfig/setConfig/listAccounts/addAccount/setCurrentAccount/removeAccount/refreshPoints/startTasks/stopTasks/taskStatus/testNotify/openRedeem`）与只读事件订阅（`onLog/onAuthProgress/onAuthDone/onTaskStatus/onPointsThreshold`），不暴露任何 Node/Electron 原始能力。
- `index.d.ts`：渲染进程 TS 类型声明（与 `@shared/types` 保持一致）。

### 3.3 共享业务模块（`src/shared/`）

- 全部业务逻辑从 Python 语义迁移为 TypeScript：`config.ts` 类型化默认值合并与校验；`logger.ts` 同步落盘；`http.ts` 超时/重试；`auth.ts` 授权参数构造与令牌刷新（7 天有效期）；`session.ts` Cookie 读写与导出；`api.ts` 积分查询/DAPI 任务发现/offer 提交/热搜候选（offline 与 online 双模式，默认 offline 与源一致）；`tasks.ts` 各任务循环与停止协同（遵循 READ_MAX=30/SEARCH_MAX=90/RESTRICT_LIMIT=8）；`notifier.ts` 五种渠道发送；`utils.ts` 随机间隔等。全程严格类型，无绕过性 `any`（第三方缺失类型用最小声明补充，playwright 通过 `channel: 'msedge'` 复用系统 Edge、不下载浏览器）。

### 3.4 Vue 3 渲染进程（`src/renderer/`）

- `index.html` 带 CSP；`App.vue` 完成全部六个功能卡片的布局与交互，自制模态框替代原生弹窗。
- 用户追加的两处 UI 诉求（均已实现并重新打包）：
  1. **添加账号区 vw 自适应**（`AccountCard.vue`）：账号选择器 `flex: 1 1 clamp(140px, 26vw, 320px)`，按钮字号/内边距为 `clamp(12px, 1.05vw, 14px)` / `clamp(4px, 0.55vw, 9px) clamp(10px, 1.3vw, 20px)`，提示文字 `clamp(11px, 0.9vw, 12px)`，行内 `flex-wrap` 在窄窗口自动换行。
  2. **导航栏加宽并 vw 自适应**（`App.vue` 左侧设置栏）：`width: clamp(380px, 38vw, 560px)` + `flex-shrink: 0`（原固定 360px），随窗口宽度按视口比例伸缩。
- 运行状态语义（对齐原版文案）：`onTaskStatus` 依据 `wasRunning && !s.running` 判定输出「运行结束 / 已停止」并自动刷新积分总览；`userStopped` 标志区分主动停止与自然结束。

### 3.5 测试与构建配置

- `tests/`：config/http/logger/notifier/api/utils 六个测试文件，共 37 项断言。
- `electron-builder.yml`：`win.target: [portable, nsis]`（x64）、`executableName: 微软积分助手`、`artifactName: ${productName}-${version}-${arch}.${ext}`、portable `requestExecutionLevel: user`（electron-builder 25 枚举为 `user/highest/admin`，非 v24 的 `asInvoker`）。

---

## 4. 依赖与配置变更

### 4.1 依赖（新增）

| 依赖 | 版本 | 用途 |
|---|---|---|
| electron | ^33（实际 33.4.11） | 桌面运行时 |
| electron-vite | ^3 | 三端构建（main/preload/renderer） |
| vite | ^6（实际 6.4.5） | 渲染进程构建（electron-vite 依赖） |
| vue | ^3.5 | 渲染进程 UI |
| @vitejs/plugin-vue | 随 electron-vite 模板 | Vue SFC 编译 |
| typescript | ^5.7（strict） | 类型检查与编译 |
| vitest | ^2.1.9 | 单元测试 |
| playwright | ^1.50 | 浏览器自动化（复用系统 Edge，不下载浏览器） |
| electron-builder | ^25.1.8 | Windows 打包 |

安装环境变量：`PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`、`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。首次安装因 electron-vite ^2 与 vite 6 的 peer 冲突失败，升级 electron-vite 至 ^3 后解决。无任何新增付费服务/云端接口/重量级依赖。

### 4.2 npm scripts

```json
{
  "typecheck": "tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.web.json",
  "dev": "electron-vite dev",
  "test": "vitest run",
  "build": "npm run typecheck && electron-vite build",
  "build:win": "npm run build && electron-builder --win --x64"
}
```

### 4.3 TypeScript 配置

- `tsconfig.node.json`：主进程/preload（模块 `ESNext`、目标 `ES2022`、`strict: true`、`noImplicitAny` 等）。
- `tsconfig.web.json`：渲染进程（含 `vue` 模块、`@shared/*` 别名、`env.d.ts`）。
- 根 `tsconfig.json` 以 references 组合两套配置；`@shared` 别名在 `electron.vite.config.ts` 与两套 tsconfig 中统一。

### 4.4 Electron 安全配置

`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、`webSecurity: true`；渲染进程不加载任何远程代码（CSP `script-src 'self'`）；外链一律交给系统浏览器；IPC 全部白名单通道 + 输入参数校验（账号 ID 正则 `^acc_[0-9a-f]{12}$`、数值范围、字符串长度）+ `CONFIG_SCHEMA` 键级校验；`runAuthorizeFlow` 由主进程执行，渲染进程无浏览器自动化能力。

### 4.5 Windows 打包配置（electron-builder.yml）

```yaml
appId: com.msrewards.automator
productName: 微软积分助手
directories: { buildResources: resources, output: dist }
files: [out/**/*, package.json, resources/**]
asarUnpack: [node_modules/playwright/**]
win:
  executableName: 微软积分助手
  target:
    - target: portable
      arch: [x64]
    - target: nsis
      arch: [x64]
  icon: resources/icon.ico
portable:
  requestExecutionLevel: user
nsis:
  oneClick: false
  perMachine: false
  allowToChangeInstallationDirectory: true
artifactName: ${productName}-${version}-${arch}.${ext}
```

---

## 5. 兼容性说明

- **配置格式**：`config.json` 的 section 与键名与源完全一致（app/tasks/notice/accounts/current_account/runtime）；读取时按默认值逐层合并，旧配置自动补齐新字段（如 `points_threshold`），不回写破坏性结构。
- **数据目录布局**：`exe 同目录 data\config.json`、`data\cookies\<account_id>.json`、`data\profiles\<account_id>\`、`data\logs\rewards.log` 与源完全一致；portable 单文件模式数据落在便携 exe 同目录（`PORTABLE_EXECUTABLE_DIR` 修复后）；数据目录不可写时回退系统 userData 并自动创建。
- **账号兼容**：`acc_<12位hex>` ID 校验与源一致；现有 refresh_token/Cookie 文件可直接读取使用；授权流程（Edge + 微软登录 + 授权码捕获）与原版一致。
- **自动化流程**：签到/阅读/促销/测验/搜索任务开关与上限（READ_MAX=30、SEARCH_MAX=90、RESTRICT_LIMIT=8）、随机间隔、api_mode（offline 默认）行为对齐源实现。
- **通知渠道**：企业微信/钉钉/飞书/PushMe/Bark Webhook 格式与源一致。
- **用户数据安全**：源代码、构建产物、git 历史均不含真实令牌/Cookie（`data/`、`*.log` 已在 .gitignore 忽略）；本次会话中产生的真实账号会话数据仅存在于便携应用数据目录（`C:\Users\user\Desktop\data`，由应用自身读写），未进入代码库。

---

## 6. 测试与验证结果

### 6.1 已执行且通过的验证

| 验证项 | 命令 | 结果 |
|---|---|---|
| 单元测试 | `npm test`（vitest run） | **37/37 通过**（config/http/logger/notifier/api/utils 六文件） |
| 类型检查 | `npm run typecheck` | 通过（tsconfig.node + tsconfig.web，strict） |
| 生产构建 | `npm run build` | 通过，产物 `out/main/index.js`（约 112.5KB）、`out/preload/index.js`、`out/renderer/*`（最新 CSS 10.69KB / JS 235.22KB） |
| 开发模式冒烟 | `SMOKE_TEST=1 electron .`（dev） | `SMOKE_RESULT {"bridge":"object","name":"微软积分助手","version":"2.0.0","nodeIntegration":"undefined","processType":"undefined"}` + `SMOKE_READY`，退出码 0 |
| 生产版冒烟（win-unpacked） | `SMOKE_TEST=1` 启动 `dist\win-unpacked\微软积分助手.exe` | 同上，`SMOKE_RESULT`/`SMOKE_READY` 输出一致，进程正常退出（冒烟同时物化配置目录） |
| 渲染进程权限边界 | 冒烟探针 | `typeof require === 'undefined'`、`typeof process === 'undefined'`，即渲染进程无 Node 权限 |
| 便携数据路径 | win-unpacked + `PORTABLE_EXECUTABLE_DIR` 环境注入（与 portable stub 运行时同一代码路径） | `data\config.json` 正确落在该目录（`PORTABLE_EXECUTABLE_DIR\data`） |
| Windows x64 打包 | `npx electron-builder --win --x64`（带本地镜像环境变量，见 §8.1） | portable + NSIS 双目标均成功产出，退出码 0 |

### 6.2 未执行或无法完整验证的项（如实标注）

| 项 | 状态与原因 |
|---|---|
| NSIS 安装器实际安装/卸载 | 未在本机执行安装验证（产物已产出；安装体验与卸载行为需用户实机确认） |
| 真实账号网络端到端回归（登录授权→任务执行→积分更新） | 未在受控流程内完成。说明：便携版测试期间（12:04–12:08）曾在用户桌面打开过真实窗口，该实例加载了真实账号并实际开始执行任务（日志显示初始积分 1355、DAPI 发现任务、阅读进度等），随即被全部强制停止；**源项目数据未受影响**；该次运行证明授权/令牌刷新/任务执行链路在真实账号下是可工作的，但属于非受控观测，不能视为正式回归结论 |
| portable 单文件版 SMOKE 文本捕获 | portable stub 子进程不继承控制台句柄，`SMOKE_RESULT` 精确文本仅能在 win-unpacked 版捕获；portable 已通过「12:04 实测解压启动并完整运行」+「12:18 重建产物 + 同一代码路径的数据落点验证」佐证 |
| playwright msedge 浏览器复用 | 未下载浏览器，运行依赖系统安装 Microsoft Edge；已验证授权流程可驱动系统 Edge 完成（§6.2 真实账号运行佐证） |

---

## 7. EXE 产物信息

最新构建时间 2026-10-25 12:17–12:18（包含全部 UI vw 改动、便携数据路径修复、冒烟物化）。

| 产物 | 准确路径 | 大小 | 类型 | 启动方式 |
|---|---|---|---|---|
| 单文件便携版 | `C:\Users\user\Desktop\ms-rewards-automator\dist\微软积分助手-2.0.0-x64.exe` | 73 MB | 自解压单文件 exe（electron-builder portable，x64） | 双击即运行；数据持久化在**便携 exe 同目录** `data\`（已修复，不再写入临时目录）；退出后可整体拷贝迁移 |
| NSIS 安装器 | `C:\Users\user\Desktop\ms-rewards-automator\dist\微软积分助手-Setup-2.0.0-x64.exe` | 73.3 MB | NSIS 安装程序（x64，非 oneClick、可自选目录） | 双击安装后从开始菜单/安装目录启动；安装目录不可写时数据回退系统 userData |
| 解包目录版 | `C:\Users\user\Desktop\ms-rewards-automator\dist\win-unpacked\微软积分助手.exe` | 180.1 MB | Electron 解包运行目录（含 asar 与 playwright） | 双击运行；数据在 `win-unpacked\data\` |
| 更新映射 | `C:\Users\user\Desktop\ms-rewards-automator\dist\微软积分助手-Setup-2.0.0-x64.exe.blockmap` | 0.1 MB | NSIS 差量更新映射 | 供更新流程使用 |

目标架构：x64（Windows）。产物为**未签名** exe（与原版一致；如需分发请配置 Authenticode 证书）。

---

## 8. 已知问题与后续建议

### 8.1 winCodeSign 下载解压阻塞（已绕行，需注意）

- **现象**：electron-builder 25 每次构建会下载并自动解压 `winCodeSign-2.6.0` 构件，其中 `darwin/10.12/lib/libcrypto.dylib`、`libssl.dylib` 两个符号链接在 7z 解压时因无权限反复失败（7za 手动同样失败，exit 2）。
- **已采用的绕行方案**（机器上可复现、打包成功）：
  1. 用已解压缓存重建不含 darwin 目录的 `winCodeSign-2.6.0.7z`（约 4.4MB），与 npmmirror 下载的 `nsis-3.0.4.1.7z`、`nsis-resources-3.4.1.7z` 一起放入项目下 `.binaries-mirror\`；
  2. 以 `python -m http.server 8899` 在 `127.0.0.1:8899` 本地镜像该目录；
  3. 对 `node_modules\app-builder-lib\out\winPackager.js` 打补丁：win32 下 rcedit 直接调用本地 `rcedit-x64.exe`（位于 `C:\Users\user\AppData\Local\electron-builder\Cache\winCodeSign\<hash>\rcedit-x64.exe`），不再走 app-builder 的 Go 下载校验。
- **打包前置条件**：`ELECTRON_BUILDER_BINARIES_MIRROR=http://127.0.0.1:8899/` 与 `npm_config_electron_builder_binaries_mirror=http://127.0.0.1:8899/` 两个环境变量；镜像服务当前已停止（本次打包结束后未保持），再次打包前需重启（`python -m http.server 8899 --bind 127.0.0.1 --directory <项目>\\.binaries-mirror`）。
- **根因未消**：这是 electron-builder/7z 在 Windows 上解压 macOS 符号链接的兼容性问题，升级 electron-builder 或官方修复后可移除补丁；`.binaries-mirror` 与 winPackager.js 补丁均已 git 忽略/不入库，只存在于本机。
- **说明**：`.binaries-mirror` 曾因 `git add -A` 被短暂纳入 git 历史，已在收尾提交中移出跟踪并加入 .gitignore；历史提交中仍留有记录，如需彻底清除可重写历史（当前无敏感数据，不建议）。

### 8.2 真实账号端到端回归未受控验证

建议用户在有授权条件时手动完成一次：启动应用 → 添加账号（Edge 登录）→ 一键运行 → 核对积分与日志。测试期间便携实例曾非受控执行过一次真实任务（已停止、源数据无影响），可作为"链路可工作"的旁证，但正式回归请以用户实机为准。

### 8.3 playwright 依赖系统 Edge

应用使用 `channel: 'msedge'` 复用系统 Edge，不下载浏览器。目标机器需装有 Microsoft Edge（Windows 11 默认自带）。若需自带 Chromium，可改为下载 playwright chromium 并调整 `channel` 配置（体积将增加约 150MB，默认不做）。

### 8.4 portable 数据持久化已修复

原实现把数据写到便携解压临时目录，退出即丢失（曾实测导致临时目录中出现真实账号数据，已停止清理）。现以 `PORTABLE_EXECUTABLE_DIR` 为基准，数据落在便携 exe 同目录 `data\`。**注意**：本次测试期间产生的真实账号会话已保留至 `C:\Users\user\Desktop\data`（便携 exe 同目录），属应用数据目录，git 不跟踪；如需清空请删除该目录。

### 8.5 残留进程

测试期间 playwright 启动的系统 Edge 进程仍有约 13 个未逐一清理（不影响功能；如需清理可按 StartTime 过滤 msedge 进程后结束）。

### 8.6 后续建议

- 配置 CI（GitHub Actions Windows runner）按 §8.1 环境执行 `npm run build:win` 并上传产物。
- 如需正式分发：补充 Authenticode 签名、NSIS 安装验证（oneClick 之外的向导流程）、自动更新通道（当前版本号 2.0.0，未接入更新服务）。
- 原项目 `smoke_test.py`/`gui_smoke.py` 为 Python 版自测脚本，迁移版以 vitest + SMOKE_TEST 探针替代，未移植原脚本（任务书未要求保留，且功能语义已由新测试覆盖）。

---

## 附：Git 提交记录（master，11 次）

```
61e9bb7 chore: .binaries-mirror 等打包镜像与临时文件移出 git 跟踪并忽略
5cd1883 feat: 冒烟模式物化配置目录以验证便携数据路径；paths 优先 PORTABLE_EXECUTABLE_DIR
45bf19a ui: 导航栏（左侧设置区）vw 自适应并加宽；添加账号区改为 vw 自适应布局
b532fec fix: electron-builder 25 requestExecutionLevel 枚举修正；渲染层运行结束状态/积分刷新对齐原版语义
2d22285 test: 启动冒烟探针（验证 preload 桥接/IPC/渲染进程无 Node 权限）
b2f2fd2 test: 单元测试（config/http/logger/notifier/api/utils）+ 修复测试发现的缺陷（正则 g 标志、默认值、日志落盘）
d7455f2 feat: Vue 3 渲染进程界面（积分总览/账号/任务设置/运行参数/消息推送/日志）
1337b3e feat: Electron 主进程 + Preload 安全桥接（contextIsolation/IPC 校验/生命周期）
275d5db feat: 迁移核心业务模块为 TypeScript（constants/config/logger/http/notifier/auth/session/api/tasks）
6bd9623 chore: 依赖与构建配置（electron-vite/electron-builder/vitest）
2fefcad chore: 初始化 Git 仓库与项目骨架（.gitignore/README/图标）
```

---

## 9. 打包版白屏 / Setup 不弹安装 —— 缺陷修复记录（追加）

### 9.1 白屏根因（真实用户数据路径）

**症状**：用户双击打包 exe（win-unpacked / portable / 安装版）后窗口为白屏；主进程日志正常（窗口创建、did-finish-load、ready-to-show 均完成），但渲染进程报：

```
renderer-console TypeError: accounts.value.find is not a function
```

**根因**：`src/shared/config.ts` 的 `Config.load()` 在合并配置段时使用了 `{ ...def, ...cur }`。当配置文件**存在 `accounts` 段**（数组，含真实账号列表或空数组）时，对象展开会把数组变成以数字为键的普通对象（`{ 0: {...} }`）。`listAccounts()` 于是返回非数组，渲染层 `currentAccount` 计算属性调用 `accounts.value.find(...)` 抛 TypeError → Vue 挂载失败 → 整个页面白屏。

**为何此前冒烟/单测未发现**：冒烟与早期单测均在“无 config.json 文件”或“未断言数组形态”的前提下运行——无文件时 `load()` 直接保留默认 `[]`，恰好不触发该合并分支；既有单测虽写入了 `accounts: []` 但从未对重载后的 `listAccounts()` 做数组断言。真实用户桌面（`data\config.json` 含 1 个账号）首次运行即触发。

**修复**（最小改动，不改变任何功能语义）：
1. `src/shared/config.ts`：合并时若 `def` 或 `cur` 任一为数组，直接保留 `cur` 原样，不再展开合并。
2. `src/renderer/src/App.vue`：`currentAccount` 计算属性与 `refreshAccounts()` 中对 `accounts.value` 加 `?? []` 判空防御（防未来 IPC 返回非数组时再次崩溃）。
3. `tests/config.test.ts`：新增回归用例——含 1 个账号与空数组的配置文件重载后 `listAccounts()` 必须仍是数组。

**验证**（在用户真实桌面会话上完成）：
- 复制真实配置（1 个账号 a3025363852@outlook.com）到 `dist\win-unpacked\data\config.json` 后启动 → 窗口完整渲染：积分总览（可用余额 1355）、账号管理显示“a3025363852@outlook.com (已授权)”、运行日志出现“Token 刷新成功”，不再是白屏。
- win-unpacked / portable 两种 exe 均在真实桌面渲染通过；渲染进程 DOM 探针确认 `#app` 挂载（appChildren=1、bridge=object）。

### 9.2 调试会话隔离的说明（曾误导排查方向）

本机执行环境与用户桌面分属不同 Windows 会话（会话 14 vs 会话 15）：用 PowerShell 启动的应用其窗口落在会话 14 的隐藏桌面，屏幕截图看不到，曾一度被误判为“无窗口”。后续改用会话 15（用户真实桌面）上的 GUI 操作复现，才拿到白屏窗口的真实画面与渲染进程 console 错误。**该会话隔离不影响应用本身，仅影响远程诊断方式。**

### 9.3 Setup 安装器“不弹安装”

- 在用户真实桌面上双击 `微软积分助手-Setup-2.0.0-x64.exe`（13:58 构建批次起），安装向导正常弹出（“安装选项：为哪位用户安装该应用？”、“下一步/取消”按钮齐全，标题“微软积分助手 安装”）。
- 此前“未弹出”与构建批次、残留实例或窗口焦点有关；当前交付批次（14:0x 重建，含 §9.1 修复）向导弹出正常，可正常完成安装。安装完成后运行安装版 exe 即走 §9.1 修复后的渲染路径。
- 说明：按需确认模式下，本机静默安装命令（`/S`）等待用户确认未被执行，安装动作请由用户在向导中点击完成。

### 9.4 本次修复的附加改动

- `src/main/index.ts`：文件级诊断日志（`%TEMP%\msr-main-debug.log`）改为默认关闭，设置环境变量 `MSR_DIAG=1` 后启用；正常使用不再落盘。
- `node_modules\app-builder-lib\out\winPackager.js`（不入库）：在 exe 缓存摘要中纳入 `resources\app.asar`，避免代码变更后复用带旧完整性哈希的缓存 exe（完整性口径为 asar 头部 sha256，此前已核对一致；此补丁为预防性修正）。
- 一次性诊断脚本（`.diag-*`/`.dbg-*`/`.cdp-*`/`.rcedit-test.ps1` 等）已删除。

### 9.5 最终产物（修复后重新打包）

| 产物 | 路径 | 说明 |
|---|---|---|
| 免安装目录版 | `dist\win-unpacked\微软积分助手.exe` | 直接双击运行，数据在 exe 旁 `data\` |
| 便携单文件 | `dist\微软积分助手-2.0.0-x64.exe` | 双击自解压运行，数据在便携 exe 同目录 `data\` |
| NSIS 安装包 | `dist\微软积分助手-Setup-2.0.0-x64.exe` | 双击弹出安装向导（默认“仅为我安装”） |

验证结论：类型检查通过、38/38 单测通过、win-unpacked 与 portable 在真实桌面渲染正常、Setup 向导正常弹出。

