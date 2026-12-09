# Google Antigravity 多账号额度监控台账 (`agy-quota-board`)

> **AI 协同开发说明 (AI-Authored Notice)**  
> 本项目的架构设计、TypeScript/Node.js 核心逻辑、MCP App 前端看板与文档均由 **AI（Google Antigravity / Gemini）** 编写与调试完成。
>
> **实测范围与自改提示**：  
> - 本项目目前**仅在 Google Antigravity 的 Google AI Pro 个人账号（即日常说的谷歌/jio 账号）环境下实际测试通过**；**其他订阅档位（如 Ultra / Plus / Free）、团队账号或其他 AI 平台账号均未做过实测**。  
> - 无论你使用的是否同款账号、或者想新增/魔改功能，**都可以直接把本仓库丢给你的 AI 助手作为参考，让 AI 按你的实际需求修改适配**。
> - **是否必须安装美化插件？不是必须，但【强烈建议安装】[`RMvdesi/obsidian-prism`](https://github.com/RMvdesi/obsidian-prism)！**  
>   本插件虽可独立运行（手动录入余量即可倒计时），但**强烈建议先安装 Obsidian Prism 美化插件**：只有配合它，才能实现**切换 Google 账号时自动识别建档、零额外网络请求自动同步真实 5h/周百分比、以及各账号今日 Token 消耗统计**，使用体验完全是两个级别。

一个**绝对安全、零风控、纯本地**的 Google Antigravity 多账号 **5 小时滚动窗口 + 7 天周额度** 监控看板插件（MCP App）。  
专为拥有多个 Google AI Pro / Ultra / Free 账号、需要自行对比剩余额度并合理分配任务的用户设计。

---

## 界面展示

> 以下截图均来自 Google AI Pro 个人账号真实运行环境（账号名称与邮箱已做脱敏处理）：

### 多账号额度监控主看板
自动记录各账号 5 小时滚动窗口与 7 天周额度、刷新倒计时、今日净 Token 消耗与切换优先推荐：

![多账号额度监控主看板](assets/screenshots/quota-board.png)

### 联动 Obsidian Prism 美化插件效果
配合 `RMvdesi/obsidian-prism` 实时读取 5h/周配额、上下文试管用量与模型选择状态，无额外风控请求：

| 实时上下文试管 & 5h/周配额悬浮窗 | 客户端模型选择器与当前订阅状态 |
| :---: | :---: |
| ![Obsidian Prism 上下文试管弹窗](assets/screenshots/prism-vial.jpg) | ![模型选择器状态](assets/screenshots/model-picker.png) |

---

## 核心特性

- **零风控安全底线**：
  - **不做反代（2API）、不自动切号、不托管 OAuth `refresh_token` / 密码 / Cookie**，完全避免触发官方反滥用风控。
  - 所有台账状态与倒计时均通过原子写入存储在本地 `~/.gemini/antigravity/plugin_data/agy-quota-board/state.json`。
- **双窗口实时倒计时 & 自动重置**：
  - 按账号展示 **5 小时滚动窗口** 与 **7 天周额度** 剩余百分比，实时秒级走字倒计时。
  - 一旦系统时间超过某账号的 `resetAt` 重置点，看板自动将该窗口标记为已刷新回满血，关机重启也不丢失数据。
- **完全独立运行（美化插件非必装）**：
  - **不安装美化插件也能正常使用**：你可以直接在看板界面点击「+ 添加」或通过 AI 对话录入多个账号的剩余百分比与刷新时间，插件会自动完成 5 小时 / 7 天双窗口倒计时、过期满血刷新与任务分配推荐。
- **可选联动美化插件 [`RMvdesi/obsidian-prism`](https://github.com/RMvdesi/obsidian-prism)（装了体验更自动）**：
  - 如果你同时安装了第三方美化插件 **Obsidian Prism**，支持通过无侵入只读快照桥接**零额外请求**自动获取当前登录邮箱与实时配额。
  - **切号自动识别**：当你在 Antigravity 客户端切换登录另一个 Google 账号时，看板自动识别邮箱指纹并建档/切换当前激活账号，同时完整保留之前账号的水位与倒计时。
  - **今日 Token 消耗对比**：读取 Obsidian Prism 本地落盘的会话统计（`telemetry/history-v1/<accountHash>/`），直观展示各账号今日活跃净新 Token（未命中缓存输入 + 输出）与总 Token 消耗。
  - **升级自愈桥接**：当 Obsidian Prism 升级覆盖源码时，看板顶部自动检测并提供「一键重连美化插件」（兼容 `v1.0.8` 与 `v1.0.9+`）。
- **轻量极简界面 + 对话式调度**：
  - 支持在 Antigravity 左侧导航栏全屏打开、右侧辅助窗格打开，或在对话中直接问 AI：「哪个号还有额度？」「把任务分给哪个账号？」。

---

## 上游项目引用与致谢

本项目在多账号自动校准与 Token 统计联动能力上引用并适配了以下开源项目的数据结构与设计思路，特此致谢：

1. **[RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism)**（GPL-3.0）  
   - Google Antigravity 原生光学 UI 与遥测增强套件。本项目通过对其 `vendor/pulse-dashboard/sidecars/panel/store.mjs` 的轻量只读快照导出桥接（`exportQuotaSnapshotForBoard`），在不增加任何宿主/上游请求的前提下共享当前账号邮箱指纹与 `5h` / `weekly` 实时配额。
2. **[ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard)**（MIT）  
   - Obsidian Prism 内嵌遥测面板的上游基础项目，定义了标准化的 `quotaMetrics` 双窗口数据结构与 `history-v1` 会话指标格式。

> 注：本插件自身源码为独立从头编写的 MCP App（MIT 协议），**即使未安装 Obsidian Prism 也可独立运行**（通过看板弹窗或对话指令手动录入/校准各账号水位并自动倒计时）。

---

## 工作原理

```mermaid
flowchart LR
    A["Obsidian Prism<br/>(RMvdesi/obsidian-prism)"] -->|"正常刷新时零额外请求<br/>原子导出脱敏快照"| B["prism_snapshot.json<br/>(当前账号指纹 + 5h/周配额)"]
    A -->|"本地会话 Token 落盘"| C["telemetry/history-v1/<hash>/<br/>(今日净消耗与总 Token)"]
    B --> D["agy-quota-board<br/>MCP Server (dist/server.mjs)"]
    C --> D
    D <-->|"原子持久化读/写"| E["state.json<br/>(多账号历史水位与倒计时)"]
    D -->|"MCP App (ui://quota-board/app.html)"| F["Antigravity 侧边栏 / 全局看板<br/>& AI 对话调度助手"]
```

### 关键实现细节
1. **MCP App 单文件前端 (`src/ui/`)**：使用 `@modelcontextprotocol/ext-apps` 官方 SDK 配合 `esbuild` 编译成零外链、自包含的 `dist/app.html`（MIME 类型 `text/html;profile=mcp-app`），自动跟随 Antigravity 亮/暗主题 CSS 变量，规避沙盒 CSP 限制。
2. **数据防污染保护 (`src/shared/store.ts`)**：当 Antigravity 刚更新或启动瞬间美化插件降级返回全 `0` 且无重置时间的残缺数据时，看板自动拦截丢弃，防止覆盖已有真实水位。
3. **跨账号指纹匹配**：使用 `sha256(email)` 与邮箱地址绑定账号档案，重命名账号昵称后依然能精准匹配不串号。

---

## 快速安装

### 前置依赖
- Node.js `>= 20`（建议 `>= 22`）
- Google Antigravity 桌面客户端

### 安装步骤

1. 克隆仓库到本地并安装依赖、构建产物：
   ```bash
   git clone https://github.com/seeyouagain-laoda/agy-quota-board.git
   cd agy-quota-board
   npm install
   npm run build
   ```

2. 将以下构建后的插件文件复制到 Antigravity 全局插件目录 `~/.gemini/config/plugins/agy-quota-board/`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\agy-quota-board\`）：
   - `plugin.json`
   - `mcp_config.json`
   - `package.json`
   - `assets/logo.svg`
   - `skills/quota-advisor/SKILL.md`
   - `dist/`（含 `server.mjs` 和 `app.html`）
   - `node_modules/`（供 `dist/server.mjs` 加载 `@modelcontextprotocol/sdk` 等运行时依赖）

   > 或者直接将仓库克隆到 `~/.gemini/config/plugins/agy-quota-board/` 后执行 `npm install && npm run build`，Antigravity 会自动热发现插件。

3. 打开 Antigravity 左侧导航栏中的 **「账号额度监控」**（或直接在对话中发送 `打开多账号额度监控看板`）。

4. **（可选）如果你已安装 `RMvdesi/obsidian-prism`**：
   - 看板顶部若提示「需要同步桥接」，点击 **「一键重连美化插件」**（或对 AI 说 `重连美化插件桥接`），随后重启一次 Antigravity 即可自动同步所有切号数据与今日 Token 消耗。

---

## 目录结构

```text
agy-quota-board/
├── plugin.json                  # Antigravity 插件清单与推荐提示词
├── mcp_config.json              # MCP Server 启动配置
├── build.mjs                    # esbuild 构建脚本（产出 server.mjs 与单文件 app.html）
├── package.json
├── tsconfig.json
├── assets/
│   └── logo.svg                 # 插件图标
├── skills/
│   └── quota-advisor/
│       └── SKILL.md             # Agent 调度技能指引
└── src/
    ├── shared/store.ts          # 状态持久化、窗口计算、推荐算法、Prism 快照同步与 Token 汇总
    ├── server/index.ts          # MCP Server、Tool/Resource 注册与自愈桥接逻辑
    └── ui/
        ├── index.html           # 看板 HTML/CSS 模板（支持宿主主题变量与亮暗模式）
        └── main.ts              # MCP App 客户端交互与秒级倒计时渲染
```

---

## 免责声明

- 本项目仅作为本地多账号额度记录与个人任务调度辅助工具，**不提供任何反代理、自动轮询、账号共享或绕过官方限制的功能**。
- 与 `RMvdesi/obsidian-prism` 的联动仅以本地磁盘文件为桥梁读取您自己客户端的展示数据，请遵守 Google Antigravity 服务条款合理使用。
