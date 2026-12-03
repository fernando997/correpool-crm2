# Relatórios prontos do CRM para o Frank

`GET https://www.crmmodocorre.com.br/api/ai/relatorio`

- Header `x-ai-key`: a chave **do Frank** (escopo `relatorios:ler`). Não é a chave da Camila nem a do `/analise`.
- Somente leitura. Não precisa de `Idempotency-Key`. Limite: 60 por minuto.
- Nunca devolve telefone nem e-mail.

## Parâmetros

| Parâmetro | Valores |
|---|---|
| `tipo` (obrigatório) | `resumo`, `comparecimento`, `agenda`, `contratos`, `campanhas` |
| `periodo` | `hoje`, `ontem`, `amanha`, `7dias`, `proximos7dias`, `mes`, `mes_passado` |
| `inicio` + `fim` | `AAAA-MM-DD` (no lugar de `periodo`; máximo 1 ano) |
| `closer` | começo do nome, ex. `matheus`, `hercules`, `kelly` |

Padrão sem `periodo`: resumo = hoje; comparecimento = 7 dias; agenda = próximos 7 dias; campanhas = mês; contratos não usa período (situação atual).

## Resposta

```json
{ "ok": true, "tipo": "resumo", "periodo": { "inicio": "2026-12-02", "fim": "2026-12-02" }, "closer": null,
  "gerado_em": "…", "textos": ["mensagem pronta 1", "mensagem pronta 2"], "dados": { } }
```

`textos` já vem formatado em português, com a hora da leitura, em blocos de até 3500 caracteres. É para enviar como está.

## O que cada relatório conta

- **resumo:** leads criados no período (sem importados) e o que mudou de etapa no período, pelo histórico: reuniões marcadas, realizadas, faltas, contratos enviados e assinados, fechados com valor, declinados; por closer e por origem. Falta corrigida para realizada conta só como realizada. Transferência de closer não conta. O closer é o atual do lead.
- **comparecimento:** realizadas ÷ (realizadas + faltas) registradas no período, por closer e origem, mais as reuniões já passadas que continuam em "Agendado" (sem desfecho).
- **agenda:** reuniões ativas (as que ocupam horário), com dia, hora, closer e nome do lead.
- **contratos:** leads que estão agora em "Contrato Enviado", por closer, com nome, data do envio e dias parados. A soma usa só o valor de contrato preenchido; a estimativa é texto livre (ex.: "De R$100 a R$200 mil") e aparece como foi escrita, sem somar.
- **campanhas:** leads criados no período por campanha e criativo, com a mesma regra do painel Marketing.

## Erros

400 parâmetro inválido (inclui closer não encontrado ou ambíguo) · 401 chave inválida · 403 chave sem permissão · 429 limite · 500 falha ao ler o CRM (nesse caso não há relatório parcial).
