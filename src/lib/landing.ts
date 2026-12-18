// Cadastro vindo da landing page do investidor (POST /api/landing).
// A página não tem chave: quem fala com o banco é o servidor.
import { createHash } from 'node:crypto'
import type { AvisoLanding } from './avisoCamila.ts'
import { telCandidatos, telNorm, telValido } from './telefone.ts'

export const ORIGEM_LANDING = 'landing_investidor'
export const ORIGEM_GOOGLE = 'google_landing_b' // Google na página B, para comparar com a Meta (Pablo, 17/12/2026)
const SDR_LANDING = 'camila-ia' // a Camila chama quem se cadastra
const DOMINIOS = ['https://modocorre.com.br', 'https://www.modocorre.com.br', 'https://invest.modocorre.com.br']
const EVENTOS: Record<string, string> = { lead_simulador: 'simulador', lead_video: 'depoimento', lead_faturamento: 'faturamento' }
// utm_term = conjunto, utm_content = criativo (mesma convenção do resto do CRM)
export const CAMPOS_ORIGEM = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'ad_id', 'adset_id', 'campaign_id', 'fbclid', 'gclid',
  'wbraid', 'gbraid', // o Google manda no lugar do gclid em parte dos cliques de iPhone (SQL 14)
] as const

type Lead = Record<string, unknown>

export interface RepoLanding {
  buscar(candidatos: string[]): Promise<Lead | null>
  inserir(lead: Lead): Promise<'ok' | 'duplicado' | 'erro'>
  atualizar(id: string, upd: Lead): Promise<boolean>
  movimento(leadId: string, de: string | null, para: string, usuarioId: string, observacao: string): Promise<void>
}

export interface Resultado {
  status: number
  corpo: { ok: boolean; erro?: string } // vai para o navegador: nada do CRM aqui
  acao?: 'criado' | 'atualizado'
  aviso?: AvisoLanding // cadastro novo para a Camila chamar; a rota manda, o navegador não vê
}

export const origemPermitida = (origin: string | null): origin is string => !!origin && DOMINIOS.includes(origin)

const texto = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const falha = (status: number, erro: string): Resultado => ({ status, corpo: { ok: false, erro } })
const feito = (acao: 'criado' | 'atualizado', aviso?: AvisoLanding): Resultado => ({ status: 200, corpo: { ok: true }, acao, aviso })

// Texto da faixa nas páginas A e B → faixa do CRM. "Até R$ 150 mil" junta quatro faixas e fica sem.
export function faixaDaPagina(faixa: string): string | undefined {
  if (/150\s*a\s*300/.test(faixa)) return 'de_150k_a_300k'
  if (/300\s*a\s*500/.test(faixa)) return 'de_300k_a_500k'
  if (/acima.*\b(500|600)\s*mil/i.test(faixa)) return 'acima_500k'
  if (/300\s*a\s*600/.test(faixa)) return 'acima_150k' // página A: passa por cima do corte de 500 mil
  return undefined
}

// Mesmo telefone no mesmo dia → mesmo id: dois envios simultâneos não viram dois leads
function idDoLead(telefone: string, dia: string) {
  const h = createHash('sha256').update(`landing:${telefone}:${dia}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

export async function processarLanding(entrada: unknown, repo: RepoLanding, agora = new Date()): Promise<Resultado> {
  const c = (entrada && typeof entrada === 'object' ? entrada : {}) as Record<string, unknown>
  const formulario = EVENTOS[texto(c.evento, 40)]
  const nome = texto(c.nome, 200)
  const telefone = texto(c.telefone, 30)
  if (!formulario) return falha(400, 'evento inválido')
  if (!nome) return falha(400, 'nome é obrigatório')
  if (!telValido(telefone)) return falha(400, 'telefone inválido')

  const origem: Record<string, string> = {}
  for (const k of CAMPOS_ORIGEM) {
    const v = texto(c[k], 500)
    if (v) origem[k] = v
  }
  // A UTM manda; sem ela, o código do clique prova que veio do Google
  const doGoogle = origem.utm_source
    ? origem.utm_source.toLowerCase() === 'google'
    : !!(origem.gclid || origem.wbraid || origem.gbraid)
  const origemLead = doGoogle && texto(c.versao, 5) === 'B' ? ORIGEM_GOOGLE : ORIGEM_LANDING
  const detalhes = [
    texto(c.faixa, 60) && `Faixa informada: ${texto(c.faixa, 60)}`,
    `formulário: ${formulario}`,
    `versão ${texto(c.versao, 5) || '?'}`,
  ].filter(Boolean).join(' · ')
  const nota = `[Landing] ${detalhes}`
  const iso = agora.toISOString()
  const faixa = faixaDaPagina(texto(c.faixa, 60))
  const capital: Lead = faixa ? { faixa_capital: faixa, prioridade: 'alta' } : {}
  // Só o cadastro do simulador: no do vídeo a própria pessoa abre o WhatsApp da Camila
  const aviso: AvisoLanding | undefined = formulario === 'faturamento' ? {
    evento: 'lead_faturamento', nome, telefone: '+' + telNorm(telefone), faixa_capital: faixa ?? null,
    utm_source: doGoogle ? 'google' : origem.utm_source ?? null, utm_term: origem.utm_term ?? null,
  } : undefined

  // Telefone já no CRM: só preenche o que está vazio e acrescenta a observação
  const completar = async (atual: Lead): Promise<Resultado> => {
    const upd: Lead = { ultima_interacao_em: iso }
    for (const [k, v] of Object.entries({ ...origem, origem: origemLead, sdr_id: SDR_LANDING })) {
      if (!atual[k]) upd[k] = v
    }
    if (!atual.faixa_capital || atual.faixa_capital === 'nao_informado') Object.assign(upd, capital)
    const anterior = (atual.observacao as string) || ''
    const reenvio = anterior.includes(nota) // clique duplo ou volta à página: não avisa de novo
    if (!reenvio) upd.observacao = anterior ? `${anterior}\n\n${nota}` : nota
    return (await repo.atualizar(atual.id as string, upd)) ? feito('atualizado', reenvio ? undefined : aviso) : falha(500, 'falha ao gravar')
  }

  const candidatos = telCandidatos(telefone)
  const atual = await repo.buscar(candidatos)
  if (atual) return completar(atual)

  const dia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora)
  const lead: Lead = {
    id: idDoLead(telNorm(telefone), dia),
    nome,
    telefone: '+' + telNorm(telefone),
    email: '',
    observacao: nota,
    data_criacao: dia,
    created_at: iso,
    reuniao_agendada: false,
    temperatura: 'frio',
    status_funil: 'trafego_pago',
    vendedor_id: null,
    sdr_id: SDR_LANDING,
    origem: origemLead,
    criado_por: 'landing',
    ultima_interacao_em: iso,
    ...capital,
    ...origem,
  }
  const gravou = await repo.inserir(lead)
  if (gravou === 'duplicado') {
    const jaCriado = await repo.buscar(candidatos)
    return jaCriado ? completar(jaCriado) : falha(500, 'falha ao gravar')
  }
  if (gravou === 'erro') return falha(500, 'falha ao gravar')
  await repo.movimento(lead.id as string, null, 'trafego_pago', SDR_LANDING, 'Lead cadastrado pela landing page')
  return feito('criado', aviso)
}
