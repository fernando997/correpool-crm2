import type { SupabaseClient } from '@supabase/supabase-js'

// Regra única da agenda: horário ocupado = existe reunião ATIVA do closer que se
// sobrepõe aos 40 min da reunião. Não depende da etapa do lead.
// A garantia final é a constraint leads_reuniao_sem_choque (supabase/11_agenda_sem_choque.sql);
// isto aqui só dá a mensagem amigável antes de gravar.

export const DURACAO_MIN = 40
export const ETAPAS_QUE_LIBERAM = ['reuniao_realizada', 'nao_compareceu', 'declinado', 'descartado']

// Brasília é UTC-3 fixo (sem horário de verão desde 2019)
export function inicioFim(data: string, hora: string): { inicio: Date; fim: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !/^\d{2}:\d{2}$/.test(hora)) return null
  const inicio = new Date(`${data}T${hora}:00-03:00`)
  if (Number.isNaN(inicio.getTime())) return null
  return { inicio, fim: new Date(inicio.getTime() + DURACAO_MIN * 60_000) }
}

// Reunião ativa de outro lead que ocupa o horário. Data passada não ocupa nada (o banco não ativa).
export async function conflitoDe(
  db: SupabaseClient, vendedorId: string, data: string, hora: string, ignorarLeadId?: string,
): Promise<{ lead_id: string; lead_nome: string; hora: string } | null> {
  const p = inicioFim(data, hora)
  if (!p || p.inicio.getTime() <= Date.now()) return null
  let q = db.from('leads').select('id, nome, hora_reuniao')
    .eq('vendedor_id', vendedorId).eq('reuniao_ativa', true)
    .lt('reuniao_inicio', p.fim.toISOString()).gt('reuniao_fim', p.inicio.toISOString())
    .limit(1)
  if (ignorarLeadId) q = q.neq('id', ignorarLeadId)
  const { data: rows } = await q
  const r = rows?.[0]
  return r
    ? { lead_id: r.id as string, lead_nome: (r.nome as string) || 'outro lead', hora: String(r.hora_reuniao ?? '').slice(0, 5) }
    : null
}

// Violação da EXCLUDE constraint (duas gravações ao mesmo tempo passam da checagem e param aqui)
export const ehErroDeChoque = (e: { code?: string } | null | undefined) => e?.code === '23P01'

export const mensagemChoque = (closerNome: string, c: { lead_nome: string; hora: string }) =>
  `${closerNome} já tem reunião às ${c.hora} com ${c.lead_nome}. Escolha outro horário (cada reunião ocupa ${DURACAO_MIN} min).`

// "2026-12-03", "09:00:00" → "03/12 09:00"
export const dataHoraCurta = (data: string, hora: string) =>
  `${data.slice(8, 10)}/${data.slice(5, 7)} ${hora.slice(0, 5)}`.trim()
