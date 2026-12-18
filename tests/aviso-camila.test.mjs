// Aviso do CRM para a Camila quando alguém se cadastra na landing. Uso: node --test tests/
// Nada sai para a internet: o fetch é trocado por um de mentira.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { avisarCamila } from '../src/lib/avisoCamila.ts'

const AVISO = { evento: 'lead_faturamento', nome: 'José Teste', telefone: '+5515999998888', faixa_capital: 'acima_500k', utm_source: 'google', utm_term: null }
const CFG = { url: 'https://exemplo.test/webhook/crm-lead', segredo: 'segredo-de-teste' }
const falso = (status = 200) => {
  const chamadas = []
  const f = async (url, init) => { chamadas.push({ url, init }); return new Response('', { status }) }
  return Object.assign(f, { chamadas })
}

test('manda o corpo assinado do jeito que a Camila confere', async () => {
  const f = falso()
  assert.equal(await avisarCamila(AVISO, CFG, f), 'avisado')
  const { url, init } = f.chamadas[0]
  assert.equal(url, CFG.url)
  assert.equal(init.method, 'POST')
  assert.deepEqual(JSON.parse(init.body), AVISO)
  assert.equal(init.headers['X-CRM-Signature'], 'sha256=' + createHmac('sha256', CFG.segredo).update(init.body, 'utf8').digest('hex'))
})

test('sem endereço ou sem segredo fica desligado e não chama ninguém', async () => {
  for (const cfg of [{ url: '', segredo: 'x' }, { url: CFG.url, segredo: '' }, {}]) {
    const f = falso()
    assert.equal(await avisarCamila(AVISO, cfg, f), 'desligado')
    assert.equal(f.chamadas.length, 0)
  }
})

test('erro da Camila ou da rede não derruba o cadastro', async () => {
  assert.equal(await avisarCamila(AVISO, CFG, falso(503)), 'falhou')
  assert.equal(await avisarCamila(AVISO, CFG, async () => { throw new Error('sem rede') }), 'falhou')
})

test('desiste se a Camila demorar', async () => {
  const lento = (_u, init) => new Promise((_ok, falha) => init.signal.addEventListener('abort', () => falha(init.signal.reason)))
  const vivo = setTimeout(() => {}, 2000)
  assert.equal(await avisarCamila(AVISO, { ...CFG, limiteMs: 50 }, lento), 'falhou')
  clearTimeout(vivo)
})
