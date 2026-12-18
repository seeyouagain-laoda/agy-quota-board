# Google Antigravity 多账号额度监控台账 (`agy-quota-board`)

> [!IMPORTANT]
> **强烈建议安装美化插件 [`RMvdesi/obsidian-prism`](https://github.com/RMvdesi/obsidian-prism)！**  
> 虽然本看板插件不装美化插件也能手动录入独立运行，但**强烈建议先安装 Obsidian Prism 美化插件**：只有搭配它，才能实现**切换 Google 账号自动建档识别、零额外请求自动同步 5h/周实时配额、自动检测可用模型并识别优惠账号、以及各账号今日 Token 消耗统计**。

> **AI 协同开发说明 (AI-Authored Notice)**  
> 本项目的架构设计、TypeScript/Node.js 核心逻辑、MCP App 前端看板与文档均由 **AI（Google Antigravity / Gemini）** 编写与调试完成。
>
> **实测范围与自改提示**：  
> - 本项目目前已在 Google Antigravity 的 **优惠/合作试用受限账号（日常说的谷歌/Jio 账号，仅开放 Gemini 4 Hydrogen）** 以及 **完整权限 Google AI Pro 个人账号（同时包含全套 Gemini 与 Claude / GPT 配额池）** 下实测通过；**其他订阅档位（如 Ultra / Plus / 纯 Free）、企业团队账号或其他 AI 平台账号均未做过实机账户测试**。  
> - 无论你使用的是否同款账号、或者想新增/魔改功能，**都可以直接把本仓库丢给你的 AI 助手作为参考，让 AI 按你的实际需求修改适配**。

一个**绝对安全、零风控、纯本地**的 Google Antigravity 多账号 **5 小时滚动窗口 + 7 天周额度** 监控看板插件（MCP App）。  
专为拥有多个 Google AI Pro / 优惠试用（Jio）/ Ultra / Free 账号、需要自行对比剩余额度与可用模型范围并合理分配任务的用户设计。

---

## 界面展示

> 以下截图均来自真实运行环境（账号名称与邮箱已做不透明脱敏处理）：

### 多账号额度监控主看板（横向合并 + 账号自动分类 + 归档防误触开关）
支持自动识别 **优惠账号（仅限定模型）** 与 **全模型 Pro 账号**，自动在有 Claude/GPT 配额时**横向并排双组显示**，底部附可收起的 **Google Antigravity 账号分类科普对照表**：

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
- **Gemini 与 Claude / GPT 单卡合并 · 横向并排展示**：
  - 取消独立 Tab 切换，全账号状态一屏对比：仅有 Gemini 额度的账号卡片**只显示 `Gemini` 区块**；一旦账号拥有 `Claude / GPT` 配额（`3p` 组），卡片自动扩展为**左右横向并排两列**（左 `Gemini`、右 `Claude / GPT`），并清晰标明所属模型组徽章与各自可用/冷却状态。
- **多维度账号分类 & 「优惠账号」自动识别**：
  - 优先读取美化插件导出的官方 `userTier`（如 `g1-pro-tier` / `g1-ultra-tier`）、`planInfo`（`planName` / `teamsTier`），并结合 **是否有 5h 滚动窗口** 与 **可用模型白名单指纹** 自动区分 **Free、Google AI Plus、优惠账号（`promo`）、Google AI Pro 正式付费、Google AI Ultra 及团队版**。
  - 仅开放 1~2 个受限模型的账号（例如 Jio 18 个月活动号 / `Pro - Trial` 仅开放 `Gemini 4 Hydrogen`）自动归类为紫色 **`优惠账号`**，并在额度头部注明限定模型（`仅 Gemini 4 Hydrogen`）。
  - **来源渠道标注 & 诊断框**：打开「编辑」可直接查看逐条识别依据（窗口机制、可用模型清单、Claude/GPT 状态、官方字段），并可手工标注 `Jio 合作` / `官网直购` / `学生优惠` / `家庭组` 等来源渠道标签。
- **双窗口实时倒计时、刷新时刻与消耗续航预测（Burn Rate / Runway）**：
  - 实时秒级走字倒计时 + **精确刷新时刻（如 `18:52刷新` / `12-17 09:10`）**，无需心算；
  - 纯本地结合已流逝窗口时间与已消耗比例估算燃速：当预计提前耗尽时标出 **`⚡ 约X耗尽` 预警**，余量充足时标出 **`✓ 可撑到刷新`**，并同步影响推荐评分；
  - 底部提供 **默认收起** 的「Google Antigravity 账号分类规则与额度说明」折叠面板备查。
- **高效调度工具栏与 MCP Apps 双向联动**：
  - 支持 **「排序：默认 / 推荐优先」**、**「只看可用」** 一键筛选、顶部全账号今日净消耗 KPI 汇总，以及 **「发送建议给 AI」**（借助 `@modelcontextprotocol/ext-apps` `sendMessage` 直接发往当前对话，独立视窗下自动降级复制剪贴板）。
- **左侧栏「归档防误触」可视化开关（Windows 适用）**：
  - 顶部带可视滑块开关（`归档防误触：开 / 关`），点击弹出功能介绍并支持切换：隐藏左侧会话列表悬停时极易误触的「归档」快捷图标，同时完整保留 `...` 三点菜单归档入口。
- **左侧栏永久保底入口（适配 Antigravity v2.40.0+）**：
  - Antigravity `v2.40.0+` 将左侧栏原生 `Plugins` 分区挂载在实验开关 `pluginSidebarSection` 下（默认 `false`），可能导致刚启动、切号或折叠后侧边栏找不到「账号额度监控」；配套 `scripts/patch-prism-sidebar-nav.mjs` 可在 `obsidian-prism` 中注入幂等保底入口，**仅在原生入口不可见时自动补出，原生可见时自动去重**。
- **可选联动美化插件 [`RMvdesi/obsidian-prism`](https://github.com/RMvdesi/obsidian-prism)（强烈建议安装）**：
  - 零额外请求原子导出 `prism_snapshot.json`，切号秒识别建档、读取 `telemetry/history-v1/` 今日净新 Token 消耗，并在美化插件升级后提供顶部「一键重连美化插件」。
- **轻量极简界面 + 对话式调度**：
  - 支持侧边栏、全局导航栏全屏打开，或直接在对话中询问 AI：「哪个号还有额度？」「把重任务分给哪个账号？」。

---

## 上游项目引用与致谢

本项目在多账号自动校准与 Token 统计联动能力上引用并适配了以下开源项目的数据结构与设计思路，特此致谢：

1. **[RMvdesi/obsidian-prism](https://github.com/RMvdesi/obsidian-prism)**（GPL-3.0）  
   - Google Antigravity 原生光学 UI 与遥测增强套件。本项目通过对其 `vendor/pulse-dashboard/sidecars/panel/store.mjs` 的轻量只读快照导出桥接（`exportQuotaSnapshotForBoard`），在不增加任何宿主/上游请求的前提下共享当前账号邮箱指纹与 `5h` / `weekly` 实时配额。
2. **[ATtacK030130/antigrative-dashboard](https://github.com/ATtacK030130/antigrative-dashboard)**（MIT）  
   - Obsidian Prism 内嵌遥测面板的上游基础项目，定义了标准化的 `quotaMetrics` 双窗口数据结构与 `history-v1` 会话指标格式。

> 注：本插件自身源码为独立从头编写的 MCP App（MIT 协议），**即使未安装 Obsidian Prism 也可独立运行**（通过看板弹窗或对话指令手动录入/校准各账号水位并自动倒计时）。

---

## 工作原理与核心架构

```mermaid
flowchart LR
    A["Obsidian Prism<br/>(RMvdesi/obsidian-prism)"] -->|"正常刷新时零额外请求<br/>原子导出脱敏快照"| B["prism_snapshot.json<br/>(邮箱指纹 + userTier/planInfo + 模型列表 + 5h/周配额)"]
    A -->|"本地会话 Token 落盘"| C["telemetry/history-v1/<hash>/<br/>(今日净消耗与总 Token)"]
    B --> D["agy-quota-board<br/>MCP Server (dist/server.mjs)"]
    C --> D
    D <-->|"原子持久化读/写"| E["state.json<br/>(多账号历史水位 + 识别分类 + 渠道标注)"]
    D -->|"MCP App (ui://quota-board/app.html)"| F["横向合并看板<br/>(Gemini / Claude 并排 + 识别诊断 + 归档防误触开关)"]
```

### 1. 快照桥接与零额外风控同步
- 当用户同时安装了 `RMvdesi/obsidian-prism` 时，本插件通过在其 `vendor/pulse-dashboard/sidecars/panel/store.mjs` 注入轻量导出函数 `exportQuotaSnapshotForBoard`（纯只读、零额外宿主/上游网络请求），在美化插件每次正常刷新配额时，把当前账号的 `email`、官方 `userTier` / `planInfo`、`modelLabels` 以及 `groups`（`5h` 与 `weekly` 窗口）原子写入 `prism_snapshot.json`。
- **数据防污染保护 (`src/shared/store.ts`)**：当 Antigravity 刚升级或启动瞬间美化插件降级返回全 `0` 且无重置时间的残缺数据时，看板自动拦截丢弃，防止覆盖已有真实水位。
- **跨账号指纹匹配**：使用 `sha256(email)` 与邮箱地址绑定账号档案，切号即时新建档案或切换当前激活归属，互不串号。

### 2. 多维度账号自动分类与识别引擎（`classifyAccountFromSnap`）
Google Antigravity 本身不单独售卖，其配额直接绑定 **Google AI / Google One 订阅**与企业授权。不同账号在后台可访问的模型池和刷新机制差异很大，插件采用 **「官方字段 + 窗口特征 + 可用模型指纹」三层识别**：

1. **官方订阅字段读取（优先级最高）**：当快照捕获到官方 `GetUserStatus` 中的 `userTier.id`（如 `g1-pro-tier`、`g1-ultra-tier`、`g1-plus-tier`、`free-tier`）和 `planInfo`（`planName`、`teamsTier`）时，优先据此区分 **Enterprise/Team 企业号**（排除 Google 内部给所有 Pro 映射的默认 `TEAMS_TIER_PRO` 枚举）与 **Ultra / Plus / Free**。
2. **窗口机制识别**：检查是否存在 `5h` 滚动窗口（`windows["5h"].available === true`）。仅拥有 `weekly` 周额度而无 `5h` 窗口的号自动归入 **Free** 或 **AI Plus**；拥有双窗口的继续进入模型指纹筛选。
3. **可用模型白名单指纹（识别「优惠账号 / 合作试用号」）**：
   - 从配额组 `description`（`Models within this group: ...`）及 `modelLabels`（自动去除 `(High)` / `(Medium)` 等推理档位后缀去重）汇总当前账号真实可用的模型数。
   - **重要规则**：即使官方字段将某些活动/试用账号标为 `Pro - Trial` 或 `g1-pro-tier`，只要其可用模型被锁定在 **1~2 个基础模型**（如仅有 `Gemini 4 Hydrogen`）且未开放 `Claude / GPT` 配额组，系统自动将其识别归类为 **`promo`（优惠账号）**，而不会被官方虚标误判为完整 Pro；一旦将来升级解锁 ≥ 3 个模型，会自动恢复为 **`Pro`**（支持手动固定覆盖 `planManualOverride`）。

#### 关于「来源渠道识别」的能力边界说明
- **能自动识别的**：权限等级（Free / Plus / 优惠受限 / 正式 Pro / Ultra / 团队版）、是否支持 5h 窗口、实际开放的模型白名单与第三方 Claude 池开关状态。
- **客观上无法全自动识别的**：Google 下发给客户端的协议里**不包含具体外部购买或活动渠道商名称**（无法从接口直接区分它是**印度 Jio 运营商 18 个月赠品**、**学生 0 元试用**、**Google One 家庭组**还是**第三方成品号**）。
- **本插件的解法**：在「识别结论」中给出最贴近的特征推断（如「疑似合作优惠或免费试用号：特征吻合 Jio / Pro Trial」），同时在编辑窗口提供可选 **「来源渠道（手工标注）」** 下拉框及完整探测依据列表。

### 3. Google Antigravity 账号分类与额度规则参考

| 账号分类 | 常见来源 / 参考价格 | 额度刷新机制 | 可用模型范围 | 额度特点与超额机制 |
| :--- | :--- | :--- | :--- | :--- |
| **Free（免费个人版）** | `$0 / 月` | **仅 7 天周额度**（用完需等下周重置） | 仅基础模型（如 `Gemini 4 Hydrogen` / Flash 级） | 基础周配额；不支持 AI Credits 超额兜底 |
| **Google AI Plus** | 约 `$4.99–$9.99 / 月`（含部分 0 元入门促销） | **仅 7 天周额度**（Antigravity 内与免费同刷新机制） | 基础模型为主，高阶模型通常锁定 | Antigravity 速率接近 Free 档，主要收益在云盘与常规网页端 |
| **优惠账号（合作 / 试用）** | Jio 合作赠品（如 18 个月活动）、`Pro - Trial` 试用 | **5 小时滚动 + 7 天周额度**双窗口 | **模型被锁池**：仅开放 1~2 个基础模型（如只给 `Gemini 4 Hydrogen`），锁 `Neon` / `Carbon` / `Claude` | 虽标 `Pro - Trial` 但速率上限低于正式直购 Pro，不解锁第三方池 |
| **Google AI Pro（正式付费）** | 约 `$19.99 / 月`（含付费学生折扣版） | **5 小时滚动 + 7 天总上限** | 解锁中高阶 Gemini（`Hydrogen` / `Neon` / `Orchestrator`）及 `Claude Opus / Sonnet 5.5` | 主力开发配额；支持开启 AI Credits 按量超额补差 |
| **Google AI Ultra（5× / 20×）** | 5× 约 `$99.99 / 月` · 20× 约 `$199.99 / 月` | **5 小时滚动 + 7 天总上限** | **全模型旗舰权限**：解锁最高阶 `Gemini 4 Carbon` 及全套 Orchestrator / Claude | 拥有 Pro 的 **5 倍或 20 倍**速率上限 + AI Credits 超额兜底 |
| **企业 / 团队版** | Google Cloud / Gemini Enterprise（约 `$30/席位` 起） | 按组织席位策略或 Cloud 计量 | 由管理员配置模型白名单 | 具备企业审计与组织配额管理能力 |

> **Work Done 动态计量说明**：Google 官方不公开固定请求次数的绝对上限，而是综合 **模型复杂度 + 上下文长度 + 推理深度 + 多文件重构/终端工作量** 实时扣减 `5h` 与周额度；且当 **7 天周额度耗尽时，5h 窗口会暂停回血**直到周重置。

### 4. 单卡横向合并与 MCP App 前端 (`src/ui/`)
- **自适应单/双栏网格 (`quota-groups-dual`)**：前端不再使用多 Tab 割裂查看。所有账号均在同一页面显示；如果某账号的 `claude_gpt` 组有数值，其内部自动切换为双列网格，左边显示蓝标 `Gemini`、右边并排显示琥珀标 `Claude / GPT`，保持各卡片高度一致，只在 `< 340px` 窄侧栏回落单列。
- **单文件打包**：使用 `@modelcontextprotocol/ext-apps` 官方 SDK 配合 `esbuild` 编译成零外链、自包含的 `dist/app.html`（MIME 类型 `text/html;profile=mcp-app`），自动跟随宿主亮/暗主题 CSS 变量。

### 5. 左侧栏「归档防误触」开关与免重启永久守护原理
- **解决痛点**：Antigravity 左侧会话列表鼠标悬停时右侧会出现「归档（Archive）」快捷图标，切换对话时容易手滑误归档；而单纯修改客户端 `app.asar` 在每次 Antigravity 自动更新后会失效。
- **双保险机制**：
  1. **持久化偏好 + 默认开启 (`state.hideSidebarArchive`)**：用户的防误触开关状态会保存在本地 `state.json` 中（默认自动开启），MCP 服务启动时会自动对齐同步。
  2. **Obsidian Prism 实时守护（优先，免重启 · 抗更新）**：通过 `syncArchiveGuard()` 在渲染层直接注入 `#agy-prism-hide-archive-btn` 隐藏悬停图标并保留 `...` 三点菜单归档入口；**即使 Antigravity 客户端自身静默升级替换了 `app.asar`，防误触依然 100% 自动保持开启**，在看板中点击开关可免重启热切换。
  3. **`app.asar` 静态补丁兜底 (`scripts/patch-hide-archive.ps1`)**：未安装美化插件时通过 `dist/preload.js` 注入同样样式并在启动检测到版本覆盖时自动触发重补。

### 6. Antigravity v2.40.0+ 左侧栏「账号额度监控」入口防丢失原理 (`scripts/patch-prism-sidebar-nav.mjs`)
- **为什么新版客户端有时找不到入口**：从 Antigravity `v2.40.0` 起，左侧边栏的独立 `Plugins` 区块（`data-testid="plugins-section"`）改为受前端特性开关 `pluginSidebarSection` 门控，且客户端兜底默认值为 `false`（依赖服务端/实验开关 `enable-plugin-sidebar-section` 下发开启）。一旦该开关未开启、MCP 握手尚在冷启动、或误触折叠/隐藏了插件区，左侧栏中的 `账号额度监控` 按钮就会整块消失。
- **解决原理（零修改客户端核心包 / 零绕过开关）**：
  1. 在 `obsidian-prism` 的工作台增强模块（`host-workbench-enhancer.js`）中注入轻量函数 `syncQuotaBoardNav()`；
  2. 每次同步时检测原生 `[data-testid="plugin-sidebar-mcp-app-item"]` 是否真实可见：**若原生入口不可见或不存在**，自动在 `[data-testid="sidebar-navigation-items"]` 补出外观与主题一致的 **`账号额度监控`** 入口（支持窄栏折叠图标模式及多语言）；**若原生入口正常显示**，自动移除自身，绝不重复渲染；
  3. 点击该按钮时直接调用 `window.history.pushState` 跳转至 Antigravity 原生全局插件视图路由 `/view/mcp-app%2Fagy-quota-board_quota%2Fopen_quota_board`，触发客户端内部路由器无刷新打开完整看板（注：也可随时通过对话直接让 AI 调用 `open_quota_board` 或在无工作区会话的右侧辅助面板 `+ -> Plugins` 中打开）。

---

## 快速安装

### 前置依赖
- Node.js `>= 20`（建议 `>= 22`）
- Google Antigravity 桌面客户端

### 安装步骤

1. 克隆仓库到本地并安装依赖、运行自检与构建：
   ```bash
   git clone https://github.com/seeyouagain-laoda/agy-quota-board.git
   cd agy-quota-board
   npm install
   npm run typecheck
   npm test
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
   - 看板顶部若提示「需要同步桥接」，点击 **「一键重连美化插件」**（或对 AI 说 `重连美化插件桥接`），随后重启一次 Antigravity 即可自动同步所有切号、模型池识别与今日 Token 消耗。

5. **（可选 / Windows）启用左侧栏「归档防误触」开关**：
   - 将 `scripts/patch-hide-archive.ps1` 复制到 `%LOCALAPPDATA%\Programs\Antigravity-Hans\patch-hide-archive.ps1`，即可在看板左上角直接点击 **「归档防误触」** 滑块开关按需开启或关闭。

6. **（可选）修复 Antigravity v2.40.0+ 左侧边栏找不到「账号额度监控」入口**：
   - 若升级 Antigravity 或美化插件后左侧栏入口消失，只需运行一次保底注入脚本（幂等、自动备份，随后运行 `node inject.js` 热注入或重启 Antigravity 生效）：
     ```bash
     node scripts/patch-prism-sidebar-nav.mjs
     node ~/.gemini/config/plugins/obsidian-prism/inject.js
     ```

---

```text
agy-quota-board/
├── plugin.json                        # Antigravity 插件清单与推荐提示词
├── mcp_config.json                    # MCP Server 启动配置
├── build.mjs                          # esbuild 构建脚本（产出 server.mjs 与单文件 app.html）
├── package.json
├── tsconfig.json
├── assets/
│   ├── logo.svg                       # 插件图标
│   └── screenshots/                   # 脱敏项目展示截图
├── scripts/
│   ├── patch-hide-archive.ps1         # Windows 左侧栏悬停归档防误触补丁开关脚本
│   └── patch-prism-sidebar-nav.mjs    # Antigravity v2.40.0+ 左侧栏保底入口幂等注入脚本
├── skills/
│   └── quota-advisor/
│       └── SKILL.md                   # Agent 调度技能指引
├── test/
│   └── store.test.ts                  # 核心分类、窗口刷新、快照防污染与补丁单元测试
└── src/
    ├── shared/
    │   ├── store.ts                   # 状态持久化、窗口计算、三层账号分类引擎、Prism 快照同步与 Token 汇总
    │   └── prism-nav-patch.ts         # 美化插件左侧边栏保底入口检查与自愈实现
    ├── server/index.ts                # MCP Server、Tool/Resource 注册、双项自愈桥接与归档开关逻辑
    └── ui/
        ├── index.html                 # 看板 HTML/CSS 模板（横向双组、亮暗主题与科普折叠面板）
        └── main.ts                    # MCP App 客户端交互、开关弹窗、诊断明细与秒级倒计时
```

---

## 免责声明

- 本项目仅作为本地多账号额度记录与个人任务调度辅助工具，**不提供任何反代理、自动轮询、账号共享或绕过官方限制的功能**。
- 与 `RMvdesi/obsidian-prism` 的联动仅以本地磁盘文件为桥梁读取您自己客户端的展示数据，请遵守 Google Antigravity 服务条款合理使用。
