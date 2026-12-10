# Paridade — posts, composer, calendário editorial, tarefas, campanhas, briefings e eventos

> Critério de aceite da reescrita do subsistema **posts (modelo, máquina de
> estados, versões, mídia do post), composer, publicação em várias contas,
> melhor horário, conjuntos de hashtags, calendário editorial, quadro de
> tarefas, campanhas, briefings e eventos de calendário**. Fonte de verdade: o
> Laravel na raiz do repositório. Todos os caminhos em "fonte" são relativos à
> raiz do repositório (a partir de `webapp/`, prefixe `../`). Cada item só deve
> ser marcado quando houver código **e** teste no webapp que o demonstrem.
> Textos entre aspas são copiados do código; `{x}` indica valor interpolado.
> Itens marcados "comportamento do framework" vêm do Laravel/Livewire/Carbon (a
> pasta `vendor/` não está versionada). O aplicativo roda com `APP_LOCALE=pt_BR`
> mas o repositório não tem pasta `lang/`: mensagens de validação sem texto
> próprio saem no inglês padrão do framework. Itens que descrevem algo que só
> existe por causa da hospedagem compartilhada estão listados de novo, com o
> destino no webapp, em "Adaptações para a VPS". O que pertence a outras listas
> (aprovação/link mágico, motor de publicação, regras de mídia da plataforma,
> painel e página do cliente) aparece aqui só onde este subsistema o aciona, com
> referência cruzada (AUTH-, CLIENTES-, MIDIA-).
> Os números são estáveis porque outros documentos de paridade os citam
> (APROVACAO-, INSTAGRAM-, TELAS-): itens acrescentados em revisões ficam na
> seção a que pertencem, fora da ordem numérica (os da primeira revisão estão
> em "Itens acrescentados pela revisão", assim como os da revisão por testes e
> telas, POSTS-338 em diante), e itens corrigidos levam "(corrigido)".

## Visão geral

O post é a unidade de trabalho da agência: pertence a um cliente, tem um tipo
(imagem ou vídeo no feed, carrossel de 2 a 10 itens, Reel, Story), legenda,
primeiro comentário, conta do Instagram, campanha opcional e data de
agendamento **gravada sempre em UTC** e digitada/exibida no fuso do cliente. O
status só muda pela **máquina de estados** de 11 estados (`Post::transitionTo`,
transição ilegal lança `InvalidStateTransition`). Toda criação e toda edição que
muda o que o cliente vê gera uma **versão imutável** (`post_versions`, snapshot
JSON); editar um post aprovado ou agendado o **devolve ao cliente**, anula a
aprovação (`approved_version = null`) e revoga os links mágicos da versão
anterior. O **composer** (`/painel/posts/novo` e `/painel/posts/{ulid}/editar`)
tem editor à esquerda e preview fiel do Instagram à direita, contadores de
caracteres (2.200), hashtags (30) e menções (50), aviso do corte do feed em
125 caracteres, texto auxiliar com o horário local e o UTC lado a lado,
sugestão de **melhores horários** quando a conta tem 30+ posts medidos,
conjuntos de hashtags, salvamento automático a cada **20 s** e uma lista de
bloqueios que impede "Enviar para aprovação" (sem mídia, conta, limites,
Story em conta Creator, data no passado, regras de mídia). Compor para **várias
contas** gera posts irmãos independentes (`sibling_group_id`). O **calendário
editorial** (`/painel/calendario`) tem quatro visões — mês, semana, lista e
grade de feed 3×N — que navegam e agrupam no fuso do cliente, filtros por
status, tipo, conta e campanha, visão agregada de todos os clientes acessíveis
e **arrastar e soltar** para reagendar preservando o horário (post publicado ou
publicando não se move, e a tela explica). O **quadro de tarefas**
(`/painel/tarefas`) é um Kanban de 4 colunas com filtro "Só as minhas" e
criação rápida; concluir grava `completed_at`. **Campanhas**, **briefings** e
**eventos de calendário** existem como tabelas, models, enums e policies, mas no
Laravel não têm tela própria: campanhas só aparecem como seletor/filtro;
briefings e eventos não aparecem em lugar nenhum (não há camadas de eventos nem
datas comemorativas no calendário).

## Regras de negócio

### Modelo de dados — posts, post_media, post_versions

- [x] POSTS-001 — Tabela `posts`: `id`, `ulid` (único), `client_id` (FK `clients`, cascade), `social_account_id` (FK, null on delete), `campaign_id` (FK, null on delete), `created_by` (FK `users`, null on delete), `sibling_group_id` (FK para a própria `posts`, null on delete), `type` (string 20), `caption` (text, nulo), `first_comment` (text, nulo), `scheduled_at` e `published_at` (timestamp, nulos, UTC), `status` (string 24, padrão `draft`), `approval_status` (string 24, padrão `pending`), `external_post_id`, `external_permalink`, `external_container_id` (string, nulos), `publish_attempts` (tinyint sem sinal, padrão 0), `next_attempt_at` (nulo), `last_error` (text, nulo), `last_error_is_permanent` (bool, padrão falso), `locked_at` (nulo), `locked_by` (FK `users`, null on delete), `current_version` (int sem sinal, padrão **1**), `approved_version` (int sem sinal, nulo), timestamps, `deleted_at` (soft delete). — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:11-43
  - **No webapp:** tabela conferida coluna a coluna no Postgres (`tests/integration/posts/schema.test.ts`): `timestamptz`, `text` com check nos enums, `smallint`/`integer`.
- [x] POSTS-002 — Colunas de rastreio do container acrescentadas depois: `container_created_at`, `container_next_check_at` (timestamps nulos) e `publish_meta` (json nulo, limpo a cada nova tentativa). — fonte: database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:17-29
  - **No webapp:** `publish_meta` em `jsonb`; conferido em `schema.test.ts`.
- [x] POSTS-003 — Índices de `posts`: `(client_id, scheduled_at)`, `(status, scheduled_at)`, `(social_account_id, published_at)`, `(client_id, approval_status)`, `posts_retry_due_idx (status, next_attempt_at)`, `posts_container_check_idx (status, container_next_check_at)`, `posts_client_published_idx (client_id, status, published_at)`, `posts_status_published_idx (status, published_at)` (o par `status, next_attempt_at`/`status, container_next_check_at` é criado duas vezes no Laravel; no webapp, uma vez, ver ARQUITETURA §3.1). — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:45-48; database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:27-28; database/migrations/2026_09_22_120000_add_phase7_indexes.php:17-25
  - **No webapp:** os pares `(status, next_attempt_at)`/`(status, container_next_check_at)` existem uma vez só (ARQUITETURA §3.1); conferido em `schema.test.ts`.
- [x] POSTS-004 — Tabela `post_media`: `id`, `post_id` (FK cascade), `media_asset_id` (FK cascade), `position` (tinyint sem sinal, padrão 0), `alt_text` (string, nulo), `thumbnail_offset_ms` (int sem sinal, nulo), `cover_path` (string, nulo), timestamps; único `(post_id, position)`. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:51-62; app/Models/PostMedia.php:17-34
- [x] POSTS-005 — Tabela `post_versions`: `id`, `post_id` (FK cascade), `version` (int sem sinal), `snapshot` (json), `change_summary` (string, nulo), `created_by` (FK `users`, null on delete), só `created_at` (sem `updated_at`); único `(post_id, version)`. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:65-75; app/Models/PostVersion.php:21-38
- [x] POSTS-006 — `Post` usa ULID público (`HasUlidKey`: gera `ulid` ao criar se vazio; chave de rota = `ulid`), escopo de tenant (`BelongsToClient`), soft delete e auditoria. — fonte: app/Models/Post.php:40-47; app/Models/Concerns/HasUlidKey.php:14-26
  - **No webapp:** ULID gerado na criação (`ulidColumn`); listas pelo `tenantScope` explícito e post por ULID carregado sem escopo (`findPostByUlid`, excluído → 404, alheio → 403 pela policy); auditoria `Post` em `activity_log`.
- [x] POSTS-007 — `$fillable` de `Post`: `client_id`, `social_account_id`, `campaign_id`, `created_by`, `sibling_group_id`, `type`, `caption`, `first_comment`, `scheduled_at`, `status`, `approval_status`. Ficam **fora** (gravados com `forceFill`/update direto): `ulid`, `current_version`, `approved_version`, `published_at`, `locked_at`, `locked_by`, `external_*`, `container_*`, `publish_meta`, `publish_attempts`, `next_attempt_at`, `last_error*`. — fonte: app/Models/Post.php:63-75
  - **No webapp:** não há atribuição em massa: o schema do composer (`postComposerSchema`) só aceita os campos do formulário e descarta o resto; `ulid`, `current_version`, `approved_version`, `status`, tentativas e lock são gravados só pelos casos de uso (teste "colunas internas nunca vêm do formulário").
- [x] POSTS-008 — Casts de `Post`: `type` → `PostType`, `status` → `PostStatus`, `approval_status` → `ApprovalStatus`; `scheduled_at`, `published_at`, `locked_at`, `next_attempt_at`, `container_created_at`, `container_next_check_at` → datetime; `publish_meta` → array; `publish_attempts`, `current_version`, `approved_version` → inteiro; `last_error_is_permanent` → booleano. — fonte: app/Models/Post.php:77-95
  - **No webapp:** tipos do Drizzle: enums como texto com check, `timestamptz` lido como `Date`, `jsonb`, `smallint`/`integer`, `boolean` (`schema.test.ts`).
- [x] POSTS-009 — Auditoria de `Post` (log `Post`, só campos alterados, sem log vazio) nas colunas `caption`, `first_comment`, `scheduled_at`, `status`, `approval_status`, `social_account_id`, `campaign_id`, `type`, `current_version`, `approved_version` (ver CLIENTES-069). — fonte: app/Models/Post.php:49-61; app/Models/Concerns/Auditable.php:21-28
  - **No webapp:** auditoria `created`/`updated` com antes/depois só do que mudou (`auditModelChange`, testes de criação, edição e reagendamento).
- [ ] POSTS-010 — Relações de `Post`: `socialAccount`, `campaign`, `author` (por `created_by`), `media` (muitos-para-muitos via `post_media` com `position`, `alt_text`, `thumbnail_offset_ms`, `cover_path` e timestamps, ordenado por `post_media.position`), `postMedia` (por `position`), `versions` (por `version` decrescente), `approvals` (mais recente por `requested_at`), `approvalLinks`, `comments` (polimórfica, mais recentes primeiro), `metrics`, `latestMetric` (a de maior `collected_at`), `publishLogs` (por `id` decrescente). — fonte: app/Models/Post.php:99-161
  - **No webapp:** as relações estão no Drizzle (`src/server/db/schema/relations.ts`) e resolvem em todas as tabelas (`tests/integration/db/factories.test.ts`: "as relações do Drizzle resolvem em todas as tabelas (db.query com todos os 'with')"); a ordem de cada lista fica na consulta da tela que a usa (C1, D1). O uso de `metrics`/`latestMetric` → Fase D; o de `publishLogs` → Fase C.
- [x] POSTS-011 — `PostMedia` (tabela `post_media`): fillable `post_id`, `media_asset_id`, `position`, `alt_text`, `thumbnail_offset_ms`, `cover_path`; casts `position` e `thumbnail_offset_ms` inteiros; relações `post` e `mediaAsset`. — fonte: app/Models/PostMedia.php:17-44
  - **No webapp:** `post_media` gravado só pelo `syncPostMedia` (posição, texto alternativo, `thumbnail_offset_ms`; `cover_path` mantido), lido com a mídia por join.
- [x] POSTS-012 — `PostVersion`: fillable `post_id`, `version`, `snapshot`, `change_summary`, `created_by`; casts `snapshot` array, `version` inteiro, `created_at` datetime; relações `post` e `author`. Histórico imutável: nunca é atualizado nem apagado pelo código. — fonte: app/Models/PostVersion.php:12-48
  - **No webapp:** só `insert` em `post_versions` (`recordPostVersion`); a versão anterior continua igual depois de uma edição (teste) e a PostVersionPolicy nega criar, editar e excluir.

### Máquina de estados e enums do post

- [x] POSTS-013 — `PostStatus` tem 11 casos com rótulos: `draft` "Rascunho", `in_review` "Em revisão interna", `awaiting_client` "Aguardando cliente", `changes_requested` "Ajustes solicitados", `rejected` "Reprovado", `approved` "Aprovado", `scheduled` "Agendado", `publishing` "Publicando", `published` "Publicado", `failed` "Falhou", `canceled` "Cancelado". — fonte: app/Support/Enums/PostStatus.php:20-49
- [x] POSTS-014 — Transições permitidas (exatamente): `draft` → in_review, awaiting_client, approved, canceled; `in_review` → awaiting_client, changes_requested, approved, rejected, draft, canceled; `awaiting_client` → approved, rejected, changes_requested, draft, canceled; `changes_requested` → draft, in_review, awaiting_client, canceled; `rejected` → draft, canceled; `approved` → scheduled, publishing, awaiting_client, draft, canceled; `scheduled` → publishing, awaiting_client, approved, draft, canceled; `publishing` → published, failed; `failed` → publishing, scheduled, approved, draft, canceled; `canceled` → draft; `published` → nenhuma. — fonte: app/Support/Enums/PostStatus.php:56-74
- [x] POSTS-015 — `canTransitionTo(alvo)` = alvo está na lista; `assertCanTransitionTo` lança `InvalidStateTransition` quando não está; nenhum estado transiciona para si mesmo. — fonte: app/Support/Enums/PostStatus.php:76-87; tests/Unit/Domain/PostStatusTransitionTest.php:94-103
- [x] POSTS-016 — `InvalidStateTransition` é exceção de domínio com `from`, `to` e mensagem "Transição de status ilegal: {de} → {para}." usando os valores (ex.: "draft → published"). — fonte: app/Support/Exceptions/InvalidStateTransition.php:15-31
  - **No webapp:** divergência intencional: a mensagem é a da Fase A, com os rótulos ("Não é possível mudar o post de "Rascunho" para "Publicado". Atualize a página para ver o status atual e tente de novo."), porque chega à tela; `from`, `to` e o `details` do erro guardam os valores (ARQUITETURA §18).
- [x] POSTS-017 — `Post::transitionTo(alvo)` é o único caminho para mudar `status`: valida pela máquina, atribui e devolve o próprio post (não salva); `Post::canTransitionTo` delega ao enum. — fonte: app/Models/Post.php:170-182
  - **No webapp:** `transitionPost(db, post, para, colunas)` confere a máquina e já grava, com UPDATE condicional ao status lido (status mudado no meio → `InvalidStateTransition` pedindo para atualizar a página); `PostStatus.canTransitionTo` delega à tabela (ARQUITETURA §18).
- [x] POSTS-018 — `isTerminal()` = sem transições (só `published`). — fonte: app/Support/Enums/PostStatus.php:89-93
- [x] POSTS-019 — `isEditable()` = draft, in_review, changes_requested, rejected, awaiting_client, approved, scheduled, failed (não editáveis: publishing, published, canceled). — fonte: app/Support/Enums/PostStatus.php:95-108
- [x] POSTS-020 — `isMovableInCalendar()` = tudo exceto publishing e published. — fonte: app/Support/Enums/PostStatus.php:110-114
- [x] POSTS-021 — `isPublishable()` = approved ou scheduled; `isBlocking()` (alimenta "o que está travado") = in_review, awaiting_client, changes_requested, rejected, failed. — fonte: app/Support/Enums/PostStatus.php:116-132
- [x] POSTS-022 — Cores dos selos de status (família Tailwind, com variante escura): draft slate, in_review violet, awaiting_client amber, changes_requested sky, rejected rose, approved emerald, scheduled indigo, publishing blue, published teal, failed red (mais forte, `bg-red-100 text-red-800`), canceled slate esmaecido. — fonte: app/Support/Enums/PostStatus.php:134-149
- [x] POSTS-023 — `ApprovalStatus`: `not_required` "Sem aprovação", `pending` "Aguardando decisão", `approved` "Aprovado", `rejected` "Reprovado", `changes_requested` "Ajustes solicitados"; `isDecision()` = approved, rejected, changes_requested; selos slate, amber, emerald, rose, sky. — fonte: app/Support/Enums/ApprovalStatus.php:7-42
- [x] POSTS-024 — `PostType`: `feed_image` "Imagem no feed", `feed_video` "Vídeo no feed", `carousel` "Carrossel", `reel` "Reel", `story` "Story". — fonte: app/Support/Enums/PostType.php:7-24
- [x] POSTS-025 — `PostType::maxMediaItems()` = `carousel_max_items` (**10**) para carrossel, 1 para os demais; `minMediaItems()` = `carousel_min_items` (**2**) para carrossel, 1 para os demais (ver MIDIA-056). — fonte: app/Support/Enums/PostType.php:26-35; config/agency.php:82-83
- [x] POSTS-026 — `PostType::requiresBusinessAccount()` = só Story; `acceptsCaption()` = todos menos Story. — fonte: app/Support/Enums/PostType.php:37-46
- [x] POSTS-027 — Limites em `config/agency.php` usados por este subsistema: `caption_max_chars` 2200, `caption_truncate_at` 125, `hashtags_max` 30, `mentions_max` 50, `carousel_min_items` 2, `carousel_max_items` 10 (`publish_per_24h` 50 é do motor de publicação). — fonte: config/agency.php:77-85
- [ ] POSTS-323 — Transições que o código de fato executa: `draft → in_review` (composer com revisão interna); → `awaiting_client` (pedido de aprovação, quando o post ainda não está nesse estado; e edição relevante de `approved`/`scheduled`); → `approved`/`rejected`/`changes_requested` (decisão do cliente); → `scheduled` (publicação automática ao aprovar; adiamento por cota esgotada); → `publishing` (motor, se ainda não está); `publishing → published`; → `failed` (tratador de falhas; e `publishing → failed` no adiamento por cota de post retomado). **Nenhum código leva a `canceled` nem de volta a `draft`**, e as abilities `delete`, `restore`, `forceDelete`, `publish`, `reviewInternally` e `schedule` (fora de `reschedule`) da PostPolicy não são chamadas por nenhuma tela ou ação. Um post `canceled` vindo da importação seria não editável (POSTS-019), mas arrastável no calendário (POSTS-020, POSTS-324), e sua única saída (`→ draft`) não tem caminho. — fonte: app/Livewire/Posts/PostComposer.php:356; app/Actions/Approvals/RequestApproval.php:38-41; app/Actions/Posts/UpdatePost.php:50-51; app/Actions/Approvals/DecideApproval.php:86-90; app/Actions/Approvals/SchedulePostAfterApproval.php:29; app/Jobs/Publishing/CreateContainerJob.php:176-178, 321-328; app/Jobs/Publishing/PublishContainerJob.php:77; app/Services/Publishing/PublishFailureHandler.php:66; app/Policies/PostPolicy.php:38-68
  - **No webapp:** as transições da Fase B passam pela máquina de estados (`transitionPost`), com duas divergências registradas: "Falhou" com aprovação exigida volta para rascunho quando o conteúdo muda, e o reagendamento leva "Falhou" a "Agendado" (ou a rascunho, sem a aprovação) (ARQUITETURA §18, POSTS-309 e POSTS-340); reprovado passa por rascunho no "Enviar para aprovação" (`rejected → draft → …`, ARQUITETURA §21, APROVACAO-209). Continua sem caminho para "Cancelado". `→ publishing`, `published`, `failed` e o adiamento por cota vêm do motor de publicação → Fase C.

### Post: invariantes, consultas e utilitários

- [x] POSTS-028 — Constantes: `MAX_PUBLISH_ATTEMPTS = 5` (a tentativa de número 6 é a última), `LOCK_TTL_MINUTES = 15`, `CONTAINER_TTL_HOURS = 24`. — fonte: app/Models/Post.php:28-38
  - **No webapp:** `src/shared/rules/post-lifecycle.ts`.
- [x] POSTS-029 — `isApprovedVersionCurrent()` = `approved_version` não nulo **e** igual a `current_version` (a aprovação vale para uma versão específica). — fonte: app/Models/Post.php:270-278
- [x] POSTS-030 — Lock de publicação: `isLocked()` = `locked_at` mais recente que agora − 15 min; `acquirePublishLock(userId)` faz UPDATE condicional sem escopo de tenant (`whereKey` + `unlocked`) gravando `locked_at = agora` e `locked_by`, e só retorna verdadeiro se exatamente 1 linha mudou; `touchPublishLock()` renova `locked_at`; `releasePublishLock()` zera `locked_at`/`locked_by`. — fonte: app/Models/Post.php:280-320
  - **No webapp:** `acquirePublishLock`/`touchPublishLock`/`releasePublishLock` (`src/server/modules/posts/scopes.ts`) e `isLocked`; dois pedidos ao mesmo tempo: só um ganha (teste).
- [x] POSTS-031 — `hasPublishAttemptsLeft()` = `publish_attempts` ≤ 5; `hasUsableContainer()` = `external_container_id` e `container_created_at` não nulos e container com menos de 24 h. — fonte: app/Models/Post.php:322-334
- [x] POSTS-032 — Chave de idempotência: `idempotencyKey()` = `post:{id}:v{current_version}`. — fonte: app/Models/Post.php:336-340
- [x] POSTS-033 — Escopos de consulta: `due` (approved/scheduled com `scheduled_at` ≤ agora); `retryDue` (failed, não permanente, `publish_attempts` ≤ 5, `next_attempt_at` ≤ agora e `scheduled_at` nulo ou ≤ agora); `stuckPublishing` (publishing sem `external_container_id` e sem `external_post_id`); `eligibleForPublishing` = due OU retryDue OU stuckPublishing; `unlocked` (sem lock ou lock com 15+ min); `awaitingContainer` (publishing com container e sem `external_post_id`); `awaitingApproval` (awaiting_client); `between(de, até)` (`scheduled_at` entre). Consumidos pelo motor de publicação (lista de publicação). — fonte: app/Models/Post.php:186-266
  - **No webapp:** `postScopes` (condições SQL para somar ao `tenantScope`, testadas contra o banco); os agendadores que as consomem são da Fase C.
- [x] POSTS-034 — `scheduledAtFor(fuso)` devolve `scheduled_at` convertido para o fuso dado, senão o do cliente, senão `AGENCY_DEFAULT_TIMEZONE` (padrão `America/Sao_Paulo`). — fonte: app/Models/Post.php:342-347; config/agency.php:32
  - **No webapp:** `displayTimezone` (fuso do cliente, senão `AGENCY_DEFAULT_TIMEZONE`) com `formatDateTimeIn`/`toLocalInputIn`.
- [x] POSTS-035 — Contadores da legenda (mesmas regras no model e no composer): `captionLength` = `mb_strlen` (pontos de código Unicode, não unidades UTF-16); `hashtagCount` = ocorrências de `(?<!\w)#[\p{L}\p{N}_]+` com flag Unicode; `mentionCount` = ocorrências de `(?<!\w)@[A-Za-z0-9._]+` (sem flag Unicode: só ASCII). — fonte: app/Models/Post.php:349-362; app/Livewire/Posts/PostComposer.php:135-151
  - **No webapp:** regex de hashtag com flag `u` e de menção só ASCII, contagem por ponto de código (`src/shared/rules/posts.ts`).

### Criar post (CreatePost) e entrada tipada (PostData)

- [x] POSTS-036 — `PostData` (entrada de CreatePost/UpdatePost): `clientId`, `type` (PostType), `caption`, `firstComment`, `socialAccountId`, `campaignId`, `scheduledAt` (Carbon em UTC), `media` (lista de `{media_asset_id, alt_text?, thumbnail_offset_ms?}`), `createdBy`. — fonte: app/Support/DataObjects/PostData.php:16-30
  - **No webapp:** `PostInput` (`src/server/modules/posts/persistence.ts`), com ids inteiros resolvidos no servidor a partir dos ULIDs do formulário.
- [x] POSTS-037 (corrigido) — `PostData::fromForm(input, cliente, createdBy)`: `scheduled_at` preenchido é convertido com `Display::toUtc` no fuso do cliente (o comentário o chama de "único caminho permitido para nascer um scheduled_at"); `type` aceita o enum ou a string, com `PostType::from` (valor inválido lança `ValueError`). Na prática só o teste `test_horario_digitado_no_fuso_do_cliente_vai_para_o_banco_em_utc` o usa: o composer monta o `PostData` direto, também com `Display::toUtc`, e com recuo para `feed_image` em tipo inválido (POSTS-060, POSTS-071). — fonte: app/Support/DataObjects/PostData.php:32-55; app/Livewire/Posts/PostComposer.php:386-396; tests/Feature/Posts/PostLifecycleTest.php:61-73
  - **No webapp:** o composer converte com `localInputToUtc` no fuso do cliente (só o formato do `datetime-local`); tipo inválido é recusado com mensagem no campo, sem recuo para `feed_image` (POSTS-060).
- [x] POSTS-038 — `PostData::toAttributes()` devolve `client_id`, `type`, `caption`, `first_comment`, `social_account_id`, `campaign_id`, `scheduled_at`, `created_by` **descartando os nulos** (consequência: a edição não consegue limpar campos; ver o primeiro item de "Casos de borda"). — fonte: app/Support/DataObjects/PostData.php:57-70
  - **No webapp:** divergência intencional: nulo limpa o campo na edição (ARQUITETURA §18, POSTS-215).
- [x] POSTS-039 — CreatePost roda numa transação: carrega o cliente sem escopo (`findOrFail`), cria o post com status `draft` e `approval_status` = `not_required` quando `client_settings.approval_required === false`, senão `pending` (ver CLIENTES-016); `settings` é lido sob o escopo de tenant (cliente inacessível ⇒ sem settings ⇒ `pending`). — fonte: app/Actions/Posts/CreatePost.php:21-34; tests/Feature/Posts/PostLifecycleTest.php:175-190
  - **No webapp:** numa transação; a autorização vem antes (cliente alcançado + `posts.create`), então a configuração é lida direto: sem linha → `pending`.
- [x] POSTS-040 — `current_version` nasce **1** pelo padrão da coluna (fora do fillable); o post é recarregado para trazer o valor. — fonte: app/Actions/Posts/CreatePost.php:36-39
- [x] POSTS-041 — Com mídia informada, CreatePost chama SyncPostMedia; em seguida grava a versão 1 com resumo "Rascunho criado" e autor `createdBy`; devolve o post com `postMedia.mediaAsset`, `client` e `socialAccount`. — fonte: app/Actions/Posts/CreatePost.php:41-47

### Mídia do post (SyncPostMedia)

- [x] POSTS-042 — SyncPostMedia substitui toda a mídia do post: apaga todos os `post_media` do post e recria na ordem recebida com `position` = 0, 1, 2…, `alt_text` e `thumbnail_offset_ms` do item (ou nulo); `cover_path` não é gravado. Roda em transação e recarrega `postMedia.mediaAsset`. — fonte: app/Actions/Posts/SyncPostMedia.php:23-54
  - **No webapp:** mídia que fica mantém texto alternativo, `thumbnail_offset_ms` e `cover_path`, e a mesma lista não recria as linhas (POSTS-243, POSTS-342).
- [x] POSTS-043 — Ordem das checagens: (1) quantidade acima de `type.maxMediaItems()` → `InvalidArgumentException`; (2) mídia de outro cliente (consulta **sem** escopo de tenant: `client_id` diferente do post) → `InvalidArgumentException`; (3) mesma mídia repetida → `InvalidArgumentException`. Lista vazia pula (2) e (3). — fonte: app/Actions/Posts/SyncPostMedia.php:25-36, 62-83
  - **No webapp:** ordem: quantidade ("Reel aceita no máximo 1 mídia."), outro cliente (inclusive excluída), inexistente, excluída, repetida — sempre erro no campo `media`.
- [x] POSTS-044 — Limpar antes de recriar existe por causa do índice único `(post_id, position)`: reordenar nunca colide. — fonte: app/Actions/Posts/SyncPostMedia.php:39-40; database/migrations/2026_09_14_190400_create_posts_table.php:61
- [x] POSTS-325 — A checagem de "mídia de outro cliente" conta só mídias **não excluídas**: a consulta tira o escopo de tenant, mas o de soft delete continua. O id de uma mídia excluída de outro cliente (chamada forjada) passa e entra no post; um id que não existe passa pelas checagens e falha na chave estrangeira de `post_media.media_asset_id` (erro de banco, 500). No webapp, a checagem de cliente deve incluir as linhas excluídas e recusar mídia excluída ou inexistente com mensagem pt-BR. — fonte: app/Actions/Posts/SyncPostMedia.php:62-83; app/Models/MediaAsset.php:20-26; app/Models/Concerns/BelongsToClient.php:49-52; database/migrations/2026_09_14_190400_create_posts_table.php:51-62
  - **No webapp:** feito como pedido: a checagem vê excluídas e inexistentes e recusa com mensagem pt-BR (teste).

### Versões (RecordPostVersion) e edição (UpdatePost)

- [x] POSTS-045 — RecordPostVersion cria `post_versions` com `version` = `current_version` do post, `change_summary` = resumo recebido, `created_by` = autor recebido ou o usuário logado. — fonte: app/Actions/Posts/RecordPostVersion.php:18-29
  - **No webapp:** autor = quem salvou (criação: `created_by`; edição: o usuário do contexto).
- [x] POSTS-046 — Snapshot da versão: `type`, `caption`, `first_comment`, `scheduled_at` (ISO 8601), `social_account_id`, `campaign_id`, `status`, `media` = lista na ordem de `postMedia` com `media_asset_id`, `position`, `alt_text`, `thumbnail_offset_ms`, `filename` e `checksum` da mídia. — fonte: app/Actions/Posts/RecordPostVersion.php:31-51
  - **No webapp:** `versionSnapshot` (snake_case como no Laravel, data em ISO 8601).
- [x] POSTS-047 — UpdatePost (transação): guarda o "conteúdo relevante" antes, aplica `toAttributes()` com `fill`, sincroniza a mídia **só se a lista recebida não for vazia**, salva e recarrega. — fonte: app/Actions/Posts/UpdatePost.php:27-39
  - **No webapp:** divergência: a lista vazia também sincroniza (tira as mídias), POSTS-215.
- [x] POSTS-048 — "Conteúdo relevante" (o que o cliente vê) = JSON de `caption`, `first_comment`, `type`, `scheduled_at` (ISO 8601), `social_account_id` e a mídia ordenada por posição como `[media_asset_id, position, alt_text]`. `campaign_id` **não** entra. — fonte: app/Actions/Posts/UpdatePost.php:66-83
  - **No webapp:** a data entra no minuto (POSTS-339).
- [x] POSTS-049 — Sem mudança de conteúdo relevante: UpdatePost devolve o post salvo sem incrementar versão nem gravar `post_versions` e sem mudar status. — fonte: app/Actions/Posts/UpdatePost.php:41-45; tests/Feature/Posts/PostLifecycleTest.php:134-149
- [x] POSTS-050 — Com mudança: incrementa `current_version` e grava versão com resumo recebido ou "Conteúdo alterado" e autor `createdBy` (o composer não passa resumo). — fonte: app/Actions/Posts/UpdatePost.php:47-60
- [x] POSTS-051 — Se o post estava `approved` ou `scheduled` e o conteúdo mudou: transiciona para `awaiting_client`, `approval_status` = `pending`, `approved_version` = nulo, salva e revoga (`revoked_at = agora`) os links mágicos não revogados do post com `bound_version` nulo **ou** menor que a nova `current_version`. A versão é gravada depois disso (snapshot com status `awaiting_client`). — fonte: app/Actions/Posts/UpdatePost.php:50-58, 85-107
- [x] POSTS-052 — Em qualquer outro status (draft, in_review, awaiting_client, changes_requested, rejected, failed), a mudança só incrementa a versão: status e `approval_status` ficam como estão; links emitidos para a versão anterior deixam de valer por `isVersionStale()` (`bound_version` ≠ `current_version`), sem `revoked_at` (ver lista de aprovação). — fonte: app/Actions/Posts/UpdatePost.php:85-91; app/Models/ApprovalLink.php:98-104
  - **No webapp:** só a versão muda, sem revogar link (teste); o link da versão anterior para de decidir por `bound_version ≠ current_version` ("O post foi alterado depois que este link foi enviado.", passo D1, testado). Exceção registrada: "Falhou" com aprovação volta para rascunho (POSTS-309).

### Reagendar (ReschedulePost)

- [x] POSTS-053 — ReschedulePost recusa post `publishing` ou `published` com `DomainException` "Um post {rótulo do status em minúsculas} não pode ser reagendado." (ex.: "Um post publicado não pode ser reagendado."). — fonte: app/Actions/Posts/ReschedulePost.php:20-27
- [x] POSTS-054 — Grava o novo `scheduled_at` (UTC, aceita nulo); se o valor não mudou, para aí (sem versão). — fonte: app/Actions/Posts/ReschedulePost.php:29-36
- [x] POSTS-055 — Se mudou: incrementa `current_version` e grava versão com resumo "Reagendado de {data antiga} para {data nova}" (cada data como `dd/mm/aaaa HH:MM` no fuso do cliente, ou "sem data"), autor = usuário logado. Não muda status, `approval_status` nem `approved_version`, e não revoga links. — fonte: app/Actions/Posts/ReschedulePost.php:38-47
  - **No webapp:** divergências (ARQUITETURA §18): aprovação que valia para a versão anterior acompanha a nova (POSTS-229); "Falhou" reagendado volta para a fila (POSTS-340).
- [x] POSTS-056 — ReschedulePost não valida data no passado. — fonte: app/Actions/Posts/ReschedulePost.php:20-48
- [x] POSTS-324 — ReschedulePost não usa transação (grava a data, incrementa `current_version` e grava `post_versions` em passos separados), não autoriza (quem chama autoriza `reschedule`) e não checa editabilidade: o único estado recusado é `publishing`/`published`, então um post `canceled` (não editável) seria reagendado e versionado. — fonte: app/Actions/Posts/ReschedulePost.php:20-48; app/Support/Enums/PostStatus.php:95-114
  - **No webapp:** divergência: roda numa transação, com o post travado, e autoriza `reschedule` no caso de uso; post cancelado continua reagendável, como no Laravel.

### Composer: estado, campos e derivados

- [x] POSTS-057 — Estado do composer: `type` (padrão `feed_image`), `caption`, `firstComment`, `socialAccountId`, `campaignId`, `scheduledAt` (texto `AAAA-MM-DDTHH:MM` no fuso do cliente), `mediaIds` (ordem do carrossel), `altTexts` (por id de mídia), `extraAccountIds`, `showMediaPicker`, `savedAt`. — fonte: app/Livewire/Posts/PostComposer.php:36-65
  - **No webapp:** estado no componente cliente (`PostComposer`) com ULIDs; texto alternativo não tem campo (o gravado é mantido no servidor); a biblioteca abre por "Escolher da biblioteca".
- [x] POSTS-058 — Edição carrega os campos do post: `scheduledAt` convertido para o fuso do cliente no formato `Y-m-d\TH:i`; `mediaIds` em ordem de `position`; `altTexts` = `alt_text` não vazios por `media_asset_id`. Um post vazio injetado pelo framework não conta como edição. — fonte: app/Livewire/Posts/PostComposer.php:67-88
- [x] POSTS-059 — Post novo: `socialAccountId` começa com o id da primeira conta **conectada** do cliente (`connection_status = connected`, sem ordenação explícita), ou nulo. — fonte: app/Livewire/Posts/PostComposer.php:90; app/Models/SocialAccount.php:102-105
  - **No webapp:** a primeira conta conectada na ordem da lista (por usuário, sem diferenciar maiúsculas nem acentos).
- [x] POSTS-060 — `postType` = `PostType::tryFrom(type)` com recuo para `feed_image` quando o valor é inválido. — fonte: app/Livewire/Posts/PostComposer.php:95-99
  - **No webapp:** divergência: tipo fora da lista é recusado com "Escolha um tipo de post da lista." (o `<select>` nunca manda outro valor).
- [x] POSTS-061 — Listas do composer: contas = todas as contas sociais do cliente (conectadas ou não) por `username`; campanhas do cliente por `starts_at` decrescente; conjuntos de hashtags do cliente por `name`. — fonte: app/Livewire/Posts/PostComposer.php:101-117
  - **No webapp:** contas sem usuário por último e id como desempate (POSTS-348).
- [x] POSTS-062 — Mídia selecionada = assets de `mediaIds` (consulta sob escopo de tenant), na ordem de `mediaIds`, descartando ids não encontrados. — fonte: app/Livewire/Posts/PostComposer.php:119-133
  - **No webapp:** a mídia escolhida fica no estado do composer na ordem; ao carregar a edição, as excluídas saem com aviso (POSTS-245).
- [x] POSTS-063 — `captionPreviewTruncated` = comprimento da legenda > 125 (`caption_truncate_at`). — fonte: app/Livewire/Posts/PostComposer.php:153-158
- [x] POSTS-064 — Texto auxiliar do agendamento (`scheduleHint`): vazio sem data; senão `Display::localWithUtc(toUtc(scheduledAt))` = "{dd/mm/aaaa HH:MM} ({rótulo do fuso}) — {dd/mm/aaaa HH:MM} UTC"; rótulo do fuso = "horário de Brasília" para `America/Sao_Paulo`, senão o nome do fuso com `_` trocado por espaço; data inválida → sem texto. — fonte: app/Livewire/Posts/PostComposer.php:178-190; app/Support/Display.php:65-96
- [x] POSTS-065 — Lista de bloqueios (`blockingIssues`), nesta ordem: sem mídia; mais mídia que o máximo do tipo; menos que o mínimo (só se houver alguma); sem conta (texto muda se o cliente não tem nenhuma conta); legenda > 2200; hashtags > 30; menções > 50; Story com conta que não é Business; data no passado ou inválida; e, por mídia selecionada, os erros de `PlatformMediaValidator::forAsset` (ver MIDIA-055). Os avisos do validador vão para `warnings`. Textos em "Validações e mensagens". — fonte: app/Livewire/Posts/PostComposer.php:192-268
  - **No webapp:** mesma ordem e textos, mais a combinação mídia × tipo (MIDIA-348) antes dos erros da plataforma; calculada no navegador e no servidor (`composerBlockingIssues`).
- [x] POSTS-066 (corrigido) — Conta para a regra de Story: busca a conta escolhida sob escopo; sem conta escolhida (ou com um id que não encontra conta) a regra não roda. Só `account_type = business` pode Story: `SocialAccount::canPublishStories()` devolve falso também quando `account_type` é **nulo**, e o bloqueio diz "… Esta conta é Creator." mesmo para conta de tipo desconhecido. — fonte: app/Livewire/Posts/PostComposer.php:230-236; app/Models/SocialAccount.php:144-147; app/Support/Enums/AccountType.php:20-23
  - **No webapp:** `account_type` não é nulo no webapp (padrão `business`).
- [x] POSTS-067 — Data de agendamento: convertida com `Display::toUtc(scheduledAt, cliente)` e comparada com agora (passado bloqueia); exceção de conversão vira bloqueio de data inválida. — fonte: app/Livewire/Posts/PostComposer.php:238-246
  - **No webapp:** data que não converte → "A data de agendamento não é válida."; comparação com "agora" injetável nos testes.
- [x] POSTS-326 — Quando cada campo chega ao servidor: "Tipo", "Conta" e "Agendar para" na hora (`wire:model.live`, recalculando bloqueios, preview, melhores horários e texto auxiliar); "Legenda" 400 ms depois de parar de digitar; "Primeiro comentário" ao sair do campo; "Campanha" e as caixas de "Publicar também em" só na próxima requisição (`wire:model` adiado: o próximo tick do autosave ou o próximo clique). — fonte: resources/views/livewire/posts/post-composer.blade.php:28, 37, 56, 109, 142, 151, 167
  - **No webapp:** divergência: os campos ficam no navegador e vão juntos no salvamento (automático, a cada 20 s quando algo mudou, ou "Salvar rascunho"); bloqueios, preview, contadores, melhores horários e o texto "local e UTC" são recalculados no navegador a cada mudança.

### Composer: ações (mídia, hashtags, salvar, autosave, enviar)

- [x] POSTS-068 — `toggleMedia(id)`: se já está na lista, remove e reindexa; senão, se a lista já tem o máximo do tipo, recusa com erro no campo `media`; senão acrescenta ao fim e limpa o erro de `media`. — fonte: app/Livewire/Posts/PostComposer.php:272-295
- [x] POSTS-069 — `moveMedia(de, para)`: move o item de uma posição para outra (ignora índices inexistentes); as setas da tela movem uma posição para a esquerda/direita. — fonte: app/Livewire/Posts/PostComposer.php:297-305; resources/views/livewire/posts/post-composer.blade.php:84-89
  - **No webapp:** botões ← e → (alternativa de teclado), sempre visíveis.
- [x] POSTS-070 — `applyHashtagSet(id)`: conjunto inexistente é ignorado; senão a legenda vira `trim(legenda + "\n\n" + hashtags separadas por espaço)`. — fonte: app/Livewire/Posts/PostComposer.php:307-316; app/Models/HashtagSet.php:43-46
  - **No webapp:** divergência: só entram as hashtags que a legenda ainda não tem, e o começo da legenda não é aparado (POSTS-311).
- [x] POSTS-071 — Persistência comum (`persist`): valida `type` obrigatório, `caption` texto até **5000**, `firstComment` texto até **2200**, `scheduledAt` data; monta `PostData` com strings vazias como nulo, `scheduledAt` convertido para UTC, mídia = `mediaIds` com `alt_text` de `altTexts` e `createdBy` = usuário logado. — fonte: app/Livewire/Posts/PostComposer.php:374-396, 410-419
  - **No webapp:** mensagens pt-BR no campo (`postComposerSchema`).
- [x] POSTS-072 — Post novo: autoriza `create` de Post, chama CreatePost e replica para as contas extras; post existente: autoriza `update` do post e chama UpdatePost. — fonte: app/Livewire/Posts/PostComposer.php:398-408
  - **No webapp:** post novo também exige alcançar o cliente (`view`).
- [x] POSTS-073 — "Salvar rascunho" (`save`): persiste, dispara o evento `post-salvo`, grava o status "Rascunho salvo." e redireciona para a página de edição do post (`/painel/posts/{ulid}/editar`). — fonte: app/Livewire/Posts/PostComposer.php:333-341
  - **No webapp:** post novo vai para a edição com `?aviso=rascunho-salvo` (o aviso aparece no topo e sai do endereço depois de mostrado); post em edição fica na tela com "Rascunho salvo." junto dos botões, à vista de quem clicou; o botão continua focado durante o envio (indisponível por `aria-disabled`, não pelo atributo `disabled`) e, se o foco se perdeu, volta a ele (quem voltou a escrever na legenda durante o envio continua nela, sem a tela rolar). O "Salvar rascunho" não fica indisponível durante o salvamento automático: o clique espera a resposta dele e sai em seguida, sem o falso 409. O Enter num campo de linha única não salva: o "Salvar rascunho" sai só do botão, como no Laravel (ARQUITETURA §18).
- [x] POSTS-074 — Salvamento automático a cada **20 s** (`wire:poll.20s="autosave"`): não faz nada se o post existe e não é editável; senão persiste e grava `savedAt` = hora atual no fuso do cliente (`H:i:s`); qualquer erro é engolido ("Autosave nunca interrompe quem está escrevendo"). — fonte: app/Livewire/Posts/PostComposer.php:318-331; resources/views/livewire/posts/post-composer.blade.php:7
  - **No webapp:** temporizador de 20 s no navegador, só quando algo mudou; composer vazio não cria post; erro aparece ao lado do indicador; 403/404/409 param o salvamento automático com alerta (ARQUITETURA §18).
- [x] POSTS-075 — "Enviar para aprovação" (`sendForApproval`): com bloqueios, lança erro de validação no campo `caption`; senão persiste e segue o fluxo de aprovação. — fonte: app/Livewire/Posts/PostComposer.php:343-351
  - **No webapp:** salvar e enviar numa transação só (`saveAndSubmitForApproval`): com bloqueios conferidos no servidor, nada é gravado e a lista volta junto dos botões; o envio que chega enquanto um salvamento está em andamento espera a resposta dele (sem o falso 409, e2e).
- [x] POSTS-076 — Com `internal_review_required` no cliente: transiciona o post para `in_review`, salva, grava o status "Enviado para revisão interna." e redireciona para `/painel/posts/{ulid}`; nenhum e-mail sai (ver CLIENTES-017). — fonte: app/Livewire/Posts/PostComposer.php:353-363
  - **No webapp:** o aviso vem pela URL (`?aviso=enviado-revisao-interna`) e sai dela depois de mostrado.
- [x] POSTS-077 — Sem revisão interna: chama SendApprovalRequest (abre o pedido da versão atual, transiciona para `awaiting_client` se ainda não está, `approval_status = pending`, emite um link por aprovador e notifica) e redireciona para `/painel/posts/{ulid}` com o status conforme houve aprovador com e-mail ou não (textos em "Validações e mensagens"). — fonte: app/Livewire/Posts/PostComposer.php:365-371; app/Actions/Approvals/SendApprovalRequest.php:31-54; app/Actions/Approvals/RequestApproval.php:21-54
  - **No webapp:** o aviso traz o número de e-mails pela URL (`?aviso=enviado-cliente&emails=N`, só o número; o texto sai do servidor) ou, sem aprovador, `?aviso=pedido-sem-aprovador`.

### Publicar em várias contas (posts irmãos)

- [x] POSTS-078 — Só na criação: para cada id em `extraAccountIds` (não vazio e diferente da conta principal), CreatePost cria um post independente com os mesmos tipo, legenda, primeiro comentário, campanha, agendamento, mídia e autor, trocando só `social_account_id`. — fonte: app/Livewire/Posts/PostComposer.php:421-445
  - **No webapp:** no "Salvar rascunho" do post novo, na mesma transação (POSTS-248, POSTS-341).
- [x] POSTS-079 — Cada irmão recebe `sibling_group_id` = id do post principal (gravado com `forceFill`); o principal fica com `sibling_group_id` nulo. Cada irmão nasce `draft` com sua versão 1 "Rascunho criado" e segue seu próprio ciclo de aprovação e falha. — fonte: app/Livewire/Posts/PostComposer.php:432-444; database/migrations/2026_09_14_190400_create_posts_table.php:18-20
- [x] POSTS-080 — Depois de replicar, `extraAccountIds` é zerado. — fonte: app/Livewire/Posts/PostComposer.php:447
  - **No webapp:** depois de salvar, a tela vai para a edição, onde "Publicar também em" não aparece; salvar de novo com contas extras é recusado ("já foram criados").

### Melhor horário

- [x] POSTS-081 — `suggestedHours`: vazio sem conta escolhida ou conta inexistente; senão `MetricsSummary::bestPostingHours(conta)`. — fonte: app/Livewire/Posts/PostComposer.php:160-176
  - **No webapp:** calculado no servidor para todas as contas do cliente.
- [x] POSTS-082 — `bestPostingHours(conta, limite = 3)`: considera os posts **publicados** da conta com `published_at` e com `engagement_rate` não nulo na métrica mais recente (consulta sem escopo de tenant); com menos de **30** posts assim (`MIN_POSTS_FOR_BEST_HOURS`) devolve vazio — "sem base para sugerir, e a tela não inventa". — fonte: app/Services/Metrics/MetricsSummary.php:30, 82-103
  - **No webapp:** sem base, a tela diz "Melhores horários: indisponível..." com quantos posts medidos a conta tem.
- [x] POSTS-083 — Agrupa pela hora (0–23) de `published_at` no fuso do cliente da conta; por hora: média de `engagement_rate` arredondada a 2 casas e quantidade de posts; descarta horas com menos de 2 posts; ordena por engajamento decrescente e devolve as 3 primeiras como `{hour, engagement, posts}`. — fonte: app/Services/Metrics/MetricsSummary.php:105-117
  - **No webapp:** arredondamento do `round()` do PHP (15 algarismos antes); desempate pela hora.

### Conjuntos de hashtags

- [x] POSTS-084 — Tabela `hashtag_sets`: `id`, `ulid` (único), `client_id` (FK cascade), `name`, `hashtags` (json), `created_by` (FK `users`, null on delete), timestamps; índice `(client_id, name)`. Model com ULID e escopo de tenant, sem soft delete; fillable `client_id`, `name`, `hashtags`, `created_by`; cast `hashtags` array. — fonte: database/migrations/2026_09_18_120000_create_hashtag_sets_table.php:12-22; app/Models/HashtagSet.php:15-29
- [x] POSTS-085 — `HashtagSet::normalize(texto)`: separa por espaços e vírgulas, apara, remove `#` iniciais, passa para minúsculas, mantém só termos `[\p{L}\p{N}_]+`, remove repetidos e devolve com `#` na frente (ex.: "Marketing, #conteudo  #Marketing" → `["#marketing", "#conteudo"]`). — fonte: app/Models/HashtagSet.php:31-41
  - **No webapp:** `normalizeHashtags` (testada; sem chamador, como no Laravel).
- [x] POSTS-086 (corrigido) — Não há tela para criar, editar ou excluir conjuntos (e `normalize` não é chamado em lugar nenhum), e o seed (`DemoSeeder`) **não** cria conjuntos: eles só existem se inseridos direto no banco (nos testes, pela `HashtagSetFactory`: nome "Conjunto {palavra}", hashtags `["#marketing", "#conteudo", "#agencia"]`); o composer só os lista e aplica. — fonte: app/Models/HashtagSet.php:31-46; app/Livewire/Posts/PostComposer.php:113-117, 307-316; database/seeders/DemoSeeder.php:125-195; database/factories/HashtagSetFactory.php
  - **No webapp:** igual: sem tela de cadastro e o seed não cria; o e2e cria um conjunto em `scripts/e2e-db.ts` e os testes usam `createHashtagSet`.

### Calendário editorial

- [x] POSTS-087 — Estado do calendário refletido na URL: `view` (padrão `mes`), `anchor` (data `AAAA-MM-DD` no fuso do calendário; vazia = hoje), `status` (padrão `todos`), `type` (padrão `todos`), `accountId`, `campaignId`; mais `feedback` (não vai à URL). — fonte: app/Livewire/Calendar/EditorialCalendar.php:29-60
  - **No webapp:** mesmos nomes na URL (`view`, `anchor`, `status`, `type`, `accountId`, `campaignId`, mais `cliente`), sem os valores padrão; conta e campanha por ULID; o retorno do arrastar fica no estado da tela (`src/shared/schemas/calendar.ts`, ARQUITETURA §19).
- [x] POSTS-088 — Fuso do calendário = fuso do cliente escolhido; sem cliente (visão agregada), `AGENCY_DEFAULT_TIMEZONE`. "Hoje" e a âncora usam esse fuso. — fonte: app/Livewire/Calendar/EditorialCalendar.php:62-75
  - **No webapp:** igual (`todayIn`); na visão agregada cada post usa o fuso do seu cliente (ver POSTS-232).
- [x] POSTS-089 — Visões aceitas: `mes`, `semana`, `lista`, `grade`; `setView` com outro valor cai em `mes`. — fonte: app/Livewire/Calendar/EditorialCalendar.php:95-98
  - **No webapp:** visão desconhecida vira Mês também quando chega pela URL (ver TELAS-133).
- [x] POSTS-090 — Navegação: "Hoje" volta a âncora para hoje; ←/→ movem ±1 semana na visão `semana`, ±1 mês com transbordo (`addMonths`) na `lista` e ±1 mês sem transbordo (`addMonthsNoOverflow`) em `mes` e `grade`. — fonte: app/Livewire/Calendar/EditorialCalendar.php:79-93
  - **No webapp:** divergência: a Lista também anda sem transbordo (POSTS-235) e as setas e "Hoje" andam pela Grade (POSTS-234). Setas e "Hoje" são links (histórico do navegador).
- [x] POSTS-091 — Intervalo consultado (calculado no fuso do calendário e convertido para UTC): `semana` = início a fim da semana da âncora; `mes` e `lista` = do início da semana do dia 1 ao fim da semana do último dia do mês da âncora; `grade` = de 6 meses antes da âncora ao fim do mês da âncora (calculado, mas não usado na consulta da grade; ver Casos de borda). — fonte: app/Livewire/Calendar/EditorialCalendar.php:102-118
  - **No webapp:** semana de segunda a domingo (POSTS-233); a Grade usa de fato o período: os 6 meses civis que terminam no mês da âncora (POSTS-234). Consulta numa faixa UTC com um dia de folga de cada lado e cada post conferido pelo dia no fuso do seu cliente.
- [x] POSTS-092 — Rótulo do período: `semana` = "{dd} {mês curto} – {dd} {mês curto} {aaaa}" em pt-BR (formato `d M – d M Y` traduzido, ex.: "01 mar – 07 mar 2026"); `grade` = "Últimos 6 meses"; demais = "{Mês} de {aaaa}" com inicial maiúscula (ex.: "Março de 2026"). — fonte: app/Livewire/Calendar/EditorialCalendar.php:120-131
  - **No webapp:** Semana e Mês iguais; a Grade diz os seis meses ("Julho a dezembro de 2026") em vez de "Últimos 6 meses" (POSTS-234).
- [x] POSTS-093 — Consulta de posts: carrega `client`, `socialAccount`, `campaign`, `postMedia.mediaAsset`; filtra pelo cliente escolhido (senão o escopo de tenant limita aos clientes acessíveis), por `status` e `type` quando ≠ `todos`, por `social_account_id` e `campaign_id` quando informados; na `grade`, só `published` por `published_at` decrescente; nas outras, `scheduled_at` dentro do intervalo por `scheduled_at` crescente. — fonte: app/Livewire/Calendar/EditorialCalendar.php:133-150
  - **No webapp:** igual, com o id como desempate (POSTS-348), sem os posts de cliente arquivado e com a Grade limitada aos 6 meses (POSTS-234); conta e campanha só valem quando são do cliente escolhido (POSTS-330).
- [x] POSTS-094 — Agrupamento por dia **no fuso do calendário** (`Y-m-d` local de `scheduled_at`), ignorando posts sem data: um post às 00:30 UTC de 02/04 cai em 01/04 em Brasília. — fonte: app/Livewire/Calendar/EditorialCalendar.php:152-165; tests/Feature/Posts/CalendarTest.php:33-50
  - **No webapp:** agrupamento pela data civil no fuso do cliente de cada post (`dayKeyIn`), testado também na virada do horário de verão (Santiago).
- [x] POSTS-095 — Dias da grade: `semana` = 7 dias da semana da âncora; `mes` = todos os dias do início da semana do dia 1 ao fim da semana do último dia. — fonte: app/Livewire/Calendar/EditorialCalendar.php:167-185
- [x] POSTS-096 — Filtros de conta e de campanha só existem com cliente escolhido: contas do cliente por `username`, campanhas por `starts_at` decrescente; sem cliente, listas vazias. Opções de status e tipo = todos os casos dos enums. — fonte: app/Livewire/Calendar/EditorialCalendar.php:187-234
  - **No webapp:** contas por usuário com ICU (sem usuário por último) e campanhas por início decrescente (sem data por último), id como desempate; com um cliente só, o calendário abre nele (POSTS-240).
- [x] POSTS-097 — Arrastar e soltar (`reschedule(postId, dia)`): busca o post (sob escopo), autoriza `reschedule` (= `posts.schedule` no cliente), monta a nova data como o dia escolhido no fuso **do cliente do post** com a hora e o minuto atuais do agendamento (ou a hora atual, se não havia data), segundos zerados, e chama ReschedulePost com o valor em UTC. — fonte: app/Livewire/Calendar/EditorialCalendar.php:201-215; app/Policies/PostPolicy.php:81-92
  - **No webapp:** post por ULID carregado sem escopo (alheio → 403 pela policy, POSTS-162), travado, com a hora atual lida na mesma transação; soltar no mesmo dia mantém o instante (POSTS-231, POSTS-339); horário que não existe no dia de destino avança pelo salto (regra do composer). Também pelo menu "Reagendar" (POSTS-239). Post de cliente arquivado → 404 também para quem vê todos os clientes (o calendário não o mostra; no Laravel se movia). `movePostToDay`.
- [x] POSTS-098 — Retorno do arrastar: sucesso → `feedback` "“{legenda, ou 'Sem legenda', cortada em 30 caracteres com '...'}” foi para {dd/mm/aaaa HH:MM}." (fuso do cliente); `DomainException` → `feedback` = mensagem da exceção; em ambos recalcula a lista. — fonte: app/Livewire/Calendar/EditorialCalendar.php:214-222
  - **No webapp:** a recusa aparece como erro (vermelho, TELAS-221); data no passado acrescenta "Essa data já passou: se o post estiver aprovado ou agendado, ele entra na próxima rodada de publicação." (POSTS-230); sem conexão com o servidor, o aviso "Sem conexão com o servidor: não deu para confirmar se o post mudou de dia…" em vez da página de erro; a legenda "0" sai como está (ver POSTS-317).
- [x] POSTS-099 — Só posts com `isMovableInCalendar()` são arrastáveis (`draggable="true"`); os demais têm `draggable="false"`. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:91-96
  - **No webapp:** o puxador só aparece para quem pode reagendar (`posts.schedule` no cliente do post) e em post que se move; o arrastar é pelo puxador (que também abre o menu), não pelo chip inteiro.

### Tarefas

- [x] POSTS-100 — Tabela `tasks`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `description` (text, nulo), `assignee_id` e `created_by` (FK `users`, null on delete), `due_at` (nulo), `priority` (string 16, padrão `normal`), `status` (string 16, padrão `todo`, indexado), `checklist` (json, nulo), `related_post_id` (FK `posts`, null on delete), `related_campaign_id` (FK `campaigns`, null on delete), `completed_at` (nulo), timestamps, soft delete; índices `(client_id, status)` e `(assignee_id, due_at)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:11-31
  - **No webapp:** tabela `tasks` da Fase A (`src/server/db/schema/tasks.ts`) com as colunas, padrões, checks e os índices `(client_id, status)` e `(assignee_id, due_at)` conferidos em `tests/integration/planning/schema.test.ts`; FKs como na migration, conferidas no mesmo arquivo: apagar o cliente apaga as tarefas (cascade); apagar o usuário zera `assignee_id` e `created_by`, apagar o post zera `related_post_id` e apagar a campanha zera `related_campaign_id` (set null).
- [x] POSTS-101 — Model `Task`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `description`, `assignee_id`, `created_by`, `due_at`, `priority`, `status`, `checklist`, `related_post_id`, `related_campaign_id`, `completed_at`; casts status/priority enums, `checklist` array, `due_at`/`completed_at` datetime; relações `assignee`, `relatedPost`, `relatedCampaign`. Não é auditado. — fonte: app/Models/Task.php:18-67
  - **No webapp:** sem model: o registro é a linha do Drizzle; ULID na criação, `tenantScope` explícito nas listas, soft delete (excluída some do quadro e dá 404 ao mover), sem auditoria (nenhuma linha em `activity_log`, `tests/integration/planning/schema.test.ts`).
- [x] POSTS-102 — `TaskStatus`: `todo` "A fazer", `doing` "Em andamento", `review` "Em revisão", `done` "Concluída" (é também a ordem das colunas). `TaskPriority`: `low` "Baixa", `normal` "Normal", `high` "Alta", `urgent` "Urgente". — fonte: app/Support/Enums/TaskStatus.php:7-22; app/Support/Enums/TaskPriority.php:7-22
  - **No webapp:** enums da Fase A com os rótulos do Laravel; a ordem das colunas é a do enum (`TASK_COLUMNS`, `tests/unit/planning/task-rules.test.ts`).
- [x] POSTS-103 — Atrasada: `isOverdue()` = `due_at` não nulo, no passado e status ≠ `done`; escopo `overdue` com a mesma regra (`due_at < agora`). — fonte: app/Models/Task.php:69-81
  - **No webapp:** `isTaskOverdue` (`src/shared/rules/tasks.ts`), com o instante exato; testes unitários e de integração (`now` injetado).
- [x] POSTS-104 (corrigido) — SaveTask (criar/editar): `status` e `priority` aceitam enum ou string; o padrão (`todo`/`normal`) só vale quando a chave vem com valor nulo — chave **ausente** gera o aviso "Undefined array key", que o Laravel converte em `ErrorException` (comportamento do framework); `due_at` preenchido é convertido com `Display::toUtc` no fuso do cliente; `completed_at` = mantém o existente ou agora quando o status é `done`, nulo nos demais; `created_by` = usuário logado só na criação. Na edição (caminho que nenhuma tela usa), todo campo não informado — `description`, `assignee_id`, `due_at`, `checklist`, `related_post_id`, `related_campaign_id` — é sobrescrito com nulo. — fonte: app/Actions/Tasks/SaveTask.php:16-46
  - **No webapp:** `createTask` (só a criação: como no Laravel, nenhuma tela edita tarefa): prioridade ausente vale Normal sem erro (o `ErrorException` do framework some); status sempre `todo`; prazo digitado no fuso do cliente e gravado em UTC (`localInputToUtc`, inválido → erro no campo); `completed_at` pela mesma regra (`completedAtFor`); `created_by` = quem criou.
- [x] POSTS-105 — MoveTask (mover no Kanban): qualquer coluna para qualquer coluna, sem restrição de transição; `completed_at` = mantém o existente ou agora ao entrar em `done`; nulo ao ir para qualquer outra coluna. — fonte: app/Actions/Tasks/MoveTask.php:13-20
  - **No webapp:** `moveTask` com a regra do `completed_at` (`completedAtFor`); divergência: mover para a coluna em que já está não grava nada (POSTS-252).
- [x] POSTS-106 — Quadro: tarefas com `assignee` e `client`, filtradas pelo cliente escolhido (senão escopo de tenant), e por `assignee_id` = usuário logado quando "Só as minhas" (`mine`, refletido na URL); ordem `due_at` crescente com sem prazo por último; distribuídas nas 4 colunas por status. — fonte: app/Livewire/Tasks/TaskBoard.php:24-25, 48-68
  - **No webapp:** `getTaskBoard`: `tenantScope` explícito, sem tarefas excluídas nem de cliente arquivado, "Só as minhas" por `?mine=1`, prazo crescente com os sem prazo no fim e o id como desempate (POSTS-348); com um cliente só, abre nele (POSTS-240).
- [x] POSTS-107 — Responsáveis disponíveis: com cliente escolhido, os usuários do cliente com `type = agency` por nome; sem cliente, nenhum. — fonte: app/Livewire/Tasks/TaskBoard.php:70-78
  - **No webapp:** `taskAssignees`: equipe da agência ligada ao cliente por `client_user`, por nome (ICU) e id; divergência: contas desativadas (e excluídas) ficam de fora (ver POSTS-328).
- [x] POSTS-108 — Mover (`move(taskId, destino)`): busca a tarefa (sob escopo), autoriza `update` (`tasks.manage` no cliente) e chama MoveTask. — fonte: app/Livewire/Tasks/TaskBoard.php:80-88
  - **No webapp:** a tarefa chega por ULID e é carregada sem escopo e travada: alheia → 403 pela policy (não 404, POSTS-162), inexistente/excluída → 404, de cliente arquivado → 404; `update` = `tasks.manage` no cliente.
- [x] POSTS-109 — Criar (`create`): valida `title` obrigatório, texto, até 255; `dueAt` data opcional; `clientIdForNew` obrigatório inteiro (= cliente da página); busca o cliente (sob escopo), autoriza `create` de Task e chama SaveTask com título, descrição (vazia → nula), responsável, prazo, prioridade escolhida e status **`todo`**; depois limpa título, descrição, responsável, prazo e fecha o formulário (a prioridade escolhida permanece). — fonte: app/Livewire/Tasks/TaskBoard.php:41-46, 90-112
  - **No webapp:** `createTask` + formulário "Nova tarefa" (`TaskCreateForm`): cliente por ULID (alheio → 403; malformado/inexistente/arquivado → erro), `tasks.manage` **no cliente**, responsável conferido (POSTS-247), status `todo`; o formulário fecha, título/responsável/prazo limpam, a prioridade escolhida fica; retorno "Tarefa “…” criada em A fazer." (no Laravel nada aparecia).
- [x] POSTS-328 — Responsáveis possíveis = só usuários ligados ao cliente por `client_user` com `type = agency`, **inclusive inativos** (sem filtro de `is_active`); owner e admin que alcançam o cliente sem vínculo explícito não aparecem e não podem ser escolhidos. "Só as minhas" filtra por `assignee_id` (não inclui as tarefas que o usuário criou para outra pessoa). Fora do quadro, tarefas só aparecem no painel da agência ("Minhas tarefas"; as atrasadas são calculadas e não exibidas — CLIENTES-087, CLIENTES-163, CLIENTES-182). — fonte: app/Livewire/Tasks/TaskBoard.php:54, 70-78; app/Models/Client.php:70-75; tests/Feature/Tenancy/TenantIsolationTest.php:71-78; app/Http/Controllers/Agency/DashboardController.php:56-68
  - **No webapp:** quadro (C3): responsáveis = equipe da agência ligada ao cliente; owner/admin sem vínculo de fora; "Só as minhas" por `assignee_id`, não pelo autor; divergência: contas desativadas não aparecem nem recebem tarefa. Painel (D3): "Minhas tarefas" com as abertas atribuídas a quem abriu, as atrasadas marcadas "atrasada" em texto (CLIENTES-087, CLIENTES-163, CLIENTES-182).

### Campanhas

- [x] POSTS-110 — Tabela `campaigns`: `id`, `ulid` (único), `client_id` (FK cascade), `name`, `objective` (string, nulo), `starts_at`, `ends_at` (timestamps nulos), `color` (string 9, padrão `#6366F1`), `created_by` (FK `users`, null on delete), timestamps, soft delete; índice `(client_id, starts_at)`. — fonte: database/migrations/2026_09_14_190100_create_campaigns_table.php:11-25
  - **No webapp:** tabela `campaigns` da Fase A com a cor padrão `#6366F1` e o índice `(client_id, starts_at)` conferidos em `tests/integration/planning/schema.test.ts`.
- [x] POSTS-111 — Model `Campaign`: ULID, escopo de tenant, soft delete; fillable `client_id`, `name`, `objective`, `starts_at`, `ends_at`, `color`, `created_by`; casts das datas; relação `posts`. Posts (`campaign_id`) e tarefas (`related_campaign_id`) apontam para a campanha com null on delete. — fonte: app/Models/Campaign.php:15-46; database/migrations/2026_09_14_190400_create_posts_table.php:16; database/migrations/2026_09_14_190700_create_operations_tables.php:24
  - **No webapp:** linha do Drizzle com ULID, `tenantScope`, soft delete; posts (`campaign_id`) e tarefas (`related_campaign_id`) ficam sem campanha quando ela é apagada (`tests/integration/planning/schema.test.ts`); sem auditoria.
- [x] POSTS-112 (corrigido) — SaveCampaign: `name` obrigatório na entrada (chave ausente gera "Undefined array key", convertido em `ErrorException` — comportamento do framework); `objective` opcional; `color` padrão `#6366F1`; `starts_at`/`ends_at` preenchidos são digitados no fuso do cliente e gravados em UTC (`Display::toUtc`), vazios viram nulo; `created_by` = usuário logado só na criação. Na edição, todo campo ausente é sobrescrito (`objective` e datas com nulo, `color` de volta a `#6366F1`). Sem validação própria (nem de `ends_at` ≥ `starts_at`) e sem autorização: quem chamar valida e autoriza. — fonte: app/Actions/Campaigns/SaveCampaign.php:14-35
  - **No webapp:** `createCampaign`/`updateCampaign` (`src/server/modules/campaigns/actions/save-campaign.ts`): o caso de uso valida e autoriza (`campaigns.manage` no cliente); datas são dias no fuso do cliente (início 00:00, fim 23:59, gravados em UTC; o fim não pode vir antes do início — o Laravel não conferia); cor `#RRGGBB` (vazia: `#6366F1`); a edição limpa o campo vazio, como o `SaveCampaign`; `created_by` só na criação.
- [x] POSTS-113 — Não há tela de campanhas no Laravel (SaveCampaign não é chamado por nenhuma tela): campanhas só aparecem no seletor "Campanha" do composer e no filtro do calendário, e vêm do seed (`Lançamento {mês}`). — fonte: app/Livewire/Posts/PostComposer.php:107-111; app/Livewire/Calendar/EditorialCalendar.php:193-197; database/seeders/DemoSeeder.php:131-135
  - **No webapp:** divergência intencional (Adaptações, item 15): o webapp tem a tela `/painel/campanhas` (lista, nova, editar, "Ver no calendário"), além do seletor do composer e do filtro do calendário (ARQUITETURA §20).

### Briefings

- [x] POSTS-114 — Tabela `briefs`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `body` (text, nulo), `status` (string 20, padrão `draft`, indexado), `submitted_by` (FK `users`, null on delete), `submitted_at` (nulo), `attachments` (json, nulo), timestamps, soft delete; índice `(client_id, status)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:54-68
  - **No webapp:** tabela `briefs` da Fase A com a situação padrão `draft` e os índices `(client_id, status)` e `(status)` conferidos em `tests/integration/planning/schema.test.ts`.
- [x] POSTS-115 — Model `Brief`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `body`, `status`, `submitted_by`, `submitted_at`, `attachments`; casts `status` → `BriefStatus`, `submitted_at` datetime, `attachments` array; relações `submitter` e `comments` (polimórfica; `comments.commentable_type` aceita `brief`). — fonte: app/Models/Brief.php:17-54
  - **No webapp:** ULID, `tenantScope`, soft delete, `submitted_by`/`submitted_at` gravados no registro e `attachments` em `jsonb` (passo C3: `tests/integration/planning/campaigns-briefs.test.ts`: "registra como 'Enviado', com quem registrou e quando…"; `tests/integration/planning/schema.test.ts`: "briefs: situação 'draft' por padrão…"); `comments.commentable_type` aceita `brief` (check conferido em `tests/integration/db/schema.test.ts`). Comentário de briefing não tem tela, como no Laravel: nada fica para outra fase.
- [x] POSTS-116 — `BriefStatus`: `draft` "Rascunho", `submitted` "Enviado", `in_progress` "Em produção", `done` "Atendido", `archived` "Arquivado". — fonte: app/Support/Enums/BriefStatus.php:7-24
  - **No webapp:** enum da Fase A com os rótulos do Laravel (testes de paridade dos enums e `tests/unit/planning/planning-rules.test.ts`).
- [x] POSTS-117 — Não há tela nem caso de uso de briefing: no portal o item "Solicitações" aparece "em breve"; o painel do portal calcula `openBriefs` (status `submitted` ou `in_progress`, por `submitted_at` decrescente, até 5) mas a view não o exibe. — fonte: resources/views/layouts/portal.blade.php:10; app/Http/Controllers/Portal/DashboardController.php:52-56; resources/views/portal/dashboard.blade.php:1-63
  - **No webapp:** divergência: o painel ganhou `/painel/briefings` (registrar como "Enviado", lista com filtro de situação e a troca de situação por `briefs.manage`; ARQUITETURA §20). No portal, "Solicitações" continua "em breve", como no Laravel, e o Seu painel não carrega `openBriefs` (o Laravel carregava sem mostrar; ARQUITETURA §22).

### Eventos de calendário

- [x] POSTS-118 — Tabela `calendar_events`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `type` (string 20, padrão `custom`), `starts_at` (obrigatório), `ends_at` (nulo), `all_day` (bool, padrão falso), `attendees` (json, nulo), `location`, `external_calendar_id` (string, nulos), `description` (text, nulo), `is_suggestion` (bool, padrão falso), `created_by` (FK `users`, null on delete), timestamps, soft delete; índice `(client_id, starts_at)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:33-52
  - **No webapp:** tabela `calendar_events` da Fase A com tipo `custom`, `all_day` e `is_suggestion` falsos por padrão e o índice `(client_id, starts_at)` conferidos em `tests/integration/planning/schema.test.ts`.
- [x] POSTS-119 — Model `CalendarEvent`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `type`, `starts_at`, `ends_at`, `all_day`, `attendees`, `location`, `external_calendar_id`, `description`, `is_suggestion`, `created_by`; casts `type` → `CalendarEventType`, datas, `all_day`/`is_suggestion` booleanos, `attendees` array; relação `creator`. — fonte: app/Models/CalendarEvent.php:16-56
  - **No webapp:** linha do Drizzle com ULID, `tenantScope`, soft delete e `created_by` (testes em `tests/integration/planning/calendar-events.test.ts`); `attendees`, `external_calendar_id` e `is_suggestion` continuam sem tela.
- [x] POSTS-120 — `CalendarEventType`: `meeting` "Reunião", `deadline` "Prazo", `campaign` "Campanha", `holiday` "Data comemorativa", `custom` "Outro". — fonte: app/Support/Enums/CalendarEventType.php:7-24
  - **No webapp:** enum da Fase A com os rótulos do Laravel; o tipo padrão do formulário é "Outro".
- [ ] POSTS-121 — Eventos não são lidos por nenhuma tela: o calendário editorial mostra **só posts** — não há camadas de eventos, datas comemorativas, sugestões (`is_suggestion`) nem integração com agenda externa (`external_calendar_id`) no Laravel. O único uso fora do model é a exportação/exclusão LGPD (`eventos_de_agenda`, ver CLIENTES-025/037). — fonte: app/Livewire/Calendar/EditorialCalendar.php:133-150; app/Models/Client.php:122-125; app/Actions/Clients/ExportClientData.php:102-109
  - **No webapp:** divergência: o webapp tem cadastro de eventos e a camada de eventos no calendário (Mês, Semana e Lista; ARQUITETURA §20), testados. A exportação/exclusão LGPD dos eventos → Fase D.

## Validações e mensagens

### Composer — bloqueios (lista "Resolva antes de enviar para aprovação")

- [x] POSTS-122 — Sem mídia: "Adicione ao menos uma mídia: o Instagram não publica post só com texto." — fonte: app/Livewire/Posts/PostComposer.php:200-202
- [x] POSTS-123 — Acima do máximo: "{rótulo do tipo} aceita no máximo {n} itens." (sempre "itens", inclusive com n = 1). — fonte: app/Livewire/Posts/PostComposer.php:204-206
- [x] POSTS-124 — Abaixo do mínimo: "{rótulo do tipo} precisa de pelo menos {n} itens; com um só, escolha Imagem ou Vídeo." (ex.: "Carrossel precisa de pelo menos 2 itens; com um só, escolha Imagem ou Vídeo."). — fonte: app/Livewire/Posts/PostComposer.php:208-210
- [x] POSTS-125 — Sem conta e cliente sem nenhuma conta social: "Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar."; sem conta escolhida e cliente com contas: "Escolha a conta do Instagram que vai publicar este post." — fonte: app/Livewire/Posts/PostComposer.php:212-216
- [x] POSTS-126 — Legenda longa: "A legenda tem {n} caracteres; o limite é 2200." — fonte: app/Livewire/Posts/PostComposer.php:218-220
- [x] POSTS-127 — Hashtags demais: "São {n} hashtags; o Instagram ignora tudo acima de 30." — fonte: app/Livewire/Posts/PostComposer.php:222-224
- [x] POSTS-128 — Menções demais: "São {n} menções; o limite é 50." — fonte: app/Livewire/Posts/PostComposer.php:226-228
- [x] POSTS-129 — Story em conta não Business: "Stories por API exigem conta Business. Esta conta é Creator." — fonte: app/Livewire/Posts/PostComposer.php:234-236
- [x] POSTS-130 — Data no passado: "A data de agendamento já passou."; data que não converte: "A data de agendamento não é válida." — fonte: app/Livewire/Posts/PostComposer.php:238-246
- [x] POSTS-131 — Erros e avisos de mídia da plataforma: textos de MIDIA-141 e seguintes (validador `forAsset`). — fonte: app/Livewire/Posts/PostComposer.php:248-268

### Composer — campos, ações e status

- [x] POSTS-132 — Adicionar mídia além do máximo (campo `media`): "{rótulo do tipo} aceita no máximo {n} itens. Remova um antes de adicionar outro." — fonte: app/Livewire/Posts/PostComposer.php:283-289
- [x] POSTS-133 — Enviar com bloqueios (campo `caption`): "Corrija os pontos listados antes de enviar para aprovação." — fonte: app/Livewire/Posts/PostComposer.php:345-349
  - **No webapp:** a recusa traz "Corrija os pontos listados antes de enviar para aprovação." e a lista do que falta junto dos botões do composer (o campo da legenda não fica marcado: a lista diz qual é o ponto).
- [x] POSTS-134 — Validação de salvamento sem texto próprio (texto padrão do framework, em inglês): `type` obrigatório; `caption` até 5000 com atributo "legenda"; `firstComment` até 2200 (atributo derivado do nome do campo); `scheduledAt` data com atributo "data de agendamento". — fonte: app/Livewire/Posts/PostComposer.php:376-384
  - **No webapp:** divergência: mensagens próprias em pt-BR, exibidas abaixo de cada campo.
- [x] POSTS-135 — Status após salvar: "Rascunho salvo."; após revisão interna: "Enviado para revisão interna."; após pedido com aprovadores: "Enviado para o cliente aprovar — {n} e-mail(s) a caminho." ({n} = links emitidos); sem aprovador cadastrado: "Pedido aberto. Nenhum aprovador cadastrado: copie o link em Aprovações para enviar à mão." — fonte: app/Livewire/Posts/PostComposer.php:338, 359, 367-369
  - **No webapp:** sem aprovador cadastrado o texto aponta onde está o link: "Pedido aberto. Nenhum aprovador cadastrado neste cliente: use "Gerar link" na seção "Aprovação" abaixo..." (o "copie o link em Aprovações" do Laravel levava a um link que não existia mais, APROVACAO-198).
- [x] POSTS-136 — Indicador do autosave: "salvo automaticamente às {HH:MM:SS}" (fuso do cliente). — fonte: resources/views/livewire/posts/post-composer.blade.php:182-184; app/Livewire/Posts/PostComposer.php:327
  - **No webapp:** hora do servidor no fuso do cliente.

### Ações de post (exceções de domínio)

- [x] POSTS-137 — SyncPostMedia acima do máximo: "{rótulo do tipo} aceita no máximo {n} {mídia|itens}." — "mídia" quando o máximo é 1 (ex.: "Reel aceita no máximo 1 mídia."), "itens" senão (ex.: "Carrossel aceita no máximo 10 itens."). — fonte: app/Actions/Posts/SyncPostMedia.php:27-34
- [x] POSTS-138 — Mídia de outro cliente: "Há mídia de outro cliente nesta seleção." (ver AUTH-126); mídia repetida: "A mesma mídia foi adicionada duas vezes." — fonte: app/Actions/Posts/SyncPostMedia.php:76-82
- [x] POSTS-139 — Reagendar post publicado/publicando: "Um post publicado não pode ser reagendado." / "Um post publicando não pode ser reagendado." — fonte: app/Actions/Posts/ReschedulePost.php:22-27
- [x] POSTS-140 — Resumos de versão: "Rascunho criado" (criação), "Conteúdo alterado" (edição sem resumo), "Reagendado de {dd/mm/aaaa HH:MM|sem data} para {dd/mm/aaaa HH:MM|sem data}" (calendário). — fonte: app/Actions/Posts/CreatePost.php:45; app/Actions/Posts/UpdatePost.php:60; app/Actions/Posts/ReschedulePost.php:41-45
- [x] POSTS-141 — Transição ilegal: "Transição de status ilegal: {de} → {para}." — fonte: app/Support/Exceptions/InvalidStateTransition.php:21-25
  - **No webapp:** divergência intencional: ver POSTS-016.

### Páginas e calendário

- [x] POSTS-142 — "Novo post" sem nenhum cliente acessível: redireciona para `/painel/clientes` com erro "Você precisa de ao menos um cliente atribuído para criar posts." (chave `client`, exibido no alerta de erro do layout). — fonte: app/Http/Controllers/Agency/PostEditorController.php:23-26; resources/views/layouts/app.blade.php:95-97
  - **No webapp:** redireciona para `/painel/clientes?erro=sem-cliente-posts` (chave conhecida).
- [x] POSTS-143 — Editar post aprovado ou agendado (alerta informativo): "Este post já foi aprovado. Qualquer alteração cria uma versão nova, devolve o post para o cliente e invalida os links de aprovação já enviados." — fonte: resources/views/agency/posts/edit.blade.php:10-15
  - **No webapp:** o aviso acompanha a situação devolvida pelos salvamentos (POSTS-344).
- [x] POSTS-144 — Editar post não editável (alerta de erro): "Este post está {rótulo do status em minúsculas} e não pode mais ser editado." (na prática inalcançável; ver Casos de borda). — fonte: resources/views/agency/posts/edit.blade.php:6-9
  - **No webapp:** a página continua respondendo 403 (policy); a frase é a resposta do salvamento quando o post deixa de ser editável com o composer aberto (POSTS-332).
- [x] POSTS-145 — Calendário, sucesso do arrastar: "“{legenda até 30 caracteres}” foi para {dd/mm/aaaa HH:MM}."; falha: a mensagem de ReschedulePost. — fonte: app/Livewire/Calendar/EditorialCalendar.php:214-219
  - **No webapp:** a falha aparece como erro, não no alerta verde (TELAS-221).

### Tarefas

- [x] POSTS-146 — Criar tarefa: `title` obrigatório, texto, até 255 (atributo "título"); `dueAt` data (sem atributo próprio); `clientIdForNew` obrigatório inteiro (atributo "cliente"); mensagens no texto padrão do framework. Só o erro de `title` é exibido no formulário. — fonte: app/Livewire/Tasks/TaskBoard.php:92-96; resources/views/livewire/tasks/task-board.blade.php:17-21
  - **No webapp:** mensagens em pt-BR que dizem o que fazer ("Informe o título da tarefa.", "O prazo não é válido..."), cada uma abaixo do seu campo (no Laravel só a do título, em inglês); prioridade e responsável também são conferidos.

## Permissões e isolamento entre clientes

- [x] POSTS-147 — Rotas do painel deste subsistema (`/painel/calendario`, `/painel/tarefas`, `/painel/posts/novo`, `/painel/posts/{post}`, `/painel/posts/{post}/editar`) exigem login e usuário da agência; usuário do portal é redirecionado para `/portal` (ver AUTH sobre o middleware `agency`). — fonte: routes/web.php:141, 152-163; tests/Feature/Tenancy/TenantIsolationTest.php:105-112
  - **No webapp:** rotas de post (passo C1) e `/painel/calendario` (passo C2) testadas: usuário do portal vai para `/portal` (e2e e integração); tarefas usam a mesma guarda do painel.
- [x] POSTS-148 — `{post}` na URL é resolvido pelo ULID **sem** escopo de tenant (mas respeitando soft delete): post de outro cliente chega ao controller e a negativa vem da policy (403); post excluído → 404. — fonte: app/Providers/AppServiceProvider.php:122-145
- [x] POSTS-149 — Calendário: autoriza `viewAny` de Post (`posts.view`); tarefas: `viewAny` de Task (`tasks.view`); novo post: `create` de Post (`posts.create`); página do post: `view` (`posts.view` no cliente); editar: `update` (`posts.update` no cliente **e** status editável). — fonte: app/Http/Controllers/Agency/CalendarController.php:17; app/Http/Controllers/Agency/TaskController.php:17; app/Http/Controllers/Agency/PostEditorController.php:19, 39; app/Http/Controllers/Agency/PostController.php:15
  - **No webapp:** Novo post, página e edição (passo C1), calendário (passo C2) e tarefas (`viewAny` de Task: papel sem `tasks.view` → 403 na página e no `getTaskBoard`, passo C3).
- [x] POSTS-150 — PostPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update` = `allows(posts.update)` **e** `status.isEditable()`; `delete`/`restore`/`forceDelete` = `allows(posts.delete)` **e** status ≠ `published`; `schedule` e `reschedule` = `allows(posts.schedule)`; `publish` = `allows(posts.publish)`; `reviewInternally` = `allows(posts.review_internal)`; `requestApproval` = `allows(approvals.request)`; `decide` = `allows(approvals.decide)`. — fonte: app/Policies/PostPolicy.php:17-92
- [x] POSTS-151 — Negar por permissão é 403; negar por estado (reagendar publicado) é uma frase explicando o porquê — por isso `reschedule` só olha a permissão e o estado é checado em ReschedulePost. — fonte: app/Policies/PostPolicy.php:81-92
- [x] POSTS-152 — PostVersionPolicy: `viewAny` = global `posts.view`; `view` = pode ver o post; `create`, `update`, `delete` = sempre falso (histórico imutável). — fonte: app/Policies/PostVersionPolicy.php:13-40
- [x] POSTS-153 — PostMediaPolicy: `viewAny` = global `posts.view`; `view` = pode ver o post; `create` = global `posts.update`; `update`/`delete` = pode editar o post. — fonte: app/Policies/PostMediaPolicy.php:13-40
- [x] POSTS-154 — TaskPolicy: `viewAny` = global `tasks.view`; `view` = `allows(tasks.view)`; `create` = global `tasks.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(tasks.manage)`. — fonte: app/Policies/TaskPolicy.php:16-49
  - **No webapp:** `taskPolicy` (Fase A) com a matriz testada por papel em `tests/unit/planning/policies.test.ts`.
- [x] POSTS-155 — CampaignPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `campaigns.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(campaigns.manage)` (ver AUTH-140). — fonte: app/Policies/CampaignPolicy.php:16-49
  - **No webapp:** `campaignPolicy` (Fase A) com a matriz testada por papel em `tests/unit/planning/policies.test.ts`; usada pelas telas de campanhas.
- [x] POSTS-156 — BriefPolicy: `viewAny` = global `briefs.view`; `view` = `allows(briefs.view)`; `create` = global `briefs.create`; `update`/`delete`/`restore`/`forceDelete` = `allows(briefs.manage)`. — fonte: app/Policies/BriefPolicy.php:16-49
  - **No webapp:** `briefPolicy` (Fase A) com a matriz testada por papel em `tests/unit/planning/policies.test.ts`; usada pelas telas de briefings.
- [x] POSTS-157 — CalendarEventPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `calendar.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(calendar.manage)`. — fonte: app/Policies/CalendarEventPolicy.php:16-49
  - **No webapp:** `calendarEventPolicy` (Fase A) com a matriz testada por papel em `tests/unit/planning/policies.test.ts`; usada pelo cadastro de eventos e pelo "Novo evento" do calendário.
- [x] POSTS-158 — HashtagSetPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update`/`delete` = `allows(posts.update)` (sem restore/forceDelete). — fonte: app/Policies/HashtagSetPolicy.php:16-39
- [x] POSTS-159 — Quem pode o quê neste subsistema (matriz de papéis, ver AUTH-061 e seguintes): ver posts — todos os papéis; criar/editar posts — owner, admin, gestor, criador; excluir post — owner, admin, gestor; reagendar no calendário (`posts.schedule`) — owner, admin, gestor (criador recebe 403 ao arrastar); campanhas e eventos (`campaigns.manage`, `calendar.manage`) — owner, admin, gestor; tarefas (`tasks.view`/`tasks.manage`) — owner, admin, gestor, criador; briefings: ver — todos, criar — owner, admin, gestor, client_admin, gerir — owner, admin, gestor. — fonte: app/Support/Enums/Permission.php:68-125
  - **No webapp:** matriz idêntica (teste de paridade com o PHP, Fase A); cada linha testada no seu fluxo: reagendar (C2), tarefas, campanhas, eventos e briefings (C3: `tests/unit/planning/policies.test.ts` e os testes de integração de cada caso de uso).
- [x] POSTS-160 — `allows` = usuário ativo + alcança o cliente + papel com a permissão; `allowsGlobally` (index/create) = usuário ativo + permissão, sem olhar cliente (ver AUTH-132 a 134). — fonte: app/Policies/Concerns/TenantAware.php:17-38
  - **No webapp:** `allows`/`allowsGlobally` (`src/server/authz/policy.ts`, Fase A); conta desativada e sem papel negam, e o `create` global não olha o cliente — os casos de uso conferem o cliente à parte (`tests/unit/planning/policies.test.ts`).
- [x] POSTS-161 — Listagens do calendário e do quadro de tarefas passam pelo escopo de tenant: sem cliente escolhido agregam todos os clientes acessíveis e nunca mostram registro de cliente alheio; usuário sem cliente vinculado não vê nada. — fonte: app/Models/Scopes/ClientScope.php:18-45; tests/Feature/Posts/CalendarTest.php:119-143; tests/Feature/Posts/Phase2PagesTest.php:110-119
  - **No webapp:** calendário (passo C2) e quadro de tarefas (passo C3: visão agregada só com os clientes alcançados, sem os arquivados; sem vínculo, nada; `tests/integration/tasks/tasks.test.ts`).
- [x] POSTS-162 — Ações do calendário e do quadro recebem **id inteiro** e buscam sob escopo: post/tarefa de cliente inacessível → "não encontrado" (404), não 403; o cliente de "Nova tarefa" também é buscado sob escopo. — fonte: app/Livewire/Calendar/EditorialCalendar.php:204; app/Livewire/Tasks/TaskBoard.php:82, 98
  - **No webapp:** divergência (regra do projeto): post e tarefa chegam por ULID, carregados sem escopo; cliente alheio → 403 pela policy (não 404); o cliente de "Nova tarefa" também (alheio → 403; malformado → erro no campo). Calendário no passo C2, quadro no C3. Post de cliente arquivado (que só owner/admin alcançam pela URL): a página abre só para leitura, e editar, salvar e comentar respondem 404 (B-03; ARQUITETURA §18; `tests/integration/posts/archived-client.test.ts`).
- [x] POSTS-163 — Mídia de outro cliente nunca entra num post: SyncPostMedia consulta sem escopo para enxergar a mídia alheia e recusa. — fonte: app/Actions/Posts/SyncPostMedia.php:56-78; tests/Feature/Posts/PostLifecycleTest.php:89-102
- [x] POSTS-164 — Novo post: a lista de clientes é a dos acessíveis (sob escopo, por nome); `?cliente={ulid}` fora dessa lista → 404. Calendário e tarefas: `?cliente={ulid}` fora da lista é ignorado (visão agregada). — fonte: app/Http/Controllers/Agency/PostEditorController.php:21-32; app/Http/Controllers/Agency/CalendarController.php:19-24; app/Http/Controllers/Agency/TaskController.php:19-23
  - **No webapp:** divergência: Novo post (C1: alheio → 403, inexistente ou malformado → 404); calendário (C2) e tarefas (C3) com o seletor com "Todos os clientes" (alheio → 403, inexistente → 404, malformado → visão agregada; ARQUITETURA §16).
- [x] POSTS-165 — Página do post mostra comentários pelo escopo `visibleTo`: usuário da agência vê internos e externos; usuário de cliente (ou visitante) só os não internos. — fonte: app/Http/Controllers/Agency/PostController.php:17-20; app/Models/Comment.php:71-78
  - **No webapp:** a tela é do painel; a consulta também filtra os internos para contexto de usuário do cliente (teste).
- [x] POSTS-166 — No portal, o cliente só vê o próprio post (`/portal/posts/{ulid}` de outro cliente → 403); não há calendário nem briefings no portal (itens "em breve"). — fonte: app/Http/Controllers/Portal/PostController.php:13-23; resources/views/layouts/portal.blade.php:5-11; tests/Feature/Tenancy/TenantIsolationTest.php:38-56
  - **No webapp:** `/portal/posts/<ulid>` de outro cliente → 403 pela policy (`tests/integration/approvals/portal.test.ts`: "abre o post do próprio cliente com a conversa sem os internos; outro cliente → 403"); Calendário, Arquivos e Solicitações aparecem "em breve" no menu do portal (`tests/unit/ui/navigation.test.ts`: "menu do portal: 'Seu painel' na frente e Calendário, Arquivos e Solicitações 'em breve'…"). Divergência: post de cliente arquivado com que a pessoa tinha vínculo → 404 (ver APROVACAO-242).

## Telas e estados

### Novo post e Editar post

- [x] POSTS-167 — `/painel/posts/novo`: título "Novo post", subtítulo = nome do cliente; cliente padrão = primeiro por nome; com mais de um cliente, seletor "Cliente" (envia ao trocar, por `?cliente={ulid}`) com a nota "Trocar o cliente recomeça o rascunho: mídia e contas pertencem a um cliente só."; abaixo, o composer. — fonte: resources/views/agency/posts/create.blade.php:1-22; app/Http/Controllers/Agency/PostEditorController.php:28-34
  - **No webapp:** com o caminho de volta para o cliente; o seletor some quando o rascunho já foi salvo. Divergência intencional: a troca é pelo botão "Trocar", sempre visível, e não ao mudar a lista (no Chromium a seta do teclado no seletor fechado já muda o valor, e enviar no `change` trocava de página com o foco no `<body>`, WCAG 3.2.2; ARQUITETURA §16 e §18). Sem JavaScript a troca também funciona.
- [x] POSTS-168 — `/painel/posts/{ulid}/editar`: título "Editar post", subtítulo = nome do cliente; alerta informativo para aprovado/agendado; composer carregado com o post. — fonte: resources/views/agency/posts/edit.blade.php:1-17; app/Http/Controllers/Agency/PostEditorController.php:37-44

### Composer

- [x] POSTS-169 — Layout: editor e preview lado a lado a partir de 1024 px (preview com 380 px, fixo ao rolar); abaixo disso o preview vai para baixo do editor. — fonte: resources/views/livewire/posts/post-composer.blade.php:6-7, 188
- [x] POSTS-170 — Bloco de bloqueios no topo, só quando houver: título "Resolva antes de enviar para aprovação" e cada item como "· {erro}"; cada aviso de mídia vira um alerta informativo. — fonte: resources/views/livewire/posts/post-composer.blade.php:9-22
- [x] POSTS-171 — Seção de tipo e conta: "Tipo" com os 5 tipos; "Conta" com "A definir" e "{@usuário} · {Business|Creator}" para cada conta. — fonte: resources/views/livewire/posts/post-composer.blade.php:24-44; app/Models/SocialAccount.php:149-152
  - **No webapp:** `account_type` nunca é nulo, então não há "@x · ".
- [x] POSTS-172 — "Publicar também em": só para post novo e cliente com mais de uma conta; nota "Cada conta recebe um post independente, com seu próprio ciclo de aprovação."; uma caixa de seleção por conta diferente da principal (rótulo `@usuário`). — fonte: resources/views/livewire/posts/post-composer.blade.php:46-64
  - **No webapp:** a nota também diz que os posts nascem ao clicar em "Salvar rascunho".
- [x] POSTS-173 — Seção "Mídia": contador "{selecionadas}/{máximo do tipo}"; erro do campo `media`; miniaturas em grade (3 colunas, 5 a partir de 640 px) com o número da posição, e botões "←" ("Mover para a esquerda", desabilitado no primeiro), "✕" ("Remover") e "→" ("Mover para a direita", desabilitado no último) visíveis ao passar o mouse ou com foco; botão "Escolher da biblioteca"/"Fechar biblioteca" que abre a biblioteca em modo seleção (ver MIDIA-256). — fonte: resources/views/livewire/posts/post-composer.blade.php:67-105
  - **No webapp:** botões ←, ✕ e → sempre visíveis (no toque também), com o nome do arquivo no rótulo.
- [x] POSTS-174 — Seção "Legenda": textarea com placeholder "Escreva a legenda. Hashtags contam; emojis também." (atualiza 400 ms após parar de digitar); contadores "{n}/2200 caracteres", "{n}/30 hashtags", "{n}/50 menções", cada um em vermelho e negrito quando passa do limite; acima de 125 caracteres, em âmbar, "corta em 125 caracteres no feed". — fonte: resources/views/livewire/posts/post-composer.blade.php:107-128
  - **No webapp:** sem espera de 400 ms: os contadores mudam a cada tecla, no navegador.
- [x] POSTS-175 — Conjuntos de hashtags (só se o cliente tiver algum): um botão "+ {nome}" por conjunto, que aplica o conjunto à legenda. — fonte: resources/views/livewire/posts/post-composer.blade.php:130-138
- [x] POSTS-176 — "Primeiro comentário" (oculto para Story): placeholder "Publicado logo após o post — bom lugar para o bloco de hashtags." (atualiza ao sair do campo). — fonte: resources/views/livewire/posts/post-composer.blade.php:140-144
  - **No webapp:** o texto fica no navegador até o salvamento (sem "ao sair do campo").
- [x] POSTS-177 — "Agendar para": campo data-hora local; com sugestão, em verde, "Melhores horários desta conta pelo histórico: {HHh} ({engajamento com 1 casa e vírgula}% de engajamento), …." (ex.: "18h (8,0% de engajamento), 09h (1,0% de engajamento)."); abaixo, o texto auxiliar local/UTC. — fonte: resources/views/livewire/posts/post-composer.blade.php:147-163
  - **No webapp:** sem base, a frase "Melhores horários: indisponível..." em cinza.
- [x] POSTS-178 — "Campanha": "Sem campanha" e o nome de cada campanha do cliente. — fonte: resources/views/livewire/posts/post-composer.blade.php:165-173
- [x] POSTS-179 — Rodapé: "Salvar rascunho", "Enviar para aprovação" (desabilitado enquanto houver bloqueio) e o indicador do autosave. — fonte: resources/views/livewire/posts/post-composer.blade.php:177-185
  - **No webapp:** "Enviar para aprovação" habilita sem bloqueios; com bloqueio, salvamento parado ou para o criador, fica indisponível sem sair da ordem do Tab (`aria-disabled`) e aponta para a nota que explica por quê; durante o envio mostra "Enviando…".

### Preview do Instagram ("Como vai aparecer")

- [x] POSTS-180 (corrigido) — Rótulo "Como vai aparecer"; o preview usa o **nome de usuário sem "@"** da conta escolhida (`username`, como no Instagram; "suaconta" quando não há conta escolhida **ou** a conta não tem `username` — aqui não há o recuo para `display_name` de `handle()`), a **primeira** mídia, a legenda e o corte em 125 caracteres (`mb_substr` dos primeiros 125 pontos de código). — fonte: resources/views/livewire/posts/post-composer.blade.php:188-197; resources/views/partials/instagram-preview.blade.php:1-8
- [x] POSTS-181 (corrigido) — Story: moldura de celular 9:16 com a mídia (sem mídia, fundo escuro sem texto), barra de progresso, avatar com a primeira letra do nome de usuário (como está escrita) e o nome de usuário sem "@"; abaixo, "Stories não têm legenda." — fonte: resources/views/partials/instagram-preview.blade.php:12-27
- [x] POSTS-182 (corrigido) — Reel: moldura 9:16 com a mídia, o nome de usuário sem "@" e a legenda (cortada em 125 se passar, sem "… mais") em até 2 linhas sobre degradê. — fonte: resources/views/partials/instagram-preview.blade.php:29-40
  - **No webapp:** "Vídeo no feed" também usa esta moldura, e o Reel sem mídia diz "sem mídia" (POSTS-346).
- [x] POSTS-183 (corrigido) — Feed e carrossel: cartão com avatar (primeira letra) e nome de usuário sem "@", mídia quadrada (sem mídia: "sem mídia"), com mais de uma mídia o selo "1/{n}" e os pontinhos de navegação (o primeiro azul); legenda precedida do nome de usuário (sem "@") em negrito, quebras de linha preservadas, e "… mais" quando cortada em 125. — fonte: resources/views/partials/instagram-preview.blade.php:42-81
  - **No webapp:** setas para ver cada item do carrossel (POSTS-346).

### Página do post

- [x] POSTS-184 — `/painel/posts/{ulid}`: título "Post", subtítulo = nome do cliente; selos de status e de aprovação; "versão {n}"; legenda (quebras preservadas) ou "Sem legenda."; caixa "Primeiro comentário" quando houver; "Tipo", "Conta" (`@usuário` ou "—") e "Agendamento" (local com UTC ao lado, ou "—"); contadores "{n}/2200 caracteres · {n}/30 hashtags · {n}/50 menções". — fonte: resources/views/agency/posts/show.blade.php:1-43
- [x] POSTS-185 — Seção "Conversa": por comentário, autor (nome do usuário, `guest_name` ou "Convidado"), selo "interno" quando interno, texto e data-hora no fuso do cliente; vazio: "Nenhum comentário" / "Comentários internos e do cliente aparecem aqui, presos à versão do post." — fonte: resources/views/agency/posts/show.blade.php:46-67; app/Models/Comment.php:80-83
  - **No webapp:** cada comentário mostra a versão e mantém as quebras de linha (POSTS-321); o estado vazio diz onde nascem.
- [x] POSTS-186 (corrigido) — A página do post não mostra mídia, campanha nem autor (`campaign` e `author` são carregados pelo controller, mas não aparecem), `published_at`, link do post publicado (`external_permalink`), último erro de publicação, histórico de versões, log de publicação nem botões (editar, reagendar, cancelar, excluir). — fonte: app/Http/Controllers/Agency/PostController.php:17-20; resources/views/agency/posts/show.blade.php:1-69
  - **No webapp:** divergência: mostra também as mídias em ordem, campanha, autor, o histórico de versões (as 20 mais recentes, com "Mostrando as 20 versões mais recentes de N." quando há mais; B-05, ARQUITETURA §18) e "Editar post" para quem pode editar; post de cliente arquivado abre só para leitura (B-03).

### Calendário

- [x] POSTS-187 — `/painel/calendario`: título "Calendário", subtítulo = nome do cliente ou "Todos os clientes"; com mais de um cliente acessível, seletor (rótulo só para leitor de tela "Cliente") com "Todos os clientes" e um item por cliente, enviando ao trocar (`?cliente={ulid}`). — fonte: resources/views/agency/calendar.blade.php:1-18; app/Http/Controllers/Agency/CalendarController.php:15-27
  - **No webapp:** a troca é pelo botão "Ver", sempre visível, e mantém visão, âncora, status e tipo (WCAG 3.2.2, TELAS-384); com um cliente só, o calendário abre nele (POSTS-240).
- [x] POSTS-188 — Barra: "←" ("Período anterior"), "Hoje", "→" ("Próximo período"), rótulo do período; abas "Mês", "Semana", "Lista", "Grade" (`role="tab"`, `aria-selected` na ativa); "Mês" e "Semana" escondidas abaixo de 768 px. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:8-28
  - **No webapp:** divergência: as visões são links com `aria-current="page"` numa `nav` "Visões do calendário" (navegam; ver TELAS-430) e as quatro aparecem também abaixo de 768 px (TELAS-227).
- [x] POSTS-189 — `feedback` aparece num alerta de sucesso abaixo da barra (inclusive quando é a mensagem de recusa). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:30-32
  - **No webapp:** o alerta fica logo acima do calendário: verde no sucesso, vermelho na recusa (TELAS-221), com "Fechar aviso", e some ao navegar (TELAS-385).
- [x] POSTS-190 — Filtros: "Todos os status" + rótulos; "Todos os tipos" + rótulos; "Todas as contas" + `@usuário` (só se houver contas); "Todas as campanhas" + nomes (só se houver campanhas); cada um com `aria-label` ("Filtrar por status", "por tipo", "por conta", "por campanha"). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:34-66
  - **No webapp:** mesmas opções e rótulos (só para leitor de tela); aplicam pelo botão "Filtrar" (formulário GET), não ao mudar a lista (WCAG 3.2.2); "Limpar filtros" com filtro ativo.
- [x] POSTS-191 — Mês/Semana (a partir de 768 px): cabeçalho "Seg Ter Qua Qui Sex Sáb Dom"; cada dia com o número (negrito na cor da marca quando é hoje), dias fora do mês esmaecidos (40%) na visão mês, e um chip por post com "{HH:MM} {legenda ou rótulo do tipo, cortado em 22 caracteres com '...'}", cor do status, link para a página do post e dica "{dd/mm/aaaa HH:MM} — {status}"; o dia aceita soltar um post. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:68-104
  - **No webapp:** chip com o puxador para quem reagenda e o status (e, na visão agregada, o cliente) também em texto para o leitor de tela; dias de fora do mês com o fundo mais claro e o número com contraste de 4,5:1, sem a opacidade de 40% nos chips (contraste); puxador com alvo de 24 × 24 px.
- [x] POSTS-192 — Abaixo de 768 px, mês e semana viram a lista empilhada (mesmos posts agrupados por dia). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:106-109
  - **No webapp:** divergência: abaixo de 768 px, a grade compacta do período (um ponto sólido por post na cor do status, com contraste de pelo menos 3:1 com o fundo do dia no claro e no escuro, conferido no e2e para os 11 status) e a lista abaixo, ambas aceitando soltar (ver POSTS-239).
- [x] POSTS-193 (corrigido) — Lista: dias em ordem crescente com cabeçalho "{dia da semana curto}, {dd} de {mês}" em pt-BR (ex.: "dom, 15 de março"; o texto sai em minúsculas e a tela o mostra em maiúsculas pelo CSS, POSTS-327); por post, miniatura da primeira mídia (ou quadro vazio), legenda ou rótulo do tipo cortado em 60 caracteres com '...' (link para o post), linha "{HH:MM} · {tipo} · {@conta ou 'conta a definir'}" e selo do status. — fonte: resources/views/livewire/calendar/partials/lista.blade.php:1-32
  - **No webapp:** na visão agregada, o nome do cliente na linha (POSTS-329); legenda, conta e cliente quebram em vez de cortar com reticências; a miniatura vem da rota autenticada (MIDIA-369).
- [x] POSTS-194 — Lista vazia: "Nenhum post neste período" / "Use as setas para navegar, ou crie um post para o calendário começar a encher." — fonte: resources/views/livewire/calendar/partials/lista.blade.php:33-39
  - **No webapp:** mais "Novo post" para quem cria; com filtro, "Nenhum post com estes filtros neste período" com "Limpar filtros".
- [x] POSTS-195 — Grade de feed: 3 colunas de quadrados (largura máx. ~672 px), miniatura da primeira mídia com carregamento preguiçoso, ícone "❏" quando há mais de uma mídia, dica com a data de publicação (`dd/mm/aaaa`), link para o post; vazia: "Nada publicado ainda" / "A grade simula o perfil do Instagram e mostra apenas o que já foi publicado." — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:117-143
  - **No webapp:** só os 6 meses até o mês da âncora (POSTS-234); o link do quadrado diz "Publicado em {data}: {legenda}"; vídeo com o símbolo de play.
- [x] POSTS-327 — Textos exibidos em maiúsculas só pelo CSS (`uppercase`; o texto do HTML é o normal): cabeçalho de dia da lista do calendário, títulos das colunas do quadro de tarefas (rótulo do status + contagem), rótulo "Como vai aparecer" do composer e rótulo "Primeiro comentário" da página do post. Testes de texto do webapp comparam o texto do DOM, não o renderizado. — fonte: resources/views/livewire/calendar/partials/lista.blade.php:5; resources/views/livewire/tasks/task-board.blade.php:56; resources/views/livewire/posts/post-composer.blade.php:189; resources/views/agency/posts/show.blade.php:18
  - **No webapp:** texto normal no HTML com `uppercase`: cabeçalho do dia da Lista (C2), "Como vai aparecer" e "Primeiro comentário" (C1) e as colunas do quadro (C3, `>A fazer <span` no teste de página: o espaço separa o rótulo da contagem no nome da coluna, "A fazer 1").

### Tarefas

- [x] POSTS-196 — `/painel/tarefas`: título "Tarefas", subtítulo = nome do cliente ou "Todos os clientes"; seletor de cliente igual ao do calendário (só com mais de um cliente). — fonte: resources/views/agency/tasks.blade.php:1-18; app/Http/Controllers/Agency/TaskController.php:15-26
  - **No webapp:** título "Tarefas", subtítulo com o cliente ou "Todos os clientes", seletor com "Ver" (só com mais de um cliente; mantém "Só as minhas"); com um cliente só, o quadro abre nele (POSTS-240).
- [x] POSTS-197 — Barra: caixa "Só as minhas"; com cliente escolhido, botão "Nova tarefa" (vira "Cancelar" com o formulário aberto). — fonte: resources/views/livewire/tasks/task-board.blade.php:2-13
  - **No webapp:** divergência: "Só as minhas" virou um par de links ("Todas as tarefas"/"Só as minhas", `aria-current`, `?mine=1`) em vez da caixa que aplicava ao marcar; "Nova tarefa"/"Cancelar" com `aria-expanded`.
- [x] POSTS-198 — Formulário de nova tarefa: "Título" (obrigatório, erro abaixo), "Responsável" ("Ninguém" + pessoas da agência no cliente), "Prazo" (data-hora local), "Prioridade" (Baixa, Normal, Alta, Urgente; padrão Normal), botão "Criar tarefa". — fonte: resources/views/livewire/tasks/task-board.blade.php:15-49; app/Livewire/Tasks/TaskBoard.php:37
  - **No webapp:** mesmos campos e padrões, com rótulos visíveis, o fuso na dica do prazo e o erro de cada campo abaixo dele (`TaskCreateForm`).
- [x] POSTS-199 (corrigido) — Colunas (4, lado a lado a partir de 768 px): título com o rótulo do status e a contagem; cartões arrastáveis com título, uma linha com o nome do cliente seguido de " · {responsável}" **só quando há responsável** (sem responsável não há texto substituto) e, se houver prazo, a data (`dd/mm/aaaa` no fuso do cliente) — atrasada em vermelho e negrito com o prefixo "atrasada · "; coluna sem tarefas mostra "vazio"; soltar numa coluna move a tarefa. — fonte: resources/views/livewire/tasks/task-board.blade.php:51-84
  - **No webapp:** mesmas colunas, contagem, cartão ("{cliente} · {responsável}" só com responsável; prazo `dd/mm/aaaa` no fuso; "atrasada · " em vermelho e negrito) e "vazio"; mover pelo puxador (arrastar) ou pelo menu "Mover tarefa" (ARQUITETURA §20).
- [x] POSTS-200 — O cartão não mostra prioridade nem descrição, e não há edição nem exclusão de tarefa na tela. — fonte: resources/views/livewire/tasks/task-board.blade.php:62-75
  - **No webapp:** igual: o cartão não mostra prioridade nem descrição, e não há edição nem exclusão de tarefa na tela.

### Menus

- [x] POSTS-201 — Menu do painel: "Calendário" (`/painel/calendario`) e "Tarefas" (`/painel/tarefas`) ativos, sem "em breve" (não há item de menu para "Novo post"). — fonte: resources/views/layouts/app.blade.php:2-13; tests/Feature/Posts/Phase2PagesTest.php:41-51
  - **No webapp:** "Calendário" e "Tarefas" (e, novos, "Campanhas" e "Briefings") no menu, sem "em breve" e sem item "Novo post"; e2e em `tests/e2e/planejamento.spec.ts`.
- [x] POSTS-202 — Menu do portal: "Calendário" e "Solicitações" desabilitados com "em breve" (dica "Disponível em uma fase seguinte"); na barra inferior móvel (4 itens), os "em breve" vão para o fim. — fonte: resources/views/layouts/portal.blade.php:5-11, 74-83; resources/views/components/nav-item.blade.php:12-17
  - **No webapp:** ver TELAS-035 a TELAS-037: "em breve" sem link, com `aria-disabled` e a dica "Disponível em uma fase seguinte", e na barra inferior os disponíveis vêm primeiro (`tests/unit/ui/navigation.test.ts`: "menu do portal: …" e "barra inferior do portal: disponíveis primeiro, na ordem original (TELAS-037)"; `tests/integration/approvals/queue-pages.test.ts`: "casca do portal: …").

## Jobs, agendamentos e e-mails

- [x] POSTS-203 — Este subsistema não tem job nem agendamento próprio: não há lembrete de prazo de tarefa, aviso de atribuição de tarefa, rotina de campanhas, briefings ou eventos. — fonte: routes/console.php:34-134; app/Notifications/
  - **No webapp:** igual: nenhum job nem agendamento de tarefa, campanha, briefing ou evento (`tests/unit/planning/no-jobs.test.ts`).
- [x] POSTS-204 — O salvamento automático do composer é disparado pela tela (a cada 20 s), não por agendador. — fonte: resources/views/livewire/posts/post-composer.blade.php:7
  - **No webapp:** temporizador no componente cliente.
- [x] POSTS-205 — "Enviar para aprovação" (sem revisão interna) notifica cada usuário do cliente com `type = client`, ativo e papel `client_admin` com `PostAwaitingApproval` (enfileirada; canais e-mail e in-app), assunto "Aprovação pendente — {cliente}" e link mágico próprio; sem aprovador, só emite um link sem e-mail (detalhes na lista de aprovação). — fonte: app/Actions/Approvals/SendApprovalRequest.php:38-64; app/Notifications/PostAwaitingApproval.php:20-60
- [x] POSTS-206 — Revisão interna não envia e-mail nem notificação. — fonte: app/Livewire/Posts/PostComposer.php:353-363
- [ ] POSTS-207 — Os escopos de `Post` (seção "Post: invariantes, consultas e utilitários") alimentam os agendamentos do motor: `despachar-publicacoes` (a cada minuto) e `checar-containers` (a cada minuto); o despachante pula post cuja versão atual difere da aprovada quando `approval_status ≠ not_required`. — fonte: routes/console.php:122-134; app/Console/Commands/DispatchDuePosts.php:35-60; app/Jobs/Publishing/CreateContainerJob.php:204-208
- [x] POSTS-208 — Criação e edição de post geram registros de auditoria (spatie/activitylog) com antes/depois das colunas auditadas. — fonte: app/Models/Post.php:49-61; app/Models/Concerns/Auditable.php:17-29

## Integrações externas

- [x] POSTS-209 — Nenhuma chamada HTTP direta neste subsistema; as regras abaixo vêm do Instagram e são aplicadas no composer para falhar antes do job. — fonte: app/Livewire/Posts/PostComposer.php:27-33
- [x] POSTS-210 — Limites do Instagram aplicados: legenda 2200 caracteres, corte do feed em ~125, 30 hashtags ("o Instagram ignora tudo acima"), 50 menções, carrossel de 2 a 10 itens, post sem mídia não é publicável. — fonte: config/agency.php:77-85; app/Livewire/Posts/PostComposer.php:200-228
- [x] POSTS-211 — Story por API exige conta Business (`account_type` da conta conectada); Creator é bloqueado no composer. — fonte: app/Support/Enums/PostType.php:37-41; app/Support/Enums/AccountType.php:20-23
- [ ] POSTS-212 — Story não leva legenda nem primeiro comentário na publicação (o composer ainda deixa digitar e grava a legenda). — fonte: app/Services/Publishing/MediaContainerBuilder.php:35; app/Jobs/Publishing/PublishContainerJob.php:130-133
- [x] POSTS-213 — Melhor horário usa `metric_posts.engagement_rate` coletado dos insights do Instagram (lista de métricas); sem métrica, nada é sugerido. — fonte: app/Services/Metrics/MetricsSummary.php:92-103
  - **No webapp:** sem métricas (coleta da Fase D), a tela diz "indisponível".
- [x] POSTS-214 — Regras de mídia (tipo, tamanho, dimensões, proporção, duração) vêm do validador da plataforma (lista de mídia, MIDIA-055/141). — fonte: app/Livewire/Posts/PostComposer.php:248-268

## Casos de borda

- [x] POSTS-215 — Edição não limpa campos: como `toAttributes()` descarta nulos, apagar a legenda, o primeiro comentário ou a data, escolher "A definir" na conta ou "Sem campanha" num post existente **não** altera o valor gravado; e remover todas as mídias não sincroniza (a lista vazia é ignorada). — fonte: app/Support/DataObjects/PostData.php:57-70; app/Actions/Posts/UpdatePost.php:32-36
  - **No webapp:** divergência intencional: campo vazio limpa e lista vazia tira as mídias.
- [x] POSTS-216 — Editar (inclusive pelo autosave) sobrescreve `created_by` com quem salvou por último, porque o composer passa `createdBy` = usuário logado e `created_by` está no fillable. — fonte: app/Livewire/Posts/PostComposer.php:395; app/Support/DataObjects/PostData.php:68; app/Models/Post.php:67
  - **No webapp:** divergência intencional: o autor não muda.
- [x] POSTS-217 — Trocar só a campanha grava a mudança mas não gera versão (campanha fora do "conteúdo relevante"). — fonte: app/Actions/Posts/UpdatePost.php:67-83
  - **No webapp:** como no Laravel, a troca só da campanha grava sem criar versão; a gravação muda o token de concorrência do post, e um composer aberto antes dela recebe 409 em vez de devolver a campanha anterior (B-06, POSTS-331; `tests/integration/posts/concurrency-token.test.ts`).
- [x] POSTS-218 — Composer novo: o primeiro autosave (20 s depois de abrir) já cria o post como rascunho — mesmo sem legenda nem mídia — e os irmãos das contas extras marcadas; a URL continua `/painel/posts/novo` e a seção "Publicar também em" some (post já existe). — fonte: app/Livewire/Posts/PostComposer.php:318-331, 398-403; resources/views/livewire/posts/post-composer.blade.php:46
  - **No webapp:** divergência: composer vazio não cria post; quando cria, o endereço vira o da edição e "Publicar também em" continua até o "Salvar rascunho".
- [x] POSTS-219 — Cada tick do autosave com conteúdo diferente gera uma versão nova ("Conteúdo alterado"); num post aprovado/agendado, o primeiro tick com mudança já o devolve ao cliente e revoga os links. — fonte: app/Livewire/Posts/PostComposer.php:318-331; app/Actions/Posts/UpdatePost.php:41-60
  - **No webapp:** igual, mas só quando algo mudou desde o último salvamento.
- [x] POSTS-220 — Erros de validação do salvamento (legenda > 5000, primeiro comentário > 2200, data inválida) e o erro de "Enviar para aprovação" (campo `caption`) não aparecem na tela: o composer só exibe o erro do campo `media`. — fonte: resources/views/livewire/posts/post-composer.blade.php:75; app/Livewire/Posts/PostComposer.php:345-349, 376-384
  - **No webapp:** divergência: os erros aparecem abaixo dos campos.
- [x] POSTS-221 — Legenda entre 2201 e 5000 caracteres pode ser salva como rascunho, mas bloqueia o envio. — fonte: app/Livewire/Posts/PostComposer.php:218-220, 378
- [x] POSTS-222 — "Salvar rascunho" com mais mídia do que o tipo aceita (ex.: trocou de Carrossel para Imagem com 3 mídias) ou com mídia de outro cliente faz SyncPostMedia lançar `InvalidArgumentException` sem tratamento (erro 500); o autosave engole o mesmo erro. — fonte: app/Livewire/Posts/PostComposer.php:333-341; app/Actions/Posts/SyncPostMedia.php:27-34
  - **No webapp:** erro no campo `media` ("Imagem no feed aceita no máximo 1 mídia."), nunca 500; o salvamento automático mostra a mesma mensagem.
- [x] POSTS-223 — Trocar o tipo para um com máximo menor mantém as mídias; o bloqueio mostra "… aceita no máximo 1 itens." — fonte: app/Livewire/Posts/PostComposer.php:204-206
- [x] POSTS-224 — "Enviar para aprovação" não confere estado: a partir de `rejected` ou `failed` (e, com revisão interna, de qualquer estado sem transição para `in_review`, como `in_review` ou `awaiting_client`), `transitionTo` lança `InvalidStateTransition` sem tratamento (erro 500) — depois de o conteúdo já ter sido salvo. — fonte: app/Livewire/Posts/PostComposer.php:351-357; app/Actions/Approvals/RequestApproval.php:38-41; app/Support/Enums/PostStatus.php:60-71
  - **No webapp:** nenhum 500: a situação de origem é conferida antes de salvar (`approvalRoute`): reprovado volta a ser enviado passando por rascunho; "Falhou", aprovado e agendado são recusados com o que fazer; com revisão interna, "Em revisão interna" vai ao cliente e "Aguardando cliente" reenvia.
- [x] POSTS-225 — "Enviar para aprovação" não checa `approvals.request` (`requestApproval` da policy): o criador, que não tem essa permissão, envia pelo composer porque só `create`/`update` são autorizados. — fonte: app/Livewire/Posts/PostComposer.php:343-408; app/Support/Enums/Permission.php:95-103
  - **No webapp:** o envio exige `approvals.request` em todo canal (403 para o criador, também pelo composer, e nada é salvo); o botão fica indisponível com "Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.".
- [x] POSTS-226 — O composer não checa `posts.schedule`: o criador define e muda `scheduled_at` no composer, mas recebe 403 ao arrastar no calendário. — fonte: app/Livewire/Posts/PostComposer.php:374-408; app/Livewire/Calendar/EditorialCalendar.php:205
  - **No webapp:** divergência intencional: pôr ou mudar a data exige `posts.schedule`; o criador vê o campo só para leitura.
- [x] POSTS-227 — Cliente com `approval_required = false`: o post nasce `not_required`, mas não há caminho na tela para aprová-lo/agendá-lo sem o cliente — "Enviar para aprovação" abre pedido normalmente e volta `approval_status` para `pending`; um rascunho nunca é publicado (`due` exige approved/scheduled). — fonte: app/Actions/Posts/CreatePost.php:31-33; app/Actions/Approvals/RequestApproval.php:38-43; app/Models/Post.php:186-192
- [x] POSTS-228 — Editar post aprovado/agendado o leva a `awaiting_client` sem abrir pedido de aprovação nem enviar e-mail: o novo pedido só existe quando alguém clica "Enviar para aprovação" de novo. — fonte: app/Actions/Posts/UpdatePost.php:50-60
  - **No webapp:** como no Laravel: a edição revoga os links e devolve o post ao cliente sem pedido nem e-mail; o composer avisa (POSTS-308) e "Enviar para aprovação" abre o pedido da versão nova.
- [x] POSTS-229 — Reagendar pelo calendário um post `approved`/`scheduled` de cliente com aprovação incrementa `current_version` sem mudar status nem `approved_version`: a aprovação deixa de valer para a versão atual, os links ficam obsoletos e o despachante pula o post ("versão atual difere da aprovada") sem aviso na tela. — fonte: app/Actions/Posts/ReschedulePost.php:31-47; app/Console/Commands/DispatchDuePosts.php:48-53
  - **No webapp:** divergência intencional: `approved_version` acompanha a versão nova quando a aprovação valia (só a data mudou).
- [x] POSTS-230 — Arrastar para um dia no passado é aceito (sem checagem de data). — fonte: app/Livewire/Calendar/EditorialCalendar.php:202-215; app/Actions/Posts/ReschedulePost.php:20-48
  - **No webapp:** o caso de uso e o arrastar (passo C2) aceitam data no passado; o retorno acrescenta o que vai acontecer (POSTS-098). Testado em `tests/integration/calendar/calendar.test.ts`.
- [x] POSTS-231 — Soltar no mesmo dia (mesmo horário) não gera versão, mas ainda mostra "… foi para …". — fonte: app/Actions/Posts/ReschedulePost.php:34-36; app/Livewire/Calendar/EditorialCalendar.php:214-216
  - **No webapp:** igual: sem versão e com "… foi para …"; o instante gravado é mantido (nem os segundos vindos do Laravel mudam, POSTS-339).
- [x] POSTS-232 — Visão agregada ("Todos os clientes"): intervalo e agrupamento por dia usam `AGENCY_DEFAULT_TIMEZONE`, enquanto o chip mostra a hora no fuso do cliente do post — um post de cliente em outro fuso pode cair num dia diferente do seu dia local. — fonte: app/Livewire/Calendar/EditorialCalendar.php:62-65, 159-165; resources/views/livewire/calendar/editorial-calendar.blade.php:97
  - **No webapp:** divergência: na visão agregada, cada post cai no dia e na hora do fuso do seu cliente; só "hoje" e o período seguem o fuso da agência, e a barra diz isso.
- [x] POSTS-233 — Início da semana: a grade e a visão semana usam `startOfWeek()` do Carbon 3, que segue a localidade (`pt_BR` → domingo; comportamento do framework), mas o cabeçalho é fixo "Seg … Dom" — com `APP_LOCALE=pt_BR` a coluna rotulada "Seg" recebe os domingos. A intenção declarada pelo cabeçalho é semana de segunda a domingo. — fonte: app/Livewire/Calendar/EditorialCalendar.php:108-113, 173-176; resources/views/livewire/calendar/editorial-calendar.blade.php:72-74; phpunit.xml:23; .env.example:13
  - **No webapp:** divergência: semana de segunda a domingo, explícita (`startOfWeek` em `src/shared/rules/calendar.ts`), como diz o cabeçalho.
- [x] POSTS-234 — A grade de feed mostra **todos** os posts publicados (sem limite de data nem paginação), apesar do rótulo "Últimos 6 meses"; os filtros de status/tipo/conta/campanha também se aplicam (status ≠ publicado → grade vazia). — fonte: app/Livewire/Calendar/EditorialCalendar.php:110, 128, 141-147
  - **No webapp:** divergência: a Grade mostra os 6 meses civis que terminam no mês da âncora (rótulo "Julho a dezembro de 2026") e as setas andam por ela; os filtros continuam valendo (status diferente de publicado → vazia).
- [x] POSTS-235 — Na visão lista, ←/→ usam `addMonths` com transbordo: com âncora em 29–31, o mês seguinte pode ser pulado (ex.: 31/01 + 1 mês = 03/03). — fonte: app/Livewire/Calendar/EditorialCalendar.php:83-87
  - **No webapp:** divergência: a Lista anda sem transbordo (31/01 + 1 → 28/02), como Mês e Grade.
- [x] POSTS-236 — A lista e o mês cobrem semanas inteiras: aparecem posts de dias do mês anterior/seguinte que caem nas semanas das pontas. — fonte: app/Livewire/Calendar/EditorialCalendar.php:111-114
- [x] POSTS-237 — `view` inválido vindo da URL (sem passar por `setView`) renderiza o layout da grade com a consulta do mês (posts de qualquer status no intervalo). — fonte: app/Livewire/Calendar/EditorialCalendar.php:31-32, 145-148; resources/views/livewire/calendar/editorial-calendar.blade.php:69, 112, 118
  - **No webapp:** divergência: visão inválida na URL vira Mês (consulta e tela).
- [x] POSTS-238 — Posts sem `scheduled_at` nunca aparecem em mês, semana ou lista. — fonte: app/Livewire/Calendar/EditorialCalendar.php:147, 162
- [x] POSTS-239 — No celular não há como reagendar: só existe arrastar (HTML5) no mês/semana, que ficam ocultos abaixo de 768 px; o "menu de ação" citado no comentário não existe. — fonte: app/Livewire/Calendar/EditorialCalendar.php:201; resources/views/livewire/calendar/editorial-calendar.blade.php:16-23, 70, 106-109
  - **No webapp:** divergência: no celular dá para arrastar (o puxador do post na lista para a grade compacta ou para outro dia da lista, também com o dedo) e há o menu "Reagendar" (o mesmo puxador, ao tocar), que escolhe o dia num campo de data.
- [x] POSTS-240 — Usuário com um único cliente acessível: não há seletor, então calendário e tarefas ficam na visão agregada — sem filtros de conta/campanha e sem o botão "Nova tarefa" (só com `?cliente={ulid}` digitado na URL). — fonte: resources/views/agency/calendar.blade.php:6; resources/views/agency/tasks.blade.php:6; resources/views/livewire/tasks/task-board.blade.php:8-12
  - **No webapp:** divergência, no calendário (C2) e no quadro (C3): com um cliente só, a tela abre nele (sem seletor, como no Laravel), com os filtros de conta e campanha no calendário e "Nova tarefa" no quadro.
- [x] POSTS-241 — Não há link para "Novo post" nem para "Editar" em nenhuma tela (só por URL; a edição é aberta pelo redirecionamento após salvar); o estado vazio da página do cliente manda ir em "Calendário › Novo post", que não existe. — fonte: resources/views/agency/clients/show.blade.php:176-179; app/Livewire/Posts/PostComposer.php:340
  - **No webapp:** "Novo post" na página do cliente e "Editar post" na página do post.
- [x] POSTS-242 — O alerta "Este post está … e não pode mais ser editado." nunca aparece: a policy `update` exige status editável e o controller já responde 403 antes. — fonte: app/Http/Controllers/Agency/PostEditorController.php:39; app/Policies/PostPolicy.php:32-36; resources/views/agency/posts/edit.blade.php:6-9
  - **No webapp:** mesma resposta 403 na página; ver POSTS-144.
- [x] POSTS-243 — Texto alternativo e capa: não há campo de `alt_text` no composer (o existente é preservado por id de mídia) e o composer não envia `thumbnail_offset_ms`; como SyncPostMedia recria as linhas, cada salvamento zera `thumbnail_offset_ms` e `cover_path`. — fonte: app/Livewire/Posts/PostComposer.php:85, 410-419; app/Actions/Posts/SyncPostMedia.php:42-50
  - **No webapp:** sem campo de texto alternativo, como no Laravel; mas o texto alternativo, o `thumbnail_offset_ms` e o `cover_path` gravados são mantidos.
- [x] POSTS-244 — Escolher mídia pela biblioteca aberta no composer não altera `mediaIds` (o evento `midia-selecionada` não tem ouvinte; ver MIDIA-256); o mesmo vale para o evento `post-salvo`. — fonte: app/Livewire/Media/MediaLibrary.php:83-95; app/Livewire/Posts/PostComposer.php:337
  - **No webapp:** divergência: escolher na biblioteca põe a mídia no post (MIDIA-256).
- [x] POSTS-245 — Mídia excluída (soft delete) que continua em `mediaIds` some da contagem e do preview, mas segue no payload salvo. — fonte: app/Livewire/Posts/PostComposer.php:119-133, 410-419
  - **No webapp:** divergência: a excluída sai da seleção ao abrir a edição, com aviso, e não vai no próximo salvamento.
- [x] POSTS-246 — O composer aceita conta desconectada/expirada (lista todas as contas e não bloqueia por status de conexão); o aviso "não tem conta" só aparece quando o cliente não tem nenhuma conta. — fonte: app/Livewire/Posts/PostComposer.php:101-105, 212-216
  - **No webapp:** divergência: a conta escolhida sem conexão vira aviso (não bloqueia).
- [x] POSTS-247 — Não há validação de que `socialAccountId`, `extraAccountIds`, `campaignId` (composer) e `assigneeId` (tarefa) pertencem ao cliente do registro; nem de que `priority` é um valor do enum (valor inválido lança erro de enum). — fonte: app/Livewire/Posts/PostComposer.php:376-396, 425-442; app/Livewire/Tasks/TaskBoard.php:92-108
  - **No webapp:** conta, conta extra e campanha do composer conferidas no passo C1 (erro no campo); o responsável da tarefa no C3 (só a equipe da agência ligada ao cliente, ativa; senão erro no campo); prioridade fora do enum → mensagem, não erro.
- [x] POSTS-248 — Posts irmãos: só na criação; cada CreatePost tem sua transação, então falha num irmão não desfaz o principal; nada na tela mostra o vínculo entre irmãos. — fonte: app/Livewire/Posts/PostComposer.php:398-403, 425-448
  - **No webapp:** divergência: só no "Salvar rascunho", na mesma transação do principal.
- [x] POSTS-249 — `type` inválido no estado vira `feed_image` silenciosamente. — fonte: app/Livewire/Posts/PostComposer.php:95-99
  - **No webapp:** divergência: recusado com mensagem no campo.
- [x] POSTS-250 — Para Story o campo de legenda continua visível e a legenda é gravada, embora não seja publicada. — fonte: resources/views/livewire/posts/post-composer.blade.php:107-110, 140; app/Services/Publishing/MediaContainerBuilder.php:35
  - **No webapp:** igual, com a nota "Stories não levam legenda na publicação: o texto fica guardado só como anotação do post.".
- [x] POSTS-251 — Tarefas: prazo guardado com hora, exibido só com a data; "atrasada" compara com o instante exato (uma tarefa de hoje às 09:00 aparece atrasada às 10:00). — fonte: app/Models/Task.php:76-81; resources/views/livewire/tasks/task-board.blade.php:70-74
  - **No webapp:** igual (`isTaskOverdue` com o instante exato; o cartão mostra só a data no fuso do cliente).
- [x] POSTS-252 — Tarefas: o formulário não tem descrição, checklist, post ou campanha relacionados (colunas existem sem uso); toda tarefa nasce "A fazer"; cartões concluídos continuam arrastáveis; mover para a mesma coluna salva sem mudar `completed_at`. — fonte: app/Livewire/Tasks/TaskBoard.php:31-44, 101-108; app/Actions/Tasks/MoveTask.php:13-20
  - **No webapp:** o formulário também não tem descrição, checklist, post ou campanha; toda tarefa nasce "A fazer"; concluídas continuam arrastáveis; divergência: mover para a mesma coluna não grava nada ("“…” já estava em …").
- [x] POSTS-253 — Ordem do quadro: `due_at is null, due_at` (sem prazo por último), escrita como SQL cru. — fonte: app/Livewire/Tasks/TaskBoard.php:55
  - **No webapp:** `due_at asc nulls last` com o id como desempate (POSTS-348).
- [ ] POSTS-254 — `Brief`, `CalendarEvent`, `PostVersion` e `PostMedia` declaram factory, mas as factories não existem no repositório. — fonte: app/Models/Brief.php:21; app/Models/CalendarEvent.php:20; app/Models/PostVersion.php:18; app/Models/PostMedia.php:14; database/factories/
  - **No webapp:** não se aplica (descreve uma falha do repositório Laravel, não comportamento; por isso fica desmarcado, sem fase de destino). Aqui não há factory declarada sem existir: os testes criam briefings e eventos pelos próprios casos de uso (`createBrief`, `createCalendarEvent`) ou por `insert` direto, as versões pelo `savePostDraft` (`recordPostVersion`) e a mídia do post por `attachMediaToPost` (`tests/helpers/factories.ts`, que também tem `createPost`, `createTask` e `createCampaign`); o e2e grava direto no banco (`tests/e2e/planning-helpers.ts`).
- [x] POSTS-255 — A imutabilidade de `post_versions` é garantida só pelo código e pela policy (sem trava no banco). — fonte: app/Policies/PostVersionPolicy.php:27-40; app/Models/PostVersion.php:12-15
  - **No webapp:** igual: só o código (`recordPostVersion` só insere) e a policy.
- [x] POSTS-329 — Visão agregada ("Todos os clientes"): nem o chip do mês/semana, nem a linha da lista, nem o quadrado da grade dizem de que cliente é o post (a lista mostra só `@conta` ou "conta a definir"); o nome do cliente só aparece ao abrir o post. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:91-99, 128-139; resources/views/livewire/calendar/partials/lista.blade.php:19-25
  - **No webapp:** divergência: na visão agregada a linha da Lista mostra o nome do cliente, e o chip e o quadrado da Grade o dizem ao leitor de tela e na dica.
- [x] POSTS-330 — `accountId` e `campaignId` vindos da URL filtram mesmo quando o seletor correspondente não aparece (visão agregada, cliente sem contas ou sem campanhas, id de outro cliente): a tela mostra só o estado vazio, sem filtro visível para desfazer. — fonte: app/Livewire/Calendar/EditorialCalendar.php:44-48, 143-144, 187-197; resources/views/livewire/calendar/editorial-calendar.blade.php:49-65
  - **No webapp:** divergência: conta e campanha só filtram com o cliente escolhido e quando são dele; senão são ignoradas e saem dos links.
- [x] POSTS-331 — Sem controle de concorrência: dois composers abertos no mesmo post se sobrescrevem (vence o último salvamento, inclusive o do autosave de 20 s), cada um gerando versões e, num post aprovado/agendado, devolvendo-o ao cliente; não há aviso de edição simultânea nem checagem da versão que estava na tela. — fonte: app/Actions/Posts/UpdatePost.php:27-63; app/Livewire/Posts/PostComposer.php:318-331
  - **No webapp:** divergência (B-06 a B-08; ARQUITETURA §18 e §3.1): o composer manda o token de concorrência que recebeu (`posts.lock_version`, somado por um trigger do banco em todo UPDATE do post) e o salvamento é recusado quando o post foi gravado depois que a tela abriu — por outra aba ou outra pessoa (inclusive a troca só de campanha, que não cria versão, POSTS-217), pelo envio para aprovação (também o reenvio da mesma versão), pela decisão do cliente (a aprovação com publicação automática que preenche a data), pelo reagendamento ou pelo arrastar no calendário, ou pelo motor: 409 "Este post foi alterado em outra janela ou por outra pessoa enquanto você editava (agora está na versão N, com a situação "…"). Recarregue a página…", junto dos botões (à vista de quem clicou, com o foco nela); nada do formulário é gravado e o salvamento automático para. Reemitir um link e o lembrete não gravam o post e ficam fora da guarda (o aviso de POSTS-308 cobre o post aguardando o cliente) (`tests/integration/posts/concurrency-token.test.ts`; e2e `posts.spec.ts`: "edição simultânea…" e "troca só de campanha em outra aba…").
- [x] POSTS-332 — Post que deixa de ser editável com o composer aberto (o motor o leva a `publishing`/`published`): o autosave para em silêncio (sem aviso na tela) e "Salvar rascunho"/"Enviar para aprovação" são negados pela policy `update` (403 na requisição do componente). — fonte: app/Livewire/Posts/PostComposer.php:319-323, 343-351, 406; app/Policies/PostPolicy.php:32-36
  - **No webapp:** divergência: o salvamento responde "Este post está {status} e não pode mais ser editado." (409), mostrado junto dos botões, e o salvamento automático para com o motivo ao lado do "Salvar rascunho" indisponível (focável, `aria-disabled`); o motivo aparece também no alerta do topo, que acompanha a rolagem, quando quem descobriu foi o salvamento automático ou quando a resposta do "Salvar rascunho" chegou com a pessoa em outro campo (o retorno junto dos botões ficou fora da tela).
- [x] POSTS-333 — `Display::toUtc` (`Carbon::parse(valor, fuso)->utc()`) não trata horário inexistente ou repetido na mudança de horário de verão do fuso do cliente: o resultado é o do PHP/Carbon, sem aviso (comportamento do framework). `America/Sao_Paulo` não tem horário de verão desde 2019, mas um cliente pode ter outro fuso; o webapp deve fixar e testar uma regra. O texto também é aceito em qualquer formato que o Carbon entenda (a validação é só `date`), e um valor com fuso explícito (ex.: terminado em `Z`) ignora o fuso do cliente — o campo `datetime-local` não produz isso, só uma chamada forjada. — fonte: app/Support/Display.php:85-88; app/Livewire/Posts/PostComposer.php:380, 393
  - **No webapp:** regra fixa e testada: só o formato do `datetime-local`; horário inexistente avança pelo salto; repetido fica com a primeira ocorrência; post já gravado na segunda ocorrência mantém a data quando o campo continua com o texto que mostrou para ela (`resolveLocalInput`); fora de 1000–9999 em UTC, "não é válida" no campo (nunca erro de banco).

## Comportamentos cobertos por testes

### tests/Feature/Posts/PostLifecycleTest.php

- [x] POSTS-256 — `test_criar_post_grava_a_versao_1_com_a_midia_na_ordem`: carrossel com 5 mídias nasce `draft`, `current_version = 1`, 5 `post_media` com posições 0–4 e versão 1 com 5 itens no snapshot. — fonte: tests/Feature/Posts/PostLifecycleTest.php:40-59
- [x] POSTS-257 — `test_horario_digitado_no_fuso_do_cliente_vai_para_o_banco_em_utc`: "2026-03-15 18:00" em `America/Sao_Paulo` grava `2026-03-15 21:00:00` UTC e volta como "15/03/2026 18:00". — fonte: tests/Feature/Posts/PostLifecycleTest.php:61-73
- [x] POSTS-258 — `test_carrossel_recusa_o_decimo_primeiro_item`: 11 mídias → `InvalidArgumentException` com "no máximo 10". — fonte: tests/Feature/Posts/PostLifecycleTest.php:75-87
- [x] POSTS-259 — `test_post_nao_aceita_midia_de_outro_cliente`: mídia de outro cliente → `InvalidArgumentException` com "outro cliente". — fonte: tests/Feature/Posts/PostLifecycleTest.php:89-102
- [x] POSTS-260 — `test_editar_post_aprovado_devolve_para_o_cliente_e_invalida_a_aprovacao`: post aprovado (com `approved_version`) e link preso à versão 1; trocar a legenda → `awaiting_client`, `pending`, `approved_version` nulo, `current_version = 2` e link com `revoked_at`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:104-132
- [x] POSTS-261 — `test_edicao_que_nao_muda_conteudo_nao_gera_versao_nova`: mesma legenda e tipo → versão continua 1 e status `approved`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:134-149
- [x] POSTS-262 — `test_post_publicado_nao_se_move_no_calendario`: ReschedulePost de publicado → `DomainException` com "não pode ser reagendado". — fonte: tests/Feature/Posts/PostLifecycleTest.php:151-159
- [x] POSTS-263 — `test_reagendar_rascunho_registra_a_mudanca_em_versao`: de 15/03 21:00 UTC para 20/03 23:00 UTC → grava a nova data, versão 2, resumo contendo "Reagendado". — fonte: tests/Feature/Posts/PostLifecycleTest.php:161-173
- [x] POSTS-264 — `test_cliente_sem_aprovacao_obrigatoria_nasce_com_post_dispensado`: cliente com `approval_required = false` (vinculado ao usuário) → `approval_status = not_required`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:175-190

### tests/Feature/Posts/ComposerAcceptanceTest.php

- [x] POSTS-265 — `test_criterio_de_aceite_carrossel_de_cinco_imagens_agendado_aparece_no_calendario` (aceite da Fase 2): composer com Carrossel, conta, legenda, 5 mídias e "2026-03-15T18:00" → salvar cria 1 post carrossel com 5 mídias (posições 0–4), `scheduled_at` 21:00 UTC exibido "15/03/2026 18:00"; o calendário de março mostra "15/03", agrupa o post em `2026-03-15` e não tem `2026-03-16`. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:42-83
  - **No webapp:** composer (carrossel de 5, 18:00 → 21:00 UTC) no passo C1; no passo C2 o mesmo post aparece no dia 15 do calendário de março ("15/03/2026 18:00" na dica do chip, nada em 16; `tests/integration/calendar/page.test.ts`).
- [x] POSTS-266 — `test_composer_bloqueia_envio_sem_midia`: só texto → bloqueio "Adicione ao menos uma mídia: o Instagram não publica post só com texto." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:85-93
- [x] POSTS-267 — `test_composer_conta_caracteres_hashtags_e_mencoes`: "Olá @joao e @maria #um #dois #tres" → 2 menções, 3 hashtags, 34 caracteres. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:95-103
- [x] POSTS-268 — `test_composer_avisa_o_ponto_de_corte_do_feed`: 100 caracteres não corta; 300 corta. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:105-112
- [x] POSTS-269 — `test_composer_bloqueia_legenda_acima_de_2200_caracteres`: 2300 → "A legenda tem 2300 caracteres; o limite é 2200." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:114-120
- [x] POSTS-270 — `test_composer_bloqueia_o_decimo_primeiro_item_do_carrossel`: 11 `toggleMedia` → ficam 10 e há erro em `media`. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:122-135
- [x] POSTS-271 — `test_carrossel_com_um_item_so_e_bloqueado`: → "Carrossel precisa de pelo menos 2 itens; com um só, escolha Imagem ou Vídeo." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:137-149
- [x] POSTS-272 — `test_post_sem_conta_do_instagram_e_bloqueado_com_o_proximo_passo`: sem contas → "Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar."; com conta mas nenhuma escolhida → "Escolha a conta do Instagram que vai publicar este post." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:151-169
- [x] POSTS-273 — `test_story_em_conta_creator_e_bloqueado`: Story + conta Creator + mídia 1080×1920 → "Stories por API exigem conta Business. Esta conta é Creator." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:171-185
- [x] POSTS-274 — `test_composer_mostra_o_horario_local_e_o_utc_lado_a_lado`: "2026-03-15T18:00" → "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC". — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:187-196
- [x] POSTS-275 — `test_composicao_para_varias_contas_gera_posts_irmaos_independentes`: conta principal + 1 extra → 2 posts; o da conta extra tem `sibling_group_id` = id do principal, status `draft` e 1 mídia. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:198-219

### tests/Feature/Posts/CalendarTest.php

- [x] POSTS-276 — `test_post_das_21h_utc_cai_no_dia_anterior_no_fuso_do_cliente`: 02/04 00:30 UTC agrupa em `2026-04-01` (não em 02). — fonte: tests/Feature/Posts/CalendarTest.php:33-50
- [x] POSTS-277 — `test_arrastar_reagenda_preservando_o_horario`: 10/04 21:00 UTC (18:00 local) solto em 17/04 → "17/04/2026 18:00" e `2026-04-17 21:00:00` UTC. — fonte: tests/Feature/Posts/CalendarTest.php:52-67
- [x] POSTS-278 — `test_post_publicado_nao_se_move_e_o_calendario_explica`: `feedback` contém "não pode ser reagendado" e a data não muda. — fonte: tests/Feature/Posts/CalendarTest.php:69-81
- [x] POSTS-279 — `test_calendario_filtra_por_status_e_por_tipo`: maio com 2 Reels e 1 publicado → 3; tipo Reel → 2; status publicado → 1. — fonte: tests/Feature/Posts/CalendarTest.php:83-106
- [x] POSTS-280 — `test_grade_de_feed_mostra_somente_o_que_ja_foi_publicado`: 1 publicado e 2 rascunhos → grade com 1. — fonte: tests/Feature/Posts/CalendarTest.php:108-117
- [x] POSTS-281 — `test_visao_da_agencia_sem_cliente_agrega_todos_os_acessiveis`: gestor vinculado a 2 clientes, sem cliente escolhido → 2 posts de junho. — fonte: tests/Feature/Posts/CalendarTest.php:119-133
- [x] POSTS-282 — `test_calendario_nao_mostra_post_de_cliente_alheio`: 3 posts de cliente não vinculado → 0. — fonte: tests/Feature/Posts/CalendarTest.php:135-143

### tests/Feature/Posts/Phase2PagesTest.php

- [x] POSTS-283 (corrigido) — `test_paginas_da_fase_2_renderizam`: para o gestor, `/painel/calendario` (200, "Calendário"), `/painel/biblioteca` (200, "Biblioteca"; ver lista de mídia), `/painel/tarefas` (200, "Tarefas") e `/painel/posts/novo` (200, "Como vai aparecer") abrem. — fonte: tests/Feature/Posts/Phase2PagesTest.php:33-39
  - **No webapp:** `/painel/posts/novo` (C1), `/painel/biblioteca` (B2), `/painel/calendario` (C2) e `/painel/tarefas` (C3, "Tarefas", `tests/integration/tasks/pages.test.ts`).
- [x] POSTS-284 — `test_menu_nao_marca_mais_calendario_biblioteca_e_tarefas_como_em_breve`: o painel tem os links de calendário e tarefas (entre outros) e nenhuma ocorrência de "em breve" (ver CLIENTES-259). — fonte: tests/Feature/Posts/Phase2PagesTest.php:41-51
  - **No webapp:** o menu tem os links (calendário, aprovações, biblioteca, tarefas, relatórios e os novos campanhas e briefings) e nenhum "em breve" (`tests/e2e/planejamento.spec.ts`).
- [x] POSTS-285 — `test_criador_nao_pode_abrir_o_editor_de_post_alheio`: criador do cliente A abrindo `/painel/posts/{ulid}/editar` de post do cliente B → 403. — fonte: tests/Feature/Posts/Phase2PagesTest.php:53-63
  - **No webapp:** `tests/integration/posts/pages.test.ts` e `post-lifecycle.test.ts` (criador de outro cliente → 403), do passo C1.
- [x] POSTS-286 — `test_quadro_de_tarefas_move_entre_colunas`: `move` de `todo` para `doing` grava `doing`. — fonte: tests/Feature/Posts/Phase2PagesTest.php:65-76
  - **No webapp:** `tests/integration/tasks/tasks.test.ts` (de "A fazer" para "Em andamento") e e2e arrastando.
- [x] POSTS-287 — `test_tarefa_concluida_recebe_data_de_conclusao`: mover para `done` preenche `completed_at`. — fonte: tests/Feature/Posts/Phase2PagesTest.php:78-89
  - **No webapp:** `tests/integration/tasks/tasks.test.ts` (entrar em "Concluída" grava `completed_at`; sair limpa) e e2e pelo menu.
- [x] POSTS-288 — `test_filtro_minhas_tarefas_esconde_as_dos_outros`: 1 minha e 2 de colega → 3 no quadro; com "Só as minhas" → 1. — fonte: tests/Feature/Posts/Phase2PagesTest.php:91-108
  - **No webapp:** `tests/integration/tasks/tasks.test.ts` (3 no quadro; com `?mine=1`, 1) e e2e.
- [x] POSTS-289 — `test_quadro_de_tarefas_nao_vaza_entre_clientes`: 4 tarefas de cliente alheio → quadro agregado com 0 (ver AUTH-288). — fonte: tests/Feature/Posts/Phase2PagesTest.php:110-119
  - **No webapp:** `tests/integration/tasks/tasks.test.ts` (tarefas de cliente alheio nunca aparecem no quadro agregado).

### tests/Unit/Domain/PostStatusTransitionTest.php

- [x] POSTS-290 — `test_o_caminho_feliz_completo_e_permitido`: draft → in_review → awaiting_client → approved → scheduled → publishing → published, cada passo permitido. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:18-36
- [x] POSTS-291 — `test_rascunho_nao_pula_direto_para_publicando`: draft → publishing lança `InvalidStateTransition`. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:38-43
- [x] POSTS-292 — `test_publicado_e_terminal`: published é terminal, sem transições; published → draft lança. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:45-53
- [x] POSTS-293 — `test_falha_volta_para_publicando_no_retry`: publishing → failed e failed → publishing permitidos. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:55-59
- [x] POSTS-294 — `test_editar_post_aprovado_devolve_para_o_cliente`: approved → awaiting_client e scheduled → awaiting_client permitidos. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:61-65
- [x] POSTS-295 — `test_post_publicado_nao_se_move_no_calendario`: published e publishing não se movem; scheduled se move. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:67-72
- [x] POSTS-296 — `test_model_recusa_transicao_ilegal` e `test_model_aceita_transicao_legal`: `Post::transitionTo(published)` a partir de draft lança; draft → in_review muda o status. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:74-92
  - **No webapp:** `transitionPost` (teste de integração).
- [x] POSTS-297 — `test_nenhum_estado_transiciona_para_si_mesmo`: nenhum estado lista a si mesmo. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:94-103

### Testes de outros arquivos que exercitam este subsistema

- [x] POSTS-298 (corrigido) — `DisplayTest::test_converte_utc_para_o_fuso_de_brasilia_na_exibicao`: `2026-03-15 21:00:00` UTC exibido em `America/Sao_Paulo` → "15/03/2026 18:00". — fonte: tests/Unit/Domain/DisplayTest.php:14-19
- [x] POSTS-334 — `DisplayTest::test_texto_auxiliar_mostra_local_e_utc_lado_a_lado`: o mesmo instante → "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC". — fonte: tests/Unit/Domain/DisplayTest.php:21-29
- [x] POSTS-335 — `DisplayTest::test_data_digitada_no_fuso_do_cliente_e_gravada_em_utc`: `Display::toUtc('2026-03-15 18:00', 'America/Sao_Paulo')` devolve data no fuso `UTC` igual a `2026-03-15 21:00:00`. — fonte: tests/Unit/Domain/DisplayTest.php:31-37
  - **No webapp:** o texto é o do `datetime-local` ("2026-03-15T18:00"); com espaço no lugar do "T" é recusado (POSTS-333).
- [x] POSTS-336 — `DisplayTest::test_valor_nulo_vira_travessao_em_vez_de_erro`: `Display::datetime(null)` e `display_datetime(null)` → "—". — fonte: tests/Unit/Domain/DisplayTest.php:39-43
- [x] POSTS-337 — `DisplayTest::test_a_aplicacao_roda_em_utc`: `config('app.timezone')` = `UTC`. No webapp, o equivalente é o servidor gravar e calcular em UTC qualquer que seja o `TZ` da máquina (os testes rodam com `TZ=America/Manaus`, ARQUITETURA §14). — fonte: tests/Unit/Domain/DisplayTest.php:45-48
  - **No webapp:** os testes rodam com `TZ=America/Manaus` e gravam/calculam em UTC.
- [x] POSTS-299 — `ReportsTest::test_melhor_horario_so_existe_com_trinta_posts_medidos`: com 29 posts medidos → vazio; com 31 (29 às 21:00 UTC com 8,0% e 2 às 12:00 UTC com 1,0%) → 1º horário 18 (8.0), 2º horário 9; o composer mostra "Melhores horários desta conta" e "18h". — fonte: tests/Feature/Reports/ReportsTest.php:125-154
  - **No webapp:** com a frase "indisponível" e quantos faltam abaixo de 30.
- [x] POSTS-300 — `MagicLinkApprovalTest::test_editar_o_post_derruba_o_link_ja_enviado`: depois de emitir o link, UpdatePost com legenda nova → a página do link diz "não está mais válido" e decidir responde 410. — fonte: tests/Feature/Approvals/MagicLinkApprovalTest.php:140-159
- [x] POSTS-301 — `TenantIsolationTest`: aprovador do cliente A recebe 403 no post do cliente B pelo portal e 200 no próprio; com 3 posts em A, 5 em B e 2 tarefas em B, criador de A conta 3 posts e 0 tarefas; usuário sem vínculo não vê posts; o escopo só é suspenso explicitamente (`withoutRestriction`). — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:38-56, 80-103, 123-135
  - **No webapp:** as contagens por cliente (posts no calendário, C2; tarefas no quadro, C3), o usuário sem vínculo e o portal (403 no post de outro cliente, 200 no próprio, D2) estão testados; o escopo só é suspenso pelo contexto de sistema explícito (`systemContext()`).
- [x] POSTS-302 — `InternalCommentVisibilityTest::test_cliente_nao_ve_comentario_interno_na_tela_do_post`: o gestor vê o comentário interno em `/painel/posts/{ulid}`; o aprovador não o vê no portal. — fonte: tests/Feature/Tenancy/InternalCommentVisibilityTest.php:19-49
  - **No webapp:** o gestor vê o interno com o selo na página do post do painel; o aprovador não o vê em "Post para revisão" nem na fila do portal, nem pelo link mágico (integração e e2e).
- [x] POSTS-303 — `DashboardRenderingTest::test_criador_nao_publica_nem_aprova`: criador pode `update` no post, não pode `publish` nem `decide`. — fonte: tests/Feature/DashboardRenderingTest.php:94-102
- [x] POSTS-304 — `PolicyCoverageTest`: Post, PostVersion, PostMedia, Task, Campaign, Brief, CalendarEvent e HashtagSet têm policy com viewAny/view/create/update/delete (ver AUTH-135). — fonte: tests/Feature/PolicyCoverageTest.php:21-49

## Itens acrescentados pela revisão

### Composer e envio para aprovação

- [x] POSTS-305 — "Enviar para aprovação" **sem data** de agendamento é permitido (data vazia não entra nos bloqueios). O post aprovado sem `scheduled_at` nunca é publicado (`due` exige data), não aparece em mês, semana nem lista (POSTS-238) e, portanto, não pode ser arrastado; pôr a data pelo composer muda o "conteúdo relevante" e devolve o post ao cliente (POSTS-051). Com data, a comparação é com o instante atual (`isPast()`) e o campo só tem minutos: escolher o minuto corrente já bloqueia com "A data de agendamento já passou."; reabrir para edição um post cuja data já passou mostra o bloco de bloqueios mesmo sem intenção de enviar. — fonte: app/Livewire/Posts/PostComposer.php:238-246; app/Models/Post.php:186-192; app/Livewire/Calendar/EditorialCalendar.php:147, 162; app/Actions/Posts/UpdatePost.php:66-83
  - **No webapp:** igual: data vazia não bloqueia; a comparação é com o instante atual.
- [x] POSTS-306 — Com contas extras marcadas, "Enviar para aprovação" num post novo cria os irmãos (POSTS-078) mas envia **só o principal**: os irmãos ficam `draft`, sem pedido nem link, e os bloqueios (Story em conta Creator etc.) só olham a conta principal — a conta de um irmão nunca é validada. — fonte: app/Livewire/Posts/PostComposer.php:343-372, 398-403, 425-448
  - **No webapp:** igual (os irmãos nascem rascunho e só o principal vai ao cliente; teste).
- [x] POSTS-307 — Hashtags e menções do **primeiro comentário** não entram nos contadores nem nos bloqueios (só a legenda é contada), embora o placeholder sugira pôr ali o bloco de hashtags. O único limite do primeiro comentário é a validação de 2200 caracteres do salvamento, que não está na lista de bloqueios: com mais de 2200, "Enviar para aprovação" fica habilitado e o clique falha na validação sem mensagem visível (POSTS-220); o autosave também deixa de salvar em silêncio. — fonte: app/Livewire/Posts/PostComposer.php:135-151, 192-255, 319-331, 351, 379; resources/views/livewire/posts/post-composer.blade.php:140-144
  - **No webapp:** igual nos contadores; o limite de 2.200 do primeiro comentário tem `maxLength` e mensagem no campo.
- [x] POSTS-308 — Editar um post `awaiting_client` (inclusive pelo autosave) ou arrastá-lo no calendário incrementa `current_version` e torna obsoleto o link mágico já enviado ao cliente (POSTS-052) **sem aviso**: o alerta da tela de edição só existe para aprovado/agendado (POSTS-143), nenhum e-mail novo sai, o pedido pendente continua preso à versão anterior (`approvals.post_version`) e quem abrir o link vê "não está mais válido" até alguém clicar "Enviar para aprovação" de novo. — fonte: app/Actions/Posts/UpdatePost.php:41-60; app/Actions/Posts/ReschedulePost.php:38-47; app/Models/ApprovalLink.php:98-104; app/Actions/Approvals/RequestApproval.php:29-36; resources/views/agency/posts/edit.blade.php:6-15
  - **No webapp:** divergência: o composer avisa no post aguardando o cliente ("Este post está aguardando o cliente. Qualquer alteração cria uma versão nova e invalida os links de aprovação já enviados: depois de alterar, clique em "Enviar para aprovação" para mandar links novos."); quem abre o link antigo lê "O post foi alterado depois que este link foi enviado." e o pedido novo sai pelo botão. Arrastar no calendário continua sem aviso (a tela do calendário não tem onde dizer; o link antigo explica). Um composer aberto antes de um envio (outra aba, ou outra pessoa que clicou "Enviar ao cliente"), inclusive do reenvio da mesma versão, recebe 409 no salvamento seguinte em vez de criar a versão nova e tornar obsoletos os links que acabaram de sair (B-08, POSTS-331).
- [x] POSTS-309 — Post `failed` (falha transitória) de cliente com aprovação: editar o conteúdo (composer/autosave) ou arrastá-lo no calendário incrementa `current_version` sem mudar status nem `approved_version`; o despachante passa a pulá-lo em toda execução ("versão atual difere da aprovada") e não há caminho na tela para reaprovar — "Enviar para aprovação" a partir de `failed` lança `InvalidStateTransition` (POSTS-224). O post fica preso em "Falhou". — fonte: app/Actions/Posts/UpdatePost.php:47-60, 85-91; app/Actions/Posts/ReschedulePost.php:38-47; app/Console/Commands/DispatchDuePosts.php:47-54; app/Support/Enums/PostStatus.php:70
  - **No webapp:** divergência intencional: volta para rascunho (aprovação pendente, falha zerada).
- [x] POSTS-310 — Rascunhos órfãos: toda abertura de `/painel/posts/novo` que fica 20 s aberta cria um post pelo autosave (vazio, se nada foi preenchido); recarregar a página ou trocar o cliente no seletor depois disso abre um composer novo e deixa o rascunho anterior para trás — a nota "Trocar o cliente recomeça o rascunho" não apaga nada, e não há exclusão de post em nenhuma tela. — fonte: app/Livewire/Posts/PostComposer.php:318-331, 398-403; resources/views/agency/posts/create.blade.php:6-22; app/Policies/PostPolicy.php:38-42
  - **No webapp:** divergência: composer vazio não cria post e, criado o rascunho, o endereço vira o da edição (recarregar não cria outro).
- [x] POSTS-311 — Aplicar conjunto de hashtags: o `trim` apara também o início da legenda existente; aplicar o mesmo conjunto duas vezes duplica as hashtags (sem deduplicar nem respeitar o limite de 30 — só o contador e o bloqueio acusam); conjunto com lista vazia só apara a legenda. `HashtagSet::find` roda sob o escopo de tenant mas **não** filtra pelo cliente do composer: o id de um conjunto de outro cliente acessível (chamada forjada) é aplicado. — fonte: app/Livewire/Posts/PostComposer.php:307-316; app/Models/HashtagSet.php:43-46
  - **No webapp:** divergência: sem duplicar e sem aparar o começo; os conjuntos já vêm filtrados pelo cliente do post.
- [x] POSTS-312 — Rótulo de conta `SocialAccount::handle()` — usado no seletor "Conta" e nas caixas de "Publicar também em" do composer, no filtro de conta e na lista do calendário e no campo "Conta" da página do post: "@{username}", senão `display_name`, senão "conta". No seletor do composer o tipo vem depois de " · " e fica vazio quando `account_type` é nulo ("@x · "). O preview usa outra regra (POSTS-180). — fonte: app/Models/SocialAccount.php:149-152; resources/views/livewire/posts/post-composer.blade.php:40, 58; resources/views/livewire/calendar/editorial-calendar.blade.php:53; resources/views/livewire/calendar/partials/lista.blade.php:24; resources/views/agency/posts/show.blade.php:30
- [x] POSTS-313 — As setas da mídia usam o índice da lista **filtrada** (`selectedMedia`, sem as mídias não encontradas) e o aplicam a `mediaIds`: com uma mídia excluída ainda na lista (POSTS-245), "←"/"→" movem o item errado ("✕" usa o id e remove o certo). `toggleMedia` compara o máximo com `mediaIds` (contando as excluídas), enquanto o contador "{n}/{máximo}" conta só as encontradas. — fonte: resources/views/livewire/posts/post-composer.blade.php:71, 79-89; app/Livewire/Posts/PostComposer.php:119-133, 283, 297-305
  - **No webapp:** a lista do composer só tem mídias encontradas, e as setas e o ✕ agem sobre ela.
- [x] POSTS-314 — O autosave usa `wire:poll.20s` sem `.keep-alive`: com a aba em segundo plano o Livewire 3 reduz a frequência do polling (comportamento do framework), então "a cada 20 s" só vale com a aba visível. — fonte: resources/views/livewire/posts/post-composer.blade.php:7
  - **No webapp:** temporizador de 20 s com a aba visível; em segundo plano o navegador pode espaçar.

### Calendário e quadro

- [x] POSTS-315 — `anchor` vindo da URL vai direto para `Carbon::parse`: aceita qualquer texto que o PHP entenda ("next monday", "2026-03", "+1 week") e, com texto que ele não entende, a tela do calendário quebra (exceção, erro 500). `status` e `type` fora dos enums não dão erro: filtram por um valor inexistente e mostram o estado vazio. — fonte: app/Livewire/Calendar/EditorialCalendar.php:31-48, 72-75, 141-142; resources/views/livewire/calendar/editorial-calendar.blade.php:4
  - **No webapp:** divergência: âncora que não é `AAAA-MM-DD` de uma data que existe (de 1900 a 9998) vira hoje; status e tipo fora dos enums viram "todos" (nada de filtrar por um valor inexistente).
- [x] POSTS-316 — Estados da tela do calendário: mês/semana no desktop sem nenhum post **não** têm estado vazio (só a grade de dias); no celular a visão padrão (`mes`) vira a lista, mas a aba ativa "Mês" está escondida, então nenhuma aba visível aparece selecionada; na grade, "←", "Hoje" e "→" mudam a âncora sem mudar nada na tela (o rótulo segue "Últimos 6 meses"); o `feedback` do arrastar não tem botão de fechar e continua na tela ao navegar, trocar de visão ou filtrar, até o próximo arrastar. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:10-32, 68-110, 117-143; app/Livewire/Calendar/EditorialCalendar.php:79-98, 110, 128, 145-147; resources/views/components/alert.blade.php
  - **No webapp:** divergência: Mês e Semana no desktop têm o estado vazio; no celular as quatro visões aparecem, com a ativa marcada; as setas e "Hoje" andam pela Grade; o retorno tem "Fechar aviso" e some ao navegar, trocar de visão ou filtrar.
- [x] POSTS-317 — Cortes de texto com `Str::limit` (chip do mês/semana em 22, lista em 60, `feedback` do arrastar em 30): texto que cabe sai inteiro; o que passa é cortado por **largura de exibição** (`mb_strwidth`/`mb_strimwidth`: caracteres de largura dupla — CJK e, conforme a tabela do mbstring, emojis — contam 2), com os espaços finais aparados antes de acrescentar "..." (três pontos, não o caractere de reticências) (comportamento do framework). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:98; resources/views/livewire/calendar/partials/lista.blade.php:20; app/Livewire/Calendar/EditorialCalendar.php:216
  - **No webapp:** `limitText` (largura de exibição, "..."), chip em 22, Lista em 60, retorno em 30; o chip ainda corta pelo CSS quando não cabe. Divergência intencional do `?:` do PHP na escolha do texto: a legenda "0" é mostrada como legenda (no Laravel o PHP a tratava como falsa e mostrava o rótulo do tipo ou "Sem legenda") e a legenda só de espaços conta como vazia (no Laravel o chip saía em branco); o composer já grava só espaços como sem legenda, então só dado importado chega assim.
- [x] POSTS-318 — Soltar num dia do calendário ou numa coluna do quadro algo que não é um chip/cartão da página (arquivo ou texto arrastado de fora) chama `reschedule`/`move` com `arrastando = null` num parâmetro inteiro (erro do componente, sem mensagem amigável); `move(taskId, destino)` com destino fora de `TaskStatus` lança `ValueError` (`TaskStatus::from`). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:85; resources/views/livewire/tasks/task-board.blade.php:54; app/Livewire/Calendar/EditorialCalendar.php:202; app/Livewire/Tasks/TaskBoard.php:80-85
  - **No webapp:** calendário (C2) e quadro (C3): só os puxadores registrados no `@dnd-kit` soltam (arquivo ou texto arrastado de fora não chama nada) e a Server Action valida o que recebe (coluna fora do enum → mensagem, nunca erro).
- [x] POSTS-319 — A coluna "Concluída" acumula todas as tarefas concluídas para sempre (sem limite, paginação, arquivamento ou recorte de período), e o quadro agregado carrega numa consulta só todas as tarefas de todos os clientes acessíveis. — fonte: app/Livewire/Tasks/TaskBoard.php:48-68
  - **No webapp:** igual: sem limite nem recorte de período (a coluna "Concluída" acumula todas; decisão registrada na ARQUITETURA §20).
- [x] POSTS-320 — Nova tarefa: o campo "Título" tem `required` no HTML, então o navegador barra o título vazio antes do servidor; só um título feito apenas de espaços chega ao componente e recebe o erro `required` do framework (que apara o texto antes de checar). — fonte: resources/views/livewire/tasks/task-board.blade.php:19-20; app/Livewire/Tasks/TaskBoard.php:92-96
  - **No webapp:** divergência: o formulário usa `noValidate`, como os demais; título vazio ou só de espaços chega ao servidor e recebe "Informe o título da tarefa." em pt-BR abaixo do campo.

### Página do post e listas de clientes

- [x] POSTS-321 — "Conversa" lista os comentários do mais recente para o mais antigo (`latest()`), com o corpo **sem** preservar quebras de linha (ao contrário da legenda) e sem indicar a versão de cada comentário — a coluna `comments.post_version` existe, mas a tela não a mostra, apesar do texto do estado vazio ("presos à versão do post"). — fonte: app/Models/Post.php:142-145; resources/views/agency/posts/show.blade.php:51-66; database/migrations/2026_09_14_190600_create_comments_table.php:23
  - **No webapp:** divergência: com a versão do comentário e as quebras de linha.
- [x] POSTS-322 — As listas de clientes de "Novo post", Calendário e Tarefas (e o cliente padrão do novo post, o primeiro por nome) incluem clientes de qualquer status — "Pausado" e "Encerrado" também —, então é possível criar post e tarefa para cliente encerrado; só os clientes excluídos (soft delete) ficam de fora. — fonte: app/Http/Controllers/Agency/PostEditorController.php:21-30; app/Http/Controllers/Agency/CalendarController.php:19; app/Http/Controllers/Agency/TaskController.php:19; app/Support/Enums/ClientStatus.php:7-20
  - **No webapp:** Novo post (C1), calendário (C2) e tarefas (C3): pausados e encerrados aparecem e aceitam post e tarefa; os arquivados (soft delete) não. Teste de tarefa para cliente Pausado e Encerrado em `tests/integration/tasks/tasks.test.ts`.

### Revisão por testes e telas

- [x] POSTS-338 — Consequência de POSTS-244/MIDIA-256: **nenhum caminho de tela adiciona mídia a um post**. No composer, o único elemento que chama `toggleMedia` é o "✕" de uma mídia já escolhida; a biblioteca aberta por "Escolher da biblioteca" recebe `:selected="$mediaIds"` só na montagem, marca a escolha dentro de si e emite `midia-selecionada`, que ninguém ouve. Todo post criado pela tela fica com o bloqueio "Adicione ao menos uma mídia: o Instagram não publica post só com texto." e com "Enviar para aprovação" desabilitado: no Laravel só chegam ao cliente posts cuja mídia veio do seed, de importação ou de teste (os testes chamam `toggleMedia` direto). No webapp, escolher na biblioteca precisa de fato pôr a mídia no post (com o máximo do tipo de POSTS-068/POSTS-132 e a ordem de escolha), e esse é o fluxo central do e2e "compor post" (Adaptação 16). — fonte: resources/views/livewire/posts/post-composer.blade.php:79-104; resources/views/livewire/media/media-library.blade.php:47-52; app/Livewire/Media/MediaLibrary.php:47-52, 83-95; app/Livewire/Posts/PostComposer.php:272-295; tests/Feature/Posts/ComposerAcceptanceTest.php:52-54
  - **No webapp:** escolher na biblioteca (ou enviar ali) põe a mídia no post; é o fluxo central do e2e `posts.spec.ts`.
- [x] POSTS-339 — **Segundos em `scheduled_at` contam como mudança de conteúdo.** "Agendar para" (`datetime-local`) só tem minutos: a edição carrega `Y-m-d\TH:i` e o salvamento grava `:00`. Se o valor gravado tem segundos ≠ 0, o primeiro autosave depois de abrir `/painel/posts/{ulid}/editar` — sem a pessoa tocar em nada — muda `scheduled_at`, o "conteúdo relevante" difere e nasce a versão "Conteúdo alterado" com autor = quem abriu; num post `approved`/`scheduled` isso o devolve ao cliente, anula a aprovação e revoga os links (POSTS-051); num `failed` com aprovação, o prende (POSTS-309). Soltar no calendário no mesmo dia faz o mesmo (ReschedulePost recebe a hora com `setTime(H, i)`, segundos zerados) e grava "Reagendado de {data} para {a mesma data}". No Laravel há segundos em `SchedulePostAfterApproval` (`scheduled_at = now()` ao aprovar post sem data com publicação automática), no post "falhou" do `DemoSeeder` (`now()->subDay()`) e na `PostFactory` (`now()->addDays(n)`); no Postgres (`timestamptz` com microssegundos) qualquer `new Date()` gravado traz frações. O webapp deve truncar `scheduled_at` ao minuto em toda gravação (ou comparar no minuto) e registrar a decisão. — fonte: app/Livewire/Posts/PostComposer.php:81-83, 318-331, 393; app/Actions/Posts/UpdatePost.php:66-83; app/Actions/Posts/ReschedulePost.php:29-36; app/Livewire/Calendar/EditorialCalendar.php:207-212; app/Actions/Approvals/SchedulePostAfterApproval.php:24-27; database/seeders/DemoSeeder.php:161-165; database/factories/PostFactory.php:27
  - **No webapp:** feito como pedido: gravada no minuto e comparada no minuto.
- [x] POSTS-340 — **Post com falha definitiva não volta à fila por nenhuma tela.** Falha permanente ou tentativas esgotadas grava `last_error_is_permanent = true` e `next_attempt_at = null`; as mensagens ("… e reagende o post.", "Corrija e reagende o post.", INSTAGRAM-147 a 153) e o e-mail ("Depois de corrigir a causa, reagende o post no painel para que ele volte para a fila.", APROVACAO-166) mandam reagendar, mas arrastar no calendário só troca `scheduled_at` e incrementa a versão: o status continua `failed` e `last_error_is_permanent`, `next_attempt_at`, `publish_attempts` e `last_error` ficam como estavam — `retryDue` exclui falha permanente e `due` só pega `approved`/`scheduled`. Editar no composer também não mexe no status de `failed`, e "Enviar para aprovação" a partir de `failed` lança `InvalidStateTransition` (POSTS-224). Na falha transitória de cliente `not_required`, reagendar para o futuro só "funciona" porque `retryDue` espera `scheduled_at` e `next_attempt_at` vencerem, sem zerar `publish_attempts`. No webapp, reagendar/editar um `failed` precisa de regra explícita de volta à fila (ex.: `failed → scheduled`/`approved` zerando tentativas e erro, respeitando a aprovação da versão), a registrar. — fonte: app/Services/Publishing/PublishFailureHandler.php:50-80; app/Models/Post.php:186-225; app/Actions/Posts/ReschedulePost.php:29-47; app/Actions/Posts/UpdatePost.php:85-91; resources/views/mail/post-publish-failed.blade.php:16; app/Support/Enums/PostStatus.php:70
  - **No webapp:** regra registrada (ARQUITETURA §18): reagendar "Falhou" para uma data → "Agendado" com a aprovação valendo (ou sem aprovação exigida), zerando tentativas e erro; sem ela → rascunho. Editar o conteúdo de "Falhou" com aprovação → rascunho.
- [x] POSTS-341 — Posts irmãos copiam o conteúdo do **primeiro salvamento** do principal — em geral o autosave 20 s depois de abrir o composer, com o que estiver preenchido (às vezes sem legenda, mídia nem data) — e nada que se edita depois chega a eles: o composer só guarda o principal (`$this->post`), e a replicação roda uma vez, na criação. Os irmãos ficam como rascunhos com o conteúdo daquele instante, aparecem só em listagens (calendário, se tiverem data; página do cliente) e só são editáveis pela URL de edição digitada (POSTS-241). — fonte: app/Livewire/Posts/PostComposer.php:398-403, 425-448; resources/views/livewire/posts/post-composer.blade.php:7, 46
  - **No webapp:** divergência: os irmãos copiam o conteúdo do "Salvar rascunho".
- [x] POSTS-342 — Cada tick do autosave (e cada "Salvar rascunho") de post com mídia, **mesmo sem mudança**, apaga e recria todas as linhas de `post_media` (ids e `created_at` novos; ver POSTS-243), porque UpdatePost sincroniza sempre que a lista não é vazia; `post_versions` não muda e `posts.updated_at` só muda se algum atributo ficou diferente (ex.: `created_by` de outro usuário, POSTS-216). O indicador "salvo automaticamente às {HH:MM:SS}" é renovado a cada tick com sucesso, ainda que nada tenha mudado, e mantém a hora do último sucesso quando os ticks seguintes falham (sem aviso). Toda requisição do componente (tick, tecla na legenda após 400 ms, troca de campo) recalcula bloqueios, avisos do validador de mídia e melhores horários (que carrega todos os posts publicados da conta). — fonte: app/Actions/Posts/UpdatePost.php:32-39; app/Actions/Posts/SyncPostMedia.php:38-53; app/Livewire/Posts/PostComposer.php:166-176, 192-268, 318-331
  - **No webapp:** divergência: só salva com mudança; a mesma lista de mídia não recria as linhas; o erro aparece.
- [x] POSTS-343 — A página do post não tem formulário de comentário: a "Conversa" só lista. Comentários de post nascem apenas na fila de Aprovações da agência (interno ou não, até 2000 caracteres, preso à `current_version`) e na nota da decisão do cliente; o estado vazio ("Comentários internos e do cliente aparecem aqui…") não diz onde comentar. — fonte: resources/views/agency/posts/show.blade.php:46-67; app/Livewire/Approvals/ApprovalQueue.php:189-210; app/Actions/Approvals/DecideApproval.php:73-84
  - **No webapp:** divergência (passo D1): a página do post ganhou o formulário de comentário (até 2000, "Interno — o cliente não vê" só com `comments.internal`) e o estado vazio diz onde comentar.
- [x] POSTS-344 — Na tela de edição, o alerta de post aprovado/agendado (POSTS-143) é decidido no carregamento da página, fora do componente: depois que o primeiro autosave com mudança devolve o post ao cliente, o alerta continua dizendo "Este post já foi aprovado…". O composer em si não mostra status, `approval_status` nem número da versão, então quem edita não vê que o post mudou de estado (só ao navegar para a página do post). — fonte: resources/views/agency/posts/edit.blade.php:6-17; resources/views/livewire/posts/post-composer.blade.php:1-198
  - **No webapp:** divergência: o composer mostra situação, aprovação e versão, e o aviso acompanha a situação.
- [x] POSTS-345 — Mover tarefa e reagendar post dependem só de arrastar e soltar HTML5 (`draggable` + `@dragstart`/`@drop` do Alpine): não há botão, menu nem atalho de teclado. No quadro de tarefas isso vale também abaixo de 768 px (colunas empilhadas, arrastar por toque depende do navegador) e para quem usa teclado; no calendário, ver POSTS-239. Dias fora do mês (esmaecidos) também aceitam soltar. As abas de visão têm `role="tab"` em `role="tablist"`, mas sem `tabpanel`/`aria-controls` e sem `aria-selected="false"` nas inativas. No webapp, @dnd-kit com sensores de teclado e toque (Adaptação 3) e uma alternativa sem arrastar. — fonte: resources/views/livewire/tasks/task-board.blade.php:51-84; resources/views/livewire/calendar/editorial-calendar.blade.php:17-27, 84-96
  - **No webapp:** calendário (C2) e quadro (C3): `@dnd-kit` com mouse, caneta e toque pelo puxador e o menu ("Reagendar", "Mover tarefa") como alternativa de teclado e leitor de tela; sem o `KeyboardSensor` (o Enter/Espaço do puxador abre o menu); colunas empilhadas no celular também aceitam soltar (e2e com toques de verdade).
- [x] POSTS-346 — Fidelidade do preview: para "Vídeo no feed" o preview desenha o cartão quadrado do feed, mas o motor publica `feed_video` como `REELS` (INSTAGRAM-076); o Reel sem mídia mostra só a moldura escura (o feed mostra "sem mídia"); o preview usa sempre a miniatura (`thumbUrl`) da primeira mídia, também para vídeo; o carrossel mostra só o primeiro item (selo "1/{n}" e pontinhos sem navegação). — fonte: resources/views/partials/instagram-preview.blade.php:12-81; app/Services/Publishing/MediaContainerBuilder.php:35-40
  - **No webapp:** divergência: "Vídeo no feed" na moldura do Reel, setas no carrossel (na ponta, a seta fica indisponível e focável: quem chega ao último item pelo teclado continua nela; e2e em `posts.spec.ts`), "sem mídia" no Reel.
- [x] POSTS-347 — Estado do composer que a tela não deixa ver: o "Primeiro comentário" fica oculto para Story, mas o texto digitado antes continua no estado e é gravado (e versionado) — sem campo visível para apagá-lo; "Salvar rascunho" não devolve o post a `draft` em nenhum status (só salva; num aprovado/agendado com mudança, o devolve ao cliente, POSTS-051); a sugestão de melhores horários é só texto (não preenche o campo) e usa todo o histórico publicado da conta, sem recorte de período nem de dia da semana. — fonte: resources/views/livewire/posts/post-composer.blade.php:140-144, 154-159, 178; app/Livewire/Posts/PostComposer.php:333-341, 386-396; app/Services/Metrics/MetricsSummary.php:91-117
  - **No webapp:** igual (o primeiro comentário da Story fica guardado num campo oculto; "Salvar rascunho" não muda status; sugestão só texto).
- [x] POSTS-348 — Ordenações deste subsistema e o que muda no Postgres: clientes dos seletores de Novo post/Calendário/Tarefas — e o **cliente padrão do novo post**, o primeiro da lista — por `name`; contas por `username`; conjuntos de hashtags e responsáveis por `name`. No Laravel seguem a collation `utf8mb4_unicode_ci` (sem diferenciar maiúsculas nem acentos, CLIENTES-189); com a collation padrão do Postgres a ordem, e portanto o cliente padrão, pode mudar. Com NULL: campanhas por `starts_at` decrescente põem as sem data por último no MySQL e primeiro no Postgres; contas sem `username` vêm primeiro no MySQL e por último no Postgres. Nenhuma dessas ordens tem desempate (posts do mesmo minuto no calendário, tarefas com o mesmo prazo, nomes iguais). O webapp deve fixar `NULLS FIRST/LAST`, a comparação sem maiúsculas/acentos e um desempate (ex.: `id`), para a tela e os testes serem determinísticos. — fonte: app/Http/Controllers/Agency/PostEditorController.php:21-30; app/Http/Controllers/Agency/CalendarController.php:19; app/Http/Controllers/Agency/TaskController.php:19; app/Livewire/Posts/PostComposer.php:104, 110, 116; app/Livewire/Calendar/EditorialCalendar.php:146-147, 190, 196; app/Livewire/Tasks/TaskBoard.php:55, 77; config/database.php:57
  - **No webapp:** clientes dos seletores, contas, campanhas, conjuntos, responsáveis (ICU) e posts do calendário com o id como desempate; campanhas sem data por último, como no MySQL; contas sem usuário por último (divergência intencional, ver POSTS-061 e POSTS-096); tarefas com `due_at asc nulls last` e id.
- [x] POSTS-349 — Factories do Laravel usadas pelos testes deste subsistema (referência para `tests/helpers/factories.ts`): `PostFactory` — `feed_image`, legenda "{frase} #marketing #conteudo", `scheduled_at` entre +1 e +20 dias (com segundos, POSTS-339), `draft`, `pending`, `current_version` 1; estados `awaitingClient` (`awaiting_client`/`pending`), `approved` (`approved`/`approved`, `approved_version` 1), `published` (`published`/`approved`, `approved_version` 1, `published_at` entre −1 e −20 dias, **mantendo** o `scheduled_at` futuro e sem `external_post_id`) e `failed` (erro permanente "Token da conta expirado. Reconecte a conta para retomar a publicação.", 3 tentativas). `TaskFactory` — título, descrição, prazo entre −5 e +15 dias (parte nasce atrasada), `normal`, `todo`. `CampaignFactory` — início e fim do mês corrente, cor aleatória. `HashtagSetFactory` em POSTS-086. — fonte: database/factories/PostFactory.php:20-70; database/factories/TaskFactory.php:19-29; database/factories/CampaignFactory.php:17-27; database/factories/HashtagSetFactory.php:17-24
  - **No webapp:** factories em `tests/helpers/factories.ts` (`createPost` com os estados, `createTask`, `createCampaign`, `createHashtagSet`, `createPostMetric`).
- [ ] POSTS-350 — `docs/MANUAL.md` do Laravel descreve o que o código não tem (como CLIENTES-186/187): "**Calendário › Novo post** ou, na página do cliente, **Novo post**" (não há esses botões, POSTS-241); "arraste as setas para ordenar" (são botões, POSTS-069); "Preencha o **texto alternativo** de cada imagem" (não há campo, POSTS-243); conta escolhida "se o cliente tem mais de uma conta conectada" (a lista traz todas, POSTS-246); "Reprovado — … corrija e reenvie" (reenviar de `rejected` dá erro, POSTS-224); "Uma tarefa pode apontar para um post ou campanha" (sem campo, POSTS-252); "Campanhas … aparecem no calendário" (só como filtro, POSTS-113); "Calendário: mês, semana, dia e lista" (não há visão dia; há grade) e "Eventos e datas comemorativas ficam numa camada que você liga e desliga" (não existe, POSTS-121); leitor do cliente vê "calendário" no portal (em breve, POSTS-202). O manual do webapp descreve o que o webapp tiver de fato. — fonte: docs/MANUAL.md:22, 50-58, 78, 163-170
- [x] POSTS-351 — Comportamentos deste subsistema **sem teste no Laravel** (o webapp precisa escrever o teste a partir do código, não de um teste existente): "Enviar para aprovação" pelo composer (revisão interna, mensagens de status, redirecionamento), autosave, `applyHashtagSet`, `moveMedia`, `warnings`, criação de tarefa (`TaskBoard::create`/SaveTask), SaveCampaign, `HashtagSet::normalize`, navegação do calendário (`move`, `today`, `periodLabel`, visão semana), conteúdo das páginas do post, de edição (alertas) e do preview por tipo, formatação pt-BR dos melhores horários além de "18h", e o 403 de `/painel/posts/{ulid}` para usuário de outro cliente (só o editor é testado, com criador, POSTS-285). — fonte: tests/Feature/Posts/*.php; tests/Unit/Domain/PostStatusTransitionTest.php; tests/Feature/Reports/ReportsTest.php:125-152
  - **No webapp:** C1: autosave, `applyHashtagSet`, `moveMedia`, `warnings`, `HashtagSet::normalize`, páginas do post e de edição, preview e o 403 do post alheio; C2: navegação do calendário; C3: criação de tarefa (SaveTask) e SaveCampaign; D1: "Enviar para aprovação" pelo composer (revisão interna, mensagens, redirecionamento, bloqueios, criador) com testes de integração, unitários e e2e.

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (sem worker,
fila drenada pelo cron, requisição de ~10 s, Livewire para evitar Node em
produção, MySQL) e como deve ficar no webapp segundo `docs/ARQUITETURA.md`:

1. **Componentes Livewire** (`PostComposer`, `EditorialCalendar`, `TaskBoard`,
   com regra de apresentação e chamadas a Actions) → **React Server Components
   + Server Actions finas + componentes cliente pontuais** (ARQUITETURA §1 e
   §2). As regras ficam nos casos de uso de `src/server/modules/posts`
   (CreatePost, UpdatePost, SyncPostMedia, RecordPostVersion, ReschedulePost,
   envio para aprovação), `calendar`, `tasks` (SaveTask, MoveTask),
   `campaigns` (SaveCampaign) e `briefs`, cada um recebendo `(ctx, input)`,
   validando com zod, autorizando pela policy, em transação e com auditoria do
   post (`activity_log` na forma do spatie). Os bloqueios do composer
   (`blockingIssues`, contadores, corte de 125, rótulos) viram regra pura em
   `src/shared/rules` (usada no cliente para feedback imediato e repetida no
   servidor), com os limites de `src/shared/rules/limits.ts`
   (`PLATFORM_LIMITS`). A máquina de estados já está em
   `src/shared/enums` (`PostStatus.canTransitionTo`) e o status só muda por
   `transitionPost()`.
2. **Autosave por `wire:poll.20s`** (ida e volta ao servidor a cada 20 s com o
   estado inteiro do componente) → temporizador no componente cliente chamando
   uma Server Action a cada **20 s**, mantendo o indicador "salvo
   automaticamente às HH:MM:SS" e a regra "autosave nunca interrompe" (erro
   não derruba a tela). Paridade inclui o que o Laravel faz hoje (cria o
   rascunho no primeiro tick e gera versão por tick com mudança); se o webapp
   mudar isso (ex.: só salvar com alteração, ou não criar post vazio), a
   decisão vai para `docs/ARQUITETURA.md`.
3. **Arrastar com HTML5 + Alpine** (`arrastando`, `@drop`, só desktop) →
   **@dnd-kit** (já instalado para "calendário, ordem do carrossel, kanban de
   tarefas", ARQUITETURA §14), com sensores de ponteiro, toque e teclado. A
   ordem do carrossel, hoje por botões ←/→, pode usar `@dnd-kit/sortable`
   mantendo os botões (acessibilidade). Reagendar no celular (PWA
   mobile-first) não existe no Laravel: oferecer o "menu de ação" é decisão a
   registrar.
4. **Ids inteiros nas ações e no HTML** (`toggleMedia(id)`, `moveMedia`,
   `applyHashtagSet(id)`, `reschedule(postId, …)`, `move(taskId, …)`,
   `arrastando = {id}`, valores dos selects de conta, campanha e responsável,
   `extraAccountIds`, `accountId`/`campaignId` na URL do calendário) →
   **ULID** (CLAUDE.md do webapp: id inteiro nunca sai do servidor).
   `sibling_group_id`, `campaign_id`, `related_*` continuam FKs inteiras no
   banco.
5. **Escopo implícito (`ClientScope`) e 404 nas ações Livewire** → consultas
   com `tenantScope(ctx, tabela.clientId)` explícito nas listagens
   (calendário, quadro, composer); ações que recebem ULID (reagendar, mover
   tarefa, aplicar conjunto, escolher conta/campanha/responsável/mídia)
   carregam o registro **sem** escopo e respondem **403 pela policy**
   (ARQUITETURA §5 e CLAUDE.md), além de conferir que conta, conta extra,
   campanha, responsável e mídia pertencem ao cliente do post/tarefa. O
   teste obrigatório de isolamento vale para `/painel/posts/[ulid]` e
   `/painel/posts/[ulid]/editar`.
6. **Estado em `#[Url]` do Livewire** (`view`, `anchor`, `status`, `type`,
   `accountId`, `campaignId`, `mine`) → `searchParams` da página (assíncronos
   no Next 16) validados com zod: `view ∈ {mes, semana, lista, grade}`
   (inválido → `mes`), `anchor` `AAAA-MM-DD`, `status`/`type` valor do enum ou
   `todos`, conta/campanha por ULID, `mine` booleano. `?cliente={ulid}` segue
   as regras atuais (404 no novo post; ignorado no calendário/tarefas).
7. **Carbon + `translatedFormat` + localidade global** → `src/server/lib/dates`
   (date-fns `ptBR` + `@date-fns/tz`, ARQUITETURA §3 e §14): mesmos formatos
   `dd/MM/yyyy HH:mm`, "horário de Brasília", "{Mês} de {aaaa}", "{dd} {mmm} –
   {dd} {mmm} {aaaa}", "{ddd}, {dd} de {mês}". O início da semana deve ser
   **explícito** (`weekStartsOn: 1`, segunda-feira, como diz o cabeçalho
   "Seg … Dom"), corrigindo a divergência do Carbon com `pt_BR`; registrar a
   decisão. Agrupar por dia, "hoje", ±mês e ±semana sempre no fuso do cliente
   (ou da agência na visão agregada), nunca no fuso da máquina — os testes
   rodam com `TZ=America/Manaus` justamente para pegar isso (ARQUITETURA §14).
8. **MySQL/SQLite** → **PostgreSQL 16** (ARQUITETURA §1 e §3.1): `timestamptz`
   em `scheduled_at`, `published_at`, `due_at`, `starts_at`…; `jsonb` em
   `post_versions.snapshot`, `publish_meta`, `tasks.checklist`,
   `briefs.attachments`, `calendar_events.attendees`, `hashtag_sets.hashtags`;
   colunas de enum como `text` com check (`posts_status_check`,
   `posts_type_check`, `posts_approval_status_check`, `tasks_status_check`,
   `tasks_priority_check`, `briefs_status_check`, `calendar_events_type_check`);
   `string(n)` → `text` com o limite na validação zod (título 255 etc.); a
   ordem do quadro vira `ORDER BY due_at ASC NULLS LAST`. Contagem de
   caracteres por **ponto de código** (`[...texto].length`, equivalente ao
   `mb_strlen`), não `String.length`; regex de hashtag com flag `u`
   (`/(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu`) e de menção ASCII
   (`/(?<![A-Za-z0-9_])@[A-Za-z0-9._]+/g`).
9. **Mensagens de validação do framework em inglês** (sem `lang/` no
   repositório) e erros não exibidos no composer/quadro → schemas zod com
   mensagens pt-BR que dizem o que aconteceu e o que fazer (CLAUDE.md do
   webapp), exibidas junto ao campo; os textos próprios do Laravel são
   mantidos literalmente.
10. **Exceções de domínio sem tratamento** (`InvalidStateTransition`,
    `InvalidArgumentException` de SyncPostMedia, que viram erro 500 no
    Livewire) → `DomainError`/`InvalidStateTransition` de
    `src/shared/errors.ts` convertidos pela Server Action em mensagem pt-BR
    na tela (nunca 500); o feedback de recusa do calendário deve aparecer como
    erro, não como sucesso.
11. **Fila drenada pelo cron em janelas de 45 s** (o e-mail de "Aprovação
    pendente" pode levar até ~1 min para sair) → fila BullMQ `mail` no worker
    permanente (ARQUITETURA §6 e §8); a notificação in-app continua na tabela
    `notifications` e o aprovador também recebe **Web Push** de "post
    aguardando aprovação" (ARQUITETURA §8).
12. **Lock de 15 min, `stuckPublishing` e checagens de container** (existem
    porque a hospedagem mata processos e o cron pode se sobrepor) →
    **mantidos** como estão: ARQUITETURA §6 pede o desenho do Laravel (lock
    pessimista por UPDATE condicional, chave `post:{id}:v{versão}`), agora
    consumidos pelos agendadores `despachar-publicacoes` e `checar-containers`
    do BullMQ (`upsertJobScheduler`) em vez de `Schedule::call`.
13. **Redirecionamento `navigate: true` + flash de sessão (`status`)**
    (corrigido) → `redirect()` do Next após a Server Action com o aviso como
    **chave conhecida na URL** (`?aviso=<chave>`, catálogo `STATUS_NOTICES`
    de `src/shared/routes.ts`; nunca o texto na URL — ARQUITETURA §15),
    mantendo os textos ("Rascunho salvo.", "Enviado para revisão interna.",
    "Pedido aberto. Nenhum aprovador cadastrado: …"). "Enviado para o
    cliente aprovar — {n} e-mail(s) a caminho." precisa do número como
    parâmetro inteiro validado ou de outro mecanismo: decisão a registrar.
    O que fica na mesma tela (feedback do calendário, erros do composer e
    do quadro) volta no estado de retorno da action.
14. **Imagens do composer, calendário e preview por `/midia/{ulid}/miniatura`**
    (sessão do Laravel) → `/api/midia/[ulid]/miniatura` com a policy
    (ARQUITETURA §7; ver MIDIA, Adaptações 15).
15. **Telas que o Laravel não tem** (campanhas, conjuntos de hashtags,
    briefings, eventos, camadas/datas comemorativas no calendário, calendário
    e "Solicitações" no portal) **não fazem parte da paridade**: os módulos
    `campaigns` e `briefs` do webapp começam com schema, enums, policies e os
    casos de uso existentes (SaveCampaign); qualquer tela nova é escopo novo,
    a decidir e registrar.
16. **E2E:** "compor post" é fluxo crítico do Playwright nos projetos celular
    (390 px) e desktop (ARQUITETURA §11). No Laravel o composer só é testado
    por Livewire, sem navegador; no webapp ele precisa funcionar inteiro a
    390 px (preview abaixo do editor, POSTS-169): escolher mídia, ordenar o
    carrossel, ver os bloqueios e enviar para aprovação.
