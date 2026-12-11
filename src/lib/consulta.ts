// Consulta livre do CRM para o agente Frank (GET /api/ai/consulta).
// Funções puras: recebem linhas do banco e devolvem os números e o texto pronto.
// Nunca incluem telefone nem e-mail; o que estiver escrito em texto livre é mascarado.
import { FUNIL_LABELS, FUNIL_ORDER, MOTIVO_PERDA_LABELS, TEMPERATURA_LABELS } from '@/types'
import { diaBrasilia, titulo, type Linha, type Periodo, type Relatorio, type Usuario } from '@/lib/relatorios'

export const ETAPAS: string[] = [...FUNIL_ORDER, 'descartado']
export const MOTIVOS = Object.keys(MOTIVO_PERDA_LABELS)
export const TEMPERATURAS = Object.keys(TEMPERATURA_LABELS)
export const AGRUPAMENTOS = ['closer', 'origem', 'etapa', 'motivo', 'campanha', 'criativo', 'temperatura'] as const
export type Agrupamento = (typeof AGRUPAMENTOS)[number]

// Etapas encerradas: não contam como lead parado
const ENCERRADAS = ['fechado', 'contrato_assinado', 'declinado', 'descartado']

// ── Máscara de dado pessoal escrito em texto livre ───────────
export const mascarar = (s: unknown) => String(s ?? '')
  .replace(/[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+/g, '[e-mail]')
  .replace(/\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}/g, '[documento]')
  .replace(/(?:\+?55[\s.-]?)?(?:\(\d{2}\)|(?<!\d)\d{2})[\s.-]?(?:9[\s.-]?)?\d{4}[\s.-]?\d{4}(?!\d)/g, '[telefone]')
  .replace(/\d{8,}/g, '[número]')

const curto = (s: unknown, max: number) => {
  const t = mascarar(s).replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const nomeLead = (l: Linha) => curto(l.nome, 60) || 'sem nome'
export const etapaTxt = (e: unknown) => FUNIL_LABELS[e as keyof typeof FUNIL_LABELS] ?? (e === 'descartado' ? 'Descartado' : String(e ?? '—'))
const motivoTxt = (m: unknown) => (m ? MOTIVO_PERDA_LABELS[m as keyof typeof MOTIVO_PERDA_LABELS] ?? String(m) : 'Sem motivo')
const tempTxt = (t: unknown) => TEMPERATURA_LABELS[t as keyof typeof TEMPERATURA_LABELS] ?? 'Sem temperatura'
const dataTxt = (v: unknown) => (v ? diaBrasilia(new Date(String(v))) : null)
const br = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}`
const pctTxt = (a: number, b: number) => `${String(b ? Math.round((a / b) * 1000) / 10 : 0).replace('.', ',')}%`
const pessoa = (users: Usuario[], vazio: string) => {
  const m = new Map(users.map((u) => [u.id, u.nome]))
  return (id: unknown) => (id ? m.get(String(id)) ?? String(id) : vazio)
}

export function diasSemInteracao(l: Linha, agora = Date.now()) {
  const ref = l.ultima_interacao_em ?? l.data_criacao
  return ref ? Math.floor((agora - new Date(String(ref)).getTime()) / 864e5) : 0
}

export const estaParado = (l: Linha, minimo: number) =>
  !ENCERRADAS.includes(String(l.status_funil)) && diasSemInteracao(l) >= minimo

const reuniaoTxt = (r: unknown) => {
  const x = r as { data: string; hora: string } | null
  return x ? ` · reunião ${br(x.data)}${x.hora ? ` ${x.hora}` : ''}` : ''
}

// ── Filtros, totais e lista ──────────────────────────────────
export interface Filtros {
  etapas: string[] | null
  periodo: Periodo | null
  data: 'criacao' | 'entrada'
  paradoDias: number | null
  agrupar: Agrupamento
  listar: boolean
  limite: number
  descricao: string[]          // filtros já escritos para o cabeçalho
}

export function consulta(f: Filtros, leads: Linha[], users: Usuario[], entradaEm: Map<string, string>): Relatorio {
  const closer = pessoa(users, 'Sem closer')
  const chave: Record<Agrupamento, (l: Linha) => string> = {
    closer: (l) => closer(l.vendedor_id),
    origem: (l) => String(l.origem || 'sem origem'),
    etapa: (l) => etapaTxt(l.status_funil),
    motivo: (l) => motivoTxt(l.motivo_perda),
    campanha: (l) => curto(l.utm_campaign, 70) || 'sem campanha',
    criativo: (l) => curto(l.utm_content, 70) || 'sem criativo',
    temperatura: (l) => tempTxt(l.temperatura),
  }
  const mapa = new Map<string, number>()
  for (const l of leads) { const k = chave[f.agrupar](l); mapa.set(k, (mapa.get(k) ?? 0) + 1) }
  const grupos = Array.from(mapa, ([nome, total]) => ({ nome, total })).sort((a, b) => b.total - a.total || a.nome.localeCompare(b.nome))

  const filtros = [...f.descricao]
  if (f.etapas) filtros.unshift(`etapa ${f.etapas.map(etapaTxt).join(' ou ')}`)
  if (f.periodo) filtros.push(`${f.data === 'entrada' ? 'entrada na etapa' : 'leads criados'} em ${titulo(f.periodo)}`)
  if (f.paradoDias) filtros.push(`sem interação há ${f.paradoDias} dia(s) ou mais`)

  const linhas = ['🔎 Consulta ao CRM', `Filtros: ${filtros.join(' · ') || 'nenhum (todos os leads)'}`, `Total: ${leads.length}`]
  if (grupos.length) {
    linhas.push('', `Por ${f.agrupar}:`, ...grupos.slice(0, 20).map((g) => `• ${g.nome}: ${g.total} (${pctTxt(g.total, leads.length)})`))
    if (grupos.length > 20) linhas.push(`• outros ${grupos.length - 20} grupos: ${grupos.slice(20).reduce((s, g) => s + g.total, 0)}`)
  }

  let lista: Record<string, unknown>[] | undefined
  if (f.listar && leads.length) {
    const ordem = [...leads].sort((a, b) => {
      if (f.paradoDias) return diasSemInteracao(b) - diasSemInteracao(a)
      if (f.data === 'entrada' && f.periodo) return String(entradaEm.get(String(b.id)) ?? '').localeCompare(String(entradaEm.get(String(a.id)) ?? ''))
      return String(b.data_criacao ?? '').localeCompare(String(a.data_criacao ?? ''))
    })
    lista = ordem.slice(0, f.limite).map((l) => ({
      id: l.id, lead: nomeLead(l), etapa: etapaTxt(l.status_funil), closer: closer(l.vendedor_id),
      origem: l.origem ?? null, criado_em: l.data_criacao ?? null, dias_sem_interacao: diasSemInteracao(l),
      motivo: l.motivo_perda ? motivoTxt(l.motivo_perda) : null,
      campanha: curto(l.utm_campaign, 70) || null, criativo: curto(l.utm_content, 70) || null,
      reuniao: l.data_reuniao
        ? { data: String(l.data_reuniao).slice(0, 10), hora: String(l.hora_reuniao ?? '').slice(0, 5), ativa: l.reuniao_ativa === true }
        : null,
    }))
    linhas.push('', ordem.length > lista.length ? `Leads (Mostrando ${lista.length} de ${ordem.length}):` : 'Leads:')
    for (const x of lista) {
      linhas.push(`• ${x.lead} · ${x.etapa} · ${x.closer} · há ${x.dias_sem_interacao} dia(s) sem interação${x.motivo ? ` · ${x.motivo}` : ''}${reuniaoTxt(x.reuniao)}`)
    }
  }
  return { dados: { total: leads.length, agrupado_por: f.agrupar, grupos, ...(lista ? { lista } : {}) }, linhas }
}

// ── Busca e ficha de um lead ─────────────────────────────────
export function escolher(termo: string, leads: Linha[], users: Usuario[]): Relatorio {
  const closer = pessoa(users, 'Sem closer')
  const encontrados = leads.slice(0, 10).map((l) => ({ id: l.id, lead: nomeLead(l), etapa: etapaTxt(l.status_funil), closer: closer(l.vendedor_id), criado_em: l.data_criacao ?? null }))
  if (!leads.length) return { dados: { encontrados: [] }, linhas: [`Nenhum lead com "${curto(termo, 60)}" no nome.`] }
  return {
    dados: { encontrados, total: leads.length },
    linhas: [
      `Encontrei ${leads.length > 10 ? 'mais de 10' : leads.length} leads com "${curto(termo, 60)}". Qual deles?`,
      ...encontrados.map((x, i) => `${i + 1}. ${x.lead} · ${x.etapa} · ${x.closer}${x.criado_em ? ` · criado em ${br(String(x.criado_em))}` : ''}`),
    ],
  }
}

export function ficha(lead: Linha, movs: Linha[], notas: Linha[], users: Usuario[]): Relatorio {
  const closer = pessoa(users, 'Sem closer')
  const quem = pessoa(users, 'sistema')
  const recentes = (linhas: Linha[], campo: string, n: number) =>
    [...linhas].sort((a, b) => String(b[campo] ?? '').localeCompare(String(a[campo] ?? ''))).slice(0, n)
  const reuniao = lead.data_reuniao
    ? { data: String(lead.data_reuniao).slice(0, 10), hora: String(lead.hora_reuniao ?? '').slice(0, 5), ativa: lead.reuniao_ativa === true }
    : null
  const dados = {
    id: lead.id, lead: nomeLead(lead), etapa: etapaTxt(lead.status_funil), closer: closer(lead.vendedor_id),
    sdr: lead.sdr_id ? quem(lead.sdr_id) : null, origem: lead.origem ?? null,
    campanha: curto(lead.utm_campaign, 90) || null, criativo: curto(lead.utm_content, 90) || null,
    temperatura: tempTxt(lead.temperatura), motivo_perda: lead.motivo_perda ? motivoTxt(lead.motivo_perda) : null,
    criado_em: lead.data_criacao ?? null, dias_sem_interacao: diasSemInteracao(lead), reuniao,
    valor_contrato: lead.valor_contrato ?? null, valor_fechado: lead.valor_fechado ?? null,
    estimado: lead.valor_estimado ? curto(lead.valor_estimado, 60) : null,
    historico: recentes(movs, 'data', 8).map((m) => ({
      data: dataTxt(m.data), de: m.de_status ? etapaTxt(m.de_status) : null, para: etapaTxt(m.para_status),
      por: quem(m.usuario_id), observacao: m.observacao ? curto(m.observacao, 200) : null,
    })),
    anotacoes: recentes(notas, 'created_at', 5).map((a) => ({ data: dataTxt(a.created_at), por: quem(a.usuario_id), texto: curto(a.texto, 300) })),
  }
  const linhas = [
    `👤 ${dados.lead}`,
    `Etapa: ${dados.etapa} · Closer: ${dados.closer}${dados.sdr ? ` · SDR: ${dados.sdr}` : ''}`,
    `Criado em ${dados.criado_em ? br(String(dados.criado_em)) : '—'} · há ${dados.dias_sem_interacao} dia(s) sem interação`,
    `Origem: ${dados.origem ?? 'sem origem'}${dados.campanha ? ` · Campanha: ${dados.campanha}` : ''}${dados.criativo ? ` · Criativo: ${dados.criativo}` : ''}`,
    `Temperatura: ${dados.temperatura}${dados.motivo_perda ? ` · Motivo da perda: ${dados.motivo_perda}` : ''}`,
  ]
  if (reuniao) linhas.push(`Reunião: ${br(reuniao.data)} ${reuniao.hora}${reuniao.ativa ? ' (marcada)' : ''}`)
  const valores = [
    dados.valor_contrato ? `contrato R$ ${Number(dados.valor_contrato).toLocaleString('pt-BR')}` : null,
    dados.valor_fechado ? `fechado R$ ${Number(dados.valor_fechado).toLocaleString('pt-BR')}` : null,
    dados.estimado ? `estimado: ${dados.estimado}` : null,
  ].filter(Boolean)
  if (valores.length) linhas.push(`Valores: ${valores.join(' · ')}`)
  if (dados.historico.length) {
    linhas.push('', 'Últimas movimentações:')
    dados.historico.forEach((h) => linhas.push(`• ${h.data ? br(h.data) : '—'} ${h.de && h.de !== h.para ? `${h.de} → ` : ''}${h.para} (${h.por})${h.observacao ? `: ${h.observacao}` : ''}`))
  }
  if (dados.anotacoes.length) {
    linhas.push('', 'Últimas anotações:')
    dados.anotacoes.forEach((a) => linhas.push(`• ${a.data ? br(a.data) : '—'} ${a.por}: ${a.texto}`))
  }
  return { dados: { ficha: dados }, linhas }
}
