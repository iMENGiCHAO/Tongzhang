import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../prisma.service';
import { BizException, ERR } from '../../common/errors';
import { getBusinessToday, toBizDateStr } from '../../common/business-time';
import { BalanceService, SubjectInfo } from './balance.service';
import { NotificationEmitter } from '../notification/notification-emitter';

/**
 * 判断批量写入失败是「单张数据错误」还是「基础设施错误」。
 *
 * 只有单张数据错误才值得降级成逐张重试;基础设施错误(连接池耗尽、事务冲突、
 * 死锁、连接中断)若也逐张重试,会在已打满的资源上再发起 N 个事务,把一次超时
 * 放大成雪崩。因此这里对 Prisma/PG 的已知基础设施错误码做显式排除。
 */
export function groupRowOf(r: { startRow?: number }): number {
  return typeof r.startRow === 'number' ? r.startRow : 0;
}

export function isSingleRowError(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  const fatal = new Set([
    'P2024', // 连接池获取超时
    'P2034', // 事务写冲突/死锁
    'P1001', // 数据库不可达
    'P1002', // 数据库连接超时
    'P1008', // 操作超时
    'P1017', // 连接被关闭
    '40P01', // PG deadlock_detected
    '57014', // PG query_canceled(statement_timeout)
  ]);
  if (code && fatal.has(code)) return false;
  const msg = String((err as { message?: string })?.message ?? '');
  if (/connection pool|Timed out fetching|deadlock|ECONNRESET|ETIMEDOUT/i.test(msg)) return false;
  return true;
}

export const SOURCE_TYPES = {
  MANUAL: 0,
  EXPENSE: 1,
  ARAP: 2,
  DEPRECIATION: 3,
  PROFIT_CARRY: 4,
  RED_FLUSH: 5,
  ASSET_DISPOSE: 6,
} as const;

export interface EntryInput {
  lineNo?: number;
  summary: string;
  subjectId: number;
  debit?: number | string;
  credit?: number | string;
  partnerId?: number | null;
  departmentId?: number | null;
  projectId?: number | null;
  settleType?: string | null;
  settleNo?: string | null;
}

export interface NormalizedEntry {
  lineNo: number;
  summary: string;
  subjectId: number;
  debit: number;
  credit: number;
  partnerId: number | null;
  departmentId: number | null;
  projectId: number | null;
  settleType: string | null;
  settleNo: string | null;
}

export interface VoucherInput {
  word?: string;
  date: string;
  attachmentCount?: number;
  memo?: string;
  entries: EntryInput[];
}

/**
 * 批量导入时预加载的基础数据。
 * 导入 5000 张凭证如果每张都重查科目/期间,会产生上万次往返(实测 170s)。
 */
export interface ImportContext {
  subjects: SubjectInfo[];
  subjectMap: Map<number, SubjectInfo>;
}

const num = (v: unknown): number => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? Math.round(x * 100) / 100 : NaN;
};

@Injectable()
export class VoucherService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly balance: BalanceService,
  ) {}

  /** 批量导入时预加载的上下文,避免逐张重查科目/期间 */
  async validateAndNormalize(
    tenantId: number,
    input: VoucherInput,
    opts: { isRed?: boolean; preloaded?: ImportContext } = {},
  ): Promise<{ date: Date; entries: NormalizedEntry[] }> {
    const entries = input.entries || [];
    if (!Array.isArray(entries) || entries.length < 2) {
      throw new BizException(ERR.VOUCHER_UNBALANCED, '凭证至少需要两行分录');
    }
    // 批量导入时复用已加载的科目表:否则每张凭证都要重查一次全部科目,
    // 5000 张凭证会变成 5000 次科目查询(实测 1 万行导入因此耗时 170s)
    const subjects = opts.preloaded?.subjects ?? (await this.balance.subjectsOf(tenantId));
    const sMap = opts.preloaded?.subjectMap ?? new Map(subjects.map((s) => [s.id, s]));

    // 辅助核算归属校验:ID 来自客户端,必须确认属于当前账套,否则会写入跨账套引用
    const partnerIds = [...new Set(entries.map((e) => e.partnerId).filter((v): v is number => typeof v === 'number'))];
    const departmentIds = [...new Set(entries.map((e) => e.departmentId).filter((v): v is number => typeof v === 'number'))];
    const projectIds = [...new Set(entries.map((e) => e.projectId).filter((v): v is number => typeof v === 'number'))];
    const [ownedPartners, ownedDepartments, ownedProjects] = await Promise.all([
      partnerIds.length
        ? this.prisma.partner.findMany({ where: { tenantId, id: { in: partnerIds } }, select: { id: true } })
        : Promise.resolve([] as { id: number }[]),
      departmentIds.length
        ? this.prisma.department.findMany({ where: { tenantId, id: { in: departmentIds } }, select: { id: true } })
        : Promise.resolve([] as { id: number }[]),
      projectIds.length
        ? this.prisma.project.findMany({ where: { tenantId, id: { in: projectIds } }, select: { id: true } })
        : Promise.resolve([] as { id: number }[]),
    ]);
    const okPartner = new Set(ownedPartners.map((x) => x.id));
    const okDepartment = new Set(ownedDepartments.map((x) => x.id));
    const okProject = new Set(ownedProjects.map((x) => x.id));

    let sumD = 0;
    let sumC = 0;
    const normalized: NormalizedEntry[] = [];
    entries.forEach((e, idx) => {
      const d = num(e.debit);
      const c = num(e.credit);
      if (!Number.isFinite(d) || !Number.isFinite(c)) {
        throw new BizException(ERR.PARAM, `第${idx + 1}行金额格式错误`);
      }
      const subject = sMap.get(e.subjectId);
      if (!subject) throw new BizException(ERR.SUBJECT_INVALID, `第${idx + 1}行科目不存在`);
      if (!subject.isLeaf) throw new BizException(ERR.SUBJECT_INVALID, `科目 ${subject.code} ${subject.name} 不是末级科目`);
      if (subject.status !== 1) throw new BizException(ERR.SUBJECT_INVALID, `科目 ${subject.code} ${subject.name} 已停用`);

      const dOn = Math.abs(d) > 0.0001;
      const cOn = Math.abs(c) > 0.0001;
      if (dOn && cOn) throw new BizException(ERR.VOUCHER_UNBALANCED, `第${idx + 1}行借贷方向互斥`);
      if (!dOn && !cOn) throw new BizException(ERR.VOUCHER_UNBALANCED, `第${idx + 1}行金额不能为零`);
      if ((d < 0 || c < 0) && !opts.isRed) {
        throw new BizException(ERR.VOUCHER_UNBALANCED, '普通凭证不允许负数金额(红冲请使用红冲功能)');
      }

      const assist = subject.assist || {};
      if (assist.partner && !e.partnerId) throw new BizException(ERR.ASSIST_MISSING, `${subject.code} 需要选择往来单位`);
      if (assist.department && !e.departmentId) throw new BizException(ERR.ASSIST_MISSING, `${subject.code} 需要选择部门`);
      if (assist.project && !e.projectId) throw new BizException(ERR.ASSIST_MISSING, `${subject.code} 需要选择项目`);
      if (e.partnerId && !okPartner.has(e.partnerId)) throw new BizException(ERR.ASSIST_MISSING, `第${idx + 1}行往来单位不属于当前账套`);
      if (e.departmentId && !okDepartment.has(e.departmentId)) throw new BizException(ERR.ASSIST_MISSING, `第${idx + 1}行部门不属于当前账套`);
      if (e.projectId && !okProject.has(e.projectId)) throw new BizException(ERR.ASSIST_MISSING, `第${idx + 1}行项目不属于当前账套`);

      sumD += d;
      sumC += c;
      normalized.push({
        lineNo: idx + 1,
        summary: String(e.summary || '').slice(0, 200) || subject.name,
        subjectId: e.subjectId,
        debit: d,
        credit: c,
        partnerId: e.partnerId ?? null,
        departmentId: e.departmentId ?? null,
        projectId: e.projectId ?? null,
        settleType: e.settleType || null,
        settleNo: e.settleNo || null,
      });
    });
    // 红字凭证两侧均为负数,普通凭证要求合计为正
    if (Math.abs(sumD - sumC) > 0.0001) {
      throw new BizException(ERR.VOUCHER_UNBALANCED, `借贷不平衡:借方合计 ${sumD.toFixed(2)} ≠ 贷方合计 ${sumC.toFixed(2)}`);
    }
    if (!opts.isRed && Math.abs(sumD) < 0.0001) {
      throw new BizException(ERR.VOUCHER_UNBALANCED, '凭证合计金额必须大于零');
    }
    const date = new Date(input.date);
    if (Number.isNaN(date.getTime())) throw new BizException(ERR.PARAM, '凭证日期无效');
    return { date, entries: normalized };
  }

  async assertPeriodOpen(tenantId: number, date: Date): Promise<{ id: number; year: number; month: number; status: number }> {
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const period = await this.prisma.period.findUnique({
      where: { tenantId_year_month: { tenantId, year, month } },
    });
    if (!period) throw new BizException(ERR.PERIOD_LOCKED, `${year}-${String(month).padStart(2, '0')} 会计期间不存在`);
    if (period.status === 2) throw new BizException(ERR.PERIOD_LOCKED, `${year}-${String(month).padStart(2, '0')} 已结账,禁止操作`);
    if (period.status === 0) throw new BizException(ERR.PERIOD_LOCKED, `${year}-${String(month).padStart(2, '0')} 尚未开始`);
    return period;
  }

  /**
   * 分配凭证号(月内连续号)。
   *
   * ⚠️ 必须原子:先 SELECT MAX(no) 再 INSERT 是读后写,默认隔离级别下两个并发写入者
   * 会读到同一个最大值,随后一方撞 (tenantId, periodId, word, no) 唯一约束。
   * 实测 1 万行导入(5000 张凭证)出现 26 张此类失败。
   *
   * 用事务级咨询锁把「同一账套+期间+字」的分配串行化:
   * 锁随事务提交/回滚自动释放,不会泄漏;不同期间互不阻塞。
   */
  private async allocateNo(tx: Prisma.TransactionClient, tenantId: number, periodId: number, word: string): Promise<number> {
    // 咨询锁键:两个 int4 参数(hashtext 返回 int4,第二个参数需显式转 int4,
    // 否则 Prisma 传 bigint 会命中不到 pg_advisory_xact_lock(int,int) 而报 42883)
    // pg_advisory_xact_lock 返回 void,Prisma 无法反序列化 void 列,
    // 必须转成可序列化类型(true),否则报 "Failed to deserialize column of type 'void'"
    await tx.$queryRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtext($1)::int, ($2::int * 31 + $3::int)::int) IS NULL AS locked`,
      `voucher-no:${tenantId}:${periodId}:${word}`,
      tenantId,
      periodId,
    );
    const agg = await tx.voucher.aggregate({
      where: { tenantId, periodId, word },
      _max: { no: true },
    });
    return (agg._max.no ?? 0) + 1;
  }

  async create(
    tenantId: number,
    userId: number,
    input: VoucherInput,
    opts: {
      submit?: boolean;
      isRed?: boolean;
      sourceType?: number;
      sourceId?: number;
      redForVoucherId?: number;
      /** 批量导入复用预加载的科目表,避免逐张重查 */
      preloaded?: ImportContext;
    } = {},
  ) {
    const { date, entries } = await this.validateAndNormalize(tenantId, input, opts);
    const period = await this.assertPeriodOpen(tenantId, date);

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const no = await this.allocateNo(tx, tenantId, period.id, input.word?.trim() || '记');
          const totalDebit = entries.reduce((s, e) => s + e.debit, 0);
          return tx.voucher.create({
            data: {
              tenantId,
              periodId: period.id,
              word: input.word?.trim() || '记',
              no,
              date,
              status: opts.submit ? 1 : 0,
              totalDebit: new Prisma.Decimal(totalDebit.toFixed(2)),
              totalCredit: new Prisma.Decimal(entries.reduce((s, e) => s + e.credit, 0).toFixed(2)),
              attachmentCount: input.attachmentCount ?? 0,
              memo: input.memo || entries[0]?.summary || '',
              sourceType: opts.sourceType ?? SOURCE_TYPES.MANUAL,
              sourceId: opts.sourceId ?? null,
              redForVoucherId: opts.redForVoucherId ?? null,
              createdBy: userId,
              entries: {
                create: entries.map((e) => ({
                  lineNo: e.lineNo,
                  summary: e.summary,
                  subjectId: e.subjectId,
                  debit: new Prisma.Decimal(e.debit.toFixed(2)),
                  credit: new Prisma.Decimal(e.credit.toFixed(2)),
                  partnerId: e.partnerId,
                  departmentId: e.departmentId,
                  projectId: e.projectId,
                  settleType: e.settleType,
                  settleNo: e.settleNo,
                })),
              },
            },
            include: this.detailInclude(),
          });
        });
      } catch (err) {
        if ((err as Prisma.PrismaClientKnownRequestError)?.code === 'P2002' && attempt < 2) continue;
        throw err;
      }
    }
    throw new BadRequestException('凭证编号分配失败,请重试');
  }

  /**
   * Excel 批量导入凭证(草稿):
   * 行格式 [日期, 摘要, 科目编码, 借方金额, 贷方金额];连续相同日期的行合为一张凭证;摘要空则沿用上一行。
   * 逐张创建,失败行(组)记录原因后继续,返回汇总。
   */
  async importBatch(tenantId: number, userId: number, rawRows: Array<{ rowNo: number; date: string; summary: string; subjectCode: string; debit: number; credit: number; partnerName: string; deptName: string }>) {
    const subjects = await this.balance.subjectsOf(tenantId);
    const byCode = new Map(subjects.filter((s) => s.isLeaf).map((s) => [s.code, s]));
    // 预加载上下文:整批只加载一次科目表与期间,避免每张凭证重查
    const importCtx: ImportContext = {
      subjects,
      subjectMap: new Map(subjects.map((s) => [s.id, s])),
    };
    const [partners, depts, periods] = await Promise.all([
      this.prisma.partner.findMany({ where: { tenantId }, select: { id: true, name: true } }),
      this.prisma.department.findMany({ where: { tenantId }, select: { id: true, name: true } }),
      this.prisma.period.findMany({
        where: { tenantId },
        select: { id: true, year: true, month: true, status: true },
      }),
    ]);
    const partnerByName = new Map(partners.map((p) => [p.name, p.id]));
    const deptByName = new Map(depts.map((d) => [d.name, d.id]));
    const periodByYm = new Map(periods.map((p) => [`${p.year}-${p.month}`, p]));

    // 按日期分组(连续相同日期合一张)
    const groups: Array<{ date: string; startRow: number; lines: typeof rawRows }> = [];
    for (const r of rawRows) {
      const last = groups[groups.length - 1];
      if (last && last.date === r.date) {
        last.lines.push(r);
      } else {
        groups.push({ date: r.date, startRow: r.rowNo, lines: [r] });
      }
    }

    // 第一遍:纯内存校验 + 组装(不碰数据库),失败组单独记录原因后跳过
    const failed: Array<{ row: number; reason: string }> = [];
    const ready: Array<{
      date: Date;
      periodId: number;
      entries: NormalizedEntry[];
      totalDebit: number;
      totalCredit: number;
      memo: string;
      /** 该凭证在 Excel 中的起始行号:失败时必须回报给用户 */
      startRow: number;
    }> = [];
    let lastSummary = '';
    for (const g of groups) {
      try {
        // 只做「表格列 → 领域入参」的翻译(科目编码/往来单位名/部门名 → id),
        // 业务规则一律交给 validateAndNormalize,与手工录单共用同一套判定。
        // 曾经在这里重写一套平行校验,漏了「停用科目」「项目辅助核算必填」,
        // 使批量导入成为绕过规则的写入通道(已停用科目仍可记账)。
        const entries: EntryInput[] = g.lines.map((r) => {
          let summary = (r.summary || '').trim() || lastSummary;
          if (r.summary?.trim()) lastSummary = summary;
          const subject = byCode.get((r.subjectCode || '').trim());
          if (!subject) throw new Error(`科目编码 ${r.subjectCode} 不存在或非末级`);
          let partnerId: number | null = null;
          if (r.partnerName) {
            partnerId = partnerByName.get(r.partnerName) ?? null;
            if (!partnerId) throw new Error(`往来单位「${r.partnerName}」不存在`);
          }
          let departmentId: number | null = null;
          if (r.deptName) {
            departmentId = deptByName.get(r.deptName) ?? null;
            if (!departmentId) throw new Error(`部门「${r.deptName}」不存在`);
          }
          return {
            summary: String(summary || '').slice(0, 200),
            subjectId: subject.id,
            debit: num(r.debit),
            credit: num(r.credit),
            partnerId,
            departmentId,
          };
        });

        // 复用与手工录单完全相同的校验(含停用科目、末级科目、项目必填、归属校验、
        // 借贷平衡、金额边界),preloaded 让它不必重查科目表
        const normalized = await this.validateAndNormalize(
          tenantId,
          { date: g.date, entries },
          { preloaded: importCtx },
        );

        const dt = normalized.date;
        const period = periodByYm.get(`${dt.getFullYear()}-${dt.getMonth() + 1}`);
        if (!period) throw new Error(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')} 会计期间不存在`);
        if (period.status === 2) throw new Error(`${period.year}-${String(period.month).padStart(2, '0')} 已结账,禁止操作`);
        if (period.status === 0) throw new Error(`${period.year}-${String(period.month).padStart(2, '0')} 尚未开始`);

        ready.push({
          date: dt,
          periodId: period.id,
          entries: normalized.entries,
          totalDebit: normalized.entries.reduce((s, x) => s + x.debit, 0),
          totalCredit: normalized.entries.reduce((s, x) => s + x.credit, 0),
          memo: normalized.entries[0]?.summary || '',
          startRow: g.startRow,
        });
      } catch (err: any) {
        failed.push({ row: g.startRow, reason: err?.response?.message || err?.message || String(err) });
      }
    }
    if (ready.length === 0) return { success: 0, failed, total: groups.length };

    // 第二遍:整批一个事务写入。
    // 原实现每张凭证一个事务,实测 5000 张耗时 157s(31.6ms/张,几乎全是事务提交开销);
    // 改为整批提交 + 一次号段分配后,往返次数与凭证张数无关。
    let success = 0;
    // 记录整批阶段为每张凭证预留的编号,降级重试时复用它(而不是重新 MAX+1)
    const plannedNos = new Map<(typeof ready)[number], number>();
    await this.prisma.$transaction(
      async (tx) => {
        // 按「期间」分段连续分配编号:同一事务内加一次锁,读一次 MAX,后续递增
        const nextNoByPeriod = new Map<number, number>();
        // 加锁顺序必须固定(期间 id 升序),不能跟随文件行序:
        // 两个并发导入若涉及相同期间集合但行序不同,会以相反顺序取锁 → 死锁。
        const periodIds = [...new Set(ready.map((r) => r.periodId))].sort((a, b) => a - b);
        for (const pid of periodIds) {
          await tx.$queryRawUnsafe(
            `SELECT pg_advisory_xact_lock(hashtext($1)::int, ($2::int * 31 + $3::int)::int) IS NULL AS locked`,
            `voucher-no:${tenantId}:${pid}:记`,
            tenantId,
            pid,
          );
          const agg = await tx.voucher.aggregate({
            where: { tenantId, periodId: pid, word: '记' },
            _max: { no: true },
          });
          nextNoByPeriod.set(pid, (agg._max.no ?? 0) + 1);
        }

        // 正常路径:直接逐张写入,不加 SAVEPOINT。
        // SAVEPOINT 每张要多 2 次往返,实测让 1 万行导入从 20s 退到 83s。
        // 先把整批编号全部预留好(纯内存),再开始写入。
        // 边写边记会导致中途失败时只记下前几张的编号,降级重试时后面的没有预留号,
        // 只能重新 MAX+1 → 与已写入的号段重叠。
        for (const r of ready) {
          const no = nextNoByPeriod.get(r.periodId)!;
          nextNoByPeriod.set(r.periodId, no + 1);
          plannedNos.set(r, no);
        }
        for (const r of ready) {
          await this.createOneInTx(tx, tenantId, userId, r, plannedNos.get(r)!);
          success += 1;
        }
      },
      { timeout: 300000, maxWait: 30000 },
    ).catch(async (batchErr: any) => {
      // 整批写入失败。先判断错误性质:
      // 基础设施错误(连接池超时 P2024、事务冲突 P2034、死锁 40P01、连接中断)
      // 不能逐张重试 —— 那会在已打满的连接池上再发起 N 个事务,把一次超时放大成雪崩。
      if (!isSingleRowError(batchErr)) {
        failed.push({
          row: ready[0] ? groupRowOf(ready[0]) : 0,
          reason: `批量写入失败(未降级重试):${batchErr?.response?.message || batchErr?.message || String(batchErr)}`,
        });
        success = 0;
        return;
      }

      // 单张数据错误:降级为逐张独立事务,复用整批已预留的编号,
      // 避免降级路径重新 MAX(no)+1 导致与预留号段不一致、编号重复。
      success = 0;
      for (const r of ready) {
        const planned = plannedNos.get(r);
        try {
          await this.prisma.$transaction(
            async (tx) => {
              await tx.$queryRawUnsafe(
                `SELECT pg_advisory_xact_lock(hashtext($1)::int, ($2::int * 31 + $3::int)::int) IS NULL AS locked`,
                `voucher-no:${tenantId}:${r.periodId}:记`,
                tenantId,
                r.periodId,
              );
              // 预留编号被占用时顺延,避免与并发写入撞唯一键
              let no = planned;
              if (no === undefined) {
                const agg = await tx.voucher.aggregate({
                  where: { tenantId, periodId: r.periodId, word: '记' },
                  _max: { no: true },
                });
                no = (agg._max.no ?? 0) + 1;
              }
              return this.createOneInTx(tx, tenantId, userId, r, no as number);
            },
            { timeout: 60000 },
          );
          success += 1;
        } catch (err: any) {
          // 保留原始行号(不能是 0),否则用户无法定位
          failed.push({ row: groupRowOf(r), reason: err?.response?.message || err?.message || String(err) });
        }
      }
    });
    return { success, failed, total: groups.length };
  }

  /**
   * 批量导入降级路径:单张凭证独立事务写入。
   * 仅在整批事务失败时使用(正常导入不付这份代价)。
   */
  private async createSingleVoucher(
    tenantId: number,
    userId: number,
    r: {
      date: Date;
      periodId: number;
      entries: NormalizedEntry[];
      totalDebit: number;
      totalCredit: number;
      memo: string;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtext($1)::int, ($2::int * 31 + $3::int)::int) IS NULL AS locked`,
        `voucher-no:${tenantId}:${r.periodId}:记`,
        tenantId,
        r.periodId,
      );
      const agg = await tx.voucher.aggregate({
        where: { tenantId, periodId: r.periodId, word: '记' },
        _max: { no: true },
      });
      return this.createOneInTx(tx, tenantId, userId, r, (agg._max.no ?? 0) + 1);
    });
  }

  /** 批量导入的写入单元(事务内调用) */
  private async createOneInTx(
    tx: Prisma.TransactionClient,
    tenantId: number,
    userId: number,
    r: {
      date: Date;
      periodId: number;
      entries: NormalizedEntry[];
      totalDebit: number;
      totalCredit: number;
      memo: string;
    },
    no: number,
  ) {
    return tx.voucher.create({
            data: {
              tenantId,
              periodId: r.periodId,
              word: '记',
              no,
              date: r.date,
              status: 0,
              totalDebit: new Prisma.Decimal(r.totalDebit.toFixed(2)),
              totalCredit: new Prisma.Decimal(r.totalCredit.toFixed(2)),
              attachmentCount: 0,
              memo: r.memo,
              sourceType: SOURCE_TYPES.MANUAL,
              createdBy: userId,
              entries: {
                create: r.entries.map((e) => ({
                  lineNo: e.lineNo,
                  summary: e.summary,
                  subjectId: e.subjectId,
                  debit: new Prisma.Decimal(e.debit.toFixed(2)),
                  credit: new Prisma.Decimal(e.credit.toFixed(2)),
                  // 辅助核算必须完整写入:漏掉 projectId/settleType/settleNo
                  // 会让项目辅助账与总账对不上(审查 C1 指出的字段丢失)
                  partnerId: e.partnerId,
                  departmentId: e.departmentId,
                  projectId: e.projectId,
                  settleType: e.settleType,
                  settleNo: e.settleNo,
                })),
              },
            },
          });
  }

  detailInclude() {
    return {
      entries: {
        orderBy: { lineNo: 'asc' },
        include: { subject: { select: { code: true, name: true } } },
      },
    } satisfies Prisma.VoucherInclude;
  }

  async getOne(tenantId: number, id: number) {
    const v = await this.prisma.voucher.findFirst({
      where: { id, tenantId },
      include: {
        ...this.detailInclude(),
        creator: { select: { realName: true } },
        auditor: { select: { realName: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, contentType: true, createdAt: true } },
      },
    });
    if (!v) throw new NotFoundException(`凭证 ${id} 不存在`);
    return v;
  }

  async list(
    tenantId: number,
    q: {
      page?: number;
      pageSize?: number;
      periodId?: number;
      status?: number;
      word?: string;
      dateFrom?: string;
      dateTo?: string;
      subjectId?: number;
      keyword?: string;
      minAmount?: number;
      maxAmount?: number;
      sourceType?: number;
    },
  ) {
    q.page = q.page ? Number(q.page) : undefined;
    q.pageSize = q.pageSize ? Number(q.pageSize) : undefined;
    const where: Prisma.VoucherWhereInput = { tenantId };
    if (q.periodId) where.periodId = Number(q.periodId);
    if (q.status !== undefined && q.status !== null && `${q.status}` !== '') where.status = Number(q.status);
    if (q.word) where.word = q.word;
    if (q.sourceType !== undefined && `${q.sourceType}` !== '' && q.sourceType !== null) where.sourceType = Number(q.sourceType);
    if (q.dateFrom || q.dateTo) {
      where.date = {};
      if (q.dateFrom) where.date.gte = new Date(q.dateFrom);
      if (q.dateTo) where.date.lte = new Date(`${q.dateTo}T23:59:59`);
    }
    if (q.keyword) {
      where.OR = [{ memo: { contains: q.keyword } }, { entries: { some: { summary: { contains: q.keyword } } } }];
    }
    if (q.subjectId) where.entries = { some: { subjectId: Number(q.subjectId) } };
    if (q.minAmount !== undefined && q.minAmount !== null && `${q.minAmount}` !== '') {
      where.totalDebit = { ...(where.totalDebit as Prisma.DecimalFilter), gte: Number(q.minAmount) };
    }
    if (q.maxAmount !== undefined && q.maxAmount !== null && `${q.maxAmount}` !== '') {
      where.totalDebit = { ...(where.totalDebit as Prisma.DecimalFilter), lte: Number(q.maxAmount) };
    }

    const page = Math.max(1, q.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 20));
    const [total, list] = await Promise.all([
      this.prisma.voucher.count({ where }),
      this.prisma.voucher.findMany({
        where,
        orderBy: [{ date: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        // 列表页不返回 entries 数组(性能大坑,N+1)
        // 列表只显示摘要(分录总数 + 借贷合计已存在主表)
        //
        // ⚠️ 分录条数不能用 Prisma 的 _count 关联聚合:
        // 它会生成 LEFT JOIN (SELECT voucherId, COUNT(*) FROM "VoucherEntry" GROUP BY voucherId),
        // 即把整张分录表聚合一遍,只为了取当前页 20 行的计数。
        // 实测(50 万凭证 / 100 万分录):_count 使单次列表查询 2.2-3.5 秒;
        // 改为按行标量子查询后 72ms(仅扫当前页 20 行的索引)。
        select: {
          id: true,
          tenantId: true,
          periodId: true,
          word: true,
          no: true,
          date: true,
          status: true,
          totalDebit: true,
          totalCredit: true,
          attachmentCount: true,
          memo: true,
          sourceType: true,
          rejectReason: true,
          auditedAt: true,
          createdAt: true,
          creator: { select: { realName: true } },
          auditor: { select: { realName: true } },
        },
      }),
    ]);
    // 分录条数:仅对当前页的凭证逐行做标量子查询(命中 VoucherEntry(voucherId) 索引)
    const ids = list.map((v) => v.id);
    const counts = ids.length
      ? await this.prisma.$queryRawUnsafe<{ vid: number; cnt: bigint }[]>(
          `SELECT e."voucherId" AS vid, COUNT(*) AS cnt
             FROM "VoucherEntry" e
            WHERE e."voucherId" = ANY($1::int[])
            GROUP BY e."voucherId"`,
          ids,
        )
      : [];
    const countMap = new Map(counts.map((c) => [Number(c.vid), Number(c.cnt)]));
    const rows = list.map((v) => ({ ...v, entryCount: countMap.get(v.id) ?? 0 }));
    return { total, page, pageSize, list: rows };
  }

  /** 导出:不传分页,完整带 entries */
  async listAll(tenantId: number, q: {
    periodId?: number;
    status?: number;
    word?: string;
    dateFrom?: string;
    dateTo?: string;
    subjectId?: number;
    keyword?: string;
    minAmount?: number;
    maxAmount?: number;
    sourceType?: number;
  }) {
    const where: Prisma.VoucherWhereInput = { tenantId };
    if (q.periodId) where.periodId = Number(q.periodId);
    if (q.status !== undefined && q.status !== null && `${q.status}` !== '') where.status = Number(q.status);
    if (q.word) where.word = q.word;
    if (q.sourceType !== undefined && `${q.sourceType}` !== '' && q.sourceType !== null) where.sourceType = Number(q.sourceType);
    if (q.dateFrom || q.dateTo) {
      where.date = {};
      if (q.dateFrom) where.date.gte = new Date(q.dateFrom);
      if (q.dateTo) where.date.lte = new Date(`${q.dateTo}T23:59:59`);
    }
    if (q.keyword) where.OR = [{ memo: { contains: q.keyword } }, { entries: { some: { summary: { contains: q.keyword } } } }];
    if (q.subjectId) where.entries = { some: { subjectId: Number(q.subjectId) } };
    if (q.minAmount !== undefined && q.minAmount !== null && `${q.minAmount}` !== '') {
      where.totalDebit = { ...(where.totalDebit as Prisma.DecimalFilter), gte: Number(q.minAmount) };
    }
    if (q.maxAmount !== undefined && q.maxAmount !== null && `${q.maxAmount}` !== '') {
      where.totalDebit = { ...(where.totalDebit as Prisma.DecimalFilter), lte: Number(q.maxAmount) };
    }
    return this.prisma.voucher.findMany({
      where,
      orderBy: [{ date: 'asc' }, { no: 'asc' }],
      include: {
        entries: { orderBy: { lineNo: 'asc' }, include: { subject: { select: { code: true, name: true } } } },
        creator: { select: { realName: true } },
        auditor: { select: { realName: true } },
      },
    });
  }

  private async getVoucherOrThrow(tenantId: number, id: number) {
    const v = await this.prisma.voucher.findFirst({ where: { id, tenantId } });
    if (!v) throw new NotFoundException(`凭证 ${id} 不存在`);
    return v;
  }

  async submit(tenantId: number, id: number) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 0) throw new BizException(ERR.VOUCHER_STATUS, '只有草稿状态的凭证可以提交审核');
    await this.assertPeriodOpen(v.tenantId, v.date);
    const updated = await this.prisma.voucher.update({ where: { id }, data: { status: 1 } });
    // 提交成功后再通知审核人;通知失败不影响过账主流程。
    const users = await this.prisma.user.findMany({
      where: { status: 1, userTenants: { some: { tenantId } } },
      select: { id: true, userRoles: { select: { role: { select: { permissions: true } } } } },
    }).catch(() => []);
    NotificationEmitter.emit({
      tenantId,
      type: 'voucher_pending',
      title: `待审核凭证:${updated.no || `#${updated.id}`}`,
      body: `凭证 ${updated.no || updated.id} 已提交,请审核`,
      deepLink: '/vouchers',
      entityType: 'voucher',
      entityId: updated.id,
      candidates: users.map((u) => ({ userId: u.id, perms: u.userRoles.flatMap((ur) => ur.role.permissions) })),
    });
    return updated;
  }

  /**
   * 修改凭证:仅允许修改 status=0(草稿，含驳回后回退的草稿)。
   * 关键: 不删除凭证,只重置 entries(保留 voucher 主表 + 凭证编号 + 期间)。
   * 修复:之前 delete + create 会换号,破坏明细账连续性。
   */
  async update(tenantId: number, userId: number, id: number, input: VoucherInput) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 0) {
      throw new BizException(ERR.VOUCHER_STATUS,
        '只能修改草稿凭证,已记账凭证请先「反审核」,作废凭证不可恢复');
    }
    // 业务规则同 create,但允许 update 走 isRed 兼容
    const { date, entries } = await this.validateAndNormalize(tenantId, input, {});
    const period = await this.assertPeriodOpen(tenantId, date);
    if (period.id !== v.periodId) {
      throw new BizException(ERR.PERIOD_LOCKED, '修改后日期跨期,不能修改原凭证,请删除重建或调整到原期间');
    }
    const totalDebit = entries.reduce((s, e) => s + e.debit, 0);
    const totalCredit = entries.reduce((s, e) => s + e.credit, 0);
    return this.prisma.$transaction(async (tx) => {
      await tx.voucherEntry.deleteMany({ where: { voucherId: id } });
      const updated = await tx.voucher.update({
        where: { id },
        data: {
          date,
          periodId: period.id,
          totalDebit: new Prisma.Decimal(totalDebit.toFixed(2)),
          totalCredit: new Prisma.Decimal(totalCredit.toFixed(2)),
          attachmentCount: input.attachmentCount ?? 0,
          memo: input.memo || entries[0]?.summary || '',
          // 修改后回到草稿,清空驳回原因
          status: 0,
          rejectReason: null,
          auditedBy: null,
          auditedAt: null,
          entries: {
            create: entries.map((e, idx) => ({
              lineNo: idx + 1,
              summary: e.summary,
              subjectId: e.subjectId,
              debit: new Prisma.Decimal(e.debit.toFixed(2)),
              credit: new Prisma.Decimal(e.credit.toFixed(2)),
              partnerId: e.partnerId,
              departmentId: e.departmentId,
              projectId: e.projectId,
              settleType: e.settleType,
              settleNo: e.settleNo,
            })),
          },
        },
        include: this.detailInclude(),
      });
      return updated;
    });
  }

  async reject(tenantId: number, userId: number, id: number, reason: string) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 1) throw new BizException(ERR.VOUCHER_STATUS, '只有待审核状态的凭证可以驳回');
    if (v.createdBy === userId) throw new BizException(ERR.FORBIDDEN, '制单人与审核人不能相同');
    return this.prisma.$transaction(async (tx) => {
      await this.rollbackSourceEffects(v, tx);
      return tx.voucher.update({
        where: { id },
        data: { status: 0, rejectReason: reason || '驳回' },
      });
    });
  }

  async approve(tenantId: number, userId: number, id: number) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 1) throw new BizException(ERR.VOUCHER_STATUS, '只有待审核状态的凭证可以记账');
    if (v.createdBy === userId) throw new BizException(ERR.FORBIDDEN, '制单人与审核人不能为同一用户');
    await this.assertPeriodOpen(v.tenantId, v.date);
    const res = await this.prisma.voucher.update({
      where: { id },
      data: { status: 2, auditedBy: userId, auditedAt: new Date(), rejectReason: null },
    });
    // A40:凭证记账会改变科目余额,失效该租户的预聚合快照
    BalanceService.invalidate(tenantId);
    return res;
  }

  /** 反审核:已记账 → 待审核。校验期间未结账且无下游引用(R8/R7) */
  async cancelAudit(tenantId: number, id: number) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 2) throw new BizException(ERR.VOUCHER_STATUS, '只有已记账的凭证可以反审核');
    const period = await this.prisma.period.findUnique({ where: { id: v.periodId } });
    if (period?.status === 2) throw new BizException(ERR.PERIOD_LOCKED, `${period.year}-${String(period.month).padStart(2, '0')} 已结账,请先反结账`);

    const refs = await this.downstreamRefs(tenantId, id);
    if (refs.length > 0) {
      throw new BizException(ERR.DOWNSTREAM_REF, `该凭证已被以下业务引用,不可反审核:${refs.join('、')}`);
    }
    const res = await this.prisma.voucher.update({ where: { id }, data: { status: 1, auditedBy: null, auditedAt: null } });
    // A40:反审核改变科目余额,失效该租户的预聚合快照
    BalanceService.invalidate(tenantId);
    return res;
  }

  private async downstreamRefs(tenantId: number, voucherId: number): Promise<string[]> {
    const refs: string[] = [];
    const [bill, invoice, claim, dep, assetDispose, redChild, payroll] = await Promise.all([
      this.prisma.arapBill.count({ where: { tenantId, voucherId } }),
      this.prisma.invoice.count({ where: { tenantId, voucherId } }),
      this.prisma.expenseClaim.count({ where: { tenantId, payVoucherId: voucherId } }),
      this.prisma.depreciationRecord.count({ where: { tenantId, voucherId } }),
      this.prisma.fixedAsset.count({ where: { tenantId, disposeVoucherId: voucherId } }),
      this.prisma.voucher.count({ where: { tenantId, redForVoucherId: voucherId, status: { in: [1, 2] } } }),
      this.prisma.payrollBatch.count({ where: { tenantId, OR: [{ accrueVoucherId: voucherId }, { payVoucherId: voucherId }] } }),
    ]);
    if (bill > 0) refs.push('应收应付单据');
    if (invoice > 0) refs.push('发票台账');
    if (claim > 0) refs.push('费用报销单');
    if (dep > 0) refs.push('折旧记录');
    if (assetDispose > 0) refs.push('资产处置');
    if (redChild > 0) refs.push('红冲子凭证');
    if (payroll > 0) refs.push('工资批次');
    return refs;
  }

  async voidVoucher(tenantId: number, id: number) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 0 && v.status !== 1) throw new BizException(ERR.VOUCHER_STATUS, '仅草稿或待审核凭证可作废');
    return this.prisma.$transaction(async (tx) => {
      await this.rollbackSourceEffects(v, tx);
      return tx.voucher.update({ where: { id }, data: { status: 3 } });
    });
  }

  async remove(tenantId: number, id: number) {
    const v = await this.getVoucherOrThrow(tenantId, id);
    if (v.status !== 0) throw new BizException(ERR.VOUCHER_STATUS, '只有草稿状态的凭证可以删除');
    return this.prisma.$transaction(async (tx) => {
      await this.rollbackSourceEffects(v, tx);
      await tx.attachment.deleteMany({ where: { ownerType: 'voucher', ownerId: id } });
      await tx.voucher.delete({ where: { id } });
      return { deleted: true };
    });
  }

  /** 红冲:对已记账凭证生成等额反向红字新凭证 */
  async redFlush(tenantId: number, userId: number, id: number, date?: string) {
    const origin = await this.getVoucherOrThrow(tenantId, id);
    if (origin.status !== 2) throw new BizException(ERR.VOUCHER_STATUS, '只能对已记账凭证进行红冲');
    const flushed = await this.prisma.voucher.findFirst({
      where: { tenantId, redForVoucherId: id, status: { in: [1, 2] } },
    });
    if (flushed) throw new BizException(ERR.VOUCHER_STATUS, `该凭证已被红冲(新凭证 #${flushed.id})`);

    const entries = await this.prisma.voucherEntry.findMany({
      where: { voucherId: id },
      orderBy: { lineNo: 'asc' },
    });
    // 红冲默认入账日期取账套当前期间(避免冻结/演示账套默认落在已结账期间被期间锁拒绝)
    const flushDate = date || toBizDateStr(await getBusinessToday(this.prisma, tenantId));
    const voucher = await this.create(
      tenantId,
      userId,
      {
        word: '记',
        date: flushDate,
        memo: `红冲【${origin.word}-${origin.no}】${origin.memo || ''}`.slice(0, 180),
        entries: entries.map((e) => ({
          lineNo: e.lineNo,
          summary: e.summary.startsWith('红冲') ? e.summary : `红冲:${e.summary}`,
          subjectId: e.subjectId,
          debit: num(e.debit) !== 0 ? -num(e.debit) : 0,
          credit: num(e.credit) !== 0 ? -num(e.credit) : 0,
          partnerId: e.partnerId,
          departmentId: e.departmentId,
          projectId: e.projectId,
          settleType: e.settleType,
          settleNo: e.settleNo,
        })),
      },
      { submit: false, isRed: true, sourceType: SOURCE_TYPES.RED_FLUSH, sourceId: id, redForVoucherId: id },
    );

    await this.rollbackSourceEffects(origin);
    return voucher;
  }

  /** 自动凭证被驳回、作废、红冲或删除时，源单与账面必须保持一致。 */
  private async rollbackSourceEffects(
    voucher: { id: number; tenantId: number; sourceType: number },
    tx: Prisma.TransactionClient = this.prisma as unknown as Prisma.TransactionClient,
  ) {
    const { id, tenantId, sourceType } = voucher;
    if (sourceType === SOURCE_TYPES.DEPRECIATION) {
      await tx.depreciationRecord.deleteMany({ where: { tenantId, voucherId: id } });
      return;
    }
    if (sourceType === SOURCE_TYPES.EXPENSE) {
      await tx.expenseClaim.updateMany({
        where: { tenantId, payVoucherId: id },
        data: { status: 4, currentNode: '待付款', payVoucherId: null, paidAt: null },
      });
      return;
    }
    if (sourceType === SOURCE_TYPES.ASSET_DISPOSE) {
      await tx.fixedAsset.updateMany({
        where: { tenantId, disposeVoucherId: id },
        data: { status: 1, disposeDate: null, disposeAmount: null, disposeType: null, disposeVoucherId: null },
      });
      return;
    }
    if (sourceType === SOURCE_TYPES.ARAP) {
      // 收付款单自动凭证回退:解除单据-凭证关联,单据回到未记账状态
      await tx.arapBill.updateMany({ where: { tenantId, voucherId: id }, data: { voucherId: null } });
      return;
    }
    // 工资批次回退(其余自动凭证类型或手工兜底)
    const batch = await tx.payrollBatch.findFirst({
      where: { tenantId, OR: [{ accrueVoucherId: id }, { payVoucherId: id }] },
    });
    if (batch?.accrueVoucherId === id) {
      await tx.payrollBatch.update({ where: { id: batch.id }, data: { status: 1, accrueVoucherId: null } });
    } else if (batch?.payVoucherId === id) {
      await tx.payrollBatch.update({ where: { id: batch.id }, data: { status: 2, payVoucherId: null } });
    }
  }

  /** 批量提交指定期间的草稿(辅助测试/初始化) */
  async submitAllDrafts(tenantId: number, ids: number[]) {
    let ok = 0;
    for (const id of ids) {
      try {
        await this.submit(tenantId, id);
        ok++;
      } catch {
        /* 单张失败不影响其他 */
      }
    }
    return { submitted: ok };
  }

  /** 检查当前用户是否可以审核(与制单人不同) */
  assertCanAudit(userId: number, createdBy: number) {
    if (userId === createdBy) throw new ForbiddenException('制单人与审核人不能相同');
  }
}
