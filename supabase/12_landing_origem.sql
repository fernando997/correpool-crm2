-- ============================================================
-- 12_landing_origem.sql  —  IDs do anúncio na ficha do lead
-- Rodar no Supabase SQL Editor ANTES do deploy de /api/landing
-- (sem as colunas, o cadastro da landing falha). Idempotente.
-- ============================================================

ALTER TABLE leads ADD COLUMN IF NOT EXISTS ad_id       TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS adset_id    TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS campaign_id TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS fbclid      TEXT;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS gclid       TEXT;

-- ── Conferência (deve listar 5 linhas) ──
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'leads'
  AND column_name IN ('ad_id', 'adset_id', 'campaign_id', 'fbclid', 'gclid');
