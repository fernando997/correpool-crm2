// Teste ponta a ponta de GET /api/ai/consulta.
// Uso: npm run dev  →  node scripts/testar-consulta.mjs [http://localhost:3000]
// Cria um closer, leads, histórico, anotação e chaves de teste e apaga tudo no fim.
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

const CLOSER = 'teste-claude-consulta', NOME_CLOSER = 'Zzteste Consulta'
const PREFIXO = 'TESTE CLAUDE con', CHAVES = 'teste-claude-consulta'
const TEL = '5511900000000', MAIL = 'teste-con@teste.invalid'
const chaveOk = 'teste_' + randomUUID(), chaveSem = 'teste_' + randomUUID()
const falhas = []
const check = (nome, cond, extra = '') => { console.log(`${cond ? ' OK   ' : ' FALHA'} ${nome}${cond ? '' : '  → ' + extra}`); if (!cond) falhas.push(nome) }
const S = (x) => JSON.stringify(x)?.slice(0, 500)
const con = (qs, chave = chaveOk) => fetch(`${BASE}/api/ai/consulta?${qs}`, { headers: chave ? { 'x-ai-key': chave } : {} })
  .then(async (r) => { const t = await r.text(); let j = {}; try { j = JSON.parse(t) } catch { /* html */ } return { s: r.status, j, t, tx: (j.textos ?? []).join('\n') } })

const iso = (dia, hora = '12:00') => new Date(`${dia}T${hora}:00-03:00`).toISOString()
const ha = (dias) => new Date(Date.now() - dias * 864e5 - 3600e3).toISOString()
const ids = {}

async function lead(suf, extra = {}) {
  const id = randomUUID()
  const r = await db('POST', 'leads', {
    id, nome: `${PREFIXO} ${suf}`, telefone: TEL, email: MAIL, observacao: '', data_criacao: '2019-03-01',
    reuniao_agendada: false, temperatura: 'frio', status_funil: 'primeiro_contato', vendedor_id: CLOSER,
    ultima_interacao_em: new Date().toISOString(), ...extra,
  })
  if (r.s >= 300) throw new Error(`criar lead ${suf}: ${S(r.j)}`)
  ids[suf] = id
  return id
}
async function mov(leadId, de, para, quando, observacao = 'teste') {
  const r = await db('POST', 'historico_movimentacoes', { id: randomUUID(), lead_id: leadId, de_status: de, para_status: para, usuario_id: CLOSER, data: quando, observacao })
  if (r.s >= 300) throw new Error('histórico: ' + S(r.j))
}

async function limpar() {
  const achados = ((await db('GET', `leads?nome=like.${encodeURIComponent(PREFIXO + '*')}&select=id`)).j ?? []).map((x) => x.id)
  if (achados.length) {
    const l = achados.join(',')
    await db('DELETE', `anotacoes?lead_id=in.(${l})`)
    await db('DELETE', `historico_movimentacoes?lead_id=in.(${l})`)
    await db('DELETE', `leads?id=in.(${l})`)
  }
  await db('DELETE', `api_chaves?nome=like.${CHAVES}*`)
  await db('DELETE', `users?id=eq.${CLOSER}`)
}

try {
  await limpar()
  const u = await db('POST', 'users', { id: CLOSER, nome: NOME_CLOSER, email: `${CLOSER}@teste.invalid`, senha: randomUUID(), tipo: 'vendedor', closer: true, ativo: true })
  if (u.s >= 300) throw new Error('criar closer: ' + S(u.j))
  for (const [suf, chave, escopos] of [['ok', chaveOk, ['relatorios:ler']], ['sem', chaveSem, ['leads:buscar']]]) {
    const k = await db('POST', 'api_chaves', { nome: `${CHAVES}-${suf}`, prefixo: 'teste', hash: createHash('sha256').update(chave).digest('hex'), escopos, ativo: true, limite_por_minuto: 200 })
    if (k.s >= 300) throw new Error('criar chave: ' + S(k.j))
  }

  const decl = (motivo, extra = {}) => ({ status_funil: 'declinado', motivo_perda: motivo, utm_campaign: 'TESTE_CONS_CAMPANHA', origem: 'whatsapp_camila', ...extra })
  await mov(await lead('A', decl('sem_interesse')), 'primeiro_contato', 'declinado', iso('2019-03-10'))
  await mov(await lead('B', decl('sem_dinheiro', { data_criacao: '2019-02-01', origem: 'whatsapp_0800' })), 'primeiro_contato', 'declinado', iso('2019-03-31', '23:30'))
  await mov(await lead('C', decl('sem_interesse', { data_criacao: '2019-03-05' })), 'primeiro_contato', 'declinado', iso('2019-04-02'))
  await lead('D', { status_funil: 'followup1', ultima_interacao_em: ha(40), data_criacao: '2019-03-02' })
  await lead('E', { status_funil: 'followup1', data_criacao: '2019-03-02' })
  await lead('F importado', { importado_externo: true, data_criacao: '2019-03-03' })
  const maria = await lead('Maria Silva', {
    status_funil: 'contrato_enviado', data_criacao: '2019-01-15', utm_content: 'TESTE_CRIATIVO_Z', valor_estimado: 'De R$100 a R$200 mil',
    data_reuniao: '2019-02-10', hora_reuniao: '09:00', reuniao_agendada: true,
  })
  await lead('Maria Souza', { data_criacao: '2019-01-16' })
  await mov(maria, 'reuniao_realizada', 'contrato_enviado', iso('2019-02-11'), 'Reunião agendada pela Camila (IA) 2019-02-10 09:00. Falar no (11) 98888-7777')
  const an = await db('POST', 'anotacoes', { id: randomUUID(), lead_id: maria, usuario_id: CLOSER, created_at: iso('2019-02-12'),
    texto: 'Ligar (11) 98888-7777 ou 11977776666, e-mail fulana@exemplo.com, CPF 123.456.789-09. Retorno em 2019-02-20 10:00, capital R$ 100.000' })
  if (an.s >= 300) throw new Error('anotação: ' + S(an.j))

  const c = 'closer=zzteste'
  const semContato = (r) => !r.t.includes(TEL) && !r.t.includes(MAIL) && !r.t.includes('teste-con@')
  let r

  console.log('\n── Acesso e parâmetros')
  r = await con('etapa=declinado', null); check('sem chave → 401', r.s === 401, `${r.s}`)
  r = await con('etapa=declinado', chaveSem); check('chave sem relatorios:ler → 403', r.s === 403, `${r.s}`)
  r = await con('vendedor=matheus'); check('parâmetro desconhecido → 400 (nunca ignora filtro)', r.s === 400 && /vendedor/.test(r.j.erro?.mensagem ?? ''), `${r.s} ${r.t.slice(0, 150)}`)
  r = await con('etapa=xyz'); check('etapa inválida → 400 com as aceitas', r.s === 400 && /declinado/.test(r.j.erro?.mensagem ?? ''), `${r.s} ${r.t.slice(0, 150)}`)
  r = await con('motivo=xyz'); check('motivo inválido → 400', r.s === 400, `${r.s}`)
  r = await con('data=entrada&periodo=mes'); check('data=entrada sem etapa → 400', r.s === 400, `${r.s}`)
  r = await con('agrupar=xyz'); check('agrupar inválido → 400', r.s === 400, `${r.s}`)
  r = await con('parado_dias=abc'); check('parado_dias inválido → 400', r.s === 400, `${r.s}`)

  console.log('\n── Filtros e totais')
  r = await con(`${c}&etapa=declinado&data=entrada&inicio=2019-03-01&fim=2019-03-31&agrupar=motivo`)
  const g = Object.fromEntries((r.j.dados?.grupos ?? []).map((x) => [x.nome, x.total]))
  check('declinados que ENTRARAM em março: 2 (23:30 do dia 31 conta; abril não)', r.s === 200 && r.j.dados?.total === 2 && g['Sem Interesse'] === 1 && g['Sem Orcamento'] === 1, `${r.s} ${S(r.j.dados ?? r.t)}`)
  check('texto pronto com total, quebra e hora da leitura', /Total: 2/.test(r.tx) && /Sem Interesse: 1 \(50%\)/.test(r.tx) && /Lido do CRM em/.test(r.tx), r.tx)
  r = await con(`${c}&etapa=declinado&inicio=2019-03-01&fim=2019-03-31`)
  check('declinados CRIADOS em março: 2 (A e C)', r.j.dados?.total === 2, S(r.j.dados))
  r = await con(`${c}&inicio=2019-03-01&fim=2019-03-31`)
  check('criados em março, sem importado: 4 (A, C, D, E)', r.j.dados?.total === 4, S(r.j.dados))
  r = await con(`${c}&etapa=declinado&campanha=cons_camp&origem=whatsapp_camila&motivo=sem_interesse`)
  check('campanha (trecho) + origem + motivo combinados: 2', r.j.dados?.total === 2, S(r.j.dados))
  r = await con(`${c}&criativo=criativo_z`)
  check('filtro por criativo: 1', r.j.dados?.total === 1, S(r.j.dados))
  r = await con(`${c}&etapa=followup1,followup2&parado_dias=10&listar=true`)
  const l = r.j.dados?.lista ?? []
  check('parado há 10+ dias: só o D, com os dias', r.j.dados?.total === 1 && l[0]?.lead === `${PREFIXO} D` && l[0]?.dias_sem_interacao === 40, S(r.j.dados))
  check('lista no texto com nome, etapa e dias', /TESTE CLAUDE con D · .*40 dia/.test(r.tx), r.tx)
  check('sem telefone nem e-mail', semContato(r))
  r = await con(`${c}&listar=true&limite=2`)
  check('limite corta a lista e avisa', r.j.dados?.lista?.length === 2 && r.j.dados?.total === 8 && /Mostrando 2 de 8/.test(r.tx), S(r.j.dados))

  console.log('\n── Ficha do lead')
  r = await con(`${c}&lead=con maria`)
  check('dois nomes parecidos → lista para escolher, com id', r.s === 200 && r.j.dados?.encontrados?.length === 2 && r.j.dados.encontrados.every((x) => x.id), `${r.s} ${S(r.j.dados)}`)
  r = await con(`${c}&lead=maria silva`)
  const f = r.j.dados?.ficha
  check('um nome → ficha com etapa, closer, reunião, histórico e anotação', f?.etapa === 'Contrato Enviado' && f?.closer === NOME_CLOSER && f?.reuniao?.data === '2019-02-10' && f.historico?.length === 1 && f.anotacoes?.length === 1, S(f ?? r.t))
  check('telefone, e-mail e CPF escritos no texto livre são mascarados', !/98888|97777|fulana@|123\.456\.789/.test(r.t) && /\[telefone\]/.test(f?.anotacoes?.[0]?.texto ?? '') && /\[e-mail\]/.test(f?.anotacoes?.[0]?.texto ?? '') && /\[documento\]/.test(f?.anotacoes?.[0]?.texto ?? ''), S(f?.anotacoes))
  check('datas, horas e valores continuam no texto', /2019-02-20 10:00/.test(f?.anotacoes?.[0]?.texto ?? '') && /R\$ 100\.000/.test(f?.anotacoes?.[0]?.texto ?? '') && /2019-02-10 09:00/.test(f?.historico?.[0]?.observacao ?? ''), S(f))
  check('estimativa como texto', f?.estimado === 'De R$100 a R$200 mil' && /De R\$100 a R\$200 mil/.test(r.tx), S(f))
  check('sem telefone nem e-mail do cadastro', semContato(r))
  r = await con(`lead_id=${maria}`); check('ficha direta pelo id', r.j.dados?.ficha?.lead === `${PREFIXO} Maria Silva`, S(r.j.dados))
  r = await con(`${c}&lead=ninguem-com-esse-nome`); check('nome que não existe → 200 com aviso', r.s === 200 && r.j.dados?.encontrados?.length === 0 && /Nenhum lead/.test(r.tx), `${r.s} ${r.tx}`)
  r = await con(`${c}&lead=%25%25%25`); check('curinga não casa com todos', r.s === 200 && r.j.dados?.encontrados?.length === 0, `${r.s} ${S(r.j.dados)}`)
  r = await con('lead=ma'); check('nome curto demais → 400', r.s === 400, `${r.s}`)

  console.log('\n── Dados reais')
  for (const q of ['etapa=declinado&data=entrada&periodo=mes_passado&agrupar=motivo', 'etapa=followup1,followup2,followup3&parado_dias=10&listar=true', 'agrupar=etapa', 'inicio=2026-11-01&fim=2026-11-30&agrupar=origem']) {
    const t0 = Date.now(); r = await con(q)
    check(`${q} → 200, total ${r.j.dados?.total}, ${((Date.now() - t0) / 1000).toFixed(1)}s`, r.s === 200 && r.j.textos?.every((x) => x.length <= 3500) && r.j.dados.grupos.reduce((s, x) => s + x.total, 0) === r.j.dados.total, `${r.s} ${r.t.slice(0, 200)}`)
  }
} catch (err) {
  console.error('\nERRO', err.message)
  falhas.push('exceção: ' + err.message)
} finally {
  await limpar()
  const sobra = (await db('GET', `leads?nome=like.${encodeURIComponent(PREFIXO + '*')}&select=id`)).j
  console.log(`\nLimpeza: ${sobra?.length ?? '?'} lead(s) de teste restantes.`)
  console.log(falhas.length ? `FALHAS (${falhas.length}): ${falhas.slice(0, 8).join(' | ')}` : 'TUDO OK')
  process.exit(falhas.length ? 1 : 0)
}
