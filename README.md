# TongzhangBooks 铜账本

面向中小企业的财务管理系统:总账、凭证、报表、应收应付、资金流水、结转看板,一套走完账务闭环。视觉采用自研「账册青」设计系统——青玉主色轴、宣纸亮色、墨玉暗色。

![登录页](docs/screenshots/redesign-jade/login-light.png)

## 功能一览

| 模块 | 能力 |
| --- | --- |
| 总账凭证 | 凭证录入/审核/结账,批量导入(整批单事务,1 万行约 20s),并发防重号(事务级咨询锁) |
| 财务报表 | 资产负债表、利润表、科目余额表;利润表支持同比/环比对比(查询 + XLSX + UI) |
| 结账快照 | 结账物化期间余额快照、反结账自动失效,报表读取走快照基数,50 万凭证容量下秒级响应 |
| 资金管理 | 银行流水安全导入、历史去重、确认匹配对账 |
| 通知中心 | 多租户 REST、未读徽标、深链白名单、业务事件自动通知 |
| 自动化 | 声明式规则引擎:IANA 时区/自然期间调度、幂等执行、干跑与执行历史 |
| AI 助手 | 只读财务问答端点,默认停用、运行时解析供应商、深链解码 |
| 看板 | 12 个月趋势(缺月补零)、最小利润路径聚合、结账/反结账联动失效缓存 |
| 系统 | 备份按真实 pg_dump 格式命名、审批阈值只读规则端点、辅助核算租户隔离 |

## 技术栈

- **前端**:Vue 3 · Element Plus · Pinia · ECharts · Vite
- **后端**:NestJS · Prisma · PostgreSQL
- **测试**:Vitest 单测 + E2E 回归脚本

## 快速开始

```bash
# 安装依赖
pnpm install

# 启动前端(mock 模式,无需后端,端口 5199)
pnpm --dir web dev

# 启动后端(需 PostgreSQL)
pnpm --dir server start:dev
```

mock 模式由 `web/vite-mock-plugin.ts` 在 Vite 层模拟 `/api/v1/*` 后端,开箱即用。

## 演示账号

| 账号 | 密码 | 角色 |
| --- | --- | --- |
| admin | demo1234 | 超级管理员 |
| cfo | demo1234 | 财务总监 |
| zhangsan | demo1234 | 会计 |
| wangwu | demo1234 | 出纳 |
| boss | demo1234 | 老板(只读) |

## 界面预览

| 亮色 | 暗色 |
| --- | --- |
| ![看板-亮](docs/screenshots/redesign-jade/dashboard-light.png) | ![看板-暗](docs/screenshots/redesign-jade/dashboard-dark.png) |
| ![凭证-亮](docs/screenshots/redesign-jade/voucher-light.png) | ![凭证-暗](docs/screenshots/redesign-jade/voucher-dark.png) |

结账页与侧栏收缩态:

![结账](docs/screenshots/redesign-jade/closing-light.png)
![侧栏收缩](docs/screenshots/redesign-jade/voucher-collapsed.png)

## 设计系统:账册青

- **主色轴**:青玉 `#0d7f68` 系,实底白字对比度 6.44:1,全站过 WCAG AA
- **双主题**:宣纸亮色 / 墨玉暗色,语义色(朱砂/鎏金)同步适配
- **排版 v3.1**:表头墨线、纸面贴合、圆角梯度 6-9-14-18、侧栏菜单 40px

## 目录结构

```
web/     Vue 3 前端 + Vite mock 插件
server/  NestJS 后端 + Prisma 迁移
docs/    审计报告、设计稿、界面截图
```
