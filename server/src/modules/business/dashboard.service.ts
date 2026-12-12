import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma.service';
import { BalanceService, periodSeq } from '../ledger/balance.service';
import { ReportService } from '../report/report.service';
import { fillTrendMonths } from './dashboard-trend';

const r2 = (x: number) => Math.round(x * 100) / 100;

/** 看板缓存(30 秒,key=tenantId) - 单进程内存版 */
const CACHE_TTL_MS = 30_000;
const cache = new Map<number, { ts: number; data: unknown }>();

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
    private readonly reports: ReportService,
  ) {}

  async summary(tenantId: number) {
    const now = new Date();
    // 看板默认展示「最近有记账数据的期间」(演示与真实使用都更直观),无数据时回退当前期间
    const lastActive = await this.prisma.voucher.findFirst({
      where: { tenantId, status: 2 },
      orderBy: { date: 'desc' },
      include: { period: true },
    });
    const cur = await this.reports.resolveSeq(
      tenantId,
      lastActive ? await this.prisma.period.findFirst({ where: { id: lastActive.periodId } }).then((x) => x?.id) : undefined,
    );

    // 资金头寸
    // 看板只用到期末余额(closeDebit/closeCredit),不需要 ytd/range 分解:
    // 仅累计模式实测比完整模式快约 2.7 倍(784ms vs 2110ms,100 万分录)
    const balMap = await this.balance.computeBalances(tenantId, cur.seq, undefined, undefined, {
      cumulativeOnly: true,
    });
    const subjects = await this.balance.subjectsOf(tenantId);
    const cashSubjects = subjects.filter((s) => ['1001', '1002', '1012'].some((c) => s.code.startsWith(c)));
    const cashSubjectIds = new Set(cashSubjects.map((s) => s.id));
    const cash = r2([...balMap.entries()].filter(([sid]) => cashSubjectIds.has(sid)).reduce((a, [, b]) => a + b.closeDebit - b.closeCredit, 0));

    // 往来
    // A40:改 SQL 侧聚合 —— 原先把全部应收/应付单据 findMany 进内存再逐笔汇总,
    // 单据量大时内存与延迟都不可控。口径保持一致:未核销余额 > 0.004 才计入,
    // 逾期按到期日早于今天判定。
    const aggRows = await this.prisma.$queryRawUnsafe<{ ar: string; overdue: string; ap: string }[]>(
      `SELECT
         COALESCE(SUM(CASE WHEN b.type=1 THEN b."amount" - b."writtenOff" ELSE 0 END),0)::text AS ar,
         COALESCE(SUM(CASE WHEN b.type=1 AND b."dueDate" < $2 THEN b."amount" - b."writtenOff" ELSE 0 END),0)::text AS overdue,
         COALESCE(SUM(CASE WHEN b.type=3 THEN b."amount" - b."writtenOff" ELSE 0 END),0)::text AS ap
       FROM "ArapBill" b
       WHERE b."tenantId" = $1 AND b.type IN (1,3)
         AND (b."amount" - b."writtenOff") > 0.004`,
      tenantId,
      now,
    );
    const aggRow = aggRows[0] || { ar: '0', overdue: '0', ap: '0' };
    const arOutstanding = Number(aggRow.ar || 0);
    const arOverdue = Number(aggRow.overdue || 0);
    const apOutstanding = Number(aggRow.ap || 0);

    // 本期利润数字(最近期间)。
    // 原先调用完整 buildReport('IS'),会连带跑年累计发生额聚合与全部 13 行公式,
    // 而看板只用本期区间口径的 4 个值 —— 实测 50 万凭证下这是看板 2.8 秒的主因。
    // 改用只算区间口径的最小路径。
    const snap = await this.reports.incomeSnapshot(tenantId, cur.seq);
    const revenue = snap.revenue;
    const cost = snap.cost;
    const expenses = snap.expenses;
    const netProfit = snap.netProfit;

    // 近12月趋势
    // 期间条件用显式 periodId 列表:在 JOIN 上算 year*12+month 走不了索引,
    // 实测 100 万分录下 983ms;periodId 列表口径显著更快。
    const trendStartSeq = periodSeq(now.getFullYear(), now.getMonth() + 1) - 11;
    const allPeriods = await this.prisma.period.findMany({
      where: { tenantId },
      select: { id: true, year: true, month: true },
    });
    const trendIds = allPeriods
      .filter((x) => x.year * 12 + x.month >= trendStartSeq)
      .map((x) => x.id);
    const trendRows = trendIds.length
      ? await this.prisma.$queryRawUnsafe<{ y: number; m: number; rev: string; exp: string }[]>(
          `SELECT p.year AS y, p.month AS m,
                COALESCE(SUM(CASE WHEN s.category=5 THEN e.credit - e.debit ELSE 0 END),0)::text AS rev,
                COALESCE(SUM(CASE WHEN s.category=6 THEN e.debit - e.credit ELSE 0 END),0)::text AS exp
         FROM "VoucherEntry" e
         JOIN "Voucher" v ON v.id = e."voucherId"
         JOIN "Period" p ON p.id = v."periodId"
         JOIN "Subject" s ON s.id = e."subjectId"
         WHERE v."tenantId"=$1 AND v.status=2 AND s.category IN (5,6)
           AND v."periodId" = ANY($2::int[])
         GROUP BY p.year, p.month
         ORDER BY p.year, p.month`,
          tenantId,
          trendIds,
        )
      : [];
    const trendRaw = trendRows.map((r) => ({
      month: `${r.y}-${String(r.m).padStart(2, '0')}`,
      revenue: r2(Number(r.rev)),
      expense: r2(Number(r.exp)),
      profit: r2(Number(r.rev) - Number(r.exp)),
    }));
    // SQL 只返回有凭证的月份;补零成连续 12 个月,避免折线跨月直连造成误读
    const endSeq = cur.seq;
    const startSeq = endSeq - 11;
    const startYear = Math.floor((startSeq - 1) / 12);
    const startMonth = ((startSeq - 1) % 12) + 1;
    const trend = fillTrendMonths(trendRaw, startYear, startMonth, 12);

    // TOP5 费用科目(本期)
    const expenseSubjects = (await this.balance.subjectsOf(tenantId)).filter((s) => s.isLeaf && s.category === 6);
    const topExpenses = expenseSubjects
      .map((s) => {
        const b = balMap.get(s.id);
        return { name: s.name, amount: b ? r2(b.debit - b.credit) : 0 };
      })
      .filter((x) => x.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 5);

    // 待办统计
    const [pendingVouchers, pendingClaims] = await Promise.all([
      this.prisma.voucher.count({ where: { tenantId, status: 1 } }),
      this.prisma.expenseClaim.count({ where: { tenantId, status: { in: [1, 2, 3, 4] } } }),
    ]);

    return {
      asOf: `${cur.year}-${String(cur.month).padStart(2, '0')}`,
      cashPosition: cash,
      receivable: { outstanding: r2(arOutstanding), overdue: r2(arOverdue) },
      payable: { outstanding: r2(apOutstanding) },
      currentPeriod: { revenue, cost: r2(cost), expenses: r2(expenses), netProfit },
      trend,
      topExpenses,
      todos: { pendingVouchers, pendingClaims },
      // 原先取的是利润表结果的 balanceCheck,而该字段只在 reportCode==='BS' 时才赋值,
      // 所以看板这里一直是 null(死值)。改为直接取资产负债表的试算平衡校验。
      balanceCheck: await (async () => {
        const bs = await this.reports.buildReport(tenantId, 'BS', cur.seq);
        return bs.balanceCheck;
      })(),
    };
  }

  /** 带缓存的 summary(30 秒内直接返回,凭证明细/报销流变更后自动失效) */
  async summaryCached(tenantId: number) {
    const now = Date.now();
    const c = cache.get(tenantId);
    if (c && now - c.ts < CACHE_TTL_MS) return { ...(c.data as object), _cached: true };
    const data = await this.summary(tenantId);
    cache.set(tenantId, { ts: now, data });
    return { ...data, _cached: false };
  }

  /** 主动失效缓存(凭证审核/报销状态变更后调用) */
  static invalidate(tenantId: number) {
    cache.delete(tenantId);
  }
}
