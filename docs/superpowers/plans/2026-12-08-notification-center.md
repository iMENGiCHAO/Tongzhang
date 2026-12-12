# 通知补件中心实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use executing-plans or subagent-driven-development. Steps use checkbox tracking.

**Goal:** 建立按账套+用户隔离的通知中心：未读/已读、深链、责任人、截止时间、催办/补件记录，并从看板待办进入具体单据；通知只发给有对应单据权限的用户。

**Architecture:** 新增 Notification Prisma 模型与 migration；通知服务纯函数负责权限过滤与深链白名单校验；独立 NotificationModule/Controller 提供 REST；前端通知页与 MainLayout 未读角标复用现有路由。不删除通知历史，催办/补件以追加记录表达。

**Tech Stack:** NestJS 10、Prisma 6、Vue 3.5、Node test、Puppeteer。

**Spec:** `docs/specs/2026-12-03-tongzhang-sme-efficiency-design.md` 阶段 3 通知部分。

## Global Constraints

- Notification 字段：tenantId、userId、type、title、body、deepLink、entityType、entityId、assigneeId、dueAt、readAt、createdAt。
- 列表与已读操作必须同时约束 tenantId + userId；跨账套或他人通知返回 404，不泄露存在性。
- 深链只允许白名单路由（/vouchers、/expense/approve、/arap、/fund、/reports/...），非法深链落库时拒绝。
- 通知只发给对该 entityType 有对应权限的用户；派发纯函数接收用户权限集合并过滤。
- 新增权限码 notification:view 加入权限目录与预置角色；不另建孤立聊天系统。

## Review Focus

- 跨账套/跨用户读取与标记已读是否被拒；深链白名单是否阻断 javascript:/外链/非法路由。
- 权限过滤是否按 entityType 精确匹配，而非给所有用户群发。
- 已读是否幂等、是否只能由接收人操作；通知历史是否只追加不删除。
- 未读角标数量是否与列表一致，深链点击后是否跳到有权限的页面（无权限时不跳并提示）。
- 375px 通知列表是否完整显示标题、时间、未读状态和操作按钮。

### Task 1: 数据模型与权限目录

**Files:** Modify `server/prisma/schema.prisma`; create `server/prisma/migrations/20261208210000_add_notifications/migration.sql`; modify `server/src/constants/master-data.ts`.

- [ ] 红测：权限目录含 notification:view 且无重复；预置角色授予合理用户。
- [ ] 加 Notification 模型与索引 @@index([tenantId,userId,readAt])，生成 migration SQL。
- [ ] 提交。

### Task 2: 通知服务纯函数（权限过滤与深链校验）

**Files:** Create `server/src/modules/notification/notification-rules.ts` + `.test.ts`.
**Interfaces:** `isDeepLinkAllowed(link: string): boolean`；`filterRecipients(candidates, entityType, hasPerm): Recipient[]`。

- [ ] 红测：javascript:/http 外链/未知路由被拒；entityType 权限映射精确；无权限用户被过滤。
- [ ] 实现纯函数并跑定向测试。
- [ ] 提交。

### Task 3: 通知 REST 与租户隔离

**Files:** Create `server/src/modules/notification/notification.module.ts`, `notification.service.ts`, `notification.controller.ts`, `.test.ts`; modify `app.module.ts`.
**Interfaces:** `GET /notifications`、```GET /notifications/unread-count```、`POST /notifications/:id/read`；全部 @Perm('notification:view') + @CurrentTid + @CurrentUser。

- [ ] 红测：跨账套/跨用户列表与已读返回 404；已读幂等；unread-count 与列表一致。
- [ ] 实现服务与控制器，注册模块。
- [ ] 提交。

### Task 4: 前端通知页与未读角标

**Files:** Create `web/src/views/notification/NotificationCenter.vue`; modify `web/src/api/modules.ts`, `web/src/router/index.ts`, `web/src/layout/MainLayout.vue`; create `web/notification-e2e.mjs`.

- [ ] 红测：浏览器验证未读/已读、深链跳转、跨账套不可见、375px 无溢出、标题时间状态完整。
- [ ] 实现页面与角标，跑全量回归。
- [ ] 提交。
