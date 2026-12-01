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

- [ ] POSTS-001 — Tabela `posts`: `id`, `ulid` (único), `client_id` (FK `clients`, cascade), `social_account_id` (FK, null on delete), `campaign_id` (FK, null on delete), `created_by` (FK `users`, null on delete), `sibling_group_id` (FK para a própria `posts`, null on delete), `type` (string 20), `caption` (text, nulo), `first_comment` (text, nulo), `scheduled_at` e `published_at` (timestamp, nulos, UTC), `status` (string 24, padrão `draft`), `approval_status` (string 24, padrão `pending`), `external_post_id`, `external_permalink`, `external_container_id` (string, nulos), `publish_attempts` (tinyint sem sinal, padrão 0), `next_attempt_at` (nulo), `last_error` (text, nulo), `last_error_is_permanent` (bool, padrão falso), `locked_at` (nulo), `locked_by` (FK `users`, null on delete), `current_version` (int sem sinal, padrão **1**), `approved_version` (int sem sinal, nulo), timestamps, `deleted_at` (soft delete). — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:11-43
- [ ] POSTS-002 — Colunas de rastreio do container acrescentadas depois: `container_created_at`, `container_next_check_at` (timestamps nulos) e `publish_meta` (json nulo, limpo a cada nova tentativa). — fonte: database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:17-29
- [ ] POSTS-003 — Índices de `posts`: `(client_id, scheduled_at)`, `(status, scheduled_at)`, `(social_account_id, published_at)`, `(client_id, approval_status)`, `posts_retry_due_idx (status, next_attempt_at)`, `posts_container_check_idx (status, container_next_check_at)`, `posts_client_published_idx (client_id, status, published_at)`, `posts_status_published_idx (status, published_at)` (o par `status, next_attempt_at`/`status, container_next_check_at` é criado duas vezes no Laravel; no webapp, uma vez, ver ARQUITETURA §3.1). — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:45-48; database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:27-28; database/migrations/2026_09_22_120000_add_phase7_indexes.php:17-25
- [ ] POSTS-004 — Tabela `post_media`: `id`, `post_id` (FK cascade), `media_asset_id` (FK cascade), `position` (tinyint sem sinal, padrão 0), `alt_text` (string, nulo), `thumbnail_offset_ms` (int sem sinal, nulo), `cover_path` (string, nulo), timestamps; único `(post_id, position)`. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:51-62; app/Models/PostMedia.php:17-34
- [ ] POSTS-005 — Tabela `post_versions`: `id`, `post_id` (FK cascade), `version` (int sem sinal), `snapshot` (json), `change_summary` (string, nulo), `created_by` (FK `users`, null on delete), só `created_at` (sem `updated_at`); único `(post_id, version)`. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:65-75; app/Models/PostVersion.php:21-38
- [ ] POSTS-006 — `Post` usa ULID público (`HasUlidKey`: gera `ulid` ao criar se vazio; chave de rota = `ulid`), escopo de tenant (`BelongsToClient`), soft delete e auditoria. — fonte: app/Models/Post.php:40-47; app/Models/Concerns/HasUlidKey.php:14-26
- [ ] POSTS-007 — `$fillable` de `Post`: `client_id`, `social_account_id`, `campaign_id`, `created_by`, `sibling_group_id`, `type`, `caption`, `first_comment`, `scheduled_at`, `status`, `approval_status`. Ficam **fora** (gravados com `forceFill`/update direto): `ulid`, `current_version`, `approved_version`, `published_at`, `locked_at`, `locked_by`, `external_*`, `container_*`, `publish_meta`, `publish_attempts`, `next_attempt_at`, `last_error*`. — fonte: app/Models/Post.php:63-75
- [ ] POSTS-008 — Casts de `Post`: `type` → `PostType`, `status` → `PostStatus`, `approval_status` → `ApprovalStatus`; `scheduled_at`, `published_at`, `locked_at`, `next_attempt_at`, `container_created_at`, `container_next_check_at` → datetime; `publish_meta` → array; `publish_attempts`, `current_version`, `approved_version` → inteiro; `last_error_is_permanent` → booleano. — fonte: app/Models/Post.php:77-95
- [ ] POSTS-009 — Auditoria de `Post` (log `Post`, só campos alterados, sem log vazio) nas colunas `caption`, `first_comment`, `scheduled_at`, `status`, `approval_status`, `social_account_id`, `campaign_id`, `type`, `current_version`, `approved_version` (ver CLIENTES-069). — fonte: app/Models/Post.php:49-61; app/Models/Concerns/Auditable.php:21-28
- [ ] POSTS-010 — Relações de `Post`: `socialAccount`, `campaign`, `author` (por `created_by`), `media` (muitos-para-muitos via `post_media` com `position`, `alt_text`, `thumbnail_offset_ms`, `cover_path` e timestamps, ordenado por `post_media.position`), `postMedia` (por `position`), `versions` (por `version` decrescente), `approvals` (mais recente por `requested_at`), `approvalLinks`, `comments` (polimórfica, mais recentes primeiro), `metrics`, `latestMetric` (a de maior `collected_at`), `publishLogs` (por `id` decrescente). — fonte: app/Models/Post.php:99-161
- [ ] POSTS-011 — `PostMedia` (tabela `post_media`): fillable `post_id`, `media_asset_id`, `position`, `alt_text`, `thumbnail_offset_ms`, `cover_path`; casts `position` e `thumbnail_offset_ms` inteiros; relações `post` e `mediaAsset`. — fonte: app/Models/PostMedia.php:17-44
- [ ] POSTS-012 — `PostVersion`: fillable `post_id`, `version`, `snapshot`, `change_summary`, `created_by`; casts `snapshot` array, `version` inteiro, `created_at` datetime; relações `post` e `author`. Histórico imutável: nunca é atualizado nem apagado pelo código. — fonte: app/Models/PostVersion.php:12-48

### Máquina de estados e enums do post

- [ ] POSTS-013 — `PostStatus` tem 11 casos com rótulos: `draft` "Rascunho", `in_review` "Em revisão interna", `awaiting_client` "Aguardando cliente", `changes_requested` "Ajustes solicitados", `rejected` "Reprovado", `approved` "Aprovado", `scheduled` "Agendado", `publishing` "Publicando", `published` "Publicado", `failed` "Falhou", `canceled` "Cancelado". — fonte: app/Support/Enums/PostStatus.php:20-49
- [ ] POSTS-014 — Transições permitidas (exatamente): `draft` → in_review, awaiting_client, approved, canceled; `in_review` → awaiting_client, changes_requested, approved, rejected, draft, canceled; `awaiting_client` → approved, rejected, changes_requested, draft, canceled; `changes_requested` → draft, in_review, awaiting_client, canceled; `rejected` → draft, canceled; `approved` → scheduled, publishing, awaiting_client, draft, canceled; `scheduled` → publishing, awaiting_client, approved, draft, canceled; `publishing` → published, failed; `failed` → publishing, scheduled, approved, draft, canceled; `canceled` → draft; `published` → nenhuma. — fonte: app/Support/Enums/PostStatus.php:56-74
- [ ] POSTS-015 — `canTransitionTo(alvo)` = alvo está na lista; `assertCanTransitionTo` lança `InvalidStateTransition` quando não está; nenhum estado transiciona para si mesmo. — fonte: app/Support/Enums/PostStatus.php:76-87; tests/Unit/Domain/PostStatusTransitionTest.php:94-103
- [ ] POSTS-016 — `InvalidStateTransition` é exceção de domínio com `from`, `to` e mensagem "Transição de status ilegal: {de} → {para}." usando os valores (ex.: "draft → published"). — fonte: app/Support/Exceptions/InvalidStateTransition.php:15-31
- [ ] POSTS-017 — `Post::transitionTo(alvo)` é o único caminho para mudar `status`: valida pela máquina, atribui e devolve o próprio post (não salva); `Post::canTransitionTo` delega ao enum. — fonte: app/Models/Post.php:170-182
- [ ] POSTS-018 — `isTerminal()` = sem transições (só `published`). — fonte: app/Support/Enums/PostStatus.php:89-93
- [ ] POSTS-019 — `isEditable()` = draft, in_review, changes_requested, rejected, awaiting_client, approved, scheduled, failed (não editáveis: publishing, published, canceled). — fonte: app/Support/Enums/PostStatus.php:95-108
- [ ] POSTS-020 — `isMovableInCalendar()` = tudo exceto publishing e published. — fonte: app/Support/Enums/PostStatus.php:110-114
- [ ] POSTS-021 — `isPublishable()` = approved ou scheduled; `isBlocking()` (alimenta "o que está travado") = in_review, awaiting_client, changes_requested, rejected, failed. — fonte: app/Support/Enums/PostStatus.php:116-132
- [ ] POSTS-022 — Cores dos selos de status (família Tailwind, com variante escura): draft slate, in_review violet, awaiting_client amber, changes_requested sky, rejected rose, approved emerald, scheduled indigo, publishing blue, published teal, failed red (mais forte, `bg-red-100 text-red-800`), canceled slate esmaecido. — fonte: app/Support/Enums/PostStatus.php:134-149
- [ ] POSTS-023 — `ApprovalStatus`: `not_required` "Sem aprovação", `pending` "Aguardando decisão", `approved` "Aprovado", `rejected` "Reprovado", `changes_requested` "Ajustes solicitados"; `isDecision()` = approved, rejected, changes_requested; selos slate, amber, emerald, rose, sky. — fonte: app/Support/Enums/ApprovalStatus.php:7-42
- [ ] POSTS-024 — `PostType`: `feed_image` "Imagem no feed", `feed_video` "Vídeo no feed", `carousel` "Carrossel", `reel` "Reel", `story` "Story". — fonte: app/Support/Enums/PostType.php:7-24
- [ ] POSTS-025 — `PostType::maxMediaItems()` = `carousel_max_items` (**10**) para carrossel, 1 para os demais; `minMediaItems()` = `carousel_min_items` (**2**) para carrossel, 1 para os demais (ver MIDIA-056). — fonte: app/Support/Enums/PostType.php:26-35; config/agency.php:82-83
- [ ] POSTS-026 — `PostType::requiresBusinessAccount()` = só Story; `acceptsCaption()` = todos menos Story. — fonte: app/Support/Enums/PostType.php:37-46
- [ ] POSTS-027 — Limites em `config/agency.php` usados por este subsistema: `caption_max_chars` 2200, `caption_truncate_at` 125, `hashtags_max` 30, `mentions_max` 50, `carousel_min_items` 2, `carousel_max_items` 10 (`publish_per_24h` 50 é do motor de publicação). — fonte: config/agency.php:77-85

### Post: invariantes, consultas e utilitários

- [ ] POSTS-028 — Constantes: `MAX_PUBLISH_ATTEMPTS = 5` (a tentativa de número 6 é a última), `LOCK_TTL_MINUTES = 15`, `CONTAINER_TTL_HOURS = 24`. — fonte: app/Models/Post.php:28-38
- [ ] POSTS-029 — `isApprovedVersionCurrent()` = `approved_version` não nulo **e** igual a `current_version` (a aprovação vale para uma versão específica). — fonte: app/Models/Post.php:270-278
- [ ] POSTS-030 — Lock de publicação: `isLocked()` = `locked_at` mais recente que agora − 15 min; `acquirePublishLock(userId)` faz UPDATE condicional sem escopo de tenant (`whereKey` + `unlocked`) gravando `locked_at = agora` e `locked_by`, e só retorna verdadeiro se exatamente 1 linha mudou; `touchPublishLock()` renova `locked_at`; `releasePublishLock()` zera `locked_at`/`locked_by`. — fonte: app/Models/Post.php:280-320
- [ ] POSTS-031 — `hasPublishAttemptsLeft()` = `publish_attempts` ≤ 5; `hasUsableContainer()` = `external_container_id` e `container_created_at` não nulos e container com menos de 24 h. — fonte: app/Models/Post.php:322-334
- [ ] POSTS-032 — Chave de idempotência: `idempotencyKey()` = `post:{id}:v{current_version}`. — fonte: app/Models/Post.php:336-340
- [ ] POSTS-033 — Escopos de consulta: `due` (approved/scheduled com `scheduled_at` ≤ agora); `retryDue` (failed, não permanente, `publish_attempts` ≤ 5, `next_attempt_at` ≤ agora e `scheduled_at` nulo ou ≤ agora); `stuckPublishing` (publishing sem `external_container_id` e sem `external_post_id`); `eligibleForPublishing` = due OU retryDue OU stuckPublishing; `unlocked` (sem lock ou lock com 15+ min); `awaitingContainer` (publishing com container e sem `external_post_id`); `awaitingApproval` (awaiting_client); `between(de, até)` (`scheduled_at` entre). Consumidos pelo motor de publicação (lista de publicação). — fonte: app/Models/Post.php:186-266
- [ ] POSTS-034 — `scheduledAtFor(fuso)` devolve `scheduled_at` convertido para o fuso dado, senão o do cliente, senão `AGENCY_DEFAULT_TIMEZONE` (padrão `America/Sao_Paulo`). — fonte: app/Models/Post.php:342-347; config/agency.php:32
- [ ] POSTS-035 — Contadores da legenda (mesmas regras no model e no composer): `captionLength` = `mb_strlen` (pontos de código Unicode, não unidades UTF-16); `hashtagCount` = ocorrências de `(?<!\w)#[\p{L}\p{N}_]+` com flag Unicode; `mentionCount` = ocorrências de `(?<!\w)@[A-Za-z0-9._]+` (sem flag Unicode: só ASCII). — fonte: app/Models/Post.php:349-362; app/Livewire/Posts/PostComposer.php:135-151

### Criar post (CreatePost) e entrada tipada (PostData)

- [ ] POSTS-036 — `PostData` (entrada de CreatePost/UpdatePost): `clientId`, `type` (PostType), `caption`, `firstComment`, `socialAccountId`, `campaignId`, `scheduledAt` (Carbon em UTC), `media` (lista de `{media_asset_id, alt_text?, thumbnail_offset_ms?}`), `createdBy`. — fonte: app/Support/DataObjects/PostData.php:16-30
- [ ] POSTS-037 — `PostData::fromForm(input, cliente)`: `scheduled_at` preenchido é convertido com `Display::toUtc` no fuso do cliente (único caminho para nascer um `scheduled_at`); `type` aceita o enum ou a string. — fonte: app/Support/DataObjects/PostData.php:38-55
- [ ] POSTS-038 — `PostData::toAttributes()` devolve `client_id`, `type`, `caption`, `first_comment`, `social_account_id`, `campaign_id`, `scheduled_at`, `created_by` **descartando os nulos** (consequência: a edição não consegue limpar campos; ver o primeiro item de "Casos de borda"). — fonte: app/Support/DataObjects/PostData.php:57-70
- [ ] POSTS-039 — CreatePost roda numa transação: carrega o cliente sem escopo (`findOrFail`), cria o post com status `draft` e `approval_status` = `not_required` quando `client_settings.approval_required === false`, senão `pending` (ver CLIENTES-016); `settings` é lido sob o escopo de tenant (cliente inacessível ⇒ sem settings ⇒ `pending`). — fonte: app/Actions/Posts/CreatePost.php:21-34; tests/Feature/Posts/PostLifecycleTest.php:175-190
- [ ] POSTS-040 — `current_version` nasce **1** pelo padrão da coluna (fora do fillable); o post é recarregado para trazer o valor. — fonte: app/Actions/Posts/CreatePost.php:36-39
- [ ] POSTS-041 — Com mídia informada, CreatePost chama SyncPostMedia; em seguida grava a versão 1 com resumo "Rascunho criado" e autor `createdBy`; devolve o post com `postMedia.mediaAsset`, `client` e `socialAccount`. — fonte: app/Actions/Posts/CreatePost.php:41-47

### Mídia do post (SyncPostMedia)

- [ ] POSTS-042 — SyncPostMedia substitui toda a mídia do post: apaga todos os `post_media` do post e recria na ordem recebida com `position` = 0, 1, 2…, `alt_text` e `thumbnail_offset_ms` do item (ou nulo); `cover_path` não é gravado. Roda em transação e recarrega `postMedia.mediaAsset`. — fonte: app/Actions/Posts/SyncPostMedia.php:23-54
- [ ] POSTS-043 — Ordem das checagens: (1) quantidade acima de `type.maxMediaItems()` → `InvalidArgumentException`; (2) mídia de outro cliente (consulta **sem** escopo de tenant: `client_id` diferente do post) → `InvalidArgumentException`; (3) mesma mídia repetida → `InvalidArgumentException`. Lista vazia pula (2) e (3). — fonte: app/Actions/Posts/SyncPostMedia.php:25-36, 62-83
- [ ] POSTS-044 — Limpar antes de recriar existe por causa do índice único `(post_id, position)`: reordenar nunca colide. — fonte: app/Actions/Posts/SyncPostMedia.php:39-40; database/migrations/2026_09_14_190400_create_posts_table.php:61

### Versões (RecordPostVersion) e edição (UpdatePost)

- [ ] POSTS-045 — RecordPostVersion cria `post_versions` com `version` = `current_version` do post, `change_summary` = resumo recebido, `created_by` = autor recebido ou o usuário logado. — fonte: app/Actions/Posts/RecordPostVersion.php:18-29
- [ ] POSTS-046 — Snapshot da versão: `type`, `caption`, `first_comment`, `scheduled_at` (ISO 8601), `social_account_id`, `campaign_id`, `status`, `media` = lista na ordem de `postMedia` com `media_asset_id`, `position`, `alt_text`, `thumbnail_offset_ms`, `filename` e `checksum` da mídia. — fonte: app/Actions/Posts/RecordPostVersion.php:31-51
- [ ] POSTS-047 — UpdatePost (transação): guarda o "conteúdo relevante" antes, aplica `toAttributes()` com `fill`, sincroniza a mídia **só se a lista recebida não for vazia**, salva e recarrega. — fonte: app/Actions/Posts/UpdatePost.php:27-39
- [ ] POSTS-048 — "Conteúdo relevante" (o que o cliente vê) = JSON de `caption`, `first_comment`, `type`, `scheduled_at` (ISO 8601), `social_account_id` e a mídia ordenada por posição como `[media_asset_id, position, alt_text]`. `campaign_id` **não** entra. — fonte: app/Actions/Posts/UpdatePost.php:66-83
- [ ] POSTS-049 — Sem mudança de conteúdo relevante: UpdatePost devolve o post salvo sem incrementar versão nem gravar `post_versions` e sem mudar status. — fonte: app/Actions/Posts/UpdatePost.php:41-45; tests/Feature/Posts/PostLifecycleTest.php:134-149
- [ ] POSTS-050 — Com mudança: incrementa `current_version` e grava versão com resumo recebido ou "Conteúdo alterado" e autor `createdBy` (o composer não passa resumo). — fonte: app/Actions/Posts/UpdatePost.php:47-60
- [ ] POSTS-051 — Se o post estava `approved` ou `scheduled` e o conteúdo mudou: transiciona para `awaiting_client`, `approval_status` = `pending`, `approved_version` = nulo, salva e revoga (`revoked_at = agora`) os links mágicos não revogados do post com `bound_version` nulo **ou** menor que a nova `current_version`. A versão é gravada depois disso (snapshot com status `awaiting_client`). — fonte: app/Actions/Posts/UpdatePost.php:50-58, 85-107
- [ ] POSTS-052 — Em qualquer outro status (draft, in_review, awaiting_client, changes_requested, rejected, failed), a mudança só incrementa a versão: status e `approval_status` ficam como estão; links emitidos para a versão anterior deixam de valer por `isVersionStale()` (`bound_version` ≠ `current_version`), sem `revoked_at` (ver lista de aprovação). — fonte: app/Actions/Posts/UpdatePost.php:85-91; app/Models/ApprovalLink.php:98-104

### Reagendar (ReschedulePost)

- [ ] POSTS-053 — ReschedulePost recusa post `publishing` ou `published` com `DomainException` "Um post {rótulo do status em minúsculas} não pode ser reagendado." (ex.: "Um post publicado não pode ser reagendado."). — fonte: app/Actions/Posts/ReschedulePost.php:20-27
- [ ] POSTS-054 — Grava o novo `scheduled_at` (UTC, aceita nulo); se o valor não mudou, para aí (sem versão). — fonte: app/Actions/Posts/ReschedulePost.php:29-36
- [ ] POSTS-055 — Se mudou: incrementa `current_version` e grava versão com resumo "Reagendado de {data antiga} para {data nova}" (cada data como `dd/mm/aaaa HH:MM` no fuso do cliente, ou "sem data"), autor = usuário logado. Não muda status, `approval_status` nem `approved_version`, e não revoga links. — fonte: app/Actions/Posts/ReschedulePost.php:38-47
- [ ] POSTS-056 — ReschedulePost não valida data no passado. — fonte: app/Actions/Posts/ReschedulePost.php:20-48

### Composer: estado, campos e derivados

- [ ] POSTS-057 — Estado do composer: `type` (padrão `feed_image`), `caption`, `firstComment`, `socialAccountId`, `campaignId`, `scheduledAt` (texto `AAAA-MM-DDTHH:MM` no fuso do cliente), `mediaIds` (ordem do carrossel), `altTexts` (por id de mídia), `extraAccountIds`, `showMediaPicker`, `savedAt`. — fonte: app/Livewire/Posts/PostComposer.php:36-65
- [ ] POSTS-058 — Edição carrega os campos do post: `scheduledAt` convertido para o fuso do cliente no formato `Y-m-d\TH:i`; `mediaIds` em ordem de `position`; `altTexts` = `alt_text` não vazios por `media_asset_id`. Um post vazio injetado pelo framework não conta como edição. — fonte: app/Livewire/Posts/PostComposer.php:67-88
- [ ] POSTS-059 — Post novo: `socialAccountId` começa com o id da primeira conta **conectada** do cliente (`connection_status = connected`, sem ordenação explícita), ou nulo. — fonte: app/Livewire/Posts/PostComposer.php:90; app/Models/SocialAccount.php:102-105
- [ ] POSTS-060 — `postType` = `PostType::tryFrom(type)` com recuo para `feed_image` quando o valor é inválido. — fonte: app/Livewire/Posts/PostComposer.php:95-99
- [ ] POSTS-061 — Listas do composer: contas = todas as contas sociais do cliente (conectadas ou não) por `username`; campanhas do cliente por `starts_at` decrescente; conjuntos de hashtags do cliente por `name`. — fonte: app/Livewire/Posts/PostComposer.php:101-117
- [ ] POSTS-062 — Mídia selecionada = assets de `mediaIds` (consulta sob escopo de tenant), na ordem de `mediaIds`, descartando ids não encontrados. — fonte: app/Livewire/Posts/PostComposer.php:119-133
- [ ] POSTS-063 — `captionPreviewTruncated` = comprimento da legenda > 125 (`caption_truncate_at`). — fonte: app/Livewire/Posts/PostComposer.php:153-158
- [ ] POSTS-064 — Texto auxiliar do agendamento (`scheduleHint`): vazio sem data; senão `Display::localWithUtc(toUtc(scheduledAt))` = "{dd/mm/aaaa HH:MM} ({rótulo do fuso}) — {dd/mm/aaaa HH:MM} UTC"; rótulo do fuso = "horário de Brasília" para `America/Sao_Paulo`, senão o nome do fuso com `_` trocado por espaço; data inválida → sem texto. — fonte: app/Livewire/Posts/PostComposer.php:178-190; app/Support/Display.php:65-96
- [ ] POSTS-065 — Lista de bloqueios (`blockingIssues`), nesta ordem: sem mídia; mais mídia que o máximo do tipo; menos que o mínimo (só se houver alguma); sem conta (texto muda se o cliente não tem nenhuma conta); legenda > 2200; hashtags > 30; menções > 50; Story com conta que não é Business; data no passado ou inválida; e, por mídia selecionada, os erros de `PlatformMediaValidator::forAsset` (ver MIDIA-055). Os avisos do validador vão para `warnings`. Textos em "Validações e mensagens". — fonte: app/Livewire/Posts/PostComposer.php:192-268
- [ ] POSTS-066 (corrigido) — Conta para a regra de Story: busca a conta escolhida sob escopo; sem conta escolhida (ou com um id que não encontra conta) a regra não roda. Só `account_type = business` pode Story: `SocialAccount::canPublishStories()` devolve falso também quando `account_type` é **nulo**, e o bloqueio diz "… Esta conta é Creator." mesmo para conta de tipo desconhecido. — fonte: app/Livewire/Posts/PostComposer.php:230-236; app/Models/SocialAccount.php:144-147; app/Support/Enums/AccountType.php:20-23
- [ ] POSTS-067 — Data de agendamento: convertida com `Display::toUtc(scheduledAt, cliente)` e comparada com agora (passado bloqueia); exceção de conversão vira bloqueio de data inválida. — fonte: app/Livewire/Posts/PostComposer.php:238-246

### Composer: ações (mídia, hashtags, salvar, autosave, enviar)

- [ ] POSTS-068 — `toggleMedia(id)`: se já está na lista, remove e reindexa; senão, se a lista já tem o máximo do tipo, recusa com erro no campo `media`; senão acrescenta ao fim e limpa o erro de `media`. — fonte: app/Livewire/Posts/PostComposer.php:272-295
- [ ] POSTS-069 — `moveMedia(de, para)`: move o item de uma posição para outra (ignora índices inexistentes); as setas da tela movem uma posição para a esquerda/direita. — fonte: app/Livewire/Posts/PostComposer.php:297-305; resources/views/livewire/posts/post-composer.blade.php:84-89
- [ ] POSTS-070 — `applyHashtagSet(id)`: conjunto inexistente é ignorado; senão a legenda vira `trim(legenda + "\n\n" + hashtags separadas por espaço)`. — fonte: app/Livewire/Posts/PostComposer.php:307-316; app/Models/HashtagSet.php:43-46
- [ ] POSTS-071 — Persistência comum (`persist`): valida `type` obrigatório, `caption` texto até **5000**, `firstComment` texto até **2200**, `scheduledAt` data; monta `PostData` com strings vazias como nulo, `scheduledAt` convertido para UTC, mídia = `mediaIds` com `alt_text` de `altTexts` e `createdBy` = usuário logado. — fonte: app/Livewire/Posts/PostComposer.php:374-396, 410-419
- [ ] POSTS-072 — Post novo: autoriza `create` de Post, chama CreatePost e replica para as contas extras; post existente: autoriza `update` do post e chama UpdatePost. — fonte: app/Livewire/Posts/PostComposer.php:398-408
- [ ] POSTS-073 — "Salvar rascunho" (`save`): persiste, dispara o evento `post-salvo`, grava o status "Rascunho salvo." e redireciona para a página de edição do post (`/painel/posts/{ulid}/editar`). — fonte: app/Livewire/Posts/PostComposer.php:333-341
- [ ] POSTS-074 — Salvamento automático a cada **20 s** (`wire:poll.20s="autosave"`): não faz nada se o post existe e não é editável; senão persiste e grava `savedAt` = hora atual no fuso do cliente (`H:i:s`); qualquer erro é engolido ("Autosave nunca interrompe quem está escrevendo"). — fonte: app/Livewire/Posts/PostComposer.php:318-331; resources/views/livewire/posts/post-composer.blade.php:7
- [ ] POSTS-075 — "Enviar para aprovação" (`sendForApproval`): com bloqueios, lança erro de validação no campo `caption`; senão persiste e segue o fluxo de aprovação. — fonte: app/Livewire/Posts/PostComposer.php:343-351
- [ ] POSTS-076 — Com `internal_review_required` no cliente: transiciona o post para `in_review`, salva, grava o status "Enviado para revisão interna." e redireciona para `/painel/posts/{ulid}`; nenhum e-mail sai (ver CLIENTES-017). — fonte: app/Livewire/Posts/PostComposer.php:353-363
- [ ] POSTS-077 — Sem revisão interna: chama SendApprovalRequest (abre o pedido da versão atual, transiciona para `awaiting_client` se ainda não está, `approval_status = pending`, emite um link por aprovador e notifica) e redireciona para `/painel/posts/{ulid}` com o status conforme houve aprovador com e-mail ou não (textos em "Validações e mensagens"). — fonte: app/Livewire/Posts/PostComposer.php:365-371; app/Actions/Approvals/SendApprovalRequest.php:31-54; app/Actions/Approvals/RequestApproval.php:21-54

### Publicar em várias contas (posts irmãos)

- [ ] POSTS-078 — Só na criação: para cada id em `extraAccountIds` (não vazio e diferente da conta principal), CreatePost cria um post independente com os mesmos tipo, legenda, primeiro comentário, campanha, agendamento, mídia e autor, trocando só `social_account_id`. — fonte: app/Livewire/Posts/PostComposer.php:421-445
- [ ] POSTS-079 — Cada irmão recebe `sibling_group_id` = id do post principal (gravado com `forceFill`); o principal fica com `sibling_group_id` nulo. Cada irmão nasce `draft` com sua versão 1 "Rascunho criado" e segue seu próprio ciclo de aprovação e falha. — fonte: app/Livewire/Posts/PostComposer.php:432-444; database/migrations/2026_09_14_190400_create_posts_table.php:18-20
- [ ] POSTS-080 — Depois de replicar, `extraAccountIds` é zerado. — fonte: app/Livewire/Posts/PostComposer.php:447

### Melhor horário

- [ ] POSTS-081 — `suggestedHours`: vazio sem conta escolhida ou conta inexistente; senão `MetricsSummary::bestPostingHours(conta)`. — fonte: app/Livewire/Posts/PostComposer.php:160-176
- [ ] POSTS-082 — `bestPostingHours(conta, limite = 3)`: considera os posts **publicados** da conta com `published_at` e com `engagement_rate` não nulo na métrica mais recente (consulta sem escopo de tenant); com menos de **30** posts assim (`MIN_POSTS_FOR_BEST_HOURS`) devolve vazio — "sem base para sugerir, e a tela não inventa". — fonte: app/Services/Metrics/MetricsSummary.php:30, 82-103
- [ ] POSTS-083 — Agrupa pela hora (0–23) de `published_at` no fuso do cliente da conta; por hora: média de `engagement_rate` arredondada a 2 casas e quantidade de posts; descarta horas com menos de 2 posts; ordena por engajamento decrescente e devolve as 3 primeiras como `{hour, engagement, posts}`. — fonte: app/Services/Metrics/MetricsSummary.php:105-117

### Conjuntos de hashtags

- [ ] POSTS-084 — Tabela `hashtag_sets`: `id`, `ulid` (único), `client_id` (FK cascade), `name`, `hashtags` (json), `created_by` (FK `users`, null on delete), timestamps; índice `(client_id, name)`. Model com ULID e escopo de tenant, sem soft delete; fillable `client_id`, `name`, `hashtags`, `created_by`; cast `hashtags` array. — fonte: database/migrations/2026_09_18_120000_create_hashtag_sets_table.php:12-22; app/Models/HashtagSet.php:15-29
- [ ] POSTS-085 — `HashtagSet::normalize(texto)`: separa por espaços e vírgulas, apara, remove `#` iniciais, passa para minúsculas, mantém só termos `[\p{L}\p{N}_]+`, remove repetidos e devolve com `#` na frente (ex.: "Marketing, #conteudo  #Marketing" → `["#marketing", "#conteudo"]`). — fonte: app/Models/HashtagSet.php:31-41
- [ ] POSTS-086 (corrigido) — Não há tela para criar, editar ou excluir conjuntos (e `normalize` não é chamado em lugar nenhum), e o seed (`DemoSeeder`) **não** cria conjuntos: eles só existem se inseridos direto no banco (nos testes, pela `HashtagSetFactory`: nome "Conjunto {palavra}", hashtags `["#marketing", "#conteudo", "#agencia"]`); o composer só os lista e aplica. — fonte: app/Models/HashtagSet.php:31-46; app/Livewire/Posts/PostComposer.php:113-117, 307-316; database/seeders/DemoSeeder.php:125-195; database/factories/HashtagSetFactory.php

### Calendário editorial

- [ ] POSTS-087 — Estado do calendário refletido na URL: `view` (padrão `mes`), `anchor` (data `AAAA-MM-DD` no fuso do calendário; vazia = hoje), `status` (padrão `todos`), `type` (padrão `todos`), `accountId`, `campaignId`; mais `feedback` (não vai à URL). — fonte: app/Livewire/Calendar/EditorialCalendar.php:29-60
- [ ] POSTS-088 — Fuso do calendário = fuso do cliente escolhido; sem cliente (visão agregada), `AGENCY_DEFAULT_TIMEZONE`. "Hoje" e a âncora usam esse fuso. — fonte: app/Livewire/Calendar/EditorialCalendar.php:62-75
- [ ] POSTS-089 — Visões aceitas: `mes`, `semana`, `lista`, `grade`; `setView` com outro valor cai em `mes`. — fonte: app/Livewire/Calendar/EditorialCalendar.php:95-98
- [ ] POSTS-090 — Navegação: "Hoje" volta a âncora para hoje; ←/→ movem ±1 semana na visão `semana`, ±1 mês com transbordo (`addMonths`) na `lista` e ±1 mês sem transbordo (`addMonthsNoOverflow`) em `mes` e `grade`. — fonte: app/Livewire/Calendar/EditorialCalendar.php:79-93
- [ ] POSTS-091 — Intervalo consultado (calculado no fuso do calendário e convertido para UTC): `semana` = início a fim da semana da âncora; `mes` e `lista` = do início da semana do dia 1 ao fim da semana do último dia do mês da âncora; `grade` = de 6 meses antes da âncora ao fim do mês da âncora (calculado, mas não usado na consulta da grade; ver Casos de borda). — fonte: app/Livewire/Calendar/EditorialCalendar.php:102-118
- [ ] POSTS-092 — Rótulo do período: `semana` = "{dd} {mês curto} – {dd} {mês curto} {aaaa}" em pt-BR (formato `d M – d M Y` traduzido, ex.: "01 mar – 07 mar 2026"); `grade` = "Últimos 6 meses"; demais = "{Mês} de {aaaa}" com inicial maiúscula (ex.: "Março de 2026"). — fonte: app/Livewire/Calendar/EditorialCalendar.php:120-131
- [ ] POSTS-093 — Consulta de posts: carrega `client`, `socialAccount`, `campaign`, `postMedia.mediaAsset`; filtra pelo cliente escolhido (senão o escopo de tenant limita aos clientes acessíveis), por `status` e `type` quando ≠ `todos`, por `social_account_id` e `campaign_id` quando informados; na `grade`, só `published` por `published_at` decrescente; nas outras, `scheduled_at` dentro do intervalo por `scheduled_at` crescente. — fonte: app/Livewire/Calendar/EditorialCalendar.php:133-150
- [ ] POSTS-094 — Agrupamento por dia **no fuso do calendário** (`Y-m-d` local de `scheduled_at`), ignorando posts sem data: um post às 00:30 UTC de 02/04 cai em 01/04 em Brasília. — fonte: app/Livewire/Calendar/EditorialCalendar.php:152-165; tests/Feature/Posts/CalendarTest.php:33-50
- [ ] POSTS-095 — Dias da grade: `semana` = 7 dias da semana da âncora; `mes` = todos os dias do início da semana do dia 1 ao fim da semana do último dia. — fonte: app/Livewire/Calendar/EditorialCalendar.php:167-185
- [ ] POSTS-096 — Filtros de conta e de campanha só existem com cliente escolhido: contas do cliente por `username`, campanhas por `starts_at` decrescente; sem cliente, listas vazias. Opções de status e tipo = todos os casos dos enums. — fonte: app/Livewire/Calendar/EditorialCalendar.php:187-234
- [ ] POSTS-097 — Arrastar e soltar (`reschedule(postId, dia)`): busca o post (sob escopo), autoriza `reschedule` (= `posts.schedule` no cliente), monta a nova data como o dia escolhido no fuso **do cliente do post** com a hora e o minuto atuais do agendamento (ou a hora atual, se não havia data), segundos zerados, e chama ReschedulePost com o valor em UTC. — fonte: app/Livewire/Calendar/EditorialCalendar.php:201-215; app/Policies/PostPolicy.php:81-92
- [ ] POSTS-098 — Retorno do arrastar: sucesso → `feedback` "“{legenda, ou 'Sem legenda', cortada em 30 caracteres com '...'}” foi para {dd/mm/aaaa HH:MM}." (fuso do cliente); `DomainException` → `feedback` = mensagem da exceção; em ambos recalcula a lista. — fonte: app/Livewire/Calendar/EditorialCalendar.php:214-222
- [ ] POSTS-099 — Só posts com `isMovableInCalendar()` são arrastáveis (`draggable="true"`); os demais têm `draggable="false"`. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:91-96

### Tarefas

- [ ] POSTS-100 — Tabela `tasks`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `description` (text, nulo), `assignee_id` e `created_by` (FK `users`, null on delete), `due_at` (nulo), `priority` (string 16, padrão `normal`), `status` (string 16, padrão `todo`, indexado), `checklist` (json, nulo), `related_post_id` (FK `posts`, null on delete), `related_campaign_id` (FK `campaigns`, null on delete), `completed_at` (nulo), timestamps, soft delete; índices `(client_id, status)` e `(assignee_id, due_at)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:11-31
- [ ] POSTS-101 — Model `Task`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `description`, `assignee_id`, `created_by`, `due_at`, `priority`, `status`, `checklist`, `related_post_id`, `related_campaign_id`, `completed_at`; casts status/priority enums, `checklist` array, `due_at`/`completed_at` datetime; relações `assignee`, `relatedPost`, `relatedCampaign`. Não é auditado. — fonte: app/Models/Task.php:18-67
- [ ] POSTS-102 — `TaskStatus`: `todo` "A fazer", `doing` "Em andamento", `review` "Em revisão", `done` "Concluída" (é também a ordem das colunas). `TaskPriority`: `low` "Baixa", `normal` "Normal", `high` "Alta", `urgent` "Urgente". — fonte: app/Support/Enums/TaskStatus.php:7-22; app/Support/Enums/TaskPriority.php:7-22
- [ ] POSTS-103 — Atrasada: `isOverdue()` = `due_at` não nulo, no passado e status ≠ `done`; escopo `overdue` com a mesma regra (`due_at < agora`). — fonte: app/Models/Task.php:69-81
- [ ] POSTS-104 (corrigido) — SaveTask (criar/editar): `status` e `priority` aceitam enum ou string; o padrão (`todo`/`normal`) só vale quando a chave vem com valor nulo — chave **ausente** gera o aviso "Undefined array key", que o Laravel converte em `ErrorException` (comportamento do framework); `due_at` preenchido é convertido com `Display::toUtc` no fuso do cliente; `completed_at` = mantém o existente ou agora quando o status é `done`, nulo nos demais; `created_by` = usuário logado só na criação. Na edição (caminho que nenhuma tela usa), todo campo não informado — `description`, `assignee_id`, `due_at`, `checklist`, `related_post_id`, `related_campaign_id` — é sobrescrito com nulo. — fonte: app/Actions/Tasks/SaveTask.php:16-46
- [ ] POSTS-105 — MoveTask (mover no Kanban): qualquer coluna para qualquer coluna, sem restrição de transição; `completed_at` = mantém o existente ou agora ao entrar em `done`; nulo ao ir para qualquer outra coluna. — fonte: app/Actions/Tasks/MoveTask.php:13-20
- [ ] POSTS-106 — Quadro: tarefas com `assignee` e `client`, filtradas pelo cliente escolhido (senão escopo de tenant), e por `assignee_id` = usuário logado quando "Só as minhas" (`mine`, refletido na URL); ordem `due_at` crescente com sem prazo por último; distribuídas nas 4 colunas por status. — fonte: app/Livewire/Tasks/TaskBoard.php:24-25, 48-68
- [ ] POSTS-107 — Responsáveis disponíveis: com cliente escolhido, os usuários do cliente com `type = agency` por nome; sem cliente, nenhum. — fonte: app/Livewire/Tasks/TaskBoard.php:70-78
- [ ] POSTS-108 — Mover (`move(taskId, destino)`): busca a tarefa (sob escopo), autoriza `update` (`tasks.manage` no cliente) e chama MoveTask. — fonte: app/Livewire/Tasks/TaskBoard.php:80-88
- [ ] POSTS-109 — Criar (`create`): valida `title` obrigatório, texto, até 255; `dueAt` data opcional; `clientIdForNew` obrigatório inteiro (= cliente da página); busca o cliente (sob escopo), autoriza `create` de Task e chama SaveTask com título, descrição (vazia → nula), responsável, prazo, prioridade escolhida e status **`todo`**; depois limpa título, descrição, responsável, prazo e fecha o formulário (a prioridade escolhida permanece). — fonte: app/Livewire/Tasks/TaskBoard.php:41-46, 90-112

### Campanhas

- [ ] POSTS-110 — Tabela `campaigns`: `id`, `ulid` (único), `client_id` (FK cascade), `name`, `objective` (string, nulo), `starts_at`, `ends_at` (timestamps nulos), `color` (string 9, padrão `#6366F1`), `created_by` (FK `users`, null on delete), timestamps, soft delete; índice `(client_id, starts_at)`. — fonte: database/migrations/2026_09_14_190100_create_campaigns_table.php:11-25
- [ ] POSTS-111 — Model `Campaign`: ULID, escopo de tenant, soft delete; fillable `client_id`, `name`, `objective`, `starts_at`, `ends_at`, `color`, `created_by`; casts das datas; relação `posts`. Posts (`campaign_id`) e tarefas (`related_campaign_id`) apontam para a campanha com null on delete. — fonte: app/Models/Campaign.php:15-46; database/migrations/2026_09_14_190400_create_posts_table.php:16; database/migrations/2026_09_14_190700_create_operations_tables.php:24
- [ ] POSTS-112 — SaveCampaign: `color` padrão `#6366F1`; `starts_at`/`ends_at` digitados no fuso do cliente e gravados em UTC (`Display::toUtc`); `created_by` = usuário logado na criação; edição atualiza os mesmos campos. — fonte: app/Actions/Campaigns/SaveCampaign.php:14-35
- [ ] POSTS-113 — Não há tela de campanhas no Laravel (SaveCampaign não é chamado por nenhuma tela): campanhas só aparecem no seletor "Campanha" do composer e no filtro do calendário, e vêm do seed (`Lançamento {mês}`). — fonte: app/Livewire/Posts/PostComposer.php:107-111; app/Livewire/Calendar/EditorialCalendar.php:193-197; database/seeders/DemoSeeder.php:131-135

### Briefings

- [ ] POSTS-114 — Tabela `briefs`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `body` (text, nulo), `status` (string 20, padrão `draft`, indexado), `submitted_by` (FK `users`, null on delete), `submitted_at` (nulo), `attachments` (json, nulo), timestamps, soft delete; índice `(client_id, status)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:54-68
- [ ] POSTS-115 — Model `Brief`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `body`, `status`, `submitted_by`, `submitted_at`, `attachments`; casts `status` → `BriefStatus`, `submitted_at` datetime, `attachments` array; relações `submitter` e `comments` (polimórfica; `comments.commentable_type` aceita `brief`). — fonte: app/Models/Brief.php:17-54
- [ ] POSTS-116 — `BriefStatus`: `draft` "Rascunho", `submitted` "Enviado", `in_progress` "Em produção", `done` "Atendido", `archived` "Arquivado". — fonte: app/Support/Enums/BriefStatus.php:7-24
- [ ] POSTS-117 — Não há tela nem caso de uso de briefing: no portal o item "Solicitações" aparece "em breve"; o painel do portal calcula `openBriefs` (status `submitted` ou `in_progress`, por `submitted_at` decrescente, até 5) mas a view não o exibe. — fonte: resources/views/layouts/portal.blade.php:10; app/Http/Controllers/Portal/DashboardController.php:52-56; resources/views/portal/dashboard.blade.php:1-63

### Eventos de calendário

- [ ] POSTS-118 — Tabela `calendar_events`: `id`, `ulid` (único), `client_id` (FK cascade), `title`, `type` (string 20, padrão `custom`), `starts_at` (obrigatório), `ends_at` (nulo), `all_day` (bool, padrão falso), `attendees` (json, nulo), `location`, `external_calendar_id` (string, nulos), `description` (text, nulo), `is_suggestion` (bool, padrão falso), `created_by` (FK `users`, null on delete), timestamps, soft delete; índice `(client_id, starts_at)`. — fonte: database/migrations/2026_09_14_190700_create_operations_tables.php:33-52
- [ ] POSTS-119 — Model `CalendarEvent`: ULID, escopo de tenant, soft delete; fillable `client_id`, `title`, `type`, `starts_at`, `ends_at`, `all_day`, `attendees`, `location`, `external_calendar_id`, `description`, `is_suggestion`, `created_by`; casts `type` → `CalendarEventType`, datas, `all_day`/`is_suggestion` booleanos, `attendees` array; relação `creator`. — fonte: app/Models/CalendarEvent.php:16-56
- [ ] POSTS-120 — `CalendarEventType`: `meeting` "Reunião", `deadline` "Prazo", `campaign` "Campanha", `holiday` "Data comemorativa", `custom` "Outro". — fonte: app/Support/Enums/CalendarEventType.php:7-24
- [ ] POSTS-121 — Eventos não são lidos por nenhuma tela: o calendário editorial mostra **só posts** — não há camadas de eventos, datas comemorativas, sugestões (`is_suggestion`) nem integração com agenda externa (`external_calendar_id`) no Laravel. O único uso fora do model é a exportação/exclusão LGPD (`eventos_de_agenda`, ver CLIENTES-025/037). — fonte: app/Livewire/Calendar/EditorialCalendar.php:133-150; app/Models/Client.php:122-125; app/Actions/Clients/ExportClientData.php:102-109

## Validações e mensagens

### Composer — bloqueios (lista "Resolva antes de enviar para aprovação")

- [ ] POSTS-122 — Sem mídia: "Adicione ao menos uma mídia: o Instagram não publica post só com texto." — fonte: app/Livewire/Posts/PostComposer.php:200-202
- [ ] POSTS-123 — Acima do máximo: "{rótulo do tipo} aceita no máximo {n} itens." (sempre "itens", inclusive com n = 1). — fonte: app/Livewire/Posts/PostComposer.php:204-206
- [ ] POSTS-124 — Abaixo do mínimo: "{rótulo do tipo} precisa de pelo menos {n} itens; com um só, escolha Imagem ou Vídeo." (ex.: "Carrossel precisa de pelo menos 2 itens; com um só, escolha Imagem ou Vídeo."). — fonte: app/Livewire/Posts/PostComposer.php:208-210
- [ ] POSTS-125 — Sem conta e cliente sem nenhuma conta social: "Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar."; sem conta escolhida e cliente com contas: "Escolha a conta do Instagram que vai publicar este post." — fonte: app/Livewire/Posts/PostComposer.php:212-216
- [ ] POSTS-126 — Legenda longa: "A legenda tem {n} caracteres; o limite é 2200." — fonte: app/Livewire/Posts/PostComposer.php:218-220
- [ ] POSTS-127 — Hashtags demais: "São {n} hashtags; o Instagram ignora tudo acima de 30." — fonte: app/Livewire/Posts/PostComposer.php:222-224
- [ ] POSTS-128 — Menções demais: "São {n} menções; o limite é 50." — fonte: app/Livewire/Posts/PostComposer.php:226-228
- [ ] POSTS-129 — Story em conta não Business: "Stories por API exigem conta Business. Esta conta é Creator." — fonte: app/Livewire/Posts/PostComposer.php:234-236
- [ ] POSTS-130 — Data no passado: "A data de agendamento já passou."; data que não converte: "A data de agendamento não é válida." — fonte: app/Livewire/Posts/PostComposer.php:238-246
- [ ] POSTS-131 — Erros e avisos de mídia da plataforma: textos de MIDIA-141 e seguintes (validador `forAsset`). — fonte: app/Livewire/Posts/PostComposer.php:248-268

### Composer — campos, ações e status

- [ ] POSTS-132 — Adicionar mídia além do máximo (campo `media`): "{rótulo do tipo} aceita no máximo {n} itens. Remova um antes de adicionar outro." — fonte: app/Livewire/Posts/PostComposer.php:283-289
- [ ] POSTS-133 — Enviar com bloqueios (campo `caption`): "Corrija os pontos listados antes de enviar para aprovação." — fonte: app/Livewire/Posts/PostComposer.php:345-349
- [ ] POSTS-134 — Validação de salvamento sem texto próprio (texto padrão do framework, em inglês): `type` obrigatório; `caption` até 5000 com atributo "legenda"; `firstComment` até 2200 (atributo derivado do nome do campo); `scheduledAt` data com atributo "data de agendamento". — fonte: app/Livewire/Posts/PostComposer.php:376-384
- [ ] POSTS-135 — Status após salvar: "Rascunho salvo."; após revisão interna: "Enviado para revisão interna."; após pedido com aprovadores: "Enviado para o cliente aprovar — {n} e-mail(s) a caminho." ({n} = links emitidos); sem aprovador cadastrado: "Pedido aberto. Nenhum aprovador cadastrado: copie o link em Aprovações para enviar à mão." — fonte: app/Livewire/Posts/PostComposer.php:338, 359, 367-369
- [ ] POSTS-136 — Indicador do autosave: "salvo automaticamente às {HH:MM:SS}" (fuso do cliente). — fonte: resources/views/livewire/posts/post-composer.blade.php:182-184; app/Livewire/Posts/PostComposer.php:327

### Ações de post (exceções de domínio)

- [ ] POSTS-137 — SyncPostMedia acima do máximo: "{rótulo do tipo} aceita no máximo {n} {mídia|itens}." — "mídia" quando o máximo é 1 (ex.: "Reel aceita no máximo 1 mídia."), "itens" senão (ex.: "Carrossel aceita no máximo 10 itens."). — fonte: app/Actions/Posts/SyncPostMedia.php:27-34
- [ ] POSTS-138 — Mídia de outro cliente: "Há mídia de outro cliente nesta seleção." (ver AUTH-126); mídia repetida: "A mesma mídia foi adicionada duas vezes." — fonte: app/Actions/Posts/SyncPostMedia.php:76-82
- [ ] POSTS-139 — Reagendar post publicado/publicando: "Um post publicado não pode ser reagendado." / "Um post publicando não pode ser reagendado." — fonte: app/Actions/Posts/ReschedulePost.php:22-27
- [ ] POSTS-140 — Resumos de versão: "Rascunho criado" (criação), "Conteúdo alterado" (edição sem resumo), "Reagendado de {dd/mm/aaaa HH:MM|sem data} para {dd/mm/aaaa HH:MM|sem data}" (calendário). — fonte: app/Actions/Posts/CreatePost.php:45; app/Actions/Posts/UpdatePost.php:60; app/Actions/Posts/ReschedulePost.php:41-45
- [ ] POSTS-141 — Transição ilegal: "Transição de status ilegal: {de} → {para}." — fonte: app/Support/Exceptions/InvalidStateTransition.php:21-25

### Páginas e calendário

- [ ] POSTS-142 — "Novo post" sem nenhum cliente acessível: redireciona para `/painel/clientes` com erro "Você precisa de ao menos um cliente atribuído para criar posts." (chave `client`, exibido no alerta de erro do layout). — fonte: app/Http/Controllers/Agency/PostEditorController.php:23-26; resources/views/layouts/app.blade.php:95-97
- [ ] POSTS-143 — Editar post aprovado ou agendado (alerta informativo): "Este post já foi aprovado. Qualquer alteração cria uma versão nova, devolve o post para o cliente e invalida os links de aprovação já enviados." — fonte: resources/views/agency/posts/edit.blade.php:10-15
- [ ] POSTS-144 — Editar post não editável (alerta de erro): "Este post está {rótulo do status em minúsculas} e não pode mais ser editado." (na prática inalcançável; ver Casos de borda). — fonte: resources/views/agency/posts/edit.blade.php:6-9
- [ ] POSTS-145 — Calendário, sucesso do arrastar: "“{legenda até 30 caracteres}” foi para {dd/mm/aaaa HH:MM}."; falha: a mensagem de ReschedulePost. — fonte: app/Livewire/Calendar/EditorialCalendar.php:214-219

### Tarefas

- [ ] POSTS-146 — Criar tarefa: `title` obrigatório, texto, até 255 (atributo "título"); `dueAt` data (sem atributo próprio); `clientIdForNew` obrigatório inteiro (atributo "cliente"); mensagens no texto padrão do framework. Só o erro de `title` é exibido no formulário. — fonte: app/Livewire/Tasks/TaskBoard.php:92-96; resources/views/livewire/tasks/task-board.blade.php:17-21

## Permissões e isolamento entre clientes

- [ ] POSTS-147 — Rotas do painel deste subsistema (`/painel/calendario`, `/painel/tarefas`, `/painel/posts/novo`, `/painel/posts/{post}`, `/painel/posts/{post}/editar`) exigem login e usuário da agência; usuário do portal é redirecionado para `/portal` (ver AUTH sobre o middleware `agency`). — fonte: routes/web.php:141, 152-163; tests/Feature/Tenancy/TenantIsolationTest.php:105-112
- [ ] POSTS-148 — `{post}` na URL é resolvido pelo ULID **sem** escopo de tenant (mas respeitando soft delete): post de outro cliente chega ao controller e a negativa vem da policy (403); post excluído → 404. — fonte: app/Providers/AppServiceProvider.php:122-145
- [ ] POSTS-149 — Calendário: autoriza `viewAny` de Post (`posts.view`); tarefas: `viewAny` de Task (`tasks.view`); novo post: `create` de Post (`posts.create`); página do post: `view` (`posts.view` no cliente); editar: `update` (`posts.update` no cliente **e** status editável). — fonte: app/Http/Controllers/Agency/CalendarController.php:17; app/Http/Controllers/Agency/TaskController.php:17; app/Http/Controllers/Agency/PostEditorController.php:19, 39; app/Http/Controllers/Agency/PostController.php:15
- [ ] POSTS-150 — PostPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update` = `allows(posts.update)` **e** `status.isEditable()`; `delete`/`restore`/`forceDelete` = `allows(posts.delete)` **e** status ≠ `published`; `schedule` e `reschedule` = `allows(posts.schedule)`; `publish` = `allows(posts.publish)`; `reviewInternally` = `allows(posts.review_internal)`; `requestApproval` = `allows(approvals.request)`; `decide` = `allows(approvals.decide)`. — fonte: app/Policies/PostPolicy.php:17-92
- [ ] POSTS-151 — Negar por permissão é 403; negar por estado (reagendar publicado) é uma frase explicando o porquê — por isso `reschedule` só olha a permissão e o estado é checado em ReschedulePost. — fonte: app/Policies/PostPolicy.php:81-92
- [ ] POSTS-152 — PostVersionPolicy: `viewAny` = global `posts.view`; `view` = pode ver o post; `create`, `update`, `delete` = sempre falso (histórico imutável). — fonte: app/Policies/PostVersionPolicy.php:13-40
- [ ] POSTS-153 — PostMediaPolicy: `viewAny` = global `posts.view`; `view` = pode ver o post; `create` = global `posts.update`; `update`/`delete` = pode editar o post. — fonte: app/Policies/PostMediaPolicy.php:13-40
- [ ] POSTS-154 — TaskPolicy: `viewAny` = global `tasks.view`; `view` = `allows(tasks.view)`; `create` = global `tasks.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(tasks.manage)`. — fonte: app/Policies/TaskPolicy.php:16-49
- [ ] POSTS-155 — CampaignPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `campaigns.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(campaigns.manage)` (ver AUTH-140). — fonte: app/Policies/CampaignPolicy.php:16-49
- [ ] POSTS-156 — BriefPolicy: `viewAny` = global `briefs.view`; `view` = `allows(briefs.view)`; `create` = global `briefs.create`; `update`/`delete`/`restore`/`forceDelete` = `allows(briefs.manage)`. — fonte: app/Policies/BriefPolicy.php:16-49
- [ ] POSTS-157 — CalendarEventPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `calendar.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(calendar.manage)`. — fonte: app/Policies/CalendarEventPolicy.php:16-49
- [ ] POSTS-158 — HashtagSetPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update`/`delete` = `allows(posts.update)` (sem restore/forceDelete). — fonte: app/Policies/HashtagSetPolicy.php:16-39
- [ ] POSTS-159 — Quem pode o quê neste subsistema (matriz de papéis, ver AUTH-061 e seguintes): ver posts — todos os papéis; criar/editar posts — owner, admin, gestor, criador; excluir post — owner, admin, gestor; reagendar no calendário (`posts.schedule`) — owner, admin, gestor (criador recebe 403 ao arrastar); campanhas e eventos (`campaigns.manage`, `calendar.manage`) — owner, admin, gestor; tarefas (`tasks.view`/`tasks.manage`) — owner, admin, gestor, criador; briefings: ver — todos, criar — owner, admin, gestor, client_admin, gerir — owner, admin, gestor. — fonte: app/Support/Enums/Permission.php:68-125
- [ ] POSTS-160 — `allows` = usuário ativo + alcança o cliente + papel com a permissão; `allowsGlobally` (index/create) = usuário ativo + permissão, sem olhar cliente (ver AUTH-132 a 134). — fonte: app/Policies/Concerns/TenantAware.php:17-38
- [ ] POSTS-161 — Listagens do calendário e do quadro de tarefas passam pelo escopo de tenant: sem cliente escolhido agregam todos os clientes acessíveis e nunca mostram registro de cliente alheio; usuário sem cliente vinculado não vê nada. — fonte: app/Models/Scopes/ClientScope.php:18-45; tests/Feature/Posts/CalendarTest.php:119-143; tests/Feature/Posts/Phase2PagesTest.php:110-119
- [ ] POSTS-162 — Ações do calendário e do quadro recebem **id inteiro** e buscam sob escopo: post/tarefa de cliente inacessível → "não encontrado" (404), não 403; o cliente de "Nova tarefa" também é buscado sob escopo. — fonte: app/Livewire/Calendar/EditorialCalendar.php:204; app/Livewire/Tasks/TaskBoard.php:82, 98
- [ ] POSTS-163 — Mídia de outro cliente nunca entra num post: SyncPostMedia consulta sem escopo para enxergar a mídia alheia e recusa. — fonte: app/Actions/Posts/SyncPostMedia.php:56-78; tests/Feature/Posts/PostLifecycleTest.php:89-102
- [ ] POSTS-164 — Novo post: a lista de clientes é a dos acessíveis (sob escopo, por nome); `?cliente={ulid}` fora dessa lista → 404. Calendário e tarefas: `?cliente={ulid}` fora da lista é ignorado (visão agregada). — fonte: app/Http/Controllers/Agency/PostEditorController.php:21-32; app/Http/Controllers/Agency/CalendarController.php:19-24; app/Http/Controllers/Agency/TaskController.php:19-23
- [ ] POSTS-165 — Página do post mostra comentários pelo escopo `visibleTo`: usuário da agência vê internos e externos; usuário de cliente (ou visitante) só os não internos. — fonte: app/Http/Controllers/Agency/PostController.php:17-20; app/Models/Comment.php:71-78
- [ ] POSTS-166 — No portal, o cliente só vê o próprio post (`/portal/posts/{ulid}` de outro cliente → 403); não há calendário nem briefings no portal (itens "em breve"). — fonte: app/Http/Controllers/Portal/PostController.php:13-23; resources/views/layouts/portal.blade.php:5-11; tests/Feature/Tenancy/TenantIsolationTest.php:38-56

## Telas e estados

### Novo post e Editar post

- [ ] POSTS-167 — `/painel/posts/novo`: título "Novo post", subtítulo = nome do cliente; cliente padrão = primeiro por nome; com mais de um cliente, seletor "Cliente" (envia ao trocar, por `?cliente={ulid}`) com a nota "Trocar o cliente recomeça o rascunho: mídia e contas pertencem a um cliente só."; abaixo, o composer. — fonte: resources/views/agency/posts/create.blade.php:1-22; app/Http/Controllers/Agency/PostEditorController.php:28-34
- [ ] POSTS-168 — `/painel/posts/{ulid}/editar`: título "Editar post", subtítulo = nome do cliente; alerta informativo para aprovado/agendado; composer carregado com o post. — fonte: resources/views/agency/posts/edit.blade.php:1-17; app/Http/Controllers/Agency/PostEditorController.php:37-44

### Composer

- [ ] POSTS-169 — Layout: editor e preview lado a lado a partir de 1024 px (preview com 380 px, fixo ao rolar); abaixo disso o preview vai para baixo do editor. — fonte: resources/views/livewire/posts/post-composer.blade.php:6-7, 188
- [ ] POSTS-170 — Bloco de bloqueios no topo, só quando houver: título "Resolva antes de enviar para aprovação" e cada item como "· {erro}"; cada aviso de mídia vira um alerta informativo. — fonte: resources/views/livewire/posts/post-composer.blade.php:9-22
- [ ] POSTS-171 — Seção de tipo e conta: "Tipo" com os 5 tipos; "Conta" com "A definir" e "{@usuário} · {Business|Creator}" para cada conta. — fonte: resources/views/livewire/posts/post-composer.blade.php:24-44; app/Models/SocialAccount.php:149-152
- [ ] POSTS-172 — "Publicar também em": só para post novo e cliente com mais de uma conta; nota "Cada conta recebe um post independente, com seu próprio ciclo de aprovação."; uma caixa de seleção por conta diferente da principal (rótulo `@usuário`). — fonte: resources/views/livewire/posts/post-composer.blade.php:46-64
- [ ] POSTS-173 — Seção "Mídia": contador "{selecionadas}/{máximo do tipo}"; erro do campo `media`; miniaturas em grade (3 colunas, 5 a partir de 640 px) com o número da posição, e botões "←" ("Mover para a esquerda", desabilitado no primeiro), "✕" ("Remover") e "→" ("Mover para a direita", desabilitado no último) visíveis ao passar o mouse ou com foco; botão "Escolher da biblioteca"/"Fechar biblioteca" que abre a biblioteca em modo seleção (ver MIDIA-256). — fonte: resources/views/livewire/posts/post-composer.blade.php:67-105
- [ ] POSTS-174 — Seção "Legenda": textarea com placeholder "Escreva a legenda. Hashtags contam; emojis também." (atualiza 400 ms após parar de digitar); contadores "{n}/2200 caracteres", "{n}/30 hashtags", "{n}/50 menções", cada um em vermelho e negrito quando passa do limite; acima de 125 caracteres, em âmbar, "corta em 125 caracteres no feed". — fonte: resources/views/livewire/posts/post-composer.blade.php:107-128
- [ ] POSTS-175 — Conjuntos de hashtags (só se o cliente tiver algum): um botão "+ {nome}" por conjunto, que aplica o conjunto à legenda. — fonte: resources/views/livewire/posts/post-composer.blade.php:130-138
- [ ] POSTS-176 — "Primeiro comentário" (oculto para Story): placeholder "Publicado logo após o post — bom lugar para o bloco de hashtags." (atualiza ao sair do campo). — fonte: resources/views/livewire/posts/post-composer.blade.php:140-144
- [ ] POSTS-177 — "Agendar para": campo data-hora local; com sugestão, em verde, "Melhores horários desta conta pelo histórico: {HHh} ({engajamento com 1 casa e vírgula}% de engajamento), …." (ex.: "18h (8,0% de engajamento), 09h (1,0% de engajamento)."); abaixo, o texto auxiliar local/UTC. — fonte: resources/views/livewire/posts/post-composer.blade.php:147-163
- [ ] POSTS-178 — "Campanha": "Sem campanha" e o nome de cada campanha do cliente. — fonte: resources/views/livewire/posts/post-composer.blade.php:165-173
- [ ] POSTS-179 — Rodapé: "Salvar rascunho", "Enviar para aprovação" (desabilitado enquanto houver bloqueio) e o indicador do autosave. — fonte: resources/views/livewire/posts/post-composer.blade.php:177-185

### Preview do Instagram ("Como vai aparecer")

- [ ] POSTS-180 (corrigido) — Rótulo "Como vai aparecer"; o preview usa o **nome de usuário sem "@"** da conta escolhida (`username`, como no Instagram; "suaconta" quando não há conta escolhida **ou** a conta não tem `username` — aqui não há o recuo para `display_name` de `handle()`), a **primeira** mídia, a legenda e o corte em 125 caracteres (`mb_substr` dos primeiros 125 pontos de código). — fonte: resources/views/livewire/posts/post-composer.blade.php:188-197; resources/views/partials/instagram-preview.blade.php:1-8
- [ ] POSTS-181 (corrigido) — Story: moldura de celular 9:16 com a mídia (sem mídia, fundo escuro sem texto), barra de progresso, avatar com a primeira letra do nome de usuário (como está escrita) e o nome de usuário sem "@"; abaixo, "Stories não têm legenda." — fonte: resources/views/partials/instagram-preview.blade.php:12-27
- [ ] POSTS-182 (corrigido) — Reel: moldura 9:16 com a mídia, o nome de usuário sem "@" e a legenda (cortada em 125 se passar, sem "… mais") em até 2 linhas sobre degradê. — fonte: resources/views/partials/instagram-preview.blade.php:29-40
- [ ] POSTS-183 (corrigido) — Feed e carrossel: cartão com avatar (primeira letra) e nome de usuário sem "@", mídia quadrada (sem mídia: "sem mídia"), com mais de uma mídia o selo "1/{n}" e os pontinhos de navegação (o primeiro azul); legenda precedida do nome de usuário (sem "@") em negrito, quebras de linha preservadas, e "… mais" quando cortada em 125. — fonte: resources/views/partials/instagram-preview.blade.php:42-81

### Página do post

- [ ] POSTS-184 — `/painel/posts/{ulid}`: título "Post", subtítulo = nome do cliente; selos de status e de aprovação; "versão {n}"; legenda (quebras preservadas) ou "Sem legenda."; caixa "Primeiro comentário" quando houver; "Tipo", "Conta" (`@usuário` ou "—") e "Agendamento" (local com UTC ao lado, ou "—"); contadores "{n}/2200 caracteres · {n}/30 hashtags · {n}/50 menções". — fonte: resources/views/agency/posts/show.blade.php:1-43
- [ ] POSTS-185 — Seção "Conversa": por comentário, autor (nome do usuário, `guest_name` ou "Convidado"), selo "interno" quando interno, texto e data-hora no fuso do cliente; vazio: "Nenhum comentário" / "Comentários internos e do cliente aparecem aqui, presos à versão do post." — fonte: resources/views/agency/posts/show.blade.php:46-67; app/Models/Comment.php:80-83
- [ ] POSTS-186 — A página do post não mostra mídia, histórico de versões, log de publicação nem botões (editar, reagendar, cancelar, excluir). — fonte: resources/views/agency/posts/show.blade.php:1-69

### Calendário

- [ ] POSTS-187 — `/painel/calendario`: título "Calendário", subtítulo = nome do cliente ou "Todos os clientes"; com mais de um cliente acessível, seletor (rótulo só para leitor de tela "Cliente") com "Todos os clientes" e um item por cliente, enviando ao trocar (`?cliente={ulid}`). — fonte: resources/views/agency/calendar.blade.php:1-18; app/Http/Controllers/Agency/CalendarController.php:15-27
- [ ] POSTS-188 — Barra: "←" ("Período anterior"), "Hoje", "→" ("Próximo período"), rótulo do período; abas "Mês", "Semana", "Lista", "Grade" (`role="tab"`, `aria-selected` na ativa); "Mês" e "Semana" escondidas abaixo de 768 px. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:8-28
- [ ] POSTS-189 — `feedback` aparece num alerta de sucesso abaixo da barra (inclusive quando é a mensagem de recusa). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:30-32
- [ ] POSTS-190 — Filtros: "Todos os status" + rótulos; "Todos os tipos" + rótulos; "Todas as contas" + `@usuário` (só se houver contas); "Todas as campanhas" + nomes (só se houver campanhas); cada um com `aria-label` ("Filtrar por status", "por tipo", "por conta", "por campanha"). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:34-66
- [ ] POSTS-191 — Mês/Semana (a partir de 768 px): cabeçalho "Seg Ter Qua Qui Sex Sáb Dom"; cada dia com o número (negrito na cor da marca quando é hoje), dias fora do mês esmaecidos (40%) na visão mês, e um chip por post com "{HH:MM} {legenda ou rótulo do tipo, cortado em 22 caracteres com '...'}", cor do status, link para a página do post e dica "{dd/mm/aaaa HH:MM} — {status}"; o dia aceita soltar um post. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:68-104
- [ ] POSTS-192 — Abaixo de 768 px, mês e semana viram a lista empilhada (mesmos posts agrupados por dia). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:106-109
- [ ] POSTS-193 — Lista: dias em ordem crescente com cabeçalho "{dia da semana curto}, {dd} de {mês}" em pt-BR (ex.: "dom, 15 de março"); por post, miniatura da primeira mídia (ou quadro vazio), legenda ou rótulo do tipo cortado em 60 caracteres com '...' (link para o post), linha "{HH:MM} · {tipo} · {@conta ou 'conta a definir'}" e selo do status. — fonte: resources/views/livewire/calendar/partials/lista.blade.php:1-32
- [ ] POSTS-194 — Lista vazia: "Nenhum post neste período" / "Use as setas para navegar, ou crie um post para o calendário começar a encher." — fonte: resources/views/livewire/calendar/partials/lista.blade.php:33-39
- [ ] POSTS-195 — Grade de feed: 3 colunas de quadrados (largura máx. ~672 px), miniatura da primeira mídia com carregamento preguiçoso, ícone "❏" quando há mais de uma mídia, dica com a data de publicação (`dd/mm/aaaa`), link para o post; vazia: "Nada publicado ainda" / "A grade simula o perfil do Instagram e mostra apenas o que já foi publicado." — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:117-143

### Tarefas

- [ ] POSTS-196 — `/painel/tarefas`: título "Tarefas", subtítulo = nome do cliente ou "Todos os clientes"; seletor de cliente igual ao do calendário (só com mais de um cliente). — fonte: resources/views/agency/tasks.blade.php:1-18; app/Http/Controllers/Agency/TaskController.php:15-26
- [ ] POSTS-197 — Barra: caixa "Só as minhas"; com cliente escolhido, botão "Nova tarefa" (vira "Cancelar" com o formulário aberto). — fonte: resources/views/livewire/tasks/task-board.blade.php:2-13
- [ ] POSTS-198 — Formulário de nova tarefa: "Título" (obrigatório, erro abaixo), "Responsável" ("Ninguém" + pessoas da agência no cliente), "Prazo" (data-hora local), "Prioridade" (Baixa, Normal, Alta, Urgente; padrão Normal), botão "Criar tarefa". — fonte: resources/views/livewire/tasks/task-board.blade.php:15-49; app/Livewire/Tasks/TaskBoard.php:37
- [ ] POSTS-199 (corrigido) — Colunas (4, lado a lado a partir de 768 px): título com o rótulo do status e a contagem; cartões arrastáveis com título, uma linha com o nome do cliente seguido de " · {responsável}" **só quando há responsável** (sem responsável não há texto substituto) e, se houver prazo, a data (`dd/mm/aaaa` no fuso do cliente) — atrasada em vermelho e negrito com o prefixo "atrasada · "; coluna sem tarefas mostra "vazio"; soltar numa coluna move a tarefa. — fonte: resources/views/livewire/tasks/task-board.blade.php:51-84
- [ ] POSTS-200 — O cartão não mostra prioridade nem descrição, e não há edição nem exclusão de tarefa na tela. — fonte: resources/views/livewire/tasks/task-board.blade.php:62-75

### Menus

- [ ] POSTS-201 — Menu do painel: "Calendário" (`/painel/calendario`) e "Tarefas" (`/painel/tarefas`) ativos, sem "em breve" (não há item de menu para "Novo post"). — fonte: resources/views/layouts/app.blade.php:2-13; tests/Feature/Posts/Phase2PagesTest.php:41-51
- [ ] POSTS-202 — Menu do portal: "Calendário" e "Solicitações" desabilitados com "em breve" (dica "Disponível em uma fase seguinte"); na barra inferior móvel (4 itens), os "em breve" vão para o fim. — fonte: resources/views/layouts/portal.blade.php:5-11, 74-83; resources/views/components/nav-item.blade.php:12-17

## Jobs, agendamentos e e-mails

- [ ] POSTS-203 — Este subsistema não tem job nem agendamento próprio: não há lembrete de prazo de tarefa, aviso de atribuição de tarefa, rotina de campanhas, briefings ou eventos. — fonte: routes/console.php:34-134; app/Notifications/
- [ ] POSTS-204 — O salvamento automático do composer é disparado pela tela (a cada 20 s), não por agendador. — fonte: resources/views/livewire/posts/post-composer.blade.php:7
- [ ] POSTS-205 — "Enviar para aprovação" (sem revisão interna) notifica cada usuário do cliente com `type = client`, ativo e papel `client_admin` com `PostAwaitingApproval` (enfileirada; canais e-mail e in-app), assunto "Aprovação pendente — {cliente}" e link mágico próprio; sem aprovador, só emite um link sem e-mail (detalhes na lista de aprovação). — fonte: app/Actions/Approvals/SendApprovalRequest.php:38-64; app/Notifications/PostAwaitingApproval.php:20-60
- [ ] POSTS-206 — Revisão interna não envia e-mail nem notificação. — fonte: app/Livewire/Posts/PostComposer.php:353-363
- [ ] POSTS-207 — Os escopos de `Post` (seção "Post: invariantes, consultas e utilitários") alimentam os agendamentos do motor: `despachar-publicacoes` (a cada minuto) e `checar-containers` (a cada minuto); o despachante pula post cuja versão atual difere da aprovada quando `approval_status ≠ not_required`. — fonte: routes/console.php:122-134; app/Console/Commands/DispatchDuePosts.php:35-60; app/Jobs/Publishing/CreateContainerJob.php:204-208
- [ ] POSTS-208 — Criação e edição de post geram registros de auditoria (spatie/activitylog) com antes/depois das colunas auditadas. — fonte: app/Models/Post.php:49-61; app/Models/Concerns/Auditable.php:17-29

## Integrações externas

- [ ] POSTS-209 — Nenhuma chamada HTTP direta neste subsistema; as regras abaixo vêm do Instagram e são aplicadas no composer para falhar antes do job. — fonte: app/Livewire/Posts/PostComposer.php:27-33
- [ ] POSTS-210 — Limites do Instagram aplicados: legenda 2200 caracteres, corte do feed em ~125, 30 hashtags ("o Instagram ignora tudo acima"), 50 menções, carrossel de 2 a 10 itens, post sem mídia não é publicável. — fonte: config/agency.php:77-85; app/Livewire/Posts/PostComposer.php:200-228
- [ ] POSTS-211 — Story por API exige conta Business (`account_type` da conta conectada); Creator é bloqueado no composer. — fonte: app/Support/Enums/PostType.php:37-41; app/Support/Enums/AccountType.php:20-23
- [ ] POSTS-212 — Story não leva legenda nem primeiro comentário na publicação (o composer ainda deixa digitar e grava a legenda). — fonte: app/Services/Publishing/MediaContainerBuilder.php:35; app/Jobs/Publishing/PublishContainerJob.php:130-133
- [ ] POSTS-213 — Melhor horário usa `metric_posts.engagement_rate` coletado dos insights do Instagram (lista de métricas); sem métrica, nada é sugerido. — fonte: app/Services/Metrics/MetricsSummary.php:92-103
- [ ] POSTS-214 — Regras de mídia (tipo, tamanho, dimensões, proporção, duração) vêm do validador da plataforma (lista de mídia, MIDIA-055/141). — fonte: app/Livewire/Posts/PostComposer.php:248-268

## Casos de borda

- [ ] POSTS-215 — Edição não limpa campos: como `toAttributes()` descarta nulos, apagar a legenda, o primeiro comentário ou a data, escolher "A definir" na conta ou "Sem campanha" num post existente **não** altera o valor gravado; e remover todas as mídias não sincroniza (a lista vazia é ignorada). — fonte: app/Support/DataObjects/PostData.php:57-70; app/Actions/Posts/UpdatePost.php:32-36
- [ ] POSTS-216 — Editar (inclusive pelo autosave) sobrescreve `created_by` com quem salvou por último, porque o composer passa `createdBy` = usuário logado e `created_by` está no fillable. — fonte: app/Livewire/Posts/PostComposer.php:395; app/Support/DataObjects/PostData.php:68; app/Models/Post.php:67
- [ ] POSTS-217 — Trocar só a campanha grava a mudança mas não gera versão (campanha fora do "conteúdo relevante"). — fonte: app/Actions/Posts/UpdatePost.php:67-83
- [ ] POSTS-218 — Composer novo: o primeiro autosave (20 s depois de abrir) já cria o post como rascunho — mesmo sem legenda nem mídia — e os irmãos das contas extras marcadas; a URL continua `/painel/posts/novo` e a seção "Publicar também em" some (post já existe). — fonte: app/Livewire/Posts/PostComposer.php:318-331, 398-403; resources/views/livewire/posts/post-composer.blade.php:46
- [ ] POSTS-219 — Cada tick do autosave com conteúdo diferente gera uma versão nova ("Conteúdo alterado"); num post aprovado/agendado, o primeiro tick com mudança já o devolve ao cliente e revoga os links. — fonte: app/Livewire/Posts/PostComposer.php:318-331; app/Actions/Posts/UpdatePost.php:41-60
- [ ] POSTS-220 — Erros de validação do salvamento (legenda > 5000, primeiro comentário > 2200, data inválida) e o erro de "Enviar para aprovação" (campo `caption`) não aparecem na tela: o composer só exibe o erro do campo `media`. — fonte: resources/views/livewire/posts/post-composer.blade.php:75; app/Livewire/Posts/PostComposer.php:345-349, 376-384
- [ ] POSTS-221 — Legenda entre 2201 e 5000 caracteres pode ser salva como rascunho, mas bloqueia o envio. — fonte: app/Livewire/Posts/PostComposer.php:218-220, 378
- [ ] POSTS-222 — "Salvar rascunho" com mais mídia do que o tipo aceita (ex.: trocou de Carrossel para Imagem com 3 mídias) ou com mídia de outro cliente faz SyncPostMedia lançar `InvalidArgumentException` sem tratamento (erro 500); o autosave engole o mesmo erro. — fonte: app/Livewire/Posts/PostComposer.php:333-341; app/Actions/Posts/SyncPostMedia.php:27-34
- [ ] POSTS-223 — Trocar o tipo para um com máximo menor mantém as mídias; o bloqueio mostra "… aceita no máximo 1 itens." — fonte: app/Livewire/Posts/PostComposer.php:204-206
- [ ] POSTS-224 — "Enviar para aprovação" não confere estado: a partir de `rejected` ou `failed` (e, com revisão interna, de qualquer estado sem transição para `in_review`, como `in_review` ou `awaiting_client`), `transitionTo` lança `InvalidStateTransition` sem tratamento (erro 500) — depois de o conteúdo já ter sido salvo. — fonte: app/Livewire/Posts/PostComposer.php:351-357; app/Actions/Approvals/RequestApproval.php:38-41; app/Support/Enums/PostStatus.php:60-71
- [ ] POSTS-225 — "Enviar para aprovação" não checa `approvals.request` (`requestApproval` da policy): o criador, que não tem essa permissão, envia pelo composer porque só `create`/`update` são autorizados. — fonte: app/Livewire/Posts/PostComposer.php:343-408; app/Support/Enums/Permission.php:95-103
- [ ] POSTS-226 — O composer não checa `posts.schedule`: o criador define e muda `scheduled_at` no composer, mas recebe 403 ao arrastar no calendário. — fonte: app/Livewire/Posts/PostComposer.php:374-408; app/Livewire/Calendar/EditorialCalendar.php:205
- [ ] POSTS-227 — Cliente com `approval_required = false`: o post nasce `not_required`, mas não há caminho na tela para aprová-lo/agendá-lo sem o cliente — "Enviar para aprovação" abre pedido normalmente e volta `approval_status` para `pending`; um rascunho nunca é publicado (`due` exige approved/scheduled). — fonte: app/Actions/Posts/CreatePost.php:31-33; app/Actions/Approvals/RequestApproval.php:38-43; app/Models/Post.php:186-192
- [ ] POSTS-228 — Editar post aprovado/agendado o leva a `awaiting_client` sem abrir pedido de aprovação nem enviar e-mail: o novo pedido só existe quando alguém clica "Enviar para aprovação" de novo. — fonte: app/Actions/Posts/UpdatePost.php:50-60
- [ ] POSTS-229 — Reagendar pelo calendário um post `approved`/`scheduled` de cliente com aprovação incrementa `current_version` sem mudar status nem `approved_version`: a aprovação deixa de valer para a versão atual, os links ficam obsoletos e o despachante pula o post ("versão atual difere da aprovada") sem aviso na tela. — fonte: app/Actions/Posts/ReschedulePost.php:31-47; app/Console/Commands/DispatchDuePosts.php:48-53
- [ ] POSTS-230 — Arrastar para um dia no passado é aceito (sem checagem de data). — fonte: app/Livewire/Calendar/EditorialCalendar.php:202-215; app/Actions/Posts/ReschedulePost.php:20-48
- [ ] POSTS-231 — Soltar no mesmo dia (mesmo horário) não gera versão, mas ainda mostra "… foi para …". — fonte: app/Actions/Posts/ReschedulePost.php:34-36; app/Livewire/Calendar/EditorialCalendar.php:214-216
- [ ] POSTS-232 — Visão agregada ("Todos os clientes"): intervalo e agrupamento por dia usam `AGENCY_DEFAULT_TIMEZONE`, enquanto o chip mostra a hora no fuso do cliente do post — um post de cliente em outro fuso pode cair num dia diferente do seu dia local. — fonte: app/Livewire/Calendar/EditorialCalendar.php:62-65, 159-165; resources/views/livewire/calendar/editorial-calendar.blade.php:97
- [ ] POSTS-233 — Início da semana: a grade e a visão semana usam `startOfWeek()` do Carbon 3, que segue a localidade (`pt_BR` → domingo; comportamento do framework), mas o cabeçalho é fixo "Seg … Dom" — com `APP_LOCALE=pt_BR` a coluna rotulada "Seg" recebe os domingos. A intenção declarada pelo cabeçalho é semana de segunda a domingo. — fonte: app/Livewire/Calendar/EditorialCalendar.php:108-113, 173-176; resources/views/livewire/calendar/editorial-calendar.blade.php:72-74; phpunit.xml:23; .env.example:13
- [ ] POSTS-234 — A grade de feed mostra **todos** os posts publicados (sem limite de data nem paginação), apesar do rótulo "Últimos 6 meses"; os filtros de status/tipo/conta/campanha também se aplicam (status ≠ publicado → grade vazia). — fonte: app/Livewire/Calendar/EditorialCalendar.php:110, 128, 141-147
- [ ] POSTS-235 — Na visão lista, ←/→ usam `addMonths` com transbordo: com âncora em 29–31, o mês seguinte pode ser pulado (ex.: 31/01 + 1 mês = 03/03). — fonte: app/Livewire/Calendar/EditorialCalendar.php:83-87
- [ ] POSTS-236 — A lista e o mês cobrem semanas inteiras: aparecem posts de dias do mês anterior/seguinte que caem nas semanas das pontas. — fonte: app/Livewire/Calendar/EditorialCalendar.php:111-114
- [ ] POSTS-237 — `view` inválido vindo da URL (sem passar por `setView`) renderiza o layout da grade com a consulta do mês (posts de qualquer status no intervalo). — fonte: app/Livewire/Calendar/EditorialCalendar.php:31-32, 145-148; resources/views/livewire/calendar/editorial-calendar.blade.php:69, 112, 118
- [ ] POSTS-238 — Posts sem `scheduled_at` nunca aparecem em mês, semana ou lista. — fonte: app/Livewire/Calendar/EditorialCalendar.php:147, 162
- [ ] POSTS-239 — No celular não há como reagendar: só existe arrastar (HTML5) no mês/semana, que ficam ocultos abaixo de 768 px; o "menu de ação" citado no comentário não existe. — fonte: app/Livewire/Calendar/EditorialCalendar.php:201; resources/views/livewire/calendar/editorial-calendar.blade.php:16-23, 70, 106-109
- [ ] POSTS-240 — Usuário com um único cliente acessível: não há seletor, então calendário e tarefas ficam na visão agregada — sem filtros de conta/campanha e sem o botão "Nova tarefa" (só com `?cliente={ulid}` digitado na URL). — fonte: resources/views/agency/calendar.blade.php:6; resources/views/agency/tasks.blade.php:6; resources/views/livewire/tasks/task-board.blade.php:8-12
- [ ] POSTS-241 — Não há link para "Novo post" nem para "Editar" em nenhuma tela (só por URL; a edição é aberta pelo redirecionamento após salvar); o estado vazio da página do cliente manda ir em "Calendário › Novo post", que não existe. — fonte: resources/views/agency/clients/show.blade.php:176-179; app/Livewire/Posts/PostComposer.php:340
- [ ] POSTS-242 — O alerta "Este post está … e não pode mais ser editado." nunca aparece: a policy `update` exige status editável e o controller já responde 403 antes. — fonte: app/Http/Controllers/Agency/PostEditorController.php:39; app/Policies/PostPolicy.php:32-36; resources/views/agency/posts/edit.blade.php:6-9
- [ ] POSTS-243 — Texto alternativo e capa: não há campo de `alt_text` no composer (o existente é preservado por id de mídia) e o composer não envia `thumbnail_offset_ms`; como SyncPostMedia recria as linhas, cada salvamento zera `thumbnail_offset_ms` e `cover_path`. — fonte: app/Livewire/Posts/PostComposer.php:85, 410-419; app/Actions/Posts/SyncPostMedia.php:42-50
- [ ] POSTS-244 — Escolher mídia pela biblioteca aberta no composer não altera `mediaIds` (o evento `midia-selecionada` não tem ouvinte; ver MIDIA-256); o mesmo vale para o evento `post-salvo`. — fonte: app/Livewire/Media/MediaLibrary.php:83-95; app/Livewire/Posts/PostComposer.php:337
- [ ] POSTS-245 — Mídia excluída (soft delete) que continua em `mediaIds` some da contagem e do preview, mas segue no payload salvo. — fonte: app/Livewire/Posts/PostComposer.php:119-133, 410-419
- [ ] POSTS-246 — O composer aceita conta desconectada/expirada (lista todas as contas e não bloqueia por status de conexão); o aviso "não tem conta" só aparece quando o cliente não tem nenhuma conta. — fonte: app/Livewire/Posts/PostComposer.php:101-105, 212-216
- [ ] POSTS-247 — Não há validação de que `socialAccountId`, `extraAccountIds`, `campaignId` (composer) e `assigneeId` (tarefa) pertencem ao cliente do registro; nem de que `priority` é um valor do enum (valor inválido lança erro de enum). — fonte: app/Livewire/Posts/PostComposer.php:376-396, 425-442; app/Livewire/Tasks/TaskBoard.php:92-108
- [ ] POSTS-248 — Posts irmãos: só na criação; cada CreatePost tem sua transação, então falha num irmão não desfaz o principal; nada na tela mostra o vínculo entre irmãos. — fonte: app/Livewire/Posts/PostComposer.php:398-403, 425-448
- [ ] POSTS-249 — `type` inválido no estado vira `feed_image` silenciosamente. — fonte: app/Livewire/Posts/PostComposer.php:95-99
- [ ] POSTS-250 — Para Story o campo de legenda continua visível e a legenda é gravada, embora não seja publicada. — fonte: resources/views/livewire/posts/post-composer.blade.php:107-110, 140; app/Services/Publishing/MediaContainerBuilder.php:35
- [ ] POSTS-251 — Tarefas: prazo guardado com hora, exibido só com a data; "atrasada" compara com o instante exato (uma tarefa de hoje às 09:00 aparece atrasada às 10:00). — fonte: app/Models/Task.php:76-81; resources/views/livewire/tasks/task-board.blade.php:70-74
- [ ] POSTS-252 — Tarefas: o formulário não tem descrição, checklist, post ou campanha relacionados (colunas existem sem uso); toda tarefa nasce "A fazer"; cartões concluídos continuam arrastáveis; mover para a mesma coluna salva sem mudar `completed_at`. — fonte: app/Livewire/Tasks/TaskBoard.php:31-44, 101-108; app/Actions/Tasks/MoveTask.php:13-20
- [ ] POSTS-253 — Ordem do quadro: `due_at is null, due_at` (sem prazo por último), escrita como SQL cru. — fonte: app/Livewire/Tasks/TaskBoard.php:55
- [ ] POSTS-254 — `Brief`, `CalendarEvent`, `PostVersion` e `PostMedia` declaram factory, mas as factories não existem no repositório. — fonte: app/Models/Brief.php:21; app/Models/CalendarEvent.php:20; app/Models/PostVersion.php:18; app/Models/PostMedia.php:14; database/factories/
- [ ] POSTS-255 — A imutabilidade de `post_versions` é garantida só pelo código e pela policy (sem trava no banco). — fonte: app/Policies/PostVersionPolicy.php:27-40; app/Models/PostVersion.php:12-15

## Comportamentos cobertos por testes

### tests/Feature/Posts/PostLifecycleTest.php

- [ ] POSTS-256 — `test_criar_post_grava_a_versao_1_com_a_midia_na_ordem`: carrossel com 5 mídias nasce `draft`, `current_version = 1`, 5 `post_media` com posições 0–4 e versão 1 com 5 itens no snapshot. — fonte: tests/Feature/Posts/PostLifecycleTest.php:40-59
- [ ] POSTS-257 — `test_horario_digitado_no_fuso_do_cliente_vai_para_o_banco_em_utc`: "2026-03-15 18:00" em `America/Sao_Paulo` grava `2026-03-15 21:00:00` UTC e volta como "15/03/2026 18:00". — fonte: tests/Feature/Posts/PostLifecycleTest.php:61-73
- [ ] POSTS-258 — `test_carrossel_recusa_o_decimo_primeiro_item`: 11 mídias → `InvalidArgumentException` com "no máximo 10". — fonte: tests/Feature/Posts/PostLifecycleTest.php:75-87
- [ ] POSTS-259 — `test_post_nao_aceita_midia_de_outro_cliente`: mídia de outro cliente → `InvalidArgumentException` com "outro cliente". — fonte: tests/Feature/Posts/PostLifecycleTest.php:89-102
- [ ] POSTS-260 — `test_editar_post_aprovado_devolve_para_o_cliente_e_invalida_a_aprovacao`: post aprovado (com `approved_version`) e link preso à versão 1; trocar a legenda → `awaiting_client`, `pending`, `approved_version` nulo, `current_version = 2` e link com `revoked_at`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:104-132
- [ ] POSTS-261 — `test_edicao_que_nao_muda_conteudo_nao_gera_versao_nova`: mesma legenda e tipo → versão continua 1 e status `approved`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:134-149
- [ ] POSTS-262 — `test_post_publicado_nao_se_move_no_calendario`: ReschedulePost de publicado → `DomainException` com "não pode ser reagendado". — fonte: tests/Feature/Posts/PostLifecycleTest.php:151-159
- [ ] POSTS-263 — `test_reagendar_rascunho_registra_a_mudanca_em_versao`: de 15/03 21:00 UTC para 20/03 23:00 UTC → grava a nova data, versão 2, resumo contendo "Reagendado". — fonte: tests/Feature/Posts/PostLifecycleTest.php:161-173
- [ ] POSTS-264 — `test_cliente_sem_aprovacao_obrigatoria_nasce_com_post_dispensado`: cliente com `approval_required = false` (vinculado ao usuário) → `approval_status = not_required`. — fonte: tests/Feature/Posts/PostLifecycleTest.php:175-190

### tests/Feature/Posts/ComposerAcceptanceTest.php

- [ ] POSTS-265 — `test_criterio_de_aceite_carrossel_de_cinco_imagens_agendado_aparece_no_calendario` (aceite da Fase 2): composer com Carrossel, conta, legenda, 5 mídias e "2026-03-15T18:00" → salvar cria 1 post carrossel com 5 mídias (posições 0–4), `scheduled_at` 21:00 UTC exibido "15/03/2026 18:00"; o calendário de março mostra "15/03", agrupa o post em `2026-03-15` e não tem `2026-03-16`. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:42-83
- [ ] POSTS-266 — `test_composer_bloqueia_envio_sem_midia`: só texto → bloqueio "Adicione ao menos uma mídia: o Instagram não publica post só com texto." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:85-93
- [ ] POSTS-267 — `test_composer_conta_caracteres_hashtags_e_mencoes`: "Olá @joao e @maria #um #dois #tres" → 2 menções, 3 hashtags, 34 caracteres. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:95-103
- [ ] POSTS-268 — `test_composer_avisa_o_ponto_de_corte_do_feed`: 100 caracteres não corta; 300 corta. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:105-112
- [ ] POSTS-269 — `test_composer_bloqueia_legenda_acima_de_2200_caracteres`: 2300 → "A legenda tem 2300 caracteres; o limite é 2200." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:114-120
- [ ] POSTS-270 — `test_composer_bloqueia_o_decimo_primeiro_item_do_carrossel`: 11 `toggleMedia` → ficam 10 e há erro em `media`. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:122-135
- [ ] POSTS-271 — `test_carrossel_com_um_item_so_e_bloqueado`: → "Carrossel precisa de pelo menos 2 itens; com um só, escolha Imagem ou Vídeo." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:137-149
- [ ] POSTS-272 — `test_post_sem_conta_do_instagram_e_bloqueado_com_o_proximo_passo`: sem contas → "Este cliente ainda não tem conta do Instagram conectada. Conecte uma na página do cliente antes de agendar."; com conta mas nenhuma escolhida → "Escolha a conta do Instagram que vai publicar este post." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:151-169
- [ ] POSTS-273 — `test_story_em_conta_creator_e_bloqueado`: Story + conta Creator + mídia 1080×1920 → "Stories por API exigem conta Business. Esta conta é Creator." — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:171-185
- [ ] POSTS-274 — `test_composer_mostra_o_horario_local_e_o_utc_lado_a_lado`: "2026-03-15T18:00" → "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC". — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:187-196
- [ ] POSTS-275 — `test_composicao_para_varias_contas_gera_posts_irmaos_independentes`: conta principal + 1 extra → 2 posts; o da conta extra tem `sibling_group_id` = id do principal, status `draft` e 1 mídia. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:198-219

### tests/Feature/Posts/CalendarTest.php

- [ ] POSTS-276 — `test_post_das_21h_utc_cai_no_dia_anterior_no_fuso_do_cliente`: 02/04 00:30 UTC agrupa em `2026-04-01` (não em 02). — fonte: tests/Feature/Posts/CalendarTest.php:33-50
- [ ] POSTS-277 — `test_arrastar_reagenda_preservando_o_horario`: 10/04 21:00 UTC (18:00 local) solto em 17/04 → "17/04/2026 18:00" e `2026-04-17 21:00:00` UTC. — fonte: tests/Feature/Posts/CalendarTest.php:52-67
- [ ] POSTS-278 — `test_post_publicado_nao_se_move_e_o_calendario_explica`: `feedback` contém "não pode ser reagendado" e a data não muda. — fonte: tests/Feature/Posts/CalendarTest.php:69-81
- [ ] POSTS-279 — `test_calendario_filtra_por_status_e_por_tipo`: maio com 2 Reels e 1 publicado → 3; tipo Reel → 2; status publicado → 1. — fonte: tests/Feature/Posts/CalendarTest.php:83-106
- [ ] POSTS-280 — `test_grade_de_feed_mostra_somente_o_que_ja_foi_publicado`: 1 publicado e 2 rascunhos → grade com 1. — fonte: tests/Feature/Posts/CalendarTest.php:108-117
- [ ] POSTS-281 — `test_visao_da_agencia_sem_cliente_agrega_todos_os_acessiveis`: gestor vinculado a 2 clientes, sem cliente escolhido → 2 posts de junho. — fonte: tests/Feature/Posts/CalendarTest.php:119-133
- [ ] POSTS-282 — `test_calendario_nao_mostra_post_de_cliente_alheio`: 3 posts de cliente não vinculado → 0. — fonte: tests/Feature/Posts/CalendarTest.php:135-143

### tests/Feature/Posts/Phase2PagesTest.php

- [ ] POSTS-283 (corrigido) — `test_paginas_da_fase_2_renderizam`: para o gestor, `/painel/calendario` (200, "Calendário"), `/painel/biblioteca` (200, "Biblioteca"; ver lista de mídia), `/painel/tarefas` (200, "Tarefas") e `/painel/posts/novo` (200, "Como vai aparecer") abrem. — fonte: tests/Feature/Posts/Phase2PagesTest.php:33-39
- [ ] POSTS-284 — `test_menu_nao_marca_mais_calendario_biblioteca_e_tarefas_como_em_breve`: o painel tem os links de calendário e tarefas (entre outros) e nenhuma ocorrência de "em breve" (ver CLIENTES-259). — fonte: tests/Feature/Posts/Phase2PagesTest.php:41-51
- [ ] POSTS-285 — `test_criador_nao_pode_abrir_o_editor_de_post_alheio`: criador do cliente A abrindo `/painel/posts/{ulid}/editar` de post do cliente B → 403. — fonte: tests/Feature/Posts/Phase2PagesTest.php:53-63
- [ ] POSTS-286 — `test_quadro_de_tarefas_move_entre_colunas`: `move` de `todo` para `doing` grava `doing`. — fonte: tests/Feature/Posts/Phase2PagesTest.php:65-76
- [ ] POSTS-287 — `test_tarefa_concluida_recebe_data_de_conclusao`: mover para `done` preenche `completed_at`. — fonte: tests/Feature/Posts/Phase2PagesTest.php:78-89
- [ ] POSTS-288 — `test_filtro_minhas_tarefas_esconde_as_dos_outros`: 1 minha e 2 de colega → 3 no quadro; com "Só as minhas" → 1. — fonte: tests/Feature/Posts/Phase2PagesTest.php:91-108
- [ ] POSTS-289 — `test_quadro_de_tarefas_nao_vaza_entre_clientes`: 4 tarefas de cliente alheio → quadro agregado com 0 (ver AUTH-288). — fonte: tests/Feature/Posts/Phase2PagesTest.php:110-119

### tests/Unit/Domain/PostStatusTransitionTest.php

- [ ] POSTS-290 — `test_o_caminho_feliz_completo_e_permitido`: draft → in_review → awaiting_client → approved → scheduled → publishing → published, cada passo permitido. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:18-36
- [ ] POSTS-291 — `test_rascunho_nao_pula_direto_para_publicando`: draft → publishing lança `InvalidStateTransition`. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:38-43
- [ ] POSTS-292 — `test_publicado_e_terminal`: published é terminal, sem transições; published → draft lança. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:45-53
- [ ] POSTS-293 — `test_falha_volta_para_publicando_no_retry`: publishing → failed e failed → publishing permitidos. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:55-59
- [ ] POSTS-294 — `test_editar_post_aprovado_devolve_para_o_cliente`: approved → awaiting_client e scheduled → awaiting_client permitidos. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:61-65
- [ ] POSTS-295 — `test_post_publicado_nao_se_move_no_calendario`: published e publishing não se movem; scheduled se move. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:67-72
- [ ] POSTS-296 — `test_model_recusa_transicao_ilegal` e `test_model_aceita_transicao_legal`: `Post::transitionTo(published)` a partir de draft lança; draft → in_review muda o status. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:74-92
- [ ] POSTS-297 — `test_nenhum_estado_transiciona_para_si_mesmo`: nenhum estado lista a si mesmo. — fonte: tests/Unit/Domain/PostStatusTransitionTest.php:94-103

### Testes de outros arquivos que exercitam este subsistema

- [ ] POSTS-298 — `DisplayTest`: 21:00 UTC → "15/03/2026 18:00" em Brasília; texto auxiliar "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC"; "2026-03-15 18:00" local → `2026-03-15 21:00:00` em UTC; nulo vira "—"; aplicação em UTC. — fonte: tests/Unit/Domain/DisplayTest.php:14-48
- [ ] POSTS-299 — `ReportsTest::test_melhor_horario_so_existe_com_trinta_posts_medidos`: com 29 posts medidos → vazio; com 31 (29 às 21:00 UTC com 8,0% e 2 às 12:00 UTC com 1,0%) → 1º horário 18 (8.0), 2º horário 9; o composer mostra "Melhores horários desta conta" e "18h". — fonte: tests/Feature/Reports/ReportsTest.php:125-154
- [ ] POSTS-300 — `MagicLinkApprovalTest::test_editar_o_post_derruba_o_link_ja_enviado`: depois de emitir o link, UpdatePost com legenda nova → a página do link diz "não está mais válido" e decidir responde 410. — fonte: tests/Feature/Approvals/MagicLinkApprovalTest.php:140-159
- [ ] POSTS-301 — `TenantIsolationTest`: aprovador do cliente A recebe 403 no post do cliente B pelo portal e 200 no próprio; com 3 posts em A, 5 em B e 2 tarefas em B, criador de A conta 3 posts e 0 tarefas; usuário sem vínculo não vê posts; o escopo só é suspenso explicitamente (`withoutRestriction`). — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:38-56, 80-103, 123-135
- [ ] POSTS-302 — `InternalCommentVisibilityTest::test_cliente_nao_ve_comentario_interno_na_tela_do_post`: o gestor vê o comentário interno em `/painel/posts/{ulid}`; o aprovador não o vê no portal. — fonte: tests/Feature/Tenancy/InternalCommentVisibilityTest.php:19-49
- [ ] POSTS-303 — `DashboardRenderingTest::test_criador_nao_publica_nem_aprova`: criador pode `update` no post, não pode `publish` nem `decide`. — fonte: tests/Feature/DashboardRenderingTest.php:94-102
- [ ] POSTS-304 — `PolicyCoverageTest`: Post, PostVersion, PostMedia, Task, Campaign, Brief, CalendarEvent e HashtagSet têm policy com viewAny/view/create/update/delete (ver AUTH-135). — fonte: tests/Feature/PolicyCoverageTest.php:21-49

## Itens acrescentados pela revisão

### Composer e envio para aprovação

- [ ] POSTS-305 — "Enviar para aprovação" **sem data** de agendamento é permitido (data vazia não entra nos bloqueios). O post aprovado sem `scheduled_at` nunca é publicado (`due` exige data), não aparece em mês, semana nem lista (POSTS-238) e, portanto, não pode ser arrastado; pôr a data pelo composer muda o "conteúdo relevante" e devolve o post ao cliente (POSTS-051). Com data, a comparação é com o instante atual (`isPast()`) e o campo só tem minutos: escolher o minuto corrente já bloqueia com "A data de agendamento já passou."; reabrir para edição um post cuja data já passou mostra o bloco de bloqueios mesmo sem intenção de enviar. — fonte: app/Livewire/Posts/PostComposer.php:238-246; app/Models/Post.php:186-192; app/Livewire/Calendar/EditorialCalendar.php:147, 162; app/Actions/Posts/UpdatePost.php:66-83
- [ ] POSTS-306 — Com contas extras marcadas, "Enviar para aprovação" num post novo cria os irmãos (POSTS-078) mas envia **só o principal**: os irmãos ficam `draft`, sem pedido nem link, e os bloqueios (Story em conta Creator etc.) só olham a conta principal — a conta de um irmão nunca é validada. — fonte: app/Livewire/Posts/PostComposer.php:343-372, 398-403, 425-448
- [ ] POSTS-307 — Hashtags e menções do **primeiro comentário** não entram nos contadores nem nos bloqueios (só a legenda é contada), embora o placeholder sugira pôr ali o bloco de hashtags. O único limite do primeiro comentário é a validação de 2200 caracteres do salvamento, que não está na lista de bloqueios: com mais de 2200, "Enviar para aprovação" fica habilitado e o clique falha na validação sem mensagem visível (POSTS-220); o autosave também deixa de salvar em silêncio. — fonte: app/Livewire/Posts/PostComposer.php:135-151, 192-255, 319-331, 351, 379; resources/views/livewire/posts/post-composer.blade.php:140-144
- [ ] POSTS-308 — Editar um post `awaiting_client` (inclusive pelo autosave) ou arrastá-lo no calendário incrementa `current_version` e torna obsoleto o link mágico já enviado ao cliente (POSTS-052) **sem aviso**: o alerta da tela de edição só existe para aprovado/agendado (POSTS-143), nenhum e-mail novo sai, o pedido pendente continua preso à versão anterior (`approvals.post_version`) e quem abrir o link vê "não está mais válido" até alguém clicar "Enviar para aprovação" de novo. — fonte: app/Actions/Posts/UpdatePost.php:41-60; app/Actions/Posts/ReschedulePost.php:38-47; app/Models/ApprovalLink.php:98-104; app/Actions/Approvals/RequestApproval.php:29-36; resources/views/agency/posts/edit.blade.php:6-15
- [ ] POSTS-309 — Post `failed` (falha transitória) de cliente com aprovação: editar o conteúdo (composer/autosave) ou arrastá-lo no calendário incrementa `current_version` sem mudar status nem `approved_version`; o despachante passa a pulá-lo em toda execução ("versão atual difere da aprovada") e não há caminho na tela para reaprovar — "Enviar para aprovação" a partir de `failed` lança `InvalidStateTransition` (POSTS-224). O post fica preso em "Falhou". — fonte: app/Actions/Posts/UpdatePost.php:47-60, 85-91; app/Actions/Posts/ReschedulePost.php:38-47; app/Console/Commands/DispatchDuePosts.php:47-54; app/Support/Enums/PostStatus.php:70
- [ ] POSTS-310 — Rascunhos órfãos: toda abertura de `/painel/posts/novo` que fica 20 s aberta cria um post pelo autosave (vazio, se nada foi preenchido); recarregar a página ou trocar o cliente no seletor depois disso abre um composer novo e deixa o rascunho anterior para trás — a nota "Trocar o cliente recomeça o rascunho" não apaga nada, e não há exclusão de post em nenhuma tela. — fonte: app/Livewire/Posts/PostComposer.php:318-331, 398-403; resources/views/agency/posts/create.blade.php:6-22; app/Policies/PostPolicy.php:38-42
- [ ] POSTS-311 — Aplicar conjunto de hashtags: o `trim` apara também o início da legenda existente; aplicar o mesmo conjunto duas vezes duplica as hashtags (sem deduplicar nem respeitar o limite de 30 — só o contador e o bloqueio acusam); conjunto com lista vazia só apara a legenda. `HashtagSet::find` roda sob o escopo de tenant mas **não** filtra pelo cliente do composer: o id de um conjunto de outro cliente acessível (chamada forjada) é aplicado. — fonte: app/Livewire/Posts/PostComposer.php:307-316; app/Models/HashtagSet.php:43-46
- [ ] POSTS-312 — Rótulo de conta `SocialAccount::handle()` — usado no seletor "Conta" e nas caixas de "Publicar também em" do composer, no filtro de conta e na lista do calendário e no campo "Conta" da página do post: "@{username}", senão `display_name`, senão "conta". No seletor do composer o tipo vem depois de " · " e fica vazio quando `account_type` é nulo ("@x · "). O preview usa outra regra (POSTS-180). — fonte: app/Models/SocialAccount.php:149-152; resources/views/livewire/posts/post-composer.blade.php:40, 58; resources/views/livewire/calendar/editorial-calendar.blade.php:53; resources/views/livewire/calendar/partials/lista.blade.php:24; resources/views/agency/posts/show.blade.php:30
- [ ] POSTS-313 — As setas da mídia usam o índice da lista **filtrada** (`selectedMedia`, sem as mídias não encontradas) e o aplicam a `mediaIds`: com uma mídia excluída ainda na lista (POSTS-245), "←"/"→" movem o item errado ("✕" usa o id e remove o certo). `toggleMedia` compara o máximo com `mediaIds` (contando as excluídas), enquanto o contador "{n}/{máximo}" conta só as encontradas. — fonte: resources/views/livewire/posts/post-composer.blade.php:71, 79-89; app/Livewire/Posts/PostComposer.php:119-133, 283, 297-305
- [ ] POSTS-314 — O autosave usa `wire:poll.20s` sem `.keep-alive`: com a aba em segundo plano o Livewire 3 reduz a frequência do polling (comportamento do framework), então "a cada 20 s" só vale com a aba visível. — fonte: resources/views/livewire/posts/post-composer.blade.php:7

### Calendário e quadro

- [ ] POSTS-315 — `anchor` vindo da URL vai direto para `Carbon::parse`: aceita qualquer texto que o PHP entenda ("next monday", "2026-03", "+1 week") e, com texto que ele não entende, a tela do calendário quebra (exceção, erro 500). `status` e `type` fora dos enums não dão erro: filtram por um valor inexistente e mostram o estado vazio. — fonte: app/Livewire/Calendar/EditorialCalendar.php:31-48, 72-75, 141-142; resources/views/livewire/calendar/editorial-calendar.blade.php:4
- [ ] POSTS-316 — Estados da tela do calendário: mês/semana no desktop sem nenhum post **não** têm estado vazio (só a grade de dias); no celular a visão padrão (`mes`) vira a lista, mas a aba ativa "Mês" está escondida, então nenhuma aba visível aparece selecionada; na grade, "←", "Hoje" e "→" mudam a âncora sem mudar nada na tela (o rótulo segue "Últimos 6 meses"); o `feedback` do arrastar não tem botão de fechar e continua na tela ao navegar, trocar de visão ou filtrar, até o próximo arrastar. — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:10-32, 68-110, 117-143; app/Livewire/Calendar/EditorialCalendar.php:79-98, 110, 128, 145-147; resources/views/components/alert.blade.php
- [ ] POSTS-317 — Cortes de texto com `Str::limit` (chip do mês/semana em 22, lista em 60, `feedback` do arrastar em 30): texto que cabe sai inteiro; o que passa é cortado por **largura de exibição** (`mb_strwidth`/`mb_strimwidth`: caracteres de largura dupla — CJK e, conforme a tabela do mbstring, emojis — contam 2), com os espaços finais aparados antes de acrescentar "..." (três pontos, não o caractere de reticências) (comportamento do framework). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:98; resources/views/livewire/calendar/partials/lista.blade.php:20; app/Livewire/Calendar/EditorialCalendar.php:216
- [ ] POSTS-318 — Soltar num dia do calendário ou numa coluna do quadro algo que não é um chip/cartão da página (arquivo ou texto arrastado de fora) chama `reschedule`/`move` com `arrastando = null` num parâmetro inteiro (erro do componente, sem mensagem amigável); `move(taskId, destino)` com destino fora de `TaskStatus` lança `ValueError` (`TaskStatus::from`). — fonte: resources/views/livewire/calendar/editorial-calendar.blade.php:85; resources/views/livewire/tasks/task-board.blade.php:54; app/Livewire/Calendar/EditorialCalendar.php:202; app/Livewire/Tasks/TaskBoard.php:80-85
- [ ] POSTS-319 — A coluna "Concluída" acumula todas as tarefas concluídas para sempre (sem limite, paginação, arquivamento ou recorte de período), e o quadro agregado carrega numa consulta só todas as tarefas de todos os clientes acessíveis. — fonte: app/Livewire/Tasks/TaskBoard.php:48-68
- [ ] POSTS-320 — Nova tarefa: o campo "Título" tem `required` no HTML, então o navegador barra o título vazio antes do servidor; só um título feito apenas de espaços chega ao componente e recebe o erro `required` do framework (que apara o texto antes de checar). — fonte: resources/views/livewire/tasks/task-board.blade.php:19-20; app/Livewire/Tasks/TaskBoard.php:92-96

### Página do post e listas de clientes

- [ ] POSTS-321 — "Conversa" lista os comentários do mais recente para o mais antigo (`latest()`), com o corpo **sem** preservar quebras de linha (ao contrário da legenda) e sem indicar a versão de cada comentário — a coluna `comments.post_version` existe, mas a tela não a mostra, apesar do texto do estado vazio ("presos à versão do post"). — fonte: app/Models/Post.php:142-145; resources/views/agency/posts/show.blade.php:51-66; database/migrations/2026_09_14_190600_create_comments_table.php:23
- [ ] POSTS-322 — As listas de clientes de "Novo post", Calendário e Tarefas (e o cliente padrão do novo post, o primeiro por nome) incluem clientes de qualquer status — "Pausado" e "Encerrado" também —, então é possível criar post e tarefa para cliente encerrado; só os clientes excluídos (soft delete) ficam de fora. — fonte: app/Http/Controllers/Agency/PostEditorController.php:21-30; app/Http/Controllers/Agency/CalendarController.php:19; app/Http/Controllers/Agency/TaskController.php:19; app/Support/Enums/ClientStatus.php:7-20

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
13. **Redirecionamento `navigate: true` + flash de sessão (`status`)** →
    `redirect()` do Next após a Server Action e mensagem de status por toast
    (cookie de flash ou estado de retorno da action), com os mesmos textos
    ("Rascunho salvo.", "Enviado para revisão interna.", "Enviado para o
    cliente aprovar — {n} e-mail(s) a caminho.", "Pedido aberto. Nenhum
    aprovador cadastrado: …").
14. **Imagens do composer, calendário e preview por `/midia/{ulid}/miniatura`**
    (sessão do Laravel) → `/api/midia/[ulid]/miniatura` com a policy
    (ARQUITETURA §7; ver MIDIA, Adaptações 15).
15. **Telas que o Laravel não tem** (campanhas, conjuntos de hashtags,
    briefings, eventos, camadas/datas comemorativas no calendário, calendário
    e "Solicitações" no portal) **não fazem parte da paridade**: os módulos
    `campaigns` e `briefs` do webapp começam com schema, enums, policies e os
    casos de uso existentes (SaveCampaign); qualquer tela nova é escopo novo,
    a decidir e registrar.
