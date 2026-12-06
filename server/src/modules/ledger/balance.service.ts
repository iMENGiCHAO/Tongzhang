import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma.service';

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
  constructor(private readonly prisma: PrismaService) {}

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
  ): Promise<Map<number, SubjectBalance>> {
    const sSeq = startSeq ?? endSeq;
    const yStart = periodSeq(yearStartYear ?? yearFromSeq(sSeq), 1);
    const cacheKey = `${tenantId}|${endSeq}|${sSeq}|${yStart}`;
    const hit = snapshots.get(cacheKey);
    if (hit && Date.now() - hit.ts < SNAPSHOT_TTL_MS) {
      // 命中预聚合快照:返回副本,避免调用方误改缓存
      return new Map(hit.data);
    }

    const agg = async (tag: 'cumulative' | 'ytd' | 'range', fromSeq: number | null, toSeq: number) => {
      const conds: string[] = ['v."tenantId" = $1', 'v.status = 2'];
      const params: unknown[] = [tenantId];
      if (fromSeq !== null) {
        params.push(fromSeq);
        conds.push(`(p.year * 12 + p.month) >= $${params.length}`);
      }
      params.push(toSeq);
      conds.push(`(p.year * 12 + p.month) <= $${params.length}`);
      const sql = `/* ${tag} */ SELECT e."subjectId" AS sid, COALESCE(SUM(e.debit),0) AS d, COALESCE(SUM(e.credit),0) AS c
        FROM "VoucherEntry" e
        JOIN "Voucher" v ON v.id = e."voucherId"
        JOIN "Period" p ON p.id = v."periodId"
        WHERE ${conds.join(' AND ')}
        GROUP BY e."subjectId"`;
      const rows = await this.prisma.$queryRawUnsafe<{ sid: number; d: string; c: string }[]>(sql, ...params);
      const m = new Map<number, { d: number; c: number }>();
      for (const r of rows) m.set(Number(r.sid), { d: n(r.d), c: n(r.c) });
      return m;
    };

    const [cumulative, ytd, range] = await Promise.all([
      agg('cumulative', null, endSeq),
      agg('ytd', yStart, endSeq),
      agg('range', sSeq, endSeq),
    ]);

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
