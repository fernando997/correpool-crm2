import type { Lead, User } from '@/types'

// Visão restrita por closer (users.ver_somente_vendedores / users.ocultar_vendedores).
// Ex.: Marcus só vê os leads da Kelly; Juliano vê tudo menos os leads da Kelly.
// Vale nas telas: os dados filtrados saem do AppContext para todas as páginas.

export const lerListaIds = (v: unknown): string[] | undefined => {
  const ids = typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []
  return ids.length ? ids : undefined
}

export const temEscopo = (u?: User | null) =>
  !!(u?.verSomenteVendedores?.length || u?.ocultarVendedores?.length)

export function leadNoEscopo(u: User | null | undefined, lead: Pick<Lead, 'vendedor_id'>): boolean {
  if (u?.verSomenteVendedores?.length) return !!lead.vendedor_id && u.verSomenteVendedores.includes(lead.vendedor_id)
  if (u?.ocultarVendedores?.length) return !lead.vendedor_id || !u.ocultarVendedores.includes(lead.vendedor_id)
  return true
}

// Quem só vê alguns closers enxerga só esses closers (os demais perfis continuam, para mostrar SDR, autores etc.)
export function usuarioNoEscopo(u: User | null | undefined, alvo: User): boolean {
  if (u?.verSomenteVendedores?.length) return alvo.tipo !== 'vendedor' || u.verSomenteVendedores.includes(alvo.id)
  if (u?.ocultarVendedores?.length) return !u.ocultarVendedores.includes(alvo.id)
  return true
}

// Páginas que expõem o CRM inteiro ficam fora da visão restrita:
// Dados (backup/restauração baixa todos os leads) para todos com escopo;
// Usuários e API também para quem só vê alguns closers.
export function paginaPermitida(u: User | null | undefined, href: string): boolean {
  if (!temEscopo(u)) return true
  if (href.startsWith('/dados')) return false
  if (u?.verSomenteVendedores?.length && (href.startsWith('/usuarios') || href.startsWith('/api-docs'))) return false
  return true
}
