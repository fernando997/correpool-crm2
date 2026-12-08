-- ============================================================
-- 10_decisor_presente.sql  —  Campo "decisor presente na call"
-- O closer marca, depois da reunião, se quem decide a compra estava na call.
-- Rodar no Supabase SQL Editor ANTES do deploy do código (a tela grava o campo
-- direto na tabela; sem a coluna, salvar o campo falha). Idempotente.
-- ============================================================

ALTER TABLE leads ADD COLUMN IF NOT EXISTS decisor_presente_call TEXT
  CHECK (decisor_presente_call IN ('sim','nao','nao_informado'));

-- ── Conferência (deve listar 1 linha) ──
-- SELECT column_name, data_type FROM information_schema.columns
-- WHERE table_schema = 'public' AND table_name = 'leads' AND column_name = 'decisor_presente_call';

-- ── Reverter (só se precisar; apaga o que foi marcado) ──
-- ALTER TABLE leads DROP COLUMN IF EXISTS decisor_presente_call;
