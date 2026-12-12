# 银行流水安全导入与人工确认匹配实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans or subagent-driven-development. Steps use checkbox tracking.

**Goal:** 在现有资金管理页交付可重复导入的标准 CSV 流水，以及方向正确、一对一、可预览并由用户确认的银行勾兑。

**Architecture:** 复用 StatementLine、BankAccount、VoucherEntry 和现有 REST/RBAC，不新增凭证写入路径。CSV 解析与匹配候选计算使用纯函数；预览不落库，确认时才更新 StatementLine。旧 auto-match API 保留但复用同一安全规则。

**Tech Stack:** NestJS 10、Prisma 6、Vue 3.5、Node test、Puppeteer。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md` 阶段 2 的银行收件箱部分。

## Global Constraints

- 不自动创建/审核凭证，不做银企直连，不将高置信候选当成已勾兑。
- 所有行、候选分录、账户均限当前 tenantId；金额绝对值相同还不够，收支方向必须一致，日期差不超过 3 天。
- 同一凭证分录最多被一条流水使用；只有唯一候选才进入建议，歧义与无候选保持未匹配。
- 标准 CSV 首列为日期、第二列为带符号金额、第三列为摘要；支持中文/英文表头、引号内逗号与双引号转义，最多 10000 行。
- 重复导入按 tenantId+accountId+date+amount+memo 去重；非法行整批拒绝，不能半批静默写入。

## Review Focus

- 引号内逗号、CRLF、非法日期、非有限金额、两位以上小数和超行数必须明确处理。
- 同额反方向、同额多候选、重复流水和已被其他流水占用的分录不得误配。
- 手工确认必须重新校验租户、账户科目、金额方向、日期及分录占用，不能信任预览结果。
- 页面预览只是建议，确认前刷新调节表不得出现 matchedEntryId。

### Task 1: CSV 解析与幂等导入

**Files:** Create `server/src/modules/business/bank-statement.ts` and `.test.ts`; modify `fund.service.ts` importStatement.  
**Interfaces:** `parseStatementCsv(csv: string): ParsedStatementRow[]`，行含 `date: Date`、`amount: number`、`memo: string`、`rowNo: number`。

- [ ] 先写表头、引号、非法日期/金额、重复与 10000 行上限测试并看到预期失败。
- [ ] 实现解析与导入去重，返回 `{ imported: number; duplicates: number }`；运行定向测试和后端全量测试。

### Task 2: 唯一候选预览与安全确认

**Files:** Create `bank-reconciliation.ts` and `.test.ts`; modify `fund.service.ts`, `business.controller.ts`, `business.module.ts` only if needed.  
**Interfaces:** `buildMatchPreview(lines, journals, usedEntryIds)` 返回每行 `suggestedEntryId`、`candidates`、`reason`；`matchPreview(tenantId, accountId)` 不落库；`manualMatch(tenantId,lineId,entryId)` 确认。

- [ ] 红测覆盖反方向、±3 天外、多候选、重复分录、跨账套和已占用分录。
- [ ] 实现确定性的唯一候选分配与确认时原子占用；旧 autoMatch 复用相同候选并保留返回 `{ matched }`。
- [ ] 新增 `POST /fund/reconciliations/match-preview`，定向测试与全量回归。

### Task 3: 资金页预览—确认工作流

**Files:** Modify `web/src/api/modules.ts`, `web/src/views/fund/FundManage.vue`; create `web/bank-inbox-e2e.mjs`.  
**Interfaces:** `fundMatchPreview(accountId)` 与 `fundManualMatch(lineId,entryId)`；导入结果显示新增/重复计数。

- [ ] 浏览器先验证预览不落库、歧义不可确认、唯一候选可确认、重复导入提示、375px 无页面横向溢出。
- [ ] 实现队列/候选对话框与人工确认；确认后刷新余额调节表。
- [ ] 跑新浏览器测试和既有七步全量验证，记录剩余 OCR/Excel 原生文件边界。
