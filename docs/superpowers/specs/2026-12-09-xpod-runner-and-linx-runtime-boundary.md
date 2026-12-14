# Xpod Runner 最小单元与 LinX 运行时边界设计

> **状态**：演进设计基线（2026-12-10 同步）。本文聚焦 **`LinX <--> Xpod` 互通下的调度/执行拓扑、`xpod-runner` 最小单元与 LinX 既有运行时模块收口**；面向用户的精简交互与三端自举 MVP 方案见配套主稿 [`2026-12-10-linx-superagent-interaction-and-mvp-design.md`](./2026-12-10-linx-superagent-interaction-and-mvp-design.md)。
>
> **上游对齐基线（`xpod` 仓库）**：
> - `origin/staging`：`docs/superagent-architecture.md`、`docs/module-distribution.md`、`docs/inngest-optional-component.md`、`docs/reconciler-wake-runtime.md`
> - `origin/feat/superagent-handoff-neutral-durable`：`docs/superagent-handoff-positive-spec.md`、`docs/superagent-durable-harness-decisions.md`（D1–D6）

---

## 1. 核心架构原则：调度与执行分离

当 SuperAgent 在 `LinX <--> Xpod` 与多台设备之间互通时，必须把 **“全局任务调度”**、**“端侧本地执行”** 与 **“人机交互界面”** 切清：

```mermaid
flowchart TB
    User["用户 (LinX Web / Desktop / Mobile / CLI)"]

    subgraph Pod["Solid Pod 权威层 (唯一事实与文件空间)"]
        State["Chat / Thread / Task / Run / Approval / AutonomyGrant"]
        Deliverables["Spec / Evidence / Report / Pod 原生文件"]
        Control["SuperAgentControl (主脑代次与消息摘要)"]
    end

    subgraph Scheduler["Xpod 服务端 (Cloud 或常驻家用 Edge)"]
        Inngest["全局调度与事件编排\n(定时 / Watchdog / 终态反向唤醒)"]
        Gateway["AI Gateway + Solid / SPARQL + 触发回执签发"]
    end

    subgraph EdgeRunner["端侧轻量 xpod-runner (笔记本 / 工作站)"]
        Store["device.sqlite\n(接单幂等 / 投影发件箱 / 运行中收件箱)"]
        Sandbox["OS 沙盒 + 权限围栏\n(Seatbelt / Bubblewrap / worktree)"]
        Harness["可插拔 Harness Adapter\n(Pi + pi-durable / ACP: Claude Code, Codex, AGY)"]
    end

    User <-->|"AG-UI 流 / 读写 Pod / 共享 Applet"| Pod
    User <-->|"对话 / 审批 / 接管控制"| Scheduler
    Scheduler <-->|"写 waiting_runner 与回执 / 读终态唤醒"| Pod
    Pod -.->|"Solid Notifications / 轻量轮询"| EdgeRunner
    EdgeRunner -->|"1. 校验回执后主动 Claim + Lease"| Scheduler
    EdgeRunner <-->|"2. 读写 device.sqlite 与收件箱"| Store
    Store --> Sandbox --> Harness
    EdgeRunner -->|"3. Outbox 回写产物、Evidence 与审批请求"| Pod
```

### 1.1 三条不可动摇的边界规则

1. **调度必须有在线服务，谁启服务就在谁那里**：
   - **Xpod Cloud**：云端常驻调度（7×24 定时、僵尸 Run Watchdog、Worker 完工反向唤醒 SuperAgent）。
   - **常驻家用主机 / 工作站（Xpod Edge）**：由该在线节点承担全局调度。
   - **单机临时运行 Xpod**：关机或停服务即停止调度（遵守诚实边界：退出界面 ≠ 后台必然续跑）。
2. **Pod 放单与通知，端侧 Pull + Lease 认领**：
   - 笔记本/工作站通常位于 NAT/防火墙后，不依赖云端反连。调度服务将任务写进 Pod（`waiting_runner`，绑定规范目标工作区 `file://<authority>/<path>`），端侧 `xpod-runner` 收到 Solid Notifications（或轻量轮询）后主动认领、续租并在本机拉起 AI CLI 执行。
3. **安全红线：Pod 写权限 ≠ 自动花钱唤醒 AI**：
   - 端侧 `xpod-runner` 绝不因 Pod 出现任意新文件或消息就自动拉起 AI 烧额度；只认领携带**可信服务端签发回执（receipt）**与**不可洗白因果链（`rootTriggerId` + `hopCount` + `visitedAgents`）**的正式 Run。
   - **运行中双向插话（`ask`）**：Pod 仅存控制记录与正文摘要，真实正文经设备鉴权通道直接投递到端侧 `device.sqlite` 收件箱，由原回合中的执行器读信并回复。

---

## 2. 三种用户部署形态（轻 Harness vs 重整套 Xpod）

一台机器上**绝不装两套版本分裂的 `pi` 后端**，同时也不强迫只连云端 Pod 的用户下载整套重型 Xpod 服务端。按场景切分为三档：

| 部署形态 | 适用场景 | 本机实际需要的包 | 体量特征 |
|---|---|---|---|
| **A. 纯云端使用** | Pod 与 SuperAgent 均在 Cloud 或家用主机 | LinX 客户端 + `@undefineds.co/xpod-client` | **极轻**：零 `pi`、零 Pod 服务端 |
| **B. 云 Pod + 本机执行** | Pod 在云端/别处，但要在笔记本/工作站动本机代码库或私有文件 | LinX 客户端 + **轻量 `xpod-runner`** | **轻量**：不含 CSS / PGlite / Comunica / QLever / Inngest |
| **C. 本机托管 Pod（Local / Edge）** | 数据和运行都放在自己机器 | LinX 客户端 + 完整 `xpod`（按需下载 `xpod-css` / `xpod-api` / `xpod-afs`） | **重型底座**：Desktop 优先探测复用本机已有 Xpod，不重复启动 |

---

## 3. `xpod-runner` 的最小单元定义

当前 Xpod 的 `@undefineds.co/xpod-api` 同时打包了 `@electric-sql/pglite`、`@comunica/*`、`inngest`、`pg`、`ioredis`、AI Gateway 与 Pi 执行器；且 Xpod 已在 `docs/inngest-optional-component.md` 中明确将约 97 MB 的 `inngest-cli`（SSPL 许可）改为按需下载的可选组件。

剥离重服务后，**`xpod-runner` 不可再减的最小单元只有 5 个组件**（在 Xpod `origin/feat/superagent-handoff-neutral-durable` 中均已有源码原型）：

| 最小单元组件 | 核心职责 | Xpod 现有源码原型 |
|---|---|---|
| **1. 设备身份与通信桥** | 保存设备配对、`deviceId`、已审核工作区范围与短时窄 scope `xpod_inv_v1` 令牌；与 Pod / Xpod Gateway 通信 | `@undefineds.co/xpod-client`、`RunDevicePairing`、`ApprovedNativeAcpReview` |
| **2. 中立本机持久层（`device.sqlite`）** | 接单幂等与活跃 `attemptId` 追踪；跨 Harness 中立的 `worker_messages` 收件箱；断网指数退避重试的 Pod 投影发件箱 | `LocalRunDispatchStore`、`RunProjectionOutbox`、`LocalStorageLock` |
| **3. 本机 OS 沙盒与权限围栏** | macOS Seatbelt / Linux Bubblewrap 进程隔离、环境变量白名单、目录/worktree 围栏、高危工具调用前暂停冻结工作区并把 `Approval` 写回 Pod | `MacOSSandbox`、`BubblewrapSandbox`、`safe-env`、`AgentPermissionBridge` |
| **4. 统一 Harness Adapter 接口** | 统一启停、中断、收信与回执接口；**同一 Runner 既可跑 Worker，也可在只读沙盒中跑 SuperAgent 主脑** | `LocalAcpRunDevice`（调本机 Claude Code / Codex / AGY）、`LocalPiRunDevice` + `PiDurableHarnessHost` |
| **5. 最小认领与收信入口** | 对接本机 LinX/CLI 直接调用，或向远端调度服务认领 `waiting_runner` Run 并接收运行中提问 | `LocalWorkerMessageTransport` + 规划中的 `/v1/runner/runs/claim` |

### 3.1 明确剔除出 `xpod-runner` 的重组件

- ❌ `xpod-css`（Community Solid Server）
- ❌ `@electric-sql/pglite`、`pg`、`ioredis`
- ❌ `@comunica/*`、QLever、向量与全文索引服务
- ❌ `inngest` 服务端二进制、AI Gateway、OIDC Account IdP
- ❌ 前端 UI（`ui/`、React、Applet）

### 3.2 不装 Inngest，端侧如何可靠管任务？

- **全局编排归服务端**：cron 到期扫描、事件任务物化、僵尸 Run Watchdog、Worker 完工反向唤醒主脑，留在 Pod 所在的 Xpod 服务端（Cloud 或完整 Edge）。
- **单机任务生命周期归 `device.sqlite` + Harness 自身恢复**：
  - **接单与防丢**：每笔接到的 Run 先持久化进 `LocalRunDispatchStore`；进程崩溃重启后扫 SQLite 续跑（Pi 走 `pi-durable` 本地 SQLite 细粒度续跑，ACP 走原生会话恢复）。
  - **状态同步回 Pod**：`RunProjectionOutbox` 作为发件箱，断网指数退避重试，直到状态与 `Evidence` 写回 Pod。
  - **审批暂停与取消**：高危动作写 `Approval` 后挂起，Runner 轮询/订阅 Pod 审批决定与取消信号，不依赖 Inngest 也能暂停、恢复、回滚或取消。
  - **纯单机无 Cloud 场景的基础定时**：内存 timer + `device.sqlite` 跑轻量 inline；真需要持久化工作流引擎时，再走 Xpod 现有的 `InngestComponent` 按需下载。

### 3.3 对多设备、跨 CLI 受控 Swarm 的底座支撑

这套 `调度服务 + Pod 权威层 + 端侧轻量 xpod-runner` 拓扑天然支持跨设备、跨 CLI 的受控 **Swarm**，无需另建第二套编排引擎：

- **跨设备/跨 CLI 混编**：同一父任务（Swarm）下可同时派出分布在不同 `xpod-runner` 设备上的异构成员（如 Mac mini 上的 Codex + MacBook 上的 Claude Code + Cloud 上的只读 Pi Verifier）。
- **单写者与防冲突**：每个成员绑定互不重叠的 `ownedPaths` 或独立 Git worktree（沿用 Xpod Phase 1a 的 409 冲突拦截）。
- **受控协同与防环**：成员间的运行中提问与状态播报沿用 `SuperAgentControl`（Pod 存控制记录与摘要、正文直落端侧 `device.sqlite` 收件箱），并受整组共享的 `CausalChain`（`rootTriggerId`、`hopCount` 上限与总预算熔断）硬约束。
- **与 `auto-mode` 统一权限边界**：当用户对某个 CLI 会话或 Swarm 开启「交给 POA 代管（`auto on`）」时，POA 的代操作与审批放行严格由 Host/服务端按 `AutonomyGrant` 强制求值，彻底取代前端倒计时私自批复。

---

## 4. LinX 既有运行时模块盘点与收口去向

核心原则：**保留浏览器直连轻聊和 CLI 本地运行的产品能力，但收口平行后端实现，不再在 LinX 和 Xpod 里维护两套运行时与同步协议。**

| 模块 | 当前位置与体量（`main` `0.3.42`） | 当前职责 | 演进去向 |
|---|---|---|---|
| **`chatkit-local`** | `apps/web/src/modules/chat/services/chatkit-local/`（~6,632 行：`store.ts` 1,996 行、`service.ts` 2,820 行、`fetch-handler.ts` 678 行） | 搬进浏览器里跑的本地版 ChatKit 服务端：用 `drizzle-solid` 直接读写 Pod、跑模型循环、工具调用、审批与 Matrix 桥接 | **保留“纯浏览器直连标准 Solid Pod 轻聊”产品能力，但做减法瘦身**：Tier 0 轻聊 / 无 Xpod API 外部 Pod 走精简直连；Tier 1/2 SuperAgent 编排与后台 Worker 全部走 Xpod 后端 + AG-UI 流 |
| **`pi-adapter`** | `apps/cli/src/lib/pi-adapter/`（~13,935 行，锁死 `@earendil-works/pi-*@0.78.0`） | 把 `pi-coding-agent` + `pi-tui` 魔改成 LinX 品牌终端壳与运行时（认证、模型桥接、Codex 代理、Pod 工具与审批） | **保留 CLI 能力，但冻结重复后端开发**：逐步剥离旧版 `pi@0.78` 运行时，改为薄外壳调用统一 `xpod-runner`（或连本机 Xpod） |
| **`pod-mirror`** | `apps/cli/src/lib/pi-adapter/pod-mirror.ts`（~1,232 行 + mapping/recovery） | 监听 `pi` 本地 `SessionManager`，单向异步队列把消息/审计/控制态镜像写入 Pod | **保留“CLI 自动同步 Pod”能力，但底层由 `xpod-runner` 跨 Harness 的 `RunProjectionOutbox`（`device.sqlite`）替代**，同步获得双向审批、运行中提问与主脑交接能力 |
| **`symphony` Web 模块** | `apps/web/src/modules/symphony/` | 独立的 worker goal 计划与持久化控制面 | **逐步收敛进 Xpod 共享 `@undefineds.co/tasks` Applet**，不再在 LinX 单独维护平行任务面板 |
| **桌面 Xpod 启动器** | `apps/desktop/src/lib/xpod-launch.ts` | 托管拉起或打包 `@undefineds.co/xpod` | **升级为探测优先 + 按形态拉起**：优先复用本机已有 Xpod，缺失时按用户场景拉起轻量 `xpod-runner` 或完整 `xpod` |

---

## 5. 跨仓互通前置依赖与待拍板决策

### 5.1 必须先对齐的 2 项硬依赖

1. **共享模型与包版本升级**：LinX 当前锁定 `@undefineds.co/models@0.2.54`、`@undefineds.co/extension-sdk@0.1.1`、`@undefineds.co/ai-connections@0.1.0`、`@undefineds.co/xpod@0.3.52`；需升级对齐 Xpod `origin/staging` 基线（`models@0.2.60+` 含 `evidenceResource`/`reportResource`、`extension-sdk@0.1.7`、`shared-ui@0.1.6`、`@undefineds.co/tasks`、`@undefineds.co/xpod-client`）。
2. **授权审批权威统一**：Xpod 规范要求 `Approval` 默认仅本次有效且由 Host `beforeToolCall` 强拦截 `AutonomyGrant`；LinX 现有 `modules/inbox` + `auto-judge` 存在浏览器端倒计时自动批复。共用同一份 Pod `approvalResource` 前必须消除语义冲突。

### 5.2 待拍板决策清单（Runner 与运行时侧）

| 编号 | 决策点 | 备选方案 | 推荐项与理由 |
|---|---|---|---|
| **R1** | **`xpod-runner` 是否默认内置 `Pi`（含 `pi-durable`）？** | A：仅含中立壳 + ACP，`Pi` 作为按需下载插件<br>B：默认内置 `Pi`，同时原生支持 ACP 调外部 CLI | **推荐 B**：剥离 CSS / PGlite / Comunica / QLever / Inngest 后体量已大幅减轻，内置 `Pi` 可让普通用户开箱即用，少一条分发链路 |
| **R2** | **LinX `auto-judge` 倒计时自动审批 vs Xpod “默认仅此一次”如何统一？** | 统一收口为 **Host 4 层权限漏斗**：第 1 层 `code`（高危硬拦截 + 显式 `AutonomyGrant` 白名单）→ 第 2 层 `decision_model`（Phase 2 插件式接入 Jev，对照 Pod 人类审批判例快判低风险灰度操作）→ 第 3 层主脑解释 → 第 4 层人类拍板并沉淀样本 | **已收敛方向**：彻底废除浏览器端倒计时私自批复；MVP 先跑通第 1、3、4 层攒真实样本，Phase 2 接入 Jev 自动判，所有自动放行统一进入可一键反悔的复查区 |
| **R3** | **`linx` CLI 的长期定位？** | A：保留为连 `xpod-runner` 的薄终端交互客户端<br>B：终端开发场景交由 `xpod` CLI + 用户自有 Claude Code / Codex / 原版 Pi，`linx` CLI 逐步退役 | **短期先冻结 `pi-adapter` 后端开发**；按真实 CLI 使用量拍板 A 或 B |
