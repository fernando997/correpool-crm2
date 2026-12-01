# Agenda sem choque de horário — desenho

Data: 01/12/2026. Decisão do Giovanni: o CRM bloqueia sempre (equipe e IA), sem "encaixe".

## Problema

Dois leads acabam com reunião no mesmo dia e horário para o mesmo closer. Causas confirmadas no código e no banco:

- A Camila decide "livre" pelo Google (freeBusy) mais uma cópia do CRM que só tem leads em `agendado` do Matheus e do Hércules. Reunião remarcada num lead em outra etapa, e toda reunião da Kelly, ficam invisíveis.
- "Reagendar" na ficha não registra histórico e não mexe no evento do Google.
- Nem a ficha nem `PATCH /api/ai/leads/{id}` conferem conflito.
- Em erro ou cópia velha, a Camila considera o horário livre. Duas conversas simultâneas pegam o mesmo horário.

## Regra única

Um horário está ocupado quando existe **reunião ativa** do closer que se sobrepõe ao intervalo de **40 minutos** a partir do início. Não depende da etapa do lead, de quem marcou nem do Google. O CRM é a única fonte dessa verdade e o banco garante a regra.

## Parte 1 — Banco (`supabase/11_agenda_sem_choque.sql`)

Colunas novas em `leads`:

- `reuniao_ativa boolean not null default false`
- `reuniao_inicio timestamptz`, `reuniao_fim timestamptz` (derivadas de `data_reuniao` + `hora_reuniao`, fuso `America/Sao_Paulo`, fim = início + 40 min)

Trigger `BEFORE INSERT OR UPDATE` em `leads` (vale para qualquer escritor: ficha, kanban, API da IA, importação):

- Recalcula `reuniao_inicio/fim` quando data ou hora mudam. Sem data ou sem hora válida → nulos.
- Data ou hora mudou e há data e hora → `reuniao_ativa = true`.
- Etapa mudou para `reuniao_realizada`, `nao_compareceu`, `declinado` ou `descartado` → `reuniao_ativa = false`.
- Quem grava pode mandar `reuniao_ativa = false` explicitamente (cancelar).

Trava: extensão `btree_gist` e
`EXCLUDE USING gist (vendedor_id WITH =, tstzrange(reuniao_inicio, reuniao_fim) WITH &&) WHERE (reuniao_ativa AND vendedor_id IS NOT NULL AND reuniao_inicio IS NOT NULL)`.
É atômica: a segunda gravação concorrente falha com erro `23P01`.

Carga inicial: `reuniao_ativa = true` para leads em `agendado` com reunião de hoje em diante, e para leads em outra etapa (exceto `nao_compareceu`, `declinado`, `descartado`) com reunião futura. O script primeiro **lista os choques existentes** e só cria a trava se não houver nenhum; os de hoje (02/12 15h Kelly, 03/12 09h e 04/12 09h Matheus) precisam ser resolvidos à mão antes.

Trocar o closer de um lead com reunião ativa também passa pela trava (a transferência falha se o novo closer estiver ocupado).

## Parte 2 — CRM (este repositório)

`src/lib/agenda.ts` (novo): `conflitoDe(db, vendedorId, inicio, ignorarLeadId)` devolve a reunião que ocupa o horário (nome do lead e hora), e `ehErroDeChoque(error)` reconhece o `23P01`.

`POST /api/reunioes` (novo, service role): ações `agendar`, `remarcar`, `cancelar` para a equipe. Confere conflito, grava, e registra em `historico_movimentacoes` ("Reunião remarcada de X para Y por Fulano", de = para quando a etapa não muda). Choque → 409 com "Matheus já tem reunião às 09:00 com Fulano". Agendar e remarcar movem para `agendado` quando o lead está antes de `reuniao_realizada` ou em `nao_compareceu`/`declinado`; a partir de `reuniao_realizada` a etapa fica.

Ficha do lead (`leads/[id]/page.tsx`): `handleSchedule` deixa de gravar otimista e passa a aguardar `/api/reunioes`; mostra o erro de choque no formulário; hora passa a ser obrigatória; botão novo "Cancelar reunião". O bloco "Reunião Agendada" passa a depender de `reuniao_ativa`.

`AppContext`: mapeia as colunas novas; `moveLead` espelha no estado local a desativação que o trigger faz. Modo demo (mock): sem checagem de choque, comportamento atual.

`/api/leads/transfer`: devolve 409 legível quando a trava recusa.

Agenda (`agenda/page.tsx`): lista só reuniões ativas (mais as passadas, como hoje, para consulta) e destaca em vermelho qualquer sobreposição.

API da IA:

- `GET /api/ai/agenda?de=&ate=&vendedor_id=` (escopo `vendedores:listar`): reuniões ativas no período, por closer: `{ vendedor_id, vendedor_nome, inicio, fim, lead_id }`. Padrão: de agora a +14 dias.
- `PATCH /api/ai/leads/{id}`: choque → `409 conflito` com código `horario_ocupado`. Remarcação sem mudança de etapa passa a gerar histórico.
- `docs/API-VITOR.md` e `/api-docs` atualizados.

## Parte 3 — Camila (VPS, `vivo.py`)

- `gravar_agenda_crm`/`_ocupado_crm` passam a ler `GET /api/ai/agenda` e a casar closer por `vendedor_id` (inclui Kelly).
- Falha fechada: sem leitura recente do CRM, ou erro em `slot_livre`, o horário não é oferecido.
- Ordem nova ao confirmar: PATCH no CRM (reserva) → cria evento no Google → PATCH do link. Em 409 `horario_ocupado`, oferece outros horários.
- Google continua somando como "ocupado" (compromissos pessoais do closer); recusa de convite deixa de liberar horário, porque o CRM segura.

A API antiga continua respondendo igual para quem não mudou; a Camila pode ser atualizada depois do CRM sem quebrar (até lá só ganha o 409).

## Fora do escopo agora

Mover ou apagar o evento do Google quando a reunião é remarcada ou cancelada no CRM (fase seguinte). Tabela própria de reuniões.

## Testes

Sem suíte no repositório. Script de verificação em localhost contra o banco, com leads "TESTE CLAUDE": agendar, choque exato, choque parcial (09:00 × 09:30), horários vizinhos livres (09:00 × 10:00), remarcar em lead `reuniao_realizada`, cancelar libera, realizada/não compareceu liberam, duas gravações simultâneas (só uma passa), transferência para closer ocupado, PATCH da IA com 409, `GET /api/ai/agenda` com Kelly. `npx tsc --noEmit`. Ficha e agenda conferidas com Playwright.

## Ordem de entrega

1. Resolver à mão os três choques futuros.
2. Rodar o SQL 11 no Supabase.
3. Publicar o CRM.
4. Atualizar a Camila na VPS.
