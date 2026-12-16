-- ============================================================
-- 14_faixas_capital.sql  —  faixas de capital acima de R$ 150 mil
-- 150 a 300 mil, 300 a 500 mil e acima de 500 mil.
-- "acima_150k" continua valendo para quem já está no CRM e para quando não há detalhe.
-- Também: wbraid e gbraid (o Google manda no lugar do gclid em parte dos cliques de iPhone).
-- Rodar no Supabase SQL Editor ANTES do deploy. Idempotente.
-- ============================================================

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_faixa_capital_check;
ALTER TABLE leads ADD CONSTRAINT leads_faixa_capital_check CHECK (faixa_capital IN (
  'nao_informado','ate_30k','de_30k_a_60k','de_60k_a_100k','de_100k_a_150k','acima_150k',
  'de_150k_a_300k','de_300k_a_500k','acima_500k'
));

ALTER TABLE leads        ADD COLUMN IF NOT EXISTS wbraid TEXT;
ALTER TABLE leads        ADD COLUMN IF NOT EXISTS gbraid TEXT;
ALTER TABLE landing_refs ADD COLUMN IF NOT EXISTS wbraid TEXT;
ALTER TABLE landing_refs ADD COLUMN IF NOT EXISTS gbraid TEXT;

-- Conferência: tem que aparecer UMA linha só, com as 9 faixas e colunas_novas = 4
SELECT pg_get_constraintdef(oid) AS regra_faixas,
       (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name IN ('leads', 'landing_refs')
           AND column_name IN ('wbraid', 'gbraid')) AS colunas_novas
  FROM pg_constraint
 WHERE conrelid = 'leads'::regclass AND contype = 'c'
   AND pg_get_constraintdef(oid) ILIKE '%faixa_capital%';
