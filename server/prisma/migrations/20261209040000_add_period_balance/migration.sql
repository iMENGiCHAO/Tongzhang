-- 报表按期间预聚合:结账时物化「截至该期间的累计借贷」。
-- 报表读取改为「最近快照 + 其后未结账期间的窗口聚合」,
-- 避免每次对 100 万分录做全量聚合(实测单次 2-3 秒,20 并发下打满 CPU)。
--
-- 安全性前提:已结账期间(Period.status=2)的凭证不可变 ——
--   create/update/approve 均被 assertPeriodOpen 拦截,
--   cancelAudit 显式要求「已结账请先反结账」,
--   remove 仅允许删除草稿凭证。
-- 因此快照在反结账发生前始终成立;反结账时由 PeriodBalanceStore.invalidateFrom 清理。

-- CreateTable
CREATE TABLE "PeriodBalance" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    "subjectId" INTEGER NOT NULL,
    "debit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "credit" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PeriodBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PeriodBalance_tenantId_periodId_idx" ON "PeriodBalance"("tenantId", "periodId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodBalance_tenantId_periodId_subjectId_key" ON "PeriodBalance"("tenantId", "periodId", "subjectId");

-- AddForeignKey
ALTER TABLE "PeriodBalance" ADD CONSTRAINT "PeriodBalance_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodBalance" ADD CONSTRAINT "PeriodBalance_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "Period"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodBalance" ADD CONSTRAINT "PeriodBalance_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "Subject"("id") ON DELETE CASCADE ON UPDATE CASCADE;