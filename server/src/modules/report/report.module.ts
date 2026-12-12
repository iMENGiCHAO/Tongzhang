import { Module } from '@nestjs/common';
import { ReportController } from './report.controller';
import { ReportService } from './report.service';
import { CashFlowService } from './cashflow.service';
import { BalanceService } from '../ledger/balance.service';
import { PeriodBalanceStore } from '../ledger/period-balance-store';

@Module({
  controllers: [ReportController],
  // BalanceService 现在可选注入 PeriodBalanceStore(用于读结账快照基数),
  // 因此本模块也必须提供它,否则运行时 DI 解析失败。
  providers: [ReportService, CashFlowService, BalanceService, PeriodBalanceStore],
})
export class ReportModule {}
