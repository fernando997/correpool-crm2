// Avisa a Camila (receptor do WhatsApp, rota /webhook/crm-lead) que alguém se cadastrou na landing.
// Desligado enquanto CAMILA_WEBHOOK_URL e CAMILA_WEBHOOK_SECRET não existirem no ambiente.
// O segredo é o mesmo do CRM_WEBHOOK_SECRET no servidor da Camila.
import { createHmac } from 'node:crypto'

export interface AvisoLanding {
  evento: 'lead_faturamento'
  nome: string
  telefone: string
  faixa_capital: string | null
  utm_source: string | null
  utm_term: string | null
}

interface Config { url?: string; segredo?: string; limiteMs?: number }

// Uma tentativa só: se a resposta se perder, repetir poderia mandar duas mensagens ao lead.
export async function avisarCamila(aviso: AvisoLanding, { url, segredo, limiteMs = 4000 }: Config, buscar: typeof fetch = fetch): Promise<'avisado' | 'desligado' | 'falhou'> {
  if (!url || !segredo) return 'desligado'
  const corpo = JSON.stringify(aviso)
  const assinatura = createHmac('sha256', segredo).update(corpo, 'utf8').digest('hex')
  try {
    const r = await buscar(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CRM-Signature': `sha256=${assinatura}` },
      body: corpo,
      cache: 'no-store',
      signal: AbortSignal.timeout(limiteMs),
    })
    if (r.ok) return 'avisado'
    console.error('landing: a Camila recusou o aviso, status', r.status)
  } catch (e) {
    console.error('landing: aviso não chegou à Camila:', e instanceof Error ? e.name : 'erro')
  }
  return 'falhou'
}
