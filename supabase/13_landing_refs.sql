-- ============================================================
-- 13_landing_refs.sql  —  Código "Ref: A7K2Q" da landing page
-- No clique do WhatsApp a página guarda aqui a origem da visita com um código
-- curto; o código vai no texto da mensagem e a Camila o grava na ficha.
-- Rodar no Supabase SQL Editor ANTES do deploy. Idempotente.
-- ============================================================

CREATE TABLE IF NOT EXISTS landing_refs (
  codigo       TEXT PRIMARY KEY,
  versao       TEXT,
  pagina       TEXT,
  utm_source   TEXT,
  utm_medium   TEXT,
  utm_campaign TEXT,
  utm_term     TEXT,   -- conjunto
  utm_content  TEXT,   -- criativo
  ad_id        TEXT,
  adset_id     TEXT,
  campaign_id  TEXT,
  fbclid       TEXT,
  gclid        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  lead_id      TEXT,   -- ficha em que o código foi gravado (sem FK: o registro fica se o lead for apagado)
  usado_em     TIMESTAMPTZ
);

-- RLS ligado e SEM policy: só o servidor (service role) acessa
ALTER TABLE landing_refs ENABLE ROW LEVEL SECURITY;

-- ── Conferência (deve mostrar 16) ──
SELECT count(*) AS colunas FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'landing_refs';
