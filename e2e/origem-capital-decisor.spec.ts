import { test, expect, type Page } from '@playwright/test'
import { CREDENTIALS } from '../src/lib/mockData'

// Regra pedida pelo Pablo (e-mail de 08/12/2026, item 6) para o CRM:
//   1. origem obrigatória na ficha do lead (campanha, conjunto e criativo);
//   2. campo "capital disponível";
//   3. campo "decisor presente na call".
// Roda no modo demonstração (sem Supabase), com o login fictício do próprio projeto.

const LEAD = { nome: 'Lead Teste E2E', telefone: '(11) 98888-7777' }
const ORIGEM = {
  fonte: 'facebook',
  campanha: 'Invest | Jornal | Teste de criativos | 24/11',
  conjunto: 'Jornal v5 | semelhante 1% | 24/11',
  criativo: 'Capa v5 C | 10 motos 18 mil',
}

let chamadasAoSupabase: string[] = []
let leadsEnviados: Record<string, unknown>[] = []      // corpo de cada gravação de lead (criação)
let edicoesEnviadas: Record<string, unknown>[] = []    // corpo de cada edição de lead

test.beforeEach(async ({ page }) => {
  chamadasAoSupabase = []
  leadsEnviados = []
  edicoesEnviadas = []
  // Sem variáveis, o CRM aponta para "placeholder.supabase.co", um endereço de mentira. Aqui ele vira um banco
  // de faz de conta: aceita a gravação do lead e guarda o que foi enviado, para o teste conferir.
  // Qualquer OUTRO endereço do Supabase seria o banco real: derruba o teste.
  await page.route(/supabase\.(co|in)/, async (route) => {
    const req = route.request()
    const url = req.url()
    if (!url.includes('//placeholder.supabase.co')) {
      chamadasAoSupabase.push(url.split('?')[0])
      return route.abort()
    }
    const caminho = new URL(url).pathname
    if (req.method() === 'POST' && caminho.endsWith('/rest/v1/leads')) {
      leadsEnviados.push(req.postDataJSON())
      return route.fulfill({ status: 201, contentType: 'application/json', body: '' })
    }
    if (req.method() === 'POST' && caminho.endsWith('/rest/v1/historico_movimentacoes')) {
      return route.fulfill({ status: 201, contentType: 'application/json', body: '' })
    }
    if (req.method() === 'PATCH' && caminho.endsWith('/rest/v1/leads')) {
      edicoesEnviadas.push(req.postDataJSON())
      return route.fulfill({ status: 204, body: '' })
    }
    return route.abort() // o resto (inclusive o login) falha e o CRM cai nos dados fictícios
  })
})

test.afterEach(() => {
  expect(chamadasAoSupabase, 'o teste não pode falar com o banco real').toEqual([])
})

async function entrar(page: Page) {
  const admin = CREDENTIALS[0]
  await page.goto('/')
  await page.getByPlaceholder('seu@email.com').fill(admin.email)
  await page.getByPlaceholder('••••••••').fill(admin.senha)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await page.waitForURL(/\/(dashboard|marketing)/)
}

const invalido = (page: Page, placeholder: string) =>
  page.getByPlaceholder(placeholder, { exact: true }).evaluate((el) => (el as HTMLInputElement).validity.valueMissing)

test('regra do Pablo: origem obrigatória, capital disponível e decisor presente', async ({ page }) => {
  await entrar(page)

  await test.step('abrir o cadastro de lead', async () => {
    await page.goto('/kanban')
    await page.getByRole('button', { name: 'Novo Lead' }).click()
    await expect(page.getByRole('heading', { name: 'Novo Lead' })).toBeVisible()
    await expect(page.getByText('Origem do lead *')).toBeVisible()
  })

  await test.step('sem origem o cadastro é barrado (4 campos obrigatórios)', async () => {
    await page.getByPlaceholder('Nome completo').fill(LEAD.nome)
    await page.getByPlaceholder('(11) 99999-0000').fill(LEAD.telefone)
    await page.locator('form select').first().selectOption({ index: 1 }) // vendedor
    await page.getByRole('button', { name: 'Criar Lead' }).click()
    await expect(page.getByRole('heading', { name: 'Novo Lead' })).toBeVisible() // não fechou: não criou
    for (const ph of ['facebook', 'nome_campanha', 'nome_do_conjunto', 'video_depoimento']) {
      expect(await invalido(page, ph), `${ph} deveria ser obrigatório`).toBe(true)
    }
  })

  await test.step('só o conjunto faltando ainda barra', async () => {
    await page.getByPlaceholder('facebook').fill(ORIGEM.fonte)
    await page.getByPlaceholder('nome_campanha').fill(ORIGEM.campanha)
    await page.getByPlaceholder('video_depoimento').fill(ORIGEM.criativo)
    await page.getByRole('button', { name: 'Criar Lead' }).click()
    await expect(page.getByRole('heading', { name: 'Novo Lead' })).toBeVisible()
    expect(await invalido(page, 'nome_do_conjunto')).toBe(true)
    expect(await invalido(page, 'nome_campanha')).toBe(false)
  })

  await test.step('com a origem completa o lead é criado', async () => {
    await page.getByPlaceholder('nome_do_conjunto').fill(ORIGEM.conjunto)
    await page.getByRole('button', { name: 'Criar Lead' }).click()
    await expect(page.getByRole('heading', { name: 'Novo Lead' })).toBeHidden()
  })

  await test.step('o que foi gravado leva campanha, conjunto e criativo', async () => {
    await expect.poll(() => leadsEnviados.length).toBe(1)
    expect(leadsEnviados[0]).toMatchObject({
      nome: LEAD.nome,
      utm_source: ORIGEM.fonte,
      utm_campaign: ORIGEM.campanha,
      utm_term: ORIGEM.conjunto, // utm_term = conjunto
      utm_content: ORIGEM.criativo,
    })
  })

  await test.step('abrir o lead criado e ver a origem completa', async () => {
    await page.getByText(LEAD.nome).first().click()
    await page.waitForURL(/\/leads\//)
    await expect(page.getByRole('heading', { name: 'Origem (UTM)' })).toBeVisible()
    const valorDe = (rotulo: string) =>
      page.locator('div.rounded-lg', { has: page.locator('p', { hasText: new RegExp(`^${rotulo}$`, 'i') }) }).locator('p').nth(1)
    await expect(valorDe('Campanha')).toHaveText(ORIGEM.campanha)
    await expect(valorDe('Conjunto')).toHaveText(ORIGEM.conjunto)
    await expect(valorDe('Criativo')).toHaveText(ORIGEM.criativo)
  })

  await test.step('capital e decisor começam como "Não informado"', async () => {
    await expect(page.locator('label:has-text("Capital disponível") + p')).toHaveText('Não informado')
    await expect(page.locator('label:has-text("Decisor presente na call") + p')).toHaveText('Não informado')
  })

  await test.step('editar: capital R$ 100 a 150 mil e decisor "Sim"', async () => {
    await page.getByRole('button', { name: 'Editar' }).first().click()
    await page.locator('label:has-text("Capital disponível") + select').selectOption('de_100k_a_150k')
    await page.locator('label:has-text("Decisor presente na call") + select').selectOption('sim')
    await page.getByRole('button', { name: 'Salvar' }).first().click()
    await expect(page.locator('label:has-text("Capital disponível") + p')).toHaveText('R$ 100 a 150 mil')
    await expect(page.locator('label:has-text("Decisor presente na call") + p')).toHaveText('Sim')
    // e o que vai para o banco é o valor certo
    await expect.poll(() => edicoesEnviadas.length).toBeGreaterThan(0)
    expect(edicoesEnviadas.at(-1)).toMatchObject({ faixa_capital: 'de_100k_a_150k', decisor_presente_call: 'sim' })
  })

  await test.step('corrigir: decisor "Não" e capital acima de R$ 150 mil', async () => {
    await page.getByRole('button', { name: 'Editar' }).first().click()
    await page.locator('label:has-text("Capital disponível") + select').selectOption('acima_150k')
    await page.locator('label:has-text("Decisor presente na call") + select').selectOption('nao')
    await page.getByRole('button', { name: 'Salvar' }).first().click()
    await expect(page.locator('label:has-text("Capital disponível") + p')).toHaveText('Acima de R$ 150 mil')
    await expect(page.locator('label:has-text("Decisor presente na call") + p')).toHaveText('Não')
  })

  await test.step('cancelar a edição não grava nada', async () => {
    await page.getByRole('button', { name: 'Editar' }).first().click()
    await page.locator('label:has-text("Decisor presente na call") + select').selectOption('sim')
    await page.getByRole('button', { name: 'Cancelar' }).first().click()
    await expect(page.locator('label:has-text("Decisor presente na call") + p')).toHaveText('Não')
  })
})
