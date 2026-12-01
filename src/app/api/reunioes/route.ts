import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { conflitoDe, mensagemChoque, ehErroDeChoque, dataHoraCurta, inicioFim } from '@/lib/agenda'

// POST /api/reunioes — agendar, remarcar e cancelar reunião pela equipe.
// Passa pelo servidor (e não pelo update otimista do AppContext) para devolver
// o choque de horário na hora. Quem garante de verdade é a trava do banco (SQL 11).

// Destas etapas o lead vai para Agendado ao marcar reunião; de Reunião Feita em diante a etapa fica.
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
  const { data: lead, error: eLead } = await db.from('leads').select('*').eq('id', body.lead_id).maybeSingle()
  if (eLead) return falha(503, 'sem_banco')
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
    if (error || !novo) return falha(500, 'Falha ao cancelar a reunião')
    await historico(lead.status_funil, `Reunião de ${antes ?? 'data não informada'} cancelada`)
    return NextResponse.json({ ok: true, lead: novo })
  }

  const data = body.data ?? '', hora = (body.hora ?? '').slice(0, 5)
  if (!inicioFim(data, hora)) return falha(400, 'Informe a data e o horário da reunião')
  if (!lead.vendedor_id) return falha(400, 'Atribua um closer ao lead antes de agendar')
  const link = (body.link ?? '').trim()

  const { data: closer } = await db.from('users').select('nome').eq('id', lead.vendedor_id).maybeSingle()
  const nomeCloser = (closer?.nome as string) || 'O closer'
  const choque = await conflitoDe(db, lead.vendedor_id, data, hora, lead.id)
  if (choque) return falha(409, mensagemChoque(nomeCloser, choque))

  const novaEtapa = ANTES_DA_REUNIAO.includes(lead.status_funil) ? 'agendado' : lead.status_funil
  const upd: Record<string, unknown> = {
    // Explícito: o trigger só ativa sozinho quando a data muda, e aqui pode ser o mesmo horário de uma reunião cancelada
    reuniao_ativa: inicioFim(data, hora)!.inicio.getTime() > Date.now(),
    reuniao_agendada: true, data_reuniao: data, hora_reuniao: hora, status_funil: novaEtapa, ultima_interacao_em: agora,
  }
  if (link) upd.link_meet = link
  if (lead.status_funil === 'declinado') upd.motivo_perda = null
  if (!lead.data_primeiro_contato) upd.data_primeiro_contato = agora

  const { data: novo, error } = await db.from('leads').update(upd).eq('id', lead.id).select().maybeSingle()
  if (error || !novo) {
    if (ehErroDeChoque(error)) return falha(409, `${nomeCloser} acabou de receber outra reunião nesse horário. Escolha outro.`)
    return falha(500, 'Falha ao salvar a reunião')
  }
  const depois = dataHoraCurta(data, hora)
  await historico(novaEtapa, lead.reuniao_agendada && antes && antes !== depois
    ? `Reunião remarcada: de ${antes} para ${depois}`
    : `Reunião agendada para ${depois}`)
  return NextResponse.json({ ok: true, lead: novo })
}
