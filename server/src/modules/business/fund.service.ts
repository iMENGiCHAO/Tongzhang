import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma.service';
import { BalanceService, periodSeq } from '../ledger/balance.service';
import { parseStatementCsv } from './bank-statement';
import { buildMatchPreview } from './bank-reconciliation';

const r2 = (x: number) => Math.round(x * 100) / 100;

@Injectable()
export class FundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
  ) {}

  // ==================== 账户 ====================
  accounts(tenantId: number) {
    return this.prisma.bankAccount.findMany({ where: { tenantId }, include: { subject: { select: { code: true, name: true } } }, orderBy: { id: 'asc' } });
  }

  async saveAccount(
    tenantId: number,
    dto: { id?: number; name: string; bankName?: string; accountNo?: string; subjectCode: string },
  ) {
    const subjects = await this.balance.subjectsOf(tenantId);
    const subj = subjects.find((s) => s.code === dto.subjectCode);
    if (!subj || !subj.isLeaf) throw new BadRequestException('资金科目必须是末级科目(建议挂在 1002 银行存款下)');
    if (dto.id) {
      // 越权防御
      const found = await this.prisma.bankAccount.findFirst({ where: { id: dto.id, tenantId } });
      if (!found) throw new NotFoundException('资金账户不存在');
      return this.prisma.bankAccount.update({ where: { id: dto.id }, data: { name: dto.name, bankName: dto.bankName, accountNo: dto.accountNo, subjectId: subj.id } });
    }
    return this.prisma.bankAccount.create({
      data: { tenantId, name: dto.name, bankName: dto.bankName ?? '', accountNo: dto.accountNo ?? '', subjectId: subj.id },
    });
  }

  /** 日记账:已记账凭证中的现金/银行分录 */
  async journals(
    tenantId: number,
    q: { accountId?: number; year?: number; month?: number; keyword?: string; page?: number; pageSize?: number; all?: boolean },
  ) {
    const subjects = (await this.balance.subjectsOf(tenantId)).filter((s) => ['1001', '1002', '1012'].some((c) => s.code.startsWith(c)));
    const cashIds = new Set(subjects.map((s) => s.id));
    let accountSubjectId: number | null = null;
    if (q.accountId) {
      const acc = await this.prisma.bankAccount.findFirst({ where: { id: Number(q.accountId), tenantId } });
      if (acc) accountSubjectId = acc.subjectId;
    }
    const yearNum = q.year ? Number(q.year) : undefined;
    const monthNum = q.month ? Number(q.month) : undefined;

    const where = {
      voucher: {
        tenantId,
        status: 2,
        ...(yearNum && monthNum
          ? { period: { year: yearNum, month: monthNum } }
          : {}),
        ...(yearNum && !monthNum ? { period: { year: yearNum } } : {}),
      },
      subjectId: accountSubjectId ?? undefined,
    };

    const all = await this.prisma.voucherEntry.findMany({
      where,
      orderBy: [{ voucher: { date: 'asc' } }, { voucherId: 'asc' }, { lineNo: 'asc' }],
      include: {
        voucher: { select: { word: true, no: true, date: true } },
        subject: { select: { code: true, name: true } },
        partner: { select: { name: true } },
      },
    });
    let rows = all.filter((e) => cashIds.has(e.subjectId));
    if (q.keyword) rows = rows.filter((e) => e.summary.includes(q.keyword!) || (e.settleNo ?? '').includes(q.keyword!));

    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, q.pageSize ?? 50));
    const paged = q.all ? rows : rows.slice((page - 1) * pageSize, page * pageSize);
    return {
      total: rows.length,
      page,
      pageSize,
      list: paged.map((e) => ({
        id: e.id,
        date: e.voucher.date,
        voucherWord: e.voucher.word,
        voucherNo: e.voucher.no,
        summary: e.summary,
        subjectCode: e.subject.code,
        subjectName: e.subject.name,
        direction: (Number(e.debit) > 0 ? '收' : '付') as '收' | '付',
        amount: r2(Math.abs(Number(e.debit) > 0 ? Number(e.debit) : Number(e.credit))),
        settleType: e.settleType,
        settleNo: e.settleNo,
        partnerName: e.partner?.name,
        matched: false,
      })),
    };
  }

  // ==================== 对账单与勾兑 ====================
  async importStatement(
    tenantId: number,
    userId: number,
    dto: { accountId: number; csv: string },
  ) {
    const account = await this.prisma.bankAccount.findFirst({ where: { id: dto.accountId, tenantId } });
    if (!account) throw new NotFoundException('资金账户不存在');
    // 先完整解析再写库:任何非法行都必须整批失败,不能留下半批流水。
    const rows = parseStatementCsv(dto.csv);
    const keyOf = (row: { date: Date; amount: number | string | { toString(): string }; memo: string | null }) =>
      `${row.date.toISOString().slice(0, 10)}|${Number(row.amount).toFixed(2)}|${row.memo ?? ''}`;
    return this.prisma.$transaction(async (tx) => {
      // 去重必须覆盖该账户的全部历史流水:按日期范围查会漏掉范围外的同键重复行。
      // 账户维度查询已限定 tenantId+accountId,数据量可控;后续若单账户流水量极大再考虑摘要哈希索引。
      const existing = await tx.statementLine.findMany({
        where: { tenantId, accountId: dto.accountId },
        select: { date: true, amount: true, memo: true },
      });
      const keys = new Set(existing.map(keyOf));
      const data = rows.filter((row) => {
        const key = keyOf(row);
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      }).map((row) => ({
        tenantId,
        accountId: dto.accountId,
        date: row.date,
        amount: row.amount,
        memo: row.memo,
        importedBy: userId,
      }));
      if (data.length) await tx.statementLine.createMany({ data });
      return { imported: data.length, duplicates: rows.length - data.length };
    }, { isolationLevel: 'Serializable' });
  }

  statementLines(tenantId: number, accountId: number, matched?: string) {
    const where = {
      tenantId,
      accountId,
      ...(matched === 'no' ? { matchedEntryId: null } : {}),
      ...(matched === 'yes' ? { NOT: { matchedEntryId: null } } : {}),
    };
    return this.prisma.statementLine.findMany({ where, orderBy: [{ date: 'asc' }] });
  }

  /** 只生成建议,不写库;候选必须满足金额、方向、日期与一对一约束。 */
  async matchPreview(tenantId: number, accountId: number) {
    const acc = await this.prisma.bankAccount.findFirst({ where: { id: accountId, tenantId } });
    if (!acc) throw new NotFoundException('资金账户不存在');
    const [lines, used, journals] = await Promise.all([
      this.prisma.statementLine.findMany({ where: { tenantId, accountId, matchedEntryId: null }, orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
      this.prisma.statementLine.findMany({ where: { tenantId, matchedEntryId: { not: null } }, select: { matchedEntryId: true } }),
      this.journals(tenantId, { accountId, all: true }),
    ]);
    const usedEntryIds = new Set(used.map((row) => row.matchedEntryId).filter((id): id is number => typeof id === 'number'));
    const byId = new Map(lines.map((line) => [line.id, line]));
    const list = buildMatchPreview(lines, journals.list, usedEntryIds).map((row) => {
      const line = byId.get(row.lineId)!;
      return { ...row, date: line.date, amount: line.amount, memo: line.memo };
    });
    return {
      accountId,
      list,
      summary: {
        total: list.length,
        suggested: list.filter((row) => row.status === 'suggested').length,
        ambiguous: list.filter((row) => row.status === 'ambiguous').length,
        unmatched: list.filter((row) => row.status === 'unmatched').length,
      },
    };
  }

  /** 兼容旧自动勾兑入口,但现在只处理唯一候选并逐笔复核。 */
  async autoMatch(tenantId: number, accountId: number) {
    const preview = await this.matchPreview(tenantId, accountId);
    let matched = 0;
    for (const row of preview.list) {
      if (row.status !== 'suggested' || row.suggestedEntryId === null) continue;
      await this.manualMatch(tenantId, row.lineId, row.suggestedEntryId);
      matched++;
    }
    return { matched };
  }

  async manualMatch(tenantId: number, lineId: number, entryId: number | null) {
    return this.prisma.$transaction(async (tx) => {
      const line = await tx.statementLine.findFirst({ where: { id: lineId, tenantId } });
      if (!line) throw new NotFoundException('对账单行不存在');
      if (entryId === null) {
        return tx.statementLine.update({ where: { id: lineId }, data: { matchedEntryId: null, matchedAt: null } });
      }
      if (line.matchedEntryId !== null) {
        if (line.matchedEntryId === entryId) return line;
        throw new BadRequestException('该流水已勾兑,请先取消原勾兑再重新匹配');
      }
      const account = await tx.bankAccount.findFirst({ where: { id: line.accountId, tenantId } });
      if (!account) throw new NotFoundException('资金账户不存在');
      const entry = await tx.voucherEntry.findFirst({
        where: { id: entryId, subjectId: account.subjectId, voucher: { tenantId, status: 2 } },
        include: { voucher: { select: { date: true, word: true, no: true, status: true } } },
      });
      if (!entry) throw new BadRequestException('凭证分录不存在、未记账或不属于该资金账户');
      const direction = Number(entry.debit) > 0 ? 1 : -1;
      if (Math.sign(Number(line.amount)) !== direction) throw new BadRequestException('流水与分录的收支方向不一致');
      const entryAmount = Math.abs(Number(direction > 0 ? entry.debit : entry.credit));
      if (Math.abs(entryAmount - Math.abs(Number(line.amount))) >= 0.005) {
        throw new BadRequestException('流水与分录金额不一致');
      }
      if (Math.abs(new Date(entry.voucher.date).getTime() - line.date.getTime()) > 3 * 86400000) {
        throw new BadRequestException('流水与凭证日期相差超过 3 天');
      }
      const occupied = await tx.statementLine.findFirst({ where: { tenantId, matchedEntryId: entryId, id: { not: lineId } }, select: { id: true } });
      if (occupied) throw new BadRequestException('该分录已被其他流水占用');
      const updated = await tx.statementLine.updateMany({
        where: { id: lineId, tenantId, matchedEntryId: null },
        data: { matchedEntryId: entryId, matchedAt: new Date() },
      });
      if (updated.count !== 1) throw new BadRequestException('流水状态已变化,请刷新后重试');
      return tx.statementLine.findUniqueOrThrow({ where: { id: lineId } });
    }, { isolationLevel: 'Serializable' });
  }

  /** 余额调节表 */
  async reconciliation(tenantId: number, accountId: number, year: number, month: number) {
    const acc = await this.prisma.bankAccount.findFirst({ where: { id: accountId, tenantId }, include: { subject: true } });
    if (!acc) throw new BadRequestException('账户不存在');

    const seq = periodSeq(year, month);
    const balMap = await this.balance.computeBalances(tenantId, seq, seq);
    const sb = balMap.get(acc.subjectId);
    const bookBalanceNet = sb ? sb.closeDebit - sb.closeCredit : 0;

    const lines = await this.prisma.statementLine.findMany({
      where: { tenantId, accountId },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    const unMatched = lines.filter((l) => !l.matchedEntryId);
    const bankRecvNotBooked = r2(unMatched.filter((l) => Number(l.amount) > 0).reduce((a, l) => a + Number(l.amount), 0));
    const bankPaidNotBooked = r2(unMatched.filter((l) => Number(l.amount) < 0).reduce((a, l) => a + Number(l.amount), 0));

    const stmtTotal = r2(lines.reduce((a, l) => a + Number(l.amount), 0));

    return {
      account: { id: acc.id, name: acc.name, bankName: acc.bankName, accountNo: acc.accountNo },
      yearMonth: `${year}-${String(month).padStart(2, '0')}`,
      bookBalance: r2(bookBalanceNet),
      companyRecvBankNot: null as number | null, // 由前端根据未勾兑日记账展示
      adjustedBalance: r2(bookBalanceNet + bankRecvNotBooked + bankPaidNotBooked),
      statement: {
        totalIn: r2(lines.filter((l) => Number(l.amount) > 0).reduce((a, l) => a + Number(l.amount), 0)),
        totalOut: r2(lines.filter((l) => Number(l.amount) < 0).reduce((a, l) => a + Number(l.amount), 0)),
        netChange: stmtTotal,
        unmatchedCount: unMatched.length,
      },
      unmatchedLines: unMatched.map((l) => ({ ...l })),
    };
  }
}
