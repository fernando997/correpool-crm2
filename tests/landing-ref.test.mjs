// Código "Ref: A7K2Q" da landing page (Pablo, item 3). Uso: node --test tests/
// Roda em memória: não toca no banco.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registrarRef, aplicarRef, notaDoRef, codigoValido } from '../src/lib/landingRef.ts'

const AGORA = new Date('2026-12-10T19:25:00Z') // 16:25 em Brasília
const clique = (extra = {}) => ({
  evento: 'clique_whatsapp', ref: 'A7K2Q', versao: 'B', pagina: 'https://modocorre.com.br/pagina-inicial/',
  utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'Invest | Jornal', utm_term: 'Conjunto 1', utm_content: 'Criativo 3',
  ad_id: '111', adset_id: '222', campaign_id: '333', fbclid: 'fb.abc', ...extra,
})
function repo(resposta = 'ok') {
  const linhas = []
  return { linhas, async inserir(l) { linhas.push(l); return resposta } }
}

test('o código só vale no formato que a página gera', () => {
  for (const bom of ['A7K2Q', 'ZZ999', 'HJKMN']) assert.equal(codigoValido(bom), true, bom)
  for (const ruim of ['', 'A7K2', 'A7K2QQ', 'a7k2q', 'A0K2Q', 'AIK2Q', 'A7K2Q ', 'BOLETO', null, 12345]) {
    assert.equal(codigoValido(ruim), false, String(ruim))
  }
})

test('guarda a origem da visita com o código, sem dado pessoal', async () => {
  const r = repo()
  const res = await registrarRef(clique({ nome: 'Maria', telefone: '15999998888', botao: 'Falar no WhatsApp' }), r, AGORA)
  assert.deepEqual(res, { status: 200, corpo: { ok: true } })
  assert.deepEqual(r.linhas, [{
    codigo: 'A7K2Q', versao: 'B', pagina: 'https://modocorre.com.br/pagina-inicial/', created_at: AGORA.toISOString(),
    utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'Invest | Jornal', utm_term: 'Conjunto 1', utm_content: 'Criativo 3',
    ad_id: '111', adset_id: '222', campaign_id: '333', fbclid: 'fb.abc',
  }])
})

test('visita sem UTM também ganha código', async () => {
  const r = repo()
  const res = await registrarRef({ evento: 'clique_whatsapp', ref: 'HJKMN', versao: 'A' }, r, AGORA)
  assert.equal(res.status, 200)
  assert.deepEqual(r.linhas, [{ codigo: 'HJKMN', versao: 'A', pagina: null, created_at: AGORA.toISOString() }])
})

test('segundo clique da mesma visita não é erro; código inválido e falha do banco são', async () => {
  assert.equal((await registrarRef(clique(), repo('duplicado'), AGORA)).status, 200)
  assert.equal((await registrarRef(clique({ ref: 'xx' }), repo(), AGORA)).status, 400)
  assert.equal((await registrarRef(null, repo(), AGORA)).status, 400)
  assert.deepEqual(await registrarRef(clique(), repo('erro'), AGORA), { status: 500, corpo: { ok: false, erro: 'falha ao gravar' } })
})

const REF = { codigo: 'A7K2Q', versao: 'B', created_at: '2026-12-10T19:24:00Z', ...clique(), evento: undefined, ref: undefined }

test('lead que a Camila acabou de criar recebe a origem inteira (o "whatsapp" padrão sai)', () => {
  const lead = { id: 'l1', utm_source: 'whatsapp', utm_campaign: null, utm_term: '', origem: 'whatsapp_camila' }
  const { upd, mantidos } = aplicarRef(lead, REF)
  assert.deepEqual(upd, {
    utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'Invest | Jornal', utm_term: 'Conjunto 1', utm_content: 'Criativo 3',
    ad_id: '111', adset_id: '222', campaign_id: '333', fbclid: 'fb.abc',
  })
  assert.deepEqual(mantidos, [])
})

test('lead que já tinha origem mantém a original e só completa o que falta', () => {
  const lead = { id: 'l2', utm_source: 'FaceAds', utm_campaign: 'Campanha antiga', utm_content: 'Criativo 3', ad_id: '' }
  const { upd, mantidos } = aplicarRef(lead, REF)
  assert.deepEqual(Object.keys(upd).sort(), ['ad_id', 'adset_id', 'campaign_id', 'fbclid', 'utm_medium', 'utm_term'])
  assert.deepEqual(mantidos, ['utm_source', 'utm_campaign'])
})

test('a anotação diz o código, quando clicou e de onde veio', () => {
  const t = notaDoRef('A7K2Q', REF, [])
  for (const pedaco of ['Ref: A7K2Q', 'landing page', 'versão B', '10/12', '16:24', 'campanha Invest | Jornal', 'conjunto Conjunto 1', 'criativo Criativo 3', 'anúncio 111']) {
    assert.ok(t.includes(pedaco), `${pedaco} | ${t}`)
  }
  assert.match(notaDoRef('A7K2Q', REF, ['utm_campaign']), /já tinha origem/)
  assert.match(notaDoRef('HJKMN', { codigo: 'HJKMN', versao: 'A', created_at: REF.created_at }, []), /sem UTM/)
  assert.match(notaDoRef('ZZ999', null, []), /Ref: ZZ999.*não encontrei/)
})
