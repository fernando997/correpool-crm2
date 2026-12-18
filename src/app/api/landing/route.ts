import { NextRequest, NextResponse } from 'next/server'
import { getSupabaseAdmin, registrarMovimento } from '@/lib/apiIa'
import { avisarCamila } from '@/lib/avisoCamila'
import { origemPermitida, processarLanding, RepoLanding } from '@/lib/landing'
import { registrarRef } from '@/lib/landingRef'

// POST /api/landing — cadastro da landing page do investidor.
// Público (a página não guarda chave), aceito só dos domínios do site.
// Evento clique_whatsapp: guarda a origem da visita com o código "Ref" do texto do WhatsApp (sem lead).
// Cadastro do simulador avisa a Camila na hora (src/lib/avisoCamila.ts), se o aviso estiver configurado.
// Precisa dos SQL 12_landing_origem.sql e 13_landing_refs.sql.

export const dynamic = 'force-dynamic'

const cors = (origin: string) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
})

export async function OPTIONS(req: NextRequest) {
  const origin = req.headers.get('origin')
  if (!origemPermitida(origin)) return new NextResponse(null, { status: 403 })
  return new NextResponse(null, { status: 204, headers: cors(origin) })
}

export async function POST(req: NextRequest) {
  const origin = req.headers.get('origin')
  if (!origemPermitida(origin)) return NextResponse.json({ ok: false, erro: 'origem não permitida' }, { status: 403 })

  const bruto = await req.text()
  let entrada: unknown = null
  try {
    if (bruto.length <= 10_000) entrada = JSON.parse(bruto)
  } catch { /* corpo inválido cai na validação */ }

  const db = getSupabaseAdmin()

  if ((entrada as Record<string, unknown> | null)?.evento === 'clique_whatsapp') {
    try {
      const r = await registrarRef(entrada, {
        async inserir(linha) {
          const { error } = await db.from('landing_refs').insert(linha)
          if (!error) return 'ok'
          if (error.code === '23505') return 'duplicado'
          console.error('landing: falha ao guardar ref', error.message)
          return 'erro'
        },
      })
      return NextResponse.json(r.corpo, { status: r.status, headers: cors(origin) })
    } catch (e) {
      console.error('landing ref:', e)
      return NextResponse.json({ ok: false, erro: 'erro interno' }, { status: 500, headers: cors(origin) })
    }
  }

  const repo: RepoLanding = {
    async buscar(candidatos) {
      const { data, error } = await db.rpc('api_lead_por_telefone', { p_candidatos: candidatos })
      if (error) throw error
      return (data as Record<string, unknown>[] | null)?.[0] ?? null
    },
    async inserir(lead) {
      const { error } = await db.from('leads').insert(lead)
      if (!error) return 'ok'
      if (error.code === '23505') return 'duplicado'
      console.error('landing: falha ao criar lead', error.message)
      return 'erro'
    },
    async atualizar(id, upd) {
      const { error } = await db.from('leads').update(upd).eq('id', id)
      if (error) console.error('landing: falha ao atualizar lead', error.message)
      return !error
    },
    movimento: (leadId, de, para, usuarioId, observacao) => registrarMovimento(db, leadId, de, para, usuarioId, observacao),
  }

  try {
    const r = await processarLanding(entrada, repo)
    // Antes de responder: na Vercel a função pode parar logo depois da resposta. A página não espera por ela.
    if (r.aviso) await avisarCamila(r.aviso, { url: process.env.CAMILA_WEBHOOK_URL, segredo: process.env.CAMILA_WEBHOOK_SECRET })
    return NextResponse.json(r.corpo, { status: r.status, headers: cors(origin) })
  } catch (e) {
    console.error('landing:', e)
    return NextResponse.json({ ok: false, erro: 'erro interno' }, { status: 500, headers: cors(origin) })
  }
}
