import { NextRequest } from 'next/server'
import {
  autenticar, semPermissao, comIdempotencia, erro, ok, lerJson, atualizarLead, canalDaOrigem,
} from '@/lib/apiIa'
import { aplicarRef, codigoValido, notaDoRef } from '@/lib/landingRef'

// POST /api/ai/leads/{id}/ref — a Camila recebeu "Ref: A7K2Q" no WhatsApp: grava o código na ficha
// (anotação) e a origem que a landing page guardou com ele. Só preenche origem vazia (ou o utm_source
// "whatsapp" padrão da Camila); a origem que a ficha já tinha não muda. Precisa do SQL 13_landing_refs.sql.

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const auth = await autenticar(req, 'leads:escrever')
  if ('resposta' in auth) return auth.resposta
  const { chave, db } = auth
  const negado = semPermissao(chave, 'anotacoes:criar')
  if (negado) return negado

  const body = await lerJson(req)
  if (!body) return erro(400, 'Corpo inválido: esperado um objeto JSON')
  const codigo = body.codigo
  if (!codigoValido(codigo)) return erro(400, 'codigo inválido: 5 letras ou números, como no texto do WhatsApp (ex. A7K2Q)')

  const rota = `POST /leads/${params.id}/ref`
  return comIdempotencia(req, db, chave, rota, body, async () => {
    const { data: lead } = await db.from('leads').select('*').eq('id', params.id).maybeSingle()
    if (!lead) return erro(404, 'Lead não encontrado')

    const { data: ref, error: falhaRef } = await db.from('landing_refs').select('*').eq('codigo', codigo).maybeSingle()
    if (falhaRef) return erro(500, 'Falha ao ler o código')

    const agora = new Date().toISOString()
    const { upd, mantidos } = ref ? aplicarRef(lead, ref) : { upd: {}, mantidos: [] }
    let alterados: string[] = []
    if (Object.keys(upd).length) {
      const r = await atualizarLead(db, chave, rota, lead, { ...upd, ultima_interacao_em: agora })
      if ('resposta' in r) return r.resposta
      alterados = r.alterados
    }

    const { error: falhaNota } = await db.from('anotacoes').insert({
      id: crypto.randomUUID(),
      lead_id: params.id,
      usuario_id: canalDaOrigem(lead.origem).usuario_id,
      texto: notaDoRef(codigo, ref, mantidos),
      created_at: agora,
    })
    if (falhaNota) return erro(500, 'Falha ao salvar anotação')
    if (ref && !ref.lead_id) await db.from('landing_refs').update({ lead_id: params.id, usado_em: agora }).eq('codigo', codigo)

    return ok({ codigo, encontrado: Boolean(ref), alterados })
  })
}
