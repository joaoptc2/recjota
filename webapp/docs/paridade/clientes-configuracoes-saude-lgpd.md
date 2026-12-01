# Paridade — clientes, configurações, saúde do sistema e LGPD

> Critério de aceite da reescrita do subsistema **clientes e configurações do
> cliente, configurações/branding da agência, saúde do sistema e alertas,
> backup, LGPD, auditoria, cabeçalhos de segurança, páginas de erro e dashboard
> da agência**. Fonte de verdade: o Laravel na raiz do repositório. Todos os
> caminhos em "fonte" são relativos à raiz do repositório (a partir de
> `webapp/`, prefixe `../`). Cada item só deve ser marcado quando houver código
> **e** teste no webapp que o demonstrem. Itens descritos como "comportamento do
> framework" vêm do Laravel/pacotes (a pasta `vendor/` não está versionada); os
> demais estão no código do projeto. Usuários e convites da tela de
> Configurações estão detalhados em `auth-usuarios-permissoes.md`
> (AUTH-117 a AUTH-123 e AUTH-185 a AUTH-190) e aqui só aparecem por referência.

## Visão geral

O cliente é a unidade de tenant do sistema: a tabela `clients` (ULID na URL,
soft delete, status Ativo/Pausado/Encerrado, fuso e cor próprios) tem uma linha
opcional de configurações de aprovação em `client_settings` e as pessoas
vinculadas em `client_user`. No painel, a lista de clientes e a página de
detalhe só **leem** esses dados — o Laravel não tem tela para criar ou editar
cliente, configurações nem logo; a página de detalhe reúne configuração de
aprovação, contas do Instagram, conexões de nuvem, últimos posts, pessoas com
acesso e a seção **LGPD**: exportação em `.zip` (JSON por tabela + miniaturas,
sem tokens nem senhas, para quem pode `update` no cliente) e exclusão definitiva
(só o proprietário, digitando o nome do cliente; apaga arquivos, usuários do
portal exclusivos e o registro, com cascata, deixando o registro de auditoria
`erase` — e, no Laravel, também registros `deleted` automáticos com dados do
cliente e dos usuários removidos; ver CLIENTES-038, corrigido). Em
**Configurações** (owner/admin), a agência grava nome, e-mail de suporte e cor
primária na tabela `settings` (chaves fixas, cache de 1 h,
reserva no `.env`) e acompanha a **saúde do sistema**: batimento do agendador
(`system_heartbeats`, gravado a cada 15 min pelo `system:healthcheck`, parado
após 20 min), jobs falhados com "Tentar de novo", tokens vencendo em 7 dias,
tamanho da fila e os backups diários do banco (dump gzip às 02:30 UTC, 14 dias,
download por allowlist de nome). O mesmo comando envia ao proprietário alertas
por e-mail (cron parado, jobs falhados, tokens vencendo em 3 dias), no máximo um
por tipo a cada 12 h. Há um endpoint público `/health` (JSON, 200/503), auditoria
com valores antes/depois (spatie/activitylog, retenção de 365 dias), cabeçalhos
de segurança em toda resposta, páginas de erro em pt-BR que dizem o que fazer e
um dashboard da agência com o que exige ação agora.

## Regras de negócio

### Clientes: dados e modelo

- [ ] CLIENTES-001 — Tabela `clients`: `id`, `ulid` (único), `name` (obrigatório), `legal_name` (nulo), `document` (até 32 caracteres, nulo), `logo_path` (nulo), `brand_colors` (JSON, nulo), `timezone` (até 64, padrão `America/Sao_Paulo`), `contract_start` (data, nulo), `status` (até 16, padrão `active`, indexado), `notes` (texto, nulo), `created_by` (FK `users`, vira nulo se o usuário for apagado), `created_at`/`updated_at` e `deleted_at` (soft delete). — fonte: database/migrations/2026_09_14_190000_create_clients_table.php:11-26
- [ ] CLIENTES-002 — `status` é o enum `ClientStatus`: `active` → "Ativo" (selo verde), `paused` → "Pausado" (selo âmbar), `churned` → "Encerrado" (selo cinza); `isActive()` só é verdadeiro para `active`. — fonte: app/Support/Enums/ClientStatus.php:9-29; app/Models/Client.php:142-145
- [ ] CLIENTES-003 — Campos atribuíveis: `name`, `legal_name`, `document`, `logo_path`, `brand_colors`, `timezone`, `contract_start`, `status`, `notes`, `created_by`. `ulid` é gerado (ULID) na criação quando vazio e é a chave de rota; o id inteiro nunca aparece em URL. Casts: `brand_colors` array, `contract_start` data, `status` enum. — fonte: app/Models/Client.php:42-62; app/Models/Concerns/HasUlidKey.php:14-26
- [ ] CLIENTES-004 — Cor do cliente = `brand_colors.primary`; sem ela, a cor primária da agência (`agency.primary_color`, padrão `#4F46E5`). É usada no portal, na página de aprovação por link, no gráfico do painel de métricas e no relatório PDF. — fonte: app/Models/Client.php:137-140; config/agency.php:23; resources/views/layouts/portal.blade.php:4; resources/views/layouts/approval.blade.php:1; resources/views/livewire/reports/metrics-dashboard.blade.php:81; app/Services/Reports/MonthlyReportBuilder.php:40
- [ ] CLIENTES-005 — Fuso de exibição do cliente = `clients.timezone`; vazio → `AGENCY_DEFAULT_TIMEZONE` (padrão `America/Sao_Paulo`). Datas do contexto do cliente (posts, validade de token, autorização de nuvem, prazos) são convertidas para esse fuso só na apresentação; o banco guarda UTC. — fonte: app/Models/Client.php:132-135; config/agency.php:32; app/Support/Display.php:27-44
- [ ] CLIENTES-006 — Formatos de apresentação: data e hora `d/m/Y H:i`, data `d/m/Y`, hora `H:i`; valor nulo aparece como "—". Sem contexto explícito, usa o fuso do usuário logado e, sem usuário, o fuso padrão da agência. — fonte: app/Support/Display.php:21-59
- [ ] CLIENTES-007 — Vínculo pessoa × cliente em `client_user`: `client_id`, `user_id`, `role` (até 32), `is_primary_contact` (padrão falso), timestamps; único por (`client_id`, `user_id`), índice (`user_id`, `client_id`); apagado em cascata com o cliente ou o usuário. — fonte: database/migrations/2026_09_14_190000_create_clients_table.php:30-40; app/Models/Client.php:70-75
- [ ] CLIENTES-008 (corrigido) — O escopo de tenant do próprio `Client` age sobre a chave primária: owner/admin de agência veem todos os clientes; os demais só os vinculados em `client_user`; sem vínculo, nenhum (`1 = 0`); usuário de cliente com um único cliente fica travado nele (cliente ativo). Sem usuário autenticado (console, fila, link mágico) o escopo não restringe nada por conta própria. — fonte: app/Models/Client.php:64-68; app/Models/Scopes/ClientScope.php:18-56; app/Support/Tenancy/TenantContext.php:34-57; app/Http/Middleware/SetTenantContext.php:20-34
- [ ] CLIENTES-009 — Parâmetro de rota `{client}` é resolvido por `ulid` **sem** o escopo de tenant (mas respeitando o soft delete): ULID inexistente ou cliente excluído → 404; cliente de outro tenant → carrega e a policy nega com 403. — fonte: app/Providers/AppServiceProvider.php:122-140; app/Http/Controllers/Agency/ClientController.php:28-29
- [ ] CLIENTES-010 — Colunas auditadas do cliente: `name`, `legal_name`, `document`, `status`, `timezone`, `notes`, `brand_colors` (não entram `logo_path`, `contract_start`, `created_by`). — fonte: app/Models/Client.php:31-40
- [ ] CLIENTES-011 — Logo do cliente é entregue por `GET /midia/logo/{client}` (exige login e `view` no cliente), arquivo do disco privado como `image/webp`, `Cache-Control: private, max-age=3600`, `X-Content-Type-Options: nosniff`; sem logo ou arquivo ausente → 404. — fonte: routes/web.php:222-227; app/Http/Controllers/MediaController.php:42-58

### Configurações do cliente (`client_settings`)

- [ ] CLIENTES-012 — Tabela `client_settings`: `client_id` único (no máximo uma linha por cliente, cascata), `approval_required` (padrão verdadeiro), `internal_review_required` (padrão falso), `approval_deadline_hours` (inteiro pequeno sem sinal, padrão 48), `auto_publish_on_approval` (padrão falso), `min_approvals` (inteiro mínimo sem sinal, padrão 1), `notify_channels` (JSON, nulo), `brand_guidelines` (texto, nulo), timestamps. — fonte: database/migrations/2026_09_14_190000_create_clients_table.php:42-53
- [ ] CLIENTES-013 — Casts: três booleanos, `approval_deadline_hours` e `min_approvals` inteiros, `notify_channels` array. Atribuíveis: `client_id` e as sete colunas de configuração. — fonte: app/Models/ClientSetting.php:30-51
- [ ] CLIENTES-014 — Colunas auditadas: `approval_required`, `internal_review_required`, `approval_deadline_hours`, `auto_publish_on_approval`, `min_approvals` (não `notify_channels` nem `brand_guidelines`). — fonte: app/Models/ClientSetting.php:21-28
- [ ] CLIENTES-015 — A linha de configurações é opcional: nenhum fluxo a cria automaticamente com o cliente, e todo consumidor trata a ausência com reserva (ver itens seguintes). — fonte: app/Models/Client.php:77-80; database/seeders/DemoSeeder.php:96-105
- [ ] CLIENTES-016 — `approval_required = false` faz o post nascer com `approval_status = not_required`; ausente ou verdadeiro → `pending` (regra executada na criação do post). — fonte: app/Actions/Posts/CreatePost.php:28-33
- [ ] CLIENTES-017 — `internal_review_required = true`: "Enviar para aprovação" leva o post a "Em revisão interna" sem enviar e-mail ao cliente, com o status "Enviado para revisão interna.". — fonte: app/Livewire/Posts/PostComposer.php:353-362
- [ ] CLIENTES-018 — `approval_deadline_hours` define o prazo do pedido de aprovação; ausente → `agency.approval.default_deadline_hours` = **48**. A validade do link mágico = mín(prazo × 3, **168 h**). — fonte: app/Actions/Approvals/RequestApproval.php:24-25; app/Actions/Approvals/IssueApprovalLink.php:73-81; config/agency.php:39-44
- [ ] CLIENTES-019 — `auto_publish_on_approval = true`: ao aprovar, o post vai para "Agendado"; sem data marcada, `scheduled_at` = agora. Ausente ou falso → nada muda. — fonte: app/Actions/Approvals/SchedulePostAfterApproval.php:18-33
- [ ] CLIENTES-020 — `min_approvals` só é exibido e auditado: nenhum fluxo o consulta. `notify_channels` e `brand_guidelines` só são gravados/exportados. — fonte: resources/views/agency/clients/show.blade.php:24; app/Models/ClientSetting.php:21-39

### Lista e detalhe do cliente

- [ ] CLIENTES-021 — `GET /painel/clientes` autoriza `viewAny` (`clients.view` + usuário ativo) e lista os clientes do contexto de tenant, ordenados por `name`, com contagem de posts e de contas sociais e as configurações carregadas; não filtra por status (pausados e encerrados aparecem); excluídos (soft delete) não aparecem. — fonte: app/Http/Controllers/Agency/ClientController.php:13-24; routes/web.php:144
- [ ] CLIENTES-022 — `GET /painel/clientes/{client}` autoriza `view` (alcança o cliente + `clients.view`) e carrega configurações, contas sociais, conexões de nuvem, pessoas vinculadas (inclusive inativas) e os **10** últimos posts por `scheduled_at` decrescente, com a conta social. — fonte: app/Http/Controllers/Agency/ClientController.php:26-39; routes/web.php:145

### LGPD — exportação dos dados do cliente

- [ ] CLIENTES-023 — `POST /painel/clientes/{client}/exportar-dados` (login + área da agência) autoriza `update` no cliente e gera o arquivo na própria requisição (sem job). — fonte: routes/web.php:147-148; app/Http/Controllers/Agency/ClientDataController.php:22-29
- [ ] CLIENTES-024 — Arquivo `dados-{slug do nome}-{AAAAMMDD-HHMMSS}.zip` (hora UTC; slug translitera acentos) gerado em `storage/app/exports` (criada com permissão 0750); a resposta é download com o mesmo nome, cabeçalho `Cache-Control: no-store`, e o arquivo é apagado depois do envio. — fonte: app/Actions/Clients/ExportClientData.php:27-38; app/Http/Controllers/Agency/ClientDataController.php:26-28
- [ ] CLIENTES-025 — O zip tem um `.json` por conjunto, com JSON indentado, sem escapar Unicode nem barras: `cliente`, `configuracoes`, `pessoas`, `contas_sociais`, `conexoes_nuvem`, `posts`, `campanhas`, `midias`, `tarefas`, `briefings`, `eventos_de_agenda`, `relatorios`, `metricas_da_conta`, `auditoria`; mais `LEIA-ME.txt` e a pasta `miniaturas/`. — fonte: app/Actions/Clients/ExportClientData.php:40-46, 77-124
- [ ] CLIENTES-026 (corrigido) — A lista de exclusão do código é `access_token`, `refresh_token`, `password`, `remember_token`, `token_hash`, `raw` (e os links de aprovação usam só `except(['token_hash'])`). Mas nenhuma tabela tem coluna `token_hash`: o hash do link mágico fica em `approval_links.token` (SHA-256, 64 caracteres) e **sai** em `links_de_aprovacao`, contrariando o `LEIA-ME.txt` ("hashes de links não são exportados"). Tokens de conta social e de nuvem, senhas e o `raw` das métricas de fato não saem. No webapp: tirar também `approval_links.token` (seguir a intenção declarada no LEIA-ME) e registrar a divergência. — fonte: app/Actions/Clients/ExportClientData.php:71-73, 97, 133; database/migrations/2026_09_14_190500_create_approvals_table.php:34-37
- [ ] CLIENTES-027 — `cliente.json` = todas as colunas cruas de `clients`; `configuracoes.json` = colunas cruas de `client_settings` ou `null` se não houver linha. — fonte: app/Actions/Clients/ExportClientData.php:78-79
- [ ] CLIENTES-028 — `pessoas.json`: para cada usuário vinculado (agência ou portal), `nome`, `email`, `tipo` (`agency`/`client`), `papel_no_cliente` (`client_user.role`), `ativo` (booleano), `criado_em` (ISO 8601). — fonte: app/Actions/Clients/ExportClientData.php:80-87
- [ ] CLIENTES-029 — `posts.json`: todos os posts do cliente **inclusive excluídos**, cada um com `versoes`, `midias` (post_media), `aprovacoes`, `links_de_aprovacao`, `comentarios` (inclusive excluídos), `metricas` e `log_de_publicacao`. — fonte: app/Actions/Clients/ExportClientData.php:90-101
- [ ] CLIENTES-030 (corrigido) — `midias.json` inclui mídias excluídas; `contas_sociais`, `conexoes_nuvem`, `campanhas`, `tarefas`, `briefings`, `eventos_de_agenda`, `relatorios` saem sem o escopo de tenant e sem os excluídos (soft delete existe em contas sociais, campanhas, tarefas, briefings e eventos; conexões de nuvem e relatórios não têm); `metricas_da_conta` = métricas diárias das contas sociais **não excluídas** do cliente (conta em soft delete fica de fora junto com as métricas dela, embora os posts excluídos que apontam para ela saiam). — fonte: app/Actions/Clients/ExportClientData.php:75, 88-89, 102-109
- [ ] CLIENTES-031 — `auditoria.json`: registros de `activity_log` cujo alvo é o cliente **ou** cujo `properties.client_id` é o id do cliente, em ordem de id, com `quando` (ISO 8601), `evento`, `descricao`, `alvo` (`{Classe}#{id}`), `por` (id do autor) e `propriedades`. — fonte: app/Actions/Clients/ExportClientData.php:110-123
- [ ] CLIENTES-032 — `miniaturas/{ulid}.webp` para cada mídia do cliente (inclusive excluídas) cujo `local_thumb_path` existe no disco. — fonte: app/Actions/Clients/ExportClientData.php:48-54
- [ ] CLIENTES-033 — Cada exportação grava auditoria: `log_name = Client`, alvo = o cliente, autor = quem exportou, `event = export`, `properties = {arquivo: nome do zip}`, descrição "Dados do cliente exportados (LGPD)". — fonte: app/Actions/Clients/ExportClientData.php:58-63

### LGPD — exclusão definitiva

- [ ] CLIENTES-034 — `DELETE /painel/clientes/{client}` (login + área da agência): primeiro autoriza `delete` (só owner), depois valida `confirmacao` obrigatório e texto; `trim(confirmacao)` precisa ser **idêntico** ao nome do cliente (maiúsculas e acentos contam), senão volta com erro e nada é apagado. — fonte: routes/web.php:149; app/Http/Controllers/Agency/ClientDataController.php:31-41
- [ ] CLIENTES-035 (corrigido) — Arquivos primeiro: para cada mídia do cliente (inclusive excluídas, sem escopo) libera a cópia na ponte pública (erro ignorado) e apaga `local_path`, `local_thumb_path` e `local_preview_path`; apaga o PDF de cada relatório; apaga o logo; apaga a pasta `clients/{id}`. O contador `arquivos` soma 1 por caminho não nulo de mídia, por relatório e pelo logo (se houver) sempre que o `delete` não falha — e o disco local responde "ok" também quando o arquivo **já não existia** (comportamento do framework: o adaptador local do Flysystem não acusa arquivo ausente). Ou seja, conta caminhos tentados, não arquivos efetivamente apagados; a pasta não conta. — fonte: app/Actions/Clients/DeleteClientData.php:31-58; config/filesystems.php:32-41
- [ ] CLIENTES-036 — Depois, numa transação: usuários do portal (`type = client`) vinculados **só** a este cliente são desvinculados, têm as notificações apagadas e são excluídos (soft delete); cada um soma no contador `pessoas`. Usuários da agência e usuários do portal com outro cliente continuam. — fonte: app/Actions/Clients/DeleteClientData.php:60-74
- [ ] CLIENTES-037 — Na mesma transação apaga os registros de auditoria cujo alvo é o cliente e faz `forceDelete` do cliente; as chaves estrangeiras em cascata levam `client_user`, `client_settings`, `settings` do cliente, campanhas, contas sociais, conexões de nuvem, pastas e mídias, posts, aprovações, links de aprovação, comentários, tarefas, eventos de agenda, briefings, convites do cliente, conjuntos de hashtags e relatórios. — fonte: app/Actions/Clients/DeleteClientData.php:76-85; database/migrations/2026_09_14_190000_create_clients_table.php:32, 44; database/migrations/2026_09_14_190900_create_settings_table.php:15
- [ ] CLIENTES-038 (corrigido) — A intenção (comentário do código) é deixar um único registro, mas no Laravel ficam: (a) o registro explícito, sem alvo: `log_name = Client`, autor = quem excluiu, `event = erase`, `properties = {client_id, nome, pessoas_removidas}`, descrição "Cliente e todos os seus dados excluídos definitivamente (LGPD)"; (b) um registro automático `deleted` do Client, gerado pelo `forceDelete` **depois** de a auditoria do cliente ter sido apagada: alvo `Client#{id}`, `log_name = Client`, `properties.old` = `name`, `legal_name`, `document`, `status`, `timezone`, `notes`, `brand_colors`; (c) um `deleted` automático por usuário do portal removido (`log_name = User`, alvo o usuário, `properties.old` = `name`, `email`, `type`, `is_active`, `timezone`, `locale`). Os três têm como autor quem excluiu. O teste só confere que há um único `erase`. No webapp: decidir e registrar se reproduz (b) e (c) ou segue a intenção de um único registro sem dados pessoais (o que a LGPD pede). — fonte: app/Actions/Clients/DeleteClientData.php:69-73, 76-91; app/Models/Concerns/Auditable.php:17-28; tests/Feature/System/Phase7HardeningTest.php:243-245; comportamento do pacote spatie/laravel-activitylog 4.12 (evento `deleted` grava `old`, inclusive no soft delete e no `forceDelete`)
- [ ] CLIENTES-039 — Sucesso redireciona para `/painel/clientes` com mensagem de status contendo nome, arquivos e pessoas removidas (texto em "Validações e mensagens"). — fonte: app/Http/Controllers/Agency/ClientDataController.php:43-50

### Configurações da agência (branding)

- [ ] CLIENTES-040 — Só três chaves existem: `agency.name`, `agency.support_email`, `agency.primary_color`, cada uma sobrescrevendo a config de mesmo nome; ler ou gravar outra chave lança `InvalidArgumentException("Configuração desconhecida: {chave}")`. — fonte: app/Support/Settings.php:24-29, 91-96
- [ ] CLIENTES-041 — Armazenamento: tabela `settings` (`key`, `value` JSON, `client_id` nulo, timestamps, único em (`key`, `client_id`)); configurações da agência têm `client_id` nulo; gravar faz upsert por (`key`, `client_id` nulo). — fonte: database/migrations/2026_09_14_190900_create_settings_table.php:11-19; app/Models/Setting.php:17-22; app/Support/Settings.php:47-58
- [ ] CLIENTES-042 — Leitura: todas as chaves conhecidas com `client_id` nulo, numa consulta, em cache `settings:agency` por **3600 s** (e memorizadas na instância). Valor salvo nulo ou vazio é ignorado e vale a reserva: o padrão passado ou a config do `.env` (`AGENCY_NAME` padrão "Recjota", `AGENCY_SUPPORT_EMAIL` padrão `contato@example.com`, `AGENCY_PRIMARY_COLOR` padrão `#4F46E5`). — fonte: app/Support/Settings.php:20-22, 34-45, 61-70; config/agency.php:13, 22-23
- [ ] CLIENTES-043 — Gravar uma chave invalida o cache e reaplica as configurações sobre `config('agency.*')` na mesma requisição. — fonte: app/Support/Settings.php:47-58, 72-89
- [ ] CLIENTES-044 — Em toda requisição web, um middleware aplica os valores salvos não vazios sobre `config('agency.*')`; se o banco falhar, o `.env` continua valendo sem erro. — fonte: app/Http/Middleware/ApplyAgencySettings.php:23-35; bootstrap/app.php:28-36
- [ ] CLIENTES-045 — Salvar branding: autoriza `create` em Setting; grava nome com `trim`, e-mail com `trim` + minúsculas e cor em **maiúsculas** (três gravações independentes); o campo de cor na tela também passa a maiúsculas; mostra a mensagem de sucesso. — fonte: app/Livewire/Settings/AgencySettings.php:68-92; app/Actions/Settings/SaveAgencyBranding.php:15-20
- [ ] CLIENTES-046 — A tela abre com os valores efetivos (salvo ou `.env`) dos três campos. — fonte: app/Livewire/Settings/AgencySettings.php:57-64
- [ ] CLIENTES-047 — Onde o branding aparece: nome da agência no título da aba e no topo do painel e das telas públicas, no assunto/assinatura dos e-mails, no relatório PDF e no `LEIA-ME.txt` da exportação; e-mail de suporte no rodapé das telas públicas (`mailto:`); cor primária só como reserva da cor do cliente. — fonte: resources/views/layouts/app.blade.php:21, 35, 71; resources/views/layouts/guest.blade.php:7, 13, 22; app/Notifications/SystemAlert.php:44; app/Services/Reports/MonthlyReportBuilder.php:42; app/Actions/Clients/ExportClientData.php:137; app/Models/Client.php:137-140

### Saúde do sistema: batimento e alertas

- [ ] CLIENTES-048 — Tabela `system_heartbeats`: `name` (único), `last_run_at` (nulo), `last_duration_ms` (inteiro sem sinal, nulo), `last_status` (até 16, padrão `ok`), `last_message` (texto, nulo), timestamps. A linha usada é `name = scheduler`. — fonte: database/migrations/2026_09_14_190900_create_settings_table.php:23-31; app/Console/Commands/SystemHealthcheck.php:42-53
- [ ] CLIENTES-049 — `isStale(minutos = 20)`: verdadeiro se `last_run_at` é nulo ou anterior a agora − minutos. — fonte: app/Models/SystemHeartbeat.php:36-40
- [ ] CLIENTES-050 — `system:healthcheck`: lê o batimento anterior, decide se ele estava parado (sem linha ou mais de **20 min**), grava/atualiza a linha `scheduler` com `last_run_at = agora`, `last_status = ok`, `last_message = null`, e então checa jobs falhados e tokens vencendo. — fonte: app/Console/Commands/SystemHealthcheck.php:28, 38-79
- [ ] CLIENTES-051 — Alerta "cron parado": só quando **existia** batimento anterior e ele estava parado; na primeiríssima execução (sem linha) não há alerta. Saída de console: "Agendador havia parado desde {ISO 8601 ou 'sempre'}.". — fonte: app/Console/Commands/SystemHealthcheck.php:55-71
- [ ] CLIENTES-052 — Alerta "jobs falhados": conta linhas de `failed_jobs` com `failed_at` posterior ao `last_run_at` do batimento anterior (sem batimento anterior, conta todas); zero → nada. — fonte: app/Console/Commands/SystemHealthcheck.php:82-102
- [ ] CLIENTES-053 (corrigido) — Alerta "tokens vencendo": contas sociais com status `connected` e `token_expires_at` ≤ agora + **3 dias** (inclui datas já passadas), de **todos** os clientes (escopo de tenant suspenso), por validade crescente; lista no texto "{identificação} ({cliente ou 'sem cliente'})" separados por ", ", onde identificação = "@usuário", ou o `display_name` se não há `username`, ou "conta". — fonte: app/Console/Commands/SystemHealthcheck.php:30, 74, 104-129; app/Models/SocialAccount.php:102-112, 149-152
- [ ] CLIENTES-054 — Trava de repetição: cada tipo (`cron_parado`, `jobs_falhados`, `tokens_vencendo`) sai no máximo uma vez a cada **12 h**, por gravação atômica da chave `system-alert:{tipo}` (só grava se não existir), feita **antes** de procurar destinatários. — fonte: app/Console/Commands/SystemHealthcheck.php:32, 132-138
- [ ] CLIENTES-055 — Destinatários: usuários de agência ativos com papel owner (admin não recebe); sem nenhum, só registra "Nenhum owner ativo para receber o alerta.". O alerta leva o link absoluto de `/painel/configuracoes`. — fonte: app/Console/Commands/SystemHealthcheck.php:140-159
- [ ] CLIENTES-056 — Painel de saúde considera o cron parado quando não há linha `scheduler` ou ela tem mais de **20 min** (`CRON_PARADO_MINUTOS`). — fonte: app/Livewire/Settings/AgencySettings.php:38-39, 206-215

### Jobs falhados e fila

- [ ] CLIENTES-057 — "Jobs falhados" = total de linhas em `failed_jobs`; a lista mostra os **10** mais recentes por `failed_at`, com nome = `payload.displayName` (ou "job" se o payload não for JSON), resumo = primeira linha da exceção (ou "sem mensagem"), data e fila. — fonte: app/Livewire/Settings/AgencySettings.php:217-238
- [ ] CLIENTES-058 — "Tentar de novo": autoriza `create` em Setting; se o uuid não está mais em `failed_jobs`, devolve a mensagem de "já saiu da lista"; senão roda `queue:retry` com o uuid (job volta para a fila original e sai de `failed_jobs`) e mostra a saída do comando ou a mensagem padrão; os contadores são recalculados. — fonte: app/Livewire/Settings/AgencySettings.php:258-265; app/Actions/System/RetryFailedJob.php:18-29
- [ ] CLIENTES-059 — "Fila" = total de linhas da tabela `jobs` (inclui jobs com atraso e reservados). — fonte: app/Livewire/Settings/AgencySettings.php:240-244
- [ ] CLIENTES-060 — "Tokens vencendo" no painel = contas `connected` com validade ≤ agora + **7 dias** (inclui já vencidas), de todos os clientes, por validade crescente. — fonte: app/Livewire/Settings/AgencySettings.php:246-256

### Backup do banco

- [ ] CLIENTES-061 — Comando `backup:database {--reter=14}`: cria `storage/app/backups` (0750) e grava `banco-{AAAA-MM-DD-HHMMSS}.sql.gz` (hora UTC). Retenção padrão **14 dias**, mínimo 1. — fonte: app/Console/Commands/BackupDatabase.php:20-31, 46
- [ ] CLIENTES-062 — Falha no dump: apaga o arquivo parcial, registra log de erro "Backup do banco falhou" com a mensagem, imprime "Backup falhou: {mensagem}" e sai com código de falha. — fonte: app/Console/Commands/BackupDatabase.php:33-41
- [ ] CLIENTES-063 — Sucesso: imprime "Backup gravado: {arquivo} ({n} tabela(s), {tamanho})." (tamanho em MB com 1 casa a partir de 1 MiB, senão KB sem casas, separador decimal vírgula), remove arquivos começando por `banco-` com data de modificação anterior a agora − retenção, imprime "{n} backup(s) antigo(s) removido(s)." e registra log "Backup do banco concluído" com arquivo, bytes e tabelas. — fonte: app/Console/Commands/BackupDatabase.php:43-73
- [ ] CLIENTES-064 (corrigido) — Conteúdo do dump: cabeçalho `-- Recjota: backup de {banco} ({driver})` e `-- Gerado em {AAAA-MM-DD HH:MM:SS} UTC`; no MySQL, `SET FOREIGN_KEY_CHECKS=0;` e `SET NAMES utf8mb4;` no início e `SET FOREIGN_KEY_CHECKS=1;` no fim; no SQLite, `PRAGMA foreign_keys=OFF;` e `BEGIN TRANSACTION;` no início e só `COMMIT;` no fim (as chaves não são religadas); tabela sem chave primária única é paginada por `OFFSET`; para **todas** as tabelas, `DROP TABLE IF EXISTS` + `CREATE TABLE` original + `INSERT` em lotes de **500** linhas (paginação pela chave primária); valores com escape correto (apóstrofo duplicado, aspas preservadas, `NULL`, booleanos 1/0); gzip nível 6; o resultado restaura no mesmo motor. — fonte: app/Services/Backup/DatabaseDumper.php:21, 27-60, 76-132, 156-171
- [ ] CLIENTES-065 — Na tela: lista arquivos de `storage/app/backups` cujo nome casa exatamente `^banco-\d{4}-\d{2}-\d{2}-\d{6}\.sql\.gz$`, do mais novo para o mais velho por data de modificação, no máximo **14**, com nome, tamanho em KB e data (modificação, UTC, exibida no fuso do usuário). — fonte: app/Livewire/Settings/AgencySettings.php:272-288
- [ ] CLIENTES-066 — Último backup com mais de **36 h** aparece em vermelho com aviso. — fonte: resources/views/livewire/settings/agency-settings.blade.php:88-92
- [ ] CLIENTES-067 — Download `GET /painel/configuracoes/backups/{arquivo}`: o parâmetro só aceita `[A-Za-z0-9.\-]+` (senão 404); autoriza `viewAny` em Setting (owner/admin; senão 403); nome fora da allowlist estrita → 404; arquivo inexistente → 404; resposta de download com `Content-Type: application/gzip` e `Cache-Control: private, no-store`. — fonte: routes/web.php:196-198; app/Http/Controllers/Agency/BackupController.php:18-32

### Auditoria (activity log)

- [ ] CLIENTES-068 (corrigido) — Models auditados registram automaticamente `created`, `updated`, `deleted` e, nos que têm soft delete (Client, User, Post, SocialAccount), também `restored`; só as colunas declaradas; `log_name` = nome curto do model; descrição = nome do evento; autor = usuário autenticado. Forma das propriedades por evento: `created` → `properties.attributes` com **todas** as colunas declaradas (inclusive as nulas); `updated` → só as declaradas que mudaram, em `attributes` (depois) e `old` (antes); alteração só de colunas não declaradas não gera registro, nem a restauração (só `deleted_at` mudou) gera `updated`; `deleted` (soft delete ou `forceDelete`) → **só** `properties.old` com todas as colunas declaradas, sem `attributes`. Mudança feita por consulta direta (`query()->update()`, cascata do banco) não gera registro. — fonte: app/Models/Concerns/Auditable.php:17-28; tests/Feature/AuditLogTest.php:19-33; comportamento do pacote spatie/laravel-activitylog 4.12 (`LogsActivity::eventsToBeRecorded`/`attributeValuesToBeLogged`)
- [ ] CLIENTES-069 — Models auditados e colunas: Client (name, legal_name, document, status, timezone, notes, brand_colors); ClientSetting (approval_required, internal_review_required, approval_deadline_hours, auto_publish_on_approval, min_approvals); User (name, email, type, is_active, timezone, locale); Post (caption, first_comment, scheduled_at, status, approval_status, social_account_id, campaign_id, type, current_version, approved_version); SocialAccount (username, display_name, account_type, connection_status, token_expires_at, scopes); CloudConnection (provider, account_email, account_name, status, token_expires_at, root_folder_id). Token e senha nunca. — fonte: app/Models/Client.php:31-40; app/Models/ClientSetting.php:21-28; app/Models/User.php:34-42; app/Models/Post.php:50-61; app/Models/SocialAccount.php:33-40; app/Models/CloudConnection.php:35-42
- [ ] CLIENTES-070 — Eventos explícitos além dos automáticos: `export` e `erase` (Client, LGPD), `consent` (SocialAccount e CloudConnection, com escopos e token **mascarado**), `disconnect` (CloudConnection, com quantidade de mídias afetadas), `instagram.{campo}` (log `webhook`). — fonte: app/Actions/Clients/ExportClientData.php:58-63; app/Actions/Clients/DeleteClientData.php:87-91; app/Actions/Integrations/ConnectInstagramAccount.php:117-127; app/Actions/Integrations/ConnectCloudAccount.php:85-95; app/Actions/Integrations/DisconnectCloudAccount.php:30-35; app/Jobs/Webhooks/ProcessInstagramWebhookJob.php:62-67
- [ ] CLIENTES-071 — Tabela `activity_log`: `id`, `log_name` (indexado), `description`, `subject_type`/`subject_id` (nulos), `causer_type`/`causer_id` (nulos), `properties` (JSON), timestamps, `event`, `batch_uuid`. O autor é o usuário autenticado quando há um. — fonte: database/migrations/2026_09_14_180444_create_activity_log_table.php:176-185; database/migrations/2026_09_14_180445_add_event_column_to_activity_log_table.php; database/migrations/2026_09_14_180446_add_batch_uuid_column_to_activity_log_table.php
- [ ] CLIENTES-072 — Não existe tela de consulta da auditoria no Laravel; ela só sai na exportação LGPD. — fonte: app/Actions/Clients/ExportClientData.php:110-123

### Retenção de logs

- [ ] CLIENTES-073 — Auditoria com mais de **365 dias** é apagada (`activitylog:clean`, `delete_records_older_than_days = 365`). — fonte: config/activitylog.php:16; routes/console.php:81-84
- [ ] CLIENTES-074 — Log de publicação com mais de **90 dias** é apagado (`model:prune` de `PublishLog`, `created_at < agora − 90 dias`). — fonte: app/Models/PublishLog.php:27-28, 60-63; routes/console.php:86-89

### Endpoint de saúde

- [ ] CLIENTES-075 — `GET /health` é público (sem login, sem redirecionamento do instalador) e responde JSON `{status, checked_at, checks: {database, storage_writable, cron_heartbeat}}`, cada check `{ok: bool, detail: string}`; HTTP **200** com `status = "ok"` se todos ok, senão **503** com `status = "degraded"`; `checked_at` em ISO 8601. — fonte: routes/web.php:42; app/Http/Controllers/HealthController.php:19-38; app/Http/Middleware/RedirectIfNotInstalled.php:20
- [ ] CLIENTES-076 — `database`: obtém a conexão PDO; `storage_writable`: grava `health.txt` no disco local e confere que existe; falha de qualquer um → `ok: false` e `detail` = **só o nome curto da classe da exceção** (nunca a mensagem); sucesso → `detail: "ok"`. — fonte: app/Http/Controllers/HealthController.php:21-28, 41-48
- [ ] CLIENTES-077 — `cron_heartbeat`: sem linha `scheduler` → `ok: false`, `detail: "nunca executado"`; com linha → `ok` = não parado há mais de 20 min, `detail` = `last_run_at` em ISO 8601 (linha com `last_run_at` nulo → `ok: false`, `detail: "nunca executado"`); erro de consulta → `ok: false` com a classe da exceção. Nenhum dado de cliente é exposto. — fonte: app/Http/Controllers/HealthController.php:51-67; app/Models/SystemHeartbeat.php:36-40
- [ ] CLIENTES-078 — Além do `/health`, o framework registra `/up` (comportamento do framework: 200 se a aplicação inicializa, sem checar banco nem batimento). — fonte: bootstrap/app.php:22-26

### Cabeçalhos de segurança

- [ ] CLIENTES-079 — Toda resposta web leva `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`; em HTTPS, `Strict-Transport-Security: max-age=31536000; includeSubDomains` (mesmo que AUTH-097). — fonte: app/Http/Middleware/SecurityHeaders.php:39-58; bootstrap/app.php:56-58
- [ ] CLIENTES-080 — CSP: `default-src 'self'`; `base-uri 'self'`; `object-src 'none'`; `frame-ancestors 'self'`; `script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://accounts.google.com`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob: https:`; `font-src 'self' data:`; `connect-src 'self' https://apis.google.com https://www.googleapis.com https://accounts.google.com https://docs.google.com`; `frame-src 'self' https://docs.google.com https://accounts.google.com https://content.googleapis.com https://apis.google.com`; `form-action 'self' https://accounts.google.com https://login.microsoftonline.com https://www.instagram.com https://api.instagram.com`; `upgrade-insecure-requests` só em HTTPS; diretivas separadas por "; " (mesmo que AUTH-098; `script-src` muda no webapp, ver Adaptações). — fonte: app/Http/Middleware/SecurityHeaders.php:24-37, 60-74
- [ ] CLIENTES-081 — CSP já definida pela resposta não é sobrescrita pelo middleware. — fonte: app/Http/Middleware/SecurityHeaders.php:49-51

### Dashboard da agência

- [ ] CLIENTES-082 — `GET /painel` (login + área da agência, sem policy adicional) monta tudo dentro do escopo de tenant do usuário: gestor/criador só veem dados dos clientes vinculados; owner/admin, de todos. — fonte: routes/web.php:141-142; app/Http/Controllers/Agency/DashboardController.php:22-79
- [ ] CLIENTES-083 — "Aguardando cliente": posts com status `awaiting_client`, por `scheduled_at` crescente, no máximo **8**, com cliente e conta. — fonte: app/Http/Controllers/Agency/DashboardController.php:27-32; app/Models/Post.php:258-261
- [ ] CLIENTES-084 — "Vence em 24h": aprovações `pending` com `due_at` entre agora e agora + 24 h, por `due_at`, no máximo **8** (só a contagem é exibida). — fonte: app/Http/Controllers/Agency/DashboardController.php:34-40; app/Models/Approval.php:67-76
- [ ] CLIENTES-085 — "Publicações com falha": posts com status `failed`, por `updated_at` decrescente, no máximo **8**. — fonte: app/Http/Controllers/Agency/DashboardController.php:42-47
- [ ] CLIENTES-086 — "Tokens expirando": contas sociais com `token_expires_at` ≤ agora + **7 dias** (qualquer status de conexão, inclusive já vencidas), por validade crescente, no máximo **8**. — fonte: app/Http/Controllers/Agency/DashboardController.php:49-54; app/Models/SocialAccount.php:108-112
- [ ] CLIENTES-087 — "Minhas tarefas": tarefas atribuídas ao usuário logado com status diferente de `done`, por `due_at` crescente, no máximo **8**; atrasada = `due_at` no passado e não concluída. — fonte: app/Http/Controllers/Agency/DashboardController.php:63-69; app/Models/Task.php:76-81
- [ ] CLIENTES-088 — "Volume publicado no mês": para cada cliente do contexto (ordenados por nome), quantidade de posts `published` com `published_at` entre o início e o fim do mês corrente **em UTC**; cliente sem publicação mostra 0. — fonte: app/Http/Controllers/Agency/DashboardController.php:71-78; resources/views/agency/dashboard.blade.php:105-108

## Validações e mensagens

### Branding da agência

- [ ] CLIENTES-089 — Regras: `agencyName` obrigatório, texto, máx. **80**; `supportEmail` obrigatório, e-mail, máx. **255**; `primaryColor` obrigatório e casando `^#[0-9a-fA-F]{6}$`. — fonte: app/Livewire/Settings/AgencySettings.php:72-76
- [ ] CLIENTES-090 (corrigido) — Mensagens: "Informe o nome da agência." (agencyName.required); "Informe o e-mail de suporte." (supportEmail.required); "O e-mail de suporte não parece válido." (supportEmail.email); "Escolha a cor primária." (primaryColor.required); "A cor precisa estar no formato #RRGGBB, por exemplo #4F46E5." (primaryColor.regex). `max:80`, `max:255` e `string` não têm mensagem própria, e o repositório não tem `lang/` com `APP_LOCALE`/`APP_FALLBACK_LOCALE` = `pt_BR`: em produção o usuário vê a **chave crua** (`validation.max.string`, `validation.string`), como em AUTH-225. O `maxlength=80` do campo evita o caso do nome na tela; o e-mail não tem `maxlength`. No webapp, mensagem pt-BR para os limites (nome até 80, e-mail até 255 caracteres). — fonte: app/Livewire/Settings/AgencySettings.php:72-82; resources/views/livewire/settings/agency-settings.blade.php:114, 119; .env.example:13-14
- [ ] CLIENTES-091 — Sucesso: "Dados da agência salvos. O nome e a cor valem a partir da próxima página aberta." — fonte: app/Livewire/Settings/AgencySettings.php:91
- [ ] CLIENTES-092 — Com qualquer erro de validação nada é gravado em `settings`. — fonte: app/Livewire/Settings/AgencySettings.php:72-88; tests/Feature/Settings/AgencySettingsPageTest.php:112-123

### LGPD

- [ ] CLIENTES-093 — Confirmação errada na exclusão (campo `confirmacao`): "Digite o nome do cliente exatamente como aparece para confirmar a exclusão definitiva." — fonte: app/Http/Controllers/Agency/ClientDataController.php:37-41
- [ ] CLIENTES-094 (corrigido) — `confirmacao` vazio (ou só com espaços, que o middleware global de trim transforma em nulo) ou que não seja texto: regras `required`/`string` sem mensagem própria; sem `lang/` e com locale `pt_BR`, em produção aparece a chave crua `validation.required`/`validation.string` (ver AUTH-225). O campo tem `required` no HTML, então o navegador já barra o envio vazio. No webapp, mensagem pt-BR que diga o que fazer (digitar o nome do cliente). — fonte: app/Http/Controllers/Agency/ClientDataController.php:35; resources/views/agency/clients/show.blade.php:203; .env.example:13-14
- [ ] CLIENTES-095 — Sucesso da exclusão (status na lista de clientes): `Cliente "{nome}" excluído definitivamente: {n} arquivo(s) e {n} usuário(s) do portal removidos. Isto não pode ser desfeito.` — fonte: app/Http/Controllers/Agency/ClientDataController.php:45-50
- [ ] CLIENTES-096 — Confirmação do navegador antes de enviar a exclusão: "Excluir {nome} e TODOS os seus dados? Não há como desfazer." — fonte: resources/views/agency/clients/show.blade.php:197-198
- [ ] CLIENTES-097 — Falhas da exportação (erro 500): "Não foi possível criar storage/app/exports. Confira a permissão de escrita." e "Não foi possível criar o arquivo de exportação." — fonte: app/Actions/Clients/ExportClientData.php:29-38
- [ ] CLIENTES-098 — `LEIA-ME.txt`, linha a linha: `Exportação de dados do cliente "{nome}" — {AAAA-MM-DD HH:MM:SS} (UTC)`; linha vazia; "Cada arquivo .json corresponde a uma tabela do sistema. Datas estão em UTC."; "Tokens de acesso a redes sociais e nuvens, senhas e hashes de links não são exportados."; "A pasta miniaturas/ traz as miniaturas dos arquivos da biblioteca; os originais"; "vindos de Google Drive/OneDrive continuam na nuvem do cliente."; linha vazia; "Gerado por {nome da agência}.". — fonte: app/Actions/Clients/ExportClientData.php:127-139

### Saúde do sistema e jobs falhados

- [ ] CLIENTES-099 — "Tentar de novo" para job que não está mais em `failed_jobs`: "Este job já saiu da lista de falhados — talvez outra pessoa o tenha reenfileirado." — fonte: app/Actions/System/RetryFailedJob.php:20-24
- [ ] CLIENTES-100 — "Tentar de novo" com sucesso e sem saída do comando: "Job devolvido à fila. Ele roda na próxima passada do cron."; com saída, mostra a saída (contém o uuid). O texto aparece num bloco pré-formatado acima da lista. — fonte: app/Actions/System/RetryFailedJob.php:26-28; resources/views/livewire/settings/agency-settings.blade.php:60-62
- [ ] CLIENTES-101 — Aviso de cron parado: título "O cron não bate há mais de 20 minutos." e texto "Sem ele nada é publicado, renovado ou enviado. Confira no hPanel se o cron job de 1 em 1 minuto ainda existe e aponta para cron.sh (ou cron.php) desta instalação." (texto de hospedagem; ver Adaptações). — fonte: resources/views/livewire/settings/agency-settings.blade.php:31-41

### Textos dos alertas por e-mail

- [ ] CLIENTES-102 — Cron parado: título "O cron do sistema ficou parado"; mensagem "O agendador não bateu entre {último batimento ISO 8601 ou 'sempre'} e {agora ISO 8601} (UTC). Nesse intervalo nada foi publicado, renovado ou enviado."; ação "Ele voltou a rodar agora, mas confira no hPanel se o cron job de 1 em 1 minuto continua cadastrado e se posts agendados nesse intervalo precisam ser reagendados." — fonte: app/Console/Commands/SystemHealthcheck.php:61-70
- [ ] CLIENTES-103 — Jobs falhados: título "{n} job(s) da fila falharam"; mensagem "{n} job(s) entraram na tabela de falhados desde o último batimento. Publicações e e-mails podem ter sido afetados."; ação 'Abra Configurações → Saúde do sistema para ver o erro de cada um e reenfileirar com "Tentar de novo".' — fonte: app/Console/Commands/SystemHealthcheck.php:96-101
- [ ] CLIENTES-104 — Tokens vencendo: título "{n} conta(s) do Instagram param de publicar em breve"; mensagem "A renovação automática não conseguiu estender o acesso de: {lista}. Quando o token vencer, os posts agendados dessas contas falham."; ação 'Abra Integrações e clique em "Reconectar" ao lado de cada conta, autorizando com um perfil que administre a conta no Instagram.' — fonte: app/Console/Commands/SystemHealthcheck.php:123-128
- [ ] CLIENTES-105 — Saídas de console do batimento (vão para o log no webapp): "{n} job(s) falharam desde o último batimento.", "{n} token(s) vencem em menos de 3 dias.", 'Alerta "{tipo}" já enviado nas últimas 12h; não repetido.', "Nenhum owner ativo para receber o alerta.", "Batimento registrado em {ISO 8601} (UTC).". — fonte: app/Console/Commands/SystemHealthcheck.php:76, 94, 121, 135, 143

### Backup

- [ ] CLIENTES-106 — Backup inexistente no download: 404 com a mensagem "Este backup não existe mais no servidor." (a página 404 não exibe mensagens; mostra o texto padrão dela). — fonte: app/Http/Controllers/Agency/BackupController.php:26; resources/views/errors/404.blade.php:8
- [ ] CLIENTES-107 — Erro ao abrir o arquivo do dump: "Não foi possível criar {caminho}. Confira a permissão de escrita em storage/app/backups." — fonte: app/Services/Backup/DatabaseDumper.php:29-33

### Páginas de erro (pt-BR)

- [ ] CLIENTES-108 — Estrutura comum: "Erro {código}", título, "o que aconteceu", seção "O que fazer", botão; papel `alert`; linha "Detalhe: {mensagem}" só quando há mensagem própria e ela não é "This action is unauthorized.", "Forbidden" ou "Not Found". Só a 403 repassa a mensagem da exceção; 404, 419, 429, 500 e 503 passam mensagem nula e nunca mostram "Detalhe" (mesmo que AUTH-128/131). — fonte: resources/views/errors/layout.blade.php:1-16; resources/views/errors/403.blade.php:8; resources/views/errors/404.blade.php:8
- [ ] CLIENTES-109 — 403: "Você não tem acesso a isto" / "A sua conta não tem permissão para esta página ou este registro pertence a outro cliente." / "Se acha que deveria ter acesso, peça a um gestor da agência para revisar o seu papel. Nada foi alterado." / botão "Voltar ao início" → `/` (mesmo que AUTH-127). — fonte: resources/views/errors/403.blade.php:1-9
- [ ] CLIENTES-110 — 404: "Página não encontrada" / "O endereço não existe ou o registro foi removido." / "Confira o link que você recebeu. Se veio de um e-mail antigo, o post ou o convite pode ter sido substituído por uma versão nova." / "Voltar ao início" → `/` (mesmo que AUTH-129). — fonte: resources/views/errors/404.blade.php:1-9
- [ ] CLIENTES-111 — 419: "A página expirou" / "O formulário ficou aberto por muito tempo e a sessão venceu antes do envio." / "Volte, recarregue a página e envie de novo. O que você digitou não foi salvo." / botão "Voltar" → página anterior (ou `/` se a anterior é a própria). — fonte: resources/views/errors/419.blade.php:1-9
- [ ] CLIENTES-112 — 429: "Muitas tentativas em pouco tempo" / "O sistema limita a quantidade de tentativas seguidas para proteger a sua conta." / "Aguarde um minuto e tente novamente. Se foi um link de aprovação, abra-o direto do e-mail em vez de recarregar várias vezes." / "Voltar ao início" (mesmo que AUTH-130). — fonte: resources/views/errors/429.blade.php:1-9
- [ ] CLIENTES-113 — 500: "Algo deu errado do nosso lado" / "Um erro inesperado interrompeu o que você estava fazendo. O ocorrido foi registrado." / "Tente de novo em instantes. Se persistir, avise o suporte da agência informando o horário e o que estava fazendo." / "Voltar ao início" → `/`. — fonte: resources/views/errors/500.blade.php:1-9
- [ ] CLIENTES-114 — 503: "O sistema está em manutenção" / "Estamos atualizando o sistema; volta em poucos minutos." / "Aguarde e recarregue a página. Posts agendados continuam na fila e saem assim que a manutenção terminar." / botão "Tentar de novo" → a URL atual. — fonte: resources/views/errors/503.blade.php:1-9
- [ ] CLIENTES-115 — Falha de banco (exceção de consulta/PDO, fora de modo debug e só para requisições que não esperam JSON) responde **503** com a página "O sistema não conseguiu falar com o banco de dados" / "Nada foi perdido. Quase sempre é uma credencial trocada no arquivo de configuração." e a lista "O que conferir, nesta ordem" (título da aba "Sem conexão com o banco"; texto específico de hospedagem; ver Adaptações). — fonte: bootstrap/app.php:60-70; resources/views/errors/database.blade.php:1-33

## Permissões e isolamento entre clientes

- [ ] CLIENTES-116 — Matriz das permissões deste subsistema: `clients.view` — todos os seis papéis; `clients.update` — owner, admin, gestor; `clients.delete` — só owner; `clients.create` — owner, admin (sem uso em rota); `clients.manage_team` — owner, admin, gestor; `settings.manage` — owner, admin. — fonte: app/Support/Enums/Permission.php:68-125
- [ ] CLIENTES-117 — `ClientPolicy`: `viewAny` e `create` globais (usuário ativo + permissão); `view`, `update`, `delete` exigem alcançar o cliente **e** a permissão (`clients.view`/`clients.update`/`clients.delete`); `restore` e `forceDelete` = `delete`; `manageTeam` = `clients.manage_team` ou `users.manage` no cliente. — fonte: app/Policies/ClientPolicy.php:16-56
- [ ] CLIENTES-118 — `ClientSettingPolicy`: `viewAny` = `clients.view` global; `view` = `clients.view` no cliente da linha; `create` = `clients.update` global; `update`/`delete`/`restore`/`forceDelete` = `clients.update` no cliente da linha. — fonte: app/Policies/ClientSettingPolicy.php:16-49
- [ ] CLIENTES-119 — `SettingPolicy`: `viewAny` e `create` = usuário de agência ativo com `settings.manage`; `view`/`update`/`delete` de uma linha: além disso, linha da agência (`client_id` nulo) exige ver todos os clientes (owner/admin) e linha de cliente exige alcançar o cliente. — fonte: app/Policies/SettingPolicy.php:16-45
- [ ] CLIENTES-120 — `SystemHeartbeatPolicy`: `viewAny`/`view` = agência + `settings.manage`; `create`, `update`, `delete` sempre negados. — fonte: app/Policies/SystemHeartbeatPolicy.php:16-39
- [ ] CLIENTES-121 — Usuário inativo nunca passa nas policies (`reachesClient` e `allowsGlobally` exigem `is_active`). — fonte: app/Policies/Concerns/TenantAware.php:19-38
- [ ] CLIENTES-122 — Rotas `/painel/clientes*` (lista, detalhe, exportar, excluir) e `/painel` exigem login e usuário de agência: visitante vai para `/entrar`; usuário do portal é redirecionado (302) para `/portal`. — fonte: routes/web.php:141-149; app/Http/Middleware/EnsureAgencyUser.php:14-21
- [ ] CLIENTES-123 — `/painel/configuracoes` e o download de backup exigem login e `viewAny` em Setting **sem** o middleware de agência: gestor, criador e usuários do portal recebem **403** (não redirecionamento). — fonte: routes/web.php:180-199
- [ ] CLIENTES-124 — Toda ação da tela de Configurações reautoriza: abrir (`viewAny` Setting), salvar branding (`create` Setting), "Tentar de novo" (`create` Setting); desativar usuário, convidar e cancelar convite seguem AUTH-117 a AUTH-123. — fonte: app/Livewire/Settings/AgencySettings.php:59, 70, 260
- [ ] CLIENTES-125 — Detalhe do cliente: gestor/criador sem vínculo recebem 403 (página pt-BR); owner/admin abrem qualquer cliente sem vínculo. — fonte: app/Http/Controllers/Agency/ClientController.php:28-29; tests/Feature/Tenancy/TenantIsolationTest.php:58-78
- [ ] CLIENTES-126 — Exportação LGPD: owner e admin de qualquer cliente; gestor só de cliente vinculado; criador (sem `clients.update`) → 403; gestor de outro cliente → 403. — fonte: app/Http/Controllers/Agency/ClientDataController.php:24; tests/Feature/System/Phase7HardeningTest.php:189-193
- [ ] CLIENTES-127 — Exclusão LGPD: só owner; admin e gestor → 403, mesmo com o nome correto. A autorização vem antes da validação do nome. — fonte: app/Http/Controllers/Agency/ClientDataController.php:33-35; tests/Feature/System/Phase7HardeningTest.php:214-216
- [ ] CLIENTES-128 — Na página do cliente, a seção "Dados do cliente (LGPD)" só aparece com `update` no cliente; o formulário de exclusão, só com `delete`; "Conectar Instagram" só com `create` em SocialAccount (`integrations.manage`); "Reconectar" do Instagram só com `reconnect` na conta; "Conectar {nuvem}" só com `create` em CloudConnection; "Reconectar"/"Desconectar" da nuvem só com `update` na conexão; sem permissão, o estado vazio troca de texto. — fonte: resources/views/agency/clients/show.blade.php:40, 69, 80, 94, 130, 150, 183, 196
- [ ] CLIENTES-129 — Lista de clientes e dashboard nunca mostram dados de cliente fora do contexto (escopo de tenant em todas as consultas, inclusive contagens). — fonte: app/Http/Controllers/Agency/ClientController.php:17-22; app/Http/Controllers/Agency/DashboardController.php:26-78
- [ ] CLIENTES-130 — A tela de Configurações mostra dados globais (tokens de todos os clientes, jobs falhados, backups) e por isso fica restrita a owner/admin. — fonte: app/Livewire/Settings/AgencySettings.php:217-288
- [ ] CLIENTES-131 — O portal não tem rota de configurações nem de integrações e nunca mostra saúde do sistema (mesmo que AUTH-264/193). — fonte: routes/web.php:234-240; tests/Feature/Settings/AgencySettingsPageTest.php:336-340
- [ ] CLIENTES-132 — `/health` é público e só expõe booleanos, nomes de classe de exceção e o horário do último batimento. — fonte: app/Http/Controllers/HealthController.php:14-17, 33-37
- [ ] CLIENTES-133 — Alertas de sistema só vão para owners ativos da agência. — fonte: app/Console/Commands/SystemHealthcheck.php:151-159

## Telas e estados

### Lista de clientes (`/painel/clientes`)

- [ ] CLIENTES-134 — Título "Clientes", subtítulo "Perfis atendidos pela agência". — fonte: resources/views/agency/clients/index.blade.php:2-3
- [ ] CLIENTES-135 — Desktop (≥ 640 px): tabela com colunas "Cliente" (nome com link para o detalhe e, se `approval_required`, o rótulo "aprovação obrigatória"), "Status" (selo), "Fuso" (fuso de exibição), "Contas" e "Posts" (contagens alinhadas à direita). — fonte: resources/views/agency/clients/index.blade.php:15-45
- [ ] CLIENTES-136 — Celular: um cartão por cliente com nome, selo de status e a linha "{n} conta(s) · {n} post(s) · {fuso}", o cartão inteiro é link para o detalhe. — fonte: resources/views/agency/clients/index.blade.php:47-59
- [ ] CLIENTES-137 — Estado vazio: "Nenhum cliente atribuído a você" / "Peça a um administrador para vincular você a um cliente. O vínculo é o que define tudo o que você enxerga no sistema." (mesmo que AUTH-194). — fonte: resources/views/agency/clients/index.blade.php:6-12

### Detalhe do cliente (`/painel/clientes/{ulid}`)

- [ ] CLIENTES-138 — Título = nome do cliente; subtítulo = razão social ou "Perfil do cliente". — fonte: resources/views/agency/clients/show.blade.php:2-3
- [ ] CLIENTES-139 — Bloco "Configuração de aprovação": "Aprovação obrigatória" (Sim/Não), "Revisão interna antes" (Sim/Não), "Prazo de decisão" ("{horas} h", 48 sem configuração), "Aprovadores mínimos" (1 sem configuração), "Publicar ao aprovar" (Sim/Não), "Fuso de exibição". Sem linha de configuração, os Sim/Não aparecem como "Não". — fonte: resources/views/agency/clients/show.blade.php:7-35
- [ ] CLIENTES-140 — Bloco "Contas conectadas": botão "Conectar Instagram" (→ `/painel/integracoes/instagram/conectar/{cliente}`); cada conta com "@usuário", "{plataforma} · {tipo de conta}" e " · acesso válido até {dd/mm/aaaa no fuso do cliente}" quando há validade; último erro em vermelho quando precisa reconectar; selo do status (verde se saudável, vermelho senão); "Reconectar" (→ mesma rota com `?conta={ulid}`) para Instagram que precisa reconectar. — fonte: resources/views/agency/clients/show.blade.php:37-77
- [ ] CLIENTES-141 — Estado vazio das contas: "Nenhuma conta conectada" com 'Clique em "Conectar Instagram" e autorize com um perfil que administre a conta profissional do cliente. Sem isso, os posts aprovados não têm para onde ir.' (quem pode conectar) ou "Peça a um gestor de contas para conectar o Instagram deste cliente. Até lá, o conteúdo pode ser criado e aprovado normalmente." (demais). — fonte: resources/views/agency/clients/show.blade.php:78-88
- [ ] CLIENTES-142 — Bloco "Arquivos na nuvem": um botão "Conectar Google Drive" e "Conectar OneDrive" (→ `/painel/integracoes/nuvem/{google|microsoft}/conectar/{cliente}`); erro do campo `cloud` em faixa vermelha; cada conexão com "{provedor} · {e-mail, nome ou provedor}", "{n} arquivo(s) importado(s)" e " · autorizado em {data}" quando houve consentimento; último erro quando precisa reconectar; selo de status; "Reconectar" ou formulário "Desconectar". — fonte: resources/views/agency/clients/show.blade.php:91-147; app/Models/CloudConnection.php:108-111
- [ ] CLIENTES-143 — Confirmação de "Desconectar": "Desconectar {provedor} ({conta})? Os arquivos importados continuam na biblioteca, mas só publicam depois de reconectar." — fonte: resources/views/agency/clients/show.blade.php:137-138
- [ ] CLIENTES-144 — Estado vazio da nuvem: "Nenhuma nuvem conectada" com "Conecte o Google Drive ou o OneDrive do cliente para escolher imagens e vídeos direto de lá, sem baixar e subir de novo. O original continua na nuvem; aqui fica só a miniatura." (quem pode conectar) ou "Peça a um gestor de contas para conectar o Google Drive ou o OneDrive deste cliente. Até lá, envie os arquivos pela biblioteca." (demais). — fonte: resources/views/agency/clients/show.blade.php:148-158
- [ ] CLIENTES-145 — Bloco "Últimos posts": até 10, cada um com legenda cortada em 70 caracteres (ou "Sem legenda"), "{tipo} · {data e hora no fuso do cliente}" e selo de status; link para `/painel/posts/{ulid}`. Vazio: "Nenhum post ainda" / "Crie o primeiro post em Calendário › Novo post. Ele aparece aqui assim que for salvo." — fonte: resources/views/agency/clients/show.blade.php:161-180
- [ ] CLIENTES-146 — Bloco "Dados do cliente (LGPD)" com legenda "Exportar tudo que o sistema guarda sobre este cliente, ou apagar de vez."; formulário de exportação com "Um .zip com posts, aprovações, comentários, mídias (miniaturas), contas conectadas (sem tokens), pessoas e auditoria, em JSON." e botão "Exportar dados (.zip)". — fonte: resources/views/agency/clients/show.blade.php:183-194
- [ ] CLIENTES-147 — Formulário de exclusão: aviso em vermelho "Exclusão definitiva: posts, mídias, relatórios, contas e os usuários do portal que só pertencem a este cliente. Não pode ser desfeita."; rótulo "Digite o nome do cliente para confirmar"; campo `confirmacao` obrigatório, sem autocompletar, com o nome do cliente como placeholder; erro abaixo do campo; botão vermelho "Excluir definitivamente". — fonte: resources/views/agency/clients/show.blade.php:196-207
- [ ] CLIENTES-148 — Erro de validação também aparece no alerta vermelho do topo da página (primeiro erro) e mensagens de status no alerta verde. — fonte: resources/views/layouts/app.blade.php:91-97
- [ ] CLIENTES-149 — Bloco "Pessoas com acesso": cada vínculo com nome, e-mail e rótulo do papel do vínculo ("Proprietário", "Administrador", "Gestor de contas", "Criador de conteúdo", "Aprovador do cliente", "Visualizador do cliente"; valor cru se desconhecido) (mesmo que AUTH-191). — fonte: resources/views/agency/clients/show.blade.php:212-230; app/Support/Enums/RoleName.php:23-28

### Configurações (`/painel/configuracoes`)

- [ ] CLIENTES-150 — Título "Configurações", subtítulo "Agência, equipe e saúde do sistema"; ordem das seções: "Saúde do sistema" (primeiro, por exigir ação), "Dados e branding da agência", "Usuários da agência", "Convites pendentes". — fonte: resources/views/agency/settings.blade.php:2-6; resources/views/livewire/settings/agency-settings.blade.php:9-14, 105-110, 136-141, 173-178
- [ ] CLIENTES-151 — Retorno de sucesso em alerta verde no topo; erro de usuários em alerta vermelho no topo. — fonte: resources/views/livewire/settings/agency-settings.blade.php:2-7
- [ ] CLIENTES-152 — "Saúde do sistema", legenda "O que o cron, a fila e as integrações estão fazendo agora.", quatro indicadores (2 colunas no celular, 4 no desktop): "Último batimento do cron" (valor = hora `H:i` no fuso do usuário ou "nunca"; dica = data e hora completas ou "o agendador nunca rodou"; vermelho se parado, verde senão); "Jobs falhados" (dica "na tabela failed_jobs"; verde se 0, vermelho senão); "Tokens vencendo" (dica "nos próximos 7 dias"; verde se nenhum, âmbar senão); "Fila" (dica "jobs aguardando o cron"; cor neutra). — fonte: resources/views/livewire/settings/agency-settings.blade.php:10-29
- [ ] CLIENTES-153 — Com tokens vencendo: subtítulo "Tokens que vencem em 7 dias" e, por conta, "@usuário · {cliente}" (sem `username`, o `display_name`, e sem ele "conta") e "vence em {max(0, dias)} dia(s)" em âmbar, onde dias = diferença com sinal até `token_expires_at` arredondada ao inteiro mais próximo; link "Abrir saúde das integrações" → `/painel/integracoes`. Sem tokens vencendo, o bloco não aparece. — fonte: resources/views/livewire/settings/agency-settings.blade.php:43-56; app/Models/SocialAccount.php:133-141, 149-152
- [ ] CLIENTES-154 — "Últimos jobs falhados": por job, nome, resumo do erro em vermelho, "{dd/mm/aaaa HH:mm} · fila {fila}" e botão "Tentar de novo"; vazio: "Nenhum job falhado. Quando um falhar, o erro aparece aqui com o botão para reenfileirar." — fonte: resources/views/livewire/settings/agency-settings.blade.php:58-77
- [ ] CLIENTES-155 — "Backups do banco" vazio: 'Nenhum backup ainda. O sistema gera um todo dia às 02:30 UTC e guarda os últimos 14; para gerar agora, use "Fazer backup do banco agora" em /manutencao. Baixe uma cópia por semana para fora do servidor.' — fonte: resources/views/livewire/settings/agency-settings.blade.php:79-86
- [ ] CLIENTES-156 — "Backups do banco" com arquivos: "Último backup {data e hora}." (ou, com mais de 36 h, em vermelho, "Último backup {data e hora} — há mais de um dia; confira se o cron está rodando.") seguido de "Baixe uma cópia por semana para fora do servidor: a hospedagem não garante backup próprio."; lista "{nome} · {n} KB" (KB sem casas decimais, milhar com ponto) com botão "Baixar". — fonte: resources/views/livewire/settings/agency-settings.blade.php:87-101
- [ ] CLIENTES-157 — "Dados e branding da agência", legenda "Aparecem no painel, nos e-mails e nos relatórios."; campos "Nome da agência" (texto, `maxlength=80`), "E-mail de suporte" (email), "Cor primária" (seletor de cor com `aria-label="Escolher cor"` ligado a um campo de texto monoespaçado com placeholder "#4F46E5" e `maxlength=7`); erros abaixo de cada campo; botão "Salvar dados da agência". — fonte: resources/views/livewire/settings/agency-settings.blade.php:105-134
- [ ] CLIENTES-158 — "Usuários da agência" e "Convites pendentes": textos, botões, confirmações e estados vazios conforme AUTH-185 a AUTH-190; papel sem rótulo aparece como "Sem papel". — fonte: resources/views/livewire/settings/agency-settings.blade.php:136-227

### Dashboard (`/painel`)

- [ ] CLIENTES-159 — Título "Painel", subtítulo "O que exige ação agora"; quatro indicadores (2 colunas no celular, 4 no desktop): "Aguardando cliente" (âmbar, dica "posts parados na aprovação"), "Vence em 24h" (âmbar, dica "prazos de aprovação"), "Publicações com falha" (verde se 0, vermelho senão; dica "exigem diagnóstico"), "Tokens expirando" (verde se 0, vermelho senão; dica "nos próximos 7 dias"). — fonte: resources/views/agency/dashboard.blade.php:2-11
- [ ] CLIENTES-160 — "Travado com o cliente": por post, legenda cortada em 60 caracteres (ou "Sem legenda"), "{cliente} · {@conta ou 'sem conta'} · {data e hora no fuso do cliente}", selo de status, link para o post. Vazio: "Nada travado com o cliente" / "Quando um post for enviado para aprovação ele aparece aqui, com o prazo de decisão." — fonte: resources/views/agency/dashboard.blade.php:14-35
- [ ] CLIENTES-161 — "Publicações com falha": por post, legenda em 60 caracteres e o último erro em vermelho cortado em 90 caracteres (ou "Erro não registrado"), link para o post. Vazio: "Nenhuma falha de publicação" / "Quando o motor de publicação falhar, o erro e a próxima ação aparecem aqui." — fonte: resources/views/agency/dashboard.blade.php:37-52
- [ ] CLIENTES-162 — "Contas que vão parar de publicar": por conta, "@usuário", cliente e "expira {dd/mm/aaaa no fuso do cliente}" em âmbar. Vazio: "Todos os tokens em dia" / "A renovação automática roda diariamente às 03:00 UTC e avisa aqui se falhar." — fonte: resources/views/agency/dashboard.blade.php:54-74
- [ ] CLIENTES-163 — "Minhas tarefas": por tarefa, título, cliente e prazo (data no fuso do cliente, ou "sem prazo"), em vermelho e negrito quando atrasada. Vazio: "Sem tarefas abertas para você" / "Tarefas atribuídas a você aparecem aqui, ordenadas pelo prazo." — fonte: resources/views/agency/dashboard.blade.php:76-96
- [ ] CLIENTES-164 — "Volume publicado no mês": uma linha por cliente com o nome (link para o detalhe) e a quantidade publicada no mês. — fonte: resources/views/agency/dashboard.blade.php:99-112
- [ ] CLIENTES-165 (corrigido) — Menu lateral do painel (só a partir de **1024 px**) com Painel, Clientes, Calendário, Aprovações, Biblioteca, Tarefas, Relatórios, Integrações e Configurações (sem "em breve"), nome da agência no topo e, no rodapé, nome e papel do usuário, tema e "Sair". Abaixo de 1024 px (classe `lg:hidden`, embora o comentário diga 640 px) a navegação se resume à barra inferior com os 4 primeiros (Painel, Clientes, Calendário, Aprovações) e a um cabeçalho com nome da agência, título da página, tema e Sair: Biblioteca, Tarefas, Relatórios, Integrações e Configurações ficam **sem link** no celular e no tablet; o título grande e o subtítulo da página só aparecem a partir de 1024 px. No webapp (mobile-first), dar acesso às demais seções no celular é decisão a registrar; não reproduzir a lacuna sem decidir. — fonte: resources/views/layouts/app.blade.php:3-13, 32-89, 106-118; tests/Feature/Posts/Phase2PagesTest.php:41-51

### Páginas de erro

- [ ] CLIENTES-166 — Layout próprio e autossuficiente (CSS embutido, funciona sem assets), `lang="pt-BR"`, `<meta name="robots" content="noindex, nofollow">`, título da aba "{título} — Recjota", tema claro/escuro pelo sistema, coluna de até 720 px. — fonte: resources/views/layouts/bare.blade.php:1-62

## Jobs, agendamentos e e-mails

- [ ] CLIENTES-167 — Agendamento `batimento`: `system:healthcheck` a cada **15 min**, sem sobreposição (trava de 10 min). — fonte: routes/console.php:44-48
- [ ] CLIENTES-168 — Agendamento `backup-banco`: `backup:database` diário às **02:30 UTC**, trava de 60 min. — fonte: routes/console.php:72-77; tests/Feature/System/Phase7HardeningTest.php:135
- [ ] CLIENTES-169 — Agendamento `limpar-auditoria`: `activitylog:clean` no dia **2** de cada mês às **02:00 UTC**, trava de 60 min. — fonte: routes/console.php:79-84
- [ ] CLIENTES-170 — Agendamento `limpar-logs-publicacao`: poda do `PublishLog` diária às **02:50 UTC**, trava de 30 min. — fonte: routes/console.php:86-89
- [ ] CLIENTES-171 — `SystemAlert` é enfileirada (não envia durante o comando) pelos canais e-mail **e** banco (`notifications`). — fonte: app/Notifications/SystemAlert.php:16, 35-38
- [ ] CLIENTES-172 — E-mail do alerta: estilo de erro; assunto "[{nome da agência}] {título}"; título; mensagem; painel com a ação; botão "Abrir a saúde do sistema" → link de Configurações; "Este aviso é enviado no máximo uma vez a cada 12 horas por tipo de problema."; assinatura com o nome da agência. — fonte: app/Notifications/SystemAlert.php:40-51; resources/views/mail/system-alert.blade.php:1-17
- [ ] CLIENTES-173 — Registro no banco do alerta: `{tipo: "alerta_sistema", alerta: <tipo>, titulo, mensagem, url}`. Não há tela de notificações in-app no Laravel. — fonte: app/Notifications/SystemAlert.php:54-63
- [ ] CLIENTES-174 — O batimento suspende o escopo de tenant só para a checagem de tokens (todas as contas de todos os clientes). — fonte: app/Console/Commands/SystemHealthcheck.php:74
- [ ] CLIENTES-175 — Exportação e exclusão LGPD rodam na requisição, sem job e sem e-mail. — fonte: app/Http/Controllers/Agency/ClientDataController.php:22-51

## Integrações externas

- [ ] CLIENTES-176 — Este subsistema não chama API de terceiros: o painel de saúde, o alerta de tokens e o dashboard leem a validade dos tokens do Instagram do banco (`social_accounts.token_expires_at`), sem consultar a Graph API. — fonte: app/Console/Commands/SystemHealthcheck.php:104-111; app/Livewire/Settings/AgencySettings.php:246-256; app/Http/Controllers/Agency/DashboardController.php:49-54
- [ ] CLIENTES-177 — A única saída é e-mail por SMTP (alertas de sistema). — fonte: app/Notifications/SystemAlert.php:35-51
- [ ] CLIENTES-178 — `/health` é o contrato para monitoramento externo: JSON fixo e código 200/503. — fonte: app/Http/Controllers/HealthController.php:19-38
- [ ] CLIENTES-179 — A página do cliente é a porta de entrada das integrações: links para os fluxos OAuth do Instagram e de nuvem e `POST /painel/integracoes/nuvem/{conexão}/desconectar`; os callbacks voltam para a página do cliente. — fonte: routes/web.php:165-177; tests/Feature/Integrations/InstagramOAuthTest.php:91; tests/Feature/Integrations/CloudOAuthTest.php:117
- [ ] CLIENTES-180 — A CSP libera exatamente os hosts de que as integrações precisam: Google (Picker, APIs, contas, documentos) em script/connect/frame e os provedores OAuth (Google, Microsoft, Instagram) em `form-action`. — fonte: app/Http/Middleware/SecurityHeaders.php:29-35

## Casos de borda

- [ ] CLIENTES-181 — Os indicadores do dashboard contam as listas já limitadas: "Aguardando cliente", "Vence em 24h", "Publicações com falha" e "Tokens expirando" mostram no máximo **8**, mesmo havendo mais. — fonte: app/Http/Controllers/Agency/DashboardController.php:27-54; resources/views/agency/dashboard.blade.php:7-10
- [ ] CLIENTES-182 — "Vence em 24h" só aparece como número (não há lista); tarefas atrasadas são calculadas e não exibidas. — fonte: app/Http/Controllers/Agency/DashboardController.php:34-40, 56-61; resources/views/agency/dashboard.blade.php:1-113
- [ ] CLIENTES-183 — Filtros de token divergem: dashboard lista contas com validade em até 7 dias em **qualquer** status (inclusive expiradas/revogadas); Configurações (7 dias) e alerta (3 dias) só contam contas `connected`. Nenhum dos três tem limite inferior: token já vencido com status `connected` aparece como "vence em 0 dia(s)". — fonte: app/Http/Controllers/Agency/DashboardController.php:49-54; app/Livewire/Settings/AgencySettings.php:250-255; app/Console/Commands/SystemHealthcheck.php:106-111; resources/views/livewire/settings/agency-settings.blade.php:50
- [ ] CLIENTES-184 — "Volume publicado no mês" usa o mês em UTC (não o fuso do cliente) e lista todos os clientes do contexto, inclusive pausados e encerrados; não há estado vazio quando não há clientes. — fonte: app/Http/Controllers/Agency/DashboardController.php:71-78; resources/views/agency/dashboard.blade.php:99-112
- [ ] CLIENTES-185 — Cliente sem linha em `client_settings`: a página mostra "Aprovação obrigatória: Não", mas a criação de post trata a ausência como aprovação obrigatória (`pending`); prazo 48 h e 1 aprovador aparecem como padrão. — fonte: resources/views/agency/clients/show.blade.php:12, 20, 24; app/Actions/Posts/CreatePost.php:31-33
- [ ] CLIENTES-186 — Não há tela, rota nem caso de uso para criar/editar cliente, configurações de aprovação, cor ou logo, nem para vincular pessoas do cliente fora do convite — embora `docs/MANUAL.md` mande "cadastre o cliente (nome, fuso, cor e logo)". O código manda; criar essas telas no webapp exige decisão registrada em `docs/ARQUITETURA.md`. — fonte: routes/web.php:141-178; docs/MANUAL.md:36-44
- [ ] CLIENTES-187 — `docs/MANUAL.md` diz que o cron é dado como parado após 10 minutos; o código usa **20** (painel, alerta e `/health`). — fonte: docs/MANUAL.md:178; app/Livewire/Settings/AgencySettings.php:39; app/Console/Commands/SystemHealthcheck.php:28; app/Models/SystemHeartbeat.php:36
- [ ] CLIENTES-188 — Ordenação com nulos (MySQL): "Últimos posts" (`scheduled_at` decrescente) põe posts sem data no **fim** e mostra "—" na data; "Aguardando cliente" (`scheduled_at` crescente) e "Minhas tarefas" (`due_at` crescente) põem os nulos no **início**. — fonte: app/Http/Controllers/Agency/ClientController.php:33-37; app/Http/Controllers/Agency/DashboardController.php:30, 67; app/Support/Display.php:48
- [ ] CLIENTES-189 — Ordenação por nome (lista, dashboard) segue a collation `utf8mb4_unicode_ci` do MySQL: sem diferenciar maiúsculas nem acentos. — fonte: config/database.php:57; app/Http/Controllers/Agency/ClientController.php:21; app/Http/Controllers/Agency/DashboardController.php:78
- [ ] CLIENTES-190 — A auditoria exportada só traz registros cujo alvo é o próprio cliente ou com `properties.client_id`; auditoria de posts, contas, conexões e configurações do cliente **não** entra no zip. — fonte: app/Actions/Clients/ExportClientData.php:110-113
- [ ] CLIENTES-191 — A exportação inclui ids inteiros internos (colunas cruas, `alvo` = `{Classe}#{id}`, `por` = id do autor). — fonte: app/Actions/Clients/ExportClientData.php:71-78, 116-123
- [ ] CLIENTES-192 — Exclusão: os arquivos são apagados **antes** da transação do banco; se a transação falhar, os arquivos já se foram e os registros continuam. — fonte: app/Actions/Clients/DeleteClientData.php:31-62
- [ ] CLIENTES-193 — Exclusão: o usuário do portal removido fica como soft delete (nome e e-mail continuam em `users`); convidar de novo o mesmo e-mail é recusado com "Já existe um usuário com este e-mail. Se ele foi desativado, reative-o na lista de usuários.". — fonte: app/Actions/Clients/DeleteClientData.php:69-73; app/Models/User.php:32; app/Actions/Users/InviteUser.php:26-28
- [ ] CLIENTES-194 — Exclusão: "exclusivo deste cliente" é decidido por `count()` de `$usuario->clients()`, que ignora clientes já em soft delete; usuário do portal vinculado a este cliente e a outro cliente excluído (soft delete) conta como exclusivo e é removido. — fonte: app/Actions/Clients/DeleteClientData.php:64-67
- [ ] CLIENTES-195 — Exclusão: registros de auditoria de outros alvos ligados ao cliente (posts, contas, conexões, configurações) permanecem em `activity_log`; o registro `erase` guarda o nome e o id do cliente excluído. — fonte: app/Actions/Clients/DeleteClientData.php:76-91
- [ ] CLIENTES-196 — Exclusão: a confirmação compara `trim(entrada)` com o nome exatamente como gravado; "Padaria" para "Padaria Central" é recusado e nada muda. — fonte: app/Http/Controllers/Agency/ClientDataController.php:37; tests/Feature/System/Phase7HardeningTest.php:218-224
- [ ] CLIENTES-197 — Nome de cliente ou conta com apóstrofo quebra o `confirm()` embutido no atributo `onsubmit` (o HTML decodifica `&#039;` para `'` antes do JavaScript): o diálogo não abre e o formulário é enviado sem confirmação. Não reproduzir: no webapp a confirmação deve funcionar com qualquer nome. — fonte: resources/views/agency/clients/show.blade.php:138, 198
- [ ] CLIENTES-198 — Primeira execução do batimento (sem linha): não alerta cron parado, mas conta **todos** os jobs falhados existentes como novos. — fonte: app/Console/Commands/SystemHealthcheck.php:42-55, 84-88
- [ ] CLIENTES-199 — A trava de 12 h é consumida mesmo sem owner ativo para receber (o alerta se perde). — fonte: app/Console/Commands/SystemHealthcheck.php:134-146
- [ ] CLIENTES-200 — Admin abre a saúde do sistema mas não recebe alertas por e-mail. — fonte: app/Policies/SettingPolicy.php:16-19; app/Console/Commands/SystemHealthcheck.php:152-158
- [ ] CLIENTES-201 — `last_duration_ms` mede só o intervalo até a gravação (≈ 0); `last_status` é sempre `ok` e `last_message` sempre nulo — nenhum código grava outros valores. — fonte: app/Console/Commands/SystemHealthcheck.php:40-53
- [ ] CLIENTES-202 — No Laravel o branding salvo só é aplicado em requisições web: e-mails enfileirados (alertas, convites) e PDFs gerados por job usam o `.env`, embora a intenção declarada seja valer para e-mails e relatórios. — fonte: app/Http/Middleware/ApplyAgencySettings.php:12-35; app/Support/Settings.php:78-81
- [ ] CLIENTES-203 — A cor primária da agência não muda o visual do painel (cores fixas do CSS); só vale como reserva da cor do cliente no portal, na aprovação por link, no gráfico de métricas e no PDF — apesar da mensagem "O nome e a cor valem a partir da próxima página aberta.". — fonte: resources/views/layouts/app.blade.php:1-122; app/Models/Client.php:137-140; app/Livewire/Settings/AgencySettings.php:91
- [ ] CLIENTES-204 — O branding é gravado em três escritas independentes (sem transação); `settings` aceita mais de uma linha com a mesma chave e `client_id` nulo no banco (o índice único não barra nulos); o código evita duplicar via upsert. — fonte: app/Actions/Settings/SaveAgencyBranding.php:17-19; database/migrations/2026_09_14_190900_create_settings_table.php:18; app/Support/Settings.php:51-54
- [ ] CLIENTES-205 — Backup: a tela lista só nomes que casam a regex estrita, mas a retenção apaga qualquer arquivo começando por `banco-` mais velho que o prazo. A data exibida é a de modificação do arquivo, não a do nome. Arquivo menor que 512 bytes aparece como "0 KB". — fonte: app/Livewire/Settings/AgencySettings.php:282-285; app/Console/Commands/BackupDatabase.php:54-66; resources/views/livewire/settings/agency-settings.blade.php:96
- [ ] CLIENTES-206 — Download de backup: `..%2F..%2F.env` não casa o padrão da rota → 404; gestor recebe 403 antes de qualquer checagem de nome. — fonte: routes/web.php:196-198; app/Http/Controllers/Agency/BackupController.php:20-22; tests/Feature/System/Phase7HardeningTest.php:124-128
- [ ] CLIENTES-207 — `/health` grava `health.txt` no disco a cada chamada. — fonte: app/Http/Controllers/HealthController.php:23-27
- [ ] CLIENTES-208 — Checagem do `/health` que devolve falso sem lançar exceção sai como `{ok: false, detail: "ok"}` (o `detail` só muda quando há exceção). — fonte: app/Http/Controllers/HealthController.php:41-48
- [ ] CLIENTES-209 — "Pessoas com acesso" não tem estado vazio nem indica quem está desativado. — fonte: resources/views/agency/clients/show.blade.php:212-230
- [ ] CLIENTES-210 — O menu do painel mostra "Integrações" e "Configurações" a todo usuário da agência; gestor/criador que clicam em Configurações recebem 403. — fonte: resources/views/layouts/app.blade.php:11-12; tests/Feature/Settings/AgencySettingsPageTest.php:68-77
- [ ] CLIENTES-211 — Logo do cliente: o portal monta a URL com `Storage::url` (disco público por symlink, que não existe na hospedagem) e a página de aprovação por link usa `/midia/logo/{client}`, que exige login — nos dois casos o logo não carrega para quem não está logado ou sem symlink. — fonte: resources/views/layouts/portal.blade.php:29-30; resources/views/layouts/approval.blade.php:18-19; routes/web.php:222-227

## Comportamentos cobertos por testes

### tests/Feature/Settings/AgencySettingsPageTest.php

- [ ] CLIENTES-212 — `test_owner_e_admin_abrem_a_pagina_com_todas_as_secoes`: com batimento recente, owner abre Configurações (200) e vê "Configurações", "Saúde do sistema", "Dados e branding da agência", "Usuários da agência", "Convites pendentes", "Nenhum job falhado" e **não** vê "O cron não bate"; admin também abre (200). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:47
- [ ] CLIENTES-213 — `test_criador_gestor_e_cliente_recebem_403`: criador, gestor e client_admin em `/painel/configuracoes` → 403 (também AUTH-255). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:68
- [ ] CLIENTES-214 — `test_cron_parado_aparece_com_alerta_e_instrucao`: batimento de 40 min atrás → página mostra "O cron não bate há mais de 20 minutos" e a instrução (no Laravel, "cron.sh"; no webapp, a instrução adaptada ao worker). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:79
- [ ] CLIENTES-215 — `test_branding_e_salvo_na_tabela_settings_e_aplicado_no_layout`: salvar "Agência Nova", "Suporte@Nova.test", "#ab12cd" → sem erros, retorno contém "salvos"; linha `agency.name` com `client_id` nulo; e-mail lido como "suporte@nova.test"; cor "#AB12CD"; a próxima página do painel mostra "Agência Nova". — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:91
- [ ] CLIENTES-216 — `test_branding_invalido_nao_e_salvo`: nome vazio e cor "roxo" → erros em `agencyName` e `primaryColor`; `settings` continua vazia. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:112
- [ ] CLIENTES-217 — `test_settings_cai_no_padrao_do_env_quando_nao_ha_linha`: sem linha salva, `agency.name` devolve o valor da config/`.env`. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:125
- [ ] CLIENTES-218 — `test_owner_desativa_e_reativa_usuario_da_agencia_mas_nao_a_si_mesmo` (também AUTH-256). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:132
- [ ] CLIENTES-219 — `test_admin_nao_desativa_owner_e_o_ultimo_owner_ativo_nunca_e_desativado` (também AUTH-257). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:156
- [ ] CLIENTES-220 — `test_convite_cria_invitation_com_hash_e_notifica_o_email` (também AUTH-258). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:190
- [ ] CLIENTES-221 — `test_link_do_convite_abre_a_tela_de_aceite` (também AUTH-259). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:224
- [ ] CLIENTES-222 — `test_convite_para_email_de_usuario_existente_e_recusado` (também AUTH-260). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:241
- [ ] CLIENTES-223 — `test_novo_convite_revoga_o_pendente_anterior_do_mesmo_email` (também AUTH-261). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:257
- [ ] CLIENTES-224 — `test_admin_nao_convida_owner_mas_owner_convida` (também AUTH-262). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:269
- [ ] CLIENTES-225 — `test_convite_pendente_pode_ser_cancelado` (também AUTH-263). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:278
- [ ] CLIENTES-226 — `test_saude_lista_tokens_vencendo_e_tamanho_da_fila`: conta com token vencendo em 2 dias aparece ("@vence_logo"), conta com 30 dias não ("@tranquila"); com 1 job na fila, o tamanho da fila é 1. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:293
- [ ] CLIENTES-227 — `test_tentar_de_novo_reenfileira_o_job_falhado`: job falhado aparece com o nome ("CreateContainerJob") e o resumo ("RuntimeException: Boom"); "Tentar de novo" → saída contém o identificador do job, a lista mostra "Nenhum job falhado", o job sai dos falhados e há 1 job na fila. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:309
- [ ] CLIENTES-228 — `test_tentar_de_novo_chama_o_comando_queue_retry`: o caso de uso chama o reenfileiramento uma vez com o identificador e devolve a saída que o contém (no webapp: chama o retry do job BullMQ e devolve texto com o identificador). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:326
- [ ] CLIENTES-229 — `test_portal_do_cliente_nao_tem_rota_de_configuracoes`: não existem rotas de configurações nem de integrações no portal (também AUTH-264). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:336

### tests/Feature/System/SystemHealthcheckAlertsTest.php

- [ ] CLIENTES-230 — `test_batimento_anterior_parado_avisa_o_owner`: batimento de 45 min atrás → saída contém "Agendador havia parado"; owner recebe `cron_parado` por e-mail e banco com URL de `/painel/configuracoes`; admin não recebe; o batimento deixa de estar parado. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:42
- [ ] CLIENTES-231 — `test_batimento_recente_ou_inexistente_nao_avisa`: primeira execução (sem linha) e execução com batimento de 5 min atrás não enviam nada. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:61
- [ ] CLIENTES-232 — `test_alerta_de_cron_parado_nao_repete_dentro_de_12h`: segundo cron parado dentro de 12 h → saída "já enviado nas últimas 12h" e só 1 alerta; 13 h depois, novo cron parado gera o 2º alerta. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:71
- [ ] CLIENTES-233 — `test_jobs_falhados_desde_o_ultimo_batimento_geram_alerta`: batimento de 10 min atrás e job falhado há 2 min → alerta `jobs_falhados` com título contendo "1 job(s)". — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:90
- [ ] CLIENTES-234 — `test_jobs_falhados_antigos_nao_geram_alerta_novo`: job falhado há 3 h com batimento de 10 min atrás → nenhum alerta. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:102
- [ ] CLIENTES-235 — `test_token_vencendo_em_menos_de_3_dias_gera_alerta_com_a_conta`: contas com 2 dias, 5 dias e uma já expirada (status `expired`) → alerta `tokens_vencendo` com "1 conta(s)" e a mensagem contendo o @ da conta de 2 dias e o nome do cliente. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:113
- [ ] CLIENTES-236 — `test_o_email_de_alerta_renderiza_com_link_para_configuracoes`: o e-mail renderizado contém título, ação e o link de Configurações. — fonte: tests/Feature/System/SystemHealthcheckAlertsTest.php:130

### tests/Feature/HealthEndpointTest.php

- [ ] CLIENTES-237 — `test_sem_batimento_do_cron_o_sistema_se_declara_degradado`: sem batimento → 503, `status = degraded`, `checks.database.ok = true`, `checks.cron_heartbeat.ok = false`. — fonte: tests/Feature/HealthEndpointTest.php:15
- [ ] CLIENTES-238 — `test_com_batimento_recente_o_sistema_se_declara_saudavel`: batimento agora → 200, `status = ok`. — fonte: tests/Feature/HealthEndpointTest.php:24
- [ ] CLIENTES-239 — `test_batimento_antigo_derruba_o_healthcheck`: batimento de 1 h atrás → 503. — fonte: tests/Feature/HealthEndpointTest.php:33

### tests/Feature/System/Phase7HardeningTest.php

- [ ] CLIENTES-240 — `test_toda_resposta_web_traz_csp_e_os_demais_cabecalhos_de_seguranca`: `/entrar` traz `nosniff`, `SAMEORIGIN`, `strict-origin-when-cross-origin`, `Permissions-Policy` e CSP com `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'self'`, `frame-src` com docs.google.com, `form-action` com login.microsoftonline.com; sem `upgrade-insecure-requests` em HTTP e com ele em HTTPS (também AUTH-279). — fonte: tests/Feature/System/Phase7HardeningTest.php:51
- [ ] CLIENTES-241 — `test_backup_gera_dump_gzip_restauravel_e_aplica_a_retencao`: com cliente "Padaria O'Brien" e 3 posts com aspas e apóstrofo, o backup imprime "Backup gravado: banco-" e "1 backup(s) antigo(s) removido(s).", apaga o arquivo de 20 dias, deixa 1 arquivo; o SQL tem `CREATE TABLE "posts"`, `INSERT INTO "clients"`, `INSERT INTO "users"`, "Padaria O''Brien" e 'Legenda com "aspas"'; restaurado numa base limpa, volta com 3 posts e o nome intacto (no webapp: pg_dump restaurado com psql). — fonte: tests/Feature/System/Phase7HardeningTest.php:73
- [ ] CLIENTES-242 — `test_download_do_backup_so_para_quem_administra_e_so_com_nome_valido`: owner vê "Backups do banco" e o arquivo na tela e baixa (download com o nome); caminho com `..%2F..%2F.env` → 404; nome válido inexistente → 404; gestor → 403. — fonte: tests/Feature/System/Phase7HardeningTest.php:108
- [ ] CLIENTES-243 — `test_agendamentos_de_backup_e_retencao_estao_registrados_e_log_de_publicacao_e_podado`: existem os agendamentos `backup-banco` (`30 2 * * *`), `limpar-auditoria` (`0 2 2 * *`) e `limpar-logs-publicacao` (`50 2 * * *`); a poda remove log de publicação de 100 dias e mantém o recente (no webapp: agendadores do worker e serviço de backup equivalentes, ver Adaptações). — fonte: tests/Feature/System/Phase7HardeningTest.php:131
- [ ] CLIENTES-244 — `test_exportacao_lgpd_entrega_zip_com_json_sem_tokens`: gestor do cliente exporta (200, `Content-Disposition`); `posts.json` traz a legenda; `contas_sociais.json` sem `access_token` e sem o valor do token; `pessoas.json` traz o e-mail do client_admin com `papel_no_cliente = client_admin`; zip tem `miniaturas/{ulid}.webp` e `LEIA-ME.txt`; há auditoria `export` com o cliente como alvo; gestor de outro cliente e criador → 403. — fonte: tests/Feature/System/Phase7HardeningTest.php:154
- [ ] CLIENTES-245 — `test_exclusao_lgpd_exige_owner_e_o_nome_digitado_e_apaga_tudo`: admin e gestor → 403; nome "Padaria" → volta para a página do cliente com erro em `confirmacao` e o cliente continua; nome certo → redireciona à lista com status contendo "excluído definitivamente" e "1 usuário(s)"; somem cliente, post, conta, mídia, relatórios e os arquivos de mídia e PDF; some o client_admin exclusivo; ficam o client_viewer com outro cliente e o gestor; um único registro `erase` com `nome = Padaria Central` e autor = owner. — fonte: tests/Feature/System/Phase7HardeningTest.php:196
- [ ] CLIENTES-246 — `test_paginas_de_erro_em_portugues_dizem_o_que_fazer`: rota inexistente → 404 com "Página não encontrada" e "O que fazer"; gestor no detalhe de cliente alheio → 403 com "Você não tem acesso a isto" e sem "This action is unauthorized" (também AUTH-280). — fonte: tests/Feature/System/Phase7HardeningTest.php:248

### tests/Feature/AuditLogTest.php

- [ ] CLIENTES-247 — `test_alteracao_de_cliente_registra_valores_antes_e_depois`: mudar status de `active` para `paused` gera registro `updated` com `attributes.status = paused` e `old.status = active`. — fonte: tests/Feature/AuditLogTest.php:19
- [ ] CLIENTES-248 — `test_token_de_conta_social_nunca_aparece_no_log`: alterar `access_token` e `username` de uma conta não deixa nem o valor do token nem a chave `access_token` em nenhum registro de auditoria. — fonte: tests/Feature/AuditLogTest.php:35

### tests/Feature/DashboardRenderingTest.php

- [ ] CLIENTES-249 — `test_painel_da_agencia_renderiza_para_o_owner`: com os dados demo, owner abre `/painel` (200) e vê "Travado com o cliente", "Acme Café" e "Bonsai Studio". — fonte: tests/Feature/DashboardRenderingTest.php:27
- [ ] CLIENTES-250 — `test_lista_de_clientes_mostra_apenas_os_clientes_do_gestor`: gestor vê os dois clientes vinculados na lista (também AUTH-272). — fonte: tests/Feature/DashboardRenderingTest.php:37
- [ ] CLIENTES-251 — `test_criador_nao_ve_cliente_ao_qual_nao_esta_vinculado`: criador sem vínculos vê "Nenhum cliente atribuído a você" e não vê "Bonsai Studio" (também AUTH-273). — fonte: tests/Feature/DashboardRenderingTest.php:46
- [ ] CLIENTES-252 — `test_portal_nao_expoe_nada_tecnico_ao_cliente`: o portal não mostra "Integrações", "Configurações", "Contas conectadas", "Saúde do sistema" nem "Clientes" (também AUTH-275). — fonte: tests/Feature/DashboardRenderingTest.php:68
- [ ] CLIENTES-253 — `test_apenas_o_owner_exclui_cliente`: owner pode `delete` no cliente; gestor não (também AUTH-278). — fonte: tests/Feature/DashboardRenderingTest.php:104

### Outros testes que exercitam este escopo

- [ ] CLIENTES-254 — `TenantIsolationTest::test_gestor_sem_vinculo_recebe_403_no_cliente_alheio`: gestor do cliente A → 403 no detalhe do B e 200 no do A. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:58
- [ ] CLIENTES-255 — `TenantIsolationTest::test_owner_alcanca_todos_os_clientes_sem_vinculo_explicito`: owner abre o detalhe de qualquer cliente (200). — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:71
- [ ] CLIENTES-256 — `TenantIsolationTest::test_portal_do_cliente_nao_acessa_o_painel_da_agencia`: client_admin em `/painel/clientes` é redirecionado para `/portal`. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:105
- [ ] CLIENTES-257 — `InstagramOAuthTest::test_pagina_do_cliente_mostra_conectar_e_reconectar_conforme_a_permissao`: gestor vê "Conectar Instagram", "Reconectar" e o link com `?conta={ulid}` da conta expirada; criador não vê nenhum dos dois. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:335
- [ ] CLIENTES-258 — `CloudOAuthTest::test_pagina_do_cliente_mostra_conectar_e_as_conexoes_com_reconectar_quando_preciso`: gestor vê "Arquivos na nuvem", "Conectar Google Drive", "Conectar OneDrive", os e-mails das conexões, "Reconectar", "Desconectar", o link de desconectar e o de conectar OneDrive; criador não vê "Conectar Google Drive" nem "Desconectar". — fonte: tests/Feature/Integrations/CloudOAuthTest.php:356
- [ ] CLIENTES-259 — `Phase2PagesTest::test_menu_nao_marca_mais_calendario_biblioteca_e_tarefas_como_em_breve`: o dashboard tem links para calendário, biblioteca, tarefas, aprovações e relatórios e nenhuma ocorrência de "em breve". — fonte: tests/Feature/Posts/Phase2PagesTest.php:41
- [ ] CLIENTES-260 — `IntegrationHealthPageTest::test_owner_abre_a_pagina_e_ve_as_contas_com_semaforo_cota_e_validade` (parte deste escopo): o menu traz o link para `/painel/configuracoes`. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:33
- [ ] CLIENTES-261 — `InstagramOAuthTest::test_callback_feliz_cria_a_conta_com_token_criptografado_e_consentimento` (parte de auditoria): grava `consent_given_at`/`consent_given_by` e um único registro de auditoria `consent` com autor = gestor que conectou, alvo = a conta, e sem o token em claro nas propriedades. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:115
- [ ] CLIENTES-262 — `CloudOAuthTest::test_callback_google_cria_a_conexao_com_tokens_criptografados_e_consentimento` (parte de auditoria): um único registro `consent` com alvo `CloudConnection` e autor = gestor; propriedades sem o access token e sem o client secret ("GOCSPX"). — fonte: tests/Feature/Integrations/CloudOAuthTest.php:140
- [ ] CLIENTES-263 — `InstagramWebhookTest::test_job_registra_o_evento_no_log_e_no_activity_log_ligado_a_conta` (parte de auditoria): evento de webhook gera registro com `log_name = webhook`, `event = instagram.comments`, alvo = a conta social e `properties.valor.text` com o texto recebido. — fonte: tests/Feature/Webhooks/InstagramWebhookTest.php:117
- [ ] CLIENTES-264 — `DisplayTest::test_converte_utc_para_o_fuso_de_brasilia_na_exibicao`: `2026-03-15 21:00 UTC` exibido em `America/Sao_Paulo` como "15/03/2026 18:00". — fonte: tests/Unit/Domain/DisplayTest.php:14
- [ ] CLIENTES-265 — `DisplayTest::test_texto_auxiliar_mostra_local_e_utc_lado_a_lado`: texto auxiliar "15/03/2026 18:00 (horário de Brasília) — 15/03/2026 21:00 UTC". — fonte: tests/Unit/Domain/DisplayTest.php:21
- [ ] CLIENTES-266 — `DisplayTest::test_data_digitada_no_fuso_do_cliente_e_gravada_em_utc`: "2026-03-15 18:00" digitado em `America/Sao_Paulo` vira `2026-03-15 21:00:00` UTC. — fonte: tests/Unit/Domain/DisplayTest.php:31
- [ ] CLIENTES-267 — `DisplayTest::test_valor_nulo_vira_travessao_em_vez_de_erro`: data nula exibida como "—". — fonte: tests/Unit/Domain/DisplayTest.php:39
- [ ] CLIENTES-268 — `DisplayTest::test_a_aplicacao_roda_em_utc`: o fuso da aplicação é UTC (no webapp: processo e Postgres em UTC, conversão só em `src/server/lib/dates`). — fonte: tests/Unit/Domain/DisplayTest.php:45

## Itens acrescentados pela revisão

### LGPD

- [ ] CLIENTES-269 — A exportação não traz tudo o que é do cliente, embora o `LEIA-ME.txt` diga que "cada arquivo .json corresponde a uma tabela do sistema": ficam de fora os comentários de briefings (`comments` de `Brief`; só os de posts saem), `media_folders`, `hashtag_sets`, os convites do cliente (`invitations`), as linhas de `settings` do cliente, a cota de publicação das contas (`publishing_quotas`), as notificações e o `client_user` cru (só o resumo de `pessoas.json`). No webapp, decidir e registrar se completa a exportação (o direito de acesso da LGPD pede) ou mantém o conjunto do Laravel. — fonte: app/Actions/Clients/ExportClientData.php:77-124, 132; app/Models/Brief.php:51-53; database/migrations/2026_09_14_190300_create_media_tables.php:29-32; database/migrations/2026_09_18_120000_create_hashtag_sets_table.php:15; database/migrations/2026_09_14_191000_create_invitations_table.php:20; database/migrations/2026_09_14_190200_create_social_accounts_table.php:39-41
- [ ] CLIENTES-270 — Nome do zip: duas exportações do mesmo cliente no mesmo segundo geram o mesmo caminho e a segunda sobrescreve a primeira (`ZipArchive::OVERWRITE`), e cada resposta apaga o arquivo depois do envio; nome de cliente sem letras nem números (ex.: "@@@") vira slug vazio e o arquivo sai como `dados--{AAAAMMDD-HHMMSS}.zip`. No webapp, gerar o temporário com nome único e manter só o nome de download no formato do Laravel. — fonte: app/Actions/Clients/ExportClientData.php:33-38; app/Http/Controllers/Agency/ClientDataController.php:26-28
- [ ] CLIENTES-271 — A exclusão só apaga as notificações dos usuários do portal removidos: as notificações in-app de quem continua (equipe da agência e usuários do portal com outro cliente) mantêm o nome do cliente excluído (`data.cliente`) e links para posts que já não existem. — fonte: app/Actions/Clients/DeleteClientData.php:60-74; app/Notifications/PostAwaitingApproval.php:58; app/Notifications/PostPublishFailed.php:58; app/Notifications/ApprovalDecided.php:62

### Saúde do sistema, jobs falhados e backup

- [ ] CLIENTES-272 — `/health` está no grupo de middleware `web`: cada chamada inicia sessão (driver `database` em produção), grava uma linha em `sessions` e devolve cookies de sessão e `XSRF-TOKEN`. Com o banco fora do ar, o middleware de sessão falha **antes** do controller e a resposta é a página HTML "O sistema não conseguiu falar com o banco de dados" com 503 (ou, se o pedido aceita JSON, o 500 genérico do framework) — o JSON com `checks.database.ok = false` praticamente nunca aparece. No webapp, `/api/health` não depende de sessão nem de cookie e sempre responde o JSON do contrato (200/503). — fonte: routes/web.php:42; bootstrap/app.php:22-30, 64-70; config/session.php:21; .env.example:39; app/Http/Controllers/HealthController.php:19-38
- [ ] CLIENTES-273 — O alerta de cron parado só chega quando o agendador **volta** a rodar (é o próprio batimento que o envia, e o e-mail sai pela fila que esse mesmo cron drena); enquanto está parado, só `/health` (503) e o aviso vermelho em Configurações denunciam. No webapp, com o worker parado também não há alerta: o monitoramento externo de `/api/health` é a única defesa e deve constar em `docs/DEPLOY.md`. — fonte: app/Console/Commands/SystemHealthcheck.php:55-71; app/Notifications/SystemAlert.php:16; routes/console.php:34-48
- [ ] CLIENTES-274 — Rodar o batimento à mão (item "healthcheck" do console de manutenção ou `system:healthcheck` no terminal) grava o batimento como se fosse o agendador: o painel e o `/health` ficam verdes por 20 min mesmo com o cron parado. A CLI equivalente do webapp terá o mesmo efeito; avisar na documentação. — fonte: app/Support/MaintenanceCommands.php:59-62; app/Console/Commands/SystemHealthcheck.php:45-53
- [ ] CLIENTES-275 — Jobs falhados nunca saem sozinhos: não há poda de `failed_jobs` agendada nem botão para descartar; só "Tentar de novo" tira um job da lista. Um job irrecuperável deixa o indicador "Jobs falhados" vermelho até alguém reenfileirá-lo (e ele falhar de novo). No webapp a retenção do BullMQ (`removeOnFail`) muda isso — registrar a regra escolhida; a paridade é "não há descarte manual". — fonte: routes/console.php:31-134; app/Livewire/Settings/AgencySettings.php:217-238, 258-265
- [ ] CLIENTES-276 — O texto mostrado após "Tentar de novo" é a saída crua do `queue:retry`, **em inglês** (linha "Pushing failed queue jobs back onto the queue." e a linha do uuid com o tempo e "DONE"), num bloco pré-formatado. No webapp, mensagem pt-BR que diga o que aconteceu e cite o identificador do job (o teste só exige que o identificador apareça). — fonte: app/Actions/System/RetryFailedJob.php:26-28; resources/views/livewire/settings/agency-settings.blade.php:60-62; tests/Feature/Settings/AgencySettingsPageTest.php:318-319; comportamento do framework (`Illuminate\Queue\Console\RetryCommand`)
- [ ] CLIENTES-277 — A tela de Configurações não se atualiza sozinha (sem polling): batimento, contadores, tokens e backups são os do momento em que a página abriu ou da última ação feita nela. — fonte: resources/views/livewire/settings/agency-settings.blade.php:1-103
- [ ] CLIENTES-278 — O backup leva **todas** as tabelas, inclusive hashes de senha, tokens de API cifrados, `sessions`, `cache`, `jobs`, `failed_jobs` e `activity_log`; quem pode baixar (owner e admin) leva os dados de todos os clientes. A `APP_KEY`, que decifra os tokens, não vai no dump. O `pg_dump` do webapp tem o mesmo alcance (com a `APP_KEY` do webapp): a tela e o `docs/DEPLOY.md` devem tratar o arquivo como sigiloso. — fonte: app/Services/Backup/DatabaseDumper.php:44-48, 63-73; app/Http/Controllers/Agency/BackupController.php:18-32; app/Policies/SettingPolicy.php:16-19

### Configurações da agência

- [ ] CLIENTES-279 — `Setting` não é auditado (não usa o trait de auditoria): mudar nome, e-mail de suporte ou cor não deixa registro em `activity_log`. Também não usa o escopo de tenant, apesar da coluna `client_id`. O `value` é JSON (cast `array`): o nome é gravado como **string JSON** (ex.: `"Agência Nova"`, possivelmente com os acentos escapados como `ê`); o importador decodifica e o webapp grava string JSON no `jsonb`. — fonte: app/Models/Setting.php:12-27; app/Models/Concerns/Auditable.php:17-28; tests/Feature/Settings/AgencySettingsPageTest.php:103-104
- [ ] CLIENTES-280 — Nos e-mails, o branding salvo só aparece onde o código lê `agency.name` (assunto e assinatura do alerta de sistema e dos demais e-mails que o usam): o cabeçalho, o rodapé ("© {ano} {APP_NAME}. All rights reserved.") e o nome do remetente vêm de `APP_NAME`/`MAIL_FROM_NAME` (ver APROVACAO-150). Trocar o nome da agência em Configurações não muda essa moldura. — fonte: resources/views/vendor/mail/html/message.blade.php:4-5, 24; config/mail.php:113-116; app/Notifications/SystemAlert.php:44; resources/views/mail/system-alert.blade.php:16

### Clientes e dashboard

- [ ] CLIENTES-281 — Owner e admin sem nenhum cliente cadastrado veem na lista o mesmo estado vazio dos demais: "Nenhum cliente atribuído a você" / "Peça a um administrador para vincular você a um cliente…", texto pensado para gestor/criador; como não há tela de cadastro (CLIENTES-186), não há próximo passo real para eles. No webapp, o estado vazio de quem vê todos os clientes precisa dizer o que fazer (decisão ligada a CLIENTES-186). — fonte: resources/views/agency/clients/index.blade.php:6-12; app/Http/Controllers/Agency/ClientController.php:13-24
- [ ] CLIENTES-282 — A lista de clientes e o "Volume publicado no mês" não têm paginação, busca nem filtro por status: mostram todos os clientes do contexto, por nome. — fonte: app/Http/Controllers/Agency/ClientController.php:17-22; app/Http/Controllers/Agency/DashboardController.php:78; resources/views/agency/dashboard.blade.php:104-111
- [ ] CLIENTES-283 — A página de detalhe não mostra status, documento, início de contrato, observações, logo, cores nem quem é o contato principal (`is_primary_contact`); esses dados só aparecem na exportação (o status aparece só na lista). — fonte: resources/views/agency/clients/show.blade.php:1-232; resources/views/agency/clients/index.blade.php:35-37
- [ ] CLIENTES-284 — Cortes de texto (`Str::limit`): legenda em 70 caracteres (últimos posts do cliente), 60 (dashboard) e erro em 90 (falhas do dashboard); texto dentro do limite sai inteiro; acima, corta pela largura de exibição (`mb_strwidth`, caractere largo conta 2), tira o espaço final e acrescenta "..." (três pontos ASCII). — fonte: resources/views/agency/clients/show.blade.php:169; resources/views/agency/dashboard.blade.php:22, 44-45; comportamento do framework (`Illuminate\Support\Str::limit`)

### Cabeçalhos de segurança e páginas de erro

- [ ] CLIENTES-285 — Os cabeçalhos de segurança e a CSP só saem nas respostas que passam pelo grupo `web`: o 404 de URL inexistente (a rota não casa, então o grupo não roda), o `/up` do framework e as respostas de erro geradas antes do middleware (ex.: banco fora no início da sessão) saem **sem** eles. No webapp, o `proxy.ts` deve cobrir todas as respostas (melhoria a registrar, não lacuna a copiar). — fonte: bootstrap/app.php:22-30, 56-58; app/Http/Middleware/SecurityHeaders.php:39-58
- [ ] CLIENTES-286 — Só 403, 404, 419, 429, 500 e 503 (e a tela de banco) têm página pt-BR. 401 e 402 usam as páginas mínimas do framework, em inglês ("Unauthorized", "Payment Required"), e códigos sem página nenhuma — 405 (ex.: abrir por GET a URL de exportar dados ou de excluir) e 413 (envio maior que o limite do PHP) — caem na página genérica do Symfony, em inglês. No webapp, toda resposta de erro tem página pt-BR que diz o que aconteceu e o que fazer. — fonte: resources/views/errors/; routes/web.php:148-149; comportamento do framework (`Handler::getHttpExceptionView` só acha `errors::{código}`)

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (ou do
MySQL/Livewire) e como fica no webapp, segundo `docs/ARQUITETURA.md`. Estes
pontos não são itens de paridade: descrevem o que **não** deve ser copiado e o
que precisa de decisão registrada.

1. **Batimento do cron (`system:healthcheck` via `Schedule::call` a cada 15 min,
   disparado pelo cron do hPanel por `cron.sh`/`cron.php`)** → agendador
   `batimento` do BullMQ no worker, **a cada 5 min** (ARQUITETURA §6), gravando
   em `system_heartbeats` (tabela prevista em §3) e disparando os mesmos três
   alertas com as mesmas regras: parado após 20 min, só alerta se havia
   batimento anterior, jobs falhados desde o batimento anterior, tokens
   `connected` vencendo em 3 dias, trava de 12 h por tipo, só owners ativos. O
   nome da linha pode continuar `scheduler` (importação direta) ou virar
   `worker` — decidir e registrar. A trava `Cache::add` (cache em banco) vira
   `SET system-alert:{tipo} … NX EX 43200` no Redis.
2. **Textos que falam de cron, hPanel, `cron.sh`/`cron.php` e `/manutencao`**
   (aviso "O cron não bate…", indicadores "Último batimento do cron" e "jobs
   aguardando o cron", ação do alerta de cron parado, "Ele roda na próxima
   passada do cron", estado vazio de backups) → reescrever para o worker e o
   `docker compose` (ex.: conferir `docker compose ps` e os logs do serviço
   `worker`), mantendo a estrutura "o que aconteceu + o que fazer" e os
   números (20 min, 12 h, 7 e 3 dias, 36 h, 14 backups).
3. **Tabelas `jobs` e `failed_jobs`, `queue:retry` via Artisan e o uuid do
   job** → somem (ARQUITETURA §3); as filas são BullMQ (`publishing`,
   `metrics`, `mail`, `default`). "Jobs falhados" = soma dos jobs `failed` das
   filas; a lista mostra os 10 mais recentes com nome do job, primeira linha de
   `failedReason`, fila e data de falha; "Tentar de novo" chama `job.retry()`
   identificando o job por fila + id (não por id inteiro do banco); "Fila" =
   jobs aguardando, atrasados e ativos (o equivalente à tabela `jobs`). É
   preciso reter os falhados (`removeOnFail` por idade/quantidade) para que o
   painel e o alerta tenham o que mostrar; o alerta compara a data de falha com
   o batimento anterior.
4. **Backup em PHP puro (`DatabaseDumper`, `backup:database --reter`,
   agendamento `backup-banco`, arquivos `storage/app/backups/banco-AAAA-MM-DD-HHMMSS.sql.gz`,
   botão "Fazer backup do banco agora" no `/manutencao`)** → serviço `backup`
   do compose com `pg_dump` diário em `BACKUP_TIME` (padrão 02:30 UTC) e
   retenção `BACKUP_RETENTION_DAYS` (padrão 14), gravando
   `recjota-AAAAMMDD-HHMMSS.sql.gz` no volume `backups`, montado só leitura no
   `web` em `BACKUP_PATH` (`/data/backups`). A tela de Configurações lista
   `BACKUP_PATH` com a allowlist ajustada ao novo nome
   (`^recjota-\d{8}-\d{6}\.sql\.gz$`), mantém no máximo 14, tamanho, data de
   modificação, aviso de 36 h e o download só para owner/admin com
   `application/gzip`, `private, no-store` e 404 para nome fora da allowlist ou
   arquivo inexistente. "Gerar agora" vira `docker compose exec backup
   /bin/sh /usr/local/bin/backup.sh once` (a documentar em `docs/DEPLOY.md`,
   ARQUITETURA §12); o `pg_dump` grava primeiro em `.partial` e só renomeia
   quando termina, então a tela nunca lista dump incompleto; o teste de restauração
   passa a restaurar o dump com `psql` num banco limpo. A frase "a hospedagem
   não garante backup próprio" vira orientação de copiar para fora da VPS.
5. **Endpoint `/health` + `/up` do framework** → `src/app/api/health`
   (ARQUITETURA §2) com o mesmo contrato JSON (`status`, `checked_at`,
   `checks.{database, storage_writable, cron_heartbeat}` com `{ok, detail}`,
   detalhe só com o nome do erro) e 200/503; `storage_writable` grava em
   `STORAGE_PATH`; `cron_heartbeat` passa a medir o batimento do worker
   (manter a chave ou renomear — decidir, pensando em monitores externos que
   já leem `/health`; um alias de `/health` pode ser mantido). Acrescentar
   `redis` é adaptação (sem Redis a fila para). **Atenção:** no
   `docker-compose.yml` o healthcheck do `web` exige `r.ok` de `/api/health` e
   o `worker` só sobe depois de o `web` estar saudável; se `/api/health`
   responder 503 sem batimento, o worker nunca sobe. O healthcheck do
   container precisa de uma checagem de vida separada (o papel do `/up` do
   Laravel) ou ignorar o batimento — decidir e registrar.
6. **`ApplyAgencySettings` só em requisições web, com `Installation::isInstalled`
   e try/catch para não tocar o banco antes do instalador** → as configurações
   da agência são lidas pelo módulo `settings` em qualquer processo (web e
   worker), com cache no Redis (`settings:agency`, 3600 s) invalidado ao
   salvar, de modo que e-mails da fila `mail`, alertas e PDFs do worker usem o
   nome salvo, com o `.env` (`AGENCY_*`) de reserva (alinhado a AUTH,
   adaptação 8). Cache só em memória por processo não serve: web e worker
   precisam ver a gravação.
7. **Exportação LGPD gravando em `storage/app/exports` e apagando após o envio
   (pensado para caber nos ~10 s da hospedagem)** → mesmo conteúdo e nomes de
   arquivo; o zip pode ser gerado em `STORAGE_PATH/tmp` ou em stream (se exigir
   biblioteca de zip, registrar em ARQUITETURA §14); miniaturas lidas de
   `clients/<id>/derivados/<ulid>-thumb.webp`. Sem o limite de 10 s pode
   continuar síncrona; mover para job (com aviso quando pronto) é decisão a
   registrar. Mantém `Cache-Control: no-store` e a auditoria `export`.
8. **Exclusão LGPD liberando cópias da ponte pública (`PublicMediaBridge::release`,
   `public_html/media-tmp`)** → não há cópias: a Meta baixa por URL assinada
   `/m/<token>`, que deve passar a responder 404 quando a mídia some. Em vez da
   ponte, apagar os temporários de nuvem do cliente em `STORAGE_PATH/tmp` e a
   pasta `clients/<id>` em `STORAGE_PATH`. As FKs do Postgres precisam do mesmo
   `ON DELETE CASCADE` de todas as tabelas com `client_id`, e a ordem
   "arquivos → transação" e o registro único `erase` se mantêm.
9. (corrigido) **spatie/activitylog (trait `LogsActivity` com eventos automáticos de
   model)** → `src/server/audit` gravando na tabela `activity_log` com a mesma
   forma (`log_name`, `description`, `subject_type`, `subject_id`,
   `causer_type`, `causer_id`, `properties` jsonb com `attributes`/`old`,
   `event`, `batch_uuid`) chamado explicitamente por cada caso de uso de
   entidade auditável, com a forma de propriedades de cada evento descrita em
   CLIENTES-068 (`created` com todas as colunas auditadas, `updated` só com as
   que mudaram e nada quando nada mudou, `deleted` só com `old`).
   `subject_type`/`causer_type`: o webapp já decidiu gravar o apelido de
   `MorphType` (`client`, `user`, `post`, `social_account`...; ARQUITETURA
   §3.1, `src/server/db/schema/morph.ts`) e o importador converte
   `App\Models\Client` etc. com `LARAVEL_MORPH_CLASSES`; a consulta da
   exportação e a limpeza da exclusão usam o apelido. Para manter o
   `auditoria.json` igual, o campo `alvo` continua `{Classe}#{id}` (ex.:
   `Client#12`, `SocialAccount#3`): converter o apelido de volta para o nome
   curto da classe.
10. **Retenção por `activitylog:clean` (mensal, dia 2, 02:00) e `model:prune`
    do `PublishLog` (diário, 02:50)** → um único agendador `limpar-logs`
    diário às 02:50 UTC no worker (ARQUITETURA §6): log de publicação > 90
    dias e auditoria > 365 dias.
11. **`SecurityHeaders` com `'unsafe-inline'`/`'unsafe-eval'` em `script-src`
    por causa do Livewire/Alpine** → `proxy.ts` (Next 16) com nonce
    (`script-src 'nonce-…' 'strict-dynamic'`), mantendo as demais diretivas e
    cabeçalhos; HSTS e `upgrade-insecure-requests` com HTTPS do Caddy (a
    detecção de HTTPS atrás do proxy vem de `X-Forwarded-Proto`). Alinhado a
    AUTH, adaptação 12.
12. **Páginas de erro Blade (`layouts/bare`, título fixo "— Recjota") e a tela
    `errors.database` com instruções de hPanel/`.env`/`bootstrap/cache`** →
    páginas do App Router (não encontrado, proibido, erro) com os mesmos
    textos pt-BR e a mesma estrutura; usar o nome da agência no título é
    decisão a registrar. A falha de banco vira página genérica pt-BR que
    continua dizendo o que aconteceu e o que fazer (alinhado a AUTH, adaptação
    16). A 419 não tem equivalente (Server Actions checam `Origin`). A 503 de
    manutenção (`artisan down`) não tem gatilho na VPS: decidir se o Caddy
    serve uma página estática durante o deploy.
13. **Livewire (`wire:click`, `wire:confirm`, `confirm()` embutido em
    `onsubmit`, ações com id inteiro)** → Server Actions finas chamando casos
    de uso em `src/server/modules/settings`, `clients` e `lgpd`; confirmação
    num diálogo de componente cliente (sem o problema do apóstrofo); ids
    inteiros nunca saem do servidor (cliente por `ulid`; job por fila + id).
14. (corrigido) **MySQL → PostgreSQL** → reproduzir a ordem de nulos do MySQL
    (`scheduled_at DESC NULLS LAST` nos últimos posts; `ASC NULLS FIRST` em
    "Aguardando cliente" e "Minhas tarefas"); ordenar nomes sem diferenciar
    maiúsculas/acentos (collation ICU ou `lower`/`unaccent`); `settings` com
    unicidade real de (`key`, `client_id`) quando `client_id` é nulo (o schema
    já usa `UNIQUE NULLS NOT DISTINCT`, ARQUITETURA §3.1); `json` → `jsonb`;
    inteiros sem sinal → `smallint`/`integer` **sem** `check` (decisão de
    ARQUITETURA §3.1: a validação de entrada garante). O mês de "Volume
    publicado no mês" continua em UTC.
15. **Logo do cliente por `Storage::url` (disco público via symlink) no portal
    e rota com login na página de aprovação por link** → logo servido por
    route handler que checa a policy (como `/midia/logo/{client}`), e, na
    página de aprovação sem login, por URL assinada — decidir junto com o
    subsistema de aprovação e registrar.
16. **Notificação `SystemAlert` enfileirada na fila `database` drenada pelo
    cron** → fila BullMQ `mail` (nodemailer, template JSX pt-BR com branding) e
    linha na tabela `notifications` na forma do Laravel; Web Push para a equipe
    é opcional (ARQUITETURA §8), não exigido pela paridade.
17. **Console de manutenção (`healthcheck` e `backup` do catálogo) e o teste
    `MaintenanceConsoleTest::test_console_avisa_quando_o_agendador_parou`** →
    saem com o console (AUTH, adaptação 2); o batimento manual vira CLI no
    container.
