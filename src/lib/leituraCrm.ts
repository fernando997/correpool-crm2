import type { SupabaseClient } from '@supabase/supabase-js'
import type { Linha, Usuario } from '@/lib/relatorios'

// Leitura do banco compartilhada pelas rotas de consulta do Frank (/api/ai/relatorio e /api/ai/consulta).

// Passa do limite de 1000 linhas do Supabase. Erro na busca nunca vira resposta pela metade.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function todas(db: SupabaseClient, tabela: string, colunas: string, filtro: (q: any) => any): Promise<Linha[]> {
  const out: Linha[] = []
  for (let de = 0; ; de += 1000) {
    const { data, error } = await filtro(db.from(tabela).select(colunas)).order('id').range(de, de + 999)
    if (error) throw new Error(`${tabela}: ${error.message}`)
    out.push(...((data ?? []) as unknown as Linha[]))
    if (!data || data.length < 1000) return out
  }
}

export async function porIds(db: SupabaseClient, tabela: string, colunas: string, campo: string, ids: string[]): Promise<Linha[]> {
  const lotes: string[][] = []
  for (let i = 0; i < ids.length; i += 150) lotes.push(ids.slice(i, i + 150))
  const out: Linha[] = []
  for (let i = 0; i < lotes.length; i += 5) {
    const r = await Promise.all(lotes.slice(i, i + 5).map((l) => todas(db, tabela, colunas, (q) => q.in(campo, l))))
    r.forEach((x) => out.push(...x))
  }
  return out
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()

// closer= pelo começo do nome. Precisa apontar para exatamente um.
export function acharCloser(users: (Usuario & { tipo?: string })[], pedido: string): { id: string; nome: string } | { erro: string } {
  const achados = users.filter((u) => u.tipo === 'vendedor' && semAcento(String(u.nome)).startsWith(semAcento(pedido)))
  if (achados.length === 1) return { id: achados[0].id, nome: achados[0].nome }
  return { erro: achados.length ? `closer ambíguo: ${achados.map((u) => u.nome).join(', ')}` : `closer não encontrado: ${pedido}` }
}

export function rodapeLeitura(agora = new Date()) {
  const lido = agora.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
  return `Lido do CRM em ${lido.replace(',', ' às')}.`
}
