import { defineConfig } from '@playwright/test'

// Os testes rodam num servidor de DEMONSTRAÇÃO (porta 3101): as variáveis do Supabase vão vazias, então o CRM
// cai nos dados fictícios de src/lib/mockData.ts e nada toca o banco de produção.
// O Chrome é o que já está instalado no computador (não baixa navegador).
const PORTA = 3101

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORTA}`,
    channel: 'chrome',
    headless: true,
    locale: 'pt-BR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npx next dev -p ${PORTA}`,
    cwd: '..',
    url: `http://localhost:${PORTA}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      NEXT_DIST_DIR: '.next-e2e',
      NEXT_PUBLIC_SUPABASE_URL: '',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
    },
  },
})
