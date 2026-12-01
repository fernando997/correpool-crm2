# Camila: agenda pelo CRM (especificação)

Para: Pablo / Frank. Arquivos na VPS: `/home/hermes/empresa/vitor/camila/vivo.py` e `crm_vigia.py`.

## Por que mudar

Caíram reuniões no mesmo horário para o mesmo closer. Causas do lado da Camila:

- A cópia do CRM (`agenda_crm.json`, feita por `gravar_agenda_crm`) só considera leads em `agendado` e só closers cujo nome começa com "Mat" ou "Her". Reunião remarcada pela equipe num lead em outra etapa, e toda reunião da Kelly, ficam invisíveis.
- Com a cópia com mais de 30 min, `_ocupado_crm` devolve vazio (tudo livre). Em erro, `slot_livre` devolve `True`.
- Convite recusado pelo closer some do freeBusy do Google e o horário volta a ser oferecido.
- Duas conversas confirmando o mesmo horário ao mesmo tempo.

## O que mudou no CRM

O CRM agora é a fonte única de horário ocupado e recusa choque, para a equipe e para a IA.

- **`GET /api/ai/agenda?de=<iso>&ate=<iso>[&vendedor_id=<id>]`** (mesmo header `x-ai-key`, sem Idempotency-Key). Padrão: de agora até +14 dias; máximo 62 dias. Resposta:

```json
{ "ok": true, "gerado_em": "2026-12-02T12:00:00.000Z", "duracao_min": 40,
  "reunioes": [ { "lead_id": "…", "vendedor_id": "…", "vendedor_nome": "Matheus",
                  "inicio": "2026-12-03T12:00:00+00:00", "fim": "2026-12-03T12:40:00+00:00", "etapa": "reuniao_realizada" } ] }
```

  Traz toda reunião que ocupa horário: qualquer etapa do lead, qualquer closer (Kelly incluída), marcada pela Camila ou pela equipe. O que não está na lista está livre no CRM.

- **`PATCH /api/ai/leads/{id}`** com `data_reuniao` (ou troca de `vendedor_id`) num horário em que o closer já tem reunião → **409** com `erro.codigo = "horario_ocupado"`. Cada reunião ocupa 40 min; 09:00 e 09:30 do mesmo closer se chocam.
- Remarcar pelo PATCH (nova `data_reuniao`) libera o horário antigo e fica no histórico do lead.
- O horário é liberado quando o lead vai para `reuniao_realizada`, `nao_compareceu`, `declinado` ou `descartado`, ou quando a equipe cancela a reunião na ficha.
- Nada do que a Camila já usa mudou de formato. Até ela ser atualizada, a única diferença é que pode receber o 409.

## O que mudar na Camila

1. **Ler a agenda do CRM pelo endpoint novo.** Em `crm_vigia.py` / `gravar_agenda_crm`, trocar a origem das reuniões futuras por `GET /api/ai/agenda`. Casar o closer por `vendedor_id` (mapa id → nome dos `CLOSERS`, como já existe `id_crm` para a Kelly), não por prefixo do nome. Usar `inicio` e `fim` da resposta. A lista `pend` (reuniões passadas sem desfecho, 7 dias) pode continuar vindo do `/analise`.
2. **Falhar fechado.** Se `agenda_crm.json` não puder ser lido ou tiver mais de 10 minutos, `horarios_livres` não oferece horário e o Pablo é avisado. Em `slot_livre`, o `except` devolve `False`.
3. **Reservar no CRM antes do Google.** Ao confirmar o horário com o lead:
   1. PATCH no CRM com `vendedor_id`, `etapa: "agendado"`, `data_reuniao` (ainda sem link). Isso reserva.
   2. Se 200: criar o evento no Google.
   3. PATCH com `link_reuniao`.
   - Se o passo 1 devolver 409 `horario_ocupado`: não criar evento, atualizar a agenda (item 1), dizer ao lead que o horário acabou de ser preenchido e oferecer outros.
   - Se o passo 2 falhar: manter a reserva no CRM e avisar o Pablo para criar o convite à mão.
4. **Remarcação pelo lead** (botão das 8h ou conversa): quando ele escolher o novo horário, o mesmo fluxo do item 3. O PATCH com a nova data já libera a antiga. Se ele pedir para remarcar e não escolher horário, a reunião antiga continua ocupando no CRM até alguém cancelar na ficha ou marcar não compareceu; hoje `tratar_confirmacao` apaga o evento do Google e não avisa o CRM.
5. **Google continua somando como ocupado** (compromissos pessoais do closer). Convite recusado deixa de liberar o horário sozinho, porque o CRM segura. O alerta de `limpeza_recusados.py` continua igual. Quando a Amanda trocar o closer de uma reunião, ela transfere o lead no CRM (a transferência também é recusada se o novo closer estiver ocupado).

## Como testar

- Pela ficha do CRM, marcar reunião para o Matheus num horário futuro em um lead que NÃO está em Agendado (por exemplo, em Reunião Feita). Em até 2 minutos a Camila deixa de oferecer esse horário.
- O mesmo para a Kelly.
- Duas conversas de teste escolhendo o mesmo horário ao mesmo tempo: uma confirma, a outra recebe novos horários, e só existe um evento no Google.
- Derrubar o acesso ao CRM (chave errada em ensaio): a Camila não oferece horário.
