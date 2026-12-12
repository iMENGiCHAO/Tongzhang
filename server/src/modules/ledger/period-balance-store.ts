import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma.service';

/**
 * 期间余额快照仓储。
 *
 * 目的:报表原先每次都对全部分录做实时聚合(50 万凭证/100 万分录下单次 2-3 秒),
 * 并发时把 CPU 打满。改为「结账时物化累计余额」后,报表只需
 *   最近一期快照(小表) + 其后少量未结账期间的窗口聚合。
 *
 * 安全性前提(已取证):已结账期间 status=2 的凭证不可变 ——
 *   create/update/approve 均被 assertPeriodOpen 拦截;
 *   cancelAudit 显式要求「已结账请先反结账」;
 *   remove 仅允许删除草稿。
 * 因此快照一旦写入,在对应的反结账发生前始终成立。
 */
@Injectable()
export class PeriodBalanceStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 物化某期间的累计余额(幂等:先删该期间旧快照再写入)。
   * @param aggs 截至该期间的累计借贷,按 subjectId
   */
  async materialize(
    tenantId: number,
    periodId: number,
    aggs: Array<{ sid: number; d: string | number; c: string | number }>,
  ): Promise<number> {
    await this.prisma.$transaction(async (tx) => {
      // 幂等:结账→反结账→再结账 会重复物化同一期间,必须先清旧行
      await tx.periodBalance.deleteMany({ where: { tenantId, periodId } });
      if (aggs.length === 0) return;
      await tx.periodBalance.createMany({
        data: aggs.map((a) => ({
          tenantId,
          periodId,
          subjectId: Number(a.sid),
          debit: new Prisma.Decimal(Number(a.d).toFixed(2)),
          credit: new Prisma.Decimal(Number(a.c).toFixed(2)),
        })),
      });
    });
    return aggs.length;
  }

  /**
   * 使某些期间的快照失效。
   * 反结账后,该期间及其后所有期间的累计基数都不再成立,必须一起清掉。
   */
  async invalidateFrom(tenantId: number, periodIds: number[]): Promise<number> {
    if (periodIds.length === 0) return 0;
    const r = await this.prisma.periodBalance.deleteMany({
      where: { tenantId, periodId: { in: periodIds } },
    });
    return r.count;
  }

  /**
   * 在给定期间集合中,找出「有快照且期间最大」的那个。
   * 只允许从候选集合(通常是 <= endSeq 的期间)里选,避免用到未来期间。
   */
  async latestAtOrBefore(tenantId: number, candidatePeriodIds: number[]): Promise<number | null> {
    if (candidatePeriodIds.length === 0) return null;
    const row = await this.prisma.periodBalance.findFirst({
      where: { tenantId, periodId: { in: candidatePeriodIds } },
      orderBy: { periodId: 'desc' },
      select: { periodId: true },
    });
    return row?.periodId ?? null;
  }

  /** 读取某期间的快照明细(用于作为窗口聚合的基数) */
  async loadPeriod(tenantId: number, periodId: number) {
    return this.prisma.periodBalance.findMany({
      where: { tenantId, periodId },
      select: { subjectId: true, debit: true, credit: true },
    });
  }
}