# 通账可靠性修复与核心 UI v3 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 先修复附件跨账套上传与现金流打印，再落地核心 Quiet Finance UI v3，并以类型、构建、业务回归和浏览器证据证明可用。

**Architecture:** 保持 NestJS/Prisma/Vue/Element Plus 主版本和现有 REST/RBAC 语义不变。安全修复在控制器归属校验边界完成；前端复用现有 `--fm-*` token 和页面组件，按品牌/状态、看板、凭证、报表逐项推进。

**Tech Stack:** TypeScript、NestJS 10、Prisma 6、Vue 3.5、Vite 5、Element Plus 2.9、ECharts 5、Node test、Puppeteer。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md`（已批准）。本计划只实施阶段 0 与阶段 1 的基础范围，不冒充完成银行、票据、规则、通知、AI 或管理报表全部能力。

## Global Constraints

- 不重写框架、不改会计规则、不允许 AI 自动过账；保留现有凭证模板、导入、附件、审核和打印能力。
- 所有资源访问同时约束当前 tenantId；跨账套资源统一表现为 404，不泄露资源是否存在。
- 保留 `--fm-*` 兼容前缀，亮暗主题都可读，支持 `prefers-reduced-motion` 与键盘 focus-visible。
- 先复现再修复；不能用提高 Vite 警告阈值、关闭类型错误或伪造数据让测试通过。
- 在隔离 worktree/功能分支执行；未经用户明确要求不 push、不合并 main、不部署。
- 每项修改需记录实际命令和输出；历史 README 测试徽章不能替代本轮验证。

## Review Focus

- 跨账套附件上传不得写文件或更新附件计数（Task 1 安全测试）。
- 打印正文必须真实进入新窗口，不能把 `undefined` 或整篇 HTML 塞进 `<title>`（Task 2 打印测试）。
- 主题切换必须触发 ECharts 重绘且不能遗留旧坐标颜色（Task 4 浏览器测试）。
- 报表在加载失败时不能清空已展示数据或误报业务空态（Task 3、4 状态测试）。
- 移动凭证必须可以编辑辅助核算和结算字段，不能只把桌面表格换成只读卡片（Task 6 浏览器测试）。

---

### Task 0: 隔离环境与可重复基线

**Files:**
- Create: `.superpowers/sdd/tongzhang-stage0-ui/baseline.md`
- Read: `.github/workflows/ci.yml`, `server/package.json`, `web/package.json`

**Interfaces:**
- Produces: 功能分支、基线提交、依赖状态、可用数据库/端口和后续任务共用的验证命令。

- [ ] **Step 1: 创建隔离工作区**

用 `enter_worktree` 从当前 main 创建 `tongzhang-ui-v3`；未跟踪的 `.planning/`、`docs/specs/` 和 `.gitignore` 保留在原工作区，不擅自提交用户既有修改。新工作区只读取已批准设计的绝对路径，复制需要的规格到分支时明确标注为本次新增。

- [ ] **Step 2: 建立基线并运行测试**

Run: `cd server && pnpm build && pnpm test`，`cd ../web && pnpm build`。若数据库可用，运行现有 E2E 和隔离审计；若不可用，先记录具体连接/服务错误，不通过删库重置用户数据制造绿色结果。

Expected: 记录每条命令的 exit code、测试数量和构建包体。失败按根因分类，未解决前不宣称基线通过。

### Task 1: 附件跨账套上传回归与最小修复

**Files:**
- Modify: `server/scripts/audit-isolation.mjs:84-116`
- Modify: `server/src/modules/ledger/ledger.controller.ts:412-448`

**Interfaces:**
- Consumes: 现有 `CurrentTid()`、`PrismaService.voucher.findFirst`、`AttachmentStore.put`。
- Produces: `uploadAttachment(tenantId, user, id, file)` 在写文件前拒绝非本账套凭证，并保持原成功响应结构。

- [ ] **Step 1: 在隔离审计中新增失败用例**

在租户 A 创建凭证后、清理前，以租户 B token 向 `/vouchers/{vid}/attachments` 发送 multipart 小 PNG；断言响应为 404，再以 A token 查询凭证详情，断言 `attachmentCount=0`、无附件。不要用“接口报错”单独证明修复，因为上传失败也可能留下文件或计数。

- [ ] **Step 2: 运行测试确认漏洞可复现**

Run: `cd server && node scripts/audit-isolation.mjs`。Expected: 新增断言在旧代码上失败，记录实际状态和计数；同时保留原有隔离用例。

- [ ] **Step 3: 实现归属前置校验**

将 `_tenantId` 改为 `tenantId`，在附件计数和 `store.put` 之前以 `{ id, tenantId }` 查找凭证，未找到抛 `NotFoundException('凭证不存在')`。成功路径、附件类型/大小校验和既有下载行为不变。

- [ ] **Step 4: 验证修复与回归**

Run: `cd server && pnpm build && pnpm test && node scripts/audit-isolation.mjs`。Expected: 新增跨账套断言通过，原有测试无回归。

- [ ] **Step 5: 提交**

`git add server/src/modules/ledger/ledger.controller.ts server/scripts/audit-isolation.mjs && git commit -m "fix(security): scope voucher attachment uploads to tenant"`

### Task 2: 现金流量表打印回归与修复

**Files:**
- Create: `web/print-e2e.mjs`
- Modify: `web/src/views/report/CashFlowStatement.vue:217-224`

**Interfaces:**
- Consumes: `printHtml(title: string, bodyHtml: string)`。
- Produces: 可复用的浏览器打印检查，捕获 `window.open` 文档而非真的唤起系统打印。

- [ ] **Step 1: 编写失败浏览器测试**

登录演示账套进入 `/reports/cash-flow`，在页面加载前注入 `window.open` stub，保存传入 HTML，并覆盖 `document.write/close` 和 `window.print` 防止阻塞。点击打印后断言 `<title>现金流量表</title>`，body 含期间、表头与当前行，且不含 `>undefined<`。

- [ ] **Step 2: 运行测试确认旧代码失败**

Run: `cd web && node print-e2e.mjs`。Expected: 断言 body/undefined 失败，记录输出。

- [ ] **Step 3: 最小修复调用参数**

把打印表题作为第一个参数 `现金流量表`，把 style/head/table 组合为第二个参数；不改变报表查询、导出或打印行口径。

- [ ] **Step 4: 验证**

Run: `cd web && node print-e2e.mjs && pnpm build`。Expected: 打印断言通过、构建 exit 0。

- [ ] **Step 5: 提交**

`git add web/src/views/report/CashFlowStatement.vue web/print-e2e.mjs && git commit -m "fix(report): render cash flow print body"`

### Task 3: 类型门禁、品牌、暗色和可访问基线

**Files:**
- Modify: `web/package.json`, `web/pnpm-lock.yaml`, `web/tsconfig.json`
- Create: `web/tsconfig.strict.json`, `web/src/env.d.ts`
- Modify: `.github/workflows/ci.yml:45-49,95-102,118-130`
- Modify: `web/src/main.ts`, `web/src/style.css`, `web/src/layout/MainLayout.vue`, `web/src/views/Login.vue`, `web/src/components/ThemeToggle.vue`
- Create: `web/theme-e2e.mjs`

**Interfaces:**
- Produces: `pnpm typecheck`（历史配置基线）和 `pnpm typecheck:strict`（本批修改文件与共享模块），不一次性打开全仓 strict。

- [ ] **Step 1: 先建立失败类型门禁**

安装与 Vue 3.5/TS5.7 兼容的 `vue-tsc`，添加脚本并运行。为 `.vue` 增加声明；strict overlay 覆盖本批共享组件/页面。Expected: 记录真实历史/新增错误，不用 any 或关闭检查掩盖。

- [ ] **Step 2: 添加品牌/可访问性浏览器失败检查**

断言桌面和移动抽屉均为“通账 Tongzhang Books”，登录移动品牌一致；无“智云 · 财务”、99.9% 和空 `javascript:` 链接；用户名/密码具有持久 label；模拟 `prefers-reduced-motion: reduce` 后背景动画为 `none`。

- [ ] **Step 3: 实现最小共享修改**

统一品牌、移除无依据营销数字和空协议链接，登录字段增加 label；登录可点击 div 改 button/RouterLink 或补键盘语义。接入 Element Plus 官方 dark vars 并明确自有 token 顺序，补 focus-visible/reduced-motion；主题切换派发统一 `fm:theme-changed` 自定义事件供图表复用。

- [ ] **Step 4: CI 与验证**

移除三处首次 `pnpm install --frozen-lockfile || true` 容错；CI 增加 typecheck/strict。Run: `cd web && pnpm typecheck && pnpm typecheck:strict && pnpm build && node theme-e2e.mjs`。Expected: 命令 exit 0，品牌/动画断言通过。

- [ ] **Step 5: 提交**

`git add .github/workflows/ci.yml web && git commit -m "feat(ui): establish quiet finance accessibility baseline"`

### Task 4: 经营看板层级与可恢复状态

**Files:**
- Modify: `web/src/views/Dashboard.vue`, `web/src/views/Dashboard.vue` 的 scoped style
- Create: `web/dashboard-e2e.mjs`
- Modify: `web/vite.config.ts`（仅在包体分析证明需要时）

**Interfaces:**
- Consumes: 现有 `dashboardSummary` 数据和 Task 3 `fm:theme-changed` 事件。
- Produces: 四个一致语义的 KPI、趋势+待办主工作区、可恢复错误态与主题响应式图表；不虚构项目/部门利润。

- [ ] **Step 1: 添加失败状态和布局测试**

拦截 summary 请求分别模拟失败/空数据/成功；断言错误与业务空态不同、失败有重试、局部失败不清空已有成功数据。桌面 KPI 为 4 张一行；主题切换后 ECharts option 的 axis/legend/tooltip 使用暗色 token。

- [ ] **Step 2: 重构 Dashboard 信息层级**

将页面顺序设为期间/主操作 → 统一 KPI → 趋势+待办 → 次级费用；营销/教学区改可收起并持久化。去掉 pastel 多色 KPI 和无依据“盈利状态良好”，保留真实指标和权限深链。

- [ ] **Step 3: 修复图表主题和错误恢复**

使用 `ref(false)` 和事件更新 `isDark`，切换时重新 setOption；请求失败使用独立 `error`，保留旧数据并允许 retry。ECharts 改按需模块引入，记录 bundle 前后差异。

- [ ] **Step 4: 验证**

Run: `cd web && pnpm typecheck:strict && pnpm build && node dashboard-e2e.mjs`。Expected: 四种状态、主题和布局断言通过，bundle 不超过 Task 0 基线预算。

- [ ] **Step 5: 提交**

`git add web && git commit -m "feat(dashboard): prioritize financial work and recoverable states"`

### Task 5: 凭证列表密度与操作分层

**Files:**
- Modify: `web/src/views/voucher/VoucherList.vue:43-169` 及样式
- Create: `web/voucher-list-v3-e2e.mjs`

**Interfaces:**
- Consumes: 现有 submit/edit/remove/void/audit/redFlush/copy/print 方法和权限。
- Produces: 每行一个主操作 + “更多”菜单；保存筛选到当前用户 localStorage，不更改 API。

- [ ] **Step 1: 添加失败交互测试**

断言日期/凭证号不换行、金额右对齐；草稿主操作后其他编辑/删除/作废进入更多；已记账打印保留主路径，红冲在危险分组；筛选可保存、刷新恢复、重置清除。

- [ ] **Step 2: 实现操作与筛选改造**

使用 el-dropdown 承载次要/危险操作并复用原方法；加可访问筛选名称和保存视图控件。不得削弱制审分离、反审核/红冲确认和权限隐藏。

- [ ] **Step 3: 验证并提交**

Run: `cd web && pnpm typecheck:strict && pnpm build && node voucher-list-v3-e2e.mjs`。Expected: 所有原操作仍可触发且新布局断言通过。

`git add web && git commit -m "feat(vouchers): streamline dense voucher workflows"`

### Task 6: 凭证编辑桌面可用性与移动分录

**Files:**
- Modify: `web/src/views/voucher/VoucherEdit.vue:46-206` 及附件/样式
- Create: `web/voucher-edit-v3-e2e.mjs`

**Interfaces:**
- Consumes: 同一个 `entries` 行模型、`addRow/removeRow/onSubjectChange/onDebitChange/onCreditChange/save`。
- Produces: 桌面分录+附件侧栏，移动端可编辑分录卡片和固定底部平衡/保存区；复用同一保存与校验逻辑。

- [ ] **Step 1: 添加失败浏览器测试**

在 1280/1440 检查结算方式和操作列可见/可滚动，无页面级横向溢出；375px 编辑摘要、末级科目、借/贷、辅助核算、结算方式、附件，新增/删除分录，保持差额可见并完成保存。

- [ ] **Step 2: 实现双呈现单模型**

桌面为 minmax 分录区+附件侧栏，附件不再落在总平衡条之后；移动卡片只复用 `entries`，不得复制局部行模型或变成只读摘要。窄屏合计/保存不遮挡最后一行，保存失败在当前视口可见。

- [ ] **Step 3: 验证并提交**

Run: `cd web && pnpm typecheck:strict && pnpm build && node voucher-edit-v3-e2e.mjs && node attachment-e2e.mjs`。Expected: 桌面/移动交互和既有附件流程通过。

`git add web && git commit -m "feat(vouchers): make entry editing responsive and complete"`

### Task 7: 资产负债表状态与期间上下文

**Files:**
- Modify: `web/src/views/report/BalanceSheet.vue:36-82,123-172`
- Create: `web/report-state-e2e.mjs`

**Interfaces:**
- Produces: 加载、未选择期间、业务空数据、失败、无权限独立状态；不擅自切换期间或伪造对比数据。

- [ ] **Step 1: 编写失败状态测试**

模拟已选期间空数据，断言文案为“该期间暂无业务数据”而非“请选择期间”；提供去录入凭证、重新查询动作。失败保留上次成功数据/明确无数据错误，期间切换不发送空 periodId。

- [ ] **Step 2: 实现最小状态机**

维护 `error`、`loadedPeriodId` 和权限错误识别；请求成功/失败分别更新，不用 catch 空处理。动作只路由或重试，期间对比另列后续任务。

- [ ] **Step 3: 验证并提交**

Run: `cd web && pnpm typecheck:strict && pnpm build && node report-state-e2e.mjs && node print-e2e.mjs`。Expected: 状态与打印回归通过。

`git add web && git commit -m "fix(reports): distinguish balance sheet data states"`

### Task 8: 全批验证、文档和最终审查

**Files:**
- Modify: `README.md`, `docs/验收报告.md`, `docs/screenshots/*.png`
- Create: `.superpowers/sdd/tongzhang-stage0-ui/final-verification.md`

**Interfaces:**
- Produces: 可审查 diff、真实验证输出、375/768/1440 亮暗截图、剩余阶段 2–4 清单。

- [ ] **Step 1: 全量验证**

Run: `cd server && pnpm build && pnpm test && CI=true pnpm e2e && node scripts/audit-isolation.mjs`；`cd ../web && pnpm typecheck && pnpm typecheck:strict && pnpm build`，以及本批新增浏览器测试和既有 smoke/attachment/voucher 测试。

- [ ] **Step 2: 浏览器人工验收**

核心页在 375/768/1440 与亮暗主题检查截图、控制台、横向溢出、键盘路径；真实保存和打印用测试账套，不修改生产数据。

- [ ] **Step 3: 更新文档并独立审查**

README/验收报告只写实际通过项；重新截取品牌一致页面。派新 reviewer 检查全分支与已批准规格，Critical/Important 问题修复并复测后再交付。

- [ ] **Step 4: 提交**

`git add README.md docs web && git commit -m "docs: record stage zero and ui v3 verification"`。未经用户明确要求不合并、不推送。

## Plan Self-Review

- 规格覆盖：可靠性、核心 UI、类型/CI、亮暗/可访问和验证有任务；银行/票据/规则/通知/管理报表/AI 明确留作后续子计划，避免本批任务依赖未完成接口。
- 接口一致：凭证移动/桌面共用 entries 与原保存；主题使用唯一 `fm:theme-changed`；附件仍返回原 Attachment 结构。
- 输入边界：跨账套写、打印、失败/空态、主题、移动编辑和恢复均有具体测试归属。
- 范围克制：没有把后续通知、项目/部门汇总或自动化伪造成阶段 1 已完成。
- 实施方式：采用隔离 worktree + 每项独立实现/审查，根代理协调、验证和集成；用户已明确要求连续推进，不再逐项询问。
