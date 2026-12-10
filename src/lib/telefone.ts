// ── Telefone ─────────────────────────────────────────────────
// Igual a crm_tel_norm no banco: só dígitos, com 55 na frente.
export function telNorm(t: string): string {
  const d = t.replace(/\D/g, '')
  return d.length === 10 || d.length === 11 ? '55' + d : d
}

// Variações para achar o mesmo número gravado com ou sem o 9 do celular.
export function telCandidatos(t: string): string[] {
  const n = telNorm(t)
  const out = new Set([n])
  if (n.startsWith('55') && n.length === 13 && n[4] === '9') out.add(n.slice(0, 4) + n.slice(5))
  if (n.startsWith('55') && n.length === 12 && /[6-9]/.test(n[4])) out.add(n.slice(0, 4) + '9' + n.slice(4))
  return Array.from(out)
}

// Aceita só número brasileiro: +55 + DDD + 8 ou 9 dígitos
export function telValido(t: string): boolean {
  const n = telNorm(t)
  return /^55[1-9][0-9]\d{8,9}$/.test(n)
}
