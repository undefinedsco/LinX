# Xpod → LinX：SuperAgent 三端自举 MVP 需求与交互对齐单

> **归档说明（2026-12-10）**：本文中的 LinX 侧交互与 MVP 需求已全部合并至唯一活跃交互主稿 [`2026-12-10-linx-superagent-interaction-and-mvp-design.md`](./2026-12-10-linx-superagent-interaction-and-mvp-design.md)，本文保留作为 Xpod 侧原始交接输入存档。
> **来源**：`xpod` 仓库（`feat/superagent-handoff-neutral-durable` / PR #360）侧对齐输出，供 `LinX`（`secretary`）会话直接承接前端与交互设计讨论。
> **已读并承接的 LinX 现有基线（本文不重复造轮子，只补增量、边界与待讨论交互）**：
> - [`2026-12-09-linx-superagent-ux-and-interaction-design.md`](./2026-12-09-linx-superagent-ux-and-interaction-design.md)（POA 主对话 × 设备/CLI 直连 × 受控 Swarm × 最小 6 项信息暴露 × 4 张原生卡）
> - [`2026-12-09-xpod-runner-and-linx-runtime-boundary.md`](./2026-12-09-xpod-runner-and-linx-runtime-boundary.md)（调度/执行分离、`xpod-runner` 5 最小单元、Pull + Lease 与安全红线）

---

## 1. 自举 MVP 的真实目标与运行拓扑

本次 MVP 的唯一北极星：**让用户只聊产品、审蓝图、点审批，由第一代 SuperAgent 驱动蜂群把系统自己迭代起来，且全程跑在三台自有设备上**。

| 设备 / 角色 | 运行载体 | 模型 / 授权来源 | 核心职责 |
|---|---|---|---|
| **主脑（SuperAgent / POA）** | Xpod 托管的原生 ACP（`agy acp`） | Google / Antigravity 官方订阅（走第 3 层原生 ACP，合规不导出 token） | 聊产品、维护 Markdown 蓝图、拆单调度蜂群、审查交付 |
| **蜂群（Workers）** | 无头台式机（Mac mini，`workstation`）上的 `pi:pi`（支持按需切 Claude/Codex ACP） | **`deepseek`** / **`hydrogen`** | 独立 worktree 并发编码（`builder`）、独立无偏复核（`verifier`）、只读调研（`scout`） |
| **笔记本（`controller`）** | 免依赖单文件 `xpod` CLI + LinX Web | `.cn` Solid OIDC 登录 | 随身续聊、看态势、批审批、必要时接管轻任务 |
| **手机（iOS / Android / 纯血鸿蒙，`observer`）** | **`linx-web`（`https://linx.undefineds.cn/`）PWA** | `.cn` Solid OIDC（同页 Redirect） | 随时续聊主脑、看蓝图/进度、审真实文件、一键批高风险动作；**绝不**在自举期另做原生 App |

### 必须共同守住的 4 条架构边界（避免过度设计）
1. **蓝图与 Spec 保持普通 Markdown**：存在仓库 `docs/` 或 Pod 普通文件里，**不新增** `@undefineds.co/models` 蓝图 RDF Schema，**不自建** K8s 式 Pod Reconciler；执行态统一复用既有 `Task / Run / Approval / Evidence`。
2. **绝不依赖 Worker LLM 自报状态**：所有运行态（`running / waiting_approval / exited / stale / failed`）与机器门禁证据（`lint / typecheck / test / diff`）均由执行机上的 Xpod 确定性宿主强制写回 Pod；前端只信宿主投影与机器 `Evidence`，不信模型口头自述。
3. **不魔改外部 Agent CLI 的原生会话存储**：`agy` / `claude` / `codex` 继续自管原生会话；Pod 只同步摘出来的关键产物（蓝图、交付物、精炼交接摘要、`Task / Run / Approval / Evidence`）并建立语义 Link，跨设备/换执行器靠关键产物 + Link 平滑续跑。
4. **`superagent` 不作为面向用户的 CLI 一级命令**：面向用户的 CLI 与 Web 文案都避免暴露 `superagent` 这类内部架构词（Xpod 侧将把 `xpod superagent` 隐藏/下沉，LinX 侧延续 `POA / 主对话 / 设备与任务 / Swarm` 的人话体系）。

---

## 2. 本次需要 LinX 侧承接与细化交互的 5 块完整需求

### 需求 A：SuperAgent 主对话 × 蓝图/文件审阅 × 4 层决策漏斗呈现
与现有 `2026-12-09` 设计中的「6 项最小暴露 + 4 张原生卡」直接衔接，但需要补齐以下 **SuperAgent 自举实景交互**：
1. **活蓝图直达与就地修订**：
   - 在主对话或顶部态势条里，能一键打开当前项目的 Markdown 蓝图 / Spec（复用现有 `modules/files` 预览与轻编辑），用户不用去翻文件树找。
2. **角色隔离与独立验收（`builder / verifier / scout`）在卡片上的表达**：
   - Swarm 成员卡与总成果验收卡上，清晰区分「谁写的（`builder`）」和「谁在未看过其思路下独立复核的（`verifier`）」，并直观露出第 1 层确定性门禁结果（`code` 层：类型/单测/边界检查已通过）。
   - **4 层决策漏斗（`code → [jev 预留] → neon → 你`）**：MVP 只呈现 3 层（`code` 确定性门禁标记 + `neon` 主脑审查结论 + `你` 的高风险审批卡）；**高风险动作（删文件/删库、`git push`、部署上线）强制落到用户的审批卡**；第 2 层 `jev` 决策层留到 Phase 2，前端预留可扩展状态徽章位即可，不在 MVP 堆概念。
3. **跨设备主脑切换与恢复反馈**：
   - 当用户从外部工具或另一台设备切入 Xpod 托管的 `agy acp` 会话时，时间线给出清晰轻提示（如 `已载入蓝图与最近 3 项已验证交付物，在 家里 Mac mini 继续`），诚实展示上下文来源。

### 需求 B：无头设备「跨端设备码批准」交互（高频痛点！）
> **真实痛点**：台式机（Mac mini / Linux 工作站）经常无显示器、人不在旁边也连不上远程桌面，不能要求用户装 VNC 或在聊天里发密码来给它登录 Pod。

需要 LinX（及/或 Xpod Account 页）提供一套**手机/笔记本一键批准无头设备**的极简交互：
1. 无头台式机跑 `xpod login --device`（或 `xpod-runner` 首次配对）后，终端输出短链接 + 8 位配对码（如 `XXXX-YYYY`）。
2. 用户在手机（含鸿蒙）或笔记本打开该链接，登录态复用当前 `.cn` Solid 账号，页面只展示 4 项核心信息：
   - 核对 8 位配对码；
   - 设备名称与主机标识（如 `Mac-mini.local`）；
   - 设备角色选择（`执行工作站 workstation` / `移动控制端 controller`）与拟授权工作区目录白名单；
   - 两个明确按钮：**「批准接入」** / **「拒绝」**。
3. 批准后页面给出明确回执（与 `xpod` 暖纸 + 墨紫风格一致），台式机自动轮询拿到设备级凭据并出现在 LinX「设备与任务」列表的在线状态中。

### 需求 C：`linx-web` 移动端体验与 PWA（覆盖 iOS / Android / 纯血鸿蒙）
目前线上 `https://linx.undefineds.cn/` 实测缺少 PWA 元数据与移动端针对性打磨，需要补齐：
1. **标准 PWA 基础设施（`apps/web/`）**：
   - 补 `manifest.webmanifest`（应用名 `LinX`、图标、`display: "standalone"`、暖纸 `#F7F4ED` / 深色 `#1D1B19` `theme_color` 与 `background_color`）；
   - 补 `apple-touch-icon`、`apple-mobile-web-app-capable`、`viewport-fit=cover`；
   - 注册轻量 `Service Worker`（静态壳缓存 + W3C Web Push 接收与点击跳转对应 Thread / Approval）。
2. **纯血鸿蒙（HarmonyOS NEXT / ArkWeb）与国内 WebView 硬约束**：
   - **零 Google 外部资源依赖**（不拉 Google Fonts、不依赖 FCM）；
   - **全页同页 Redirect OIDC + PKCE 登录**（不依赖 `window.open` / `window.opener` 弹窗回传），确保在鸿蒙华为浏览器、ArkWeb 和 Safari 独立 PWA 模式下都不丢登录态；
   - 移动端手势与视口细节：使用 `100dvh`、`env(safe-area-inset-*)`、`overscroll-behavior: none`，修复 iOS / 鸿蒙软键盘弹出遮挡输入框或顶飞顶栏的问题。
3. **窄屏（`< 700px`）交互裁剪（回应 LinX 现有 spec §7 第 2 题）**：
   - 手机默认只围绕 **4 个高频动作**：`看顶部态势条` → `点审批卡拍板` → `点开真实文件/蓝图验收` → `发一句话续聊或远程拉起任务`；
   - 设备资产树与 Swarm 成员列表在窄屏折叠为单层钻取页面，不硬塞多栏抽屉；
   - 断线重连：手机切后台回来自动重连 SSE/WebSocket 并从 Pod 补齐增量事件，不出现假死转圈。

### 需求 D：纯自有系统级通知交互（不绑定企业微信 / 第三方 IM）
产品已明确**放弃企业微信等第三方 IM 推送绑定**，走纯自有系统级通知路线：
1. **iOS PWA & macOS 桌面浏览器 — W3C Web Push**：
   - 在 LinX 设置/首次有后台任务时提供温和引导（iOS 检测到未安装到主屏幕时，给出 2 步图文提示「点 Safari 分享 → 添加到主屏幕，即可接收锁屏审批提醒」）；
   - 开启后将 Push Subscription 存到 Xpod 通知接口，收到待审批/完工/失败推送点击直达对应卡片。
2. **全端（尤其纯血鸿蒙）兜底 — 站内通知收件箱 + 可选邮件通知开关**：
   - 明确接受短期取舍：纯血鸿蒙在做 ArkWeb 原生薄壳（接 HarmonyOS Push Kit）前无可靠息屏 Web Push；
   - 因此 LinX 顶部/底栏的 **站内未读通知角标（待审批优先置顶）** 必须醒目可靠，并提供一个**可选「重要完成/待审批同步发邮件」开关**（后端复用已修通的 Xpod SMTP，鸿蒙自带系统邮箱走华为系统推送可锁屏触达）。

### 需求 E：蜂群视图与单会话控制补充（供与用户讨论敲定）
基于 `2026-12-09` spec §4 & §5，建议你们在讨论交互时一并敲定：
1. **模型档位可视化（克制暴露）**：默认层不露模型 ID，展开层/新建 Swarm 时允许用户在已配置档位中选择角色配比（如 `主力编码: DeepSeek`、`并发/复核: Hydrogen`、`主脑: AGY`）；
2. **「交给 POA 代管（`auto`）」默认策略**（对应现有 spec §7 第 1 题）：建议 POA 自动派出的 Worker 默认 `auto on`，用户手动新建的直连 CLI 会话默认 `auto off`；
3. **手机端审批体验细节**：审批卡在手机端是否需要「滑动/二次确认」防止误触高风险操作（如 `delete / push / deploy`），而普通文件修改支持一键「批准这一次」。

---

## 3. Xpod 侧配合交付的接口清单（两边并行不互卡）

| 阶段 | Xpod 侧交付 | LinX 侧可立即并行推进的部分 |
|---|---|---|
| **Step 1（进行中）** | PR #360 合入 `staging` 并发布 `.cn`（含 D1–D6 中立控制面、同环境切 Harness、`grant-reviewer` 独立复核、`ConfigurableEmailSender` + `503` 修复）；隐藏 `xpod superagent` 顶层命令 | 讨论敲定本文交互细节；直接着手 `linx-web` PWA manifest、窄屏/鸿蒙视口与键盘适配、Redirect OIDC 检查 |
| **Step 2** | 无头设备码授权后端 API（`/device` 签发/批准/轮询）；放开 `TaskService` 跨设备派发 `superagent` 与多 Harness Worker；`deepseek` / `hydrogen` 模型档位 | 实现无头设备「跨端批准页」UI；联调设备资产树（展示 `workstation / controller` 与在线心跳） |
| **Step 3** | `agy acp` 接入 `ChatKit + Task / Run / Approval` 统一 AG-UI 流；提供标准 W3C Web Push 订阅/发送接口与可选邮件通知开关 | 联调手机 `linx-web` 与 `agy acp` 同线程续聊、Swarm 3 分区与审批卡、Web Push 引导与订阅 |

---

## 4. 明确不在本轮 MVP 范围（Phase 2 TODO — 落在「多人 + 多 SuperAgent 群聊」支持）
- **多人 + 多 SuperAgent 群聊中的 Jev / Laya 第 2 层有界决策插件**（`docs/symphony-decision-upgrade.md`）：**Worker 不入群，入群的只有真实人类成员与各自的 SuperAgent（POA）**（后台 Worker 蜂群由各家 SuperAgent 私有调度，仅将结论与交付物 Link 回传群聊）；在群聊场景中接入第 2 层槽位，对接 Xpod `ServerGroupReconcilerService` / `WakeAgentQueue`，负责静默/唤醒判断（人与人聊天时不乱插嘴、按职责精准唤醒对应 SuperAgent）、分诊与防刷屏防循环；
- **多人 + 多 SuperAgent 群聊与审批决策数据飞轮（PyTRIO SDK / Mac mini MLX）**：等 MVP 攒够真实 `Approval + Evidence` 与群内 SuperAgent 唤醒/静默反馈样本后再启；
- **纯血鸿蒙原生 ArkTS + ArkWeb 薄壳（HarmonyOS Push Kit）**：MVP 跑稳后再包壳复载同一套 `linx-web`。
