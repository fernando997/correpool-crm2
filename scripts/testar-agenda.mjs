// Teste ponta a ponta da agenda sem choque (SQL 11 + /api/reunioes + /api/ai/agenda).
// Uso: npm run dev  →  node scripts/testar-agenda.mjs [http://localhost:3000]
// Cria closers, leads e uma chave de IA de teste e apaga tudo no fim (mesmo se falhar).
import fs from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

const BASE = process.argv[2] ?? 'http://localhost:3000'
const env = Object.fromEntries(fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^["']|["']$/g, '')] }))
const U = env.NEXT_PUBLIC_SUPABASE_URL, K = env.SUPABASE_SERVICE_ROLE_KEY
const H = { apikey: K, Authorization: `Bearer ${K}`, 'Content-Type': 'application/json', Prefer: 'return=representation' }
const db = async (m, p, b) => {
  const r = await fetch(`${U}/rest/v1/${p}`, { method: m, headers: H, body: b ? JSON.stringify(b) : undefined })
  return { s: r.status, j: await r.json().catch(() => null) }
}

const CLOSER = 'teste-claude-closer', CLOSER2 = 'teste-claude-closer2'
const NOME_LEAD = 'TESTE CLAUDE agenda', NOME_CHAVE = 'teste-claude-agenda'
const DIA = '2027-03-01'                       // bem no futuro, fora da janela que a Camila consulta
const chaveRaw = 'teste_' + randomUUID(), ids = [], falhas = []
const check = (nome, cond, extra = '') => { console.log(`${cond ? ' OK   ' : ' FALHA'} ${nome}${cond ? '' : '  → ' + extra}`); if (!cond) falhas.push(nome) }
const post = (url, b, m = 'POST') => fetch(BASE + url, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })
  .then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }))
const reuniao = (b) => post('/api/reunioes', { usuario_id: CLOSER, ...b })
const ia = (m, p, b) => fetch(`${BASE}/api/ai${p}`, {
  method: m, headers: { 'x-ai-key': chaveRaw, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
  body: b ? JSON.stringify(b) : undefined,
}).then(async (r) => ({ s: r.status, j: await r.json().catch(() => ({})) }))
const lead = async (id) => (await db('GET', `leads?id=eq.${id}&select=*`)).j[0]
const S = (x) => JSON.stringify(x).slice(0, 300)

async function novoLead(extra = {}) {
  const id = randomUUID(); ids.push(id)
  const r = await db('POST', 'leads', {
    id, nome: NOME_LEAD, telefone: '5511900000000', email: '', observacao: '', data_criacao: '2026-12-01',
    reuniao_agendada: false, temperatura: 'frio', status_funil: 'primeiro_contato', vendedor_id: CLOSER, ...extra,
  })
  if (r.s >= 300) throw new Error('criar lead: ' + S(r.j))
  return id
}

async function limpar() {
  const sobras = ((await db('GET', `leads?nome=eq.${encodeURIComponent(NOME_LEAD)}&select=id`)).j ?? []).map((x) => x.id)
  const todos = [...new Set([...ids, ...sobras])]
  if (todos.length) {
    const lista = todos.join(',')
    await db('DELETE', `historico_movimentacoes?lead_id=in.(${lista})`)
    await db('DELETE', `anotacoes?lead_id=in.(${lista})`)
    await db('DELETE', `api_auditoria?lead_id=in.(${lista})`)
    await db('DELETE', `leads?id=in.(${lista})`)
  }
  await db('DELETE', `api_chaves?nome=eq.${NOME_CHAVE}`)          // uso e idempotência caem em cascata
  await db('DELETE', `users?id=in.(${CLOSER},${CLOSER2})`)
}

try {
  const pre = await db('GET', 'leads?select=reuniao_ativa&limit=1')
  if (pre.s !== 200) throw new Error('SQL 11 ainda não foi rodado (coluna reuniao_ativa não existe)')
  await limpar()                                                    // restos de uma execução interrompida

  for (const [id, nome] of [[CLOSER, 'TESTE CLAUDE Closer'], [CLOSER2, 'TESTE CLAUDE Closer 2']]) {
    const r = await db('POST', 'users', { id, nome, email: `${id}@teste.invalid`, senha: randomUUID(), tipo: 'vendedor', closer: true, ativo: true })
    if (r.s >= 300) throw new Error('criar closer: ' + S(r.j))
  }
  const k = await db('POST', 'api_chaves', {
    nome: NOME_CHAVE, prefixo: 'teste', hash: createHash('sha256').update(chaveRaw).digest('hex'),
    escopos: ['leads:buscar', 'leads:escrever', 'leads:atribuir', 'vendedores:listar'], ativo: true, limite_por_minuto: 200,
  })
  if (k.s >= 300) throw new Error('criar chave: ' + S(k.j))

  const [a, b, c, d] = [await novoLead(), await novoLead(), await novoLead(), await novoLead()]
  let r

  console.log('\n── Equipe (/api/reunioes)')
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '09:00' })
  check('agenda A às 09:00: vai para Agendado, reunião ativa', r.s === 200 && r.j.lead?.status_funil === 'agendado' && r.j.lead?.reuniao_ativa === true, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '09:00' })
  check('B no mesmo horário → 409 com closer, hora e lead', r.s === 409 && /TESTE CLAUDE Closer já tem reunião às 09:00 com TESTE CLAUDE agenda/.test(r.j.erro ?? ''), S(r))
  check('B não foi alterado', (await lead(b)).status_funil === 'primeiro_contato' && !(await lead(b)).data_reuniao)
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '09:30' })
  check('B às 09:30 (sobrepõe 10 min) → 409', r.s === 409, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '08:30' })
  check('B às 08:30 (termina 09:10) → 409', r.s === 409, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '09:40' })
  check('B às 09:40 (encosta, não sobrepõe) → 200', r.s === 200, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '10:00' })
  check('B remarca para 10:00 → 200', r.s === 200, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '09:00' })
  check('regravar o mesmo horário do próprio lead → 200', r.s === 200, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '' })
  check('sem horário → 400', r.s === 400, S(r))

  console.log('\n── IA (/api/ai)')
  r = await ia('PATCH', `/leads/${c}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T09:00:00-03:00` })
  check('IA em horário ocupado → 409 horario_ocupado', r.s === 409 && r.j.erro?.codigo === 'horario_ocupado', S(r))
  check('lead da IA não foi alterado', (await lead(c)).status_funil === 'primeiro_contato')
  r = await ia('PATCH', `/leads/${c}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T11:00:00-03:00` })
  check('IA em horário livre → 200', r.s === 200 && (await lead(c)).reuniao_ativa === true, S(r))
  r = await ia('PATCH', `/leads/${c}`, { data_reuniao: `${DIA}T10:00:00-03:00` })
  check('IA remarca para horário ocupado (10:00) → 409', r.s === 409 && r.j.erro?.codigo === 'horario_ocupado', S(r))
  r = await ia('PATCH', `/leads/${c}`, { data_reuniao: `${DIA}T12:00:00-03:00` })
  const hc = ((await db('GET', `historico_movimentacoes?lead_id=eq.${c}&select=observacao`)).j ?? []).map((x) => x.observacao ?? '')
  check('IA remarca para 12:00 → 200, com histórico', r.s === 200 && hc.some((o) => /remarcada.*de 01\/03 11:00 para 01\/03 12:00/.test(o)), S(hc))
  r = await ia('GET', `/agenda?de=${DIA}T00:00:00-03:00&ate=${DIA}T23:59:00-03:00&vendedor_id=${CLOSER}`)
  const horas = (r.j.reunioes ?? []).map((x) => new Date(x.inicio).toISOString().slice(11, 16))
  check('GET /agenda: 09:00, 10:00 e 12:00 de Brasília (12, 13 e 15 UTC)', r.s === 200 && r.j.duracao_min === 40 && S(horas) === S(['12:00', '13:00', '15:00']), S(r))
  check('GET /agenda traz o nome do closer e o fim (40 min)', r.j.reunioes?.[0]?.vendedor_nome === 'TESTE CLAUDE Closer'
    && new Date(r.j.reunioes[0].fim) - new Date(r.j.reunioes[0].inicio) === 40 * 60000, S(r.j.reunioes?.[0]))

  console.log('\n── Remarcação em lead fora de Agendado (o caso do Matheus)')
  await db('PATCH', `leads?id=eq.${a}`, { status_funil: 'reuniao_realizada' })
  check('Reunião Feita libera o horário', (await lead(a)).reuniao_ativa === false)
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '14:00' })
  check('remarca em Reunião Feita: etapa fica, reunião volta a ocupar', r.s === 200 && r.j.lead?.status_funil === 'reuniao_realizada' && r.j.lead?.reuniao_ativa === true, S(r))
  const ha = ((await db('GET', `historico_movimentacoes?lead_id=eq.${a}&select=observacao`)).j ?? []).map((x) => x.observacao ?? '')
  check('histórico: "remarcada: de 01/03 09:00 para 01/03 14:00"', ha.some((o) => /remarcada: de 01\/03 09:00 para 01\/03 14:00/.test(o)), S(ha))
  r = await ia('PATCH', `/leads/${d}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T14:00:00-03:00` })
  check('IA NÃO marca em cima dessa remarcação → 409', r.s === 409 && r.j.erro?.codigo === 'horario_ocupado', S(r))
  r = await ia('GET', `/agenda?de=${DIA}T00:00:00-03:00&ate=${DIA}T23:59:00-03:00&vendedor_id=${CLOSER}`)
  check('GET /agenda mostra a reunião do lead em Reunião Feita', (r.j.reunioes ?? []).some((x) => x.lead_id === a && x.etapa === 'reuniao_realizada'), S(r))

  console.log('\n── Liberações')
  r = await reuniao({ acao: 'cancelar', lead_id: a })
  check('cancelar libera', r.s === 200 && r.j.lead?.reuniao_ativa === false && r.j.lead?.reuniao_agendada === false, S(r))
  r = await ia('PATCH', `/leads/${d}`, { vendedor_id: CLOSER, etapa: 'agendado', data_reuniao: `${DIA}T14:00:00-03:00` })
  check('depois do cancelamento, 14:00 aceita', r.s === 200, S(r))
  r = await ia('PATCH', `/leads/${d}`, { etapa: 'nao_compareceu' })
  check('Não compareceu libera', r.s === 200 && (await lead(d)).reuniao_ativa === false, S(r))
  r = await reuniao({ acao: 'agendar', lead_id: a, data: DIA, hora: '14:00' })
  check('reagendar no MESMO horário depois de cancelar → 200 e volta a ocupar', r.s === 200 && r.j.lead?.reuniao_ativa === true, S(r))
  r = await ia('PATCH', `/leads/${d}`, { etapa: 'agendado', data_reuniao: `${DIA}T14:00:00-03:00` })
  check('IA não remarca quem faltou em cima dela → 409', r.s === 409 && r.j.erro?.codigo === 'horario_ocupado', S(r))
  r = await ia('PATCH', `/leads/${d}`, { etapa: 'agendado', data_reuniao: `${DIA}T17:00:00-03:00` })
  check('IA remarca quem faltou em horário livre → ocupa', r.s === 200 && (await lead(d)).reuniao_ativa === true, S(r))
  await db('PATCH', `leads?id=eq.${b}`, { status_funil: 'declinado' })
  check('Declinado libera', (await lead(b)).reuniao_ativa === false)
  r = await reuniao({ acao: 'agendar', lead_id: b, data: DIA, hora: '15:00' })
  check('reagendar Declinado: volta para Agendado e ocupa', r.s === 200 && r.j.lead?.status_funil === 'agendado' && r.j.lead?.reuniao_ativa === true, S(r))

  console.log('\n── Corrida e trava do banco')
  const [e, f] = [await novoLead(), await novoLead()]
  const par = await Promise.all([e, f].map((id) => reuniao({ acao: 'agendar', lead_id: id, data: DIA, hora: '16:00' })))
  check('duas gravações simultâneas: exatamente uma passa', par.filter((x) => x.s === 200).length === 1 && par.filter((x) => x.s === 409).length === 1, S(par.map((x) => x.s)))
  const perdedor = par[0].s === 200 ? f : e
  const direto = await db('PATCH', `leads?id=eq.${perdedor}`, { reuniao_agendada: true, data_reuniao: DIA, hora_reuniao: '16:10', status_funil: 'agendado' })
  check('gravação direta no banco (sem passar pela rota) também é barrada: 23P01', direto.s >= 400 && direto.j?.code === '23P01', S(direto))

  console.log('\n── Transferência')
  const g = await novoLead({ vendedor_id: CLOSER2 })
  r = await reuniao({ acao: 'agendar', lead_id: g, data: DIA, hora: '14:00' })
  check('outro closer pode ter reunião no mesmo horário (14:00)', r.s === 200, S(r))
  r = await post('/api/leads/transfer', { leadId: g, newVendedorId: CLOSER, currentUserId: CLOSER }, 'PATCH')
  check('transferir para closer ocupado às 14:00 → 409 legível', r.s === 409 && /já tem reunião/.test(r.j.error ?? ''), S(r))
  check('lead continua com o closer original', (await lead(g)).vendedor_id === CLOSER2)
} catch (err) {
  console.error('\nERRO', err.message)
  falhas.push('exceção: ' + err.message)
} finally {
  await limpar()
  const sobra = (await db('GET', `leads?nome=eq.${encodeURIComponent(NOME_LEAD)}&select=id`)).j
  const su = (await db('GET', `users?id=in.(${CLOSER},${CLOSER2})&select=id`)).j
  console.log(`\nLimpeza: ${sobra?.length ?? '?'} lead(s) e ${su?.length ?? '?'} closer(s) de teste restantes.`)
  console.log(falhas.length ? `FALHAS (${falhas.length}): ${falhas.join(' | ')}` : 'TUDO OK')
  process.exit(falhas.length ? 1 : 0)
}
