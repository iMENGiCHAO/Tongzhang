# 受控 AI 副驾实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans or subagent-driven-development.

**Goal:** 交付可禁用、租户隔离、引用可追溯、无法确定时明确拒答的产品内 AI 副驾骨架；Provider 未配置时隐藏入口且不影响任何财务功能。

**Architecture:** Provider 抽象接口 + 环境变量开关；未配置时 `GET /ai/status` 返回 disabled，所有 AI 端点返回 503 明确原因。只读意图解析复用 MCP 的只读查询能力，不新增写路径。每个回答强制携带数据期间、引用单据/报表与可追溯深链；证据不足时返回明确的「无法确定」。固定问题集作为自动化评估，验证权限隔离、引用正确性、拒答与禁用状态。

**Tech Stack:** NestJS 10、Node test、zod（已有）、可替换 Provider 适配器。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md` 阶段 4。

## Global Constraints

- Provider 未配置时：`/ai/status` = disabled，其余 AI 端点 503，前端隐藏入口；其他财务功能不受影响。
- 浏览器永不接触模型密钥或数据库；所有调用经服务端，带 tenantId + RBAC。
- 回答必须包含 periodKey、citations（单据/报表 + 深链）；无证据必须返回 answer=null 与 reason=insufficient_evidence，不允许编造。
- 只读：不得产生凭证写入；任何建议都不得自动过账。
- 固定问题集必须覆盖：跨账套不可见、无权限拒答、引用可追溯、证据不足拒答、禁用状态。

## Review Focus

- 未配置 Provider 时是否真的禁用而非静默返回空字符串。
- 引用是否来自本租户真实数据；深链是否走白名单。
- 证据不足是否明确拒答而不是编造数字。
- 密钥是否可能出现在响应、日志或前端。
- 只读边界：是否有任何路径能借 AI 写入。

### Task 1: Provider 适配器与状态端点

**Files:** Create `server/src/modules/ai/ai-provider.ts` + `.test.ts`; `ai.controller.ts`; `ai.module.ts`; modify `app.module.ts`、`.env.example`。
**Interfaces:** `resolveAiProvider(env)` → `{ enabled: boolean; reason?: string; name?: string }`；`GET /ai/status`。

- [ ] 红测：无配置 → disabled 且 reason 明确；有配置 → enabled；非法配置 → disabled 且不泄露密钥。
- [ ] 实现并跑测试。
- [ ] 提交。

### Task 2: 回答契约与证据校验纯函数

**Files:** Create `ai-answer.ts` + `.test.ts`。
**Interfaces:** `validateAnswer(input)` → 合法回答（含 periodKey、citations、answer）或 `{ ok:false, reason:'insufficient_evidence' }`。

- [ ] 红测：缺 periodKey/缺 citations/空 answer 一律拒答；深链非白名单拒答；含密钥字样拒答。
- [ ] 实现纯函数并测试。
- [ ] 提交。

### Task 3: 只读问答端点

**Files:** Modify `ai.controller.ts`、`ai.service.ts`；`.test.ts`。
**Interfaces:** `POST /ai/ask`，@Perm('ai:query')，返回 `{ answer, periodKey, citations }` 或拒答。

- [ ] 红测：未配置 503；无权限 403；只读（不产生凭证）；跨账套不可见。
- [ ] 实现并跑后端全量。
- [ ] 提交。

### Task 4: 固定问题集评估脚本

**Files:** Create `server/scripts/ai-eval.mjs`。

- [ ] 覆盖禁用、无权限、引用正确、证据不足拒答四类；输出逐项结果与退出码。
- [ ] 在隔离库跑一次并记录真实输出。
- [ ] 提交。
