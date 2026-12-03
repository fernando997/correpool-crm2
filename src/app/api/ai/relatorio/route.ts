import { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { autenticar, erro, ok } from '@/lib/apiIa'
import { todas, porIds, acharCloser, rodapeLeitura } from '@/lib/leituraCrm'
import {
  TIPOS, resolverPeriodo, somaDias, inicioDoDia, emMensagens, resumo, comparecimento, agenda, contratos, campanhas,
  type Tipo, type Linha, type Mov, type Usuario, type Relatorio, type Periodo,
} from '@/lib/relatorios'

// GET /api/ai/relatorio?tipo=resumo|comparecimento|agenda|contratos|campanhas&periodo=&inicio=&fim=&closer=
// Relatório calculado no CRM, com o texto pronto para enviar. Somente leitura (escopo relatorios:ler).
// Nunca seleciona telefone, e-mail, senha ou token.

export const dynamic = 'force-dynamic'

const CAMPOS_LEAD = 'id, vendedor_id, origem, status_funil, valor_fechado, valor_contrato'
const CAMPOS_MKT = 'id, status_funil, temperatura, importado_externo, utm_campaign, utm_content, utm_source, valor_fechado, valor_contrato'
const CAMPOS_MOV = 'id, lead_id, de_status, para_status, data'

async function movimentos(db: SupabaseClient, p: Periodo, etapas: string[]) {
  return (await todas(db, 'historico_movimentacoes', CAMPOS_MOV, (q) => q
    .in('para_status', etapas).gte('data', inicioDoDia(p.inicio)).lt('data', inicioDoDia(somaDias(p.fim, 1))))) as unknown as Mov[]
}

// Leads dos movimentos, já filtrados pelo closer (e os movimentos desses leads)
async function comLeads(db: SupabaseClient, movs: Mov[], closerId: string | null) {
  const ids = Array.from(new Set(movs.map((m) => m.lead_id)))
  let leads = await porIds(db, 'leads', CAMPOS_LEAD, 'id', ids)
  if (closerId) leads = leads.filter((l) => l.vendedor_id === closerId)
  const mapa = new Map(leads.map((l) => [String(l.id), l]))
  return { mapa, movs: movs.filter((m) => mapa.has(m.lead_id)) }
}

async function montar(db: SupabaseClient, tipo: Tipo, p: Periodo, closerId: string | null, users: Usuario[]): Promise<Relatorio> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const doCloser = (q: any) => (closerId ? q.eq('vendedor_id', closerId) : q)
  const criadosNoPeriodo = (colunas: string) => todas(db, 'leads', colunas, (q) => doCloser(q.gte('data_criacao', p.inicio).lte('data_criacao', p.fim)))

  if (tipo === 'resumo') {
    const [criados, brutos] = await Promise.all([
      criadosNoPeriodo('id, origem, importado_externo'),
      movimentos(db, p, ['agendado', 'reuniao_realizada', 'nao_compareceu', 'contrato_enviado', 'contrato_assinado', 'fechado', 'declinado']),
    ])
    const { mapa, movs } = await comLeads(db, brutos, closerId)
    return resumo(p, criados.filter((l) => !l.importado_externo), movs, mapa, users)
  }

  if (tipo === 'comparecimento') {
    const agora = Date.now()
    const [brutos, pendentes] = await Promise.all([
      movimentos(db, p, ['reuniao_realizada', 'nao_compareceu']),
      todas(db, 'leads', `${CAMPOS_LEAD}, data_reuniao, hora_reuniao`, (q) => doCloser(q.eq('status_funil', 'agendado').gte('data_reuniao', p.inicio).lte('data_reuniao', p.fim))),
    ])
    const { mapa, movs } = await comLeads(db, brutos, closerId)
    // Sem desfecho = ainda em Agendado e o horário (40 min) já passou
    const semDesfecho = pendentes.filter((l) => {
      const fim = Date.parse(`${l.data_reuniao}T${String(l.hora_reuniao || '23:00').slice(0, 5)}:00-03:00`) + 40 * 60_000
      return fim < agora
    })
    return comparecimento(p, movs, mapa, semDesfecho, users)
  }

  if (tipo === 'agenda') {
    const ativas = await todas(db, 'leads', 'id, nome, vendedor_id, status_funil, reuniao_inicio, reuniao_excecao', (q) => doCloser(q
      .eq('reuniao_ativa', true).gte('reuniao_inicio', inicioDoDia(p.inicio)).lt('reuniao_inicio', inicioDoDia(somaDias(p.fim, 1)))))
    return agenda(p, ativas, users)
  }

  if (tipo === 'contratos') {
    // Situação atual: não depende de período
    const leads = await todas(db, 'leads', 'id, nome, vendedor_id, valor_contrato, valor_estimado', (q) => doCloser(q.eq('status_funil', 'contrato_enviado')))
    const envios = (await porIds(db, 'historico_movimentacoes', CAMPOS_MOV, 'lead_id', leads.map((l) => String(l.id)))) as unknown as Mov[]
    return contratos(leads, envios, users)
  }

  return campanhas(p, await criadosNoPeriodo(CAMPOS_MKT))
}

export async function GET(req: NextRequest) {
  const auth = await autenticar(req, 'relatorios:ler')
  if ('resposta' in auth) return auth.resposta
  const { db } = auth

  const sp = req.nextUrl.searchParams
  const tipo = sp.get('tipo') as Tipo
  if (!TIPOS.includes(tipo)) return erro(400, `tipo inválido. Aceitos: ${TIPOS.join(', ')}`)
  const p = resolverPeriodo(tipo, sp.get('periodo'), sp.get('inicio'), sp.get('fim'))
  if ('erro' in p) return erro(400, p.erro)

  const { data: users, error } = await db.from('users').select('id, nome, tipo')
  if (error) return erro(500, 'Falha ao ler o CRM')

  let closerId: string | null = null
  let closerNome: string | null = null
  const pedido = sp.get('closer')
  if (pedido) {
    const c = acharCloser((users ?? []) as (Usuario & { tipo?: string })[], pedido)
    if ('erro' in c) return erro(400, c.erro)
    closerId = c.id
    closerNome = c.nome
  }

  try {
    const r = await montar(db, tipo, p, closerId, (users ?? []) as Usuario[])
    const agora = new Date()
    const linhas = [...r.linhas]
    if (closerNome) linhas.splice(1, 0, `Closer: ${closerNome}`)
    linhas.push('', rodapeLeitura(agora))
    return ok({
      tipo, periodo: tipo === 'contratos' ? null : p, closer: closerNome, gerado_em: agora.toISOString(),
      textos: emMensagens(linhas), dados: r.dados,
    })
  } catch (e) {
    console.error('[relatorio]', (e as Error).message)
    return erro(500, 'Falha ao montar o relatório')
  }
}
