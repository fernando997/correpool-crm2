// Teste ponta a ponta de GET /api/ai/relatorio.
// Uso: npm run dev  →  node scripts/testar-relatorios.mjs [http://localhost:3000]
// Cria um closer, leads, histórico e chaves de teste (datas de 2019, sem dado real) e apaga tudo no fim.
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

const CLOSER = 'teste-claude-relatorio', NOME_CLOSER = 'Zzteste Relatorio'
const PREFIXO = 'TESTE CLAUDE rel', TEL = '5511900000000', MAIL = 'teste-rel@teste.invalid'
const D = '2019-05-10', ANTES = '2019-05-09', FUTURO = '2027-04-05'
const CHAVES = 'teste-claude-relatorio'
const chaveOk = 'teste_' + randomUUID(), chaveSem = 'teste_' + randomUUID()
const falhas = []
const check = (nome, cond, extra = '') => { console.log(`${cond ? ' OK   ' : ' FALHA'} ${nome}${cond ? '' : '  → ' + extra}`); if (!cond) falhas.push(nome) }
const S = (x) => JSON.stringify(x)?.slice(0, 400)
const rel = (qs, chave = chaveOk) => fetch(`${BASE}/api/ai/relatorio?${qs}`, { headers: chave ? { 'x-ai-key': chave } : {} })
  .then(async (r) => { const t = await r.text(); let j = {}; try { j = JSON.parse(t) } catch { /* html */ } return { s: r.status, j, t } })

const iso = (dia, hora) => new Date(`${dia}T${hora}:00-03:00`).toISOString()

async function lead(suf, extra = {}) {
  const id = randomUUID()
  const r = await db('POST', 'leads', {
    id, nome: `${PREFIXO} ${suf}`, telefone: TEL, email: MAIL, observacao: '', data_criacao: D,
    reuniao_agendada: false, temperatura: 'frio', status_funil: 'primeiro_contato', vendedor_id: CLOSER, ...extra,
  })
  if (r.s >= 300) throw new Error(`criar lead ${suf}: ${S(r.j)}`)
  return id
}
async function mov(leadId, de, para, dia, hora) {
  const r = await db('POST', 'historico_movimentacoes', { id: randomUUID(), lead_id: leadId, de_status: de, para_status: para, usuario_id: CLOSER, data: iso(dia, hora), observacao: 'teste' })
  if (r.s >= 300) throw new Error('histórico: ' + S(r.j))
}

async function limpar() {
  const ids = ((await db('GET', `leads?nome=like.${encodeURIComponent(PREFIXO + '*')}&select=id`)).j ?? []).map((x) => x.id)
  if (ids.length) {
    await db('DELETE', `historico_movimentacoes?lead_id=in.(${ids.join(',')})`)
    await db('DELETE', `leads?id=in.(${ids.join(',')})`)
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

  const camp = { utm_campaign: 'TESTE_CAMP', utm_content: 'TESTE_CRIATIVO', origem: 'whatsapp_camila' }
  const l1 = await lead('L1', { ...camp, status_funil: 'reuniao_realizada', data_reuniao: D, hora_reuniao: '09:00', reuniao_agendada: true })
  await mov(l1, 'primeiro_contato', 'agendado', D, '08:00'); await mov(l1, 'agendado', 'reuniao_realizada', D, '12:00')
  const l2 = await lead('L2', { ...camp, status_funil: 'nao_compareceu', data_reuniao: D, hora_reuniao: '10:00', reuniao_agendada: true })
  await mov(l2, 'primeiro_contato', 'agendado', D, '08:10'); await mov(l2, 'agendado', 'nao_compareceu', D, '11:00')
  // L3: marcada como falta e corrigida para realizada no mesmo dia → conta só como realizada
  const l3 = await lead('L3', { ...camp, status_funil: 'fechado', valor_fechado: 5000 })
  await mov(l3, 'primeiro_contato', 'agendado', D, '08:20'); await mov(l3, 'agendado', 'nao_compareceu', D, '13:00')
  await mov(l3, 'nao_compareceu', 'reuniao_realizada', D, '13:30'); await mov(l3, 'reuniao_realizada', 'contrato_enviado', D, '14:00')
  await mov(l3, 'contrato_enviado', 'fechado', D, '15:00')
  const l4 = await lead('L4', { status_funil: 'agendado', data_reuniao: D, hora_reuniao: '11:00', reuniao_agendada: true, origem: 'whatsapp_0800' })
  await mov(l4, 'primeiro_contato', 'agendado', D, '08:30')
  const l5 = await lead('L5', { status_funil: 'contrato_enviado', valor_contrato: 12000 })
  await mov(l5, 'reuniao_realizada', 'contrato_enviado', D, '16:00')
  // L5b: só tem estimativa em texto (faixa) → aparece como texto, nunca vira número nem entra na soma
  await lead('L5b', { status_funil: 'contrato_enviado', data_criacao: ANTES, valor_estimado: 'De R$100 a R$200 mil' })
  await lead('L6 importado', { ...camp, importado_externo: true })
  const l7 = await lead('L7', { status_funil: 'declinado' })
  await mov(l7, 'primeiro_contato', 'declinado', D, '23:30')                    // 02:30 UTC do dia seguinte: ainda é D em Brasília
  const l8 = await lead('L8', { data_criacao: ANTES })
  await mov(l8, 'primeiro_contato', 'agendado', ANTES, '23:30')                 // 02:30 UTC de D: não é D em Brasília
  const l9 = await lead('L9', { data_criacao: ANTES, status_funil: 'agendado' })
  await mov(l9, 'agendado', 'agendado', D, '10:00')                             // transferência: não conta
  await lead('F1', { data_criacao: D === FUTURO ? D : '2026-12-01', status_funil: 'agendado', reuniao_agendada: true, data_reuniao: FUTURO, hora_reuniao: '15:00' })
  await lead('F2', { data_criacao: '2026-12-01', status_funil: 'agendado', reuniao_agendada: true, data_reuniao: FUTURO, hora_reuniao: '14:00' })

  const q = `inicio=${D}&fim=${D}&closer=zzteste`
  let r

  console.log('\n── Acesso')
  r = await rel('tipo=resumo', null);        check('sem chave → 401', r.s === 401, `${r.s}`)
  r = await rel('tipo=resumo', chaveSem);    check('chave sem relatorios:ler → 403', r.s === 403, `${r.s}`)
  r = await rel('tipo=xyz');                 check('tipo inválido → 400', r.s === 400, `${r.s} ${r.t.slice(0, 120)}`)
  r = await rel(`tipo=resumo&inicio=${D}&fim=${ANTES}`); check('fim antes do início → 400', r.s === 400, `${r.s}`)
  r = await rel(`tipo=resumo&periodo=ontem&closer=naoexiste`); check('closer inexistente → 400', r.s === 400, `${r.s}`)

  console.log('\n── Resumo')
  r = await rel(`tipo=resumo&${q}`)
  const t = r.j.dados?.totais ?? {}
  check('200 com textos prontos', r.s === 200 && r.j.textos?.length >= 1 && r.j.textos.every((x) => x.length <= 3500), `${r.s} ${r.t.slice(0, 200)}`)
  check('6 leads novos (sem importado e sem dia anterior)', t.leads_novos === 6, S(t))
  check('4 reuniões marcadas (transferência e véspera não contam)', t.reunioes_marcadas === 4, S(t))
  check('2 realizadas e 1 falta (falta corrigida conta como realizada)', t.reunioes_realizadas === 2 && t.faltas === 1, S(t))
  check('2 contratos enviados, 1 fechado, R$ 5.000', t.contratos_enviados === 2 && t.fechados === 1 && t.valor_fechado === 5000, S(t))
  check('1 declinado às 23:30 de Brasília entra no dia certo', t.declinados === 1, S(t))
  check('quebra por closer', r.j.dados?.por_closer?.[0]?.closer === NOME_CLOSER && r.j.dados.por_closer[0].reunioes_marcadas === 4, S(r.j.dados?.por_closer))
  check('texto traz os números e a hora da leitura', /Leads novos: 6/.test(r.j.textos?.[0] ?? '') && /Lido do CRM em/.test((r.j.textos ?? []).join('\n')), S(r.j.textos?.[0]))
  check('sem telefone nem e-mail na resposta', !r.t.includes(TEL) && !r.t.includes(MAIL))

  console.log('\n── Comparecimento')
  r = await rel(`tipo=comparecimento&${q}`)
  const c = r.j.dados?.totais ?? {}
  check('2 realizadas, 1 falta, 66,7%', r.s === 200 && c.realizadas === 2 && c.faltas === 1 && c.taxa_comparecimento_pct === 66.7, `${r.s} ${S(c)}`)
  check('1 reunião passada sem desfecho', c.sem_desfecho === 1, S(c))
  check('quebra por origem', r.j.dados?.por_origem?.some((o) => o.origem === 'whatsapp_camila' && o.realizadas === 2 && o.faltas === 1), S(r.j.dados?.por_origem))

  console.log('\n── Agenda')
  r = await rel(`tipo=agenda&inicio=${FUTURO}&fim=${FUTURO}&closer=zzteste`)
  const ag = r.j.dados?.reunioes ?? []
  check('2 reuniões, em ordem de horário', r.s === 200 && ag.length === 2 && ag[0].hora === '14:00' && ag[1].hora === '15:00', `${r.s} ${S(ag)}`)
  check('traz nome do lead e do closer', ag[0]?.lead === `${PREFIXO} F2` && ag[0]?.closer === NOME_CLOSER, S(ag[0]))
  check('sem telefone nem e-mail', !r.t.includes(TEL) && !r.t.includes(MAIL))
  // Nada de resposta guardada: o mesmo pedido, repetido, tem que enxergar o que acabou de mudar
  await lead('F3', { data_criacao: '2026-12-01', status_funil: 'agendado', reuniao_agendada: true, data_reuniao: FUTURO, hora_reuniao: '16:00' })
  r = await rel(`tipo=agenda&inicio=${FUTURO}&fim=${FUTURO}&closer=zzteste`)
  check('dado novo aparece na hora (sem cache)', r.j.dados?.total === 3, `total ${r.j.dados?.total}`)

  console.log('\n── Contratos enviados sem fechamento')
  r = await rel('tipo=contratos&closer=zzteste')
  const ct = r.j.dados?.contratos ?? []
  check('L5 e L5b; L5 com valor e dias parados', r.s === 200 && ct.length === 2 && ct[0].lead === `${PREFIXO} L5` && ct[0].valor === 12000 && ct[0].enviado_em === D && ct[0].dias_parado > 2000, `${r.s} ${S(ct)}`)
  const tx = (r.j.textos ?? []).join('\n')
  check('estimativa em texto não vira número nem entra na soma', ct[1]?.valor === null && ct[1]?.estimativa === 'De R$100 a R$200 mil' && r.j.dados?.valor_total === 12000 && !tx.includes('100.200'), S({ l5b: ct[1], total: r.j.dados?.valor_total }))
  check('texto mostra a faixa como foi escrita e diz de quantos é a soma', tx.includes('estimado: De R$100 a R$200 mil') && /R\$\s?12\.000 em 1 com valor preenchido/.test(tx), tx)

  console.log('\n── Campanhas')
  r = await rel(`tipo=campanhas&${q}`)
  const cp = r.j.dados?.campanhas?.find((x) => x.nome === 'TESTE_CAMP')
  check('campanha: 3 leads, 3 agendaram, 2 reuniões, 1 venda, R$ 5.000 (regra do painel Marketing)',
    r.s === 200 && cp?.leads === 3 && cp.agendaram === 3 && cp.reunioes === 2 && cp.vendas === 1 && cp.receita === 5000, `${r.s} ${S(cp)}`)
  check('criativo agrupado', r.j.dados?.criativos?.some((x) => x.nome === 'TESTE_CRIATIVO' && x.leads === 3), S(r.j.dados?.criativos))

  console.log('\n── Atalhos de período e tempo')
  for (const tipo of ['resumo', 'comparecimento', 'agenda', 'contratos', 'campanhas']) {
    const ini = Date.now(); r = await rel(`tipo=${tipo}`)
    check(`${tipo} sem parâmetros (todos os closers, dados reais) → 200 em ${((Date.now() - ini) / 1000).toFixed(1)}s`, r.s === 200 && r.j.textos?.every((x) => x.length <= 3500), `${r.s} ${r.t.slice(0, 200)}`)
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
