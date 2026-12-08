# Testes e2e do CRM (Playwright)

Rodam num servidor de **demonstração** (porta 3101), com as variáveis do Supabase vazias: o CRM usa os dados
fictícios de `src/lib/mockData.ts` e **não toca o banco de produção**. O endereço "placeholder.supabase.co" vira um
banco de faz de conta dentro do teste; qualquer outro endereço do Supabase derruba o teste.

```bash
cd e2e
npm install          # só na primeira vez
npm test             # roda tudo (usa o Chrome já instalado)
npm run test:ui      # com o navegador aparecendo
```

## O que cobre (`origem-capital-decisor.spec.ts`), pedido do Pablo em 08/12/2026
1. Cadastro de lead barrado sem origem (fonte, campanha, conjunto e criativo) e liberado com tudo.
2. O lead é gravado com campanha, conjunto (`utm_term`) e criativo.
3. A tela do lead mostra a origem completa.
4. "Capital disponível" e "Decisor presente na call" mostram, editam, gravam o valor certo e cancelam sem gravar.

Não cobre as APIs da Camila (`/api/ai/*`): elas exigem o banco real.
