# Paridade — auth, usuários e permissões

> Critério de aceite da reescrita do subsistema **autenticação, usuários,
> papéis/permissões, multi-tenancy e policies**. Fonte de verdade: o Laravel na
> raiz do repositório. Todos os caminhos em "fonte" são relativos à raiz do
> repositório (a partir de `webapp/`, prefixe `../`). Cada item deve ser
> marcado só quando houver código **e** teste no webapp que o demonstrem.

## Visão geral

O Laravel não tem registro público: toda pessoa entra por **convite** com papel
pré-definido (token de 64 caracteres, só o SHA-256 no banco, validade de 7 dias,
uso único, revogável), exceto o **primeiro proprietário**, criado pelo
instalador enquanto não existe nenhum usuário. O login é por e-mail e senha,
com limite de 5 falhas por minuto por e-mail+IP, bloqueio de conta desativada e
redirecionamento por tipo de usuário (agência → `/painel`, cliente → `/portal`).
Há redefinição de senha por e-mail com resposta que não revela se o e-mail
existe. Os usuários têm um **tipo** (`agency`/`client`) e papéis globais
(owner, admin, gestor, criador, client_admin, client_viewer) que mapeiam para 32
permissões por uma matriz fixa (`Permission::forRole`). O isolamento entre
clientes tem duas camadas: um **escopo global** (`ClientScope`) que filtra
toda consulta de model com `client_id` pelos clientes que o contexto alcança
(owner/admin alcançam todos; os demais só os vinculados em `client_user`), e
**policies** (uma por model, 26 no total) que sempre perguntam, nesta ordem, "o
usuário alcança este cliente?" e "o papel dele permite a ação?". Acesso direto
por ULID carrega o registro sem escopo para que a negativa seja **403 pela
policy**, não 404. Painel e portal são separados por middleware; usuário
desativado é derrubado na requisição seguinte e some das listas de
destinatários. Em Configurações, owner/admin convidam a equipe, cancelam
convites e desativam/reativam usuários, com a regra de que ninguém desativa a si
mesmo, só owner desativa owner e o último owner ativo nunca é desativado.

## Regras de negócio

### Login, logout e redirecionamentos

- [ ] AUTH-001 — Não existe registro público: `GET /register` e `POST /register` respondem 404; toda conta nasce de convite aceito ou do primeiro acesso (proprietário). — fonte: routes/web.php:101-127; app/Http/Controllers/Auth/InvitationController.php:18-21
- [ ] AUTH-002 — Login em `POST /entrar` com `email` + `password`; credenciais conferidas contra `users.email` e o hash de `users.password`. O checkbox "Manter conectado" envia `remember=1` e ativa o cookie de lembrança. — fonte: app/Http/Requests/Auth/LoginRequest.php:45; resources/views/auth/login.blade.php:25-31
- [ ] AUTH-003 — Ordem do login: (1) verifica bloqueio por excesso de tentativas; (2) confere credenciais — falha conta uma tentativa e devolve erro; (3) se `is_active = false`, desloga e devolve erro **sem** contar tentativa; (4) sucesso zera o contador. — fonte: app/Http/Requests/Auth/LoginRequest.php:41-62
- [ ] AUTH-004 — Limite fino do login: chave = `minúsculas(email) + "|" + IP` (transliterada); bloqueia quando já há **5** falhas na janela; cada falha vale por 60 s (padrão de `RateLimiter::hit`). A 6ª tentativa é barrada mesmo com a senha correta. — fonte: app/Http/Requests/Auth/LoginRequest.php:46, 65-87
- [ ] AUTH-005 — Ao bloquear, dispara o evento `Lockout` (sem ouvinte no projeto) e informa os segundos que faltam (`availableIn`). — fonte: app/Http/Requests/Auth/LoginRequest.php:71-81
- [ ] AUTH-006 — Login bem-sucedido: regenera o ID da sessão, grava `users.last_login_at = agora (UTC)` sem disparar eventos/auditoria (`saveQuietly`) e reinicia o contexto de tenant para o usuário. — fonte: app/Http/Controllers/Auth/LoginController.php:26-31
- [ ] AUTH-007 — Redirecionamento pós-login: volta para a URL que o visitante tentou abrir antes de ser mandado ao login (`intended`); sem URL pretendida, agência → `/painel` (`painel.dashboard`) e cliente → `/portal` (`portal.dashboard`). — fonte: app/Http/Controllers/Auth/LoginController.php:33-35
- [ ] AUTH-008 — Logout em `POST /sair` (exige sessão): desloga, invalida a sessão, regenera o token CSRF, zera o contexto de tenant e redireciona para `/entrar`. — fonte: app/Http/Controllers/Auth/LoginController.php:38-48; routes/web.php:129-131
- [ ] AUTH-009 — Raiz `/`: visitante → `/entrar`; usuário de agência → `/painel`; usuário de cliente → `/portal`. — fonte: app/Http/Controllers/HomeController.php:13-22; routes/web.php:134
- [ ] AUTH-010 — Rotas de visitante (`/entrar`, `/esqueci-a-senha`, `/redefinir-senha/{token}`, `/redefinir-senha`, `/convite/{token}`) ficam atrás do middleware `guest`: usuário autenticado é redirecionado para a rota `home` (`/`), que o leva à sua área (padrão do middleware `guest` do Laravel 12 quando existe rota nomeada `home`). — fonte: routes/web.php:106-127, 134
- [ ] AUTH-011 — Área autenticada (`/painel`, `/portal` e demais rotas com `auth`) redireciona visitante para `/entrar`. — fonte: routes/web.php:141, 187, 234; tests/Feature/Auth/AuthenticationTest.php:108-112
- [ ] AUTH-012 — Conta desativada com sessão aberta: em **qualquer** requisição web seguinte (o middleware roda em todo o grupo `web`) o usuário é deslogado, a sessão é invalidada, o token CSRF regenerado e ele vai para `/entrar` com erro no campo `email`. — fonte: app/Http/Middleware/EnsureUserIsActive.php:16-28; bootstrap/app.php:28-36

### Redefinição de senha

- [ ] AUTH-013 — `POST /esqueci-a-senha` valida o e-mail e pede ao broker de senhas o envio do link; a resposta é **sempre** a mesma mensagem de status, exista ou não o e-mail (não revela cadastro). — fonte: app/Http/Controllers/Auth/PasswordResetController.php:22-33
- [ ] AUTH-014 — Token de redefinição em `password_reset_tokens` (`email` PK, `token`, `created_at`); expira em **60 minutos**; um novo token para o mesmo e-mail só é gerado depois de **60 s** do anterior (throttle do broker) — mesmo assim a tela mostra a mensagem de sempre. — fonte: config/auth.php:95-102; database/migrations/0001_01_01_000000_create_users_table.php:36-40
- [ ] AUTH-015 — `GET /redefinir-senha/{token}` mostra o formulário com o token em campo oculto e o e-mail pré-preenchido a partir de `?email=`. — fonte: app/Http/Controllers/Auth/PasswordResetController.php:35-41; resources/views/auth/reset-password.blade.php:7-12
- [ ] AUTH-016 — `POST /redefinir-senha` com `token`, `email`, `password`, `password_confirmation`: em sucesso grava a nova senha (hash) e um `remember_token` aleatório de 60 caracteres (invalida o "manter conectado" de outros dispositivos), consome o token e redireciona para `/entrar` com mensagem de status; **não** faz login automático. — fonte: app/Http/Controllers/Auth/PasswordResetController.php:43-67
- [ ] AUTH-017 — Qualquer status diferente de sucesso (token inválido/expirado, e-mail sem usuário, throttle) volta ao formulário com o e-mail preservado e um único erro no campo `email`. — fonte: app/Http/Controllers/Auth/PasswordResetController.php:61-65
- [ ] AUTH-018 — Política de senha para convite e redefinição (`Password::defaults()`): em produção mínimo **10** caracteres, ao menos uma letra, ao menos um número e senha não vazada (`uncompromised`); fora de produção mínimo **8**. — fonte: app/Providers/AppServiceProvider.php:108-110; app/Http/Controllers/Auth/InvitationController.php:40; app/Http/Controllers/Auth/PasswordResetController.php:48
- [ ] AUTH-019 — Senha guardada só como hash (cast `hashed`); `password`, `remember_token`, `two_factor_secret` e `two_factor_recovery_codes` nunca são serializados (`$hidden`). — fonte: app/Models/User.php:57-62, 70

### Convites

- [ ] AUTH-020 — Criação de convite (`InviteUser`): e-mail normalizado com `trim` + minúsculas antes de qualquer checagem e gravação. — fonte: app/Actions/Users/InviteUser.php:24
- [ ] AUTH-021 — Recusa convite se já existe usuário com o e-mail, **inclusive excluído (soft delete)**. — fonte: app/Actions/Users/InviteUser.php:26-28
- [ ] AUTH-022 — Convite para papel de cliente (`client_admin`, `client_viewer`) exige `client_id`. — fonte: app/Actions/Users/InviteUser.php:30-32
- [ ] AUTH-023 — O tipo do convite (`type`) é derivado do papel: owner/admin/gestor/criador → `agency`; client_admin/client_viewer → `client`. — fonte: app/Actions/Users/InviteUser.php:47; app/Support/Enums/RoleName.php:32-38
- [ ] AUTH-024 — Token do convite: `Str::random(64)` (64 caracteres `[A-Za-z0-9]`); o banco guarda só o SHA-256 em hex (64 caracteres) em `invitations.token` (único). O token em claro existe apenas no e-mail. — fonte: app/Models/Invitation.php:60-68; database/migrations/2026_09_14_191000_create_invitations_table.php:15; app/Actions/Users/InviteUser.php:34, 44
- [ ] AUTH-025 — Na mesma transação da criação, todo convite do mesmo e-mail com `accepted_at` e `revoked_at` nulos (inclusive já vencido) recebe `revoked_at = agora`: só o convite mais novo funciona. — fonte: app/Actions/Users/InviteUser.php:36-41
- [ ] AUTH-026 — Validade padrão de **7 dias** (`validDays = 7`): `expires_at = agora + 7 dias`. — fonte: app/Support/DataObjects/InvitationData.php:22; app/Actions/Users/InviteUser.php:51
- [ ] AUTH-027 — Colunas gravadas no convite: `token` (hash), `email`, `name` (opcional), `type`, `role`, `client_id`, `invited_by` (id de quem convidou), `expires_at`; `ulid` gerado na criação. — fonte: app/Actions/Users/InviteUser.php:43-52; database/migrations/2026_09_14_191000_create_invitations_table.php:12-29
- [ ] AUTH-028 — Depois de gravar, envia a notificação `UserInvited` por e-mail para o endereço convidado (destinatário avulso, sem usuário). — fonte: app/Actions/Users/InviteUser.php:55
- [ ] AUTH-029 — Convite utilizável = `accepted_at` nulo **e** `revoked_at` nulo **e** `expires_at` no futuro. — fonte: app/Models/Invitation.php:70-75
- [ ] AUTH-030 — `GET` e `POST /convite/{token}` localizam o convite pelo SHA-256 do token da URL; inexistente ou não utilizável → **404**. — fonte: app/Http/Controllers/Auth/InvitationController.php:81-88
- [ ] AUTH-031 — Aceite cria o usuário com: nome digitado, **e-mail do convite** (não editável), senha escolhida, `type` do convite, `timezone` = fuso do cliente do convite (`clients.timezone` ou o padrão da agência) ou, sem cliente, `AGENCY_DEFAULT_TIMEZONE` (padrão `America/Sao_Paulo`), `is_active = true`. — fonte: app/Http/Controllers/Auth/InvitationController.php:48-55; app/Models/Client.php:132-135; config/agency.php:32
- [ ] AUTH-032 — Aceite atribui ao usuário o papel global do convite. — fonte: app/Http/Controllers/Auth/InvitationController.php:57
- [ ] AUTH-033 — Convite com cliente cria o vínculo `client_user` (`client_id`, `user_id`, `role` = papel do convite, `is_primary_contact = false`). — fonte: app/Http/Controllers/Auth/InvitationController.php:59-64
- [ ] AUTH-034 — Aceite marca o convite com `accepted_at = agora` e `accepted_user_id` = novo usuário. Usuário, papel, vínculo e convite são gravados numa única transação. — fonte: app/Http/Controllers/Auth/InvitationController.php:47, 66-71
- [ ] AUTH-035 — Depois do aceite: login automático, regeneração da sessão, contexto de tenant do novo usuário e redirecionamento agência → `/painel`, cliente → `/portal`. — fonte: app/Http/Controllers/Auth/InvitationController.php:74-78
- [ ] AUTH-036 — Aceite não grava `email_verified_at` nem `last_login_at`; `locale` fica no padrão da coluna (`pt_BR`). — fonte: app/Http/Controllers/Auth/InvitationController.php:48-55; database/migrations/0001_01_01_000000_create_users_table.php:17, 24-25
- [ ] AUTH-037 — Cancelar convite grava `revoked_at = agora`; o link passa a responder 404. — fonte: app/Livewire/Settings/AgencySettings.php:192-202
- [ ] AUTH-038 — Papéis convidáveis pela tela de Configurações: só papéis de agência (owner, admin, gestor, criador), na ordem do enum; `owner` só aparece para quem tem papel owner. Convites feitos nessa tela nunca têm cliente. — fonte: app/Livewire/Settings/AgencySettings.php:130-144, 174-179; app/Support/Enums/RoleName.php:47-50
- [ ] AUTH-039 — Papel pré-selecionado no formulário de convite: `gestor`. — fonte: app/Livewire/Settings/AgencySettings.php:51
- [ ] AUTH-040 — Depois de enviar, os campos nome e e-mail do formulário são limpos (o papel permanece). — fonte: app/Livewire/Settings/AgencySettings.php:186

### Usuários, tipos e ativação

- [ ] AUTH-041 — Tipos de usuário em `users.type` (string, padrão `agency`): `agency` = "Equipe da agência", `client` = "Cliente". — fonte: app/Support/Enums/UserType.php:9-18; database/migrations/0001_01_01_000000_create_users_table.php:22
- [ ] AUTH-042 — Colunas de `users`: `ulid` (único), `name`, `email` (único), `email_verified_at`, `password`, `phone`, `avatar_path`, `type`, `timezone` (padrão `America/Sao_Paulo`), `locale` (padrão `pt_BR`), `last_login_at`, `two_factor_secret`, `two_factor_recovery_codes`, `two_factor_confirmed_at`, `is_active` (padrão true, indexado), `notification_preferences` (json), `remember_token`, timestamps, `deleted_at`. — fonte: database/migrations/0001_01_01_000000_create_users_table.php:11-34
- [ ] AUTH-043 — Vínculo usuário↔cliente em `client_user` (`client_id`, `user_id`, `role` string 32, `is_primary_contact` padrão false, timestamps), único por (`client_id`, `user_id`), apagado em cascata com cliente ou usuário. — fonte: database/migrations/2026_09_14_190000_create_clients_table.php:30-40
- [ ] AUTH-044 — Desativar/reativar só alterna `is_active`; nada é apagado. — fonte: app/Actions/Users/ToggleUserActive.php:11-16, 42
- [ ] AUTH-045 — Ninguém altera o próprio estado de ativação (desativar a si mesmo é recusado). — fonte: app/Actions/Users/ToggleUserActive.php:22-24
- [ ] AUTH-046 — Desativar um owner **ativo** exige que quem age seja owner. — fonte: app/Actions/Users/ToggleUserActive.php:26-29
- [ ] AUTH-047 — O último owner ativo nunca é desativado: é preciso existir outro usuário owner ativo além do alvo. — fonte: app/Actions/Users/ToggleUserActive.php:31-39
- [ ] AUTH-048 — Reativar um owner inativo não tem restrição de papel (as regras de owner só valem quando o alvo está ativo). — fonte: app/Actions/Users/ToggleUserActive.php:26
- [ ] AUTH-049 — Usuário inativo não entra (login recusado) e é derrubado da sessão aberta. — fonte: app/Http/Requests/Auth/LoginRequest.php:53-59; app/Http/Middleware/EnsureUserIsActive.php:18-26
- [ ] AUTH-050 — Usuário inativo some das listas de destinatários (filtro `users.is_active = true`): aprovadores do pedido de aprovação, gestores/autor nas notificações de publicação, destinatários do relatório mensal, owners nos alertas de sistema, avisos de token. — fonte: app/Actions/Approvals/SendApprovalRequest.php:56-63; app/Services/Publishing/PublishingRecipients.php:42-66; app/Services/Reports/ReportRecipients.php:21-29; app/Console/Commands/SystemHealthcheck.php:152-158; app/Actions/Integrations/RefreshSocialAccountToken.php:100-107
- [ ] AUTH-051 — Usuário inativo é negado por toda policy baseada em `TenantAware` (`reachesClient` e `allowsGlobally` exigem `is_active`). — fonte: app/Policies/Concerns/TenantAware.php:21, 37
- [ ] AUTH-052 — Usuário usa soft delete (`deleted_at`): some das consultas e do login, e o e-mail continua bloqueado para novo convite. — fonte: app/Models/User.php:32; app/Actions/Users/InviteUser.php:26
- [ ] AUTH-053 — Lista de usuários em Configurações: só `type = agency`, ordenada por nome, inclui inativos. — fonte: app/Livewire/Settings/AgencySettings.php:97-105
- [ ] AUTH-054 — A ação de ativar/desativar da tela só alcança usuários de agência (busca com `type = agency`; id de usuário de cliente → não encontrado). — fonte: app/Livewire/Settings/AgencySettings.php:109
- [ ] AUTH-055 — Auditoria do usuário registra apenas mudanças em `name`, `email`, `type`, `is_active`, `timezone`, `locale` (só campos alterados; log vazio não é gravado; senha e tokens nunca). — fonte: app/Models/User.php:35-42; app/Models/Concerns/Auditable.php:21-28
- [ ] AUTH-056 — Fuso de exibição do usuário: `users.timezone` ou, vazio, `AGENCY_DEFAULT_TIMEZONE`. — fonte: app/Models/User.php:173-176
- [ ] AUTH-057 — "Papel principal" exibido = primeiro papel do usuário; sem papel → "Sem papel" na lista de Configurações e "Equipe" no menu lateral. — fonte: app/Models/User.php:159-171; resources/views/livewire/settings/agency-settings.blade.php:150; resources/views/layouts/app.blade.php:51

### Papéis e matriz de permissões

- [ ] AUTH-058 — Papéis e rótulos: `owner` "Proprietário", `admin` "Administrador", `gestor` "Gestor de contas", `criador` "Criador de conteúdo", `client_admin` "Aprovador do cliente", `client_viewer` "Visualizador do cliente". Papéis de agência: owner, admin, gestor, criador; de cliente: client_admin, client_viewer. — fonte: app/Support/Enums/RoleName.php:13-56
- [ ] AUTH-059 — Catálogo de **32** permissões: `clients.view`, `clients.create`, `clients.update`, `clients.delete`, `clients.manage_team`, `posts.view`, `posts.create`, `posts.update`, `posts.delete`, `posts.schedule`, `posts.publish`, `posts.review_internal`, `approvals.decide`, `approvals.request`, `media.view`, `media.upload`, `media.delete`, `campaigns.manage`, `tasks.view`, `tasks.manage`, `calendar.manage`, `briefs.view`, `briefs.create`, `briefs.manage`, `comments.create`, `comments.internal`, `reports.view`, `integrations.manage`, `settings.manage`, `billing.manage`, `users.invite`, `users.manage`. — fonte: app/Support/Enums/Permission.php:13-55
- [ ] AUTH-060 — `owner`: todas as 32 permissões. — fonte: app/Support/Enums/Permission.php:71
- [ ] AUTH-061 — `admin`: todas menos `clients.delete` e `billing.manage` (30), inclusive `approvals.decide`, `settings.manage` e `users.manage`. — fonte: app/Support/Enums/Permission.php:73-76
- [ ] AUTH-062 — `gestor` (26): `clients.view`, `clients.update`, `clients.manage_team`, `posts.view`, `posts.create`, `posts.update`, `posts.delete`, `posts.schedule`, `posts.publish`, `posts.review_internal`, `approvals.request`, `media.view`, `media.upload`, `media.delete`, `campaigns.manage`, `tasks.view`, `tasks.manage`, `calendar.manage`, `briefs.view`, `briefs.create`, `briefs.manage`, `comments.create`, `comments.internal`, `reports.view`, `integrations.manage`, `users.invite`. — fonte: app/Support/Enums/Permission.php:78-92
- [ ] AUTH-063 — `criador` (12): `clients.view`, `posts.view`, `posts.create`, `posts.update`, `media.view`, `media.upload`, `tasks.view`, `tasks.manage`, `briefs.view`, `comments.create`, `comments.internal`, `reports.view` (produz rascunho; não publica, não agenda, não aprova). — fonte: app/Support/Enums/Permission.php:94-103
- [ ] AUTH-064 — `client_admin` (11): `clients.view`, `posts.view`, `approvals.decide`, `media.view`, `media.upload`, `briefs.view`, `briefs.create`, `comments.create`, `reports.view`, `users.invite`, `users.manage`. — fonte: app/Support/Enums/Permission.php:105-114
- [ ] AUTH-065 — `client_viewer` (6): `clients.view`, `posts.view`, `media.view`, `briefs.view`, `comments.create`, `reports.view`. — fonte: app/Support/Enums/Permission.php:116-123
- [ ] AUTH-066 — A autorização usa o **papel global** do usuário (permissões do papel), não `client_user.role`; não existe atalho "owner pode tudo" fora das policies (`Gate::before` inexistente). — fonte: app/Policies/Concerns/TenantAware.php:28-38; app/Providers/AppServiceProvider.php:87-120
- [ ] AUTH-067 — `client_user.role` serve para escolher destinatários: `client_admin` vinculado = aprovador; `gestor` vinculado = gestor do cliente (sem nenhum, cai em owners/admins ativos); relatório vai a client_admin + gestor vinculados; decisão avisa gestor + criador vinculados. — fonte: app/Actions/Approvals/SendApprovalRequest.php:58-62; app/Services/Publishing/PublishingRecipients.php:42-55; app/Services/Reports/ReportRecipients.php:21-29; app/Actions/Approvals/DecideApproval.php:119-120
- [ ] AUTH-068 — `seesEveryClient`: usuário `type = agency` **e** com papel owner ou admin enxerga todos os clientes sem vínculo explícito. — fonte: app/Models/User.php:101-106; app/Support/Enums/RoleName.php:40-44
- [ ] AUTH-069 — Gestor, criador, client_admin e client_viewer só alcançam os clientes vinculados em `client_user` (`canAccessClient`). — fonte: app/Models/User.php:118-144

### Multi-tenancy

- [ ] AUTH-070 — Um contexto de tenant por requisição (singleton com escopo de requisição), resolvido preguiçosamente a partir do usuário autenticado na primeira consulta. — fonte: app/Providers/AppServiceProvider.php:41; app/Support/Tenancy/TenantContext.php:148-155
- [ ] AUTH-071 — Contexto sem usuário (console, fila, link mágico, visitante) é **irrestrito**; quem precisa restringir chama `restrictToClient`. — fonte: app/Support/Tenancy/TenantContext.php:40-46
- [ ] AUTH-072 — Usuário com `seesEveryClient` → irrestrito; demais → lista dos `client_id` vinculados. — fonte: app/Support/Tenancy/TenantContext.php:48-56
- [ ] AUTH-073 — `restrictToClient` trava o contexto num único cliente e zera o cliente ativo; o link mágico de aprovação usa isso depois de resolver o token. — fonte: app/Support/Tenancy/TenantContext.php:60-70; app/Support/Approvals/MagicLinkResolver.php:31
- [ ] AUTH-074 — `withoutRestriction(callback)` suspende o escopo só durante o callback e restaura o estado anterior mesmo se houver exceção (aninhável); usado por jobs e comandos de console. — fonte: app/Support/Tenancy/TenantContext.php:124-134; app/Console/Commands/DispatchDuePosts.php:34
- [ ] AUTH-075 — `reset()` descarta resolução, lista, cliente ativo e supressão; é chamado no login, no logout e no aceite de convite. — fonte: app/Support/Tenancy/TenantContext.php:137-146; app/Http/Controllers/Auth/LoginController.php:31, 45; app/Http/Controllers/Auth/InvitationController.php:76
- [ ] AUTH-076 — `ClientScope`: suspenso → sem filtro; irrestrito → só o filtro de cliente ativo (se houver); restrito → `client_id IN (permitidos)` mais o filtro de cliente ativo; lista vazia → nenhuma linha (`1 = 0`). — fonte: app/Models/Scopes/ClientScope.php:18-56
- [ ] AUTH-077 — Para o model `Client` a coluna filtrada pelo escopo é `clients.id`. — fonte: app/Models/Client.php:65-68
- [ ] AUTH-078 — Models sob o escopo de tenant: Approval, ApprovalLink, Brief, CalendarEvent, Campaign, Client, ClientSetting, CloudConnection, Comment, HashtagSet, MediaAsset, MediaFolder, Post, Report, SocialAccount, Task. `Invitation` e `Setting` têm `client_id` anulável e **não** usam o escopo. — fonte: app/Models/Concerns/BelongsToClient.php:19-21; app/Models/Invitation.php:16-21
- [ ] AUTH-079 — Na criação de model com escopo, `client_id` vazio é preenchido com o cliente ativo do contexto (se houver). — fonte: app/Models/Concerns/BelongsToClient.php:23-35
- [ ] AUTH-080 — Usuário de cliente com exatamente **1** cliente vinculado fica travado nele como cliente ativo, sem seletor. — fonte: app/Http/Middleware/SetTenantContext.php:24-31
- [ ] AUTH-081 — Bindings de rota `client`, `post`, `asset`, `connection`, `report` buscam por `ulid` **sem** escopo: ULID inexistente → 404; registro de outro cliente → 403 pela policy, chamada na primeira linha do controller. — fonte: app/Providers/AppServiceProvider.php:122-145
- [ ] AUTH-082 — `accessibleClientIds()` é memoizado por instância e consultado sem o escopo (é ele que alimenta o escopo). — fonte: app/Models/User.php:108-133
- [ ] AUTH-083 — Chave pública em URL é `ulid` (gerado na criação se vazio). Models com ULID: ApprovalLink, Brief, CalendarEvent, Campaign, Client, CloudConnection, HashtagSet, Invitation, MediaAsset, MediaFolder, Post, Report, SocialAccount, Task, User. — fonte: app/Models/Concerns/HasUlidKey.php:14-26

### Separação painel × portal

- [ ] AUTH-084 — `/painel/*` (exceto integrações, configurações e backups) exige `auth` + `agency`: usuário de cliente é redirecionado (302) para `/portal`. — fonte: routes/web.php:141; app/Http/Middleware/EnsureAgencyUser.php:14-21
- [ ] AUTH-085 — `/portal/*` exige `auth` + `client`: usuário de agência é redirecionado (302) para `/painel`. — fonte: routes/web.php:234; app/Http/Middleware/EnsureClientUser.php:13-20
- [ ] AUTH-086 — `/painel/integracoes`, `/painel/configuracoes` e `/painel/configuracoes/backups/{arquivo}` exigem só `auth`: a policy responde antes do middleware de agência e usuário do portal recebe **403** (não redirecionamento). — fonte: routes/web.php:180-199
- [ ] AUTH-087 — Callbacks OAuth (`/oauth/instagram/callback`, `/oauth/{google|microsoft}/callback`) exigem `auth` + `agency`. — fonte: routes/web.php:206-212
- [ ] AUTH-088 — `/midia/{asset}/{miniatura|preview|original}`, `/midia/logo/{client}` e `/relatorios/{report}/baixar` exigem só `auth`; painel e portal usam a mesma rota e a policy decide. — fonte: routes/web.php:219-227
- [ ] AUTH-089 — O portal não tem rota de configurações nem de integrações. — fonte: routes/web.php:234-240

### Primeiro proprietário (regra do instalador)

- [ ] AUTH-090 — O primeiro proprietário só pode ser criado enquanto a tabela `users` está vazia (no Laravel, também sem o arquivo de lock; ver Adaptações). — fonte: app/Support/Installation.php:36-54; app/Http/Middleware/EnsureInstallerIsAvailable.php:18-23
- [ ] AUTH-091 — Campos do proprietário: `name` obrigatório (máx. 255), `email` obrigatório, e-mail válido, máx. 255, único em `users`; `password` obrigatório, confirmado, mínimo **10**. — fonte: app/Http/Controllers/Install/InstallController.php:194-200
- [ ] AUTH-092 — Usuário criado: `type = agency`, `timezone = AGENCY_DEFAULT_TIMEZONE`, `locale = pt_BR`, `is_active = true`, `email_verified_at = agora`, papel `owner`; tudo numa transação. — fonte: app/Http/Controllers/Install/InstallController.php:202-217
- [ ] AUTH-093 — Criado o proprietário, não há login automático: redireciona para `/entrar` com mensagem de status. — fonte: app/Http/Controllers/Install/InstallController.php:226-237
- [ ] AUTH-094 — Existindo qualquer usuário, todas as rotas do fluxo de criação do proprietário respondem 404 (não há caminho paralelo para criar administrador). — fonte: app/Http/Middleware/EnsureInstallerIsAvailable.php:12-23; routes/web.php:56-74
- [ ] AUTH-095 — Falha fechada: se o banco está configurado mas inacessível, o fluxo de criação do proprietário fica trancado (não abre durante queda do banco). — fonte: app/Support/Installation.php:42-53

## Validações e mensagens

### Login

- [ ] AUTH-096 — Regras: `email` obrigatório, texto, e-mail válido, máx. 255; `password` obrigatório, texto. Mensagens: "Informe seu e-mail." (email.required), "Informe um e-mail válido." (email.email), "Informe sua senha." (password.required). — fonte: app/Http/Requests/Auth/LoginRequest.php:22-38
- [ ] AUTH-097 — Credenciais erradas (ou usuário inexistente/excluído): "E-mail ou senha incorretos." no campo `email`. — fonte: app/Http/Requests/Auth/LoginRequest.php:48-50
- [ ] AUTH-098 — Conta inativa no login: "Sua conta está desativada. Fale com a agência para reativá-la." no campo `email`. — fonte: app/Http/Requests/Auth/LoginRequest.php:56-58
- [ ] AUTH-099 — Bloqueio por tentativas: "Muitas tentativas. Tente novamente em N segundos." — com N = segundos restantes e singular "segundo" quando N = 1 — no campo `email`. — fonte: app/Http/Requests/Auth/LoginRequest.php:75-81
- [ ] AUTH-100 — Sessão derrubada por desativação: "Sua conta foi desativada. Fale com a agência para reativá-la." no campo `email` da tela de login (note "foi", diferente do texto do login). — fonte: app/Http/Middleware/EnsureUserIsActive.php:23-25

### Esqueci a senha e redefinição

- [ ] AUTH-101 — `POST /esqueci-a-senha`: `email` obrigatório e válido; mensagens "Informe seu e-mail." e "Informe um e-mail válido.". — fonte: app/Http/Controllers/Auth/PasswordResetController.php:24-27
- [ ] AUTH-102 — Status após o pedido (sempre): "Se este e-mail estiver cadastrado, enviamos um link para redefinir a senha." — fonte: app/Http/Controllers/Auth/PasswordResetController.php:32
- [ ] AUTH-103 — `POST /redefinir-senha`: `token` obrigatório; `email` obrigatório e válido; `password` obrigatório, confirmado e conforme `Password::defaults()` (sem mensagens customizadas no código). — fonte: app/Http/Controllers/Auth/PasswordResetController.php:45-49
- [ ] AUTH-104 — Falha da redefinição: "Não foi possível redefinir a senha. O link pode ter expirado — peça um novo." no campo `email`. — fonte: app/Http/Controllers/Auth/PasswordResetController.php:62-64
- [ ] AUTH-105 — Sucesso da redefinição (status na tela de login): "Senha redefinida. Faça login com a nova senha." — fonte: app/Http/Controllers/Auth/PasswordResetController.php:67

### Aceite de convite

- [ ] AUTH-106 — Regras: `name` obrigatório, texto, máx. 255; `password` obrigatório, confirmado, `Password::defaults()`. Mensagens: "Informe seu nome." (name.required), "Escolha uma senha." (password.required), "A confirmação da senha não confere." (password.confirmed). — fonte: app/Http/Controllers/Auth/InvitationController.php:38-45

### Convite e usuários em Configurações

- [ ] AUTH-107 — Formulário de convite: `inviteName` opcional, texto, máx. 255; `inviteEmail` obrigatório, e-mail válido, máx. 255; `inviteRole` obrigatório e dentro dos papéis convidáveis. Mensagens: "Informe o e-mail de quem vai receber o convite.", "O e-mail do convite não parece válido.", "Escolha um papel válido.". — fonte: app/Livewire/Settings/AgencySettings.php:163-171
- [ ] AUTH-108 — Erros de regra do convite aparecem no campo de e-mail: "Já existe um usuário com este e-mail. Se ele foi desativado, reative-o na lista de usuários." e "Convite para papel de cliente precisa indicar o cliente."; nada é gravado nem enviado. — fonte: app/Actions/Users/InviteUser.php:27, 31; app/Livewire/Settings/AgencySettings.php:180-184
- [ ] AUTH-109 — Sucesso do convite: "Convite enviado para {e-mail normalizado}. O link vale por 7 dias." — fonte: app/Livewire/Settings/AgencySettings.php:187
- [ ] AUTH-110 — Cancelamento: confirmação "Cancelar o convite de {e-mail}?" e retorno "Convite de {e-mail} cancelado. O link deixou de funcionar." — fonte: resources/views/livewire/settings/agency-settings.blade.php:217-219; app/Livewire/Settings/AgencySettings.php:199
- [ ] AUTH-111 — Erros de ativação: "Você não pode desativar a própria conta. Peça a outro administrador.", "Só o proprietário da agência pode desativar outro proprietário.", "Este é o único proprietário ativo. Promova outro usuário a proprietário antes de desativá-lo." — exibidos como alerta de erro no topo da página (chave `users`). — fonte: app/Actions/Users/ToggleUserActive.php:23, 28, 38; app/Livewire/Settings/AgencySettings.php:112-118; resources/views/livewire/settings/agency-settings.blade.php:5-7
- [ ] AUTH-112 — Retorno da ativação: "{nome} reativado(a)." ao reativar; "{nome} desativado(a). Ele(a) não consegue mais entrar; nada foi apagado." ao desativar. — fonte: app/Livewire/Settings/AgencySettings.php:120-122
- [ ] AUTH-113 — Confirmação antes de desativar (só ao desativar; reativar não pede): "Desativar {nome}? A pessoa perde o acesso imediatamente." — fonte: resources/views/livewire/settings/agency-settings.blade.php:160-161

### Primeiro proprietário

- [ ] AUTH-114 — Senha curta: "A senha do proprietário precisa de pelo menos 10 caracteres." (demais regras sem mensagem customizada). — fonte: app/Http/Controllers/Install/InstallController.php:198-200
- [ ] AUTH-115 — Sucesso (status no login): "Instalação concluída. Entre com o e-mail e a senha que você acabou de criar — e cadastre o cron em seguida, porque sem ele nada é publicado." (no webapp, sem a menção ao cron; ver Adaptações). — fonte: app/Http/Controllers/Install/InstallController.php:233-237

### Páginas de erro (pt-BR)

- [ ] AUTH-116 — 403: título "Você não tem acesso a isto"; o que aconteceu "A sua conta não tem permissão para esta página ou este registro pertence a outro cliente."; o que fazer "Se acha que deveria ter acesso, peça a um gestor da agência para revisar o seu papel. Nada foi alterado."; botão "Voltar ao início" → `/`. — fonte: resources/views/errors/403.blade.php:1-9
- [ ] AUTH-117 — A página 403 mostra "Detalhe: {mensagem}" só quando a exceção traz mensagem própria; nunca mostra as mensagens genéricas "This action is unauthorized.", "Forbidden", "Not Found". — fonte: resources/views/errors/layout.blade.php:48-50
- [ ] AUTH-118 — 404: "Página não encontrada"; "O endereço não existe ou o registro foi removido."; "Confira o link que você recebeu. Se veio de um e-mail antigo, o post ou o convite pode ter sido substituído por uma versão nova."; botão "Voltar ao início". — fonte: resources/views/errors/404.blade.php:1-9
- [ ] AUTH-119 — 429: "Muitas tentativas em pouco tempo"; "O sistema limita a quantidade de tentativas seguidas para proteger a sua conta."; "Aguarde um minuto e tente novamente. Se foi um link de aprovação, abra-o direto do e-mail em vez de recarregar várias vezes."; botão "Voltar ao início". — fonte: resources/views/errors/429.blade.php:1-9
- [ ] AUTH-120 — Estrutura comum das páginas de erro: "Erro {código}", título, o que aconteceu, seção "O que fazer", botão de ação. — fonte: resources/views/errors/layout.blade.php:40-51

## Permissões e isolamento entre clientes

### Base das policies

- [ ] AUTH-121 — `reachesClient(user, client)`: falso se o usuário está inativo ou se o cliente é nulo; senão `canAccessClient` (owner/admin de agência sempre; demais só vinculados). — fonte: app/Policies/Concerns/TenantAware.php:19-26
- [ ] AUTH-122 — `allows(user, permissão, client)` = `reachesClient` **e** o papel tem a permissão — sempre nesta ordem. — fonte: app/Policies/Concerns/TenantAware.php:11-32
- [ ] AUTH-123 — `allowsGlobally(user, permissão)` (index e create) = usuário ativo **e** papel com a permissão, sem olhar cliente. — fonte: app/Policies/Concerns/TenantAware.php:34-38
- [ ] AUTH-124 — Todo model de `app/Models` (26) tem policy com `viewAny`, `view`, `create`, `update`, `delete`: Approval, ApprovalLink, Brief, CalendarEvent, Campaign, Client, ClientSetting, CloudConnection, Comment, HashtagSet, Invitation, MediaAsset, MediaFolder, MetricAccountDaily, MetricPost, Post, PostMedia, PostVersion, PublishLog, PublishingQuota, Report, Setting, SocialAccount, SystemHeartbeat, Task, User. — fonte: app/Policies/*.php; tests/Feature/PolicyCoverageTest.php:21-45

### Policy por recurso

- [ ] AUTH-125 — ApprovalLinkPolicy: `viewAny`/`create` = global `approvals.request`; `view`/`update`/`delete`/`revoke` = `allows(approvals.request, link.client_id)`. — fonte: app/Policies/ApprovalLinkPolicy.php:16-44
- [ ] AUTH-126 — ApprovalPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `approvals.request`; `update`/`decide` = `allows(approvals.decide)`; `delete` = `allows(approvals.request)`. — fonte: app/Policies/ApprovalPolicy.php:16-44
- [ ] AUTH-127 — BriefPolicy: `viewAny` = global `briefs.view`; `view` = `allows(briefs.view)`; `create` = global `briefs.create`; `update`/`delete`/`restore`/`forceDelete` = `allows(briefs.manage)`. — fonte: app/Policies/BriefPolicy.php:16-49
- [ ] AUTH-128 — CalendarEventPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `calendar.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(calendar.manage)`. — fonte: app/Policies/CalendarEventPolicy.php:16-49
- [ ] AUTH-129 — CampaignPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `campaigns.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(campaigns.manage)`. — fonte: app/Policies/CampaignPolicy.php:16-49
- [ ] AUTH-130 — ClientPolicy: `viewAny` = global `clients.view`; `view` = `allows(clients.view, cliente)`; `create` = global `clients.create`; `update` = `allows(clients.update)`; `delete`/`restore`/`forceDelete` = `allows(clients.delete)` (só owner); `manageTeam` = `allows(clients.manage_team)` **ou** `allows(users.manage)`. — fonte: app/Policies/ClientPolicy.php:16-56
- [ ] AUTH-131 — ClientSettingPolicy: `viewAny` = global `clients.view`; `view` = `allows(clients.view)`; `create` = global `clients.update`; `update`/`delete`/`restore`/`forceDelete` = `allows(clients.update)`. — fonte: app/Policies/ClientSettingPolicy.php:16-49
- [ ] AUTH-132 — CloudConnectionPolicy: `viewAny` = global `media.view`; `view` = `allows(media.view)` (criador pode usar o seletor); `create` = global `integrations.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(integrations.manage)`. — fonte: app/Policies/CloudConnectionPolicy.php:16-49
- [ ] AUTH-133 — CommentPolicy (leitura): `viewAny` = global `posts.view`; `view` = **falso** se o comentário é interno e o usuário é `type = client`; senão `allows(posts.view)`. — fonte: app/Policies/CommentPolicy.php:16-29
- [ ] AUTH-134 — CommentPolicy (escrita): `create` = global `comments.create`; `createInternal` = global `comments.internal`; `update` = `view` **e** autor (`user_id`) é o próprio usuário; `delete`/`restore`/`forceDelete` = `update` **ou** `allows(posts.delete)`; `resolve` = `view` **e** usuário de agência. — fonte: app/Policies/CommentPolicy.php:31-69
- [ ] AUTH-135 — HashtagSetPolicy: `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update`/`delete` = `allows(posts.update)`. — fonte: app/Policies/HashtagSetPolicy.php:16-39
- [ ] AUTH-136 — InvitationPolicy: `viewAny`/`create` = global `users.invite` (owner, admin, gestor, client_admin); `view`/`update`/`delete`/`revoke` = `users.invite` e, para convite sem cliente (da agência), só quem `seesEveryClient`; para convite com cliente, `reachesClient`. — fonte: app/Policies/InvitationPolicy.php:16-53
- [ ] AUTH-137 — MediaAssetPolicy: `viewAny` = global `media.view`; `view` = `allows(media.view)`; `create` = global `media.upload`; `update` = `allows(media.upload)`; `delete`/`restore`/`forceDelete` = `allows(media.delete)`. — fonte: app/Policies/MediaAssetPolicy.php:16-49
- [ ] AUTH-138 — MediaFolderPolicy: `viewAny` = global `media.view`; `view` = `allows(media.view)`; `create` = global `media.upload`; `update`/`delete`/`restore`/`forceDelete` = `allows(media.upload)`. — fonte: app/Policies/MediaFolderPolicy.php:16-49
- [ ] AUTH-139 — MetricAccountDailyPolicy: `viewAny` = global `reports.view`; `view` = conta social existe **e** `allows(reports.view, conta.client_id)`; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/MetricAccountDailyPolicy.php:16-42
- [ ] AUTH-140 — MetricPostPolicy: `viewAny` = global `reports.view`; `view` = post existe **e** `allows(reports.view, post.client_id)`; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/MetricPostPolicy.php:16-42
- [ ] AUTH-141 — PostMediaPolicy (segue o post pai): `viewAny` = global `posts.view`; `view` = post existe e pode `view` o post; `create` = global `posts.update`; `update`/`delete` = post existe e pode `update` o post. — fonte: app/Policies/PostMediaPolicy.php:12-40
- [ ] AUTH-142 — PostPolicy (CRUD): `viewAny` = global `posts.view`; `view` = `allows(posts.view)`; `create` = global `posts.create`; `update` = `allows(posts.update)` **e** status editável (draft, in_review, awaiting_client, changes_requested, rejected, approved, scheduled, failed — nunca publishing, published, canceled); `delete`/`restore`/`forceDelete` = `allows(posts.delete)` **e** status ≠ published. — fonte: app/Policies/PostPolicy.php:17-52; app/Support/Enums/PostStatus.php:96-108
- [ ] AUTH-143 — PostPolicy (fluxo): `schedule` e `reschedule` = `allows(posts.schedule)`; `publish` = `allows(posts.publish)`; `reviewInternally` = `allows(posts.review_internal)`; `requestApproval` = `allows(approvals.request)`; `decide` = `allows(approvals.decide)`. Negar por permissão é 403; negar por estado (ex.: reagendar publicado) é frase da Action. — fonte: app/Policies/PostPolicy.php:54-92
- [ ] AUTH-144 — PostVersionPolicy (histórico imutável): `viewAny` = global `posts.view`; `view` = post existe e pode `view` o post; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/PostVersionPolicy.php:12-40
- [ ] AUTH-145 — PublishLogPolicy: `viewAny` = usuário de agência **e** global `integrations.manage`; `view` = agência **e** `allows(integrations.manage, log.post.client_id)` (post nulo → nega); `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/PublishLogPolicy.php:12-41
- [ ] AUTH-146 — PublishingQuotaPolicy: `viewAny` = agência **e** global `integrations.manage`; `view` = cota tem conta social **e** pode `view` a conta; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/PublishingQuotaPolicy.php:12-40
- [ ] AUTH-147 — ReportPolicy: `viewAny` = global `reports.view`; `view` = `allows(reports.view)`; `create` = agência **e** global `reports.view`; `update`/`delete`/`restore`/`forceDelete` = agência **e** `view` (cliente baixa, só agência gera/apaga). — fonte: app/Policies/ReportPolicy.php:12-53
- [ ] AUTH-148 — SettingPolicy: `viewAny`/`create` = agência **e** global `settings.manage` (na prática owner/admin); `view`/`update`/`delete` = isso **e**, para configuração sem cliente, `seesEveryClient`; com cliente, `reachesClient`. — fonte: app/Policies/SettingPolicy.php:16-45
- [ ] AUTH-149 — SocialAccountPolicy (objeto técnico): `viewAny`/`create` = agência **e** global `integrations.manage`; `view`/`update`/`delete`/`restore`/`forceDelete`/`reconnect` = agência **e** `allows(integrations.manage, conta.client_id)`. — fonte: app/Policies/SocialAccountPolicy.php:12-59
- [ ] AUTH-150 — SystemHeartbeatPolicy: `viewAny`/`view` = agência **e** global `settings.manage`; `create`/`update`/`delete` = sempre falso. — fonte: app/Policies/SystemHeartbeatPolicy.php:12-40
- [ ] AUTH-151 — TaskPolicy: `viewAny` = global `tasks.view`; `view` = `allows(tasks.view)`; `create` = global `tasks.manage`; `update`/`delete`/`restore`/`forceDelete` = `allows(tasks.manage)`. — fonte: app/Policies/TaskPolicy.php:16-49
- [ ] AUTH-152 — UserPolicy (leitura): `viewAny` = global `users.manage` **ou** `users.invite`; `view` = sempre verdadeiro para si mesmo (mesmo inativo); senão falso se inativo; verdadeiro se `seesEveryClient`; falso se quem vê é cliente e o alvo é agência; senão verdadeiro só se compartilham ao menos um cliente. — fonte: app/Policies/UserPolicy.php:15-44
- [ ] AUTH-153 — UserPolicy (escrita): `create` = global `users.invite`; `update` = si mesmo **ou** (`users.manage` **e** `view`); `delete`/`restore`/`forceDelete` = não é si mesmo **e** `users.manage` **e** `view`. — fonte: app/Policies/UserPolicy.php:46-76

### Consequências verificáveis da matriz

- [ ] AUTH-154 — Só o owner exclui cliente: admin e gestor recebem 403 em `DELETE /painel/clientes/{client}`. — fonte: app/Support/Enums/Permission.php:73-76; app/Http/Controllers/Agency/ClientDataController.php:33
- [ ] AUTH-155 — Configurações (`/painel/configuracoes`) só para owner e admin: gestor, criador e client_admin recebem 403 (rota com `can:viewAny,Setting`, controller e componente autorizam de novo). — fonte: routes/web.php:192-194; app/Http/Controllers/Agency/SettingsController.php:16; app/Livewire/Settings/AgencySettings.php:59
- [ ] AUTH-156 — Salvar branding, reenfileirar job e convidar exigem, respectivamente, `create` em Setting, `create` em Setting e `create` em Invitation; ativar/desativar exige `update` no usuário alvo; cancelar convite exige `revoke` no convite. — fonte: app/Livewire/Settings/AgencySettings.php:70, 110, 161, 195, 260
- [ ] AUTH-157 — Gestor tem `users.invite` mas não `settings.manage`: na interface do Laravel só owner/admin convidam (o formulário vive em Configurações). — fonte: app/Support/Enums/Permission.php:78-92; app/Livewire/Settings/AgencySettings.php:59
- [ ] AUTH-158 — Integrações (`/painel/integracoes`): exige `integrations.manage` de agência (owner, admin, gestor); criador e usuário do portal recebem 403; gestor só vê contas dos próprios clientes. — fonte: routes/web.php:188-190; app/Policies/SocialAccountPolicy.php:21-29
- [ ] AUTH-159 — Cliente nunca vê comentário interno (nem na tela do post, nem na fila de aprovação) e nunca cria comentário interno (papéis de cliente não têm `comments.internal`). — fonte: app/Policies/CommentPolicy.php:21-39; app/Livewire/Approvals/ApprovalQueue.php:196
- [ ] AUTH-160 — client_viewer não decide aprovação (sem `approvals.decide`); client_admin, owner e admin decidem. — fonte: app/Support/Enums/Permission.php:71-76, 105-123; app/Policies/PostPolicy.php:76-79
- [ ] AUTH-161 — Criador edita post do próprio cliente mas não publica nem decide. — fonte: app/Support/Enums/Permission.php:94-103; app/Policies/PostPolicy.php:32-36, 59-62, 76-79
- [ ] AUTH-162 — Rotas de detalhe que autorizam por registro (todas devem dar 403 a quem não alcança o cliente): `painel.clients.show` (view Client), `painel.clients.export` (update Client), `painel.clients.destroy` (delete Client), `painel.posts.show` (view Post), `painel.posts.edit` (update Post), `portal.posts.show` (view Post), `midia.thumb`/`midia.preview`/`midia.original` (view MediaAsset), `midia.logo` (view Client), `reports.download` (view Report). — fonte: app/Http/Controllers/Agency/ClientController.php:29; app/Http/Controllers/Agency/ClientDataController.php:24, 33; app/Http/Controllers/Agency/PostController.php:15; app/Http/Controllers/Agency/PostEditorController.php:39; app/Http/Controllers/Portal/PostController.php:16; app/Http/Controllers/MediaController.php:22-44; app/Http/Controllers/ReportDownloadController.php:16
- [ ] AUTH-163 — Rotas com cliente na URL que autorizam cliente + ação: `painel.reports.export` (view Client + viewAny Report), `painel.reports.generate` (view Client + create Report), `painel.integrations.instagram.connect` (view Client + create SocialAccount ou reconnect na conta), `painel.integrations.cloud.connect` e callback (view Client + create CloudConnection), `painel.integrations.cloud.disconnect` (delete CloudConnection), `painel.integrations.cloud.token` (view CloudConnection). — fonte: app/Http/Controllers/Agency/ReportController.php:49-50, 67-68; app/Http/Controllers/Integrations/InstagramOAuthController.php:40-47, 88-89; app/Http/Controllers/Integrations/CloudOAuthController.php:46-47, 94-95, 131, 144
- [ ] AUTH-164 — Listagens de índice autorizam `viewAny` e mostram só o escopo do contexto: clientes (Client), aprovações/calendário (Post), biblioteca (MediaAsset), tarefas (Task), relatórios (Report), portal de aprovações (Post) e relatórios (Report). — fonte: app/Http/Controllers/Agency/ClientController.php:15; app/Http/Controllers/Agency/ApprovalController.php:17; app/Http/Controllers/Agency/CalendarController.php:17; app/Http/Controllers/Agency/MediaController.php:18; app/Http/Controllers/Agency/TaskController.php:17; app/Http/Controllers/Agency/ReportController.php:28; app/Http/Controllers/Portal/ApprovalController.php:15; app/Http/Controllers/Portal/ReportController.php:16
- [ ] AUTH-165 — Telas e objetos técnicos (contas sociais, log de publicação, cota, saúde, configurações) exigem usuário de agência na própria policy, independentemente da permissão. — fonte: app/Policies/SocialAccountPolicy.php:21-29; app/Policies/PublishLogPolicy.php:17-26; app/Policies/PublishingQuotaPolicy.php:17-20; app/Policies/SystemHeartbeatPolicy.php:17-20; app/Policies/SettingPolicy.php:16-19

## Telas e estados

- [ ] AUTH-166 — Layout das telas públicas: nome da agência (branding salvo em Configurações, senão `.env`) em destaque; subtítulo padrão "Gestão de conteúdo e aprovações"; rodapé "Precisa de ajuda? {e-mail de suporte}" com `mailto:`; título da aba "{título} — {nome da agência}"; largura máxima estreita, centralizado (mobile-first). — fonte: resources/views/layouts/guest.blade.php:7-24; app/Http/Middleware/ApplyAgencySettings.php:23-35
- [ ] AUTH-167 — Tela `/entrar`: título "Entrar"; campos "E-mail" (type email, `autocomplete=username`, foco inicial, mantém o valor digitado após erro) e "Senha" (`autocomplete=current-password`); checkbox "Manter conectado"; link "Esqueci a senha" → `/esqueci-a-senha`; botão "Entrar"; erro de cada campo abaixo dele. — fonte: resources/views/auth/login.blade.php:1-34
- [ ] AUTH-168 — Rodapé da tela de login: "O acesso é somente por convite. Se você é cliente e recebeu um link de aprovação por e-mail, pode aprovar direto por ele, sem senha." — fonte: resources/views/auth/login.blade.php:36-39
- [ ] AUTH-169 — Tela de login mostra alerta de sucesso com a mensagem de status da sessão (após redefinir senha ou criar o proprietário). — fonte: resources/views/auth/login.blade.php:5-7
- [ ] AUTH-170 — Tela `/esqueci-a-senha`: título "Recuperar senha"; subtítulo "Enviaremos um link para você criar uma nova senha"; campo "E-mail"; botões "Enviar link" e "Voltar ao login"; alerta de sucesso com o status. — fonte: resources/views/auth/forgot-password.blade.php:1-23
- [ ] AUTH-171 — Tela `/redefinir-senha/{token}`: título "Nova senha"; campos "E-mail" (pré-preenchido), "Nova senha", "Confirme a nova senha" (`autocomplete=new-password`); botão "Redefinir senha". — fonte: resources/views/auth/reset-password.blade.php:1-29
- [ ] AUTH-172 — Tela `/convite/{token}`: título "Aceitar convite"; subtítulo = nome do cliente do convite ou nome da agência; texto "Você foi convidado como **{rótulo do papel}**. Escolha uma senha para ativar seu acesso."; e-mail exibido desabilitado; "Seu nome" pré-preenchido com o nome do convite; "Senha"; "Confirme a senha"; botão "Ativar meu acesso". — fonte: resources/views/auth/invitation.blade.php:1-38
- [ ] AUTH-173 — Configurações › "Usuários da agência" com a legenda "Desativar bloqueia o acesso sem apagar histórico."; cada linha: nome, "(você)" no próprio usuário, "{e-mail} · {papel}", selo "Ativo" (verde) ou "Desativado" (cinza). — fonte: resources/views/livewire/settings/agency-settings.blade.php:136-157
- [ ] AUTH-174 — Botão "Desativar"/"Ativar" só aparece se o usuário logado pode `update` no alvo e nunca na própria linha. — fonte: resources/views/livewire/settings/agency-settings.blade.php:158-166
- [ ] AUTH-175 — Configurações › "Convites pendentes" com a legenda "Registro público é desabilitado: toda pessoa entra por convite."; formulário (só para quem pode `create` Invitation) com "Nome (opcional)", "E-mail", "Papel" (rótulos dos papéis) e botão "Enviar convite"; erros abaixo dos campos. — fonte: resources/views/livewire/settings/agency-settings.blade.php:173-204
- [ ] AUTH-176 — Lista de convites pendentes: todos os convites não aceitos, não cancelados e não vencidos (agência e clientes), do mais novo para o mais antigo; cada linha: nome (ou e-mail), "{e-mail} · {papel}", " · {cliente}" quando houver, " · expira {dd/mm/aaaa no fuso do usuário logado}"; botão "Cancelar" só com permissão `revoke`. — fonte: app/Livewire/Settings/AgencySettings.php:147-157; resources/views/livewire/settings/agency-settings.blade.php:206-221
- [ ] AUTH-177 — Estado vazio dos convites: título "Nenhum convite pendente" e texto "Preencha o e-mail e o papel acima para convidar alguém da equipe. O link chega por e-mail e vale por 7 dias." — fonte: resources/views/livewire/settings/agency-settings.blade.php:222-225
- [ ] AUTH-178 — Retornos de sucesso (convite, cancelamento, ativação) aparecem como alerta verde no topo da página de Configurações. — fonte: resources/views/livewire/settings/agency-settings.blade.php:2-4
- [ ] AUTH-179 — Menu lateral do painel mostra nome do usuário, rótulo do papel principal (ou "Equipe") e botão "Sair" (POST `/sair`); no celular, ícone "Sair" (`aria-label="Sair"`) no topo. O portal tem o mesmo ícone "Sair". — fonte: resources/views/layouts/app.blade.php:49-60, 76-78; resources/views/layouts/portal.blade.php:44-46
- [ ] AUTH-180 — Portal não mostra nada técnico: menu com no máximo Calendário, Aprovações, Arquivos, Relatórios, Solicitações; nunca "Integrações", "Configurações", "Contas conectadas", "Saúde do sistema", "Clientes". — fonte: resources/views/layouts/portal.blade.php:5-11; tests/Feature/DashboardRenderingTest.php:68-83
- [ ] AUTH-181 — Lista de clientes do painel mostra só os clientes do contexto; sem nenhum, estado vazio "Nenhum cliente atribuído a você". — fonte: app/Http/Controllers/Agency/ClientController.php:13-23; tests/Feature/DashboardRenderingTest.php:46-57
- [ ] AUTH-182 — Tela de criação do proprietário: título "Seu acesso"; texto "Este será o usuário **proprietário**, o único que pode excluir clientes."; campos "Seu nome", "Seu e-mail", "Senha" (dica "No mínimo 10 caracteres."), "Confirme a senha"; botão "Concluir instalação"; mostra o primeiro erro em alerta. — fonte: resources/views/install/administrator.blade.php:4-37

## Jobs, agendamentos e e-mails

- [ ] AUTH-183 — `UserInvited` é enfileirada (não envia na requisição) e usa só o canal e-mail. — fonte: app/Notifications/UserInvited.php:17-30
- [ ] AUTH-184 — E-mail de convite: assunto "Convite para o {agência}"; título "Você foi convidado para o {agência}"; "**{quem convidou}** convidou você" (ou "Você foi convidado" sem convidante) "para entrar como **{papel}**" + " no cliente **{cliente}**" quando houver; botão "Aceitar o convite" → `/convite/{token em claro}`; "O link é pessoal e vale até {dd/mm/aaaa HH:mm}." "Se você não esperava este convite, ignore este e-mail: nada acontece sem o aceite."; assinatura com o nome da agência. — fonte: app/Notifications/UserInvited.php:32-49; resources/views/mail/user-invited.blade.php:1-19
- [ ] AUTH-185 — A validade no e-mail de convite é formatada `d/m/Y H:i` no fuso do cliente do convite ou, sem cliente, no fuso padrão da agência. — fonte: resources/views/mail/user-invited.blade.php:15; app/Support/Display.php:27-35
- [ ] AUTH-186 — E-mail de redefinição de senha: notificação padrão do Laravel (`ResetPassword`), sem template nem texto próprios no projeto, enviada na hora (não enfileirada), com link `/redefinir-senha/{token}?email={e-mail}` válido por 60 min. — fonte: app/Models/User.php:22-32; config/auth.php:95-102; routes/web.php:118
- [ ] AUTH-187 — Não há agendamento neste subsistema: convites vencidos, tokens de redefinição e sessões não são expurgados por tarefa agendada. — fonte: routes/console.php:34-132

## Integrações externas

- [ ] AUTH-188 — O subsistema não chama API própria; a única saída é e-mail por SMTP (`MAIL_*`). — fonte: app/Notifications/UserInvited.php:27-30; .env.example:54-62
- [ ] AUTH-189 — Em produção, a regra `uncompromised()` consulta o Have I Been Pwned (`GET https://api.pwnedpasswords.com/range/{5 primeiros hex do SHA-1}`, cabeçalho `Add-Padding: true`, k-anonimato); qualquer ocorrência reprova a senha; falha de rede é tratada como "não vazada" (comportamento do framework). — fonte: app/Providers/AppServiceProvider.php:108-110

## Rate limits

- [ ] AUTH-190 — `POST /entrar`: teto largo de **20 requisições/minuto por IP** (middleware `throttle:20,1`), além do limite fino de 5 falhas/minuto por e-mail+IP; estourar o teto responde 429 com a página "Muitas tentativas em pouco tempo". — fonte: routes/web.php:108-112
- [ ] AUTH-191 — `POST /esqueci-a-senha`, `POST /redefinir-senha` e `POST /convite/{token}`: **5 requisições/minuto por IP** cada (`throttle:5,1`). As telas `GET` correspondentes não têm limite. — fonte: routes/web.php:114-126
- [ ] AUTH-192 — Link mágico de aprovação (`/aprovar/*`, superfície sem login): **10 requisições/hora por IP** (`throttle:10,60`). — fonte: routes/web.php:95-99

## Cabeçalhos de segurança (middleware)

- [ ] AUTH-193 — Toda resposta web leva `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Permitted-Cross-Domain-Policies: none`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`; em HTTPS, `Strict-Transport-Security: max-age=31536000; includeSubDomains`. — fonte: app/Http/Middleware/SecurityHeaders.php:39-58
- [ ] AUTH-194 — CSP: `default-src 'self'`; `base-uri 'self'`; `object-src 'none'`; `frame-ancestors 'self'`; `img-src 'self' data: blob: https:`; `font-src 'self' data:`; `connect-src` com `https://apis.google.com`, `https://www.googleapis.com`, `https://accounts.google.com`, `https://docs.google.com`; `frame-src` com `https://docs.google.com`, `https://accounts.google.com`, `https://content.googleapis.com`, `https://apis.google.com`; `form-action` com `https://accounts.google.com`, `https://login.microsoftonline.com`, `https://www.instagram.com`, `https://api.instagram.com`; `upgrade-insecure-requests` só em HTTPS; CSP já definida pela resposta não é sobrescrita. — fonte: app/Http/Middleware/SecurityHeaders.php:24-37, 49-51, 60-74

## Casos de borda

- [ ] AUTH-195 — A chave do limite de login usa o e-mail em minúsculas: "Ana@X.com" e "ana@x.com" somam no mesmo contador (por IP). — fonte: app/Http/Requests/Auth/LoginRequest.php:84-87
- [ ] AUTH-196 — Conta inativa com senha correta não consome nem zera o contador de tentativas. — fonte: app/Http/Requests/Auth/LoginRequest.php:45-61
- [ ] AUTH-197 — Usuário excluído (soft delete) que tenta entrar recebe "E-mail ou senha incorretos." (o provedor de usuários ignora excluídos). — fonte: app/Models/User.php:32; app/Http/Requests/Auth/LoginRequest.php:45-50
- [ ] AUTH-198 — Redefinir senha não checa `is_active`: conta desativada consegue trocar a senha, mas o login continua recusado. — fonte: app/Http/Controllers/Auth/PasswordResetController.php:51-59; app/Http/Requests/Auth/LoginRequest.php:53-59
- [ ] AUTH-199 — Redefinir senha troca o `remember_token`, mas não encerra sessões já abertas em outros dispositivos (o código não as apaga). — fonte: app/Http/Controllers/Auth/PasswordResetController.php:53-58
- [ ] AUTH-200 — Desativar um usuário não apaga a sessão dele no banco: o corte acontece na requisição seguinte, pelo middleware. — fonte: app/Actions/Users/ToggleUserActive.php:42; app/Http/Middleware/EnsureUserIsActive.php:18-26
- [ ] AUTH-201 — URL pretendida de outra área (ex.: cliente que tentou abrir `/painel/...`) é seguida no login e o middleware de área redireciona em seguida para `/portal` (ou vice-versa). — fonte: app/Http/Controllers/Auth/LoginController.php:33-35; app/Http/Middleware/EnsureAgencyUser.php:16-18
- [ ] AUTH-202 — Aceite de convite não volta a checar se o e-mail ganhou usuário depois do convite; a unicidade de `users.email` faz a gravação falhar (exceção de banco → página de erro de banco 503 no Laravel). Comportamento derivado do código, sem teste. — fonte: app/Http/Controllers/Auth/InvitationController.php:47-55; database/migrations/0001_01_01_000000_create_users_table.php:16; bootstrap/app.php:64-70
- [ ] AUTH-203 — Excluir o cliente apaga em cascata os convites dele (`client_id` com `cascadeOnDelete`): o link vira 404. `invited_by` e `accepted_user_id` viram nulos se o usuário for apagado. — fonte: database/migrations/2026_09_14_191000_create_invitations_table.php:20-24
- [ ] AUTH-204 — Exclusão LGPD de cliente faz soft delete dos usuários de portal que só pertenciam a ele (desvincula, apaga notificações); o e-mail deles continua bloqueado para convite. — fonte: app/Actions/Clients/DeleteClientData.php:62-74; app/Actions/Users/InviteUser.php:26
- [ ] AUTH-205 — Usuário de cliente sem nenhum cliente vinculado não enxerga nada (escopo `1 = 0`) e o portal cai no nome e na cor da agência. — fonte: app/Models/Scopes/ClientScope.php:35-40; resources/views/layouts/portal.blade.php:3-4
- [ ] AUTH-206 — Usuário de cliente com 2+ clientes não ganha cliente ativo: enxerga a união dos clientes e o branding do portal vem do primeiro vínculo. — fonte: app/Http/Middleware/SetTenantContext.php:25-31; resources/views/layouts/portal.blade.php:3
- [ ] AUTH-207 — Gestor/criador sem vínculo não enxerga nenhum post nem cliente. — fonte: app/Models/Scopes/ClientScope.php:35-40; tests/Feature/Tenancy/TenantIsolationTest.php:94-103
- [ ] AUTH-208 — Usuário `type = client` com papel owner/admin **não** enxerga todos os clientes (`seesEveryClient` exige agência). — fonte: app/Models/User.php:102-106
- [ ] AUTH-209 — O modelo de papéis permite mais de um papel global por usuário: as permissões somam e o "papel principal" exibido é o primeiro. — fonte: app/Models/User.php:159-171; app/Policies/Concerns/TenantAware.php:31
- [ ] AUTH-210 — A lista de convites pendentes não passa pelo escopo de tenant: quem abre Configurações vê também convites de clientes; o botão "Cancelar" depende da policy. — fonte: app/Livewire/Settings/AgencySettings.php:147-157; resources/views/livewire/settings/agency-settings.blade.php:216
- [ ] AUTH-211 — O menu lateral do painel não filtra por permissão: "Integrações" e "Configurações" aparecem para todo usuário de agência; quem não pode recebe 403 ao clicar. — fonte: resources/views/layouts/app.blade.php:3-13, 40-46
- [ ] AUTH-212 — Não há tela para convidar usuários de cliente, vincular usuário existente a cliente nem desativar usuário de cliente: `InviteUser` só é chamado por Configurações (papéis de agência) e o vínculo `client_user` só nasce no aceite de convite. As permissões `users.invite`/`users.manage` do client_admin existem, sem tela. — fonte: app/Livewire/Settings/AgencySettings.php:109, 159-190; app/Http/Controllers/Auth/InvitationController.php:59-64; app/Support/Enums/Permission.php:113
- [ ] AUTH-213 — Não existem: verificação de e-mail, autenticação em dois fatores (colunas `two_factor_*` existem, cifradas e ocultas, sem uso) e edição de perfil (`phone`, `avatar_path`, `notification_preferences` sem tela). — fonte: app/Models/User.php:44-77; database/migrations/0001_01_01_000000_create_users_table.php:17-30
- [ ] AUTH-214 — Não há texto pt-BR no código para as mensagens de validação sem mensagem customizada (regras de força de senha, `max:255`, campos de `/redefinir-senha`, `unique` do e-mail do proprietário): o repositório não tem diretório `lang/` e `APP_LOCALE=pt_BR`. No webapp, toda mensagem dessas precisa de texto pt-BR que diga o que aconteceu e o que fazer. — fonte: .env.example:13-14; app/Http/Controllers/Auth/PasswordResetController.php:45-49; app/Http/Controllers/Install/InstallController.php:194-200
- [ ] AUTH-215 — O formulário de aceite mostra o e-mail apenas como campo desabilitado: o e-mail usado é sempre o do convite, mesmo que o POST traga outro. — fonte: resources/views/auth/invitation.blade.php:14-17; app/Http/Controllers/Auth/InvitationController.php:50

## Comportamentos cobertos por testes

### tests/Feature/Auth/AuthenticationTest.php

- [ ] AUTH-216 — `test_tela_de_login_responde`: GET `/entrar` → 200 com "Entrar". — fonte: tests/Feature/Auth/AuthenticationTest.php:25
- [ ] AUTH-217 — `test_usuario_da_agencia_entra_e_cai_no_painel`: gestor com senha correta → redireciona para `/painel`, fica autenticado e `last_login_at` é preenchido. — fonte: tests/Feature/Auth/AuthenticationTest.php:30
- [ ] AUTH-218 — `test_usuario_do_cliente_entra_e_cai_no_portal`: client_admin → redireciona para `/portal`. — fonte: tests/Feature/Auth/AuthenticationTest.php:43
- [ ] AUTH-219 — `test_senha_errada_nao_autentica`: senha errada → erro no campo `email`, continua visitante. — fonte: tests/Feature/Auth/AuthenticationTest.php:53
- [ ] AUTH-220 — `test_usuario_desativado_nao_entra`: usuário inativo com senha correta → erro no campo `email`, continua visitante. — fonte: tests/Feature/Auth/AuthenticationTest.php:65
- [ ] AUTH-221 — `test_login_tem_limite_de_cinco_tentativas_por_minuto`: 5 falhas e a 6ª, com senha correta, é barrada com erro contendo "Muitas tentativas". — fonte: tests/Feature/Auth/AuthenticationTest.php:77
- [ ] AUTH-222 — `test_registro_publico_nao_existe`: GET e POST `/register` → 404. — fonte: tests/Feature/Auth/AuthenticationTest.php:102
- [ ] AUTH-223 — `test_area_autenticada_redireciona_visitante_para_o_login`: `/painel` e `/portal` sem sessão → `/entrar`. — fonte: tests/Feature/Auth/AuthenticationTest.php:108
- [ ] AUTH-224 — `test_logout_encerra_a_sessao`: POST `/sair` → redireciona para `/entrar` e encerra a sessão. — fonte: tests/Feature/Auth/AuthenticationTest.php:114
- [ ] AUTH-225 — `test_raiz_leva_cada_tipo_de_usuario_para_o_seu_lugar`: `/` visitante → `/entrar`; gestor → `/painel`. — fonte: tests/Feature/Auth/AuthenticationTest.php:125

### tests/Feature/Auth/InvitationTest.php

- [ ] AUTH-226 — `test_convite_valido_cria_usuario_com_papel_e_vinculo`: convite client_admin válido abre (200); aceite com nome e senha confirmada → `/portal`; usuário criado com papel client_admin, acesso ao cliente e `type = client`. — fonte: tests/Feature/Auth/InvitationTest.php:20
- [ ] AUTH-227 — `test_convite_expirado_devolve_404`: convite com `expires_at` no passado → 404. — fonte: tests/Feature/Auth/InvitationTest.php:52
- [ ] AUTH-228 — `test_token_invalido_devolve_404`: token inexistente de 64 caracteres → 404. — fonte: tests/Feature/Auth/InvitationTest.php:69
- [ ] AUTH-229 — `test_token_em_claro_nunca_e_gravado_no_banco`: a coluna `invitations.token` difere do token em claro e nenhuma linha contém o token em claro. — fonte: tests/Feature/Auth/InvitationTest.php:74

### tests/Feature/Tenancy

- [ ] AUTH-230 — `test_usuario_do_cliente_a_recebe_403_ao_abrir_post_do_cliente_b_por_id_direto`: client_admin de A em `/portal/posts/{ulid de B}` → 403. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:38
- [ ] AUTH-231 — `test_usuario_do_cliente_a_abre_normalmente_o_proprio_post`: client_admin de A em post de A → 200. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:48
- [ ] AUTH-232 — `test_gestor_sem_vinculo_recebe_403_no_cliente_alheio`: gestor de A em `/painel/clientes/{B}` → 403; em `/painel/clientes/{A}` → 200. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:58
- [ ] AUTH-233 — `test_owner_alcanca_todos_os_clientes_sem_vinculo_explicito`: owner sem vínculo abre `/painel/clientes/{B}` → 200. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:71
- [ ] AUTH-234 — `test_global_scope_esconde_registros_de_outro_cliente_nas_consultas`: com 3 posts em A, 5 em B e 2 tarefas em B, criador de A conta 3 posts, 0 tarefas e só o cliente A. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:80
- [ ] AUTH-235 — `test_usuario_sem_cliente_vinculado_nao_enxerga_nada`: criador sem vínculo conta 0 posts e 0 clientes. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:94
- [ ] AUTH-236 — `test_portal_do_cliente_nao_acessa_o_painel_da_agencia`: client_admin em `/painel/clientes` → redireciona para `/portal`. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:105
- [ ] AUTH-237 — `test_usuario_da_agencia_nao_cai_no_portal_do_cliente`: gestor em `/portal` → redireciona para `/painel`. — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:114
- [ ] AUTH-238 — `test_escopo_pode_ser_suspenso_explicitamente_para_jobs_e_console`: criador de A conta 0 posts de B; dentro de `withoutRestriction` conta 2 (no webapp: `systemContext()`). — fonte: tests/Feature/Tenancy/TenantIsolationTest.php:123
- [ ] AUTH-239 — `test_cliente_nao_ve_comentario_interno_na_tela_do_post`: na tela do post do portal o cliente não vê "SEGREDO DA AGENCIA" (interno) e vê "Recado para o cliente"; o gestor vê o interno no painel. — fonte: tests/Feature/Tenancy/InternalCommentVisibilityTest.php:19
- [ ] AUTH-240 — `test_policy_nega_leitura_de_comentario_interno_por_usuario_do_cliente`: `can('view', comentárioInterno)` é falso para client_admin. — fonte: tests/Feature/Tenancy/InternalCommentVisibilityTest.php:51

### tests/Feature/PolicyCoverageTest.php

- [ ] AUTH-241 — `test_todo_model_tem_uma_policy_registrada`: todo model concreto de `app/Models` tem policy. — fonte: tests/Feature/PolicyCoverageTest.php:21
- [ ] AUTH-242 — `test_toda_policy_cobre_as_acoes_basicas`: toda policy tem `viewAny`, `view`, `create`, `update`, `delete`. — fonte: tests/Feature/PolicyCoverageTest.php:34

### tests/Feature/Settings/AgencySettingsPageTest.php (usuários e convites)

- [ ] AUTH-243 — `test_owner_e_admin_abrem_a_pagina_com_todas_as_secoes`: owner e admin abrem Configurações (200) com "Usuários da agência" e "Convites pendentes". — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:47
- [ ] AUTH-244 — `test_criador_gestor_e_cliente_recebem_403`: criador, gestor e client_admin em `/painel/configuracoes` → 403. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:68
- [ ] AUTH-245 — `test_owner_desativa_e_reativa_usuario_da_agencia_mas_nao_a_si_mesmo`: owner desativa e reativa um gestor; tentar consigo mesmo dá erro em `users` e continua ativo. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:132
- [ ] AUTH-246 — `test_admin_nao_desativa_owner_e_o_ultimo_owner_ativo_nunca_e_desativado`: admin não desativa owner; owner desativa um segundo owner; o owner restante não pode ser desativado (mensagem contém "único proprietário ativo"). — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:156
- [ ] AUTH-247 — `test_convite_cria_invitation_com_hash_e_notifica_o_email`: convite com "Nova@Agencia.test" grava e-mail em minúsculas, papel gestor, `type = agency`, `invited_by` = owner, token de 64 caracteres (hash), validade entre 6 e 8 dias; notificação para o e-mail com link cujo token tem SHA-256 igual ao gravado; campo de e-mail limpo. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:190
- [ ] AUTH-248 — `test_link_do_convite_abre_a_tela_de_aceite`: o link do e-mail abre a tela de aceite (200) e o e-mail contém "Aceitar o convite". — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:224
- [ ] AUTH-249 — `test_convite_para_email_de_usuario_existente_e_recusado`: convite para e-mail de usuário existente → erro em `inviteEmail`, nenhum convite gravado, nenhum e-mail enviado. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:241
- [ ] AUTH-250 — `test_novo_convite_revoga_o_pendente_anterior_do_mesmo_email`: o convite antigo recebe `revoked_at`; sobra 1 não revogado. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:257
- [ ] AUTH-251 — `test_admin_nao_convida_owner_mas_owner_convida`: `owner` fora dos papéis convidáveis para admin e dentro para owner. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:269
- [ ] AUTH-252 — `test_convite_pendente_pode_ser_cancelado`: convite aparece na lista; cancelar → retorno contém "cancelado", convite deixa de ser utilizável e a lista fica vazia. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:278
- [ ] AUTH-253 — `test_portal_do_cliente_nao_tem_rota_de_configuracoes`: não existem rotas `portal.settings` nem `portal.integrations`. — fonte: tests/Feature/Settings/AgencySettingsPageTest.php:336

### Primeiro proprietário (tests/Feature/Install, tests/Unit/Domain)

- [ ] AUTH-254 — `test_instalador_abre_quando_nao_ha_usuarios_nem_lock`: sem usuários, o fluxo de instalação abre (no webapp: `/primeiro-acesso` abre com banco vazio). — fonte: tests/Feature/Install/InstallerTest.php:41
- [ ] AUTH-255 — `test_instalador_some_quando_ja_existe_usuario`: com um usuário, as rotas do fluxo (GET e POST) → 404. — fonte: tests/Feature/Install/InstallerTest.php:48
- [ ] AUTH-256 — `test_apagar_o_lock_nao_reabre_o_instalador_se_houver_usuarios`: havendo usuários, o fluxo continua 404 mesmo sem o lock. — fonte: tests/Feature/Install/InstallerTest.php:65
- [ ] AUTH-257 — `test_criacao_do_administrador_gera_owner_e_fecha_o_instalador`: cria usuário com papel owner, de agência, que enxerga todos os clientes; redireciona para `/entrar`; o fluxo passa a responder 404. — fonte: tests/Feature/Install/InstallerTest.php:75
- [ ] AUTH-258 — `test_senha_curta_do_proprietario_e_recusada`: senha "curta" → erro em `password`, nada gravado. — fonte: tests/Feature/Install/InstallerTest.php:100
- [ ] AUTH-259 — `test_visitante_sem_instalacao_e_levado_ao_instalador`: sem instalação, `/` e `/entrar` redirecionam para o fluxo de instalação (no webapp: para `/primeiro-acesso` com banco vazio). — fonte: tests/Feature/Install/InstallerTest.php:114
- [ ] AUTH-260 — `test_banco_inalcancavel_com_sistema_configurado_tranca_o_instalador`: banco configurado e inacessível → fluxo indisponível (falha fechada). — fonte: tests/Unit/Domain/InstallationGateTest.php:25

### tests/Feature/DashboardRenderingTest.php

- [ ] AUTH-261 — `test_lista_de_clientes_mostra_apenas_os_clientes_do_gestor`: gestor vê os clientes a que está vinculado. — fonte: tests/Feature/DashboardRenderingTest.php:37
- [ ] AUTH-262 — `test_criador_nao_ve_cliente_ao_qual_nao_esta_vinculado`: criador sem vínculos vê "Nenhum cliente atribuído a você" e não vê o cliente alheio. — fonte: tests/Feature/DashboardRenderingTest.php:46
- [ ] AUTH-263 — `test_portal_do_cliente_mostra_somente_o_proprio_perfil`: portal do aprovador mostra só o próprio cliente. — fonte: tests/Feature/DashboardRenderingTest.php:59
- [ ] AUTH-264 — `test_portal_nao_expoe_nada_tecnico_ao_cliente`: portal mostra os 5 itens do menu e nenhum de "Integrações", "Configurações", "Contas conectadas", "Saúde do sistema", "Clientes". — fonte: tests/Feature/DashboardRenderingTest.php:68
- [ ] AUTH-265 — `test_client_viewer_nao_pode_decidir_aprovacao`: client_viewer pode `view` o post e não pode `decide`. — fonte: tests/Feature/DashboardRenderingTest.php:85
- [ ] AUTH-266 — `test_criador_nao_publica_nem_aprova`: criador pode `update` o post e não pode `publish` nem `decide`. — fonte: tests/Feature/DashboardRenderingTest.php:94
- [ ] AUTH-267 — `test_apenas_o_owner_exclui_cliente`: owner pode `delete` o cliente; gestor não; papel principal do gestor é Gestor. — fonte: tests/Feature/DashboardRenderingTest.php:104

### tests/Feature/System/Phase7HardeningTest.php

- [ ] AUTH-268 — `test_toda_resposta_web_traz_csp_e_os_demais_cabecalhos_de_seguranca`: `/entrar` traz `nosniff`, `SAMEORIGIN`, `strict-origin-when-cross-origin`, `Permissions-Policy` e CSP com `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'self'`, `frame-src` com docs.google.com, `form-action` com login.microsoftonline.com; sem `upgrade-insecure-requests` em HTTP. — fonte: tests/Feature/System/Phase7HardeningTest.php:51
- [ ] AUTH-269 — `test_paginas_de_erro_em_portugues_dizem_o_que_fazer`: 404 com "Página não encontrada" e "O que fazer"; gestor em cliente alheio → 403 com "Você não tem acesso a isto" e sem "This action is unauthorized". — fonte: tests/Feature/System/Phase7HardeningTest.php:248
- [ ] AUTH-270 — `test_download_do_backup_so_para_quem_administra_e_so_com_nome_valido` (parte de autorização): gestor recebe 403 no download do backup; owner baixa. — fonte: tests/Feature/System/Phase7HardeningTest.php:108
- [ ] AUTH-271 — `test_exportacao_lgpd_entrega_zip_com_json_sem_tokens` (parte de autorização): gestor de outro cliente e criador do próprio cliente recebem 403 ao exportar. — fonte: tests/Feature/System/Phase7HardeningTest.php:154
- [ ] AUTH-272 — `test_exclusao_lgpd_exige_owner_e_o_nome_digitado_e_apaga_tudo` (parte de autorização): admin e gestor recebem 403 ao excluir o cliente. — fonte: tests/Feature/System/Phase7HardeningTest.php:196

### Testes de outros subsistemas que exercitam policies e isolamento

- [ ] AUTH-273 — `ApprovalFlowTest::test_client_viewer_nao_decide`: client_viewer chamando decidir na fila de aprovação → 403, post continua `awaiting_client`. — fonte: tests/Feature/Approvals/ApprovalFlowTest.php:131
- [ ] AUTH-274 — `ApprovalFlowTest::test_comentario_interno_nao_aparece_para_o_cliente`: comentário interno do gestor não aparece para o aprovador na fila do portal. — fonte: tests/Feature/Approvals/ApprovalFlowTest.php:147
- [ ] AUTH-275 — `ApprovalFlowTest::test_cliente_nao_consegue_marcar_comentario_como_interno`: comentário do cliente com a flag "interno" é gravado como não interno. — fonte: tests/Feature/Approvals/ApprovalFlowTest.php:167
- [ ] AUTH-276 — `Phase2PagesTest::test_criador_nao_pode_abrir_o_editor_de_post_alheio`: criador em `/painel/posts/{ulid de outro cliente}/editar` → 403. — fonte: tests/Feature/Posts/Phase2PagesTest.php:53
- [ ] AUTH-277 — `Phase2PagesTest::test_quadro_de_tarefas_nao_vaza_entre_clientes`: tarefas de cliente alheio não entram no quadro. — fonte: tests/Feature/Posts/Phase2PagesTest.php:110
- [ ] AUTH-278 — `MediaLibraryTest::test_midia_de_outro_cliente_devolve_403_na_rota_de_entrega`: miniatura e original de mídia alheia → 403. — fonte: tests/Feature/Media/MediaLibraryTest.php:112
- [ ] AUTH-279 — `MediaLibraryTest::test_biblioteca_lista_apenas_a_midia_do_cliente`: com 3 mídias do cliente e 4 de outro, a biblioteca lista 3. — fonte: tests/Feature/Media/MediaLibraryTest.php:121
- [ ] AUTH-280 — `ReportsTest::test_painel_da_agencia_mostra_indisponivel_e_troca_de_periodo` (parte de autorização): gestor de outro cliente recebe 403 ao montar o painel de métricas. — fonte: tests/Feature/Reports/ReportsTest.php:154
- [ ] AUTH-281 — `ReportsTest::test_csv_traz_as_duas_secoes_com_celulas_vazias_para_indisponivel` (parte de autorização): gestor de outro cliente recebe 403 no CSV. — fonte: tests/Feature/Reports/ReportsTest.php:198
- [ ] AUTH-282 — `ReportsTest::test_gerar_pdf_sob_demanda_grava_o_relatorio_white_label_e_o_download_respeita_a_policy` (parte de autorização): client_admin do cliente baixa o PDF; client_admin de outro cliente → 403; client_admin que tenta gerar pela rota do painel é redirecionado (302) e nada é gerado. — fonte: tests/Feature/Reports/ReportsTest.php:220
- [ ] AUTH-283 — `IntegrationHealthPageTest::test_criador_e_cliente_recebem_403`: criador e client_admin em `/painel/integracoes` → 403. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:80
- [ ] AUTH-284 — `IntegrationHealthPageTest::test_gestor_so_ve_contas_dos_proprios_clientes`: gestor vê `@minha_conta` e não vê `@conta_alheia`. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:91
- [ ] AUTH-285 — `IntegrationHealthPageTest::test_gestor_nao_abre_historico_de_conta_alheia`: abrir o histórico de conta de outro cliente → 403. — fonte: tests/Feature/Integrations/IntegrationHealthPageTest.php:136
- [ ] AUTH-286 — `InstagramOAuthTest::test_criador_sem_permissao_de_integracoes_recebe_403`: criador em conectar Instagram → 403. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:97
- [ ] AUTH-287 — `InstagramOAuthTest::test_gestor_sem_vinculo_com_o_cliente_recebe_403`: gestor em conectar Instagram de cliente alheio → 403. — fonte: tests/Feature/Integrations/InstagramOAuthTest.php:106
- [ ] AUTH-288 — `CloudOAuthTest::test_criador_e_usuario_do_portal_nao_conectam_nuvem`: criador → 403; client_admin → 302 ou 403; nenhuma conexão criada. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:123
- [ ] AUTH-289 — `CloudOAuthTest::test_token_para_o_picker_sai_so_para_quem_alcanca_o_cliente_e_renova_se_venceu` (parte de autorização): criador do cliente obtém o token do seletor (200); gestor de outro cliente → 403. — fonte: tests/Feature/Integrations/CloudOAuthTest.php:315
- [ ] AUTH-290 — `CloudImportTest::test_usuario_do_portal_nao_importa_da_nuvem`: client_viewer abrindo o seletor de nuvem → 403. — fonte: tests/Feature/Media/CloudImportTest.php:294

## Adaptações para a VPS

O que no Laravel existe só por causa da hospedagem compartilhada (ou do
MySQL/Livewire) e como fica no webapp, segundo `docs/ARQUITETURA.md`:

1. **Instalador web (`/instalar`: requisitos → ambiente/.env → banco/migrations
   e seeder → administrador), arquivo `storage/app/installed.lock`, middlewares
   `RedirectIfNotInstalled` e `EnsureInstallerIsAvailable`, troca para drivers
   de arquivo antes da instalação (`useFileDriversBeforeInstall`), opção de
   dados demo e `Installation::fake` nos testes** → saem. Configuração vai no
   `.env` + `docker compose`, migrations rodam no entrypoint do container. Fica
   só `/primeiro-acesso`, disponível enquanto `users` estiver vazia, com as
   mesmas regras de criação do proprietário (AUTH: seção "Primeiro
   proprietário"): validações, owner de agência, `email_verified_at`, 404 depois
   do primeiro usuário, falha fechada com banco inacessível, visitante
   redirecionado para lá enquanto não houver usuário. O motivo de não logar
   automaticamente no Laravel (sessão em arquivo que não sobrevive à troca de
   driver) não existe na VPS; paridade = redirecionar para `/entrar` com
   mensagem de sucesso, **sem** a frase sobre cadastrar o cron (o worker é
   permanente). Alternativa de CLI: `scripts/create-owner.ts`.
2. **Console de manutenção `/manutencao`** (owner ou `MAINTENANCE_TOKEN` com ≥32
   caracteres, comandos de catálogo, `throttle:20,1`) → sai; o equivalente é a
   CLI dentro do container.
3. **Tabelas do spatie/permission e `RolesAndPermissionsSeeder` rodando a cada
   deploy** → somem. Papéis e matriz vivem no código (`src/server/authz/
   permissions.ts` e `roles.ts`, idênticos a `Permission::forRole` e
   `RoleName`); papel global em `users.role`, papel por cliente em
   `client_user.role`. O Laravel permite vários papéis por usuário; o webapp tem
   um só — o importador precisa escolher o papel principal (o primeiro, como
   `primaryRole()`) e registrar em `docs/ARQUITETURA.md` caso algum usuário de
   produção tenha mais de um.
4. **Sessão no driver `database` do Laravel (`SESSION_LIFETIME=480` min no
   `.env.example`) + cookie "lembrar-me"** → cookie `rj_session` (32 bytes
   aleatórios, httpOnly, secure em produção, sameSite=lax), só o SHA-256 na
   tabela `sessions`, expiração após 30 dias de inatividade, "sair" apaga a
   linha. O checkbox "Manter conectado" não tem equivalente definido na
   arquitetura: decidir (remover ou usar para diferenciar sessão de navegador ×
   30 dias) e registrar a decisão.
5. **Rate limiter no cache `database` e middleware `throttle` do Laravel** →
   Redis: 5 falhas/min por e-mail+IP no login (mensagem com segundos
   restantes), teto de 20/min por IP em `POST /entrar`, 5/min por IP em
   esqueci-a-senha, redefinir-senha e aceite de convite, 10/h por IP no link
   mágico; estouro de teto responde 429 com a página pt-BR.
6. **Senha com bcrypt (cast `hashed`)** → argon2id (`@node-rs/argon2`). A
   importação traz hashes bcrypt (`$2y$...`) do Laravel; a arquitetura não diz
   como tratá-los: aceitar bcrypt no login e regravar em argon2id, ou exigir
   redefinição — decidir e registrar.
7. **Token de redefinição do broker do Laravel (hash bcrypt em
   `password_reset_tokens`, PK = e-mail)** → token aleatório com hash no banco,
   expiração de 60 min, uso único, intervalo de 60 s entre pedidos e a mesma
   resposta sempre (regras do Laravel mantidas).
8. **Fila `database` drenada pelo cron em janelas de 45 s (`UserInvited`
   enfileirada) e e-mail de redefinição enviado na hora com o template padrão
   em inglês do Laravel** → fila BullMQ `mail` para os dois, nodemailer com o
   SMTP do `.env`, templates JSX pt-BR com o branding da agência. No Laravel o
   envio enfileirado roda em processo de console, onde o middleware
   `ApplyAgencySettings` não roda (o nome da agência no e-mail vem do `.env`);
   no webapp o template lê o branding salvo em Configurações, com o `.env` de
   reserva.
9. **`ApplyAgencySettings` envolto em try/catch para não tocar o banco antes do
   instalador ou durante queda do MySQL** → leitura direta das configurações
   (cache no Redis), sem o caso "antes da instalação".
10. **Escopo global implícito (`ClientScope`) e "requisição sem usuário =
    irrestrito"** → `tenantScope(ctx, tabela.clientId)` explícito em toda
    consulta de tabela com `client_id`; `RequestContext` com
    `accessibleClientIds | 'all'` e `activeClientId`; contexto irrestrito só
    explícito (`systemContext()` no worker); link mágico com contexto restrito
    ao cliente do link. Acesso por ULID carrega sem escopo e a policy devolve
    403 (`assertCan` → `ForbiddenError` → página 403 pt-BR); ULID inexistente →
    404.
11. **CSRF por token do Laravel (página 419 "A página expirou")** → Server
    Actions verificam `Origin`; route handlers que mudam estado também. A página
    419 não tem equivalente.
12. **CSP com `'unsafe-inline'` e `'unsafe-eval'` em `script-src` por causa do
    Livewire/Alpine** → `proxy.ts` (Next 16) com nonce (`script-src
    'nonce-…' 'strict-dynamic'`), mantendo as demais diretivas e cabeçalhos
    (frame-src do Google Picker, form-action dos provedores OAuth,
    frame-ancestors, object-src, HSTS, Permissions-Policy, X-Frame-Options).
13. **`URL::forceScheme('https')` e `SESSION_SECURE_COOKIE`** → HTTPS
    automático do Caddy; cookie `secure` em produção.
14. **MySQL com collation `utf8mb4_unicode_ci` (comparação de e-mail sem
    diferenciar maiúsculas no login e no `unique`)** → PostgreSQL diferencia
    maiúsculas: normalizar e-mail (`trim` + minúsculas) ao gravar e ao buscar
    no login, na redefinição, no convite e no primeiro acesso, ou usar índice
    único sobre `lower(email)`. Hoje o Laravel só normaliza no convite.
15. **Ações do Livewire identificam usuário e convite por id inteiro
    (`toggleUser(id)`, `revokeInvitation(id)`)** → Server Actions recebem o
    `ulid` (id inteiro nunca sai do servidor).
16. **Tela de erro de banco `errors.database` (503) pensada para "sem SSH"** →
    página de erro genérica pt-BR; o caso de borda do aceite de convite com
    e-mail já cadastrado deve virar mensagem acionável na tela de aceite.
17. **Ponte de mídia e afins não se aplicam a este subsistema**; a única
    superfície pública sem login continua sendo o link mágico (contexto
    restrito, rate limit).
