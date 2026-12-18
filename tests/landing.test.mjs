// Recebimento do lead da landing page. Uso: node --test tests/
// Roda com um repositório em memória: não toca no banco.
import test from 'node:test'
import assert from 'node:assert/strict'
import { processarLanding, origemPermitida } from '../src/lib/landing.ts'

const corpo = (extra = {}) => ({
  evento: 'lead_simulador', versao: 'B', nome: 'Maria Teste', telefone: '15999998888', faixa: 'R$ 150 a 300 mil',
  pagina: 'https://modocorre.com.br/pagina-inicial/', utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'camp',
  utm_term: 'conj', utm_content: 'criativo', ad_id: '111', adset_id: '222', campaign_id: '333', fbclid: 'abc', gclid: 'xyz', ...extra,
})

function repo(leads = []) {
  const movimentos = []
  return {
    leads, movimentos,
    async buscar(candidatos) {
      return leads.find((l) => candidatos.includes('55' + l.telefone.replace(/\D/g, '').replace(/^55/, ''))) ?? null
    },
    async inserir(lead) {
      if (leads.some((l) => l.id === lead.id)) return 'duplicado'
      leads.push({ ...lead }); return 'ok'
    },
    async atualizar(id, upd) { Object.assign(leads.find((l) => l.id === id), upd); return true },
    async movimento(...m) { movimentos.push(m) },
  }
}
const AGORA = new Date('2026-12-10T15:00:00Z')

test('cria o lead com nome, telefone, origem e IDs do anúncio', async () => {
  const r = repo()
  const res = await processarLanding(corpo(), r, AGORA)
  assert.equal(res.status, 200)
  assert.equal(res.acao, 'criado')
  assert.deepEqual(res.corpo, { ok: true }, 'a resposta pública não revela nada do CRM')
  const l = r.leads[0]
  assert.equal(l.nome, 'Maria Teste')
  assert.equal(l.telefone, '+5515999998888')
  assert.equal(l.origem, 'landing_investidor')
  assert.equal(l.status_funil, 'trafego_pago')
  assert.equal(l.vendedor_id, null)
  assert.deepEqual(
    [l.utm_source, l.utm_medium, l.utm_campaign, l.utm_term, l.utm_content, l.ad_id, l.adset_id, l.campaign_id, l.fbclid, l.gclid],
    ['meta', 'cpc', 'camp', 'conj', 'criativo', '111', '222', '333', 'abc', 'xyz'])
  assert.match(l.observacao, /R\$ 150 a 300 mil/)
  assert.match(l.observacao, /versão B/)
  assert.equal(l.faixa_capital, 'de_150k_a_300k')
  assert.equal(l.prioridade, 'alta')
  assert.equal(r.movimentos.length, 1)
})

test('grava a faixa do CRM para cada texto das páginas A e B', async () => {
  const esperado = {
    'Até R$ 150 mil': undefined,
    'R$ 150 a 300 mil': 'de_150k_a_300k', 'De R$ 150 a 300 mil': 'de_150k_a_300k',
    'R$ 300 a 500 mil': 'de_300k_a_500k', 'De R$ 300 a 500 mil': 'de_300k_a_500k',
    'Acima de R$ 500 mil': 'acima_500k', 'Acima de R$ 600 mil': 'acima_500k',
    'R$ 300 a 600 mil': 'acima_150k', 'De R$ 300 a 600 mil': 'acima_150k',
  }
  for (const [faixa, doCrm] of Object.entries(esperado)) {
    const r = repo()
    await processarLanding(corpo({ faixa }), r, AGORA)
    assert.equal(r.leads[0].faixa_capital, doCrm, faixa)
  }
})

test('não troca a faixa que a ficha já tinha, e preenche a que estava como não informada', async () => {
  const ficha = (faixa_capital) => ({ id: 'a', nome: 'Maria', telefone: '+551599998888', status_funil: 'agendado', observacao: '', faixa_capital })
  const comFaixa = repo([ficha('de_100k_a_150k')])
  await processarLanding(corpo(), comFaixa, AGORA)
  assert.equal(comFaixa.leads[0].faixa_capital, 'de_100k_a_150k')
  const semFaixa = repo([ficha('nao_informado')])
  await processarLanding(corpo(), semFaixa, AGORA)
  assert.equal(semFaixa.leads[0].faixa_capital, 'de_150k_a_300k')
})

test('mesmo telefone não duplica e não troca a origem original', async () => {
  const r = repo([{ id: 'a', nome: 'Maria', telefone: '+551599998888', status_funil: 'agendado', observacao: 'nota do time', utm_campaign: 'antiga', origem: 'whatsapp_camila' }])
  const res = await processarLanding(corpo(), r, AGORA)
  assert.equal(res.acao, 'atualizado')
  assert.equal(r.leads.length, 1)
  const l = r.leads[0]
  assert.equal(l.utm_campaign, 'antiga')
  assert.equal(l.origem, 'whatsapp_camila')
  assert.equal(l.nome, 'Maria')
  assert.equal(l.status_funil, 'agendado')
  assert.equal(l.ad_id, '111', 'preenche o que estava vazio')
  assert.match(l.observacao, /^nota do time\n\n\[Landing\]/)
})

test('reenvio do mesmo formulário não repete a observação', async () => {
  const r = repo()
  await processarLanding(corpo(), r, AGORA)
  await processarLanding(corpo(), r, AGORA)
  assert.equal(r.leads.length, 1)
  assert.equal(r.leads[0].observacao.match(/\[Landing\]/g).length, 1)
})

test('dois envios ao mesmo tempo viram um lead só', async () => {
  const r = repo()
  const res = await Promise.all([processarLanding(corpo(), r, AGORA), processarLanding(corpo(), r, AGORA)])
  assert.equal(r.leads.length, 1)
  assert.deepEqual(res.map((x) => x.status), [200, 200])
})

test('recusa sem nome, sem telefone brasileiro ou com evento que não é cadastro', async () => {
  for (const ruim of [{ nome: ' ' }, { telefone: '123' }, { evento: 'clique_whatsapp' }]) {
    const r = repo()
    const res = await processarLanding(corpo(ruim), r, AGORA)
    assert.equal(res.status, 400, JSON.stringify(ruim))
    assert.equal(r.leads.length, 0)
  }
})

test('falha do banco responde 500', async () => {
  const r = repo()
  r.inserir = async () => 'erro'
  assert.equal((await processarLanding(corpo(), r, AGORA)).status, 500)
})

test('só os domínios do site podem chamar', () => {
  assert.ok(origemPermitida('https://modocorre.com.br'))
  assert.ok(origemPermitida('https://invest.modocorre.com.br'))
  assert.ok(!origemPermitida('https://modocorre.com.br.exemplo.com'))
  assert.ok(!origemPermitida(null))
})

test('aceita todos os formulários de cadastro das páginas A e B', async () => {
  // lead_faturamento = cadastro antes do simulador (versão B v3)
  for (const evento of ['lead_simulador', 'lead_video', 'lead_faturamento']) {
    const r = repo()
    const res = await processarLanding(corpo({ evento }), r, AGORA)
    assert.equal(res.status, 200, evento)
    assert.equal(r.leads.length, 1, evento)
  }
})

test('visita do Google na página B grava a origem google_landing_b', async () => {
  const origemDe = async (extra) => { const r = repo(); await processarLanding(corpo(extra), r, AGORA); return r.leads[0].origem }
  assert.equal(await origemDe({ utm_source: 'google' }), 'google_landing_b')
  assert.equal(await origemDe({ utm_source: 'Google' }), 'google_landing_b')
  assert.equal(await origemDe({ utm_source: '', gclid: '', wbraid: 'w1' }), 'google_landing_b', 'só com o código do clique')
  assert.equal(await origemDe({ utm_source: 'meta', gclid: 'xyz' }), 'landing_investidor', 'a UTM vale mais que um gclid antigo')
  assert.equal(await origemDe({ utm_source: 'google', versao: 'A' }), 'landing_investidor')
  assert.equal(await origemDe({ utm_source: '', gclid: '' }), 'landing_investidor')
})

test('cadastro do simulador devolve o aviso para a Camila, sem aparecer na resposta pública', async () => {
  const res = await processarLanding(corpo({ evento: 'lead_faturamento', utm_source: 'google' }), repo(), AGORA)
  assert.deepEqual(res.aviso, {
    evento: 'lead_faturamento', nome: 'Maria Teste', telefone: '+5515999998888',
    faixa_capital: 'de_150k_a_300k', utm_source: 'google', utm_term: 'conj',
  })
  assert.deepEqual(res.corpo, { ok: true })
})

test('aviso sem faixa quando a página manda "Até R$ 150 mil": a Camila pergunta', async () => {
  const res = await processarLanding(corpo({ evento: 'lead_faturamento', faixa: 'Até R$ 150 mil' }), repo(), AGORA)
  assert.equal(res.aviso.faixa_capital, null)
})

test('só o cadastro do simulador avisa: no vídeo a pessoa já vai para o WhatsApp', async () => {
  for (const evento of ['lead_video', 'lead_simulador']) {
    assert.equal((await processarLanding(corpo({ evento }), repo(), AGORA)).aviso, undefined, evento)
  }
})

test('reenvio ou clique duplo avisa uma vez só', async () => {
  const c = corpo({ evento: 'lead_faturamento' })
  const r = repo()
  const tres = [...await Promise.all([processarLanding(c, r, AGORA), processarLanding(c, r, AGORA)]), await processarLanding(c, r, AGORA)]
  assert.equal(tres.filter((x) => x.aviso).length, 1)
})

test('quem já tinha ficha e se cadastra na página também gera aviso', async () => {
  const r = repo([{ id: 'a', nome: 'Maria', telefone: '+551599998888', status_funil: 'trafego_pago', observacao: '' }])
  const res = await processarLanding(corpo({ evento: 'lead_faturamento' }), r, AGORA)
  assert.equal(res.acao, 'atualizado')
  assert.ok(res.aviso)
})

test('falha ao gravar não avisa a Camila', async () => {
  const r = repo()
  r.inserir = async () => 'erro'
  assert.equal((await processarLanding(corpo({ evento: 'lead_faturamento' }), r, AGORA)).aviso, undefined)
})
