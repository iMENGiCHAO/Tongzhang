-- AlterTable
ALTER TABLE "OperationLog" ADD COLUMN     "tenantId" INTEGER;

-- CreateIndex
CREATE INDEX "OperationLog_tenantId_idx" ON "OperationLog"("tenantId");
