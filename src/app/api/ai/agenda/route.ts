import { NextRequest } from 'next/server'
import { autenticar, erro, ok } from '@/lib/apiIa'
import { DURACAO_MIN } from '@/lib/agenda'

// GET /api/ai/agenda?de=&ate=&vendedor_id= — reuniões ATIVAS (ocupam horário) por closer.
// Vale qualquer etapa do lead e qualquer closer. Padrão: de agora até +14 dias.
// É a fonte única de "ocupado": o que não está aqui está livre no CRM.

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

export async function GET(req: NextRequest) {
  const auth = await autenticar(req, 'vendedores:listar')
  if ('resposta' in auth) return auth.resposta
  const { db } = auth

  const sp = req.nextUrl.searchParams
  const deTxt = sp.get('de'), ateTxt = sp.get('ate'), vendedorId = sp.get('vendedor_id')
  if ((deTxt && !ISO.test(deTxt)) || (ateTxt && !ISO.test(ateTxt))) {
    return erro(400, 'de/ate inválidos: use ISO 8601 com fuso, ex. 2026-12-03T00:00:00-03:00')
  }
  const de = deTxt ? new Date(deTxt) : new Date()
  const ate = ateTxt ? new Date(ateTxt) : new Date(de.getTime() + 14 * 864e5)
  if (Number.isNaN(de.getTime()) || Number.isNaN(ate.getTime())) return erro(400, 'de/ate inválidos')
  if (!(ate > de)) return erro(400, 'ate deve ser depois de de')
  if (ate.getTime() - de.getTime() > 62 * 864e5) return erro(400, 'Período máximo: 62 dias')

  let q = db.from('leads').select('id, vendedor_id, reuniao_inicio, reuniao_fim, status_funil')
    .eq('reuniao_ativa', true).not('vendedor_id', 'is', null)
    .gt('reuniao_fim', de.toISOString()).lt('reuniao_inicio', ate.toISOString())
    .order('reuniao_inicio').limit(1000)
  if (vendedorId) q = q.eq('vendedor_id', vendedorId)
  const { data, error } = await q
  if (error) return erro(500, 'Falha ao ler a agenda')
  // Nunca devolver agenda pela metade: a IA trataria o resto como livre
  if ((data ?? []).length >= 1000) return erro(400, 'Período com reuniões demais: reduza o intervalo de/ate')

  const { data: us, error: eu } = await db.from('users').select('id, nome').eq('tipo', 'vendedor')
  if (eu) return erro(500, 'Falha ao ler a agenda')
  const nome = Object.fromEntries((us ?? []).map((u) => [u.id, u.nome]))

  return ok({
    gerado_em: new Date().toISOString(),
    de: de.toISOString(), ate: ate.toISOString(), duracao_min: DURACAO_MIN,
    reunioes: (data ?? []).map((r) => ({
      lead_id: r.id, vendedor_id: r.vendedor_id, vendedor_nome: nome[r.vendedor_id as string] ?? null,
      inicio: r.reuniao_inicio, fim: r.reuniao_fim, etapa: r.status_funil,
    })),
  })
}
