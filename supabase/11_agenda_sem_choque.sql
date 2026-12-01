-- 11 — Agenda sem choque de horário
-- Reunião ativa por lead (independente da etapa) + trava que impede duas reuniões
-- ativas do mesmo closer se sobrepondo (40 min). Idempotente: pode rodar de novo.
-- Choques que já existiam ao rodar pela primeira vez ficam marcados como exceção (reuniao_excecao):
-- continuam ocupando o horário e aparecendo na agenda, só não entram na trava. A exceção cai
-- sozinha quando a reunião é remarcada, cancelada, realizada ou o lead troca de closer.

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_ativa  BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_inicio TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_fim    TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_excecao BOOLEAN NOT NULL DEFAULT false;

-- data (YYYY-MM-DD) + hora (HH:MM) de Brasília → instante. Inválido ou vazio → NULL.
CREATE OR REPLACE FUNCTION crm_reuniao_inicio(p_data TEXT, p_hora TEXT) RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE AS $$
BEGIN
  IF p_data IS NULL OR p_hora IS NULL OR p_hora !~ '^\d{1,2}:\d{2}' THEN RETURN NULL; END IF;
  RETURN (substr(p_data, 1, 10) || ' ' || substring(p_hora from '^\d{1,2}:\d{2}'))::timestamp
         AT TIME ZONE 'America/Sao_Paulo';
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION crm_leads_reuniao() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  libera CONSTANT TEXT[] := ARRAY['reuniao_realizada', 'nao_compareceu', 'declinado', 'descartado'];
BEGIN
  NEW.reuniao_inicio := crm_reuniao_inicio(NEW.data_reuniao::text, NEW.hora_reuniao::text);
  NEW.reuniao_fim    := NEW.reuniao_inicio + interval '40 minutes';

  IF TG_OP = 'INSERT' THEN
    IF NOT COALESCE(NEW.reuniao_ativa, false) THEN
      NEW.reuniao_ativa := COALESCE(NEW.reuniao_agendada, false)
        AND COALESCE(NEW.reuniao_inicio > now(), false) AND NOT (NEW.status_funil = ANY (libera));
    END IF;
  ELSIF NEW.status_funil IS DISTINCT FROM OLD.status_funil AND NEW.status_funil = ANY (libera) THEN
    NEW.reuniao_ativa := false;                         -- desfecho libera o horário
  ELSIF NEW.reuniao_ativa IS NOT DISTINCT FROM OLD.reuniao_ativa THEN   -- quem gravou não mexeu no campo
    IF NEW.reuniao_inicio IS DISTINCT FROM OLD.reuniao_inicio THEN
      NEW.reuniao_ativa := COALESCE(NEW.reuniao_inicio > now(), false); -- marcou ou remarcou
    ELSIF NEW.status_funil IS DISTINCT FROM OLD.status_funil AND NEW.status_funil = 'agendado'
          AND NEW.reuniao_inicio > now() THEN
      NEW.reuniao_ativa := true;                        -- voltou para Agendado com data futura
    END IF;
  END IF;

  IF NEW.reuniao_inicio IS NULL OR NEW.reuniao_ativa IS NULL THEN NEW.reuniao_ativa := false; END IF;

  -- Exceção só vale para o choque que já existia: qualquer mudança na reunião volta a passar pela trava
  IF TG_OP = 'INSERT' THEN
    NEW.reuniao_excecao := false;
  ELSIF NOT NEW.reuniao_ativa OR NEW.reuniao_inicio IS DISTINCT FROM OLD.reuniao_inicio
        OR NEW.vendedor_id IS DISTINCT FROM OLD.vendedor_id OR NOT COALESCE(OLD.reuniao_excecao, false) THEN
    NEW.reuniao_excecao := false;
  END IF;
  RETURN NEW;
END $$;

-- Carga inicial: só na primeira vez (enquanto a trava não existe), sem o trigger, e só leads com reunião.
-- Rodar de novo depois de pronto não reativa reunião cancelada.
DROP TRIGGER IF EXISTS trg_leads_reuniao ON leads;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_reuniao_sem_choque') THEN RETURN; END IF;
  UPDATE leads l
     SET reuniao_inicio = x.ini,
         reuniao_fim    = x.ini + interval '40 minutes',
         reuniao_excecao = false,
         reuniao_ativa  = COALESCE(x.ini > now(), false) AND l.vendedor_id IS NOT NULL
                          AND l.status_funil NOT IN ('nao_compareceu', 'declinado', 'descartado')
    FROM (SELECT id, crm_reuniao_inicio(data_reuniao::text, hora_reuniao::text) AS ini
            FROM leads WHERE data_reuniao IS NOT NULL) x
   WHERE x.id = l.id;
END $$;

CREATE TRIGGER trg_leads_reuniao BEFORE INSERT OR UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION crm_leads_reuniao();

CREATE INDEX IF NOT EXISTS idx_leads_reuniao_ativa ON leads (vendedor_id, reuniao_inicio) WHERE reuniao_ativa;

-- Trava. Na primeira vez, os choques que já existem viram exceção (a reunião de id maior de cada par)
-- e são listados em NOTICE; daí em diante nenhum choque novo entra.
DO $$
DECLARE n INT; lista TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_reuniao_sem_choque') THEN RETURN; END IF;

  SELECT count(*), string_agg(format('%s %s: %s x %s', COALESCE(u.nome, a.vendedor_id::text),
           to_char(a.reuniao_inicio AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI'), a.nome, b.nome), ' | ')
    INTO n, lista
    FROM leads a
    JOIN leads b ON b.vendedor_id = a.vendedor_id AND b.id > a.id AND b.reuniao_ativa
     AND tstzrange(a.reuniao_inicio, a.reuniao_fim) && tstzrange(b.reuniao_inicio, b.reuniao_fim)
    LEFT JOIN users u ON u.id = a.vendedor_id
   WHERE a.reuniao_ativa;

  IF n > 0 THEN
    ALTER TABLE leads DISABLE TRIGGER trg_leads_reuniao;
    UPDATE leads b SET reuniao_excecao = true
     WHERE b.reuniao_ativa AND EXISTS (
       SELECT 1 FROM leads a
        WHERE a.reuniao_ativa AND a.vendedor_id = b.vendedor_id AND a.id < b.id
          AND tstzrange(a.reuniao_inicio, a.reuniao_fim) && tstzrange(b.reuniao_inicio, b.reuniao_fim));
    ALTER TABLE leads ENABLE TRIGGER trg_leads_reuniao;
    RAISE NOTICE '% choque(s) antigo(s) mantido(s) como excecao: %', n, lista;
  END IF;

  ALTER TABLE leads ADD CONSTRAINT leads_reuniao_sem_choque
    EXCLUDE USING gist (vendedor_id WITH =, tstzrange(reuniao_inicio, reuniao_fim) WITH &&)
    WHERE (reuniao_ativa AND NOT reuniao_excecao AND vendedor_id IS NOT NULL AND reuniao_inicio IS NOT NULL);
END $$;

-- Conferência: choques antigos que ficaram como exceção (vazio = nenhum)
SELECT u.nome AS closer, to_char(l.reuniao_inicio AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI') AS horario, l.nome AS lead
  FROM leads l LEFT JOIN users u ON u.id = l.vendedor_id
 WHERE l.reuniao_excecao ORDER BY l.reuniao_inicio;
