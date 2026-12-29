ALTER TABLE "InventoryBalance" ADD COLUMN "minStock" DECIMAL(18,3);
ALTER TABLE "InventoryBalance" ADD CONSTRAINT balance_min_stock_nonneg CHECK ("minStock" >= 0);
