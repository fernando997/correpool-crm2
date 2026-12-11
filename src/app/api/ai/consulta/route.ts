import { NextRequest } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { autenticar, erro, ok } from '@/lib/apiIa'
import { todas, porIds, acharCloser, rodapeLeitura } from '@/lib/leituraCrm'
import { resolverPeriodo, somaDias, inicioDoDia, emMensagens, type Linha, type Periodo, type Relatorio, type Usuario } from '@/lib/relatorios'
import {
  ETAPAS, MOTIVOS, TEMPERATURAS, AGRUPAMENTOS, consulta, escolher, ficha, estaParado, type Agrupamento, type Filtros,
} from '@/lib/consulta'

// GET /api/ai/consulta — consulta livre do CRM para o Frank, com a resposta já calculada.
//   Filtros: etapa, closer, origem, campanha, criativo, motivo, temperatura, periodo|inicio+fim,
//            data=criacao|entrada, parado_dias, agrupar, listar, limite
//   Ficha:   lead=<parte do nome> ou lead_id=<id>  (aceita só closer junto)
// Somente leitura (escopo relatorios:ler). Nunca seleciona telefone, e-mail, senha ou token.

export const dynamic = 'force-dynamic'

const DE_FILTRO = ['etapa', 'closer', 'origem', 'campanha', 'criativo', 'motivo', 'temperatura', 'periodo', 'inicio', 'fim', 'data', 'parado_dias', 'agrupar', 'listar', 'limite']
const DE_FICHA = ['lead', 'lead_id', 'closer']
const CAMPOS = 'id, nome, status_funil, vendedor_id, origem, utm_campaign, utm_content, temperatura, motivo_perda, data_criacao, ultima_interacao_em, importado_externo, data_reuniao, hora_reuniao, reuniao_ativa'
const CAMPOS_FICHA = `${CAMPOS}, sdr_id, valor_contrato, valor_fechado, valor_estimado`

// % e _ são curingas do ILIKE: o texto pedido tem que casar ao pé da letra
const literal = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

async function buscarLead(db: SupabaseClient, sp: URLSearchParams, closerId: string | null, users: Usuario[]): Promise<Relatorio | { erro: string }> {
  const id = sp.get('lead_id')?.trim()
  const termo = sp.get('lead')?.trim() ?? ''
  if (!id && termo.length < 3) return { erro: 'lead: informe pelo menos 3 letras do nome' }

  let q = db.from('leads').select(CAMPOS_FICHA)
  q = id ? q.eq('id', id) : q.ilike('nome', `%${literal(termo)}%`)
  if (closerId) q = q.eq('vendedor_id', closerId)
  const { data, error } = await q.order('data_criacao', { ascending: false }).limit(11)
  if (error) throw new Error(`leads: ${error.message}`)
  const achados = (data ?? []) as unknown as Linha[]
  if (achados.length !== 1) return escolher(id ?? termo, achados, users)

  const leadId = String(achados[0].id)
  const [movs, notas] = await Promise.all([
    todas(db, 'historico_movimentacoes', 'id, de_status, para_status, usuario_id, data, observacao', (x) => x.eq('lead_id', leadId)),
    todas(db, 'anotacoes', 'id, usuario_id, texto, created_at', (x) => x.eq('lead_id', leadId)),
  ])
  return ficha(achados[0], movs, notas, users)
}

async function filtrar(db: SupabaseClient, sp: URLSearchParams, closer: { id: string; nome: string } | null, users: Usuario[]): Promise<Relatorio | { erro: string }> {
  const lista = (v: string | null) => v?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  const etapas = lista(sp.get('etapa'))
  const etapaRuim = etapas.filter((e) => !ETAPAS.includes(e))
  if (etapaRuim.length) return { erro: `etapa inválida: ${etapaRuim.join(', ')}. Aceitas: ${ETAPAS.join(', ')}` }

  const motivo = sp.get('motivo')
  if (motivo && !MOTIVOS.includes(motivo)) return { erro: `motivo inválido. Aceitos: ${MOTIVOS.join(', ')}` }
  const temperatura = sp.get('temperatura')
  if (temperatura && !TEMPERATURAS.includes(temperatura)) return { erro: `temperatura inválida. Aceitas: ${TEMPERATURAS.join(', ')}` }

  const data = (sp.get('data') ?? 'criacao') as 'criacao' | 'entrada'
  if (!['criacao', 'entrada'].includes(data)) return { erro: 'data aceita: criacao ou entrada' }
  const temPeriodo = Boolean(sp.get('periodo') || sp.get('inicio') || sp.get('fim'))
  let periodo: Periodo | null = null
  if (temPeriodo) {
    const p = resolverPeriodo('resumo', sp.get('periodo'), sp.get('inicio'), sp.get('fim'))
    if ('erro' in p) return p
    periodo = p
  }
  if (data === 'entrada' && (!etapas.length || !periodo)) return { erro: 'data=entrada precisa de etapa e de periodo (ou inicio e fim)' }

  const parado = sp.get('parado_dias')
  if (parado !== null && !/^[1-9]\d{0,3}$/.test(parado)) return { erro: 'parado_dias: informe um número inteiro a partir de 1' }
  const agrupar = (sp.get('agrupar') ?? (closer ? 'etapa' : 'closer')) as Agrupamento
  if (!AGRUPAMENTOS.includes(agrupar)) return { erro: `agrupar inválido. Aceitos: ${AGRUPAMENTOS.join(', ')}` }
  const listar = sp.get('listar')
  if (listar !== null && !['true', 'false'].includes(listar)) return { erro: 'listar aceita true ou false' }
  const limite = sp.get('limite') ?? '30'
  if (!/^\d{1,3}$/.test(limite) || +limite < 1 || +limite > 100) return { erro: 'limite: de 1 a 100' }

  const origem = sp.get('origem')?.trim() || null
  const campanha = sp.get('campanha')?.trim() || null
  const criativo = sp.get('criativo')?.trim() || null
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const comuns = (q: any) => {
    if (closer) q = q.eq('vendedor_id', closer.id)
    if (origem) q = q.eq('origem', origem)
    if (motivo) q = q.eq('motivo_perda', motivo)
    if (temperatura) q = q.eq('temperatura', temperatura)
    if (campanha) q = q.ilike('utm_campaign', `%${literal(campanha)}%`)
    if (criativo) q = q.ilike('utm_content', `%${literal(criativo)}%`)
    return q
  }

  let leads: Linha[]
  const entradaEm = new Map<string, string>()
  if (data === 'entrada' && periodo) {
    const movs = await todas(db, 'historico_movimentacoes', 'id, lead_id, de_status, para_status, data', (q) => q
      .in('para_status', etapas).gte('data', inicioDoDia(periodo!.inicio)).lt('data', inicioDoDia(somaDias(periodo!.fim, 1))))
    for (const m of movs) {
      if (m.de_status === m.para_status) continue          // transferência de closer não é entrada na etapa
      const k = String(m.lead_id)
      if (!entradaEm.has(k) || String(m.data) > entradaEm.get(k)!) entradaEm.set(k, String(m.data))
    }
    const candidatos = await porIds(db, 'leads', `${CAMPOS}`, 'id', Array.from(entradaEm.keys()))
    const tem = (v: unknown, trecho: string | null) => !trecho || String(v ?? '').toLowerCase().includes(trecho.toLowerCase())
    leads = candidatos.filter((l) => (!closer || l.vendedor_id === closer.id) && (!origem || l.origem === origem)
      && (!motivo || l.motivo_perda === motivo) && (!temperatura || l.temperatura === temperatura)
      && tem(l.utm_campaign, campanha) && tem(l.utm_content, criativo))
  } else {
    leads = await todas(db, 'leads', CAMPOS, (q) => {
      q = comuns(q)
      if (etapas.length) q = q.in('status_funil', etapas)
      if (periodo) q = q.gte('data_criacao', periodo.inicio).lte('data_criacao', periodo.fim)
      return q
    })
    // Contagem de leads criados no período: sem os importados, como no resumo
    if (periodo) leads = leads.filter((l) => !l.importado_externo)
  }
  if (parado) leads = leads.filter((l) => estaParado(l, +parado))

  const descricao = [
    closer ? `closer ${closer.nome}` : null, origem ? `origem ${origem}` : null, campanha ? `campanha contém "${campanha}"` : null,
    criativo ? `criativo contém "${criativo}"` : null, motivo ? `motivo ${motivo}` : null, temperatura ? `temperatura ${temperatura}` : null,
  ].filter(Boolean) as string[]
  const f: Filtros = {
    etapas: etapas.length ? etapas : null, periodo, data, paradoDias: parado ? +parado : null,
    agrupar, listar: listar === 'true', limite: +limite, descricao,
  }
  return consulta(f, leads, users, entradaEm)
}

export async function GET(req: NextRequest) {
  const auth = await autenticar(req, 'relatorios:ler')
  if ('resposta' in auth) return auth.resposta
  const { db } = auth

  const sp = req.nextUrl.searchParams
  const emFicha = sp.has('lead') || sp.has('lead_id')
  const aceitos = emFicha ? DE_FICHA : DE_FILTRO
  // Filtro que não existe nunca é ignorado: a resposta viria maior do que o pedido, sem aviso
  const estranhos = Array.from(sp.keys()).filter((k) => !aceitos.includes(k))
  if (estranhos.length) return erro(400, `parâmetro não aceito: ${estranhos.join(', ')}. Aceitos${emFicha ? ' na ficha' : ''}: ${aceitos.join(', ')}`)

  const { data: users, error } = await db.from('users').select('id, nome, tipo')
  if (error) return erro(500, 'Falha ao ler o CRM')

  let closer: { id: string; nome: string } | null = null
  const pedido = sp.get('closer')
  if (pedido) {
    const c = acharCloser((users ?? []) as (Usuario & { tipo?: string })[], pedido)
    if ('erro' in c) return erro(400, c.erro)
    closer = c
  }

  try {
    const r = emFicha
      ? await buscarLead(db, sp, closer?.id ?? null, (users ?? []) as Usuario[])
      : await filtrar(db, sp, closer, (users ?? []) as Usuario[])
    if ('erro' in r) return erro(400, r.erro)
    const agora = new Date()
    return ok({ gerado_em: agora.toISOString(), textos: emMensagens([...r.linhas, '', rodapeLeitura(agora)]), dados: r.dados })
  } catch (e) {
    console.error('[consulta]', (e as Error).message)
    return erro(500, 'Falha ao consultar o CRM')
  }
}
