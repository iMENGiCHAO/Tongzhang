import { Module } from '@nestjs/common';
import { MasterdataController } from './masterdata.controller';
import { MasterdataService } from './masterdata.service';
import { BalanceService } from '../ledger/balance.service';
import { PeriodBalanceStore } from '../ledger/period-balance-store';

@Module({
  controllers: [MasterdataController],
  providers: [MasterdataService, BalanceService, PeriodBalanceStore],
})
export class MasterdataModule {}
