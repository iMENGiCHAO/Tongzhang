import { Controller, Get, Param, ParseIntPipe, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentTid, Perm } from '../../common/decorators';
import { ReportService } from './report.service';
import { CashFlowService } from './cashflow.service';
import { PrismaService } from '../../prisma.service';
import { buildXlsx, sendXlsx } from '../../common/excel';
import { parseCompareMode, buildComparisonReport } from './report-comparison-service';

@Controller('reports')
export class ReportController {
  constructor(
    private readonly reports: ReportService,
    private readonly cashflow: CashFlowService,
    private readonly prisma: PrismaService,
  ) {}

  /** 现金流量表(小企业会计准则表样;format=xlsx 导出) */
  @Get('cash-flow')
  @Perm('report:view')
  async cashFlow(
    @CurrentTid() tenantId: number,
    @Query('year', ParseIntPipe) year: number,
    @Query('month', ParseIntPipe) month: number,
    @Query('format') format: 'xlsx' | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data = await this.cashflow.generate(tenantId, year, month);
    if (format === 'xlsx') {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      const buf = await buildCfXlsx(tenant?.name || '', year, month, data);
      sendXlsx(res, buf, `现金流量表-${year}-${String(month).padStart(2, '0')}.xlsx`);
      return;
    }
    return data;
  }

  @Get('balance-sheet')
  @Perm('report:view')
  async balanceSheet(
    @CurrentTid() tenantId: number,
    @Query('periodId') periodId: string | undefined,
    @Query('compare') compare: string | undefined,
    @Query('format') format: 'xlsx' | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const s = await this.reports.resolveSeq(tenantId, periodId ? Number(periodId) : undefined);
    const mode = parseCompareMode(compare);
    const built = await buildComparisonReport(this.reports, tenantId, 'BS', s.seq, mode);
    const data: any = built.data;
    if (format === 'xlsx') {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      const buf = await buildBsXlsx(tenant?.name || '', s.year, s.month, data, built.comparison);
      sendXlsx(res, buf, `资产负债表-${s.year}-${String(s.month).padStart(2, '0')}.xlsx`);
      return;
    }
    return { ...data, comparison: built.comparison, compareMode: mode };
  }

  @Get('income')
  @Perm('report:view')
  async income(
    @CurrentTid() tenantId: number,
    @Query('periodId') periodId: string | undefined,
    @Query('fromMonth') fromMonth: string | undefined,
    @Query('compare') compare: string | undefined,
    @Query('format') format: 'xlsx' | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const s = await this.reports.resolveSeq(tenantId, periodId ? Number(periodId) : undefined);
    const start = fromMonth ? s.year * 12 + Math.max(1, Math.min(12, Number(fromMonth))) : s.seq;
    const mode = parseCompareMode(compare);
    const built = await buildComparisonReport(this.reports, tenantId, 'IS', s.seq, mode, !!fromMonth);
    const data: any = fromMonth ? await this.reports.buildReport(tenantId, 'IS', s.seq, start) : built.data;
    if (format === 'xlsx') {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      const buf = await buildIsXlsx(tenant?.name || '', s.year, s.month, data, built.comparison);
      sendXlsx(res, buf, `利润表-${s.year}-${String(s.month).padStart(2, '0')}.xlsx`);
      return;
    }
    return { ...data, comparison: built.comparison, compareMode: mode };
  }

  @Get('balance-summary')
  @Perm('ledger:view')
  async balanceSummary(
    @CurrentTid() tenantId: number,
    @Query('year', ParseIntPipe) year: number,
    @Query('month', ParseIntPipe) month: number,
    @Query('level') level: string | undefined,
    @Query('format') format: 'xlsx' | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data: any = await this.reports.balanceSummary(tenantId, year, month, level ? { level: Number(level) } : {});
    if (format === 'xlsx') {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      const buf = await buildSummaryXlsx(tenant?.name || '', year, month, data);
      sendXlsx(res, buf, `科目余额表-${year}-${String(month).padStart(2, '0')}.xlsx`);
      return;
    }
    return data;
  }

  @Get('detail-ledger/:subjectId')
  @Perm('ledger:view')
  async detailLedger(
    @CurrentTid() tenantId: number,
    @Param('subjectId', ParseIntPipe) subjectId: number,
    @Query('year', ParseIntPipe) year: number,
    @Query('fromMonth', ParseIntPipe) fromMonth: number,
    @Query('toMonth', ParseIntPipe) toMonth: number,
    @Query('format') format: 'xlsx' | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const data: any = await this.reports.detailLedger(tenantId, subjectId, year, fromMonth, toMonth);
    if (format === 'xlsx') {
      const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
      const buf = await buildDetailLedgerXlsx(tenant?.name || '', year, fromMonth, toMonth, data);
      sendXlsx(res, buf, `明细账-${year}-${String(fromMonth).padStart(2, '0')}-${String(toMonth).padStart(2, '0')}.xlsx`);
      return;
    }
    return data;
  }
}

/** 资产负债表 XLSX(左右对照:资产 / 负债及权益,与页面展示一致) */
async function buildBsXlsx(company: string, year: number, month: number, data: any, comparison?: any | null): Promise<Buffer> {
  const period = `${year}-${String(month).padStart(2, '0')}`;
  // buildReport 返回 { rows: { rowKey, rowName, indent, bold, periodValue, ytdValue }[], balanceCheck }
  // 与前端一致:以「资产总计」行为分界,左侧为资产段,右侧为负债及权益段
  const rows: any[] = data?.rows || [];
  const splitIdx = rows.findIndex((r: any) => r.rowKey === 'total_asset');
  const a = splitIdx >= 0 ? rows.slice(0, splitIdx + 1) : rows;
  const b = splitIdx >= 0 ? rows.slice(splitIdx + 1) : [];
  const len = Math.max(a.length, b.length);
  const paired: any[] = [];
  for (let i = 0; i < len; i++) {
    paired.push({
      a_name: a[i]?.rowName || '',
      a_cur: a[i] ? Number(a[i].periodValue ?? 0) : '',
      a_prev: comparison && a[i] ? (comparison.rows.find((r: any) => r.rowKey === a[i].rowKey)?.previous ?? '') : '',
      a_diff: comparison && a[i] ? (comparison.rows.find((r: any) => r.rowKey === a[i].rowKey)?.diff ?? '') : '',
      b_name: b[i]?.rowName || '',
      b_cur: b[i] ? Number(b[i].periodValue ?? 0) : '',
      b_prev: comparison && b[i] ? (comparison.rows.find((r: any) => r.rowKey === b[i].rowKey)?.previous ?? '') : '',
      b_diff: comparison && b[i] ? (comparison.rows.find((r: any) => r.rowKey === b[i].rowKey)?.diff ?? '') : '',
    });
  }
  return await buildXlsx({
    filename: `资产负债表-${period}`,
    companyName: company,
    sheets: [
      {
        name: '资产负债表',
        columns: [
          { header: '资产项目', key: 'a_name', width: 30 },
          { header: '期末余额', key: 'a_cur', width: 18, numFmt: '0.00' },
          ...(comparison ? [
            { header: '上期余额', key: 'a_prev', width: 18, numFmt: '0.00' },
            { header: '差异额', key: 'a_diff', width: 18, numFmt: '0.00' },
          ] : []),
          { header: '负债及权益项目', key: 'b_name', width: 30 },
          { header: '期末余额', key: 'b_cur', width: 18, numFmt: '0.00' },
          ...(comparison ? [
            { header: '上期余额', key: 'b_prev', width: 18, numFmt: '0.00' },
            { header: '差异额', key: 'b_diff', width: 18, numFmt: '0.00' },
          ] : []),
        ],
        rows: paired,
      },
    ],
  });
}

/** 利润表 XLSX */
async function buildIsXlsx(company: string, year: number, month: number, data: any, comparison?: any | null): Promise<Buffer> {
  const compareMap = new Map<string, any>((comparison?.rows || []).map((r: any) => [r.rowKey, r]));
  const period = `${year}-${String(month).padStart(2, '0')}`;
  return await buildXlsx({
    filename: `利润表-${period}`,
    companyName: company,
    sheets: [
      {
        name: '利润表',
        columns: [
          { header: '项目', key: 'name', width: 28 },
          { header: '本期金额', key: 'cur', width: 18, numFmt: '0.00' },
          { header: '本年累计', key: 'cum', width: 18, numFmt: '0.00' },
          ...(comparison ? [
            { header: '对比期', key: 'prev', width: 18, numFmt: '0.00' },
            { header: '差异额', key: 'diff', width: 18, numFmt: '0.00' },
            { header: '差异率', key: 'rate', width: 12 },
          ] : []),
        ],
        // buildReport 返回 { rows: { rowKey, rowName, periodValue(本期), ytdValue(本年累计) }[] }
        rows: (data?.rows || []).map((r: any) => ({
          name: r.rowName || '',
          cur: Number(r.periodValue || 0),
          cum: Number(r.ytdValue || 0),
          ...(comparison ? {
            prev: compareMap.get(r.rowKey)?.previous ?? '',
            diff: compareMap.get(r.rowKey)?.diff ?? '',
            rate: compareMap.get(r.rowKey)?.rate == null ? '' : `${(compareMap.get(r.rowKey).rate * 100).toFixed(1)}%`,
          } : {}),
        })),
      },
    ],
  });
}

/** 科目余额表 XLSX */
async function buildSummaryXlsx(company: string, year: number, month: number, data: any): Promise<Buffer> {
  return await buildXlsx({
    filename: `科目余额表-${year}-${String(month).padStart(2, '0')}`,
    companyName: company,
    sheets: [{
      name: '余额表',
      columns: [
        { header: '科目编码', key: 'code', width: 14 },
        { header: '科目名称', key: 'name', width: 26 },
        { header: '期初借方', key: 'openDebit', width: 16, numFmt: '0.00' },
        { header: '期初贷方', key: 'openCredit', width: 16, numFmt: '0.00' },
        { header: '本期借方', key: 'curDebit', width: 16, numFmt: '0.00' },
        { header: '本期贷方', key: 'curCredit', width: 16, numFmt: '0.00' },
        { header: '期末借方', key: 'endDebit', width: 16, numFmt: '0.00' },
        { header: '期末贷方', key: 'endCredit', width: 16, numFmt: '0.00' },
      ],
      // balanceSummary 返回 { list: { code, name, openDebit, openCredit, debit, credit, ytdDebit, ytdCredit, closeDebit, closeCredit }[], totals }
      rows: [
        ...(data?.list || []).map((r: any) => ({
          code: r.code, name: r.name,
          openDebit: Number(r.openDebit || 0), openCredit: Number(r.openCredit || 0),
          curDebit: Number(r.debit || 0), curCredit: Number(r.credit || 0),
          endDebit: Number(r.closeDebit || 0), endCredit: Number(r.closeCredit || 0),
        })),
        {
          code: '合计', name: '',
          openDebit: Number(data?.totals?.openDebit || 0), openCredit: Number(data?.totals?.openCredit || 0),
          curDebit: Number(data?.totals?.debit || 0), curCredit: Number(data?.totals?.credit || 0),
          endDebit: Number(data?.totals?.closeDebit || 0), endCredit: Number(data?.totals?.closeCredit || 0),
        },
      ],
    }],
  });
}

/** 明细账 XLSX */
async function buildDetailLedgerXlsx(company: string, year: number, fromM: number, toM: number, data: any): Promise<Buffer> {
  return await buildXlsx({
    filename: `明细账-${year}-${fromM}-${toM}`,
    companyName: company,
    sheets: [{
      name: '明细账',
      columns: [
        { header: '日期', key: 'date', width: 14, align: 'center' },
        { header: '凭证号', key: 'voucher', width: 14, align: 'center' },
        { header: '摘要', key: 'summary', width: 30 },
        { header: '借方', key: 'debit', width: 16, numFmt: '0.00' },
        { header: '贷方', key: 'credit', width: 16, numFmt: '0.00' },
        { header: '方向', key: 'dir', width: 8, align: 'center' },
        { header: '余额', key: 'balance', width: 16, numFmt: '0.00' },
      ],
      // detailLedger 返回 { subject, opening: { amount, side }, lines: { date, word, no, summary, debit, credit, direction, balance, balanceSide }[], totals: { debit, credit }, closing: { amount, side } }
      rows: [
        {
          date: '', voucher: '', summary: '期初余额',
          debit: '', credit: '',
          dir: data?.opening?.side || '', balance: Number(data?.opening?.amount || 0),
        },
        ...(data?.lines || []).map((r: any) => ({
          // 用本地时区格式化日期,避免 toISOString(UTC) 导致跨日偏移
          date: r.date
            ? `${new Date(r.date).getFullYear()}-${String(new Date(r.date).getMonth() + 1).padStart(2, '0')}-${String(new Date(r.date).getDate()).padStart(2, '0')}`
            : '',
          voucher: `${r.word ?? ''}-${r.no ?? ''}`,
          summary: r.summary || '',
          debit: Number(r.debit || 0), credit: Number(r.credit || 0),
          dir: r.direction || '', balance: Number(r.balance || 0),
        })),
        {
          date: '', voucher: '', summary: '本期合计',
          debit: Number(data?.totals?.debit || 0), credit: Number(data?.totals?.credit || 0),
          dir: '', balance: '',
        },
        {
          date: '', voucher: '', summary: '期末余额',
          debit: '', credit: '',
          dir: data?.closing?.side || '', balance: Number(data?.closing?.amount || 0),
        },
      ],
    }],
  });
}


/** 现金流量表 xlsx */
async function buildCfXlsx(company: string, year: number, month: number, data: any) {
  return buildXlsx({
    filename: `现金流量表-${year}-${month}`,
    companyName: company,
    sheets: [{
      name: '现金流量表',
      columns: [
        { header: '行次', key: 'no', width: 8, align: 'center' },
        { header: '项目', key: 'name', width: 46 },
        { header: '本期金额', key: 'period', width: 18, numFmt: '#,##0.00' },
        { header: '本年累计', key: 'ytd', width: 18, numFmt: '#,##0.00' },
      ],
      rows: (data?.rows || []).map((r: any) => ({
        no: r.no,
        name: (r.bold ? '' : '  ') + r.name,
        period: Number(r.periodValue || 0),
        ytd: Number(r.ytdValue || 0),
      })),
    }],
  });
}
