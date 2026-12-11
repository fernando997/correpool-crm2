# Relatórios prontos do CRM para o Frank

`GET https://www.crmmodocorre.com.br/api/ai/relatorio`

- Header `x-ai-key`: a chave **do Frank** ou **da Isabela** (escopo `relatorios:ler`; cada uma tem a sua). Não é a chave da Camila nem a do `/analise`.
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

## Consulta livre: `GET /api/ai/consulta`

Para perguntas que não são um dos cinco relatórios. Mesma chave, mesma resposta (`textos` pronto + `dados`), somente leitura.

| Parâmetro | Valores |
|---|---|
| `etapa` | uma ou várias, separadas por vírgula: `trafego_pago`, `primeiro_contato`, `followup1`, `followup2`, `followup3`, `agendado`, `nao_compareceu`, `reuniao_realizada`, `contrato_enviado`, `contrato_assinado`, `fechado`, `declinado`, `descartado` |
| `closer` | começo do nome |
| `origem` | ex. `whatsapp_camila`, `whatsapp_0800`, `whatsapp_marcus` |
| `campanha`, `criativo` | trecho do nome |
| `motivo` | `sem_interesse`, `sem_dinheiro`, `nao_respondeu`, `timing_ruim`, `lead_ruim`, `concorrente`, `locacao`, `contato_errado` |
| `temperatura` | `frio`, `morno`, `quente`, `muito_quente`, `desqualificado` |
| `periodo` ou `inicio`+`fim` | opcional; sem eles, todo o histórico |
| `data` | `criacao` (padrão: leads criados no período, sem importados) ou `entrada` (quando o lead entrou na etapa; exige `etapa` e período) |
| `parado_dias` | leads sem interação há N dias ou mais (fechados, assinados, declinados e descartados não contam) |
| `agrupar` | `closer` (padrão), `origem`, `etapa` (padrão com `closer`), `motivo`, `campanha`, `criativo`, `temperatura` |
| `listar` | `true` para vir a lista com nomes, etapa, closer, origem, campanha, criativo e data da reunião (quando há) |
| `limite` | tamanho da lista, 1 a 100 (padrão 30) |

**Ficha de um lead:** `lead=<parte do nome, mínimo 3 letras>` ou `lead_id=<id>`, opcionalmente com `closer`. Se houver mais de um nome parecido, vem a lista com os ids. A ficha traz etapa, closer, SDR, origem, campanha, reunião, valores, últimas 8 movimentações e 5 anotações. Telefone, e-mail, CPF e CNPJ escritos no texto livre são mascarados.

Parâmetro que não existe responde 400, nunca é ignorado.

Exemplos:

- Declinados por motivo no mês passado: `etapa=declinado&data=entrada&periodo=mes_passado&agrupar=motivo`
- Leads do Matheus em follow-up parados há 10 dias: `etapa=followup1,followup2,followup3&closer=matheus&parado_dias=10&listar=true`
- O que aconteceu com um lead: `lead=nome do lead`

## Erros

400 parâmetro inválido (inclui closer não encontrado ou ambíguo) · 401 chave inválida · 403 chave sem permissão · 429 limite · 500 falha ao ler o CRM (nesse caso não há relatório parcial).
