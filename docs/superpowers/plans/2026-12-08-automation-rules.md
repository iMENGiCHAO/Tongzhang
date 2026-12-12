# 声明式规则引擎实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans or subagent-driven-development. Steps use checkbox tracking.

**Goal:** 建立租户隔离、声明式、可试运行、幂等、有版本与执行历史的规则引擎；首版支持审批超时提醒与定时对账建议两类动作，禁止任意脚本或 SQL。

**Architecture:** 新增 AutomationRule / AutomationRun 模型与 migration；规则定义 JSON 经白名单 schema 纯函数校验（只接受允许的 action 与参数）；时区与期间计算用纯函数；规则服务负责试运行（不写业务）、正式运行（以 ruleVersion+periodKey 幂等）、执行历史落库；REST 全部带 tenantId 与权限。不接调度器 daemon，跑批由现有脚本/手工触发，避免引入进程常驻风险。

**Tech Stack:** NestJS 10、Prisma 6、Node test、Intl IANA 时区、Vue 3.5（后续）。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md` 阶段 3 规则部分。

## Global Constraints

- 规则定义只允许白名单 action：`approval_timeout_reminder`、`reconciliation_suggestion`；参数字段与取值域固定，未知字段一律拒绝。
- 严禁任意脚本、SQL、eval、模板代码执行；定义 JSON 只含纯数据。
- 幂等键 = tenantId + ruleId + version + periodKey；同一键正式运行只产生一次业务效果。
- 时区默认 Asia/Shanghai，必须是合法 IANA 名；自然日/自然月计算，短月取当月最后一日。
- 试运行只返回将影响的单据摘要，不写业务数据、不产生通知、不落 AutomationRun。
- 所有查询与命令带 tenantId；跨账套规则/运行记录返回 404。

## Review Focus

- 规则定义含 `eval(`、`SQL`、`__proto__`、未知 action 或未知字段必须被 schema 拒绝。
- IANA 非法时区、短月（2月）、跨年、UTC 与上海日界差异必须计算正确。
- 同一版本+期间重复正式运行幂等；不同版本允许各自运行一次；试运行绝不落库。
- 跨账套读取/运行他人规则返回 404；运行记录不泄露其它账套信息。
- 执行失败记录错误与重试次数，成功记录输入摘要与结果计数。

### Task 1: 数据模型与迁移

**Files:** Modify `server/prisma/schema.prisma`; create migration SQL.

- [ ] 加 AutomationRule（tenantId、code、name、version、definition Json、enabled、priority、nextRunAt、createdAt）与 AutomationRun（tenantId、ruleId、version、periodKey、status、inputSummary、result、error、retryCount、createdAt）；唯一索引幂等键。
- [ ] prisma generate + 编译通过。
- [ ] 提交。

### Task 2: 声明式 schema 白名单纯函数

**Files:** Create `server/src/modules/automation/rule-schema.ts` + `.test.ts`.
**Interfaces:** `validateRuleDefinition(input: unknown): { ok: true; value: RuleDefinition } | { ok: false; errors: string[] }`。

- [ ] 红测：非法 action、未知字段、eval/SQL 字符串、越界参数、构造原型污染被拒；合法定义通过并规范化。
- [ ] 实现纯函数并跑定向测试。
- [ ] 提交。

### Task 3: 时区与期间计算纯函数

**Files:** Create `server/src/modules/automation/rule-periods.ts` + `.test.ts`.
**Interfaces:** `periodKeyFor(date: Date, tz: string, granularity: 'day'|'month'): string`；`previousPeriodKey(key: string): string`；`isBusinessDayOverdue(dueAt: Date, now: Date, hours: number): boolean`。

- [ ] 红测：非法时区、短月末、跨年、UTC 与上海日界、超时按自然小时。
- [ ] 实现并跑测试。
- [ ] 提交。

### Task 4: 规则服务（试运行/正式运行/幂等/历史）

**Files:** Create `server/src/modules/automation/automation.service.ts` + `.test.ts`.
**Interfaces:** `dryRun(tenantId, ruleId, periodKey)` 返回影响摘要不写库；`run(tenantId, ruleId, periodKey)` 幂等执行并落 AutomationRun；`history(tenantId, ruleId)`；`createRule(tenantId, definition)`。

- [ ] 红测：试运行不落库；重复正式运行幂等；失败记录错误与重试；跨账套规则 404。
- [ ] 实现（首版动作只生成通知建议与对账建议摘要,不自动过账）。
- [ ] 提交。

### Task 5: REST 与模块注册

**Files:** Create `automation.controller.ts`、`automation.module.ts`; modify `app.module.ts`、权限目录.
**Interfaces:** `POST /automation/rules`、`GET /automation/rules`、`POST /automation/rules/:id/dry-run`、`POST /automation/rules/:id/run`、`GET /automation/rules/:id/runs`，@Perm('automation:manage').

- [ ] 红测：跨账套规则 404；权限码目录唯一；非法定义被拒。
- [ ] 实现并跑后端全量。
- [ ] 提交。
