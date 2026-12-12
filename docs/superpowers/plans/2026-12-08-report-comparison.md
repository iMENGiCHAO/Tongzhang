# 管理报表对比实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans. Steps use checkbox tracking.

**Goal:** 在利润表与资产负债表上提供上期、去年同期、同比/环比、差异额与差异率，页面与导出使用同一口径。

**Architecture:** 纯函数接收两个 buildReport 结果并按 rowKey 对齐，计算对比列；服务端在现有 report controller 增加 compare 查询参数并复用 buildReport，不复制公式；前端在利润表新增可切换的对比列。资产负债表先只做服务端与测试，页面后续跟进。

**Tech Stack:** NestJS 10、Node test、Vue 3.5、Puppeteer。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md` 阶段 3 报表部分。

## Global Constraints

- 复用 buildReport 与现有期间序号；对比期不存在或无数据时返回空对比，不伪造为 0。
- 同比=去年同期、环比=上一期；差异额=本期-对比期；差异率=差异额/|对比期|，对比期为 0 时差异率为 null（页面显示“—”），不能除零。
- 所有查询、导出与页面均带 tenantId 与 report:view 权限；跨账套不可读。
- 对比列不改变原有 periodValue/ytdValue 与试算平衡结果，不看旧截图断言。

## Review Focus

- 对比期缺月、无账套数据和两种报表的组合行都必须按 rowKey 对齐，不串行。
- 对比期为 0、负数、极小值与金额为 null 时差异率不能是 Infinity/NaN，也不能显示 0% 误导。
- 导出 xlsx 与页面使用同一 comparison 结果，不能页面有差异而导出仍旧表。
- 报表状态：未选期间、无业务、失败、无权限四类状态在对比开启后仍可区分。
- 移动端对比列不能让页面横向溢出，优先折叠到详情。

### Task 1: 报表对比纯函数

**Files:** Create `server/src/modules/report/report-comparison.ts` and `.test.ts`.
**Interfaces:** `compareReports(current, previous, options)` → `{ rows: { rowKey, current, previous, diff, rate }[], summary }`。

- [ ] 红测：rowKey 对齐、缺行补空、0/负/极小值、无数据、试算平衡不改写。
- [ ] 实现纯函数并运行定向测试与后端全量测试。
- [ ] 提交。

### Task 2: 服务端对比查询与导出复用

**Files:** Modify `server/src/modules/report/report.controller.ts`, `report.service.ts`（如需 helper）。
**Interfaces:** 新增 `GET /reports/income?compare=yoy|mom` 与 `GET /reports/balance-sheet?compare=yoy|mom` 返回 `{ ...data, comparison }`；导出使用同一结果。

- [ ] 红测：compare 参数非法/越权/跨账套期间被拒；yoy/mom 期间序号正确。
- [ ] 实现对比期解析与组合，xlsx 使用同一 comparison。
- [ ] 提交。

### Task 3: 利润表页面对比交互

**Files:** Modify `web/src/api/modules.ts`, `web/src/views/report/IncomeStatement.vue`; create `web/report-comparison-e2e.mjs`.
**Interfaces:** `reportIncome(periodId, compare)` 返回带 comparison；页面切换“不对比/同比/环比”。

- [ ] 红测：对比列显示、0 基数显示“—”、导出带同一口径、375px 无横向溢出、四类状态不回归。
- [ ] 实现 UI 并复跑既有 report-state / print 回归。
- [ ] 提交。
