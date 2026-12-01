# Paridade — mídia e nuvem (biblioteca, regras da plataforma, ponte, Google Drive e OneDrive)

> Critério de aceite da reescrita do subsistema **biblioteca de mídia, pastas,
> duplicata por checksum, derivados WebP, entrega autenticada, regras de mídia
> da plataforma, ponte de mídia pública e integrações Google Drive/OneDrive**.
> Fonte de verdade: o Laravel na raiz do repositório. Todos os caminhos em
> "fonte" são relativos à raiz do repositório (a partir de `webapp/`, prefixe
> `../`). Cada item só deve ser marcado quando houver código **e** teste no
> webapp que o demonstrem. Textos entre aspas são copiados do código; `{x}`
> indica valor interpolado. Itens marcados "comportamento do framework" vêm do
> Laravel/Livewire (a pasta `vendor/` não está versionada). Itens que descrevem
> algo que só existe por causa da hospedagem compartilhada estão listados de
> novo, com o destino no webapp, em "Adaptações para a VPS".

## Visão geral

Cada cliente tem uma **biblioteca de mídia** (`/painel/biblioteca`) onde a
equipe envia imagens e vídeos (JPEG, PNG, WebP, GIF, MP4, MOV), validados pelo
**MIME real** lido do conteúdo, nunca pela extensão. O original fica no disco
privado (`clients/{id}/midia/{ULID}-{nome-seguro}`), fora do webroot; o sistema
gera **miniatura (320 px) e preview (1080 px) em WebP** e grava o SHA-256 do
arquivo: um arquivo idêntico enviado de novo para o mesmo cliente **não ocupa
disco duas vezes** — o asset existente é devolvido. Toda imagem da interface
passa por rotas autenticadas (`/midia/{ulid}/miniatura|preview|original`) que
checam a policy: mídia de outro cliente responde **403**. Mídia em uso por um
post não pode ser excluída. Os clientes podem ter **Google Drive** (escopo
`drive.file`, escolha pelo **Google Picker** no navegador com token entregue
pelo servidor) e **OneDrive** (Microsoft Graph, navegação de pastas no
servidor, tenant `common`) conectados por OAuth; tokens ficam cifrados, o
consentimento é auditado e a renovação diária avisa os gestores quando o acesso
é perdido. Importar da nuvem grava só a **referência** (provedor + id do
arquivo + conexão), o MIME real, o checksum e os derivados — o original é
apagado e só volta a ser baixado na hora de publicar. As **regras de mídia do
Instagram** (tipo, 8 MB/100 MB, largura mínima 320 px, proporção 4:5 a 1.91:1,
duração por tipo de post, 9:16 recomendado para Reel/Story) reprovam no
composer, não no job. Na publicação, a **ponte de mídia pública** obtém o
original (disco ou nuvem), confere o MIME real contra a allowlist da Meta
(JPEG, PNG, MP4, MOV) e expõe uma URL HTTPS temporária (6 h) com nome
imprevisível; no Laravel isso é uma **cópia** em `public_html/media-tmp`
expurgada pelo cron — no webapp vira **URL assinada `/m/<token>`**. Qualquer
falha da ponte é **erro permanente** de publicação, com mensagem que diz o que
aconteceu e o que fazer.

## Regras de negócio

### Modelo de dados e enums

- [ ] MIDIA-001 — Tabela `media_assets`: `id`, `ulid` (único), `client_id` (FK `clients`, cascade), `uploaded_by` (FK `users`, null on delete), `folder_id` (FK `media_folders`, null on delete), `source` (string 20, padrão `upload`), `external_file_id` (string, nulo), `external_account_id` (FK `cloud_connections`, null on delete), `filename`, `mime_type` (string 128, nulo), `size_bytes` (bigint, nulo), `width`, `height`, `duration_ms` (int, nulos), `checksum` (string 64, nulo), `local_path`, `local_thumb_path`, `local_preview_path`, `public_temp_path` (nulos), `public_temp_expires_at` (timestamp nulo, indexado), `tags` (json nulo), timestamps e `deleted_at` (soft delete). Índices `(client_id, created_at)` e `(client_id, checksum)` — **não** único. — fonte: database/migrations/2026_09_14_190300_create_media_tables.php:41-71; app/Models/MediaAsset.php:26
- [ ] MIDIA-002 — Casts de `media_assets`: `source` → enum `MediaSource`, `tags` → array, `public_temp_expires_at` → datetime, `size_bytes`/`width`/`height`/`duration_ms` → inteiro. — fonte: app/Models/MediaAsset.php:50-61
- [ ] MIDIA-003 — Tabela `media_folders`: `id`, `ulid` (único), `client_id` (FK cascade), `parent_id` (FK para a própria tabela, cascade), `name`, `path`, timestamps; índice `(client_id, parent_id)`. Relações `parent`, `children`, `assets` (por `folder_id`). — fonte: database/migrations/2026_09_14_190300_create_media_tables.php:29-39; app/Models/MediaFolder.php:24-39
- [ ] MIDIA-004 — Tabela `cloud_connections`: `id`, `ulid` (único), `client_id` (FK **nulável**, cascade — comentário: "Conexão pode ser da agência"), `user_id` (FK obrigatória, cascade), `provider` (string 20), `account_id`, `account_email`, `account_name`, `access_token` e `refresh_token` (text, nulos), `token_expires_at`, `token_refreshed_at`, `root_folder_id`, `scopes` (json), `status` (string 16, padrão `connected`), `last_error` (text), `consent_given_at`, `consent_given_by` (FK `users`, null on delete), timestamps. Índices `(client_id, provider)` e `(provider, account_id)`; sem índice único por conta (a unicidade é feita no código). — fonte: database/migrations/2026_09_14_190300_create_media_tables.php:11-27; database/migrations/2026_09_22_100000_add_identity_and_consent_to_cloud_connections_table.php:17-27
- [ ] MIDIA-005 — Tabela `post_media`: `post_id` (FK cascade), `media_asset_id` (FK cascade), `position` (tinyint, padrão 0), `alt_text`, `thumbnail_offset_ms`, `cover_path`, timestamps; único `(post_id, position)`. `MediaAsset::posts()` expõe esses campos do pivot. — fonte: database/migrations/2026_09_14_190400_create_posts_table.php:51-62; app/Models/MediaAsset.php:78-83
- [ ] MIDIA-006 — Enum `MediaSource`: `upload` ("Upload"), `google_drive` ("Google Drive"), `onedrive` ("OneDrive"), `url` ("URL externa"); `isExternal()` = tudo que não é `upload`. — fonte: app/Support/Enums/MediaSource.php:9-28
- [ ] MIDIA-007 — Enum `CloudProvider`: `google_drive` (rótulo "Google Drive", slug de URL `google`, chave de config `google`, origem `MediaSource::GoogleDrive`) e `onedrive` (rótulo "OneDrive", slug `microsoft`, chave `microsoft`, origem `MediaSource::OneDrive`); `fromSlug()` devolve nulo para slug desconhecido. — fonte: app/Support/Enums/CloudProvider.php:9-56
- [ ] MIDIA-008 — Enum `ConnectionStatus`: `connected` ("Conectada"), `expired` ("Token expirado"), `revoked` ("Acesso revogado"), `error` ("Com erro"); só `connected` é saudável; semáforo `green`/`amber` (expired)/`red` (revoked, error). — fonte: app/Support/Enums/ConnectionStatus.php:9-37
- [ ] MIDIA-009 — `CloudConnection`: `access_token` e `refresh_token` cifrados (cast `encrypted`) e em `$hidden` (nunca serializados); `scopes` array; `token_expires_at`, `token_refreshed_at`, `consent_given_at` datetime. `token_refreshed_at`, `consent_given_at` e `consent_given_by` ficam fora do `$fillable` (gravados com `forceFill`). — fonte: app/Models/CloudConnection.php:44-74
- [ ] MIDIA-010 — `CloudConnection` é auditada (log `CloudConnection`, só campos alterados, sem log vazio) nas colunas `provider`, `account_email`, `account_name`, `status`, `token_expires_at`, `root_folder_id` — tokens jamais entram. — fonte: app/Models/CloudConnection.php:34-42; app/Models/Concerns/Auditable.php:21-28
- [ ] MIDIA-011 — `needsReconnection()` = status diferente de `connected` (ou nulo); `isTokenExpiring(margem)` = `token_expires_at` nulo **ou** ≤ agora + margem; `label()` = `account_email` ?? `account_name` ?? rótulo do provedor. — fonte: app/Models/CloudConnection.php:96-111
- [ ] MIDIA-012 — `CloudConnection::mediaAssets()` = assets com `external_account_id` = id da conexão; `MediaAsset::cloudConnection()` é o inverso. — fonte: app/Models/CloudConnection.php:81-84; app/Models/MediaAsset.php:73-76
- [ ] MIDIA-013 — `MediaAsset::isVideo()`/`isImage()` pelo prefixo `video/`/`image/` do `mime_type`; `aspectRatio()` = `round(width / height, 4)`, nulo se faltar largura ou altura. — fonte: app/Models/MediaAsset.php:85-102
- [ ] MIDIA-014 — `humanSize()`: "—" sem tamanho; ≥ 1.048.576 bytes → MB com 1 casa e vírgula decimal (ex.: "1,1 MB"); abaixo → KB sem casas (ex.: "47 KB"). `dimensionsLabel()` = "{largura}×{altura}" ou "—". — fonte: app/Models/MediaAsset.php:115-129
- [ ] MIDIA-015 — URLs de imagem da interface sempre pela rota autenticada: `thumbUrl()` → `/midia/{ulid}/miniatura`, `previewUrl()` → `/midia/{ulid}/preview`. — fonte: app/Models/MediaAsset.php:104-113; routes/web.php:222-226
- [ ] MIDIA-016 — DTO `CloudFile` (`id`, `name`, `mimeType`, `sizeBytes`, `isFolder`, `modifiedAt`, `thumbnailUrl`): `isMedia()` = MIME começa com `image/` ou `video/`. DTOs `CloudProfile` (`id`, `email`, `name`) e `CloudTokens` (`accessToken`, `expiresAt`, `refreshToken` nulável, `scopes`). — fonte: app/Support/DataObjects/CloudFile.php:12-36; app/Support/DataObjects/CloudProfile.php:10-14; app/Support/DataObjects/CloudTokens.php:12-19
- [ ] MIDIA-017 — `MediaValidationResult`: lista de erros (bloqueiam) e de avisos (só informam); `passes()` = sem erros; `merge()` concatena erros e avisos; `firstError()`. — fonte: app/Support/DataObjects/MediaValidationResult.php:17-43

### Upload para a biblioteca

- [ ] MIDIA-018 — Tipos aceitos no upload e no import (`MIMES_ACEITOS`): `image/jpeg`, `image/png`, `image/webp`, `image/gif`, `video/mp4`, `video/quicktime`. — fonte: app/Actions/Media/StoreUploadedMedia.php:26-29
- [ ] MIDIA-019 — O tipo é o **MIME real** do conteúdo (finfo `FILEINFO_MIME_TYPE`); a extensão e o rótulo enviados pelo navegador não contam. Só se o finfo não estiver disponível usa o MIME que o framework detecta do arquivo. — fonte: app/Actions/Media/StoreUploadedMedia.php:48-56; app/Services/Media/MediaProcessor.php:35-47
- [ ] MIDIA-020 — Ordem do caso de uso: (1) caminho temporário legível; (2) MIME real contra a allowlist; (3) SHA-256 do conteúdo; (4) duplicata no cliente → devolve a existente e para; (5) nome seguro e dimensões; (6) grava no disco privado; (7) cria o registro; (8) gera derivados com o ULID; (9) grava os caminhos dos derivados. — fonte: app/Actions/Media/StoreUploadedMedia.php:42-107
- [ ] MIDIA-021 — Duplicata por checksum: mesmo `client_id` + mesmo `checksum` entre os assets **não excluídos** → devolve o asset existente sem gravar arquivo nem criar registro, e sem mensagem (o nome novo é descartado). Checksum nulo (falha ao ler) → não procura duplicata. A busca é por cliente: o mesmo arquivo em outro cliente vira outro asset. — fonte: app/Services/Media/MediaProcessor.php:117-128; app/Actions/Media/StoreUploadedMedia.php:58-64
- [ ] MIDIA-022 — Nome seguro no disco: nome original sem a extensão → transliterado para ASCII → slug com `-` → cortado em 60 caracteres; vazio vira `arquivo`; acrescenta `-` + 8 caracteres aleatórios + `.` + extensão original em minúsculas (sem extensão → `bin`). — fonte: app/Services/Media/MediaProcessor.php:102-115
- [ ] MIDIA-023 — Caminho do original: disco `local` (privado), `clients/{client_id}/midia/{ULID novo}-{nome seguro}`. Nada sob `public/`. — fonte: app/Actions/Media/StoreUploadedMedia.php:69-73; tests/Feature/Media/MediaLibraryTest.php:65-70
- [ ] MIDIA-024 — Campos gravados no upload: `source` = `upload`; `filename` = nome original enviado (sem sanitizar, é o que aparece na tela); `mime_type` = MIME real; `size_bytes` = tamanho do upload; `width`/`height` = dimensões lidas do arquivo, senão as recebidas como parâmetro; `duration_ms` = parâmetro; `uploaded_by` = parâmetro ou usuário logado; `folder_id`; `checksum`; `local_path`. — fonte: app/Actions/Media/StoreUploadedMedia.php:79-92
- [ ] MIDIA-025 — Dimensões só para imagem (leitura do cabeçalho com `getimagesize`); vídeo fica sem dimensões e sem duração no Laravel (o caso de uso aceita `width`, `height` e `durationMs` vindos do navegador, mas a biblioteca não os envia). — fonte: app/Services/Media/MediaProcessor.php:49-60; app/Actions/Media/StoreUploadedMedia.php:38-40; app/Livewire/Media/MediaLibrary.php:72
- [ ] MIDIA-026 — Derivados WebP: miniatura com largura máxima **320 px**, qualidade **72**; preview com largura máxima **1080 px**, qualidade **82**; redução proporcional que **nunca amplia** (`scaleDown`). Gravados em `clients/{client_id}/derivados/{ulid}-thumb.webp` e `clients/{client_id}/derivados/{ulid}-preview.webp`. — fonte: app/Services/Media/MediaProcessor.php:23-25, 75-100
- [ ] MIDIA-027 — Os derivados são nomeados pelo `ulid` do asset, então só são gerados depois que o registro existe; os caminhos entram com `forceFill` + `save`. — fonte: app/Actions/Media/StoreUploadedMedia.php:94-105
- [ ] MIDIA-028 — Arquivo que a biblioteca de imagem não abre (vídeo, formato não suportado) segue **sem derivados**, sem erro: `local_thumb_path` e `local_preview_path` ficam nulos. — fonte: app/Services/Media/MediaProcessor.php:79-84

### Biblioteca: página, listagem, busca, seleção, pastas e exclusão

- [ ] MIDIA-029 — `GET /painel/biblioteca` (middleware `auth` + `agency`, menu "Biblioteca"): autoriza `viewAny` em MediaAsset (`media.view`); lista os clientes que o usuário alcança, por nome; sem nenhum → redireciona para `/painel/clientes` com erro no campo `client`; com `?cliente={ulid}` abre esse cliente (se não estiver na lista → 404); sem parâmetro abre o primeiro. — fonte: app/Http/Controllers/Agency/MediaController.php:16-34; routes/web.php:153; resources/views/layouts/app.blade.php:8
- [ ] MIDIA-030 — Listagem: só assets do cliente aberto (`client_id`), mais recentes primeiro (`created_at` desc), **24 por página**; filtro de pasta quando `folderId` não é nulo; busca por trecho do `filename` (`LIKE %termo%`); tipo `imagem` → MIME `image/%`, `video` → `video/%`, `todos` → sem filtro. Excluídos (soft delete) não aparecem. — fonte: app/Livewire/Media/MediaLibrary.php:127-138
- [ ] MIDIA-031 — Mudar o texto da busca volta para a página 1; mudar o filtro de tipo **não** volta (comportamento atual). — fonte: app/Livewire/Media/MediaLibrary.php:122-125
- [ ] MIDIA-032 — Envio múltiplo: autoriza `create` em MediaAsset (`media.upload`) antes de processar; cada arquivo passa pelo caso de uso de upload de forma independente — falha de um vira mensagem no campo `uploads` e os demais continuam; no fim a fila de uploads é limpa, a grade é recarregada e volta para a página 1. Os arquivos entram na pasta `folderId` atual. — fonte: app/Livewire/Media/MediaLibrary.php:64-81
- [ ] MIDIA-033 — Modo seleção (`picker = true`, usado pelo composer): recebe os ids já escolhidos (`selected`); clicar numa mídia alterna a seleção e emite o evento `midia-selecionada` com `mediaId`; o botão "excluir" não aparece nesse modo. — fonte: app/Livewire/Media/MediaLibrary.php:34-38, 83-95; resources/views/livewire/media/media-library.blade.php:50-52, 70-76
- [ ] MIDIA-034 — Ao receber `midia-importada` (vindo do seletor de nuvem), a biblioteca recarrega a grade, volta para a página 1 e, no modo seleção, já marca a mídia importada se ainda não estiver marcada. — fonte: app/Livewire/Media/MediaLibrary.php:97-107
- [ ] MIDIA-035 (corrigido) — Excluir pela biblioteca: carrega o asset pelo id **dentro do escopo de tenant**, que restringe aos clientes que o usuário **alcança** — não ao cliente aberto na biblioteca (owner/admin alcançam todos) — e autoriza `delete` (`media.delete` + alcança o cliente do asset); asset de cliente que o usuário não alcança → não encontrado; erro de regra vira mensagem no campo `uploads`. — fonte: app/Livewire/Media/MediaLibrary.php:109-120
- [ ] MIDIA-036 — Regra de exclusão: conta os posts (não excluídos) que usam a mídia via `post_media`; se > 0, recusa com mensagem; senão apaga do disco `local_path`, `local_thumb_path` e `local_preview_path` (os que não são nulos) e faz **soft delete** do registro. — fonte: app/Actions/Media/DeleteMediaAsset.php:13-34
- [ ] MIDIA-037 — Pastas: existe o modelo `media_folders` (hierárquico por `parent_id`, com `path`) e policy própria; a biblioteca calcula as pastas-raiz do cliente por nome e filtra/grava por `folderId` (upload e import entram na pasta atual), mas **não há tela para criar, renomear, navegar ou mover pastas** — `folderId` fica sempre nulo pela interface atual. — fonte: app/Models/MediaFolder.php:15-40; app/Livewire/Media/MediaLibrary.php:46, 55-62, 72, 132; resources/views/livewire/media/media-library.blade.php:1-83
- [ ] MIDIA-038 — No composer, o botão "Escolher da biblioteca"/"Fechar biblioteca" abre a biblioteca em modo seleção com `selected` = mídias já escolhidas no post; o contador mostra "{escolhidas}/{máximo do tipo}". — fonte: resources/views/livewire/posts/post-composer.blade.php:70-72, 96-104

### Regras de mídia da plataforma (validação no composer)

- [ ] MIDIA-039 — Constantes: imagem até **8 MB** (8×1024×1024 bytes); vídeo até **100 MB**; largura mínima **320 px**; proporção do feed de **0,8 (4:5) a 1,91 (1.91:1)**; Reel até **90 s**; Story até **60 s**; vídeo de feed de **3 s** a **3600 s**; imagem só `image/jpeg` e `image/png`; vídeo só `video/mp4` e `video/quicktime`. — fonte: app/Services/Media/PlatformMediaValidator.php:21-44
- [ ] MIDIA-040 — Regras de vídeo se o MIME começa com `video/`; **qualquer outro caso** (inclusive MIME nulo) segue as regras de imagem. — fonte: app/Services/Media/PlatformMediaValidator.php:46-51
- [ ] MIDIA-041 — Imagem: MIME preenchido e fora de JPEG/PNG → erro (WebP e GIF são aceitos na biblioteca, mas reprovados aqui). — fonte: app/Services/Media/PlatformMediaValidator.php:92-94
- [ ] MIDIA-042 — Imagem: `size_bytes` > 8 MB → erro com o tamanho em MB. — fonte: app/Services/Media/PlatformMediaValidator.php:96-98
- [ ] MIDIA-043 — Imagem: `width` < 320 → erro. — fonte: app/Services/Media/PlatformMediaValidator.php:100-102
- [ ] MIDIA-044 — Imagem fora de Story: proporção < 0,8 ou > 1,91 → erro (ex.: 9:16 no feed ou no carrossel é reprovado). Story não tem essa checagem. — fonte: app/Services/Media/PlatformMediaValidator.php:104-114
- [ ] MIDIA-045 — Imagem em Story com proporção a mais de 0,05 de 9:16 (0,5625) → **aviso** (não bloqueia). — fonte: app/Services/Media/PlatformMediaValidator.php:116-118
- [ ] MIDIA-046 — Vídeo: MIME preenchido e fora de MP4/MOV → erro. — fonte: app/Services/Media/PlatformMediaValidator.php:129-131
- [ ] MIDIA-047 — Vídeo: `size_bytes` > 100 MB → erro. — fonte: app/Services/Media/PlatformMediaValidator.php:133-135
- [ ] MIDIA-048 — Vídeo com duração conhecida: limite por tipo de post — Reel 90 s, Story 60 s, qualquer outro tipo (vídeo de feed, carrossel, imagem de feed) 3600 s; acima → erro com a duração em segundos inteiros e o rótulo do tipo. — fonte: app/Services/Media/PlatformMediaValidator.php:137-148
- [ ] MIDIA-049 — Vídeo de feed (`FeedVideo`) com menos de 3 s → erro (a regra não vale para carrossel). — fonte: app/Services/Media/PlatformMediaValidator.php:150-152
- [ ] MIDIA-050 — Vídeo em Reel ou Story com proporção a mais de 0,05 de 9:16 → **aviso**. — fonte: app/Services/Media/PlatformMediaValidator.php:155-160
- [ ] MIDIA-051 — Campo ausente pula a regra correspondente: sem `mime_type`, sem `size_bytes`, sem `width`, sem proporção (falta largura ou altura) ou sem `duration_ms`, a checagem não acontece. — fonte: app/Services/Media/PlatformMediaValidator.php:92, 96, 100, 104-106, 137-139, 155-157
- [ ] MIDIA-052 — Proporção em texto: 1,0 → "1:1", 0,8 → "4:5", 0,5625 → "9:16", 1,7778 → "16:9", 1,91 → "1.91:1", 0,75 → "3:4" (tolerância < 0,02); outra → "{proporção com 2 casas e vírgula}:1" (ex.: 1920×600 → "3,20:1"). — fonte: app/Services/Media/PlatformMediaValidator.php:170-182
- [ ] MIDIA-053 — Tamanho em mensagem: `{bytes/1048576}` com 1 casa e vírgula decimal + " MB" (ex.: "12,0 MB"). — fonte: app/Services/Media/PlatformMediaValidator.php:165-168
- [ ] MIDIA-054 — `forPost()` (post inteiro) existe: sem mídia → erro único e para; mais itens que o máximo do tipo → erro; Story com conta que não publica Stories → erro; depois valida cada mídia. **Nenhum código chama `forPost()`** — o composer refaz as checagens com textos próprios. — fonte: app/Services/Media/PlatformMediaValidator.php:53-84
- [ ] MIDIA-055 — No composer, os erros de `forAsset()` de cada mídia escolhida entram na lista "Resolva antes de enviar para aprovação" (bloqueia o envio) e os avisos aparecem como alertas informativos. — fonte: app/Livewire/Posts/PostComposer.php:248-267, 345; resources/views/livewire/posts/post-composer.blade.php:9-21
- [ ] MIDIA-056 — Quantidade de mídia por tipo: carrossel de `carousel_min_items` = **2** a `carousel_max_items` = **10**; os demais tipos aceitam exatamente 1. No composer, adicionar além do máximo é recusado no campo `media`; menos que o mínimo, nenhuma mídia ou mais que o máximo bloqueiam o envio. — fonte: config/agency.php:77-85; app/Support/Enums/PostType.php:26-35; app/Livewire/Posts/PostComposer.php:200-210, 272-294

### Conexão com Google Drive e OneDrive (OAuth)

- [ ] MIDIA-057 — `GET /painel/integracoes/nuvem/{provider}/conectar/{client}` (`auth` + `agency`; `provider` só `google` ou `microsoft`, senão 404): ordem — provedor válido; `view` no cliente; `create` em CloudConnection (`integrations.manage`); credenciais configuradas; gera o `state`; redireciona para o provedor. — fonte: routes/web.php:170-173; app/Http/Controllers/Integrations/CloudOAuthController.php:42-71
- [ ] MIDIA-058 — Provedor "configurado" = `client_id`, `client_secret` e `redirect_uri` preenchidos (a API key do Google não entra na checagem). Sem isso, volta para a página do cliente com erro no campo `cloud` dizendo quais variáveis preencher. — fonte: app/Services/Integrations/Cloud/AbstractCloudClient.php:30-35; app/Http/Controllers/Integrations/CloudOAuthController.php:51-59
- [ ] MIDIA-059 — `state` = 40 caracteres aleatórios, guardado na sessão sob a chave `cloud_oauth` junto com `provider` (valor do enum), `client_id` e `expires_at` = agora + **15 minutos** (timestamp). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:33-35, 61-68
- [ ] MIDIA-060 — Callback `GET /oauth/{google|microsoft}/callback` (`auth` + `agency`, caminho fixo cadastrado nos consoles): retira (`pull`, uso único) o pedido da sessão e exige — pedido existente, `state` da query igual ao guardado (comparação em tempo constante), mesmo provedor e não expirado; qualquer falha → **403** antes de chamar qualquer API. — fonte: routes/web.php:206-211; app/Http/Controllers/Integrations/CloudOAuthController.php:73-88
- [ ] MIDIA-061 — Depois do `state`, o cliente é recarregado pelo `client_id` da sessão **sem escopo de tenant** e a autorização é refeita (`view` no cliente + `create` em CloudConnection); todos os retornos seguintes voltam para a página do cliente. — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:90-97
- [ ] MIDIA-062 (corrigido) — Query com `error` (pessoa cancelou/negou) → erro no campo `cloud` com o motivo (`error_description` ou, se vazio, `error`), limitado por `Str::limit(…, 160)`: acima de 160 caracteres é cortado e ganha "..." no fim. Sem `code` → erro no campo `cloud`. — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:99-113
- [ ] MIDIA-063 — Com `code`: troca o código por tokens, busca o perfil da conta (id, e-mail, nome) e persiste; `CloudApiException` em qualquer etapa → erro no campo `cloud` com a mensagem acionável, nunca 500; nada é gravado. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:36-43; app/Http/Controllers/Integrations/CloudOAuthController.php:115-119
- [ ] MIDIA-064 — Persistência em transação: procura (sem escopo) a conexão por `client_id` + `provider` + `account_id` (id da conta no provedor); existe → atualiza (reconexão), senão cria. Os assets já importados continuam ligados ao mesmo registro. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:45-59
- [ ] MIDIA-065 — Campos gravados: `user_id` = quem consentiu (ou o anterior), `account_email`, `account_name`, `access_token`, `refresh_token` = o novo **ou o anterior se o provedor não devolveu outro**, `token_expires_at`, `scopes`, `status` = `connected`, `last_error` = nulo; e por `forceFill`: `token_refreshed_at` = agora, `consent_given_at` = agora, `consent_given_by` = quem consentiu. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:61-83
- [ ] MIDIA-066 — Auditoria do consentimento: log `CloudConnection`, evento `consent`, alvo = conexão, autor = quem consentiu, propriedades `provedor`, `conta` (label), `escopos` e `token` **mascarado**, descrição "Conexão de nuvem autorizada pelo usuário". — fonte: app/Actions/Integrations/ConnectCloudAccount.php:85-95
- [ ] MIDIA-067 — Sucesso: redireciona para a página do cliente com mensagem de status (provedor, nome do cliente, label da conta). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:121-126
- [ ] MIDIA-068 — A mesma conta do provedor pode servir a mais de um cliente (a unicidade inclui `client_id`): cada cliente tem o seu registro e os seus tokens. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:20-27, 48-53

### Tokens da nuvem

- [ ] MIDIA-069 — Access token válido: devolve o guardado se não for vazio e não vencer em menos de **300 s**; senão renova pelo refresh token (sem `token_expires_at` conta como vencendo). — fonte: app/Services/Integrations/Cloud/CloudTokenManager.php:20-35
- [ ] MIDIA-070 — Renovação sem refresh token: marca `status = expired` e `last_error` com instrução de reconectar, e lança `CloudApiException` ("Conexão sem refresh token", código `invalid_grant`, ou seja, autorização perdida). — fonte: app/Services/Integrations/Cloud/CloudTokenManager.php:40-49
- [ ] MIDIA-071 — Renovação recusada com autorização perdida (classificação em MIDIA-239): marca `status = expired`, `last_error` = mensagem acionável, registra log de erro e relança; outras falhas (rede, 5xx, 429) relançam **sem** mudar o status. — fonte: app/Services/Integrations/Cloud/CloudTokenManager.php:51-69
- [ ] MIDIA-072 — Renovação aceita: grava `access_token`, `refresh_token` (o novo, ou mantém o anterior), `token_expires_at`, `status = connected`, `last_error = null`, `token_refreshed_at = agora`; log informativo com o token mascarado e a nova expiração. — fonte: app/Services/Integrations/Cloud/CloudTokenManager.php:71-88
- [ ] MIDIA-073 — Leitura das respostas de token (Google e Microsoft): `access_token` obrigatório; `expires_in` ausente → 3600 s; `refresh_token` só se vier string; `scope` dividido por espaços (vazio → lista vazia). — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:163-174; app/Services/Integrations/Cloud/OneDriveClient.php:154-165

### Desconexão

- [ ] MIDIA-074 — `POST /painel/integracoes/nuvem/{connection}/desconectar`: autoriza `delete` na conexão (`integrations.manage` + alcança o cliente); apaga `access_token`, `refresh_token` e `token_expires_at`, grava `status = revoked` e `last_error` com instrução; os assets importados **continuam** na biblioteca (com miniatura) mas só publicam depois de reconectar. Não chama endpoint de revogação do provedor. — fonte: routes/web.php:174-175; app/Http/Controllers/Integrations/CloudOAuthController.php:129-139; app/Actions/Integrations/DisconnectCloudAccount.php:18-38
- [ ] MIDIA-075 — Auditoria da desconexão: log `CloudConnection`, evento `disconnect`, propriedades `provedor`, `conta`, `assets_afetados` (quantidade de assets da conexão), descrição "Conexão de nuvem desfeita". — fonte: app/Actions/Integrations/DisconnectCloudAccount.php:30-35
- [ ] MIDIA-076 — Retorno: página do cliente com status que informa quantos arquivos dependem da conexão (texto diferente quando é zero). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:133-138

### Token para o Google Picker

- [ ] MIDIA-077 — `GET /painel/integracoes/nuvem/{connection}/token`: autoriza `view` na conexão (`media.view` + alcança o cliente) e só então recusa com **404** conexão que não é Google Drive. É o **único** ponto em que um token sai do servidor. — fonte: routes/web.php:176-177; app/Http/Controllers/Integrations/CloudOAuthController.php:141-145
- [ ] MIDIA-078 — Conexão que precisa reconectar → **409** JSON `{"erro": last_error ?? texto padrão}`; renovação que falha → **409** JSON `{"erro": mensagem acionável}` (e, se a autorização foi perdida, a conexão fica `expired`). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:147-157
- [ ] MIDIA-079 — Sucesso → JSON `{access_token, expires_at (ISO 8601 da conexão recarregada), api_key (GOOGLE_API_KEY), app_id}` com cabeçalho `Cache-Control: no-store` (o framework acrescenta `private`). Token vencido é renovado antes. — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:159-168
- [ ] MIDIA-080 — `app_id` do Picker = número do projeto = trecho do `client_id` do Google antes do primeiro `-` (ex.: `123456789012-abc…` → `123456789012`). — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:36-40

### Importação de arquivo da nuvem

- [ ] MIDIA-081 — Conexão que precisa reconectar → recusa antes de qualquer chamada, com mensagem. — fonte: app/Actions/Media/ImportCloudFile.php:43-48
- [ ] MIDIA-082 — Obtém access token válido (renovando se preciso) e os metadados do arquivo no provedor **antes** de baixar. — fonte: app/Actions/Media/ImportCloudFile.php:50-55
- [ ] MIDIA-083 — Recusa antes de baixar: item que é pasta; item cujo MIME informado pelo provedor não é imagem nem vídeo; item com tamanho informado acima de `cloud_temp.max_bytes` = **100 MB** (tamanho desconhecido não é checado). — fonte: app/Actions/Media/ImportCloudFile.php:122-146; config/agency.php:68-69
- [ ] MIDIA-084 — Garante a pasta `clients/{client_id}/derivados` antes de qualquer gravação. — fonte: app/Actions/Media/ImportCloudFile.php:148-149
- [ ] MIDIA-085 — Já vinculado: se existe asset (não excluído) com o mesmo `client_id`, `external_account_id` = conexão e `external_file_id` = id do arquivo, devolve-o **sem baixar de novo**. — fonte: app/Actions/Media/ImportCloudFile.php:57-66
- [ ] MIDIA-086 — Baixa para a pasta temporária fora do webroot com chave `import-{ULID novo}` e a extensão do nome original; confere o **MIME real** do arquivo baixado (fallback: MIME do provedor) contra `MIMES_ACEITOS`. — fonte: app/Actions/Media/ImportCloudFile.php:68-81
- [ ] MIDIA-087 — Checksum SHA-256 do baixado; duplicata no cliente (qualquer origem, inclusive upload) → devolve a existente. — fonte: app/Actions/Media/ImportCloudFile.php:83-88
- [ ] MIDIA-088 — Cria o asset: `source` = `google_drive`/`onedrive`, `external_file_id`, `external_account_id` = id da conexão, `filename` = nome no provedor, `mime_type` = MIME real, `size_bytes` = tamanho do baixado (ou o informado), `width`/`height` lidos do arquivo, `checksum`, `local_path` = **nulo**, `uploaded_by` = parâmetro ou usuário logado, `folder_id`. — fonte: app/Actions/Media/ImportCloudFile.php:90-107
- [ ] MIDIA-089 — Gera miniatura e preview locais a partir do baixado e grava os caminhos; o original **não fica no servidor** — o temporário é apagado ao final, com sucesso ou erro (`finally`). — fonte: app/Actions/Media/ImportCloudFile.php:109-119

### Seletor de nuvem na biblioteca

- [ ] MIDIA-090 — Conexões do cliente aberto, ordenadas por provedor e e-mail; por provedor aparece "Escolher do {provedor}" se há conexão, senão "Conectar {provedor}" só para quem pode criar conexão. O seletor inteiro só aparece para quem tem `create` em MediaAsset. — fonte: app/Livewire/Media/CloudPicker.php:58-73; resources/views/livewire/media/cloud-picker.blade.php:10-26; resources/views/livewire/media/media-library.blade.php:30-34
- [ ] MIDIA-091 — Abrir um provedor: ignora valor desconhecido; autoriza `create` em MediaAsset; limpa erros e feedback; escolhe a primeira conexão saudável do provedor (senão a primeira); volta à raiz (trilha "Início"). — fonte: app/Livewire/Media/CloudPicker.php:75-91, 200-205
- [ ] MIDIA-092 — Fechar ou trocar de conta volta à raiz e limpa erros. — fonte: app/Livewire/Media/CloudPicker.php:93-105
- [ ] MIDIA-093 — Navegação: entrar numa pasta empilha `{id, nome}` na trilha; clicar num nível da trilha corta a trilha até ele e lista aquela pasta (nível 0 = raiz). — fonte: app/Livewire/Media/CloudPicker.php:107-119
- [ ] MIDIA-094 — Lista da pasta atual: vazia se não há conexão ou ela precisa reconectar; erro do provedor → mensagem acionável no campo `cloud` e lista vazia. No Google, com `drive.file`, só aparecem os arquivos que já foram escolhidos no Picker. — fonte: app/Livewire/Media/CloudPicker.php:121-140; app/Services/Integrations/Cloud/CloudStorageInterface.php:35-43
- [ ] MIDIA-095 — Importar (item da lista do OneDrive ou id escolhido no Picker): autoriza `create` em MediaAsset; sem conexão → mensagem; autoriza `view` na conexão; chama o caso de uso com a pasta atual da biblioteca e o usuário logado; `CloudApiException` → mensagem acionável; erro de regra → a mensagem dele; qualquer outro erro → reportado e mensagem genérica; sucesso → feedback verde, evento `midia-importada` com `mediaId` e lista recarregada. — fonte: app/Livewire/Media/CloudPicker.php:142-179
- [ ] MIDIA-096 — Google Picker no navegador: busca o token na rota de token (`Accept: application/json`, mesma origem); resposta não OK → mostra `erro` do JSON; carrega `https://apis.google.com/js/api.js` sob demanda (uma vez) e `gapi.load('picker')`; abre `DocsView(DOCS_IMAGES_AND_VIDEOS)` com pastas visíveis mas não selecionáveis, `setLocale('pt-BR')`, multisseleção, `setOAuthToken`, `setDeveloperKey(api_key)` e `setAppId(app_id)` quando presentes. — fonte: resources/js/app.js:34-51, 54-117
- [ ] MIDIA-097 — No Picker, só a ação `PICKED` conta: cada documento escolhido dispara um import com o `doc.id` (um por arquivo). — fonte: resources/js/app.js:99-105; resources/views/livewire/media/cloud-picker.blade.php:31-34

### Pasta temporária da nuvem

- [ ] MIDIA-098 — Raiz = `CLOUD_TEMP_PATH` (padrão `storage/app/cloud-tmp`, fora do webroot), criada com permissão 0750 quando falta; vazia → erro de configuração. Validade = `CLOUD_TEMP_TTL_HOURS` (padrão **2 h**, mínimo 1 h). — fonte: app/Services/Media/CloudTempStore.php:19-25, 81-95; config/agency.php:65-70
- [ ] MIDIA-099 — Nome do temporário: `{chave sanitizada para [A-Za-z0-9_-]}.{extensão}`, com a extensão do nome original em minúsculas se casar `^[a-z0-9]{1,5}$`, senão `bin`. — fonte: app/Services/Media/CloudTempStore.php:27-30
- [ ] MIDIA-100 — Reaproveitamento: existe arquivo com prefixo `{chave}.` modificado há menos que a validade → devolve o caminho. — fonte: app/Services/Media/CloudTempStore.php:34-51
- [ ] MIDIA-101 — Apagar um temporário só vale para arquivo que está dentro da raiz (confere o caminho real). — fonte: app/Services/Media/CloudTempStore.php:53-58
- [ ] MIDIA-102 — Expurgo: apaga os arquivos da raiz com modificação ≤ agora − validade e devolve quantos saíram (raiz inexistente → 0). — fonte: app/Services/Media/CloudTempStore.php:61-79

### Entrega autenticada de mídia

- [ ] MIDIA-103 — Rotas `GET /midia/{asset}/miniatura`, `/midia/{asset}/preview`, `/midia/{asset}/original` (só middleware `auth`, valem para painel e portal); `{asset}` é o `ulid`, resolvido **sem** escopo de tenant (soft-deleted continua fora); ulid inexistente → 404. — fonte: routes/web.php:222-226; app/Providers/AppServiceProvider.php:131-144
- [ ] MIDIA-104 — As três ações autorizam `view` no asset (`media.view` + alcança o cliente) antes de tudo: mídia de outro cliente → **403**. — fonte: app/Http/Controllers/MediaController.php:20-40
- [ ] MIDIA-105 — Miniatura: serve `local_thumb_path`, ou `local_path` se não houver miniatura, sempre com `Content-Type: image/webp`. Preview: `local_preview_path` ?? `local_path`, `image/webp`. Original: `local_path` com o `mime_type` do asset (ou `application/octet-stream`). — fonte: app/Http/Controllers/MediaController.php:20-40
- [ ] MIDIA-106 — Resposta do disco privado com `Cache-Control: private, max-age=3600` e `X-Content-Type-Options: nosniff`; caminho nulo ou arquivo ausente no disco → 404. — fonte: app/Http/Controllers/MediaController.php:49-58

### Ponte de mídia pública (publicação)

- [ ] MIDIA-107 — Leitor de origem composto: `upload` → leitor do disco local; `google_drive`/`onedrive` → leitor da nuvem; outra origem (`url`) → erro "origem que ainda não pode ser publicada automaticamente". O leitor só devolve um caminho local legível; a ponte apenas lê e copia. — fonte: app/Providers/AppServiceProvider.php:49-54; app/Services/Media/CompositeSourceReader.php:12-47; app/Services/Media/Contracts/MediaSourceReader.php:10-31
- [ ] MIDIA-108 — Leitor de upload: `local_path` vazio ou arquivo inexistente no disco → erro "original não encontrado". — fonte: app/Services/Media/UploadSourceReader.php:24-37
- [ ] MIDIA-109 — Leitor da nuvem: reaproveita download recente da pasta temporária pela chave = `ulid` do asset (o job pode ser reexecutado sem baixar de novo). — fonte: app/Services/Media/CloudSourceReader.php:43-47
- [ ] MIDIA-110 — Leitor da nuvem: carrega a conexão por `external_account_id` sem escopo de tenant; conexão inexistente ou `external_file_id` nulo → erro "conexão não existe mais"; conexão que precisa reconectar → erro com o `last_error` da conexão. — fonte: app/Services/Media/CloudSourceReader.php:49-59
- [ ] MIDIA-111 — Leitor da nuvem: baixa para `{temp}/{ulid}.{ext}` com token válido (renovando se preciso); `CloudApiException` → apaga o parcial, log de aviso e erro "Não foi possível baixar…" com a mensagem acionável do provedor; arquivo ausente ou vazio → erro "original não encontrado". — fonte: app/Services/Media/CloudSourceReader.php:61-85
- [ ] MIDIA-112 — Ponte, reaproveitamento: se o asset já tem `public_temp_path` e `public_temp_expires_at` no futuro **e** o arquivo existe, devolve a mesma URL sem gravar de novo. Senão, sobras de cópia anterior são liberadas antes da nova. — fonte: app/Services/Media/PublicMediaBridge.php:55-64, 222-233
- [ ] MIDIA-113 — Ponte, allowlist da Meta pelo MIME real lido do original: `image/jpeg` → `.jpg`, `image/png` → `.png`, `video/mp4` → `.mp4`, `video/quicktime` → `.mov`; qualquer outro (inclusive WebP e GIF) → erro, nada gravado, colunas intactas. A extensão nunca vem do nome original. — fonte: app/Services/Media/PublicMediaBridge.php:35-41, 66-72
- [ ] MIDIA-114 — Ponte, cópia: caminho relativo `{ulid}/{32 hex aleatórios}.{ext}` dentro de `MEDIA_BRIDGE_PATH`; grava `public_temp_path` e `public_temp_expires_at` = agora + `MEDIA_BRIDGE_TTL_HOURS` (padrão **6 h**, mínimo 1 h). — fonte: app/Services/Media/PublicMediaBridge.php:74-88, 297-300; config/agency.php:51-55
- [ ] MIDIA-115 — Ponte, URL: `MEDIA_BRIDGE_URL` (sem barra final) + `/` + caminho relativo; base em `http://` é reescrita para `https://` (a Meta só baixa por HTTPS). — fonte: app/Services/Media/PublicMediaBridge.php:282-295
- [ ] MIDIA-116 — Ponte, liberar: apaga a pasta `{ulid}` (só se o nome for um ULID válido) e zera `public_temp_path`/`public_temp_expires_at`; chamar sem cópia não é erro. — fonte: app/Services/Media/PublicMediaBridge.php:94-104, 241-252
- [ ] MIDIA-117 — Ponte, expurgo: libera toda cópia com `public_temp_expires_at` ≤ agora, de **todos os clientes** (fora do escopo de tenant, mesmo com contexto restrito) e **inclusive assets excluídos**, em lotes de 100; devolve quantas. — fonte: app/Services/Media/PublicMediaBridge.php:106-124, 254-260; app/Models/MediaAsset.php:131-136
- [ ] MIDIA-118 — Ponte, varredura de órfãs: considera só subpastas cujo nome é ULID (regex Crockford, sem I/L/O/U, sem diferenciar maiúsculas); apaga as que não pertencem a asset com `public_temp_path` registrado; ignora arquivos e pastas com outro nome; pasta da ponte inexistente → 0. — fonte: app/Services/Media/PublicMediaBridge.php:131-178, 236-239
- [ ] MIDIA-119 — Ponte, proteção: recusa varrer se `MEDIA_BRIDGE_PATH` for a raiz do app, `public/`, `storage/` ou `storage/app`. — fonte: app/Services/Media/PublicMediaBridge.php:139-147
- [ ] MIDIA-120 — Ponte, diretório: criado (0755) quando falta, com um `.htaccess` igual ao versionado em `public/media-tmp/.htaccess` (ou uma cópia mínima embutida): sem listagem, nada executável, allowlist de extensões de mídia, `X-Robots-Tag: noindex, nofollow, noarchive`, `Cache-Control: private, max-age=600`. — fonte: app/Services/Media/PublicMediaBridge.php:180-199, 302-329; public/media-tmp/.htaccess:1-27
- [ ] MIDIA-121 — Uso na publicação: cada mídia do post (container único ou cada filho do carrossel) passa pela ponte e a URL vai para a Graph API (`image_url`/`video_url`); post sem mídia → falha permanente "O post não tem mídia anexada. Adicione a mídia e reagende.". — fonte: app/Services/Publishing/MediaContainerBuilder.php:30-60, 102-111
- [ ] MIDIA-122 — Liberação: após publicar com sucesso, e após falha quando o container não é reaproveitado, as cópias do post são liberadas — exceto mídia usada por outro post com status `publishing`. — fonte: app/Services/Publishing/MediaContainerBuilder.php:73-99; app/Jobs/Publishing/PublishContainerJob.php:89; app/Services/Publishing/PublishFailureHandler.php:93-95, 152-159
- [ ] MIDIA-123 — Toda falha da ponte (`MediaBridgeFailed`) é **erro permanente** de publicação (não tenta de novo) e a mensagem exibida/registrada no post é a da própria exceção. — fonte: app/Services/Publishing/PublishFailureHandler.php:118-127, 146-148; app/Support/Exceptions/MediaBridgeFailed.php:12-18

## Validações e mensagens

### Upload, biblioteca e exclusão

- [ ] MIDIA-124 — MIME fora da allowlist no upload: "Tipo de arquivo não aceito ({mime}). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV." (`{mime}` = detectado ou "desconhecido"), no campo `uploads`. — fonte: app/Actions/Media/StoreUploadedMedia.php:51-56; app/Livewire/Media/MediaLibrary.php:73-75
- [ ] MIDIA-125 — Arquivo temporário ilegível: "O arquivo enviado não pôde ser lido." — fonte: app/Actions/Media/StoreUploadedMedia.php:44-46
- [ ] MIDIA-126 — Falha ao gravar no disco: "Não foi possível gravar o arquivo. Verifique a permissão de storage/." — fonte: app/Actions/Media/StoreUploadedMedia.php:75-77
- [ ] MIDIA-127 — Mídia em uso: "Esta mídia está em {n} post. Remova-a deles antes de excluir." (n = 1) / "Esta mídia está em {n} posts. Remova-a deles antes de excluir." (n > 1), no campo `uploads`. — fonte: app/Actions/Media/DeleteMediaAsset.php:17-23; app/Livewire/Media/MediaLibrary.php:117-119
- [ ] MIDIA-128 — Biblioteca sem cliente atribuído: "Você precisa de ao menos um cliente atribuído para usar a biblioteca." (campo `client`, na lista de clientes). — fonte: app/Http/Controllers/Agency/MediaController.php:22-25
- [ ] MIDIA-129 — Confirmação de exclusão no navegador: "Excluir {filename}? Isto não pode ser desfeito." — fonte: resources/views/livewire/media/media-library.blade.php:71-75

### Regras da plataforma

- [ ] MIDIA-130 — "{arquivo}: o Instagram aceita apenas JPEG e PNG em imagens." — fonte: app/Services/Media/PlatformMediaValidator.php:93
- [ ] MIDIA-131 — "{arquivo}: {tamanho} — o limite para imagem é 8 MB." — fonte: app/Services/Media/PlatformMediaValidator.php:97
- [ ] MIDIA-132 — "{arquivo}: {largura}px de largura — o mínimo é 320px." — fonte: app/Services/Media/PlatformMediaValidator.php:101
- [ ] MIDIA-133 — "{arquivo}: proporção {fração} fora do aceito pelo feed (entre 4:5 e 1.91:1). Recorte antes de agendar." — fonte: app/Services/Media/PlatformMediaValidator.php:108-112
- [ ] MIDIA-134 — Aviso: "{arquivo}: Stories ficam melhores em 9:16; esta mídia está em {fração}." — fonte: app/Services/Media/PlatformMediaValidator.php:117
- [ ] MIDIA-135 — "{arquivo}: o Instagram aceita apenas MP4 e MOV em vídeo." — fonte: app/Services/Media/PlatformMediaValidator.php:130
- [ ] MIDIA-136 — "{arquivo}: {tamanho} — o limite para vídeo é 100 MB." — fonte: app/Services/Media/PlatformMediaValidator.php:134
- [ ] MIDIA-137 — "{arquivo}: {s}s de duração — o limite para {rótulo do tipo} é {limite}s." (ex.: "o limite para Reel é 90s", "o limite para Story é 60s"). — fonte: app/Services/Media/PlatformMediaValidator.php:146-148
- [ ] MIDIA-138 — "{arquivo}: {s}s — vídeo de feed precisa de ao menos 3s." — fonte: app/Services/Media/PlatformMediaValidator.php:150-152
- [ ] MIDIA-139 — Aviso: "{arquivo}: {rótulo do tipo} ficam melhores em 9:16; esta mídia está em {fração}." (rótulo "Reel" ou "Story"). — fonte: app/Services/Media/PlatformMediaValidator.php:157-160
- [ ] MIDIA-140 — `forPost()`: "Adicione ao menos uma mídia: o Instagram não publica post só com texto."; "{rótulo do tipo} aceita no máximo {n} {mídia|itens}." ("mídia" quando o máximo é 1); "Stories por API exigem conta Business. Esta conta é Creator — troque o tipo do post ou a conta." — fonte: app/Services/Media/PlatformMediaValidator.php:59-77
- [ ] MIDIA-141 — Composer: "Adicione ao menos uma mídia: o Instagram não publica post só com texto."; "{rótulo} aceita no máximo {n} itens."; "{rótulo} precisa de pelo menos {n} itens; com um só, escolha Imagem ou Vídeo."; "Stories por API exigem conta Business. Esta conta é Creator."; ao tentar adicionar além do máximo (campo `media`): "{rótulo} aceita no máximo {n} itens. Remova um antes de adicionar outro."; título do bloco: "Resolva antes de enviar para aprovação". — fonte: app/Livewire/Posts/PostComposer.php:200-210, 234-236, 283-289; resources/views/livewire/posts/post-composer.blade.php:9-17
- [ ] MIDIA-142 — Rótulos de tipo usados nas mensagens: "Imagem no feed", "Vídeo no feed", "Carrossel", "Reel", "Story". — fonte: app/Support/Enums/PostType.php:15-24

### Importação e seletor de nuvem (campo `cloud`)

- [ ] MIDIA-143 — Conexão quebrada: "A conexão com o {provedor} precisa ser refeita antes de importar arquivos. Clique em "Reconectar" na página do cliente." — fonte: app/Actions/Media/ImportCloudFile.php:44-47
- [ ] MIDIA-144 — Pasta: ""{nome}" é uma pasta. Abra-a e escolha um arquivo de imagem ou vídeo." — fonte: app/Actions/Media/ImportCloudFile.php:124-126
- [ ] MIDIA-145 — Não é mídia: ""{nome}" não é imagem nem vídeo ({mime}). Só JPEG, PNG, WebP, GIF, MP4 e MOV entram na biblioteca." (`{mime}` ou "tipo desconhecido"). — fonte: app/Actions/Media/ImportCloudFile.php:128-134
- [ ] MIDIA-146 — Grande demais: ""{nome}" tem {X,Y MB}; o limite para publicar no Instagram é 100 MB. Reduza o arquivo no {provedor} e tente de novo." — fonte: app/Actions/Media/ImportCloudFile.php:138-146
- [ ] MIDIA-147 — MIME real recusado após baixar: "O arquivo "{nome}" não é um tipo aceito ({mime}). Escolha JPEG, PNG, WebP, GIF, MP4 ou MOV." (`{mime}` ou "desconhecido"). — fonte: app/Actions/Media/ImportCloudFile.php:75-81
- [ ] MIDIA-148 — Sem conexão escolhida: "Escolha uma conexão antes de importar." — fonte: app/Livewire/Media/CloudPicker.php:151-155
- [ ] MIDIA-149 — Erro inesperado: "Não foi possível importar o arquivo agora. Tente de novo; se persistir, fale com o suporte." — fonte: app/Livewire/Media/CloudPicker.php:169-173
- [ ] MIDIA-150 — Sucesso (feedback verde): ""{filename}" entrou na biblioteca." — fonte: app/Livewire/Media/CloudPicker.php:176

### Mensagens acionáveis das APIs de nuvem (`CloudApiException::actionableMessage`, avaliadas nesta ordem)

- [ ] MIDIA-151 — Rede: "Não foi possível falar com o {provedor} agora. Verifique a conexão e tente de novo em alguns minutos." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:125
- [ ] MIDIA-152 — Autorização perdida: "O {provedor} não reconhece mais o acesso desta conexão. Clique em "Reconectar" e autorize novamente." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:126
- [ ] MIDIA-153 — Arquivo sumiu: "O arquivo não existe mais no {provedor} ou o acesso a ele foi removido. Escolha o arquivo de novo." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:127
- [ ] MIDIA-154 — HTTP 403: "O {provedor} negou o acesso a este arquivo. Reconecte a conta aceitando todas as permissões ou escolha o arquivo pelo seletor." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:128
- [ ] MIDIA-155 — HTTP 429: "O {provedor} limitou temporariamente as chamadas. Aguarde alguns minutos e tente de novo." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:129
- [ ] MIDIA-156 — HTTP ≥ 500: "O {provedor} está instável no momento. Tente de novo em alguns minutos." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:130
- [ ] MIDIA-157 — Demais: "O {provedor} devolveu um erro inesperado. Tente de novo; se persistir, reconecte a conta." — fonte: app/Services/Integrations/Cloud/CloudApiException.php:131
- [ ] MIDIA-158 — Mensagens técnicas (só log/exceção, nunca na tela): "{provedor}: {message do erro | error_description | error | HTTP {código} sem corpo de erro reconhecível}"; "Falha de rede ao falar com o {provedor} ({classe}): {mensagem}"; "Resposta inesperada do {provedor}: {detalhe}" com detalhe "campo "{campo}" ausente" ou "corpo não é JSON ({120 primeiros caracteres})". Segredos mascarados em todas. — fonte: app/Services/Integrations/Cloud/CloudApiException.php:34-83; app/Services/Integrations/Cloud/AbstractCloudClient.php:67-81, 136-145

### OAuth, desconexão e token do Picker

- [ ] MIDIA-159 — Não configurado (campo `cloud`): "A integração com o Google Drive ainda não foi configurada. Preencha GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_API_KEY e GOOGLE_REDIRECT_URI no .env e tente de novo." / "A integração com o OneDrive ainda não foi configurada. Preencha MS_CLIENT_ID, MS_CLIENT_SECRET e MS_REDIRECT_URI no .env e tente de novo." — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:52-58
- [ ] MIDIA-160 — State inválido/expirado (403): "A autorização do {provedor} não corresponde a um pedido iniciado aqui ou expirou. Volte à página do cliente e clique em "Conectar" novamente." — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:87
- [ ] MIDIA-161 (corrigido) — Cancelado/negado: "A autorização não foi concluída no {provedor} ({motivo}). Clique em "Conectar" e aceite todas as permissões." — `{motivo}` = `error_description` ou `error`, com no máximo 160 caracteres + "..." quando cortado (ex.: "(access_denied)"). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:100-104
- [ ] MIDIA-162 — Sem código: "O {provedor} não devolveu o código de autorização. Tente conectar novamente." — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:109-113
- [ ] MIDIA-163 — Conectado (status): "{provedor} conectado ao cliente {nome do cliente} ({label da conta}). Agora os arquivos dessa conta podem entrar na biblioteca." — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:121-126
- [ ] MIDIA-164 — Desconectado (status): "{provedor} desconectado. {n} arquivo(s) importado(s) continuam na biblioteca, mas só publicam depois de reconectar." (n > 0) / "{provedor} desconectado." (n = 0). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:136-138
- [ ] MIDIA-165 — `last_error` após desconectar: "Conexão desfeita pela equipe. Clique em "Reconectar" para voltar a usar arquivos desta conta." — fonte: app/Actions/Integrations/DisconnectCloudAccount.php:27
- [ ] MIDIA-166 — `last_error` sem refresh token: "A conexão com o {provedor} não tem token de renovação. Clique em "Reconectar" e autorize novamente." — fonte: app/Services/Integrations/Cloud/CloudTokenManager.php:45
- [ ] MIDIA-167 — Token do Picker, conexão quebrada sem `last_error`: "A conexão precisa ser refeita. Clique em "Reconectar" na página do cliente." — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:148-150
- [ ] MIDIA-168 — Picker no navegador: "Não foi possível obter acesso ao Google Drive. Reconecte a conta." (resposta sem `erro`); "Não foi possível carregar o seletor do Google. Verifique a conexão e tente de novo." (api.js não carregou); "O seletor do Google não carregou. Tente de novo em instantes." (`gapi.load` falhou). — fonte: resources/js/app.js:48, 67, 79
- [ ] MIDIA-169 — Confirmação de desconexão no navegador: "Desconectar {provedor} ({label})? Os arquivos importados continuam na biblioteca, mas só publicam depois de reconectar." — fonte: resources/views/agency/clients/show.blade.php:138

### Ponte de mídia (`MediaBridgeFailed`, viram `last_error` do post)

- [ ] MIDIA-170 — MIME recusado: "O arquivo "{filename}" é do tipo {mime|desconhecido}, que o Instagram não aceita. Envie a mídia como image/jpeg, image/png, video/mp4, video/quicktime e substitua o arquivo no post." — fonte: app/Support/Exceptions/MediaBridgeFailed.php:20-28; app/Services/Media/PublicMediaBridge.php:70-72
- [ ] MIDIA-171 — Original ausente: "O arquivo original de "{filename}" não foi encontrado no servidor. Envie a mídia novamente e substitua o arquivo no post." — fonte: app/Support/Exceptions/MediaBridgeFailed.php:30-36
- [ ] MIDIA-172 — Origem não suportada: "A mídia "{filename}" vem de {rótulo da origem|origem desconhecida}, origem que ainda não pode ser publicada automaticamente. Envie o arquivo por upload e substitua-o no post." — fonte: app/Support/Exceptions/MediaBridgeFailed.php:38-45
- [ ] MIDIA-173 — Conexão inexistente: "A mídia "{filename}" veio do {rótulo da origem|nuvem}, mas a conexão com essa conta não existe mais. Reconecte a nuvem na página do cliente e importe o arquivo de novo." — fonte: app/Support/Exceptions/MediaBridgeFailed.php:47-54
- [ ] MIDIA-174 — Conexão quebrada: "A mídia "{filename}" está no {provedor} ({label}), mas essa conexão precisa ser refeita: {last_error | clique em "Reconectar" na página do cliente.}" — fonte: app/Support/Exceptions/MediaBridgeFailed.php:56-65
- [ ] MIDIA-175 — Download falhou: "Não foi possível baixar "{filename}" do {provedor}: {mensagem acionável}" — fonte: app/Support/Exceptions/MediaBridgeFailed.php:67-75
- [ ] MIDIA-176 — Só hospedagem (ver Adaptações): "Não foi possível gravar a cópia pública em "{caminho}". Verifique se MEDIA_BRIDGE_PATH aponta para uma pasta gravável dentro do site." e "A ponte de mídia pública está mal configurada: {motivo}. Ajuste MEDIA_BRIDGE_PATH e MEDIA_BRIDGE_URL no .env." (motivos: "CLOUD_TEMP_PATH está vazio", "MEDIA_BRIDGE_PATH está vazio", "MEDIA_BRIDGE_URL está vazio", "MEDIA_BRIDGE_PATH ({caminho}) é uma pasta do sistema; use uma subpasta dedicada, como public/media-tmp"). — fonte: app/Support/Exceptions/MediaBridgeFailed.php:77-91; app/Services/Media/CloudTempStore.php:85-87; app/Services/Media/PublicMediaBridge.php:144-146, 266-268, 286-288

## Permissões e isolamento entre clientes

- [ ] MIDIA-177 — Matriz: `media.view` → owner, admin, gestor, criador, client_admin, client_viewer; `media.upload` → owner, admin, gestor, criador, client_admin; `media.delete` → owner, admin, gestor; `integrations.manage` → owner, admin, gestor. — fonte: app/Support/Enums/Permission.php:68-123
- [ ] MIDIA-178 — Toda policy pergunta primeiro "usuário ativo alcança este cliente?" e depois "o papel permite?"; ações sem registro (`viewAny`, `create`) só checam usuário ativo + permissão. Registro com `client_id` nulo é negado. — fonte: app/Policies/Concerns/TenantAware.php:19-38
- [ ] MIDIA-179 — `MediaAssetPolicy`: `viewAny` = `media.view`; `view` = `media.view` no cliente; `create` = `media.upload`; `update` = `media.upload` no cliente; `delete`/`restore`/`forceDelete` = `media.delete` no cliente. — fonte: app/Policies/MediaAssetPolicy.php:16-49
- [ ] MIDIA-180 — `MediaFolderPolicy`: `viewAny` = `media.view`; `view` = `media.view` no cliente; `create` = `media.upload`; `update`/`delete`/`restore`/`forceDelete` = `media.upload` no cliente. — fonte: app/Policies/MediaFolderPolicy.php:16-49
- [ ] MIDIA-181 — `CloudConnectionPolicy`: `viewAny` = `media.view`; `view` = `media.view` no cliente; `create` = `integrations.manage`; `update`/`delete`/`restore`/`forceDelete` = `integrations.manage` no cliente. — fonte: app/Policies/CloudConnectionPolicy.php:16-49
- [ ] MIDIA-182 — `PostMediaPolicy`: segue o post pai (`view`/`update` do post); `viewAny` = `posts.view`; `create` = `posts.update`; `delete` = `update`. — fonte: app/Policies/PostMediaPolicy.php:12-40
- [ ] MIDIA-183 — Consequências: criador usa o Picker e importa (tem `media.view`/`media.upload`) mas não conecta nem desconecta nuvem e recebe 403 ao excluir mídia; gestor de outro cliente recebe 403 em token do Picker, desconexão e entrega de mídia; client_viewer recebe 403 ao abrir o seletor de nuvem. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:123-138, 286-313, 315-341; tests/Feature/Media/CloudImportTest.php:294-304; app/Policies/MediaAssetPolicy.php:36-39
- [ ] MIDIA-184 — Usuário do portal não abre `/painel/biblioteca` nem as rotas de conexão/desconexão/token/callback (middleware `agency` redireciona para `/portal`); o portal não tem biblioteca nem tela técnica de nuvem. As rotas `/midia/*` (só `auth`) servem também ao portal, com a policy. — fonte: routes/web.php:140-177, 206-211, 222-226, 234-240; app/Http/Middleware/EnsureAgencyUser.php:16-17
- [ ] MIDIA-185 — Acesso direto por ULID (`{asset}`, `{client}`, `{connection}`) carrega o registro **sem** escopo de tenant para que a negativa venha da policy (403), não 404. — fonte: app/Providers/AppServiceProvider.php:122-145
- [ ] MIDIA-186 — A biblioteca lista, deduplica e procura vínculo só dentro do cliente aberto (`client_id` explícito + escopo de tenant); o seletor de nuvem só enxerga conexões do cliente aberto. — fonte: app/Livewire/Media/MediaLibrary.php:127-133; app/Services/Media/MediaProcessor.php:118-128; app/Actions/Media/ImportCloudFile.php:58-62; app/Livewire/Media/CloudPicker.php:58-67, 181-188
- [ ] MIDIA-187 — Processos sem usuário suspendem o escopo de forma explícita: expurgo e varredura da ponte (`withoutRestriction`), renovação diária de tokens (`withoutRestriction` + `withoutClientScope`), leitor da nuvem (conexão sem `ClientScope`), conexão/reconexão (busca sem escopo). — fonte: app/Services/Media/PublicMediaBridge.php:109, 159; app/Console/Commands/RefreshCloudTokens.php:33-38; app/Services/Media/CloudSourceReader.php:49-51; app/Actions/Integrations/ConnectCloudAccount.php:48-49
- [ ] MIDIA-188 — Tokens de nuvem nunca vão para o cliente HTTP, para `toArray()`/JSON nem para auditoria/log (mascarados); a única saída é a rota de token do Picker, restrita a quem tem `media.view` no cliente da conexão. — fonte: app/Models/CloudConnection.php:60; app/Http/Controllers/Integrations/CloudOAuthController.php:22-30, 141-169; tests/Feature/Integrations/CloudOAuthTest.php:163-180

## Telas e estados

### Biblioteca (`/painel/biblioteca`)

- [ ] MIDIA-189 — Título "Biblioteca", subtítulo = nome do cliente; com mais de um cliente, um seletor (rótulo oculto "Cliente") que troca de cliente ao mudar (`?cliente={ulid}`); a biblioteca dentro de um card. — fonte: resources/views/agency/media.blade.php:1-20
- [ ] MIDIA-190 — Barra: campo "Buscar" (tipo search, placeholder "nome do arquivo", atraso de 300 ms); seletor "Tipo" com "Todos", "Imagens", "Vídeos"; campo "Enviar arquivos" (múltiplo, `accept` = os 6 MIMEs aceitos). — fonte: resources/views/livewire/media/media-library.blade.php:2-24
- [ ] MIDIA-191 — Durante o envio: "Enviando e gerando miniaturas…". — fonte: resources/views/livewire/media/media-library.blade.php:26-28
- [ ] MIDIA-192 (corrigido) — Erro do campo `uploads` em vermelho abaixo do seletor de nuvem: só a **primeira** mensagem aparece (`@error('uploads')` exibe `first()`). Cada arquivo recusado acrescenta uma mensagem ao campo, mas com vários recusados no mesmo envio só a do primeiro é vista. — fonte: resources/views/livewire/media/media-library.blade.php:36
- [ ] MIDIA-193 — Estado vazio: título "Nenhum arquivo aqui ainda" e texto "Envie imagens e vídeos por este formulário ou escolha do Google Drive / OneDrive do cliente. O original fica fora da área pública; a interface usa apenas miniaturas." — fonte: resources/views/livewire/media/media-library.blade.php:38-44
- [ ] MIDIA-194 — Grade de 3 colunas (4 em `sm`, 6 em `lg`), miniatura quadrada recortada com `alt` = nome do arquivo e carregamento preguiçoso; selo "vídeo" em vídeos; borda e "✓" na mídia selecionada; abaixo, nome truncado (com título completo) e "{dimensões} · {tamanho}". — fonte: resources/views/livewire/media/media-library.blade.php:46-68
- [ ] MIDIA-195 — Fora do modo seleção, botão "excluir" sobre a miniatura (visível ao passar o mouse ou com foco), com confirmação; paginação abaixo da grade. — fonte: resources/views/livewire/media/media-library.blade.php:70-81

### Seletor de nuvem (dentro da biblioteca)

- [ ] MIDIA-196 — Botões por provedor: "Escolher do Google Drive"/"Escolher do OneDrive" (vira "Fechar {provedor}" e ganha destaque quando aberto, com `aria-expanded`), ou link tracejado "Conectar {provedor}" para quem pode conectar. — fonte: resources/views/livewire/media/cloud-picker.blade.php:10-26
- [ ] MIDIA-197 — Painel aberto: com mais de uma conta do provedor, seletor "Conta" com "{label}" e sufixo " (reconectar)" nas quebradas; com uma, o texto "Conta: {label}". — fonte: resources/views/livewire/media/cloud-picker.blade.php:36-48
- [ ] MIDIA-198 — Google com conexão saudável: botão "Abrir o Google Drive" (desabilitado e "Abrindo…" enquanto carrega) e o erro do Picker em texto abaixo. — fonte: resources/views/livewire/media/cloud-picker.blade.php:50-56
- [ ] MIDIA-199 — Conexão que precisa reconectar: caixa vermelha com o `last_error` (ou "Esta conexão precisa ser refeita.") e, para quem pode conectar, link "Reconectar {provedor}"; nenhuma lista é exibida. — fonte: resources/views/livewire/media/cloud-picker.blade.php:59-65
- [ ] MIDIA-200 — Google: aviso "O Google só mostra ao sistema os arquivos que você escolher no seletor. A lista abaixo é o que já foi escolhido antes." — fonte: resources/views/livewire/media/cloud-picker.blade.php:67-71
- [ ] MIDIA-201 — Trilha de pastas (`aria-label="Pastas"`) começando em "Início", níveis separados por "/", o último em destaque e os anteriores clicáveis. — fonte: resources/views/livewire/media/cloud-picker.blade.php:73-82
- [ ] MIDIA-202 — Erro do campo `cloud` em vermelho; feedback de sucesso em verde; "Carregando…" durante navegar, importar, trocar conta ou abrir. — fonte: resources/views/livewire/media/cloud-picker.blade.php:84-87
- [ ] MIDIA-203 — Lista vazia: com erro, só o erro; Google → "Nenhum arquivo escolhido ainda. Clique em "Abrir o Google Drive" para selecionar imagens ou vídeos."; OneDrive → "Esta pasta está vazia." — fonte: resources/views/livewire/media/cloud-picker.blade.php:89-96
- [ ] MIDIA-204 — Linha da lista: ícone (pasta 📁, vídeo 🎬, imagem 🖼️, outro 📄); pasta → nome clicável que entra nela; arquivo → nome (acinzentado se não é mídia), tamanho (MB com 1 casa e vírgula se ≥ 1 MiB, senão KB sem casas) e botão "Importar" (desabilitado durante o carregamento) ou o texto "não é mídia". — fonte: resources/views/livewire/media/cloud-picker.blade.php:98-121

### Página do cliente — "Arquivos na nuvem" (ver também CLIENTES-142/144)

- [ ] MIDIA-205 — Cabeçalho "Arquivos na nuvem" com "Conectar Google Drive" e "Conectar OneDrive" para quem tem `create` em CloudConnection; erro do campo `cloud` em faixa vermelha. — fonte: resources/views/agency/clients/show.blade.php:91-108
- [ ] MIDIA-206 — Cada conexão: "{provedor} · {label}", "{n} arquivo(s) importado(s)" e " · autorizado em {data no fuso do cliente}" quando há consentimento; `last_error` em vermelho quando precisa reconectar; selo com o rótulo do status (verde se `connected`, vermelho nos demais). — fonte: resources/views/agency/clients/show.blade.php:110-129
- [ ] MIDIA-207 — Ação por conexão para quem tem `update`: "Reconectar" (link para o fluxo OAuth do provedor) se precisa reconectar; senão formulário "Desconectar" com confirmação. — fonte: resources/views/agency/clients/show.blade.php:130-145
- [ ] MIDIA-208 — Estado vazio "Nenhuma nuvem conectada": para quem pode conectar, "Conecte o Google Drive ou o OneDrive do cliente para escolher imagens e vídeos direto de lá, sem baixar e subir de novo. O original continua na nuvem; aqui fica só a miniatura."; para os demais, "Peça a um gestor de contas para conectar o Google Drive ou o OneDrive deste cliente. Até lá, envie os arquivos pela biblioteca." — fonte: resources/views/agency/clients/show.blade.php:148-158
- [ ] MIDIA-209 — Mensagens de status (sucesso de conexão/desconexão) aparecem como alerta verde no topo da página. — fonte: resources/views/layouts/app.blade.php:91-92

## Jobs, agendamentos e e-mails

- [ ] MIDIA-210 — Agendamento `renovar-tokens-nuvem`: diário às **03:20 UTC**, sem sobreposição (30 min), roda `cloud:refresh-tokens`. — fonte: routes/console.php:64-70
- [ ] MIDIA-211 — `cloud:refresh-tokens`: percorre (sem escopo de tenant, lotes de 50, por id) só as conexões com `status = connected` e força a renovação de cada uma; existe para manter vivo o refresh token da Microsoft (expira após 90 dias sem uso) e descobrir cedo consentimento retirado. — fonte: app/Console/Commands/RefreshCloudTokens.php:17-57
- [ ] MIDIA-212 (corrigido) — Resultado por conexão: renovada → "{label} ({provedor}): renovado."; autorização perdida → conta como expirada, aviso "{label} ({provedor}): acesso perdido — {mensagem acionável}" e notifica; outra falha → "adiada": "{label} ({provedor}): adiado — {mensagem acionável}". Resumo final: "{r} renovada(s), {e} expirada(s), {a} adiada(s).". Termina com sucesso quando todas as falhas são `CloudApiException`; **só essa exceção é capturada**: qualquer outra (erro de banco, token que não decifra com a `APP_KEY`, falha ao enfileirar a notificação) interrompe o comando no meio, sem renovar as conexões seguintes e sem o resumo. — fonte: app/Console/Commands/RefreshCloudTokens.php:41-64
- [ ] MIDIA-213 — Destinatários do aviso de nuvem expirada: usuários de agência **ativos** com papel `gestor` no cliente da conexão; se não houver, todos os owners e admins de agência ativos; sem destinatários, nada é enviado. — fonte: app/Console/Commands/RefreshCloudTokens.php:67-74; app/Services/Publishing/PublishingRecipients.php:36-57
- [ ] MIDIA-214 — Notificação `CloudConnectionExpired`: enfileirada, canais e-mail e banco (in-app). — fonte: app/Notifications/CloudConnectionExpired.php:19-29
- [ ] MIDIA-215 — E-mail: assunto "Reconecte o {provedor} de {nome do cliente | um cliente}"; título "O {provedor} de {cliente | um cliente} precisa ser reconectado"; texto "A conexão com a conta **{label}** perdeu o acesso. Posts que usam arquivos dessa nuvem **não serão publicados** até que alguém reconecte."; painel com o motivo (`last_error` ou "O provedor não reconhece mais o acesso desta conexão."); botão "Reconectar agora" (página do cliente, ou o painel se o cliente não existir); "Abra a página do cliente, clique em **Reconectar** ao lado da conexão e autorize com a mesma conta. Os arquivos já importados continuam na biblioteca."; assinatura com o nome da agência. — fonte: app/Notifications/CloudConnectionExpired.php:31-43; resources/views/mail/cloud-connection-expired.blade.php:1-19
- [ ] MIDIA-216 — Registro in-app: `tipo` = `conexao_nuvem_expirada`, `cloud_connection_id`, `provedor`, `conta`, `cliente`, `client_ulid`, `motivo`. — fonte: app/Notifications/CloudConnectionExpired.php:46-59
- [ ] MIDIA-217 — Agendamento `limpar-ponte`: de hora em hora (`0 * * * *`), sem sobreposição, roda `media:cleanup-temp` — expurga cópias vencidas da ponte e downloads temporários da nuvem vencidos. — fonte: routes/console.php:109-113; app/Console/Commands/CleanupTempMedia.php:25-33
- [ ] MIDIA-218 — Agendamento `varrer-ponte-orfaos`: diário às **05:00 UTC** (`0 5 * * *`), sem sobreposição, roda `media:cleanup-temp --orfaos` (acrescenta a varredura de pastas órfãs). — fonte: routes/console.php:115-120; app/Console/Commands/CleanupTempMedia.php:35-38
- [ ] MIDIA-219 — Saída de `media:cleanup-temp`: "{n} cópia(s) vencida(s) removida(s).", "{n} download(s) temporário(s) da nuvem removido(s)." e, só com `--orfaos`, "{n} pasta(s) órfã(s) removida(s)."; sempre sucesso. — fonte: app/Console/Commands/CleanupTempMedia.php:21-41
- [ ] MIDIA-220 — Logs (sem segredos): "{provedor}: falha de rede" {erro}; "{provedor}: erro da API" {http, codigo, permanente, mensagem}; "Nuvem: renovação recusada; conexão marcada como expirada" (erro) {provedor, client_id, conta, erro}; "Nuvem: token renovado" {provedor, client_id, token mascarado, expira_em}; "Nuvem: conta conectada" {provedor, client_id, conta, token mascarado, refresh_token_presente}; "Ponte: download da nuvem falhou" {asset_id, provedor, erro}. — fonte: app/Services/Integrations/Cloud/AbstractCloudClient.php:94-110; app/Services/Integrations/Cloud/CloudTokenManager.php:60-65, 81-86; app/Actions/Integrations/ConnectCloudAccount.php:97-103; app/Services/Media/CloudSourceReader.php:69-73
- [ ] MIDIA-221 — Upload, import, exclusão e conexão são síncronos na requisição (não há job de mídia); o download da nuvem para publicar acontece dentro do job de publicação, via ponte. — fonte: app/Livewire/Media/MediaLibrary.php:64-81; app/Livewire/Media/CloudPicker.php:160; app/Services/Publishing/MediaContainerBuilder.php:34, 55

## Integrações externas

### Google Drive (escopo `drive.file`) e OAuth da Google

- [ ] MIDIA-222 (corrigido) — Configuração: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_API_KEY`, `GOOGLE_REDIRECT_URI` (**sem padrão** em `config/services.php`: o valor `${APP_URL}/oauth/google/callback` é só a sugestão do `.env.example`; sem a variável o Google fica "não configurado", MIDIA-058); escopos `https://www.googleapis.com/auth/drive.file` e `https://www.googleapis.com/auth/userinfo.email` (nunca `auth/drive` completo); `auth_url` `https://accounts.google.com/o/oauth2/v2/auth`, `token_url` `https://oauth2.googleapis.com/token`, `api_url` `https://www.googleapis.com`; timeout 8 s, download 40 s. — fonte: config/services.php:67-82; .env.example:89-92
- [ ] MIDIA-223 — URL de autorização: `client_id`, `redirect_uri`, `response_type=code`, `scope` (escopos separados por espaço), `state`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=true` (offline + consent garantem o `refresh_token`). — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:42-58
- [ ] MIDIA-224 — Troca do código: `POST {token_url}` form `code`, `client_id`, `client_secret`, `redirect_uri`, `grant_type=authorization_code`. Renovação: form `refresh_token`, `client_id`, `client_secret`, `grant_type=refresh_token` (a resposta da Google não traz novo `refresh_token`). — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:60-93; tests/Fixtures/google/token.json; tests/Fixtures/google/token_refreshed.json
- [ ] MIDIA-225 — Perfil: `GET {api_url}/oauth2/v3/userinfo` com Bearer; `sub` obrigatório (vira `account_id`), `email`, `name`. — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:95-107; tests/Fixtures/google/userinfo.json
- [ ] MIDIA-226 — Listar: `GET {api_url}/drive/v3/files` com `q="'{pasta|root}' in parents and trashed = false"` (aspas simples escapadas com `\'`), `fields=files(id,name,mimeType,size,modifiedTime,thumbnailLink)`, `pageSize=100`, `orderBy=folder,name`, `supportsAllDrives=true`, `includeItemsFromAllDrives=true`; lê `files[]` (sem paginação). — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:24, 109-128; tests/Fixtures/google/files_list.json
- [ ] MIDIA-227 — Metadados: `GET {api_url}/drive/v3/files/{id codificado}` com `fields` acima e `supportsAllDrives=true`. Download: `GET …/files/{id}?alt=media&supportsAllDrives=true` com Bearer, gravado em stream no destino, timeout de download. — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:130-155
- [ ] MIDIA-228 — Mapeamento de item: `id`, `name` (ausente → "sem nome"), `mimeType`, `size` (string → inteiro), pasta = MIME `application/vnd.google-apps.folder`, `modifiedTime`, `thumbnailLink`. — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:177-190; tests/Fixtures/google/file.json
- [ ] MIDIA-229 — Google Picker carregado do CDN da Google (`https://apis.google.com/js/api.js`), sem pacote npm; recebe token de acesso de 1 h entregue pelo servidor. — fonte: resources/js/app.js:26-51; app/Http/Controllers/Integrations/CloudOAuthController.php:141

### OneDrive (Microsoft Entra ID + Microsoft Graph)

- [ ] MIDIA-230 (corrigido) — Configuração: `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_TENANT` (padrão `common`, aceita contas pessoais e corporativas), `MS_REDIRECT_URI` (**sem padrão** em `config/services.php`: `${APP_URL}/oauth/microsoft/callback` é só a sugestão do `.env.example`; sem a variável o OneDrive fica "não configurado"); escopos `openid`, `email`, `offline_access`, `User.Read`, `Files.Read`, `Sites.Read.All`; `login_url` `https://login.microsoftonline.com`, `graph_url` `https://graph.microsoft.com/v1.0`; timeout 8 s, download 40 s. — fonte: config/services.php:84-108; .env.example:97-100
- [ ] MIDIA-231 — URL de autorização: `{login_url}/{tenant}/oauth2/v2.0/authorize?client_id, response_type=code, redirect_uri, response_mode=query, scope, state, prompt=select_account`. — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:32-45
- [ ] MIDIA-232 — Token: `POST {login_url}/{tenant}/oauth2/v2.0/token` form — troca: `client_id`, `client_secret`, `code`, `redirect_uri`, `grant_type=authorization_code`, `scope`; renovação: `client_id`, `client_secret`, `refresh_token`, `grant_type=refresh_token`, `scope` (a Microsoft devolve novo `refresh_token`, que substitui o anterior). — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:47-82, 192-195; tests/Fixtures/microsoft/token_refreshed.json
- [ ] MIDIA-233 — Perfil: `GET {graph}/me?$select=id,displayName,mail,userPrincipalName`; `id` obrigatório; e-mail = `mail` ?? `userPrincipalName`; nome = `displayName`. — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:84-100; tests/Fixtures/microsoft/me.json
- [ ] MIDIA-234 — Listar: raiz `GET {graph}/me/drive/root/children`, pasta `GET {graph}/me/drive/items/{id}/children`, com `$select=id,name,size,file,folder,lastModifiedDateTime`, `$top=200`, `$orderby=name`; lê `value[]` (sem paginação). Serve a conta pessoal e a corporativa sem File Picker. — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:14-25, 102-120; tests/Fixtures/microsoft/children.json
- [ ] MIDIA-235 — Metadados: `GET {graph}/me/drive/items/{id}?$select=…`. Download: `GET {graph}/me/drive/items/{id}/content` com Bearer; o Graph responde 302 para URL pré-assinada e o cliente segue o redirecionamento **sem** reenviar o `Authorization`. — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:122-146
- [ ] MIDIA-236 — Mapeamento de item: `id`, `name` ("sem nome"), MIME = `file.mimeType`, `size`, pasta = existe a chave `folder`, `lastModifiedDateTime`; sem miniatura. — fonte: app/Services/Integrations/Cloud/OneDriveClient.php:168-180; tests/Fixtures/microsoft/item.json

### Comum às duas nuvens

- [ ] MIDIA-237 — Cliente HTTP: aceita JSON, timeout de 8 s (config), conexão em no máximo 3 s, `User-Agent: Recjota/1.0 (+{APP_URL})`; downloads com timeout próprio (40 s). Cada provedor atrás da interface `CloudStorageInterface` (`provider`, `isConfigured`, `authorizationUrl`, `exchangeCode`, `refresh`, `profile`, `listChildren`, `file`, `download`), resolvida por `CloudStorageRegistry`. — fonte: app/Services/Integrations/Cloud/AbstractCloudClient.php:117-130; app/Services/Integrations/Cloud/CloudStorageInterface.php:17-55; app/Services/Integrations/Cloud/CloudStorageRegistry.php:15-21
- [ ] MIDIA-238 — Leitura de erro: Google `{"error":{"code":403,"message":…,"status":"PERMISSION_DENIED"}}` → código = `status` (senão `code`); OAuth `{"error":"invalid_grant","error_description":…}` → código = `error`, mensagem = `error_description`; Graph `{"error":{"code":"itemNotFound","message":…}}` → código = `code`. Falha de rede vira exceção própria sem a exceção original (a mensagem do Guzzle traz a URL com token); corpo que não é JSON → "resposta inesperada". — fonte: app/Services/Integrations/Cloud/CloudApiException.php:34-83; app/Services/Integrations/Cloud/AbstractCloudClient.php:89-115
- [ ] MIDIA-239 — Autorização perdida = código `invalid_grant`, `invalid_token`, `unauthorized_client`, `UNAUTHENTICATED` ou `InvalidAuthenticationToken`, ou HTTP 401. Arquivo sumido = HTTP 404 ou código `itemNotFound`/`NOT_FOUND`. — fonte: app/Services/Integrations/Cloud/CloudApiException.php:85-100; tests/Fixtures/google/file_not_found.json; tests/Fixtures/microsoft/item_not_found.json
- [ ] MIDIA-240 — Permanente × transitório: rede, HTTP ≥ 500 e 429 são transitórios; autorização perdida, arquivo sumido e 403 são permanentes; o resto não é permanente. — fonte: app/Services/Integrations/Cloud/CloudApiException.php:102-117
- [ ] MIDIA-241 — Máscara de segredo: mostra os 4 primeiros e os 4 últimos caracteres separados por "…"; valor com até 8 caracteres vira só asteriscos; `scrub` troca o segredo cru e o URL-encoded dentro de qualquer texto (`client_secret`, `code`, `refresh_token`, `access_token` são passados como segredos em toda chamada). — fonte: app/Support/SecretMask.php:16-52; app/Services/Integrations/Cloud/GoogleDriveClient.php:62, 80, 99; app/Services/Integrations/Cloud/OneDriveClient.php:49, 68, 90

## Casos de borda

- [ ] MIDIA-242 — Duplicata no upload é silenciosa: a pessoa envia, nada novo aparece e nenhuma mensagem explica; o asset devolvido mantém o nome e a pasta originais. — fonte: app/Actions/Media/StoreUploadedMedia.php:58-64; app/Livewire/Media/MediaLibrary.php:70-76
- [ ] MIDIA-243 — Asset excluído (soft delete) não conta como duplicata nem como "já vinculado": reenviar ou reimportar o mesmo arquivo cria registro novo. — fonte: app/Services/Media/MediaProcessor.php:124-127; app/Actions/Media/ImportCloudFile.php:58-62
- [ ] MIDIA-244 — Vídeo enviado por upload fica sem miniatura/preview: a rota de miniatura e a de preview servem o **próprio vídeo** com `Content-Type: image/webp` (fallback para `local_path`). — fonte: app/Services/Media/MediaProcessor.php:79-84; app/Http/Controllers/MediaController.php:20-32
- [ ] MIDIA-245 — Vídeo importado da nuvem fica sem derivados e sem `local_path`: miniatura, preview e original respondem 404 (imagem quebrada na grade). — fonte: app/Actions/Media/ImportCloudFile.php:106-114; app/Http/Controllers/MediaController.php:49-52
- [ ] MIDIA-246 — Original de mídia da nuvem nunca é servido por `/midia/{ulid}/original` (404), já que `local_path` é nulo. — fonte: app/Actions/Media/ImportCloudFile.php:106; app/Http/Controllers/MediaController.php:34-40
- [ ] MIDIA-247 — WebP e GIF entram na biblioteca, mas o composer bloqueia ("apenas JPEG e PNG") e a ponte recusaria pelo MIME. — fonte: app/Actions/Media/StoreUploadedMedia.php:26-29; app/Services/Media/PlatformMediaValidator.php:41, 92-94; app/Services/Media/PublicMediaBridge.php:36-41
- [ ] MIDIA-248 — Vídeo sem `duration_ms`, `width`/`height` (todo vídeo enviado pela biblioteca no Laravel) passa nas regras de duração e proporção sem checagem. — fonte: app/Livewire/Media/MediaLibrary.php:72; app/Services/Media/PlatformMediaValidator.php:137-160
- [ ] MIDIA-249 — Vídeo anexado a post do tipo "Imagem no feed" é validado como vídeo com limite de 3600 s e rótulo "Imagem no feed". — fonte: app/Services/Media/PlatformMediaValidator.php:46-51, 140-148
- [ ] MIDIA-250 — Mudar o filtro de tipo sem voltar à página 1 pode mostrar uma página além do total — e então o estado vazio "Nenhum arquivo aqui ainda". — fonte: app/Livewire/Media/MediaLibrary.php:122-125; resources/views/livewire/media/media-library.blade.php:38
- [ ] MIDIA-251 — Busca: `%` e `_` digitados não são escapados (funcionam como curinga); diferenciação de maiúsculas depende da collation do banco (MySQL `utf8mb4_unicode_ci` não diferencia). — fonte: app/Livewire/Media/MediaLibrary.php:133
- [ ] MIDIA-252 — "Mídia em uso" só conta posts não excluídos: mídia usada apenas por posts na lixeira pode ser excluída; as linhas de `post_media` ficam (soft delete não dispara cascade) e os arquivos somem do disco. — fonte: app/Actions/Media/DeleteMediaAsset.php:15; app/Models/MediaAsset.php:78-83; database/migrations/2026_09_14_190400_create_posts_table.php:54
- [ ] MIDIA-253 — Exclusão apaga os arquivos e mantém o registro na lixeira; a exportação LGPD inclui mídias excluídas e a exclusão LGPD apaga tudo (ver CLIENTES-030/032/035). — fonte: app/Actions/Media/DeleteMediaAsset.php:25-33; app/Actions/Clients/ExportClientData.php:48-54; app/Actions/Clients/DeleteClientData.php:34-46
- [ ] MIDIA-254 — O botão "excluir" aparece para todos fora do modo seleção; quem não tem `media.delete` (criador, client_admin) recebe 403 ao clicar. — fonte: resources/views/livewire/media/media-library.blade.php:70-76; app/Livewire/Media/MediaLibrary.php:112
- [ ] MIDIA-255 (corrigido) — Excluir pela biblioteca um id de cliente que o usuário **não alcança** dá "não encontrado" (404), não 403, porque a busca é feita dentro do escopo de tenant. Já o id de um asset de outro cliente que ele **alcança** (owner/admin; gestor vinculado a vários clientes) é encontrado e excluído pela biblioteca aberta em qualquer cliente, se a policy permitir — a ação não confere se o asset é do cliente aberto. — fonte: app/Livewire/Media/MediaLibrary.php:111
- [ ] MIDIA-256 — O evento `midia-selecionada` emitido pela biblioteca em modo seleção **não tem ouvinte** no código: clicar nas miniaturas da biblioteca aberta no composer só marca dentro da própria biblioteca; as mídias do post mudam por `toggleMedia` (os testes do composer chamam `toggleMedia` direto). A intenção declarada é o composer escolher pela biblioteca — decidir e implementar no webapp. — fonte: app/Livewire/Media/MediaLibrary.php:34, 94; app/Livewire/Posts/PostComposer.php:272-294; tests/Feature/Posts/ComposerAcceptanceTest.php:52-54
- [ ] MIDIA-257 — Import com tamanho desconhecido no provedor não checa o limite de 100 MB, e o tamanho real baixado não é rechecado. — fonte: app/Actions/Media/ImportCloudFile.php:136-146
- [ ] MIDIA-258 — Import que cai em duplicata por checksum devolve o asset existente (talvez um upload) sem registrar a referência da nuvem; importar o mesmo arquivo de novo baixa de novo e cai na mesma duplicata. — fonte: app/Actions/Media/ImportCloudFile.php:57-66, 83-88
- [ ] MIDIA-259 — Reconectar com **outra** conta do provedor cria uma segunda conexão; a antiga continua (talvez quebrada) e os assets dela continuam apontando para ela; o seletor abre na primeira conexão saudável. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:48-59; app/Livewire/Media/CloudPicker.php:88-89
- [ ] MIDIA-260 — Desconectar e reconectar a **mesma** conta reaproveita o registro: os assets importados voltam a publicar. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:48-63; tests/Feature/Integrations/CloudOAuthTest.php:252-284
- [ ] MIDIA-261 — A página só mostra "Desconectar" para conexão saudável, mas o `POST` de desconexão aceita conexão em qualquer status. — fonte: resources/views/agency/clients/show.blade.php:131-145; app/Http/Controllers/Integrations/CloudOAuthController.php:129-139
- [ ] MIDIA-262 (corrigido) — A renovação diária ignora conexões `expired`/`revoked`: elas não são retentadas. O e-mail `CloudConnectionExpired` só sai quando a perda de acesso é descoberta **pela própria renovação diária** (único ponto que o envia); se a conexão vira `expired` antes, em outro lugar — import, token do Picker, listagem do seletor ou download na publicação (todos renovam sob demanda pelo `CloudTokenManager`, que marca `expired` sem notificar) —, ninguém recebe o aviso de nuvem, e a renovação diária não a visita mais. Na publicação, o que sai é a notificação de post com falha. — fonte: app/Console/Commands/RefreshCloudTokens.php:38, 47-50, 67-74; app/Services/Integrations/Cloud/CloudTokenManager.php:51-69; tests/Feature/Publishing/CloudMediaPublishingTest.php:160-171
- [ ] MIDIA-263 — O status `error` existe no enum, mas nenhum código da nuvem o atribui. — fonte: app/Support/Enums/ConnectionStatus.php:12; app/Actions/Integrations/DisconnectCloudAccount.php:26; app/Services/Integrations/Cloud/CloudTokenManager.php:44, 56, 75
- [ ] MIDIA-264 — Rota de token com conexão OneDrive de outro cliente → 403 (a policy roda antes do 404 de provedor). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:144-145
- [ ] MIDIA-265 — Qualquer chegada ao callback consome o pedido da sessão (`pull`): um segundo retorno com o mesmo `state` dá 403. Cancelamento com `state` inválido também dá 403 (o `state` é checado antes do `error`). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:76-88, 99
- [ ] MIDIA-266 — Listagens sem paginação: Google mostra no máximo 100 itens por pasta e OneDrive 200. No Google a lista consulta os filhos da pasta atual (`root` ao abrir), então arquivos escolhidos no Picker que estão em subpastas não aparecem na raiz. — fonte: app/Services/Integrations/Cloud/GoogleDriveClient.php:109-127; app/Services/Integrations/Cloud/OneDriveClient.php:102-119
- [ ] MIDIA-267 — Falha transitória ao baixar da nuvem na publicação (rede, 5xx, 429) vira `MediaBridgeFailed` e portanto falha **permanente** do post (sem backoff). — fonte: app/Services/Media/CloudSourceReader.php:66-76; app/Services/Publishing/PublishFailureHandler.php:124
- [ ] MIDIA-268 — O download da nuvem feito para publicar não é apagado pela publicação: fica na pasta temporária e é reaproveitado por até 2 h (reexecução do job), saindo no expurgo horário. — fonte: app/Services/Media/CloudSourceReader.php:43-47, 61-85; app/Services/Media/CloudTempStore.php:61-79
- [ ] MIDIA-269 — Cópia da ponte registrada mas apagada do disco (ex.: restauração de backup) ou vencida → nova cópia com outro nome aleatório. — fonte: app/Services/Media/PublicMediaBridge.php:57-64, 222-233
- [ ] MIDIA-270 — A página de aprovação por link mágico (sem login) monta as imagens com `/midia/{ulid}/preview` e `/miniatura`, que exigem sessão: para o visitante anônimo a requisição da imagem é redirecionada para `/entrar` e a mídia não carrega. — fonte: resources/views/approval/post.blade.php:14, 26; resources/views/approval/lote.blade.php:10; routes/web.php:222-226
- [ ] MIDIA-271 — Upload pela biblioteca passa antes pelo upload temporário do Livewire, cuja regra padrão (config nula) limita cada arquivo a 12 MB, com limite de 60 envios por minuto e 5 min por envio; o PHP da hospedagem aceita até 64 MB por arquivo. Arquivo acima de 12 MB é recusado pelo framework com a mensagem padrão dele (comportamento do framework), embora a regra da plataforma aceite vídeo de até 100 MB. — fonte: config/livewire.php:66-78; deploy/user.ini:4-5
- [ ] MIDIA-272 — `isConfigured()` do Google não exige `GOOGLE_API_KEY`; sem ela o Picker abre sem `setDeveloperKey`. — fonte: app/Services/Integrations/Cloud/AbstractCloudClient.php:30-35; resources/js/app.js:107-109
- [ ] MIDIA-273 — `?cliente={ulid}` de cliente que o usuário não alcança dá 404 (a escolha é feita na lista já filtrada), não 403. — fonte: app/Http/Controllers/Agency/MediaController.php:20-31
- [ ] MIDIA-274 — `filename` guarda o nome original cru (upload) ou o nome do provedor (import); só o nome em disco é sanitizado. — fonte: app/Actions/Media/StoreUploadedMedia.php:66, 84; app/Actions/Media/ImportCloudFile.php:100
- [ ] MIDIA-275 — As ações da interface identificam mídia e conexão por **id inteiro** (`toggle(id)`, `delete(id)`, `connectionId`, chave `nuvem-{id}`, `mediaId` dos eventos, `cloud_connection_id` da notificação). — fonte: resources/views/livewire/media/media-library.blade.php:32, 51, 71; resources/views/livewire/media/cloud-picker.blade.php:42; app/Notifications/CloudConnectionExpired.php:52

## Comportamentos cobertos por testes

### tests/Feature/Media/MediaLibraryTest.php

- [ ] MIDIA-276 — `test_upload_gera_miniatura_e_preview_e_guarda_o_original_fora_do_webroot`: JPEG 1080×1350 enviado vira asset com `filename` original, `image/jpeg`, 1080×1350, checksum, e os três arquivos (original, miniatura, preview) existem no disco privado; o caminho não contém `public`. — fonte: tests/Feature/Media/MediaLibraryTest.php:51-71
- [ ] MIDIA-277 — `test_arquivo_identico_nao_ocupa_disco_duas_vezes`: mesmo conteúdo com outro nome → continua 1 asset. — fonte: tests/Feature/Media/MediaLibraryTest.php:73-85
- [ ] MIDIA-278 — `test_arquivo_de_tipo_nao_aceito_e_recusado_com_mensagem`: `.txt` → erro em `uploads`, nenhum asset. — fonte: tests/Feature/Media/MediaLibraryTest.php:87-97
- [ ] MIDIA-279 — `test_extensao_mentirosa_nao_engana_a_validacao`: texto PHP com nome `imagem.jpg` → erro em `uploads`, nenhum asset. — fonte: tests/Feature/Media/MediaLibraryTest.php:99-110
- [ ] MIDIA-280 — `test_midia_de_outro_cliente_devolve_403_na_rota_de_entrega`: gestor do cliente A recebe 403 na miniatura e no original de mídia do cliente B. — fonte: tests/Feature/Media/MediaLibraryTest.php:112-119
- [ ] MIDIA-281 — `test_biblioteca_lista_apenas_a_midia_do_cliente`: 3 do cliente, 4 de outro → a biblioteca lista 3. — fonte: tests/Feature/Media/MediaLibraryTest.php:121-130
- [ ] MIDIA-282 — `test_midia_em_uso_nao_pode_ser_excluida`: mídia anexada a post → erro em `uploads` e o registro continua sem `deleted_at`. — fonte: tests/Feature/Media/MediaLibraryTest.php:132-143

### tests/Feature/Media/CloudImportTest.php

- [ ] MIDIA-283 — `test_importar_do_google_drive_grava_referencia_mime_real_checksum_e_miniatura_sem_guardar_o_original`: asset com `source = google_drive`, `external_file_id`, `external_account_id`, nome "banner-promocao.jpg", `image/jpeg`, 1080×1350, checksum, `local_path` nulo, miniatura e preview no disco; pasta temporária vazia; download com `Authorization`; segundo import devolve o mesmo asset e só 1 download (`alt=media`). — fonte: tests/Feature/Media/CloudImportTest.php:62-93
- [ ] MIDIA-284 — `test_pdf_pasta_e_arquivo_pesado_demais_sao_recusados_antes_de_baixar`: PDF → "não é imagem nem vídeo"; pasta → "é uma pasta"; MP4 de 300 MB → "o limite para publicar no Instagram é 100 MB"; nenhum download e nenhum asset. — fonte: tests/Feature/Media/CloudImportTest.php:95-120
- [ ] MIDIA-285 — `test_arquivo_que_diz_ser_imagem_mas_nao_e_e_recusado_pelo_mime_real`: metadado diz JPEG, conteúdo é PDF → "não é um tipo aceito", nenhum asset, pasta temporária vazia. — fonte: tests/Feature/Media/CloudImportTest.php:122-139
- [ ] MIDIA-286 — `test_duplicata_por_checksum_devolve_o_upload_existente`: upload com o mesmo SHA-256 já existe → o import devolve esse upload; continua 1 asset. — fonte: tests/Feature/Media/CloudImportTest.php:141-161
- [ ] MIDIA-287 — `test_token_vencido_e_renovado_antes_de_importar_e_refresh_revogado_marca_a_conexao`: token vencido é renovado (token novo usado no download); na segunda vez a Google recusa o refresh (`invalid_grant`, 400) → `CloudApiException` com autorização perdida e mensagem com "Reconectar"; conexão `expired` com `last_error` contendo "Reconectar". — fonte: tests/Feature/Media/CloudImportTest.php:163-194
- [ ] MIDIA-288 — `test_seletor_onedrive_navega_pelas_pastas_e_importa_com_a_miniatura`: mostra "Escolher do OneDrive" e "Conectar Google Drive"; abrir OneDrive seleciona a conexão e lista pasta "Padaria Central", "vitrine.jpg", "precos.xlsx" com "não é mídia"; entrar na pasta mostra "reels-paes.mp4"; voltar ao nível 0; importar → sem erro, "entrou na biblioteca", evento `midia-importada`; asset `onedrive` com `uploaded_by` = gestor e miniatura; download `/content` com `Authorization`; a biblioteca em modo seleção recebe o evento e marca o asset. — fonte: tests/Feature/Media/CloudImportTest.php:196-240
- [ ] MIDIA-289 — `test_seletor_mostra_erro_acionavel_quando_o_item_sumiu_ou_a_conexao_quebrou`: item 404 (`itemNotFound`) → erro `cloud` "não existe mais no OneDrive"; conexão `expired` → mostra "não reconhece mais o acesso" e "Reconectar OneDrive" e não lista arquivos; nenhum asset. — fonte: tests/Feature/Media/CloudImportTest.php:242-267
- [ ] MIDIA-290 — `test_seletor_google_lista_o_que_ja_foi_escolhido_e_importa_pelo_id_do_picker`: abrir Google mostra "Abrir o Google Drive", o componente `googlePicker`, a URL `…/{ulid}/token`, "banner-promocao.jpg" e "reels-lancamento.mp4"; importar pelo id → asset `google_drive` e evento `midia-importada`. — fonte: tests/Feature/Media/CloudImportTest.php:269-292
- [ ] MIDIA-291 — `test_usuario_do_portal_nao_importa_da_nuvem`: client_viewer abrindo o seletor → 403. — fonte: tests/Feature/Media/CloudImportTest.php:294-304
- [ ] MIDIA-292 — `test_expurgo_horario_apaga_downloads_temporarios_vencidos`: temporário com 3 h sai, o recente fica; saída "1 download(s) temporário(s) da nuvem removido(s).". — fonte: tests/Feature/Media/CloudImportTest.php:306-321

### tests/Feature/Media/PublicMediaBridgeTest.php

- [ ] MIDIA-293 — `test_publish_cria_arquivo_com_nome_imprevisivel_extensao_pelo_mime_e_prazo`: PNG chamado `.jpg` → caminho `{ulid}/{32 hex}.png` sem o nome original, URL `https://agencia.example.com/media-tmp/{caminho}`, conteúdo idêntico, expiração ≈ 6 h. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:90-109
- [ ] MIDIA-294 — `test_publish_aceita_jpeg_e_mp4_com_a_extensao_certa`: JPEG → `.jpg`; MP4 com nome `.bin` → `.mp4`. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:111-121
- [ ] MIDIA-295 — `test_url_em_http_e_reescrita_para_https`: base `http://…/media-tmp/` → URL começa com `https://…/media-tmp/{ulid}/`. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:123-130
- [ ] MIDIA-296 — `test_publish_reaproveita_copia_valida_sem_gravar_de_novo`: segunda publicação devolve a mesma URL e caminho; 1 arquivo na pasta do ulid. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:132-144
- [ ] MIDIA-297 — `test_publish_regrava_quando_a_copia_registrada_venceu_ou_sumiu`: cópia vencida → novo nome e o antigo some; arquivo apagado do disco → regrava. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:146-167
- [ ] MIDIA-298 — `test_mime_invalido_e_recusado_e_nada_e_gravado`: texto chamado `.jpg` → erro com o nome, `text/plain` e `image/jpeg`; colunas nulas; pasta do ulid não criada. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:169-186
- [ ] MIDIA-299 — `test_origem_ausente_ou_nao_suportada_gera_erro_acionavel`: `local_path` inexistente → erro contendo "Envie a mídia novamente". — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:188-198
- [ ] MIDIA-300 — `test_origem_externa_ainda_nao_e_suportada`: asset `google_drive` sem conexão → erro contendo "Google Drive" (hoje a mensagem de conexão inexistente). — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:200-212
- [ ] MIDIA-301 — `test_release_remove_arquivo_pasta_e_limpa_colunas`: libera arquivo e pasta, zera colunas; liberar de novo não falha. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:214-232
- [ ] MIDIA-302 — `test_purge_expired_remove_so_as_vencidas_de_todos_os_clientes`: com contexto restrito ao cliente A, expurga 2 vencidas (A e B, uma com expiração = agora) e mantém a válida; segunda chamada → 0. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:234-267
- [ ] MIDIA-303 — `test_sweep_orphans_remove_pastas_sem_asset_e_preserva_as_validas`: remove a pasta de asset sem cópia registrada e a de ULID inexistente (2), preserva a válida e o `.htaccess`; segunda chamada → 0. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:269-292
- [ ] MIDIA-304 — `test_sweep_orphans_ignora_pastas_que_nao_sao_ulid_e_recusa_pasta_do_sistema`: pasta `backup-manual` fica; apontar para raiz do app, `public`, `storage` ou `storage/app` → erro "pasta do sistema". — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:294-313
- [ ] MIDIA-305 — `test_sweep_orphans_sem_diretorio_nao_falha`: sem pasta da ponte → 0. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:315-319
- [ ] MIDIA-306 — `test_htaccess_e_criado_junto_com_o_diretorio`: primeira publicação cria a pasta com `.htaccess` idêntico ao versionado, contendo `Options -Indexes`. — fonte: tests/Feature/Media/PublicMediaBridgeTest.php:321-330

### tests/Feature/Media/CleanupTempMediaCommandTest.php

- [ ] MIDIA-307 — `test_comando_expurga_vencidas_e_so_varre_orfaos_quando_pedido`: sem `--orfaos` → "1 cópia(s) vencida(s) removida(s).", nada sobre órfãs, órfã preservada; com `--orfaos` → "0 cópia(s)…" e "1 pasta(s) órfã(s) removida(s).", válida preservada. — fonte: tests/Feature/Media/CleanupTempMediaCommandTest.php:57-83
- [ ] MIDIA-308 — `test_agendamentos_da_ponte_estao_registrados_sem_schedule_command`: `limpar-ponte` = `0 * * * *` e `varrer-ponte-orfaos` = `0 5 * * *`, ambos callback com `withoutOverlapping`. — fonte: tests/Feature/Media/CleanupTempMediaCommandTest.php:85-100

### tests/Feature/Integrations/CloudOAuthTest.php

- [ ] MIDIA-309 — `test_conectar_google_redireciona_com_drive_file_offline_e_state_na_sessao`: redireciona para `https://accounts.google.com/o/oauth2/v2/auth?` com `access_type=offline`, `prompt=consent`, escopo `drive.file` (e não `drive`), `redirect_uri` `…/oauth/google/callback`; sessão com o mesmo `state`, `provider = google_drive` e o `client_id`. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:69-90
- [ ] MIDIA-310 — `test_conectar_microsoft_usa_o_tenant_common_com_offline_access_e_sites_read_all`: redireciona para `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?` com `offline_access`, `Sites.Read.All` e `Files.Read`. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:92-105
- [ ] MIDIA-311 — `test_provedor_desconhecido_e_404_e_sem_credenciais_explica_o_que_preencher`: `dropbox` → 404; sem `client_secret` → volta à página do cliente com erro `cloud` contendo "GOOGLE_CLIENT_ID". — fonte: tests/Feature/Integrations/CloudOAuthTest.php:107-121
- [ ] MIDIA-312 — `test_criador_e_usuario_do_portal_nao_conectam_nuvem`: criador → 403; client_admin → 302 ou 403; nenhuma conexão criada. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:123-138
- [ ] MIDIA-313 — `test_callback_google_cria_a_conexao_com_tokens_criptografados_e_consentimento`: conexão Google com `account_id` "109876543210987654321", e-mail da conta, `connected`, tokens `ya29.`/`1//`, escopo `drive.file`, expiração entre 55 e 61 min, `consent_given_by`; no banco os tokens estão cifrados e fora do `toArray()`; troca com `authorization_code`, código e `redirect_uri` corretos; auditoria `consent` com autor e sem token nem `client_secret`. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:140-181
- [ ] MIDIA-314 — `test_callback_microsoft_cria_a_conexao_com_o_email_do_graph`: conexão OneDrive com `account_id` do Graph, e-mail `joao@agencia.onmicrosoft.com`, tokens `EwB`/`M.C5`, escopo `Sites.Read.All`. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:183-201
- [ ] MIDIA-315 — `test_state_invalido_expirado_ou_de_outro_provedor_devolve_403_sem_chamar_a_api`: `state` forjado, `state` do Google no callback da Microsoft e pedido expirado → 403; nenhuma chamada HTTP; nenhuma conexão. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:203-228
- [ ] MIDIA-316 — `test_usuario_que_cancelou_ou_api_com_erro_recebe_mensagem_e_nunca_500`: `error=access_denied` → erro "não foi concluída"; `invalid_grant` na troca → erro com "Reconectar"; nenhuma conexão. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:230-250
- [ ] MIDIA-317 — `test_reconectar_atualiza_a_conexao_existente_e_preserva_o_refresh_token_quando_nao_vem_outro`: conexão expirada da mesma conta é atualizada (continua 1), fica `connected`, `last_error` nulo, token novo, refresh token antigo preservado e o asset continua ligado. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:252-284
- [ ] MIDIA-318 — `test_desconectar_revoga_os_tokens_e_avisa_quantos_arquivos_dependem`: status com "2 arquivo(s)"; conexão `revoked` sem tokens; os 2 assets continuam; gestor de outro cliente → 403. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:286-313
- [ ] MIDIA-319 — `test_token_para_o_picker_sai_so_para_quem_alcanca_o_cliente_e_renova_se_venceu`: 200 com `Cache-Control: no-store, private`, `api_key`, `app_id` "123456789012" e token renovado (gravado na conexão); criador → 200; gestor de outro cliente → 403; conexão OneDrive → 404. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:315-341
- [ ] MIDIA-320 — `test_token_para_o_picker_com_refresh_revogado_marca_a_conexao_e_responde_409`: refresh recusado → 409 com `erro` contendo "Reconectar"; conexão `expired`. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:343-354
- [ ] MIDIA-321 — `test_pagina_do_cliente_mostra_conectar_e_as_conexoes_com_reconectar_quando_preciso`: gestor vê "Arquivos na nuvem", "Conectar Google Drive", "Conectar OneDrive", os e-mails das conexões, "Reconectar", "Desconectar", a URL de desconexão e a de conexão Microsoft; criador não vê "Conectar Google Drive" nem "Desconectar". — fonte: tests/Feature/Integrations/CloudOAuthTest.php:356-383

### tests/Feature/Publishing/CloudMediaPublishingTest.php

- [ ] MIDIA-322 — `test_imagem_do_google_drive_e_publicada_de_ponta_a_ponta_sem_download_manual`: post com mídia do Drive é publicado; a Graph API recebe `image_url` da ponte terminando em `.jpg` (não link do Drive); houve download `alt=media`; depois a cópia é liberada e `local_path` continua nulo. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:64-98
- [ ] MIDIA-323 — `test_video_do_onedrive_reaproveita_o_download_quando_o_job_e_reexecutado`: duas publicações pela ponte → mesma URL e um único download `/content`. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:100-116
- [ ] MIDIA-324 — `test_conexao_expirada_ou_arquivo_sumido_falha_de_vez_com_instrucao_para_reconectar`: conexão expirada → post `failed`, permanente, erro com "Reconectar"; arquivo 404 no Drive → `failed`, permanente, "não existe mais no Google Drive"; nenhum container criado. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:118-149
- [ ] MIDIA-325 — `test_renovacao_diaria_das_conexoes_de_nuvem_avisa_quando_o_acesso_foi_perdido`: "1 renovada(s), 1 expirada(s), 0 adiada(s)."; Google renovada; Microsoft `invalid_grant` → `expired` e notificação `CloudConnectionExpired` ao gestor (uma só); conexão já expirada intocada; agendamento `renovar-tokens-nuvem` registrado. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:151-174
- [ ] MIDIA-326 — `test_source_sem_conexao_falha_com_mensagem_e_source_upload_continua_igual`: asset OneDrive sem conexão → "conexão com essa conta não existe mais"; upload continua publicando pela ponte. — fonte: tests/Feature/Publishing/CloudMediaPublishingTest.php:176-195

### tests/Unit/Domain/PlatformMediaValidatorTest.php

- [ ] MIDIA-327 — `test_imagem_4_por_5_passa_no_feed`: 1080×1350, 1,2 MB, JPEG → passa em "Imagem no feed". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:30-35
- [ ] MIDIA-328 — `test_imagem_panoramica_demais_e_reprovada_com_a_proporcao_em_texto`: 1920×600 → erro com o nome e "entre 4:5 e 1.91:1". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:37-46
- [ ] MIDIA-329 — `test_imagem_acima_de_8_mb_e_reprovada`: 12 MB → "limite para imagem é 8 MB". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:48-56
- [ ] MIDIA-330 — `test_imagem_estreita_demais_e_reprovada`: 200×250 → "mínimo é 320px". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:58-63
- [ ] MIDIA-331 — `test_gif_nao_e_aceito_pelo_instagram`: `image/gif` → "apenas JPEG e PNG". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:65-70
- [ ] MIDIA-332 — `test_reel_acima_de_90_segundos_e_reprovado`: vídeo de 120 s em Reel → "limite para Reel é 90s". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:72-80
- [ ] MIDIA-333 — `test_story_acima_de_60_segundos_e_reprovado`: 75 s em Story → "limite para Story é 60s". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:82-87
- [ ] MIDIA-334 — `test_video_de_feed_curto_demais_e_reprovado`: 2 s, 1080×1080, vídeo de feed → "ao menos 3s". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:89-94
- [ ] MIDIA-335 — `test_reel_fora_de_9_por_16_gera_aviso_e_nao_erro`: 30 s, 1080×1080 em Reel → passa, com aviso contendo "9:16". — fonte: tests/Unit/Domain/PlatformMediaValidatorTest.php:96-105

### Testes de outros subsistemas que exercitam mídia

- [ ] MIDIA-336 — `Phase2PagesTest::test_paginas_da_fase_2_renderizam`: `/painel/biblioteca` abre (200) com "Biblioteca" para o gestor; `test_menu_nao_marca_mais_calendario_biblioteca_e_tarefas_como_em_breve`: o menu tem o link da biblioteca sem "em breve". — fonte: tests/Feature/Posts/Phase2PagesTest.php:33-51
- [ ] MIDIA-337 — `ComposerAcceptanceTest`: `test_composer_bloqueia_envio_sem_midia`, `test_composer_bloqueia_o_decimo_primeiro_item_do_carrossel` (11ª mídia recusada, ficam 10, erro em `media`), `test_carrossel_com_um_item_so_e_bloqueado` e `test_story_em_conta_creator_e_bloqueado` cobrem os limites de quantidade e a regra de Story com os textos de MIDIA-141. — fonte: tests/Feature/Posts/ComposerAcceptanceTest.php:85-185
- [ ] MIDIA-338 — `Phase7HardeningTest`: a exportação LGPD inclui `miniaturas/{ulid}.webp`; a exclusão LGPD apaga o asset (inclusive da lixeira) e o original do disco. — fonte: tests/Feature/System/Phase7HardeningTest.php:154-236

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (sem worker,
sem ffmpeg, requisição de ~10 s, sem symlink, Apache servindo uma pasta
pública) e como deve ficar no webapp segundo `docs/ARQUITETURA.md`:

1. **Ponte de mídia por cópia** (`PublicMediaBridge`: copia o original para
   `MEDIA_BRIDGE_PATH` = `public_html/media-tmp`, nome `{ulid}/{32 hex}.{ext}`,
   `public_temp_path`/`public_temp_expires_at`, reaproveitamento da cópia
   válida, `release`) → **URL assinada `/m/<token>`** (route handler
   `src/app/m/[token]/route.ts`): token HMAC com o `ulid` e expiração de
   **6 h**, servindo o original direto do `STORAGE_PATH` (upload) ou do
   temporário da nuvem, **sem cópia**. Mantêm-se: a allowlist pelo MIME real
   (`image/jpeg`, `image/png`, `video/mp4`, `video/quicktime`) conferida
   **antes** de emitir a URL, com a mesma mensagem de "MIME recusado";
   `Content-Type` exato desse MIME; HTTPS obrigatório (a Meta só baixa por
   HTTPS — o `APP_URL` atrás do Caddy já é https, e a regra "http → https"
   deixa de ser necessária); sem listagem; `X-Robots-Tag: noindex` (o
   `.htaccess` usava `noindex, nofollow, noarchive` e `Cache-Control: private,
   max-age=600`). Token inválido, adulterado ou vencido não serve o arquivo.
   As colunas `public_temp_path`/`public_temp_expires_at` continuam no schema
   sem uso (mesmos nomes, para a importação — ARQUITETURA §3.1).
2. **Expurgo e varredura da ponte** (`media:cleanup-temp` horário
   `limpar-ponte`, `--orfaos` diário às 05:00 `varrer-ponte-orfaos`,
   `purgeExpired`, `sweepOrphans`, proteção contra varrer pasta do sistema,
   `.htaccess` recriado, `release` após publicar) → **desaparecem**: não há
   cópia para apagar; a URL expira sozinha. Os itens de cópia, liberação,
   expurgo, órfãs e `.htaccess` (MIDIA-112, MIDIA-114 a MIDIA-120) e os testes
   correspondentes (MIDIA-293 a MIDIA-297, MIDIA-301 a MIDIA-308) viram testes
   de assinatura/expiração do `/m/<token>` (extensão/`Content-Type` pelo MIME
   real, mesma URL dentro da validade na reexecução do job, token vencido ou
   adulterado recusado). Continuam valendo como estão a allowlist e as
   mensagens de origem (MIDIA-113, MIDIA-298 a MIDIA-300).
3. **Mensagens de configuração da ponte** (`unwritable`, `misconfigured`:
   `MEDIA_BRIDGE_PATH`, `MEDIA_BRIDGE_URL`, "pasta do sistema") e o
   instalador web que preenche `MEDIA_BRIDGE_PATH`/`MEDIA_BRIDGE_URL` → fora;
   configuração validada pelo `env.ts` (zod) no boot.
4. **Pasta temporária da nuvem** (`CLOUD_TEMP_PATH` = `storage/app/cloud-tmp`,
   TTL 2 h, expurgo pelo mesmo comando horário) → `STORAGE_PATH/tmp` com o
   agendador **`limpar-temporarios`** (de hora em hora) no worker. Como o
   temporário passa a ser servido diretamente pela URL assinada, ele precisa
   existir enquanto a Meta pode baixá-lo: TTL do temporário ≥ validade do
   token (6 h) ou removido só depois que a publicação termina. Mantêm-se o
   reaproveitamento por `ulid` (reexecução do job não baixa de novo), o nome
   sanitizado e a regra de que o original da nuvem não fica guardado (só
   referência + derivados).
5. **Sem ffmpeg**: vídeo sem miniatura/preview (a rota de miniatura devolve o
   próprio vídeo como `image/webp`), sem largura/altura e sem duração (as
   regras de duração e proporção de vídeo nunca rodam para upload) →
   **ffprobe** preenche `width`, `height`, `duration_ms` no upload e no import,
   e **ffmpeg** extrai um quadro de capa que vira miniatura e preview WebP
   (sharp). Assim as regras de vídeo (MIDIA-048 a MIDIA-050) passam a valer
   de fato, e MIDIA-244/MIDIA-245/MIDIA-248 deixam de acontecer.
6. **GD/Intervention e finfo** (escolhidos por serem as extensões garantidas
   no plano) → **sharp** para os derivados com os mesmos parâmetros (largura
   máx. 320/q72 e 1080/q82, WebP, sem ampliar, mesmos caminhos
   `clients/<id>/derivados/<ulid>-thumb.webp` e `-preview.webp`) e
   **file-type** para o MIME real por assinatura. Atenção: `file-type` não
   identifica texto puro (devolve indefinido); onde o Laravel diz
   "(text/plain)" o webapp dirá "(desconhecido)" — ajustar o teste
   equivalente a `test_mime_invalido_e_recusado_e_nada_e_gravado`.
7. **Upload do Livewire em pedaços** ("requisito de ambiente": requisição
   curta), regra padrão de 12 MB do upload temporário, limite de 60/min e
   `upload_max_filesize = 64M` do `.user.ini` → upload em stream por route
   handler/Server Action direto para `STORAGE_PATH`, com **tamanho máximo
   explícito** e mensagem pt-BR própria. O valor coerente com o resto do
   sistema é 100 MB (limite de vídeo da Meta, já usado em
   `cloud_temp.max_bytes`); registrar a decisão em `docs/ARQUITETURA.md`.
8. **Import da nuvem síncrono** dentro da requisição Livewire (download de até
   100 MB com timeout de 40 s, contra o limite de ~10 s) → sem o limite de
   10 s pode continuar síncrono na Server Action, ou ir para a fila
   `default` do BullMQ (ARQUITETURA §1: trabalho lento vai para job), mantendo
   o feedback "{nome} entrou na biblioteca." e a seleção automática no
   composer.
9. **Timeouts curtos** (8 s por chamada, conexão ≤ 3 s, download 40 s,
   motivados pela janela de requisição/cron) → podem ser mantidos para as
   chamadas de API; o download para publicar roda no worker e o timeout deve
   ser configurável.
10. **Agendamentos com `Schedule::call` + `withoutOverlapping`**
    (`renovar-tokens-nuvem` 03:20 UTC) → `upsertJobScheduler` do BullMQ no
    worker, mesmo nome e horário (ARQUITETURA §6); a notificação
    `CloudConnectionExpired` sai pela fila `mail` + registro in-app (mesma
    forma do `notifications` do Laravel), com Web Push opcional para a equipe.
11. **Callback OAuth em `/oauth/{google|microsoft}/callback`** (caminho fixo
    cadastrado nos consoles) → ARQUITETURA lista `api/oauth/*/callback`:
    ou manter o mesmo caminho público (evita recadastrar), ou recadastrar
    `GOOGLE_REDIRECT_URI`/`MS_REDIRECT_URI` no Google Cloud e no Entra ID na
    troca. O `state` (40 caracteres, provedor, `client_id`, validade de 15 min,
    uso único) sai da sessão do Laravel para Redis ou cookie httpOnly
    assinado, amarrado ao usuário logado. CSP: `form-action`/navegação para
    `accounts.google.com` e `login.microsoftonline.com`.
12. **Tokens com cast `encrypted` (APP_KEY do Laravel) e `$hidden`** →
    `encryptSecret`/`decryptSecret` (AES-256-GCM); o importador decifra com a
    chave do Laravel e recifra. A rota de token do Picker continua sendo o
    único ponto de saída, com `Cache-Control: no-store`. `SecretMask` → mesma
    máscara (4 + "…" + 4) e `redact` do pino nos logs.
13. **Livewire/Alpine** (`MediaLibrary`, `CloudPicker`, eventos
    `midia-importada`/`midia-selecionada`, `$wire.import(id)`, Alpine
    `googlePicker`) → componentes cliente React chamando Server Actions finas
    que delegam aos casos de uso em `src/server/modules/media` e
    `src/server/modules/cloud`. Ids inteiros nas ações e no payload da
    notificação → **ULID** (id inteiro nunca sai do servidor). O evento sem
    ouvinte (`midia-selecionada`) deve virar seleção real no composer.
14. **Google Picker carregado do CDN** (`https://apis.google.com/js/api.js`)
    → mesmo carregamento sob demanda num componente cliente; a CSP do
    `proxy.ts` precisa de `frame-src` para o Picker (ARQUITETURA §10) e o
    script injetado precisa ser aceito pelo `script-src 'nonce-…'
    'strict-dynamic'`.
15. **Rotas de entrega `/midia/{ulid}/{miniatura,preview,original}` com
    sessão do Laravel** → `/api/midia/[ulid]/{miniatura,preview,original}`
    (route handler) com a mesma policy (403 para outro cliente, 404 para
    ULID inexistente ou arquivo ausente), `Cache-Control: private,
    max-age=3600` e `X-Content-Type-Options: nosniff`. A página do link
    mágico precisa de um meio de mostrar a mídia ao visitante anônimo (hoje
    as imagens não carregam) — decidir (ex.: URL assinada de curta duração
    presa ao link).
16. **`ClientScope` implícito** na listagem, na deduplicação e na busca de
    vínculo do import → `tenantScope(ctx, mediaAssets.clientId)` explícito;
    expurgo/renovação no worker com `systemContext()`.
17. **MySQL** (`LIKE` sem diferenciar maiúsculas pela collation) →
    PostgreSQL: busca por nome com `ILIKE`, escapando `%` e `_`.
18. **Rotina "R8 — o original da nuvem nunca fica no servidor"** (justificada
    por espaço e inodes da hospedagem) → **mantida** por paridade
    (ARQUITETURA §7: baixa para `STORAGE_PATH/tmp` só na hora de publicar).
    `cloud_connections.client_id` nulável ("conexão da agência", sem uso)
    permanece nulável para a importação.

## Itens acrescentados pela revisão

### Autorização e entrada nas ações da biblioteca e do seletor

- [ ] MIDIA-339 — O envio pela biblioteca autoriza só a permissão **global** (`create` em MediaAsset = `media.upload`, sem registro) e não confere se o usuário alcança o cliente da biblioteca; quem impede trocar de cliente é o snapshot do Livewire (a propriedade `client` não pode ser adulterada pelo navegador). `folderId` (biblioteca e seletor) é propriedade pública não validada: o asset entra com qualquer `folder_id` enviado, sem conferir se a pasta é do cliente. No seletor, `browse`, `up`, `close`, a troca de conta e a listagem (`items`) não reautorizam (só `open` e `import` autorizam); `connection()` só acha conexões do cliente aberto, então um `connectionId` de outro cliente é tratado como "sem conexão" ("Escolha uma conexão antes de importar."). No webapp a Server Action recebe o ULID do cliente e da pasta do navegador: autorizar `media.upload` **no cliente** (policy com registro), validar que a pasta pertence ao cliente e autorizar toda listagem de pasta da nuvem. — fonte: app/Livewire/Media/MediaLibrary.php:46, 64-72; app/Livewire/Media/CloudPicker.php:38, 75-140, 181-188; app/Policies/MediaAssetPolicy.php:26-29

### Upload e biblioteca

- [ ] MIDIA-340 — O envio captura **qualquer** exceção (`Throwable`) e mostra a mensagem crua no campo `uploads`, sem `report()`: falha técnica (GD/Intervention, disco cheio, banco) aparece em inglês ou com detalhe interno e não vai para o log. Como não há transação, falha **depois** de criar o registro (ao codificar ou gravar os derivados — só a leitura da imagem é protegida) deixa o asset criado, com o original no disco e sem miniatura/preview; reenviar o mesmo arquivo cai na duplicata (MIDIA-021) e os derivados nunca são refeitos. — fonte: app/Livewire/Media/MediaLibrary.php:70-76; app/Actions/Media/StoreUploadedMedia.php:79-105; app/Services/Media/MediaProcessor.php:79-99
- [ ] MIDIA-341 — Busca ou filtro de tipo sem resultado mostra o mesmo estado vazio da biblioteca vazia ("Nenhum arquivo aqui ainda" + "Envie imagens e vídeos por este formulário…"): não há mensagem de "nenhum resultado para a busca" nem botão de limpar filtros. No webapp, o estado vazio de busca deve dizer o próximo passo (limpar a busca). — fonte: resources/views/livewire/media/media-library.blade.php:38-44; app/Livewire/Media/MediaLibrary.php:127-138
- [ ] MIDIA-342 — Fora do modo seleção, clicar na miniatura não faz nada (o botão não tem ação): não há tela de detalhe, preview ampliado, renomear, editar `tags`, mover para pasta nem baixar o original. A rota `/midia/{ulid}/original` não tem link em nenhuma tela, e `/preview` só é usada nas páginas de aprovação por link mágico (que não carregam para anônimo, MIDIA-270); todas as demais telas usam a miniatura de 320 px. — fonte: resources/views/livewire/media/media-library.blade.php:50-52; resources/views/approval/post.blade.php:14; resources/views/approval/lote.blade.php:10; resources/views/partials/instagram-preview.blade.php:16, 33, 53
- [ ] MIDIA-343 — O seletor de clientes da biblioteca lista todo cliente alcançável e não excluído, **em qualquer status** (`active`, `paused`, `churned`): cliente pausado ou encerrado continua recebendo upload e import. — fonte: app/Http/Controllers/Agency/MediaController.php:20-33; app/Support/Enums/ClientStatus.php:9-11
- [ ] MIDIA-344 — `MediaAsset` e `MediaFolder` **não são auditados** (sem o trait `Auditable`): upload, import e exclusão de mídia não geram linha em `activity_log`. Na nuvem, só `CloudConnection` é auditada (MIDIA-010, MIDIA-066, MIDIA-075). — fonte: app/Models/MediaAsset.php:18-26; app/Models/MediaFolder.php:15-20; app/Models/CloudConnection.php:24-27
- [ ] MIDIA-345 — A extensão do nome em disco vem do nome enviado pelo navegador, sem conferir com o MIME real: um JPEG legítimo chamado `foto.php` ou `foto.html` é gravado como `clients/{id}/midia/{ULID}-foto-{8}.php` (não é servido nem executado, porque o disco é privado e a entrega usa o `mime_type` gravado). No temporário da nuvem, a extensão vem do nome no provedor (`[a-z0-9]{1,5}`, senão `bin`). No webapp: derivar a extensão do MIME detectado (mesma tabela da ponte, MIDIA-113, mais `webp`/`gif`) ou manter a regra, mas nunca servir pela extensão. — fonte: app/Services/Media/MediaProcessor.php:102-115; app/Services/Media/CloudTempStore.php:27-28
- [ ] MIDIA-346 — Orientação EXIF: `width`/`height` são lidos do cabeçalho com `getimagesize`, que **ignora** a tag Orientation, enquanto os derivados são gerados pelo Intervention 3 com auto-orientação ligada por padrão (comportamento do framework, `new ImageManager(new Driver)` sem opções). Foto de celular em retrato com Orientation 6/8 grava largura e altura trocadas: o rótulo "{largura}×{altura}" sai invertido e a regra de proporção do composer avalia a foto deitada (ex.: retrato 9:16 vira 16:9 e passa no feed; retrato 3:4 vira 4:3), embora a miniatura apareça em pé. No webapp com sharp (`metadata()` também devolve as dimensões cruas e a `orientation`): decidir entre replicar ou gravar as dimensões já orientadas, e registrar. — fonte: app/Services/Media/MediaProcessor.php:55-60, 75-99; app/Providers/AppServiceProvider.php:46; composer.lock (intervention/image 3.11.8)

### Regras da plataforma

- [ ] MIDIA-347 — Textos que contradizem a regra: a proporção é arredondada a 4 casas antes de comparar e o rótulo usa tolerância de 0,02, então uma proporção reprovada perto do limite aparece com o rótulo do próprio limite — 1080×1366 (0,7906) → "proporção 4:5 fora do aceito pelo feed (entre 4:5 e 1.91:1)"; 1920×1000 (1,92) → "proporção 1.91:1 fora do aceito…". Os segundos são truncados com `(int)`: Reel de 90,5 s → "90s de duração — o limite para Reel é 90s"; vídeo de feed de 2,9 s → "2s — vídeo de feed precisa de ao menos 3s". No webapp: replicar ou corrigir o texto (ex.: duas casas para proporção perto do limite, arredondar a duração para cima) e registrar. — fonte: app/Services/Media/PlatformMediaValidator.php:104-114, 137-152, 170-182; app/Models/MediaAsset.php:95-102
- [ ] MIDIA-348 — O composer não confere se o tipo da mídia combina com o tipo do post: imagem anexada a Reel ou a "Vídeo no feed" é validada como imagem (com a regra de proporção do feed, já que não é Story) e passa; na publicação vai como `video_url` do container de Reel. Vídeo em "Imagem no feed" (MIDIA-249) vai como `image_url`. Em ambos os casos a Meta recusa só na hora de publicar. Story escolhe imagem ou vídeo pela mídia. — fonte: app/Services/Media/PlatformMediaValidator.php:46-51, 104-114; app/Services/Publishing/MediaContainerBuilder.php:30-47; app/Livewire/Posts/PostComposer.php:248-251

### Importação e seletor de nuvem

- [ ] MIDIA-349 — Import que cai em "já vinculado" (MIDIA-085) ou em duplicata por checksum (MIDIA-087) devolve o asset existente e o seletor mostra mesmo assim o feedback verde ""{filename do existente}" entrou na biblioteca." e emite `midia-importada` (no modo seleção, marca o existente), embora nada novo tenha entrado; o nome exibido é o do asset existente (talvez o nome de um upload). A checagem de "já vinculado" só acontece **depois** de buscar e validar os metadados no provedor: se o arquivo foi apagado lá, reimportar um arquivo já vinculado falha com "O arquivo não existe mais no {provedor}…", embora o asset esteja na biblioteca. — fonte: app/Actions/Media/ImportCloudFile.php:50-66, 83-88; app/Livewire/Media/CloudPicker.php:160-177
- [ ] MIDIA-350 — Cada `import` começa limpando o erro e o feedback do seletor. Com multisseleção no Google Picker, cada documento escolhido chama `$wire.import(id)` no mesmo instante e os imports rodam um depois do outro (o Livewire agrupa as chamadas — comportamento do framework): no fim só o resultado do **último** fica visível; erros dos anteriores somem sem ser vistos. No webapp: importar em lote e mostrar o resultado por arquivo. — fonte: app/Livewire/Media/CloudPicker.php:143-147, 176-177; resources/js/app.js:99-105
- [ ] MIDIA-351 — O Picker lê `resposta.json()` antes de olhar o status. Como a chamada manda `Accept: application/json`, o framework responde em JSON também a 403 da policy (`{"message": "This action is unauthorized."}`) e a 401 de sessão expirada (`{"message": "Unauthenticated."}`); sem a chave `erro`, a pessoa vê "Não foi possível obter acesso ao Google Drive. Reconecte a conta." — instrução errada para quem não tem permissão ou só precisa entrar de novo. Resposta que não é JSON (página de erro do servidor ou do proxy) faz o `json()` falhar e aparece a mensagem técnica do navegador (em inglês). — fonte: resources/js/app.js:62-68, 82-85; app/Http/Controllers/Integrations/CloudOAuthController.php:142-157
- [ ] MIDIA-352 — Os erros da pasta temporária usam as exceções da ponte: falhar ao criar `CLOUD_TEMP_PATH` dá "Não foi possível gravar a cópia pública em "{caminho}". Verifique se MEDIA_BRIDGE_PATH aponta para uma pasta gravável dentro do site." (cita a variável errada). No import, `MediaBridgeFailed` é `DomainException` (não `RuntimeException`), então não cai no ramo "erro de regra" do seletor: vira a mensagem genérica "Não foi possível importar o arquivo agora…" e é reportada. No webapp: mensagem própria para a pasta temporária e configuração validada no boot. — fonte: app/Services/Media/CloudTempStore.php:21-25, 81-90; app/Support/Exceptions/MediaBridgeFailed.php:18, 77-91; app/Livewire/Media/CloudPicker.php:161-173
- [ ] MIDIA-353 — Na publicação, o reaproveitamento do download recente (MIDIA-109) acontece **antes** de carregar e checar a conexão: dentro da validade do temporário (2 h), um post publica com o original já baixado mesmo que a conexão tenha sido desconectada, revogada ou expirado nesse intervalo. No webapp, com o temporário durando ao menos as 6 h do token (Adaptações, item 4), a janela aumenta: decidir se a conexão é checada antes do reaproveitamento. — fonte: app/Services/Media/CloudSourceReader.php:43-59

### Conexão OAuth com as nuvens

- [ ] MIDIA-354 — Só cabe um pedido de autorização de nuvem pendente por sessão (a chave `cloud_oauth` é sobrescrita; o Instagram usa outra chave): iniciar outra conexão de nuvem — outra aba, outro cliente, outro provedor ou o link "Reconectar" — antes de concluir a primeira faz o retorno da primeira dar 403 ("…não corresponde a um pedido iniciado aqui ou expirou…"). — fonte: app/Http/Controllers/Integrations/CloudOAuthController.php:33, 61-68, 76-88; app/Http/Controllers/Integrations/InstagramOAuthController.php:30
- [ ] MIDIA-355 — "Conectar {provedor}" e "Reconectar {provedor}" no seletor da biblioteca (inclusive dentro do composer) levam ao fluxo OAuth, que **sempre** volta para a página do cliente (`/painel/clientes/{ulid}`), não para a biblioteca ou o post em edição de onde a pessoa saiu. — fonte: resources/views/livewire/media/cloud-picker.blade.php:20-23, 63; app/Http/Controllers/Integrations/CloudOAuthController.php:97, 121-126
- [ ] MIDIA-356 — Os escopos concedidos não são conferidos na conexão: no consentimento granular da Google a pessoa pode desmarcar a permissão do Drive, e a conexão é gravada como `connected` com `scopes` sem `drive.file`; listar e baixar falham depois com HTTP 403 ("O Google Drive negou o acesso a este arquivo. Reconecte a conta aceitando todas as permissões…"). No webapp: avaliar recusar a conexão sem o escopo essencial, com mensagem que diga o que marcar. — fonte: app/Actions/Integrations/ConnectCloudAccount.php:61-83; app/Services/Integrations/Cloud/CloudApiException.php:116, 128
- [ ] MIDIA-357 — A classificação dos erros só lê o HTTP e o código (`error.status`/`error.code`/`error`), nunca `error.errors[].reason`: o limite de uso da Google respondido com HTTP 403 (motivos `userRateLimitExceeded`/`rateLimitExceeded`) cai em "HTTP 403", é tratado como **permanente** e mostra "…negou o acesso a este arquivo. Reconecte a conta…"; só HTTP 429 é tratado como limite temporário. — fonte: app/Services/Integrations/Cloud/CloudApiException.php:34-65, 102-131
- [ ] MIDIA-358 — O 403 de `state` inválido (MIDIA-160) aparece dentro da página de erro 403 padrão: título "Você não tem acesso a isto", textos genéricos de permissão e, abaixo, "Detalhe: {mensagem}". — fonte: resources/views/errors/403.blade.php:1-9; resources/views/errors/layout.blade.php:12-13; app/Http/Controllers/Integrations/CloudOAuthController.php:87
- [ ] MIDIA-359 — As contagens de arquivos que dependem de uma conexão ignoram assets excluídos (lixeira): "{n} arquivo(s) importado(s)" na página do cliente, `assets_afetados` da auditoria e o "{n} arquivo(s)…" do status de desconexão contam só os não excluídos (a relação também respeita o escopo de tenant de quem age). — fonte: resources/views/agency/clients/show.blade.php:115; app/Actions/Integrations/DisconnectCloudAccount.php:20; app/Http/Controllers/Integrations/CloudOAuthController.php:133-138

### Upload temporário do framework

- [ ] MIDIA-360 — Arquivo acima dos 12 MB do upload temporário do Livewire (MIDIA-271): a validação do endpoint temporário vale para o **lote inteiro**, e no envio múltiplo o erro chega com a chave `uploads.{n}` (o Livewire troca `files` pelo nome da propriedade), que a view não exibe (só `@error('uploads')`). Na prática nenhum arquivo do lote entra e nenhuma mensagem aparece (comportamento do framework; conferir no webapp que o limite gere mensagem pt-BR visível e por arquivo). — fonte: config/livewire.php:66-78; resources/views/livewire/media/media-library.blade.php:20, 36

### Testes não listados

- [ ] MIDIA-361 — `tests/Unit/Domain/SecretMaskTest.php` (máscara usada pelos clientes de nuvem, MIDIA-241): `test_mostra_so_os_4_primeiros_e_4_ultimos_caracteres` ("IGQVJXabcdefghijklmnopqrstuvwxyz" → "IGQV…wxyz"); `test_valor_curto_vira_mascara_completa` ("12345678" → "********", "abc" → "***", nulo e vazio → ""); `test_scrub_substitui_o_segredo_em_texto_e_em_url_codificada` (o segredo cru e o URL-encoded viram "IGQV…mnop", nulo e vazio na lista são ignorados, o resto do texto fica). — fonte: tests/Unit/Domain/SecretMaskTest.php:12-36; app/Support/SecretMask.php:18-52
