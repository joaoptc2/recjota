# Paridade — Instagram (conexão OAuth, tokens, motor de publicação, webhook e saúde)

> Critério de aceite da reescrita do subsistema **instagram-publicacao**: cliente
> da Instagram API with Instagram Login, conexão de conta por OAuth, renovação
> de tokens, motor de publicação (despachante, container → status → publish,
> cota, carrossel em lotes, falha transitória x permanente, backoff, lock e
> idempotência), webhook e tela "Saúde das integrações". Fonte de verdade: o
> Laravel na raiz do repositório. Todos os caminhos em "fonte" são relativos à
> raiz do repositório (a partir de `webapp/`, prefixe `../`). Cada item só deve
> ser marcado quando houver código **e** teste no webapp que o demonstrem.
> Textos entre aspas são copiados do código; `{x}` indica valor interpolado.
> Onde outra lista de paridade já descreve o mesmo comportamento, o item aponta
> para ela (POSTS-, MIDIA-, CLIENTES-, AUTH-, METRICAS-, TELAS-) em vez de
> repetir o detalhe. Itens marcados "(lacuna do Laravel)" descrevem o que o
> código faz hoje e que provavelmente não é intencional: a reescrita deve
> reproduzir ou corrigir de forma consciente, registrando a decisão. Itens que
> só existem por causa da hospedagem compartilhada estão listados de novo, com
> o destino no webapp, em "Adaptações para a VPS".
>
> Os números INSTAGRAM-NNN são estáveis: outras listas (`midia-nuvem.md`)
> citam esses números. Itens acrescentados em revisões ganham o próximo número
> livre e entram na seção a que pertencem, por isso a numeração não é
> sequencial dentro das seções. A revisão crítica de 2026-12 pôs os seus itens
> (INSTAGRAM-372 a INSTAGRAM-394) em "Itens acrescentados pela revisão", no fim
> do documento, e marcou os itens corrigidos com "(corrigido)". Total:
> **394 itens**.

## Visão geral

A agência conecta a conta profissional do Instagram de cada cliente pela
**Instagram API with Instagram Login** (host `graph.instagram.com`, versão
`IG_API_VERSION`, padrão `v23.0`): o gestor clica em "Conectar Instagram" na
página do cliente, autoriza no Instagram com os escopos
`instagram_business_basic`, `instagram_business_content_publish` e
`instagram_business_manage_comments`, e o callback troca o `code` por um token
curto, depois por um token longo (60 dias) e lê o perfil (`/me`); a conta fica
em `social_accounts` com o token **cifrado**, identificada por plataforma +
`external_id` (uma conta só pode pertencer a um cliente da agência), com o
consentimento auditado. Um comando diário (03:00 UTC) renova os tokens que
vencem em até 10 dias e têm pelo menos 24 h; erro permanente marca a conta como
expirada e avisa os gestores por e-mail e notificação. O **motor de
publicação** roda sem intervenção humana: a cada minuto o despachante escolhe
até 20 posts aprovados/agendados cuja hora chegou (ou cuja nova tentativa
venceu, ou que ficaram presos), sempre na versão aprovada, e enfileira um job
idempotente por post + versão. O job trava o post (UPDATE condicional, lock de
15 min), valida a conta, consulta a **cota de 50 publicações por 24 h** (com
cache de 5 min e espelho local; esgotada → reagenda para a próxima janela
livre e avisa o gestor), expõe cada mídia por uma URL pública e cria o
container (carrossel: 2 a 10 filhos criados em lotes de 4 por execução e depois
o pai). A checagem de status repete a cada 60 s por até 5 min; `FINISHED`
dispara o `media_publish`, depois o permalink e o primeiro comentário (falhas
nesses dois não desfazem a publicação). Toda chamada vira uma linha em
`publish_logs` com o token mascarado. Falha **permanente** (token revogado,
permissão negada, mídia recusada, ponte de mídia) não tenta de novo e gera
alerta acionável; falha **transitória** (rede, 5xx, rate limit, timeout de
processamento) entra no backoff 1m/5m/15m/1h/4h e desiste na 6ª tentativa —
uma falha transitória no `media_publish` mantém o container para o retry não
criar outro. O webhook confere a assinatura HMAC e só registra o evento. A
tela **Saúde das integrações** mostra, por conta, semáforo, validade do token,
cota da janela, último erro e as últimas 20 chamadas do motor; tudo é técnico e
exclusivo da agência com `integrations.manage` (owner, admin, gestor).

## Regras de negócio

### Modelo de dados, enums e configuração

- [x] INSTAGRAM-001 — Tabela `social_accounts`: `id`, `ulid` (único), `client_id` (FK `clients`, cascade), `platform` (string 20), `external_id` (string 64 — o ID da conta profissional), `username`, `display_name`, `avatar_url` (nulos), `account_type` (string 16, padrão `business`), `access_token` e `refresh_token` (text, nulos, sempre cifrados em repouso), `token_expires_at` (timestamp nulo, indexado), `scopes` (json nulo), `connection_status` (string 16, padrão `connected`, indexado), `last_error` (text nulo), `last_synced_at` (nulo), timestamps e `deleted_at`. Índice `(client_id, platform)` e **único `(platform, external_id)`**. — fonte: database/migrations/2026_09_14_190200_create_social_accounts_table.php:11-35
  - **No webapp:** mesmas colunas, únicos e índices, com os tipos do Postgres (`text` no lugar de `string(n)`, `jsonb`, `timestamptz`; §3.1) (`tests/integration/instagram/schema.test.ts`: "social_accounts: colunas, únicos (platform, external_id) e ulid, índices e chaves").
- [x] INSTAGRAM-002 — Colunas de ciclo de vida e consentimento em `social_accounts`: `token_refreshed_at` (nulo; é a idade do token usada pela renovação, porque `updated_at` muda com qualquer edição), `consent_given_at` (nulo), `consent_given_by` (FK `users`, null on delete). — fonte: database/migrations/2026_09_21_100000_add_token_lifecycle_to_social_accounts_table.php:7-24
  - **No webapp:** `token_refreshed_at`, `consent_given_at` e `consent_given_by` (chave para `users` com `set null`) (`tests/integration/instagram/schema.test.ts`: "social_accounts: colunas, únicos (platform, external_id) e ulid, índices e chaves").
- [x] INSTAGRAM-003 — Tabela `publishing_quotas` (espelho local da cota): `id`, `social_account_id` (FK cascade), `window_start` (timestamp), `used_count` (smallint sem sinal, padrão 0), `quota_total` (smallint sem sinal, padrão 50), `checked_at` (nulo), timestamps; único `(social_account_id, window_start)`. — fonte: database/migrations/2026_09_14_190200_create_social_accounts_table.php:37-49
  - **No webapp:** mesma tabela, com `integer` no lugar de `smallint` sem sinal (`tests/integration/instagram/schema.test.ts`: "publishing_quotas: espelho da cota com único (social_account_id, window_start)"); quem grava o espelho é o motor (Fase C, passo C2); a tela de saúde só lê.
- [x] INSTAGRAM-004 — Tabela `publish_logs`: `id`, `post_id` (FK cascade), `attempt` (tinyint sem sinal, padrão 1), `stage` (string 16), `request` e `response` (json nulos), `succeeded` (bool, padrão falso), `error` (text nulo), só `created_at` (nulo, UTC; sem `updated_at`). Índices `(post_id, created_at)` e `publish_logs_created_idx (created_at)`. — fonte: database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:31-45; database/migrations/2026_09_22_120000_add_phase7_indexes.php:37-39
  - **No webapp:** mesma tabela, `attempt` em `smallint` e `request`/`response` em `jsonb` (`tests/integration/instagram/schema.test.ts`: "publish_logs: só created_at, índices (post_id, created_at) e publish_logs_created_idx"); quem grava é o `PublishLogger` (INSTAGRAM-120).
- [ ] INSTAGRAM-005 — Colunas de `posts` usadas pelo motor (definidas em POSTS-001, POSTS-002, POSTS-003): `social_account_id`, `scheduled_at`, `published_at`, `status`, `approval_status`, `external_post_id`, `external_permalink`, `external_container_id`, `container_created_at`, `container_next_check_at`, `publish_meta` (json com `children` do carrossel e `comment_id`; zerado só pelo tratador de falhas, junto com o container, quando ele não é mantido — INSTAGRAM-104; nada o limpa no início de uma tentativa, apesar do comentário "Limpo a cada nova tentativa" na migration), `publish_attempts`, `next_attempt_at`, `last_error`, `last_error_is_permanent`, `locked_at`, `locked_by`, `current_version`, `approved_version`. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:11-43; database/migrations/2026_09_21_130000_create_publish_logs_and_container_tracking.php:17-29
  - **No webapp:** ver POSTS-001 e POSTS-002: as colunas existem no schema (`tests/integration/posts/schema.test.ts`); o motor que as usa → Fase C, passo C2.
- [x] INSTAGRAM-006 — `$fillable` de `SocialAccount`: `client_id`, `platform`, `external_id`, `username`, `display_name`, `avatar_url`, `account_type`, `access_token`, `refresh_token`, `token_expires_at`, `scopes`, `connection_status`, `last_error`, `last_synced_at`. Ficam **fora** (gravados com `forceFill`): `ulid`, `token_refreshed_at`, `consent_given_at`, `consent_given_by`. — fonte: app/Models/SocialAccount.php:42-57; app/Actions/Integrations/ConnectInstagramAccount.php:109-113; app/Actions/Integrations/RefreshSocialAccountToken.php:47
  - **No webapp:** não há atribuição em massa: só os casos de uso gravam `social_accounts` (`persistInstagramConnection`, a renovação e o "Desconectar"), e as colunas internas (`ulid`, `token_refreshed_at`, `consent_*`) só por eles (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade").
- [x] INSTAGRAM-007 — Casts de `SocialAccount`: `platform` → `SocialPlatform`, `account_type` → `AccountType`, `connection_status` → `ConnectionStatus`, `access_token`/`refresh_token` → cifrados (`encrypted`), `scopes` → array, `token_expires_at`/`token_refreshed_at`/`last_synced_at`/`consent_given_at` → datetime. `access_token` e `refresh_token` ficam em `$hidden`: nunca são serializados para o navegador. — fonte: app/Models/SocialAccount.php:59-79
  - **No webapp:** tokens cifrados com AES-256-GCM (`encryptSecret`, seção 3) e nunca lidos pelas consultas de tela, que não selecionam `access_token`/`refresh_token` (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; `tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta=", que confere a página sem `access_token`).
- [x] INSTAGRAM-008 — `SocialAccount` é auditada nas colunas `username`, `display_name`, `account_type`, `connection_status`, `token_expires_at`, `scopes` (tokens jamais) — mesma regra de CLIENTES-069. — fonte: app/Models/SocialAccount.php:32-40
  - **No webapp:** as mesmas seis colunas em `AUDITABLE_ATTRIBUTES.SocialAccount` (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", só `token_expires_at` na renovação).
- [x] INSTAGRAM-009 — `SocialAccount` tem soft delete, ULID público (`HasUlidKey`) e escopo de tenant (`BelongsToClient`); relações `posts`, `quotas` (`publishing_quotas`), `dailyMetrics` (`metric_account_daily`) e `consentGivenBy` (usuário em `consent_given_by`). — fonte: app/Models/SocialAccount.php:21-30, 81-100
  - **No webapp:** soft delete (é o "Desconectar", INSTAGRAM-383), ULID na URL e `tenantScope` nas consultas de tela; as relações viram consultas por chave (`tests/integration/instagram/oauth.test.ts`: "gestor do cliente desconecta: tokens apagados, conta excluída e auditada; outro cliente e criador recebem 403"; `tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes").
- [x] INSTAGRAM-010 — Escopos de consulta: `connected` (`connection_status = connected`); `expiringWithin(dias)` (`token_expires_at` não nulo e ≤ agora + dias — **inclui tokens já vencidos**); `tokenOlderThan(limite)` (`token_refreshed_at` ≤ limite **ou** `token_refreshed_at` nulo e `updated_at` ≤ limite, aproximação para contas antigas). — fonte: app/Models/SocialAccount.php:102-126
  - **No webapp:** a consulta das elegíveis da renovação faz os três escopos, inclusive o vencido e a aproximação por `updated_at`, e bate com a regra pura `isTokenRefreshEligible` (`tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "conta antiga sem token_refreshed_at usa updated_at como idade", "a consulta das elegíveis e a regra pura (isTokenRefreshEligible) escolhem as mesmas contas").
- [x] INSTAGRAM-011 — `needsReconnection()` = `connection_status` diferente de `connected` (ou nulo); `daysUntilTokenExpires()` = diferença **com sinal** em dias até `token_expires_at`, arredondada ao inteiro mais próximo (negativa quando já venceu), nula sem validade; `canPublishStories()` = `account_type` business; `handle()` = "@{username}", senão `display_name`, senão "conta". — fonte: app/Models/SocialAccount.php:128-152
  - **No webapp:** `daysUntilTokenExpires` com o arredondamento do PHP, `accountHandle`, "precisa reconectar" = status ≠ `connected` (Saúde e página do cliente) e `AccountType.canPublishStories` (`tests/unit/instagram/integration-rules.test.ts`: "diferença com sinal arredondada como o round do PHP (meio para longe do zero)", "handle: "@usuário", senão o nome, senão "conta""; `tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-012 — Enum `SocialPlatform`: `instagram` "Instagram", `facebook` "Facebook", `tiktok` "TikTok", `linkedin` "LinkedIn"; `isPublishable()` só para `instagram`. — fonte: app/Support/Enums/SocialPlatform.php:9-28
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-013 — Enum `ConnectionStatus`: `connected` "Conectada", `expired` "Token expirado", `revoked` "Acesso revogado", `error` "Com erro"; só `connected` é saudável; semáforo `green` (connected), `amber` (expired), `red` (revoked, error). — fonte: app/Support/Enums/ConnectionStatus.php:9-37
  - **No webapp:** ver MIDIA-008 (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…", com `label`, `isHealthy` e `trafficLight` iguais aos do PHP).
- [x] INSTAGRAM-014 — Enum `AccountType`: `business` "Business", `creator` "Creator"; só Business publica Story. — fonte: app/Support/Enums/AccountType.php:7-23
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-015 — Enum `PublishStage` (etapa gravada em `publish_logs.stage`): `quota` "Consulta de cota", `container` "Criação do container", `status` "Processamento da mídia", `publish` "Publicação", `comment` "Primeiro comentário". — fonte: app/Support/Enums/PublishStage.php:8-25
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-016 — Enum `ContainerStatusCode`: `EXPIRED`, `ERROR`, `FINISHED`, `IN_PROGRESS`, `PUBLISHED`; `isReady()` = FINISHED; `isFailed()` = ERROR ou EXPIRED; `isPending()` = IN_PROGRESS. — fonte: app/Support/Enums/ContainerStatusCode.php:12-33
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-017 — Enum `MediaContainerType` (valor de `media_type`): `IMAGE`, `VIDEO`, `REELS`, `STORIES`, `CAROUSEL`; `IMAGE` **nunca** é enviado (é o padrão da API). — fonte: app/Support/Enums/MediaContainerType.php:8-20
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [x] INSTAGRAM-018 — Enum `TokenRefreshOutcome`: `refreshed` "renovado", `expired` "expirado" (erro permanente: conta marcada e gestores avisados), `deferred` "adiado" (erro transitório: fica para a próxima execução). — fonte: app/Support/Enums/TokenRefreshOutcome.php:8-23
  - **No webapp:** mesmos casos, rótulos e funções do PHP, conferidos contra o dump dos enums do Laravel (`tests/unit/enums/parity.test.ts`: "paridade dos enums com o Laravel…").
- [ ] INSTAGRAM-019 — `PublishingLimit` (`quotaUsage`, `quotaTotal`, `quotaDurationSeconds`): `remaining()` = max(0, total − uso); esgotada quando `remaining() = 0`. `PublishingQuota` tem a mesma conta sobre `used_count`/`quota_total` (`remaining()`, `isExhausted()`). — fonte: app/Support/DataObjects/PublishingLimit.php:11-28; app/Models/PublishingQuota.php:21-52
  - **No webapp:** o `PublishingLimit` e as contas da cota → Fase C, passo C2 (a tabela já existe, INSTAGRAM-003).
- [x] INSTAGRAM-020 — `PublishLog`: `$fillable` `post_id`, `attempt`, `stage`, `request`, `response`, `succeeded`, `error`; casts `stage` → `PublishStage`, `request`/`response` → array, `succeeded` → bool, `attempt` → int, `created_at` → datetime; sem `updated_at`; registro imutável (a policy nega create/update/delete). — fonte: app/Models/PublishLog.php:15-52; app/Policies/PublishLogPolicy.php:28-41
  - **No webapp:** `publish_logs` só recebe `insert` do `PublishLogger` (`src/server/modules/publishing/publish-logger.ts`), com `request`/`response` em `jsonb` e sem `updated_at`; a policy nega criar, alterar e excluir (`tests/integration/authz/policies.test.ts`: "conta social, cota e log de publicação: só a agência com integrations.manage, nunca o portal; nada se cria nem se altera no log (AUTH-156, AUTH-157, AUTH-160)"; `tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1").
- [ ] INSTAGRAM-021 — Constantes do motor: `Post::MAX_PUBLISH_ATTEMPTS = 5` (novas tentativas depois da primeira falha; a de número 6 é a última), `LOCK_TTL_MINUTES = 15`, `CONTAINER_TTL_HOURS = 24` (POSTS-028); limites `publish_per_24h` 50, `carousel_min_items` 2, `carousel_max_items` 10. — fonte: app/Models/Post.php:28-38; config/agency.php:82-84
  - **No webapp:** ver POSTS-028: as três constantes em `src/shared/rules/post-lifecycle.ts`; o carrossel de 2 a 10 itens e as 50 publicações por 24 h em `PLATFORM_LIMITS` (`src/shared/rules/limits.ts`); o motor que os usa → Fase C, passo C2.
- [x] INSTAGRAM-022 — Configuração `services.instagram`: `app_id` ← `IG_APP_ID`, `app_secret` ← `IG_APP_SECRET`, `redirect_uri` ← `IG_REDIRECT_URI`, `api_version` ← `IG_API_VERSION` (padrão `v23.0`), `webhook_verify_token` ← `IG_WEBHOOK_VERIFY_TOKEN`, `graph_host` `https://graph.instagram.com`, `oauth_host` `https://api.instagram.com`, `authorize_url` `https://www.instagram.com/oauth/authorize`, `scopes` [`instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`], `token_ttl_days` 60, `timeout` 8 s. — fonte: config/services.php:31-56
  - **No webapp:** `IG_APP_ID`, `IG_APP_SECRET`, `IG_REDIRECT_URI`, `IG_API_VERSION` (padrão `v23.0`) e `IG_WEBHOOK_VERIFY_TOKEN` em `src/server/lib/env.ts`; hosts, escopos, prazo de 8 s e 60 dias em `src/server/integrations` (`tests/unit/instagram/endpoints.test.ts`: "sem o servidor falso, o cliente do Instagram fala com graph.instagram.com e api.instagram.com"; `tests/integration/instagram/client.test.ts`: "URL de autorização do Instagram com os escopos de negócio, na ordem do http_build_query"). Divergência: o `IG_REDIRECT_URI` padrão é `{APP_URL}/api/oauth/instagram/callback` (adaptação 11).
- [ ] INSTAGRAM-023 — Integração atrás de interface: `SocialPublisherInterface` → `InstagramPublisher` e `SocialInsightsInterface` → `InstagramInsights`; o motor conversa só com a interface. — fonte: app/Providers/AppServiceProvider.php:58-59; app/Services/Integrations/SocialPublisherInterface.php:12-31
  - **No webapp:** a interface do cliente da Graph API (`InstagramApi`, `src/server/integrations/instagram/types.ts`) já separa os casos de uso do HTTP (`tests/integration/instagram/client.test.ts`: "/me com os campos do perfil: user_id é o external_id; sem id é malformado"); o `SocialPublisherInterface` do motor → Fase C, passo C2; o `SocialInsightsInterface` das métricas → Fase D.
- [ ] INSTAGRAM-024 — (corrigido) Contrato `SocialPublisherInterface`: `createContainer(conta, dados)` → id do container; `containerStatus(conta, id)` → status (polling com intervalo, nunca em loop apertado); `publish(conta, id)` → id da mídia; `permalink(conta, mídia)` → link ou nulo; `createComment(conta, mídia, texto)` → id do comentário; `publishingLimit(conta)` consultado **antes** do container. Toda falha é exceção de domínio com `isPermanent()`. Dois comentários da interface não valem para o código: "a UI mostra 'indisponível'" para permalink nulo — nenhuma tela mostra permalink ausente (o painel de métricas só põe "ver no Instagram" quando ele existe, a página do post não o exibe — POSTS-186 — e o e-mail de publicado tem texto próprio, INSTAGRAM-192); e "espere cada filho ficar FINISHED e então crie o pai" — o motor não consulta o status dos filhos (INSTAGRAM-372). — fonte: app/Services/Integrations/SocialPublisherInterface.php:12-70; resources/views/livewire/reports/metrics-dashboard.blade.php:121-123; app/Jobs/Publishing/CreateContainerJob.php:256-283
  - **No webapp:** o contrato do publisher (container, status, publish, permalink, comentário, cota) → Fase C, passo C2, sobre o `get`/`post` do cliente pronto (seção 24, "Contratos para o C2").
- [x] INSTAGRAM-365 — Além do evento `consent`, toda gravação de `SocialAccount` gera linha automática em `activity_log` (log `SocialAccount`, só as colunas auditáveis de INSTAGRAM-008 que mudaram, nenhuma linha quando nada auditável mudou — CLIENTES-068): conta nova (`created`), reconexão (`updated`), **cada renovação diária** (`updated` de `token_expires_at`) e conta marcada como expirada pela renovação ou pelo motor (`updated` de `connection_status`); conta restaurada segue CLIENTES-068. `last_error`, tokens, `token_refreshed_at` e `consent_*` nunca entram. O causador é o usuário logado no callback OAuth; no comando e nos jobs fica sem causador (comportamento do pacote spatie/activitylog). — fonte: app/Models/Concerns/Auditable.php:19-28; app/Models/SocialAccount.php:32-40; app/Actions/Integrations/ConnectInstagramAccount.php:93-115; app/Actions/Integrations/RefreshSocialAccountToken.php:42-48, 72-76; app/Services/Publishing/PublishFailureHandler.php:175-178
  - **No webapp:** `auditModelChange` grava `created` na conexão, `updated` na reconexão, em cada renovação (só `token_expires_at`) e na conta marcada como expirada (`connection_status`), sem causador no job e nunca com token ou `last_error` (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente"). A restauração ao conectar de novo uma conta desconectada sai como `updated` (com `deleted_at` fora das colunas auditadas).
- [x] INSTAGRAM-366 — `social_accounts.refresh_token` nunca é gravado pelo fluxo do Instagram (a API with Instagram Login não tem refresh token: a renovação usa o próprio token longo, INSTAGRAM-204); a coluna existe, é cifrada e só aparece como segredo a mascarar nos `publish_logs`. `last_synced_at` é gravado apenas pela coleta de métricas da conta (METRICAS), nunca por este subsistema. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:97-113; app/Actions/Integrations/RefreshSocialAccountToken.php:42-48; app/Services/Publishing/PublishLogger.php:110-118; app/Jobs/Metrics/SyncAccountMetricsJob.php:73
  - **No webapp:** a conexão nunca grava `refresh_token` nem `last_synced_at` (o "Desconectar" só os apaga), e o `PublishLogger` mascara o `refresh_token` por valor (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; `tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1").

### Conexão da conta (OAuth)

- [x] INSTAGRAM-025 — Rotas: `GET /painel/integracoes/instagram/conectar/{client}` (`painel.integrations.instagram.connect`, middleware `auth` + `agency`) e `GET /oauth/instagram/callback` (`oauth.instagram.callback`, `auth` + `agency`; caminho fixo porque está cadastrado no app da Meta). — fonte: routes/web.php:141, 165-168, 202-208
  - **No webapp:** route handlers: `GET /painel/integracoes/instagram/conectar/<cliente>` e o callback em `GET /api/oauth/instagram/callback` (adaptação 11: recadastrar a URL no app da Meta), os dois só para sessão da agência (`tests/integration/instagram/pages.test.ts`: "redireciona (302) para o Instagram; criador recebe a página 403; portal vai para /portal; sem sessão, login"; `tests/integration/instagram/oauth.test.ts`: "sem sessão vai para o login (sem levar o code); usuário do cliente vai para o portal", "sucesso: 303 para a página do cliente com o aviso de leitura única").
- [x] INSTAGRAM-026 — Início do fluxo: autoriza `view` no cliente **primeiro** (o binding de `{client}` resolve fora do escopo de tenant, então a negativa é 403 da policy) e só depois `reconnect` na conta (com `?conta=`) ou `create` em `SocialAccount`. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:37-48; app/Providers/AppServiceProvider.php:140
  - **No webapp:** mesma ordem: cliente por ULID sem escopo e `view` (403/404) antes de `reconnect`/`create` (`tests/integration/instagram/oauth.test.ts`: "criador recebe 403; gestor sem vínculo com o cliente recebe 403; cliente arquivado e inexistente, 404").
- [x] INSTAGRAM-027 — Reconexão por `?conta={ulid}`: a conta é buscada sem escopo de tenant filtrando `client_id` do cliente da URL, `platform = instagram` e o `ulid`; não encontrada (inclusive conta de outro cliente ou de outra plataforma) → 404. `?conta=` ausente, vazio ou que não é texto → fluxo de conta nova (autoriza `create` em SocialAccount). — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:42-48, 125-140
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "reconectar com ?conta= exige conta do próprio cliente (outro cliente, malformada → 404; vazio = conta nova)".
- [x] INSTAGRAM-028 — Integração não configurada (`isConfigured()` exige `app_id`, `app_secret` e `redirect_uri` não vazios) → volta para a página do cliente com erro no campo `instagram` (texto em INSTAGRAM-131), sem redirecionar para a Meta. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:50-54; app/Services/Integrations/Instagram/InstagramClient.php:411-414
  - **No webapp:** volta à página do cliente com o texto de INSTAGRAM-131 no alerta do topo, sem ir à Meta (`tests/integration/instagram/oauth.test.ts`: "sem as credenciais no .env volta ao cliente com o erro citando IG_APP_ID"; `tests/integration/instagram/pages.test.ts`: "sem as credenciais: volta ao cliente com o erro que diz o que preencher").
- [x] INSTAGRAM-029 — `state` = 40 caracteres alfanuméricos aleatórios (`Str::random(40)`); a sessão `instagram_oauth` guarda `{state, client_id, social_account_id (ou nulo), expires_at = agora + 15 min (timestamp Unix)}`; resposta = redirecionamento externo para a URL de autorização (INSTAGRAM-202). — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:30-33, 56-65
  - **No webapp:** `state` de 40 caracteres alfanuméricos; o pedido fica no Redis (chave = SHA-256 do state, TTL de 15 min) amarrado ao usuário, à sessão e ao cliente, em vez da sessão do Laravel, um por `state` (INSTAGRAM-380; ARQUITETURA §24) (`tests/integration/instagram/oauth.test.ts`: "redireciona para o Instagram com os escopos na ordem e guarda o state amarrado a usuário, sessão e cliente", "duas autorizações abertas em abas diferentes concluem cada uma a sua (INSTAGRAM-380)").
- [x] INSTAGRAM-030 — Callback: o pedido é **retirado** da sessão logo no início (vale uma única tentativa, mesmo que falhe adiante); 403 com mensagem (INSTAGRAM-132) quando não há pedido, `state` ausente ou não é texto, `state` diferente (comparação em tempo constante) ou `expires_at` < agora. Nenhuma chamada à API nesses casos. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:70-82
  - **No webapp:** o pedido sai do Redis com `GETDEL` antes de qualquer conferência (uso único, atômico) e o hash é comparado em tempo constante; sem pedido, state malformado, de outra sessão ou vencido → 403 sem chamar a API (`tests/integration/instagram/oauth.test.ts`: "state inválido, ausente ou de pedido inexistente: 403 sem chamar a API", "state expirado (mais de 15 min) dá 403 sem chamar a API", "o state só vale uma vez (o pedido sai mesmo na tentativa que falha)", "callback repetido ao mesmo tempo com o mesmo state: só um conclui (GETDEL atômico)", "state de outra sessão do mesmo usuário ou de outro usuário dá 403").
- [x] INSTAGRAM-031 — Callback: carrega o cliente do pedido sem escopo de tenant (`findOrFail`: cliente excluído → 404), autoriza `view` no cliente e `create` em `SocialAccount` (inclusive na reconexão) e usa a página do cliente como destino de todas as respostas. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:84-91
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "pedido de cliente que a pessoa deixou de alcançar dá 403; cliente arquivado no meio, 404".
- [x] INSTAGRAM-032 — Callback com `error` (usuário cancelou no Instagram) → mensagem com `error_description` (ou, sem ela, `error`) e nada é chamado. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:93-99
  - **No webapp:** o motivo da URL passa por `stripUnsafeCharacters` e é cortado em 300 caracteres (`tests/integration/instagram/oauth.test.ts`: "cancelado no Instagram: mensagem com o error_description (sem controles) e nada é chamado").
- [x] INSTAGRAM-033 — Callback sem `code` (ou vazio) → mensagem pedindo para conectar de novo. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:101-107
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "sem code: pede para conectar de novo".
- [x] INSTAGRAM-034 — Erro da API (`InstagramApiException`, inclusive rede e orçamento de tempo esgotado) → `actionableMessage()`; conta já ligada a outro cliente → mensagem de `SocialAccountAlreadyLinked`; o callback **nunca** responde 500 por erro da API. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:109-115
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "código recusado (190 na troca) vira mensagem acionável, nunca 500, e nenhuma conta", "falha de rede também vira mensagem na tela", "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente"; o orçamento esgotado vira a mesma mensagem de rede (`tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento").
- [x] INSTAGRAM-035 — Sucesso → página do cliente com mensagem de status (INSTAGRAM-136) e validade do token em dd/mm/aaaa no fuso do cliente. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:117-122
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade", "sucesso: 303 para a página do cliente com o aviso de leitura única"; o aviso vai pelo retorno de leitura única (`?retorno=`, ARQUITETURA §24).
- [x] INSTAGRAM-036 — `ConnectInstagramAccount::fromAuthorizationCode`: as três chamadas (troca do code → token longo → `/me`) rodam em sequência com um **orçamento total de 8,0 s** repartido entre elas (cópia do cliente com `withTimeBudget`). — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:32, 42-50
  - **No webapp:** `withTimeBudget(8 s)` sobre as três chamadas (`tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento"; `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade").
- [x] INSTAGRAM-037 — Escopos gravados = permissões devolvidas na troca do code, quando vierem; senão os escopos configurados. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:52
  - **No webapp:** as permissões devolvidas, senão os escopos configurados; divergência: sem `instagram_business_content_publish` (ou `_basic`) nada é gravado (INSTAGRAM-382; `tests/integration/instagram/oauth.test.ts`: "escopos negados: sem publicar conteúdo nada é gravado; sem comentários conecta com o aviso").
- [x] INSTAGRAM-038 — Persistência em transação; identidade da conta = `platform = instagram` + `external_id = igUserId`, buscada **sem escopo de tenant e incluindo excluídas** (a unicidade vale para a agência inteira). — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:64-75
  - **No webapp:** transação com trava por conta (`pg_advisory_xact_lock` + `FOR UPDATE`), identidade `instagram` + `external_id` buscada sem escopo e com as desconectadas (`tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente", "a conta desconectada do mesmo cliente volta ao conectar de novo (mesmo registro, posts ligados)").
- [x] INSTAGRAM-039 — Conta já existente em **outro** cliente (mesmo excluída lá) → log de aviso "Instagram: conta já vinculada a outro cliente" e `SocialAccountAlreadyLinked`; a conta não é movida e nada é gravado. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:77-85
  - **No webapp:** conta ativa em outro cliente: log "Instagram: conta já vinculada a outro cliente" e recusa, sem mover (`tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente"). Divergência intencional (ARQUITETURA §24): a conta **desconectada** em outro cliente passa para este, porque o "Desconectar" (INSTAGRAM-383) é o que libera a conta (`tests/integration/instagram/oauth.test.ts`: "a conta desconectada pode ser conectada a outro cliente (o registro passa para ele)").
- [x] INSTAGRAM-040 — Conta nova nasce com `client_id`, `platform = instagram` e `external_id`; conta excluída do mesmo cliente é restaurada. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:87-95
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade", "a conta desconectada do mesmo cliente volta ao conectar de novo (mesmo registro, posts ligados)".
- [x] INSTAGRAM-041 — Conectar ou reconectar grava `username`, `display_name` (= `name` do perfil, senão `username`), `avatar_url`, `account_type`, `access_token` (o token **longo**), `token_expires_at` (= validade devolvida, senão agora + 60 dias), `scopes`, `connection_status = connected` e `last_error = null`. Reconectar a mesma conta atualiza o registro existente (posts continuam ligados) em vez de duplicar. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:97-107
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade", "reconectar a mesma conta atualiza o registro em vez de duplicar".
- [x] INSTAGRAM-042 — Conectar grava (`forceFill`) `token_refreshed_at = agora`, `consent_given_at = agora` e `consent_given_by` = usuário logado. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:109-113
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade".
- [x] INSTAGRAM-043 — Consentimento LGPD na auditoria: log `SocialAccount`, evento `consent`, autor = usuário, alvo = conta, propriedades `plataforma`, `conta` (handle), `escopos`, `token` **mascarado**, descrição "Conexão autorizada pelo usuário" (ver CLIENTES-070). — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:117-128
  - **No webapp:** mesma linha (`SocialAccount`, `consent`, autor, alvo, `plataforma`, `conta`, `escopos`), com o token mascarado em `token_mascarado`: a auditoria descarta qualquer chave chamada `token`, mesmo mascarada (§5.2) (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade").
- [x] INSTAGRAM-044 — Log "Instagram: conta conectada" com `client_id`, `conta`, `token` mascarado e `expira_em` (ISO-8601). — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:130-135
  - **No webapp:** log "Instagram: conta conectada" com `client_id`, `conta`, `token_mascarado` e `expira_em` (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade").
- [x] INSTAGRAM-045 — Perfil (`/me`): `igUserId` = `user_id` (ID da conta profissional, o que os endpoints de publicação esperam), senão `id`; `account_type` em minúsculas contendo "creator" (ex.: `MEDIA_CREATOR`) → Creator, qualquer outro valor ou ausente → Business; `username`, `name`, `profile_picture_url` nulos quando ausentes. — fonte: app/Support/DataObjects/InstagramProfile.php:9-41; app/Services/Integrations/Instagram/InstagramClient.php:160-179
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "/me com os campos do perfil: user_id é o external_id; sem id é malformado"; `tests/unit/instagram/profile.test.ts`: "external_id = user_id (conta profissional), senão id; campos ausentes ficam nulos", "account_type com "creator" (MEDIA_CREATOR, Creator) é Creator; qualquer outro, Business".

### Renovação de tokens

- [x] INSTAGRAM-046 — Comando `tokens:refresh` com `--dias=10` (janela de vencimento) e `--idade-minima=24` (horas; o Instagram recusa renovar token mais novo), ambos com mínimo 1. — fonte: app/Console/Commands/RefreshSocialTokens.php:24-28, 32-33
  - **No webapp:** sem comando: o job `refresh-social-tokens` chama `refreshInstagramTokens` com 10 dias e 24 h (opções com mínimo 1; adaptação 4) (`tests/unit/instagram/integration-rules.test.ts`: "as opções têm mínimo 1 (como o max(1, ...) do comando)"; `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso").
- [x] INSTAGRAM-047 — Contas elegíveis: `platform = instagram`, `connected`, `expiringWithin(dias)` e `tokenOlderThan(agora − idade mínima)`, com o cliente carregado, ordenadas por `token_expires_at`; escopo de tenant suspenso explicitamente. Conta expirada, de outra rede, longe de vencer ou renovada há menos de 24 h não é tocada. — fonte: app/Console/Commands/RefreshSocialTokens.php:35-44
  - **No webapp:** consulta com o contexto de sistema, mais perto de vencer primeiro (`tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "a consulta das elegíveis e a regra pura (isTokenRefreshEligible) escolhem as mesmas contas").
- [x] INSTAGRAM-048 — Renovação com sucesso: `refreshLongLived(token atual)` → grava `access_token` novo, `token_expires_at` (validade devolvida, senão agora + 60 dias), `last_error = null` e `token_refreshed_at = agora`; log "Instagram: token renovado" com token mascarado → `refreshed`. — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:32-58
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso"; a gravação é condicional (o token lido e a conta ainda conectada), senão a renovação é descartada (`tests/integration/instagram/token-refresh.test.ts`: "reconexão durante a chamada: o 190 que chega depois não marca a conta reconectada").
- [x] INSTAGRAM-049 — Erro transitório (rede, 5xx, rate limit, código desconhecido) → nada muda na conta, log de aviso "Instagram: renovação de token adiada", nenhum aviso → `deferred`. — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:60-70
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "erro transitório (código 4) adia sem mudar a conta nem avisar; 5xx (código 2) também".
- [x] INSTAGRAM-050 — Erro permanente (códigos 190, 10, 100, 24, 36 fora de HTTP 5xx) → `connection_status = expired`, `last_error = actionableMessage()`, token antigo mantido, log de erro "Instagram: token não pôde ser renovado; conta marcada como expirada", aviso aos gestores → `expired`. — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:72-88
  - **No webapp:** na mesma transação, com a linha travada: `expired`, motivo acionável, token mantido, auditoria e o aviso "Reconecte o Instagram" (e-mail depois do commit e linha em `notifications`); uma renovação simultânea ou uma reconexão no meio não marcam de novo (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente", "duas renovações simultâneas com erro permanente avisam uma vez (UPDATE condicional)", "reconexão durante a chamada: o 190 que chega depois não marca a conta reconectada").
- [x] INSTAGRAM-051 — Destinatários de `SocialAccountExpired`: usuários da agência ativos vinculados ao cliente com papel `gestor` no vínculo; sem nenhum (ou cliente arquivado, que não carrega pela relação) → owner/admin ativos da agência; sem ninguém → não envia. — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:90-117
  - **No webapp:** `notifySocialAccountExpired` com `publishingManagers` (§23), chamada pela renovação (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente", "sem gestor no cliente o aviso vai para owner/admin (gestor de outro cliente não recebe)", "cliente arquivado não quebra a renovação: conta marcada e owner avisado").
- [x] INSTAGRAM-052 — Só `InstagramApiException` é tratada na renovação; qualquer outra exceção interrompe o comando. — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:36-40
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "só o erro da API é tratado: outra exceção interrompe a renovação sem mexer na conta".

### Despachante (`posts:dispatch-due`)

- [ ] INSTAGRAM-053 — Seleciona posts `eligibleForPublishing` **e** `unlocked`, com a conta carregada, ordenados por `scheduled_at` e `id`, no máximo `--limite` (padrão 20, mínimo 1); escopo de tenant suspenso. — fonte: app/Console/Commands/DispatchDuePosts.php:26, 30-42
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-054 — Elegível = `due` (approved/scheduled com `scheduled_at` ≤ agora) OU `retryDue` (failed não permanente, `publish_attempts` ≤ 5, `next_attempt_at` ≤ agora e `scheduled_at` nulo ou ≤ agora) OU `stuckPublishing` (publishing sem container e sem mídia publicada); `unlocked` = sem lock ou lock com 15 min ou mais (POSTS-033). Post **sem conta** entra, para falhar com instrução clara. — fonte: app/Models/Post.php:186-247
  - **No webapp:** ver POSTS-033: os escopos (`postScopes`, testados contra o banco) já existem; o despachante que os usa, inclusive com post sem conta, → Fase C.
- [ ] INSTAGRAM-055 — Aprovação vale para uma versão: com `approval_status ≠ not_required` e `approved_version` nulo ou diferente de `current_version`, o post é **pulado** (não despachado). — fonte: app/Console/Commands/DispatchDuePosts.php:48-54; app/Models/Post.php:270-278
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-056 — Despacha `CreateContainerJob(post_id, current_version)`; o despachante só seleciona, quem trava é o job. — fonte: app/Console/Commands/DispatchDuePosts.php:13-23, 56
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Criação do container (`CreateContainerJob`)

- [ ] INSTAGRAM-057 — Os três jobs carregam o post sem escopo de tenant, com `socialAccount`, `client`, `author` e `postMedia.mediaAsset`; post inexistente (ou excluído) ou com `current_version` diferente da versão do job → o job não faz nada. — fonte: app/Jobs/Publishing/Concerns/LoadsPublishingPost.php:21-41
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-058 — Reavaliação na hora da execução: `published` → não roda; `publishing` com `external_container_id` ou `external_post_id` → não roda (idempotência); `publishing` sem container → roda (o lock decide se pode retomar); aprovação exigida e versão atual ≠ aprovada → não roda (log "Publicação: versão atual difere da aprovada; post não publicado"); `approved`/`scheduled` → só com `scheduled_at` não nulo e ≤ agora; `failed` → só não permanente, com tentativas ≤ 5, `next_attempt_at` ≤ agora e `scheduled_at` nulo ou ≤ agora; demais estados → não roda. — fonte: app/Jobs/Publishing/CreateContainerJob.php:183-223
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-059 — Lock pessimista: UPDATE condicional sem escopo de tenant (`whereKey` + `unlocked`) gravando `locked_at = agora` e `locked_by = null` (job não tem usuário); só segue se exatamente 1 linha mudou; quem perde registra "Publicação: post já travado por outro processo" e sai sem tocar no post. — fonte: app/Jobs/Publishing/CreateContainerJob.php:69-74; app/Models/Post.php:286-309
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-060 — Conta inválida — post sem conta, conta de outro cliente (`social_accounts.client_id ≠ posts.client_id`) ou conta que precisa reconectar — → entra em publishing e falha **permanente** na etapa `container`, sem **nenhuma** chamada à API (nem a da cota) e sem usar o token da conta. — fonte: app/Jobs/Publishing/CreateContainerJob.php:76-87
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-061 — Container reaproveitável (`hasUsableContainer()`: `external_container_id` e `container_created_at` preenchidos e container com menos de 24 h) → entra em publishing e agenda a checagem de status **imediata** (`container_next_check_at = agora`, job sem atraso), sem consultar cota nem criar outro container. — fonte: app/Jobs/Publishing/CreateContainerJob.php:89-97, 151-160; app/Models/Post.php:328-334
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-062 — A cota é consultada **antes** de mudar o estado (publishing só sai para published/failed); exceção na consulta → entra em publishing e vai para o tratador de falhas na etapa `quota`, com request `{fields: "quota_usage,config", access_token}`. — fonte: app/Jobs/Publishing/CreateContainerJob.php:99-107
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-063 — Cota esgotada → reagendamento (INSTAGRAM-108 a INSTAGRAM-110), sem criar container. — fonte: app/Jobs/Publishing/CreateContainerJob.php:109-113
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-064 — Cota livre → log de sucesso na etapa `quota` com response `{quota_usage, quota_total}`. — fonte: app/Jobs/Publishing/CreateContainerJob.php:115-118
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-065 — Entrar em publishing: zera `next_attempt_at` e `container_next_check_at`; vindo de `approved`/`scheduled` (rodada nova) também zera `publish_attempts`, `last_error` e `last_error_is_permanent`; transita para `publishing` se ainda não estiver; post retomado (já em publishing) ou em retry (failed) mantém o contador. — fonte: app/Jobs/Publishing/CreateContainerJob.php:162-181
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-066 — (corrigido) Cria container único (todos os tipos menos carrossel) ou carrossel; qualquer exceção (API, ponte de mídia, validação) → tratador de falhas na etapa `container` com o `request` da última chamada **montada** (variável preenchida por referência antes de cada `POST /media` e recomeçada em `[]` a cada execução do job): exceção da API → o request da chamada que falhou; exceção na montagem (ponte de mídia, mídia ausente, carrossel fora do limite) → o request do filho anterior **criado na mesma execução** (carrossel), ou `[]` (container único, checagem de limite e primeiro filho da execução — inclusive no lote seguinte de um carrossel grande, quando os filhos dos lotes anteriores já existem). — fonte: app/Jobs/Publishing/CreateContainerJob.php:122-132, 226-231, 247-254, 275, 287-292
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-067 — Cada container criado (único, filho ou pai) gera log de sucesso na etapa `container` com request = parâmetros enviados + `access_token` (mascarado) e response `{id}`. — fonte: app/Jobs/Publishing/CreateContainerJob.php:286-297
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-068 — Container pronto: grava `external_container_id` e `container_created_at = agora`, `container_next_check_at = agora + 60 s` e enfileira `CheckContainerStatusJob(post, versão)` com atraso de **60 s**. — fonte: app/Jobs/Publishing/CreateContainerJob.php:43, 142-160
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Carrossel em lotes

- [ ] INSTAGRAM-069 — Carrossel com menos de 2 ou mais de 10 mídias → falha permanente (INSTAGRAM-147); a checagem acontece depois da consulta de cota e de entrar em publishing, antes de qualquer `POST /media`. — fonte: app/Jobs/Publishing/CreateContainerJob.php:241-254; app/Support/Enums/PostType.php:26-35
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-070 — Filhos indexados pela ordem das mídias (`position`) e gravados em `publish_meta.children` **após cada filho criado** (preservando as outras chaves de `publish_meta`); numa reexecução **sem falha tratada no meio** (lote seguinte, job morto e retomado) os filhos já criados são pulados e nenhum é duplicado. Depois de uma falha que passou pelo tratador, os filhos já criados se perdem e são recriados (INSTAGRAM-344). — fonte: app/Jobs/Publishing/CreateContainerJob.php:256-279; app/Services/Publishing/PublishFailureHandler.php:83-89
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-071 — No máximo **4 filhos por execução** (`CAROUSEL_CHILDREN_PER_RUN`); faltando filhos, registra "Publicação: carrossel continua na próxima execução" (filhos_criados, total), **libera o lock** e reenfileira `CreateContainerJob` com a mesma versão, sem atraso; o post fica em publishing sem container. — fonte: app/Jobs/Publishing/CreateContainerJob.php:45-51, 265-273, 134-140
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-072 — Com todos os filhos criados, cria o pai `CAROUSEL` com os ids na ordem dos índices e a legenda do post. — fonte: app/Jobs/Publishing/CreateContainerJob.php:281-283; app/Services/Publishing/MediaContainerBuilder.php:62-66
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Montagem dos parâmetros do container

- [ ] INSTAGRAM-073 — Container único usa só a **primeira** mídia (menor `position`); post sem mídia, ou com mídia cujo asset sumiu → falha permanente (INSTAGRAM-148). — fonte: app/Services/Publishing/MediaContainerBuilder.php:30-34, 101-111
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-074 — Legenda só vai para tipos que aceitam legenda (todos menos Story). — fonte: app/Services/Publishing/MediaContainerBuilder.php:35; app/Support/Enums/PostType.php:43-46
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-075 — `feed_image` → `image_url` + `caption`, **sem** `media_type`. — fonte: app/Services/Publishing/MediaContainerBuilder.php:38; app/Support/DataObjects/MediaContainerData.php:34-37, 82-88
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-076 — `feed_video` e `reel` → `media_type = REELS`, `video_url`, `caption` e `thumb_offset` = `post_media.thumbnail_offset_ms` quando houver; `cover_url` e `share_to_feed` **não** são enviados pelo motor (o DTO aceita). — fonte: app/Services/Publishing/MediaContainerBuilder.php:39-43; app/Support/DataObjects/MediaContainerData.php:39-49
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-077 — `story` → `media_type = STORIES` com `video_url` (asset de vídeo, `mime_type` começando por `video/`) ou `image_url`; sem legenda. — fonte: app/Services/Publishing/MediaContainerBuilder.php:44-46; app/Support/DataObjects/MediaContainerData.php:51-54
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-078 — Filho de carrossel: vídeo → `media_type = VIDEO` + `video_url` + `is_carousel_item`; imagem → `image_url` + `is_carousel_item` (sem `media_type`); filho nunca leva legenda. — fonte: app/Services/Publishing/MediaContainerBuilder.php:51-60; app/Support/DataObjects/MediaContainerData.php:56-64
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-079 — Pai do carrossel: `media_type = CAROUSEL`, `children` = ids separados por vírgula (ex.: "111,222,333"), `caption`. — fonte: app/Support/DataObjects/MediaContainerData.php:66-70, 110-112
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-080 — Serialização: campo nulo não é enviado (a API rejeita parâmetro vazio com código 100); `caption` vazia não é enviada; `is_carousel_item` vai como verdadeiro; `thumb_offset` inteiro; `share_to_feed` booleano; `user_tags` e `location_id` existem no DTO mas o motor nunca os preenche. — fonte: app/Support/DataObjects/MediaContainerData.php:72-127
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-081 — Cada mídia (container único ou cada filho) é exposta pela ponte de mídia pública e a URL vai em `image_url`/`video_url`; MIME aceito, origens, erros e reaproveitamento seguem MIDIA-107 a MIDIA-123 e MIDIA-170 a MIDIA-176. — fonte: app/Services/Publishing/MediaContainerBuilder.php:33-34, 54-55
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-082 — Liberação da ponte (`releaseAll`): libera a cópia de cada mídia do post, **exceto** as usadas por outro post (não excluído) em `publishing`; tolera mídia sem cópia (MIDIA-122). — fonte: app/Services/Publishing/MediaContainerBuilder.php:68-99
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Checagem de status (`CheckContainerStatusJob`)

- [ ] INSTAGRAM-083 — Não faz nada se o post sumiu ou mudou de versão, não está em `publishing`, não tem `external_container_id` ou já tem `external_post_id`. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:43-51
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-084 — Renova o lock do post (`locked_at = agora`) a cada checagem. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:53; app/Models/Post.php:311-315
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-085 — Prazo de processamento: estourou quando (`container_created_at`, ou agora se nulo) ≤ agora − **5 min**. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:34, 59-60
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-086 — Erro na consulta de status dentro do prazo e transitório → log de falha na etapa `status` e reconsulta em 60 s, **sem gastar tentativa** e sem mudar o estado; fora do prazo, ou erro permanente → tratador de falhas na etapa `status`. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:62-77
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-087 — Resposta recebida → log de sucesso na etapa `status` com request `{container_id, fields: "status_code,status", access_token}` e response `{status_code, status}`. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:57, 79-82
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-088 — `FINISHED` → `container_next_check_at = null` (para a rede de segurança não reenfileirar consulta durante o `media_publish`) e `PublishContainerJob` sem atraso. FINISHED é avaliado antes do prazo: container pronto depois de 5 min ainda publica. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:84-91
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-089 — `ERROR`/`EXPIRED` → falha **permanente** "recusou a mídia" com o texto `status` da API entre aspas (INSTAGRAM-149). — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:93-97
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-090 — `PUBLISHED` (publicado por outro caminho) → falha **permanente**; o motor não publica de novo para não duplicar no perfil (INSTAGRAM-150). — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:99-107
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-091 — `IN_PROGRESS` com prazo estourado → falha **transitória** "não terminou de processar a mídia em 5 minutos" (INSTAGRAM-151). — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:109-113
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-092 — `IN_PROGRESS` dentro do prazo → `container_next_check_at = agora + 60 s` e reagenda a si mesmo com atraso de 60 s. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:32, 115-124
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Publicação (`PublishContainerJob`)

- [ ] INSTAGRAM-093 — Não faz nada se o post sumiu ou mudou de versão, não está em `publishing` ou não tem `external_container_id`. — fonte: app/Jobs/Publishing/PublishContainerJob.php:49-53
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-094 — Renova o lock antes de publicar. — fonte: app/Jobs/Publishing/PublishContainerJob.php:55
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-095 — `media_publish` só quando `external_post_id` está vazio; falha → tratador na etapa `publish` com request `{creation_id, access_token}`; sucesso → grava `external_post_id` **imediatamente** (antes de qualquer outra chamada, para uma reexecução retomar dali sem publicar duas vezes) e depois o log de sucesso `{id}`. — fonte: app/Jobs/Publishing/PublishContainerJob.php:58-73
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-096 — Permalink: sucesso → log de sucesso na etapa `publish` com request `{media_id, fields: "permalink", access_token}` e response `{permalink}`; falha → log de falha na mesma etapa + aviso "Permalink indisponível após publicar", permalink nulo, e a publicação segue (não é falha). — fonte: app/Jobs/Publishing/PublishContainerJob.php:75, 108-126
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-097 — Transita para `published` e grava `external_permalink`, `published_at = agora`, `last_error = null`, `last_error_is_permanent = false`, `next_attempt_at = null`, `container_next_check_at = null`. — fonte: app/Jobs/Publishing/PublishContainerJob.php:77-85
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-098 — Primeiro comentário (depois de transitar para `published`) só quando `first_comment` sem espaços nas pontas não é vazio, o tipo aceita legenda (não Story) e `publish_meta` ainda não tem `comment_id`; envia o texto aparado, com request do log `{media_id, message, access_token}`; sucesso → log etapa `comment` com response `{id}` e `publish_meta.comment_id` gravado preservando as outras chaves (ex.: `children` do carrossel); falha → log de falha na etapa `comment` + aviso "Primeiro comentário não publicado", sem desfazer a publicação e sem nova tentativa. — fonte: app/Jobs/Publishing/PublishContainerJob.php:77-87, 128-151
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-099 — Depois de publicar: libera a ponte (`releaseAll`), consome a cota (INSTAGRAM-115), libera o lock, registra "Publicação concluída" (post_id, client_id, media_id, permalink) e envia `PostPublished` para gestores + autor. — fonte: app/Jobs/Publishing/PublishContainerJob.php:89-104
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-100 — `publish_attempts` não é zerado ao publicar: o post publicado guarda quantas falhas teve antes. — fonte: app/Jobs/Publishing/PublishContainerJob.php:77-85
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Tratamento de falhas, retry e backoff (`PublishFailureHandler`)

- [ ] INSTAGRAM-101 — Classificação: `InstagramApiException` → `isPermanent()` (INSTAGRAM-209); `PublishingFailed` → a classificação que ela carrega; `MediaBridgeFailed` → **sempre** permanente; qualquer outra exceção → transitória. — fonte: app/Services/Publishing/PublishFailureHandler.php:118-127
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-102 — Ordem: grava o log de falha (request mascarado; a tentativa registrada é a corrente) e só então conta: tentativas = `publish_attempts` + 1; **esgotou** = transitória **e** tentativas > 5; **definitivo** = permanente ou esgotou. — fonte: app/Services/Publishing/PublishFailureHandler.php:46-55
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-103 — Transita para `failed` (se ainda não estiver) e grava `publish_attempts` = tentativas, `last_error` = mensagem, `last_error_is_permanent` = definitivo, `next_attempt_at` = backoff(tentativas) ou nulo se definitivo, `container_next_check_at = null`, `locked_at = null`, `locked_by = null` (o lock é sempre liberado). — fonte: app/Services/Publishing/PublishFailureHandler.php:65-81
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-104 — **Reaproveitamento do container**: só quando a falha não é definitiva, a etapa é `publish` e o container ainda é utilizável (< 24 h) o container fica; em qualquer outro caso zera `external_container_id`, `container_created_at` e `publish_meta` e libera a ponte (erro ao liberar vira aviso "Não foi possível liberar a ponte de mídia", sem interromper). — fonte: app/Services/Publishing/PublishFailureHandler.php:69-71, 83-95, 153-160
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-105 — Erro 190 marca a conta inteira: `connection_status = expired` e `last_error` = `actionableMessage()` (se ainda não estava expirada), para os próximos posts não falharem em silêncio. — fonte: app/Services/Publishing/PublishFailureHandler.php:97, 162-179
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-106 — Log "Publicação falhou" em nível error (definitivo) ou warning (transitório) com `post_id`, `client_id`, `etapa`, `tentativa`, `permanente`, `proxima` (ISO-8601) e `erro`; aviso `PostPublishFailed(post, mensagem, etapa)` para gestores + autor **só quando definitivo**; falha transitória não avisa ninguém. — fonte: app/Services/Publishing/PublishFailureHandler.php:99-115
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-107 — Backoff: espera de **1, 5, 15, 60 e 240 minutos** depois da tentativa 1, 2, 3, 4 e 5; fora da tabela repete 240 e tentativa ≤ 0 usa 1; `next_attempt_at` = agora + espera (sem mutar o instante de origem). Sequência real: falhas 1–5 agendam +1m, +5m, +15m, +1h, +4h; a 6ª falha é definitiva. — fonte: app/Support/Publishing/PublishBackoff.php:9-33; app/Services/Publishing/PublishFailureHandler.php:51-55
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-351 — Erro 190 detectado pelo motor marca a conta como `expired` (INSTAGRAM-105), mas **não** envia `SocialAccountExpired`: o único aviso é o `PostPublishFailed` daquele post (gestores + autor). `SocialAccountExpired` só sai da renovação diária de tokens. — fonte: app/Services/Publishing/PublishFailureHandler.php:97-115, 162-179; app/Actions/Integrations/RefreshSocialAccountToken.php:85, 94-117
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Cota de publicação (`PublishingQuotaGuard`)

- [ ] INSTAGRAM-108 — Reagendamento por cota: mensagem (INSTAGRAM-155) com o novo horário em dd/mm/aaaa HH:MM no fuso do cliente; log de **falha** na etapa `quota` com request `{fields, access_token}`, `error` = mensagem e response `{quota_usage, quota_total}`. — fonte: app/Jobs/Publishing/CreateContainerJob.php:299-319
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-109 — Estado no reagendamento: post em `publishing` (retomado de job morto) → `failed`; `approved` ou `failed` → `scheduled`; `scheduled` continua. Grava `scheduled_at` = próxima janela livre, `last_error` = mensagem, `last_error_is_permanent = false`, `next_attempt_at` = novo horário se ficou `failed` (senão nulo), `locked_at`/`locked_by` nulos; `publish_attempts` **não** muda (nada foi tentado). — fonte: app/Jobs/Publishing/CreateContainerJob.php:321-337
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-110 — Reagendamento registra aviso "Publicação adiada por cota" (post_id, conta, novo_horario) e envia `PostRescheduledByQuota(post, scheduled_at anterior ou agora, quota_total)` **só para gestores** (o autor não recebe). — fonte: app/Jobs/Publishing/CreateContainerJob.php:339-349
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-111 — Leitura da cota com cache de **300 s** na chave `publishing-limit:{social_account_id}` (a consulta também gasta chamada) e gravação do espelho local a cada leitura. — fonte: app/Services/Publishing/PublishingQuotaGuard.php:25, 30-36, 77-94, 120-123
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-112 — Janela corrente = a de `window_start` mais recente com `window_start` > agora − duração (padrão 86400 s). — fonte: app/Services/Publishing/PublishingQuotaGuard.php:38-46
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-113 — Espelho: cota esgotada e janela corrente inexistente ou não esgotada → abre janela nova em agora (início do minuto), porque a cota é deslizante e só 24 h depois há vaga garantida; janela esgotada já aberta é reaproveitada; sem janela nas últimas 24 h → janela nova; grava `used_count = quota_usage`, `quota_total` e `checked_at = agora` (busca-ou-cria por conta + `window_start`). — fonte: app/Services/Publishing/PublishingQuotaGuard.php:96-118
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-114 — Próxima janela livre = `window_start` da janela corrente (ou agora, no início do minuto) + duração da cota + **1 minuto**. — fonte: app/Services/Publishing/PublishingQuotaGuard.php:48-58
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-115 — Ao publicar: `used_count` da janela corrente +1 (se houver janela) e o cache da conta é apagado. — fonte: app/Services/Publishing/PublishingQuotaGuard.php:60-70
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-116 — Cota lida da API: `data[0].quota_usage` (ausente = 0), `data[0].config.quota_total` (ausente = `publish_per_24h`, 50) e `data[0].config.quota_duration` (ausente = 86400); nunca um número maior do que a API informou. — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:130-155
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Lock e idempotência

- [x] INSTAGRAM-117 — Lock de publicação conforme POSTS-030: `isLocked()` = `locked_at` mais recente que agora − 15 min; lock mais velho é de job morto e pode ser tomado; `touchPublishLock()` renova; `releasePublishLock()` zera `locked_at`/`locked_by`. — fonte: app/Models/Post.php:280-320
  - **No webapp:** ver POSTS-030: `isLocked`, `acquirePublishLock`, `touchPublishLock` e `releasePublishLock` (`tests/integration/posts/reschedule-and-scopes.test.ts`: "o lock só é ganho por um; vence em 15 min; soltar libera (POSTS-030)"); quem toma e solta o lock na publicação é o motor da Fase C.
- [ ] INSTAGRAM-118 — (corrigido) Idempotência por post + versão: o payload de todo job é `{post_id, versão}`; versão diferente → nada; container já criado → `CreateContainerJob` não chama a API; `external_post_id` gravado → `media_publish` não é repetido; `comment_id` gravado → comentário não é repetido — guarda que na prática nunca dispara: o `comment_id` só é gravado depois de o post virar `published`, e um `PublishContainerJob` reexecutado já sai antes, no teste de status (INSTAGRAM-093; é isso que o teste INSTAGRAM-292 exercita); se o processo morre entre transitar para `published` e comentar, o comentário se perde sem retomada; filhos do carrossel em `publish_meta` não são recriados. `Post::idempotencyKey()` ("post:{id}:v{versão}") existe mas nenhum código o usa. — fonte: app/Jobs/Publishing/Concerns/LoadsPublishingPost.php:21-41; app/Jobs/Publishing/CreateContainerJob.php:193-201; app/Jobs/Publishing/PublishContainerJob.php:58, 128-133; app/Models/Post.php:336-340
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-119 — Todos os jobs (`CreateContainerJob`, `CheckContainerStatusJob`, `PublishContainerJob`, `ProcessInstagramWebhookJob`) têm **uma única tentativa** na fila: o retry de publicação é regra de negócio no post, não da fila. — fonte: app/Jobs/Publishing/Concerns/LoadsPublishingPost.php:19; app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:29; routes/console.php:31-42
  - **No webapp:** os jobs do C1 têm uma tentativa (`attempts: 1` em `DEFAULT_JOB_OPTIONS`; o do webhook conferido em `tests/integration/instagram/webhook.test.ts`: "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro"); os três jobs do motor → Fase C, passo C2.
- [ ] INSTAGRAM-363 — O mesmo par `{post_id, versão}` é enfileirado várias vezes de propósito e a fila não deduplica: cada retry do despachante (a versão não muda com a falha), cada lote do carrossel, cada reconsulta de status a cada 60 s e cada passada da rede de segurança enfileiram um job novo com o mesmo payload. A proteção contra trabalho duplicado está nas checagens de estado dentro dos jobs (INSTAGRAM-058, INSTAGRAM-083, INSTAGRAM-093) e no lock, não em chave única na fila. — fonte: app/Console/Commands/DispatchDuePosts.php:56; app/Jobs/Publishing/CreateContainerJob.php:137, 155; app/Jobs/Publishing/CheckContainerStatusJob.php:88, 123; app/Console/Commands/CheckInstagramContainers.php:45
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Registro de chamadas (`PublishLogger`) e mascaramento

- [x] INSTAGRAM-120 — Cada chamada do motor grava `publish_logs` com `post_id`, `attempt` = `publish_attempts` + 1 (a tentativa em curso), `stage`, `request` e `response` mascarados, `succeeded` e `error` com segredos removidos. — fonte: app/Services/Publishing/PublishLogger.php:58-77
  - **No webapp:** `recordPublishSuccess`/`recordPublishFailure` (`src/server/modules/publishing/publish-logger.ts`), prontos para o motor (Fase C, passo C2) (`tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1", "falha da API sem resposta grava {error: {...}} sem nulos (network só quando verdadeiro) e o erro sem segredo").
- [x] INSTAGRAM-121 — Mascaramento por chave: valores texto das chaves `access_token`, `client_secret`, `refresh_token`, `token`, `app_secret` (sem diferenciar maiúsculas, em qualquer profundidade) viram máscara; por valor: qualquer texto que contenha o `access_token`/`refresh_token` da conta ou o `app_secret` inteiro tem a ocorrência mascarada; números e outros tipos ficam como estão. — fonte: app/Services/Publishing/PublishLogger.php:21-22, 79-118
  - **No webapp:** mesmas chaves e a remoção por valor do token e do refresh token da conta e do segredo do app, também codificados para URL (`tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1", "post sem conta: só o segredo do app é mascarado por valor").
- [x] INSTAGRAM-122 — Falha da API sem response informada: grava response `{error: {code, error_subcode, type, http_status, fbtrace_id, error_user_msg, network}}` com os nulos removidos (`network` só aparece quando verdadeiro) — é o que o suporte da Meta pede. — fonte: app/Services/Publishing/PublishLogger.php:37-56
  - **No webapp:** `tests/integration/instagram/publish-logger.test.ts`: "falha da API sem resposta grava {error: {...}} sem nulos (network só quando verdadeiro) e o erro sem segredo".
- [ ] INSTAGRAM-123 — Log de publicação com mais de **90 dias** é podado (CLIENTES-074). — fonte: app/Models/PublishLog.php:27-28, 59-63
  - **No webapp:** a poda de 90 dias (`limpar-logs`, §6) → Fase C, passo C2, com o motor que grava o log (CLIENTES-170).
- [x] INSTAGRAM-124 — Máscara de segredo: vazio/nulo → ""; até 8 caracteres → tudo `*`; acima → 4 primeiros + "…" + 4 últimos (ex.: "IGAA…0000", "segr…-app"). — fonte: app/Support/SecretMask.php:16-33
  - **No webapp:** `maskSecret` conta caracteres como o `mb_strlen` (`tests/unit/instagram/secret-mask.test.ts`: "vazio ou nulo vira texto vazio", "até 8 caracteres vira só asteriscos, do mesmo tamanho", "acima de 8 caracteres mostra 4 + "…" + 4", "conta caracteres, não unidades de UTF-16 (mb_strlen)").
- [x] INSTAGRAM-125 — Remoção de segredos num texto substitui cada ocorrência do segredo **e** da sua forma URL-encoded pela máscara; segredos nulos/vazios são ignorados. — fonte: app/Support/SecretMask.php:35-52
  - **No webapp:** `tests/unit/instagram/secret-mask.test.ts`: "troca cada ocorrência do segredo pela máscara e ignora segredos vazios", "troca também a forma codificada para URL (urlencode do PHP e encodeURIComponent)".

### Webhook do Instagram

- [x] INSTAGRAM-126 — Rotas públicas `GET /webhooks/instagram` (`webhooks.instagram.verify`) e `POST /webhooks/instagram` (`webhooks.instagram.receive`), sem autenticação e sem CSRF (a assinatura HMAC substitui o token). — fonte: routes/web.php:44-54; bootstrap/app.php:38-42
  - **No webapp:** route handler público `src/app/api/webhooks/instagram/route.ts` (`/api/webhooks/instagram`, adaptação 12: recadastrar na Meta), fora das Server Actions e sem sessão (`tests/integration/instagram/webhook.test.ts`: "responde o challenge em texto puro com o token certo (parâmetros com ponto)", "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro").
- [x] INSTAGRAM-127 — Verificação (GET): recusa com 403 quando `IG_WEBHOOK_VERIFY_TOKEN` está vazio, `hub.mode` ≠ `subscribe` ou `hub.verify_token` difere (comparação em tempo constante), registrando aviso com o IP; aceita com 200 `text/plain` cujo corpo é exatamente `hub.challenge`. — fonte: app/Http/Controllers/Webhooks/InstagramWebhookController.php:24-41
  - **No webapp:** parâmetros `hub.*` com ponto, como chegam no Next (`tests/integration/instagram/webhook.test.ts`: "responde o challenge em texto puro com o token certo (parâmetros com ponto)", "token errado, modo errado ou token não configurado: 403 "Token de verificação inválido."").
- [x] INSTAGRAM-128 — Assinatura (POST): exige `app_secret` configurado e cabeçalho `X-Hub-Signature-256` começando com `sha256=`; compara em tempo constante o hex (minúsculo) do HMAC-SHA256 do **corpo bruto** com o `app_secret`. Ausente, inválida ou corpo alterado → 403 e nada é enfileirado (aviso com o IP). — fonte: app/Http/Controllers/Webhooks/InstagramWebhookController.php:43-50, 62-75
  - **No webapp:** HMAC-SHA256 do corpo bruto (lido em bytes, até 256 KB) comparado em tempo constante (`tests/integration/instagram/webhook.test.ts`: "assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar", "sem IG_APP_SECRET nenhuma assinatura vale").
- [x] INSTAGRAM-129 — Corpo assinado que não é um objeto/array JSON → 400; válido → enfileira `ProcessInstagramWebhookJob(payload)` e responde na hora 200 `text/plain` "EVENT_RECEIVED" (nenhum processamento síncrono). — fonte: app/Http/Controllers/Webhooks/InstagramWebhookController.php:51-60
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "corpo assinado que não é objeto JSON: 400 "Corpo inválido."", "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro"; acréscimos: corpo acima de 256 KB → 413 e Redis fora → 503 (a Meta tenta de novo).
- [x] INSTAGRAM-130 — Processamento: para cada `entry`, procura a conta por `external_id = entry.id` (qualquer plataforma, fora do escopo de tenant); para cada item de `changes` (sem `changes`: um item com `field = "desconhecido"` e o próprio `entry` como valor) registra log info "Webhook do Instagram recebido" (`campo`, `external_id`, `social_account_id`, `valor`) e uma linha de auditoria (log `webhook`, evento `instagram.{campo}`, propriedades `external_id` e `valor`, alvo = a conta quando existe, descrição "Evento {campo} do Instagram recebido"). Nada mais é feito (nenhum dado de cliente nasce de um evento sem tela). — fonte: app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:13-77
  - **No webapp:** job `process-instagram-webhook` no worker, com o contexto de sistema (`tests/integration/instagram/webhook.test.ts`: "registra o evento no log e na auditoria ligado à conta (CLIENTES-263)", "conta desconhecida: registra sem alvo; sem changes vira "desconhecido"; sem entry não registra nada", "o processador do job está registrado no worker").

## Validações e mensagens

### Conexão (OAuth) — exibidas na página do cliente

- [x] INSTAGRAM-131 — Integração não configurada (erro do campo `instagram`): "A integração com o Instagram ainda não foi configurada. Preencha IG_APP_ID, IG_APP_SECRET e IG_REDIRECT_URI no .env e tente de novo." — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:51-53
  - **No webapp:** mesmo texto (`INSTAGRAM_CONNECTION_MESSAGES.notConfigured`) (`tests/integration/instagram/pages.test.ts`: "sem as credenciais: volta ao cliente com o erro que diz o que preencher").
- [x] INSTAGRAM-132 — State inválido/ausente/expirado (403, aparece como "Detalhe: …" na página de erro): "A autorização do Instagram não corresponde a um pedido iniciado aqui ou expirou. Volte à página do cliente e clique em "Conectar Instagram" novamente." — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:81; resources/views/errors/layout.blade.php:12-13
  - **No webapp:** mesmo texto na página 403 própria do callback (INSTAGRAM-185) (`tests/integration/instagram/oauth.test.ts`: "state inválido: 403 com a orientação, sem o code nem o state no corpo").
- [x] INSTAGRAM-133 — Autorização cancelada: "A autorização não foi concluída no Instagram ({error_description ou error}). Clique em "Conectar Instagram" e aceite todas as permissões." — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:94-98
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "cancelado no Instagram: mensagem com o error_description (sem controles) e nada é chamado"; `tests/unit/instagram/integration-rules.test.ts`: "textos do Laravel com o @, o cliente, a data e o motivo do Instagram".
- [x] INSTAGRAM-134 — Sem code: "O Instagram não devolveu o código de autorização. Tente conectar novamente." — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:104-106
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "sem code: pede para conectar de novo".
- [x] INSTAGRAM-135 — Conta de outro cliente (sem revelar o nome do outro cliente): "A conta {@handle} já está conectada a outro cliente da agência. Peça a um administrador para desconectá-la lá antes de conectar aqui." — fonte: app/Support/Exceptions/SocialAccountAlreadyLinked.php:12-25
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente".
- [x] INSTAGRAM-136 — Sucesso (mensagem de status): "Conta {@handle} conectada ao cliente {nome}. O acesso é renovado automaticamente; validade atual até {dd/mm/aaaa}." — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:117-122
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; acréscimo: sem a permissão de comentários, a frase ganha o aviso de INSTAGRAM-382 (`tests/integration/instagram/oauth.test.ts`: "escopos negados: sem publicar conteúdo nada é gravado; sem comentários conecta com o aviso").
- [x] INSTAGRAM-355 — "A conta {@handle} já está conectada a outro cliente..." usa o handle **gravado** na conta existente (o `username` antigo dela, senão `display_name`, senão "conta"), não o do perfil que acabou de autorizar. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:70-84; app/Support/Exceptions/SocialAccountAlreadyLinked.php:12-25; app/Models/SocialAccount.php:149-152
  - **No webapp:** o @ gravado na conta existente, não o do perfil autorizado (`tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente").
- [x] INSTAGRAM-371 — Ordem de validação do callback: (1) retira o pedido da sessão; (2) confere `state` e validade → 403; (3) carrega o cliente do pedido (404 se sumiu) e autoriza `view` + `create` → 403; (4) só então trata `error` (cancelamento) e (5) `code` ausente; (6) chama a API. Cancelar no Instagram com o pedido expirado ou de outra sessão dá 403, não a mensagem de cancelamento. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:68-115
  - **No webapp:** mesma ordem; o state é conferido antes do cancelamento e do code (`tests/integration/instagram/oauth.test.ts`: "cancelado no Instagram: mensagem com o error_description (sem controles) e nada é chamado", "pedido de cliente que a pessoa deixou de alcançar dá 403; cliente arquivado no meio, 404", "state inválido, ausente ou de pedido inexistente: 403 sem chamar a API").

### Mensagens acionáveis da API (`InstagramApiException::actionableMessage`, avaliadas nesta ordem)

- [x] INSTAGRAM-137 — Falha de rede (inclui orçamento de tempo esgotado): "Não foi possível falar com o Instagram agora. Verifique a conexão e tente de novo em alguns minutos." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:163
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "rede primeiro, mesmo com código").
- [x] INSTAGRAM-138 — Código 190: "O Instagram não reconhece mais o acesso desta conta. Clique em "Reconectar" e autorize novamente." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:164
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "190, 10, rate limit, 24/36").
- [x] INSTAGRAM-139 — Código 10: "A conta do Instagram não concedeu as permissões necessárias. Reconecte e aceite todas as permissões pedidas." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:165
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "190, 10, rate limit, 24/36").
- [x] INSTAGRAM-140 — Códigos 4, 17, 32, 613 (rate limit): "O Instagram limitou temporariamente as chamadas desta conta. Aguarde cerca de uma hora e tente de novo." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:166
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "190, 10, rate limit, 24/36").
- [x] INSTAGRAM-141 — Códigos 24 e 36: "O Instagram recusou a mídia enviada. Confira formato, proporção e duração e envie um arquivo novo." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:167
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "190, 10, rate limit, 24/36").
- [x] INSTAGRAM-142 — Código 100: "O Instagram recusou os dados enviados ({error_user_msg ou 'parâmetro inválido'}). Revise a mídia e a legenda." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:168
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "100 com error_user_msg, sem ele e com ele vazio ("()", como o ?? do PHP)").
- [x] INSTAGRAM-143 — HTTP ≥ 500: "O Instagram está instável no momento. Tente de novo em alguns minutos." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:169
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "HTTP 5xx sem código conhecido e o caso padrão (com e sem error_user_msg)").
- [x] INSTAGRAM-144 — Demais: "O Instagram devolveu um erro inesperado" + (": {error_user_msg}" quando houver) + ". Tente de novo; se persistir, reconecte a conta." — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:170
  - **No webapp:** mesmo texto, na mesma ordem de avaliação (`tests/unit/instagram/errors.test.ts`: "HTTP 5xx sem código conhecido e o caso padrão (com e sem error_user_msg)").
- [x] INSTAGRAM-356 — Mensagem acionável do código 100 usa `error_user_msg ?? 'parâmetro inválido'`: com `error_user_msg` vazio ("") sai "O Instagram recusou os dados enviados (). Revise a mídia e a legenda."; o caso padrão (INSTAGRAM-144) testa por valor verdadeiro, então vazio não ganha sufixo. O `error_user_msg` entra como a API devolveu (em geral em inglês, sem tradução) e vai para `posts.last_error` e para o e-mail de falha. — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:168-170; app/Services/Publishing/PublishFailureHandler.php:143
  - **No webapp:** `tests/unit/instagram/errors.test.ts`: "100 com error_user_msg, sem ele e com ele vazio ("()", como o ?? do PHP)", "HTTP 5xx sem código conhecido e o caso padrão (com e sem error_user_msg)"; o `error_user_msg` perde os segredos antes (INSTAGRAM-387).

### Mensagens técnicas das exceções (vão para log e `publish_logs.error`, nunca com segredo)

- [x] INSTAGRAM-145 — Erro HTTP da API: "Instagram API: {error.message}"; sem `error.message` reconhecível: "Instagram API: HTTP {status} sem corpo de erro reconhecível". Falha de rede: "Falha de rede ao falar com o Instagram ({classe da exceção}): {mensagem}". Resposta malformada: "Resposta inesperada do Instagram: {detalhe}", com detalhes "/me sem id", "campo access_token ausente", "corpo não é JSON ({120 primeiros caracteres})", "status_code desconhecido para o container {id}", "resposta sem id de container|mídia publicada|comentário". Orçamento esgotado: o texto interno "O Instagram demorou demais para responder às chamadas anteriores." não sai sozinho — vira falha de rede com a classe interna na mensagem: "Falha de rede ao falar com o Instagram (App\Services\Integrations\Instagram\BudgetExhausted): O Instagram demorou demais para responder às chamadas anteriores." (no webapp, trocar a classe PHP por um nome estável). — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:58-104; app/Services/Integrations/Instagram/InstagramClient.php:175, 267-269, 285, 388; app/Services/Integrations/Instagram/InstagramPublisher.php:44, 61-64, 93, 127, 184
  - **No webapp:** mesmas mensagens, com nomes estáveis no lugar da classe PHP (`OrcamentoDeTempoEsgotado`, `FalhaDeConexao`, `TempoLimiteEsgotado`; adaptação 14) (`tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento", "chamada que passa do prazo vira falha de rede transitória", "resposta 200 que não é JSON vira erro de domínio (transitório)", "resposta sem access_token é malformada", "/me com os campos do perfil: user_id é o external_id; sem id é malformado"; `tests/unit/instagram/errors.test.ts`: "corpo sem {"error": {...}} vira "HTTP {status} sem corpo de erro reconhecível", sem código"). As de resposta malformada do publisher ("status_code desconhecido…", "resposta sem id de…") → Fase C, passo C2.
- [ ] INSTAGRAM-146 — Conta sem token (falha antes de qualquer HTTP, código 190): "A conta {@handle} não tem token de acesso: reconecte-a." — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:164-176; app/Services/Integrations/Instagram/InstagramInsights.php:182-195
  - **No webapp:** a renovação já recusa conta sem token antes do HTTP com esta mensagem e o código 190 (`tests/integration/instagram/token-refresh.test.ts`: "conta conectada sem token falha antes de chamar a API e é marcada como expirada"); o publisher → Fase C, passo C2; os insights → Fase D.

### Mensagens do motor (gravadas em `posts.last_error` e enviadas no aviso de falha)

- [ ] INSTAGRAM-147 — Conta inválida: sem conta "O post não tem conta do Instagram vinculada. Escolha a conta e reagende."; conta de outro cliente "A conta do Instagram vinculada pertence a outro cliente. Escolha uma conta deste cliente e reagende."; conta desconectada "A conta {@handle} está desconectada. Reconecte a conta em Integrações e reagende o post." Carrossel fora do limite: "Um carrossel precisa ter de 2 a 10 itens; este tem {n}. Ajuste as mídias e reagende." — fonte: app/Jobs/Publishing/CreateContainerJob.php:80-84, 248-253
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-148 — Sem mídia: "O post não tem mídia anexada. Adicione a mídia e reagende." — fonte: app/Services/Publishing/MediaContainerBuilder.php:107
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-149 — Container ERROR/EXPIRED: "O Instagram recusou a mídia deste post" + (' ("{status da API sem espaços nas pontas}")' quando houver) + ". Confira formato, proporção e duração, substitua o arquivo e reagende." — fonte: app/Support/Exceptions/PublishingFailed.php:23-29
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-150 — Container PUBLISHED: "O Instagram informa que esta mídia já foi publicada por outro caminho. Confira o perfil antes de reagendar." — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:101-104
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-151 — Prazo de processamento estourado (transitório): "O Instagram não terminou de processar a mídia em 5 minutos. O sistema vai tentar de novo automaticamente." Estado inesperado (transitório): "A publicação foi interrompida: {detalhe}" (único uso: "carrossel não usa container único"). — fonte: app/Support/Exceptions/PublishingFailed.php:31-42; app/Services/Publishing/MediaContainerBuilder.php:47
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-152 — Tradução de erro da API para o post: 190 → "O acesso da conta {@handle} foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post."; 10 → "A conta {@handle} não concedeu as permissões necessárias. Reconecte a conta em Integrações aceitando todas as permissões."; demais códigos → `actionableMessage()`; `PublishingFailed`/`MediaBridgeFailed` → a própria mensagem (MIDIA-170 a MIDIA-176); outra exceção → "Erro inesperado ao publicar. O sistema vai tentar de novo; se persistir, fale com o suporte." Sem conta, o handle vira "a conta". — fonte: app/Services/Publishing/PublishFailureHandler.php:129-151
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-153 — Tentativas esgotadas: "Falhou {n} vezes seguidas; o sistema parou de tentar. Último erro: {mensagem} Corrija e reagende o post." — fonte: app/Services/Publishing/PublishFailureHandler.php:57-63
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-154 — Nenhuma mensagem do motor carrega token: o `last_error` e o corpo do e-mail de falha não contêm o token da conta. — fonte: app/Services/Publishing/PublishFailureHandler.php:129-151; tests/Feature/Publishing/PublishFailureHandlingTest.php:65, 215
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-155 — Cota esgotada: "A conta {@handle} atingiu o limite de {quota_total} publicações em 24h do Instagram. O post foi reagendado automaticamente para {dd/mm/aaaa HH:MM no fuso do cliente}." — fonte: app/Jobs/Publishing/CreateContainerJob.php:309-314
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### Webhook (corpo `text/plain`)

- [x] INSTAGRAM-156 — "Token de verificação inválido." (403 no GET); "Assinatura inválida." (403 no POST); "Corpo inválido." (400); "EVENT_RECEIVED" (200); o GET aceito devolve só o `hub.challenge`. — fonte: app/Http/Controllers/Webhooks/InstagramWebhookController.php:36, 39-40, 48, 54, 59
  - **No webapp:** mesmos textos em `text/plain` (`tests/integration/instagram/webhook.test.ts`: "responde o challenge em texto puro com o token certo (parâmetros com ponto)", "token errado, modo errado ou token não configurado: 403 "Token de verificação inválido."", "assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar", "corpo assinado que não é objeto JSON: 400 "Corpo inválido."", "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro").

### Saídas dos comandos e logs

- [ ] INSTAGRAM-157 — `posts:dispatch-due` (descrição "Enfileira a publicação dos posts cuja hora chegou (ou cuja nova tentativa venceu)"): por post "#{id} pulado: versão atual ({atual}) difere da aprovada ({aprovada ou 'nenhuma'})." ou "#{id} despachado ({@handle ou 'sem conta'}, v{versão})."; resumo "{n} despachado(s), {m} pulado(s)." — fonte: app/Console/Commands/DispatchDuePosts.php:28, 50, 59, 65
  - **No webapp:** o despachante (job de rotina com as contagens no log, adaptação 4) → Fase C, passo C2.
- [ ] INSTAGRAM-158 — `instagram:check-containers` (descrição "Reenfileira a checagem de status dos containers do Instagram cuja próxima verificação venceu"): por post "#{id}: checagem do container {container} reenfileirada."; resumo "{n} checagem(ns) reenfileirada(s)." — fonte: app/Console/Commands/CheckInstagramContainers.php:25, 47, 53
  - **No webapp:** a rede de segurança dos containers → Fase C, passo C2.
- [x] INSTAGRAM-159 — `tokens:refresh` (descrição "Renova tokens do Instagram prestes a vencer e avisa quando não dá mais"): por conta "{@handle} ({nome do cliente ou 'cliente'}): {renovado|expirado|adiado}"; resumo "{a} renovado(s), {b} expirado(s), {c} adiado(s)." — fonte: app/Console/Commands/RefreshSocialTokens.php:28, 52, 58-63
  - **No webapp:** sem console: as linhas "{@conta} ({cliente}): {renovado|expirado|adiado}" e o resumo vão para o log e para o resultado do job (adaptação 4); acréscimo: "descartado" quando a conta muda durante a chamada (`tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "duas renovações simultâneas com erro permanente avisam uma vez (UPDATE condicional)").
- [ ] INSTAGRAM-160 — Mensagens de log em pt-BR (contexto sem segredo): "Instagram: uso da API", "Instagram: uso da API acima de 80%", "Instagram: falha de rede", "Instagram: erro da API" (http, codigo, subcodigo, tipo, trace, permanente, mensagem), "Instagram: orçamento de tempo esgotado antes da chamada", "Instagram: conta conectada", "Instagram: conta já vinculada a outro cliente", "Instagram: token renovado", "Instagram: renovação de token adiada", "Instagram: token não pôde ser renovado; conta marcada como expirada", "Publicação: post já travado por outro processo", "Publicação: versão atual difere da aprovada; post não publicado", "Publicação: carrossel continua na próxima execução", "Publicação adiada por cota", "Publicação concluída", "Permalink indisponível após publicar", "Primeiro comentário não publicado", "Publicação falhou", "Não foi possível liberar a ponte de mídia", "Webhook do Instagram: verificação recusada", "Webhook do Instagram: assinatura ausente ou inválida", "Webhook do Instagram recebido". — fonte: app/Services/Integrations/Instagram/InstagramClient.php:235, 239, 251, 314, 319; app/Actions/Integrations/ConnectInstagramAccount.php:78, 130; app/Actions/Integrations/RefreshSocialAccountToken.php:50, 63, 78; app/Jobs/Publishing/CreateContainerJob.php:71, 205, 266, 339; app/Jobs/Publishing/PublishContainerJob.php:93, 118, 144; app/Services/Publishing/PublishFailureHandler.php:99, 158; app/Http/Controllers/Webhooks/InstagramWebhookController.php:34, 46; app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:55
  - **No webapp:** as do cliente HTTP, da conexão, da renovação e do webhook saem com estes textos (`tests/integration/instagram/client.test.ts`: "registra os dois cabeçalhos quando presentes e não avisa abaixo de 80%", "avisa uma vez por cabeçalho, só com os buckets acima de 80 (80 não avisa)", "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento"; `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade", "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente"; `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "erro transitório (código 4) adia sem mudar a conta nem avisar; 5xx (código 2) também", "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente"); as do motor ("Publicação…", "Permalink indisponível após publicar", "Primeiro comentário não publicado", "Não foi possível liberar a ponte de mídia") → Fase C, passo C2.

## Permissões e isolamento entre clientes

- [x] INSTAGRAM-161 — `SocialAccountPolicy`: `viewAny` e `create` = usuário da **agência** com `integrations.manage` (global); `view`, `update`, `delete`, `restore`, `forceDelete` e `reconnect` = agência **e** alcança o cliente da conta **e** `integrations.manage`. Conta social é objeto técnico: nenhum usuário do portal passa. — fonte: app/Policies/SocialAccountPolicy.php:12-59; app/Policies/Concerns/TenantAware.php:19-38
  - **No webapp:** `socialAccountPolicy` igual à do PHP (`tests/integration/authz/policies.test.ts`: "conta social, cota e log de publicação: só a agência com integrations.manage, nunca o portal; nada se cria nem se altera no log (AUTH-156, AUTH-157, AUTH-160)").
- [x] INSTAGRAM-162 — `integrations.manage` pertence a owner, admin e gestor; criador, client_admin e client_viewer não têm. — fonte: app/Support/Enums/Permission.php:68-124
  - **No webapp:** ver MIDIA-177: `integrations.manage` só em owner, admin e gestor, pela matriz idêntica à do PHP (`tests/unit/enums/permission.test.ts`: "Permission.forRole() — matriz idêntica…").
- [x] INSTAGRAM-163 — `PublishLogPolicy`: `viewAny` = agência com `integrations.manage`; `view` = agência, alcança o cliente do post do log e tem `integrations.manage`; create/update/delete sempre negados. `PublishingQuotaPolicy`: `viewAny` = agência com `integrations.manage`; `view` = pode ver a conta da cota; create/update/delete negados (AUTH-157). — fonte: app/Policies/PublishLogPolicy.php:12-41; app/Policies/PublishingQuotaPolicy.php:12-40
  - **No webapp:** `publishLogPolicy` e `publishingQuotaPolicy` iguais às do PHP (`tests/integration/authz/policies.test.ts`: "conta social, cota e log de publicação: só a agência com integrations.manage, nunca o portal; nada se cria nem se altera no log (AUTH-156, AUTH-157, AUTH-160)").
- [x] INSTAGRAM-164 — Conectar: gestor **sem vínculo** com o cliente → 403 (policy do cliente); criador do cliente → 403 (`create` em SocialAccount); usuário do portal é redirecionado ao portal pelo middleware `agency` (não vê a tela). — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:39-48; app/Http/Middleware/EnsureAgencyUser.php:14-21; routes/web.php:141
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "criador recebe 403; gestor sem vínculo com o cliente recebe 403; cliente arquivado e inexistente, 404"; `tests/integration/instagram/pages.test.ts`: "redireciona (302) para o Instagram; criador recebe a página 403; portal vai para /portal; sem sessão, login".
- [x] INSTAGRAM-165 — Reconectar com `?conta=` de outro cliente responde 404 (a busca é restrita ao cliente da URL). — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:134-139
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "reconectar com ?conta= exige conta do próprio cliente (outro cliente, malformada → 404; vazio = conta nova)".
- [x] INSTAGRAM-166 — O callback refaz a autorização (`view` no cliente do pedido e `create`), então um pedido de outro usuário/cliente não conecta conta; o state amarrado à sessão impede link forjado. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:70-89
  - **No webapp:** o callback refaz `view` + `create` e o pedido é preso ao usuário e à sessão (`tests/integration/instagram/oauth.test.ts`: "pedido de cliente que a pessoa deixou de alcançar dá 403; cliente arquivado no meio, 404", "state de outra sessão do mesmo usuário ou de outro usuário dá 403").
- [x] INSTAGRAM-167 — Uma conta do Instagram pertence a no máximo um cliente da agência (único `platform + external_id` no banco e checagem sem escopo no código); a mensagem de recusa não revela o nome do outro cliente. — fonte: database/migrations/2026_09_14_190200_create_social_accounts_table.php:34; app/Actions/Integrations/ConnectInstagramAccount.php:70-85; app/Support/Exceptions/SocialAccountAlreadyLinked.php:9-25
  - **No webapp:** único no banco e checagem sem escopo (`tests/integration/instagram/schema.test.ts`: "social_accounts: colunas, únicos (platform, external_id) e ulid, índices e chaves"; `tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente").
- [x] INSTAGRAM-168 — `/painel/integracoes` fica num grupo só com `auth` (sem o middleware `agency`) e com `can:viewAny` em SocialAccount na própria rota: usuário do portal e criador recebem **403** (não o redirecionamento ao portal); o controller autoriza de novo. — fonte: routes/web.php:180-190; app/Http/Controllers/Agency/IntegrationController.php:14-19
  - **No webapp:** criador → 403; divergência (adaptação 16): o usuário do portal vai para `/portal` pelo layout do painel em vez do 403 (`tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes"; e2e `tests/e2e/instagram.spec.ts`: "o portal do cliente não mostra nada disso: /painel/integracoes leva ao portal").
- [x] INSTAGRAM-169 — A lista da Saúde das integrações só mostra contas dos clientes que o usuário alcança (escopo de tenant); gestor não vê conta de cliente alheio; owner/admin veem todas. — fonte: app/Livewire/Integrations/IntegrationHealth.php:33-55
  - **No webapp:** consulta pelo `tenantScope` (`tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes", "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta=").
- [x] INSTAGRAM-170 — Abrir o histórico de uma conta carrega a conta **sem** escopo e autoriza `view` nela e `viewAny` em PublishLog: conta de outro cliente → 403; id inexistente → 404. — fonte: app/Livewire/Integrations/IntegrationHealth.php:57-71
  - **No webapp:** Server Action que carrega a conta por ULID sem escopo e autoriza a cada abertura (`tests/integration/instagram/pages.test.ts`: "gestor não abre o histórico de conta alheia (403); inexistente ou malformada, 404").
- [ ] INSTAGRAM-171 — Jobs, comandos e o processamento do webhook suspendem o escopo de tenant **explicitamente** (contexto de sistema); o motor recusa usar conta de outro cliente mesmo assim (INSTAGRAM-060). — fonte: app/Jobs/Publishing/CreateContainerJob.php:62, 76-87; app/Jobs/Publishing/CheckContainerStatusJob.php:42; app/Jobs/Publishing/PublishContainerJob.php:48; app/Console/Commands/DispatchDuePosts.php:34; app/Console/Commands/CheckInstagramContainers.php:31; app/Console/Commands/RefreshSocialTokens.php:35-36; app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:36
  - **No webapp:** a renovação e o processamento do webhook usam `systemContext()` explícito (`tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso"; `tests/integration/instagram/webhook.test.ts`: "registra o evento no log e na auditoria ligado à conta (CLIENTES-263)"); os jobs do motor e a recusa da conta de outro cliente → Fase C, passo C2.
- [x] INSTAGRAM-172 — Tokens cifrados em repouso e nunca serializados (`toArray()` sem `access_token`); a auditoria, os logs e o `publish_logs` só guardam token mascarado; o e-mail de conta expirada e o de falha não contêm o token. — fonte: app/Models/SocialAccount.php:59-72; app/Actions/Integrations/ConnectInstagramAccount.php:125, 133; app/Services/Publishing/PublishLogger.php:62-118; tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:209
  - **No webapp:** tokens cifrados e fora de toda resposta; auditoria, logs, `publish_logs`, e-mail de conta expirada e Redis sem o token (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; `tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1"; `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso", "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente"). O e-mail de falha de publicação sai pelo motor (Fase C, passo C2), com o template pronto (§23).
- [x] INSTAGRAM-173 — Portal do cliente não tem tela de integração, token, fila ou log: todas as rotas deste subsistema estão sob `agency` ou sob policies que exigem usuário da agência. — fonte: routes/web.php:141, 165-168, 180-190, 206-208; app/Policies/SocialAccountPolicy.php:12-29
  - **No webapp:** as rotas e telas deste subsistema exigem usuário da agência e o portal não tem nada disso (`tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes"; e2e `tests/e2e/instagram.spec.ts`: "o portal do cliente não mostra nada disso: /painel/integracoes leva ao portal").
- [x] INSTAGRAM-174 — Na página do cliente, "Conectar Instagram" só aparece com `create` em SocialAccount e "Reconectar" só com `reconnect` na conta (CLIENTES-128). — fonte: resources/views/agency/clients/show.blade.php:40-45, 68-75
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "gestor vê "Conectar Instagram", "Reconectar" com ?conta= e "Desconectar"; criador não vê nenhum"; acréscimo: "Desconectar" com `delete` na conta (INSTAGRAM-383).
- [x] INSTAGRAM-358 — Histórico de publicação: a subconsulta de posts aplica o escopo de tenant e exclui posts excluídos (soft delete), então logs de post excluído não aparecem. Como `logsDe` é propriedade pública do Livewire sem `#[Locked]` (o navegador pode alterá-la sem passar por `toggleLogs`), é esse escopo que impede ver logs de clientes fora do alcance. A lista de contas também ignora contas excluídas. No webapp, a ação que carrega o histórico autoriza a cada chamada (conta por ULID + policy, INSTAGRAM-170) e não confia em estado vindo do cliente. — fonte: app/Livewire/Integrations/IntegrationHealth.php:31, 36-40, 57-88
  - **No webapp:** a Server Action do histórico autoriza a cada chamada (conta por ULID + policy) e a consulta usa o `tenantScope` e ignora post excluído e conta desconectada (`tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído", "gestor não abre o histórico de conta alheia (403); inexistente ou malformada, 404").
- [x] INSTAGRAM-370 — Webhook público: as duas rotas não têm autenticação nem rate limit; o GET só confirma com o token de verificação e o POST só enfileira com assinatura válida; as respostas são textos fixos (nenhum dado de cliente ou conta sai na resposta). — fonte: routes/web.php:44-54; app/Http/Controllers/Webhooks/InstagramWebhookController.php:24-60
  - **No webapp:** textos fixos e nada de dado na resposta; acréscimo (§10): as recusas contam por IP e, acima do teto, viram 429 sem log, sem barrar a entrega assinada (`tests/integration/instagram/webhook.test.ts`: "recusas repetidas do mesmo IP passam a 429 sem barrar a entrega assinada").

## Telas e estados

### Saúde das integrações (`/painel/integracoes`)

- [x] INSTAGRAM-175 — Página com título "Integrações" e subtítulo "Saúde das contas conectadas e histórico de publicação"; link "Integrações" no menu lateral do painel para todo usuário da agência (sem filtro por permissão: quem não tem `integrations.manage` recebe 403 ao abrir). — fonte: resources/views/agency/integrations.blade.php:1-7; resources/views/layouts/app.blade.php:11, 40-45
  - **No webapp:** mesmo título e subtítulo (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta="); divergência (adaptação 16, TELAS-033): o item "Integrações" do menu só aparece para quem tem `integrations.manage` (`tests/unit/ui/shell-navigation.test.ts`: "criador não vê Integrações nem Configurações (TELAS-094/095)").
- [x] INSTAGRAM-176 — Quatro indicadores: "Contas" = total de contas visíveis (dica "conectadas aos clientes que você alcança"); "Saudáveis" = total − contas que precisam reconectar (tom "good" se nenhuma precisa, dica "publicando normalmente"); "Precisam reconectar" (tom good/alert, dica "token expirado, revogado ou com erro"); "Token vence em < 7 dias" = contas com validade conhecida e menos de 7 dias, **incluindo vencidas** (tom good/warn, dica "a renovação automática tenta antes"). Grade 2 colunas no celular, 4 no desktop. — fonte: resources/views/livewire/integrations/integration-health.blade.php:2-13; app/Livewire/Integrations/IntegrationHealth.php:25-26
  - **No webapp:** mesmos quatro indicadores, dicas e tons, grade de 2 colunas no celular e 4 no desktop (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta="; e2e `tests/e2e/instagram.spec.ts`: "conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão").
- [x] INSTAGRAM-177 — Contas ordenadas por nome do cliente e depois `username`; cada linha mostra ponto de semáforo (verde `connected`, âmbar `expired`, vermelho `revoked`/`error`/sem status) com dica e rótulo acessível "Status: {rótulo}", "{@handle} · {cliente ou 'cliente removido'}", "{plataforma} · {tipo de conta ou 'tipo indisponível'} · {rótulo do status}" e, com `last_error`, "Último erro: {last_error}" (vermelho se a conta precisa reconectar, cinza senão). — fonte: app/Livewire/Integrations/IntegrationHealth.php:36-40, 90-98; resources/views/livewire/integrations/integration-health.blade.php:16-42
  - **No webapp:** mesma linha; o semáforo é um ponto `aria-hidden` com `title` e o rótulo "Status: {rótulo}" vai em texto só para leitor de tela; a ordem segue INSTAGRAM-369 (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta=", "ordem por cliente e usuário em pt-BR (sem diferenciar maiúsculas nem acentos)", "conta de cliente arquivado aparece como "cliente removido" (primeiro) e sem "Reconectar"").
- [x] INSTAGRAM-178 — "Token vence em": "indisponível" (sem validade), "vencido há {n} dia(s)" (negativo, vermelho), "{n} dia(s)" (âmbar abaixo de 7). — fonte: resources/views/livewire/integrations/integration-health.blade.php:46-55
  - **No webapp:** `tests/unit/instagram/integration-rules.test.ts`: "indisponível sem validade; vencido em vermelho; âmbar abaixo de 7 dias"; `tests/integration/instagram/pages.test.ts`: "token com menos de 7 dias ganha destaque em âmbar; meio dia negativo arredonda como o PHP".
- [x] INSTAGRAM-179 — "Cota (24h)": janela mais recente da conta se `window_start` está nas últimas 24 h → "{used_count}/{quota_total}" + "desde {HH:MM no fuso do cliente}" (vermelho se esgotada); senão "indisponível" (nunca zero inventado). — fonte: app/Livewire/Integrations/IntegrationHealth.php:42-52; resources/views/livewire/integrations/integration-health.blade.php:19-20, 56-64
  - **No webapp:** a janela mais recente do espelho local, se começou nas últimas 24 h, senão "indisponível"; quem grava o espelho é o motor (Fase C, passo C2) (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta="; e2e `tests/e2e/instagram.spec.ts`: "conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão", com a cota esgotada em vermelho).
- [x] INSTAGRAM-180 — Ações por conta: botão "Histórico de publicação"/"Fechar histórico" (com `aria-expanded`) para quem pode `viewAny` em PublishLog; link "Reconectar" (→ conectar com `?conta={ulid}`) para conta do Instagram com cliente existente e permissão `reconnect` — aqui aparece **sempre**, em vermelho quando a conta precisa reconectar e neutro quando não (na página do cliente só aparece quando precisa, CLIENTES-140). — fonte: resources/views/livewire/integrations/integration-health.blade.php:67-81
  - **No webapp:** "Histórico de publicação"/"Fechar histórico" com `aria-expanded` e "Reconectar" sempre (neutro ou rosa); acréscimo: "Desconectar" com `delete` (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta=", "conta de cliente arquivado aparece como "cliente removido" (primeiro) e sem "Reconectar""; e2e `tests/e2e/instagram.spec.ts`: "conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão").
- [x] INSTAGRAM-181 — Histórico: um painel por vez (abrir outra conta fecha a anterior; clicar de novo fecha); título "Últimas 20 chamadas do motor de publicação"; até **20** logs dos posts da conta, do mais recente (`created_at`, depois `id`), cada um com selo "ok"/"falha", rótulo da etapa (INSTAGRAM-015), "tentativa {n}", data/hora no fuso do cliente, link "ver post" (→ `/painel/posts/{ulid}`, só quando o post do log ainda carrega) e o erro em vermelho; vazio: "Nenhuma chamada registrada para esta conta ainda. O histórico começa no primeiro post agendado." — fonte: app/Livewire/Integrations/IntegrationHealth.php:28-31, 57-88; resources/views/livewire/integrations/integration-health.blade.php:84-114
  - **No webapp:** um histórico aberto por vez, lido por Server Action; mesmos selos, etapas, "tentativa {n}", data no fuso do cliente, "ver post" e o vazio (`tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído"; e2e `tests/e2e/instagram.spec.ts`: "conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão").
- [x] INSTAGRAM-182 — Estado vazio da lista: "Nenhuma conta conectada" com ação "Ver clientes" (→ `/painel/clientes`) e texto "Abra a página de um cliente e clique em "Conectar Instagram". Autorize com um perfil que administre a conta profissional do cliente; a conta aparece aqui com o semáforo, a validade do token e a cota de publicação." — fonte: resources/views/livewire/integrations/integration-health.blade.php:116-122
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "estado vazio explica como conectar".
- [x] INSTAGRAM-369 — Ordem da lista de contas: `sortBy([nome do cliente, username])` com a comparação padrão do PHP — binária (maiúsculas antes de minúsculas, letras acentuadas depois de "z") — e conta de cliente removido (nome nulo) primeiro. O webapp reproduz essa ordem ou troca por ordenação em pt-BR (`localeCompare`/`COLLATE`) registrando a decisão. — fonte: app/Livewire/Integrations/IntegrationHealth.php:36-40
  - **No webapp:** divergência registrada (ARQUITETURA §24): ordem em pt-BR pela collation ICU do Postgres (sem diferenciar maiúsculas nem acentos), como as outras listas, com a conta de cliente removido primeiro (`tests/integration/instagram/pages.test.ts`: "ordem por cliente e usuário em pt-BR (sem diferenciar maiúsculas nem acentos)", "conta de cliente arquivado aparece como "cliente removido" (primeiro) e sem "Reconectar"").
- [x] INSTAGRAM-360 — `daysUntilTokenExpires()` arredonda a diferença fracionária em dias (`round`, meio para longe do zero): token que venceu há menos de 12 h aparece "0 dia(s)" em âmbar (não "vencido há…") e conta em "Token vence em < 7 dias"; token que venceu há 12 h ou mais aparece "vencido há 1 dia(s)"; token que vence em 6,5 dias ou mais aparece "7 dia(s)" sem destaque e fica fora do indicador. — fonte: app/Models/SocialAccount.php:135-142; resources/views/livewire/integrations/integration-health.blade.php:2-12, 46-55
  - **No webapp:** `tests/unit/instagram/integration-rules.test.ts`: "diferença com sinal arredondada como o round do PHP (meio para longe do zero)"; `tests/integration/instagram/pages.test.ts`: "token com menos de 7 dias ganha destaque em âmbar; meio dia negativo arredonda como o PHP".

### Página do cliente e retornos do OAuth

- [x] INSTAGRAM-183 — Bloco "Contas conectadas" da página do cliente (botão "Conectar Instagram", linha por conta com validade, último erro, selo e "Reconectar", estado vazio por permissão) conforme CLIENTES-140 e CLIENTES-141. — fonte: resources/views/agency/clients/show.blade.php:37-89
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "gestor vê "Conectar Instagram", "Reconectar" com ?conta= e "Desconectar"; criador não vê nenhum", "sem conta: o estado vazio diz o próximo passo conforme a permissão"; e2e `tests/e2e/instagram.spec.ts`: "conectar até a conta aparecer conectada, com o aviso no topo e o foco fora do <body>".
- [x] INSTAGRAM-184 — Retorno do OAuth: sucesso aparece como alerta de sucesso com a mensagem de status; erro aparece como alerta de erro com a primeira mensagem (campo `instagram`), ambos no topo do painel. — fonte: resources/views/layouts/app.blade.php:91-97
  - **No webapp:** o retorno é um aviso de leitura única do usuário (`?retorno=`, Redis por 5 min) mostrado no alerta do topo da página do cliente (ARQUITETURA §24) (`tests/integration/instagram/pages.test.ts`: "o retorno do OAuth aparece no alerta do topo uma vez (aviso de leitura única do próprio usuário)"; e2e `tests/e2e/instagram.spec.ts`: "conectar até a conta aparecer conectada, com o aviso no topo e o foco fora do <body>", "autorização cancelada no Instagram volta com a mensagem que diz o que fazer").
- [x] INSTAGRAM-185 — State inválido mostra a página 403 em pt-BR: "Erro 403", título "Você não tem acesso a isto", "A sua conta não tem permissão para esta página ou este registro pertence a outro cliente.", "O que fazer" com "Se acha que deveria ter acesso, peça a um gestor da agência para revisar o seu papel. Nada foi alterado.", botão "Voltar ao início" (→ `/`) e "Detalhe: {mensagem do state}" (o detalhe só aparece quando a mensagem não é uma das padrão do framework: "This action is unauthorized.", "Forbidden", "Not Found"). — fonte: resources/views/errors/403.blade.php:1-9; resources/views/errors/layout.blade.php:1-15
  - **No webapp:** divergência (adaptação 20): o callback é route handler e responde 403 com página própria — "Autorização do Instagram recusada", a mensagem de INSTAGRAM-132, o que fazer e "Ir para Clientes" — sem o `code` nem o `state` (`tests/integration/instagram/oauth.test.ts`: "state inválido: 403 com a orientação, sem o code nem o state no corpo"; e2e `tests/e2e/instagram.spec.ts`: "callback com state inválido mostra a página 403 com a orientação").

### Outros lugares que mostram contas e resultado do motor

- [ ] INSTAGRAM-367 — Outros lugares que leem `social_accounts` (regras nas outras listas, sem chamar a Graph API — CLIENTES-176): bloco "Contas conectadas" da página do cliente (CLIENTES-140, CLIENTES-141), "Tokens expirando" do painel (CLIENTES-086, CLIENTES-153), alerta de tokens vencendo em 3 dias da saúde do sistema (CLIENTES-053), escolha da conta no composer (POSTS) e coleta de métricas (METRICAS). — fonte: resources/views/agency/clients/show.blade.php:37-89; app/Http/Controllers/Agency/DashboardController.php:49-54; app/Console/Commands/SystemHealthcheck.php:106-118; app/Livewire/Posts/PostComposer.php:173, 231; app/Console/Commands/SyncAccountMetrics.php:33
  - **No webapp:** o "Tokens expirando" do painel inicial (D3) e o bloco "Contas conectadas" da página do cliente (C1, `tests/integration/instagram/pages.test.ts`: "gestor vê "Conectar Instagram", "Reconectar" com ?conta= e "Desconectar"; criador não vê nenhum") leem `social_accounts` do banco, sem chamar a Graph API; o composer lê as contas gravadas (POSTS). Ficam abertos o alerta de tokens vencendo em 3 dias da saúde do sistema (Fase D, CLIENTES-053) e a coleta de métricas (Fase D, METRICAS).
- [ ] INSTAGRAM-368 — Fora da tela de saúde, o resultado do motor aparece no painel, seção "Publicações com falha" (posts `failed`, até 8, último erro cortado em 90 caracteres — CLIENTES-161, TELAS-114), e nos avisos por e-mail/notificação (INSTAGRAM-192 a INSTAGRAM-199); a página do post não mostra último erro, permalink nem log de publicação (POSTS-186). — fonte: app/Http/Controllers/Agency/DashboardController.php:42-47; resources/views/agency/dashboard.blade.php:9, 37-52; resources/views/agency/posts/show.blade.php:1-69
  - **No webapp:** a seção "Publicações com falha" do painel inicial (D3) e os avisos de falha (`notifyPostPublishFailed`, D3) estão prontos, e o histórico da Saúde das integrações (C1) mostra o que o `PublishLogger` gravar (`tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído"). Ficam abertos o motor que grava o resultado e o último erro, o permalink e o log de publicação na página do post (Fase C, passo C2).

## Jobs, agendamentos e e-mails

### Agendamentos (UTC)

- [ ] INSTAGRAM-186 — `despachar-publicacoes`: `posts:dispatch-due` a cada minuto, sem sobreposição (trava expira em 2 min). — fonte: routes/console.php:122-127
  - **No webapp:** o agendamento `despachar-publicacoes` → Fase C, passo C2.
- [ ] INSTAGRAM-187 — `checar-containers`: `instagram:check-containers` a cada minuto, sem sobreposição (2 min). — fonte: routes/console.php:129-134
  - **No webapp:** o agendamento `checar-containers` → Fase C, passo C2.
- [x] INSTAGRAM-188 — `renovar-tokens`: `tokens:refresh` diário às **03:00 UTC** (madrugada em todo o Brasil), sem sobreposição (30 min). Outros agendamentos que tocam este subsistema: poda do `publish_logs` às 02:50 (CLIENTES-170) e expurgo da ponte de mídia de hora em hora + órfãos às 05:00 (MIDIA). — fonte: routes/console.php:56-62, 86-89, 109-120
  - **No webapp:** agendador `renovar-tokens` (`0 3 * * *`, UTC) no worker, com o processador registrado (`tests/integration/instagram/token-refresh.test.ts`: "renovar-tokens às 03:00 UTC no worker, com o processador registrado"); "sem sobreposição": o agendador do BullMQ cria um job por disparo e a gravação condicional não deixa duas passadas avisarem duas vezes (`tests/integration/instagram/token-refresh.test.ts`: "duas renovações simultâneas com erro permanente avisam uma vez (UPDATE condicional)"). A poda do log às 02:50 → Fase C, passo C2 (CLIENTES-170).
- [ ] INSTAGRAM-189 — (corrigido) Rede de segurança do polling: `instagram:check-containers --limite=20` seleciona posts em `publishing` com container e sem mídia publicada cuja `container_next_check_at` é nula ou venceu há **1 minuto ou mais** (`container_next_check_at ≤ agora − 1 min`, limite incluído; o comentário do comando diz "mais de um minuto") — folga para não duplicar o job que só espera a vez —, ordenados por `container_next_check_at`, no máximo 20; para cada um avança `container_next_check_at` para agora + 60 s e enfileira `CheckContainerStatusJob(post, current_version)`. Não olha o lock. — fonte: app/Console/Commands/CheckInstagramContainers.php:12-48; app/Models/Post.php:249-256
  - **No webapp:** a rede de segurança do polling → Fase C, passo C2.

### Encadeamento dos jobs

- [ ] INSTAGRAM-190 — Cadeia: despachante → `CreateContainerJob` → (60 s) `CheckContainerStatusJob` → (60 s a cada IN_PROGRESS, até 5 min) → `PublishContainerJob` sem atraso. Carrossel grande: `CreateContainerJob` → `CreateContainerJob` (sem atraso) até criar o pai. Retry: o despachante volta a enfileirar `CreateContainerJob` quando `next_attempt_at` vence. — fonte: app/Jobs/Publishing/CreateContainerJob.php:134-160; app/Jobs/Publishing/CheckContainerStatusJob.php:84-124; app/Models/Post.php:216-225
  - **No webapp:** o encadeamento dos jobs do motor → Fase C, passo C2.

### Avisos (e-mail + notificação no sistema, enviados pela fila)

- [x] INSTAGRAM-191 — Destinatários do motor: gestores = usuários da agência ativos vinculados ao cliente com papel `gestor`; sem gestor (ou cliente arquivado) → owner/admin ativos da agência (um post que falhou nunca fica sem dono); "gestores + autor" acrescenta o autor (`created_by`) se ativo e ainda não incluído. — fonte: app/Services/Publishing/PublishingRecipients.php:16-70
  - **No webapp:** `publishingManagers` e `publishingManagersAndAuthor` (`src/server/modules/notifications/recipients.ts`, D3): gestores ativos vinculados como `gestor` (tipo agência); sem nenhum, com o cliente arquivado ou sem cliente, owners e admins ativos; o autor entra se ativo e não repete (`tests/integration/notifications/notify.test.ts`: "gestores + autor…", "sem gestor (ou com o cliente arquivado)…" e os excluídos). Quem chama — o motor de publicação — é da Fase C.
- [x] INSTAGRAM-192 — `PostPublished` (e-mail + notificação; gestores + autor): assunto "Post publicado — {cliente}"; título "Post publicado em {@conta}"; texto "O post de **{cliente}** agendado para {dd/mm/aaaa HH:MM ou 'sem data'} já está no ar."; botão "Ver no Instagram" (permalink) ou, sem permalink, "O link público ainda não foi disponibilizado pelo Instagram; ele aparece no painel assim que existir."; botão "Abrir no painel" (→ página do post); assinatura com o nome da agência. — fonte: app/Notifications/PostPublished.php:21-39; resources/views/mail/post-published.blade.php:1-21
  - **No webapp:** template `post-published` e `notifyPostPublished` com estes destinatários (D3, `tests/integration/notifications/notify.test.ts`); o disparo no fim da publicação → Fase C (INSTAGRAM-099).
- [x] INSTAGRAM-193 — `PostPublished` na notificação do sistema: `{tipo: "post_publicado", post_id, post_ulid, cliente, conta, permalink, publicado_em (ISO-8601)}`. — fonte: app/Notifications/PostPublished.php:42-53
  - **No webapp:** mesma linha (D3); gravada quando o motor chamar `notifyPostPublished` (Fase C).
- [x] INSTAGRAM-194 — `PostPublishFailed` (só falha definitiva; gestores + autor; botão em estilo de erro): assunto "Post não publicado — {cliente}"; título "Um post de {cliente} não foi publicado"; texto "O post agendado para **{dd/mm/aaaa HH:MM ou 'sem data'}** na conta **{@conta}** falhou na etapa *{rótulo da etapa}* e o sistema **não vai tentar de novo sozinho**."; painel com o motivo; botão "Abrir o post"; "Depois de corrigir a causa, reagende o post no painel para que ele volte para a fila." — fonte: app/Notifications/PostPublishFailed.php:29-49; resources/views/mail/post-publish-failed.blade.php:1-19
  - **No webapp:** template `post-publish-failed` e `notifyPostPublishFailed` (D3, `tests/integration/notifications/notify.test.ts`); botão na cor da agência, sem estilo de erro (APROVACAO-320); o disparo na falha definitiva → Fase C (INSTAGRAM-106).
- [x] INSTAGRAM-195 — `PostPublishFailed` na notificação do sistema: `{tipo: "post_falhou", post_id, post_ulid, cliente, conta, etapa (valor), motivo, tentativas}`. — fonte: app/Notifications/PostPublishFailed.php:52-64
  - **No webapp:** mesma linha (D3); gravada quando o motor chamar `notifyPostPublishFailed` (Fase C).
- [x] INSTAGRAM-196 — `PostRescheduledByQuota` (só gestores): assunto "Post adiado por limite do Instagram — {cliente}"; título "Post adiado: {@conta} atingiu o limite do Instagram"; "O Instagram permite no máximo **{limite} publicações por conta a cada 24 horas**, e a conta **{@conta}** ({cliente}) já usou todas."; "O post que sairia em **{anterior}** foi reagendado automaticamente para **{novo ou 'indisponível'}**, o primeiro horário em que há garantia de vaga."; botão "Ver o post"; "Se esse horário não servir, abra o post e escolha outro — desde que respeite o limite da conta." Datas em dd/mm/aaaa HH:MM no fuso do cliente. — fonte: app/Notifications/PostRescheduledByQuota.php:30-50; resources/views/mail/post-rescheduled-by-quota.blade.php:1-17
  - **No webapp:** template `post-rescheduled-by-quota` e `notifyPostRescheduledByQuota`, só gestores (D3, `tests/integration/notifications/notify.test.ts`); o disparo no reagendamento por cota → Fase C (INSTAGRAM-110).
- [x] INSTAGRAM-197 — `PostRescheduledByQuota` na notificação do sistema: `{tipo: "post_adiado_por_cota", post_id, post_ulid, cliente, conta, agendado_antes, agendado_agora (ISO-8601), limite}`. — fonte: app/Notifications/PostRescheduledByQuota.php:53-65
  - **No webapp:** mesma linha (D3); gravada quando o motor chamar `notifyPostRescheduledByQuota` (Fase C).
- [x] INSTAGRAM-198 — `SocialAccountExpired` (gestores do cliente ou owner/admin): assunto "Reconecte o Instagram de {cliente}"; título "O Instagram de {cliente} precisa ser reconectado"; "A conta **{@conta}** perdeu o acesso e os próximos posts agendados para ela **não serão publicados** até que alguém reconecte."; painel com o motivo (`actionableMessage`); botão "Reconectar agora" (→ página do cliente); "Abra a página do cliente, clique em **Reconectar** ao lado da conta e autorize com um perfil que administre essa conta no Instagram. Leva menos de um minuto." — fonte: app/Notifications/SocialAccountExpired.php:27-44; resources/views/mail/social-account-expired.blade.php:1-19
  - **No webapp:** template `social-account-expired` e `notifySocialAccountExpired` (D3, `tests/integration/notifications/notify.test.ts`), disparados pela renovação diária (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente").
- [x] INSTAGRAM-199 — `SocialAccountExpired` na notificação do sistema: `{tipo: "conta_social_expirada", social_account_id, conta, plataforma, cliente, client_ulid, motivo}`. — fonte: app/Notifications/SocialAccountExpired.php:47-58
  - **No webapp:** mesma linha (D3), gravada pela renovação (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente").

## Integrações externas (endpoints, campos, erros)

### Cliente HTTP (`InstagramClient`)

- [x] INSTAGRAM-200 — Toda chamada: `Accept: application/json`, timeout de 8 s (configurável), timeout de conexão = min(3, timeout), `User-Agent: Recjota/1.0 (+{APP_URL})`; Graph API em `https://graph.instagram.com/{versão}/{caminho}`. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:277-296, 444-449
  - **No webapp:** `Accept`, `User-Agent` e a Graph API com a versão (`tests/integration/instagram/client.test.ts`: "leva Accept JSON e User-Agent Recjota/1.0 (+APP_URL), na Graph API com a versão"); prazo de 8 s por chamada (`tests/integration/instagram/client.test.ts`: "chamada que passa do prazo vira falha de rede transitória"). Divergência: o prazo cobre a conexão junto (o `fetch` do Node não separa o de conexão sem um `dispatcher` do undici, que não é dependência de execução) e o cliente não segue redirecionamento (`tests/integration/instagram/client.test.ts`: "não segue redirecionamento (o token iria para outro host): vira falha de rede transitória").
- [x] INSTAGRAM-201 — Orçamento de tempo (`withTimeBudget(s)`): devolve uma **cópia** (o original continua sem orçamento); cada chamada recebe no máximo o tempo restante (arredondado para cima); restando menos de 0,5 s, a chamada nem sai e vira falha de **rede** (transitória, mensagem acionável de rede). — fonte: app/Services/Integrations/Instagram/InstagramClient.php:47-60, 230-237, 277-290
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento".
- [x] INSTAGRAM-202 — URL de autorização: `https://www.instagram.com/oauth/authorize?client_id={IG_APP_ID}&redirect_uri={IG_REDIRECT_URI}&scope=instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments&response_type=code&state={state}`, nessa ordem de parâmetros e com os valores codificados por `http_build_query` (as vírgulas do `scope` saem como `%2C` e a `redirect_uri` vai codificada; decodificados, os escopos seguem a ordem da configuração). — fonte: app/Services/Integrations/Instagram/InstagramClient.php:64-79; tests/Feature/Integrations/InstagramOAuthTest.php:59-83
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "URL de autorização do Instagram com os escopos de negócio, na ordem do http_build_query".
- [x] INSTAGRAM-203 — Troca do code: `POST https://api.instagram.com/oauth/access_token` (form) com `client_id`, `client_secret`, `grant_type=authorization_code`, `redirect_uri`, `code`; aceita `{"data":[{...}]}` ou o objeto direto; exige `access_token`; validade = agora + 1 h (a API não informa); `user_id` e `permissions` (texto separado por vírgula ou lista) opcionais. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:81-116, 394-407
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "troca do code: POST form com os parâmetros exatos; aceita {"data":[...]}; user_id grande como texto"; `tests/unit/instagram/profile.test.ts`: "permissions em texto separado por vírgula ou em lista, sem vazios".
- [x] INSTAGRAM-204 — Token longo: `GET /{versão}/access_token?grant_type=ig_exchange_token&client_secret=…&access_token={curto}`; renovação: `GET /{versão}/refresh_access_token?grant_type=ig_refresh_token&access_token={longo}`; ambos exigem `access_token` e usam `expires_in` (> 0) como validade, senão 60 dias. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:118-158, 357-377
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "token longo (ig_exchange_token) usa expires_in; renovação sem expires_in vale 60 dias", "resposta sem access_token é malformada".
- [x] INSTAGRAM-205 — Perfil: `GET /{versão}/me?fields=id,user_id,username,name,account_type,profile_picture_url&access_token=…`; sem `id` → resposta malformada. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:160-179
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "/me com os campos do perfil: user_id é o external_id; sem id é malformado".
- [x] INSTAGRAM-206 — Chamadas genéricas: GET com `access_token` na query; POST **form-encoded** com `access_token` no corpo. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:181-218
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "POST genérico é form-urlencoded com access_token no corpo e booleanos como "1""; o GET leva o `access_token` na query (`tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade").
- [x] INSTAGRAM-207 — Cabeçalhos de uso `X-App-Usage` e `X-Business-Use-Case-Usage`: registrados em log info sempre que presentes (JSON decodificado, ou `{raw}`); qualquer `call_count`, `total_time` ou `total_cputime` **acima de 80** (em qualquer profundidade) gera um aviso por cabeçalho com os caminhos e valores estourados. — fonte: app/Services/Integrations/Instagram/InstagramClient.php:33, 298-355
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "registra os dois cabeçalhos quando presentes e não avisa abaixo de 80%", "avisa uma vez por cabeçalho, só com os buckets acima de 80 (80 não avisa)", "cabeçalho que não é JSON vai ao log como {raw} e nunca avisa".
- [x] INSTAGRAM-208 — Erro HTTP (status ≥ 400): lê `error.message`, `error.code`, `error.error_subcode`, `error.type`, `error.fbtrace_id`, `error.error_user_msg` e o status HTTP; corpo 2xx que não é JSON → resposta malformada; falha de conexão → erro de rede. Toda mensagem tem segredos (token, `app_secret`, code) mascarados, e o erro de rede **não** carrega a exceção original (a URL dela tem token e `client_secret`). — fonte: app/Services/Integrations/Instagram/InstagramClient.php:222-274; app/Services/Integrations/Instagram/InstagramApiException.php:35-104
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "o token nunca aparece inteiro na exceção nem no log (erro 190 que ecoa o token)", "falha de rede com a URL (token e client_secret) na causa é mascarada e não leva a causa", "resposta 200 que não é JSON vira erro de domínio (transitório)"; o erro de rede não leva a causa original.
- [x] INSTAGRAM-209 — Classificação (`isPermanent`): rede → transitório; HTTP ≥ 500 → transitório (vence o código); códigos **190, 10, 100, 24, 36** → permanente; **1, 2, 4, 17, 32, 613** → transitório; sem código conhecido → transitório. Rate limit = 4, 17, 32, 613; token inválido = 190; permissão negada = 10. — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:12-154
  - **No webapp:** `tests/unit/instagram/errors.test.ts`: "código %i é permanente", "código %i é transitório", "HTTP 5xx vence o código (190 com 503 é transitório)", "rede, resposta malformada e código desconhecido são transitórios"; `tests/integration/instagram/client.test.ts`: "código 10 (permissão negada, HTTP 403) é permanente e o 4 é transitório (rate limit)", "5xx com HTML é transitório e guarda o status".
- [x] INSTAGRAM-361 — Aviso de uso da API: só contam as chaves `call_count`, `total_time` e `total_cputime` com valor numérico **estritamente maior** que 80 (80 não avisa); outras chaves (ex.: `type`, `estimated_time_to_regain_access`, presentes no `X-Business-Use-Case-Usage` do teste) são ignoradas; cabeçalho que não é JSON vai ao log como `{raw: …}` e nunca gera aviso; o caminho do bucket estourado é a sequência de chaves separadas por ponto (ex.: `17841405793187218.0.call_count`). — fonte: app/Services/Integrations/Instagram/InstagramClient.php:302-355; tests/Feature/Integrations/InstagramClientTest.php:36-41, 56-61
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "avisa uma vez por cabeçalho, só com os buckets acima de 80 (80 não avisa)", "cabeçalho que não é JSON vai ao log como {raw} e nunca avisa"; `tests/unit/instagram/profile.test.ts`: "buckets de uso: só call_count/total_time/total_cputime acima de 80, com o caminho em pontos".
- [x] INSTAGRAM-362 — Do corpo de erro da Graph API só são lidos `message`, `code`, `error_subcode`, `type`, `fbtrace_id` e `error_user_msg`; `is_transient` e `error_user_title` (presentes na fixture `error_100_media.json`) são ignorados: a classificação permanente/transitória vem só da tabela de códigos e do status HTTP (INSTAGRAM-209), nunca do `is_transient` da Meta. — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:58-79, 110-133; tests/Fixtures/instagram/error_100_media.json
  - **No webapp:** `tests/unit/instagram/errors.test.ts`: "o is_transient da Meta é ignorado: 100 com is_transient=false é permanente pela tabela".
- [x] INSTAGRAM-359 — A Meta devolve alguns IDs como **número** JSON acima de 2^53: a fixture `oauth_access_token.json` traz `"user_id": 9010384112255891`, maior que `Number.MAX_SAFE_INTEGER`; o PHP lê como inteiro de 64 bits e converte com `(string)`, mas `JSON.parse` devolve 9010384112255892 (conferido com Node). Todo ID da Meta (`user_id`, `id` de `/me`, `external_id`, ids de container, mídia e comentário, `entry.id` do webhook) é tratado como **texto** no webapp. O `user_id` numérico da troca do code nunca deve virar identidade (hoje não é usado; a identidade vem do `user_id` em texto do `/me`, INSTAGRAM-045), e o parser deve preservar inteiros grandes onde um id possa chegar como número. — fonte: tests/Fixtures/instagram/oauth_access_token.json:5; app/Services/Integrations/Instagram/InstagramClient.php:113; app/Services/Integrations/Instagram/InstagramPublisher.php:181-187; app/Support/DataObjects/InstagramProfile.php:33-34
  - **No webapp:** todo id da Meta é texto: o JSON é lido com o `source` do inteiro acima de 2^53 (cliente HTTP e webhook), e a identidade vem do `user_id` do `/me` (`tests/integration/instagram/client.test.ts`: "troca do code: POST form com os parâmetros exatos; aceita {"data":[...]}; user_id grande como texto"; `tests/unit/instagram/profile.test.ts`: "inteiros acima de 2^53 viram texto exato; os seguros continuam número"). Os ids de container, mídia e comentário entram no motor (Fase C, passo C2).

### Endpoints de publicação (`InstagramPublisher`)

- [ ] INSTAGRAM-210 — Criar container: `POST /{versão}/{external_id}/media` com os parâmetros de INSTAGRAM-075 a INSTAGRAM-080 → `id`. — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:25-45
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-211 — Status: `GET /{versão}/{container}?fields=status_code,status` → `status_code` em maiúsculas (desconhecido → resposta malformada, transitória) e `status` (texto livre, motivo do ERROR). — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:47-72
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-212 — Publicar: `POST /{versão}/{external_id}/media_publish` com `creation_id` = container → `id` da mídia. — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:74-94
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-213 — Permalink: `GET /{versão}/{mídia}?fields=permalink` → texto ou nulo (ausente/vazio nunca vira link inventado). — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:96-110
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-214 — Comentário: `POST /{versão}/{mídia}/comments` com `message` → `id` (código 10 quando falta `instagram_business_manage_comments`). — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:112-128
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-215 — Cota: `GET /{versão}/{external_id}/content_publishing_limit?fields=quota_usage,config` → `{"data":[{"quota_usage":N,"config":{"quota_total":50,"quota_duration":86400}}]}`. — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:130-155
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-216 — O publisher não guarda estado: token e `external_id` vêm da conta em cada chamada; token vazio falha antes do HTTP com código 190; resposta sem `id` → malformada. — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:14-23, 157-188
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-217 — Parte de cliente dos insights (usada pelas métricas; regras completas em METRICAS-012 a METRICAS-022 e METRICAS-173 a METRICAS-178): mesmo `InstagramClient` e mesmo token da conta (sem token → código 190 antes do HTTP, INSTAGRAM-146); `GET /{versão}/{external_id}?fields=followers_count,follows_count,media_count`; `GET /{versão}/{external_id}/insights` com `metric`, `period=day`, `since`/`until` (00:00:00 e 23:59:59 UTC do dia, em segundos Unix) e, na consulta de totais, `metric_type=total_value`; `GET /{versão}/{mídia}?fields=like_count,comments_count,media_type,media_product_type` seguido de `GET /{versão}/{mídia}/insights?metric=…`; cada consulta tenta conjuntos de métricas do maior para o menor e só o código **100** passa ao próximo (outros erros sobem); nenhum aceito → log "Instagram: nenhuma métrica aceita para a consulta" e dados vazios ("indisponível"). — fonte: app/Services/Integrations/Instagram/InstagramInsights.php:30-145, 183-195
  - **No webapp:** os insights das métricas → Fase D; o cliente HTTP e a classificação de erros que eles usam estão prontos (INSTAGRAM-200 a INSTAGRAM-209).

## Casos de borda

- [ ] INSTAGRAM-218 — Erro 190 que chega com HTTP 5xx é **transitório** para o post (5xx vence o código), mas marca a conta como expirada mesmo assim (a marcação só olha o código). — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:116-118; app/Services/Publishing/PublishFailureHandler.php:163-178
  - **No webapp:** a classificação está pronta (`tests/unit/instagram/errors.test.ts`: "HTTP 5xx vence o código (190 com 503 é transitório)"); a marcação da conta pelo motor → Fase C, passo C2. Na renovação, 190 com 5xx é transitório e adia, como no Laravel.
- [ ] INSTAGRAM-219 — Respostas malformadas (corpo não JSON, `status_code` desconhecido, sem `id`) não têm código e são **transitórias**: entram no backoff. — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:97-133
  - **No webapp:** a classificação está pronta (`tests/unit/instagram/errors.test.ts`: "rede, resposta malformada e código desconhecido são transitórios"); o backoff que a usa → Fase C, passo C2.
- [ ] INSTAGRAM-220 — Consulta de cota que falha **gasta tentativa** (vai para o tratador), ao contrário da instabilidade na consulta de status dentro do prazo, que só reconsulta. — fonte: app/Jobs/Publishing/CreateContainerJob.php:100-107; app/Jobs/Publishing/CheckContainerStatusJob.php:62-72
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-221 — Post retomado em `publishing` (job morto) com cota esgotada vira `failed` transitório com `next_attempt_at` = `scheduled_at` = próxima janela, com `publish_attempts` intacto (0 se nada foi tentado). — fonte: app/Jobs/Publishing/CreateContainerJob.php:321-337
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-222 — Post `failed` em retry que encontra a cota esgotada volta para `scheduled` (sem `next_attempt_at`) com o contador antigo, que será zerado quando a rodada nova começar (vindo de `scheduled`). — fonte: app/Jobs/Publishing/CreateContainerJob.php:168-181, 324-337
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-223 — O log de sucesso da cota é gravado antes de entrar em publishing: numa rodada nova de um post com contador antigo, esse log leva `attempt` = contador antigo + 1, e os logs seguintes `attempt` = 1. — fonte: app/Jobs/Publishing/CreateContainerJob.php:115-120; app/Services/Publishing/PublishLogger.php:68-70
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-224 — Entre os lotes de um carrossel grande o post fica em `publishing`, sem container e **sem lock**, portanto também é elegível pelo despachante (`stuckPublishing`); dois jobs podem coexistir e o lock os serializa; os filhos já criados nunca se repetem. A cota é reconsultada a cada lote (servida do cache de 5 min). — fonte: app/Jobs/Publishing/CreateContainerJob.php:134-140; app/Models/Post.php:232-247; tests/Feature/Publishing/PublishingResilienceTest.php:219-220
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-225 — Container mantido após falha transitória no `media_publish` com mais de 24 h é descartado no retry: o job consulta a cota e cria outro container. — fonte: app/Models/Post.php:328-334; app/Jobs/Publishing/CreateContainerJob.php:92-97
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-226 — (lacuna do Laravel) Nenhum código além do tratador de falhas limpa `external_container_id`: editar ou reagendar um post `failed` com container mantido não o descarta, e o container (com mídia/legenda da versão anterior) é reaproveitado se voltar ao motor em menos de 24 h. — fonte: app/Services/Publishing/PublishFailureHandler.php:69-89; app/Jobs/Publishing/CreateContainerJob.php:92-97
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-227 — O limite do despachante é aplicado na consulta, **antes** do filtro de versão: posts pulados ocupam vagas da passada e, como continuam elegíveis, podem atrasar os seguintes quando há muitos. — fonte: app/Console/Commands/DispatchDuePosts.php:35-54
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-228 — Reagendar pelo calendário incrementa `current_version` sem mexer em `approved_version` (POSTS-055): com aprovação obrigatória, o post aprovado reagendado passa a ser pulado pelo despachante até ser aprovado de novo. — fonte: app/Actions/Posts/ReschedulePost.php:29-46; app/Console/Commands/DispatchDuePosts.php:49-54
  - **No webapp:** divergência registrada (POSTS-229; ARQUITETURA §18): reagendar um post aprovado leva a aprovação junto quando só a data mudou (`approved_version` acompanha a versão nova), então ele não fica para ser pulado (`tests/integration/posts/reschedule-and-scopes.test.ts`: "aprovado: a aprovação acompanha a versão nova…"). O despachante → Fase C.
- [ ] INSTAGRAM-229 — Conta social excluída (soft delete) não carrega pela relação do post: o motor trata como "não tem conta do Instagram vinculada". — fonte: app/Models/SocialAccount.php:30; app/Jobs/Publishing/CreateContainerJob.php:76-81
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-230 — `container_created_at` nulo nunca estoura o prazo na checagem (usa agora). — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:59-60
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-231 — Container FINISHED após o prazo de 5 min publica normalmente; IN_PROGRESS após o prazo falha transitório; erro permanente na consulta de status falha mesmo dentro do prazo. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:62-113
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-232 — Erro de rate limit (código 4) no motor é transitório e segue o backoff normal (primeira espera de 1 min), embora a mensagem diga "Aguarde cerca de uma hora". — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:120-127, 166; app/Support/Publishing/PublishBackoff.php:17
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-233 — (lacuna do Laravel) Permalink que falhou fica nulo para sempre: nenhum job busca o permalink depois, embora o e-mail diga que "ele aparece no painel assim que existir". — fonte: app/Jobs/Publishing/PublishContainerJob.php:108-126; resources/views/mail/post-published.blade.php:13
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [x] INSTAGRAM-234 — Reconectar com `?conta=` não amarra a conta: o callback identifica pela conta devolvida no `/me`; autorizar com outro perfil cria (ou recusa) outra conta e a expirada continua expirada. O `social_account_id` guardado na sessão não é usado no callback. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:58-63, 109-110; app/Actions/Integrations/ConnectInstagramAccount.php:70-75
  - **No webapp:** mesmo comportamento: o callback identifica pela conta do `/me` e não usa a conta do `?conta=` (`tests/integration/instagram/oauth.test.ts`: ""Reconectar" não amarra a conta: autorizar com outro perfil cria outra conta e a expirada continua expirada (INSTAGRAM-234); avatar longo do CDN é gravado").
- [x] INSTAGRAM-235 — (lacuna do Laravel) Cliente arquivado: a renovação cai no fallback owner/admin, mas `SocialAccountExpired` monta e-mail e notificação com `account->client->name` sem checar nulo (o teste usa notificação falsa e não renderiza). — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:96-102; app/Notifications/SocialAccountExpired.php:34-37, 54-56
  - **No webapp:** corrigido no D3: o aviso carrega o cliente mesmo arquivado (mantém o nome; o botão vai para `/painel`) e os dados vão prontos no job, então nada quebra na entrega (`tests/integration/notifications/notify.test.ts`).
- [x] INSTAGRAM-236 — Webhook: evento com `entry.id` vazio não procura conta; a busca por `external_id` ignora a plataforma; evento sem `changes` vira campo "desconhecido"; payload JSON sem `entry` é aceito (200) e não registra nada. — fonte: app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:37-50
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "conta desconhecida: registra sem alvo; sem changes vira "desconhecido"; sem entry não registra nada".
- [ ] INSTAGRAM-237 — A rede de segurança de containers não respeita o lock e pode enfileirar uma checagem enquanto outra roda; o efeito é contido porque FINISHED zera `container_next_check_at` e a checagem e a publicação reavaliam o estado. — fonte: app/Console/Commands/CheckInstagramContainers.php:31-48; app/Jobs/Publishing/CheckContainerStatusJob.php:43-51, 84-91; app/Jobs/Publishing/PublishContainerJob.php:49-53
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-344 — (lacuna do Laravel) Falha **transitória** no meio da criação dos filhos de um carrossel (ex.: 5xx no 3º filho, ou erro de rede no 2º lote): o tratador não mantém container fora da etapa `publish`, então zera `publish_meta` (os `children` já criados), `external_container_id` e `container_created_at` e libera a ponte; o retry recria **todos** os filhos e os containers criados antes ficam órfãos no Instagram (vencem em 24 h sem publicar). O "filho nunca é duplicado" de INSTAGRAM-070/118 vale só para reexecução sem falha tratada. — fonte: app/Services/Publishing/PublishFailureHandler.php:69-95; app/Jobs/Publishing/CreateContainerJob.php:256-279
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-345 — No retry que reaproveita o container (INSTAGRAM-061), `container_created_at` **não** é renovado: o prazo de 5 min da checagem continua contando da criação original. Quando a retomada acontece 5 min ou mais depois da criação (sempre a partir da 2ª falha no `media_publish`, cujo backoff já é de 5 min), a checagem imediata já nasce fora do prazo: qualquer erro transitório na consulta de status vai direto ao tratador (gasta tentativa e, por ser etapa `status`, descarta o container e a ponte), e um `IN_PROGRESS` vira, na primeira consulta, a falha transitória "não terminou de processar a mídia em 5 minutos". Só `FINISHED` publica. — fonte: app/Jobs/Publishing/CreateContainerJob.php:89-97, 151-160; app/Jobs/Publishing/CheckContainerStatusJob.php:59-77, 109-113; app/Services/Publishing/PublishFailureHandler.php:69-71; app/Support/Publishing/PublishBackoff.php:17
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-346 — O caso realista de `PUBLISHED` (INSTAGRAM-090) é o próprio motor: se o processo morre depois de o `media_publish` dar certo e antes de gravar `external_post_id`, o post fica em `publishing` com container e `container_next_check_at` nulo; a rede de segurança reenfileira a checagem, que recebe `PUBLISHED` e marca o post `failed` **permanente** com "...já foi publicada por outro caminho...", descarta o container e avisa gestores + autor — embora o post esteja no ar. O id da mídia nunca é recuperado (sem permalink, sem métricas). — fonte: app/Jobs/Publishing/PublishContainerJob.php:58-73; app/Jobs/Publishing/CheckContainerStatusJob.php:84-107; app/Console/Commands/CheckInstagramContainers.php:31-48
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-347 — (lacuna do Laravel) Se o processo morre **depois** de gravar `external_post_id` e antes de transitar para `published`, o post fica em `publishing` para sempre: a checagem sai cedo (`external_post_id` preenchido), `instagram:check-containers` (`awaitingContainer`) e o despachante (`stuckPublishing`) exigem `external_post_id` nulo, e nada reenfileira o `PublishContainerJob`; a "retomada" de INSTAGRAM-095 só acontece se o mesmo job for reexecutado. No webapp, o BullMQ instalado (6.7.10) devolve uma vez à fila o job que travou com o worker morto (`maxStalledCount` padrão 1), o que reexecuta esse job mesmo com `attempts: 1` — os processadores precisam continuar idempotentes, e o estado preso deve ter saída explícita. — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:45-51; app/Models/Post.php:232-256; app/Jobs/Publishing/PublishContainerJob.php:71-85; webapp/node_modules/bullmq/dist/esm/interfaces/worker-options.d.ts:55-62
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-348 — (lacuna do Laravel) `CheckContainerStatusJob` e `PublishContainerJob` não revalidam a conta. Se ela some (soft delete) depois do container, `token(null)` lança `TypeError` fora do `try`: o job falha na fila sem passar pelo tratador e sem linha em `publish_logs`, o post fica em `publishing` com container, e a rede de segurança o reenfileira a cada ~2 min indefinidamente. Conta que passou a precisar de reconexão continua sendo usada nessas etapas (a API decide). Hoje só alcançável com dado alterado fora das telas (não há tela que exclua conta social). — fonte: app/Jobs/Publishing/CheckContainerStatusJob.php:53-57; app/Jobs/Publishing/PublishContainerJob.php:55-61; app/Jobs/Publishing/Concerns/LoadsPublishingPost.php:43-46; app/Console/Commands/CheckInstagramContainers.php:31-48
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-349 — (lacuna do Laravel) Filho de carrossel cujo `media_asset` sumiu (excluído): `carouselItem()` passa `null` à ponte → `TypeError` → falha **transitória** genérica "Erro inesperado ao publicar. O sistema vai tentar de novo; se persistir, fale com o suporte." com backoff até a 6ª tentativa; no container único o mesmo caso é falha permanente "O post não tem mídia anexada. Adicione a mídia e reagende." (INSTAGRAM-148). Só alcançável com dado inconsistente (excluir mídia usada em post é bloqueado). — fonte: app/Services/Publishing/MediaContainerBuilder.php:52-60, 102-111; app/Services/Publishing/PublishFailureHandler.php:118-127, 150; app/Actions/Media/DeleteMediaAsset.php:15-22
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-350 — (lacuna do Laravel) Em `PublishContainerJob`, depois de salvar o post como `published`, `releaseAll` roda **sem** proteção (no tratador de falhas ele é protegido, INSTAGRAM-104): uma exceção ali deixa o post publicado com o lock preso, sem `consume` da cota local, sem o log "Publicação concluída" e sem `PostPublished`. `published_at` é o instante da execução que transita (numa retomada com `external_post_id` já gravado, não o do `media_publish`). — fonte: app/Jobs/Publishing/PublishContainerJob.php:71-104
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-352 — Conta `connected` sem token (`access_token` nulo ou vazio): a consulta de cota (ou, com a cota em cache, o `POST /media`) falha **antes** do HTTP com `InstagramApiException` código 190 → falha permanente com "O acesso da conta {@handle} foi revogado ou expirou. Reconecte a conta em Integrações e reagende o post." e a conta passa a `expired` com a mensagem acionável do 190 (INSTAGRAM-105). — fonte: app/Services/Integrations/Instagram/InstagramPublisher.php:36-44, 164-176; app/Jobs/Publishing/CreateContainerJob.php:99-107; app/Services/Publishing/PublishFailureHandler.php:134-137, 163-178
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-353 — O motor não confere plataforma nem tipo de conta: `SocialPlatform::isPublishable()` não é usado por nenhum código, então um post ligado a conta `connected` do mesmo cliente com `platform` ≠ `instagram` vai para a Graph API do Instagram com o token dela; Story em conta Creator também não é barrado no motor (só no composer e no validador de mídia, POSTS/MIDIA) e o resultado depende do erro da API. — fonte: app/Support/Enums/SocialPlatform.php:25-28; app/Jobs/Publishing/CreateContainerJob.php:76-87; app/Livewire/Posts/PostComposer.php:234; app/Services/Media/PlatformMediaValidator.php:73
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-354 — Espelho da cota com durações diferentes: `consume` procura a janela corrente com 86400 s fixos, enquanto `check` e `nextFreeWindowStart` usam o `quota_duration` da API, e a tela de saúde usa 24 h fixas (INSTAGRAM-179). `PublishingQuotaGuard::forget()` existe e nenhum código o chama. — fonte: app/Services/Publishing/PublishingQuotaGuard.php:38-75, 96-98; resources/views/livewire/integrations/integration-health.blade.php:20
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [x] INSTAGRAM-357 — Webhook: a busca da conta por `external_id` ignora contas excluídas (soft delete), e o evento é registrado sem alvo; GET de verificação válido sem `hub.challenge` responde 200 com corpo vazio. — fonte: app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:40-44, 69-71; app/Http/Controllers/Webhooks/InstagramWebhookController.php:39-40
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "conta desconectada (soft delete) não é alvo", "responde o challenge em texto puro com o token certo (parâmetros com ponto)".
- [ ] INSTAGRAM-364 — (lacuna do Laravel) Cliente arquivado (soft delete; nenhuma tela arquiva, só alcançável com dado alterado fora das telas): o despachante e os jobs não olham o cliente, então os posts dele continuam sendo publicados; `PublishingRecipients` cai no fallback owner/admin, mas `PostPublished`, `PostPublishFailed` e `PostRescheduledByQuota` montam o assunto e o `toArray()` com `post->client->name` sem checar nulo e falham na fila (aviso perdido). Mesma lacuna de INSTAGRAM-235. — fonte: app/Console/Commands/DispatchDuePosts.php:35-42; app/Jobs/Publishing/Concerns/LoadsPublishingPost.php:29-33; app/Services/Publishing/PublishingRecipients.php:25-57; app/Notifications/PostPublished.php:31, 48; app/Notifications/PostPublishFailed.php:40, 58; app/Notifications/PostRescheduledByQuota.php:40, 59
  - **No webapp:** o motor de publicação → Fase C, passo C2.

## Comportamentos cobertos por testes

### tests/Feature/Integrations/InstagramClientTest.php

- [x] INSTAGRAM-238 — `test_registra_cabecalhos_de_uso_quando_presentes`: com `X-App-Usage` e `X-Business-Use-Case-Usage` abaixo de 80, o log contém os dois cabeçalhos e `"call_count":28` e nenhum aviso "acima de 80%". — fonte: tests/Feature/Integrations/InstagramClientTest.php:32
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "registra os dois cabeçalhos quando presentes e não avisa abaixo de 80%".
- [x] INSTAGRAM-239 — `test_avisa_quando_qualquer_bucket_passa_de_80_por_cento`: `total_time` 91 no app e `call_count` 85 no business geram exatamente 2 avisos, cada um só com o bucket estourado (o `total_cputime` 12 não aparece). — fonte: tests/Feature/Integrations/InstagramClientTest.php:52
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "avisa uma vez por cabeçalho, só com os buckets acima de 80 (80 não avisa)".
- [x] INSTAGRAM-240 — `test_token_nunca_aparece_inteiro_no_log_nem_na_excecao`: erro 190 que ecoa o token no corpo → exceção permanente com "IGAA…2345" em vez do token; logs sem o token e sem o `app_secret`, com "erro da API". — fonte: tests/Feature/Integrations/InstagramClientTest.php:73
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "o token nunca aparece inteiro na exceção nem no log (erro 190 que ecoa o token)".
- [x] INSTAGRAM-241 — `test_falha_de_rede_com_url_contendo_token_e_mascarada`: falha de conexão cuja mensagem tem a URL com token → exceção transitória sem o token, sem exceção anterior encadeada e citando "ConnectionException"; logs sem o token. — fonte: tests/Feature/Integrations/InstagramClientTest.php:104
  - **No webapp:** o nome estável `FalhaDeConexao` no lugar de "ConnectionException" (adaptação 14) (`tests/integration/instagram/client.test.ts`: "falha de rede com a URL (token e client_secret) na causa é mascarada e não leva a causa").
- [x] INSTAGRAM-242 — `test_orcamento_de_tempo_reparte_o_timeout_e_falha_como_rede_quando_acaba`: orçamento de 2 s permite a chamada; orçamento 0 falha como rede, transitória, com "Não foi possível falar com o Instagram"; o cliente original continua sem orçamento. — fonte: tests/Feature/Integrations/InstagramClientTest.php:126
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento".
- [x] INSTAGRAM-243 — `test_url_de_autorizacao_e_a_do_instagram_com_os_escopos_de_negocio`: URL começa com `https://www.instagram.com/oauth/authorize?` e tem `client_id`, `response_type=code`, `state` e `instagram_business_content_publish`. — fonte: tests/Feature/Integrations/InstagramClientTest.php:151
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "URL de autorização do Instagram com os escopos de negócio, na ordem do http_build_query".
- [x] INSTAGRAM-244 — `test_resposta_que_nao_e_json_vira_excecao_de_dominio`: HTML com status 200 → `InstagramApiException`. — fonte: tests/Feature/Integrations/InstagramClientTest.php:162
  - **No webapp:** `tests/integration/instagram/client.test.ts`: "resposta 200 que não é JSON vira erro de domínio (transitório)".

### tests/Feature/Integrations/InstagramOAuthTest.php

- [x] INSTAGRAM-245 — `test_conectar_redireciona_para_o_instagram_com_state_amarrado_ao_cliente`: gestor é redirecionado à URL de autorização com `client_id`, `redirect_uri`, `response_type=code` e os três escopos na ordem; a sessão guarda o mesmo `state` (≥ 32 caracteres) e o `client_id`. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:59
  - **No webapp:** o `state` de 40 caracteres fica no Redis amarrado ao cliente, ao usuário e à sessão (`tests/integration/instagram/oauth.test.ts`: "redireciona para o Instagram com os escopos na ordem e guarda o state amarrado a usuário, sessão e cliente").
- [x] INSTAGRAM-246 — `test_sem_credenciais_configuradas_explica_o_que_preencher_em_vez_de_quebrar`: sem `app_id` → volta à página do cliente com erro `instagram` citando "IG_APP_ID". — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:85
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "sem as credenciais no .env volta ao cliente com o erro citando IG_APP_ID"; `tests/integration/instagram/pages.test.ts`: "sem as credenciais: volta ao cliente com o erro que diz o que preencher".
- [x] INSTAGRAM-247 — `test_criador_sem_permissao_de_integracoes_recebe_403`. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:97
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "criador recebe 403; gestor sem vínculo com o cliente recebe 403; cliente arquivado e inexistente, 404".
- [x] INSTAGRAM-248 — `test_gestor_sem_vinculo_com_o_cliente_recebe_403`. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:106
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "criador recebe 403; gestor sem vínculo com o cliente recebe 403; cliente arquivado e inexistente, 404".
- [x] INSTAGRAM-249 — `test_callback_feliz_cria_a_conta_com_token_criptografado_e_consentimento`: três chamadas na ordem com os parâmetros exatos (form na troca do code; `ig_exchange_token`; `/me` com `account_type`); conta criada no cliente com `external_id` = `user_id`, username, nome, avatar, Business, conectada, três escopos; token longo legível só decifrado (nem curto nem longo em claro no banco); validade ≈ 60 dias; `token_refreshed_at`, `consent_given_at`, `consent_given_by` gravados; um registro `consent` sem token; `toArray()` sem `access_token`; mensagem de status com "@recjota.demo"; pedido removido da sessão. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:115
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "feliz: três chamadas na ordem, conta com token longo cifrado, consentimento auditado sem token e aviso com a validade"; o consentimento leva o token em `token_mascarado` (INSTAGRAM-043).
- [x] INSTAGRAM-250 — `test_state_invalido_devolve_403_sem_chamar_a_api`: nenhuma chamada e nenhuma conta. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:186
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "state inválido, ausente ou de pedido inexistente: 403 sem chamar a API".
- [x] INSTAGRAM-251 — `test_callback_sem_pedido_na_sessao_devolve_403_sem_chamar_a_api`. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:199
  - **No webapp:** sem pedido no Redis (`tests/integration/instagram/oauth.test.ts`: "state inválido, ausente ou de pedido inexistente: 403 sem chamar a API").
- [x] INSTAGRAM-252 — `test_state_expirado_devolve_403`: `expires_at` no passado → 403 sem chamada. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:210
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "state expirado (mais de 15 min) dá 403 sem chamar a API".
- [x] INSTAGRAM-253 — `test_state_so_vale_uma_vez`: o mesmo state usado de novo → 403; total de 3 chamadas. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:225
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "o state só vale uma vez (o pedido sai mesmo na tentativa que falha)".
- [x] INSTAGRAM-254 — `test_usuario_que_cancelou_no_instagram_recebe_mensagem_e_nada_e_chamado`: erro `instagram` contém "The user denied your request."; nenhuma chamada. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:241
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "cancelado no Instagram: mensagem com o error_description (sem controles) e nada é chamado".
- [x] INSTAGRAM-255 — `test_erro_da_api_vira_mensagem_acionavel_e_nunca_500`: 190 na troca do code → página do cliente com erro contendo "Reconectar" e nenhuma conta. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:260
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "código recusado (190 na troca) vira mensagem acionável, nunca 500, e nenhuma conta".
- [x] INSTAGRAM-256 — `test_falha_de_rede_tambem_vira_mensagem_na_tela`. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:276
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "falha de rede também vira mensagem na tela".
- [x] INSTAGRAM-257 — `test_reconectar_atualiza_a_conta_existente_em_vez_de_duplicar`: conta expirada com mesmo `external_id` vira conectada, com username novo, `last_error` nulo, token novo e validade futura; continua havendo 1 conta. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:287
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "reconectar a mesma conta atualiza o registro em vez de duplicar".
- [x] INSTAGRAM-258 — `test_conta_ja_ligada_a_outro_cliente_nao_e_movida`: erro com "outro cliente", sem o nome do outro cliente; a conta continua no cliente original. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:313
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "conta já ligada a outro cliente não é movida e a mensagem não revela o outro cliente".
- [x] INSTAGRAM-259 — `test_pagina_do_cliente_mostra_conectar_e_reconectar_conforme_a_permissao`: gestor vê "Conectar Instagram", "Reconectar" e o link com `?conta={ulid}`; criador não vê nenhum (CLIENTES-257). — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:335
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "gestor vê "Conectar Instagram", "Reconectar" com ?conta= e "Desconectar"; criador não vê nenhum".
- [x] INSTAGRAM-260 — `test_reconectar_via_query_exige_conta_do_proprio_cliente`: `?conta=` de outro cliente → 404. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:358
  - **No webapp:** `tests/integration/instagram/oauth.test.ts`: "reconectar com ?conta= exige conta do próprio cliente (outro cliente, malformada → 404; vazio = conta nova)".

### tests/Feature/Integrations/InstagramPublisherTest.php

- [ ] INSTAGRAM-261 — `test_cria_container_de_imagem_com_os_parametros_da_graph_api`: POST form com `image_url`, `caption`, `access_token` e sem `media_type`; devolve o id da fixture. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:47
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-262 — `test_reels_e_carrossel_montam_o_payload_certo`: REELS com `video_url`, `cover_url`, `thumb_offset` 1500, `share_to_feed`; filho sem `media_type` com `is_carousel_item`; pai CAROUSEL com `children` "111,222" e legenda; STORIES com `video_url` e sem legenda. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:66
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-263 — `test_consulta_status_do_container`: IN_PROGRESS não pronto, FINISHED pronto, ERROR falho com o motivo "too long"; `fields=status_code,status`. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:84
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-264 — `test_publica_e_obtem_permalink`: `media_publish` com `creation_id` devolve o id da mídia e o permalink da fixture. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:106
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-265 — `test_permalink_ausente_vira_null_e_nao_string_inventada`. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:122
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-266 — `test_cria_comentario`: envia `message` e devolve o id. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:129
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-267 — `test_consulta_cota_de_publicacao`: uso 3, total 50, restante 47, não esgotada; `fields=quota_usage,config`. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:139
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-268 — `test_midia_rejeitada_e_erro_permanente_com_mensagem_acionavel`: código 100, subcódigo 2207009, trace e `error_user_msg` com "aspect ratio"; mensagem com "Revise a mídia". — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:153
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-269 — `test_permissao_negada_e_permanente_e_rate_limit_e_transitorio`: código 10 (HTTP 403) permanente; código 4 transitório e rate limit. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:170
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-270 — `test_5xx_e_falha_de_rede_sao_transitorios`: 502 com HTML → transitório com status 502; falha de conexão → transitório de rede. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:194
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-271 — `test_conta_sem_token_falha_antes_de_chamar_a_api`: erro de token inválido e nenhuma requisição. — fonte: tests/Feature/Integrations/InstagramPublisherTest.php:218
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Integrations/IntegrationHealthPageTest.php

- [x] INSTAGRAM-272 — `test_owner_abre_a_pagina_e_ve_as_contas_com_semaforo_cota_e_validade`: "Integrações", "@loja_da_maria", nome do cliente, "7/50", "40 dia(s)", "@conta_expirada", "Reconectar" com o link `?conta={ulid}`, o último erro, pontos verde e âmbar; o menu tem o link real (`href`) de Configurações, que deixou de ser "em breve" (não se trata de item "ativo"/selecionado). — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:33
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta="; o link de Configurações do menu é da casca (TELAS-032).
- [x] INSTAGRAM-273 — `test_token_com_menos_de_7_dias_ganha_destaque`: "3 dia(s)" em âmbar. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:68
  - **No webapp:** âmbar em `text-amber-700` (contraste de 4,5:1, §15) (`tests/integration/instagram/pages.test.ts`: "token com menos de 7 dias ganha destaque em âmbar; meio dia negativo arredonda como o PHP").
- [x] INSTAGRAM-274 — `test_criador_e_cliente_recebem_403`: criador e client_admin → 403. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:80
  - **No webapp:** criador → 403; o usuário do cliente vai para `/portal` (adaptação 16) (`tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes").
- [x] INSTAGRAM-275 — `test_gestor_so_ve_contas_dos_proprios_clientes`. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:91
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "criador recebe 403; usuário do cliente vai para o portal (layout); gestor só vê os próprios clientes".
- [x] INSTAGRAM-276 — `test_estado_vazio_explica_como_conectar`: "Nenhuma conta conectada" e "Conectar Instagram". — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:104
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "estado vazio explica como conectar".
- [x] INSTAGRAM-277 — `test_historico_mostra_no_maximo_20_publish_logs_da_conta`: com 25 logs, abre o histórico da conta com 20, sem logs de outra conta; clicar de novo fecha. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:114
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído"; abrir e fechar: e2e `tests/e2e/instagram.spec.ts`: "conta saudável, expirando e expirada; histórico abre e fecha com o foco no botão".
- [x] INSTAGRAM-278 — `test_gestor_nao_abre_historico_de_conta_alheia`: 403. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:136
  - **No webapp:** `tests/integration/instagram/pages.test.ts`: "gestor não abre o histórico de conta alheia (403); inexistente ou malformada, 404".

### tests/Feature/Integrations/RefreshSocialTokensCommandTest.php

- [x] INSTAGRAM-279 — `test_renova_apenas_contas_elegiveis`: só a conta vencendo em 4 dias com token de 2 dias é renovada (1 chamada `ig_refresh_token` com o token antigo); token novo cifrado, validade ≈ 60 dias, `token_refreshed_at` recente, conectada; conta longe de vencer, recém-renovada, expirada e de outra rede intocadas; saída "1 renovado(s), 0 expirado(s), 0 adiado(s)."; nenhum aviso. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:47
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "renova só as elegíveis: token novo cifrado, validade da API, token_refreshed_at agora, sem aviso".
- [x] INSTAGRAM-280 — `test_conta_antiga_sem_token_refreshed_at_usa_updated_at_como_idade`: sem `token_refreshed_at`, `updated_at` de 3 dias renova; recém-criada não. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:87
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "conta antiga sem token_refreshed_at usa updated_at como idade".
- [x] INSTAGRAM-281 — `test_erro_190_marca_expirada_grava_o_motivo_e_avisa_os_gestores`: conta expirada com `last_error` contendo "Reconectar", token antigo mantido; `SocialAccountExpired` por e-mail e banco ao gestor do cliente; gestor de outro cliente e criador não recebem; saída "0 renovado(s), 1 expirado(s), 0 adiado(s).". — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:109
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente".
- [x] INSTAGRAM-282 — `test_sem_gestor_no_cliente_o_aviso_vai_para_owner_ou_admin`. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:138
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "sem gestor no cliente o aviso vai para owner/admin (gestor de outro cliente não recebe)".
- [x] INSTAGRAM-283 — `test_cliente_arquivado_nao_quebra_o_comando_e_o_aviso_vai_para_owner`: conta marcada expirada e owner avisado. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:153
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "cliente arquivado não quebra a renovação: conta marcada e owner avisado".
- [x] INSTAGRAM-284 — `test_erro_transitorio_adia_sem_mudar_status_nem_avisar`: código 4 → "0 renovado(s), 0 expirado(s), 1 adiado(s).", conta conectada, nenhum aviso. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:170
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "erro transitório (código 4) adia sem mudar a conta nem avisar; 5xx (código 2) também".
- [x] INSTAGRAM-285 — `test_instabilidade_5xx_tambem_e_adiada`: 503 código 2 → conectada, nenhum aviso. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:185
  - **No webapp:** `tests/integration/instagram/token-refresh.test.ts`: "erro transitório (código 4) adia sem mudar a conta nem avisar; 5xx (código 2) também".
- [x] INSTAGRAM-286 — `test_o_email_de_conta_expirada_renderiza_com_link_para_reconectar`: e-mail com nome do cliente, "Reconectar agora", link da página do cliente e sem o token. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:198
  - **No webapp:** o e-mail renderizado tem o cliente, "Reconectar agora", o link da página do cliente e nenhum token (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente").
- [x] INSTAGRAM-287 — `test_agendamento_diario_esta_registrado_sem_schedule_command`: `renovar-tokens` em `0 3 * * *`, como chamada em processo e sem sobreposição. — fonte: tests/Feature/Integrations/RefreshSocialTokensCommandTest.php:212
  - **No webapp:** agendador do BullMQ no worker, não `Schedule::command` (`tests/integration/instagram/token-refresh.test.ts`: "renovar-tokens às 03:00 UTC no worker, com o processador registrado").

### tests/Feature/Publishing/PublishingEngineTest.php

- [ ] INSTAGRAM-288 — `test_caminho_feliz_de_imagem_encadeia_as_tres_etapas`: despachante enfileira (v1); container criado com `image_url` da ponte, legenda e sem `media_type`, post em publishing travado, mídia na ponte, checagem com atraso de 60 s; FINISHED enfileira a publicação; publicação grava id, permalink, `published_at`, `comment_id`, libera lock e ponte; comentário com o `first_comment`; `PostPublished` ao autor e ao gestor (e-mail e banco); logs `quota, container, status, publish, publish, comment`, todos com sucesso. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:48
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-289 — `test_fluxo_completo_com_fila_sincrona_publica_de_ponta_a_ponta`: com a fila síncrona, um despacho publica com 1 `/media` e 1 `/media_publish`. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:115
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-290 — `test_carrossel_de_tres_itens_cria_tres_filhos_e_o_pai`: cota, 3 filhos (`is_carousel_item`, `image_url`, sem legenda) e pai CAROUSEL "111,222,333" com legenda; `publish_meta.children` = ["111","222","333"]; 3 URLs de ponte distintas. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:130
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-291 — `test_reexecutar_create_container_nao_cria_segundo_container`: 1 `/media`, 1 log de container, 1 checagem enfileirada. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:163
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-292 — `test_publish_container_reexecutado_nao_publica_duas_vezes`: 1 `/media_publish` e 1 comentário. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:181
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-293 — `test_post_com_lock_recente_nao_e_processado`: lock de 3 min → "0 despachado(s)" e o job não chama a API; post continua agendado. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:195
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-294 — `test_lock_vencido_e_tomado_pelo_proximo_job`: lock de 16 min é tomado. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:208
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-295 — `test_post_retomado_em_publishing_sem_container_e_com_lock_vencido_continua`: lock de 20 min → container criado e post travado de novo. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:223
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-296 — `test_container_error_falha_de_vez_sem_retry_e_libera_a_ponte`: ERROR → failed permanente, sem `next_attempt_at`, sem container, sem lock, mensagem com "recusou a mídia" e "too long", ponte liberada; nada enfileirado; `PostPublishFailed` ao gestor na etapa status; o despachante não pega de novo. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:241
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-297 — `test_in_progress_reagenda_a_checagem_e_estoura_apos_cinco_minutos`: aos 2 min reagenda com atraso; aos 6 min falha transitória com 1 tentativa e `next_attempt_at`. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:271
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-298 — `test_publish_logs_registram_cada_etapa_com_token_mascarado`: ≥ 5 logs sem o token em request, response ou erro; log de container com `access_token` "IGAA…0000", response `{id}`, tentativa 1, sucesso. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:296
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-299 — `test_publishing_so_sai_para_published_ou_failed`: transições de publishing = [published, failed]; approved e failed podem ir para scheduled; failed para publishing; publishing não para scheduled. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:320
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-300 — `test_versao_diferente_da_despachada_nao_roda`: job com versão 99 não chama a API. — fonte: tests/Feature/Publishing/PublishingEngineTest.php:335
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Publishing/PublishFailureHandlingTest.php

- [ ] INSTAGRAM-301 — `test_erro_190_falha_de_vez_com_instrucao_para_reconectar`: failed permanente, 1 tentativa, sem lock, mensagem com "reconecte" e o handle e sem token, ponte liberada; conta marcada expirada; aviso ao gestor (etapa container, motivo com "reconecte") e ao autor; nada enfileirado; o despachante não pega; log de container com falha, sem token e response `error.code = 190`. — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:45
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-302 — `test_erro_5xx_entra_no_backoff_e_desiste_na_sexta_tentativa`: a partir de 12:00, próximas tentativas 12:01, 12:06, 12:21, 13:21, 17:21 (mensagem "instável", sem aviso); antes de vencer, nem despachante nem job pegam; a 6ª falha é definitiva com "Falhou 6 vezes", sem `next_attempt_at` e aviso ao gestor; um dia depois nada é despachado; 6 logs de container. — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:85
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-303 — `test_falha_de_rede_e_transitoria`: failed transitório com `next_attempt_at` e sem aviso. — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:157
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-304 — `test_midia_original_ausente_e_falha_permanente`: mensagem com "não foi encontrado", nenhum `/media`, aviso ao gestor. — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:175
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-305 — `test_conta_desconectada_falha_sem_chamar_a_api`: conta expirada → nenhuma requisição, failed permanente com "reconecte". — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:192
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-306 — `test_email_de_falha_renderiza_o_motivo_sem_token`: e-mail com o motivo e o link do post, sem token. — fonte: tests/Feature/Publishing/PublishFailureHandlingTest.php:207
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Publishing/PublishingCommandsTest.php

- [ ] INSTAGRAM-307 — `test_despacha_so_o_que_esta_na_hora_e_elegivel`: despacha agendado, aprovado, sem aprovação, retry vencido, sem conta e preso com lock vencido (6, com a versão atual); não despacha futuro, rascunho, aguardando cliente, publicando com container, retry cedo, permanente, esgotado (6 tentativas), travado, retry reagendado para o futuro, preso com lock vivo, editado depois da aprovação ("6 despachado(s), 1 pulado(s)"). — fonte: tests/Feature/Publishing/PublishingCommandsTest.php:40
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-308 — `test_limite_de_vinte_por_execucao`: 25 elegíveis → 20 despachados; `--limite=3` → 3. — fonte: tests/Feature/Publishing/PublishingCommandsTest.php:81
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-309 — `test_check_containers_reenfileira_so_as_checagens_vencidas`: reenfileira a vencida há 2 min e a sem previsão; não a no prazo, a vencida há 20 s, a já publicada nem a sem container; a previsão avança e uma segunda passada reenfileira 0. — fonte: tests/Feature/Publishing/PublishingCommandsTest.php:99
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-310 — `test_agendamentos_por_minuto_estao_registrados_sem_schedule_command`: `despachar-publicacoes` e `checar-containers` em `* * * * *`, em processo, sem sobreposição com expiração de 2. — fonte: tests/Feature/Publishing/PublishingCommandsTest.php:125
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-311 — `test_jobs_rodam_com_uma_unica_tentativa_da_fila`: os três jobs são enfileiráveis com `tries = 1`. — fonte: tests/Feature/Publishing/PublishingCommandsTest.php:140
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Publishing/PublishingQuotaTest.php

- [ ] INSTAGRAM-312 — `test_cota_esgotada_reagenda_para_a_proxima_janela_sem_chamar_media`: aprovado com cota 50/50 → nenhum `/media`, `scheduled`, sem lock e sem container, mensagem "limite de 50 publicações", transitório; janela 50/50 esgotada; `scheduled_at` = `window_start` + 1 dia + 1 min (posterior ao anterior); `PostRescheduledByQuota` (limite 50) ao gestor e não ao autor; log de cota com falha e `quota_usage` 50; o despachante não pega. — fonte: tests/Feature/Publishing/PublishingQuotaTest.php:42
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-313 — `test_post_retomado_em_publishing_com_cota_esgotada_vira_failed_com_proxima_tentativa_na_janela`: failed transitório, 0 tentativas, `next_attempt_at` = `scheduled_at` > agora + 23 h; aviso ao gestor. — fonte: tests/Feature/Publishing/PublishingQuotaTest.php:82
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-314 — `test_leitura_da_cota_fica_em_cache_por_cinco_minutos`: duas leituras = 1 requisição e chave `publishing-limit:{id}` no cache; após 6 min, nova requisição; uma única janela com `used_count` 3. — fonte: tests/Feature/Publishing/PublishingQuotaTest.php:101
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-315 — `test_publicar_invalida_o_cache_e_sobe_o_espelho_local`: após consumir, cache apagado e `used_count` 4. — fonte: tests/Feature/Publishing/PublishingQuotaTest.php:121
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-316 — `test_erro_da_api_na_consulta_de_cota_passa_pelo_tratador_de_falhas`: 503 → failed transitório, 1 tentativa, sem lock. — fonte: tests/Feature/Publishing/PublishingQuotaTest.php:133
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Publishing/PublishingResilienceTest.php

- [ ] INSTAGRAM-317 — `test_falha_transitoria_no_media_publish_mantem_o_container_e_o_retry_nao_cria_outro`: 5xx no `media_publish` → failed transitório com 1 tentativa, container e `container_created_at` mantidos, sem lock, ponte de pé; no retry: publicado com 1 `/media`, 2 `/media_publish`, 1 consulta de cota, ponte liberada. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:51
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-318 — `test_container_mantido_mas_velho_demais_e_descartado_no_retry`: container de 25 h → novo container criado (1 `/media`). — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:91
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-319 — `test_instabilidade_na_consulta_de_status_reconsulta_sem_gastar_tentativa`: 500 no status → continua publishing, 0 tentativas, container mantido, próxima checagem prevista e job com atraso, log de falha; segunda consulta FINISHED → previsão zerada e publicação enfileirada; nenhum aviso. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:114
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-320 — `test_instabilidade_na_consulta_depois_do_prazo_conta_como_falha`: container de 6 min + 500 → failed com 1 tentativa, sem nova checagem. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:148
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-321 — `test_carrossel_com_um_item_so_falha_de_vez_sem_chamar_a_api_de_midia`: permanente com "de 2 a 10 itens; este tem 1", 0 `/media`. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:167
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-322 — `test_carrossel_grande_cria_os_filhos_em_lotes_e_se_reenfileira`: 6 mídias → 1ª execução cria 4 filhos, sem container, sem lock, job reenfileirado com a mesma versão e nenhuma checagem; 2ª cria os 2 restantes e o pai "1,2,3,4,5,6" (7 `/media`) e enfileira a checagem; 1 consulta de cota no total. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:186
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-323 — `test_conta_de_outro_cliente_falha_de_vez_sem_usar_o_token_dela`: permanente com "pertence a outro cliente", nenhuma requisição. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:223
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-324 — `test_rodada_nova_zera_o_contador_e_o_erro_da_publicacao_anterior`: agendado com 6 tentativas e erro permanente antigo → despachado; em publishing com 0 tentativas, sem erro e container novo. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:241
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-325 — `test_liberar_a_ponte_preserva_midia_que_outro_post_em_publishing_ainda_usa`: mídia compartilhada fica na ponte enquanto o outro post está publicando; depois que ele falha, é liberada. — fonte: tests/Feature/Publishing/PublishingResilienceTest.php:267
  - **No webapp:** o motor de publicação → Fase C, passo C2.

### tests/Feature/Publishing/CloudMediaPublishingTest.php (ponte com origem na nuvem; detalhe em MIDIA)

- [ ] INSTAGRAM-326 — `test_imagem_do_google_drive_e_publicada_de_ponta_a_ponta_sem_download_manual`: publica com `image_url` da ponte terminando em ".jpg" (não link do Drive), baixa com `alt=media`, libera a ponte e nunca guarda o original. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:64
  - **No webapp:** a publicação de mídia da nuvem → Fase C, passos C2 (motor) e C3 (download da nuvem).
- [ ] INSTAGRAM-327 — `test_video_do_onedrive_reaproveita_o_download_quando_o_job_e_reexecutado`: duas publicações na ponte devolvem a mesma URL com um único download. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:100
  - **No webapp:** a publicação de mídia da nuvem → Fase C, passos C2 (motor) e C3 (download da nuvem).
- [ ] INSTAGRAM-328 — `test_conexao_expirada_ou_arquivo_sumido_falha_de_vez_com_instrucao_para_reconectar`: conexão expirada → permanente com "Reconectar"; arquivo sumido → permanente com "não existe mais no Google Drive"; nenhum `/media`. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:118
  - **No webapp:** a publicação de mídia da nuvem → Fase C, passos C2 (motor) e C3 (conexão da nuvem).
- [ ] INSTAGRAM-329 — `test_renovacao_diaria_das_conexoes_de_nuvem_avisa_quando_o_acesso_foi_perdido` (subsistema nuvem, MIDIA). — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:151
  - **No webapp:** a renovação das conexões de nuvem → Fase C, passo C3.
- [ ] INSTAGRAM-330 — `test_source_sem_conexao_falha_com_mensagem_e_source_upload_continua_igual`: asset da nuvem sem conexão → "conexão com essa conta não existe mais"; upload continua indo para a ponte. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:176
  - **No webapp:** a publicação de mídia da nuvem → Fase C, passos C2 (motor) e C3 (conexão da nuvem).

### tests/Unit/Publishing

- [ ] INSTAGRAM-331 — `PublishBackoffTest::test_degraus_de_1m_5m_15m_1h_4h`: 1, 5, 15, 60, 240. — fonte: tests/Unit/Publishing/PublishBackoffTest.php:13
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-332 — `PublishBackoffTest::test_fora_da_tabela_repete_o_ultimo_degrau_e_nunca_quebra`: 6 e 99 → 240; 0 e −3 → 1. — fonte: tests/Unit/Publishing/PublishBackoffTest.php:22
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-333 — `PublishBackoffTest::test_proxima_tentativa_a_partir_de_um_instante`: 12:00 + tentativa 1 = 12:01; + tentativa 5 = 16:00; a origem não muda. — fonte: tests/Unit/Publishing/PublishBackoffTest.php:30
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [x] INSTAGRAM-334 — `PublishLoggerMaskTest::test_mascara_por_chave_e_por_valor_em_qualquer_profundidade`: `access_token` → "IGAA…0000"; `image_url` intacta; `client_secret` aninhado → "segr…-app"; texto aninhado com o token → "erro com IGAA…0000 no meio"; número intacto; nada do token no JSON. — fonte: tests/Unit/Publishing/PublishLoggerMaskTest.php:12
  - **No webapp:** `tests/integration/instagram/publish-logger.test.ts`: "mascara por chave (qualquer profundidade, sem diferenciar maiúsculas) e por valor; tentativa = contador + 1".

### tests/Feature/Webhooks/InstagramWebhookTest.php

- [x] INSTAGRAM-335 — `test_get_responde_o_challenge_em_texto_puro_com_o_token_certo`: 200, `text/plain; charset=UTF-8`, corpo "1158201444". — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:36
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "responde o challenge em texto puro com o token certo (parâmetros com ponto)".
- [x] INSTAGRAM-336 — `test_get_com_token_errado_devolve_403`. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:48
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "token errado, modo errado ou token não configurado: 403 "Token de verificação inválido."".
- [x] INSTAGRAM-337 — `test_get_sem_token_configurado_nunca_confirma`: token vazio configurado e recebido → 403. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:57
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "token errado, modo errado ou token não configurado: 403 "Token de verificação inválido."".
- [x] INSTAGRAM-338 — `test_post_assinado_enfileira_o_job_e_responde_200_em_texto_puro`: "EVENT_RECEIVED" em `text/plain` e job com `object = instagram` e campo `comments`. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:68
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro".
- [x] INSTAGRAM-339 — `test_post_com_assinatura_invalida_devolve_403_sem_enfileirar`. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:85
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar".
- [x] INSTAGRAM-340 — `test_post_sem_assinatura_devolve_403_sem_enfileirar`. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:96
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar".
- [x] INSTAGRAM-341 — `test_post_com_corpo_alterado_depois_de_assinado_devolve_403`. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:105
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "assinatura inválida, ausente ou corpo alterado depois de assinado: 403 sem enfileirar".
- [x] INSTAGRAM-342 — `test_job_registra_o_evento_no_log_e_no_activity_log_ligado_a_conta`: um log info "Webhook do Instagram recebido" com campo `comments` e a conta; auditoria `webhook`/`instagram.comments` ligada à conta com `valor.text` "Adorei o post!" (CLIENTES-263). — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:117
  - **No webapp:** `tests/integration/instagram/webhook.test.ts`: "registra o evento no log e na auditoria ligado à conta (CLIENTES-263)".

### Testes de outros subsistemas que exercitam este

- [ ] INSTAGRAM-343 — Poda de `publish_logs` com mais de 90 dias (`Phase7HardeningTest::test_agendamentos_de_backup_e_retencao_estao_registrados_e_log_de_publicacao_e_podado`, CLIENTES-074) e alerta de token vencendo em menos de 3 dias (`SystemHealthcheckAlertsTest::test_token_vencendo_em_menos_de_3_dias_gera_alerta_com_a_conta`, CLIENTES-053). — fonte: tests/Feature/System/Phase7HardeningTest.php:131; tests/Feature/System/SystemHealthcheckAlertsTest.php:113
  - **No webapp:** a poda do log de publicação → Fase C, passo C2 (CLIENTES-170); o alerta de tokens vencendo em 3 dias → Fase D (CLIENTES-053).

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (sem worker,
sem Redis, requisição limitada a ~10 s, sem symlink, sem `proc_open`) e como
deve ficar no webapp segundo `docs/ARQUITETURA.md`. O comportamento de negócio
(estados, mensagens, números, ordem das chamadas) continua o da lista acima.

1. **Fila drenada pelo cron em janelas de 45 s (`queue:work --max-time=45
   --tries=1`, agendamento `fila-drenar`)** → worker BullMQ permanente
   (`src/worker/main.ts`), fila `publishing` para `dispatch-due-posts`,
   `check-containers`, `create-container`, `check-container-status` e
   `publish-container` (nomes já declarados em `src/server/jobs/queues.ts`),
   payload `{postId, version}` validado por zod e `attempts: 1`
   (ARQUITETURA §6). O webhook vai para `process-instagram-webhook`. O retry
   continua sendo regra de negócio no banco (`next_attempt_at`,
   `publish_attempts`, backoff 1m/5m/15m/1h/4h).
2. **Sem deduplicação na fila do Laravel** → o mesmo `{postId, version}` é
   enfileirado várias vezes de propósito (INSTAGRAM-363), mas o BullMQ 6.7
   descarta em silêncio um job cujo `jobId` já existe, inclusive concluído ou
   falho guardado pelo `removeOnComplete` (24 h) / `removeOnFail` (14 dias) de
   `DEFAULT_JOB_OPTIONS`. Os jobs do motor não podem usar `jobIdFor(nome,
   postId, versão)` sozinho: ou ficam sem `jobId` próprio, ou o id leva um
   discriminador (tentativa, lote do carrossel, instante da reconsulta). Sem
   isso, retry, lotes e reconsultas deixam de rodar. A idempotência continua
   nas checagens de estado e no lock.
3. **`Schedule::call(fn () => Artisan::call(...))` com `withoutOverlapping(N)`
   no cron do hPanel** → agendadores declarados em
   `src/server/jobs/schedulers.ts` (`upsertJobScheduler`, padrão cron com
   `tz: 'UTC'`, sincronizados no start do worker): `despachar-publicacoes` e
   `checar-containers` a cada minuto, `renovar-tokens` diário 03:00. A poda do
   `publish_logs` (`limpar-logs-publicacao` 02:50) passa a ser o
   `limpar-logs` 02:50, junto com a auditoria > 365 dias; o expurgo da ponte
   (`limpar-ponte` de hora em hora e `varrer-ponte-orfaos` 05:00) vira
   `limpar-temporarios` de hora em hora, só para os downloads temporários da
   nuvem (ARQUITETURA §6). A garantia de "uma passada por vez" (trava de 2 min
   / 30 min) continua (ex.: concorrência 1 para os jobs de rotina ou trava no
   Redis); os jobs continuam idempotentes.
4. **Comandos Artisan (`posts:dispatch-due --limite`,
   `instagram:check-containers --limite`, `tokens:refresh --dias
   --idade-minima`) e suas saídas de console** → casos de uso chamados pelos
   jobs de rotina (mesmos padrões: 20, 20, 10 dias, 24 h), devolvendo as
   contagens (despachados/pulados, reenfileirados,
   renovados/expirados/adiados) para log estruturado e para os testes; um
   script de CLI no container é opcional.
5. **Atraso de job por `dispatch()->delay(60 s)` numa fila de banco** → opção
   `delay` do BullMQ (60 000 ms) para a checagem de status; o
   reenfileiramento do carrossel e o `PublishContainerJob` continuam sem
   atraso.
6. **`instagram:check-containers` como rede de segurança "porque o job com
   delay pode se perder na fila drenada por cron"** → continua existindo
   (`checar-containers`, ARQUITETURA §6), porque cobre worker reiniciado no
   meio do polling; mesma folga de 1 min e mesmo limite de 20. No BullMQ, um
   job que travou com o worker morto volta uma vez à fila (`maxStalledCount`
   padrão 1) mesmo com `attempts: 1`: os processadores precisam seguir
   idempotentes e o estado preso de INSTAGRAM-347 precisa de saída explícita.
7. **Limites dimensionados para a janela de 45 s (20 posts por passada, 4
   filhos de carrossel por execução)** → mantidos por paridade (verificados
   pelos testes e citados em ARQUITETURA §6 "carrossel 2–10 itens em lotes");
   podem virar constantes configuráveis, sem mudar o padrão.
8. **Timeout de 8 s por chamada e orçamento de 8 s no callback OAuth ("a
   hospedagem derruba requisições > ~10 s", R5)** → na VPS não há esse limite
   (ARQUITETURA §1), mas o cliente HTTP mantém timeout por chamada (padrão
   8 s, conexão 3 s) e o `withTimeBudget` (testado em INSTAGRAM-242) para o
   callback não prender o usuário; o callback continua síncrono no route
   handler.
9. **Ponte de mídia por cópia em `public_html/media-tmp`
   (`MEDIA_BRIDGE_PATH`/`MEDIA_BRIDGE_URL`, TTL 6 h, `.htaccess`, expurgo de
   hora em hora, varredura de órfãos às 05:00, `public_temp_path`)** → URL
   assinada `/m/<token>` (HMAC com o `ulid` e expiração de 6 h, propósito
   próprio em `src/server/lib/signed-url.ts`) servindo o original com
   `Content-Type` exato e `X-Robots-Tag: noindex`, sem cópia e sem listagem
   (ARQUITETURA §7). Origem nuvem baixa para `STORAGE_PATH/tmp` na hora de
   publicar e serve dali. A allowlist de MIME da Meta (JPEG, PNG, MP4, MOV) e
   as mensagens de erro da ponte (MIDIA-170 a MIDIA-175) continuam; a de "não
   foi possível gravar a cópia pública" (MIDIA-176) some. `releaseAll` deixa
   de apagar arquivo de upload (a URL expira sozinha) e só descarta o
   temporário baixado da nuvem; a regra "não liberar mídia usada por outro
   post em publishing" passa a valer para esse temporário.
   `public_temp_path`/`public_temp_expires_at` ficam sem uso, mantidas para a
   importação (ARQUITETURA §3.1). Os testes que olham `public_temp_path`
   (INSTAGRAM-288, INSTAGRAM-296, INSTAGRAM-317, INSTAGRAM-325) passam a
   verificar a URL assinada (prefixo `/m/`, expiração) e a limpeza do
   temporário.
10. **Cache em banco (`CACHE_STORE=database`) para a leitura da cota** →
    Redis, chave `publishing-limit:{social_account_id}` (com o
    `REDIS_PREFIX`) e TTL de 300 s; `consume` apaga a chave.
11. **Estado do OAuth na sessão do Laravel (`instagram_oauth`, `pull()` de uso
    único)** → Redis ou cookie httpOnly assinado, amarrado ao usuário logado,
    com os mesmos campos (`state` de 40 caracteres, `client_id`, validade de
    15 min, uso único mesmo em falha). O callback muda de
    `/oauth/instagram/callback` para `/api/oauth/instagram/callback` (padrão de
    `IG_REDIRECT_URI` em `src/server/lib/env.ts`): cadastrar a nova URL no app
    da Meta na troca. O route handler exige sessão de usuário da agência (o
    grupo `auth` + `agency` do Laravel). CSP com `form-action`/navegação
    restritos aos provedores OAuth, incluindo `www.instagram.com`
    (ARQUITETURA §10).
12. **Webhook em `/webhooks/instagram` com exceção de CSRF em
    `bootstrap/app.php`** → route handler `src/app/api/webhooks/instagram`
    (`/api/webhooks/instagram`; recadastrar na Meta). O PHP converte
    `hub.mode`, `hub.verify_token` e `hub.challenge` em `hub_mode` etc.; no
    Next os parâmetros chegam **com ponto**. A assinatura precisa do corpo
    bruto (`await request.text()` antes do `JSON.parse`) e comparação em tempo
    constante (`crypto.timingSafeEqual` sobre buffers de mesmo tamanho).
    Acrescentar o rate limit de webhooks previsto em ARQUITETURA §10 (no
    Laravel não há, INSTAGRAM-370) sem barrar entregas legítimas da Meta.
    Respostas `text/plain` iguais. O payload do job vai como
    `{payload: {...}}` (schema já declarado em `queues.ts`).
13. **Cast `encrypted` com a `APP_KEY` do Laravel e `$hidden`** →
    `encryptSecret`/`decryptSecret` (AES-256-GCM, chave `APP_KEY` do webapp)
    nas colunas `access_token`/`refresh_token`; o importador decifra com a
    chave do Laravel e recifra (ARQUITETURA §12). Nenhum token sai do servidor
    (nunca em props de componente cliente).
14. **`SecretMask` + `Log` do Laravel** → mesma função de máscara (4 + "…" +
    4, ≤ 8 → `*`) e remoção por valor (inclusive URL-encoded) para
    `publish_logs`, mensagens de exceção e logs; `redact` do pino para as
    chaves de segredo. O erro de rede continua sem carregar a exceção original
    (a URL tem token e `client_secret`), e o nome da classe PHP na mensagem
    (INSTAGRAM-145) vira um nome estável.
15. **Livewire `IntegrationHealth` com `toggleLogs(int $accountId)`,
    `wire:click` e propriedade pública `logsDe`** → página em Server Component
    lendo `src/server/modules/instagram/queries` e um componente cliente para
    abrir/fechar o histórico, que carrega os 20 logs por Server Action ou
    route handler com a mesma autorização (conta por ULID sem escopo + policy
    → 403) a cada chamada, sem confiar em estado vindo do navegador
    (INSTAGRAM-358). O id inteiro da conta vira **ULID** (id inteiro nunca sai
    do servidor).
16. **Menu sem filtro e 403 para quem não é da agência** → no webapp o item
    "Integrações" só aparece para quem tem `integrations.manage` (TELAS-033) e
    usuário do portal em `/painel/integracoes` vai para `/portal` (o
    `requireAgency()` do layout do painel, ARQUITETURA §15) em vez do 403 de
    INSTAGRAM-168/INSTAGRAM-274; criador continua recebendo 403. Ambos negam,
    sem tela técnica para o cliente.
17. **`ClientScope` implícito (lista de contas, posts do histórico) e
    `withoutRestriction` nos jobs/comandos** → `tenantScope(ctx,
    socialAccounts.clientId)` explícito nas consultas da tela e
    `systemContext()` no worker; busca por ULID sem escopo seguida de
    `assertCan` (403, não 404).
18. **Route model binding sem escopo para `{client}`** → carregar o cliente
    por ULID sem escopo e autorizar com a policy (403), como no Laravel.
19. **Notificações `ShouldQueue` com canais `mail` + `database` e e-mails em
    Markdown (`mail::message`, `mail::panel`, `mail::button`, `->error()`)** →
    envio pela fila `mail` (nodemailer) com templates JSX e branding da
    agência, mais a linha em `notifications` com o mesmo `data`
    (ARQUITETURA §8); Web Push para a equipe em falha de publicação é canal
    novo do webapp. Corrigir conscientemente as lacunas de cliente arquivado
    (INSTAGRAM-235, INSTAGRAM-364) ao portar os avisos.
20. **`abort(403, mensagem)` com "Detalhe" na página de erro e redirect com
    `withErrors`/`with('status')`** → a página 403 do webapp (`forbidden()` do
    Next 16) não mostra o "Detalhe" (ARQUITETURA §15). Como o callback é route
    handler, o state inválido responde 403 mostrando a orientação de
    INSTAGRAM-132 (página própria do handler) ou a omissão fica registrada
    como decisão. Os retornos de erro e sucesso voltam à página do cliente com
    mensagem flash (ex.: cookie httpOnly de leitura única), porque o aviso por
    chave fixa na URL (`STATUS_NOTICES`, ARQUITETURA §15) não comporta texto
    variável (handle, cliente, data, `error_description`).
21. **Auditoria via spatie/activitylog (`activity('SocialAccount')`,
    `activity('webhook')`, eventos automáticos do trait `Auditable`)** →
    `src/server/audit` (`auditModelChange`/`recordActivity`, ARQUITETURA §5.2)
    gravando `activity_log` na mesma forma (log_name, event
    `consent`/`instagram.{campo}`/`created`/`updated`, subject/causer com o
    apelido de `MorphType`, properties), inclusive as linhas automáticas de
    INSTAGRAM-365.
22. **MySQL/SQLite** → PostgreSQL: `publish_meta`, `scopes`,
    `request`/`response` em `jsonb`; `attempt` em `smallint`,
    `used_count`/`quota_total` em `integer` (ARQUITETURA §3.1); `timestamptz`.
    A ordenação de `instagram:check-containers` por `container_next_check_at`
    crescente e a de `posts:dispatch-due` por `scheduled_at` crescente (retry
    e presos podem ter `scheduled_at` nulo) põem `NULL` primeiro no
    MySQL/SQLite e por último no Postgres: usar `NULLS FIRST` para manter a
    ordem (e, com ela, quem entra no limite de 20). O lock continua sendo UPDATE
    condicional (`... WHERE id = $1 AND (locked_at IS NULL OR locked_at <=
    now() - interval '15 minutes')`, conferindo `rowCount = 1`).
23. **Guzzle `asForm()` (booleanos viram "1" pelo `http_build_query`)** →
    `URLSearchParams` com `is_carousel_item`/`share_to_feed` enviados como
    texto aceito pela Graph API (manter "1" ou "true", de forma consistente) e
    `access_token` no corpo do POST e na query do GET, como hoje. IDs da Meta
    sempre como texto (INSTAGRAM-359).
24. **`Http::fake()` com `tests/Fixtures/instagram`** → undici `MockAgent` com
    as mesmas fixtures, já copiadas em `tests/fixtures/instagram`; os testes de
    "uma passada do despachante publica de ponta a ponta" (fila síncrona do
    Laravel) viram teste de integração que executa os processadores em
    sequência contra Postgres e Redis reais.
25. **`display_datetime`/`display_date`/`display_time` (d/m/Y H:i, d/m/Y,
    H:i no fuso do cliente)** → `src/server/lib/dates` com os mesmos formatos
    nas mensagens do motor, nos e-mails e na tela de saúde.

## Itens acrescentados pela revisão

Revisão crítica feita a partir dos testes PHP e das views do subsistema, depois
das classes. Os itens descrevem o comportamento **atual** do Laravel; "(lacuna
do Laravel)" marca o que provavelmente não é intencional e pede decisão
registrada no webapp.

### Motor de publicação

- [ ] INSTAGRAM-372 — Filhos de carrossel não têm o status consultado: o motor cria o pai `CAROUSEL` logo depois do último filho, sem consultar `status_code` de nenhum filho — nem de vídeo, que o Instagram processa de forma assíncrona; só o container do pai passa pela checagem de status (INSTAGRAM-083 a INSTAGRAM-092). O comentário de `SocialPublisherInterface::createContainer` diz o contrário ("espere cada um ficar FINISHED e então crie o pai"). Com filho de vídeo ainda em processamento, o resultado do `POST /media` do pai é o que a API devolver, classificado pela tabela de códigos (INSTAGRAM-209). No webapp, reproduzir ou passar a esperar `FINISHED` dos filhos de vídeo, registrando a decisão. — fonte: app/Services/Integrations/SocialPublisherInterface.php:32-40; app/Jobs/Publishing/CreateContainerJob.php:256-283; app/Jobs/Publishing/CheckContainerStatusJob.php:45-63
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-373 — (lacuna do Laravel) Cota esgotada no meio de um carrossel em lotes: o lote seguinte (ou a retomada de um carrossel preso em `publishing`) reconsulta a cota; o cache de 5 min costuma servir, mas some quando outro post da mesma conta publica no intervalo (`consume` apaga a chave, INSTAGRAM-115) ou quando a continuação demora mais de 5 min. Esgotada, `rescheduleForQuota` leva o post de `publishing` a `failed` com `next_attempt_at` = próxima janela (≥ 24 h + 1 min, INSTAGRAM-109) e **não** limpa `publish_meta`: no retry, os filhos gravados — containers com mais de 24 h, que o Instagram já descartou (`CONTAINER_TTL_HOURS`) — são pulados (INSTAGRAM-070) e o pai é criado com ids vencidos; só a falha que vier daí, ao passar pelo tratador, zera `publish_meta`. No webapp, descartar filhos com mais de 24 h ou limpar `publish_meta` no adiamento. — fonte: app/Jobs/Publishing/CreateContainerJob.php:99-113, 256-283, 321-337; app/Services/Publishing/PublishingQuotaGuard.php:60-70; app/Models/Post.php:38
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-374 — O motor **não reserva** cota: a checagem só lê `quota_usage` (com cache de 5 min) e o espelho local só sobe depois do `media_publish` (INSTAGRAM-111, INSTAGRAM-115). Vários posts da mesma conta processados no mesmo intervalo passam todos pela checagem com o mesmo número, mesmo que juntos passem do limite; quem barra o excedente é a própria API. Caso típico: todos os posts adiados pela mesma janela esgotada recebem o **mesmo** `scheduled_at` (`window_start` + duração + 1 min, INSTAGRAM-114) e voltam juntos ao motor naquele minuto. ARQUITETURA §6 fala em "cota 50/24 h com reserva", o que o Laravel não faz: implementar a reserva (ex.: contador no Redis por conta) é mudança de comportamento a registrar. — fonte: app/Services/Publishing/PublishingQuotaGuard.php:30-70, 120-123; app/Jobs/Publishing/CreateContainerJob.php:99-120, 303-337; app/Jobs/Publishing/PublishContainerJob.php:89-91; webapp/docs/ARQUITETURA.md (seção 6)
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-375 — Auditoria do post pelo motor: todo `save()` do motor que muda coluna auditável de `Post` (POSTS-009) grava uma linha `updated` no log `Post`, **sem causador** (job sem usuário): entrar em `publishing` (`status`), falhar (`status`), publicar (`status`) e o adiamento por cota (`status` e `scheduled_at`). Não geram linha: o lock (`acquirePublishLock` é UPDATE direto, sem eventos de model), `touchPublishLock`/`releasePublishLock`, ids de container e de mídia, `publish_meta`, tentativas, erros e `next_attempt_at` (não são auditáveis). Cada tentativa de um retry deixa 2 linhas (`failed → publishing → failed`); uma publicação sem falha, 2 (`→ publishing`, `→ published`). No webapp, os processadores chamam `auditModelChange` nos mesmos pontos, sem causador. — fonte: app/Models/Post.php:49-61, 286-320; app/Models/Concerns/Auditable.php:21-28; app/Jobs/Publishing/CreateContainerJob.php:168-181, 321-337; app/Jobs/Publishing/PublishContainerJob.php:71-85; app/Services/Publishing/PublishFailureHandler.php:65-91
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-376 — Containers órfãos sem falha tratada: processo que morre entre um `POST /media` bem-sucedido e a gravação do id (container único em `external_container_id`, filho em `publish_meta.children`) deixa o container no Instagram sem registro; a retomada (lock vencido, 15 min, `stuckPublishing`) cria outro. Não duplica publicação (o órfão vence em 24 h sem ser publicado), mas gasta chamada. — fonte: app/Jobs/Publishing/CreateContainerJob.php:142-145, 275-278; app/Models/Post.php:232-247
  - **No webapp:** o motor de publicação → Fase C, passo C2.
- [ ] INSTAGRAM-377 — Quem marca a conta social como `expired`, e com quais códigos: o motor só com **190** (mesmo em HTTP 5xx, INSTAGRAM-105, INSTAGRAM-218); a renovação diária com qualquer erro permanente (190, 10, 100, 24, 36 fora de 5xx, INSTAGRAM-050); a coleta de métricas (METRICAS) com 190 **ou 10**. Consequência no motor: com código 10 o post falha permanente ("não concedeu as permissões necessárias", INSTAGRAM-152) mas a conta continua `connected`, então cada post seguinte dela chama a API, falha igual e gera o seu próprio `PostPublishFailed`. Nenhum código grava `revoked` nem `error` em `social_accounts` (só `connected`, na conexão, e `expired`): o vermelho do semáforo (INSTAGRAM-013, INSTAGRAM-177) só aparece com dado importado. — fonte: app/Services/Publishing/PublishFailureHandler.php:162-179; app/Actions/Integrations/RefreshSocialAccountToken.php:60-76; app/Jobs/Metrics/SyncAccountMetricsJob.php:77-83; app/Jobs/Metrics/SyncPostMetricsJob.php:48-51; app/Actions/Integrations/ConnectInstagramAccount.php:97-107
  - **No webapp:** a renovação diária marca `expired` com qualquer erro permanente (`tests/integration/instagram/token-refresh.test.ts`: "erro 190 marca expirada, grava o motivo, mantém o token e avisa só os gestores do cliente", "sem gestor no cliente o aviso vai para owner/admin (gestor de outro cliente não recebe)", este com o código 10); a marcação pelo motor (só 190) → Fase C, passo C2; a das métricas (190 ou 10) → Fase D.
- [ ] INSTAGRAM-378 — Token vencido pela data com a conta ainda `connected` (ex.: renovação adiada por erro transitório vários dias seguidos, ou servidor parado): o motor olha só `connection_status`, nunca `token_expires_at`, e chama a API; o 190 que vier falha o post de vez e marca a conta (INSTAGRAM-105, INSTAGRAM-152). Até lá a tela de saúde mostra a conta com ponto verde e "Conectada" ao lado de "vencido há {n} dia(s)" em vermelho. — fonte: app/Jobs/Publishing/CreateContainerJob.php:76-87; app/Models/SocialAccount.php:128-142; resources/views/livewire/integrations/integration-health.blade.php:26-35, 46-55
  - **No webapp:** a tela de saúde já mostra o "vencido há {n} dia(s)" em vermelho ao lado do status gravado (`tests/integration/instagram/pages.test.ts`: "owner vê as contas com semáforo, cota, validade, último erro e "Reconectar" com ?conta="); o motor que só olha o status → Fase C, passo C2.
- [ ] INSTAGRAM-379 — Reconectar a conta não devolve nada à fila: posts que falharam de vez por conta desconectada ou token revogado (INSTAGRAM-060, INSTAGRAM-152) continuam `failed` permanente, e nenhuma tela os recoloca no motor (POSTS-340), embora as mensagens e o e-mail mandem "reconecte e reagende". Os agendados para depois da reconexão saem normalmente. — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:64-138; app/Models/Post.php:216-225
  - **No webapp:** reagendar um post "Falhou" para uma data o devolve à fila (POSTS-340; ARQUITETURA §18; `tests/integration/posts/reschedule-and-scopes.test.ts`: "'Falhou' reagendado volta para a fila…"), que é o que as mensagens mandam fazer. Reconectar a conta e o motor → Fase C.

### Conexão, escopos e tokens

- [x] INSTAGRAM-380 — Uma autorização pendente por sessão: "Conectar Instagram" grava `instagram_oauth` por cima de qualquer pedido anterior. Começar a conexão de dois clientes (ou em duas abas) e concluir a primeira autorização faz as **duas** falharem: o callback do primeiro retira da sessão o pedido do segundo (o `pull` acontece antes da comparação) e dá 403 por state diferente; o do segundo dá 403 por falta de pedido (INSTAGRAM-030, INSTAGRAM-132). No webapp, guardar o pedido por `state` (ex.: chave no Redis) resolve, mas é mudança a registrar. — fonte: app/Http/Controllers/Integrations/InstagramOAuthController.php:56-82
  - **No webapp:** divergência registrada (ARQUITETURA §24): um pedido por `state` no Redis, então duas autorizações abertas concluem cada uma a sua (`tests/integration/instagram/oauth.test.ts`: "duas autorizações abertas em abas diferentes concluem cada uma a sua (INSTAGRAM-380)").
- [x] INSTAGRAM-381 — O callback exige sessão de usuário da agência (`auth` + `agency`). A volta do `instagram.com` é navegação de topo GET entre sites, que só leva o cookie de sessão com `SameSite=Lax` (padrão do Laravel; o `rj_session` do webapp também é `lax` — não trocar para `Strict`, e o cookie do pedido OAuth, se for cookie, também precisa ser `Lax`). Sem sessão válida na volta (expirou durante a autorização), o usuário vai para o login e, ao voltar ao callback, o pedido já não existe: 403 de INSTAGRAM-132. — fonte: routes/web.php:206-208; config/session.php:202; app/Http/Controllers/Integrations/InstagramOAuthController.php:70-82; webapp/src/server/auth/session.ts
  - **No webapp:** o callback exige sessão da agência e o `rj_session` continua `SameSite=Lax`; o pedido não é cookie, fica no Redis preso à sessão (`tests/integration/instagram/oauth.test.ts`: "sem sessão vai para o login (sem levar o code); usuário do cliente vai para o portal", "state de outra sessão do mesmo usuário ou de outro usuário dá 403").
- [x] INSTAGRAM-382 — `social_accounts.scopes` nunca é lido: nenhum código confere os escopos concedidos antes de publicar ou comentar e nenhuma tela os mostra (só a auditoria e o consentimento). Se a troca do code devolver `permissions` sem `instagram_business_content_publish`, a conta fica `connected` e o primeiro post falha permanente com código 10; sem `instagram_business_manage_comments`, só o primeiro comentário falha — em silêncio para as pessoas: aviso no log e linha `comment` em `publish_logs`; o e-mail "Post publicado" não diz que o comentário faltou (INSTAGRAM-098). `permissions` em texto é separado por vírgula **sem aparar espaços** (", " gera escopo com espaço na frente). — fonte: app/Actions/Integrations/ConnectInstagramAccount.php:52; app/Services/Integrations/Instagram/InstagramClient.php:398-407; app/Jobs/Publishing/PublishContainerJob.php:128-151; resources/views/mail/post-published.blade.php:1-21
  - **No webapp:** divergência registrada (ARQUITETURA §24): sem `instagram_business_basic` ou `instagram_business_content_publish` nada é gravado e a mensagem diz o que aceitar; sem `instagram_business_manage_comments` a conta conecta com o aviso de que o primeiro comentário não sai; as permissões em texto são separadas por vírgula, sem vazios (`tests/integration/instagram/oauth.test.ts`: "escopos negados: sem publicar conteúdo nada é gravado; sem comentários conecta com o aviso"; `tests/unit/instagram/integration-rules.test.ts`: "escopos obrigatórios que faltaram (publicar conteúdo), pelo rótulo").
- [x] INSTAGRAM-383 — (lacuna do Laravel) Não há como desconectar ou remover uma conta do Instagram: nenhuma rota, ação ou tela exclui ou desvincula `social_accounts` (só a nuvem tem "Desconectar"). A mensagem de conta já vinculada (INSTAGRAM-135) manda "Peça a um administrador para desconectá-la lá", o que só é possível no banco ou excluindo o cliente de vez (LGPD, cascade). O bloqueio vale também quando o outro cliente está arquivado: a conta continua ligada a ele. No webapp, decidir (ex.: ação "Desconectar" para quem tem `delete` na conta) e registrar. — fonte: routes/web.php:135-209; app/Actions/Integrations/DisconnectCloudAccount.php; app/Support/Exceptions/SocialAccountAlreadyLinked.php:19-25; app/Actions/Integrations/ConnectInstagramAccount.php:66-85
  - **No webapp:** decisão registrada (ARQUITETURA §24): "Desconectar" na página do cliente e na Saúde das integrações para quem tem `delete` na conta: apaga os tokens, exclui a conta (soft delete) com auditoria e a libera para outro cliente (`tests/integration/instagram/oauth.test.ts`: "gestor do cliente desconecta: tokens apagados, conta excluída e auditada; outro cliente e criador recebem 403", "a conta desconectada pode ser conectada a outro cliente (o registro passa para ele)"; e2e `tests/e2e/instagram.spec.ts`: "reconectar a conta expirada e depois desconectar, com o foco sempre fora do <body>").
- [x] INSTAGRAM-384 — Renovação com token vazio: ao contrário do publisher (INSTAGRAM-146), `refreshLongLived` não barra token vazio antes do HTTP; conta `connected` sem `access_token` vai à API com `access_token=` e o resultado depende do erro devolvido (190 ou 100 são permanentes → conta `expired` + `SocialAccountExpired`; outro código → adiada todo dia). — fonte: app/Actions/Integrations/RefreshSocialAccountToken.php:34-40; app/Services/Integrations/Instagram/InstagramClient.php:145-158
  - **No webapp:** divergência: conta conectada sem token (ou com a cifra ilegível) falha antes do HTTP com o código 190 e é marcada como expirada, com o aviso (`tests/integration/instagram/token-refresh.test.ts`: "conta conectada sem token falha antes de chamar a API e é marcada como expirada").
- [x] INSTAGRAM-385 — (lacuna do Laravel) `avatar_url` é gravado na conexão e **nenhuma tela o mostra**; no Laravel é `string` (255) e o MySQL roda em modo `strict`, então uma `profile_picture_url` do CDN com mais de 255 caracteres (o CDN usa query strings longas e costuma expirar a URL) faz o `save()` lançar erro de banco, que o callback não trata (só `InstagramApiException` e `SocialAccountAlreadyLinked`) → 500, contra "o callback nunca responde 500" (INSTAGRAM-034). No webapp a coluna já é `text` (ARQUITETURA §3.1). — fonte: database/migrations/2026_09_14_190200_create_social_accounts_table.php:19; app/Actions/Integrations/ConnectInstagramAccount.php:97-102; app/Http/Controllers/Integrations/InstagramOAuthController.php:109-115; config/database.php:60, 80; webapp/src/server/db/schema/social.ts:35
  - **No webapp:** `avatar_url` é `text` no Postgres (§3.1): a URL longa do CDN é gravada (`tests/integration/instagram/oauth.test.ts`: ""Reconectar" não amarra a conta: autorizar com outro perfil cria outra conta e a expirada continua expirada (INSTAGRAM-234); avatar longo do CDN é gravado").

### Erros da API e mascaramento

- [x] INSTAGRAM-386 — `InstagramApiException::fromResponse` só entende o corpo `{"error": {...}}` da Graph API. Erro em outro formato — por exemplo `{"error_type": "OAuthException", "code": 400, "error_message": "..."}`, o formato antigo dos endpoints de OAuth do Instagram (a confirmar com resposta real: não há fixture de erro da troca do code em `tests/Fixtures/instagram`) — vira "Instagram API: HTTP {status} sem corpo de erro reconhecível", sem código: transitório e, no callback, a mensagem genérica "O Instagram devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta." (code expirado ou já usado não ganha mensagem própria). — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:58-79, 160-171; app/Http/Controllers/Integrations/InstagramOAuthController.php:109-112
  - **No webapp:** mesmo comportamento: corpo sem `{"error": {...}}` vira "HTTP {status} sem corpo de erro reconhecível", sem código e transitório (`tests/unit/instagram/errors.test.ts`: "corpo sem {"error": {...}} vira "HTTP {status} sem corpo de erro reconhecível", sem código").
- [x] INSTAGRAM-387 — `error_user_msg` não passa pelo mascaramento: só a `message` da exceção é limpa de segredos (INSTAGRAM-208); `userMessage` entra cru em `actionableMessage()` (código 100 e caso padrão) e daí em `posts.last_error`, no e-mail de falha e no alerta do callback OAuth. Em `publish_logs.response` ele é limpo pelo `PublishLogger` (INSTAGRAM-121). No webapp, aplicar a remoção de segredos também a esse campo. — fonte: app/Services/Integrations/Instagram/InstagramApiException.php:50, 76, 168-170; app/Services/Publishing/PublishFailureHandler.php:143; app/Services/Publishing/PublishLogger.php:72-73
  - **No webapp:** corrigido: o `error_user_msg` passa pela remoção de segredos ao entrar no erro (`tests/unit/instagram/errors.test.ts`: "o error_user_msg perde o token antes de chegar à mensagem (INSTAGRAM-387)").
- [x] INSTAGRAM-388 — A remoção da forma URL-encoded do segredo (INSTAGRAM-125) usa `urlencode` do PHP: espaço vira "+" e todo caractere fora de `[A-Za-z0-9_.-]` vira `%XX` com hexa maiúsculo (inclusive `~`, `*`, `!`, `'`, `(` e `)`). `encodeURIComponent` não codifica `!'()*~` e usa `%20`. Para um `app_secret` com esses caracteres o webapp precisa da mesma codificação — e convém mascarar também a forma de `encodeURIComponent`/`URLSearchParams`, que é a que aparece nas URLs do `fetch`. — fonte: app/Support/SecretMask.php:35-52
  - **No webapp:** `phpUrlencode` reproduz o `urlencode` e a remoção também cobre a forma do `encodeURIComponent` e do `URLSearchParams` (`tests/unit/instagram/secret-mask.test.ts`: "troca também a forma codificada para URL (urlencode do PHP e encodeURIComponent)").

### Telas

- [ ] INSTAGRAM-389 — Tentativas e próxima tentativa não aparecem em tela nenhuma: `publish_attempts`, `next_attempt_at` e `last_error_is_permanent` não são mostrados (o comentário de `PublishBackoff` diz "visível ao usuário em next_attempt_at"); só o `tentativas` do `data` da notificação de falha definitiva (INSTAGRAM-195) os carrega. "Publicações com falha" do painel (CLIENTES-161) lista juntos os posts em retry automático e as falhas definitivas, só com o `last_error` — o transitório diz "O sistema vai tentar de novo automaticamente" sem dizer quando. O histórico da tela de saúde mostra "tentativa {n}" por chamada. No webapp, mostrar a próxima tentativa ou registrar a omissão. — fonte: app/Support/Publishing/PublishBackoff.php:9-12; app/Http/Controllers/Agency/DashboardController.php:42-47; resources/views/agency/dashboard.blade.php:37-52; app/Notifications/PostPublishFailed.php:62
  - **No webapp:** tentativas e próxima tentativa são gravadas pelo motor → Fase C, passo C2 (o histórico da Saúde já mostra "tentativa {n}" por chamada, `tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído").
- [x] INSTAGRAM-390 — O histórico da tela de saúde mostra o texto técnico de `publish_logs.error` (INSTAGRAM-145), não a mensagem acionável de `posts.last_error`: mensagem crua da Meta em inglês ("Instagram API: Invalid OAuth access token…"), "Falha de rede ao falar com o Instagram (Illuminate\Http\Client\ConnectionException): cURL error 28…", nomes de classe PHP; no adiamento por cota é a mensagem pt-BR de INSTAGRAM-155. A tela é técnica e só da agência: o webapp pode manter o texto técnico, trocando nomes de classe PHP por nomes estáveis (adaptação 14). — fonte: app/Services/Publishing/PublishLogger.php:37-55, 75; resources/views/livewire/integrations/integration-health.blade.php:104-106
  - **No webapp:** o histórico mostra o texto técnico de `publish_logs.error`, com nomes estáveis no lugar das classes PHP (`tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído"; `tests/integration/instagram/client.test.ts`: "reparte o prazo e falha como rede quando acaba; o cliente original continua sem orçamento").
- [x] INSTAGRAM-391 — O histórico por conta segue a conta **atual** de cada post (`posts.social_account_id`), não a usada na chamada: post que trocou de conta leva os logs antigos para a conta nova e eles somem do histórico da antiga. — fonte: app/Livewire/Integrations/IntegrationHealth.php:81-87
  - **No webapp:** mesma regra: o histórico segue `posts.social_account_id` (`tests/integration/instagram/pages.test.ts`: "no máximo 20 chamadas da conta, mais recentes primeiro, sem as de outra conta nem de post excluído").
- [x] INSTAGRAM-392 — Arredondamento no webapp: `Math.round` do JavaScript difere do `round` do PHP em meios negativos (`Math.round(-0.5)` = −0 e `Math.round(-1.5)` = −1; no PHP, −1 e −2 — conferido com Node 22 e PHP), o que muda "0 dia(s)" × "vencido há 1 dia(s)" de INSTAGRAM-360. Usar arredondamento simétrico (`Math.sign(x) * Math.round(Math.abs(x))`) e nunca mostrar "−0". — fonte: app/Models/SocialAccount.php:135-142; resources/views/livewire/integrations/integration-health.blade.php:46-55
  - **No webapp:** arredondamento simétrico, sem "−0" (`tests/unit/instagram/integration-rules.test.ts`: "diferença com sinal arredondada como o round do PHP (meio para longe do zero)"; `tests/integration/instagram/pages.test.ts`: "token com menos de 7 dias ganha destaque em âmbar; meio dia negativo arredonda como o PHP").

### Avisos e webhook

- [x] INSTAGRAM-393 — Conteúdo dos avisos montado na entrega (mesma regra de APROVACAO-292): `PostPublished`, `PostPublishFailed`, `PostRescheduledByQuota` e `SocialAccountExpired` vão para a fila com o model (`Post` ou `SocialAccount`) por id e são recarregados no worker; `scheduled_at` (inclusive o "reagendado para" do adiamento), `publish_attempts` (`tentativas`), permalink, `published_at` e handle saem como estão **no momento da entrega**; só o motivo, a etapa, o horário anterior e o limite da cota são fixados no disparo. As relações carregadas no disparo (`client`, `socialAccount`, `author`) voltam com os escopos (soft delete), daí as quebras de cliente arquivado (INSTAGRAM-235, INSTAGRAM-364). No webapp, o payload do job de e-mail leva os valores do momento do evento. — fonte: app/Notifications/PostPublished.php:18-53; app/Notifications/PostPublishFailed.php:22-64; app/Notifications/PostRescheduledByQuota.php:23-65; app/Notifications/SocialAccountExpired.php:21-58
  - **No webapp:** divergência intencional (ARQUITETURA §23, "E-mails das Fases C e D"): o aviso grava a linha em `notifications` e monta os dados do e-mail **no momento do evento** (data, permalink, tentativas, conta), e o worker só renderiza; o post mudar entre o aviso e a entrega não muda o texto (`tests/integration/notifications/notify.test.ts`: "o conteúdo do e-mail é o do momento do aviso…"). Só o anexo do relatório é conferido na entrega. Os disparos são das Fases C e D.
- [x] INSTAGRAM-394 — O processamento do webhook ignora o campo `object` (evento com `object` diferente de "instagram" é registrado igual) e `entry.time`; o `valor` inteiro — texto do comentário, `from.username` e id de terceiros — vai para o log e para `activity_log.properties`, e fica pela retenção da auditoria (365 dias). — fonte: app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:37-73; config/activitylog.php:16; tests/Fixtures/instagram/webhook_comments.json
  - **No webapp:** mesmo comportamento: `object` e `entry.time` são ignorados e o `valor` vai para o log e para a auditoria; o job some do Redis ao terminar (`tests/integration/instagram/webhook.test.ts`: "registra o evento no log e na auditoria ligado à conta (CLIENTES-263)", "conta desconhecida: registra sem alvo; sem changes vira "desconhecido"; sem entry não registra nada", "assinado: enfileira o job e responde na hora 200 "EVENT_RECEIVED" em texto puro").
