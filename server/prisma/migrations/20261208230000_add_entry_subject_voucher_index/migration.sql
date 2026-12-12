-- 容量加固:明细账/科目发生额按 subjectId 过滤后再回查凭证。
-- 原有索引只有 (voucherId) 与 (subjectId) 两个单列索引:
--   (voucherId) 支持按凭证取分录,但按科目查时只能全表扫 Voucher 再逐行回查;
--   (subjectId) 能定位科目分录,但取凭证仍要回表,且优化器常误选 Nested Loop。
-- 实测(50 万凭证 / 100 万分录)明细账全年查询 1.8s;
-- 补 (subjectId, voucherId) 复合索引后可走 Index Only Scan 定位分录再按主键取凭证。
CREATE INDEX IF NOT EXISTS "VoucherEntry_subjectId_voucherId_idx"
  ON "VoucherEntry" ("subjectId", "voucherId");