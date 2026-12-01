# Agenda sem choque de horário — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O CRM passa a ser o dono da agenda: nenhum closer pode ter duas reuniões ativas sobrepostas, seja quem for que grave (equipe, Camila, duas conversas ao mesmo tempo).

**Architecture:** Três colunas novas em `leads` (`reuniao_ativa`, `reuniao_inicio`, `reuniao_fim`) mantidas por um trigger, e uma EXCLUDE constraint no Postgres que recusa sobreposição por closer. As rotas (`/api/reunioes` para a equipe, `/api/ai/leads/{id}` para a IA) fazem uma checagem amigável antes e tratam o erro `23P01` da trava como 409. `GET /api/ai/agenda` expõe as reuniões ativas para a Camila.

**Tech Stack:** Next.js 14 App Router, Supabase (Postgres + supabase-js), TypeScript. Sem suíte de testes: a verificação é um script Node contra o localhost + `npx tsc --noEmit`.

**Spec:** `docs/superpowers/specs/2026-12-01-agenda-sem-choque-design.md`

## Global Constraints

- Tudo em pt-BR (UI, identificadores, comentários, commits `feat: …` / `feat(api): …`).
- Duração da reunião: **40 minutos**. Fuso: `America/Sao_Paulo` (UTC-3 fixo).
- Bloqueio é **sempre** (sem "encaixe"), para equipe e IA.
- Etapas que liberam o horário: `reuniao_realizada`, `nao_compareceu`, `declinado`, `descartado`.
- Migração idempotente, rodada à mão pelo Giovanni no SQL Editor do Supabase. Não rodar SQL de escrita por conta própria.
- Não quebrar o modo demo (sem banco): a ficha volta ao comportamento antigo quando a rota responde 503.
- Não fazer commit nem push sem o Giovanni pedir. `CLAUDE.md` fica fora do git.
- O código da Camila na VPS **não** é alterado neste plano; sai só a especificação (Task 6).
- Respostas da API de IA no envelope `{ ok, erro: { codigo, mensagem } }`.

---

### Task 1: Migração `supabase/11_agenda_sem_choque.sql`

**Files:**
- Create: `supabase/11_agenda_sem_choque.sql`

**Interfaces:**
- Produces: colunas `leads.reuniao_ativa boolean`, `leads.reuniao_inicio timestamptz`, `leads.reuniao_fim timestamptz`; constraint `leads_reuniao_sem_choque` (erro Postgres `23P01` em choque); função `crm_reuniao_inicio(text, text)`.

- [ ] **Step 1: Escrever o arquivo**

```sql
-- 11 — Agenda sem choque de horário
-- Reunião ativa por lead (independente da etapa) + trava que impede duas reuniões
-- ativas do mesmo closer se sobrepondo (40 min). Idempotente.

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_ativa  BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_inicio TIMESTAMPTZ;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS reuniao_fim    TIMESTAMPTZ;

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
    IF NOT NEW.reuniao_ativa THEN
      NEW.reuniao_ativa := COALESCE(NEW.reuniao_agendada, false)
        AND NEW.reuniao_inicio > now() AND NOT (NEW.status_funil = ANY (libera));
    END IF;
  ELSIF NEW.status_funil IS DISTINCT FROM OLD.status_funil AND NEW.status_funil = ANY (libera) THEN
    NEW.reuniao_ativa := false;                       -- desfecho libera o horário
  ELSIF NEW.reuniao_ativa IS NOT DISTINCT FROM OLD.reuniao_ativa THEN   -- quem gravou não mandou o campo
    IF NEW.reuniao_inicio IS DISTINCT FROM OLD.reuniao_inicio THEN
      NEW.reuniao_ativa := NEW.reuniao_inicio > now();  -- marcou ou remarcou
    ELSIF NEW.status_funil IS DISTINCT FROM OLD.status_funil AND NEW.status_funil = 'agendado'
          AND NEW.reuniao_inicio > now() THEN
      NEW.reuniao_ativa := true;                        -- voltou para Agendado com data futura
    END IF;
  END IF;

  IF NEW.reuniao_inicio IS NULL THEN NEW.reuniao_ativa := false; END IF;
  RETURN NEW;
END $$;

-- Carga inicial (antes do trigger, para não reprocessar)
DROP TRIGGER IF EXISTS trg_leads_reuniao ON leads;
UPDATE leads SET reuniao_inicio = crm_reuniao_inicio(data_reuniao::text, hora_reuniao::text);
UPDATE leads SET reuniao_fim = reuniao_inicio + interval '40 minutes';
UPDATE leads SET reuniao_ativa = (
  reuniao_inicio > now() AND vendedor_id IS NOT NULL
  AND status_funil NOT IN ('nao_compareceu', 'declinado', 'descartado')
);

CREATE TRIGGER trg_leads_reuniao BEFORE INSERT OR UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION crm_leads_reuniao();

CREATE INDEX IF NOT EXISTS idx_leads_reuniao_ativa ON leads (vendedor_id, reuniao_inicio) WHERE reuniao_ativa;

-- Trava. Só é criada se não houver choque entre reuniões ativas; senão avisa quais são.
DO $$
DECLARE n INT; lista TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_reuniao_sem_choque') THEN RETURN; END IF;
  SELECT count(*), string_agg(format('%s %s: %s x %s', u.nome, to_char(a.reuniao_inicio AT TIME ZONE 'America/Sao_Paulo', 'DD/MM HH24:MI'), a.nome, b.nome), ' | ')
    INTO n, lista
    FROM leads a
    JOIN leads b ON b.vendedor_id = a.vendedor_id AND b.id > a.id AND b.reuniao_ativa
     AND tstzrange(a.reuniao_inicio, a.reuniao_fim) && tstzrange(b.reuniao_inicio, b.reuniao_fim)
    LEFT JOIN users u ON u.id = a.vendedor_id
   WHERE a.reuniao_ativa;
  IF n > 0 THEN
    RAISE EXCEPTION 'Existem % choque(s) de reunião ativa. Resolva e rode de novo: %', n, lista;
  END IF;
  ALTER TABLE leads ADD CONSTRAINT leads_reuniao_sem_choque
    EXCLUDE USING gist (vendedor_id WITH =, tstzrange(reuniao_inicio, reuniao_fim) WITH &&)
    WHERE (reuniao_ativa AND vendedor_id IS NOT NULL AND reuniao_inicio IS NOT NULL);
END $$;
```

Nota: se o `RAISE EXCEPTION` disparar, o SQL Editor desfaz a execução inteira; depois de resolver os choques, basta rodar o arquivo de novo.

- [ ] **Step 2: Conferir sintaxe sem gravar**

Não há Postgres local. Reler o arquivo conferindo: `vendedor_id` é texto (btree_gist cobre), nomes das etapas iguais aos de `src/types/index.ts`.

- [ ] **Step 3: Entregar ao Giovanni para rodar no SQL Editor e aguardar "rodei"**

As tasks 2 a 5 dependem das colunas existirem para o teste final; o código pode ser escrito antes.

---

### Task 2: `src/lib/agenda.ts` + API da IA (409 e `GET /api/ai/agenda`)

**Files:**
- Create: `src/lib/agenda.ts`
- Create: `src/app/api/ai/agenda/route.ts`
- Modify: `src/lib/apiIa.ts` (`erro` aceita código; `atualizarLead` reconhece `23P01`)
- Modify: `src/app/api/ai/leads/[id]/route.ts`
- Modify: `docs/API-VITOR.md`, `src/app/api-docs/page.tsx`

**Interfaces:**
- Produces (`src/lib/agenda.ts`):
  - `DURACAO_MIN = 40`
  - `ETAPAS_QUE_LIBERAM: string[]`
  - `inicioFim(data: string, hora: string): { inicio: Date; fim: Date } | null`
  - `conflitoDe(db: SupabaseClient, vendedorId: string, data: string, hora: string, ignorarLeadId?: string): Promise<{ lead_id: string; lead_nome: string; hora: string } | null>`
  - `ehErroDeChoque(e: { code?: string } | null | undefined): boolean`
  - `mensagemChoque(closerNome: string, c: { lead_nome: string; hora: string }): string`
  - `dataHoraCurta(data: string, hora: string): string` → `"03/12 09:00"`
- Produces (`apiIa.ts`): `erro(status, mensagem, headers?, codigo?)`.

- [ ] **Step 1: Criar `src/lib/agenda.ts`**

```ts
import type { SupabaseClient } from '@supabase/supabase-js'

// Regra única da agenda: horário ocupado = existe reunião ATIVA do closer que se
// sobrepõe aos 40 min da reunião. A garantia final é a constraint
// leads_reuniao_sem_choque (supabase/11_agenda_sem_choque.sql); isto aqui só dá a mensagem amigável.

export const DURACAO_MIN = 40
export const ETAPAS_QUE_LIBERAM = ['reuniao_realizada', 'nao_compareceu', 'declinado', 'descartado']

// Brasília é UTC-3 fixo (sem horário de verão desde 2019)
export function inicioFim(data: string, hora: string): { inicio: Date; fim: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora)) return null
  const inicio = new Date(`${data}T${hora}:00-03:00`)
  if (Number.isNaN(inicio.getTime())) return null
  return { inicio, fim: new Date(inicio.getTime() + DURACAO_MIN * 60_000) }
}

export async function conflitoDe(
  db: SupabaseClient, vendedorId: string, data: string, hora: string, ignorarLeadId?: string,
): Promise<{ lead_id: string; lead_nome: string; hora: string } | null> {
  const p = inicioFim(data, hora)
  if (!p) return null
  let q = db.from('leads').select('id, nome, hora_reuniao')
    .eq('vendedor_id', vendedorId).eq('reuniao_ativa', true)
    .lt('reuniao_inicio', p.fim.toISOString()).gt('reuniao_fim', p.inicio.toISOString())
    .limit(1)
  if (ignorarLeadId) q = q.neq('id', ignorarLeadId)
  const { data: rows } = await q
  const r = rows?.[0]
  return r ? { lead_id: r.id as string, lead_nome: (r.nome as string) ?? 'outro lead', hora: String(r.hora_reuniao ?? '').slice(0, 5) } : null
}

// Violação da EXCLUDE constraint (duas gravações ao mesmo tempo passam da checagem e param aqui)
export const ehErroDeChoque = (e: { code?: string } | null | undefined) => e?.code === '23P01'

export const mensagemChoque = (closerNome: string, c: { lead_nome: string; hora: string }) =>
  `${closerNome} já tem reunião às ${c.hora} com ${c.lead_nome}. Escolha outro horário (cada reunião ocupa ${DURACAO_MIN} min).`

export const dataHoraCurta = (data: string, hora: string) =>
  `${data.slice(8, 10)}/${data.slice(5, 7)} ${hora.slice(0, 5)}`.trim()
```

- [ ] **Step 2: `erro` com código e `atualizarLead` reconhecendo a trava (`src/lib/apiIa.ts`)**

Trocar a função `erro`:

```ts
export function erro(status: number, mensagem: string, headers?: Record<string, string>, codigo?: string) {
  return NextResponse.json(
    { ok: false, erro: { codigo: codigo ?? CODIGOS[status] ?? 'erro', mensagem } },
    { status, headers },
  )
}
```

Em `atualizarLead`, adicionar `import { ehErroDeChoque } from '@/lib/agenda'` no topo do arquivo e trocar o bloco do update:

```ts
  const { error } = await db.from('leads').update(upd).eq('id', atual.id as string)
  if (error) {
    if (ids.length) await db.from('api_auditoria').delete().in('id', ids)
    if (ehErroDeChoque(error)) {
      return { resposta: erro(409, 'Horário ocupado: o closer já tem reunião nesse horário. Ofereça outro.', undefined, 'horario_ocupado') }
    }
    return { resposta: erro(500, 'Falha ao atualizar lead') }
  }
```

- [ ] **Step 3: Checagem amigável e histórico de remarcação em `src/app/api/ai/leads/[id]/route.ts`**

Adicionar ao import de `@/lib/apiIa` nada novo; adicionar a linha:

```ts
import { conflitoDe, mensagemChoque, dataHoraCurta } from '@/lib/agenda'
```

Logo depois do bloco `// Fila recebe lead, mas não reunião` (antes de `if (novaEtapa) {`), inserir:

```ts
    // ── Choque de horário: mesmo closer, reuniões de 40 min sobrepostas ──
    const dataFinal = (upd.data_reuniao ?? lead.data_reuniao) as string | null
    const horaFinal = String(upd.hora_reuniao ?? lead.hora_reuniao ?? '').slice(0, 5)
    const mexeNaReuniao = body.data_reuniao !== undefined || (etapaFinal === 'agendado' && (novaEtapa || body.vendedor_id !== undefined))
    if (mexeNaReuniao && closerFinal && dataFinal && horaFinal) {
      const choque = await conflitoDe(db, closerFinal, String(dataFinal).slice(0, 10), horaFinal, params.id)
      if (choque) {
        const { data: c } = await db.from('users').select('nome').eq('id', closerFinal).maybeSingle()
        return erro(409, mensagemChoque((c?.nome as string) ?? 'O closer', choque), undefined, 'horario_ocupado')
      }
    }
```

E no final, trocar o bloco `if (novaEtapa) { … }` do histórico por (mantém o texto atual e acrescenta o caso de remarcação sem mudança de etapa):

```ts
    const canal = canalDaOrigem(upd.origem ?? lead.origem)
    const quando = `${upd.data_reuniao ?? ''} ${upd.hora_reuniao ?? ''}`.trim()
    if (novaEtapa) {
      await registrarMovimento(db, params.id, lead.status_funil, novaEtapa, canal.usuario_id,
        novaEtapa === 'agendado'
          ? (lead.status_funil === 'nao_compareceu' ? `Reunião remarcada ${canal.por} ${quando}` : `Reunião agendada ${canal.por} ${quando}`).trim()
          : novaEtapa === 'nao_compareceu' ? `Não compareceu à reunião — marcado ${canal.por}`
            : `Movido ${canal.por}`)
    } else if (body.data_reuniao !== undefined
      && (upd.data_reuniao !== lead.data_reuniao || upd.hora_reuniao !== String(lead.hora_reuniao ?? '').slice(0, 5))) {
      const de = lead.data_reuniao ? dataHoraCurta(String(lead.data_reuniao), String(lead.hora_reuniao ?? '')) : 'sem data'
      await registrarMovimento(db, params.id, lead.status_funil, lead.status_funil, canal.usuario_id,
        `Reunião remarcada ${canal.por}: de ${de} para ${dataHoraCurta(String(upd.data_reuniao), String(upd.hora_reuniao))}`)
    }
```

(remover as duas linhas `const canal`/`const quando` que hoje ficam dentro do `if (novaEtapa)`.)

- [ ] **Step 4: Criar `src/app/api/ai/agenda/route.ts`**

```ts
import { NextRequest } from 'next/server'
import { autenticar, erro, ok } from '@/lib/apiIa'
import { DURACAO_MIN } from '@/lib/agenda'

// GET /api/ai/agenda?de=&ate=&vendedor_id= — reuniões ATIVAS (ocupam horário) por closer.
// Vale qualquer etapa do lead e qualquer closer. Padrão: de agora até +14 dias.
// É a fonte única de "ocupado": o que não está aqui está livre no CRM.

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

export async function GET(req: NextRequest) {
  const auth = await autenticar(req, 'vendedores:listar')
  if ('resposta' in auth) return auth.resposta
  const { db } = auth

  const sp = req.nextUrl.searchParams
  const deTxt = sp.get('de'), ateTxt = sp.get('ate'), vendedorId = sp.get('vendedor_id')
  if ((deTxt && !ISO.test(deTxt)) || (ateTxt && !ISO.test(ateTxt))) {
    return erro(400, 'de/ate inválidos: use ISO 8601 com fuso, ex. 2026-12-03T00:00:00-03:00')
  }
  const de = deTxt ? new Date(deTxt) : new Date()
  const ate = ateTxt ? new Date(ateTxt) : new Date(de.getTime() + 14 * 864e5)
  if (!(ate > de)) return erro(400, 'ate deve ser depois de de')
  if (ate.getTime() - de.getTime() > 62 * 864e5) return erro(400, 'Período máximo: 62 dias')

  let q = db.from('leads').select('id, vendedor_id, reuniao_inicio, reuniao_fim, status_funil')
    .eq('reuniao_ativa', true).not('vendedor_id', 'is', null)
    .gt('reuniao_fim', de.toISOString()).lt('reuniao_inicio', ate.toISOString())
    .order('reuniao_inicio').limit(2000)
  if (vendedorId) q = q.eq('vendedor_id', vendedorId)
  const { data, error } = await q
  if (error) return erro(500, 'Falha ao ler a agenda')

  const { data: us } = await db.from('users').select('id, nome').eq('tipo', 'vendedor')
  const nome = Object.fromEntries((us ?? []).map((u) => [u.id, u.nome]))

  return ok({
    gerado_em: new Date().toISOString(),
    de: de.toISOString(), ate: ate.toISOString(), duracao_min: DURACAO_MIN,
    reunioes: (data ?? []).map((r) => ({
      lead_id: r.id, vendedor_id: r.vendedor_id, vendedor_nome: nome[r.vendedor_id as string] ?? null,
      inicio: r.reuniao_inicio, fim: r.reuniao_fim, etapa: r.status_funil,
    })),
  })
}
```

- [ ] **Step 5: Documentar em `docs/API-VITOR.md`**

Na tabela de rotas, acrescentar a linha:

```markdown
| GET | `/agenda?de=&ate=&vendedor_id=` | Reuniões ativas (horários ocupados) por closer |
```

E, depois da seção do PATCH, acrescentar:

```markdown
**Agenda e choque de horário**

- O CRM é a fonte única de horário ocupado. Cada reunião ocupa 40 min do closer. Duas reuniões ativas do mesmo closer não podem se sobrepor: o PATCH responde **409** com `codigo: "horario_ocupado"`. Ao receber, ofereça outro horário; não repita a mesma chamada.
- **GET /agenda** devolve `{ reunioes: [{ lead_id, vendedor_id, vendedor_nome, inicio, fim, etapa }], duracao_min }`. Padrão: de agora a +14 dias. `de`/`ate` em ISO 8601 com fuso. Inclui todos os closers (Kelly também) e leads em qualquer etapa.
- Uma reunião deixa de ocupar horário quando o lead vai para `reuniao_realizada`, `nao_compareceu`, `declinado` ou `descartado`, quando é remarcada (libera o horário antigo) ou cancelada na ficha.
- Ordem recomendada ao confirmar com o lead: PATCH no CRM (reserva) → criar o evento no Google → PATCH com `link_reuniao`.
- Remarcar: PATCH com a nova `data_reuniao`. Fica no histórico do lead.
```

Na linha dos códigos de erro, acrescentar `horario_ocupado` ao 409.

- [ ] **Step 6: `/api-docs`**

Em `src/app/api-docs/page.tsx`, localizar a lista de rotas da API de escrita da IA (procurar por `/api/ai/vendedores`) e acrescentar, no mesmo formato da entrada de vendedores, a rota `GET /api/ai/agenda` com a descrição "Reuniões ativas (horários ocupados) por closer. PATCH em horário ocupado → 409 horario_ocupado."

- [ ] **Step 7: Tipos**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

---

### Task 3: `POST /api/reunioes` e transferência

**Files:**
- Create: `src/app/api/reunioes/route.ts`
- Modify: `src/app/api/leads/transfer/route.ts`

**Interfaces:**
- Consumes: `conflitoDe`, `mensagemChoque`, `ehErroDeChoque`, `dataHoraCurta`, `inicioFim` de `@/lib/agenda`.
- Produces: `POST /api/reunioes` com corpo `{ acao: 'agendar' | 'cancelar', lead_id: string, usuario_id: string, data?: 'YYYY-MM-DD', hora?: 'HH:MM', link?: string }`. Respostas: `200 { ok: true, lead }`, `400/404/409 { ok: false, erro: string }`, `503 { ok: false, erro: 'sem_banco' }`.

- [ ] **Step 1: Criar a rota**

```ts
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { conflitoDe, mensagemChoque, ehErroDeChoque, dataHoraCurta, inicioFim } from '@/lib/agenda'

// POST /api/reunioes — agendar, remarcar e cancelar reunião pela equipe.
// Passa pelo servidor (e não pelo update otimista do AppContext) para devolver
// o choque de horário na hora. Quem garante de verdade é a trava do banco.

const ANTES_DA_REUNIAO = ['trafego_pago', 'primeiro_contato', 'followup1', 'followup2', 'followup3', 'nao_compareceu', 'declinado']
const falha = (status: number, erro: string) => NextResponse.json({ ok: false, erro }, { status })

export async function POST(req: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return falha(503, 'sem_banco')
  const db = createClient(url, key)

  const body = await req.json().catch(() => null) as Record<string, string> | null
  if (!body?.lead_id || !body.usuario_id || !['agendar', 'cancelar'].includes(body.acao)) {
    return falha(400, 'Informe acao (agendar ou cancelar), lead_id e usuario_id')
  }
  const { data: lead } = await db.from('leads').select('*').eq('id', body.lead_id).maybeSingle()
  if (!lead) return falha(404, 'Lead não encontrado')

  const agora = new Date().toISOString()
  const antes = lead.data_reuniao ? dataHoraCurta(String(lead.data_reuniao), String(lead.hora_reuniao ?? '')) : null
  const historico = (para: string, observacao: string) => db.from('historico_movimentacoes').insert({
    id: crypto.randomUUID(), lead_id: lead.id, de_status: lead.status_funil, para_status: para,
    usuario_id: body.usuario_id, data: agora, observacao,
  })

  if (body.acao === 'cancelar') {
    const { data: novo, error } = await db.from('leads')
      .update({ reuniao_ativa: false, reuniao_agendada: false, ultima_interacao_em: agora })
      .eq('id', lead.id).select().maybeSingle()
    if (error) return falha(500, 'Falha ao cancelar a reunião')
    await historico(lead.status_funil, `Reunião de ${antes ?? 'data não informada'} cancelada`)
    return NextResponse.json({ ok: true, lead: novo })
  }

  const data = body.data ?? '', hora = (body.hora ?? '').slice(0, 5)
  if (!inicioFim(data, hora)) return falha(400, 'Informe data e horário da reunião')
  if (!lead.vendedor_id) return falha(400, 'Atribua um closer ao lead antes de agendar')
  const link = (body.link ?? '').trim()

  const choque = await conflitoDe(db, lead.vendedor_id, data, hora, lead.id)
  const { data: closer } = await db.from('users').select('nome').eq('id', lead.vendedor_id).maybeSingle()
  const nomeCloser = (closer?.nome as string) ?? 'O closer'
  if (choque) return falha(409, mensagemChoque(nomeCloser, choque))

  const novaEtapa = ANTES_DA_REUNIAO.includes(lead.status_funil) ? 'agendado' : lead.status_funil
  const upd: Record<string, unknown> = {
    reuniao_agendada: true, data_reuniao: data, hora_reuniao: hora, status_funil: novaEtapa, ultima_interacao_em: agora,
  }
  if (link) upd.link_meet = link
  if (lead.status_funil === 'declinado') upd.motivo_perda = null
  if (!lead.data_primeiro_contato) upd.data_primeiro_contato = agora

  const { data: novo, error } = await db.from('leads').update(upd).eq('id', lead.id).select().maybeSingle()
  if (error) {
    if (ehErroDeChoque(error)) return falha(409, `${nomeCloser} acabou de receber outra reunião nesse horário. Escolha outro.`)
    return falha(500, 'Falha ao salvar a reunião')
  }
  const remarcou = lead.reuniao_agendada && antes && antes !== dataHoraCurta(data, hora)
  await historico(novaEtapa, remarcou
    ? `Reunião remarcada: de ${antes} para ${dataHoraCurta(data, hora)}`
    : `Reunião agendada para ${dataHoraCurta(data, hora)}`)
  return NextResponse.json({ ok: true, lead: novo })
}
```

- [ ] **Step 2: Transferência com 409 legível (`src/app/api/leads/transfer/route.ts`)**

Trocar o `if (updateError) { … }` por:

```ts
  if (updateError) {
    if (updateError.code === '23P01') {
      return NextResponse.json(
        { error: `${vendedorData.nome} já tem reunião no horário da reunião deste lead. Remarque a reunião antes de transferir.` },
        { status: 409 },
      )
    }
    return NextResponse.json({ error: updateError.message }, { status: 500 })
  }
```

- [ ] **Step 3: Tipos**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

---

### Task 4: Ficha do lead, AppContext e tipos

**Files:**
- Modify: `src/types/index.ts` (interface `Lead`)
- Modify: `src/contexts/AppContext.tsx` (`moveLead`)
- Modify: `src/app/leads/[id]/page.tsx` (`handleSchedule`, bloco "Reunião")

**Interfaces:**
- Consumes: `POST /api/reunioes` (Task 3).
- Produces: `Lead.reuniao_ativa?: boolean`, `Lead.reuniao_inicio?: string`, `Lead.reuniao_fim?: string`.

- [ ] **Step 1: Tipos** — em `src/types/index.ts`, depois de `reuniao_agendada: boolean`:

```ts
  reuniao_ativa?: boolean       // ocupa horário do closer (independe da etapa) — mantido pelo banco
  reuniao_inicio?: string       // timestamptz derivado de data_reuniao + hora_reuniao
  reuniao_fim?: string          // início + 40 min
```

- [ ] **Step 2: `moveLead` espelha a liberação e avisa em choque** (`src/contexts/AppContext.tsx`)

No objeto `updated` de `moveLead`, acrescentar depois de `tempo_resposta_segundos,`:

```ts
            // o trigger do banco libera o horário nesses desfechos; espelha aqui
            ...(['reuniao_realizada', 'nao_compareceu', 'declinado', 'descartado'].includes(newStatus) ? { reuniao_ativa: false } : {}),
```

E trocar o `.then(({ error: e2 }) => { … })` do retry mínimo por:

```ts
              }).eq('id', id).then(({ error: e2 }) => {
                if (!e2) return
                console.error('[moveLead] minimal update also failed:', e2.message)
                if (e2.code === '23P01') {
                  // voltou para Agendado num horário que o closer já ocupou: desfaz na tela
                  setLeads((cur) => cur.map((x) => (x.id === id ? l : x)))
                  alert('Não foi possível mover: o closer já tem outra reunião nesse horário. Remarque pela ficha do lead.')
                }
              })
```

- [ ] **Step 3: `handleSchedule` pela rota** (`src/app/leads/[id]/page.tsx`)

Acrescentar estados junto dos outros `useState` da reunião:

```ts
  const [scheduleErro, setScheduleErro]     = useState('')
  const [scheduleSalvando, setScheduleSalvando] = useState(false)
```

Substituir o `handleSchedule` inteiro por:

```ts
  const fecharAgendamento = () => {
    setShowSchedule(false); setIsRescheduling(false); setScheduleErro('')
    setScheduleForm({ data: '', hora: '', link: '' })
  }

  // Sem banco (modo demo): comportamento antigo, só no estado local
  const agendarLocal = () => {
    updateLead(lead.id, {
      reuniao_agendada: true, data_reuniao: scheduleForm.data, hora_reuniao: scheduleForm.hora,
      link_meet: scheduleForm.link || undefined,
    })
    if (!isRescheduling || lead.status_funil === 'nao_compareceu') moveLead(lead.id, 'agendado')
  }

  const handleSchedule = async () => {
    if (!scheduleForm.data || !scheduleForm.hora) { setScheduleErro('Informe a data e o horário.'); return }
    setScheduleErro(''); setScheduleSalvando(true)
    try {
      const res = await fetch('/api/reunioes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          acao: 'agendar', lead_id: lead.id, usuario_id: currentUser?.id || 'u1',
          data: scheduleForm.data, hora: scheduleForm.hora, link: scheduleForm.link,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.status === 503) agendarLocal()
      else if (!res.ok) { setScheduleErro(json.erro || 'Não foi possível salvar a reunião.'); return }
      // com banco: o estado local chega pelo realtime (UPDATE em leads e INSERT no histórico)
    } catch {
      setScheduleErro('Sem conexão. Tente de novo.'); return
    } finally {
      setScheduleSalvando(false)
    }

    // Google Calendar (igual a antes): evento na agenda de quem está logado
    if (currentUser?.google_refresh_token) {
      try {
        const res = await fetch('/api/google/calendar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            user_id: currentUser.id, lead_id: lead.id, lead_nome: lead.nome, lead_email: lead.email,
            data_reuniao: scheduleForm.data, hora_reuniao: scheduleForm.hora,
          }),
        })
        const { meetLink } = await res.json()
        if (meetLink) updateLead(lead.id, { link_meet: meetLink })
      } catch {
        // falha silenciosa — reunião já salva no CRM
      }
    }
    fecharAgendamento()
  }

  const handleCancelarReuniao = async () => {
    if (!confirm('Cancelar a reunião e liberar o horário do closer?')) return
    const res = await fetch('/api/reunioes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ acao: 'cancelar', lead_id: lead.id, usuario_id: currentUser?.id || 'u1' }),
    }).catch(() => null)
    if (!res || res.status === 503) updateLead(lead.id, { reuniao_agendada: false, reuniao_ativa: false })
    else if (!res.ok) alert('Não foi possível cancelar a reunião.')
  }
```

- [ ] **Step 4: JSX do bloco "Reunião"**

1. No botão "Cancelar" do formulário, trocar o `onClick` por `onClick={fecharAgendamento}`.
2. Trocar o botão de confirmar por:

```tsx
                    <button onClick={handleSchedule} disabled={scheduleSalvando} className="btn-success flex-1 text-xs disabled:opacity-60">
                      {scheduleSalvando ? 'Salvando…' : isRescheduling ? 'Confirmar Reagendamento' : 'Confirmar'}
                    </button>
```

3. Logo antes de `<GoogleCalendarConnectCompact />`, mostrar o erro:

```tsx
                  {scheduleErro && (
                    <p className="text-xs font-semibold rounded-lg p-2" style={{ background: '#FFF1F2', color: '#BE123C', border: '1px solid #FECDD3' }}>
                      {scheduleErro}
                    </p>
                  )}
```

4. Depois do botão "Reagendar Reunião", acrescentar:

```tsx
                  {lead.reuniao_ativa && (
                    <button onClick={handleCancelarReuniao}
                      className="w-full py-2 rounded-lg text-xs font-semibold transition-colors border"
                      style={{ background: '#FFFFFF', color: '#6B7C93', borderColor: '#E0E6ED' }}>
                      Cancelar reunião (libera o horário)
                    </button>
                  )}
```

5. No título do cartão, trocar `<p className="font-bold text-sm" style={{ color: '#B45309' }}>Reunião Agendada</p>` por:

```tsx
                    : <p className="font-bold text-sm" style={{ color: '#B45309' }}>{lead.reuniao_ativa === false ? 'Última reunião (horário liberado)' : 'Reunião Agendada'}</p>}
```

(mantendo o ramo `nao_compareceu` que vem antes do `:`).

- [ ] **Step 5: Tipos**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

---

### Task 5: Página Agenda — só ativas e choques em vermelho

**Files:**
- Modify: `src/app/agenda/page.tsx`

**Interfaces:**
- Consumes: `Lead.reuniao_ativa`, `Lead.reuniao_inicio`, `Lead.reuniao_fim`.

- [ ] **Step 1: Filtro e detecção**

Trocar a linha de `filteredReunioes` por:

```ts
  // Futuras: só as que ocupam horário (reunião ativa). Passadas continuam para consulta.
  // reuniao_ativa indefinido (modo demo, sem a coluna) → mostra como antes.
  const filteredReunioes = leads.filter((l) =>
    l.reuniao_agendada && l.data_reuniao && visibleFilter(l)
    && (l.reuniao_ativa !== false || l.data_reuniao < todayStr))

  // Choque: duas reuniões ativas do mesmo closer se sobrepondo (não deveria existir com a trava do banco)
  const emChoque = new Set<string>()
  const ativasPorCloser: Record<string, typeof leads> = {}
  leads.filter((l) => l.reuniao_ativa && l.reuniao_inicio && l.reuniao_fim && l.vendedor_id)
    .forEach((l) => { (ativasPorCloser[l.vendedor_id] ||= []).push(l) })
  Object.values(ativasPorCloser).forEach((lista) => {
    lista.sort((a, b) => a.reuniao_inicio!.localeCompare(b.reuniao_inicio!))
    for (let i = 1; i < lista.length; i++) {
      if (new Date(lista[i].reuniao_inicio!) < new Date(lista[i - 1].reuniao_fim!)) {
        emChoque.add(lista[i].id); emChoque.add(lista[i - 1].id)
      }
    }
  })
```

- [ ] **Step 2: Destaque**

Nos dois cartões de reunião (lista do dia selecionado e "Próximas Reuniões"), acrescentar à `className` do contêiner `emChoque.has(l.id) && 'ring-2 ring-red-400'` usando `cn(...)`, e dentro do cartão, abaixo do nome:

```tsx
{emChoque.has(l.id) && <p className="text-[10px] font-bold text-red-500">Choque de horário</p>}
```

- [ ] **Step 3: Tipos**

Run: `npx tsc --noEmit`
Expected: sem erros novos.

---

### Task 6: Verificação ponta a ponta, CLAUDE.md e especificação da Camila

**Files:**
- Create: `scripts/testar-agenda.mjs`
- Create: `docs/ESPEC-CAMILA-AGENDA.md`
- Modify: `CLAUDE.md` (local, fora do git)

**Pré-requisito:** Giovanni rodou o SQL 11. `npm run dev` no ar.

- [ ] **Step 1: Script de teste** (`scripts/testar-agenda.mjs`)

Cria um closer e leads de teste (`TESTE CLAUDE agenda`), uma chave de IA temporária, roda os casos e apaga tudo no fim (inclusive em falha).

```js
// node scripts/testar-agenda.mjs [http://localhost:3000]
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

const BASE = process.argv[2] ?? 'http://localhost:3000'
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const U = env.NEXT_PUBLIC_SUPABASE_URL, K = env.SUPABASE_SERVICE_ROLE_KEY
const H = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
const db = async (m, p, b) => { const r = await fetch(`${U}/rest/v1/${p}`, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined }); return { s: r.status, j: await r.json().catch(() => null) } }

const CLOSER = 'teste-claude-closer', CLOSER2 = 'teste-claude-closer2'
const DIA = '2027-03-01'                       // bem no futuro, fora da janela da Camila
const chaveRaw = 'teste_' + randomUUID(), ids = [], falhas = []
const check = (nome, cond, extra = '') => { console.log(`${cond ? ' OK  ' : ' FALHA'} ${nome} ${cond ? '' : extra}`); if (!cond) falhas.push(nome) }
const reuniao = (b) => fetch(`${BASE}/api/reunioes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario_id: CLOSER, ...b }) }).then(async (r) => ({ s: r.status, j: await r.json() }))
const ia = (m, p, b) => fetch(`${BASE}/api/ai${p}`, { method: m, headers: { 'x-ai-key': chaveRaw, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() }, body: b ? JSON.stringify(b) : undefined }).then(async (r) => ({ s: r.status, j: await r.json() }))
const lead = async (id) => (await db('GET', `leads?id=eq.${id}&select=*`)).j[0]

async function novoLead(extra = {}) {
  const id = randomUUID(); ids.push(id)
  const r = await db('POST', 'leads', { id, nome: 'TESTE CLAUDE agenda', telefone: '5511900000000', email: '', observacao: '', data_criacao: '2026-12-01',
    reuniao_agendada: false, temperatura: 'frio', status_funil: 'primeiro_contato', vendedor_id: CLOSER, ...extra })
  if (r.s >= 300) throw new Error('criar lead: ' + JSON.stringify(r.j))
  return id
}

try {
  for (const [id, nome] of [[CLOSER, 'TESTE CLAUDE Closer'], [CLOSER2, 'TESTE CLAUDE Closer 2']]) {
    const r = await db('POST', 'users', { id, nome, email: `${id}@teste.invalid`, senha: randomUUID(), tipo: 'vendedor', closer: true, ativo: true })
    if (r.s >= 300) throw new Error('criar closer: ' + JSON.stringify(r.j))
  }
  const k = await db('POST', 'api_chaves', { nome: 'teste-claude-agenda', hash: createHash('sha256').update(chaveRaw).digest('hex'),
    escopos: ['leads:buscar', 'leads:escrever', 'leads:atribuir', 'vendedores:listar'], ativo: true, limite_por_minuto: 120 })
  if (k.s >= 300) throw new Error('criar chave: ' + JSON.stringify(k.j))

  const [a, b, c, d] = [await novoLead(), await novoLead(), await novoLead(), await novoLead()]

  let r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '09:00' })
  check('agenda A 09:00', r.s === 200 && r.j.lead.status_funil === 'agendado' && r.j.lead.reuniao_ativa === true, JSON.stringify(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '09:00' })
  check('choque exato → 409 com nome do closer', r.s === 409 && /TESTE CLAUDE Closer já tem reunião às 09:00/.test(r.j.erro), JSON.stringify(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '09:30' })
  check('choque parcial 09:30 → 409', r.s === 409, JSON.stringify(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '10:00' })
  check('10:00 livre → 200', r.s === 200, JSON.stringify(r))
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '09:00' })
  check('regravar o mesmo horário do próprio lead → 200', r.s === 200, JSON.stringify(r))

  // IA: 409 horario_ocupado e agenda
  r = await ia('PATCH', `/leads/${c}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T09:00:00-03:00` })
  check('IA em horário ocupado → 409 horario_ocupado', r.s === 409 && r.j.erro?.codigo === 'horario_ocupado', JSON.stringify(r))
  r = await ia('PATCH', `/leads/${c}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T11:00:00-03:00` })
  check('IA em horário livre → 200', r.s === 200, JSON.stringify(r))
  r = await ia('GET', `/agenda?de=${DIA}T00:00:00-03:00&ate=${DIA}T23:59:00-03:00&vendedor_id=${CLOSER}`)
  check('GET /agenda lista as 3 reuniões', r.s === 200 && r.j.reunioes.length === 3 && r.j.duracao_min === 40, JSON.stringify(r))

  // Remarcar em lead que já está em Reunião Feita: continua ocupando, com histórico
  await db('PATCH', `leads?id=eq.${a}`, { status_funil: 'reuniao_realizada' })
  check('Reunião Feita libera o horário', (await lead(a)).reuniao_ativa === false)
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '14:00' })
  check('remarca em Reunião Feita: etapa fica, reunião ativa', r.s === 200 && r.j.lead.status_funil === 'reuniao_realizada' && r.j.lead.reuniao_ativa === true, JSON.stringify(r))
  const h = (await db('GET', `historico_movimentacoes?lead_id=eq.${a}&select=observacao`)).j.map((x) => x.observacao)
  check('histórico registra a remarcação', h.some((o) => /remarcada: de 01\/03 09:00 para 01\/03 14:00/.test(o ?? '')), JSON.stringify(h))
  r = await ia('PATCH', `/leads/${d}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T14:00:00-03:00` })
  check('IA não marca em cima da remarcação (o caso do Matheus)', r.s === 409, JSON.stringify(r))

  // Liberações
  r = await reuniao({ acao: 'cancelar', lead_id: a })
  check('cancelar libera', r.s === 200 && r.j.lead.reuniao_ativa === false, JSON.stringify(r))
  r = await ia('PATCH', `/leads/${d}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T14:00:00-03:00` })
  check('depois do cancelamento, 14:00 aceita', r.s === 200, JSON.stringify(r))
  r = await ia('PATCH', `/leads/${d}`, { etapa: 'nao_compareceu' })
  check('não compareceu libera', r.s === 200 && (await lead(d)).reuniao_ativa === false, JSON.stringify(r))

  // Corrida: duas gravações ao mesmo tempo no mesmo horário → só uma passa
  const [e, f] = [await novoLead(), await novoLead()]
  const par = await Promise.all([e, f].map((id) => reuniao({ acao: 'agendar', lead_id: id, data: DIA, hora: '16:00' })))
  check('corrida: exatamente uma passa', par.filter((x) => x.s === 200).length === 1 && par.filter((x) => x.s === 409).length === 1, JSON.stringify(par.map((x) => x.s)))

  // Transferência para closer ocupado
  const g = await novoLead({ vendedor_id: CLOSER2 })
  await reuniao({ acao: 'agendar', lead_id: g, data: DIA, hora: '10:00' })
  const t = await fetch(`${BASE}/api/leads/transfer`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leadId: g, newVendedorId: CLOSER, currentUserId: CLOSER }) })
  check('transferir para closer ocupado às 10:00 → 409', t.status === 409, String(t.status))
} catch (err) {
  console.error('ERRO', err); falhas.push('exceção')
} finally {
  if (ids.length) {
    await db('DELETE', `historico_movimentacoes?lead_id=in.(${ids.join(',')})`)
    await db('DELETE', `api_auditoria?lead_id=in.(${ids.join(',')})`)
    await db('DELETE', `leads?id=in.(${ids.join(',')})`)
  }
  const ch = (await db('GET', 'api_chaves?nome=eq.teste-claude-agenda&select=id')).j ?? []
  for (const x of ch) { await db('DELETE', `api_idempotencia?chave_id=eq.${x.id}`); await db('DELETE', `api_uso?chave_id=eq.${x.id}`) }
  await db('DELETE', 'api_chaves?nome=eq.teste-claude-agenda')
  await db('DELETE', `users?id=in.(${CLOSER},${CLOSER2})`)
  const sobra = (await db('GET', 'leads?nome=eq.TESTE CLAUDE agenda&select=id')).j
  console.log(`\nLimpeza: ${sobra?.length ?? '?'} lead(s) de teste restantes. ${falhas.length ? 'FALHAS: ' + falhas.join('; ') : 'TUDO OK'}`)
  process.exit(falhas.length ? 1 : 0)
}
```

Antes de rodar, conferir em `supabase/07_api_ia.sql` o nome real da tabela de contagem de uso (`api_uso` é suposição) e ajustar a linha de limpeza; conferir também as colunas obrigatórias de `users` no banco (um `GET users?limit=1`).

- [ ] **Step 2: Rodar**

Run: `node scripts/testar-agenda.mjs`
Expected: todas as linhas ` OK `, final `Limpeza: 0 lead(s) de teste restantes. TUDO OK`, exit 0.

- [ ] **Step 3: Conferir a ficha e a agenda no navegador (Playwright, localhost)**

Com um lead de teste: agendar num horário ocupado mostra a mensagem vermelha no formulário e não fecha; agendar em horário livre fecha e mostra "Reunião Agendada"; "Cancelar reunião" troca o título para "Última reunião (horário liberado)". Em `/agenda`, a reunião cancelada futura some da lista.

- [ ] **Step 4: `docs/ESPEC-CAMILA-AGENDA.md`** (para o Pablo/Frank)

```markdown
# Camila: agenda pelo CRM (especificação)

Contexto: o CRM agora é a fonte única de horário ocupado e recusa choque. Arquivo: `/home/hermes/empresa/vitor/camila/vivo.py` (+ `crm_vigia.py`).

## O que mudou no CRM
- `GET /api/ai/agenda?de=<iso>&ate=<iso>[&vendedor_id=]` → `{ ok, gerado_em, duracao_min: 40, reunioes: [{ lead_id, vendedor_id, vendedor_nome, inicio, fim, etapa }] }`. Mesmo header `x-ai-key`. Padrão: agora até +14 dias. Traz todas as reuniões que ocupam horário: qualquer etapa do lead, qualquer closer (Kelly incluída), marcadas pela Camila ou pela equipe.
- `PATCH /api/ai/leads/{id}` com `data_reuniao` em horário ocupado do closer → **409**, `erro.codigo = "horario_ocupado"`. Reuniões de 40 min não podem se sobrepor.
- Remarcar pelo PATCH (nova `data_reuniao`) libera o horário antigo e fica no histórico.

## O que mudar na Camila
1. **`gravar_agenda_crm` / `_ocupado_crm`:** trocar a leitura de `/analise?etapas=agendado` por `GET /api/ai/agenda`. Casar o closer por `vendedor_id` (mapa id → nome em `CLOSERS`, como já existe `id_crm` da Kelly), não por prefixo do nome. Usar `inicio`/`fim` da resposta. A lista de "pendentes sem desfecho" (passadas, 7 dias) pode continuar vindo do `/analise`.
2. **Falha fechada:** se `agenda_crm.json` tiver mais de 10 min ou não puder ser lido, `horarios_livres` não oferece horário (hoje, com mais de 30 min, considera tudo livre). Em `slot_livre`, o `except` deve devolver `False`, não `True`.
3. **Ordem ao confirmar o horário:** (a) PATCH no CRM com `vendedor_id`, `etapa: agendado`, `data_reuniao` (sem link) — isso reserva; (b) se 200, criar o evento no Google; (c) PATCH com `link_reuniao`. Se (a) devolver 409 `horario_ocupado`: não criar evento, dizer ao lead que o horário acabou de ser preenchido e oferecer outros (`horarios_livres()` de novo, depois de atualizar o cache). Se (b) falhar: manter a reserva no CRM e avisar o Pablo para criar o convite à mão.
4. **Remarcação pelo lead (botão das 8h ou conversa):** ao escolher o novo horário, o mesmo fluxo do item 3 (o PATCH com a nova data já libera a antiga). Se o lead pedir para remarcar e não escolher horário novo, a reunião antiga continua ocupando no CRM até alguém cancelar na ficha ou marcar não compareceu.
5. **Google continua somando** como ocupado (compromissos pessoais do closer). Convite recusado pelo closer deixa de liberar o horário sozinho, porque o CRM segura; o fluxo de `limpeza_recusados.py` (avisar Pablo/Amanda) continua igual. Quando a Amanda trocar o closer, ela deve transferir o lead no CRM (a transferência também é recusada se o novo closer estiver ocupado).

## Como testar
- Marcar pela ficha do CRM uma reunião para o Matheus num horário futuro em lead que NÃO está em Agendado → em até 2 min a Camila não oferece esse horário.
- Mesma coisa para a Kelly.
- Duas conversas de teste escolhendo o mesmo horário ao mesmo tempo → uma confirma, a outra recebe novos horários.
```

- [ ] **Step 5: `CLAUDE.md`**

Na lista de regras da API de IA, acrescentar:

```markdown
   - Agenda: `leads.reuniao_ativa/reuniao_inicio/reuniao_fim` (trigger em `11_agenda_sem_choque.sql`) e a constraint `leads_reuniao_sem_choque` impedem duas reuniões ativas do mesmo closer se sobrepondo (40 min). "Ocupado" não depende da etapa. A equipe agenda/remarca/cancela por `POST /api/reunioes`; a IA recebe 409 `horario_ocupado` e lê `GET /api/ai/agenda`. Helpers em `src/lib/agenda.ts`. Qualquer escrita nova de `data_reuniao`/`hora_reuniao`/`vendedor_id` deve tratar o erro `23P01`.
```

- [ ] **Step 6: Entregar**

Mostrar ao Giovanni a saída do script e pedir autorização para commit (`feat: agenda sem choque de horário (trava no banco, /api/reunioes e /api/ai/agenda)`) e push.
