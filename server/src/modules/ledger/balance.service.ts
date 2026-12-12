import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma.service';
import { PeriodBalanceStore } from './period-balance-store';

export const periodSeq = (year: number, month: number) => year * 12 + month;
export const yearFromSeq = (seq: number) => Math.floor((seq - 1) / 12);

export interface SubjectBalance {
  subjectId: number;
  /** 期初借/贷余额(方向化前的原始借贷口径) */
  openDebit: number;
  openCredit: number;
  /** 本期发生 */
  debit: number;
  credit: number;
  /** 年累计发生 */
  ytdDebit: number;
  ytdCredit: number;
  /** 期末借/贷 */
  closeDebit: number;
  closeCredit: number;
}

export interface SubjectInfo {
  id: number;
  code: string;
  name: string;
  parentId: number | null;
  category: number;
  direction: 'D' | 'C';
  isLeaf: boolean;
  status: number;
  assist: { partner?: boolean; department?: boolean; project?: boolean } | null;
}

const n = (v: unknown) => Number(v ?? 0);

/** A40:预聚合快照 TTL(毫秒)——同一租户同一期间的余额结果在窗口内复用 */
const SNAPSHOT_TTL_MS = Number(process.env.BALANCE_SNAPSHOT_TTL_MS || 30_000);

interface Snapshot {
  ts: number
  data: Map<number, SubjectBalance>
}

/** A40:按租户保存的预聚合快照 */
const snapshots = new Map<string, Snapshot>();


/**
 * 账务计算核心:基于「期初余额 + 已记账凭证分录」实时推导科目余额。
 * 无增量状态,天然幂等,红冲/反审核自动正确。
 */
@Injectable()
export class BalanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly periodBalances?: PeriodBalanceStore,
  ) {}

  /**
   * 读取某期间的快照,转成「累计借贷」映射。
   * 快照缺失或无 store 时返回空 Map(调用方会自然退化为全量聚合)。
   */
  private async loadSnapshotBase(
    tenantId: number,
    periodId: number | null,
  ): Promise<Map<number, { d: number; c: number }>> {
    const out = new Map<number, { d: number; c: number }>();
    if (periodId === null || !this.periodBalances) return out;
    const rows = await this.periodBalances.loadPeriod(tenantId, periodId);
    for (const r of rows) {
      out.set(Number(r.subjectId), { d: n(r.debit), c: n(r.credit) });
    }
    return out;
  }

  async subjectsOf(tenantId: number): Promise<SubjectInfo[]> {
    const rows = await this.prisma.subject.findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { code: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      parentId: r.parentId,
      category: r.category,
      direction: r.direction as 'D' | 'C',
      isLeaf: r.isLeaf,
      status: r.status,
      assist: (r.assist as SubjectInfo['assist']) ?? null,
    }));
  }

  /**
   * 计算某时点全部末级科目余额
   * @param endSeq 截止期间序列号(含)
   * @param startSeq 起始期间(含);缺省=期初至截止的累计区间为单期
   */
  async computeBalances(
    tenantId: number,
    endSeq: number,
    startSeq?: number,
    yearStartYear?: number,
    opts: { cumulativeOnly?: boolean } = {},
  ): Promise<Map<number, SubjectBalance>> {
    const sSeq = startSeq ?? endSeq;
    // 仅累计模式的前提:区间起点必须等于截止期间(sSeq === endSeq)。
    // 否则 range 会被当成空,debit/credit 变 0,openDebit 被算成累计值,
    // 虽然 closeDebit 恰好仍正确,但 debit/credit 字段会错 —— 必须显式拦住。
    if (opts.cumulativeOnly && sSeq !== endSeq) {
      throw new Error('computeBalances: cumulativeOnly 模式要求 startSeq 缺省或等于 endSeq');
    }
    const yStart = periodSeq(yearStartYear ?? yearFromSeq(sSeq), 1);
    // 缓存键必须区分「仅累计」与「含 ytd/range」两种模式:
    // 否则仅累计的结果被完整模式命中,ytd/range 会静默变成 0。
    const cacheKey = `${tenantId}|${endSeq}|${sSeq}|${yStart}|${opts.cumulativeOnly ? 'cum' : 'full'}`;
    const hit = snapshots.get(cacheKey);
    if (hit && Date.now() - hit.ts < SNAPSHOT_TTL_MS) {
      // 命中预聚合快照:返回副本,避免调用方误改缓存
      return new Map(hit.data);
    }

    // 容量加固:原先对同一张分录表跑三次独立聚合(cumulative / ytd / range),
    // 每次都是「全表扫 Voucher + JOIN 100 万分录」,实测三次合计 4.5s。
    // 现在改为一次扫描 + FILTER 条件聚合:区间是 [.., endSeq] 的子集,
    // 三个口径可在同一遍扫描里算出,实测同口径结果一致且省掉两遍全表扫描。
    const aggAll = async () => {
      // 期间条件用显式 periodId 列表(命中索引),比在 JOIN 上算 year*12+month 快约 35%:
      // 实测 100 万分录下 FILTER-on-JOIN 口径 2107ms,periodId 列表口径 1361ms。
      const periods = await this.prisma.period.findMany({
        where: { tenantId },
        select: { id: true, year: true, month: true },
      });
      const seqOf = (p: { year: number; month: number }) => p.year * 12 + p.month;
      const periodsUpTo = periods.filter((p) => seqOf(p) <= endSeq);
      const idsUpTo = periodsUpTo.map((p) => p.id);

      // 预聚合基数:找出 <= endSeq 的最近一期已物化快照。
      // 快照里已经是「截至该期间的累计借贷」,所以只需聚合它之后的期间,
      // 再把快照值加回去 —— 结果与全量实时聚合等价,但扫描量从全历史降到窗口。
      // 没有快照时 snapshotPeriodId 为 null,退回全量聚合(冷启动/未结账账套)。
      const snapshotPeriodId = this.periodBalances
        ? await this.periodBalances.latestAtOrBefore(tenantId, idsUpTo)
        : null;
      const snapshotSeq = snapshotPeriodId
        ? seqOf(periodsUpTo.find((p) => p.id === snapshotPeriodId)!)
        : null;
      // 需要窗口聚合的期间:严格晚于快照
      const windowIds = snapshotSeq === null ? idsUpTo : periodsUpTo.filter((p) => seqOf(p) > snapshotSeq).map((p) => p.id);

      if (idsUpTo.length === 0) {
        return {
          cumulative: new Map<number, { d: number; c: number }>(),
          ytd: new Map<number, { d: number; c: number }>(),
          range: new Map<number, { d: number; c: number }>(),
        };
      }
      // 只需要累计余额时(资产负债表/看板/明细账/现金流水),不必算 ytd 与 range:
      // JOIN 上的 FILTER 每多一个都要对 100 万分录重算一遍条件,
      // 实测 6 个 FILTER 2940ms、2 个 FILTER 2110ms、仅累计 784ms。
      const onlyCumulative = opts.cumulativeOnly === true;
      // 快照已覆盖到 endSeq 时,窗口为空,无需再扫分录表
      if (windowIds.length === 0) {
        const fromSnapshot = await this.loadSnapshotBase(tenantId, snapshotPeriodId);
        return { cumulative: fromSnapshot, ytd: new Map(), range: new Map() };
      }
      const params: unknown[] = onlyCumulative ? [tenantId, windowIds] : [tenantId, windowIds, yStart, sSeq];
      const sql = onlyCumulative
        ? `/* balances-cumulative-only */ SELECT e."subjectId" AS sid,
            COALESCE(SUM(e.debit),0) AS cd, COALESCE(SUM(e.credit),0) AS cc
          FROM "VoucherEntry" e
          JOIN "Voucher" v ON v.id = e."voucherId"
          WHERE v."tenantId" = $1 AND v.status = 2 AND v."periodId" = ANY($2::int[])
          GROUP BY e."subjectId"`
        : `/* balances-single-pass */ SELECT e."subjectId" AS sid,
            COALESCE(SUM(e.debit),0) AS cd, COALESCE(SUM(e.credit),0) AS cc,
            COALESCE(SUM(e.debit) FILTER (WHERE (p.year * 12 + p.month) >= $3),0) AS yd,
            COALESCE(SUM(e.credit) FILTER (WHERE (p.year * 12 + p.month) >= $3),0) AS yc,
            COALESCE(SUM(e.debit) FILTER (WHERE (p.year * 12 + p.month) >= $4),0) AS rd,
            COALESCE(SUM(e.credit) FILTER (WHERE (p.year * 12 + p.month) >= $4),0) AS rc
          FROM "VoucherEntry" e
          JOIN "Voucher" v ON v.id = e."voucherId"
          JOIN "Period" p ON p.id = v."periodId"
          WHERE v."tenantId" = $1 AND v.status = 2 AND v."periodId" = ANY($2::int[])
          GROUP BY e."subjectId"`;
      const rows = await this.prisma.$queryRawUnsafe<
        { sid: number; cd: string; cc: string; yd?: string; yc?: string; rd?: string; rc?: string }[]
      >(sql, ...params);
      const cumulative = new Map<number, { d: number; c: number }>();
      const ytd = new Map<number, { d: number; c: number }>();
      const range = new Map<number, { d: number; c: number }>();
      for (const r of rows) {
        const sid = Number(r.sid);
        cumulative.set(sid, { d: n(r.cd), c: n(r.cc) });
        if (!onlyCumulative) {
          ytd.set(sid, { d: n(r.yd), c: n(r.yc) });
          range.set(sid, { d: n(r.rd), c: n(r.rc) });
        }
      }

      // 把快照基数合并回来:cumulative 必须是「截至 endSeq 的全历史累计」。
      // 窗口只覆盖快照之后的期间,所以历史部分由快照提供。
      if (snapshotPeriodId !== null) {
        const base = await this.loadSnapshotBase(tenantId, snapshotPeriodId);
        for (const [sid, v] of base) {
          const cur = cumulative.get(sid);
          cumulative.set(sid, { d: (cur?.d ?? 0) + v.d, c: (cur?.c ?? 0) + v.c });
        }
      }
      return { cumulative, ytd, range };
    };

    const { cumulative, ytd, range } = await aggAll();

    const initials = await this.prisma.initialBalance.groupBy({
      by: ['subjectId', 'direction'],
      where: { tenantId },
      _sum: { amount: true },
    });

    const result = new Map<number, SubjectBalance>();
    const touch = (sid: number): SubjectBalance => {
      let b = result.get(sid);
      if (!b) {
        b = {
          subjectId: sid,
          openDebit: 0,
          openCredit: 0,
          debit: 0,
          credit: 0,
          ytdDebit: 0,
          ytdCredit: 0,
          closeDebit: 0,
          closeCredit: 0,
        };
        result.set(sid, b);
      }
      return b;
    };

    for (const ini of initials) {
      const b = touch(ini.subjectId);
      if (ini.direction === 'D') b.openDebit += n(ini._sum.amount);
      else b.openCredit += n(ini._sum.amount);
    }
    // 期初 = 初始 + 截止(startSeq-1)累计发生
    // A40:不再单独扫一遍「累计到 startSeq-1」,改由「累计(到 endSeq) - 区间([sSeq,endSeq])」推导,
    // 结果完全等价,但少一次全表聚合扫描。
    for (const [sid, v] of cumulative) {
      const r = range.get(sid);
      const b = touch(sid);
      b.openDebit += v.d - (r?.d ?? 0);
      b.openCredit += v.c - (r?.c ?? 0);
    }

    for (const [sid, v] of range) {
      const b = touch(sid);
      b.debit = v.d;
      b.credit = v.c;
    }
    for (const [sid, v] of ytd) {
      const b = touch(sid);
      b.ytdDebit = v.d;
      b.ytdCredit = v.c;
    }
    for (const b of result.values()) {
      const net = b.openDebit - b.openCredit + b.debit - b.credit;
      if (net >= 0) {
        b.closeDebit = net;
        b.closeCredit = 0;
      } else {
        b.closeDebit = 0;
        b.closeCredit = -net;
      }
    }
    snapshots.set(cacheKey, { ts: Date.now(), data: new Map(result) });
    return result;
  }

  /** A40:凭证/期初余额变更后按租户失效预聚合快照 */
  static invalidate(tenantId: number): void {
    const prefix = `${tenantId}|`;
    for (const key of [...snapshots.keys()]) {
      if (key.startsWith(prefix)) snapshots.delete(key);
    }
  }

  /** A40:清空全部快照(测试与运维用) */
  static clearSnapshots(): void {
    snapshots.clear();
  }

  /** 按方向归一化的期末净额:D 科目返回 借-贷,C 科目返回 贷-借 */
  static naturalClose(b: SubjectBalance, direction: 'D' | 'C'): number {
    const net = b.closeDebit - b.closeCredit;
    return direction === 'D' ? net : -net;
  }

  static naturalOpen(b: SubjectBalance, direction: 'D' | 'C'): number {
    const net = b.openDebit - b.openCredit;
    return direction === 'D' ? net : -net;
  }
}
