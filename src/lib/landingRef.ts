// Código curto "Ref: A7K2Q" da landing page do investidor (pedido do Pablo, item 3).
// 1. No clique do WhatsApp a página manda a origem da visita com o código (POST /api/landing, evento clique_whatsapp).
// 2. O código vai no texto da mensagem. Quando a pessoa chama a Camila, o servidor dela manda o código
//    (POST /api/ai/leads/{id}/ref) e a origem guardada vai para a ficha.
// Precisa do SQL 13_landing_refs.sql.
import { CAMPOS_ORIGEM } from './landing.ts'

type Linha = Record<string, unknown>

// Mesmo alfabeto da página: 5 caracteres, sem 0, O, 1 e I (não se confundem ao ler)
export const codigoValido = (v: unknown): v is string => typeof v === 'string' && /^[A-HJ-NP-Z2-9]{5}$/.test(v)

const texto = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export interface RepoRef {
  inserir(linha: Linha): Promise<'ok' | 'duplicado' | 'erro'>
}

// Público (vem da página): guarda só origem, versão e endereço. Nome e telefone nunca entram aqui.
export async function registrarRef(entrada: unknown, repo: RepoRef, agora = new Date()) {
  const c = (entrada && typeof entrada === 'object' ? entrada : {}) as Linha
  if (!codigoValido(c.ref)) return { status: 400, corpo: { ok: false, erro: 'ref inválida' } }
  const linha: Linha = {
    codigo: c.ref,
    versao: texto(c.versao, 5) || null,
    pagina: texto(c.pagina, 300) || null,
    created_at: agora.toISOString(),
  }
  for (const k of CAMPOS_ORIGEM) {
    const v = texto(c[k], 500)
    if (v) linha[k] = v
  }
  // 'duplicado' = segundo clique da mesma visita: o código já está guardado
  if ((await repo.inserir(linha)) === 'erro') return { status: 500, corpo: { ok: false, erro: 'falha ao gravar' } }
  return { status: 200, corpo: { ok: true } }
}

// A Camila cria o lead com utm_source 'whatsapp': isso não é origem, a da página toma o lugar
const PADRAO_CAMILA: Record<string, string> = { utm_source: 'whatsapp' }

// Só preenche o que está vazio (ou com o padrão da Camila). A origem que a ficha já tinha fica:
// é a atribuição original do lead. `mantidos` = campos em que a página dizia outra coisa.
export function aplicarRef(lead: Linha, ref: Linha) {
  const upd: Record<string, string> = {}
  const mantidos: string[] = []
  for (const k of CAMPOS_ORIGEM) {
    const v = texto(ref[k], 500)
    if (!v) continue
    const atual = String(lead[k] ?? '').trim()
    if (!atual || atual === PADRAO_CAMILA[k]) upd[k] = v
    else if (atual !== v) mantidos.push(k)
  }
  return { upd, mantidos }
}

const ROTULO: Record<string, string> = {
  utm_campaign: 'campanha', utm_term: 'conjunto', utm_content: 'criativo', ad_id: 'anúncio',
  utm_source: 'fonte', utm_medium: 'mídia', adset_id: 'ID do conjunto', campaign_id: 'ID da campanha',
  fbclid: 'clique Meta', gclid: 'clique Google',
}
const RESUMO = ['utm_campaign', 'utm_term', 'utm_content', 'ad_id', 'utm_source', 'utm_medium']

const quando = (iso: unknown) => new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date(String(iso)))

export function notaDoRef(codigo: string, ref: Linha | null, mantidos: string[]) {
  if (!ref) return `Ref: ${codigo}. Código da landing page, mas não encontrei a origem dele (o clique não chegou a ser registrado).`
  const versao = texto(ref.versao, 5)
  const partes = RESUMO.filter((k) => texto(ref[k], 500)).map((k) => `${ROTULO[k]} ${texto(ref[k], 500)}`)
  return [
    `Ref: ${codigo}. Veio da landing page${versao ? ` (versão ${versao})` : ''} e clicou no WhatsApp em ${quando(ref.created_at)}.`,
    partes.length ? `Origem: ${partes.join(', ')}.` : 'Visita sem UTM.',
    mantidos.length ? `A ficha já tinha origem (${mantidos.map((k) => ROTULO[k]).join(', ')}): mantive a original e completei o que faltava.` : '',
  ].filter(Boolean).join(' ')
}
