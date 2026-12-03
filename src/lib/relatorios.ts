// Relatórios prontos do CRM para o agente Frank (GET /api/ai/relatorio).
// Cada função recebe linhas do banco e devolve os números (dados) e o texto pronto para enviar.
// Funções puras: a busca no banco fica na rota. Nunca incluem telefone nem e-mail.
import { calcMetricasPorCampanha, calcMetricasPorCriativo } from '@/lib/utils'
import { FUNIL_LABELS, type Lead } from '@/types'

export const TIPOS = ['resumo', 'comparecimento', 'agenda', 'contratos', 'campanhas'] as const
export type Tipo = (typeof TIPOS)[number]
export const PERIODOS = ['hoje', 'ontem', 'amanha', '7dias', 'proximos7dias', 'mes', 'mes_passado'] as const

const PERIODO_PADRAO: Record<Tipo, (typeof PERIODOS)[number]> = {
  resumo: 'hoje', comparecimento: '7dias', agenda: 'proximos7dias', contratos: 'hoje', campanhas: 'mes',
}

export interface Periodo { inicio: string; fim: string }
export type Linha = Record<string, unknown>
export interface Mov { lead_id: string; de_status: string | null; para_status: string; data: string }
export interface Usuario { id: string; nome: string }
export interface Relatorio { dados: Record<string, unknown>; linhas: string[] }

// ── Datas (Brasília, UTC-3 fixo) ─────────────────────────────
export const diaBrasilia = (d: Date) => new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10)
export const somaDias = (dia: string, n: number) => new Date(Date.parse(`${dia}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10)
export const inicioDoDia = (dia: string) => new Date(`${dia}T00:00:00-03:00`).toISOString()
export const dataValida = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && somaDias(s, 0) === s

export function resolverPeriodo(tipo: Tipo, periodo: string | null, inicio: string | null, fim: string | null): Periodo | { erro: string } {
  if (inicio || fim) {
    if (!inicio || !fim || !dataValida(inicio) || !dataValida(fim)) return { erro: 'Envie inicio e fim no formato AAAA-MM-DD' }
    if (fim < inicio) return { erro: 'fim deve ser igual ou posterior a inicio' }
    if (Date.parse(fim) - Date.parse(inicio) > 366 * 864e5) return { erro: 'Período máximo: 1 ano' }
    return { inicio, fim }
  }
  const p = periodo ?? PERIODO_PADRAO[tipo]
  const hoje = diaBrasilia(new Date())
  const primeiro = `${hoje.slice(0, 7)}-01`
  switch (p) {
    case 'hoje': return { inicio: hoje, fim: hoje }
    case 'ontem': return { inicio: somaDias(hoje, -1), fim: somaDias(hoje, -1) }
    case 'amanha': return { inicio: somaDias(hoje, 1), fim: somaDias(hoje, 1) }
    case '7dias': return { inicio: somaDias(hoje, -6), fim: hoje }
    case 'proximos7dias': return { inicio: hoje, fim: somaDias(hoje, 6) }
    case 'mes': return { inicio: primeiro, fim: hoje }
    case 'mes_passado': { const ultimo = somaDias(primeiro, -1); return { inicio: `${ultimo.slice(0, 7)}-01`, fim: ultimo } }
    default: return { erro: `periodo inválido. Aceitos: ${PERIODOS.join(', ')}` }
  }
}

// ── Formatação ───────────────────────────────────────────────
const br = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`
const brAno = (dia: string) => `${br(dia)}/${dia.slice(0, 4)}`
export const titulo = (p: Periodo) => (p.inicio === p.fim ? brAno(p.inicio) : `${br(p.inicio)} a ${brAno(p.fim)}`)
const reais = (v: number) => `R$ ${Math.round(v).toLocaleString('pt-BR')}`
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0)
const pctTxt = (v: number) => `${String(v).replace('.', ',')}%`
const limpo = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'sem nome'
const num = (v: unknown) => {
  if (typeof v === 'number') return v
  const n = parseFloat(String(v ?? '').replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.'))
  return Number.isFinite(n) ? n : 0
}
const nomeDe = (us: Usuario[]) => {
  const m = new Map(us.map((u) => [u.id, u.nome]))
  return (id: unknown) => m.get(String(id ?? '')) ?? 'Sem closer'
}

// Divide o texto em mensagens que cabem no Telegram/WhatsApp, sem cortar linhas
export function emMensagens(linhas: string[], max = 3500): string[] {
  const out: string[] = []
  let atual = ''
  for (const bruta of linhas) {
    const l = bruta.slice(0, max)
    if (atual && atual.length + l.length + 1 > max) { out.push(atual); atual = '' }
    atual = atual ? `${atual}\n${l}` : l
  }
  if (atual) out.push(atual)
  return out
}

// ── Eventos do histórico ─────────────────────────────────────
// Transferência grava de = para e não é mudança de etapa.
const mudancas = (movs: Mov[]) => movs.filter((m) => m.de_status !== m.para_status)
const leadsQueEntraram = (movs: Mov[], etapa: string) => new Set(mudancas(movs).filter((m) => m.para_status === etapa).map((m) => m.lead_id))

// Desfecho da reunião: vale o último registro do período (falta corrigida para realizada conta como realizada)
function desfechos(movs: Mov[]) {
  const ult = new Map<string, Mov>()
  for (const m of mudancas(movs)) {
    if (m.para_status !== 'reuniao_realizada' && m.para_status !== 'nao_compareceu') continue
    const a = ult.get(m.lead_id)
    if (!a || Date.parse(m.data) > Date.parse(a.data)) ult.set(m.lead_id, m)
  }
  const realizadas = new Set<string>(), faltas = new Set<string>()
  ult.forEach((m, id) => (m.para_status === 'reuniao_realizada' ? realizadas : faltas).add(id))
  return { realizadas, faltas }
}

// ── 1. Resumo do período ─────────────────────────────────────
export function resumo(p: Periodo, novos: Linha[], movs: Mov[], leadsDosMovs: Map<string, Linha>, users: Usuario[]): Relatorio {
  const nome = nomeDe(users)
  const { realizadas, faltas } = desfechos(movs)
  const grupos = {
    reunioes_marcadas: leadsQueEntraram(movs, 'agendado'),
    reunioes_realizadas: realizadas,
    faltas,
    contratos_enviados: leadsQueEntraram(movs, 'contrato_enviado'),
    contratos_assinados: leadsQueEntraram(movs, 'contrato_assinado'),
    fechados: leadsQueEntraram(movs, 'fechado'),
    declinados: leadsQueEntraram(movs, 'declinado'),
  }
  type Chave = keyof typeof grupos
  const chaves = Object.keys(grupos) as Chave[]
  const valor = Array.from(grupos.fechados).reduce((s, id) => {
    const l = leadsDosMovs.get(id)
    return s + num(l?.valor_fechado ?? l?.valor_contrato)
  }, 0)
  const totais = {
    leads_novos: novos.length,
    ...(Object.fromEntries(chaves.map((k) => [k, grupos[k].size])) as Record<Chave, number>),
    valor_fechado: valor,
  }

  const origens: Record<string, number> = {}
  for (const l of novos) { const o = String(l.origem || 'sem origem'); origens[o] = (origens[o] ?? 0) + 1 }

  const closers = new Map<string, Record<Chave, number>>()
  for (const k of chaves) {
    grupos[k].forEach((id) => {
      const c = nome(leadsDosMovs.get(id)?.vendedor_id)
      if (!closers.has(c)) closers.set(c, Object.fromEntries(chaves.map((x) => [x, 0])) as Record<Chave, number>)
      closers.get(c)![k]++
    })
  }
  const porCloser = Array.from(closers, ([closer, v]) => ({ closer, ...v }))
    .sort((a, b) => b.reunioes_marcadas - a.reunioes_marcadas || b.reunioes_realizadas - a.reunioes_realizadas)

  const linhas = [
    `📊 Resumo ${titulo(p)}`,
    `Leads novos: ${totais.leads_novos}`,
    `Reuniões marcadas: ${totais.reunioes_marcadas}`,
    `Reuniões realizadas: ${totais.reunioes_realizadas} · Faltas: ${totais.faltas}`,
    `Contratos enviados: ${totais.contratos_enviados} · Assinados: ${totais.contratos_assinados}`,
    `Fechados: ${totais.fechados} (${reais(valor)})`,
    `Declinados: ${totais.declinados}`,
  ]
  if (porCloser.length) {
    linhas.push('', 'Por closer (marcadas / realizadas / faltas / contratos / fechados):')
    porCloser.forEach((c) => linhas.push(`• ${c.closer}: ${c.reunioes_marcadas} / ${c.reunioes_realizadas} / ${c.faltas} / ${c.contratos_enviados} / ${c.fechados}`))
  }
  const topOrigens = Object.entries(origens).sort((a, b) => b[1] - a[1])
  if (topOrigens.length) linhas.push('', 'Leads novos por origem:', ...topOrigens.slice(0, 8).map(([o, n]) => `• ${o}: ${n}`))
  return { dados: { totais, por_closer: porCloser, leads_novos_por_origem: origens }, linhas }
}

// ── 2. Comparecimento e faltas ───────────────────────────────
export function comparecimento(p: Periodo, movs: Mov[], leadsDosMovs: Map<string, Linha>, semDesfecho: Linha[], users: Usuario[]): Relatorio {
  const nome = nomeDe(users)
  const { realizadas, faltas } = desfechos(movs)
  type G = { realizadas: number; faltas: number; sem_desfecho: number }
  const porCloser = new Map<string, G>(), porOrigem = new Map<string, G>()
  const conta = (l: Linha | undefined, campo: keyof G) => {
    for (const [mapa, k] of [[porCloser, nome(l?.vendedor_id)], [porOrigem, String(l?.origem || 'sem origem')]] as const) {
      if (!mapa.has(k)) mapa.set(k, { realizadas: 0, faltas: 0, sem_desfecho: 0 })
      mapa.get(k)![campo]++
    }
  }
  realizadas.forEach((id) => conta(leadsDosMovs.get(id), 'realizadas'))
  faltas.forEach((id) => conta(leadsDosMovs.get(id), 'faltas'))
  semDesfecho.forEach((l) => conta(l, 'sem_desfecho'))

  const taxa = (g: { realizadas: number; faltas: number }) => pct(g.realizadas, g.realizadas + g.faltas)
  const totais = { realizadas: realizadas.size, faltas: faltas.size, sem_desfecho: semDesfecho.length, taxa_comparecimento_pct: pct(realizadas.size, realizadas.size + faltas.size) }
  const lista = (m: Map<string, G>) => Array.from(m, ([k, g]) => ({ k, ...g, taxa_comparecimento_pct: taxa(g) }))
    .sort((a, b) => b.realizadas + b.faltas - (a.realizadas + a.faltas))
  const closers = lista(porCloser).map(({ k, ...g }) => ({ closer: k, ...g }))
  const origens = lista(porOrigem).map(({ k, ...g }) => ({ origem: k, ...g }))

  const linha = (n: string, g: G & { taxa_comparecimento_pct: number }) =>
    `• ${n}: ${g.realizadas} realizadas, ${g.faltas} faltas (${pctTxt(g.taxa_comparecimento_pct)})${g.sem_desfecho ? `, ${g.sem_desfecho} sem desfecho` : ''}`
  const linhas = [
    `✅ Comparecimento ${titulo(p)}`,
    `Realizadas: ${totais.realizadas} · Faltas: ${totais.faltas} · Comparecimento: ${pctTxt(totais.taxa_comparecimento_pct)}`,
    `Reuniões já passadas sem desfecho marcado: ${totais.sem_desfecho}`,
  ]
  if (closers.length) linhas.push('', 'Por closer:', ...closers.map((c) => linha(c.closer, c)))
  if (origens.length) linhas.push('', 'Por origem:', ...origens.map((o) => linha(o.origem, o)))
  return { dados: { totais, por_closer: closers, por_origem: origens }, linhas }
}

// ── 3. Agenda (reuniões ativas) ──────────────────────────────
export function agenda(p: Periodo, ativas: Linha[], users: Usuario[]): Relatorio {
  const nome = nomeDe(users)
  const reunioes = ativas
    .map((l) => {
      const ini = new Date(String(l.reuniao_inicio))
      return {
        data: diaBrasilia(ini), hora: new Date(ini.getTime() - 3 * 3600_000).toISOString().slice(11, 16),
        closer: nome(l.vendedor_id), lead: limpo(l.nome),
        etapa: FUNIL_LABELS[l.status_funil as keyof typeof FUNIL_LABELS] ?? String(l.status_funil),
        choque: l.reuniao_excecao === true,
      }
    })
    .sort((a, b) => (a.data + a.hora).localeCompare(b.data + b.hora) || a.closer.localeCompare(b.closer))

  const porCloser: Record<string, number> = {}
  reunioes.forEach((r) => { porCloser[r.closer] = (porCloser[r.closer] ?? 0) + 1 })
  const linhas = [`🗓️ Agenda ${titulo(p)}: ${reunioes.length} reunião(ões)`]
  const resumoCloser = Object.entries(porCloser).map(([c, n]) => `${c}: ${n}`).join(' · ')
  if (resumoCloser) linhas.push(resumoCloser)
  let dia = ''
  for (const r of reunioes) {
    if (r.data !== dia) { dia = r.data; linhas.push('', `${br(dia)}:`) }
    linhas.push(`${r.hora} ${r.closer.split(' ')[0]} · ${r.lead}${r.choque ? ' ⚠️ choque de horário' : ''}`)
  }
  return { dados: { total: reunioes.length, por_closer: porCloser, reunioes }, linhas }
}

// ── 4. Contratos enviados sem fechamento ─────────────────────
export function contratos(leads: Linha[], envios: Mov[], users: Usuario[]): Relatorio {
  const nome = nomeDe(users)
  const enviadoEm = new Map<string, string>()
  for (const m of mudancas(envios)) {
    if (m.para_status !== 'contrato_enviado') continue
    const a = enviadoEm.get(m.lead_id)
    if (!a || Date.parse(m.data) > Date.parse(a)) enviadoEm.set(m.lead_id, m.data)
  }
  const hoje = diaBrasilia(new Date())
  const lista = leads.map((l) => {
    const em = enviadoEm.get(String(l.id))
    const dia = em ? diaBrasilia(new Date(em)) : null
    return {
      closer: nome(l.vendedor_id), lead: limpo(l.nome),
      valor: num(l.valor_contrato) || null,
      // valor_estimado é texto livre (ex.: "De R$100 a R$200 mil"): vai como foi escrito, nunca vira número
      estimativa: String(l.valor_estimado ?? '').trim() ? limpo(l.valor_estimado) : null,
      enviado_em: dia, dias_parado: dia ? Math.round((Date.parse(hoje) - Date.parse(dia)) / 864e5) : null,
    }
  }).sort((a, b) => a.closer.localeCompare(b.closer) || (b.dias_parado ?? -1) - (a.dias_parado ?? -1))

  const comValor = lista.filter((c) => c.valor)
  const total = comValor.reduce((s, c) => s + (c.valor ?? 0), 0)
  const linhas = [
    `📄 Contratos enviados sem fechamento: ${lista.length}`,
    total ? `Valor de contrato: ${reais(total)} em ${comValor.length} com valor preenchido` : 'Valor de contrato não preenchido no CRM.',
  ]
  let closer = ''
  for (const c of lista) {
    if (c.closer !== closer) { closer = c.closer; linhas.push('', `${closer} (${lista.filter((x) => x.closer === closer).length}):`) }
    const quando = c.enviado_em ? `enviado em ${br(c.enviado_em)}, há ${c.dias_parado} dia(s)` : 'sem data de envio no histórico'
    const quanto = c.valor ? ` · ${reais(c.valor)}` : c.estimativa ? ` · estimado: ${c.estimativa}` : ''
    linhas.push(`• ${c.lead}: ${quando}${quanto}`)
  }
  return { dados: { total: lista.length, valor_total: total, contratos: lista }, linhas }
}

// ── 5. Campanhas e criativos (mesma regra do painel Marketing) ─
export function campanhas(p: Periodo, leads: Linha[]): Relatorio {
  const ls = leads as unknown as Lead[]
  const resumir = (nome: string, m: { total_leads: number; agendou: number; reuniao_realizada: number; vendas: number; receita_total: number }) => ({
    nome, leads: m.total_leads, agendaram: m.agendou, reunioes: m.reuniao_realizada, vendas: m.vendas, receita: m.receita_total,
    taxa_agendamento_pct: pct(m.agendou, m.total_leads),
  })
  const porVolume = (a: { leads: number }, b: { leads: number }) => b.leads - a.leads
  const camp = calcMetricasPorCampanha(ls).map((m) => resumir(m.campanha, m)).sort(porVolume)
  const cri = calcMetricasPorCriativo(ls).map((m) => resumir(m.utm_content, m)).sort(porVolume)
  const linha = (x: ReturnType<typeof resumir>) =>
    `• ${limpo(x.nome)}: ${x.leads} leads · ${x.agendaram} agendaram (${pctTxt(x.taxa_agendamento_pct)}) · ${x.reunioes} reuniões · ${x.vendas} vendas${x.receita ? ` · ${reais(x.receita)}` : ''}`
  const linhas = [`📣 Campanhas ${titulo(p)} (leads criados no período)`, '', 'Campanhas:', ...camp.slice(0, 10).map(linha), '', 'Criativos:', ...cri.slice(0, 10).map(linha)]
  if (camp.length > 10 || cri.length > 10) linhas.push('', `Mostrando os 10 maiores de ${camp.length} campanhas e ${cri.length} criativos.`)
  return { dados: { campanhas: camp, criativos: cri }, linhas }
}
