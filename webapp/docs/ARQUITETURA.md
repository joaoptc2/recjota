# Arquitetura do Recjota WebApp

Reescrita em TypeScript do sistema Laravel deste repositório (gestão de
conteúdo, aprovação e publicação no Instagram para agência de marketing), para
rodar como WebApp (PWA instalável) numa VPS com Docker. **Mantém todas as
funções do Laravel**; o que muda é a plataforma. O código PHP em `../` é a
especificação: cada módulo tem uma lista de paridade em `docs/paridade/`.

## 1. O que a VPS muda em relação ao Laravel na Hostinger

| Laravel (hospedagem compartilhada) | WebApp (VPS) |
|---|---|
| Fila drenada pelo cron em janelas de 45 s | Worker BullMQ permanente (`src/worker/main.ts`) |
| `Schedule::call` disparado pelo cron do hPanel | Agendadores do BullMQ (`upsertJobScheduler`) no worker |
| Requisição limitada a ~10 s | Sem esse limite; ainda assim, trabalho lento vai para job |
| Ponte de mídia copia o arquivo para `public_html/media-tmp` | URL assinada `/m/<token>` (HMAC + expiração) servindo o original |
| Sem ffmpeg | ffmpeg/ffprobe disponíveis: miniatura e duração de vídeo |
| Instalador web, console `/manutencao`, `diagnostico.php`, `cron.php`, pacotes zip | Fora: `.env` + `docker compose`; migrations rodam no start; CLI de manutenção no container (`node /app/worker/dist/cli.js`, com os nomes dos comandos do Laravel; seção 31). Fica só a tela de primeiro acesso para criar o proprietário quando o banco está vazio, protegida por uma chave de instalação (o link sai no log do start; seção 4.1) |
| Dados de produção no MySQL da hospedagem | Importador único no dia da troca (`node /app/worker/dist/import-laravel.js`: lê uma cópia do MySQL, decifra com a `APP_KEY` do Laravel, recifra com a nova, copia os arquivos de `storage/app`; seção 31) |
| Backup em PHP puro gravando `.sql.gz` em `storage` | Serviço `backup` no compose com `pg_dump` diário, retenção de 14 dias, download na tela de Configurações |
| MySQL | PostgreSQL 16 |
| Livewire + Alpine | React Server Components + Server Actions + componentes cliente pontuais |

Tudo o mais é paridade: modelo de dados, papéis e permissões, máquina de
estados do post, fluxo de aprovação com link mágico, motor de publicação com
backoff e cota, integrações Instagram/Drive/OneDrive, métricas, relatórios PDF
white-label, CSV, LGPD, auditoria, indicadores de saúde.

## 2. Estrutura de diretórios

```
webapp/
  CLAUDE.md                 regras para quem codifica
  docs/                     ARQUITETURA.md, paridade/*.md, DEPLOY.md, MANUAL.md
  drizzle/                  migrations SQL geradas pelo drizzle-kit
  scripts/                  services.sh (pg+redis locais), import-laravel.ts, create-owner.ts
  docker/                   Caddyfile, caddy-start.sh, entrypoint.sh, backup.sh
  Dockerfile, docker-compose.yml, .env.example
  src/
    app/                    Next.js (apresentação)
      (publico)/entrar, esqueci-a-senha, redefinir-senha/[token], convite/[token], primeiro-acesso
      painel/               área da agência (layout com sidebar)
      portal/               área do cliente (layout enxuto, white-label)
      aprovar/[token]       link mágico (sem login), aprovar/lote/[token]
      m/[token]/route.ts    mídia pública assinada para a Meta
      api/                  health, webhooks/instagram, oauth/*/callback, midia/[ulid]/*, clientes/[ulid]/logo
      manifest.ts           PWA
    components/
      ui/                   primitivos (Button, Input, Select, Card, Badge, Dialog, Toast, EmptyState, Stat, Table)
      layout/               shells do painel e do portal, navegação
    shared/                 código puro usado por servidor E cliente (sem 'server-only', sem acesso a banco)
      enums/                os 22 enums do Laravel com rótulos e lógica (PostStatus.canTransitionTo etc.)
      rules/                regras puras compartilhadas (contadores de legenda, limites da plataforma)
      schemas/              schemas zod de formulário reutilizados no cliente e no servidor
    server/                 só servidor (import 'server-only')
      db/                   client.ts, schema/<dominio>.ts, index.ts (re-export)
      lib/                  env.ts (zod), crypto.ts, ulid.ts, dates.ts, logger.ts, errors.ts, signed-url.ts
      auth/                 password.ts, session.ts, current-user.ts, rate-limit.ts, tokens.ts
      authz/                permissions.ts, roles.ts, context.ts (RequestContext), tenancy.ts, policies/<recurso>.ts
      audit/                registro de atividade (equivalente ao spatie/activitylog)
      storage/              disco local (STORAGE_PATH), leitura em stream
      mail/                 transporte nodemailer, templates JSX renderizados no servidor
      push/                 Web Push (VAPID) para o PWA: config, inscrições, fila, entrega (seção 23)
      jobs/                 filas, nomes de job, payloads (zod), registro de agendadores
      integrations/         instagram/, google/, microsoft/ — clientes HTTP atrás de interfaces
      modules/<dominio>/    actions/ (casos de uso), queries/, rules (lógica pura), schemas (zod)
    worker/main.ts          processo do worker (processadores + agendadores)
  tests/
    fixtures/               respostas reais de API (copiadas de ../tests/Fixtures)
    helpers/                banco de teste, factories, contexto, interceptação de fetch
    unit/  integration/  e2e/
```

Domínios em `src/server/modules/` (cada um é dono dos seus arquivos):
`clients`, `users` (convites, ativação), `media`, `posts` (composer, versões,
máquina de estados), `calendar`, `calendar-events` (eventos do calendário,
seção 20), `tasks`, `campaigns`, `briefs`, `approvals`
(pedido, decisão, links mágicos, lembretes, fila — seções 21 e 22), `portal`
("Seu painel", "Post para revisão" e relatórios do cliente, seção 22), `dashboard`
(painel inicial da agência, seção 23), `comments`, `notifications`
(linhas in-app, e-mails e pushes das Fases C e D, destinatários, inscrição de
push — seção 23), `instagram` (conexão, tokens, saúde),
`publishing` (motor, cota, backoff, logs), `cloud` (Drive/OneDrive), `metrics`,
`reports`, `settings` (agência), `system` (batimento, jobs falhados, backups,
`/api/health`, retenção — seção 29), `lgpd`.

## 3. Banco de dados

- Drizzle com `pg` (node-postgres). Um arquivo de schema por domínio em
  `src/server/db/schema/`, re-exportados em `index.ts`.
- **Mesmos nomes de tabela e coluna do Laravel** (ver `../database/migrations`)
  para a importação ser direta. Diferenças permitidas: tipos nativos do
  Postgres (`timestamptz`, `jsonb`, `boolean`, `text`), colunas de enum como
  `text` com check derivado do enum TypeScript, e as tabelas novas abaixo.
- Toda tabela de negócio: `id bigint generated always as identity`, `ulid
  text unique not null` quando exposta em URL, `created_at`/`updated_at`
  `timestamptz`, `deleted_at` onde o Laravel usa SoftDeletes.
- Tabelas que somem: `jobs`, `job_batches`, `failed_jobs`, `cache`,
  `cache_locks`, `sessions` do Laravel (fila e cache vão para Redis), tabelas
  do spatie/permission (papéis vivem no código; o papel global do usuário fica
  em `users.role` e o papel por cliente em `client_user.role`).
- Tabelas novas: `sessions` (token de sessão em hash), `password_reset_tokens`,
  `push_subscriptions`, `activity_log` (mesma forma do spatie para importar),
  `notifications` (in-app, mesma forma do Laravel), `system_heartbeats`,
  `system_alerts` se necessário.
- Migrations geradas pelo drizzle-kit e versionadas em `drizzle/`. Em produção
  o entrypoint do container roda as migrations antes de subir a aplicação.

### 3.1 Decisões do schema (Fase A, passo 2)

O schema está em `src/server/db/schema/<dominio>.ts` (um arquivo por domínio,
relações do Drizzle em `relations.ts`), a migration inicial em
`drizzle/0000_init.sql` e os índices das FKs em `drizzle/0001_fk_indexes.sql`. Colunas, chaves estrangeiras (cascade / set null) e
índices foram conferidos um a um contra `../database/migrations`. O que difere
do Laravel, e por quê:

- **Enums** em `src/shared/enums` (código puro, usado também pelo drizzle-kit):
  cada enum é um objeto com os casos (`PostStatus.Draft === 'draft'`), `values`
  (tupla para `z.enum()` e para os checks), `is`/`from`/`tryFrom`, `label()` em
  pt-BR e a lógica do PHP como funções que recebem o valor
  (`PostStatus.canTransitionTo(de, para)`, `Permission.forRole(papel)`,
  `RoleName.seesEveryClient(papel)`). O tipo de mesmo nome é a união dos
  valores. Limites de `config/agency.php` em `src/shared/rules/limits.ts`.
  `src/server/authz/permissions.ts` e `roles.ts` (seção 5) re-exportam
  `Permission` e `RoleName` daqui, sem redefinir a matriz.
  `DomainError` e `InvalidStateTransition` moram em `src/shared/errors.ts`
  (re-exportados por `src/server/lib/errors.ts`) porque a máquina de estados
  os lança. A paridade é testada contra `tests/fixtures/laravel/enums.json`,
  gerado do PHP por `php scripts/parity/dump-laravel-enums.php >
  tests/fixtures/laravel/enums.json`; com PHP e o Laravel ao lado, o teste
  também confere se a fixture está em dia.
- **Colunas de enum** são `text` com check `<tabela>_<coluna>_check` gerado de
  `values` (`enumCheck` em `_helpers.ts`). Mudou um enum? Rode
  `npm run db:generate` para gerar a migration que troca o check.
- **Tipos:** `string(n)` → `text` (limites ficam na validação zod);
  `unsignedTinyInteger` → `smallint`, `unsignedSmallInteger`/`unsignedInteger`
  → `integer`, `unsignedBigInteger` → `bigint` lido como `number`; o "unsigned"
  não vira check (a validação de entrada garante). `json` → `jsonb`, inclusive
  `notifications.data` (texto com JSON no Laravel). `date` é lido como string
  `AAAA-MM-DD`. `decimal(8,4)` → `numeric(8,4)` lido como `number`.
- **Timestamps:** `created_at`/`updated_at` são `NOT NULL DEFAULT now()` (no
  Laravel, anuláveis); o `updated_at` é renovado pelo Drizzle em todo UPDATE.
  O importador (seção 31) preenche com o instante em que a importação começou
  onde o MySQL tiver nulo (`updated_at` nulo herda o `created_at`).
- **Ids:** `generated always as identity`. O importador insere com
  `OVERRIDING SYSTEM VALUE` e depois ajusta as sequências (`setval`).
- **`posts.lock_version`** (não existe no Laravel; migrações
  `0005_posts_lock_version` e `0006_posts_lock_version_trigger`, B-06 a
  B-08): `integer not null default 0`, somado pelo trigger
  `posts_bump_lock_version` (BEFORE UPDATE, linha a linha) em **todo**
  UPDATE do post, venha de onde vier; o valor que o UPDATE tentar gravar é
  ignorado. É o token de concorrência do composer (seção 18). **Para o
  importador (Fase D):** a coluna não vem do MySQL e fica no padrão 0 (os
  composers abertos antes da troca recarregam de qualquer jeito); um UPDATE
  de ajuste depois da carga só soma, e não há o que corrigir.
- **`users.role`** (novo, papel global) é anulável e com check: usuário sem papel
  não tem permissão nenhuma, como no Laravel sem papel no spatie.
  **E-mail único sem diferenciar maiúsculas:** índice único `users_email_unique`
  sobre `lower(email)` (a collation do MySQL fazia isso); consultas por e-mail
  usam `lower(email) = lower($1)`. `remember_token` e `two_factor_*` ficam (sem
  uso) para a importação ser coluna a coluna.
- **`client_user.role`** ganhou check com os papéis.
- **Polimórficas** (`comments.commentable_type`, `activity_log.subject_type`/
  `causer_type`, `notifications.notifiable_type`) gravam um apelido estável
  (`MorphType` em `schema/morph.ts`: `post`, `brief`, `user`, `client`...) em
  vez da classe PHP; `LARAVEL_MORPH_CLASSES` converte na importação.
  `comments.commentable_type` só aceita `post` e `brief` (check).
- **Índices:** os dois índices que o Laravel cria em dobro em `posts`
  (`status, next_attempt_at` e `status, container_next_check_at`, na migration
  de 2026-09-21 e de novo na Fase 7) existem uma vez só, com o nome da Fase 7.
  Novo: `activity_log(created_at)`, para a retenção de 365 dias.
  **Índice de toda chave estrangeira:** em produção (MySQL/InnoDB), cada FK
  sem índice que comece pela coluna ganhou um índice implícito, por isso as
  migrations do Laravel não o declaram. O Postgres não cria esse índice: ele
  tem de estar no schema, para o cascade/set null não varrer a tabela filha
  (ex.: exclusão LGPD do cliente) e para as consultas por FK
  (`post_media.media_asset_id`, `media_assets.folder_id`,
  `approval_links.post_id`...). Os 34 índices implícitos
  (`<tabela>_<coluna>_index`) entraram na migration `0001_fk_indexes`, e
  `tests/integration/db/schema.test.ts` falha se alguma FK ficar sem índice.
  Migration já aplicada nunca é editada nem regerada: mudança no schema vira
  uma migration nova (`npm run db:generate`).
- **`settings`:** único em `(key, client_id)` com `NULLS NOT DISTINCT` — só uma
  linha por chave da agência (no Laravel isso dependia do `updateOrCreate`) e
  upsert com `ON CONFLICT` funciona.
- **`media_assets.public_temp_path`/`public_temp_expires_at`** ficam sem uso
  (a Meta baixa por `/m/<token>`), mantidas para a importação.
- **Tabelas novas:** `sessions` (`token_hash` único, `user_id` cascade, `ip`,
  `user_agent`, `last_seen_at`, `expires_at`); `password_reset_tokens` na forma
  do Laravel (`email` PK, `token` = SHA-256, `created_at`); `push_subscriptions`
  (`endpoint` único, `p256dh`, `auth`, `user_agent`, `expires_at`,
  `last_used_at` e, desde a migração `0004_push_subscriptions_session`,
  `session_id` com cascade: a inscrição morre com a sessão, seção 23); `activity_log` e `notifications` na forma do spatie/Laravel
  (sem chave estrangeira, como lá). **`system_alerts` não foi criada:** o
  Laravel não guarda alertas — o intervalo de 12 h entre alertas iguais fica no
  cache (no webapp, Redis) e o alerta é entregue por e-mail e como linha em
  `notifications`.
- **Seed:** `npm run db:seed` (`src/server/db/seed.ts`) cria a agência demo do
  `DemoSeeder` (Acme Café, Bonsai Studio, 5 usuários com senha
  `senha-demo-2026` em argon2id, vínculos e o conteúdo de exemplo). Idempotente;
  em produção só roda com `--force`.
- **Factories de teste:** `tests/helpers/factories.ts` (`createUser`,
  `createClient`, `createSocialAccount`, `createPost`, `createMediaAsset`,
  `createApproval`, `createApprovalLink`...), equivalentes às do Laravel.

## 4. Autenticação

Implementação própria, pequena e testável (sem biblioteca de auth):

- Senha com argon2id (`@node-rs/argon2`).
- Sessão: token aleatório de 32 bytes no cookie `rj_session` (httpOnly,
  secure em produção, sameSite=lax); no banco fica só o SHA-256. Expira em
  30 dias de inatividade; "sair" apaga a linha.
- Login com rate limit (5 por minuto por e-mail+IP, Redis). Usuário inativo não
  entra. Redirecionamento: agência → `/painel`, cliente → `/portal`.
- Redefinição de senha e convite: token aleatório enviado por e-mail, hash no
  banco, expiração, uso único (mesmas regras do Laravel).
- Link mágico de aprovação: token de 64 caracteres, hash SHA-256, expiração,
  limite de usos, revogável, preso à versão do post, rate limit de 10/h por IP.
- Server Actions já verificam Origin; route handlers que mudam estado também.

### 4.1 Como ficou e decisões (Fase A, passo 3)

Código em `src/server/auth` (sessão, senha, limites, tokens), casos de uso em
`src/server/modules/users/actions` e funções prontas para Server Actions em
`src/server/modules/users/form-actions.ts` (`loginAction(formData)` →
`{ ok, redirectTo }` ou `{ ok: false, errors, message, status }`). Schemas
zod dos formulários (mensagens do Laravel) em `src/shared/schemas/auth.ts`;
caminhos (`/entrar`, `/painel`, `/portal`...) em `src/shared/routes.ts`.
Diferenças em relação ao Laravel, e por quê:

- **Sessão:** um cookie `rj_session` persistente que vence em 30 dias sem uso,
  renovado no máximo a cada 15 min **sempre junto no banco e no cookie, com
  a mesma validade**: o banco nunca vale por mais tempo que o cookie. Quem
  renova: o `src/proxy.ts`, em todo GET/HEAD com o cookie
  (`renewSessionForProxy`: uma instrução que só renova sessão válida de
  usuário ativo e não excluído, nunca apaga; a resposta regrava o cookie),
  e o `getSessionState` onde o cookie pode ser gravado (Server Action, Route
  Handler, o envio de mídia que fica fora do proxy) — ele grava o cookie
  primeiro e só então o banco. Num Server Component fora do proxy (prefetch
  do `<Link>`) o cookie não pode ser gravado, e o banco não é renovado.
  POST fica fora do proxy porque a própria ação regrava o cookie (e o login
  troca por outro: dois `Set-Cookie` de mesmo nome dependeriam da ordem).
  Antes, a página renovava só o banco: o cookie vencia no navegador semanas
  antes da linha em `sessions`, a pessoa já deslogada continuava recebendo
  os avisos presos à sessão (seção 23), e quem entrasse depois no mesmo
  navegador não tinha cookie anterior para o `replaceSessionCookie`
  encerrar (PUSH-SESSAO-COOKIE; testes em `tests/integration/shell/proxy.test.ts`,
  `auth/current-user.test.ts`, `notifications/push.test.ts` e o e2e
  `acesso.spec.ts`). O "Manter conectado" do
  Laravel some: toda sessão já dura 30 dias de inatividade. Sair apaga só a
  sessão atual (outros dispositivos continuam), como no Laravel.
- **Conta desativada** não perde as sessões na hora: a validação seguinte
  apaga a sessão e manda para `/entrar?conta=desativada`, que mostra "Sua
  conta foi desativada..." (EnsureUserIsActive). Resultado igual ao do
  Laravel e com a mesma segurança, porque toda requisição revalida no banco.
- **Redefinir a senha encerra todas as sessões abertas** do usuário (o
  Laravel só trocava o `remember_token`, AUTH-207), e com elas as inscrições
  de avisos no aparelho (presas à sessão, seção 23): o celular perdido deixa
  de receber avisos.
- **Entrar encerra a sessão anterior deste navegador** (`replaceSessionCookie`,
  no login, no aceite de convite e no primeiro acesso): se o cookie ainda
  trazia a sessão de outra pessoa que não saiu (ou da mesma, por uma aba
  antiga do login), ela é apagada — o cookie dela deixa de existir aqui e
  ninguém mais a usaria. O Laravel regenerava o ID da sessão no login
  (AUTH-006), com o mesmo efeito para o navegador. Sem isso, a inscrição de
  avisos presa àquela sessão continuaria valendo no aparelho.
- **Limites (Redis, janela deslizante):** a tarefa pediu janela deslizante; o
  `RateLimiter` do Laravel usa janela fixa (AUTH-004). Aqui cada tentativa sai
  da conta 1 minuto depois dela mesma (sorted set + Lua). Login: 5 falhas por
  minuto por e-mail+IP (a 6ª é barrada mesmo com a senha certa, validação roda
  antes e não conta, conta inativa não conta nem zera). A vaga é **reservada
  atomicamente antes de conferir a senha** (`reserveRateLimit`) e devolvida
  quando a tentativa não deve contar (conta inativa, erro inesperado): N
  tentativas simultâneas não passam todas pela consulta antes de a falha ser
  registrada. Nas chaves por IP, IPv6 vale pelo prefixo /64 (`rateLimitIp`;
  quem tem um /64 trocaria de endereço à vontade) e IPv4 mapeado vira o IPv4. Tetos por IP com
  **chave por rota** (no Laravel o `throttle` somava todas as rotas no mesmo
  contador, AUTH-095): login 20/min, esqueci a senha, redefinir, aceitar
  convite e primeiro acesso 5/min, link mágico 10/h (`RATE_LIMITS.magicLink`,
  para o passo de aprovação). Por usuário (não por IP): convites e reenvios
  de convite, 30 por hora (`RATE_LIMITS.invite`, seção 5.1; no Laravel sem
  limite, AUTH-328). Estourar o teto devolve 429 com a mensagem da
  página "Muitas tentativas em pouco tempo". **Sem cabeçalhos de limite**
  (AUTH-308, divergência): as telas de acesso são Server Actions, cuja
  resposta é o próprio formulário, então não saem `X-RateLimit-Limit`,
  `X-RateLimit-Remaining`, `Retry-After` nem `X-RateLimit-Reset` (que o
  `throttle` do Laravel mandava e nenhuma tela lia); o retorno traz o status
  429 e o tempo de espera no texto — o limite fino do login diz os segundos
  ("Tente novamente em N segundos", AUTH-109). Só a exportação LGPD, que é
  um route handler, manda `Retry-After` (seção 30). **Redis fora do ar ou lento
  (mais de 2 s):** `ServiceUnavailableError` (503, "Não foi possível concluir
  agora porque um serviço interno está fora do ar..."). A falha é fechada:
  sem Redis não há login, redefinição nem aceite de convite, em vez de seguir
  sem proteção contra força bruta.
- **IP:** último item do `X-Forwarded-For` (o que o Caddy acrescenta; o
  Caddy descarta o valor vindo do navegador), senão `X-Real-IP`, senão
  "local" (AUTH-307).
- **CSRF dos Route Handlers:** as Server Actions têm a checagem de Origin do
  Next; todo route handler POST/PUT/PATCH/DELETE que use o cookie de sessão
  chama `assertSameOrigin(request)` (`src/server/lib/request-guards.ts`):
  `Origin` (ou, sem ele, `Sec-Fetch-Site: same-origin`) igual à origem de
  `APP_URL`, senão 403. O SameSite=Lax não basta contra subdomínio irmão.
  Webhooks com HMAC e callbacks OAuth (GET) ficam de fora.
- **Cookie de sessão em produção:** `__Host-rj_session` (`sessionCookieName()`):
  o prefixo obriga Secure, Path=/ e nenhum Domain, então um subdomínio irmão
  não grava por cima um cookie de sessão do atacante. Em desenvolvimento e
  nos testes (http), `rj_session`.
- **Hash bcrypt importado do Laravel (passo D4a):** verificado no ponto único
  `verifyPassword` (`src/server/auth/password.ts`) com `@node-rs/bcrypt`
  (`$2y$`, `$2a$`, `$2b$`; o custo do Laravel é 12) e, no primeiro login certo,
  regravado em argon2id por um UPDATE condicional (só se o hash ainda é o
  mesmo: dois logins certos ao mesmo tempo entram os dois e o hash termina
  argon2id da mesma senha, e a redefinição feita no meio não é desfeita). Hash argon2id com parâmetros antigos também
  é regravado no login. **Tempo igual nos três caminhos** (em vez do tempo
  mínimo fixo do framework, o `Timebox` de 200 ms do Laravel, AUTH-324: aqui
  o tempo igual vem do mesmo trabalho em todos os caminhos): toda conferência
  gasta, em paralelo, um argon2id e um bcrypt de custo 12 (`LEGACY_BCRYPT_COST`)
  — um de verdade, o outro de mentira —, e o e-mail inexistente e o hash
  malformado gastam os dois de mentira (`burnPasswordCheck`). O bcrypt
  malformado (fora de `$2?$NN$` + 53 caracteres, `isWellFormedLegacyHash`), que o
  verificador recusa sem calcular, gasta o bcrypt de custo 12 de mentira; o de
  custo menor que 12 roda junto com um de custo 12 (custo maior não tem como
  encurtar: o importador avisa). Sem isso, um bcrypt de custo 12 (≈ 180 ms)
  contra um argon2id (≈ 10 ms) ou um hash recusado na hora (≈ 9 ms) revelaria
  quem foi importado e ainda não entrou. Testes: `tests/integration/auth/legacy-password.test.ts`,
  `tests/unit/auth/password-timing.test.ts` e o e2e
  `tests/e2e/importacao.spec.ts` (o usuário importado entra pela tela).
- **"Esqueci a senha" com o mesmo tempo para e-mail com e sem conta**
  (SEC-04, Fase E): a requisição só valida o e-mail e enfileira o job
  `request-password-reset` (fila `mail`), o mesmo trabalho para e-mail
  existente, inexistente ou excluído, e responde a mesma mensagem; quem
  procura a pessoa, gera o token (trava de 60 s, idempotente) e enfileira o
  e-mail com o link é o worker (`processPasswordResetRequest`). Antes, o
  e-mail com conta fazia mais três idas ao banco e uma ao Redis na própria
  requisição, e o tempo dizia se ele tinha conta. Redis fora: o
  enfileiramento falha igual para todos (log) e a resposta não muda. Testes:
  `tests/integration/auth/password-reset-timing.test.ts` ("a requisição só
  enfileira o pedido, igual nos dois caminhos…" e "e-mail com conta e sem
  conta levam tempos parecidos (medianas de várias rodadas, faixa larga)").
- **Senha vazada** (`uncompromised`) só em produção, pelo Have I Been Pwned
  com k-anonimato, falhando aberto (como o framework).
- **Mensagens da regra de senha em pt-BR** (AUTH-225, TELAS-067): a mesma
  regra do `Password::defaults()` (produção: 10 caracteres, letra, número e
  não vazada; fora: 8), mas cada recusa diz em pt-BR o que fazer ("A senha
  precisa de pelo menos 10 caracteres. Escolha uma senha mais longa.", "…ao
  menos uma letra…", "…ao menos um número…"); no Laravel saíam a chave crua
  (`validation.min.string`) ou o texto em inglês da regra `Password`.
- **E-mail sem diferenciar maiúsculas:** login, redefinição, convite e aceite
  buscam por `lower(email)`; convite e redefinição gravam o e-mail em
  minúsculas. O primeiro proprietário grava como digitado (AUTH-100), sem
  risco de duplicata por causa do índice único em `lower(email)`.
- **Aceite com e-mail que ganhou conta** depois do convite: mensagem no
  formulário ("Já existe uma conta com este e-mail..."), não página de erro
  de banco (AUTH-210).
- **Cancelar convite que não está pendente** é recusado com aviso (409); no
  Laravel era sobrescrito sem checar (AUTH-315).
- **Último owner:** a mensagem voltou a ser a do Laravel ("Promova outro
  usuário a proprietário antes de desativá-lo.", AUTH-121), porque a Fase B
  criou a troca de papel (seção 16); na Fase A ela apontava para um convite.
  Desativar/reativar e criar o primeiro proprietário usam trava de transação
  (`pg_advisory_xact_lock`) para dois pedidos simultâneos não furarem a regra.
- **Primeiro proprietário:** `createFirstOwner` (tela `/primeiro-acesso` e
  `npm run create-owner -- --name ... --email ...`, senha por
  `OWNER_PASSWORD` ou digitada sem eco) só com `users` vazia, contando
  excluídos; `isFirstAccessAvailable()` falha fechada se o banco não responde.
- **Chave de instalação do `/primeiro-acesso`** (diferença do Laravel): no
  Laravel o instalador também era aberto, mas o operador o executava logo
  após o upload, configurando ambiente e banco pela própria web. Aqui o
  serviço `migrate` aplica as migrations na subida e o banco já nasce pronto e exposto; o
  Caddy emite o certificado na hora e o domínio aparece nos logs de
  Certificate Transparency, que robôs acompanham justamente para tomar
  instaladores recém-publicados. Por isso a tela e a Server Action exigem
  `?chave=` = `firstAccessKey()` (`src/server/modules/users/first-access-key.ts`:
  HMAC fixo com chave derivada da APP_KEY para o propósito `first-access`;
  estável entre reinícios e processos, nada no banco, inútil assim que existe
  usuário). Sem chave, a página não mostra o formulário e diz onde achar o
  link; chave errada na Server Action → 404 sem criar nada. O link completo
  sai no stdout do serviço `migrate` (`docker compose logs migrate`, e no
  `npm run db:migrate` em desenvolvimento) enquanto `users` estiver vazia, e
  no `create-owner --link`. Um só caminho em todos os ambientes. O CLI
  `create-owner` não pede chave (quem o roda já está no servidor). O
  importador (seção 31) recusa rodar com qualquer dado no banco — `users`
  inclusive, sem flag de substituir —, para um proprietário criado por engano
  não ganhar os dados; durante a importação a tela de primeiro acesso espera a
  transação e, depois do commit, recusa.

## 5. Autorização e multi-tenancy

- `permissions.ts`: enum de permissões e matriz `forRole()` **idênticos** ao
  `../app/Support/Enums/Permission.php`. `roles.ts`: papéis, rótulos, tipo de
  usuário, `seesEveryClient` (owner, admin).
- `RequestContext = { user, roles, accessibleClientIds | 'all', activeClientId?, system?: true }`
  montado por `getRequestContext()` a partir da sessão (memoizado por request).
- `policies/<recurso>.ts`: funções `can.view(ctx, registro)` etc., na mesma
  lógica do trait `TenantAware` (alcança o cliente? o papel permite?). Toda
  policy do Laravel tem equivalente com viewAny/view/create/update/delete.
- `tenancy.ts`: `tenantScope(ctx, coluna)` devolve a condição SQL
  (`client_id in (...)`) ou `true` para quem vê todos os clientes;
  `assertCan(...)` lança `ForbiddenError` (vira 403 com página em pt-BR).
- Teste obrigatório de isolamento: usuário do cliente A recebe 403 ao pedir
  recurso do cliente B por ULID direto, em toda rota de detalhe.

### 5.1 Como ficou e decisões (Fase A, passo 3)

- `src/server/authz/context.ts`: `RequestContext`, `buildRequestContext(user)`,
  `getRequestContext()` (memoizado por requisição; sem sessão redireciona
  para o login), `systemContext()` (jobs e CLI: alcança tudo e passa nas
  checagens de cliente/permissão; ações "sempre falso" continuam falsas),
  `clientRestrictedContext(clientId)` (link mágico: sem usuário, as policies
  negam), `withActiveClient(ctx, id)`.
- `tenancy.ts`: `tenantScope(ctx, coluna)` (`true`, `coluna in (...)`, ou
  `false` com lista vazia, mais o filtro de cliente ativo), `clientIdsFor`,
  `linkedClientIds` (clientes arquivados ficam de fora), `canAccessClient`.
- `policy.ts`: `reachesClient`, `allows`, `allowsGlobally` (o trait
  `TenantAware`), `definePolicy` (exige as cinco ações básicas), `can` e
  `assertCan` (lança `ForbiddenError` 403 com mensagem pt-BR).
  `policies/<recurso>.ts`: as 26 policies do Laravel com as ações extras
  (`decide`, `revoke`, `manageTeam`, `reconnect`, `createInternal`,
  `resolve`, `schedule`...). Policies são síncronas: quem chama carrega o
  registro (por ULID, sem escopo) e o passa; filhos recebem o pai
  (`{ post }`, `{ socialAccount }`) e pai ausente ou excluído nega (AUTH-317).
  A UserPolicy recebe os clientes do alvo (`clientIds`).
- `POLICIES_BY_TABLE` liga cada tabela de negócio à sua policy;
  `TABLES_WITHOUT_POLICY` lista as 6 de infraestrutura com o motivo. O teste
  `tests/unit/authz/policy-coverage.test.ts` é o PolicyCoverageTest.
- **Os casos de uso autorizam** (no Laravel, `InviteUser` e
  `ToggleUserActive` deixavam isso para a tela, AUTH-222). No convite:
  `create` + `view` do novo convite (agência sem cliente só owner/admin;
  convite de cliente para quem alcança o cliente), owner só por owner, e
  **papel de agência só por owner/admin da agência, mesmo com cliente no
  convite** (403): no Laravel só owner/admin chegavam à tela de convite
  (AUTH-038, AUTH-147); aqui o gestor também convida (pela página do
  cliente), então `invitableRoles` só lhe oferece papéis de cliente e o caso
  de uso confere pela policy (sem isso, um gestor criaria um admin passando
  o próprio cliente).
- **Só a equipe da agência convida (B-02, divergência de AUTH-147):** a
  InvitationPolicy `create` exige usuário da agência além do `users.invite`.
  O client_admin tem `users.invite` na matriz do Laravel, mas lá só
  owner/admin chegavam à tela de convite, e o portal não tem tela de convite:
  chamando a Server Action `convidar` à mão, o aprovador descobria quem tem
  conta no sistema (de outro cliente ou da agência). Agora recebe 403, tenha
  o e-mail conta ou não. Cancelar convite continua com a policy de antes.
- **Convite sem revelar quem tem conta (B-02):** quem não enxerga todos os
  clientes (o gestor) recebe a mesma resposta, no campo do e-mail, para "já
  existe usuário com este e-mail" (de qualquer cliente ou da agência) e para
  "há convite pendente de outro escopo": "Não foi possível convidar este
  e-mail. Peça a um administrador da agência para conferir." — sem citar a
  lista de usuários, que ele não gerencia. Owner/admin, que já veem todos os
  usuários e convites, continuam com as mensagens do Laravel (AUTH-118) e com
  "Este e-mail já tem um convite pendente que você não pode cancelar...". O
  e-mail sem conta nem convite continua gerando o convite, e o limite de 30
  convites por hora por usuário (`RATE_LIMITS.invite`, conta todo pedido
  autorizado e válido, inclusive o recusado; reenviar também conta) torna a
  sondagem lenta e ruidosa: cada e-mail sem conta vira um convite de verdade.
  Estourado: "Muitos convites em pouco tempo. Aguarde {tempo} e convide de
  novo." (429).
- **InvitationPolicy olha o papel do convite (divergência de AUTH-147):**
  `view`/`update`/`delete`/`revoke` de convite de papel de agência exigem
  `seesEveryClient` também quando o convite tem cliente; só convite de papel
  de cliente fica com quem alcança o cliente. O webapp mantém o convite de
  papel de agência com cliente (owner/admin convidam um gestor já vinculado
  ao cliente: o aceite cria o vínculo em `client_user`, único caminho para
  esse vínculo, AUTH-312); no Laravel ele nunca existia pela tela (AUTH-038).
  Sem a regra, o client_admin ou o gestor daquele cliente cancelaria o
  convite ou o trocaria pelo reconvite, desfazendo uma decisão de owner/admin.
- **Convite novo sobre convite pendente (divergência de AUTH-025):** no
  Laravel o convite novo revogava todo pendente do e-mail, o que era seguro
  porque só owner/admin, que alcançam tudo, convidavam. Aqui, numa
  transação travada pelo e-mail (`pg_advisory_xact_lock`), o convite novo
  revoga só os pendentes que o autor poderia cancelar (`revoke` da policy,
  vencidos inclusive) e **recusa** ("Este e-mail já tem um convite pendente
  que você não pode cancelar...") quando há convite de outro escopo (da
  agência, de papel de agência com cliente ou de outro cliente) ainda
  utilizável; vencido de outro escopo não
  bloqueia e fica intocado. Para owner/admin o resultado é o do Laravel.
  Sem isso, um gestor de A cancelaria o convite da agência ou do cliente B
  e, se o convidado aceitasse o link novo, ele entraria como usuário de A
  (sequestro do convite). Para o gestor, a recusa usa a resposta neutra do
  item acima.
- Server Actions que recebem ULID carregam sem escopo e respondem 403 pela
  policy (regra deste projeto); no Laravel várias ações Livewire respondiam
  404 por carregar com escopo (AUTH-316).
- **Sem preenchimento automático de `client_id`** (divergência de AUTH-082):
  no Laravel o trait `BelongsToClient` preenchia o `client_id` vazio de um
  model novo com o cliente ativo do contexto. Aqui não há contexto implícito
  nem gancho de criação: todo registro novo recebe o cliente de forma
  explícita, do registro pai (o comentário e o pedido de aprovação recebem o
  cliente do post) ou do ULID escolhido na tela e autorizado pela policy
  antes de gravar. Nas tabelas em que o cliente é obrigatório, um
  `client_id` esquecido vira erro de banco (`NOT NULL`), nunca o cliente
  "ativo" de outra aba.
- **Fase 4 (financeiro, seção 38):** quatro permissões só do webapp em
  `WebappPermission` (`finance.view`, `finance.manage`, `finance.receivables`,
  `finance.portal`; a matriz é o bloco `FINANCE_MATRIX`, somado ao `MATRIX` em
  `FULL_MATRIX`), dez policies novas (`finance-*.ts`: título, conta, categoria,
  perfil de cobrança, fee, recebimento, nota, arquivo, link de cobrança e
  histórico de cobrança) e `settingPolicy.manageFinance` (= `billing.manage` do
  Laravel, só o owner: chave Pix, alíquota e régua). O gestor vê, cobra e
  registra contato só no a receber dos clientes vinculados; o título anonimizado
  pela LGPD (sem cliente) só quem vê todos os clientes vê, e nada muda nele.

### 5.2 Auditoria (Fase A, passo 3)

`src/server/audit`: `auditModelChange({ model, event, subjectId, before,
after, causer })` grava em `activity_log` só as colunas auditáveis
(`AUDITABLE_ATTRIBUTES`, o `$auditable` de cada model) que mudaram, na forma
do spatie (`attributes`/`old`), sem gravar nada quando nenhuma mudou; chaves
sensíveis são descartadas mesmo se alguém as incluir. `recordActivity` grava
uma linha livre. Usuário: criado no aceite e no primeiro acesso ("created"
sem causador) e ativado/desativado ("updated" com causador). O evento
`restored` (o soft delete desfeito) grava, como o `created`, todas as colunas
auditáveis em `attributes` (o spatie faz assim): a conta do Instagram
desconectada que volta pelo OAuth grava `restored` e depois o `updated` das
colunas que mudaram (CLIENTES-068; `tests/unit/audit/audit.test.ts` e
`tests/integration/instagram/oauth.test.ts`). Como no Laravel, não há tela de
consulta: a auditoria sai na exportação LGPD (seção 30, "Auditoria na tela"). Convites e
`last_login_at` não são auditados, como no Laravel (AUTH-313).

## 6. Jobs e agendamento (worker)

- Filas BullMQ: `publishing`, `metrics`, `mail`, `push` (só o `send-push`,
  concorrência 5: o aviso no aparelho não espera atrás de um SMTP lento na
  `mail`; seção 8.1), `default`, `reports` (o PDF do relatório mensal,
  concorrência **1**: um Chromium por vez; seção 28) e `system` (só o
  batimento, concorrência **1**: nunca espera atrás de ffmpeg, importação ou
  limpeza na `default`; seção 29). A Fase 2 acrescentou `galleries` (as provas
  com marca d'água das galerias, sharp, concorrência **1**: não disputa o
  processador com o web) e `deliveries` (o .zip das fotos liberadas, E/S de
  disco, concorrência **1**); seção 36. As rotinas do comercial (Fase 3, seção 37) e
  do financeiro (Fase 4, seção 38) rodam na `default`. `QUEUE_CONCURRENCY` em
  `src/worker/main.ts` é `Record<QueueName, number>`: fila nova sem entrada não
  compila.
  Payload validado com zod. Uma tentativa na fila (`attempts: 1`): retry de
  negócio fica no banco.
- Agendadores registrados no start do worker (idempotentes), em UTC:

| Nome | Quando | Faz |
|---|---|---|
| despachar-publicacoes | a cada minuto | enfileira posts elegíveis (aprovados/agendados vencidos, retry vencido, presos sem container) |
| checar-containers | a cada minuto | reenfileira checagens de container vencidas |
| lembrar-aprovacoes | de hora em hora | lembrete único 24 h antes do prazo |
| renovar-tokens | diário 03:00 | renova tokens do Instagram que vencem em 10 dias |
| renovar-tokens-nuvem | diário 03:20 | força a renovação de toda conexão Drive/OneDrive `connected` (mantém vivo o refresh token da Microsoft); acesso perdido → `expired` + aviso ao gestor (seção 26) |
| limpar-temporarios | de hora em hora | apaga de `STORAGE_PATH/tmp` o que não muda há 6 h (envio interrompido e downloads da nuvem que sobraram, `tmp/nuvem-*`, seção 26), reenfileira as miniaturas de mídia que ficaram `pending` e recolhe as pastas `clients/{id}` de cliente excluído de vez que sobraram (`sweepOrphanClientFolders`, seção 30) |
| limpar-sessoes | diário 02:40 | apaga as sessões vencidas (`purgeExpiredSessions`, em `src/server/auth/session-cleanup.ts`, que o worker carrega sem `next/headers`) e, em cascata, as inscrições de avisos presas a elas; idempotente (Fase B, bloco 3: a função existia desde a Fase A sem agendamento, e a sessão de quem não voltava ficava para sempre) |
| coletar-metricas-contas | diário 04:10 | `dispatch-account-metrics` (fila `metrics`): um `sync-account-metrics` por conta do Instagram conectada, com o dia anterior em UTC (seção 27) |
| coletar-metricas-posts | diário 04:40 | `dispatch-post-metrics` (fila `metrics`): um `sync-post-metrics` por post publicado nos últimos 30 dias, até 200 (seção 27) |
| relatorios-mensais | dia 1, 09:00 | `send-monthly-reports` (fila `default`): para cada cliente ativo com conta social, abre o pedido do mês anterior com envio e enfileira um `generate-monthly-report` (fila `reports`); o job gera o PDF e manda o e-mail com o anexo (seção 28) |
| limpar-logs | diário 02:50 | `cleanup-logs`: apaga, em lotes de 1.000 (`FOR UPDATE SKIP LOCKED`), o log de publicação com mais de 90 dias, a auditoria com mais de 365 dias e os pedidos de PDF falhos com mais de 7 dias; contagens no log (seção 29) |
| batimento | a cada 5 min (e uma vez quando o worker sobe) | `heartbeat` (fila `system`): grava a linha `scheduler` de `system_heartbeats` e confere o worker parado (mais de 20 min), os jobs falhados desde a última contagem, os tokens do Instagram que vencem em menos de 3 dias e o disco do `STORAGE_PATH` (a partir de 90% usado, alerta `espaco_em_disco`, Fase 2); alerta só os owners, no máximo um por tipo a cada 12 h (seção 29) |
| galerias-rotina | de hora em hora (minuto 25) | `gallery-routines` (fila `default`): lembretes do prazo de escolha (3 dias antes, no dia a partir das 09:00 do cliente e 2 dias depois), aviso à equipe do prazo vencido, avisos de validade (7 dias e 1 dia antes), encerra as galerias vencidas, expira os .zip vencidos e reenfileira as prévias presas há mais de 15 min; pula com a lista da guarda de restauração pendente ou ilegível (seção 36) |
| galerias-limpeza | diário 03:40 | `gallery-cleanup` (fila `default`): prévias (prova e grade) das galerias encerradas há mais de 90 dias, trilha das galerias com mais de 365 dias (PIN errado e link bloqueado, 90), pastas de galeria sem registro e .zip sem pedido ativo; mesma regra da guarda (seção 36) |
| expirar-orcamentos | de hora em hora (minuto 7) | `expire-quotes` (fila `default`): vence o orçamento enviado cuja validade passou; batimento próprio na Saúde (seção 37) |
| lembrar-comercial | diário 12:20 (09:20 em Recife) | `remind-commercial` (fila `default`): lembretes do orçamento e do contrato e a limpeza dos desafios do código; batimento próprio (seção 37) |
| financeiro-diario | diário 09:17 (06:17 em Recife) | `run-finance-daily` (fila `default`): gera as parcelas do fee mensal, manda os avisos de reajuste e de fim, roda a rede de segurança da materialização dos orçamentos liberados e a conferência; grava o batimento `financeiro` (seção 38) |
| lembrar-cobrancas | diário 12:10 (09:10 em Recife) | `dispatch-finance-reminders` (fila `default`): a régua de lembretes por e-mail dos títulos a receber (3 dias antes, no dia, 3 e 10 dias depois), até 1.000 títulos por execução (seção 38) |

  Os agendadores das galerias, do comercial e do financeiro ficam fora de
  `INSTAGRAM_ROUTINES`: rodam com a publicação automática desligada (seção 34).
  Todos pulam (ou saem sem fazer nada) com a lista da guarda de restauração
  pendente ou ilegível e estão em `withoutClientText` (o resultado do job só
  leva contagens).

  O backup do banco **não** é agendador do worker: é o serviço `backup` do
  compose (`docker/backup.sh`, `pg_dump` diário às 02:30 UTC, 14 dias;
  seção 29).

- **Conexões Redis** (`src/server/jobs/queues.ts`): a compartilhada
  (`getRedis()`: rate limit, filas produtoras e health, no web e no worker)
  usa `maxRetriesPerRequest: 1`, `commandTimeout`/`connectTimeout` de 2 s,
  **sem fila offline e sem reenvio** (`enableOfflineQueue: false`,
  `autoResendUnfulfilledCommands: false`). Quem a usa espera a conexão
  ficar pronta por até 2 s sem mandar comando (`whenRedisReady`; o `enqueue`
  também espera a fila inicializar) e só então manda o comando. Com o Redis
  fora do ar, a Server Action responde 503 (`ServiceUnavailableError`) em
  até ~2 s em vez de ficar em "Enviando…", e **o que recebeu 503 não roda
  depois**: no ioredis o `commandTimeout` rejeita a promessa mas deixa o
  comando na fila offline ou na lista dos já escritos sem resposta, e os
  dois são reenviados na reconexão (o e-mail do convite sairia e a
  tentativa de login contaria mesmo com o 503). Exceção que não dá para
  evitar: Redis travado (não caído) que executa, ao destravar, o comando que
  já estava no socket. **E-mails e avisos depois do commit**
  (`MailOutbox.flush`, B-14) não respondem 503 — a ação já foi gravada —, mas
  também não esperam 2 s por job: vão juntos por `enqueueMany` (valida todos
  os payloads, espera a fila e a conexão **uma vez**, no mesmo prazo de 2 s,
  e manda um `addBulk` por fila; depois do primeiro 503 não tenta o resto).
  Com o Redis fora, a Server Action responde em ~2 s por mais destinatários
  e posts ("Aprovar todos" junta os avisos de todos os posts e envia uma vez,
  no fim); antes eram 2 s por e-mail e por push (~8 s numa decisão com
  equipe de quatro, ~24 s num "Aprovar todos" de três posts). O `flush`
  devolve quantos e-mails e avisos entraram e quantos não, e quem chama usa o
  número: as telas dizem que o e-mail não saiu (e o que fazer) em vez de "a
  caminho" ou "a equipe foi avisada" (seção 21). O e-mail que não entrou não
  volta sozinho: a linha em `notifications` fica, os links valem e
  "Reemitir" manda de novo; um outbox transacional no Postgres (a
  atomicidade da fila `database` do Laravel) fica como evolução. Comando direto na conexão compartilhada tem de
  esperar `whenRedisReady` antes (sem fila offline, é recusado na hora se
  ela não está pronta). Os Workers do BullMQ têm conexão própria
  (`createRedisConnection({ blocking: true })`, `maxRetriesPerRequest: null`,
  sem timeout de comando, reconexão com espera de 50 ms dobrando até 1 s mais
  0–99 ms, `workerReconnectDelay`, em vez do padrão do ioredis de até
  5 s + 0–200 ms). Ela é a conexão principal de cada Worker (o BullMQ a usa
  sem copiar) e leva a renovação do lock e a gravação do resultado; a
  bloqueante, de busca de jobs, é uma cópia (`duplicate()`) que o `close()`
  derruba logo no início. Toda conexão, fila e Worker tem ouvinte de
  `error` com log limitado (`throttledErrorReporter`: 1 a cada 30 s por
  origem ou fila, com a contagem dos suprimidos), em vez do "Unhandled error
  event" no stderr ou de dezenas de linhas por minuto durante a queda.
- **Encerramento do worker** (SIGTERM/SIGINT, `closeWorkers` em
  `src/worker/main.ts`): fecha os Workers esperando os jobs em andamento
  terminarem **e gravarem o resultado no Redis**. O processador não usa a
  conexão do Worker (chama API, grava no banco), então nunca é abandonado no
  meio por causa do Redis: morto entre o efeito externo e a gravação, o job
  rodaria de novo sem o estado gravado (e-mail duplicado, `media_publish`
  repetido). A gravação do resultado vai pela conexão do Worker, sem limite
  de tentativas: numa queda ela fica guardada e sai na reconexão, e o job
  termina `completed`, desde que o Redis volte dentro da espera descrita
  abaixo. Para isso o lock do job (que o Redis continua contando durante a
  queda; sem ele a gravação é recusada, `moveToFinished` devolve -2, e o job
  volta como travado) é dimensionado pelo prazo (`jobLockOptions`):
  `lockDuration` = `jobsTimeoutMs` + renovação (10 s) + folga (12 s) = 70 s,
  `lockRenewTime` = 10 s. O BullMQ renova a cada metade a um intervalo de
  renovação inteiro, então na queda o lock ainda vale pelo menos 60 s: cobre
  qualquer queda que comece no SIGTERM e termine dentro dos 48 s (mais a
  tentativa de reconexão seguinte, até 2,5 s), e uma que já tivesse começado
  até ~9 s antes (uma queda de mais de 60 s no total
  derruba o lock com ou sem encerramento, e o job volta como travado). Com o
  padrão do BullMQ (30 s renovado a cada 7,5–15 s) restavam só 15–30 s, e
  uma queda de ~30 s que terminava dentro do prazo perdia a gravação. Custo:
  o job de um worker morto sem encerrar (OOM, `kill -9`) volta como travado
  em até ~70 s mais a checagem seguinte (`stalledInterval`, 30 s), em vez de
  ~30–60 s. A espera só acaba antes do `close()` em três casos; nos dois
  últimos, se os processadores já pararam e só falta gravar com o Redis fora,
  o worker ainda espera o resultado da tentativa de reconexão seguinte (até
  2,5 s: a espera até ela, até 1,1 s, mais a tentativa, limitada a 1 s por
  `connectTimeout`), porque um Redis que voltou no fim da janela só é visto
  na tentativa seguinte; se ela dá certo, a gravação sai (até 2 s). Senão a
  conexão é derrubada (`disconnect()` rejeita o que estava guardado) e os
  Workers têm mais 2 s:
  - Redis fora e nenhum job em andamento (o `Worker` conta cada job do
    início do `processJob` até o resultado gravado): nada a gravar, sai na
    hora (o `close()` esperaria a volta do Redis por uma busca de job
    guardada). A contagem começa no `processJob`, não no `moveToActive`: um
    job de agendador ainda passa pelo `upsertJobScheduler` (mais uma ida ao
    Redis) antes; se o Redis cair nesse intervalo, o worker sai sem esperar
    e o job, cujo processador ainda não rodou, volta como travado e roda
    depois;
  - processadores já parados e Redis fora há 10 s (`reconnectGraceMs`): os
    jobs sem resultado gravado ficam ativos e voltam como travados (stalled)
    quando o Redis voltar, rodando de novo (idempotentes); com o
    `maxStalledCount` padrão (1), um job que já tinha travado antes falha de
    vez. A conexão do Worker tenta reconectar a cada ~1 s no máximo
    (`workerReconnectDelay`); com o backoff padrão do ioredis (até 5,2 s), um
    Redis que voltasse 3–4 s antes do fim da janela, depois de uns 6 s de
    queda, era perdido;
  - 48 s no total (`jobsTimeoutMs`, abaixo do tempo limite de 60 s): o que
    ainda roda é abandonado e volta da mesma forma (o `send-mail` tem prazo
    total de 40 s no SMTP, seção 8.1, para terminar antes disso). Cobre
    também o Redis travado (conexão "pronta" que não responde; aí não há
    tentativa de reconexão a esperar).
  Depois disso: até 2 s para os Workers soltarem, a conexão do Worker
  fechada com `QUIT` limitado a 2 s (pulado se já foi derrubada), as demais
  com `QUIT` limitado a 2 s quando prontas e `disconnect()` quando não
  (`closeRedisConnection`), e o pool do Postgres fechado com limite de 2 s
  (`dbCloseTimeoutMs`): o `pool.end()` só resolve quando toda conexão
  emprestada volta, e um processador abandonado no prazo que segura uma
  prenderia o encerramento até ele terminar (o processo sai e o Postgres
  desfaz o que ele não confirmou; o mesmo limite vale para um Postgres que
  não responde). Pior caso ~56,5 s (48 + 2,5 + 2 + 2 + 2). O tempo limite de 60 s (saída com 1) fica
  só como rede de segurança; o compose dá 90 s (`stop_grace_period`).
- **Duas rotas de saúde** (seção 29), públicas, fora do proxy de sessão e
  com `Cache-Control: no-store`:
  - **`/api/health/live`** — a verificação de vida do healthcheck do compose
    (timeout de 5 s) e do `webServer` do Playwright: `select 1` e `PING` em
    paralelo, cada um com até 1,5 s; 200 `{status:'ok'}` ou 503
    `{status:'degraded', checks:{database, redis}}` com
    `'ok'`/`'indisponível'`, sem detalhe de erro. **Não** olha o worker: com
    o worker parado o `web` continua "healthy" (sem reinício em laço e sem
    travar a subida do worker, que tem `depends_on: web: service_healthy`).
  - **`/api/health`** — a saúde completa, com a paridade do `/health` do
    Laravel: `{status, checked_at, checks: {database, storage_writable,
    cron_heartbeat, redis}}`, cada check `{ok, detail}` com detalhe curto
    (código ou nome do erro, nunca a mensagem), 200 "ok" ou 503 "degraded".
    Batimento com mais de 20 min (ou nenhum) derruba para 503: é o contrato
    do monitoramento externo (DEPLOY.md, seção 9.1).
- **Disparo à mão:** a CLI de manutenção (seção 31) enfileira os mesmos jobs
  que os agendadores (`system:healthcheck`, `reports:monthly`,
  `metrics:sync-accounts --dia`, `metrics:sync-posts`, `media:derivatives`) ou
  chama a rotina direto (`logs:cleanup`, `media:cleanup-temp`); o que o
  Laravel fazia pelo `schedule:run`/`queue:work` não tem equivalente (o worker
  é permanente) e a CLI diz isso.
- Motor de publicação: exatamente o desenho do Laravel (ver
  `../app/Jobs/Publishing`, `../app/Services/Publishing`, revisões da Fase 4):
  lock pessimista por UPDATE condicional, cota 50/24 h **lida** antes do
  container (sem reserva, como no Laravel: INSTAGRAM-374), container → status
  → publish, carrossel 2–10 itens em lotes, falha transitória x permanente,
  backoff 1m/5m/15m/1h/4h com a 6ª tentativa como última, reaproveitamento de
  container após falha transitória no publish, alerta acionável e
  notificação. Como ficou: seção 25.

## 7. Mídia

- Disco local em `STORAGE_PATH` (volume Docker `/data/storage`), interface
  `FileStorage` (`src/server/storage`) permitindo trocar por S3 depois. Todo
  caminho é relativo a `STORAGE_PATH` e passa por `resolveStoragePath`, que
  recusa `..`, absoluto de fora e pasta irmã com o mesmo prefixo (conferido
  pelo caminho relativo). Layout: `clients/<id>/midia/<ulid>-<nome-seguro>.<ext>`
  (original), `clients/<id>/derivados/<ulid>-thumb.webp` e `-preview.webp`,
  `clients/<id>/logo-<ulid>.webp` (logo do cliente) e `tmp/` (envios em
  andamento e temporários, limpos de hora em hora).
- Upload por route handler (`POST /api/midia/enviar?cliente=&pasta=`, um
  arquivo por requisição, corpo = o arquivo, nome em `X-Filename`), **fora do
  `matcher` do `src/proxy.ts`** (o proxy guardaria o corpo em memória e
  cortaria o que passasse de 3 MB). O corpo vai em stream para `tmp/` com
  teto de 100 MB (`Content-Length` acima → 413 sem ler; envio em partes →
  para de ler ao passar), calculando o SHA-256 no caminho. Destino,
  sessão, mesma origem e permissão são conferidos **antes** de ler o corpo.
  Depois: MIME real por assinatura (`file-type`) contra a allowlist
  (indefinido = recusado, nunca o tipo do navegador), dimensões (sharp, só o
  cabeçalho, já orientadas; vídeo pelo ffprobe, com a duração), imagem acima
  de 120 MP recusada, e numa transação travada por cliente + SHA-256 a
  duplicata (devolve a existente) ou o registro `pending` com o arquivo
  movido de `tmp/` para o lugar definitivo.
- Derivados no worker (job `generate-media-derivatives`, fila `default`):
  sharp com `limitInputPixels` para miniatura (320 px, q72) e preview
  (1080 px, q82) WebP; em vídeo, a partir de um quadro de capa tirado com o
  ffmpeg. A grade mostra "Processando…" até a miniatura chegar.
- Entrega autenticada por `/api/midia/[ulid]/{miniatura,preview,original}`
  com a policy (`view` na mídia; outro cliente → 403); `Cache-Control:
  private, no-cache` com `ETag` e `Last-Modified` (304 sem corpo quando nada
  mudou; sem sessão, a revalidação dá 401), `nosniff`, `Range` (206/416) para
  o vídeo. Divergência (revisão E3, SEG-MIDIA-CACHE-POS-LOGOUT): com o
  `max-age=3600` do Laravel, num aparelho compartilhado a mídia abria do cache
  por até 1 hora depois de "Sair"; agora o navegador revalida a cada uso
  (`tests/integration/media/delivery.test.ts` e o e2e
  `tests/e2e/cache-cabecalhos.spec.ts`). Mídia de
  cliente arquivado → 404 antes da policy (até para owner e admin), como a
  `/m/` abaixo; cliente excluído de vez leva a mídia junto (seção 30).
- Para a Meta: `/m/<token>.<ext>` com token HMAC (propósito `media-public`,
  `ulid` + MIME, vencimento no início da hora + 7 h: vale de 6 a 7 h e a
  mesma URL sai na reexecução do job dentro da hora), `Content-Type` exato,
  sem listagem, `X-Robots-Tag: noindex, nofollow, noarchive`, **sem cópia de
  arquivo**. Token adulterado → 404; vencido → 410. Origem nuvem
  (Drive/OneDrive, seção 26): baixa para `STORAGE_PATH/tmp/nuvem-<ulid>.bin`
  na hora de publicar (reaproveitado por 2 h) e a `/m/` serve dali; o
  temporário sai quando a publicação termina ou no `limpar-temporarios`.
- **Galerias (Fase 2, seção 36).** A foto da galeria é uma mídia da
  biblioteca; o envio direto é o mesmo `POST /api/midia/enviar` com
  `&galeria=<ulid>` (e `&papel=final` para as editadas), autorizado na galeria
  antes de ler o corpo e ligado à galeria depois de `storeUploadedMedia`
  (duplicata entra do mesmo jeito). Derivados próprios em
  `clients/<id>/galerias/<ulid da galeria>/{prova,grade}/<item>-<hash8>.webp` e o
  .zip em `…/zip/<pedido>.zip`; o logo da marca d'água em
  `agencia/marca-dagua/<sha256>.webp`. Entrega com sessão por
  `/api/galerias/itens/[ulid]/{grade,prova,arquivo}` (`private, no-cache` +
  ETag, `Range`) e, sem conta, por `/galeria/s/[pessoa]/midia|baixar|pacote/…`
  com o cookie da pessoa (prova e grade `private, max-age=600`; download
  `attachment`, `private, no-store`). **Mídia presa a item de galeria ainda não
  liberado** (como foto ou como editada) e fora de post não excluído responde
  404 em `/api/midia/[ulid]/*` para quem não é da agência
  (`isUnreleasedGalleryMedia`); excluir da biblioteca uma mídia que está numa
  galeria é recusado com o nome da galeria.
- Detalhes, decisões e diferenças do Laravel: seção 17.

## 8. E-mail, notificações e push

- nodemailer (SMTP do `.env`), envio sempre pela fila `mail`. Templates em JSX
  renderizados no servidor, com branding da agência. Mesmos eventos do Laravel
  (pedido de aprovação, decisão, prazo em 24 h, publicado, falhou, token
  expirando, convite, relatório mensal, conta de nuvem expirada, alerta de
  sistema).
- Notificações in-app na tabela `notifications` (forma do Laravel), só
  gravadas: o Laravel não tem tela que as mostre, e o webapp também não
  (seção 23).
- Web Push (pacote `web-push`, chaves VAPID opcionais no `.env`) para o PWA:
  aprovador recebe push de "post aguardando aprovação"; a equipe, as decisões
  e (Fase C) as falhas de publicação. Envio pelo job `send-push` na fila
  própria `push` (Fase E, 8.1; antes ia na `mail`); inscrição que responde
  404/410 é apagada (seção 23).
- Mensagem pronta de WhatsApp: link `wa.me` com texto pré-preenchido.

### 8.1 Como ficou (Fase A, passo 3)

- `src/server/mail/send.ts`: `sendMail(template, to, data)` valida os dados
  (zod do catálogo em `templates/definitions.ts`) e enfileira `send-mail` na
  fila `mail`. Template com segredo (link com token) usa
  `removeOnComplete/removeOnFail: true`: o job some do Redis ao terminar
  (AUTH-024). Testes trocam a fila por entrega imediata
  (`setMailDispatcher(deliverMail)`, `tests/helpers/mail.ts`). O e-mail que
  fala de um cliente leva no job o ULID dele (`clientUlid`, opção do
  `sendMail`/`MailOutbox.add`; o template declara `aboutClient` e o envio sem
  o marcador é recusado): é por ele que a exclusão LGPD tira o e-mail da fila
  (seção 30, revisão E3).
- `processor.ts` (registrado em `src/worker/processors.ts`): lê o branding
  salvo em Configurações (`settings` da agência: `agency.name`,
  `agency.primary_color`, `agency.support_email`; senão o `.env`), monta o
  HTML com `react-dom/server` e entrega pelo `transport.ts` (`MAIL_DRIVER`
  smtp | log | memory; o `log` nunca registra o corpo). **Prazos do SMTP**
  (`SMTP_TIMEOUTS`, B-15 e VS-01): 10 s para conectar (o nodemailer 10 conta
  o DNS e a saudação dentro desse prazo), 30 s para **cada** silêncio do
  servidor no meio do envio e **40 s para o envio inteiro**, em vez dos
  padrões do nodemailer (2 min e **10 min**, sem prazo total): um SMTP lento,
  mudo ou com a porta descartada por firewall prendia cada `send-mail` por
  minutos, e cinco envios presos ocupavam as 5 vagas da fila `mail` (que,
  até a Fase E, levava também os `send-push`; hoje eles têm a fila `push`,
  abaixo). O prazo de silêncio (`socketTimeout`) é de
  inatividade: limita cada pausa, não a conversa. Um servidor lento que
  responde cada passo (saudação, EHLO, MAIL, RCPT, DATA, fim da mensagem)
  pouco antes dos 30 s passaria de 3 min só com ele. Quem garante o teto é o
  **prazo total** (`SMTP_SEND_DEADLINE_MS`, VS-01): o transporte passa ao
  `sendMail` um `AbortSignal.timeout(40 s)`; ao estourar, o nodemailer
  encerra a conexão daquele envio e o envio falha com `SmtpDeadlineError`
  (código `ETIMEDOUT`, mensagem com o prazo e o que conferir). É um erro
  comum, não `UnrecoverableError`: o job `send-mail` falha pela regra das
  filas (`attempts: 1`, seção 6), sem nova tentativa automática, como uma
  falha de conexão. Os 40 s ficam abaixo dos 48 s que o encerramento do
  worker espera um job (seção 6): o envio termina (enviado ou falho) antes de
  ser abandonado e voltar como travado, que repetiria o e-mail. **Risco
  residual:** se o corte cai depois de o servidor receber o fim da mensagem e
  antes da resposta, o servidor pode ter aceitado o e-mail e o job fica
  falho mesmo assim (o nodemailer avisa que abortar não prova que o servidor
  não aceitou). Sem nova tentativa automática, o destinatário só recebe duas
  vezes se alguém mandar de novo à mão ("Reemitir", reenviar convite). É
  raro: exige um servidor que passe dos 40 s e responda o fim da mensagem
  justo depois do corte. `SMTP_CONNECTION_TIMEOUT_MS`,
  `SMTP_SOCKET_TIMEOUT_MS` e `SMTP_SEND_DEADLINE_MS` no `.env` encurtam (os
  testes usam SMTPs falsos, mudos ou lentos a cada passo, com prazos de
  milissegundos); os dois primeiros alongam até 15 s e 30 s e o total não
  passa de 40 s (`SMTP_TIMEOUT_LIMITS`); acima disso o `.env` é recusado na
  leitura. **O push tem fila própria** (`push`, concorrência 5; Fase E): antes
  o `send-push` dividia as 5 vagas da `mail`, e cinco envios presos num SMTP
  ruim seguravam os avisos no aparelho por até ~40 s cada. O job, a tentativa
  única e o envio depois do commit são os mesmos; o "Tentar de novo" da Saúde
  devolve o job falho à fila `push` (`tests/integration/notifications/push-queue.test.ts`:
  "o send-push entra na fila `push` (nunca na `mail`), que o worker escuta com
  5 vagas" e "o send-push que falha conta na Saúde do sistema e volta pela
  fila `push` no "Tentar de novo""). `render.tsx` só roda
  no worker e nos testes: `react-dom/server` não funciona na camada de
  Server Components — página e Server Action só chamam `sendMail`.
- **Marca de entregue** (passo D3a, seção 29): depois de entregar, o
  `send-mail` grava `{REDIS_PREFIX}:mail:delivered:{fila}:{id do job}:{criação}`
  (15 dias, mais que os 14 dias que o falho fica na lista; a criação do job,
  `timestamp`, que o `retry` e o travado mantêm, entra na chave para um id
  reaproveitado — fila apagada numa manutenção — não ser tomado por
  entregue) e, antes de
  entregar, confere a marca: o mesmo job reenfileirado pelo "Tentar de novo"
  depois de ter entregue (falhou só depois, ou o processo morreu entre a
  entrega e o resultado) termina sem mandar de novo
  (`{sent: 0, alreadyDelivered: true}`). Marca e conferência têm prazo e são
  de melhor esforço: com o Redis fora, entrega assim mesmo (o pior caso é o
  de antes, um e-mail repetido). O e-mail com link secreto (convite,
  redefinição, aprovação) sai da fila ao falhar (`removeOnFail: true`): não
  há o que reenfileirar; a falha vai para o ZSET
  `{REDIS_PREFIX}:mail:sensitive-failed` (`{template}:{id}:{criação}`, sem
  destinatário nem link, 15 dias), que o batimento conta à parte no alerta de
  jobs falhados, com o texto próprio (reenviar pela tela de origem; seção 29).
- Templates JSX com layout da agência (nome e cor): `password-reset` (no
  Laravel era o e-mail padrão em inglês) e `user-invited` (validade no fuso
  do cliente do convite ou da agência). O passo D1 acrescentou
  `approval-requested`, `approval-deadline` (os dois com segredo: o job some
  do Redis ao terminar) e `approval-decided` (seção 21). O passo D3
  acrescentou os sete das Fases C e D (`post-published`,
  `post-publish-failed`, `post-rescheduled-by-quota`, `social-account-expired`,
  `cloud-connection-expired`, `monthly-report-ready` com o PDF anexo,
  `system-alert`), as funções `notify*` que os disparam e o Web Push
  (seção 23). O layout ganhou o rodapé "© {ano} {agência}." e o link para o
  `APP_URL` (`MailFrameContext`, montado pelo `renderMail`); a mensagem
  aceita anexos (`MailMessage.attachments`, caminho no `STORAGE_PATH`
  conferido na entrega).

## 9. Relatórios

- PDF white-label: página HTML montada no servidor (sem JavaScript, sem rede,
  imagens em `data:`) e impressa em A4 pelo Chromium do sistema via
  `playwright-core`, no worker (fila `reports`, um por vez), gerado sob demanda
  ("Gerar PDF") ou no envio do dia 1. Como ficou: seção 28. CSV com BOM e `;`
  (passo D1, seção 27).
- Métricas: mesma coleta tolerante ao catálogo da Meta (código 100 → conjunto
  menor), "indisponível" quando a API não informa. Coleta, resumo, painéis e
  CSV: seção 27.

## 10. Segurança

- `proxy.ts` (Next 16) aplica CSP com nonce (`script-src 'nonce-…'
  'strict-dynamic'`), `frame-src` só para o Google Picker, `form-action`
  restrito aos provedores OAuth, HSTS, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: SAMEORIGIN`.
- **Cabeçalhos só do proxy, em toda resposta do matcher** (decisão do passo E2
  da revisão; CLIENTES-081, CLIENTES-285): o `proxy.ts` grava a CSP, os
  cabeçalhos fixos e (em HTTPS) o HSTS em toda resposta que passa por ele —
  inclusive o 404 de URL inexistente e os redirecionamentos para o login e
  para `/primeiro-acesso` (no Laravel, o 404 sem rota, o redirecionamento do
  instalador e o da conta desativada saíam sem eles; aqui é melhoria). O Next
  só acrescenta um cabeçalho do route handler que o proxy ainda não gravou,
  então uma CSP ou um `Referrer-Policy` próprio da rota nunca chega ao
  navegador (no Laravel, a CSP já definida pela resposta vencia a do
  middleware, CLIENTES-081: divergência aceita, aqui vence sempre a do proxy).
  Nenhum route handler declara o HSTS. A página avulsa
  (`src/server/lib/standalone-page.ts`) declara os próprios cabeçalhos
  (`STANDALONE_PAGE_HEADERS`: CSP `default-src 'none'; style-src
  'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors
  'none'`, `nosniff` e `Referrer-Policy: no-referrer`): quando o proxy roda,
  os dele vencem (o Next só acrescenta o que falta); onde o proxy não passa —
  as requisições de prefetch, que qualquer cliente pode mandar com
  `next-router-prefetch` ou `purpose: prefetch` —, valem os da página (revisão
  E3, E2-PREFETCH-CABECALHOS; e2e `tests/e2e/cache-cabecalhos.spec.ts`:
  "página avulsa de route handler com o proxy pulado (purpose: prefetch,
  next-router-prefetch): 403 do callback OAuth e 404 do backup saem com a CSP
  "none", nosniff e no-referrer próprios; sem esses cabeçalhos, valem os do
  proxy (revisão E3)"). Os redirecionamentos de download e de OAuth seguem
  sem cabeçalho próprio (não têm corpo; PENDENCIAS, "Melhorias depois da
  troca"). Vários route handlers
  (downloads de CSV, PDF, backup e exportação LGPD, entrega de mídia e de
  logo, respostas JSON da API) repetem só o `X-Content-Type-Options:
  nosniff`, de reforço: dentro do matcher o Next descarta a cópia (o proxy já
  o gravou), e ela vale onde o proxy não passa (o `api/midia/enviar`, fora do
  matcher). Ficam fora do matcher, sem os cabeçalhos:
  `_next/static` e `_next/image` (arquivos versionados), `api/midia/enviar`
  e `api/anexos/enviar` (os envios em stream; a resposta é JSON; o segundo
  desde a Fase 3, seção 35) e as requisições de prefetch do roteador. Testes: `tests/integration/shell/proxy.test.ts` ("com a tabela de
  usuários vazia, toda página vai para /primeiro-acesso, com os cabeçalhos de
  segurança no redirecionamento (AUTH-105, CLIENTES-285)") e o e2e
  `layout.spec.ts` ("cabeçalhos de segurança em toda resposta: 404
  inexistente, redirecionamento para o login e página avulsa de route handler
  (CLIENTES-081, CLIENTES-285)").
- **Páginas e arquivos por token** (Fase 2; seções 35 e 36): todo caminho de
  `PUBLIC_TOKEN_PREFIXES` (`/galeria/`, inclusive `/galeria/s/…`; desde a Fase 3,
  `/orcamento/`, `/contrato/` e `/verificar/`; desde a Fase 4, `/pagar/`) recebe do
  proxy, além dos cabeçalhos de sempre, `Referrer-Policy: no-referrer`,
  `X-Robots-Tag: noindex, nofollow, noarchive`, `X-Frame-Options: DENY` e
  `frame-ancestors 'none'` na CSP (`publicTokenHeaders`); o proxy não grava
  `Cache-Control` ali (a página sai `no-store` e a prova da galeria precisa de
  `private, max-age=600`). O regex do log do Caddy apaga todo o caminho depois
  de `/galeria/`. O token do link é de 64 caracteres, guardado como SHA-256
  (e, só nas galerias, também cifrado para reenviar); o PIN da galeria é
  cifrado, conferido em tempo constante, limitado por pessoa e por IP e trava o
  link depois de 10 erros seguidos; o cookie do visitante é assinado, `HttpOnly`,
  `SameSite=Lax` e `Path=/galeria`, e cai quando o link é reemitido ou o PIN
  trocado. `pin`, `encrypted` e `token_hash` estão no `redact` do logger.
- Rate limit em login, link mágico, webhooks e nos links públicos das galerias
  (`galleryPage`, `galleryEnter`, `galleryPin`, `galleryPinIp`,
  `galleryAction`, `gallerySubmit`, `galleryDownload`, `galleryZip`; seção 36)
  e da cobrança (`chargePageIp`, `chargePagePerLink`, `chargePayerNotice`,
  `chargePayerNoticeIp`, `chargeEmail`; seção 38).
- **Financeiro (Fase 4, seção 38):** o link `/pagar/<token>` guarda só o
  SHA-256 do token (64 caracteres), vale até 60 dias depois do vencimento e a
  página nunca traz o token no HTML (só os links de download do próprio título,
  que são o mesmo endereço); trocar a chave Pix exige a senha de quem troca
  (limite `financePixKey`, 5 tentativas em 15 min) e avisa todos os owners por
  e-mail, com a chave mascarada no histórico; `brcode`, `pix_key` e
  `boleto_line` estão no `SENSITIVE_KEYS` do logger; o CSV para o contador passa
  toda célula de texto por `csvText` (apóstrofo antes de `=`, `+`, `-`, `@`, das
  formas de largura total, tabulação e quebra de linha) e sai `private,
  no-store`, `nosniff` e como anexo; os arquivos do financeiro saem pela policy
  (`/api/financeiro/arquivos/[ulid]`), pelo link (só os visíveis; o resto é 404)
  ou pelo portal (só os visíveis do próprio título), sempre como anexo
  `private, no-store`.
- Webhook do Instagram valida assinatura HMAC (`X-Hub-Signature-256`).
- LGPD: exportação em zip (em stream, sem segredo nenhum: nem a coluna cifrada
  sai) e exclusão definitiva por cliente (transação primeiro, arquivos depois do
  commit, varredura de hora em hora), retenção de logs, consentimento
  registrado na conexão de contas — seção 30. Todo caminho de arquivo da
  exportação abre por `openForRead` (pasta real dentro de `STORAGE_PATH`,
  `O_NOFOLLOW`: link simbólico para fora não entra) e o nome de cada entrada
  do zip é montado pelo ULID conferido (sem zip-slip); apagar é idempotente
  (`remove`/`removeTree`: ENOENT não é erro, link simbólico sai sem seguir).
  Mídia, `/m/<token>`, logo, PDF, seletores, link mágico e portal de cliente
  arquivado ou excluído respondem 404.
- **Erro do banco nunca leva os valores da consulta ao log** (Fase B, bloco
  3, pendência do D3): o `DrizzleQueryError` traz os parâmetros em `params`,
  na mensagem ("Failed query: …\nparams: …") e no `stack`, e o erro do pg traz
  em `detail` o valor que violou a chave e, na mensagem, o literal recusado —
  hash de token, endereço de push com a credencial, chave `auth`, e-mail.
  `src/server/lib/db-errors.ts` reconhece os dois e deixa só mensagem (sem
  nenhum trecho entre aspas, salvo os nomes que o próprio erro declara —
  constraint, tabela, coluna, esquema, tipo —: o Postgres põe o valor no fim,
  no meio, como em `value "…" is out of range` e `relation "…" does not
  exist` de um cast para regclass, e não escapa as aspas de dentro dele, então
  sai tudo do primeiro ao último `"` que sobrar), código, gravidade,
  constraint, tabela, coluna, esquema, rotina e o SQL com os marcadores
  `$1…`; os parâmetros viram `[REDACTED] (n)`. Vale
  em todo caminho: o logger (`err`, erro como primeiro argumento, aninhado
  em objeto, lista ou `cause`, e os campos de `child(...)`, que o pino não
  passava pelo formatador), o stderr do Next (o `register()` de
  `src/instrumentation.ts` limpa no próprio objeto os erros do banco que o
  Next imprime com `console.error` quando uma página ou ação não trata o
  erro) e o Redis do BullMQ (o worker limpa o erro antes de o BullMQ gravar
  `failedReason` e `stacktrace`). Testes em `tests/unit/lib/logger.test.ts` e
  `tests/integration/db/db-error-redaction.test.ts` (erro real de chave
  duplicada).

## 11. Testes e CI

- Vitest com Postgres e Redis reais. `tests/helpers/db.ts`: no setup global
  aplica as migrations num banco-modelo; cada worker do Vitest usa um banco
  clonado do modelo; `resetDb()` trunca as tabelas entre testes.
- Fetch para APIs externas interceptado com undici `MockAgent` usando as
  fixtures reais. Nenhum teste fala com a internet.
- Playwright e2e (projeto mobile 390 px e desktop) para os fluxos críticos:
  login, compor post, aprovar por link mágico no celular, publicar (com API
  falsa), relatório.
- GitHub Actions (`.github/workflows/webapp.yml`), job `checks`: migrations
  em dia com o schema (`drizzle-kit check` passa e `drizzle-kit generate`
  não pode gerar nada novo),
  typecheck, lint, migrations e seed (duas vezes), ffmpeg/ffprobe instalados
  pelo apt (os testes de vídeo **falham** no CI sem eles, em vez de pular:
  `tests/helpers/ffmpeg.ts` só pula fora do CI), test com serviços postgres
  e redis, build, e2e (sobre o standalone copiado para fora da árvore do
  projeto; Chromium instalado pelo `playwright install`,
  relatório anexado quando falha) e build do worker — os mesmos comandos do
  README. Job `docker`, em paralelo: sintaxe de `docker/*.sh`, `docker compose
  config` com o `.env.example` (a recusa sem `POSTGRES_PASSWORD`, rotação de
  log em todos os serviços, `APP_URL` https de `APP_DOMAIN` e `MAIL_DRIVER`
  smtp em web e worker; o `caddy` pelo `docker/caddy-start.sh` com `SITE_HOSTS`), Caddyfile
  válido (sem o script e pelo script, em `validate` e `adapt`, com a lista `host` conferida nos
  cenários de domínios do site, seção 33) e logs do Caddy sem segredos
  (`scripts/check-caddy-logs.sh`, que sobe o Caddy pelo script), build da imagem, Chromium (lançado pelo
  playwright-core como o usuário node), ffmpeg/ffprobe e fontes Noto na
  imagem, código só leitura para o usuário node (graváveis só o cache do
  Next e `/data/*`), todo `import("pacote")` literal dos chunks do servidor
  resolvendo dentro de `/app/web` (`scripts/check-runtime-imports.mjs`; ver
  E2E na seção 15), `web` subindo com as migrations e
  respondendo `/api/health/live` (e o `/api/health` com 503 antes do worker;
  imprimindo o link de primeiro acesso) e
  `worker` subindo e saindo com código 0 no SIGTERM. O workflow também roda
  quando mudam os enums do Laravel (`app/Support/Enums`,
  `InvalidStateTransition.php`, `config/agency.php`), lidos pelo teste de
  paridade.
- **Documentação conferida:** `tests/unit/docs/` roda no `npm test` (projeto
  unit) e confere as listas de paridade (`paridade-consistencia.test.ts`) e o
  DEPLOY.md e o MANUAL.md contra o código (`implantacao-manual.test.ts`, seção
  32), inclusive a tag do Caddy no workflow do CI.

## 12. Deploy na VPS

- `docker-compose.yml`: `caddy` (HTTPS automático), `web` (Next standalone),
  `worker`, `postgres`, `redis`, `backup` (pg_dump diário, 14 dias).
- **Healthcheck do `web`:** `/api/health/live` (Postgres e Redis), não o
  `/api/health`: o batimento do worker velho não pode deixar o `web`
  "unhealthy" — o Docker o reiniciaria em laço e o `worker`, que espera o
  `web` ficar saudável, não subiria para bater. O worker parado aparece no
  `/api/health` (503) e em Configurações → Saúde do sistema (seção 29); o CI
  sobe a imagem, espera o `/api/health/live` e confere que o `/api/health`
  responde 503 com `cron_heartbeat` "nunca executado" antes do worker.
- **Backups:** o volume `backups` é gravado pelo serviço `backup`
  (`/backups`) e montado **só leitura** no `web` (`BACKUP_PATH=/data/backups`),
  que só lista e entrega (seção 29). O backup cobre só o banco: a mídia e os
  PDFs ficam no volume `storage`, cujo backup está no DEPLOY.md (8.2: `tar` do volume
  `recjota_storage` pelo GNU tar da imagem `postgres:16`, com `--exclude=./manutencao` — a lista
  do `posts:before-restore`, seção 32; 8.3: cópia semanal cifrada com `gpg` para fora
  da VPS; 8.5 e 8.6: restaurar, com o mesmo `--exclude`, e testar a restauração todo mês).
- Volumes: `pgdata`, `redisdata`, `storage`, `backups`, `caddy_data`, `caddy_config`.
- `docker/entrypoint.sh` faz o `web` e o `worker` esperarem o banco com o papel do app
  (`migrate.js --wait-only`, que também espera o papel ser criado e confere que ele lê as
  tabelas) — só para os serviços (`node server.js` e `node worker.js`). As migrations rodam no
  serviço `migrate` do compose (`migrate.js --wait`, `restart: "no"`), do qual o `web` depende
  com `service_completed_successfully`: só ele recebe a conexão do dono (revisão do papel de
  runtime, AUD-03). Os comandos de manutenção (`cli.js`, `import-laravel.js`) passam direto:
  cada um diz o que fazer com o banco fora, e `docker compose run --rm --no-deps migrate`
  aplica as migrations sem subir o site (seção 32, sexta rodada).
- **Imagem** (`Dockerfile`): base `node:22-trixie-slim` em todos os estágios,
  com o Debian fixado de propósito (`ARG DEBIAN_RELEASE=trixie`): a tag
  flutuante `node:22-slim` troca de Debian sem aviso, mudando os pacotes apt
  (`chromium`, `fonts-noto-*`, `fonts-liberation`) e o Chromium do
  playwright-core. trixie é a stable; bookworm virou oldstable, e o chromium
  deixa de receber correções de segurança na oldstable. O código (standalone,
  `worker/dist`, `worker/node_modules`, migrations) fica com dono root e só
  leitura para o usuário `node`; graváveis só `/app/web/.next/cache` e
  `/data/*` (sem ISR no projeto: se uma página passar a usar `revalidate`,
  reveja, porque o Next grava as páginas revalidadas em `.next/server`).
- **Compose:** `APP_URL` = `https://${APP_DOMAIN}` e `MAIL_DRIVER` padrão
  `smtp` no bloco comum de web e worker (o `.env` só vale fora do Docker);
  `POSTGRES_PASSWORD` vazio no `.env.example`, para o `:?` do compose barrar
  a subida até a senha ser definida. Em produção, `env.ts` recusa
  `MAIL_DRIVER=memory` e `APP_URL` com http fora de loopback, e o start do
  worker e do migrate avisa no log sobre `APP_URL` de loopback e
  `MAIL_DRIVER=log`.
- **Logs com rotação** em todos os serviços (âncora `x-logging`: driver
  `local`, 5 arquivos de 20 MB por container): sem isso o json-file padrão
  cresce sem limite (o Caddy grava uma linha por requisição) e o disco da
  VPS, onde também fica o volume do Postgres, enche. O DEPLOY.md (2.5) também
  põe a rotação global no `/etc/docker/daemon.json` com
  `{"log-driver":"local","log-opts":{"max-size":"20m","max-file":"5"}}` e
  `systemctl restart docker` (só vale para containers criados depois); o
  compose continua sendo a fonte de verdade, e mudar `logging` recria os
  containers no próximo `docker compose up -d`. **Logs do Caddy sem
  segredos** (snippet `log_sem_segredos`, aplicado ao log de acesso e ao
  `log default`, por onde saem os logs de erro das requisições, ex.: 502
  com o `web` reiniciando, que também levam a requisição inteira): o
  caminho das rotas com token de uso único (`/redefinir-senha/`,
  `/convite/`, `/aprovar/`, `/aprovar/lote/`, `/m/`) e dos links públicos
  por token (`/galeria/`, inclusive `/galeria/s/…`; ESPEC-FASES-2-4, A.4) vira
  `/<rota>/[REDACTED]` sem a query; a query de `/api/*` (`code`/`state` do
  OAuth, `hub.verify_token` do webhook) e do `/primeiro-acesso` (chave de
  instalação) vira `?[REDACTED]`; e **nenhum cabeçalho** vai para o log,
  nem da requisição nem da resposta (`request>headers delete`,
  `resp_headers delete`): é lista de permissão, não de bloqueio, porque
  vários cabeçalhos levam a URL da página com o token — o `Referer` (com
  `Referrer-Policy: strict-origin-when-cross-origin` o navegador manda a
  URL inteira nas requisições ao próprio site), o `Next-Router-State-Tree`
  (árvore do roteador com o valor de `[token]`) e o `Next-Url` que o Next
  manda no envio dos formulários por Server Action e na navegação RSC — e o
  `Location` da resposta leva o `state` do OAuth. Só o User-Agent entra, à
  parte, no campo `user_agent` (`log_append`). O CI roda `caddy validate`
  e `scripts/check-caddy-logs.sh`, que sobe o Caddy de verdade (sem web,
  para a página de manutenção do `handle_errors`, com o status 503, o HTML e
  o motivo no campo `upstream_error` do log de acesso — seção 15, "Web fora
  do ar" —, e depois com um web falso que responde com
  cabeçalhos sensíveis), faz as requisições, inclusive um POST de Server
  Action e um GET `?_rsc=1` com esses cabeçalhos, e falha se algum segredo
  ou cabeçalho aparecer no log. O logger da
  aplicação faz o mesmo nas strings (`sanitizeString`, inclusive `chave=`).
- **CLIs na imagem:** `dist/cli.js` (manutenção), `dist/import-laravel.js`
  (importação do Laravel) e `dist/create-owner.js`, no bundle do worker, rodam
  com o papel do app: `docker compose run --rm --no-deps worker node
  /app/worker/dist/<script>.js …` ou `docker compose exec worker …`. O
  `dist/migrate.js` roda só pelo serviço `migrate` (`docker compose run --rm
  --no-deps migrate`, ou a cada `docker compose up -d`), o único que recebe a
  conexão do dono: no `worker` e no `web`, `MIGRATION_DATABASE_URL` e
  `POSTGRES_PASSWORD` vêm vazias e o `migrate.js` recusaria as migrations
  (`migrateWithoutOwner`, `src/server/db/access-errors.ts`). O job
  `docker` do CI roda a ajuda das duas primeiras na imagem e confere os códigos
  de saída (sem equivalente = 3; importador sem `LARAVEL_*` = 1).
- **Caddy fixado em `caddy:2.11.9`** (compose, CI e `scripts/check-caddy-logs.sh`, a mesma tag
  exata): o Caddyfile foi conferido contra o código do Caddy 2.11.9 (seção 32). A versão
  mínima é a **2.11.5**: `write_idle` e `read_body_idle` não existem da 2.11.0 à 2.11.4 (o
  Caddyfile é recusado com "unrecognized timeouts option" e o Caddy não sobe), e a tag
  flutuante `caddy:2.11` em cache numa VPS ou num espelho podia ser uma dessas. Sem prazo total
  de resposta e sem buffer: a exportação .zip (seção 30) e a mídia de `/m/<token>` saem sem
  `Content-Length`, e o Caddy repassa cada pedaço na hora; só cai a conexão parada por 1 min
  (`servers { timeouts { write_idle 1m read_body_idle 1m } }`, recomeçados a cada escrita ou
  leitura, sem taxa mínima). Trocar de versão pede conferir o Caddyfile de novo; o teste
  `tests/unit/docs/implantacao-manual.test.ts` recusa tags diferentes, tag sem a versão exata
  (`x.y.z`) ou abaixo da 2.11.5, `response_buffers`, `flush_interval`, e no bloco `timeouts`
  qualquer coisa além de `write_idle`, `read_body_idle`, `read_header` e `idle` com uma duração
  só.
- **Revisão E3 (infraestrutura):**
  - *Envio lento cortado em 300 s* (INFRA-UPLOAD-LENTO-408): o Node 22 corta pelo
    `requestTimeout` (300 s) o envio que ainda está chegando, e o Next standalone não tem opção
    para mudar isso. O preload `docker/http-timeouts.cjs`, carregado na imagem por
    `ENV NODE_OPTIONS="--require /app/web/http-timeouts.cjs"`, põe `requestTimeout = 0` em todo
    `http`/`https.createServer`; o `headersTimeout` de 60 s e o `read_body_idle 1m` do Caddy
    continuam protegendo contra cliente parado (`tests/unit/infra/http-timeouts.test.ts`: "com o
    preload, o mesmo envio lento chega inteiro (200 com os 30 KB); o headersTimeout continua"); o
    CI confere na imagem construída.
  - *Parada do `web`* (OPS-WEB-PRAZO-PARADA): `stop_grace_period: 60s` (o worker continua com
    90 s); quem envia arquivo durante a atualização perde o envio, por isso o DEPLOY 10.3 manda
    atualizar fora do horário de uso da agência.
  - *`$`, `#` e espaço no `.env`* (INFRA-ENV-CIFRAO): o `docker compose` interpola o `.env`; valor
    com esses caracteres vai entre aspas simples (`.env.example` e DEPLOY §4, com o aviso
    "variable is not set" na tabela da seção 12).
  - *`.env` inválido* (OPS-MIGRATE-MSG-ENV): com `EnvValidationError`, o `migrate.js` sai com 1 e a
    linha fatal "Configuração de ambiente inválida (.env): VAR: … Como corrigir: …", sem valores e
    sem mandar conferir o banco; o `web` fica em `Restarting` (DEPLOY 5.1 e seção 12;
    `tests/integration/cli/bundle.test.ts`: "migrate.js com o .env inválido (APP_KEY ausente em
    produção): sai com 1 e a linha fatal diz a variável e como corrigir, sem mandar conferir o
    banco").
- `docs/DEPLOY.md` (passo D4b, seção 32): o guia para quem não programa — requisitos, servidor
  (usuário sem root, ufw, atualizações, Docker oficial, rotação de logs, UTC), código e imagem,
  o `.env` variável por variável, primeira subida, o dia da troca com o importador, Caddy,
  backups, monitoramento, operação (CLI, atualizar, reiniciar, disco, certificados), o roteiro
  com as APIs reais e a solução de problemas. Conferido contra o código por
  `tests/unit/docs/implantacao-manual.test.ts`.

## 13. Fases

| Fase | Escopo |
|---|---|
| A — Fundação | projeto, ferramentas, banco completo, auth, autorização/tenancy, shells de UI, testes, CI, Docker |
| B — Núcleo | clientes, usuários/convites, mídia, posts/composer, calendário, tarefas, campanhas, briefings, aprovação/portal/link mágico, comentários, notificações |
| C — Integrações | Instagram (OAuth, tokens, motor de publicação, webhook, saúde), Drive/OneDrive |
| D — Operação | métricas, relatórios, configurações/saúde, auditoria, LGPD, backup, importador do Laravel, deploy |
| E — Revisão | revisão multilente, e2e completos, documentação final |

**Fases A a D concluídas.** A Fase D terminou no passo D4b (seção 32: `docs/DEPLOY.md`,
`docs/MANUAL.md` e os testes da documentação); o que só se confere com as contas reais vai para
o dia da troca (roteiro da seção 11 do DEPLOY.md); a Fase E (revisão) fechou o resto.

Pendências já conhecidas, com a fase de destino: `docs/PENDENCIAS.md`.

**Produto (depois da troca do Laravel).** A Fase 1 (modo organizador, seção 34), a **Fase 2
(galerias de prova e entrega, seções 35 e 36), a Fase 3 (comercial, seção 37) e a Fase 4
(financeiro, seção 38) estão concluídas**, conforme `docs/ESPEC-FASES-2-4.md`; o que ficou para
depois está em `docs/PENDENCIAS.md`.

## 14. Dependências

Registrar aqui toda dependência adicionada e o porquê. Todas foram instaladas
de uma vez na Fase A (versões atuais do registro em 2026-12), para que passos
paralelos não disputem o `package.json`. Versão = a instalada (faixa `^`).
A Fase 2 (galerias, seção 36) não acrescentou nenhuma: usa o sharp e o
archiver que já estavam. A Fase 3 (comercial, seção 37) também não: o PDF usa o
`playwright-core` e as fontes `@fontsource-variable` que já estavam, e o anexo
do aceite usa o `file-type`. A Fase 4 acrescentou uma, o `uqr` (passo F4-6,
decisão F-D8), com versão exata no `package.json` (motivo na tabela abaixo; o
uso, na seção 38, "Cobrança").

### Execução (dependencies)

| Pacote | Versão | Por quê |
|---|---|---|
| next | 16.4 | Framework web: App Router, Server Components, Server Actions, Route Handlers, saída `standalone` para o Docker |
| react, react-dom | 19.3 | UI (exigidos pelo Next 16) |
| drizzle-orm | 0.45 | ORM/consultas tipadas sobre o Postgres (`drizzle-orm/node-postgres`) e migrator usado no start do container e nos testes |
| pg | 8.23 | Driver do Postgres (pool do node-postgres) |
| zod | 4.6 | Validação de toda entrada externa, do `.env` e dos payloads de job |
| @node-rs/argon2 | 2.2 | Hash de senha argon2id (binário nativo pré-compilado, sem node-gyp) |
| @node-rs/bcrypt | 2.0.0 | Verificar o hash bcrypt (`$2y$12$`) das senhas importadas do Laravel no login, antes de regravar em argon2id (passo D4a, seção 4.1). Mesma família do `@node-rs/argon2` (binário nativo pré-compilado, sem node-gyp nem extensão do sistema); fora do bundle (`serverExternalPackages` e `EXTERNAL_PACKAGES`), conferido no standalone pelo e2e do login e no worker pelo bundle |
| bullmq | 6.7 | Filas e agendadores (`upsertJobScheduler`) do worker |
| ioredis | 6.1 | Cliente Redis (conexão do BullMQ, rate limit) — o mesmo que o BullMQ usa (deduplicado) |
| pino | 10.4 | Log estruturado em JSON com `redact` de segredos |
| sharp | 0.35 | Miniaturas e previews WebP de imagem; na Fase 2, também a prova com marca d'água e a grade das galerias (seção 36) |
| file-type | 22.3 | Detecção do MIME real do upload pela assinatura do arquivo |
| nodemailer | 10.6 | Envio de e-mail por SMTP (fila `mail`) |
| web-push | 4.0 | Notificações Web Push (VAPID) do PWA: o worker monta a requisição cifrada (`generateRequestDetails`) e a manda pelo `fetch`; só o worker o carrega, empacotado em `dist/worker.js` (seção 23) |
| date-fns, @date-fns/tz | 4.4 / 1.5 | Formatação em pt-BR e conversão de fuso (`TZDate`) em `src/server/lib/dates.ts` |
| ulid | 3.0 | Chave pública das entidades (ULID monotônico) |
| server-only | 0.0.1 | Impede que módulos de `src/server` entrem em componente cliente (no worker e nos testes vira módulo vazio) |
| clsx, tailwind-merge | 2.1 / 3.7 | Composição de classes Tailwind nos componentes de UI |
| lucide-react | 1.84 | Ícones |
| @radix-ui/react-dialog, -dropdown-menu, -popover, -tabs, -tooltip | 1.x / 2.x | Primitivos acessíveis (foco, teclado, ARIA) para Dialog, menus, popovers, abas e dicas |
| @dnd-kit/core, @dnd-kit/sortable | 6.3 / 10.0 | Arrastar e soltar (calendário, ordem do carrossel, kanban de tarefas) |
| playwright-core | 1.65 | PDF dos relatórios com o Chromium do sistema (sem baixar navegador) |
| mysql2 | 3.26 | Leitura do MySQL do Laravel no importador (`src/server/modules/import/mysql-source.ts`, `dist/import-laravel.js`; seção 31) |
| archiver | 8.0 | Zip da exportação LGPD e, na Fase 2, o .zip das fotos liberadas das galerias (as duas pelas funções de `src/server/lib/zip-stream.ts`) |
| @fontsource-variable/inter, /inter-tight, /jetbrains-mono | 5.3 | Fontes da identidade RecJota (seção 33) servidas pelo próprio app: o CSS e os `.woff2` entram no build do Next, sem Google Fonts em runtime (a CSP `font-src 'self'` bloquearia); no PDF do comercial, os mesmos `.woff2` vão embutidos em `data:` (`src/server/documents/fonts.ts`, seção 35) |
| uqr | 0.1.3 (exata) | Matriz do QR Code do Pix na cobrança (`src/server/modules/finance/pix-qr.ts`, passo F4-6; ESPEC-FASES-2-4, H, decisão F-D8). MIT, sem dependências, ESM puro (~20 KB); só a função `encode` no servidor, e o SVG é montado à mão (o `renderSVG` do pacote não deixa pôr `role`, `aria-label` e o fundo branco fixo). Nada vai para o navegador |

### Desenvolvimento (devDependencies)

| Pacote | Versão | Por quê |
|---|---|---|
| typescript | 7.0 | Checagem de tipos (`npm run typecheck`, `next build`). É a versão estável atual (compilador nativo); `tsc` e o build do Next 16.4 funcionam com ela |
| @types/node | 22.20 | Tipos do Node **22** (o runtime de produção); fixado na linha 22 de propósito, não na mais nova |
| @types/react, @types/react-dom, @types/pg, @types/nodemailer, @types/web-push, @types/archiver | — | Tipos dos pacotes que não trazem os seus |
| tailwindcss, @tailwindcss/postcss, postcss | 4.3 / 4.3 / 8.5 | Tailwind CSS 4 via PostCSS (Next) |
| drizzle-kit | 0.31 | Gera as migrations SQL em `drizzle/` a partir do schema (`npm run db:generate`) |
| vitest, @vitest/coverage-v8 | 5.1 | Testes unitários e de integração (Postgres e Redis reais) e cobertura |
| undici | 8.14 | `MockAgent` para interceptar o `fetch` global nos testes de integrações (`tests/helpers/http.ts`); só testes |
| @playwright/test | 1.65 | E2E em celular (390 px) e desktop (`playwright.config.ts`) |
| @biomejs/biome | 2.6 | Lint e formatação (`npm run lint`, `npm run format`) |
| tsx | 4.23 | Executa TypeScript direto no desenvolvimento (worker, scripts de CLI) |
| esbuild | 0.28 | Empacota worker, migrate, create-owner, a CLI de manutenção e o importador do Laravel em `dist/` para a imagem (`npm run worker:build`), com os pacotes nativos como `external` |

### Decisões de ferramenta

- `server-only` lança erro fora do Next. No worker e nos scripts (tsx) o hook
  `scripts/server-only-hook.mjs` o troca por um módulo vazio; no bundle do
  esbuild um plugin faz o mesmo; no Vitest, um alias (`tests/helpers/server-only.ts`).
- Pacotes nativos ou que leem arquivos próprios em tempo de execução ficam
  fora do bundle: `serverExternalPackages` no `next.config.ts` (sharp,
  @node-rs/argon2, @node-rs/bcrypt, pg, bullmq, ioredis, playwright-core,
  pino) e `EXTERNAL_PACKAGES` em `scripts/build-worker.mjs` (os mesmos +
  mysql2).
  Na imagem, o worker os resolve de `/app/worker/node_modules` (produção).
- **`.env` fora do Docker:** o `next dev` lê o `.env` sozinho; os comandos via
  tsx (`worker`, `db:migrate`, `db:seed`, `create-owner`, `cli`, `import:laravel`) o leem pelo preload
  `scripts/load-dotenv.mjs` (`process.loadEnvFile`, sem sobrescrever o que já
  está no ambiente), para web e worker usarem a mesma `APP_KEY` e o mesmo
  banco. Sem `.env` valem os padrões de desenvolvimento. Testes, e2e e a
  imagem Docker não leem `.env` (o compose passa as variáveis). Valor com `#`
  vai entre aspas (`AGENCY_PRIMARY_COLOR="#0A0A0A"`): sem elas o Node e o
  dotenv do Next leem um comentário; o teste do `.env.example` confere isso.
- Testes de integração: o `globalSetup` cria o banco-modelo
  `rjt_<host>_<pid>_tpl` com as migrations; cada arquivo de teste roda num
  processo próprio (pool `forks`) com o banco `rjt_<host>_<pid>_w<worker>_<pid
  do processo>` clonado do modelo e o mesmo nome como `REDIS_PREFIX`; tudo é
  apagado no fim. Execuções mortas deixam sobras que o próximo `npm test`
  remove. Os testes rodam com `TZ=America/Manaus` para pegar dependência do
  fuso da máquina.

## 15. Interface: cascas, telas de acesso, erros, PWA e CSP (Fase A, passo 4)

Componentes em `src/components/ui` (Button/LinkButton/SubmitButton, campos,
Card, Badge, Alert, EmptyState, Stat, Dialog, ConfirmButton, Toast, Table,
Pagination, Skeleton), cascas em `src/components/layout`, itens de menu em
`src/shared/navigation.ts`, tema em `src/shared/theme.ts`. Cores `brand`,
`.card`, `.btn-*`, `.input`, `.label`, `.badge` iguais ao
`../resources/css/app.css`; ícones do `Icons.php` trocados pelos
equivalentes do lucide-react (mesmos nomes: `dashboard`, `clients`...).
Diferenças em relação ao Laravel (`docs/paridade/telas.md`), e por quê:

- **Tema:** mesma chave `recjota:theme`. Um script inline com o nonce do CSP
  no `<head>` aplica a classe `dark` antes da pintura (no Laravel a página
  piscava clara, TELAS-212) e acompanha a troca de tema do sistema enquanto
  não há preferência gravada. O botão alterna o que está na tela (no Laravel,
  com o sistema escuro, o 1º clique não mudava nada, TELAS-211). Como o
  script está no layout raiz, a preferência salva vale em todas as telas —
  acesso, link mágico (que não têm botão de tema, como no Laravel,
  TELAS-387) e as páginas de erro (no Laravel elas seguiam só o sistema,
  TELAS-212); só o `global-error.tsx` (erro no próprio layout raiz, que
  monta outro `<html>` sem o script) fica no claro. O `dark:` do Tailwind
  segue a classe, não a mídia (`@custom-variant`, TELAS-043). **`color-scheme`**
  (TELAS-417): o script e o botão gravam `color-scheme` no `<html>` junto da
  classe, e os controles nativos (rolagem, lista do `<select>`, data e hora,
  seletor de cor, caixas) seguem o tema — no Laravel ficavam claros no
  escuro. **Ícone** (TELAS-401): sol no claro e lua no escuro (pelo CSS, sem
  diferença entre o HTML do servidor e o do navegador); o rótulo continua
  fixo, "Alternar tema claro e escuro", sem `aria-pressed`, e depois do 1º
  clique não há como voltar a seguir o sistema, como no Laravel.
  **Armazenamento bloqueado** (TELAS-386): o script lê o `localStorage`
  dentro de `try` e cai no tema do sistema; o botão alterna a tela e tenta
  gravar dentro de `try` (vale até recarregar). Nada mais no navegador
  depende do `localStorage` (no Laravel a exceção parava o `app.js` e o
  seletor do Google não abria). A preferência não se propaga entre abas
  abertas (sem escuta do evento `storage`), como no Laravel. **Fonte**
  (TELAS-213): `Inter` é só a primeira da pilha, como no Laravel, sem
  `@font-face` nem `next/font`: a tela usa a fonte do sistema e nenhuma
  requisição de fonte sai (também no PWA).
- **Menu do painel filtrado por permissão:** cada item aparece só para quem
  pode abrir a área — a mesma checagem da página
  (`src/server/modules/shell/navigation.ts`). No Laravel "Integrações" e
  "Configurações" apareciam para todos e davam 403 (TELAS-033). As páginas
  continuam checando: criador em `/painel/configuracoes` recebe 403.
- **Celular (< 1024 px):** barra inferior com os 4 primeiros itens que o
  usuário abre, como no Laravel, mais o ícone `menu` no cabeçalho, que abre a
  lista completa (no Laravel não havia como chegar às outras áreas,
  TELAS-207). O título da tela vai no cabeçalho e o subtítulo aparece também
  no celular (TELAS-208). "Clientes" fica ativo em `/painel/clientes/<ulid>`
  (TELAS-209). **Foco nunca atrás das barras fixas** (WCAG 2.2 2.4.11,
  B-25): o navegador rola o elemento focado (Tab, `focus()`,
  `scrollIntoView`) só até a borda da janela, e o controle perto do fim da
  página ficava atrás da barra inferior ("Enviar convite", o campo do
  e-mail do convite, os "Mover a tarefa…" do quadro, os cartões do portal) —
  e, subindo com Shift+Tab, atrás do cabeçalho sticky do painel. O
  `globals.css` dá ao `html` um `scroll-padding` só na faixa em que cada
  barra existe, pela casca da página (`data-shell` em `AgencyShell` e
  `PortalShell`, lido com `:has()`): no painel abaixo de 64rem,
  `scroll-padding-top` = cabeçalho (`--spacing-topbar`, 3,5rem) e
  `scroll-padding-bottom` = barra inferior (`--spacing-bottomnav`) +
  `env(safe-area-inset-bottom)`, os dois com 0,25rem de folga para o
  contorno do foco; no portal, só o de baixo e só abaixo de 40rem (o
  cabeçalho do portal rola com a página, e entre 640 e 1024 px não há barra
  inferior: nada de espaço sobrando ao rolar). O roteador do Next também lê o
  `scroll-padding-top` ao levar a página nova ao topo. E2e
  (`layout.spec.ts`, celular: "o foco pelo Tab nunca fica atrás da barra
  inferior nem do cabeçalho…") dá Tab do topo em cada parada da página do
  cliente, do quadro de tarefas com 30 tarefas (e Shift+Tab de volta) e de
  `/portal` e `/portal/aprovacoes` com 8 posts aguardando, e confere que o
  focado está inteiro entre o cabeçalho e a barra; a 800 px, o portal fica
  sem `scroll-padding`. **App instalado no iPhone** (TELAS-389, passo E2):
  `viewport-fit=cover` no viewport e a área segura somada embaixo da barra
  inferior do painel e do portal (`pb-safe` = `env(safe-area-inset-bottom)`,
  e o `scroll-padding-bottom` acima). **Campos com 16 px no celular:** o
  Safari do iPhone dá zoom na página ao focar um campo com letra menor que
  16 px, e o Laravel tinha vários (`text-xs`/`text-sm`: "Mês do PDF", o link
  de aprovação emitido, o papel na lista de usuários, a situação do
  briefing, "Mover para", os filtros do calendário). Uma regra **sem camada**
  no `globals.css` põe 16 px em todo `input` de digitar, `select` e
  `textarea` abaixo de 640 px — regra sem camada vence as utilidades do
  Tailwind (`@layer utilities`), então nenhum campo novo escapa por usar uma
  classe de tamanho; a partir de 640 px vale a classe, como no Laravel. O
  e2e (`cascas.spec.ts`: "celular instalado como app: viewport-fit=cover,
  barra inferior com a área segura e todo campo com 16 px abaixo de 640 px
  (sem o zoom do Safari ao focar); a partir de 640 px vale o tamanho da
  classe (TELAS-389)") confere os campos do calendário, de "Relatórios em
  PDF" e de Configurações nas duas larguras e a regra da área segura na
  folha de estilo. **Fonte única da altura do cabeçalho**
  (Fase E): o cabeçalho do painel no celular tem a altura de
  `--spacing-topbar` (`h-topbar`, `agency-shell.tsx`), não a do conteúdo
  (antes era `py-2`, 53 px medidos, que a variável fixa de 3,5rem só
  acompanhava de perto: 53 contra 56 px com a fonte padrão e 66 contra
  70 com a fonte do navegador em 20 px, fora a folga); os dois leem a mesma
  variável, em rem, e mudam juntos (`layout.spec.ts`, B-25: o cabeçalho tem
  o `scroll-padding-top` menos a folga, com a fonte padrão e com 20 px).
  Descartado: rolar à mão no `focus` de cada
  componente (não pega o Tab nem o foco que o próprio navegador move); o
  tratamento do campo de várias linhas, abaixo, é um só, no `document`, e
  pega os dois. **Campo de várias linhas** (T-02): para o `<textarea>` o
  Chromium rola só até a linha do cursor aparecer (respeitando o
  `scroll-padding`), não até a caixa inteira, e o "Novo comentário" da
  página do post, perto do fim da página, ficava com mais da metade atrás
  da barra (de 740 a 836 px, com a barra em 783; o "Post para revisão" do
  portal, de 702 a 798). As duas cascas montam `RevealFocusedField`
  (`src/components/layout/reveal-focused-field.tsx`; regras puras em
  `src/components/ui/focus-reveal.ts`): um `focusin` no `document` que,
  quando a caixa de um `<textarea>` cabe na área livre mas tem parte fora
  dela, chama `scrollIntoView({ block: 'nearest' })`, que respeita o mesmo
  `scroll-padding` e traz a caixa inteira. A área livre é a que o
  `scroll-padding` do `html` define, lida dele: só existe na faixa em que as
  barras existem (fora dela o valor é `auto` e nada rola). Não rola com a
  caixa já inteira na área, com o campo maior que a área (fica a linha do
  cursor, como o navegador deixou), dentro de diálogo e quando o foco veio
  de um clique ou toque no próprio campo: o foco chega no `mousedown`, e
  rolar com o botão apertado leva o cursor para onde o ponteiro ficou ao
  soltar — sonda num rascunho de três linhas: clique na 1ª, a página rolou
  21 px, o cursor foi para a 2ª e o texto digitado entrou lá. O clique no
  rótulo, que só move o foco, rola se preciso. Roda antes ou depois da
  rolagem do próprio navegador: se ela vem depois, encontra a caixa à vista
  e não mexe. E2e (`layout.spec.ts`, celular: "o campo de várias linhas
  focado pelo Tab fica inteiro acima da barra inferior…"): Tab do topo até
  "Novo comentário" na página do post e no "Post para revisão" do portal
  (legenda de 40 linhas), com a caixa inteira entre o cabeçalho e a barra;
  o foco de novo, com a caixa à vista, não rola; clique (botão apertado por
  dois quadros) e toque num campo meio encoberto não rolam, e o texto entra
  na linha clicada. Unitário: `tests/unit/ui/focus-reveal.test.ts`.
- **Contraste mínimo de 4,5:1 nos textos** (WCAG 1.4.3; B-27, como o
  "indisponível" do `Stat`, seção 23, e os dias de fora do mês, seção 19):
  textos secundários que o Laravel deixava abaixo, trocados de classe nos
  dois temas — o selo "Cancelado" (e o chip e o selo do post cancelado no
  calendário, que herdam a classe): `text-slate-600` no claro (o
  `text-slate-500` do Laravel, `PostStatus.php:147`, dá 4,35:1 sobre
  `slate-100`; no claro ele fica com a cor do "Rascunho", e o que os separa é
  o rótulo — a cor sozinha nunca carregou a informação, WCAG 1.4.1 —; no
  escuro o tom mais apagado continua); "sem mídia" do preview do feed: `text-slate-600` (4,35:1);
  "… mais" do preview: `text-slate-500` no claro (o `slate-400` dava
  2,63:1 sobre branco), `slate-400` no escuro; o placeholder do `.input`:
  `placeholder:text-slate-500` no claro e `slate-400` no escuro (o
  `slate-400` do Laravel, `app.css:78`, dava 2,63:1 — e os placeholders
  daqui dão instrução: "Escreva a legenda…", o primeiro comentário,
  "Escrever um comentário", "#4F46E5"); os contadores acima do limite
  (caracteres, hashtags, menções) ganham `dark:text-rose-400` (o `rose-600`
  sobre `slate-900` dava 3,94:1); e o rodapé "Precisa de ajuda?" das telas
  de acesso, `text-slate-500` no claro (o `slate-400` sobre `slate-50`).
  Medido no e2e com as cores computadas e os fundos semitransparentes
  compostos (`tests/e2e/contrast-helpers.ts`, `textContrast`, também com o
  `::placeholder`; `posts.spec.ts`: "textos secundários legíveis (4,5:1) no
  claro e no escuro…"), e nas classes por testes unitários
  (`components.test.tsx`, `composer-ui.test.tsx`). A classe do selo vem de
  `PostStatus.badgeClasses()`, cuja paridade com o PHP é conferida em
  `tests/unit/enums/parity.test.ts`: o `canceled` é a divergência registrada
  ali (o teste confere também o valor do PHP, para acusar se o Laravel
  mudar). **Componentes só com ícone** (WCAG 1.4.11, 3:1): os botões de tema
  e sair do cabeçalho do portal usam as classes padrão dos componentes
  (`text-slate-500` no claro, `slate-400` no escuro), como o painel; o
  `text-slate-400` do Laravel (`portal.blade.php:43-46`) dava 2,56:1 sobre
  branco (integração da revisão geral; `client-components.test.tsx`).
- **Usuário do cliente em `/painel/integracoes` ou `/painel/configuracoes`**
  vai para `/portal` (o `requireAgency()` do layout do painel), em vez de 403
  (TELAS-007, AUTH-090): ambos negam, sem tela técnica para o cliente.
- **Portal:** o item ativo é marcado; "Seu painel" é o primeiro item do
  menu e da barra inferior (Seu painel, Calendário, Aprovações, Relatórios;
  o Calendário do portal existe desde a Fase 1, §34),
  e o nome/inicial do cliente também leva a `/portal` (no Laravel nada
  levava, TELAS-210). O menu do portal é filtrado por permissão como o do
  painel (`portalNavigationFor`: Aprovações com `posts.view`, Relatórios com
  `reports.view`; TELAS-419). O cabeçalho mostra a logo do cliente quando há
  (rota autenticada `/api/clientes/<ulid>/logo`, seção 16); sem logo, a
  inicial na cor do cliente, com a letra branca ou preta pelo contraste
  (`readableTextColor`, seção 22; no Laravel o logo do portal não carregava,
  TELAS-217).
- **Telas de acesso:** Server Actions finas em `src/app/_actions/auth.ts` que
  chamam `src/server/modules/users/form-actions.ts`; funcionam sem
  JavaScript. "Manter conectado" saiu (seção 4.1). Aviso depois de
  redirecionar (o `session('status')`) vai na URL só como chave conhecida
  (`/entrar?aviso=senha-redefinida`, `STATUS_NOTICES`), nunca como texto.
  **O primeiro acesso já entra:** `createFirstOwnerAction` cria a sessão e
  vai para `/painel` (o caso de uso `createFirstOwner` continua sem sessão,
  para o CLI). `/primeiro-acesso` responde 404 quando há usuário. O
  formulário só aparece com a chave de instalação (`?chave=`, seção 4.1),
  reenviada num campo oculto e conferida de novo pela Server Action; sem
  ela, a página explica onde achar o link (`docker compose logs migrate`) ou
  como usar o `create-owner`. Na casca das telas públicas (`GuestShell`),
  sem e-mail de suporte salvo nem no `.env`, o rodapé diz "Precisa de
  ajuda? Fale com a agência que convidou você." (no Laravel o `mailto:`
  saía vazio, AUTH-178). Foco inicial no primeiro campo a preencher: o
  e-mail no login e no "Esqueci a senha", "Seu nome" no convite e no
  primeiro acesso e, na nova senha, "Nova senha" — o e-mail já vem do link
  (no Blade da redefinição não havia foco inicial, AUTH-183). No primeiro
  acesso, "Seu acesso" é o subtítulo da casca pública, e o erro de cada
  campo fica sob ele, como em todos os formulários (seção 16,
  "Configurações"), em vez do primeiro erro num alerta acima do formulário
  (AUTH-195).
- **Redirecionamento global para `/primeiro-acesso`** (AUTH-105) no
  `src/proxy.ts`, com a tabela `users` vazia; o resultado "já existe
  usuário" fica guardado no processo (nenhuma consulta depois disso). `/api/*`
  (health, webhooks, OAuth) e arquivos estáticos não são redirecionados, nem
  o próprio `/primeiro-acesso` (o link com `?chave=` chega intacto).
- **Páginas de erro** (`not-found.tsx`, `forbidden.tsx`, `error.tsx`,
  `global-error.tsx`) com os textos do Laravel e o título "{erro} —
  {agência}" (no Laravel, "— Recjota" fixo, TELAS-214). **403:** `forbidden()`
  do Next 16 (`experimental.authInterrupts`), chamado direto pela página ou
  por `withPageErrors()` (`src/server/lib/page-guards.ts`), que converte
  `ForbiddenError` em 403 e `NotFoundError` em 404. O 403 não mostra o
  "Detalhe" (o `forbidden()` não carrega mensagem; as das policies são
  genéricas). 419, 429 e 503 ficam no catálogo `src/components/errors/error-content.ts`,
  sem página do Next: o 419 nenhuma tela alcança (sem token CSRF que expira,
  TELAS-191), o 429 aparece no próprio formulário das Server Actions (e no
  link mágico, na própria tela; TELAS-192) e os textos do 503 são os da
  página do Caddy com o `web` fora do ar ("Web fora do ar", abaixo).
  O 500 mostra o `digest`, que liga ao log (também com o banco fora do ar,
  "Banco fora do ar numa tela", abaixo). **Título da aba no 403 e no
  404** (Fase B, bloco 3, A9; estendido na revisão geral, B-26): uma
  interrupção HTTP lançada no `generateMetadata` é resolvida pelo Next com a
  convenção do not-found, e o 403 saía com o título "Página não encontrada".
  E a página com `export const metadata` fixo que nega pela própria leitura
  mandava o título certo no HTML do 403/404, mas o título fixo dela chegava
  no payload do React e trocava a aba depois da hidratação ("Post — Agência
  Demo" no 403 do post alheio, "Biblioteca" no `?cliente=` alheio,
  "Configurações" para o criador). Regra: **toda página que pode negar**
  (chama `withPageErrors`, `forbidden()` ou `notFound()`) tem
  `generateMetadata`, nunca `metadata` fixo; nas áreas logadas ele passa por
  `titleOrHttpInterrupt` (`page-guards.ts`): na negativa da policy, devolve
  o título da página de acesso negado; no 404, o `notFound()` continua
  saindo do `generateMetadata` (só assim vale o `metadata` do
  `not-found.tsx` mais próximo); a página em si segue com `withPageErrors`
  (ou o `forbidden()` direto). O `generateMetadata` repete a checagem da
  página: a leitura (cliente, editar cliente, evento, "Post para revisão",
  post, editar post, editar campanha, a lista de clientes, as páginas com
  `?cliente=` — novo post, biblioteca, tarefas, calendário, aprovações,
  campanhas, nova campanha, briefings, novo briefing, novo evento — e, no
  portal, aprovações e relatórios) e, antes dela, a área do papel
  (`assertCanOpenAgencyArea`, a versão que lança de `canOpenAgencyArea`;
  Configurações, Integrações e Relatórios só têm essa checagem; "Novo
  cliente", o `create` de `ClientPolicy`). A leitura é feita **uma vez por
  requisição** para a página e o `generateMetadata`
  (`src/server/lib/request-memo.ts`, chave = o contexto da requisição, que o
  `cache()` do React em `requireAgencyContext`/`requireClientContext` torna o
  mesmo objeto nos dois, mais o argumento: `memoizePerRequest` pelo ULID,
  `memoizePerRequestByQuery` pela query string — `pageQueryKey`, estável na
  ordem das chaves e sem as ausentes — e `memoizeOncePerRequest` sem
  argumento; a primeira chamada roda a leitura com a policy e a segunda
  recebe a mesma promessa, com o mesmo resultado ou o mesmo erro):
  `loadClientDetailPage`, `loadClientEditPage`, `loadEventPage`,
  `loadPortalPostPage`, `loadPostDetailPage`, `loadEditPostPage`,
  `loadNewPostPage`, `loadEditCampaignPage`, `loadNewCampaignPage`,
  `loadCampaignsPage`, `loadBriefsPage`, `loadNewBriefPage`,
  `loadNewEventPage`, `loadCalendarPage`, `loadMediaLibrary`,
  `loadTaskBoard`, `loadAgencyApprovalQueue`, `loadPortalApprovalQueue`,
  `loadPortalReports` e `loadClientsPage`. Antes cada visita repetia a
  consulta inteira. Ficam com título fixo só as páginas que não negam (o
  painel inicial e "Seu painel", que só usam o escopo, e as telas públicas).
  Cobertura: `tests/unit/ui/page-metadata-coverage.test.ts` varre
  `src/app/**/page.tsx` e falha com página que nega e tem `metadata` fixo,
  sem `generateMetadata` ou, nas áreas logadas, sem `titleOrHttpInterrupt`;
  `tests/integration/shell/page-metadata.test.ts` confere o título de cada
  uma no 200, no 403 e no 404 e a leitura única (também com a query em outra
  ordem). E2e com `toHaveTitle` (o título final, depois da hidratação) no
  200, no 403 e no 404 (`clientes.spec.ts`: cliente, editar cliente e
  evento; e "título da aba no 403 e no 404 das páginas com leitura
  própria…", B-26; o portal em `fila-portal.spec.ts`). **Sem `loading.tsx` nas áreas
  logadas:** com ele a resposta começa a ser enviada antes da checagem e um
  `forbidden()`/`notFound()` sai com status 200 (o Next só manda 403/404 antes
  do streaming). O `Skeleton` fica para trechos em `<Suspense>` que não
  decidem acesso.
- **CSP** (seção 10) no `src/proxy.ts`: nonce novo por requisição (o Next o
  aplica nos próprios scripts; o layout raiz no script de tema),
  `'strict-dynamic'`, `worker-src`/`manifest-src 'self'`,
  `upgrade-insecure-requests` e HSTS só quando o `X-Forwarded-Proto` do Caddy
  é https. `style-src` mantém `'unsafe-inline'` (React grava `style="…"` no
  HTML e o Radix injeta `<style>`; atributo de estilo não aceita nonce).
  O proxy também grava o caminho pedido em `x-request-path`, para o login
  voltar à URL pretendida (os layouts não recebem o caminho do Next).
  Prefetch do `<Link>` não passa pelo proxy (recomendação do Next).
- **`lang="pt-BR"` fixo** em todas as telas (no Laravel dependia de
  `APP_LOCALE`, TELAS-215).
- **Fora dos buscadores** (TELAS-390): o layout raiz declara `noindex,
  nofollow` para toda tela — o painel e o portal pedem login, e as telas de
  acesso, o convite, a nova senha e o link mágico só servem a quem recebeu o
  link; o sistema não tem página pública que valha aparecer numa busca (no
  Laravel só o link mágico e as páginas de erro tinham `noindex`). As
  páginas que declaravam só `noindex` (nova senha, convite, primeiro acesso)
  passam a herdar o do layout raiz. O `/robots.txt` (`src/app/robots.ts`)
  libera tudo, como o do Laravel (`Disallow:` vazio): quem tira a tela da
  busca é o `noindex`, que o buscador só lê se puder abrir a página — com
  `Disallow: /`, a URL achada num link de fora ainda entraria no índice, sem
  conteúdo —, e `/m/<token>`, que a Meta baixa para publicar, não pode ser
  bloqueado. Ícones, `theme-color` e o manifesto (PWA, abaixo) são novidade
  do webapp.
- **"Pular para o conteúdo"** (TELAS-018, TELAS-380): primeira parada do Tab
  no painel e, a mais que o Laravel, no portal (lá o portal tinha o
  `main#conteudo` sem o link). Seguir o link leva o foco ao `<main
  id="conteudo">` das duas cascas, e o Tab seguinte continua dentro dele —
  no Laravel o foco caía no `<body>`. O `tabindex="-1"` que deixa o `<main>`
  receber o foco entra só na hora do salto (o `SkipLink` é componente
  cliente) e sai quando o foco deixa o `<main>`: fixo, um clique numa área
  vazia da tela focaria o `<main>`, e as telas que devolvem o foco ao aviso
  quando ele se perdeu no `<body>` (§15, foco) deixariam de fazê-lo. Sem
  JavaScript, é um link comum para `#conteudo`. As duas barras inferiores ("Navegação
  inferior") marcam o ativo com `aria-current="page"` (no Laravel a do
  painel só pela cor e a do portal nada), e os "em breve" do portal não são
  links nem entram no Tab (TELAS-036).
- **Alerta** (`Alert`, TELAS-047): os tipos e as cores do `x-alert`, com
  `role="status"`; a mais, um ícone por tipo (`aria-hidden`). Com
  `live={false}` o alerta sai sem o papel: dentro de uma região que já
  anuncia a mudança (o quadro de tarefas, o composer, a publicação e a
  aprovação do post, o aviso de conexão), para o leitor de tela não ler o
  mesmo texto duas vezes. O alerta dentro do `aria-live` do aviso do topo
  (`PageFeedbackProvider`) também sai com `live={false}`: uma região viva só,
  sem leitura dupla (revisão E3, LIVE-REGION-ANINHADA-NO-AVISO-DO-TOPO;
  `tests/unit/ui/telas-e3.test.tsx`).
- **Páginas de erro na casca do app** (TELAS-031): `not-found.tsx`,
  `forbidden.tsx` e `error.tsx` ficam dentro do layout raiz — `lang="pt-BR"`,
  `noindex, nofollow`, coluna de 720 px (`ErrorPanel`), o título "{erro} —
  {agência}" e o CSS compilado do app (no Laravel, CSS embutido no layout
  `bare` "para funcionar com o cache de views quebrado", problema que a
  imagem Docker não tem) e o tema salvo; o `global-error.tsx` monta o próprio
  `<html>` com o mesmo CSS e fica no claro.
- **500 e erro no layout raiz** (CLIENTES-113; decisões do passo E2 da
  revisão): os textos do Laravel e, a mais, o botão "Tentar de novo" (o
  `reset()` do Next refaz a renderização sem recarregar a página) ao lado de
  "Voltar ao início", e a linha "Detalhe: código do registro {digest}" (o
  `digest` liga ao log; no Laravel o 500 nunca mostrava "Detalhe"). A aba é
  "{título} — {agência}" como nas outras páginas de erro: o `error.tsx` é
  componente cliente e lê o nome da agência do `AgencyNameProvider`
  (`src/components/errors/agency-name.tsx`), que o layout raiz monta com a
  marca da casca. O `global-error.tsx` substitui o layout raiz (o erro foi
  nele, e a marca pode ser justamente o que falhou): fica no tema claro, com
  a aba só com o título, o `noindex, nofollow` e o mesmo "Detalhe". Teste:
  `tests/unit/ui/server-error-page.test.tsx` ("página 500: textos do
  Laravel, Tentar de novo e Voltar ao início, Detalhe com o código do
  registro (CLIENTES-113)").
- **O `noindex` que o Next acrescenta**: nas páginas de erro (404, 403) o
  Next põe por conta própria um `<meta name="robots" content="noindex">`
  além do `noindex, nofollow` do layout raiz. Nenhum dos dois libera indexar
  nem seguir (o buscador soma as restrições); o e2e confere que toda meta
  `robots` é `noindex` ou `noindex, nofollow` (`layout.spec.ts` e
  `acesso.spec.ts`, CLIENTES-166).
- **Códigos sem página pt-BR** (CLIENTES-286): 401 e 402 não aparecem (sem
  sessão, a página leva ao login; não há cobrança), o 405 de página vira o
  404 em pt-BR (TELAS-403) e o 413 da Server Action é barrado antes do envio
  (`useFormSizeGuard`, seção 16). Fica sem página só o método errado numa
  rota de `/api/*` (route handler sem aquele método): o Next responde 405
  sem corpo, e nenhuma tela chega lá — quem chama a API é o próprio app, o
  monitor (health) ou a Meta (webhook). Aceito.
- **Voltar e Avançar do navegador e o foco** (TELAS-422): as telas com
  histórico (setas, visões e filtros do calendário, abas da fila, páginas da
  biblioteca, "Só as minhas" das tarefas, períodos de Relatórios) criam uma
  entrada por troca, e o "Voltar" a desfaz. Quando o Voltar/Avançar troca a
  tela e o elemento que tinha o foco some (o link "Próxima" que vira texto
  indisponível na última página), o foco caía no `<body>`: o
  `FocusAfterNavigation` também escuta o `popstate` e, se o foco se perdeu,
  leva-o ao elemento com o mesmo `id` na tela nova. e2e:
  `calendario.spec.ts`, `fila-portal.spec.ts`, `biblioteca.spec.ts` e
  `tarefas.spec.ts` ("… (TELAS-422)").
- **Web fora do ar** (TELAS-194; Adaptação 16 de `paridade/telas.md`): não
  há `artisan down`. Enquanto o `web` está sendo recriado no deploy,
  reiniciando ou parado, o Caddy não tem a quem repassar e, em vez do 502 sem
  corpo, responde a página 503 "O sistema está em manutenção" no molde das
  páginas de erro (`handle_errors 502 503 504` no `docker/Caddyfile`, HTML
  num heredoc, sem cache, `Retry-After: 30`, "Tentar de novo" abrindo o
  mesmo endereço). Os textos são os de `ERROR_CONTENT[503]`, com o "o que
  aconteceu" cobrindo também o reinício ("O sistema está sendo atualizado ou
  reiniciado e não respondeu agora; volta em poucos minutos."); o teste
  `tests/unit/ui/maintenance-page.test.ts` confere que o Caddyfile repete o
  catálogo, e o `scripts/check-caddy-logs.sh` (CI) confere com o Caddy de
  verdade o status, o HTML e o log. Só pega o erro do próprio Caddy: um 503
  que o `web` responde (o `/api/health`, a exportação) passa como veio; o 503
  da exportação LGPD tem título e "o que fazer" próprios ("Não foi possível
  gerar a exportação agora", nenhum dado exportado; CLIENTES-114), não o
  texto da manutenção. O
  erro tratado pelo `handle_errors` o Caddy registra só no nível debug; o
  motivo (ex.: "dial tcp: lookup web: no such host", "EOF") vai na linha do
  log de acesso, campo `upstream_error` (o erro de rede até o `web`, sem a
  URL nem cabeçalho). Uma Server Action enviada nessa janela recebe o HTML e
  mostra o aviso de "resposta inesperada" no formulário (abaixo, "Sem
  conexão nos formulários").
- **Banco fora do ar numa tela** (TELAS-195, TELAS-402; Adaptação 2 de
  `paridade/telas.md`): decisão de não ter a página própria "Sem conexão com
  o banco". A leitura que falha lança o erro do banco, que o `error.tsx`
  mostra como o 500 em pt-BR com o código do registro (o `digest`, que liga
  ao log); ninguém vai para o login nem perde a sessão (quem estava logado
  continua quando o banco volta), e a casca segue com a marca do `.env`
  (`getShellBranding` tem reserva). Por que não o 503 com texto próprio: o
  App Router não deixa a página escolher o status 503 (só `notFound`,
  `forbidden` e `unauthorized`), e em produção o navegador recebe só o
  `digest` do erro — separar falha de conexão de erro de consulta exigiria
  marcar o erro em cada ponto que lê o banco. O roteiro do Laravel (hPanel,
  `.env` em `app/`, prefixo `u........._`, `bootstrap/cache`) não existe na
  VPS, e quem precisa do diagnóstico é o operador: o `/api/health` responde
  503 apontando o banco (seção 29), o monitor externo avisa (DEPLOY.md) e o
  log tem o erro. Erro de consulta nunca manda conferir credencial (no
  Laravel, qualquer `QueryException` mostrava o roteiro, TELAS-402); o aceite
  de convite com e-mail que ganhou conta vira mensagem no formulário
  (AUTH-210, seção 4.1). Testes: `tests/integration/shell/database-down.test.ts`
  e `tests/unit/ui/server-error-page.test.tsx`.
- **Sessão vencida num formulário do painel** (TELAS-388; Adaptação 14 de
  `paridade/telas.md`): sem token CSRF que expira, não há 419. A Server
  Action sem sessão leva ao login com `?voltar=` para a página; o que foi
  digitado não é guardado (decisão: a sessão dura 30 dias sem uso, então o
  caso é raro, e guardar o rascunho de qualquer formulário no navegador
  deixaria dado de cliente num aparelho que pode ser compartilhado). O
  "Sair" sem sessão vai para `/entrar`, a exportação responde "Sua sessão
  terminou…" (seção 30) e a decisão pelo link mágico não usa sessão
  (seção 21).
- **Convite aberto por quem está logado** (TELAS-002): a página
  `/convite/[token]` manda quem está logado à sua área antes de ler o convite
  (o `guest` do Laravel vinha antes da leitura), também com convite inválido.
  O `generateMetadata` repete o `redirectIfAuthenticated()` antes de ler o
  convite **de reforço, não de correção**: conferido no passo E2, o
  redirecionamento da página vence o 404 do metadata tanto no navegador (o
  metadata vem em stream, depois da página) quanto no caminho em que o Next
  espera o metadata antes da página (os robôs que só leem HTML, pelo
  User-Agent) — o e2e `cascas.spec.ts` ("telas de visitante com a sessão
  aberta…" e "convite inválido aberto com a sessão aberta por um robô que só
  lê HTML…") passa com ou sem a linha. Com ela, o metadata de quem está
  logado nem consulta o convite; a integração confere esse contrato
  (`tests/integration/auth/guest-pages.test.ts`: "metadata do convite com a
  sessão aberta: redireciona à área de quem está logado antes de ler o
  convite, também com convite inválido; sem sessão, o título ou o 404
  (TELAS-002)").
- **PWA:** `src/app/manifest.ts` (dinâmico: nome e cor da agência), ícones
  em `public/icons` gerados por `node scripts/generate-icons.mjs` (o símbolo da
  RecJota, §33),
  `public/sw.js` com cache só do que é estático e versionado (páginas e dados
  nunca vêm do cache), página "Sem conexão" e Web Push (`{title, body, url,
  tag}`; o clique abre a URL do próprio site). O SW é registrado pela casca
  só no build de produção; em desenvolvimento, o botão "Avisos neste
  aparelho" o registra quando a pessoa pede os avisos (seção 23).
  **Saída da página "Sem conexão"** (revisão E3, PWA-OFFLINE-SEM-SAIDA): o app
  instalado não tem barra nem botão de recarregar, e no iPhone não há puxar
  para atualizar; a página tem o link "Tentar de novo" (`href` vazio: o mesmo
  endereço, sem JavaScript) e volta sozinha quando a conexão volta — on-line
  (evento `online`, ou já on-line ao abrir), confere `/icons/icon-192.png` por
  `HEAD` (fora do SW) antes de recarregar e, sem resposta, tenta de novo em
  1 s, 2 s, 4 s… até 30 s (a contagem fica no `sessionStorage` por 1 min); sem
  essa conferência, a página recarregava antes da rede voltar e caía de novo
  em "Sem conexão". Usa o tema salvo ou o do sistema, com 4,5:1 nos dois; o
  SW está na `VERSION` `v2`. O manifesto não fixa a orientação (o app gira com
  o aparelho, WCAG 1.3.4) e o `short_name` é cortado na última palavra inteira
  que cabe em 12 caracteres (`pwaShortName`). Avisos bloqueados: o texto dá o
  caminho no navegador e nos ajustes do aparelho (app instalado). Testes:
  `tests/e2e/pwa.spec.ts` e `tests/unit/ui/telas-e3.test.tsx`.
- **404 do portal na casca** (revisão E3, PORTAL-404-FORA-DA-CASCA):
  `/portal/<inexistente>` cai em `src/app/portal/[...resto]` (a guarda do
  portal e `notFound()`); o `not-found.tsx` ao lado mostra o 404 com o menu e
  a logo do portal, a aba "Página não encontrada — {cliente}" e o link "Ir
  para o seu painel" (antes, o 404 saía na casca raiz, com o nome da agência
  na aba; e2e `tests/e2e/navegacao.spec.ts`).
- **Reflow a 320 px** (revisão E3, REFLOW-320-SELETOR-E-PAPEL; WCAG 1.4.10):
  `ClientSelector` e `RoleForm` cabem a 320 px com a letra do navegador em
  125% — `min-w-0` na lista, `max-w-full` no formulário e `shrink-0` no botão
  (e2e `tests/e2e/navegacao.spec.ts`). A barra Mês/Semana/Lista/Grade do
  calendário e o "Editar configuração" da página do cliente ainda passam da
  largura nessa combinação (PENDENCIAS, "Melhorias depois da troca").
- **E2E:** `npm run build && npm run e2e`. O webServer recria o banco
  `recjota_e2e` com migrations e seed (`scripts/e2e-db.ts`), **com o app no papel restrito**
  (achado AUD-05): o `e2e-db.ts` faz o papel do serviço `migrate` — com o dono
  (`MIGRATION_DATABASE_URL` = `E2E_OWNER_DATABASE_URL`, o superusuário local) recria o banco,
  aplica as migrations e chama `ensureRuntimeRole` para o `recjota_e2e_app`
  (`E2E_APP_DATABASE_URL`, derivada da do dono; recusa seguir se as duas usam o mesmo usuário) — e
  roda o seed já como o papel do app; o `scripts/e2e-server.mjs` sobe o servidor e o worker com
  só o `DATABASE_URL` do papel do app (`MIGRATION_DATABASE_URL` vazia, como o compose dá ao `web`
  e ao `worker`). Os helpers dos specs que gravam ou leem direto no banco (fixtures, travas, o
  `seed-quote.ts` que desliga gatilho) usam `E2E_OWNER_DATABASE_URL`. O `E2E_DATABASE_URL` antigo
  é recusado com a mensagem do que trocar. Foi o superusuário do e2e que escondeu o VER-01 (a
  exclusão LGPD com UPDATE em `finance_events`, que o papel do app não tem): com o papel
  restrito, o `lgpd.spec.ts` reprova com aquela versão. O job `checks` do CI passa as duas URLs
  ao `npm run e2e` e ao `npm run e2e:organizador`. O webServer sobe o
  **standalone** como a imagem Docker (`scripts/e2e-server.mjs`): copiado
  para uma pasta **fora da árvore do projeto** (`$TMPDIR/recjota-e2e-web-<porta>`,
  sem `node_modules` em nenhuma pasta acima, como `/app/web` na imagem), com
  `.next/static` e `public/` ao lado, e apagado no fim (o webServer encerra
  com SIGTERM, `gracefulShutdown`). Rodando de dentro de `webapp/`, o Node
  achava em `webapp/node_modules` o pacote que o rastreamento deixou fora do
  standalone, e o e2e passava com a imagem quebrada (o `import('strtok3')`
  do file-type: todo envio de mídia dava `ERR_MODULE_NOT_FOUND` na imagem;
  agora em `outputFileTracingIncludes` no `next.config.ts`). Antes de subir,
  `scripts/check-runtime-imports.mjs` confere que todo `import("pacote")`
  literal dos chunks do servidor resolve a partir da cópia; o job `docker`
  do CI roda o mesmo script dentro da imagem. Se a
  revisão do Chromium do Playwright não estiver baixada, usa
  `E2E_CHROMIUM_PATH` ou o Chromium de `PLAYWRIGHT_BROWSERS_PATH`. Nunca
  reaproveita um servidor já no ar (só com `E2E_REUSE_SERVER=1`): na mesma
  porta, a segunda execução falha dizendo que a porta está ocupada; com
  `E2E_PORT` diferente, banco e prefixo do Redis também mudam
  (`recjota_<porta>_e2e`), e execuções simultâneas não apagam o banco uma da
  outra. Os arquivos enviados (logos) vão para `.tmp/e2e-storage-<porta>`
  (`STORAGE_PATH` absoluto: o standalone muda o diretório atual), esvaziada
  pelo `scripts/e2e-db.ts` a cada execução. O mesmo script cria, além do seed,
  usuários só do e2e (`E2E_USERS` em `tests/e2e/fixtures.ts`): um admin, um
  criador sem cliente e uma pessoa com nome e e-mail longos. O alvo de
  desativar/reativar é criado por cada teste com sufixo aleatório
  (`agencyMemberOfTest`, `tests/e2e/planning-helpers.ts`; revisão E4): o alvo
  fixo por projeto se atropelava com `--repeat-each` e vários workers. Desde o passo de mídia, o `e2e-server.mjs`
  sobe também o **worker** (tsx, mesmo banco, Redis e `STORAGE_PATH`), para
  as miniaturas das mídias enviadas no e2e (`E2E_WORKER=0` desliga). Cada
  teste manda um IP próprio em `X-Forwarded-For` (`tests/e2e/fixtures.ts`,
  faixa 198.18.0.0/15), lido como o que o Caddy acrescenta: o limite de 20
  logins por minuto por IP vale por teste (com um IP por projeto, a suíte
  passava de 20 logins num minuto ao ficar mais rápida e o último login caía
  em "Muitas tentativas"). **Sem corrida nos specs:** nada de espera fixa
  como sincronização (`waitForTimeout`); a primeira interação com componente
  cliente depois de abrir uma página espera a hidratação
  (`waitForHydration`, `tests/e2e/fixtures.ts`: o clique antes do React
  ligar os eventos se perdia sob carga); interceptação de rota segura a
  requisição até a condição conferida, libera, espera a resposta e sai com
  `unrouteAll({ behavior: 'wait' })` (o `route.continue()` depois do
  `unroute` lançava "Route is already handled!"); nomes e imagens de teste
  levam um sufixo aleatório, não só a hora (dois testes no mesmo
  milissegundo geravam a mesma imagem e o segundo caía em "já estava na
  biblioteca"). Conferido com `--repeat-each=5 --workers=4` sob carga.
  **Estado único do banco do e2e:** o que é um só para todos os workers e
  não dá para isolar por teste fica atrás de um advisory lock de sessão do
  Postgres, numa conexão do próprio teste (o banco é um por porta, então a
  trava vale entre workers, projetos e repetições). O CNPJ da contratada
  (linha única de `commercial_settings`) tem trava de leitor/escritor
  (`tests/e2e/contractor-lock.ts`): o `seedQuote` e o `ensureValidContractor`
  pegam a compartilhada (o envio de orçamento e contrato precisa do CNPJ
  válido) e o teste "CNPJ em branco salva e avisa" do `comercial-hub.spec.ts`
  pega a exclusiva antes de gravar o CNPJ em branco; as duas valem até o fim
  do teste (o fixture automático `contractorCnpjLock` solta) e a espera pela
  trava não conta no tempo do teste. Antes, o teste do CNPJ em branco rodava
  junto dos envios e o `comercial-orcamento.spec.ts` parava em "Faltam os
  dados da contratada (CNPJ)" de vez em quando; a alternativa de rodar o teste
  do CNPJ em branco num projeto à parte, depois do celular e do desktop
  (`dependencies`), foi descartada: o Playwright roda os projetos de que ele
  depende inteiros, sem o filtro de arquivo ou de linha (rodar só esse teste
  rodaria a suíte toda antes), e pula o teste quando qualquer outro falha.
- **Foco em controle que fica indisponível** (decisão única para a classe,
  Fase B, bloco 2, rodada final): o atributo `disabled` faz o navegador largar
  no `<body>` o foco do botão que fica desabilitado com o foco nele, e o mesmo
  acontece com o elemento focado que some (a linha da lista que a ação tirou, o
  link que a navegação troca). Quem usa teclado ou leitor de tela recomeçava do
  topo da página (WCAG 2.4.3). Os casos achados: o "Salvar rascunho" durante o
  salvamento automático, o "Mover para este dia" do menu "Reagendar" e os
  botões do "Mover tarefa" durante o envio, as setas do preview do carrossel e
  das mídias do post na ponta, as páginas da biblioteca do composer, o
  briefing que sai do filtro com o botão "Mudar situação", a linha do convite
  cancelado, o "Limpar filtros" do calendário, a "Próxima" na última página e
  os formulários recriados pela `key` depois do envio (convite, cliente,
  configuração, branding, campanha, briefing, evento, nova tarefa, papel e
  situação do briefing). A regra, em quatro partes:
  - **Indisponível sem tirar o foco.** O `Button` com `pending` nunca usa
    `disabled`: fica com `aria-disabled="true"` e `aria-busy`, mostra o texto
    de espera e recusa a ativação (`unavailableProps` em
    `src/components/ui/button.tsx`: o clique, o Enter e o Espaço, que o
    navegador transforma em clique, e o envio implícito do formulário, também
    um clique no botão de envio, recebem `preventDefault` e não chamam o
    `onClick`; o `requestSubmit` do código não passa por ele). Vale para todo
    `SubmitButton`, `ConfirmButton`, `ActionButton` e diálogo dos blocos 1 e 2.
    O botão que pode estar com o foco no instante em que fica indisponível usa
    `focusableWhenDisabled` (mesmo efeito com `disabled`): as setas na ponta, o
    "Salvar rascunho" com o salvamento parado, o "Mover" da biblioteca e o
    gatilho do `ConfirmButton` com a seleção vazia, as páginas da biblioteca do
    composer (que continuam montadas enquanto a próxima carrega), os botões do
    "Mover tarefa". As classes `.btn-*` e as setas têm o estilo de
    `aria-disabled`. O atributo `disabled` fica só para o controle que já nasce
    indisponível e não deve entrar na ordem do Tab ("Enviar para aprovação", a
    coluna atual do "Mover tarefa", o "Cancelar" de um diálogo durante o envio,
    que ninguém alcança com o envio em andamento). Exceção: o puxador do
    calendário e do quadro de tarefas fica `disabled` durante o movimento
    otimista e pode estar com o foco nesse instante (depois de arrastar com o
    mouse ou o dedo); ali o foco perdido vai para o alerta do quadro pela regra
    do arrastar (`isFocusUnclaimed`, seções 19 e 20).
  - **O que some leva o foco a um alvo previsível.** O `PageFeedbackProvider`
    (`src/components/feedback/page-feedback.tsx`), ao mostrar um retorno,
    confere a cada quadro, por 3 s, e a cada `focusout` sem destino, até a
    próxima tecla ou toque, se o foco se perdeu (está no `<body>`); se perdeu, o
    foco vai para o alerta do topo (`tabIndex=-1`, `aria-live`). A conferência
    continua depois de um resgate: o diálogo de confirmação que fecha devolve o
    foco ao gatilho, e a tela relida tira o gatilho logo depois (a ordem muda
    com a rede; achado no e2e do celular). Quem já está em outro
    controle continua onde está. **O aviso do topo continua na tela depois do
    diálogo (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390):** o `ConfirmButton`
    devolve o foco ao gatilho com `focus({ preventScroll: true })` no
    `onCloseAutoFocus`, no lugar do `focus()` simples com que o `DialogContent`
    modal do Radix (`@radix-ui/react-dialog`) o devolvia — esse `focus()` rolava
    a página de volta até o gatilho logo depois de o `show()` ter trazido o
    aviso para a tela (`scrollIntoView({ block: 'nearest' })` no quadro
    seguinte). No celular, com a linha no fim da lista de Configurações
    ("Desativar") ou da página do cliente ("Cancelar convite"), o aviso ficava
    acima da área visível (medido: topo em −1084 px, `scrollY` 1200), e, quando
    a tela relida tirava o gatilho, o resgate levava o foco ao aviso com
    `preventScroll`, sem que ele aparecesse: o leitor de tela anunciava, quem
    enxerga não via nada. A causa não era a trava de rolagem do diálogo, como se
    supôs: a sonda mostrou o `scrollIntoView` do `show()` rodando depois de o
    diálogo soltar a página (rolagem a 0) e o `focus()` do gatilho, 3 ms depois,
    rolando de volta. Agora o aviso fica onde a pessoa o vê, abaixo do
    cabeçalho fixo e acima da barra inferior (o `scroll-mt-20` do alerta e o
    `scroll-padding` do `html`); o foco fica no gatilho que continua na página
    (a recusa, como o admin que tenta desativar um proprietário) — sem roubá-lo
    de quem o escolheu — ou vai ao aviso pelo resgate (o gatilho saiu). Na
    recusa com a linha no fim da lista, o botão continua na página, fora da área
    visível (medido na verificação do E5: topo em 2274 px com a janela de 844
    no celular, 1360 com 900 no desktop; o e2e confere com `not.toBeInViewport`
    desde a rodada 1 do E6): o foco nunca cai no `<body>`, e o aviso,
    na área visível, é anunciado pela região viva; levar o foco ao aviso nesse
    caso ficou para depois da troca (PENDENCIAS, "Melhorias depois da troca",
    CONFIG-AVISO-FOCO-FORA-DA-VIEWPORT). Fechar com Esc ou "Cancelar" devolve o
    foco ao botão, que fica na área visível (a página não rolou). Vale para
    todo fluxo "confirmar no diálogo → aviso no topo" (`ActionButton` com
    `confirm` e os `ConfirmButton` diretos); os diálogos com `onCloseAutoFocus`
    próprio (detalhe da mídia, menus "Reagendar" e "Mover tarefa", exclusão
    LGPD) já decidem o foco sozinhos, e os avisos junto do botão (composer,
    formulários) não passam por aqui. Testes: `tests/e2e/clientes.spec.ts`
    ("Configurações com a pessoa no fim da lista: depois de confirmar
    "Desativar" no diálogo, o aviso do topo fica na área visível, fora do
    cabeçalho fixo e da barra inferior, com o foco nele — o neutro "já estava
    desativado(a)" e o normal (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)",
    "Configurações, recusa com o botão que continua na página, fora da área
    visível: o admin que tenta desativar um proprietário no fim da lista vê o
    erro do topo na área visível, e o foco volta ao botão que escolheu, sem a
    página rolar de volta (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)" e
    "página do cliente, convite
    no fim da página: depois de confirmar "Cancelar convite" no diálogo, o aviso
    do topo fica na área visível, fora das barras fixas, com o foco nele
    (revisão E5, CONFIG-AVISO-FORA-DA-TELA-390)"). **O aviso que chega pela URL** (`?aviso=`
    depois de criar ou salvar campanha, registrar briefing, criar, salvar ou
    excluir evento, cadastrar cliente, salvar o post novo; B-22) arma o mesmo
    resgate na montagem do provedor: a página nova entra com o foco perdido (o
    botão que o tinha ficou na anterior, e o Next não mexe no foco na
    navegação suave), e o alerta nasce dentro da região `aria-live` já com o
    texto, que o leitor de tela não anunciaria; focado, ele é lido. Nos
    quadros (calendário e tarefas), o menu
    fechado depois de uma recusa que tirou o puxador da tela (post publicado ou
    tarefa excluída por fora) leva o foco ao alerta do quadro, que repete a
    recusa; no composer, o ✕ de uma mídia leva o foco ao ✕ seguinte (ou a
    "Escolher da biblioteca"), o retorno do "Salvar rascunho" ao botão ou à
    mensagem, e o "Recarregar" da releitura do composer, que a resposta tardia
    tira da tela, à situação do post (seção 18, LS-1). Diálogo aberto sem
    `DialogTrigger` (o detalhe da mídia na biblioteca, B-23) devolve o foco a
    quem o abriu pelo `onCloseAutoFocus` (o Radix, sem gatilho, largava no
    `<body>`); se a mídia foi excluída pelo próprio diálogo, o resgate leva
    ao aviso.
  - **Recriar só os campos, nunca o botão.** Os formulários que voltam aos
    valores gravados ou enviados com uma `key` (o `defaultValue` só vale na
    montagem) põem a `key` num `Fragment` em volta dos campos (ou só na lista,
    no "Mudar papel" e no "Mudar situação"), e o botão de envio continua
    montado: o foco de quem enviou fica nele no sucesso e no erro geral; no
    erro de campo vai ao campo ("Erro de campo depois do envio", abaixo). Antes
    o `<form>` inteiro era recriado e o foco caía no `<body>`.
  - **Erro de campo depois do envio** (revisão E3, TELAS-ERRO-DE-CAMPO-SEM-AVISO):
    quando o servidor recusa um ou mais campos, o foco vai ao primeiro campo
    inválido (`aria-invalid="true"`): o leitor de tela lê o rótulo, "inválido"
    e o erro (`aria-describedby`), e o rótulo, o campo e o erro rolam para a
    área visível (`scrollIntoView({ block: 'nearest' })`, respeitando o
    `scroll-padding` do cabeçalho fixo e da barra inferior). Antes o erro
    ficava só embaixo do campo, fora de região viva, com o foco no botão: no
    celular o campo ficava acima da tela e nada era anunciado. Vale para todo
    formulário com `useConnectedActionState` (regra central em
    `src/components/feedback/field-error-focus.ts`), para a decisão do link
    mágico e para a nota obrigatória da fila do portal. O foco só se move se
    ninguém o levou a outro controle enquanto o servidor respondia; sucesso e
    erro geral (`_form`, limite, erro inesperado) mantêm o foco no botão. Em
    "Editar cliente" o aviso de sucesso ou erro geral fica junto dos botões. O
    erro de campo usa `text-rose-700` no tema claro (o `rose-600` dava 4,33:1
    no `slate-50` da fila). Testes: `tests/e2e/erros-de-campo.spec.ts` e
    `tests/unit/ui/telas-e3.test.tsx`.
  - **Link que some com a navegação que ele faz.** O link marca
    `data-focus-after-navigation="<id>"` (`focusAfterNavigation(id)`,
    `src/components/ui/focus-after-navigation-attribute.ts`) e o
    `FocusAfterNavigation`, montado uma vez na casca do painel, leva o foco ao
    elemento `<id>` quando o endereço do link chega com o foco perdido (o
    roteador troca o endereço no mesmo commit da tela nova; desiste depois de
    15 s). "Limpar filtros" (barra e estados vazios do calendário) leva à
    lista "Filtrar por status"; "Anterior"/"Próxima" da paginação e as setas
    "Período anterior"/"Próximo período" do calendário, na primeira/última
    página ou no fim da faixa (1900–9998), viram texto indisponível com o mesmo
    `id` (`role="link"`, `aria-disabled`, `tabIndex=-1`: focável pelo script,
    fora da ordem do Tab), e o foco fica nele, no mesmo lugar. Na biblioteca
    (B-24), os chips de pasta e os links da trilha levam ao item atual da
    trilha (`#pasta-atual`, o `<span aria-current>` de "Todas as mídias" ou da
    pasta aberta, `tabIndex=-1`). O link que é recriado pela `key` do trecho
    da tela fica fora dela: os filtros da fila (D2-R1) e o "Todas as
    tarefas"/"Só as minhas" do quadro de tarefas (B-24: a `key` do cliente e
    do filtro ficou só no quadro, `TaskBoardBody`; o filtro e o "Nova tarefa"
    continuam montados).
  - **Depois de entrar** (Fase E): o "Entrar", o "Criar conta" do convite e
    o do primeiro acesso somem com a navegação para o painel, o portal ou o
    destino do `?voltar=`, e o foco caía no `<body>`. A Server Action que
    cria a sessão grava o cookie curto `rj_focus_after_login` (60 s, só o
    caminho de destino, legível pelo navegador; `markFocusAfterLogin` em
    `src/server/auth/session.ts`, que grava o caminho cru: o Next já o
    codifica no `Set-Cookie`, e codificar antes dava `%252F`, um destino que
    nunca batia com o endereço) e o `FocusAfterLogin`
    (`src/components/ui/focus-after-login.tsx`), montado uma vez no layout
    raiz, o consome na primeira tela depois do login: se ela é o destino e o
    foco se perdeu, leva o foco ao título da página (o `<h1>` do conteúdo;
    sem ele, o `<main>`), na navegação suave e na página inteira (o
    formulário enviado antes da hidratação). Quem já foi para outro controle
    continua onde está, e outra página aberta antes da do destino só descarta
    o cookie. Cookie em vez de parâmetro na URL: a URL do destino fica a do
    `?voltar=`, e recarregar não move o foco de novo (e2e `acesso.spec.ts`:
    "depois de entrar, o foco vai ao título da página (painel, destino do
    ?voltar= e portal)…"; `importacao.spec.ts` confere o título do painel
    focado no login com a senha antiga). **Decisão (revisão E3,
    E1-FOCO-LOGIN-LEITURA-DUPLA):** fica o foco no `<h1>` do destino. O
    anunciador de rotas do Next (`aria-live` assertivo) só fala na navegação
    suave quando o título da aba muda, e a fala do foco costuma interromper a
    dele; o foco no `<h1>` orienta e dá o ponto de partida certo do Tab. O
    `FocusAfterNavigation` segue o mesmo padrão: foca um controle de mesmo id,
    e em geral o título não muda.
  - **Espera na navegação** (revisão E3, NAV-SEM-ESTADO-DE-ESPERA): sem
    `loading.tsx` nas áreas logadas (o 403/404 sairia com 200), os itens do
    menu lateral, da gaveta, das barras inferiores e do menu do portal são
    `NavLink` (`src/components/layout/nav-link.tsx`, com `useLinkStatus`):
    enquanto a tela não chega, o item fica com `aria-busy="true"` e o ícone
    vira um indicador girando (parado com `prefers-reduced-motion`), no mesmo
    lugar e tamanho; o foco fica no item. A gaveta do celular só fecha quando a
    espera termina (ou na hora, se o item é a tela já aberta). E2e
    `tests/e2e/navegacao.spec.ts`.
  Descartado: devolver o foco "ao `<body>` e deixar o leitor de tela se virar"
  (o que havia), e trocar todo `disabled` por `aria-disabled` (o botão que já
  nasce indisponível entraria na ordem do Tab sem motivo). Os e2e conferem
  `document.activeElement` depois da ação (`toBeFocused` no alvo e, onde a
  falha era essa, que não é o `<body>`): `posts.spec.ts` (o "Salvar rascunho"
  durante e depois do salvamento automático; as setas das mídias, do preview e
  das páginas da biblioteca), `calendario.spec.ts` (o menu recusado sem
  conexão e com o post publicado por fora; "Limpar filtros" da barra e do
  estado vazio; a seta no fim da faixa), `tarefas.spec.ts` (o menu recusado com
  a tarefa excluída por fora; o título, que recebe o foco, depois do título
  vazio recusado),
  `planejamento.spec.ts` (o "Mudar situação" e o briefing que sai do filtro; o
  "Criar campanha" depois da recusa; o aviso que chega pela URL depois de
  criar e salvar campanha, registrar briefing e criar, salvar e excluir
  evento, B-22), `biblioteca.spec.ts` (a paginação; o detalhe fechado por Esc
  e por "Fechar" e a exclusão pelo detalhe, B-23; o chip da pasta e "Todas as
  mídias" pelo teclado, B-24), `tarefas.spec.ts` ("Só as minhas" e "Todas as
  tarefas" pelo teclado, B-24), `posts.spec.ts` (o post novo salvo, B-22) e
  `clientes.spec.ts` (o convite enviado e o cancelado, o acesso removido, os
  formulários de cliente, configuração e branding, o "Mudar papel"; o cliente
  cadastrado, B-22);
  `tests/unit/ui/button.test.tsx` confere o `Button` e o `unavailableProps`.
- **Sem conexão nos formulários** (decisão única para a classe, Fase B,
  bloco 3, item B1 das pendências; estendida a todos os blocos na revisão
  geral, B-19 e B-21): quando a conexão cai, o `fetch` da Server Action
  rejeita (`TypeError`); quando chega uma resposta que não é a da Server
  Action (o 502/503 em HTML do Caddy com o app reiniciando no deploy, a ação
  que o servidor atualizado não conhece mais), o cliente do Next lança um
  `Error` comum ("An unexpected response was received from the server.", ou o
  corpo de um `text/plain` com status de erro). Sem tratamento, o erro subia
  até `src/app/error.tsx` — a página inteira virava "Erro 500 … O ocorrido
  foi registrado" (falsa nas duas afirmações), o texto digitado se perdia, o
  foco caía no `<body>` e a casca do painel (a barra inferior no celular)
  sumia. A regra foi aplicada primeiro só no bloco 3; os formulários e as
  chamadas dos blocos 1 e 2 ficaram de fora (B-19), e a classificação só
  conhecia o `TypeError` (B-21). Como ficou
  (`src/components/feedback/action-connection.tsx`, textos em
  `src/shared/rules/connection.ts`):
  - **Classificação** (`connectionFailureKind`): `TypeError` = "sem
    conexão"; outro `Error` **sem `digest`** = "resposta inesperada"; o erro
    que o servidor lançou chega com `digest` (o defeito, que liga ao log; o
    `redirect()`, o `notFound()`, o `forbidden()`) e segue para a borda de
    cima, como antes. Cada caso tem o seu texto (`ConnectionMessages`:
    `offline` e `badResponse`); a resposta inesperada diz que o servidor não
    respondeu direito ("ele pode estar sendo atualizado") e pede para
    aguardar alguns instantes e tentar de novo. Nenhum dos dois afirma que
    nada mudou (não dá para saber se o pedido chegou).
  - **Formulário com a Server Action direto no `action`** (o envio nativo
    sem JavaScript continua funcionando): `withActionConnection(Formulário)`
    põe o componente dentro da `ActionConnectionBoundary`, e
    `useConnectedActionState(connection, acao, inicial, { messages })` fica
    no lugar do `useActionState`: o `onSubmit` dele guarda o rascunho do
    envio (`formDraftOf`: os valores de texto pelo nome, **sem senha** e sem
    arquivo), libera a borda quando o retorno chega e entrega `draft` (o
    `defaultValue` antes do valor inicial, enquanto nenhum retorno novo
    chegou) e `lostAlert` (o `ConnectionLostAlert`, junto do botão, que
    recebe o foco — o botão que o tinha foi recriado junto). Na falha depois
    de um envio, a borda monta o formulário de novo (o `useActionState` que
    lançou não volta a funcionar) com o rascunho. Aplicado em todos os
    formulários com `useActionState`: cliente (novo e edição), configuração
    de aprovação, convite (agência e cliente), "Dar acesso", "Mudar papel"
    (o aviso vai para o alerta do topo, `onLost`, como os botões de lista),
    branding, campanha, briefing, evento, "Excluir evento" (a borda fica
    dentro do diálogo, que continua aberto com o aviso), nova tarefa, as
    telas de acesso (entrar, esqueci a senha, redefinir, convite, primeiro
    acesso: o e-mail e o nome voltam, a senha nunca), "Comentar", o envio da
    página do post e "Sair" (aviso passageiro e o foco de volta no botão;
    a Server Action `sair` ganhou a assinatura do `useActionState`). Textos:
    `FORM_CONNECTION_MESSAGES` (edição: "O que você preencheu continua aqui:
    confira a conexão e envie de novo."), `CREATE_CONNECTION_MESSAGES`
    (cadastro: manda conferir em outra aba se o cadastro já não entrou, para
    não ficar em dobro), `AUTH_CONNECTION_MESSAGES` (digite a senha de novo)
    e os próprios de "Comentar", do envio e de "Excluir evento".
  - **Formulário que já depende de JavaScript** (o composer: campos
    controlados, salvamento automático): `useFallbackActionState` (o
    `useActionState` com `withConnectionFallback`) — a falha vira recusa com
    status 0 e o texto do caso, no retorno de sempre, junto dos botões; a
    tela e o foco ficam onde estavam.
  - **Chamada direta** (botões, diálogos, a biblioteca, a fila, o
    calendário, o quadro de tarefas, "Reemitir", os avisos no aparelho, o
    salvamento automático): `callActionSafely(() => acao(...), textos)`
    devolve a recusa `{ ok: false, message, errors: {}, status: 0 }`, que o
    chamador mostra como qualquer recusa; o erro com `digest` continua
    lançando. O `ActionButton` (`page-feedback.tsx`) usa o helper para todo
    botão de lista, com o aviso no topo; o `ConfirmButton` tem a rede de
    segurança por padrão (se o `onConfirm` lançar a falha de comunicação, o
    diálogo continua aberto com o aviso, que recebe o foco). Na biblioteca:
    "Nova pasta"/"Renomear" (o diálogo continua aberto com o nome digitado,
    o aviso e o foco no botão), "Excluir pasta", "Excluir" e "Mover" mídias
    (o aviso no topo). Os `try/catch` que pegavam qualquer erro (fila,
    calendário, tarefas, briefing, "Reemitir") passaram ao helper: o
    redirecionamento de sessão vencida e o defeito do servidor seguem para a
    borda de cima em vez de virar um "sem conexão" falso. Os avisos no
    aparelho passam as três Server Actions pelo helper e mantêm o próprio
    `try/catch` para as APIs do navegador (permissão, inscrição).
  - **Telas do link mágico:** `ConnectionBoundary` troca só o formulário pelo
    aviso com "Tentar de novo" (seção 21), porque lá a decisão pode ter
    chegado e a tela não relê.
  - **Cobertura:** `tests/unit/ui/action-connection-coverage.test.ts` (no
    estilo do `policy-coverage.test.ts`) varre `src/components` e os
    componentes cliente de `src/app`: `useActionState(` só no wrapper (o
    link mágico é a exceção registrada, com a própria borda), quem usa
    `useConnectedActionState` está dentro de `withActionConnection`, e toda
    Server Action importada de `@/app/_actions/` só é usada por um caminho
    protegido (dentro de `callActionSafely`, como argumento dos hooks ou
    como `action` de um `ActionButton`); chamada solta, apelido ou
    `<form action={acao}>` sem os hooks falham. Com os componentes de antes
    da correção, o teste falha em 44 pontos de 23 arquivos (20
    `useActionState` fora do wrapper e 24 usos de Server Action sem caminho
    protegido; entre eles os do bloco 3, que tinham a borda no formato antigo
    e passaram aos hooks).
  Limite conhecido: a borda só sabe que houve um envio em andamento; um
  defeito de renderização que estoure no mesmo quadro em que o retorno chega,
  antes de a borda ser liberada, seria lido como falha de comunicação (como
  já era com o `TypeError`). E2e com `page.route(…)` +
  `route.abort('internetdisconnected')` (e `route.fulfill({ status: 502,
  contentType: 'text/html' })` para a resposta inesperada) e
  `unrouteAll({ behavior: 'wait' })`: `aprovacao.spec.ts` (página do post:
  "Comentar", "Enviar para aprovação", "Revogar"; composer: "Enviar para
  aprovação" e "Salvar rascunho"; o 502 no "Comentar" e no "Salvar
  rascunho"), `clientes.spec.ts` ("Cadastrar cliente" e "Enviar convite"),
  `planejamento.spec.ts` ("Criar campanha" e "Excluir evento"),
  `tarefas.spec.ts` ("Criar tarefa"), `biblioteca.spec.ts` ("Nova pasta" e
  "Excluir" mídias), `acesso.spec.ts` ("Entrar" e "Sair"),
  `fila-portal.spec.ts` (comentário da fila) e `avisos.spec.ts` ("Ativar
  avisos"); cada um confere o texto preservado, a mensagem certa, que o
  "Algo deu errado do nosso lado" não aparece e que o foco não está no
  `<body>`. `tests/unit/ui/action-connection.test.ts` confere a
  classificação, os textos e os helpers. Descartado: trocar a Server Action
  do `action` por uma função do cliente em todo formulário (perderia o envio
  sem JavaScript) e conferir `navigator.onLine` antes de enviar (não pega a
  conexão que cai no meio do envio).
- **CSS do build** (componentes sem variante dentro de `@apply`): de vez em
  quando o build saía com uma regra do tema escuro de um componente sem uma
  declaração — `.btn-primary:where(.dark,.dark *){color:var(--color-slate-950)}`
  sem o `background-color` (texto quase preto sobre o fundo escuro da tela),
  e, nas mesmas condições, `.btn-secondary` escuro sem o `border-color` e
  `.btn-ghost` escuro sem o `color`. **Causa:** um defeito do lightningcss
  (o minificador que o Tailwind usa no `optimize` do build, 1.33.0; o mesmo
  código está no 1.0.0-alpha.72 embutido no Next). Ao juntar regras irmãs com
  o mesmo seletor (`CssRuleList::minify`), ele guarda num mapa a posição de
  cada regra; quando junta a última regra na anterior e a remove da lista, a
  chave dela fica no mapa com a posição velha. A regra seguinte entra nessa
  mesma posição, e a busca no mapa (por hash com chave aleatória a cada
  processo) pode achar a chave velha, que então aponta para a própria regra
  nova: ela é tomada por duplicata e apagada. No `@apply` com variantes, cada
  `disabled:`/`aria-disabled:`/`dark:` vira uma regra aninhada; as quatro do
  estado desabilitado se juntam (o caso acima) e a primeira do `dark:` cai
  na posição liberada. Acontece com chance da ordem de 1 em 100 por
  componente afetado e por processo — não depende da pasta nem da máquina, e
  o cache do build do Turbopack pode repetir uma saída quebrada no build
  seguinte. Medido: 26 de 1000 processos do `optimize` sobre o CSS antigo
  perderam uma declaração (13 no `.btn-ghost`, 5 no `.btn-primary` — 1 com
  os dois — e 9 no `.btn-secondary`); 1 de 21 builds completos do Next saiu
  quebrado; o lightningcss instrumentado mostra 4 remoções e 3 regras em
  posição liberada no CSS antigo e nenhuma no novo. **Decisão:** no `globals.css`,
  `@apply` só com utilidades sem variante, e cada estado é uma regra
  explícita — `.btn-primary:hover` dentro de `@media (hover: hover)`,
  `:focus-visible`, `:disabled` com `[aria-disabled="true"]`,
  `:where(.dark, .dark *)` e o hover escuro —, o mesmo para `.btn-secondary`,
  `.btn-danger`, `.btn-ghost`, `.card`, `.input`, `.label`, `.eyebrow` e o
  `body`. Sem regras irmãs a juntar, o minificador não remove nada: o CSS
  gerado é byte a byte o do build bom anterior (cores, hover, foco e
  desabilitado iguais nos dois temas), e 1000 de 1000 processos (400 com o
  arquivo inteiro comparado por hash) deram a mesma saída. A configuração do
  minificador ficou como estava (desligar a minificação ou trocar de
  minificador mexeria em todo o CSS para contornar um caso que a regra
  explícita elimina). **Conferência depois do build:**
  `scripts/check-built-css.mjs` (`npm run check:css`) lê os `.css` de
  `.next/static` e exige as 33 declarações essenciais dos componentes nos
  dois temas (`ESSENTIAL_RULES`; a última regra com o seletor vence, como no
  navegador); faltando alguma, sai com código 1 e a mensagem "O CSS gerado
  pelo build está incompleto", com o componente, o tema e a declaração, e
  manda rodar o build de novo. Roda no Dockerfile logo depois do
  `npm run build` (a imagem não é gerada com o CSS quebrado; DEPLOY.md, 3 e
  10.3) e no CI depois do build. Testes: `tests/unit/infra/check-built-css.test.ts`
  (CSS bom e dois quebrados de builds reais em `tests/fixtures/css/`, valor
  trocado, hover ausente, o `globals.css` atual compilado pelo Tailwind e a
  ligação no `package.json`, no Dockerfile e no CI) e
  `tests/unit/ui/theme-css.test.tsx` ("nenhuma variante (dark:, hover:,
  disabled:...) dentro de @apply…"). O e2e de contraste da galeria
  (`galeria-polimento.spec.ts`) tira o mouse de cima antes de medir, para a
  medida ser a da cor de repouso e não a do `:hover`. Vale reconferir ao
  atualizar o Tailwind, o lightningcss ou o Next: a checagem pega a volta do
  defeito nos componentes, e a regra sem variante no `@apply` evita a
  condição que o dispara.

## 16. Fase B — clientes e usuários: como ficou e decisões

Passo B1: clientes, configurações do cliente, branding da agência, usuários
e convites. Onde mora cada coisa:

- `src/server/modules/clients`: `queries.ts` (`listClients`,
  `getClientDetail`, `getClientForEdit`, `findClientByUlid` sem escopo,
  `getClientLogo`, `listClientOptions`/`resolveClientSelection` para o
  seletor das próximas telas), `actions/` (`create-client`, `update-client`,
  `save-client-settings`, `client-logo`), `rules.ts` (textos e regras puras),
  `logo-storage.ts` (disco) e `logo-image.ts` (file-type + sharp, só no
  envio), `form-actions.ts` (inclui `uploadClientLogoRequest`, chamado pelo
  route handler do envio da logo).
- `src/server/modules/settings`: `agency.ts` (as três chaves, leitura com
  cache, reserva no `.env`), `actions/save-agency-branding.ts`, `queries.ts`,
  `form-actions.ts`. `src/server/mail/branding.ts` só re-exporta (o worker
  lê o mesmo cache).
- `src/server/modules/users`: novos `actions/change-user-role.ts`,
  `actions/resend-invitation.ts`, `actions/client-membership.ts`,
  `role-change.ts` (`canChangeRoleOf`, usado pelo caso de uso e pelas telas) e as
  consultas `listAgencyUsers`, `listPendingInvitations`, `inviteFormOptions`,
  `getClientPeople`. Os casos de uso de convite, cancelamento e ativação da
  Fase A foram reaproveitados sem mudança de regra.
- Schemas zod puros em `src/shared/schemas/{clients,settings,users}.ts`;
  fusos do cadastro em `src/shared/rules/timezones.ts`; avisos depois de
  redirecionar em `src/shared/panel-notices.ts`.
- Telas: `/painel/clientes`, `/painel/clientes/novo`,
  `/painel/clientes/<ulid>`, `/painel/clientes/<ulid>/editar`,
  `/painel/configuracoes`; route handler `/api/clientes/<ulid>/logo` (GET
  entrega, POST recebe o envio). Server
  Actions finas em `src/app/_actions/{clients,users,settings}.ts`, que
  chamam `refresh()` no sucesso (a tela relê os dados na mesma resposta).
  Componentes em `src/components/{clients,users,settings,feedback}`, mais
  `layout/back-link`, `layout/future-section` e `ui/color-field`.

Decisões e diferenças em relação ao Laravel:

- **Cadastro e edição de cliente existem** (no Laravel não havia tela, rota
  nem caso de uso, CLIENTES-186; o `docs/MANUAL.md` do Laravel mandava
  "cadastrar o cliente"). Cadastrar: ClientPolicy `create`
  (`clients.create`: owner e admin). Editar dados, logo e configuração:
  `update` no cliente (`clients.update`: owner, admin e o gestor vinculado);
  cliente alheio responde 403 por ULID, cliente excluído 404. Campos: nome,
  razão social, documento (até 32), fuso IANA (Brasil primeiro, depois os
  demais do runtime), início do contrato, situação (Ativo/Pausado/Encerrado),
  observações e a cor (`brand_colors.primary`, `#RRGGBB` em maiúsculas; as
  outras chaves de `brand_colors` ficam). `created_by` = quem cadastrou.
  Auditoria `created`/`updated` com as colunas do Client (CLIENTES-010). Não
  há arquivar nem excluir pela tela: a exclusão definitiva é a da LGPD
  (seção 30).
- **`client_settings` continua opcional** (CLIENTES-015): cadastrar o
  cliente não cria a linha. "Editar configuração" a cria na primeira
  gravação (ClientSettingPolicy `update` no cliente e, sem linha, `create`) e
  audita `created`; depois, `updated`. O formulário parte dos padrões da
  migration (aprovação obrigatória, 48 h), que é o que a criação de post
  assume na ausência da linha (CLIENTES-016). A página continua mostrando
  "Não" para os Sim/Não sem linha, como o Laravel (CLIENTES-139/185), mas
  avisa "Ainda sem configuração salva: os posts novos deste cliente pedem
  aprovação com prazo de 48 h", para a tela não contradizer o fluxo.
  `min_approvals` e `notify_channels` não estão no formulário (nenhum fluxo
  os consulta, CLIENTES-020; ficam como gravados). `brand_guidelines` passou
  a ser editável e aparece na página ("Diretrizes da marca"); prazo de
  decisão de 1 a 720 horas.
- **Página do cliente:** além do que o Laravel mostrava, o bloco "Dados do
  cliente" (situação, documento, início do contrato, cor, logo, observações;
  no Laravel só na exportação, CLIENTES-283; `tests/integration/clients/pages.test.ts`:
  "detalhe: "Dados do cliente" mostra situação, CNPJ ou CPF, …"). O selo da
  situação aparece aqui e na lista (no Laravel só na lista, TELAS-415); a
  situação continua sem mudar nada nas telas, como no Laravel (só o envio
  automático do relatório mensal filtra os ativos). Os blocos de módulos futuros
  (a LGPD, só para quem tem `update`, CLIENTES-128, virou bloco real no passo
  D3b, seção 30; os "Últimos
  posts" saíram daqui no passo C1, seção 18, as contas do Instagram no passo
  C1 da Fase C, seção 24, e a nuvem no passo C3, seção 26) apareciam
  como `FutureSection`, dizendo o que virá e quando (o verbo concorda com o
  módulo: `verb` = "chega" ou "chegam" em `FutureSection` e `ComingSoon`, por
  `arrivalTitle`; um "chega" fixo dava "A exportação e a exclusão de dados
  chega…" e "Os relatórios chega…", B-29), **sem mostrar dado**
  mesmo que o banco já tenha (o seed tem contas e posts): os links e ações
  desses blocos ainda não existem. "Pessoas com acesso" ordena por nome
  (CLIENTES-307), marca "Desativado" e tem estado vazio (AUTH-330); marca
  "contato principal" quando o vínculo vem com `is_primary_contact`
  verdadeiro (no Laravel a coluna era gravada e nunca lida, AUTH-333: o
  aceite de convite continua gravando falso, e o dado só chega marcado pelo
  importador ou pelo seed). Telas de
  registro têm o link de volta (TELAS-421) e o título visível também no
  celular (`PageHeader titleOnMobile`; o cabeçalho do celular mostra a área).
- **Lista de clientes:** como no Laravel, sem paginação nem busca
  (CLIENTES-282, TELAS-413): tabela a partir de 640 px e cartões abaixo,
  contagens de contas e posts de qualquer status sem os excluídos
  (CLIENTES-307). Ordem por nome com a collation ICU `und-x-icu` do Postgres
  (sem diferenciar maiúsculas nem acentos, como a `utf8mb4_unicode_ci`,
  CLIENTES-189); vale para usuários e pessoas também. A imagem `postgres:16`
  oficial e o Postgres do CI têm ICU. Estado vazio de quem enxerga todos os
  clientes: "Nenhum cliente cadastrado" com o botão "Novo cliente"
  (CLIENTES-281); dos demais, o texto do Laravel.
- **Logo do cliente:** o Laravel guardava `logo_path` e servia como WebP,
  mas não tinha envio. Aqui: PNG, JPEG ou WebP de até 2 MB, tipo conferido
  pela assinatura (file-type; SVG e GIF recusados), regravado com o sharp em
  WebP de até 512 px (tira metadados e qualquer conteúdo que não seja a
  imagem), em `STORAGE_PATH/clients/<id>/logo-<ulid>.webp` (ULID novo a cada
  envio; o antigo é apagado depois do commit, o novo é apagado se o banco
  falhar). Entrega em `/api/clientes/<ulid>/logo` (não em
  `/api/midia/logo/...`, para não cruzar com o módulo de mídia):
  `image/webp`, `private, no-cache` com `ETag` forte e `Last-Modified` (304
  quando nada mudou; revisão E3, o mesmo regime da mídia, seção 7), `nosniff`;
  a URL leva `?v=<arquivo>`
  para o navegador não mostrar a antiga. Sem sessão → 401 (o Laravel
  redirecionava para o login; é uma imagem), cliente alheio → 403, sem logo
  ou arquivo ausente → 404. O cabeçalho do portal usa a logo
  (CLIENTES-211, TELAS-026). A página de aprovação por link (sem login)
  ainda não existe: a logo dela (URL assinada?) fica para o passo da
  aprovação. **Envio por route handler, não por Server Action**
  (`POST /api/clientes/<ulid>/logo`): uma Server Action acima do limite de
  corpo faz o Next lançar o 413 antes do caso de uso, e a pessoa via a página
  genérica "Erro 500" (o `fetch` da Server Action rejeita); e aumentar o
  `serverActions.bodySizeLimit` valeria para todas as Server Actions,
  inclusive as públicas sem login. Assim as Server Actions ficam no padrão de
  1 MB e o route handler (`uploadClientLogoRequest`) confere mesma origem,
  sessão (sem ela, 401 com mensagem, não o HTML do login), lê o corpo com
  teto próprio (`LOGO_REQUEST_MAX_BYTES` = 2 MB + 64 KB,
  `src/server/lib/request-body.ts`: `Content-Length` acima → 413 sem ler;
  envio em partes → para de ler ao passar) e chama o caso de uso. Acima do
  teto: 413 com "A logo pode ter no máximo 2 MB..." no campo. O formulário
  confere tamanho e tipo no navegador antes de enviar (`checkLogoFile`; a
  foto de 9 MB nem sai do aparelho), manda por `fetch` pedindo JSON e
  atualiza a tela (`router.refresh()`); sem JavaScript, o envio nativo do
  formulário recebe um 303 de volta à edição com `?aviso=logo-salva` ou
  `?erro=logo-recusada`/`logo-falhou` (chaves conhecidas, `PANEL_ERRORS`; o
  401 vai para o login). **Proxy e corpo:** o `src/proxy.ts` faz o Next
  guardar em memória o corpo de toda requisição antes de qualquer handler (e
  da autenticação), até `experimental.proxyClientMaxBodySize` (padrão 10 MB),
  e acima disso entrega o corpo **cortado, sem erro**. Ficou em 3 MB: menos
  memória por requisição antes do login, e acima do teto da logo (o teste de
  `next.config.ts` confere), para um corpo cortado nunca parecer completo.
  O envio de mídia (até 100 MB) saiu do matcher do proxy (seção 17). **Logo da agência não
  existe:** o Laravel só tem três configurações (nome, e-mail de suporte e
  cor, CLIENTES-040).
- **Branding da agência:** mesmas três chaves (outra chave lança
  "Configuração desconhecida", CLIENTES-040), gravadas como string JSON no
  `jsonb` (CLIENTES-279), sem auditoria. Cache no Redis
  `<REDIS_PREFIX>:settings:agency` por 3600 s (CLIENTES-042), lido pelo web e
  pelo worker: o nome salvo vale também nos e-mails da fila (no Laravel só
  em requisições web, CLIENTES-202). As três gravações vão numa transação
  (no Laravel eram soltas, CLIENTES-204). **Corrida leitura × gravação:** um
  leitor que lesse o banco antes do commit e gravasse o cache depois
  deixaria o valor antigo por 1 h. O cache só é preenchido por script Lua
  com tíquete: a versão (`:version`) lida antes do banco; o script recusa se
  a versão mudou ou se há gravação em andamento (`:writing`). Antes do
  commit, a gravação sobe a versão, marca `:writing` (vence sozinha em 60 s)
  e apaga o cache (Redis fora → desfaz e responde 503); depois do commit (ou
  da falha dele), sobe a versão, desmarca e apaga de novo. Se essa segunda
  etapa falhar (log em nível de erro), a marca impede preencher o cache até
  vencer, e quem lê o banco depois disso já vê o commit. Leitura com o Redis fora (ou lento,
  250 ms) vai direto ao banco: a tela não espera o Redis por causa do nome
  da agência. **Banco fora do ar** (CLIENTES-044, decisão registrada na
  integração da revisão geral): as telas leem o branding por
  `getShellBranding`, que, como o middleware `ApplyAgencySettings` do
  Laravel, segue com o `.env` (aviso no log) quando o cache está vazio e o
  banco não responde; o título e o rodapé da página de erro saem com o nome
  do `.env`. A leitura sem reserva (`getAgencyBranding`) fica para quem não
  tem como seguir sem o banco: o formulário de Configurações (que grava no
  banco) dá a página de erro, e o `send-mail` do worker falha (uma
  tentativa, como uma falha de SMTP) em vez de mandar ao cliente um e-mail
  com o nome do `.env`, que pode não ser o que a agência salvou
  (white-label). Teste em `tests/integration/shell/shell-queries.test.ts`.
  Salvar chama `refresh()`: o cabeçalho já mostra o nome novo na
  resposta (CLIENTES-043). **E-mail de suporte de reserva:** variável nova
  `AGENCY_SUPPORT_EMAIL` (vazia por padrão = sem rodapé; texto que não é
  e-mail recusa o start com a dica de correção, pela mesma regra `z.email()`
  do campo); o padrão do
  Laravel (`contato@example.com`) é um endereço de exemplo que apareceria nas
  telas públicas. **Validação do e-mail** (CLIENTES-309, também no convite):
  `z.email()` do Zod, mais estrito que a regra `email` do Laravel (exige
  domínio com TLD e recusa `!#$%&*/=?^{|}~` na parte local); para endereço
  de suporte e de convite, o mais estrito evita erro de digitação e não
  recusa endereço real. Limites (nome até 80, e-mail até 255) com mensagem
  pt-BR (no Laravel, chave crua, CLIENTES-090). A cor primária continua
  valendo só como reserva da cor do cliente (CLIENTES-203).
- **Configurações:** seções na ordem do Laravel; "Saúde do sistema" chegou no
  passo D3a da Fase D (seção 29; até lá era um `FutureSection`). Retorno das ações de lista (desativar/ativar,
  mudar papel, cancelar e reenviar convite, remover acesso, remover logo) no
  alerta do topo da página (`PageFeedbackProvider`: verde no sucesso,
  vermelho no erro, AUTH-190; um retorno por vez — o erro novo toma o lugar
  do sucesso e vice-versa, onde o Laravel mostrava o verde acima do vermelho,
  TELAS-385; e2e `biblioteca.spec.ts`, "sem conexão: … (B-19, TELAS-385)"); os formulários (branding, convite, cliente)
  mostram o próprio retorno acima dos campos, com o erro de cada campo
  abaixo dele, inclusive o do nome do convite (AUTH-327). Confirmações num
  diálogo (Radix) em vez de `confirm()`, que quebrava com apóstrofo
  (CLIENTES-197). Depois de convidar, nome e e-mail limpam e o papel
  continua (AUTH-041).
- **Mudar papel** (não existia, AUTH-312): só owner/admin da agência
  (`seesEveryClient`) e com a UserPolicy `update` no alvo
  (`canChangeRoleOf`, em `src/server/modules/users/role-change.ts`, usado
  pelo caso de uso e pelas telas). A UserPolicy sozinha não basta: o
  aprovador do cliente (`client_admin`) tem `users.manage` e enxerga os
  colegas, e passaria no `update` — promoveria um visualizador, rebaixaria
  outro aprovador e, como o papel de todos os vínculos acompanha o global,
  mudaria o vínculo do alvo com um cliente que ele não alcança. Ninguém muda o próprio papel; o papel fica no mesmo
  tipo do usuário (agência ↔ agência, cliente ↔ cliente: o tipo decide
  painel × portal; trocar de tipo é convite novo); dar ou tirar "Proprietário"
  só por owner; o último owner ativo não perde o papel (mesma trava de
  transação da desativação). O papel dos vínculos em `client_user`
  acompanha o papel global (ele escolhe os destinatários, AUTH-069).
  Auditoria explícita `role_changed` (log `User`, `attributes`/`old` com o
  papel): no Laravel a atribuição de papel não era auditada (AUTH-313), mas
  aqui é uma decisão de segurança feita pela tela. **Aprovador que passa a
  visualizador perde o link mágico** (B-01, divergência de segurança do
  Laravel, APROVACAO-329, seção 21): na mesma transação, os links de
  aprovação ainda válidos (não revogados e não vencidos; de post e de lote)
  enviados ao e-mail dele, comparado sem diferenciar maiúsculas, são
  revogados em todos os clientes a que ele está vinculado, e o retorno diz
  "{nome} agora é Visualizador do cliente. Os links de aprovação enviados a
  essa pessoa deixaram de valer." Voltar a aprovador não ressuscita nada.
- **Ativar/desativar** continua só para a equipe da agência (AUTH-056;
  usuário do cliente → 404 no caso de uso). Usuário do cliente perde o
  acesso por "Remover acesso" na página do cliente, que também revoga os
  links de aprovação dele (abaixo). Desativar revoga, na mesma transação, os
  links ainda válidos enviados ao e-mail da pessoa em todos os clientes; como
  o link só é emitido a aprovadores do cliente, isso só alcança link desse
  e-mail vindo de outro caminho (dado importado do Laravel), e só então o
  retorno acrescenta "os links de aprovação enviados a ele(a) deixaram de
  valer" (sem link, o texto do Laravel, AUTH-122). **Estado pretendido
  (decisão, divergência do `ToggleUserActive` do Laravel, revisão E4,
  AUTH-046):** "Desativar" manda `active: false` e "Ativar" manda `true`
  (`alternarUsuario(ulid, active)` → `toggleUserActive(ctx, ulid, { active })`,
  validado com Zod em `setUserActiveSchema`). O Laravel invertia o estado que
  encontrava: com a página desatualizada (dois administradores, outra aba),
  tocar em "Desativar" num usuário que outra pessoa já desativou o
  **reativava**, logo depois de confirmar "Desativar X? A pessoa perde o
  acesso imediatamente." — e desfazia a desativação de um colaborador
  desligado ou de uma conta comprometida. Agora, se o estado já é o pedido,
  nada muda (sem auditoria nova, sem revogar nada de novo) e o retorno é
  neutro e diz o estado atual ("{nome} já estava desativado(a). Nada mudou." /
  "{nome} já estava ativo(a). Nada mudou."); a tela se atualiza para o estado
  real. A busca (404 para usuário do cliente ou inexistente) e a policy (403)
  valem sempre; as regras da mudança (não alterar a si mesmo, só owner
  desativa owner, último owner ativo, revogar os links) só quando há mudança
  de fato. Estado ausente ou inválido → 422 "Não deu para saber se era para
  ativar ou desativar. Atualize a página e tente de novo."
  (`tests/integration/users/toggle-user-active.test.ts`: "página
  desatualizada: "Desativar" num usuário que outra pessoa já desativou não o
  reativa; responde o estado atual, sem auditoria nova e sem revogar nada de
  novo (revisão E4)"; e2e `clientes.spec.ts`: "Configurações com a página
  desatualizada: "Desativar" num usuário que outra aba já desativou não o
  reativa; a mensagem diz o estado atual e a tela se atualiza (revisão E4)").
- **Reenviar convite** (no Laravel, convidar de novo o mesmo e-mail): exige
  poder cancelar o convite (`revoke`, mesmo escopo), recusa aceito ou
  cancelado (409; vencido pode) e faz um convite novo pelo `inviteUser`, que
  confere tudo de novo, revoga o antigo e manda o e-mail com mais 7 dias.
- **Acesso a clientes (`client_user`)** (no Laravel só pelo aceite do
  convite, AUTH-221): "Dar acesso" e "Remover acesso" na página do cliente,
  com a `ClientPolicy::manageTeam` que o Laravel tinha sem tela
  (`clients.manage_team` ou `users.manage` no cliente) e a UserPolicy `view`
  sobre a pessoa (um gestor só vê, e portanto só vincula, quem divide
  cliente com ele). Só gestor e criador da agência entram assim (owner/admin
  já enxergam tudo; usuário do cliente entra por convite); o papel do
  vínculo é o papel global, como no aceite (AUTH-033). Ninguém remove o
  próprio acesso. Os dois gravam na auditoria do cliente
  (`member_added`/`member_removed`, com `user_id` e papel): o pivot não era
  auditado no Laravel, mas é decisão de acesso. **"Remover acesso" revoga o
  link mágico** (B-01, APROVACAO-329, seção 21): na mesma transação, os links
  de aprovação ainda válidos (de post e de lote) enviados ao e-mail da pessoa
  **para este cliente** são revogados (`revokeValidLinksOfEmail`, e-mail sem
  diferenciar maiúsculas); os do mesmo e-mail em outro cliente continuam
  valendo. O link revogado mostra "Link indisponível" e a decisão por ele
  recebe 410. Para usuário do cliente, o diálogo diz "A pessoa deixa de ver
  este cliente na próxima página que abrir, e os links de aprovação e de
  galeria enviados a ela para este cliente deixam de valer." (texto em
  `MESSAGES.memberUnlinkConfirm` de `src/server/modules/users/rules.ts`, com
  teste em `tests/unit/users/messages.test.ts`; os links de orçamento e de
  contrato também caem, seção 37) e o retorno, "{nome} não tem mais
  acesso a {cliente}. Os links de aprovação enviados a essa pessoa para este
  cliente deixaram de valer." Antes a tela prometia que a pessoa perdia o
  acesso e ela continuava abrindo o link do e-mail e decidindo (com
  publicação automática, o post ia para Agendado). **Corrida com o envio:**
  quem emite links (envio, reemissão, lembrete) lê os aprovadores com `FOR
  SHARE` nas linhas de `client_user` e `users` (`approversOf(..., { forLinks:
  true })`): o envio que leu a pessoa termina antes de a remoção, a troca de
  papel ou a desativação revogar (e o link dele é revogado junto), e o envio
  que chega durante a remoção espera e já não a encontra (testes
  determinísticos em `tests/integration/approvals/access-revocation.test.ts`).
- **Convite pela página do cliente:** papéis de `invitableRoles` filtrados
  pela InvitationPolicy para aquele cliente (gestor: só papéis de cliente;
  owner/admin: também papéis de agência com cliente, seção 5.1), aprovador
  pré-selecionado; lista os convites pendentes do cliente que a policy deixa
  ver. Em Configurações, só papéis de agência, gestor pré-selecionado
  (AUTH-038, AUTH-039), e a lista mostra todos os pendentes (AUTH-219). A
  Server Action de Configurações (`convidarEquipe`) chama o caso de uso com
  `scope: 'agency'`: papel de cliente num pedido montado à mão recebe
  "Escolha um papel válido." no campo do papel (o `in:` do Laravel,
  AUTH-117) e um `clientUlid` é ignorado. Convite pendente de cliente
  excluído (soft delete) aparece sem o nome do cliente, como a relação nula
  do Laravel (AUTH-188). `listAgencyUsers` filtra cada linha pelo `view` da
  UserPolicy (o `viewAny` também deixa passar o gestor, por `users.invite`).
  Só a equipe da agência convida (o client_admin recebe 403: o portal não tem
  tela de convite), e o gestor recebe a resposta neutra para e-mail com conta
  ou com convite de outro escopo (seção 5.1, B-02). Limite de 30 convites por
  hora por usuário (`RATE_LIMITS.invite`; no Laravel não havia, AUTH-328).
- **Avisos depois de redirecionar** ("Cliente cadastrado...") vão na URL só
  como chave conhecida (`?aviso=cliente-criado`, `PANEL_NOTICES`), nunca como
  texto.
- **Tamanho dos campos e do corpo das Server Actions:** todo campo de texto
  dos formulários (B1, B2 e telas de acesso) tem `maxLength` igual ao
  limite do schema (observações e diretrizes: 10.000; nomes e e-mails: 255;
  nome da agência: 80; pasta: 80; busca: 100; senha: 1.024), com as
  constantes exportadas dos schemas (o teste
  `tests/unit/ui/form-limits.test.tsx` confere). O navegador corta o que for
  colado além disso, inclusive sem JavaScript. As quebras de linha do
  `<textarea>` são gravadas como `\n` (o navegador conta cada uma como 1
  caractere e envia `\r\n`): o limite do servidor é o mesmo da tela. Rede de
  segurança para o corpo acima de 1 MB (o `bodySizeLimit` padrão, em que o
  Next recusa com 413 antes do caso de uso e a tela ia para a página
  genérica "Erro 500"): `useFormSizeGuard` (`src/components/ui/form-size-guard.ts`)
  no `onSubmit` dos formulários de cliente, configuração, branding e convite
  (e a mesma conta no diálogo de pasta) estima o corpo (campos + o estado
  anterior do `useActionState`, que vai junto) e, acima de 1 MB menos 64 KB,
  cancela o envio e mostra "O formulário ficou grande demais para enviar (o
  limite é de 1 MB)... Resuma o texto e tente de novo." no alerta do
  formulário. O `action` continua sendo a Server Action (sem JavaScript o
  envio nativo funciona, com o `maxLength` aplicado pelo navegador). O e2e
  `clientes.spec.ts` remove o `maxLength` e cola 1,1 MB para conferir.
- **Validação do navegador desligada** (TELAS-427, divergência): todo
  `<form>` com campo de texto leva `noValidate`, e quem responde campo vazio,
  e-mail malformado ou confirmação diferente é o servidor, em pt-BR, no
  próprio campo ("Informe seu e-mail.", "Informe um e-mail válido."...). No
  Laravel, `required`, `type="email"` e `maxlength` faziam o navegador barrar
  o envio com a mensagem dele, no idioma do navegador. O `maxLength` continua
  (impede de digitar além do limite, sem bloquear o envio). Só a busca da
  biblioteca e do seletor de mídia (campo `search`, sem regra) ficam sem
  `noValidate`. Teste: `tests/unit/ui/form-novalidate.test.ts` (lê todo
  `<form` de `src/`).
- **Texto livre sem controle nem direção** (`src/shared/rules/text.ts`): os
  schemas tiram o byte NUL (o Postgres recusa em `text`: era erro 500) e os
  demais controles e os de direção do Unicode antes de aparar e validar o
  tamanho. Uma linha (`cleanSingleLineText`: nome e razão social e documento
  do cliente, nome da agência, nome no convite, no aceite e no primeiro
  acesso): tabulação e quebra de linha viram espaço. Várias linhas
  (`cleanMultilineText`: observações, diretrizes da marca): as quebras de
  linha ficam. Só controle → vazio → a mensagem do campo obrigatório (ou
  `null` no opcional). Senha e token não passam pela limpeza (a senha vira
  hash; o token é conferido pelo hash) e e-mail com controle cai na
  validação de e-mail. ULID de cliente malformado no convite (até com NUL) é
  "cliente não encontrado" no campo, não consulta.
- **Dado do usuário longo e sem espaço não alarga a tela** (a mesma regra
  do MOBILE-03 na biblioteca, seção 17): nome do cliente (até 255), nome e
  e-mail de pessoas e convites, observações e diretrizes com endereço longo.
  Texto ao lado de ícone num flex fica num elemento próprio com `min-w-0` e
  `overflow-wrap: anywhere` (o `BackLink` "← <cliente>" da edição; o nome no
  cartão da lista, com o selo `shrink-0`); linhas de e-mail, observações,
  documento e diretrizes quebram em qualquer ponto; na tabela da lista o
  nome quebra em vez de empurrar as colunas para fora do cartão
  (`overflow-hidden`). Os grids das páginas do cliente usam `grid-cols-1`
  no celular: sem trilha definida, a coluna implícita crescia até o
  min-content do maior texto (até um nome com `truncate`) e alargava todos
  os cartões. Nome da agência e do usuário na barra lateral, no menu do
  celular e na tela de entrada também quebram. O e2e de `clientes.spec.ts`
  (pessoa do e2e com nome de 120 e e-mail de 90 caracteres, cliente de 120,
  convite de 200) confere `scrollWidth == clientWidth` na lista, na edição,
  no detalhe, em Configurações, na barra lateral e no menu, no celular e no
  desktop.
- **Seletor de cliente pronto para as próximas telas:**
  `resolveClientSelection(ctx, ?cliente, 'optional' | 'required')` e
  `<ClientSelector>`. Diferenças do Laravel (TELAS-053, TELAS-054, AUTH-332):
  ULID de cliente que existe e o usuário não alcança → 403 pela policy (no
  Laravel, visão agregada ou 404); inexistente → 404; malformado (`?cliente=abc`)
  → 404 no modo `required`, como o `firstWhere` nulo do Laravel (MIDIA-029), e
  visão agregada no `optional` (TELAS-053); vazio ou só espaços = sem
  cliente (`filled()`); o seletor mantém os
  outros filtros da URL (no Laravel eram descartados, TELAS-384) e troca
  pelo botão "Ver", sempre visível (desde o passo C1 não envia mais ao mudar
  a opção: a seta do teclado trocava de página, WCAG 3.2.2). O formulário
  remonta (`key` com o cliente escolhido, só ele) quando o cliente da tela
  muda sem recarregar: a lista usa `defaultValue`, e o "Calendário" do menu,
  que volta a "Todos os clientes", deixava a lista no cliente anterior, e o
  "Ver" levava de volta a ele (passo C2, rodada 1; e2e em
  `calendario.spec.ts`). Os filtros mantidos ficam fora da `key` (rodada 2):
  os campos ocultos se atualizam sozinhos, e a busca da Biblioteca reescreve
  a URL enquanto se digita — com eles na `key`, a lista remontava a cada
  busca, e quem já tinha voltado ao seletor perdia o foco (para o `<body>`)
  e a escolha ainda não enviada (WCAG 2.4.3; e2e em `biblioteca.spec.ts`,
  com a tela da busca segurada por `page.route` até a escolha).
- Nenhuma dependência nova; nenhuma mudança de schema (sem migration).

## 17. Fase B — mídia: como ficou e decisões

Passo B2: biblioteca de mídia, pastas, envio, derivados, entrega autenticada,
ponte pública para a Meta e o validador das regras da plataforma. A nuvem
(Google Drive/OneDrive: OAuth, Picker, importação) veio no passo C3 da Fase C
(seção 26). Onde mora
cada coisa:

- `src/server/storage` (disco, seção 7); `src/server/lib/file-response.ts`
  (resposta em stream com `Range`, `Content-Disposition` em ASCII e UTF-8).
- `src/server/modules/media`: `queries.ts` (`getMediaLibrary`,
  `findMediaAssetByUlid`/`findMediaFolderByUlid` sem escopo,
  `findFolderInClient`, `listClientFolders`, `toMediaAssetView`), `access.ts`
  (permissões no cliente), `upload-stream.ts` (corpo em stream para `tmp/`),
  `media-tools.ts` (file-type, sharp, ffprobe, ffmpeg), `jobs.ts`
  (derivados e limpeza), `delivery.ts` (arquivo da entrega autenticada),
  `public-url.ts` (ponte `/m/<token>`, `MediaBridgeError`), `rules.ts`
  (textos e nomes no disco), `actions/` (`upload-media`, `delete-media`,
  `move-media`, `folders`) e `form-actions.ts` (inclui `uploadMediaRequest`,
  chamado pelo route handler do envio).
- Código puro: `src/shared/rules/media.ts` (allowlist, tamanhos, rótulos,
  conferência no navegador), `src/shared/rules/platform-media.ts`
  (validador da plataforma), `src/shared/rules/text.ts` (limpeza de texto
  livre), `src/shared/media-routes.ts`,
  `src/shared/schemas/media.ts`, `src/shared/enums/media-processing-status.ts`.
- Rotas: `/painel/biblioteca`; `POST /api/midia/enviar`;
  `GET|HEAD /api/midia/[ulid]/[miniatura|preview|original]`;
  `GET|HEAD /m/[token]`. Server Actions finas em `src/app/_actions/media.ts`
  (excluir, mover, pastas, com `refresh()` no sucesso). Componentes em
  `src/components/media` (`LibraryFilters`, `MediaUploader`, `FolderBar`,
  `MediaGrid`).
- Migration `0002_media_processing_status`: coluna nova
  `media_assets.processing_status` (`pending`/`ready`/`failed`, padrão
  `ready`, com check e índice `(processing_status, created_at)`). As linhas
  importadas do Laravel ficam `ready`.

Decisões e diferenças em relação ao Laravel:

- **Envio por route handler em stream, um arquivo por requisição**
  (Adaptações para a VPS, item 7): no Laravel o upload temporário do
  Livewire cortava em 12 MB sem mensagem visível (MIDIA-271, MIDIA-360).
  Aqui o teto é **100 MB** por arquivo (o limite de vídeo da Meta), com a
  mensagem "O arquivo passa de 100 MB..." no navegador (antes de enviar) e
  no 413 do servidor. O formulário manda até 2 arquivos ao mesmo tempo por
  `XMLHttpRequest` (o `fetch` não informa o progresso), mostra a barra e o
  resultado ao lado de cada nome (enviado, "já estava na biblioteca" ou o
  erro com o que fazer) e cada envio substitui o resultado anterior (no
  Laravel só a primeira mensagem aparecia e ficava até recarregar,
  MIDIA-192, MIDIA-394). A rota fica fora do `matcher` do proxy, então a
  resposta (JSON) não leva os cabeçalhos de segurança das páginas; leva
  `no-store` e `nosniff`. Sem JavaScript o envio não funciona e a tela diz
  isso. O `serverActions.bodySizeLimit` continua no padrão (1 MB).
- **MIME real** (MIDIA-019, MIDIA-406): o `file-type` devolve indefinido
  para texto; indefinido é "desconhecido" e recusado, nunca o tipo do
  navegador nem a extensão ("Tipo de arquivo não aceito (desconhecido)...";
  no Laravel o finfo dizia `text/plain`). A extensão no disco vem do MIME
  (MIDIA-345) e o original é nomeado com o ULID do próprio asset (MIDIA-392;
  `local_path` guardado, os caminhos antigos importados continuam valendo).
  O nome exibido é o original, sem pasta e sem caracteres de controle, até
  255 caracteres (acima, recusado antes de ler o corpo, MIDIA-401).
- **Duplicata** (MIDIA-021): mesma regra (cliente + SHA-256, sem as
  excluídas), mas o envio **avisa** "Já estava na biblioteca como
  "{nome}" (arquivo idêntico); nada foi enviado de novo." (no Laravel era
  silenciosa, MIDIA-242). Checagem e inserção numa transação com
  `pg_advisory_xact_lock` por cliente + SHA-256: dois envios do mesmo
  arquivo ao mesmo tempo criam uma mídia só (MIDIA-399). Não há índice
  único em `(client_id, checksum)`: a produção pode ter duplicatas.
- **Derivados no worker** (no Laravel, na própria requisição, MIDIA-020,
  MIDIA-221): o envio grava `pending` e enfileira `generate-media-derivatives`
  (id fixo por mídia). O job é idempotente (só age em `pending`, grava os
  arquivos com nome fixo pelo ULID, marca `ready` com UPDATE condicional e
  apaga os derivados se a mídia foi excluída no meio). Defeito do arquivo →
  `failed`: a mídia fica, sem miniatura ("Sem miniatura" na grade e o que
  fazer no detalhe: excluir e enviar de novo; a excluída não conta como
  duplicata). Conta como defeito do arquivo tudo o que falha ao ler,
  decodificar ou extrair o quadro: o sharp recusa (inclusive acima do teto
  de pixels), o ffprobe/ffmpeg sai com erro, não devolve quadro ou passa do
  tempo limite, o original sumiu. O sharp não distingue falta de memória de
  arquivo corrompido, e um tempo esgotado pode ser carga do servidor: nesses
  casos raros a mídia também fica `failed`. Defeito do servidor relança o
  erro sem marcar `failed`, e a mídia fica `pending`: ffmpeg/ffprobe fora do
  PATH do worker (`MediaReadError` `tool_missing`, com log de erro dizendo
  para instalar; marcar `failed` mandaria reenviar, o que não resolve),
  falha ao gravar a miniatura (ex.: disco cheio) ou ao atualizar o banco; e
  Redis fora no envio não desfaz o envio (o job só não foi enfileirado). A
  limpeza horária (`limpar-temporarios`) reenfileira o que está `pending` há
  mais de 15 min e apaga de `tmp/` o que não muda há 6 h: a mídia conclui
  sozinha quando o servidor volta ao normal. No envio, mover o arquivo e
  criar o registro vão numa transação (banco falhou → o arquivo movido é
  apagado) e a falha técnica vira mensagem pt-BR sem detalhe interno, com
  log. Assim as falhas do servidor listadas acima (ferramenta ausente, disco,
  banco, Redis) não deixam registro sem miniatura para sempre, e nenhuma
  falha mostra mensagem crua na tela (no Laravel, MIDIA-340); a exceção é o
  caso raro de falta de memória ou tempo esgotado por carga, que fica
  `failed` como defeito do arquivo.
- **Vídeo** (Adaptações, item 5): o ffprobe lê no envio largura, altura (já
  com a rotação gravada pelo celular) e duração; o worker tira um quadro de
  capa (em 1 s, ou na metade de vídeo curto) com o ffmpeg e gera a miniatura
  e o preview dele. Com isso as regras de duração e de 9:16 do composer
  passam a valer (MIDIA-248; posts de vídeo que passavam no Laravel podem
  ser reprovados). Vídeo que o ffprobe não lê é recusado com mensagem; sem o
  ffprobe instalado (fora do Docker), o envio segue sem dimensões e o
  worker tenta de novo. A imagem Docker tem ffmpeg e o job `checks` do CI o
  instala; numa máquina de desenvolvimento sem ele os testes de vídeo são
  pulados, e no CI (variável `CI`) eles falham dizendo como instalar
  (`tests/helpers/ffmpeg.ts`), para o pulo silencioso não voltar. **Arquivo do usuário no
  ffmpeg:** ffprobe e ffmpeg rodam com `-protocol_whitelist file,pipe -f mov`
  (`VIDEO_INPUT_HARDENING`): só MP4/MOV passam pela assinatura, e sem forçar o
  demuxer o ffmpeg adivinharia o formato pelo conteúdo, e demuxers como
  `concat`/`hls` seguem referências a outros arquivos ou URLs (uma lista
  "ffconcat" chamada `.mp4` seria lida como o vídeo que aponta; o teste em
  `derivatives.test.ts` prova).
- **Orientação EXIF** (decisão de MIDIA-346): as dimensões gravadas são as
  da foto **como ela aparece** (sharp `autoOrient`), as mesmas da miniatura
  e da publicação. No Laravel o `getimagesize` ignorava a orientação e a
  foto de celular em retrato passava pela regra de proporção deitada.
- **Imagem gigante** (MIDIA-402): acima de 120 megapixels é recusada no
  envio, com mensagem, antes de criar o registro; o sharp roda com
  `limitInputPixels` no worker.
- **Entrega autenticada** (MIDIA-103 a MIDIA-106): sem sessão → 401 (é uma
  imagem, não uma página). Miniatura e preview caem no original **só em
  imagem**; vídeo sem quadro de capa → 404 (no Laravel o vídeo saía como
  `image/webp`, MIDIA-244). **No fallback, o `Content-Type` é o MIME do
  original** (`image/jpeg`, `image/png`...), não `image/webp` como no Laravel
  (MIDIA-105): o arquivo entregue é o próprio original, e anunciar um JPEG
  como WebP seria errado (com `nosniff` o navegador pode recusar a imagem).
  Correção intencional; só o derivado gerado sai como `image/webp`. A grade só usa o original como miniatura na
  imagem `ready` sem derivado (linha importada do Laravel): enquanto está
  `pending` mostra "Processando…" (e se atualiza a cada 3 s, até 2 min) e,
  `failed`, "Sem miniatura", em vez de baixar o original inteiro (que o
  worker nem conseguiu ler) como miniatura quebrada. `Content-Disposition`
  com o nome original (no Laravel, o nome no disco, MIDIA-370); `?baixar=1`
  devolve como download ("Baixar original"). `Range` (206/416) para o player
  de vídeo e para a Meta.
- **`Content-Length` no servidor real (limitação conhecida, MIDIA-370):**
  o Next 16 descarta `Content-Length`, `Content-Encoding` e
  `Transfer-Encoding` de toda resposta de route handler
  (`FORBIDDEN_HEADERS` em `next/dist/server/send-response.js`) e manda o
  corpo em `Transfer-Encoding: chunked`, inclusive no HEAD. O
  `fileResponse` grava o cabeçalho (os testes de integração, que chamam o
  handler direto, o veem), mas no standalone ele não chega: nem em
  `/api/midia/...` nem em `/m/<token>`. O tamanho chega pelo `Content-Range`
  (`bytes 0-99/49837`) do 206, com `Accept-Ranges: bytes`; o e2e
  (`biblioteca.spec.ts`) confere isso no servidor de verdade. O Apache do
  Laravel mandava o tamanho. A documentação da Meta diz só que ela baixa a
  URL ("cURL"), sem exigir `Content-Length`, mas isso **tem de ser
  conferido** com uma publicação real de vídeo e de imagem por `/m/`
  no dia da troca (DEPLOY.md, roteiro 11.4). A rota de API do Pages Router foi tentada no passo C2 e não
  serve (seção 25). Se a Meta recusar, a saída é servir `/m/` pelo Caddy
  (`file_server` sobre o volume de mídia montado só leitura, com
  `forward_auth` no web para validar o token), com um teste que confira o
  cabeçalho atrás do Caddy.
- **Ponte `/m/<token>`** (Adaptações, itens 1 e 2): sem cópia, sem expurgo,
  sem varredura de órfãs e sem `.htaccess`; `public_temp_path` e
  `public_temp_expires_at` ficam sem uso. A URL leva o MIME assinado e a
  extensão dele, e só é emitida depois de ler o MIME real do original
  contra a allowlist da Meta (MIDIA-113, mensagens de `MediaBridgeFailed`
  em `MediaBridgeError`, permanente). Vencimento no início da hora + 7 h: a
  reexecução do job na mesma hora recebe a mesma URL (como a cópia válida
  era reaproveitada, MIDIA-112) e a URL vale ao menos 6 h. Vencida → 410;
  adulterada, de outro propósito, sem extensão ou com extensão trocada, ou
  de mídia excluída → 404. Mídia de cliente arquivado (soft delete) era
  entregue (pela rota autenticada a quem alcança todos os clientes, e pela
  `/m/`), como no Laravel; desde o passo D3b, 404 nas duas (seção 30). Mídia da nuvem: a conexão é conferida (mensagens de MIDIA-173 e
  MIDIA-174) e o original é baixado pelo leitor da nuvem (seção 26).
- **Pastas ganharam tela** (no Laravel só o modelo e a policy, MIDIA-037,
  MIDIA-393): criar (dentro da pasta aberta), renomear, excluir (as
  subpastas vão junto pelo cascade; as mídias ficam na biblioteca, fora de
  pastas), navegar pela trilha "Todas as mídias / ..." e mover mídias em
  lote. "Todas as mídias" mostra tudo, como a biblioteca do Laravel; dentro
  de uma pasta, só as dela (sem as das subpastas). `path` guarda a cadeia de
  ULIDs desde a raiz (estável quando o nome muda). Nome de 1 a 80
  caracteres, único entre as irmãs sem diferenciar maiúsculas (trava por
  cliente + pasta-mãe). MediaFolderPolicy (`media.upload` no cliente). Pasta
  de cliente arquivado não muda: renomear e excluir respondem 404 com a
  mesma mensagem de "Nova pasta" nesse cliente (a policy de owner/admin
  alcança qualquer cliente; B-03). Pastas
  não são auditadas, como as mídias (MIDIA-344). `tags`, `post_media.cover_path`
  e `cloud_connections.root_folder_id` continuam sem uso.
- **Autorização no cliente** (MIDIA-339): o cliente e a pasta chegam do
  navegador por ULID, então o envio exige `create` + `media.upload` **no
  cliente** e a pasta precisa ser dele. Mudanças na biblioteca são só da
  equipe da agência: o aprovador do cliente tem `media.upload` na matriz,
  mas o portal não tem biblioteca (MIDIA-184); ver a mídia vale para o
  portal pela policy. ULID de mídia ou de cliente fora do alcance → 403 (no
  Laravel, 404 por carregar com escopo, MIDIA-255, MIDIA-273); mídia de
  outro cliente que a pessoa alcança é recusada na biblioteca aberta ("Esta
  mídia não está na biblioteca deste cliente..."). Excluir em lote sem
  `media.delete` no cliente → 403 da ação inteira; com permissão, a recusa
  de uma mídia (em uso) não impede as outras e o alerta diz quantas saíram
  e por quê. **Exclusão × salvamento do post ao mesmo tempo** (B-09): o
  salvamento lê as mídias com `FOR KEY SHARE` dentro da transação
  (`assertMediaForPost`) e a exclusão as trava com `FOR UPDATE` antes de
  contar os posts que as usam. Quem chega depois espera: com o salvamento
  primeiro, a exclusão vê o vínculo novo e responde "em uso" (409); com a
  exclusão primeiro, o salvamento relê a linha já excluída e recusa no campo
  Mídia ("A mídia "x" foi excluída da biblioteca..."). Antes as duas passavam
  numa janela de milissegundos, e o post ficava apontando para uma mídia
  excluída, com os arquivos apagados (o carrossel ia ao cliente com menos
  itens). `KEY SHARE` não espera o worker que grava a miniatura (UPDATE sem
  mudar a chave), e a ordem das travas (post → mídia no salvamento, só mídia
  na exclusão) não forma impasse. "Excluir" só aparece para quem tem `media.delete`, e o envio
  para quem tem `media.upload` (no Laravel o botão aparecia para todos e dava
  403 ao criador, MIDIA-254, TELAS-237).
- **Tela:** busca e tipo vão para a URL (no Laravel não, TELAS-056) e mudar
  qualquer um volta à página 1 (no Laravel o tipo não voltava, MIDIA-031).
  O formulário de busca **não remonta** quando a URL muda (a `key` leva só
  cliente e pasta): o campo mantém o foco e o texto durante a digitação,
  como o `wire:model.live.debounce.300ms` (remontar trocava o `<input>`,
  fechava o teclado do celular e perdia o que se digitava depois da pausa);
  a URL que muda por fora ("Limpar a busca", "Voltar") atualiza o campo
  mesmo com ele em foco (o campo guarda as buscas que ele mesmo mandou e só
  essas não sobrescrevem o que está sendo digitado — antes a regra era "só
  fora de foco", e o "Limpar a busca" pelo teclado, que põe o foco no campo,
  às vezes chegava antes e a busca antiga ficava escrita: achado do e2e no
  passo D1);
  página além da última cai na última, inclusive depois de excluir
  (MIDIA-250, MIDIA-397). Busca sem diferenciar maiúsculas nem acentos
  (`translate(lower(... collate "und-x-icu"))`), com `%` e `_` literais
  (MIDIA-251). Estados vazios: biblioteca vazia, pasta vazia e busca sem
  resultado, que diz o que foi procurado, com o tipo como substantivo ("Não
  há vídeos com "x" no nome nesta biblioteca."), e tem "Limpar a busca"
  (MIDIA-341). **Texto livre sem controle nem direção**
  (`stripUnsafeCharacters`, `src/shared/rules/text.ts`): a busca, o nome de
  pasta e o nome do arquivo enviado perdem os caracteres de controle (o
  Postgres recusa o NUL em `text`: era erro 500) e os de direção do Unicode
  (`U+202E` disfarçaria a extensão na tela). **Nome longo sem espaço** (pasta
  de até 80 caracteres, arquivo) não alarga a tela a 390 px: o chip da pasta
  trunca (nome inteiro na dica), a trilha, a dica do envio, o detalhe e os
  títulos de diálogo quebram em qualquer ponto (`overflow-wrap: anywhere`;
  no `DialogContent`, `Alert`, `EmptyState` e `PageHeader` compartilhados,
  para todo dado do usuário: o nome do cliente no cabeçalho também), e o
  botão de fechar do diálogo nunca sai da tela. As mensagens por arquivo do
  envio (enviado, duplicata com o nome existente, recusa no navegador com o
  tipo informado, erro do servidor) ficam num elemento próprio com
  `min-w-0` e `overflow-wrap: anywhere` ao lado do ícone: texto solto num
  flex vira item anônimo com `min-width: auto` e não encolhe (MOBILE-03).
  O e2e reenvia o arquivo de nome longo junto com uma recusa e um erro e
  confere `scrollWidth == clientWidth` da lista e da página, no celular e
  no desktop.
  Seleção com caixas sempre visíveis (no toque os controles do Laravel só
  apareciam com foco), "Selecionar todas desta página", "Mover para" e
  "Excluir" com confirmação no diálogo ("Excluir {arquivo}? Isto não pode
  ser desfeito.", MIDIA-129; em lote, "Excluir {n} mídias? ..."). Clicar na
  miniatura abre o detalhe (no Laravel não fazia nada, MIDIA-342): preview
  ou player, tipo, dimensões, tamanho, duração ("indisponível" sem dado),
  pasta, data do envio no fuso do cliente, "Baixar original" e "Excluir".
  Fechar o detalhe (Esc, "Fechar" ou fora) devolve o foco ao "Ver detalhes"
  que o abriu; depois de excluir por ele, o foco vai para o aviso (B-23,
  seção 15). Entrar numa pasta pelo chip ou voltar pela trilha leva o foco ao
  item atual da trilha (`#pasta-atual`, B-24). Sem conexão (ou com a
  resposta inesperada do servidor), "Nova pasta"/"Renomear" mantêm o
  diálogo aberto com o nome e o aviso, e "Excluir pasta", "Excluir" e
  "Mover" mídias mostram o aviso no topo (`callActionSafely`, B-19).
  Retorno das ações no alerta do topo (abrir outra pasta o limpa).
  Paginação em pt-BR (TELAS-238). Trocar de cliente mantém busca e tipo
  (TELAS-384) e sai da pasta.
- **Nuvem (passo C3, seção 26):** o seletor da nuvem (`CloudPicker`) fica
  abaixo do envio para quem envia arquivos ao cliente, com "Conectar
  {provedor}" para quem tem `create` em CloudConnection (TELAS-144); o
  estado vazio cita o Drive/OneDrive (MIDIA-193).
- **Validador da plataforma** (`validateMediaForPlatform` = `forAsset`,
  `validatePostMediaForPlatform` = `forPost`): lógica pura, no servidor e no
  navegador. O composer (passo C1, seção 18) usa `validateMediaForPlatform`
  em cada mídia escolhida, dentro de `composerBlockingIssues` e
  `composerWarnings`, que refazem as checagens do post inteiro com textos
  próprios, e o envio para aprovação recalcula a lista no servidor
  (`getApprovalReadiness`). Como o `forPost()` do Laravel,
  `validatePostMediaForPlatform` fica testada e sem uso (MIDIA-054).
  Diferenças de texto (MIDIA-347): proporção reprovada perto do limite sai
  com duas casas ("0,79:1", não "4:5"); duração fracionária com uma casa,
  arredondada para fora do limite ("90,5s", não "90s"). Vídeo continua sem
  largura mínima e sem a faixa do feed (MIDIA-390).
- **Mensagem de gravação** (MIDIA-126) adaptada ao Docker: "Não foi
  possível gravar o arquivo. Verifique se a pasta de STORAGE_PATH existe e
  aceita gravação, e tente de novo."
- **E2E com o worker** (seção 15): o fluxo enviar → miniatura → pasta →
  mover → excluir roda no celular e no desktop com o worker de verdade.
- Nenhuma dependência nova (sharp, file-type e ffmpeg já estavam previstos).

## 18. Fase B — posts e composer: como ficou e decisões

Passo C1: posts (modelo, máquina de estados, versões, mídia do post),
composer com preview, biblioteca em modo seleção, posts irmãos, melhores
horários, conjuntos de hashtags, reagendar (o caso de uso; o arrastar no
calendário veio no passo C2, seção 19), página do post e os "Últimos posts" da página do
cliente. O **pedido** de aprovação (revisão interna, link mágico, e-mails,
comentários, fila, portal, painel) veio no bloco 3 (passos D1 a D3: seções 21, 22 e 23); a conexão de contas e a publicação,
da Fase C; métricas, da Fase D. Onde mora cada coisa:

- Código puro (servidor e navegador): `src/shared/rules/posts.ts`
  (contadores da legenda, corte do feed, lista "Resolva antes de enviar para
  aprovação", avisos, escolher/mover mídia, conjuntos de hashtags, rótulos de
  conta e preview, composer vazio), `src/shared/rules/post-lifecycle.ts`
  (invariantes do model `Post`: `isApprovedVersionCurrent`, lock de 15 min,
  container de 24 h, tentativas, `idempotencyKey` = `post:{id}:v{versão}`,
  conteúdo relevante, snapshot da versão, textos das versões),
  `src/shared/rules/best-hours.ts`, `src/shared/rules/datetime.ts` (fuso
  explícito: conversão do `datetime-local`, texto "local e UTC", minuto;
  `src/server/lib/dates.ts` passou a usar estas funções),
  `limitText`/`displayWidth` em `src/shared/rules/text.ts` (`Str::limit`),
  `src/shared/schemas/posts.ts` (formulário do composer) e
  `src/shared/posts-view.ts` (formas que as telas recebem, `POST_ROUTES`).
- `src/server/modules/posts`: `records.ts` (post por ULID sem escopo, com
  `FOR UPDATE`), `transition.ts` (`transitionPost`), `persistence.ts`
  (CreatePost, UpdatePost, SyncPostMedia e RecordPostVersion como peças
  internas, sempre dentro da transação do caso de uso), `actions/save-post.ts`
  (`savePostDraft`: "Salvar rascunho" e salvamento automático, com os posts
  irmãos), `actions/reschedule-post.ts`, `approval-readiness.ts` (o "pronto
  para aprovação" que o envio do passo D1 confere: `submitLockedPost`, seção 21), `scopes.ts` (escopos e lock do motor da Fase C), `queries.ts`
  (composer, página do post, últimos posts, melhores horários), `rules.ts`
  (textos) e `form-actions.ts`. `src/server/modules/media/picker.ts`: a
  biblioteca em modo seleção.
- Telas: `/painel/posts/novo`, `/painel/posts/<ulid>`,
  `/painel/posts/<ulid>/editar`; rota `GET /api/midia/selecao` (JSON da
  biblioteca em modo seleção). Server Actions em `src/app/_actions/posts.ts`.
  Componentes em `src/components/posts` (`PostComposer`, `MediaPicker`,
  `InstagramPreview`, `PostClientPicker`). O `MediaUploader` ganhou
  `onStored` (o arquivo enviado dentro do composer entra já escolhido).
- Nenhuma dependência nova e nenhuma mudança de schema (as tabelas já
  estavam completas desde a Fase A; sem migration). Depois, na revisão da
  Fase B, `posts` ganhou `lock_version` com o trigger que a soma (seção 3.1;
  edição simultânea, abaixo).

Decisões e diferenças em relação ao Laravel:

- **Máquina de estados:** `PostStatus` (Fase A) com a tabela do PHP,
  conferida contra a fixture do Laravel; `transitionPost(db, post, para,
  colunas)` é o único caminho para gravar `status`: confere a transição e
  grava com UPDATE condicional ao status lido (outro processo mudou o status
  no meio → `InvalidStateTransition` "O status deste post mudou enquanto você
  trabalhava nele..."). No Laravel `transitionTo` só atribuía (POSTS-017).
  **Mensagem da transição ilegal** (POSTS-016, POSTS-141): a da Fase A,
  com os rótulos ("Não é possível mudar o post de "Rascunho" para
  "Publicado". Atualize a página...") em vez de "Transição de status ilegal:
  draft → published.", porque ela chega à tela; os valores ficam em
  `from`/`to` e no `details` do erro (para o log).
- **Composer é um formulário de verdade** (Adaptações 1, 2 e 13): os campos
  têm `name`, "Salvar rascunho" envia o formulário para a Server Action
  (guarda de 1 MB no `onSubmit`, `maxLength` 5.000 na legenda e 2.200 no
  primeiro comentário, o `persist()` do Laravel, POSTS-071). Post novo vai
  para a edição com `?aviso=rascunho-salvo` (a edição abre no topo, com o
  aviso à vista; o parâmetro sai do endereço depois de mostrado, por
  `history.replaceState`, e recarregar não repete o aviso:
  `PageFeedbackProvider consumeUrlNotice`); post em edição fica na tela com
  a situação nova (sem remontar o composer). **O retorno do salvamento fica
  junto dos botões** (POSTS-073, POSTS-331, POSTS-332): quem clica em
  "Salvar rascunho" está no fim do composer, e o alerta no topo do
  formulário ficava fora da tela no celular e no desktop (o Laravel
  redirecionava e o aviso aparecia no topo de uma página nova). Uma região
  `aria-live` logo acima dos botões mostra "Rascunho salvo.", o erro geral
  (edição simultânea, post que não se edita mais, 403, 404, limite, erro
  inesperado, formulário grande demais) ou, com erro de campo, "O rascunho
  não foi salvo. Corrija o que está indicado e tente de novo:" com a lista
  dos erros (cada campo continua com o seu). **Só quando o foco se perdeu**
  (está no `<body>`, no próprio botão ou na região; `isFocusUnclaimed` em
  `src/components/ui/form-keyboard.ts`), a região é levada à tela
  (`scrollIntoView`, com margem para a barra inferior do celular) e o foco
  fica no "Salvar rascunho" (que continua focado durante o envio:
  indisponível por `aria-disabled`, não pelo atributo `disabled`, seção 15)
  ou, se o salvamento parou, vai para a mensagem. Quem voltou à legenda (ou a outro controle) com o salvamento
  em andamento continua onde está, sem a tela rolar, e a região `aria-live`
  anuncia o retorno: tirar o foco dele perdia o que se digitava depois da
  resposta, o Espaço seguinte acionava o botão e gravava uma versão que
  ninguém pediu, e no celular a legenda ia para baixo do cabeçalho e o
  teclado fechava. O aviso da URL sai do topo no salvamento seguinte (não aparecem
  dois "Rascunho salvo."). Um salvamento automático que grava, ou que vem
  depois de um "Rascunho salvo." (houve mudança desde então), tira o retorno
  antigo e as marcas dos campos; um erro do "Salvar rascunho" continua à
  vista enquanto o salvamento automático só o repete. O motivo do
  salvamento parado vence os demais. O foco é movido uma vez por resposta
  (`usePageFeedback` devolve sempre a mesma função, com ou sem provedor: a
  função nova a cada renderização fazia o efeito da resposta rodar sem
  parar e roubar o foco de quem voltava a escrever, no post novo). O e2e
  confere com `toBeInViewport` e a barra inferior, a 390 px e no desktop,
  no sucesso e no 409, que o foco não é roubado depois e, com o "Salvar
  rascunho" segurado por `page.route`, que quem escreve na legenda durante o
  envio continua nela, no mesmo lugar, com o texto digitado depois da
  resposta, e sem outro envio do formulário. **Sem conexão** (Fase B,
  bloco 3, regra da seção 15): "Salvar rascunho" e "Enviar para aprovação"
  passam por `useFallbackActionState`, e a rejeição do `fetch` vira o retorno
  junto dos botões ("Sem conexão com o servidor: não deu para confirmar se o
  rascunho foi salvo. O que você escreveu continua na tela: confira a conexão
  e salve de novo." / "… se o post foi enviado para aprovação…"); a resposta
  inesperada do servidor (o 502 do proxy no deploy, B-21) vira "O servidor
  não respondeu direito…"; os campos e o foco ficam. Antes o composer
  inteiro virava o "Erro 500" e o texto se perdia (o salvamento automático
  já tratava a falha, com "tentamos de novo em 20 segundos", e agora
  distingue os dois casos). A biblioteca do composer sem conexão diz "Não
  foi possível carregar a biblioteca agora. Verifique a conexão e clique em
  "Tentar de novo"." em vez do "Failed to fetch" do navegador (B-20: a tela
  só mostra o texto que veio do servidor; qualquer outra falha usa o
  padrão), e o arquivo enviado ali que não entra no post (a leitura dele
  falhou) é avisado em vez de sumir em silêncio. E2e em `aprovacao.spec.ts` e
  `posts.spec.ts`. **Sem envio implícito:** o
  composer é um `<form>`, e o Enter num campo de linha única fazia o
  "Salvar rascunho" (em "Agendar para" criava o post ou gravava uma versão;
  na caixa de "Publicar também em" criava também os irmãos, embora a nota
  diga que eles nascem ao clicar no botão). No Laravel o composer não era
  formulário e nenhum Enter salvava. O `onKeyDown` do formulário
  (`preventImplicitSubmit`) cancela o Enter em todo `<input>` dele que não é
  botão, arquivo nem cor (fora da composição de um IME): o "Salvar rascunho"
  sai só do clique ou da tecla no botão. Manter o Enter como atalho de
  salvar foi descartado: confirmar uma data ou marcar uma caixa não é pedir
  para salvar (a mesma classe do Enter na busca, abaixo). A lista de
  bloqueios, os contadores, o preview e o texto "local e UTC" são
  calculados no navegador a cada mudança, com as mesmas funções que o
  servidor usa. Erros de campo (legenda > 5.000, data inválida, conta de
  outro cliente, mídia acima do máximo) aparecem abaixo do campo (no Laravel
  só o de `media`, POSTS-220).
- **Salvamento automático** (POSTS-074, POSTS-218, POSTS-310, POSTS-342,
  POSTS-344): temporizador de 20 s no navegador que manda o mesmo formulário
  **só quando algo mudou** desde o último salvamento (no Laravel, toda volta
  recriava as linhas de `post_media`); composer vazio (sem legenda,
  comentário, mídia nem data) não cria post; quando o primeiro salvamento
  cria o post, o endereço vira o da edição (`history.replaceState`): recarregar
  não cria outro rascunho. O composer mostra situação, aprovação e versão, e
  o aviso de post aprovado acompanha a situação devolvida pelo servidor.
  Cada salvamento com mudança no conteúdo gera versão, como no Laravel.
  Erro aparece ao lado do indicador ("Não foi possível salvar
  automaticamente: …") e a pessoa continua escrevendo; 403/404/409 (sem
  acesso, post que não se edita mais, edição simultânea), vindos do
  salvamento automático ou do "Salvar rascunho", param o salvamento
  automático: o motivo aparece junto dos botões (o "Salvar rascunho"
  desabilitado aponta para ele com `aria-describedby`) e o indicador diz
  "Salvamento automático parado: recarregue a página para continuar (copie
  antes o que não quer perder)."; o motivo aparece também num alerta no topo
  do composer, que **acompanha a rolagem** (`sticky`, logo abaixo do
  cabeçalho fixo do celular), sem segundo anúncio para o leitor de tela,
  quando quem descobriu foi o salvamento automático ou quando a resposta do
  "Salvar rascunho" chegou com o foco em outro controle (a pessoa voltou à
  legenda durante o envio: o retorno junto dos botões não foi levado à tela, e
  ela continuava escrevendo num composer que não salvava mais, sem nada
  visível no celular; `feedbackOnScreen`). **O "Salvar rascunho" não fica
  indisponível durante o salvamento automático** (rodada final): com o
  `disabled`, o foco de quem estava nele caía no `<body>` quando o temporizador
  disparava e o Enter seguinte não fazia nada. O clique que chega com o
  salvamento automático em andamento — inclusive no mesmo instante em que o
  temporizador dispara, antes de a tela mudar, quando o botão ainda parecia
  disponível — é guardado (`saveQueued`; o botão mostra "Salvando…") e sai
  depois da resposta dele, com a versão e o token de concorrência que ele
  gravou: os dois saíam com a mesma `expectedVersion` e o segundo recebia um falso 409 ("alterado em outra
  janela… o que você mudou aqui ainda não foi salvo", frase falsa) e parava o
  salvamento. Se o salvamento automático descobriu um bloqueio, nada sai e o
  motivo aparece junto do botão. O inverso também vale: o envio marca
  `saveInFlight` no próprio `onSubmit` e o temporizador não sai até a
  resposta. O indicador é "salvo
  automaticamente às HH:MM:SS" no fuso do cliente (hora do servidor). Ele e
  o erro do campo Mídia ficam num elemento próprio com `min-w-0` e
  `overflow-wrap:anywhere` (o `FieldError` também): a mensagem de mídia
  excluída traz o nome do arquivo, e um nome de câmera sem espaço alargava a
  tela a 390 px e, no indicador, cobria os botões.
- **Edição simultânea** (POSTS-331, B-06 a B-08): o formulário leva o token
  de concorrência que a tela recebeu (`expectedLockVersion`, o
  `posts.lock_version`, seção 3.1), além da versão (`expectedVersion`, que
  fica como reserva para pedido sem o token). O trigger do banco soma 1 no
  token em **todo** UPDATE do post, então a guarda cobre tudo o que grava o
  post, não só o que cria versão: o salvamento de outra aba (inclusive a
  troca só de campanha, que não cria versão, POSTS-217), o envio para
  aprovação (também o reenvio da mesma versão, que grava a linha só para o
  token subir), a decisão do cliente (a aprovação com publicação automática
  que preenche `scheduled_at`), o reagendamento e o arrastar no calendário e
  as transições do motor. Token diferente → 409 "Este post mudou depois que
  esta tela abriu, em outra aba, por outra pessoa, por um envio para
  aprovação ou por uma decisão do cliente (agora está na versão N, com a
  situação "…"). Recarregue a página para ver a versão atual; o que você
  mudou aqui ainda não foi salvo e continua na tela para você copiar." (a
  situação entra porque a versão pode ser a mesma da tela; os campos são
  controlados, então o texto fica), o salvamento automático para e nada do
  formulário é gravado. A frase não culpa ninguém (VS-03): antes dizia
  "alterado em outra janela ou por outra pessoa", e a causa podia ser a
  própria aba (o envio e depois o Voltar do navegador). Antes só
  `current_version` era conferida, e a tela antiga devolvia a campanha
  anterior (B-06), apagava a data gravada pela aprovação e devolvia o post
  ao cliente, ou dava ao criador erro num campo que ele não mexeu (B-07), ou
  criava a versão 2 e tornava obsoletos os links que acabavam de sair por
  e-mail (B-08). O post é travado (`FOR UPDATE`) durante o salvamento, e a
  resposta leva o token lido **no fim da transação** (um salvamento pode
  fazer mais de um UPDATE): o composer passa a usar esse valor, inclusive no
  "Enviar para aprovação" que espera um salvamento (o campo é montado à
  mão). O "Enviar para aprovação" do composer confere o token uma vez,
  dentro do salvamento. O token é só expectativa: nunca é gravado a partir
  do formulário. Fica fora da guarda o que não grava o post: a reemissão de
  um link e o lembrete (emitem link da versão atual sem mudar o post); o
  composer de um post "Aguardando cliente" já avisa que a edição torna o
  link obsoleto (POSTS-308).
- **Composer e o Voltar do navegador** (VS-03): o roteador do Next guarda a
  tela de cada entrada do histórico e a devolve no Voltar sem pedir de novo
  ao servidor (sem `cacheComponents`, o componente remonta com os dados de
  quando a tela abriu). Depois de "Enviar para aprovação" (que leva à página
  do post) ou de salvar e sair pela página do post, o Voltar mostrava o
  composer com o post de antes ("Rascunho … versão 1") e o salvamento
  seguinte recebia 409 por causa da própria aba. Duas defesas: o "Enviar
  para aprovação" do composer invalida a tela de edição guardada
  (`revalidatePath('/painel/posts/[ulid]/editar', 'page')` na Server Action,
  antes do `redirect`), e o Voltar a busca de novo, já com o post enviado,
  sem mostrar a velha nem por um quadro (medido no e2e); e o composer guarda,
  por aba, o último token que um salvamento daqui devolveu para cada post
  (`lockVersionsSavedHere`): restaurado com dados mais velhos que isso
  (`composerDataBehindSavedHere`), mostra só "Carregando a versão atual do
  post…" (`role="status"`, sem o formulário velho, então nada digitado se
  perde na troca) e pede a tela de novo (`router.refresh()`); com os dados
  novos a página remonta o composer (a `key` leva versão **e** token, para
  remontar também quando só o token mudou). **O formulário velho nunca
  aparece** (LS-1): a decisão de reler é tomada na montagem, e a tela de
  releitura só sai com a remontagem que traz os dados novos. Passados 8 s
  sem resposta, a tela acrescenta "Está demorando. Recarregue a página para
  ver a versão atual." (na mesma região `role="status"`) e o botão
  "Recarregar", que recarrega a página inteira; a releitura continua
  correndo, e a resposta que chegar depois troca o aviso pelo formulário
  atual (nada foi digitado, nada se perde). Se a releitura terminar sem
  trazer dados mais novos, a tela troca o "Carregando…" por um texto próprio
  (VC-02, Fase E): "Não deu para carregar a versão atual do post. Recarregue
  a página para continuar." (`COMPOSER_MESSAGES.reloadFailed`), de imediato,
  com o "Recarregar" e sem o ícone girando nem o "Está demorando" (antes a
  falha repetia o aviso de espera, como se ainda estivesse carregando).
  **Sair enquanto a releitura não responde** (VC-01, Fase E): o
  `router.refresh()` pendente segura as navegações suaves seguintes do
  roteador (a transição do React fica presa à do refresh), e o link "Post",
  o menu e o Avançar do navegador esperavam a resposta — sem resposta, nada
  acontecia. Enquanto a tela de releitura está montada,
  `leaveByFullNavigation` (em `post-composer.tsx`) escuta, na fase de
  captura, o clique comum (botão esquerdo, sem tecla) num link do próprio
  site sem `target` nem `download` e para a propagação antes do roteador do
  Next: o navegador faz a navegação completa para o destino. O
  Voltar/Avançar (`popstate`) recarrega a página inteira no endereço novo.
  A tela de releitura não tem o que perder (o formulário velho nunca
  aparece). Descartado: registrar como risco residual (o "Recarregar" era a
  única saída e a tela não dizia isso) e trocar todo o roteador da casca por
  navegação completa (as outras telas não têm o refresh pendente).
  Falha de rede na releitura o Next 16 trata recarregando a página inteira
  (navegação completa no lugar da suave), e aparece o formulário atual.
  Quem estava com o foco no "Recarregar" quando a resposta chega vai para a
  situação do post ("Rascunho … versão N", `tabIndex=-1`), em vez de cair
  no `<body>` (seção 15). **Foco do Voltar** (Fase E, VC-02): o Voltar do
  navegador monta a tela de releitura com o foco no `<body>`; ela o leva à
  própria região `role="status"` (`tabIndex=-1`) e, quando o "Recarregar"
  aparece (prazo de 8 s ou releitura que terminou sem novidade), ao botão —
  só o foco perdido ou o que ela mesma pôs na região, nunca o de quem já
  está em outro controle. Com o foco na região ou no botão, a resposta que
  remonta o composer o leva à situação do post (`reloadFocusPath`): o
  Voltar comum também termina com o foco ali, não no `<body>`. Antes, sem resposta em 8 s, o formulário velho
  aparecia e a resposta tardia remontava o composer sem aviso, apagando o
  que tivesse sido digitado nele (no celular com conexão ruim). Não cobre a
  gravação feita por outra aba ou outra pessoa (aí a recusa acima é a
  resposta certa, e o texto fica na tela). **Post novo** (VS-03, achado na
  integração da rodada): o salvamento automático do post novo cria o post e
  troca o endereço por `history.replaceState`, sem trocar a tela
  ("Salvamento automático", acima); saindo dali e voltando, o roteador
  devolvia o "Novo post" guardado, vazio, no endereço
  `/painel/posts/<ulid>/editar` do post já criado, e escrever nele criava um
  segundo post. O composer de post novo
  que monta num endereço de edição (`newComposerOverSavedPost`, lido só na
  montagem, para o formulário em uso nunca sumir quando o endereço muda) faz
  a mesma releitura, e a página de edição do post aparece com o que foi
  escrito. O `revalidatePath` numa Server Action também faz o Next pedir de
  novo as outras telas já visitadas na próxima visita (comportamento atual
  dele): custo de uma releitura, só no envio. Testes: e2e
  `tests/e2e/composer-voltar.spec.ts` (celular e desktop: Voltar depois do
  envio, depois de salvar e sair pela página do post e do post novo criado
  pelo salvamento automático, a recusa neutra com o texto mantido na tela,
  e a releitura segura por mais de 8 s: o aviso com "Recarregar" sem o
  formulário velho, a resposta tardia trazendo o formulário atual com o
  foco na situação do post, o "Recarregar" fazendo a recarga completa, a
  releitura que termina sem dados mais novos (o texto de falha de imediato,
  sem "Carregando…" nem o ícone girando, com o foco no "Recarregar" e o
  texto legível nos dois temas, VC-02), a releitura derrubada na
  rede e, com a releitura sem resposta, o Avançar, o link "Post" e o menu
  levando à outra página na hora, VC-01); unitário
  `tests/unit/posts/composer-rules.test.ts` (`composerDataBehindSavedHere`,
  `newComposerOverSavedPost`).
- **Edição (UpdatePost):** campo vazio limpa o valor gravado e lista de mídia
  vazia tira as mídias (no Laravel a edição não limpava nada, POSTS-215); o
  autor (`created_by`) não muda (POSTS-216); a data é gravada no minuto e,
  no mesmo minuto da gravada, não muda nem conta como conteúdo alterado
  (POSTS-339: valor com segundos vindo do Laravel não gera versão no primeiro
  salvamento automático); mídia que continua no post mantém texto
  alternativo, `thumbnail_offset_ms` e `cover_path` (POSTS-243) e a mesma
  lista não recria as linhas. Aprovado ou agendado com mudança volta para o
  cliente e revoga os links da versão anterior, como no Laravel (sem abrir
  pedido: o pedido novo sai quando alguém clica "Enviar para aprovação",
  POSTS-228; seção 21). **"Falhou" com aprovação** e
  conteúdo alterado volta para rascunho (aprovação pendente, sem
  `approved_version`, falha zerada): a aprovação era de outra versão e
  "Falhou" não tem transição para "Aguardando cliente"; no Laravel ele
  ficava preso (POSTS-309). Sem aprovação exigida, continua "Falhou" até ser
  reagendado.
- **Reagendar** (`reschedulePost`, POSTS-053 a POSTS-056, POSTS-324): numa
  transação, com o post travado, autorizando `reschedule` (posts.schedule no
  cliente) no próprio caso de uso; publicando/publicado → 409 com a frase do
  Laravel; data no minuto; `Invalid Date` ou fora da faixa do banco →
  `ValidationError` no campo `scheduledAt` (era `RangeError` ou erro de
  banco). **A aprovação acompanha** (POSTS-229): se valia
  para a versão anterior, `approved_version` passa para a nova (só a data
  mudou; no Laravel ficava presa e o despachante pulava o post sem aviso).
  **"Falhou" volta para a fila** (POSTS-340): reagendado para uma data, com a
  aprovação valendo (ou sem aprovação exigida) → "Agendado", com tentativas,
  erro e lock zerados (o container que o tratador manteve — falha transitória
  no `media_publish`, inclusive a 6ª sem resposta, que esgotou, ou a
  reconsulta dele que ficou sem resposta ou caiu pela conta — fica: só a data
  mudou, seção 25);
  sem a aprovação → rascunho, também mantendo o container (só a data mudou;
  aprovado de novo, o motor o reconsulta, seção 25). Post
  aguardando o cliente continua com o link da versão anterior obsoleto
  (POSTS-308): o composer avisa, e o reenvio é o "Enviar para aprovação"
  (seção 21).
- **Data só com `posts.schedule`** (POSTS-226): pôr ou mudar "Agendar para"
  no composer exige a mesma permissão do arrastar no calendário. O criador
  vê o campo só para leitura ("Seu papel não define a data de publicação: um
  gestor agenda o post.") e edita o resto de um post com data; data nova num
  pedido montado à mão → erro no campo. No Laravel o criador agendava pelo
  composer e recebia 403 ao arrastar.
- **Formato e fuso da data** (POSTS-333): só o formato do `datetime-local`
  (`AAAA-MM-DDTHH:mm`) é aceito — nada de "next monday" nem valor com fuso
  explícito; 31/02 → "A data de agendamento não é válida...". Horário de
  verão do fuso do cliente, regra fixa e testada: horário que não existe
  avança pelo salto (02:30 → 03:30 em Nova York, 08/03/2026); horário que se
  repete fica com a primeira ocorrência. O texto "local e UTC" mostra o
  resultado. **Post já gravado na segunda ocorrência** (01/11/2026 06:30 UTC
  = 01:30 EST; nasce pelo reagendamento, por `now()` no motor ou pela
  importação): o campo mostra "01:30", e o texto igual ao que o campo
  mostrou para a data gravada mantém a data (`resolveLocalInput`, no
  servidor, na lista de bloqueios e no texto "local e UTC"; o composer
  recebe a data gravada em `scheduledAtIso`). Sem isso, toda edição de outro
  campo antecipava o post em 1 h e gerava versão (aprovado voltava ao
  cliente), e o criador não conseguia salvar ("Seu papel não define nem muda
  a data..."). **Faixa da data:** de 1000-01-01 a 9999-12-31 em UTC
  (`STORABLE_INSTANT_RANGE`, a faixa do DATETIME do MySQL do Laravel): o
  node-pg não grava ano de cinco dígitos (31/12/9999 21:00 em São Paulo vira
  o ano 10000 em UTC, e era erro de banco, 500); fora dela, "não é válida"
  no campo.
- **Referências do cliente** (POSTS-247, POSTS-325): conta, campanha e contas
  extras chegam por ULID e precisam existir, não estar excluídas e ser do
  cliente do post (erro no campo, sem dizer de quem são); mídia por ULID:
  acima do máximo do tipo ("Reel aceita no máximo 1 mídia." /
  "Carrossel aceita no máximo 10 itens."), de outro cliente (inclusive
  excluída) "Há mídia de outro cliente nesta seleção.", inexistente ou
  excluída e repetida com mensagem — nunca erro de banco. O post e o cliente
  do post novo seguem a regra do projeto: alheio → 403, inexistente → 404.
- **Posts irmãos** (POSTS-078 a POSTS-080, POSTS-248, POSTS-341): nascem no
  "Salvar rascunho" (não no salvamento automático), com o conteúdo daquele
  momento e na mesma transação do principal; só um rascunho que não é irmão
  e ainda não tem irmãos os ganha (de novo → erro no campo). A seção
  "Publicar também em" fica enquanto o composer é o do post novo e diz que os
  posts nascem ao salvar. Conta extra igual à principal é ignorada.
- **Regras do composer além do Laravel:** mídia que não combina com o tipo
  bloqueia (MIDIA-348: Reel e Vídeo no feed só com vídeo, Imagem no feed só
  com imagem; no Laravel a Meta recusava na hora de publicar); conta
  escolhida sem conexão vira aviso (POSTS-246). A ordem e os textos da lista
  são os do Laravel (inclusive "aceita no máximo 1 itens."). Contas por
  usuário (ICU, sem usuário por último, id), campanhas por início
  decrescente com as sem data por último, conjuntos por nome (POSTS-348).
- **Conjuntos de hashtags** (POSTS-086, POSTS-311): sem tela de cadastro,
  como no Laravel; aplicar põe a legenda, uma linha em branco e só as
  hashtags que a legenda ainda não tem (aplicar duas vezes não duplica; o
  começo da legenda não é aparado). Os conjuntos vêm do servidor já filtrados
  pelo cliente do post (o id forjado de outro cliente não existe mais). O
  e2e cria um conjunto e uma segunda conta do Acme em `scripts/e2e-db.ts`
  (o seed segue o `DemoSeeder`, que não cria conjuntos).
- **Melhores horários** (POSTS-081 a POSTS-083, POSTS-299): a métrica mais
  recente de cada post publicado da conta (`DISTINCT ON`), 30+ medidos, hora
  no fuso do cliente, arredondamento do `round()` do PHP. Empate no
  engajamento: a hora menor vem antes, e o número de posts não desempata
  (METRICAS-283; no Laravel a ordem era a de chegada dos grupos, que a
  consulta sem `ORDER BY` deixa indefinida). Calculados no
  servidor para todas as contas do cliente; sem base, a tela diz
  "Melhores horários: indisponível. A conta tem N posts publicados com
  métricas; a sugestão aparece a partir de 30 (faltam M)." (no Laravel, nada
  aparecia). Enquanto a coleta diária (Fase D, passo D1, seção 27) não juntar
  30 posts medidos, é o que se vê.
- **Story:** a legenda continua editável, com a nota de que Stories não
  levam legenda; o primeiro comentário some do formulário mas o texto já
  digitado continua guardado (campo oculto), como no Laravel (POSTS-347).
- **Preview** (POSTS-346): "Vídeo no feed" na moldura do Reel (o motor
  publica como Reels), setas para ver cada item do carrossel (na ponta, a seta
  fica invisível e indisponível, mas focável: quem chega ao último item pelo
  teclado continua nela, que reaparece esmaecida com o foco; seção 15), "sem
  mídia" também no Reel; nome de usuário e legenda longos quebram em qualquer
  ponto.
- **Biblioteca em modo seleção** (MIDIA-033, MIDIA-038, MIDIA-256,
  MIDIA-391): o botão "Escolher da biblioteca" abre a grade do cliente
  (busca, tipo, 24 por página, pela rota JSON `GET /api/midia/selecao`,
  `view` no cliente e `media.view`); clicar (ou Enter) põe a mídia no fim do
  post ou a tira, com o máximo do tipo e a mensagem do campo; escolhida tem
  borda, "✓" e a posição; sem "Excluir". O envio de arquivos fica para quem
  pode enviar, e o arquivo enviado (ou a duplicata que já existia) entra já
  escolhido. A biblioteca fica dentro do `<form>` do composer: **o Enter na
  busca só busca** (na hora, sem esperar os 300 ms); antes ele fazia o envio
  implícito do formulário, o "Salvar rascunho", que criava o post (até vazio,
  e com os irmãos de "Publicar também em") ou gravava uma versão sem a
  pessoa pedir (hoje o formulário bloqueia o envio implícito em todo campo,
  acima). No Laravel a escolha emitia um evento sem ouvinte e nenhuma tela
  punha mídia no post (POSTS-338).
- **Mídias escolhidas:** grade com a posição e os botões ←, ✕ e → **sempre
  visíveis** (no Laravel só ao passar o mouse; no toque ficavam invisíveis,
  TELAS-237), com rótulo que inclui o nome do arquivo. A ordem do carrossel é
  pelos botões (alternativa de teclado); o @dnd-kit entrou no calendário
  (passo C2, seção 19), e a ordem do carrossel continua pelos botões. Mídia
  excluída da biblioteca sai da seleção com aviso.
  Foco com o teclado: remover pelo ✕ leva o foco ao ✕ da mídia seguinte (ou
  da anterior) e, sem mídia, a "Escolher da biblioteca"; mover deixa o foco na
  seta clicada, que acompanha a mídia, e na ponta ela fica indisponível e
  focável (`aria-disabled`; o Enter seguinte não muda nada) — antes o foco
  caía no `<body>`. Na biblioteca do composer, "Anterior"/"Próxima" continuam
  montadas e focáveis enquanto a página seguinte carrega e na última página;
  a pausa de 300 ms da busca só volta à página 1 quando a busca mudou (na
  abertura, ela desfazia a "Próxima" usada nesses 300 ms: achado pelo e2e).
- **"Enviar para aprovação"**: no passo C1 ficava desabilitado, só com o
  **contrato** (`approval-readiness.ts`): `getApprovalReadiness(ctx, ulid,
  now)` e `assertPostReadyForApproval(ctx, post, tx, now)` recalculam a lista
  no servidor a partir do que está gravado; sem `approvals.request` → 403
  (POSTS-225); com bloqueios → `ValidationError` no campo `caption` com
  "Corrija os pontos listados antes de enviar para aprovação." e a lista em
  `details.blockers`. O passo D1 ligou o botão por esse contrato (salvar,
  travar, conferir os bloqueios, abrir o pedido, numa transação só): ver a
  seção 21.
- **Escopos e lock do motor** (POSTS-030, POSTS-033): `postScopes.due`,
  `retryDue`, `stuckPublishing`, `eligibleForPublishing`, `unlocked`,
  `awaitingContainer`, `awaitingApproval`, `between` (condições SQL para somar
  ao `tenantScope`) e `acquirePublishLock`/`touchPublishLock`/
  `releasePublishLock` (UPDATE condicional; só um processo ganha), prontos
  para a Fase C.
- **Telas:** "Novo post" com o seletor "Cliente" num cartão com o botão
  "Trocar" e a nota (só com mais de um cliente; some quando o rascunho já
  foi salvo; a troca é pelo botão, não ao mudar a lista: no Chromium uma
  seta ↓ no seletor fechado já muda o valor, e enviar no `change` trocava de
  página com o foco no `<body>`, WCAG 3.2.2; o `ClientSelector` da
  biblioteca, seção 16, passou a ter o "Ver" sempre visível pelo mesmo
  motivo),
  caminho de volta para o cliente; sem cliente → `/painel/clientes?erro=
  sem-cliente-posts`; `?cliente=` alheio → 403, malformado ou inexistente →
  404; clientes pausados e encerrados aparecem (POSTS-322). "Editar post":
  `update` (alheio ou status que não se edita → 403, como no Laravel; o
  alerta "Este post está ... e não pode mais ser editado." continua
  inalcançável pela página, mas é a resposta do salvamento quando o post
  deixa de ser editável com o composer aberto). **Cliente arquivado** (só
  owner/admin o alcançam, pela URL; hoje ele só nasce da importação; B-03):
  "Editar post" → 404 ("O cliente deste post foi arquivado, e o post não pode
  mais ser editado nem comentado. Volte para a lista de clientes."), a mesma
  mensagem no salvamento de um post existente (antes: "Escolha outro
  cliente", e o composer de post existente não tem seletor) e no comentário
  (404, sem gravar); a página do post abre só para leitura, sem "Editar
  post", sem o formulário de comentário e sem o envio para aprovação (a nota
  diz que os posts desse cliente não vão mais para aprovação) — como evento,
  tarefa, campanha, briefing, decisão e envio (seção 19). **Página do post**: além do
  Laravel (POSTS-186), "Editar post" para quem pode editar, as mídias em
  ordem, campanha, autor e o histórico de versões (autor e data em linha
  própria: na mesma linha, o resumo era espremido até quebrar no meio da
  palavra a 390 px; **as 20 mais recentes**, `VERSIONS_PER_POST`, com
  "Mostrando as 20 versões mais recentes de N." quando há mais, sem "ver
  todas": o salvamento automático grava uma versão a cada 20 s com mudança,
  e a lista crescia sem fim no celular; o histórico completo fica no banco,
  B-05); comentários com a versão
  e as quebras de linha (POSTS-321) e o estado vazio dizendo onde nascem.
  **Página do cliente**: "Últimos posts" de verdade (10 por data
  decrescente, sem data por último, legenda em 70 com `Str::limit`, link
  para o post) e o botão "Novo post"; o estado vazio manda usar "Novo post"
  (o Laravel mandava ir em "Calendário › Novo post", que não existia).
  Nenhum item de menu fica ativo nas telas de post, como no Laravel.
  **Sem lista geral de posts na Fase B** (TELAS-423, decisão registrada na
  integração da revisão geral): como no Laravel, post sem data fica fora de
  Mês, Semana e Lista do calendário (POSTS-238, seção 19), rascunho e
  cancelado não entram em nenhuma aba da fila, e a porta de entrada do post
  sem data é "Últimos posts" da página do cliente (10, sem data por último).
  Risco aceito: um rascunho sem data some da interface quando o cliente tem
  10 posts mais novos com data (continua no banco e abre pela URL). Criar
  uma lista geral (filtro por situação, inclusive rascunhos sem data) seria
  tela nova sem par no Laravel. **Decisão final (passo E2 da revisão):** sem
  lista geral, como no Laravel; o rascunho sem data continua em "Últimos
  posts" e pela URL, e o calendário e a fila seguem as regras do Laravel.
- **Mobile (390 px):** legenda, nomes de arquivo, de conta, de campanha e de
  cliente quebram em qualquer ponto (`min-w-0` + `overflow-wrap:anywhere`);
  o e2e (`tests/e2e/posts.spec.ts`) usa uma palavra de 180 caracteres sem
  espaço na legenda e um nome de arquivo longo e confere `scrollWidth ==
  clientWidth` no composer, na edição, na página do post e na do cliente,
  no celular e no desktop.
- **E2E:** o salvamento automático é conferido esperando o indicador (até
  35 s, sem espera fixa); as imagens são geradas na hora com cor e tamanho
  sorteados e as legendas levam projeto + hora + sufixo aleatório. O
  `DEMO.gestor` entrou nas fixtures. **Datas relativas ao ano corrente**
  (ano + 5 no futuro, ano − 1 no passado; São Paulo sem horário de verão):
  uma data fixa no futuro quebraria o teste no dia em que passasse.
  Congelar o `Date` do navegador com `page.clock` não serve: o `Date` falso
  devolve um `Date` nativo no construtor, o `TZDate` (subclasse) perde o
  fuso e o texto "local e UTC" mostra o horário local como UTC. Estado que a
  tela não produz sozinha (mídia excluída por outra pessoa com o composer
  aberto: pela biblioteca, mídia em uso não se exclui) é preparado direto no
  banco do e2e (`tests/e2e/run-env.ts`, o mesmo banco que o
  `playwright.config.ts` passa ao servidor). Retorno do salvamento conferido
  com `toBeInViewport` e acima da barra inferior; foco com `toBeFocused`; o
  Enter da busca, pela ausência de Server Action antes da resposta da busca;
  o Enter em "Agendar para" e em "Publicar também em" e o Espaço depois da
  resposta, pelo evento `submit` (o "Salvar rascunho" é envio de formulário,
  o salvamento automático não: a contagem não depende do temporizador de
  20 s); a seta no seletor de cliente, pela ausência de navegação. Rodada
  final: o temporizador de 20 s é capturado por `addInitScript` (o teste
  chama o callback quando quer, sem esperar nem correr com o relógio) para
  conferir o clique no mesmo instante do disparo (sem 409, versão 2, uma
  gravação de conteúdo) e o foco no "Salvar rascunho" durante e depois do
  salvamento automático (segurado por `page.route` até a conferência); o 409
  com a pessoa de volta na legenda confere, a 390 px e no desktop, o alerta do
  topo na tela, abaixo do cabeçalho, também depois de rolar até os botões.
  Revisão geral (G2): duas abas do mesmo post, uma troca só a campanha (sem
  versão nova) e a outra, ao salvar, recebe o 409 com a situação; a aba que
  trocou segue salvando com o token da resposta (B-06).

## 19. Fase B — calendário: como ficou e decisões

Passo C2: o calendário editorial (`/painel/calendario`) com as quatro visões
do Laravel — Mês, Semana, Lista e Grade de feed —, filtros, navegação de
período, reagendar arrastando e pelo menu "Reagendar", e a miniatura da mídia
nos cartões. Quadro de tarefas, campanhas, briefings e eventos vieram no passo
C3 (seção 20; a camada de eventos entrou neste calendário). Onde mora cada coisa:

- Código puro (servidor e navegador): `src/shared/rules/calendar.ts` (datas
  civis, período de cada visão, navegação, rótulos em pt-BR, dia de cada post
  no fuso do cliente, nova data do post solto num dia e o retorno),
  `src/shared/schemas/calendar.ts` (estado na URL e entrada do "mover para o
  dia", com zod) e `src/shared/calendar-view.ts` (formas que a tela recebe e
  `calendarHref`).
- `src/server/modules/calendar`: `queries.ts` (`getCalendarPage`: seletor,
  período, posts no fuso, filtros, links), `actions/move-post-to-day.ts`
  (`movePostToDay`) e `form-actions.ts` (`movePostToDayAction`). O
  `reschedulePost` do passo C1 ganhou a parte interna
  `applyReschedule(tx, ctx, post, data)`, usada por ele e pelo "mover para o
  dia" na mesma transação; `clientAccounts`/`clientCampaigns` passaram a ser
  exportadas de `posts/queries.ts` (mesma ordem no composer e no filtro).
- Tela: `src/app/painel/calendario/page.tsx`; Server Action
  `moverPostParaDia` em `src/app/_actions/calendar.ts` (chama `refresh()`);
  componentes em `src/components/calendar`: `CalendarToolbar` e `FeedGrid`
  (sem JavaScript próprio: links e formulário GET), `CalendarBoard`
  (componente cliente: Mês, Semana e Lista, o arrastar e o menu) e
  `CalendarThumb`. `DialogContent` ganhou `onCloseAutoFocus` e as ações do
  `PageHeader` quebram linha (seletor de cliente + "Novo post" a 390 px).
- Nenhuma dependência nova: o `@dnd-kit/core` já estava (seção 14), com
  importação estática (entra no rastreamento do standalone sem
  `outputFileTracingIncludes`). Nenhuma mudança de schema (sem migration).

Decisões e diferenças em relação ao Laravel:

- **Datas civis e fuso** (POSTS-088, POSTS-094, Adaptações para a VPS, item
  7): as visões andam por datas civis (ano, mês, dia), sem hora nem fuso;
  "hoje" é a data civil de agora no fuso do calendário (o do cliente
  escolhido; na visão agregada, `AGENCY_DEFAULT_TIMEZONE`) e cada post cai no
  dia civil do seu `scheduled_at` no fuso **do seu cliente**. A consulta busca
  numa faixa UTC com um dia de folga de cada lado (os fusos vão de −12 h a
  +14 h) e cada post é conferido pela chave `AAAA-MM-DD` no fuso dele: o dia
  de 25 horas e a meia-noite que não existe na virada do horário de verão
  (Santiago, 04/04 e 06/09/2026) e o post das 21h30 de Brasília (00:30 UTC do
  dia seguinte) caem no dia certo, e nada depende do fuso da máquina
  (testes com `TZ=America/Manaus`). **Semana de segunda a domingo**, como o
  cabeçalho "Seg … Dom" (no Laravel o Carbon com `pt_BR` começava no domingo
  e a coluna "Seg" recebia os domingos, POSTS-233). **Visão agregada:** o dia
  e a hora vêm do fuso do cliente do post (no Laravel o dia vinha do fuso da
  agência e a hora do fuso do cliente, e o post podia aparecer num dia
  diferente do que o chip dizia, POSTS-232, TELAS-225); a barra diz isso
  ("Cada post aparece no dia e na hora do fuso do seu cliente; "Hoje" segue o
  fuso da agência…").
- **Estado na URL** (POSTS-087, TELAS-056; Adaptações, itens 4 e 6): os nomes
  do Laravel (`view`, `anchor`, `status`, `type`, `accountId`, `campaignId`,
  mais `cliente`), sem os valores padrão; conta e campanha por **ULID** (no
  Laravel, id inteiro, TELAS-229). Valor inválido vira o padrão e nunca
  quebra a tela nem filtra por algo que não existe: visão desconhecida → Mês
  (no Laravel caía no ramo da Grade com os posts do mês, TELAS-133); âncora
  que não é `AAAA-MM-DD` de uma data que existe, de 1900 a 9998 → hoje (no
  Laravel ia ao `Carbon::parse`: "next monday" valia e texto estranho dava
  500, POSTS-315); status ou tipo fora dos enums → todos; conta ou campanha
  que não é do cliente escolhido (ou na visão agregada) → ignorada e tirada
  dos links (no Laravel filtrava sem o seletor na tela, POSTS-330). `?cliente=`
  segue o seletor das telas com "Todos os clientes" (seção 16: alheio → 403,
  inexistente → 404, malformado → agregado, POSTS-164). **Com um cliente só,
  o calendário abre nele** (com os filtros de conta e campanha; no Laravel,
  sem seletor, ficava na visão agregada sem eles; o quadro de tarefas do passo
  C3 também abre no cliente, seção 20, POSTS-240). Setas, "Hoje",
  visões e "Limpar filtros" são links (`prefetch={false}`): cada troca cria
  uma entrada no histórico e "Voltar" a desfaz (no Laravel o `#[Url]` usava
  `replaceState`, TELAS-422).
- **Navegação** (POSTS-090, POSTS-091): Semana anda 7 dias; Mês, **Lista** e
  Grade andam um mês **sem transbordo** (no Laravel a Lista usava `addMonths`
  e 31/01 + 1 ia para 03/03, pulando fevereiro, POSTS-235). Fora de 1900–9998
  a seta fica indisponível (a grade do mês transbordaria para um ano de cinco
  dígitos, que o banco não grava): vira texto com `aria-disabled` e o mesmo
  `id`, e quem chegou ao limite pela seta do teclado continua nela, em vez de
  o foco cair no `<body>` (`FocusAfterNavigation`, seção 15). **Grade de feed:** os 6 meses civis que
  terminam no mês da âncora, rótulo "Julho a dezembro de 2026", e as setas e
  "Hoje" andam por ela (no Laravel o rótulo dizia "Últimos 6 meses", a
  consulta trazia todos os publicados de sempre, sem paginação, e as setas não
  mudavam nada, POSTS-234, POSTS-316, TELAS-226). Os filtros continuam valendo
  na Grade (status diferente de publicado → vazia).
- **Visões e celular** (POSTS-188, POSTS-192, TELAS-227, TELAS-430): as
  visões são links com `aria-current="page"` numa `nav` "Visões do
  calendário" (elas navegam; o `role="tab"` do Laravel não tinha `tabpanel`,
  setas nem `aria-selected="false"`) e as quatro aparecem também no celular
  (no Laravel Mês e Semana sumiam abaixo de 768 px e nenhuma aba visível
  ficava marcada). Abaixo de 768 px, Mês e Semana mostram a grade compacta
  (número do dia e um ponto por post na cor do status, "+n" depois de 3; o dia
  com post leva à lista e diz quantos posts tem ao leitor de tela) e, abaixo,
  a lista do período (no Laravel, só a lista). Dias de fora do mês ficam com
  o fundo mais claro e o número com contraste de pelo menos 4,5:1
  (`slate-600` sobre `slate-50`; no escuro, `slate-400` sobre `slate-950`;
  era `slate-400`, 2,5:1, num dia que aceita soltar e mostra posts), **sem**
  a opacidade de 40% do Laravel, que tirava o contraste dos chips
  (POSTS-191). Chip: "{HH:MM} {legenda ou tipo, 22}" (divergência
  intencional do `?:` do PHP: a legenda "0" é legenda, e a só de espaços,
  vinda da importação, conta como vazia; o mesmo vale para o "Sem legenda"
  do retorno, POSTS-317), dica "{data} — {status}", e o status (que só a cor mostrava) e, na
  visão agregada, o cliente também em texto para o leitor de tela. Lista: na
  visão agregada, o nome do cliente na linha (no Laravel nenhum cartão dizia
  de que cliente era o post, POSTS-329); legenda, conta e cliente quebram em
  vez de cortar (`[overflow-wrap:anywhere]`). Grade: o link do quadrado diz
  "Publicado em {data}: {legenda}" (no Laravel, só a imagem decorativa).
- **Filtros** (POSTS-190, TELAS-134): formulário GET com o botão "Filtrar"
  (sem JavaScript também funciona), como o seletor de cliente: aplicar ao
  mudar a lista trocava de página com a seta do teclado (WCAG 3.2.2; seção
  16). O formulário remonta (`key` com o estado) quando um link muda o estado:
  os campos usam `defaultValue` e, depois de "Limpar filtros" sem recarregar,
  mostravam e reenviavam o filtro antigo (achado no e2e). "Limpar filtros"
  (da barra e dos estados vazios) some com os filtros: depois dele o foco vai
  para a lista "Filtrar por status", que passa a dizer "Todos os status"
  (`FocusAfterNavigation`, seção 15; antes caía no `<body>`). Conta e campanha só
  com cliente escolhido e se houver (contas por usuário com ICU, sem usuário
  por último; campanhas por início decrescente, sem data por último; id como
  desempate, POSTS-348). No celular (abaixo de 640 px) cada lista ocupa uma
  linha inteira, com texto de 16 px (sem o zoom do Safari, TELAS-389): em
  duas colunas, a 390 px, o rótulo da opção era cortado ("Todos os statu");
  o e2e confere que o rótulo escolhido cabe na lista. Trocar de cliente mantém
  visão, âncora, status e tipo (conta e campanha são do cliente e saem,
  TELAS-384).
- **Estados vazios** (POSTS-194, POSTS-195, TELAS-392): Lista e lista do
  celular "Nenhum post neste período / Use as setas para navegar, ou crie um
  post…", com "Novo post" para quem cria; Mês e Semana no desktop mostram o
  mesmo aviso acima da grade (no Laravel, só a grade em branco); com filtro,
  "Nenhum post com estes filtros neste período" com "Limpar filtros"; Grade
  "Nada publicado ainda" (mais "Use ← para ver os meses anteriores"). Sem
  nenhum cliente: "Nenhum cliente atribuído a você" (ou, para quem vê todos,
  "Nenhum cliente cadastrado" com o caminho para Clientes). O calendário
  ganhou "Novo post" no cabeçalho (a decisão do C1 de dar entrada ao
  composer, TELAS-230).
- **Reagendar: puxador, arrastar e menu** (POSTS-097, POSTS-099, POSTS-239,
  POSTS-345; Adaptações, item 3): cada post que se move ganha, só para quem
  pode reagendar (`posts.schedule` no cliente do post), o puxador "⠿" (no
  Laravel o chip era arrastável para todos e o criador recebia 403 ao
  soltar), com alvo de pelo menos 24 × 24 px (WCAG 2.5.8; no chip do Mês e da
  Semana tinha 16 px de largura, encostado no link). Arrastar o puxador (mouse, caneta ou dedo) e soltar num dia muda
  a data; clicar nele, ou Enter/Espaço, abre o menu "Reagendar" com o campo
  "Novo dia" (`type="date"`) e "O horário continua {HH:MM} ({fuso})" — a
  alternativa ao arrastar para teclado, leitor de tela e quem prefere tocar
  (no Laravel só havia arrastar HTML5 no desktop; no celular não havia como
  reagendar). **Por que assim:** `PointerSensor` com 6 px de movimento antes
  de começar (o toque ou clique sem mover vira o clique do menu, e o clique
  que termina um arrastar é ignorado); `touch-action: none` só no puxador (o
  resto do cartão continua rolando a página no celular); sem o
  `KeyboardSensor` do @dnd-kit, porque o Enter/Espaço do botão já abre o menu,
  em que se digita o dia de destino em vez de andar célula por célula com as
  setas, inclusive para um mês que não está na tela. Um `DndContext` por
  layout (grade larga; grade compacta + lista; Lista): o layout escondido por
  CSS registraria áreas de soltar com caixa vazia. `id` do `DndContext` pelo
  `useId` (o `aria-describedby` dos puxadores sai igual no servidor e no
  navegador) e anúncios e instruções em pt-BR (os do @dnd-kit são em inglês).
  Podem receber o post: as células da grade larga e da compacta e os dias da
  lista. O post vai para o dia novo na hora (`useOptimistic`, "movendo…") e
  a tela relida pela Server Action confirma ou desfaz.
- **Mover para o dia** (`movePostToDay`, POSTS-097, POSTS-098, POSTS-162):
  o post chega por ULID e é carregado **sem** escopo e travado (`FOR
  UPDATE`): cliente alheio ou criador → 403 pela policy (no Laravel o
  `findOrFail` com escopo dava 404 e a ação recebia id inteiro), inexistente,
  malformado ou excluído → 404, dia inválido → "Escolha um dia válido (de
  1900 a 9998) e tente de novo." (nunca erro de banco; a Server Action recebe
  o que o navegador mandar). **Post de cliente arquivado → 404**, também para
  quem vê todos os clientes e passaria na policy ("O cliente deste post foi
  arquivado, e os posts dele não mudam mais de data..."): o calendário e o
  seletor não mostram esses posts e o composer não os grava, então o ULID
  enviado à mão também não os move (`rescheduleTimeZone`, chamado também pelo
  `reschedulePost` do C1; no Laravel o post se movia). A hora atual é lida na mesma transação em que a
  nova é gravada (duas pessoas arrastando ao mesmo tempo não combinam a hora
  de uma com o dia da outra). Nova data: o dia escolhido com a hora e o
  minuto que o post tinha no fuso do cliente do post (sem data, a hora de
  agora), pela regra do horário de verão do composer (horário que não existe
  avança pelo salto; que se repete, primeira ocorrência). **Soltar no mesmo
  dia mantém o instante gravado:** sem versão (POSTS-231), sem trocar a
  segunda ocorrência de 01:30 pela primeira e sem "Reagendado de 10/04 18:00
  para 10/04 18:00" por causa de segundos vindos do Laravel (POSTS-339); o
  retorno "… foi para …" sai igual. Depois, o `applyReschedule` do C1:
  publicando/publicado → 409 "Um post publicado não pode ser reagendado."; a
  aprovação acompanha quando só a data mudou (POSTS-229); "Falhou" volta para
  a fila (POSTS-340). **Data no passado** continua aceita (POSTS-230), mas o
  retorno acrescenta "Essa data já passou: se o post estiver aprovado ou
  agendado, ele entra na próxima rodada de publicação.", porque o
  despachante da Fase C publica o que venceu.
- **Retorno** (POSTS-098, POSTS-189, TELAS-077): "“{legenda ou 'Sem
  legenda', 30}” foi para {dd/mm/aaaa HH:MM}." no fuso do cliente, num alerta
  logo acima do calendário, levado à tela com o mínimo de rolagem. A
  **recusa sai em vermelho** (no Laravel, no mesmo alerta verde do sucesso,
  TELAS-221; Adaptações, item 10). O alerta tem "Fechar aviso" e some ao
  navegar (a `key` do `CalendarBoard` é o estado da URL; no Laravel ficava
  até o próximo arrastar, TELAS-385, POSTS-316). A Server Action chama
  `refresh()` no sucesso e nas recusas que vêm de um estado que mudou por
  fora (404, 409: o post publicado aparece sem o puxador). **Foco:** no menu,
  o dia inválido fica no campo (com `aria-invalid`) e o resto (sem conexão,
  409, 403, 404) num alerta dentro do diálogo, sem marcar o campo, que tem
  uma data válida (rodada 2: tudo ia para o campo, e o leitor de tela o
  anunciava como inválido); o alerta entra numa região `aria-live` montada
  com o menu (antes entrava no DOM já com o texto e o anúncio não era
  garantido); o menu continua aberto e o foco fica em quem enviou: o campo ou
  o "Mover para este dia", que continua focável durante o envio (`Button`
  com `pending`, seção 15; com `disabled`, o foco caía no `<body>` com o
  diálogo modal aberto, WCAG 2.4.3). Ao fechar sem mover, o foco volta ao
  puxador que o abriu (o menu não tem `DialogTrigger`; sem isso caía no
  `<body>`, achado no e2e); se o puxador sumiu (a recusa do post publicado por
  fora relê a tela e tira o puxador), o foco vai para o alerta do calendário,
  que repete a recusa (antes caía no `<body>` e nada aparecia na página);
  depois de mover, o post foi para outro dia e o foco vai para o alerta. No arrastar, o foco só vai para o alerta quando se
  perdeu (o post foi montado em outro dia), pela mesma regra do composer
  (`isFocusUnclaimed`, seção 18). Todo fechamento do menu (Cancelar, Esc,
  fora, X e o sucesso) limpa os erros: o diálogo fica montado entre uma
  abertura e outra, e o erro antigo aparecia no menu de outro post, com o
  campo marcado como inválido e anunciado ao leitor de tela. **Sem conexão**
  (o `fetch` da Server Action rejeita, comum no celular): "Sem conexão com o
  servidor: não deu para confirmar se o post mudou de dia. Confira a conexão
  e atualize a página antes de tentar de novo." no alerta vermelho (arrastar)
  ou no alerta do menu, que continua aberto; antes, o erro dentro do `startTransition`
  trocava o calendário pela página "Erro 500 … O ocorrido foi registrado",
  falsa nas duas afirmações. O aviso não diz que nada mudou: não dá para
  saber se o pedido chegou ao servidor. A resposta inesperada do servidor (o
  502 do proxy no deploy) usa o texto padrão "O servidor não respondeu
  direito…" (`callActionSafely`, seção 15, B-21).
- **Consulta** (POSTS-093, POSTS-161): `tenantScope` em tudo; posts de
  cliente arquivado não aparecem nem para quem vê todos os clientes (o
  seletor também os tira); conta excluída vira "conta a definir"; ordem por
  `scheduled_at` (Grade: `published_at` decrescente) com o id como
  desempate; sem limite nem paginação, como no Laravel (TELAS-413). Posts sem
  data continuam fora de Mês, Semana e Lista (POSTS-238).
- **Miniaturas** (MIDIA-369, TELAS-429): Lista (48 px) e Grade pela rota
  autenticada `/api/midia/<ulid>/miniatura`, com `loading="lazy"` (no layout
  escondido por CSS o navegador não baixa); enquanto o worker gera,
  "Processando…"; se ele não leu o arquivo, "Sem miniatura"; vídeo com o
  símbolo de play; "❏" com mais de uma mídia. Os chips do Mês e da Semana
  não levam miniatura (como no Laravel).
- **Texto longo a 390 px:** nome do cliente (até 255, no subtítulo, no
  seletor com `max-w-64` e na linha da Lista), legenda e conta sem espaço
  quebram em qualquer ponto; o chip corta (`truncate`, grade com
  `minmax(0,1fr)`) e o link dele é `relative`: o texto só para o leitor de
  tela (`sr-only`, posição absoluta) com o status e o nome do cliente ficava
  depois do texto cortado e, num post de domingo (a coluna da borda direita),
  alargava a página no desktop (achado na execução repetida do e2e; o teste
  agora põe o post num domingo). O e2e confere `scrollWidth == clientWidth`
  no Mês, na Semana, na Lista, na Grade e com o menu aberto, no celular e no
  desktop.
- **E2E** (`tests/e2e/calendario.spec.ts`): cada teste grava os próprios
  posts direto no banco do e2e, num **cliente próprio** vinculado ao gestor
  do seed e num **ano sorteado** bem no futuro (o mês só tem os posts dele;
  os vazios usam 9000–9998), com sufixo aleatório. O cliente próprio não é
  enfeite: na primeira versão os posts iam para o Acme Café e, sendo os mais
  futuros, tiravam dos "Últimos posts" o post que o `posts.spec.ts` confere
  (falhou na suíte inteira, conforme a ordem). O
  arrastar é com o mouse no desktop e com **toques de verdade** no celular
  (`Input.dispatchTouchEvent` do Chromium), e a data nova é conferida na
  tela, no banco e na página do post. A miniatura é um arquivo WebP gravado
  na pasta de arquivos do e2e (`E2E_STORAGE_PATH`, que passou para
  `tests/e2e/run-env.ts`) e servido pela rota autenticada (o teste confere a
  largura natural da imagem). "Hoje" é conferido contra a data calculada na
  hora do teste, nunca contra uma data fixa. Rodada 1 do passo: o menu aberto
  de novo sem recarregar (depois de mover e de cancelar) vem sem o erro
  anterior; a Server Action abortada com `page.route` (`internetdisconnected`,
  sem requisição presa) mostra o aviso de conexão no menu e no arrastar, e o
  mesmo gesto move o post com a rede de volta; o seletor de cliente depois do
  "Calendário" do menu (navegação do Next, link hidratado antes do clique);
  contraste do número dos dias de fora do mês (cores convertidas por canvas,
  claro e escuro) e o tamanho dos puxadores; o rótulo dos filtros a 390 px.
  Rodada 2: o ponto de cada um dos 11 status na grade compacta é opaco e tem
  contraste de pelo menos 3:1 com o fundo do dia, no claro e no escuro (WCAG
  1.4.11; no escuro o ponto herdava o `dark:bg-*-500/10` do selo, que o
  `bg-current` não substituía por ser outra variante, e ficava com 10% da
  cor, ~1,1:1 — agora `dark:bg-current` também); no menu sem conexão, o
  campo não ganha `aria-invalid`; o "Ver" depois do "Calendário" do menu
  espera o endereço com `cliente=` vazio (as asserções de antes já valiam
  antes do clique). Rodada final: o menu recusado pelo teclado (sem conexão e
  com o post publicado por fora com o menu aberto) mantém o foco no botão,
  dentro do diálogo, e, sem o puxador, fecha com o foco no alerta do
  calendário com a recusa; "Limpar filtros" pelo teclado deixa o foco na lista
  de status; a seta que chega a dezembro de 9998 fica indisponível e focada.
  No teste de integração da Server Action, que lê `new Date()`, só o `Date`
  fica parado (`vi.useFakeTimers({ toFake: ['Date'] })`, depois de carregar
  os módulos: congelado antes, o `TZDate` do `@date-fns/tz` herdaria do
  `Date` falso e perderia o fuso); antes, a data vinha de `Date.now()` e o
  "18:00" esperado dependia de São Paulo estar sem horário de verão.

## 20. Fase B — tarefas e planejamento: como ficou e decisões

Passo C3: o quadro de tarefas (`/painel/tarefas`), as campanhas
(`/painel/campanhas`), os briefings (`/painel/briefings`) e os eventos do
calendário (cadastro em `/painel/calendario/eventos/...` e a camada de eventos
no calendário do passo C2). No Laravel só o quadro de tarefas tinha tela;
campanhas, briefings e eventos eram tabela, model, enum e policy (campanhas
apareciam só no seletor do composer e no filtro do calendário; briefings e
eventos em lugar nenhum, POSTS-113, POSTS-117, POSTS-121). As telas novas são
escopo deste passo (Adaptações para a VPS, item 15) e as decisões estão
abaixo. Onde mora cada coisa:

- Código puro (servidor e navegador): `src/shared/rules/tasks.ts` (colunas,
  atraso, `completed_at`, ordem, linha e prazo do cartão, retornos),
  `src/shared/rules/campaigns.ts` (situação, período, dias no fuso),
  `src/shared/rules/briefs.ts` (situações da agência, filtros, selos),
  `src/shared/rules/calendar-events.ts` (dia e horas → instantes, dia inteiro,
  rótulos, selos por tipo); schemas zod em `src/shared/schemas/{tasks,
  campaigns,briefs,calendar-events}.ts`; formas e endereços em
  `src/shared/tasks-view.ts` e `src/shared/planning-view.ts`; o item de evento
  do calendário (`CalendarEventItem`) em `src/shared/calendar-view.ts`.
- `src/server/modules/tasks`: `records.ts` (tarefa por ULID sem escopo, cliente
  arquivado → 404), `queries.ts` (`getTaskBoard`, `taskAssignees`),
  `actions/create-task.ts`, `actions/move-task.ts`, `form-actions.ts`.
  `src/server/modules/campaigns`, `briefs` e `calendar-events`: `records.ts`,
  `queries.ts` (lista, telas de nova/edição/página), `actions/save-*.ts` e
  `form-actions.ts`. `findClientForForm` (clients/queries) carrega o cliente
  escolhido num formulário: malformado, inexistente ou arquivado vira erro no
  campo; alheio continua 403 pela policy.
- O calendário (`calendar/queries.ts`) lê os eventos do período
  (`loadEvents`) e ganhou `hrefs.newEvent`; o `CalendarBoard` desenha a
  camada de eventos.
- Telas: `src/app/painel/tarefas/page.tsx`, `campanhas/page.tsx`,
  `campanhas/nova/page.tsx`, `campanhas/[ulid]/editar/page.tsx`,
  `briefings/page.tsx`, `briefings/novo/page.tsx`,
  `calendario/eventos/novo/page.tsx`, `calendario/eventos/[ulid]/page.tsx`.
  Server Actions finas em `src/app/_actions/{tasks,campaigns,briefs,
  calendar-events}.ts`. Componentes em `src/components/tasks` (`TaskBoard`,
  `TaskCreateForm`) e `src/components/planning` (`CampaignForm`, `BriefForm`,
  `BriefStatusForm`, `EventForm`, `DeleteEventButton`, `ClientField`).
- Menu: "Campanhas" (ícone `campaigns`, o megafone do lucide; o Laravel não
  tinha esse ícone) e "Briefings" (ícone `briefs`) depois de "Tarefas"; a
  barra inferior do celular (os 4 primeiros) não muda. Ver campanhas é
  `posts.view` e ver briefings, `briefs.view` (a mesma checagem da página).
- Nenhuma dependência nova (`@dnd-kit/core`, já instalado e importado de forma
  estática, entra no rastreamento do standalone) e nenhuma mudança de schema:
  as quatro tabelas existem desde a Fase A, com os índices da migration do
  Laravel (sem migration nova).

Decisões e diferenças em relação ao Laravel:

- **Quadro** (POSTS-105 a POSTS-109, POSTS-196 a POSTS-200): 4 colunas lado a
  lado a partir de 768 px e empilhadas abaixo, com o rótulo e a contagem
  separados por espaço (o título dá o nome da região da coluna: "A fazer 1";
  sem o espaço, o leitor de tela dizia "A fazer1");
  "vazio" na coluna sem tarefas; cartão com título, "{cliente} · {responsável}"
  (só com responsável) e o prazo `dd/mm/aaaa` no fuso do cliente da tarefa,
  "atrasada · " em vermelho e negrito quando vencido e não concluído (o
  instante exato, POSTS-251); sem prioridade nem descrição no cartão e sem
  edição ou exclusão, como no Laravel (POSTS-200). Ordem: prazo crescente, sem
  prazo por último, **id como desempate** (POSTS-253, POSTS-348). Toda consulta
  passa pelo `tenantScope`, sem tarefas excluídas nem de cliente arquivado (o
  quadro não as mostra, e o ULID enviado à mão também não as move: 404).
  `?cliente=` segue o seletor com "Todos os clientes" (alheio → 403,
  inexistente → 404, malformado → agregado; no Laravel, ignorado, POSTS-164);
  **com um cliente só, o quadro abre nele** (e mostra "Nova tarefa"), como o
  calendário do passo C2 (no Laravel, sem seletor, ficava na visão agregada e
  sem "Nova tarefa", POSTS-240). Sem limite nem paginação: "Concluída"
  acumula todas, como no Laravel (POSTS-319).
- **"Só as minhas"** (`?mine=1`, TELAS-056): dois links ("Todas as tarefas" /
  "Só as minhas", com `aria-current`) em vez da caixa que aplicava ao marcar:
  funcionam sem JavaScript, cada troca entra no histórico e o filtro de
  responsável é `assignee_id` = quem vê (POSTS-328). O seletor de cliente o
  mantém (no Laravel o formulário GET o descartava, TELAS-384). O filtro e o
  "Nova tarefa" ficam fora da `key` do cliente e do filtro (que recria só o
  quadro, `TaskBoardBody`): o link escolhido pelo teclado continua com o
  foco (B-24, seção 15).
- **Nova tarefa** (POSTS-109, POSTS-146, POSTS-198, TELAS-078, TELAS-148):
  "Nova tarefa"/"Cancelar" (com `aria-expanded`) só com cliente escolhido e
  `tasks.manage` nele; na visão agregada, o texto "Para criar uma tarefa,
  escolha o cliente no seletor acima." Título (até 255, `maxLength` igual),
  "Responsável" ("Ninguém" + equipe), "Prazo" (`datetime-local` no fuso do
  cliente, dito na dica) e "Prioridade" (Normal por padrão; a escolhida fica
  para a próxima). A tarefa nasce "A fazer" com quem a criou; o formulário
  fecha, o retorno "Tarefa “…” criada em A fazer." aparece acima do quadro e o
  foco volta a "Nova tarefa" (no Laravel nada aparecia, TELAS-428).
  **"Cancelar" descarta o que foi digitado** (divergência, TELAS-148): o
  formulário é desmontado e volta vazio ao reabrir; só a prioridade, guardada
  pelo quadro, fica. No Laravel o `$toggle('showForm')` só escondia o
  formulário e título, responsável e prazo voltavam ao reabrir. Cancelar é
  desistir: um título que volta sozinho dias depois (o estado do Livewire
  vivia enquanto a página estivesse aberta) é mais surpresa do que ajuda. Erros em
  pt-BR abaixo de cada campo (no Laravel só o do título, em inglês,
  POSTS-146, TELAS-393); o formulário usa `noValidate` como os demais, então
  o título vazio ou só de espaços recebe a mensagem do servidor em pt-BR em
  vez do balão do navegador (POSTS-320); guarda de 1 MB no envio.
  **Responsável** (POSTS-107, POSTS-247, POSTS-328): só a equipe da agência
  ligada ao cliente por `client_user`, por nome (ICU) e id; owner/admin sem
  vínculo explícito continuam de fora, como no Laravel; **contas
  desativadas ficam de fora** (no Laravel apareciam e podiam receber tarefa).
  Responsável de fora (outro cliente, usuário do cliente, desativado, ULID
  malformado) → erro no campo; prioridade fora da lista → mensagem (no
  Laravel, erro de enum). **Cliente** por ULID e sem escopo: alheio → 403 pela
  policy (no Laravel, 404 pelo escopo, POSTS-162); a autorização confere
  `tasks.manage` **no cliente** (no Laravel, só o `create` global).
- **Mover** (POSTS-105, POSTS-108, POSTS-318, POSTS-345, TELAS-149,
  TELAS-228): de qualquer coluna para qualquer coluna; entrar em "Concluída"
  mantém o `completed_at` que havia ou grava agora, sair o limpa. A tarefa
  chega por ULID, é carregada sem escopo e travada (`FOR UPDATE`): alheia ou
  papel sem `tasks.manage` → 403; inexistente, malformada ou excluída → 404;
  coluna fora do enum → mensagem (no Laravel, `ValueError`). Mover para a
  coluna em que já está não grava nada ("“…” já estava em …"; no Laravel
  salvava sem mudar `completed_at`, POSTS-252). **Arrastar e menu**, como o
  reagendar do calendário (seção 19): o puxador "⠿" (36 × 36 px) de cada
  cartão que a pessoa pode mover arrasta com mouse, caneta ou dedo
  (`PointerSensor` com 6 px antes de começar; `touch-action: none` só no
  puxador) e solta numa coluna; clicar nele, ou Enter/Espaço, abre o menu
  "Mover tarefa" com um botão por coluna ("Mover para Em revisão"; a atual
  desabilitada, "(coluna atual)") — a alternativa de teclado, leitor de tela
  e toque (no Laravel só HTML5, sem toque nem teclado). Anúncios e instruções
  do @dnd-kit em pt-BR. O cartão vai para a coluna nova na hora
  (`useOptimistic`, "movendo…") e a tela relida pela Server Action
  (`refresh()`) confirma ou desfaz; o retorno "“…” foi para Em andamento."
  aparece no alerta acima do quadro (vermelho na recusa), com "Fechar aviso".
  Foco: durante o envio os botões do menu ficam indisponíveis sem largar o
  foco (o clicado mostra "Movendo…", seção 15) e a recusa entra numa região
  `aria-live` do menu; ao fechar o menu sem mover, o foco volta ao puxador ou,
  se ele sumiu (a tarefa foi excluída por fora e a tela relida a tirou), vai
  para o alerta do quadro, que repete a recusa; depois de mover, o cartão foi
  para outra coluna e o foco vai para o alerta; no arrastar, só quando se
  perdeu (`isFocusUnclaimed`). Sem conexão: o aviso de conexão, sem
  afirmar que nada mudou. **O clique que fecha um arrastar** é ignorado só
  até o próximo `setTimeout(0)` (esse clique sai na mesma tarefa do navegador
  que o `pointerup`): com a janela de 400 ms do calendário, um clique de
  verdade no puxador logo depois de soltar não abria o menu (achado no e2e,
  que falhou nos dois projetos com "dialog não encontrado").
- **Campanhas** (POSTS-110 a POSTS-113, POSTS-155): lista por início
  decrescente, sem data por último, id como desempate (a ordem do composer),
  com a cor, nome, objetivo, cliente (na visão agregada), período ("01/03/2026
  a 31/03/2026", "A partir de…", "Até…", "Sem período definido"), situação
  calculada agora (Em andamento, Programada, Encerrada, Sem período) e
  quantos posts (não excluídos) a usam; "Ver no calendário" abre a Lista do
  mês do início filtrada pela campanha; "Editar" e "Nova campanha" só com
  `campaigns.manage` (owner, admin, gestor; o criador vê, porque ver é
  `posts.view`). **Datas são dias** no fuso do cliente: o início vale da 00:00
  e o fim até as 23:59, gravados em UTC (o `SaveCampaign` convertia o que
  viesse; aqui, `type="date"`); o fim não pode vir antes do início (o
  Laravel não conferia); cor `#RRGGBB` (vazia: `#6366F1`, em maiúsculas).
  Editar segue o `SaveCampaign`: campo vazio limpa, o cliente não muda. O
  caso de uso valida e autoriza (no Laravel "quem chamar valida e autoriza",
  e ninguém chamava). Sem excluir campanha nesta etapa (o Laravel também não
  tinha); sem auditoria, como no Laravel. **Edição simultânea: vale a última
  gravação** (last-write-wins), em campanhas e eventos, como nos outros
  formulários simples (cliente, configurações): `updateCampaign` e
  `updateCalendarEvent` travam o registro (`FOR UPDATE`) durante a gravação,
  mas não conferem se ele mudou desde que o formulário abriu; duas pessoas
  editando ao mesmo tempo, a segunda sobrescreve a primeira sem aviso. Nada se
  corrompe (cada gravação é inteira) e, como no Laravel, não há versões nem
  auditoria desses registros: o conflito é raro e o custo de um campo de
  versão em cada formulário não se paga. O composer é diferente: o post tem
  versões e aprovação, e lá a edição simultânea é recusada (409, seção 18)
  por um token que muda a cada gravação do post (`posts.lock_version`, com
  trigger), não só a cada versão: a troca de campanha em outra aba, o envio,
  a decisão e o reagendamento também invalidam o composer aberto.
- **Briefings** (POSTS-114 a POSTS-117, POSTS-156): "Novo briefing" (cliente,
  título até 255, texto até 10.000 com as quebras de linha) para quem tem
  `briefs.create`; o briefing nasce **"Enviado"**, com quem registrou e
  quando (`submitted_by`/`submitted_at`): a agência registra o que o cliente
  pediu por e-mail, mensagem ou reunião. Quem tem `briefs.manage` muda a
  situação entre Enviado, Em produção, Atendido e Arquivado pela lista e o
  botão "Mudar situação" (não ao mudar a lista, WCAG 3.2.2), com o retorno no
  alerta do topo; a mesma situação não grava nada. O briefing que sai do
  filtro (Atendido ou Arquivado com "Abertos") leva junto o botão que tinha o
  foco: o foco vai para o retorno no topo (`PageFeedbackProvider`, seção 15),
  não para o `<body>`. **"Rascunho" é do cliente**
  (no portal, "Solicitações" continua "em breve", como no Laravel; seção 22): a
  agência não vê rascunhos nem escolhe essa situação, e o servidor confere:
  `changeBriefStatus` recusa um briefing em rascunho com 404 ("Este briefing
  ainda é um rascunho do cliente…"), também com o ULID na mão e para quem vê
  todos os clientes (rascunho de cliente alheio continua 403 pela policy). Filtro por situação em
  links (`?situacao=`: Abertos — Enviado e Em produção, como os `openBriefs`
  do portal no Laravel —, Atendidos, Arquivados, Todos), ordem por envio
  decrescente e id. O aprovador do cliente tem `briefs.create` e usará o mesmo
  caso de uso no portal; comentários em briefings (a relação polimórfica)
  ficam para o bloco dos comentários. Sem auditoria.
- **Eventos** (POSTS-118 a POSTS-121, POSTS-157): um evento acontece num dia
  do fuso do cliente, com hora de início (e, opcionalmente, de término no
  mesmo dia) ou **o dia inteiro** (sem hora: grava a 00:00 do fuso, com
  `all_day`; se a meia-noite não existe no fuso, como em Santiago na virada do
  horário de verão, a primeira hora do dia). Horário que não existe avança
  pelo salto (a regra do composer, `localInputToUtc`). Término sem início,
  término antes do início, dia ou hora inválidos → erro no campo. Tipos do
  enum (Reunião, Prazo, Campanha, Data comemorativa, Outro; padrão Outro),
  local e descrição. Eventos de vários dias, convidados, agenda externa e
  sugestões (`is_suggestion`) ficam sem tela. "Novo evento" no cabeçalho do
  calendário para quem tem `calendar.manage` (owner, admin, gestor), com o
  cliente escolhido (ou a escolher, na visão agregada) e o dia de hoje no fuso
  dele; depois de criar, salvar ou excluir, o calendário abre no cliente e no
  dia do evento com o aviso (`?aviso=`, que sai do endereço depois de
  mostrado). A página do evento mostra os detalhes a quem vê o cliente
  (`posts.view`) e, com `calendar.manage`, o formulário e "Excluir evento"
  (confirmação num diálogo; soft delete). Alheio → 403; inexistente,
  excluído ou de cliente arquivado → 404.
- **Camada de eventos no calendário**: Mês, Semana e Lista (a Grade é só de
  publicados) mostram os eventos do período, cada um no dia do fuso do **seu**
  cliente (na visão agregada também, como os posts), antes dos posts do dia
  (o dia inteiro primeiro): no Mês e na Semana um chip com borda tracejada, o
  ícone de calendário, a hora e o título cortado (o tipo e, na visão
  agregada, o cliente em texto para o leitor de tela); na Lista uma linha
  com o tipo; na grade compacta do celular, um anel ao lado dos pontos dos
  posts ("1 evento" no rótulo do dia). Eventos não se arrastam (mudam pela
  página do evento) e **não seguem os filtros de post** (status, tipo,
  conta, campanha): são outra camada. Sem nenhum post no período, o aviso
  "Nenhum post neste período" continua, com os dias de eventos abaixo.
- **Permissões e isolamento** (POSTS-149, POSTS-154 a POSTS-162): as policies
  da Fase A (cópia das do Laravel) decidem tudo; os casos de uso conferem a
  permissão **no cliente** do registro (o `create` global e o alcance do
  cliente). Toda lista passa pelo `tenantScope` e todo registro por ULID é
  carregado sem escopo: alheio → 403, nunca 404. Testes de unidade da matriz
  por papel e de integração do 403 por ULID em cada caso de uso e tela.
- **Sem job nem agendamento** (POSTS-203): nenhuma rotina de prazo de tarefa,
  campanha, briefing ou evento, como no Laravel (teste em
  `tests/unit/planning/no-jobs.test.ts`).
- **Texto longo a 390 px:** título de tarefa, nome de campanha, título e texto
  de briefing, título, local e descrição de evento e o nome do cliente (até
  255 sem espaço) quebram em qualquer ponto (`min-w-0` +
  `[overflow-wrap:anywhere]`); o chip do evento corta (`truncate`) e o link é
  `relative`, como o do post (seção 19). Os e2e conferem `scrollWidth ==
  clientWidth` no quadro (com o menu aberto e o formulário), nas listas de
  campanhas e briefings, nos formulários novos, no Mês (evento no domingo),
  na Semana, na Lista e na página do evento, no celular e no desktop.
- **E2E** (`tests/e2e/tarefas.spec.ts`, `tests/e2e/planejamento.spec.ts`, apoio
  em `tests/e2e/planning-helpers.ts`): cada teste usa um **cliente próprio**
  (nome com sufixo aleatório, depois de "Acme" e "Bonsai") e anos sorteados
  bem no futuro; arrastar com o mouse no desktop e com toques de verdade no
  celular; o teclado no menu "Mover tarefa" (Enter, Espaço, Esc com o foco de
  volta ao puxador); criar campanha (com o fim antes do início recusado),
  editar e abrir o calendário filtrado; registrar briefing e mudar a
  situação (a lista não envia ao mudar); criar evento (término antes do
  início recusado), vê-lo no dia, editar para o dia inteiro e excluir;
  permissões (o criador vê sem criar; quem não alcança o cliente recebe 403);
  o menu com os links e sem "em breve". Tudo conferido também no banco.
  Rodada final: a prioridade escolhida fica e os outros campos voltam vazios
  ao reabrir (depois de criar e de "Cancelar"); o nome acessível de cada
  coluna ("A fazer 1"); o cartão concluído continua com o puxador; o menu
  "Mover tarefa" recusado com a tarefa excluída por fora (foco no botão,
  dentro do diálogo; ao fechar, no alerta do quadro com a recusa); a situação
  do briefing pelo teclado, com o foco no botão e, quando o briefing sai do
  filtro, no retorno do topo. Integração: tarefa para cliente Encerrado
  (POSTS-322), o cascade do cliente e o set null de usuário e post nas
  tarefas (POSTS-100) e o rascunho do cliente recusado pelo ULID.

## 21. Fase B — aprovação e link mágico: como ficou e decisões

Passo D1: envio para aprovação (composer e página do post), revisão interna,
pedido amarrado à versão, link mágico (post e lote) sem login, decisão nas
três saídas, publicação automática ao aprovar, comentários internos × cliente,
lembrete de prazo, os três e-mails e as linhas em `notifications`. As filas
`/painel/aprovacoes` e `/portal/aprovacoes` e as telas do portal ficaram na
seção 22 (passo D2); o painel da agência e o Web Push são do D3; o motor de
publicação, da Fase C (contratos no fim desta seção). Onde mora cada coisa:

- **Código puro** (servidor e navegador): `src/shared/rules/approvals.ts`
  (`APPROVAL_LIMITS`, prazo e validade — `approvalDueAt`,
  `magicLinkExpiresAt` = agora + mín(3 × prazo, 168 h) —, atraso e janela do
  lembrete, motivo de link indisponível, `approvalRoute` (o caminho do envio
  por situação), situação depois da decisão, verbo do e-mail, texto e URL do
  WhatsApp, `APPROVAL_MESSAGES`), `src/shared/schemas/approvals.ts`
  (decisão pelo link e pelo portal, comentário, envio; texto livre passa por
  `cleanMultilineText`/`cleanSingleLineText`: NUL e marcas de direção somem,
  nunca 500) e `src/shared/approvals-view.ts` (o que as telas recebem,
  `APPROVAL_ROUTES`).
- **`src/server/modules/approvals`**: `records.ts` (link por hash, travas,
  pedido pendente da versão, aprovadores = `client_user.role = client_admin`
  + `users.type = client` ativos, equipe = gestor/criador da agência ativos),
  `links.ts` (`issuePostLink`, `issueBatchLink`, `consumeLinkUse`, URL do
  `APP_URL`), `notify.ts` (`MailOutbox` e as três notificações),
  `actions/submit.ts`, `actions/decide.ts`, `actions/comment.ts`,
  `actions/links.ts`, `reminders.ts`, `media.ts` (URL assinada da mídia do
  link), `magic-link.ts` (abrir as telas do link), `comments-view.ts`,
  `queries.ts` (seção "Aprovação" da página do post) e `form-actions.ts`
  (FormData → caso de uso → `ActionResult`). Server Actions finas em
  `src/app/_actions/approvals.ts`.
- **Telas**: `/aprovar/[token]`, `/aprovar/lote/[token]`,
  `/aprovar/not-found.tsx` (404 próprio do link, sem mandar ao login) e o
  route handler `/aprovar/midia/[token]`; na página do post, as seções
  "Aprovação" (pedido pendente, última decisão, envio, links emitidos com
  "Revogar" e "Reemitir") e "Conversa" com o formulário de comentário; no
  composer, o botão "Enviar para aprovação" e o aviso do post aguardando o
  cliente. Componentes em `src/components/approvals/`.
- **Banco**: migração `0003_approvals_pending_unique` — índice único parcial
  `approvals (post_id, post_version) WHERE status = 'pending'` (dois envios
  simultâneos não abrem dois pedidos, APROVACAO-307). **Para o importador
  (Fase D):** no Laravel essa corrida existia, então a produção pode ter dois
  pedidos pendentes da mesma versão do mesmo post, e a carga falharia no
  índice. Antes de inserir `approvals`, o importador agrupa os pendentes por
  `(post_id, post_version)` e importa só o mais recente (`requested_at`,
  depois `id`): os outros nasceram da corrida, não têm decisão, e nenhuma
  tabela aponta para `approvals.id` (links e notificações apontam para o
  post). O `ApprovalStatus` não tem um caso para "pedido substituído" e o
  check da coluna não aceita outro valor, por isso eles não entram; o
  relatório da importação diz quantos foram deixados de fora e de quais
  posts (feito no passo D4a, seção 31). `notifications.type`
  guarda o nome curto (`PostAwaitingApproval`, `ApprovalDeadlineApproaching`,
  `ApprovalDecided`); `LARAVEL_NOTIFICATION_CLASSES` mapeia a classe PHP para
  o importador; as datas de `notifications.data` (`prazo`) saem no formato do
  `toIso8601String()` do Laravel (`toLaravelIso8601`:
  `2026-03-12T15:00:00+00:00`), o mesmo das linhas importadas.

### Envio

- **Caminho por situação** (`approvalRoute`, o mesmo em todo canal):
  rascunho e "Ajustes solicitados" vão ao cliente (`awaiting_client`) ou,
  com `internal_review_required`, para "Em revisão interna" — sem pedido, sem
  e-mail, sem mexer em `approval_status` (APROVACAO-049, APROVACAO-337); "Em
  revisão interna" vai ao cliente; "Aguardando cliente" reenvia; reprovado
  passa por rascunho (`rejected → draft → …`, APROVACAO-209); aprovado,
  agendado e "Falhou" são recusados com o que fazer (no Laravel, o primeiro
  reabria a aprovação com `approved_version` velho, APROVACAO-303, e os
  outros davam 500, POSTS-224). A fila do Laravel ignorava a revisão interna
  (APROVACAO-308); aqui não.
- **Pedido**: o pendente da versão atual é reaproveitado (reenvio: links
  novos e e-mails de novo, os antigos continuam valendo); se o prazo já tinha
  vencido, o prazo é renovado e `reminded_at` volta a nulo (no Laravel o
  e-mail novo dizia "responda até {data passada}", APROVACAO-287). Sem
  pendente, as transições pela máquina de estados (a última grava
  `approval_status = pending`) e o pedido com prazo do cliente (48 h sem
  configuração). Um link por aprovador, com o e-mail dele.
- **Sem aprovador**: pela página do post sai um link avulso, mostrado ali
  para copiar ou mandar por WhatsApp ("ficar em silêncio seria o pior
  desfecho"); pelo **composer** o pedido abre sem link avulso — o endereço se
  perderia no redirecionamento — e o aviso aponta "Gerar link" da seção
  "Aprovação" (no Laravel apontava para a fila, onde o link não existia mais,
  APROVACAO-198).
- **E-mail que não saiu** (B-14): o resultado do envio conta os e-mails que
  entraram na fila (`emails`, contados no `flush` depois do commit) e os que
  não entraram (`emailsFailed`, Redis fora do ar). Com algum que não entrou,
  a página do post e a fila dizem "Pedido aberto, mas o e-mail para o
  aprovador não saiu agora: um serviço interno está fora do ar. Os links já
  valem e estão abaixo: copie ou mande por WhatsApp, ou use "Reemitir" em
  alguns minutos para o e-mail sair de novo." ("Links novos emitidos, mas…"
  no reenvio), e o composer leva à página do post com o aviso
  `?aviso=enviado-sem-email`, que aponta "Links enviados", na seção
  "Aprovação". Antes a tela dizia "N e-mail(s) a caminho" com nada na fila,
  e a agência achava que o aprovador tinha recebido o pedido. O "Reemitir"
  diz o mesmo quando o e-mail do link novo não sai.
- **O envio invalida o composer aberto** (B-08): todo envio ao cliente grava
  a linha do post — as transições já gravam; o reenvio da mesma versão e o
  pedido aberto para um post que já aguardava o cliente gravam só para o
  `lock_version` subir (seção 18). Um composer aberto antes do envio recebe
  409 no salvamento seguinte, em vez de criar a versão seguinte e tornar
  obsoletos os links que acabaram de sair.
- **Versão e situação da tela** (`assertSameAsScreen`): a página do post e a
  fila mandam a versão e a situação que mostram; diferente do gravado → 409
  sem enviar. A frase da versão não culpa ninguém, como a do composer
  (VS-03, seção 18): "Este post mudou depois que esta tela abriu (agora está
  na versão N). Atualize a página para ver a versão atual antes de enviar."
  (`APPROVAL_MESSAGES.screenVersionChanged`). Antes dizia "alterado em outra
  janela ou por outra pessoa", e a causa podia ser esta mesma aba (editou o
  post no composer e voltou pelo histórico do navegador à página do post).
- **Composer** (`saveAndSubmitForApproval`): salvar e enviar **numa
  transação só** — trava o post, confere `approvals.request` e a situação que
  a tela mostrava (`expectedStatus`, validada pelo Zod com
  `composerSubmitSchema`/`expectedStatusField`: só um valor de `PostStatus`;
  outro valor, até com NUL, vale como ausente, como na página do post; um
  segundo clique ou uma aba antiga recebe 409), salva (`savePostDraftInTransaction`), trava de novo e chama
  `submitLockedPost` (que roda `assertPostReadyForApproval`). Recusado por
  bloqueio, papel ou situação, nada é gravado (no Laravel o conteúdo já tinha
  sido salvo quando a transição falhava, POSTS-224). Os irmãos de contas
  extras nascem rascunho e só o principal vai ao cliente, como no Laravel
  (POSTS-306). Na tela: o botão fica indisponível sem sair da ordem do Tab
  com bloqueio, salvamento parado ou para o criador (a nota diz por quê); o
  clique que chega com um salvamento em andamento espera a resposta dele e
  sai com a versão que ele gravou (montado à mão, não por `requestSubmit`: a
  versão da resposta do "Salvar rascunho" só chega ao campo oculto numa
  renderização posterior); o duplo clique envia uma vez só; a recusa aparece
  junto dos botões com a lista do que falta. Sucesso → página do post com o
  aviso pela URL (`?aviso=enviado-cliente&emails=N`, `pedido-sem-aprovador`
  ou `enviado-revisao-interna`; só a chave e o número, o texto sai do
  servidor).
- **Página do post** (`submitPostForApproval`): rótulo do botão conforme o
  caminho ("Enviar para revisão interna", "Enviar ao cliente", "Reenviar
  link", "Gerar link", "Enviar para aprovação"); o retorno mostra os links
  emitidos (`IssuedLinks`: campo só leitura que seleciona ao focar — handler
  registrado, a CSP não roda inline —, "Copiar" e "WhatsApp" com o texto do
  próprio post, APROVACAO-199). A lista "Links enviados" mostra
  destinatário, validade, usos e situação de cada link (sem o token); ela só
  é **lida** para quem gere os links (ApprovalLinkPolicy `view`, AUTH-136),
  como na fila: o painel inteiro vai ao componente cliente, e antes o
  criador, que não vê a lista, recebia destinatário, datas e usos no payload
  do navegador (B-04). A lista vem com "Revogar" (link válido; diálogo de
  confirmação; policy `revoke`; o retorno vai para o alerta do topo, que
  recebe o foco, porque o botão some) e "Reemitir" (link da versão atual com
  pedido pendente dessa versão, também já revogado; diálogo de confirmação;
  policy `update`; `reissueApprovalLink`): antes de emitir, revoga o link da
  linha **e todos os outros que ainda valem para o mesmo destinatário** no
  post e na versão atual (e-mail igual sem diferenciar maiúsculas; link só
  com nome, sem e-mail, o mesmo nome entre os links sem e-mail; sem
  destinatário, os links avulsos do post; no lote, os do cliente). Reemitir
  pela linha de um link já revogado, ou duas reemissões simultâneas do mesmo
  link (duas abas, uma esperando a outra na trava do post), deixa **um**
  link válido para a pessoa, e o diálogo ("Os links desta pessoa para este
  post deixam de valer, inclusive um mais novo que ainda esteja valendo") e
  o retorno ("os links anteriores desta pessoa para este post deixaram de
  valer") dizem o que acontece; antes só o link da linha era revogado e a
  reemissão pela linha antiga deixava dois válidos. Link com e-mail de quem
  **não é mais aprovador** do cliente não é reemitido (VS-02, junto do B-01
  em "Decisões registradas"): a linha mostra "Não é mais aprovador deste
  cliente" no lugar do botão, e a recusa do servidor (409) cobre a remoção
  que chega com a tela aberta. O link novo vai ao mesmo destinatário, por
  e-mail quando o link tem e-mail (o diálogo diz isso: "O novo vai por
  e-mail para ela e também aparece aqui…"; sem e-mail, só aparece na tela),
  e aparece **na própria linha** (`IssuedLinks`) para copiar ou mandar por
  WhatsApp; o foco volta ao "Reemitir", que continua na tela, e o retorno é
  estado da linha (a tela relida acrescenta o link novo sem apagá-lo); sem
  conexão, a linha diz "Sem conexão com o servidor: não deu para confirmar
  se o link foi reemitido…", sem afirmar que nada mudou. Reemitir um link de
  **lote** (sem post; nenhuma tela lista link de lote ainda) revoga os links
  de lote da pessoa (ou os avulsos de lote) no cliente inteiro, e o retorno
  diz isso: "Link de lote novo emitido; os links de lote anteriores desta
  pessoa neste cliente deixaram de valer..." (ou a versão avulsa), nunca
  "deste post" (B-13); os diálogos de confirmação do lote ficam para quando
  a fila oferecer o lote. No Laravel não havia nenhum dos dois
  (APROVACAO-034). O token em claro só existe no e-mail e nesses retornos.
  Texto com dado do usuário (quem pediu, quem decidiu, a nota, o
  destinatário, o autor e o texto dos comentários) quebra em qualquer ponto:
  a 390 px e no desktop a página não ganha rolagem lateral (o "enviado por
  {nome}" do pedido pendente alargava a página e, no celular, sobrepunha
  "Links enviados"; e2e com textos de 120 a 410 caracteres sem espaço).

### Link mágico

- **Token**: 64 letras e dígitos (`generateToken`), SHA-256 em hex na
  coluna `token`; formato inválido nem consulta o banco (404).
- **Abrir** (`openMagicLinkPost`/`openMagicLinkBatch`): conta uma das 10
  requisições por hora do IP (`RATE_LIMITS.magicLink`, chave própria, janela
  deslizante em Redis; no Laravel o contador era o mesmo do login e do
  convite, APROVACAO-282), resolve o link sem olhar a sessão (logado em outro
  cliente abre normalmente, APROVACAO-281) e monta
  `clientRestrictedContext(link.client_id)`. Indisponível → tela 200 com o
  motivo e "Peça um link novo à equipe…", **sem** contar uso; disponível →
  `consumeLinkUse` (`used_count + 1` com a condição `used_count < max_uses`
  numa instrução, APROVACAO-304); link de post único em
  `/aprovar/lote/{token}` ou de lote em `/aprovar/{token}` → 404. A página
  não pode responder 429 (App Router): o limite estourado vira a tela "Muitas
  tentativas em pouco tempo", falando em "até uma hora", sem botão para o
  login (APROVACAO-322). Título absoluto "{tela} — {cliente, senão agência}",
  `noindex`.
- **Motivo, nesta ordem**: versão antiga → revogado → vencido (`expires_at
  <= agora`, nunca motivo em branco, APROVACAO-306) → esgotado. A versão
  antiga vem antes de "revogado" porque editar um aprovado revoga os links, e
  "revogado pela agência" soava como ação contra o cliente (APROVACAO-334).
- **Mídia e logo** (`/aprovar/midia/<assinatura>`): HMAC (`signPayload`,
  propósito `approval-media`, 2 h) com o **ULID** do link, o asset e a
  variante (o corpo da assinatura é JSON em base64url, legível por quem tem
  a URL: o id inteiro do link revelaria o contador de links de todos os
  clientes; o teste decodifica a URL e confere). Para a mídia, o handler
  confere a cada pedido o link (revogado → 404, vencido → 410), que o
  cliente do link não foi arquivado (→ 404, a mesma resposta da logo e da
  tela; antes a URL já entregue servia a mídia por até 2 h depois do
  arquivamento), que o asset é do cliente do link e, no link de um post, que
  o post existe e continua na versão do link (editado em "Aguardando
  cliente", o que não revoga o link, ou excluído → 410: a URL já entregue
  não serve a mídia de uma versão que morreu). No link de lote, a mídia tem
  de ser de um post do cliente que ainda aguarda o cliente (a tela do lote
  só mostra esses): decidido, retirado ou excluído → 410. **Vídeo sem quadro
  de capa** (B-12, TELAS-429): a tela só recebe URL assinada da variante que
  a rota serve (o derivado; sem ele, o original só de imagem, a regra de
  `resolveApprovalMedia`); o vídeo processando ou com falha vem com
  `thumbUrl`/`previewUrl` nulos e o texto da reserva ("Processando…" ou "Sem
  miniatura", como a fila e a biblioteca). A tira do carrossel e a capa do
  lote mostram a reserva (com o símbolo de play no vídeo; a capa do lote não
  marcava vídeo nem no Laravel); antes a URL era assinada, a rota respondia
  404 e as duas saíam com o ícone de imagem quebrada. **Imagem que não
  chega** (T-01): a prévia principal, a tira e a capa do lote também mostram
  a reserva ("Prévia indisponível" ou "Sem miniatura") quando a URL existe
  mas a imagem falha (o derivado sumiu do disco: a rota responde 404). Só o
  `onError` não bastava: a imagem vem no HTML do servidor, a resposta 404
  costuma chegar antes do JavaScript, e o React, ainda sem ouvir o evento
  `error`, o perdia — as três imagens do carrossel e as capas do lote
  ficavam quebradas. `useImageFallback`
  (`src/components/ui/image-fallback.ts`) confere no `ref`, na montagem, se
  a imagem já terminou quebrada (`complete` com `naturalWidth` 0, como o
  `next/image`); o que falha depois chega pelo `onError`, e não há intervalo
  entre os dois (o `ref` roda no commit que liga o elemento). A imagem
  `loading="lazy"` que o navegador ainda não pediu tem `complete` falso
  (conferido no Chromium) e não vira reserva. Um teste unitário exige que
  todo `<img>` com `onError` em `src/components` e `src/app` use esse `ref`.
  A logo confere só o link e o cliente (não arquivado) e aparece também na
  tela "Link indisponível" (antes ela quebrava no link revogado ou vencido).
  Entrega só miniatura/preview (ou o original de imagem), `Cache-Control:
  private, max-age=600`, `nosniff`, `X-Robots-Tag`. No Laravel as imagens do
  link exigiam sessão e não carregavam (MIDIA-270).
- **Tela do post**: mídia primeiro, legenda, data, formato e prazo;
  "Aprovar" de um toque; "Solicitar ajustes" e "Reprovar" são `<details
  name="decisao">` — um aberto por vez também sem JavaScript (no Laravel o
  Alpine não carregava e os dois ficavam sempre abertos, APROVACAO-112).
  Cada formulário é Server Action (sem sessão para o visitante, sem 419). A
  decisão **não relê a página** (cada leitura conta um uso e uma requisição
  da hora): o estado decidido e a conversa saem do retorno da ação; a
  mensagem de sucesso recebe o foco. No erro, a mensagem aparece junto do
  campo e do botão e o que foi digitado fica (os rascunhos de nota e nome
  vivem acima do formulário; no Laravel a nota voltava vazia, APROVACAO-079).
  Link indisponível na hora de decidir → status 410 com "{motivo} Peça um
  link novo à equipe…" junto do botão. Falha de rede: `ConnectionBoundary`
  troca só o formulário pelo aviso "Sem conexão com o servidor…" (que não
  afirma que nada mudou) com "Tentar de novo", e os rascunhos voltam.
- **Tela do lote**: posts aguardando o cliente por `scheduled_at ASC NULLS
  FIRST` (como o MySQL, APROVACAO-295), "Aprovar este" tira o cartão sem
  recarregar. As mídias de todos os posts saem de **uma consulta só** (antes,
  uma por post; o Laravel carregava com `with()`, B-11), e só a capa de cada
  cartão ganha URL assinada. **Versão do cartão** (B-10): o link de lote não
  é preso à versão (o de post é, pelo `bound_version`), então "Aprovar este"
  manda a versão que o cartão mostra (`expectedVersion`) e a decisão a confere
  com o post travado: se a equipe editou e reenviou o post com a tela aberta,
  a decisão é recusada (409, nada gravado) com "Este post foi alterado depois
  que a tela abriu (agora está na versão N) e não foi aprovado. Atualize a
  página para ver a versão nova antes de aprovar." — a mesma regra do
  portal (seção 22); sem a versão no pedido, também recusa. No Laravel o
  lote não conferia (APROVACAO-037 trata só da versão do pedido), mas lá
  nada emitia link de lote. A contagem "{n} aguardando você" fica só abaixo do título e se
  atualiza; o subtítulo do cabeçalho é "Aprovação de conteúdo" (no
  cabeçalho, renderizado pelo servidor, a contagem ficava com o número da
  abertura e a tela mostrava dois números, APROVACAO-312).
- **Ações lado a lado × empilhadas** (TELAS-184): "Solicitar ajustes" e
  "Reprovar" ficam empilhados em largura total, não lado a lado como no
  Laravel: cada `<details>` abre o formulário logo abaixo do próprio botão, e
  numa coluna de meia largura a 390 px a área de texto ficaria espremida.
- **Logo do cabeçalho com 36 px** (TELAS-029, decisão do passo E2 da
  revisão): o quadrado da logo (ou da inicial na cor do cliente) tem 36 px
  (`size-9`, `object-contain`, `alt` vazio porque o nome do cliente vem logo
  ao lado), não os 32 px do Laravel: é o mesmo tamanho do cabeçalho do
  portal, e a diferença não muda nada para quem aprova. Fica assim.

### Decisão

- **Travas, nesta ordem, em todo o módulo**: post (`FOR UPDATE`) → link
  (`FOR UPDATE`, motivo conferido de novo) → pedido pendente da versão atual
  (`FOR UPDATE`). A decisão segue essa ordem; a edição trava o post antes de
  revogar links; o envio trava o post antes do pedido e dos links novos; o
  **lembrete** lê o candidato sem trava e, na transação, trava o post e só
  então o pedido, conferindo tudo de novo; a **reemissão** carrega o link sem
  trava, autoriza, trava o post, lê os aprovadores com `FOR SHARE` (a ordem
  da revogação por perda de acesso, em "Decisões registradas") e só então
  trava o link (e revoga os outros links da pessoa com o post já travado; o link de lote, sem post, usa antes uma
  trava consultiva por cliente, `approval-batch-links:{id}`). (Antes o lembrete travava
  o pedido e, pela chave estrangeira do link novo, esperava o post, e a
  reemissão travava o link e depois o post: com a decisão no meio, o Postgres
  abortava uma das duas com impasse — a do cliente via a mensagem genérica de
  erro, ou o lembrete parava e os outros pedidos da hora ficavam sem aviso.)
  Não há retentativa automática de `40P01`/`40001` no `withTransaction`: com
  a ordem única não há ciclo, e repetir uma transação com efeitos em memória
  (a `MailOutbox`) pediria refazer o caso de uso inteiro. **Decisão final
  (Fase E):** mantida, com a ordem conferida nos caminhos que vieram depois
  dela. (1) A exclusão LGPD (`eraseClient`) travava o cliente
  (`FOR UPDATE`) e depois apagava os filhos; um caso de uso do mesmo cliente
  que já tinha travado o post e inseria um filho (o `INSERT` em `approvals`
  pede `FOR KEY SHARE` no cliente pela chave estrangeira) fechava o ciclo —
  impasse provado no "Enviar para aprovação" ao mesmo tempo. Agora ela trava
  primeiro, por id, as linhas do cliente nas tabelas filhas
  (`CLIENT_ROWS_LOCK_ORDER`: posts, links e pedidos de aprovação, contas,
  conexões de nuvem, pastas, mídias, tarefas, briefings, campanhas, eventos,
  pedidos de relatório, configurações) e só depois o cliente: o mesmo
  sentido dos casos de uso (post antes do cliente), e o envio que chega
  depois recebe "não existe" (`tests/integration/lgpd/erase-lock-order.test.ts`).
  (2) O `posts:after-restore` (§32) pega a trava consultiva do último
  proprietário (`OWNER_GUARD_LOCK`, a mesma do "Mudar papel" e do
  "Desativar") antes de tudo e segue pessoas → papéis → vínculos → links →
  convites → contas → sessões; antes, ele travava o link e depois a pessoa,
  e o "Remover acesso" e o "Mudar papel" do mesmo aprovador faziam o inverso
  (`tests/integration/cli/restore-guard-lock-order.test.ts`). (3) A
  exportação LGPD só lê (a trava de chave do cliente dura uma consulta) e o
  importador roda num banco vazio com o site parado, atrás da trava
  consultiva dele: nenhum dos dois entra em ciclo. Risco residual
  registrado: uma tabela filha nova fora do `CLIENT_ROWS_LOCK_ORDER` volta a
  abrir o ciclo com a exclusão; o impasse, se vier, aborta só uma das
  transações (a pessoa vê o erro genérico e repete), sem dado pela metade.
  Os testes
  `tests/integration/approvals/lock-order.test.ts` enfileiram as transações
  numa ordem exata (uma conexão à parte segura uma trava;
  `waitForLockWaiters` espera os casos de uso pararem nela) e falham com o
  impasse no código antigo. A gravação da decisão é `UPDATE … WHERE status =
  'pending'` conferindo a linha devolvida; a segunda decisão (outro
  aprovador, duplo clique, link + portal) recebe "Este post já foi
  decidido."/"Este post não está aguardando decisão.", nunca o texto da
  máquina de estados (APROVACAO-307, APROVACAO-086).
- **Cliente arquivado**: a tela do link já respondia 404; a decisão pelo link
  também (conferido antes e de novo com o post travado), com o texto da
  página 404 do link (`APPROVAL_MESSAGES.magicLinkGone`), sem gravar nem
  avisar ninguém — como o envio, o lembrete e a reemissão, que recusam esse
  cliente.
- `applyDecision`: valida (decisão, pendente, nota obrigatória para ajustes e
  reprovação, versão da tela), grava quem/como/quando, transforma a nota em
  comentário visível ao cliente (`guest_name` só sem usuário), transiciona o
  post (`approval_status`, `approved_version` ao aprovar), agenda se o
  cliente pediu publicação automática (sem data → agora, no minuto), audita
  o post e avisa a equipe. Link: decisor = nome digitado, senão o destinatário
  do link, senão "Cliente"; conta um uso. Portal (`decideFromPortal`): canal
  `portal`, usuário logado, `approvals.decide` no cliente.
- **Notificações**: a linha em `notifications` (forma do Laravel, com
  `post_ulid` também em `prazo_de_aprovacao`) é gravada na transação; o
  e-mail vai para a fila `mail` **depois do commit** (`MailOutbox.flush`):
  decisão desfeita não manda e-mail (adaptação 1 da paridade). Os e-mails e
  avisos saem juntos (`enqueueMany`, seção 6), e o resultado decide a
  mensagem (B-14): pelo link, "A sua resposta ficou registrada, mas não
  conseguimos avisar a equipe por e-mail agora: ela vê a resposta ao abrir a
  fila de aprovação. Se for urgente, avise a equipe por outro canal." (sem
  detalhe técnico, é a tela do cliente); pelo portal e pela fila, "Decisão
  registrada, mas não conseguimos avisar a equipe por e-mail agora…", em vez
  de "A equipe foi avisada.".

### Comentários, lembrete e e-mails

- `createPostComment`: `view` do post e `CommentPolicy.create` explícitos;
  "Interno" só com `comments.internal` — marcado por quem não tem, grava
  comentário normal sem erro (APROVACAO-104). `visibleComments` (link e
  e-mails): só não internos, sem excluídos, do mais novo para o mais antigo.
  **A marca "Interno" sobrevive ao erro** (APROVACAO-103): o React 19 recria
  os campos não controlados de um `<form action>` depois de cada envio, e a
  caixa voltava desmarcada depois de "Escreva o comentário antes de enviar.";
  o texto corrigido saía público, para o cliente, na conversa do link. A
  Server Action devolve a marca em `values.internal` e o formulário a repõe
  em `defaultChecked` (como o texto, em `defaultValue`); com JavaScript, a
  marca vive fora do formulário (o `defaultChecked` a acompanha), e na fila
  ela é uma para a fila inteira (seção 22, TELAS-129). Depois de gravar, a
  caixa volta desmarcada (decisão de APROVACAO-206). E2e: marcar, enviar
  vazio, escrever, enviar → `is_internal = true` e fora do link.
- **Sem conexão** ("Comentar", "Enviar para aprovação" e "Revogar" da página
  do post; o "Comentar" também na fila e no "Post para revisão"): a regra da
  seção 15 ("Sem conexão nos formulários"). O comentário volta montado com o
  texto e a marca, e "Sem conexão com o servidor: não deu para confirmar se o
  comentário foi enviado. O texto continua no campo: confira a conexão e
  envie de novo; se ele já aparecer na conversa depois de atualizar a
  página, não precisa reenviar." junto do botão, com o foco; o envio diz que
  não deu para confirmar se o post foi enviado e manda atualizar a página
  (um segundo envio que já tinha chegado recebe o 409 da situação); o
  "Revogar" diz o mesmo no alerta do topo. Antes os três derrubavam a página
  no "Erro 500 … O ocorrido foi registrado" (e2e `aprovacao.spec.ts`, "página
  do post sem conexão…"). Com a resposta inesperada do servidor (502 em HTML,
  B-21), o aviso diz que o servidor não respondeu direito e pede para
  aguardar alguns instantes (e2e "resposta inesperada do servidor…").
- **Lembrete** (`remindPendingApprovals`, job `RemindPendingApprovals`,
  agendador `lembrar-aprovacoes` `0 * * * *` com `{ hours: 24 }` validado por
  Zod): pedidos pendentes não lembrados com prazo nas próximas 24 h; cada um
  relido numa transação que trava o post e depois o pedido (a ordem do
  módulo, acima) e confere de novo situação, `reminded_at`, prazo na janela
  (um reenvio pode tê-lo renovado) e versão; post excluído, cliente arquivado
  e pedido de versão antiga são pulados **sem** marcar (no Laravel o cliente
  arquivado derrubava o comando, APROVACAO-293); link novo por aprovador
  (`created_by` nulo) e o e-mail; marca `reminded_at` também sem aprovador.
  Duas execuções simultâneas lembram uma vez só; a falha num pedido desfaz só
  ele, vai para o log (sem a consulta, que traz e-mail e hash do token) e não
  impede os outros daquela hora.
- **E-mails** (`approval-requested`, `approval-deadline`,
  `approval-decided`): assuntos e textos do Laravel, com três correções: o
  rodapé do pedido mostra a validade real do link (não o prazo) e diz que a
  equipe envia um link novo se o post mudar (APROVACAO-196); o lembrete pede
  para falar com a equipe em vez de "responda este e-mail" (o remetente é
  "não responda", APROVACAO-197); legenda e nota entram como texto literal com
  as quebras (`MailUserText`), sem Markdown (APROVACAO-319), e as linhas do
  template não se juntam (APROVACAO-336). Os dois com link são sensíveis: o
  job some do Redis ao terminar e o payload nunca vai para log
  (APROVACAO-318). Os dados do e-mail são montados no envio (nome do
  cliente, legenda, prazo), então cliente arquivado depois não derruba a
  entrega.

### Decisões registradas

- **White-label nas telas do link** (APROVACAO-069): como no Laravel, a cor
  do cliente pinta só o quadrado da inicial (sem logo); os botões ficam na
  paleta do sistema, que tem contraste garantido. O portal segue a mesma
  regra, e a letra da inicial é branca ou preta pelo contraste (seção 22).
- **Quem perde o acesso perde o link mágico** (APROVACAO-329; **divergência
  de segurança do Laravel**, que nunca conferia `recipient_email`; antes a
  decisão aqui era "mantém", B-01): "Remover acesso" revoga, na mesma
  transação, os links ainda válidos (post e lote) do e-mail da pessoa
  **naquele cliente** (os de outro cliente continuam); "Mudar papel" de
  aprovador para visualizador revoga os do e-mail em todos os clientes
  vinculados; desativar revoga os do e-mail em todos os clientes (só equipe
  da agência é desativada; o link só vai a aprovadores do cliente, então isso
  só alcança dado importado). E-mail comparado sem diferenciar maiúsculas
  (`revokeValidLinksOfEmail`). O link revogado mostra "Link indisponível"
  ("Este link foi revogado pela agência.") e a decisão recebe 410. Os textos
  da tela (diálogo e retorno de "Remover acesso", retorno de "Mudar papel")
  dizem que os links enviados à pessoa deixam de valer (seção 16). Motivo da
  mudança: para um aprovador, "Remover acesso" e "Mudar papel" são as únicas
  saídas pela tela (usuário do cliente não é desativado), não há lista dos
  links de uma pessoa para revogar à mão, e a tela prometia que a pessoa
  perdia o acesso enquanto ela continuava decidindo pelo link do e-mail (com
  publicação automática, o post ia para Agendado). **A reemissão também
  segue a regra** (VS-02): "Reemitir" de um link com `recipient_email` que
  não está entre os aprovadores atuais do cliente (`approversOf(...,
  { forLinks: true })`, e-mail sem diferenciar maiúsculas,
  `recipientStillApproves`) é recusado com 409, sem gravar nada (nem link,
  nem revogação, nem notificação, nem e-mail): "Esta pessoa não é mais
  aprovadora deste cliente, então o link não foi reemitido. Para pedir a
  aprovação a outra pessoa, envie o post para aprovação de novo." (no lote,
  "o link de lote… envie os posts…"). Antes a reemissão pela linha revogada
  de quem saiu emitia um link válido para o e-mail dele, sem e-mail mas na
  tela, para copiar ou mandar por WhatsApp, com o retorno normal: a agência
  podia devolver, sem saber, o poder de decidir o post a quem acabou de
  perder o acesso. A página do post e o painel da fila não oferecem
  "Reemitir" nessa linha (`toLinkRows` recebe os e-mails dos aprovadores;
  `notApproverNote`: "Não é mais aprovador deste cliente"), e o diálogo dos
  demais diz que o novo vai por e-mail (a tela já sabe que a pessoa
  aprova). Link sem destinatário (avulso, copiado ou WhatsApp genérico) e
  link só com nome não dependem de aprovador (não há e-mail a conferir).
  **Link só com nome** (LT-01): só vem de dado importado do Laravel (o
  envio, o lembrete e o "Gerar link" emitem com e-mail e nome, ou sem
  nenhum dos dois) e é de uma pessoa, como o diálogo dele diz ("Os links
  desta pessoa para este post deixam de valer… Este link não tem e-mail: o
  novo aparece aqui…"). "Desta pessoa", sem e-mail, é o mesmo nome, igual
  letra por letra, entre os links sem e-mail do mesmo post e versão (no
  lote, os links de lote do cliente): nome não identifica ninguém com
  certeza, então não alcança o link com e-mail de quem tem o mesmo nome nem
  "ana" por "Ana"; como o link novo copia o nome, o de uma reemissão
  anterior cai junto. O link novo leva o mesmo nome (`issuePostLink` e
  `issueBatchLink` aceitam destinatário com nome e sem e-mail) e o retorno é
  o de pessoa ("Link novo emitido; os links anteriores desta pessoa para
  este post deixaram de valer…"; no lote, "…desta pessoa neste cliente…").
  Antes o link novo saía sem nome, como avulso, e o retorno dizia "os links
  avulsos anteriores deste post deixaram de valer", que era falso: o avulso
  de verdade continuava valendo (ficavam dois avulsos válidos) e um
  "Reemitir" seguinte, no link novo, revogava todos os avulsos do post
  (`pages-actions.test.ts`: "reemitir link só com nome…" e "reemitir link
  de lote só com nome…"). Voltar a aprovador ("Mudar
  papel") devolve o botão e a reemissão (`access-revocation.test.ts`:
  "Reemitir" depois de "Remover acesso" e de "Mudar papel"; e2e
  `aprovacao.spec.ts`: "Reemitir" na linha de quem não é mais aprovador).
  **Ordem
  das travas com a revogação:** quem emite link para aprovadores (envio,
  lembrete e reemissão) lê os aprovadores com `FOR SHARE` no vínculo e no
  usuário (`approversOf(..., { forLinks: true })`) **antes** de travar ou
  gravar links (no "Enviar para aprovação" do composer, antes do salvamento,
  que revoga os links da versão anterior), e a remoção, a troca de papel e a desativação gravam o
  vínculo ou o usuário antes de revogar os links: quem chega depois espera
  no vínculo, sem segurar link. A reemissão lia os aprovadores só depois de
  travar o link da linha, e "Remover acesso" da mesma pessoa ao mesmo tempo
  formava um ciclo (cada uma segurando o que a outra esperava; o Postgres
  abortava uma com 40P01 e quem clicou via o erro genérico), e o mesmo
  acontecia com o composer num post aprovado (o salvamento revogava os links
  e o envio esperava o vínculo); agora a ordem da reemissão é post (ou a
  trava do lote) → aprovadores → link → pedido, e a do composer, post →
  aprovadores → salvamento → envio
  (`tests/integration/approvals/access-revocation.test.ts`: "remoção durante
  a reemissão do link da mesma pessoa…" e "remoção durante o "Enviar para
  aprovação" do composer…").
- **Pedido da versão antiga** (APROVACAO-192): continua `pending`, como no
  Laravel (o histórico fica), mas o lembrete o pula; a fila e o "Seu
  painel" (seção 22) consideram só o pedido de `post_version =
  current_version`, e o painel da agência (D3) fará o mesmo.
- **Edição de post aguardando o cliente** (POSTS-308): o composer avisa que
  alterar invalida os links já enviados; o reenvio é o botão.
- **"Aprovar todos"** (`approveAllPending`): cada post na própria transação;
  erro de domínio pula o post sem interromper (no Laravel interrompia,
  APROVACAO-203).
- **Reenviar depois de "Ajustes solicitados" sem editar** (APROVACAO-288):
  como no Laravel, abre um pedido novo da mesma versão, e os links dessa
  versão ainda válidos voltam a decidir (somando usos); o reenvio também
  emite links novos. O conteúdo é o mesmo que o cliente já viu: revogar os
  antigos não protegeria nada e o faria esperar outro e-mail.
- **Prazo só informativo** (APROVACAO-326): nenhum job age no prazo vencido;
  o pedido continua pendente e a decisão é aceita pelo link (até a validade
  dele) e pelo portal. A página do post marca "prazo vencido"; a tela do link
  mostra o prazo sem destaque, como no Laravel.
- **Status do cliente** (APROVACAO-330): Pausado e Encerrado não mudam nada
  neste fluxo, e `notify_channels` não é lido, como no Laravel; só o cliente
  arquivado (soft delete) é recusado.
- **Auditoria do post** (APROVACAO-332): o envio pela página do post e pela
  fila e a decisão gravam uma linha `updated` com todas as colunas auditáveis
  que mudaram (no Laravel, uma por `save()`: o reenvio depois de ajustes e a
  aprovação com publicação automática davam duas). O **"Enviar para
  aprovação" do composer** com conteúdo alterado grava **duas**, como no
  Laravel (`PostComposer::sendForApproval`: `persist()` e depois o envio):
  a do salvamento (`updatePostRecord`: legenda, data etc. e
  `current_version`) e a do envio (`submitLockedPost`: `status`, e
  `approval_status` se mudou), na mesma transação; sem mudança de conteúdo,
  só a do envio. Decisão mantida de propósito (B-16): as duas linhas contam
  o que aconteceu (o conteúdo mudou, depois a situação) e casam com as
  importadas do Laravel; teste em `parity.test.ts`. O causador é quem está
  logado; pela decisão por link, nenhum (quem decidiu fica em
  `approvals.decided_by_name`/`decided_via`).

### Contratos para os próximos passos

- **D2 (filas e portal)**: feito (seção 22). Os casos de uso daqui
  ganharam o que a fila pedia: `decideFromPortal` confere a versão da tela
  (`expectedVersion`) e o cliente arquivado, `approveAllPending(ctx, {
  clientUlid?, items? }, now)` aprova só os itens `ulid:versão` da tela e
  devolve `{ approved, skipped, message }`, e `createPostComment` recusa com
  404 o comentário do cliente em rascunho ou revisão interna. Continuam
  valendo `submitPostForApproval`, `revokeApprovalLink`/`reissueApprovalLink`
  (Server Actions `revogarLink`/`reemitirLink`), `issueBatchLink` (sem tela
  que o chame, como no Laravel), `visibleComments` e os componentes
  `IssuedLinks`, `Conversation` e `PostCommentForm`.
- **D3 (painel e push)**: feito (seção 23). "Aguardando cliente" conta os
  posts nessa situação (como no Laravel, inclusive o devolvido ao cliente sem
  pedido aberto); "Vence em 24h" e o prazo em "Travado com o cliente"
  consideram só o pedido pendente da versão atual (B-17); `notifyApprovalRequested`
  e `notifyDecision` (`notify.ts`) mandam o push pelo mesmo `MailOutbox` dos
  e-mails, junto da linha em `notifications`.
- **Fase C (motor)**: aprovar grava `approved_version = current_version`; com
  publicação automática o post já vai para "Agendado"; o despachante usa
  `postScopes.due` (aprovado e agendado vencidos) e pula o post em que
  `isApprovedVersionCurrent` é falso (versão atual ≠ aprovada, com
  aprovação exigida). Nenhuma chamada à Meta neste passo.

### Testes

- Unitários: `tests/unit/approvals/approval-rules.test.ts` (validade, prazo
  e janela no fuso, motivos e precedência, caminho do envio, WhatsApp,
  schemas), `tests/unit/mail/templates.test.ts` (os três e-mails),
  `tests/unit/shared/panel-notices.test.ts` (aviso do envio),
  `tests/unit/posts/composer-ui.test.tsx` (botão, notas e aviso do post
  aguardando o cliente) e `tests/unit/ui/image-fallback.test.ts` (imagem
  quebrada na montagem e a regra do `ref` em todo `<img>` com `onError`,
  T-01).
- Integração (Postgres e Redis reais): `tests/integration/approvals/`
  `submit.test.ts` (envio, revisão interna, reenvio, simultâneos, índice
  parcial, criador, bloqueios, situação da tela, irmãos, fila de e-mail sem
  token em log), `magic-link.test.ts` (abrir, mídia assinada, motivos, usos
  simultâneos, limite por IP, decisões, link + portal simultâneos, duplo
  envio, publicação automática, isolamento, 410, edição com o link aberto,
  NUL, mídia por ULID e 410 da versão antiga, cliente arquivado — na tela,
  na decisão e na mídia —, mídia do lote só de post que aguarda o cliente),
  `reminders.test.ts`, `links-comments.test.ts` (aprovar todos, comentários,
  revogar, reemitir — pela linha já revogada, duas simultâneas, avulso e
  lote sem impasse, sempre um link válido por pessoa —, seção da página do
  post com `canReissue`),
  `lock-order.test.ts` (corridas determinísticas lembrete × decisão,
  reemissão × decisão e lembrete × edição; falha isolada no lembrete),
  `access-revocation.test.ts` (remover acesso, mudar papel e desativar
  revogam os links do e-mail — e o de outro cliente continua —; corridas
  determinísticas envio × remoção nas duas ordens; "Reemitir" de quem não é
  mais aprovador recusado com 409 sem gravar nada, post e lote, e a linha
  sem o botão, VS-02),
  `batch-link.test.ts` (versão do cartão do lote, mídias do lote numa
  consulta só, vídeo sem quadro de capa na tela do post e na capa do lote),
  `parity.test.ts` (reenvio depois de ajustes sem editar, prazo só
  informativo, cliente Pausado/Encerrado, auditoria do post) e
  `pages-actions.test.ts` (as Server Actions e as páginas renderizadas, a
  marca "Interno" no erro, abrir + decidir = 2 usos e 2 requisições).
  Revisão geral (G2): `redis-down-outbox.test.ts` (Redis numa porta fechada,
  a fila de verdade: envio pela página e pelo composer, decisão pela fila
  com equipe de quatro, "Aprovar todos" de três posts, decisão pelo link e
  "Reemitir" respondem em até 3 s — medido 2,0–2,3 s; sem o envio único,
  6 s ou mais com vários destinatários —, com a mensagem de e-mail que não
  saiu e nada na fila depois que o Redis volta; `MailOutbox.flush` conta o
  que entrou e o que não), `tests/integration/posts/concurrency-token.test.ts`
  (o token do post nos três cenários de B-06 a B-08, o reenvio, o
  reagendamento, o envio pelo composer e a Server Action),
  `tests/integration/posts/media-delete-race.test.ts` (exclusão × salvamento
  nas duas ordens, B-09) e `tests/integration/mail/smtp-timeouts.test.ts`
  (SMTP falso mudo antes da saudação e depois do DATA, B-15; lento a cada
  passo, sem nunca ficar mudo até o prazo de silêncio: o prazo total encerra
  a conexão no transporte e no job `send-mail` do worker, VS-01).
- E2E (`tests/e2e/aprovacao.spec.ts`, celular e desktop): enviar pelo
  composer, gerar o link na página do post e aprovar sem login (com a imagem
  assinada carregando); pedir ajustes e reprovar com o texto obrigatório e o
  foco; lote até "Nada pendente"; links vencido, revogado, de versão antiga e
  desconhecido (404 sem login); queda de conexão no meio da decisão
  (`page.route` + `unroute`, rascunhos preservados); corrida do envio com o
  salvamento automático e duplo clique; nome do cliente e legenda sem espaço
  sem rolagem lateral; foco nunca no `<body>`. Rodada 1: o comentário
  "Interno" depois de um erro (a marca fica, o foco fica em "Comentar", o
  cliente não vê pelo link); "Revogar" e "Reemitir" pela confirmação (foco no
  retorno do topo e no "Reemitir", link novo na linha, abrindo sem login);
  página do post com quem pediu, destinatário, quem decidiu, nota e
  comentário de 120 a 410 caracteres sem espaço, e o lote com legenda longa,
  sem rolagem lateral nos dois projetos; a contagem do lote num lugar só.
  Revisão geral (G1): "Remover acesso" de um aprovador (diálogo e retorno
  falando dos links; o link do e-mail dele vira "Link indisponível" e o de
  outro cliente continua) e o vídeo sem quadro de capa na tira do carrossel e
  na capa do lote (a reserva, nenhuma imagem quebrada). VS-02: depois de
  "Remover acesso", a linha do ex-aprovador diz "Não é mais aprovador deste
  cliente" sem "Reemitir" (nome de 120 caracteres sem espaço, sem rolagem
  lateral), e a remoção que chega com a tela aberta faz o servidor recusar
  na linha, com o foco no botão. T-01: com o derivado ausente no disco (o
  banco aponta para um arquivo que não existe) e os scripts da página
  segurados até os 404 da mídia chegarem (o erro antes da hidratação, sem
  depender da velocidade da máquina; sem o service worker, que serviria os
  scripts por fora do `page.route`), a prévia, as miniaturas e as capas do
  lote mostram a reserva, nenhuma imagem fica quebrada e as que carregam
  continuam imagem. Os dados de cada teste são de
  um cliente próprio (sufixo aleatório) e de um ano futuro; tokens de link
  gravados direto no banco (o e-mail não sai no e2e).

## 22. Fase B — fila de aprovação e portal: como ficou e decisões

Passo D2: as filas `/painel/aprovacoes` (agência) e `/portal/aprovacoes`
(cliente), o "Seu painel" do portal (`/portal`), a página "Post para
revisão" (`/portal/posts/[ulid]`), os "Relatórios" do portal (no D2 no
estado "indisponível"; o painel de métricas veio no passo D1 da Fase D,
seção 27) e o layout white-label do portal.
As telas só apresentam: enviar, decidir, "Aprovar todos", comentar, revogar
e reemitir passam pelos casos de uso do D1 (seção 21), que ganharam o que a
fila precisava (versão da tela, itens da tela, status escondidos do
cliente). O painel da agência ("Aguardando cliente", "Vence em 24h") e o Web
Push são do D3. Onde mora cada coisa:

- **Código puro** (servidor e navegador): `src/shared/rules/approval-queue.ts`
  (filtros `pendentes`/`ajustes`/`reprovados`/`prontos` com os rótulos do
  Laravel, `parseQueueFilter`, `queueFilterStatuses(filtro, lado)`,
  `CLIENT_HIDDEN_STATUSES`/`isPostVisibleToClient`, `canSendFromQueue`,
  `approvalSendLabel` — o texto do botão de envio, também usado na página
  do post —, as linhas do cartão e do portal, a faixa e o prazo do "Seu
  painel", `withRefreshHint` e `QUEUE_MESSAGES`), `src/shared/rules/color.ts`
  (`readableTextColor`: texto branco ou preto sobre a cor do cliente, razão
  de contraste da WCAG) e `src/shared/approval-queue-view.ts` (o que as
  telas recebem, `PORTAL_ROUTES`, `queueHref`, `queueCardId`). Schemas em
  `src/shared/schemas/approvals.ts`: `portalDecisionSchema` ganhou
  `expectedVersion`; `approveAllSchema` lê os itens `ulid:versão` (item fora
  do formato é ignorado; passando de `APPROVE_ALL_MAX_ITEMS` = 500, valem os
  500 primeiros — antes a lista inteira era descartada e nada era aprovado).
- **Servidor**: `src/server/modules/approvals/queue.ts` (`getApprovalQueue`
  dos dois lados), `src/server/modules/portal/queries.ts` (`getPortalHome`,
  `getPortalPost`; os Relatórios passaram para `getPortalReportsPage`, em
  `src/server/modules/metrics/queries.ts`, seção 27), `toLinkRows`/`LINKS_PER_POST` em
  `approvals/queries.ts` (as linhas "Links enviados" da página do post e da
  fila), `form-actions.ts` (`submitFromQueueAction`, `decideFromQueueAction`,
  `approveAllAction`) e as Server Actions `enviarPelaFila`, `decidirNaFila`
  e `aprovarTodos` em `src/app/_actions/approvals.ts` (atualizam a página no
  sucesso e no 409). Menu do portal por permissão em
  `src/server/modules/shell/navigation.ts` (`portalNavigationFor`).
- **Telas**: `src/app/painel/aprovacoes/page.tsx`,
  `src/app/portal/aprovacoes/page.tsx`, `src/app/portal/(inicio)/page.tsx`,
  `src/app/portal/posts/[ulid]/page.tsx` (+ `not-found.tsx` próprio, com o
  caminho para o "Seu painel") e `src/app/portal/relatorios/page.tsx`. A
  fila é um componente cliente, `src/components/approvals/approval-queue.tsx`
  (`ApprovalQueueBoard`, `QueueLinksProvider`), que reaproveita `IssuedLinks`,
  `PostCommentForm` e `ApprovalLinksDetails` (extraído de
  `post-approval-panel.tsx`). A casca do portal (`portal-shell.tsx`,
  `portal-nav.tsx`) recebe a lista de itens permitidos.
- **Banco**: nenhuma migração neste passo.

### Fila (agência e portal)

- **Abrir:** `viewAny` de Post (`posts.view`); na agência, a página confere
  antes `canOpenAgencyArea(ctx, 'approvals')` (o menu usa a mesma checagem).
  Toda consulta passa pelo `tenantScope`; post excluído e cliente arquivado
  ficam fora. Agência: seletor de cliente (formulário GET com "Ver", que
  mantém o filtro) com "Todos os clientes"; alheio → 403, inexistente → 404,
  malformado → todos; com um cliente só, a fila abre nele (como calendário e
  tarefas, POSTS-240). Portal: os clientes do usuário (seção "Portal").
- **Filtros na URL** (`?filtro=`, padrão fora da URL): Pendentes
  (`awaiting_client` e `in_review` na agência; só `awaiting_client` no
  portal), Com ajustes, Reprovados, Aprovados (`approved` e `scheduled`).
  Valor desconhecido vale "Pendentes" (no Laravel a lista saía sem filtro de
  status e o cliente via rascunhos, APROVACAO-204/TELAS-424). Os filtros são
  links numa `nav` "Situação dos posts na fila" com `aria-current="page"` e
  criam entrada no histórico (TELAS-422/430). A `nav`
  (`ApprovalQueueFilters`) fica **fora** da `key` que recria a lista e o
  retorno do topo, nas duas páginas: o link ativado pelo teclado continua
  montado na tela nova e o foco fica nele. Dentro da `key` ele era destruído
  e recriado e o foco caía no `<body>` (seção 15; o calendário já deixava a
  barra de visões fora do quadro com `key`). Ordem `scheduled_at ASC NULLS
  LAST`, depois id (adaptação 16); sem paginação, como no Laravel
  (TELAS-240).
- **Cartão:** miniatura, selo, cliente (agência, ou portal com mais de um
  cliente), "v{versão}", "prazo vencido", legenda até 160, "{tipo} · {data
  ou 'sem data'} · responder até {prazo}". O **pedido pendente é o da versão
  atual** (APROVACAO-284): prazo, "prazo vencido", "Reenviar link" e a faixa
  de atrasados (só na agência) não olham pedido de versão morta. Post
  `awaiting_client` sem pedido da versão atual (devolvido ao cliente por
  edição, APROVACAO-285) não tem botão de decisão: o cartão explica que
  falta reenviar (agência) ou que a equipe vai reenviar (portal). Na
  agência, o texto que manda usar o botão de envio vai só para quem tem o
  botão (`requestApproval`); o criador lê "...Seu papel não envia para
  aprovação: avise um gestor para reenviar o link." (B-18; no portal o
  texto já era por papel). No portal
  (fila e "Post para revisão"), "Você recebe um e-mail quando ele chegar" só
  aparece para quem recebe o e-mail do pedido (`client_admin` no vínculo com
  o cliente do post, `approvalEmailClientIds`, os critérios de
  `approversOf`); o visualizador lê "Quem aprova pelo cliente recebe um
  e-mail quando ele chegar…".
- **Botões:** "Abrir"/"Fechar" (`aria-expanded`, um painel por vez); na
  agência, "Ver post" e o envio com o texto de `approvalSendLabel` (só
  `awaiting_client`, `in_review`, `changes_requested`, e só com
  `requestApproval`); "Aprovar" rápido com `decide` e pedido da versão atual
  (owner e admin também decidem na fila da agência, canal `portal`,
  APROVACAO-202). O "Aprovar" leva a nota **do próprio cartão** quando o
  painel dele está aberto (APROVACAO-215); a de outro cartão nunca vai junto
  (no Laravel ia, APROVACAO-283). Fechar o painel — inclusive ao abrir outro
  cartão — limpa a nota e o comentário da conversa, como o `focus()` do
  Laravel (APROVACAO-128/TELAS-129): reabrir mostra os campos vazios, e o
  "Aprovar" nunca leva um texto esquecido num painel fechado. A caixa
  "Interno" da conversa, ao contrário, continua como estava: como o
  `$comentarioInterno` do Laravel, ela é uma para a fila inteira (no
  `QueueLinksProvider`, fora do cartão e da `key` da lista); antes ela
  morria com o formulário ao fechar o painel, e quem reabria e escrevia de
  novo publicava para o cliente sem perceber. Depois de um comentário
  gravado, volta desmarcada (APROVACAO-206). Decidir e
  "Aprovar todos" seguem o **papel global** (`approvals.decide`,
  `client_admin`), e o e-mail e o link do pedido, o papel no vínculo
  (`client_user.role`), como no Laravel (APROVACAO-294); a divergência só
  nasce de dado importado, porque o convite grava os dois iguais e "Mudar
  papel" muda também o dos vínculos (seção 16).
- **Painel:** legenda completa, mídia, "Comentário da decisão" (2000,
  controlado; "Solicitar ajustes" e "Reprovar"), na agência os "Links
  enviados (n)" com "Revogar" e "Reemitir" (componentes do D1, até
  `LINKS_PER_POST` por post, só com a `ApprovalLinkPolicy`; na linha de
  quem não é mais aprovador do cliente, "Não é mais aprovador deste
  cliente" no lugar do "Reemitir", com os e-mails dos aprovadores lidos de
  uma vez para os clientes da página, `approverEmailsByClient`, VS-02,
  seção 21) e a conversa:
  agência vê todos, com "interno" e a versão; cliente só os não internos
  (APROVACAO-103); `PostCommentForm` com ids próprios por painel.
- **Links emitidos** (depois de enviar): ficam no topo, com "Copiar" e
  "WhatsApp", até outro envio ou "Fechar os links emitidos" (o foco vai para
  o título "Posts da fila"). Vivem no `QueueLinksProvider`, fora da `key` que
  reinicia a lista, e por isso sobrevivem à troca de filtro (APROVACAO-313) e
  ao post que sai da lista — no Laravel, enviar o único post de "Com ajustes"
  quebrava a tela com `TypeError` (APROVACAO-286/TELAS-391).
- **Retorno e foco:** sucesso e 409 (a situação mudou por fora; a lista é
  relida e a mensagem ganha "A lista foi atualizada com a situação atual.")
  vão para o alerta do topo (`PageFeedbackProvider`), que recebe o foco
  quando o botão que agiu sumiu. Erro de campo da nota fica sob o campo, com
  o texto digitado; outro erro (403, 422, sem conexão, corpo grande demais)
  fica no cartão, junto do botão que agiu (no Laravel tudo ia para o mesmo
  alerta verde, APROVACAO-205/206). O `PageFeedbackProvider` leva `key` do
  filtro e do cliente: o retorno do topo some ao trocar (no Laravel ficava,
  TELAS-385). Botão em espera com `aria-disabled` e trava por `ref`: duplo
  clique decide uma vez.

### Decisão pelo portal e "Aprovar todos"

- **Versão da tela:** a decisão manda `expectedVersion`; se o post mudou
  depois que a tela abriu, `decideFromPortal` responde 409 "Este post foi
  alterado depois que a tela abriu (agora está na versão N): confira a
  versão nova antes de decidir." sem gravar nada. No Laravel a fila decidia
  a versão nova sem que o cliente a tivesse visto. Decisão forjada fora das
  três saídas → 422 "Decisão inválida." (no Laravel, 500 ou erro no campo,
  APROVACAO-296). Cliente arquivado → 404: owner e admin, que alcançam
  todo cliente, recebem "O cliente deste post foi arquivado…"; o usuário do
  cliente já não alcança o arquivado (o contexto o tira de
  `accessibleClientIds`) e a policy nega, e `assertPortalCan`
  (`approvals/portal-access.ts`) troca esse 403 genérico ("peça a um gestor
  da agência para revisar o seu papel", que não ajuda) por 404 com "Este
  perfil não está mais ativo no sistema. Se acha que é um engano, fale com a
  agência." — só depois da negativa da policy e só para quem tem vínculo
  com o cliente arquivado; quem nunca foi dele continua com o 403 (nada
  revela que o post existe). O mesmo vale para a página "Post para revisão"
  (404 do portal, que cita o perfil inativo) e para o comentário do
  cliente. No Laravel, 403.
- **"Aprovar todos"** (só no portal, papel global `client_admin`, filtro
  "Pendentes" e pelo menos um post decidível — no Laravel aparecia também
  sem nada decidível e respondia "Nada pendente", APROVACAO-296): confirma em
  diálogo ("Aprovar todos os posts pendentes?" e quantos) e manda
  `item=ulid:versão` dos posts da tela (até 500; com mais, o diálogo diz
  quantos ficam para o próximo "Aprovar todos"). `approveAllPending(ctx, {
  clientUlid?, items? }, now)` aprova só esses, cada um na própria transação
  com o post travado. Os da tela que não foram aprovados entram em
  `skipped`, e a mensagem diz quantos e por quê, em duas frases: os que
  **mudaram de versão** ("…mudaram desde que a lista abriu e não foram
  aprovados: confira a versão nova…") e os que **já não aguardavam a
  decisão** — decididos pelo link ou por outro aprovador antes do clique ou
  no meio dele, retirados pela equipe, excluídos ou fora do alcance ("…já não
  aguardavam a sua decisão (decididos pelo link ou retirados pela equipe) e
  ficaram de fora."). Os avisos à equipe de todos os posts aprovados saem
  juntos, num envio só depois do último (cada transação confirmada passa os
  seus para a caixa comum, `MailOutbox.absorb`; a desfeita não passa nada;
  um erro inesperado no meio ainda envia os dos já aprovados): com o Redis
  fora do ar, a resposta leva ~2 s, não 2 s por post e por pessoa da equipe,
  e a mensagem ganha "Não conseguimos avisar a equipe por e-mail agora: ela
  vê as aprovações ao abrir a fila de aprovação." (B-14). Nenhum aprovado → `ok: false`, 409, em vermelho. **Divergência:** no
  Laravel o botão aprovava todos os pendentes do momento do clique, inclusive
  os que chegaram depois que a tela abriu e que o cliente nunca viu.

### Portal

- **O cliente não vê rascunho nem revisão interna** ("Rascunho: só a equipe
  vê", manual do Laravel): "Pendentes" do portal lista só `awaiting_client`,
  `/portal/posts/<ulid>` desses status responde 404 ("Post não disponível",
  com o caminho para o "Seu painel") e o comentário do cliente neles, 404
  (`createPostComment`). No Laravel o cliente via e comentava
  (APROVACAO-201/328). Post de outro cliente continua 403 pela policy; o de
  um cliente arquivado com que a pessoa tinha vínculo, 404 com "Este perfil
  não está mais ativo…" (acima, "Decisão pelo portal").
- **Vários clientes:** a fila e o "Seu painel" usam a união dos clientes do
  usuário, e cada cartão/item diz de qual cliente é; o cabeçalho (nome, logo
  ou inicial, cor, título da aba) usa o primeiro vínculo por
  `client_user.id`. No Laravel a fila ficava no primeiro cliente
  (`clients()->first()`, sem ordem) e o post do outro abria sem poder ser
  decidido (APROVACAO-068/211, TELAS-420). Datas no fuso do cliente de cada
  post. Os Relatórios também usam a união (Fase D, passo D1, seção 27): o
  primeiro vínculo é o padrão e um seletor troca para os outros clientes.
- **Seu painel:** faixa "{n} post aguarda sua aprovação" para quem decide e
  "{n} post aguarda aprovação" para o visualizador (APROVACAO-331), com
  "Decidir em Aprovações"/"Ver em Aprovações". **Decidir só o que há para
  decidir** (revisão E3, PORTAL-DECIDIR-SEM-PEDIDO e
  PORTAL-TEXTO-DECISAO-PARA-QUEM-NAO-DECIDE): a faixa conta os posts
  aguardando como no Laravel (APROVACAO-285), mas o caminho é "Decidir em
  Aprovações" só para quem decide e tem algum post aguardando com pedido
  pendente da versão atual (`getPortalHome().canDecide`); senão é "Ver em
  Aprovações" (`portalApprovalsLinkLabel`). No "Post para revisão" sem
  comentários, o estado vazio diz "Escreva abaixo para falar com a equipe." e
  acrescenta "Para aprovar, pedir ajustes ou reprovar, use Aprovações." só
  para quem decide aquele post agora (`portalNoCommentsHintFor`; testes
  `tests/integration/approvals/portal-decide-hints.test.ts` e e2e
  `tests/e2e/fila-portal.spec.ts`). O prazo é o do pedido da
  versão atual, e prazo vencido diz "Um prazo já venceu em {data}: decida
  assim que puder." (APROVACAO-195). Aguardando em `scheduled_at ASC NULLS
  FIRST` (APROVACAO-295). "Próximas publicações" conta todos e lista 6 (no
  Laravel o número parava em 6, APROVACAO-207/TELAS-223); "Publicados no
  mês" usa o mês no fuso de cada cliente (no Laravel, UTC, TELAS-224): a
  consulta pega do início do mês UTC anterior ao início do mês UTC seguinte
  ao próximo (cobre os fusos de −12 h a +14 h) e o mês de cada post é
  conferido no fuso do cliente dele. A janela antiga partia do mês UTC de
  `now`: às 23h de 31/01 em São Paulo (já fevereiro em UTC) ela deixava de
  fora quase todo janeiro e o indicador mostrava 1 em vez de 3. O rótulo
  (a dica do indicador) é o mês no fuso do primeiro vínculo; com clientes em
  fusos diferentes, perto da virada, o mês corrente de algum deles já é outro
  (ou ainda é o anterior), e a dica diz qual mês conta para quem: "janeiro de
  2027; fevereiro de 2027 para Tóquio, no fuso do cliente" (`portalMonthHint`;
  a mesma solução do "Volume publicado no mês" do painel, seção 23). Antes a
  soma juntava meses locais diferentes sob o rótulo de um mês só
  (`tests/integration/approvals/portal.test.ts`).
- **Sem cliente vinculado** (TELAS-404): "Seu painel", Aprovações e
  Relatórios mostram "Nenhum perfil vinculado à sua conta" / "Peça à agência
  para vincular seu usuário ao cliente certo.", sem filtros, sem indicadores
  (não há dado: `getPortalHome` devolve `null`, não zero) e sem o vazio "Quando
  um post for enviado…", que prometia um post que não vai chegar. No Laravel,
  os indicadores em 0 e "Nada nesta lista".
- **Post para revisão:** mídia, legenda, "{tipo} · {@conta ou 'conta a
  definir'}", "previsto para {data}" ou "data a combinar" (APROVACAO-314),
  conversa sem os internos com o formulário de comentário (sem "Interno"),
  "Decidir em Aprovações" para quem decide (abre o cartão:
  `/portal/aprovacoes?post=<ulid>#post-<ulid>`) e "Seu painel" para voltar
  (TELAS-421). No Laravel a página não mostrava mídia nem tinha caminho para
  decidir (APROVACAO-136/137, TELAS-232). Título da aba pelo
  `generateMetadata` da página: "Post para revisão — {cliente}"; no 404 o
  `notFound()` sai dele, e só assim o Next usa o `metadata` do `not-found.tsx`
  aninhado ("Post não disponível — {cliente}"; com um `metadata` fixo na
  página, o 404 ficava com o título da página); no 403, o título da página
  de acesso negado (`titleOrHttpInterrupt`, seção 15). A página e o
  `generateMetadata` fazem uma leitura só (`loadPortalPostPage`, seção 15).
- **Relatórios:** `reports.viewAny`; sem cliente, "Nenhum perfil vinculado à
  sua conta"; com cliente, o painel de métricas em modo portal (seção 27):
  sem exportação, sem PDF e sem nada técnico; sem coleta, o vazio "Ainda não
  há métricas para este período", sem zero inventado.
- **Casca:** "Seu painel" é o primeiro item do menu (no Laravel não havia
  link para ele, TELAS-210); barra inferior = Seu painel, Calendário,
  Aprovações, Relatórios. O menu só mostra Calendário e Aprovações com
  `posts.view` e Relatórios com `reports.view` (no Laravel o usuário sem papel
  via os itens e recebia 403, TELAS-419); Arquivos e Solicitações continuam
  "em breve", como no Laravel. O Calendário do portal (`/portal/calendario`)
  deixou de ser "em breve" na Fase 1 (§34), e na Fase 2 Arquivos virou **Fotos**
  (`/portal/galerias`, as galerias do cliente; a barra inferior passou a Seu painel,
  Calendário, Aprovações, Fotos — ESPEC-FASES-2-4 A.18, decisão I2). Cor do cliente: pinta só o quadrado da
  inicial (seção 21), e a letra é branca ou preta por `readableTextColor` —
  pelo menos 4,5:1 com qualquer cor (o pior caso dá 4,58 com preto puro),
  também nas telas do link. Logo pela rota autenticada (seção 16). Título
  da aba "{tela} — {cliente}".

### Contratos para os próximos passos

- **D3 (painel da agência e push):** feito (seção 23). "Aguardando cliente"
  conta os posts nessa situação (como no Laravel); "Vence em 24h" conta o
  pedido da versão atual (`approvals.post_version = posts.current_version`,
  B-17); os dois levam à fila com
  `queueHref('agency', {})`; o push do aprovador abre o cartão
  (`queueHref('portal', { post })`). O "Seu painel" ganhou o botão "Avisos
  neste aparelho" para quem decide.
- **Fase D (métricas):** feito no passo D1 (seção 27): `/portal/relatorios`
  mostra o painel de métricas e usa a união dos clientes do usuário, com o
  seletor de cliente e o primeiro vínculo como padrão
  (`getPortalReportsPage`; TELAS-420, APROVACAO-068 e APROVACAO-211).
- **Casos de uso:** `approveAllPending(ctx, { clientUlid?, items? }, now)` →
  `{ approved, skipped, message }`; `decideFromPortal(ctx, { postUlid,
  decision, note, expectedVersion }, now)`; `getApprovalQueue(ctx, área,
  searchParams, now)`. Componentes: `ApprovalQueueBoard` +
  `QueueLinksProvider` + `PageFeedbackProvider` (com `key` do estado),
  `ApprovalLinksDetails`. Helpers de e2e em `tests/e2e/approval-helpers.ts`
  (`clientUser`, `brandClient`, `requireInternalReview`, `addComment`,
  `approvalsOfPost`, além dos do D1).

### Testes

- Unitários: `tests/unit/approvals/queue-rules.test.ts` (filtros, status
  escondidos, botão de envio, textos do cartão, da faixa e do prazo,
  entradas da decisão e do "Aprovar todos") e `tests/unit/shared/color.test.ts`
  (contraste, com varredura do cubo RGB); navegação do portal em
  `tests/unit/ui/navigation.test.ts` e `shell-navigation.test.ts`.
- Integração (Postgres e Redis reais): `tests/integration/approvals/`
  `queue.test.ts` (papel e cliente, filtros e ordem, pedido da versão atual,
  botões por papel, links no painel, owner decide, revisão interna,
  arquivado/excluído, o que o portal vê, união de clientes, "Aprovar todos"
  visível, 403 sem papel, `?post=`, decisão com canal e versão da tela,
  viewer/alheio/inexistente/arquivado, o papel em dois lugares, "Aprovar
  todos" com versões, o post decidido antes do clique, mais de 500 itens e a
  corrida com o link), `portal.test.ts` (Seu painel, publicados no mês na
  virada em fuso negativo e positivo, prazo vencido e visualizador, sem
  cliente, dois clientes, Post para revisão, status escondidos, comentário
  404 em rascunho e revisão interna, cliente arquivado com e sem vínculo,
  relatórios) e `queue-pages.test.ts`
  (páginas renderizadas, estado sem cliente, título da aba do post, casca
  sem nada técnico, redirecionamentos e as três Server Actions).
- E2E (`tests/e2e/fila-portal.spec.ts`, celular e desktop): gestor envia da
  revisão interna pela fila (links no topo, troca de filtro, "Fechar");
  filtros pelo teclado na agência e no portal (Enter no link, o foco fica
  nele: `toBeFocused`, nunca o `<body>`); seletor que mantém o filtro, envio
  em "Com ajustes" que esvazia a lista, "Revogar" e "Reemitir" no painel;
  cliente decide pelo portal (nota obrigatória junto do campo, conversa sem
  os internos); fechar o painel limpa a nota e o comentário, "Aprovar" com
  nota de outro cartão aberta, sem conexão, duplo clique e "Aprovar todos";
  white-label (logo; inicial amarela com letra preta); visualizador só vê
  (403/404, com o título da aba de cada um); nomes e legendas longos sem
  rolagem lateral; foco nunca no `<body>`.

## 23. Fase B — painel inicial e notificações: como ficou e decisões

Passo D3: o painel inicial da agência (`/painel`, que até aqui era
provisório), os sete e-mails que faltavam ("Post publicado", "Post não
publicado", "Post adiado por limite", "Reconecte o Instagram", "Reconecte a
nuvem", "Relatório do mês", "Alerta do sistema") com as funções que as Fases
C e D vão chamar, e o Web Push do PWA ("Avisos neste aparelho", no painel e
no portal). Onde mora cada coisa:

- **Código puro** (servidor e navegador): `src/shared/rules/dashboard.ts`
  (limites, textos do Laravel, `dashboardCaption`, `dashboardErrorExcerpt`,
  `stuckMetaLine`, `stuckDeadlineLine`, `tokenExpiryLabel`,
  `myTaskDueLabel`), `src/shared/dashboard-view.ts` (o que a tela recebe),
  `src/shared/rules/push.ts` (as mensagens de push, a lista de serviços de
  push, `isAllowedPushEndpoint`, `PUSH_MESSAGES`, `PUSH_SUBSCRIPTION_EVENT`)
  e `src/shared/schemas/push.ts` (`pushSubscriptionSchema`). Em
  `src/shared/rules/datetime.ts`, `monthWindowAround(now)` e
  `isInMonthOf(data, now, fuso)`: o "mês corrente" no fuso de cada cliente,
  usado pelo painel e pelo "Seu painel" do portal.
- **Servidor**: `src/server/modules/dashboard/queries.ts`
  (`getAgencyDashboard`); `src/server/modules/notifications/` —
  `outbox.ts` (`MailOutbox`, que agora leva também os pushes), `records.ts`
  (`insertNotification`), `recipients.ts`, `publishing.ts`,
  `integrations.ts`, `reports.ts`, `system.ts`, `actions/push-subscriptions.ts`
  e `form-actions.ts`; `src/server/push/` — `config.ts` (VAPID do `.env`),
  `subscriptions.ts`, `queue.ts`, `transport.ts` e `processor.ts` (job
  `send-push` na fila `push` desde a Fase E, registrado em `src/worker/processors.ts`). Os
  sete templates em `src/server/mail/templates/operational.ts` (dados, assunto
  e texto puro) e `operational-mails.tsx` (JSX).
- **Telas**: `src/app/painel/page.tsx`, o botão
  `src/components/notifications/push-toggle.tsx` (no fim do painel e do "Seu
  painel" do portal) e as Server Actions `ativarAvisos`, `desativarAvisos` e
  `conferirAvisos` em `src/app/_actions/push.ts`. O "Sair"
  (`logout-button.tsx`) passou a ser componente cliente.
- **Banco**: `notifications.type` é texto livre (os sete tipos novos
  entraram em `NotificationType`); `push_subscriptions` já existia desde a
  Fase A (seção 3.1) e ganhou, na rodada 1 do passo, a coluna `session_id`
  (migração `0004_push_subscriptions_session`: chave estrangeira para
  `sessions` com cascade e índice; as inscrições anteriores, sem sessão a que
  se prender, são apagadas — o botão mostra "desativado" e a pessoa ativa de
  novo).
- **Dependências**: nenhuma nova. `web-push` 4.0 já estava instalado (seção
  14); é ESM com exportações nomeadas (`import { generateRequestDetails }
  from 'web-push'` — o `import webpush from` dá `undefined`) e só o worker o
  carrega: o esbuild o empacota em `dist/worker.js` (não está em
  `EXTERNAL_PACKAGES`) e nenhuma rota do Next o importa, então o standalone
  não precisa dele.

### Painel inicial da agência

- **Abrir:** qualquer usuário ativo da agência, sem policy, como no Laravel
  (AUTH-318); o que cada um vê vem do escopo: toda consulta passa pelo
  `tenantScope` (gestor e criador, os clientes vinculados; owner e admin,
  todos — CLIENTES-129) e deixa de fora post excluído e cliente arquivado.
- **Indicadores:** "Aguardando cliente", "Vence em 24h", "Publicações com
  falha" e "Tokens expirando", com os textos e as cores do Laravel. Contam
  **tudo**, não a lista cortada em 8 (no Laravel, com 9 posts parados o
  número dizia 8, TELAS-222/CLIENTES-181). "Aguardando cliente" e "Vence em
  24h" levam à fila da agência (`queueHref('agency', {})`); no Laravel não
  eram links. "Vence em 24h" conta o pedido pendente **da versão atual**
  (`approvals.post_version = posts.current_version`) de post ainda
  `awaiting_client`, com prazo entre agora e agora + 24 h (pedido de versão
  morta não conta, APROVACAO-192). "Tokens expirando": validade até agora + 7
  dias, inclusive os já vencidos, de qualquer situação da conta
  (CLIENTES-162).
- **Seções** (até 8 itens cada, TELAS-413; o que importa primeiro):
  "Travado com o cliente" (`scheduled_at ASC NULLS FIRST`, a ordem do
  Laravel), "Publicações com falha" (mais recente primeiro, erro até 90
  caracteres ou "Erro não registrado"), "Contas que vão parar de publicar"
  ("expira dd/mm/aaaa" no fuso do cliente), "Minhas tarefas" (as atribuídas a
  quem abriu, sem as concluídas, prazo mais próximo primeiro e **sem prazo
  por último** — no Laravel, `ORDER BY due_at` punha as sem prazo primeiro no
  MySQL; atrasada diz "atrasada · dd/mm/aaaa" em texto, não só pela cor,
  TELAS-397), "Próximas publicações" (aprovados e agendados a partir de agora)
  e "Volume publicado no mês" (por cliente, no **mês do fuso de cada
  cliente**, como o "Seu painel" — no Laravel, mês UTC, TELAS-224; o
  subtítulo diz o mês no fuso da agência e, perto da virada, a linha do
  cliente em que o mês já é outro diz qual conta: "abril de 2026, no fuso do
  cliente"). Legendas
  em até 60 caracteres ou "Sem legenda" (TELAS-377). Cada linha de post leva
  à página do post; a tarefa, ao quadro filtrado no cliente e em "Minhas"
  (`tasksHref({ cliente, mine: true })`); o cliente do volume, à página do
  cliente, para quem pode abrir Clientes. A linha de "Publicações com falha"
  é a do Blade: legenda e erro, sem o nome do cliente (TELAS-114,
  CLIENTES-161; a página do post, aonde ela leva, diz o cliente).
- **Disposição** (a do Blade, TELAS-117): os quatro indicadores; as quatro
  seções do Laravel ("Travado com o cliente", "Publicações com falha",
  "Contas que vão parar de publicar", "Minhas tarefas") numa grade de 2
  colunas a partir de 1024 px; abaixo dela, em largura inteira,
  "Próximas publicações" (acréscimo, abaixo) e "Volume publicado no mês",
  que no Blade é o cartão de largura inteira depois da grade; e "Avisos
  neste aparelho" no fim. Antes o volume e "Próximas publicações" dividiam a
  última linha da grade, em meia largura, e a linha de falha trazia o nome do
  cliente a mais (e2e `painel.spec.ts`, com as caixas medidas nos dois
  tamanhos).
- **Prazo de decisão** (além do Laravel, CLIENTES-292): a linha de
  "Travado com o cliente" diz "responder até {data}", "prazo vencido em
  {data}" (em vermelho e em texto), "sem prazo de decisão" ou, quando o post
  voltou ao cliente sem pedido da versão atual (editado depois de aprovado,
  APROVACAO-285), "sem pedido aberto: reenvie o link pela fila de
  aprovação" — para quem envia para aprovação; o criador, que não tem o
  botão, lê "sem pedido aberto: avise um gestor para reenviar o link" (B-18,
  `requestApproval` no cliente do post, como a fila). "Aguardando cliente"
  conta os posts nessa situação, com ou sem pedido aberto, como no Laravel;
  só "Vence em 24h" e esse prazo olham o pedido da versão atual (B-17).
- **Atalhos** (além do Laravel): "Novo post" (só com cliente e permissão de
  criar), "Calendário", "Aprovações" e "Tarefas", cada um só para quem abre a
  área (`canOpenAgencyArea`, a mesma checagem do menu).
- **"Próximas publicações"** (além do Laravel, que a tem só no "Seu painel"
  do portal, TELAS-179): aprovados e agendados a partir de agora, até 8, o
  mais próximo primeiro, cada linha levando ao post — o que vai sair é o que
  a agência confere antes de sair.
- **Vazios:** cada seção vazia diz o que vai aparecer ali e quando (no
  Laravel, "Nada aqui" sem próximo passo). Sem cliente nenhum, nem
  indicadores (não há o que contar; seria zero inventado, como no portal,
  TELAS-404): owner e admin veem "Nenhum cliente cadastrado" com "Ir para
  Clientes"; gestor e criador, "Nenhum cliente atribuído a você" e o que
  fazer.
- **Texto longo:** nome de cliente, legenda, erro, conta e título de tarefa
  quebram em qualquer ponto (`min-w-0` + `[overflow-wrap:anywhere]`): a 390 px
  a página não ganha rolagem lateral.
- **Indicadores de métrica** (seguidores, alcance) não entram no painel da
  agência: são da Fase D, e o painel do Laravel também não os tinha.

### E-mails das Fases C e D (prontos para chamar)

- **Como os outros** (seção 8.1): template JSX com o layout da agência
  (nome, cor, rodapé "© {ano} {agência}." e o nome no cabeçalho levando ao
  `APP_URL`), assunto e texto puro com as frases do Laravel, envio pela fila
  `mail` depois do commit. O layout recebe `appUrl` e o ano por um contexto
  React (`MailFrameContext`) que o `renderMail` monta. O "Relatório do mês"
  anexa o PDF: o template declara `attachments(dados)` com o caminho relativo
  ao `STORAGE_PATH`; o worker confere na entrega se o arquivo ainda existe e
  manda sem anexo se não existir (o e-mail tem o link para baixar).
- **Linha em `notifications`** para cada destinatário, gravada **dentro da
  transação** de quem chamou, com os campos de dados do Laravel (datas no
  ISO 8601 do Laravel, `toLaravelIso8601`). O e-mail e o push vão para o
  `MailOutbox`, que o chamador esvazia depois do commit (`outbox.flush()`):
  transação desfeita não manda nada.
- **Conteúdo fixado no aviso** (INSTAGRAM-393, divergência intencional do
  APROVACAO-292): a função de aviso lê o post (ou a conta, o pedido, o
  relatório) na transação do evento, grava a linha em `notifications` e põe
  no `MailOutbox` os dados já prontos (datas formatadas, permalink,
  tentativas, conta); o worker só renderiza. No Laravel o worker recarregava
  o model e montava o texto na entrega, e o post excluído no meio quebrava o
  e-mail. Aqui o post mudar entre o aviso e a entrega não muda o texto
  (`tests/integration/notifications/notify.test.ts`). Exceção: o anexo do
  "Relatório do mês", conferido na entrega (o arquivo pode ter sumido).
- **Notificações in-app não têm tela**: o Laravel só grava as linhas
  (`database` nos `via()`), não há sino nem lista em nenhuma tela. O webapp
  grava as mesmas linhas, na mesma forma, para a importação e para uma tela
  futura, e não inventa uma tela.
- **Destinatários** (`recipients.ts`, regras do Laravel, só usuários
  ativos e **não excluídos**: no Laravel o `User` usa SoftDeletes e o
  excluído some de `$client->users()`, `User::query()` e `$post->author`; um
  importado excluído pode vir com `is_active` verdadeiro — o mesmo filtro
  vale para os aprovadores e a equipe da decisão de `approvals/records.ts` e
  para o worker do push): `publishingManagers(db, clientId)` — gestores da agência
  vinculados ao cliente; sem nenhum, ou com o cliente arquivado ou sem
  cliente, owners e admins ativos (nenhuma falha fica sem dono);
  `publishingManagersAndAuthor` acrescenta quem criou o post, se ativo e sem
  repetir; `reportRecipients(db, clientId)` — `client_admin` e gestores
  vinculados; `activeOwners(db)` para o alerta do sistema. Em todas vale o
  papel **do vínculo** (`client_user.role`) junto com `users.type`, não o
  papel global, como no Laravel: owner vinculado como `gestor` é gestor do
  cliente; usuário da agência vinculado como `client_admin` não recebe nada
  (AUTH-052, AUTH-069, METRICAS-271; testes em `notify.test.ts`, "regras de
  destinatário do Laravel").
- **Contratos** (todas recebem `db` — a transação do chamador — e o
  `MailOutbox`, e devolvem quantos destinatários):
  - Fase C (motor de publicação): `notifyPostPublished(db, outbox, { postId })`;
    `notifyPostPublishFailed(db, outbox, { postId, reason, stage })` (manda
    também o push "Post não publicado" para a equipe);
    `notifyPostRescheduledByQuota(db, outbox, { postId,
    previousScheduledAt, quotaTotal })`.
  - Fase C (tokens e nuvem): `notifySocialAccountExpired(db, outbox, {
    socialAccountId, reason })`; `notifyCloudConnectionExpired(db, outbox, {
    cloudConnectionId })` (sem cliente ou com o cliente arquivado, "um
    cliente" e o link do painel; chamado a cada perda de acesso da nuvem
    desde o passo C3, seção 26).
  - Fase D, passo D2 (relatórios): `notifyMonthlyReportReady(db, outbox, { reportId })`
    — link do portal para o usuário do cliente, do painel (`?cliente=`) para
    a agência; nome do anexo `relatorio-aaaa-mm-{cliente}.pdf`
    (`reportFilename`, o `Report::filename` do Laravel; nome de cliente que
    vira slug vazio sai "cliente", não `relatorio-aaaa-mm-.pdf`); sem
    destinatário, registra aviso no log e devolve 0. Chamado desde o passo D2
    pelo job `generate-monthly-report` do envio do dia 1, dentro da transação
    que grava o relatório e o `sent_at` (seção 28).
  - Fase D, passo D3a (saúde; chamado pelo batimento, seção 29): `notifySystemAlert(db, outbox, alerta, now)` com
    `workerStoppedAlert(últimaExecução, now)`, `failedJobsAlert(jobs, emailsComLink)` ou
    `expiringTokensAlert(contas)` — textos adaptados à VPS (worker e fila, sem
    hPanel nem cron da Hostinger); um alerta do mesmo tipo a cada 12 h
    (`SET NX EX` no Redis, `{REDIS_PREFIX}:system-alert:{tipo}`), devolve
    `{ sent: false, reason: 'cooldown' | 'no_owner' }` quando não manda. O
    batimento chama `deliverSystemAlert(outbox, alerta, now)`: a mesma coisa
    numa transação própria, com um valor único na trava, que é solta
    (`releaseSystemAlertCooldown`, compare-and-delete) se a transação não
    comitar.
- **O que fica para as Fases C e D**: só o **gatilho** (o motor que publica,
  a renovação de token, o job do relatório, a verificação de saúde). Até lá
  nenhuma linha dessas é gravada em produção; os itens de paridade do gatilho
  ficam abertos com nota. A renovação de token já dispara
  `notifySocialAccountExpired` desde o passo C1 da Fase C (seção 24), e o job
  do relatório mensal, `notifyMonthlyReportReady`, desde o passo D2 da Fase D
  (seção 28); e o batimento (`runHeartbeat`), `notifySystemAlert`, desde o
  passo D3a (seção 29).

### Web Push ("Avisos neste aparelho")

- **Chaves VAPID** em `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e
  `VAPID_SUBJECT` (geradas com `npx web-push generate-vapid-keys` fora do Docker; na VPS, com a
  imagem do worker, o comando `VAPID_GENERATE_COMMAND` de `src/server/push/config.ts`, o mesmo
  do DEPLOY.md, seção 4 — em
  qualquer máquina). São opcionais: sem elas, ou com uma delas fora do
  formato (base64url, pública de 65 bytes começando em 0x04, privada de 32),
  o sistema sobe normalmente, o push fica desligado, o worker e o `migrate`
  registram no log o motivo e o que fazer (`pushConfigWarning`), e o botão
  diz na agência que falta configurar as chaves e no portal só que os avisos
  estão indisponíveis (nada técnico para o cliente). O e-mail continua sendo
  o canal obrigatório.
- **Quem recebe o quê:** `client_admin` vinculado recebe "Aprovação pendente
  — {cliente}" quando um post é enviado para aprovação (vai para o cartão na
  fila do portal, `/portal/aprovacoes?post=…`, **nunca** o link mágico); a
  equipe que recebe o e-mail de decisão recebe "{quem} {aprovou|reprovou|pediu
  ajustes em} um post — {cliente}" (vai para a página do post); na Fase C, a
  falha de publicação. Os pushes saem dos mesmos pontos dos e-mails
  (`notifyApprovalRequested`, `notifyDecision`, `notifyPostPublishFailed`),
  pelo mesmo `MailOutbox`. Conteúdo mínimo: nome do cliente, começo da
  legenda e um caminho do próprio site; nada de token, id inteiro, fila ou
  API. `tag` = `{tipo}-{ulid}-v{versão}`: reenviar o mesmo pedido substitui o
  aviso no aparelho em vez de empilhar.
- **Envio:** `queuePushes` enfileira um job `send-push` por usuário (só de
  quem tem inscrição numa sessão que ainda vale, e nada com o push
  desligado). O worker (`sendPushToUser`) monta a requisição cifrada com o
  `generateRequestDetails` do `web-push` (TTL 24 h, urgência normal) e manda
  pelo `fetch` global, com 10 s de limite e sem seguir redirecionamento — é o
  `fetch` que os testes interceptam com o `MockAgent`. O job leva também o
  marcador `clientUlid` (não vai ao aparelho), e o worker descarta, antes de
  enviar, o aviso de post ou cliente que não existe mais ou foi arquivado
  (exclusão LGPD, seção 30, revisão E4), e reduz os dados do próprio job aos
  ids (sem título nem texto; revisão E5). Resposta 404 ou 410
  apaga a inscrição; sucesso grava `last_used_at`; outro erro só vai para o
  log, com o **host** do serviço (o endereço inteiro funciona como
  credencial). Inscrição de sessão vencida é apagada sem envio; chave que
  não serve para cifrar (o `generateRequestDetails` lança, ex.: ponto fora da
  curva numa inscrição importada) também sai, com aviso no log — antes a
  exceção derrubava o job inteiro, os outros aparelhos ficavam sem o aviso e
  as limpezas já apuradas se perdiam; qualquer outra exceção num aparelho
  conta como falha dele e não para os demais. Usuário desativado ou excluído
  (soft delete): as inscrições dele são apagadas e nada é enviado.
- **SSRF:** a inscrição só é aceita com endereço HTTPS, porta 443, sem
  usuário e senha, sem espaço ou caractere de controle e num serviço de push
  conhecido (`fcm.googleapis.com`, `android.googleapis.com`,
  `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`, ou
  subdomínio deles); o worker confere de novo antes de mandar (endereço fora
  da lista é tratado como inscrição morta e apagado). O endereço é **ASCII
  imprimível** de até 2.048 caracteres (o navegador entrega a URL
  serializada, com %XX fora do ASCII): o limite em caracteres é o limite em
  bytes, e um endereço de 2.000 caracteres CJK (6 KB) não chega mais ao
  índice único do Postgres (que recusava a linha com erro 500 e levava ao log
  a consulta com o endereço e a chave `auth`). Chaves no formato do navegador:
  `auth` de 16 bytes e `p256dh` de 65 bytes que seja **um ponto da curva
  P-256** (`isP256PublicKey`, código puro com BigInt: y² = x³ − 3x + b mod
  p), não só "B" + 86 caracteres. Um endereço por linha (`endpoint` único):
  o mesmo navegador com outra pessoa logada passa a ser dela. Até 20
  inscrições por usuário (sai a usada há mais tempo).
- **Botão** (`PushToggle`, no fim do painel inicial da agência e do "Seu
  painel" do portal — só para quem recebe algum push: no portal, quem recebe
  o pedido de aprovação (`receivesPortalPush`: `client_admin` **no vínculo**
  com um cliente não arquivado, o critério de `approversOf`; o papel global
  não decide, APROVACAO-294 — antes o botão seguia o papel global e aparecia
  para quem tinha vínculo de visualizador, que não recebe nada); na agência, gestor e
  criador vinculados a um cliente não arquivado, a equipe que recebe a
  decisão, `receivesAgencyPush` — owner e admin enxergam todos os clientes
  sem vínculo, não estão em `decisionTeamOf` e só passaram a receber push com
  a falha de publicação do passo C2, seção 25; antes o botão aparecia para
  eles prometendo o aviso da decisão, que nunca chegava): estados "conferindo", "não suportado" (com
  o caminho no iPhone: adicionar à Tela de Início e abrir por lá),
  "bloqueado" (como liberar no navegador), "indisponível" (sem chaves),
  "desativado" e "ativado". A inscrição vive no navegador (`public/sw.js`;
  no build de desenvolvimento o botão registra o service worker na hora); ao
  abrir, o botão confere com o servidor (`conferirAvisos`) se a inscrição
  deste navegador é de quem está logado. O botão fica sempre montado e, sem
  ação possível, indisponível por `aria-disabled` (seção 15: o foco de quem
  clicou nunca cai no `<body>`), com o estado e o retorno numa região
  `aria-live` ligada por `aria-describedby`.
- **A inscrição vive com a sessão em que foi ativada** (`session_id`,
  cascade; rodada 1 do passo, PUSH-SESSAO). Antes ela só morria no "Sair"
  explícito da própria pessoa: a redefinição de senha (feita para expulsar
  um aparelho perdido) encerrava as sessões mas o celular continuava
  mostrando na tela de bloqueio "Aprovação pendente — {cliente}" e trechos de
  legenda; num navegador compartilhado em que a sessão de A tinha vencido, B
  entrava, o botão dizia "desativado" e o aparelho seguia recebendo os
  avisos de A. Agora a inscrição sai junto com a sessão em todos os
  caminhos: "Sair" (também sem JavaScript), redefinir a senha (todas as
  sessões), a sessão vencida apagada na validação, e a sessão anterior do
  navegador encerrada quando outra pessoa entra nele (`replaceSessionCookie`,
  seção 4.1); a de sessão vencida ainda não apagada não conta nem recebe (o
  worker a apaga, e a limpeza diária `limpar-sessoes` apaga a sessão
  vencida e, em cascata, a inscrição). Isso só vale porque a sessão no banco
  nunca dura mais que o cookie do navegador (seção 4.1, renovação no proxy):
  quando o cookie vence, a sessão vence junto e o aparelho para de receber. Inscrever exige uma sessão viva do próprio usuário,
  travada (`FOR KEY SHARE`) até o fim da gravação: um "Sair" simultâneo
  espera, em vez de a gravação cair na chave estrangeira; sem ela, "Sua
  sessão neste aparelho terminou…" (409). Ao abrir, o botão confere se a
  inscrição do navegador é de quem está logado: sendo de outra pessoa (ou
  apagada com a sessão), ele a **cancela no próprio navegador**
  (`subscription.unsubscribe()`: o próximo envio para ela volta 410) e
  mostra "desativado"; sendo da mesma pessoa presa a outra sessão dela (o
  cookie sumiu sem "Sair" e ela entrou de novo), passa para a sessão atual.
  O "Sair" ainda manda o endereço da inscrição do navegador (lido ao montar e
  atualizado pelo evento `PUSH_SUBSCRIPTION_EVENT`, que o `PushToggle`
  dispara ao ativar e desativar) para apagar também a deste navegador presa
  a outra sessão de quem sai. Descartado: apagar só na redefinição de senha
  e confiar no botão para o resto — o visualizador do portal não tem o
  botão, e o aparelho seguiria recebendo até alguém abrir o painel.

### Decisões registradas

- Os indicadores contam tudo e as listas mostram 8 (TELAS-222).
- "Minhas tarefas" põe as sem prazo por último e diz "atrasada" em texto.
- Mês do volume no fuso de cada cliente (o mesmo cálculo do portal).
- Indicadores levam à fila; o painel ganhou atalhos e o prazo de decisão.
- Notificação in-app só gravada, sem tela, como no Laravel.
- Push sempre pela fila (`send-push` na fila própria `push` desde a Fase E;
  antes na `mail`), nunca na requisição,
  com uma tentativa por job (`attempts: 1`, como todo job): push perdido não
  é refeito — o e-mail é o canal garantido.
- Push desligado não é erro de boot; é aviso no log e estado na tela.
- O "indisponível" do `Stat` (painel, portal, relatórios) passou de
  `text-slate-400` para `text-slate-500` no tema claro: 2,56:1 sobre branco
  ficava abaixo dos 4,5:1 da WCAG AA (teste em
  `tests/unit/ui/components.test.tsx`); o `slate-400` ficou só no escuro.
- **Inscrição presa à sessão** (PUSH-SESSAO, acima): o aparelho só recebe
  avisos enquanto está conectado à conta; entrar com outra conta no mesmo
  navegador encerra a sessão anterior.
- **"Próximas publicações" no painel da agência** (acréscimo; no Laravel só
  no portal) e o mês por linha no "Volume publicado no mês" quando o do fuso
  do cliente não é o do subtítulo.
- **Nome do anexo do relatório** com slug vazio sai "cliente"
  (`relatorio-aaaa-mm-cliente.pdf`), não `relatorio-aaaa-mm-.pdf` (METRICAS-170).
- Destinatários de e-mail e push sem os usuários excluídos (soft delete),
  mesmo com `is_active` verdadeiro.
- e2e do push no Chromium completo em modo headless: o
  chrome-headless-shell (o padrão do Playwright) não tem notificações —
  `Notification.permission` é sempre "denied", mesmo com a permissão
  concedida pelo contexto. `tests/e2e/avisos.spec.ts` usa o Chromium
  completo (`launchOptions.executablePath`), que o `npx playwright install
  chromium` do CI também instala. **Limite registrado (Fase E):** nem o
  Chromium completo no modo headless novo consegue um `PushSubscription` de
  verdade — `pushManager.subscribe()` termina em `AbortError: Registration
  failed - permission denied` com a permissão concedida (conferido com o
  shell e com o Chromium completo, nesta máquina e sem rede), e a inscrição
  real ainda dependeria do serviço de push do Google, que os testes não
  podem chamar. Por isso o e2e troca o `PushManager` do navegador por um
  falso (`fakePushManager`) e confere o caminho do webapp na tela
  (permissão, inscrição gravada amarrada à sessão, "Sair" que a apaga); o
  envio VAPID pelo worker é conferido na integração com o `fetch`
  interceptado (`tests/integration/notifications/push.test.ts`: "201
  entrega e marca o uso; 404 e 410 apagam a inscrição; 500 fica para a
  próxima (cabeçalhos VAPID, corpo cifrado, TTL de 1 dia)"). A chegada no
  aparelho de verdade é conferida no dia da troca (DEPLOY.md, roteiro 11.7:
  Android e iPhone).

### Contratos para os próximos passos

- **Fase C:** chamar as funções de `publishing.ts` e `integrations.ts`
  dentro da transação que muda o post ou a conta e esvaziar o `MailOutbox`
  depois do commit. O push de falha já vai junto de
  `notifyPostPublishFailed`; ao ligar o gatilho, `receivesAgencyPush`
  (`approvals/records.ts`) passa a incluir quem recebe a falha — owners e
  admins ativos (o reserva de `publishingManagers`) e o autor do post — e o
  texto do botão da agência (`PUSH_MESSAGES.agencyDescription`) ganha a
  falha de publicação. Feito no passo C2 (seção 25).
- **Fase D:** `notifyMonthlyReportReady` quando o PDF estiver no disco;
  `notifySystemAlert` no batimento (feito no passo D3a, seção 29; a trava de
  12 h passou a ser gravada só depois de achar owner); os indicadores de métrica do portal e de Relatórios trocam o
  "indisponível" pelos números.
- **Push em outro evento:** montar a mensagem em `src/shared/rules/push.ts`
  (curta, sem nada técnico, caminho do próprio site) e chamar
  `outbox.push(userId, mensagem)`.

### Testes

- Unitários: `tests/unit/dashboard/dashboard-rules.test.ts` (textos,
  cortes, prazos, mês no fuso), `tests/unit/notifications/push-rules.test.ts`
  (mensagens de push, limites, lista de serviços e SSRF, schema da
  inscrição) e `tests/unit/mail/operational-templates.test.ts` (os sete
  e-mails: assunto, texto, HTML com a marca da agência, anexo).
- Integração (Postgres e Redis reais):
  `tests/integration/dashboard/dashboard.test.ts` (escopo por papel,
  contagem × lista, versão atual, prazos, falhas, tokens, minhas tarefas,
  próximas, volume no fuso, sem cliente, atalhos) e `pages.test.ts` (página
  renderizada e botão no portal); `tests/integration/notifications/`
  `notify.test.ts` (cada função: destinatários, linhas, e-mails na fila,
  cliente arquivado, anexo, resfriamento do alerta, nome do anexo com slug
  vazio, destinatários sem os excluídos) e `push.test.ts` (configuração,
  inscrever/desinscrever, SSRF, limite, sair, Server Actions, envio
  interceptado pelo `MockAgent` com 201, 404/410 que apagam, 500, falha de
  rede, usuário inativo e excluído, os pushes do fluxo de aprovação e, na
  rodada 1: redefinir a senha apaga as inscrições e nada é enfileirado nem
  enviado, sessão vencida não conta nem recebe e a validação que a derruba
  leva a inscrição, "Sair" sem o endereço, entrar com outra conta no mesmo
  navegador, conferir com outra pessoa e com outra sessão da mesma, inscrever
  sem sessão viva, `p256dh` fora da curva recusado e, já gravado, apagado sem
  derrubar o job, endereço CJK longo recusado no formato).
- E2E (celular e desktop): `tests/e2e/painel.spec.ts` (painel com dados e
  textos longos sem espaço, sem rolagem lateral; vazio sem cliente e com
  cliente sem nada) e `tests/e2e/avisos.spec.ts` (ativar e desativar pelo
  teclado com a permissão concedida pelo contexto, o foco no botão, a linha
  no banco; "Sair" logo depois de ativar apaga a inscrição; "não suportado"
  e "bloqueado"; aprovador no portal e visualizador sem botão; navegador
  compartilhado: a sessão de quem ativou vence, a inscrição some do banco ao
  abrir o navegador, outra pessoa entra, o botão diz "desativado", o
  navegador deixa de estar inscrito e ela ativa para si pelo teclado). A inscrição
  do navegador é imitada (`PushManager.prototype.subscribe`): nada sai para a
  rede.

## 24. Fase C — conexão do Instagram, tokens, webhook e saúde: como ficou e decisões

Passo C1 da Fase C: cliente HTTP da Instagram API with Instagram Login,
conexão da conta por OAuth, "Desconectar", renovação diária dos tokens com o
aviso "Reconecte o Instagram", webhook, registro de chamadas
(`PublishLogger`) e as telas "Saúde das integrações" e "Contas conectadas"
da página do cliente. O motor de publicação (despachante, containers, status,
`media_publish`, falhas e backoff, cota de 50/24 h) é do passo C2 e a nuvem
(Drive/OneDrive), do C3; métricas e insights, da Fase D. Paridade em
`docs/paridade/instagram-publicacao.md` (e os itens de Integrações de
`telas.md`, `clientes-configuracoes-saude-lgpd.md`,
`auth-usuarios-permissoes.md` e `aprovacao-portal-notificacoes.md`).

Onde mora cada coisa:

- `src/server/integrations/endpoints.ts`: hosts dos provedores e a troca pelo
  servidor falso do e2e (`apiOrigin`). `src/server/integrations/instagram/`:
  `types.ts` (a interface `InstagramApi`), `client.ts` (`InstagramClient`),
  `errors.ts` (`InstagramApiError`, classificação e mensagens acionáveis),
  `index.ts` (`getInstagramClient`, escopos, prazo de 8 s, 60 dias).
- `src/server/lib/secret-mask.ts` (`maskSecret`, `scrubSecrets`,
  `phpUrlencode`), `src/server/lib/flash.ts` (retorno de leitura única),
  `src/server/lib/standalone-page.ts` (página de erro de route handler).
- `src/server/modules/instagram/`: `oauth-state.ts` (pedido de autorização no
  Redis), `actions/start-connection.ts`, `actions/complete-connection.ts`,
  `actions/connect-account.ts` (`persistInstagramConnection`),
  `actions/disconnect-account.ts`, `connect-request.ts` e
  `callback-request.ts` (o que os route handlers chamam), `return-url.ts`,
  `token-refresh.ts`, `webhook.ts`, `queries.ts` (telas), `records.ts`,
  `tokens.ts` (`readSecretColumn`/`secretColumn`), `form-actions.ts`.
- `src/server/modules/publishing/publish-logger.ts` (`recordPublishSuccess`,
  `recordPublishFailure`), pronto para o motor.
- `src/shared/rules/integrations.ts` (regras puras e textos) e
  `src/shared/integrations-view.ts` (tipos das telas).
- Rotas (só delegam): `src/app/painel/integracoes/instagram/conectar/[ulid]/route.ts`,
  `src/app/api/oauth/instagram/callback/route.ts`,
  `src/app/api/webhooks/instagram/route.ts`; telas em
  `src/app/painel/integracoes/page.tsx` e na página do cliente, com
  `src/components/integrations/` (`IntegrationHealthList`,
  `InstagramAccountsSection`, `badges.ts`); Server Actions em
  `src/app/_actions/integrations.ts`.
- Worker: jobs `refresh-social-tokens` (agendador `renovar-tokens`, 03:00 UTC)
  e `process-instagram-webhook` em `src/worker/processors.ts`.

### Cliente HTTP da Graph API

- **Interface:** os casos de uso falam com `InstagramApi` (`isConfigured`,
  `authorizationUrl`, `withTimeBudget`, `exchangeCode`, `exchangeForLongLived`,
  `refreshLongLived`, `me`, `get`, `post`, `defaultExpiry`); os testes trocam
  só o `fetch` (o `MockAgent` com as fixtures de `tests/fixtures/instagram`).
- **Toda chamada:** `Accept: application/json`, `User-Agent: Recjota/1.0
  (+APP_URL)`, `cache: 'no-store'`, `redirect: 'error'` (um 3xx levaria o token
  para outro host: vira falha de rede) e `AbortSignal.timeout(8 s)`. O prazo
  cobre a conexão junto: o `fetch` do Node só separa o prazo de conexão com um
  `dispatcher` do undici, que não é dependência de execução (INSTAGRAM-200).
  Nenhuma requisição do usuário espera mais que isso: o callback usa
  `withTimeBudget(8 s)` repartido entre as três chamadas (restando menos de
  0,5 s, a chamada nem sai e vira falha de rede).
- **Erros:** todo erro HTTP, de rede ou de formato vira `InstagramApiError`
  com segredos (token, segredo do app, `code`) mascarados na mensagem e no
  `error_user_msg` (INSTAGRAM-387); o erro de rede não leva a causa (a URL tem
  o token e o `client_secret`). **Texto de terceiros limpo num ponto só:** o
  construtor do `InstagramApiError` tira o NUL, os demais controles e os de
  direção da mensagem, do `error_user_msg`, do tipo e do trace
  (`cleanMultilineText`/`cleanSingleLineText`), o `profileFromApi` faz o
  mesmo com o perfil do `/me` (@, nome, tipo, foto, ids) e o `permissionsFrom`
  com as `permissions` da troca do code (que vão para `social_accounts.scopes`
  e para os `escopos` da auditoria): o Postgres recusa o NUL, e sem isto o
  callback respondia 500 e a renovação parava na conta com o erro (as
  seguintes ficavam sem renovar). `isPermanent()` vem só da tabela de códigos e do
  status (190, 10, 100, 24, 36 permanentes fora de 5xx; o resto transitório;
  o `is_transient` da Meta é ignorado); `actionableMessage()` tem os textos do
  Laravel na mesma ordem. No lugar da classe PHP na mensagem técnica, nomes
  estáveis: `OrcamentoDeTempoEsgotado`, `FalhaDeConexao`, `TempoLimiteEsgotado`.
- **Ids da Meta são texto:** `parseMetaJson` lê o JSON com o `source` dos
  inteiros acima de 2^53 (o `user_id` da troca do code chega como número, e o
  `JSON.parse` comum perderia dígitos, INSTAGRAM-359); o webhook faz o mesmo.
- **Hosts fixos e servidor falso:** os oito hosts dos provedores
  (`graph.instagram.com`, `api.instagram.com`, `www.instagram.com`,
  `accounts.google.com`, `oauth2.googleapis.com`, `www.googleapis.com`,
  `login.microsoftonline.com`, `graph.microsoft.com`) ficam em
  `INTEGRATION_ORIGINS`. `INTEGRATIONS_FAKE_BASE_URL` troca a origem das
  chamadas **feitas pelo servidor** para `<base>/<host>`, e o `env.ts` só a
  aceita em loopback e nunca em produção de verdade (`NODE_ENV=production`
  com `APP_URL` fora de loopback): a recusa é erro de boot
  (`tests/unit/lib/env.test.ts`). A tela de autorização (`www.instagram.com`)
  é aberta pelo navegador e nunca é trocada.
- **Máscara de segredo** (`SecretMask` do Laravel): até 8 caracteres viram
  `*`; acima, 4 + "…" + 4, contados por caractere. A remoção por valor troca o
  segredo cru e as formas codificadas para URL (o `urlencode` do PHP, o
  `encodeURIComponent` e o `URLSearchParams`, que é o que aparece nas URLs do
  `fetch`).

### Conexão (OAuth)

- **Início** (`GET /painel/integracoes/instagram/conectar/<cliente>[?conta=<ulid>]`):
  route handler, não página — um redirecionamento feito durante a
  renderização sai, no build de produção, como `<meta http-equiv="refresh">`
  num 200. Ordem do Laravel: `view` no cliente (por ULID sem escopo; 403/404),
  `reconnect` na conta do `?conta=` (do mesmo cliente e do Instagram, senão
  404) ou `create`; sem as credenciais, volta ao cliente com o texto do `.env`.
  Sem sessão vai para o login voltando aqui; usuário do cliente vai para o
  portal; com o Redis fora, volta ao cliente com
  `?erro=instagram-indisponivel`.
- **Pedido de autorização no Redis** (adaptação 11): `state` de 40
  caracteres alfanuméricos; a chave é o SHA-256 do `state` (o `state` em si não
  fica guardado), com usuário, **sessão**, cliente, conta e validade de 15 min
  (TTL igual). O callback retira o pedido com `GETDEL` (uso único e atômico:
  dois callbacks com o mesmo `state` não passam os dois) e confere o hash em
  tempo constante. Um pedido por `state`, não um por sessão: duas
  autorizações abertas em abas diferentes concluem cada uma a sua
  (INSTAGRAM-380). O `rj_session` continua `SameSite=Lax` (a volta do
  Instagram é navegação de topo entre sites).
- **Callback** (`/api/oauth/instagram/callback`, a URL nova a cadastrar no app
  da Meta; padrão de `IG_REDIRECT_URI`): (1) retira o pedido; (2) usuário,
  sessão e validade → senão 403; (3) cliente do pedido sem escopo (arquivado →
  404) e `view` + `create` (403); (4) `error` (cancelou, motivo sem controles e
  com até 300 caracteres); (5) sem `code`; (6) code → token curto → token longo
  → `/me` no orçamento de 8 s; (7) escopos; (8) grava. Erro da API vira a
  mensagem acionável; o callback nunca responde 500 por erro da API.
- **Escopos obrigatórios** (decisão, INSTAGRAM-382): sem
  `instagram_business_basic` ou `instagram_business_content_publish` nada é
  gravado e a mensagem diz o que aceitar (no Laravel a conta ficava conectada
  e o primeiro post falhava com código 10); sem
  `instagram_business_manage_comments` a conta conecta, com o aviso de que o
  primeiro comentário não sai. As permissões em texto são aparadas
  (`permissionsFrom`): no Laravel o ", " gravava " instagram_business_…", e
  aqui a conferência recusaria a conta que tem todas.
- **Escopo de métricas** (decisão e divergência do Laravel, INSTAGRAM-022,
  METRICAS-222): `INSTAGRAM_SCOPES` pede quatro escopos, nesta ordem —
  `instagram_business_basic`, `instagram_business_content_publish`,
  `instagram_business_manage_comments` e `instagram_business_manage_insights`
  (`INSIGHTS_SCOPE`). O Laravel pedia só os três primeiros, e sem o quarto a
  Meta responde o código 10 em todo insight: a coleta marcava toda conta para
  reconectar e a publicação parava (seção 27). O de métricas **não é
  obrigatório**: sem ele a conta conecta, o retorno ganha
  `INSIGHTS_SCOPE_WARNING` (junto do de comentários, quando os dois faltam) e
  um aviso no log, e a coleta não chama os insights da conta. Para contas de
  clientes a Meta só o concede com Advanced Access (App Review e Business
  Verification; DEPLOY.md, roteiro 11.1). Sem `permissions` na troca do code,
  valem os escopos pedidos (como antes), já com o quarto.
- **Avisos de permissão nas telas** (decisão): a seção "Contas conectadas" da
  página do cliente e a Saúde das integrações leem `scopes` e, para a conta cuja
  lista gravada não tem a permissão de métricas (ou a de comentários), mostram
  em âmbar (`WARN_TEXT`, 4,5:1) "Métricas indisponíveis: reconecte e aceite a
  permissão de métricas." (e "Primeiro comentário dos posts não será publicado:
  reconecte e aceite a permissão de comentários."), `scopeNotices`. O aviso não
  bloqueia nada: a conta continua "Conectada", conta como "Saudáveis" e
  publica. Na página do cliente, essa conta ganha também o "Reconectar" (neutro,
  com a policy `reconnect`), que no Laravel só aparecia para a conta que precisa
  reconectar (CLIENTES-140): o aviso manda reconectar, e o botão tem de estar
  lá. `scopes` nulo (permissões desconhecidas) não mostra aviso; a conta importada do Laravel
  traz a lista que ele gravou — as três permissões que ele pedia, sem a de métricas —, então
  aparece com o aviso até alguém reconectá-la aceitando todas as permissões (DEPLOY.md, roteiro
  11.1). O aviso vem **só da lista gravada**: o código 10 que a Meta devolve na coleta não grava
  nada no banco e não muda a tela (fica só no log; seção 27).
- **Gravação** (`persistInstagramConnection`, na transação): trava por conta
  (`pg_advisory_xact_lock` do `instagram:<external_id>` + `FOR UPDATE`) para
  dois callbacks da mesma conta se enfileirarem em vez de um cair na chave
  única; identidade `instagram` + `external_id` (o `user_id` do `/me`), sem
  escopo e com as desconectadas. Conta **ativa** em outro cliente → recusa,
  com o @ gravado e sem o nome do outro cliente. Token longo cifrado,
  validade devolvida (senão 60 dias), `token_refreshed_at`, consentimento
  (`consent_given_at/by`) e as linhas de auditoria: `created`/`updated` das
  colunas auditáveis e o `consent` com o token em `token_mascarado` (a
  auditoria descarta qualquer chave `token`, §5.2).
- **"Desconectar"** (decisão, INSTAGRAM-383; o Laravel não tinha como):
  página do cliente e Saúde das integrações, para quem tem `delete` na conta;
  na transação, com a linha travada, apaga os tokens e exclui a conta (soft
  delete), auditada como `deleted` com quem desconectou. Os posts continuam
  apontando para ela. O motor carrega a conta mesmo excluída e falha o post de
  vez com mensagem própria (`accountRemovedMessage`): "A conta @x foi
  desconectada do sistema e o post não foi publicado. Conecte a conta de novo
  na página do cliente e use "Publicar de novo"." (revisão E3,
  DESCONECTAR-POSTS-FALHAM-DE-VEZ; antes caía em "não tem conta do Instagram
  vinculada", INSTAGRAM-229, que mandava escolher outra conta). Não há pausa:
  o diálogo e o aviso de desconexão dizem que os posts agendados que vencerem
  com a conta desconectada falham e que, depois de reconectar, é preciso usar
  "Publicar de novo" em cada um. Ao reconectar no mesmo cliente, o aviso de
  sucesso diz quantos posts falharam no intervalo e onde estão ("Publicações
  com falha", no Painel; `persistInstagramConnection` →
  `failedWhileDisconnected`). O diálogo também avisa que, se a conta for para
  outro cliente, as métricas já coletadas vão junto (`metrics_account_daily`
  não tem `client_id`; PENDENCIAS, "Melhorias depois da troca"). Testes:
  `tests/integration/instagram/disconnect-reconnect.test.ts` e
  `tests/unit/instagram/integration-rules.test.ts`. Conectar a mesma conta de novo restaura o
  registro — neste cliente ou em **outro**: a conta desconectada fica livre, ao
  contrário do Laravel, em que a excluída continuava presa ao cliente antigo
  (INSTAGRAM-039). Os posts do cliente antigo que ainda apontam para ela são
  recusados pelo motor por conta de outro cliente (INSTAGRAM-060, passo C2).
- **Retorno à página do cliente** (adaptação 20): o texto variável (o @, o
  cliente, a data, o motivo do Instagram) vai num aviso de leitura única no
  Redis, na chave do **usuário**, por 5 minutos; a URL leva só o id
  (`?retorno=<id>`) e a página o retira (`GETDEL`) e mostra no alerta do topo.
  Ninguém monta link com mensagem falsa e ninguém lê o aviso de outro. Com o
  Redis fora, as chaves fixas `?aviso=instagram-conectado` /
  `?erro=instagram-falhou` dão o texto genérico.
- **State inválido:** o `forbidden()` num route handler devolve 403 vazio,
  então o callback monta a página (`standaloneErrorResponse`: "Autorização do
  Instagram recusada", a mensagem do Laravel, o que fazer e "Ir para
  Clientes"), sem script e sem o `code` nem o `state` no corpo
  (INSTAGRAM-185). O início usa o mesmo helper para o 403/404.

### Renovação dos tokens

- Agendador `renovar-tokens` (`0 3 * * *`, UTC) → job `refresh-social-tokens`
  (fila `default`, uma tentativa) → `refreshInstagramTokens`, com o contexto
  de sistema. Sem comando de console (adaptação 4): as linhas "{@conta}
  ({cliente}): {renovado|expirado|adiado}" e o resumo vão para o log e para o
  resultado do job (`lines` e `summary`, sem segredo; o mesmo no
  `refresh-cloud-tokens`). Cliente arquivado aparece como "cliente", como o
  `with('client')` do Laravel, que respeita o soft delete.
- Elegíveis: Instagram, `connected`, não desconectada, vence em até 10 dias
  (inclusive as vencidas) e token com ao menos 24 h (`token_refreshed_at`, ou
  `updated_at` nas antigas); a consulta e a regra pura
  `isTokenRefreshEligible` são conferidas uma contra a outra nos testes.
- Por conta, a chamada à API fica **fora** da transação; a gravação é
  condicional (o token cifrado lido e a conta ainda conectada e não excluída,
  com `FOR UPDATE`). Senão a renovação é **descartada** (`superseded`): um 190
  que chega depois de alguém reconectar não marca a conta nova, e duas
  renovações simultâneas avisam no máximo uma vez.
- Erro transitório → nada muda ("adiado"). Erro permanente → `expired`,
  `last_error` acionável, token mantido, auditoria e
  `notifySocialAccountExpired` (§23) **na mesma transação**; o e-mail
  "Reconecte o Instagram" sai pelo `MailOutbox` depois do commit, e a linha em
  `notifications` vai junto. Conta conectada sem token (ou com a cifra
  ilegível) falha antes do HTTP com o 190 (INSTAGRAM-384). Exceção que não é
  da API interrompe a passada, como no Laravel (INSTAGRAM-052).

### Webhook

- `GET/POST /api/webhooks/instagram` (recadastrar na Meta; adaptação 12),
  público, sem sessão e fora das Server Actions. GET: parâmetros `hub.*` com
  ponto; token de verificação comparado em tempo constante; 200 `text/plain`
  só com o `hub.challenge`. POST: corpo **bruto** lido em bytes até 256 KB
  (acima, 413), HMAC-SHA256 com `IG_APP_SECRET` comparado em tempo constante
  com o `X-Hub-Signature-256`; corpo que não é objeto JSON → 400 (a lista
  JSON também: o `is_array` do PHP a aceitava, mas a Meta só manda objeto —
  divergência registrada, INSTAGRAM-129); senão
  enfileira `process-instagram-webhook` (o job some do Redis ao terminar: o
  evento traz texto de terceiros) e responde na hora 200 "EVENT_RECEIVED";
  Redis fora → 503 (a Meta tenta de novo). Respostas são textos fixos.
- **Rate limit das recusas** (§10; no Laravel não havia, INSTAGRAM-370): cada
  403 conta por IP (`webhookRejected`, 30 por minuto); acima disso, 429 sem
  log. A entrega assinada nunca é barrada.
- O worker só registra: log "Webhook do Instagram recebido" e a linha de
  auditoria `webhook`/`instagram.{campo}`, ligada à conta quando o `entry.id`
  é de uma conta não desconectada. Nenhum outro efeito. O evento de uma conta
  que não existe mais (desconectada ou de um cliente excluído de vez) é
  registrado sem alvo, como no Laravel (INSTAGRAM-130); o que isso guarda, por
  quanto tempo e como fazer a Meta parar de mandar: seção 30, "Evento do
  Instagram depois da exclusão" (o sistema não assina nem cancela eventos de
  conta na Meta).
- **Texto de terceiros limpo** (`cleanWebhookValue`): antes da busca da conta,
  do log e da auditoria, valores e chaves do evento perdem o NUL, os demais
  controles C0 (tabulação e quebra de linha ficam) e os controles de direção
  (`cleanMultilineText`). O Postgres recusa o NUL em `text` e o `\u0000` em
  `jsonb` (22021/22P05): sem isto o job falhava e o evento se perdia. A
  assinatura continua conferida sobre o corpo bruto, antes da limpeza.
- **Entrega repetida** (decisão): a Meta entrega pelo menos uma vez, e a mesma
  entrega duas vezes vira dois jobs e duas linhas de auditoria, como no
  Laravel. Não há trava nem deduplicação porque o evento não muda estado
  nenhum (só é registrado); se um dia os eventos ganharem tratamento (a caixa
  de entrada de comentários, que nem o Laravel tem: é um TODO no job), a
  deduplicação entra junto.

### Registro de chamadas (`PublishLogger`)

- `recordPublishSuccess(db, post, stage, request, response?)` e
  `recordPublishFailure(db, post, stage, request, error, response?)`, com
  `post = { id, publishAttempts, socialAccountId }`. Gravam em `publish_logs`
  com `attempt` = `publish_attempts` + 1 e passam tudo pela máscara antes:
  por chave (`access_token`, `client_secret`, `refresh_token`, `token`,
  `app_secret`, em qualquer profundidade) e por valor (o token e o refresh
  token da conta do post e o segredo do app, inteiros ou codificados); chaves
  e valores texto perdem o NUL e os controles de direção (`cleanMultilineText`:
  a resposta crua da Meta vai para o `jsonb`). Falha
  da API sem resposta grava `{error: {code, error_subcode, type, http_status,
  fbtrace_id, error_user_msg, network}}` sem os nulos.

### Telas

- **Saúde das integrações** (`/painel/integracoes`): só agência com
  `integrations.manage` (criador → 403 com `titleOrHttpInterrupt`; usuário do
  cliente vai para `/portal` pelo layout; o item do menu só aparece para quem
  pode abrir). Quatro indicadores e uma linha por conta dos clientes que a
  pessoa alcança (`tenantScope`), com semáforo (ponto `aria-hidden` com
  `title`; o "Status: {rótulo}" em texto para leitor de tela), validade do
  token ("indisponível", "vencido há {n} dia(s)", âmbar abaixo de 7, com o
  arredondamento do PHP), cota da janela corrente do espelho local
  (`publishing_quotas`, iniciada nas últimas 24 h; senão "indisponível" —
  quem grava é o motor do C2), último erro, "Reconectar", "Desconectar" e o
  histórico. **Ordem em pt-BR** pela collation ICU (sem diferenciar
  maiúsculas nem acentos), como as outras listas, com a conta de cliente
  removido primeiro (decisão, INSTAGRAM-369; o Laravel ordenava por bytes).
- **Histórico:** componente cliente com um painel aberto por vez; cada
  abertura chama a Server Action `historicoPublicacao`, que carrega a conta por
  ULID sem escopo e autoriza de novo (`view` na conta + `viewAny` em
  `publish_logs`: outra conta → 403, inexistente → 404); nada do navegador vale
  como permissão (INSTAGRAM-358). As 20 chamadas mais recentes dos posts
  atuais da conta, sem post excluído, com o texto técnico do erro. Queda de
  rede vira aviso de "sem conexão" (`callActionSafely`); o botão continua
  montado com `aria-expanded`, então o foco fica nele.
- **Página do cliente:** o bloco "Contas conectadas" (`InstagramAccountsSection`)
  com "Conectar Instagram" (`create`), "Reconectar" quando a conta precisa
  (`reconnect`) — ou, neutro, quando falta a permissão de métricas ou de
  comentários (ver "Avisos de permissão nas telas", acima) — e
  "Desconectar" (`delete`, com confirmação). "Conectar" e
  "Reconectar" são `<a>` comuns, sem prefetch: cada visita cria um pedido de
  autorização. A nuvem virou o bloco "Arquivos na nuvem" no passo C3 (seção 26).
- Todo texto com dado do usuário (@, nome de cliente, erro da API, motivo do
  Instagram) quebra em qualquer ponto (`min-w-0` + `[overflow-wrap:anywhere]`);
  os tons de texto passam de 4,5:1 (`amber-700` no lugar do `amber-600` do
  Laravel; `slate-500` no "desde HH:MM"), conferidos nos e2e.
- O portal não tem nada disso (nenhuma rota, menu ou texto técnico).

### E2E com as APIs falsas

- `scripts/e2e-fake-apis.mjs`, iniciado pelo `webServer` do Playwright na
  porta do app + 1000 (`E2E_FAKE_APIS_PORT`): responde a troca do code, o
  token longo, o `/me` e a renovação com as fixtures reais, sem estado — o
  cenário (id, @, permissões, falha 190) vai no próprio `code`, e o token carrega
  o cenário até o `/me`. O servidor do e2e recebe `INTEGRATIONS_FAKE_BASE_URL`
  e credenciais falsas.
- A ida ao Instagram é interceptada com `page.route` na rota "Conectar": o
  teste busca a resposta sem seguir o redirecionamento, confere a URL de
  autorização e o `state`, e devolve ao navegador o callback com o `code` do
  cenário. Esses testes bloqueiam o service worker (a navegação atendida por
  ele não passa pelo roteamento do Playwright) e fazem
  `unrouteAll({ behavior: 'wait' })` no fim. Um teste à parte conecta com o
  service worker ativo, como em produção (a volta do Instagram vem de outro
  site e passa por ele): intercepta só `https://www.instagram.com/**` e
  confere que a navegação de volta foi atendida pelo service worker
  (`workerStart` da navegação maior que zero).

### Decisões registradas

- Pedido de autorização no Redis, um por `state`, preso ao usuário e à
  sessão (INSTAGRAM-029, INSTAGRAM-380).
- Callback em `/api/oauth/instagram/callback` e webhook em
  `/api/webhooks/instagram`: recadastrar as duas URLs no app da Meta na troca.
- Escopos obrigatórios conferidos na conexão (INSTAGRAM-382).
- "Desconectar" e a conta desconectada livre para outro cliente
  (INSTAGRAM-383, INSTAGRAM-039).
- Retorno do OAuth por aviso de leitura única no Redis; página 403 própria do
  callback (INSTAGRAM-184, INSTAGRAM-185).
- Renovação com gravação condicional e "descartado"; conta sem token falha
  antes do HTTP (INSTAGRAM-384).
- Rate limit só nas recusas do webhook (INSTAGRAM-370); texto de terceiros do
  evento limpo antes de gravar; entrega repetida registrada duas vezes, sem
  trava (o evento não muda estado).
- Prazo de 8 s por chamada cobrindo a conexão; sem seguir redirecionamento
  (INSTAGRAM-200).
- `error_user_msg` sem segredos (INSTAGRAM-387); consentimento com o token em
  `token_mascarado` (INSTAGRAM-043).
- Ordem da Saúde em pt-BR (INSTAGRAM-369).
- Hosts fixos em produção; o servidor falso só em loopback e fora de produção.

### Contratos para o C2

- **Cliente:** `getInstagramClient()` devolve `InstagramApi`; o motor usa
  `get(path, token, query)` e `post(path, token, params)` (form-urlencoded,
  `access_token` no corpo do POST e na query do GET, booleano como "1", nulo
  não enviado). `path` sem versão (`/{external_id}/media`): o cliente põe
  `IG_API_VERSION`. Erros chegam como `InstagramApiError` (`isPermanent()`,
  `isTokenInvalid()`, `isPermissionDenied()`, `isRateLimit()`, `apiCode`,
  `httpStatus`, `network`, `actionableMessage()`); resposta sem `id` →
  `InstagramApiError.malformed('resposta sem id de container')` (transitório).
  Ids da Meta sempre texto. Nos jobs, sem orçamento (só o prazo de 8 s por
  chamada).
- **Token:** `readSecretColumn(conta.accessToken)` (em `tokens.ts`); `null`
  (sem token ou cifra ilegível) é o 190 antes do HTTP, com a mensagem "A conta
  {@handle} não tem token de acesso: reconecte-a." (como a renovação faz).
  Token nunca em payload de job, log, `publish_logs` ou mensagem.
- **Conta:** publicar só com `connection_status = connected`, `deleted_at`
  nulo e `client_id` igual ao do post (a conta desconectada pode ter ido para
  outro cliente). O 190 do motor marca a conta `expired` por UPDATE condicional
  com auditoria `updated` e **não** chama `notifySocialAccountExpired`
  (INSTAGRAM-351): o aviso é o `notifyPostPublishFailed`.
- **Registro:** `recordPublishSuccess`/`recordPublishFailure` a cada chamada,
  com o `access_token` no `request` (sai mascarado). A Saúde lê
  `publish_logs` pelos posts da conta (`posts.social_account_id`).
- **Cota:** o espelho em `publishing_quotas` (`window_start`, `used_count`,
  `quota_total`, `checked_at`) é o que a Saúde mostra; o cache de 5 min vai no
  Redis com o `REDIS_PREFIX` (adaptação 10).
- **Agendamentos que faltam:** `despachar-publicacoes`, `checar-containers` e
  a poda do `publish_logs` com mais de 90 dias no `limpar-logs` (02:50,
  CLIENTES-170, INSTAGRAM-123); os nomes dos jobs do motor já estão em
  `src/server/jobs/queues.ts`, com uma tentativa e sem `jobId` que deduplique
  (adaptação 2).
- **Avisos:** `notifyPostPublished`, `notifyPostPublishFailed` (com o push) e
  `notifyPostRescheduledByQuota` na transação que muda o post, com o
  `MailOutbox` esvaziado depois do commit (§23); ao ligar a falha,
  `receivesAgencyPush` passa a incluir quem a recebe.
- **E2E:** o servidor falso ganha as rotas de publicação
  (`/{id}/media`, `/{container}?fields=status_code,status`,
  `/{id}/media_publish`, permalink, `/comments`,
  `/content_publishing_limit`) com as fixtures de `tests/fixtures/instagram`.

### Testes

- Unitários: `tests/unit/instagram/errors.test.ts` (classificação e
  mensagens acionáveis), `secret-mask.test.ts`, `integration-rules.test.ts`
  (validade, "Token vence em", elegibilidade da renovação, escopos, textos),
  `profile.test.ts` (`/me`, ids grandes, permissões, buckets de uso),
  `endpoints.test.ts` (hosts e servidor falso) e, em
  `tests/unit/lib/env.test.ts`, a recusa do servidor falso em produção.
- Integração (Postgres e Redis reais, `fetch` interceptado com as fixtures):
  `tests/integration/instagram/client.test.ts`, `oauth.test.ts` (início,
  callback feliz, `state` ausente/inválido/expirado/reutilizado/de outra
  sessão/de cliente fora do alcance, corrida do mesmo `state`, cancelado, sem
  code, 190, rede, reconectar, outro perfil, conta de outro cliente, escopos
  negados, duas abas, dois callbacks da mesma conta em clientes diferentes
  ao mesmo tempo, duplo clique em "Desconectar", desconectar e reconectar,
  perfil do `/me` com NUL, permissões com espaço, rota do callback, nenhum
  token no banco em claro, na auditoria, no log ou no Redis),
  `token-refresh.test.ts` (elegíveis, aviso uma vez, owner/admin, cliente
  arquivado com "cliente" na linha, `error_user_msg` com NUL sem parar a
  passada, transitório, sem token, exceção, corridas, agendador, resultado do
  job com as linhas),
  `webhook.test.ts` (inclusive NUL e controles de direção no texto de
  terceiros, a lista JSON recusada e a entrega repetida),
  `publish-logger.test.ts` (inclusive NUL em chaves e valores), `pages.test.ts`
  (Saúde por papel, ordem, semáforo, histórico, página do cliente, retorno) e
  `schema.test.ts`;
  as policies em `tests/integration/authz/policies.test.ts`.
- E2E (celular e desktop, `tests/e2e/instagram.spec.ts`): conectar pelo
  detalhe do cliente até a conta aparecer conectada, cancelado, 190, motivo
  longo sem espaço, reconectar e desconectar, desconectar pela Saúde (diálogo
  com @ e cliente longos sem vazar a 390 px, aviso de sucesso, foco fora do
  `<body>` e a conta já desconectada por outra aba, com o aviso de 404 e o
  foco de volta no botão), conexão com o service worker ativo, `state`
  inválido (403), Saúde
  com conta saudável, expirando, expirada e cota esgotada, @ e erro longos sem
  rolagem lateral (na página e em cada elemento da lista: o cartão da Saúde
  tem `overflow-hidden` e esconderia o vazamento da conferência da página),
  histórico com o erro técnico longo, contraste dos estados novos, foco nunca
  no `<body>` e o portal sem nada disso.

## 25. Fase C — motor de publicação: como ficou e decisões

O desenho é o do Laravel (`../app/Jobs/Publishing`, `../app/Services/Publishing`,
INSTAGRAM-053 a INSTAGRAM-123): despachante → `create-container` → (60 s)
`check-container-status` → (60 s a cada IN_PROGRESS, até 5 min) →
`publish-container`; carrossel grande: `create-container` → `create-container`
(sem atraso) até criar o pai. Retry é regra de negócio no post (backoff
1m/5m/15m/1h/4h, `next_attempt_at`, `publish_attempts`, a 6ª falha é a última);
na fila, uma tentativa.

### Onde fica

- `src/shared/rules/publishing.ts` (puro): constantes do motor
  (`PUBLISHING_ENGINE`: 20 por passada, 60 s, prazo de 5 min, 4 filhos por
  execução, cache de 300 s), backoff (`backoffMinutesAfter`, `nextAttemptAt`,
  `failureOutcome`), cota (`PublishingLimit`, `publishingLimitFromApi`,
  `nextFreeWindowStart`), parâmetros do container (`ContainerData`,
  `containerParams`), a decisão de rodar (`createContainerDecision`), o prazo
  (`processingDeadlinePassed`), as mensagens do motor (INSTAGRAM-147 a
  INSTAGRAM-155), as linhas dos "comandos" e o que a página do post mostra
  (`safePermalink`, `attemptsLabel`, `RETRY_MESSAGES`).
- `src/server/integrations/instagram/publisher.ts`: `SocialPublisher` (a
  interface que o motor usa) e `InstagramPublisher` sobre o `get`/`post` do
  cliente do passo C1; `getSocialPublisher()` em `index.ts`. Ids da Meta só
  com letras, dígitos, `_` e `-` (senão, resposta malformada): o id entra no
  caminho da chamada seguinte.
- `src/server/modules/publishing/`: `engine.ts` (os três jobs), `dispatcher.ts`
  (despachante, rede de segurança e poda do log), `failure.ts` (tratador de
  falhas), `quota.ts` (leitura com cache, espelho, consumo), `bridge.ts`
  (ponte de mídia pública), `records.ts` (leituras do motor, todas com
  `tenantScope(systemContext(), …)` — também as do tratador e da ponte), `step-lock.ts` (trava de passo), `errors.ts`
  (classificação e mensagem para o post), `publish-logger.ts` (passo C1) e
  `actions/retry-post.ts` ("Publicar de novo").
- Worker: processadores `dispatch-due-posts`, `check-containers`,
  `create-container`, `check-container-status`, `publish-container` e
  `cleanup-logs` (`src/worker/processors.ts`); agendadores
  `despachar-publicacoes` e `checar-containers` (`* * * * *`) e `limpar-logs`
  (02:50) em `src/server/jobs/schedulers.ts`, todos em UTC.
- Tela: seção "Publicação no Instagram" da página do post
  (`src/components/posts/post-publication-section.tsx`, dados em
  `getPostDetail().publication`) e a Server Action `publicarDeNovo`
  (`src/app/_actions/publishing.ts`).

### Concorrência e idempotência

- Payload de todo job: `{postId, version}`, nunca o token; versão diferente da
  atual → nada. Sem `jobId` (adaptação 2): retry, lotes e reconsultas
  enfileiram o mesmo par de propósito (INSTAGRAM-363).
- Três camadas, de fora para dentro: (1) **trava de passo** do post
  (`pg_try_advisory_lock` numa conexão dedicada, chave `publishing-post:{id}`):
  dois jobs do mesmo post nunca rodam juntos — quem não a pega sai com
  `busy`, sem fazer nada (lição 9 da Fase B; o Laravel não tinha); (2) o
  **lock de publicação** do Laravel (`acquirePublishLock`, UPDATE condicional
  com `rowCount = 1`, 15 min); (3) **gravação condicional** depois de toda
  chamada à API: só grava se o post continua "Publicando", na mesma versão e
  não excluído (`updatePublishing`); o tratador de falhas trava o post
  (`FOR UPDATE`) e só grava com status "Publicando" e a mesma versão, então
  duas checagens que veem ERROR geram uma falha e um aviso por pessoa.
- **A sessão da trava pode cair** (Postgres reiniciado, conexão derrubada;
  revisão E3): a conexão dedicada tem ouvinte de erro, o passo recebe o aviso
  por `AbortSignal` (`HeldLock`, `withTryAdvisoryLock` em
  `src/server/modules/publishing/step-lock.ts`), e o passo do container chama
  `lock.assertHeld()` antes de gravar a marca e de chamar o `media_publish`.
  Com a trava perdida, o passo para sem publicar nem marcar, sem jobs
  seguintes (`outcome: 'lock_lost'`), e a conexão quebrada é descartada
  (`release(true)`, sem `pg_advisory_unlock`); o próximo job pega a trava e
  publica uma vez só (`tests/integration/publishing/races.test.ts`: "a
  conexão da trava do post cai antes do media_publish (Postgres reiniciado):
  o passo para sem publicar nem marcar, sem jobs seguintes; o job seguinte
  pega a trava e publica uma vez só").
- Os jobs seguintes entram na fila só depois de a trava de passo sair. As
  rotinas (despachante e rede de segurança) têm trava própria
  (`publishing-routine:*`): "sem sobreposição" do Laravel.
- `external_post_id` é gravado logo depois do `media_publish`, antes de
  qualquer outra chamada; a reexecução retoma dali sem publicar de novo.
- A marca de `media_publish` sem resposta (`publish_meta.publish_unconfirmed`)
  entra no mesmo UPDATE condicional que renova o lock, antes da chamada; o
  `publish-container` que a encontra (job reentregue depois de o processo
  morrer) reconsulta o container em vez de chamar de novo (decisão M10,
  abaixo).

### Decisões registradas (divergências e lacunas do Laravel)

- **Filtro de versão antes do limite (INSTAGRAM-227, revisão E3):** o
  despachante aplica a aprovação no SQL antes do `LIMIT` (20, ou `--limite`):
  `postScopes.approvalAllowsPublishing()` (aprovação dispensada ou
  `approved_version = current_version`). No Laravel o limite vinha antes do
  filtro, e 20 posts presos com a aprovação de outra versão (os que vêm do
  Laravel, INSTAGRAM-228) ocupariam todas as vagas de toda passada: o válido
  não sairia nunca. Os presos são lidos numa segunda consulta
  (`postScopes.approvalOfOtherVersion()`) só para as linhas de log de pulados;
  `listPostsDueForPublishing` (CLI `posts:due`) usa o mesmo escopo
  (`tests/integration/publishing/dispatch.test.ts`: "20 posts vencidos com a
  aprovação de outra versão (presos do Laravel, INSTAGRAM-228) não ocupam as
  vagas da passada: o válido sai e os presos ficam no log como pulados
  (divergência de INSTAGRAM-227)"). O aviso na página do post para esses
  presos ficou para depois da troca (PENDENCIAS); o importador já os lista por
  ULID (seção 31).
- **Sem reserva de cota (INSTAGRAM-374):** a checagem só lê `quota_usage`
  (cache de 5 min no Redis) e o espelho sobe ao publicar, como no Laravel;
  quem barra o excedente é a própria API. O "com reserva" que o §6 dizia foi
  corrigido.
- **Cliente arquivado não publica (INSTAGRAM-364):** o despachante não o pega
  e o `create-container` sai sem chamar a API (o Laravel publicava).
- **Conta revalidada na checagem e na publicação (INSTAGRAM-348):** conta que
  sumiu, mudou de cliente ou precisa reconectar no meio do caminho → falha
  permanente sem usar o token. Exceção: com a mídia já publicada
  (`external_post_id` gravado), o post vira "Publicado" sem permalink nem
  comentário — marcar "Falhou" levaria a um "Publicar de novo" que duplicaria
  o post no perfil.
- **Finalização presa (INSTAGRAM-347):** a rede de segurança retoma o post
  "Publicando" com `external_post_id` e lock vencido; o `publish-container`
  busca o permalink e conclui sem novo `media_publish`.
- **Filho de carrossel com mídia excluída (INSTAGRAM-349):** falha permanente
  com o nome do arquivo (no Laravel, erro transitório e retry inútil).
- **Cota esgotada no meio de um carrossel (INSTAGRAM-373)** e **container
  mantido vencido (INSTAGRAM-225):** container e `publish_meta` saem juntos —
  filhos com mais de 24 h nunca são reaproveitados.
- **Ponte solta depois de publicar com proteção (INSTAGRAM-350):** a falha
  vira aviso e a publicação segue concluída.
- **Reproduzido como no Laravel:** o motor não confere a plataforma da conta
  (INSTAGRAM-353; o composer só lista contas do Instagram); o pai do carrossel
  é criado sem consultar o status dos filhos (INSTAGRAM-372); o consumo da
  cota procura a janela com 24 h fixas (INSTAGRAM-354); permalink que falhou
  fica nulo (INSTAGRAM-233, e a tela diz "Link do Instagram indisponível"); o
  190 em HTTP 5xx é transitório para o post mas marca a conta (INSTAGRAM-218).
- **Texto de terceiros:** o `status` do container, o `error_user_msg` e o
  permalink passam por `cleanMultilineText`/`cleanSingleLineText` antes de ir
  para `last_error`, `publish_logs` e a coluna do link (o Postgres recusa NUL).
  O link só aparece em tela com https do instagram.com (`safePermalink`).
- **"Publicar de novo" (POSTS-340, INSTAGRAM-379, INSTAGRAM-389):** a página
  do post "Falhou" mostra o motivo, "Tentativa N de 6", a próxima tentativa
  automática no fuso do cliente e o botão (permissão `reschedule`; some no
  motivo "já publicado" e quando um `media_publish` ficou sem resposta e a
  falha foi definitiva — 6ª tentativa, conta desconectada ou reconsulta que
  falhou de vez —, abaixo), que é o reagendamento para agora (`applyReschedule`, as regras do calendário): com
  a aprovação valendo, "Agendado" com tentativas, erro e lock zerados, e o
  despachante o pega em até um minuto; com a aprovação de outra versão, volta
  para rascunho. A entrada passa pelo schema (`retryPostSchema`; o que não é
  ULID → 404). Reconectar a conta continua sem devolver nada à fila. O
  portal mostra só o status.
- **O container acompanha o conteúdo (INSTAGRAM-226, INSTAGRAM-090):** o
  container que uma falha transitória no `media_publish` manteve é a defesa
  contra publicar em dobro — o retry o reconsulta e para em PUBLISHED se a
  Meta publicou apesar do erro (o prazo de 8 s estourou, por exemplo). Por
  isso o reagendamento ("Publicar de novo" ou calendário) o **mantém**
  (`clearedFailureColumns({ keepContainer })`, só a data mudou — também
  quando a aprovação era de outra versão e o post volta para rascunho), e a
  edição o
  **descarta** com `publish_meta` quando muda o que vai nele — tipo, legenda,
  conta ou mídia, com quadro e capa (`containerContentKey`), em qualquer
  status —, para o Instagram não publicar a versão antiga (a lacuna do
  Laravel). Mudar só a data ou o primeiro comentário o mantém, em qualquer
  status e também quando a versão nova manda o post "Falhou" com aprovação de
  volta para rascunho (a aprovação era de outra versão): aprovado de novo, o
  motor reconsulta o mesmo container (`updatePostRecord`). Risco
  residual, registrado: editar o conteúdo depois de um `media_publish` que
  estourou o prazo mas saiu pode gerar um segundo post (o novo container não
  tem como saber do antigo); o mesmo vale para reagendar mais de 24 h depois
  da falha (o container vencido sai no `enterPublishing`, INSTAGRAM-225), para
  o post "Publicando" ou "Falhou" importado do Laravel com container e sem a
  marca abaixo (o importador decide a marca pelo `publish_logs`, seção 31)
  e para a chamada sem resposta que a Meta ainda processa quando a
  reconsulta já lê FINISHED — a de um processo morto (a rede de segurança
  passa a cada minuto e pode reconsultar segundos depois da queda) ou a que
  estourou o prazo de 8 s sem queda nenhuma (o retry reconsulta 1 min
  depois): o `media_publish` sai de novo no mesmo container, a Meta não
  publica o mesmo container duas vezes, mas a recusa dessa segunda chamada é
  lida como "não saiu" — com o retry automático, a reconsulta seguinte acha
  PUBLISHED; na recusa permanente ou na 6ª, o container sai e o "Publicar de
  novo" ficava à mão. A janela já existe no Laravel e dependia de um
  clique. **Fechada na Fase E** ("Publicação em dobro por clique"): o
  `media_publish` sem resposta grava também o instante em
  `publish_meta.unanswered_at` (`PUBLISH_UNANSWERED_AT_META_KEY`,
  `hasUnansweredPublish`), que, diferente da marca de "sem resposta", **não
  sai** com a reconsulta FINISHED. Enquanto ele existe, a recusa de uma
  chamada seguinte no mesmo container não prova que nada saiu: o tratador
  mantém o container com a marca em vez de descartá-lo, o "Publicar de
  novo" cego é recusado com o que conferir (409) e o calendário, depois de
  conferido o perfil, devolve o post à fila com o mesmo container — a
  reconsulta acha PUBLISHED e não cria outro. O mesmo vale quando a
  reconsulta seguinte não responde (rede, conta que caiu) depois do prazo
  de processamento: o `publish-container` enfileirado depois do FINISHED
  pode não rodar (processo ou Redis caiu), a rede de segurança reconsulta
  o post e, se essa reconsulta cair, o tratador mantém o container com só
  o `unanswered_at` como mantém o marcado, devolvendo a marca
  (`hasUnconfirmedPublish || hasUnansweredPublish` no
  `unconfirmedUnanswered`): o retry o reconsulta, e na falha definitiva o
  "Publicar de novo" cego continua recusado. O instante sai com o
  container (PUBLISHED, ERROR, EXPIRED, edição do conteúdo, container
  vencido) e com o id da mídia gravado. Sem chamada anterior sem resposta,
  a recusa permanente continua descartando o container e o "Publicar de
  novo" continua valendo (nada saiu). Testes:
  `tests/integration/publishing/resilience.test.ts` ("publicação em dobro
  por clique (§25, Fase E): prazo do media_publish → reconsulta FINISHED →
  a segunda chamada é recusada (código 100) → …", "publicação em dobro (§25,
  Fase E): depois da reconsulta FINISHED o publish-container enfileirado se
  perde (processo ou Redis caiu); …", "publicação em dobro (§25, Fase E): a
  reconsulta que cai na 6ª tentativa depois de um FINISHED mantém o
  container…", "sem chamada anterior sem
  resposta, a recusa permanente do media_publish continua descartando o
  container…" e "com o id da mídia gravado, as duas marcas (sem resposta e
  o instante) saem do publish_meta"). Continua aberto o resto do risco
  residual acima (edição do conteúdo, mais de 24 h, importado sem marca),
  em que o container novo não tem como saber do antigo.
- **O container de um `media_publish` sem resposta só sai quando alguém
  responde (decisão, M10):** a marca `publish_meta.publish_unconfirmed`
  (`PUBLISH_UNCONFIRMED_META_KEY`, `hasUnconfirmedPublish`) quer dizer "o
  `media_publish` pode ter sido chamado neste container e nenhuma resposta
  disse o resultado". O `publish-container` a grava no mesmo UPDATE que
  renova o lock, **antes** da chamada: o processo que morre no meio dela
  (OOM, kill -9, máquina que cai) deixa o container marcado — no Laravel, e
  aqui antes, ele ficava sem marca, a rede de segurança o reconsultava e, com
  a reconsulta caindo depois do prazo, o tratador o descartava e o retry
  publicava de novo. A marca sai quando a resposta vem: o id da mídia
  (gravado junto com a saída da marca), a recusa da Meta (HTTP 4xx com
  código da Graph API que não seja 1 nem 2 — limite de chamadas 4, 17, 32 e
  613, código desconhecido, os permanentes —: o post não saiu, e o tratador
  mantém o container sem a marca para o retry automático, ou o descarta na
  6ª ou na permanente, com o "Publicar de novo" valendo) ou a reconsulta que
  responde FINISHED (nada saiu; o `publish-container` a grava de novo antes
  de chamar). Fica quando a chamada não diz nada (`mediaPublishUnanswered`):
  rede ou prazo de 8 s, HTTP ≥ 500, 2xx malformado, 4xx sem o corpo de erro da
  Graph API (não dá para saber quem respondeu) e os códigos 1 e 2 (a tabela de
  erros da Meta os descreve como falha temporária do lado dela, "API Unknown"
  e "API Service", e o Laravel como "erro genérico/indisponível",
  `InstagramApiException.php:21`: não dizem se a operação aconteceu, e o
  status HTTP que vem com eles não é garantido). HTTP ≥ 500 fica sem resposta
  mesmo com código de limite (4, 17, 32, 613) no corpo: na 6ª, o aviso "sem
  resposta" aparece junto do motivo do limite e sem o botão — erra para o
  lado seguro, numa combinação improvável (teste unitário de
  `mediaPublishUnanswered`, `{ apiCode: 4, httpStatus: 503 }`). O
  `publish-container` que encontra a marca (o job
  reentregue pelo BullMQ depois de o processo morrer) não chama o
  `media_publish` de novo às cegas: agenda a reconsulta, que responde
  PUBLISHED (para) ou FINISHED (tira a marca e publica no mesmo container — a
  Meta não publica o mesmo container duas vezes). A reconsulta roda
  na etapa `status`, e um container reaproveitado quase sempre já passou do
  prazo de 5 min do processamento: no Laravel (e aqui, antes) um único erro na
  reconsulta (5xx, ETIMEDOUT) ia direto ao tratador, que descartava o
  container, e o retry seguinte criava outro e chamava o `media_publish` de
  novo — o post em dobro, sem ninguém no meio (`PublishFailureHandler.php:69-71`,
  `CheckContainerStatusJob.php:64-74`). Agora o container **marcado** fica
  sempre que a falha não diz nada sobre ele (`containerUnaffected` do
  tratador) e ele ainda vale (< 24 h): a reconsulta sem resposta
  (transitória), a reconsulta recusada pela conta (190, 10) e a conta do post
  que deixou de valer antes da reconsulta (desconectada, excluída, de outro
  cliente — no `create-container` ou no `check-container-status`). Transitória,
  o retry automático reconsulta; definitiva (esgotou, conta), o post fica
  "Falhou" com o container e a marca `publish_meta.publish_unconfirmed`, que
  é o que `publishOutcomeUnknown` lê — a página
  troca o "Publicar de novo" pelo que conferir e o caso de uso responde 409 —,
  e reagendar (depois de reconectar a conta) reconsulta o container em vez de
  criar outro. O que diz algo sobre o container continua descartando:
  PUBLISHED (já publicado), ERROR/EXPIRED (recusado), IN_PROGRESS depois do
  prazo e o erro definitivo da API que não é da conta (o container não existe
  mais). Container **sem a marca** (o `media_publish` nunca foi chamado nele,
  ou a resposta disse que nada saiu: a recusa da Meta, a reconsulta FINISHED)
  sai como no Laravel quando a reconsulta cai depois do prazo ou a conta deixa
  de valer, e o "Publicar de novo" continua valendo: nada saiu. A página só
  mostra o aviso "sem resposta" com a marca (`publishOutcomeUnknown` a exige).
- **6ª falha no `media_publish` (decisão, M10):** se a última das seis
  tentativas caiu no `media_publish` sem resposta (prazo de 8 s, 5xx, rede,
  2xx malformado, acima), a Meta pode ter publicado: no Laravel o tratador descartava o
  container, mas nenhuma tela recolocava o post na fila; aqui o "Publicar de
  novo" criaria outro container e outro `media_publish` — o post em dobro.
  Saída para não publicar às cegas (dentro das 24 h do container; o risco
  residual está acima): o tratador **mantém o container**, com a marca
  `publish_meta.publish_unconfirmed`, também nesse caso (falha definitiva só
  mantém o container quando um `media_publish` ficou sem
  resposta — aqui, ou na reconsulta que falhou de vez, acima; a ponte é
  solta, porque não há retry automático), a página troca o
  botão pelo aviso de conferir o perfil (`publishOutcomeUnknown`,
  `publication.unconfirmedPublish`, `RETRY_MESSAGES.unconfirmedPublish`; para
  quem não tem `posts.schedule`, o criador, `unconfirmedPublishAskScheduler`,
  que termina pedindo a quem pode agendar — o mesmo vale para o motivo "já
  publicado") e o caso de uso responde 409. O mesmo vale quando a falha
  definitiva veio depois do `media_publish` sem resposta, em qualquer
  tentativa (conta desconectada, reconsulta que falhou de vez, acima). O
  caminho explícito é reagendar pelo calendário depois de conferir: o
  container fica (`keepsFailedContainer` aceita o container presente) e,
  dentro das 24 h, o motor o reconsulta e para em PUBLISHED; passado esse
  prazo, o container vencido sai e nasce outro — é a decisão de quem conferiu
  o perfil, como no motivo "já publicado". Sem aprovação exigida, só o
  calendário devolve o post à fila: mudar a data no composer grava a data
  nova e o post continua "Falhou" (`updatePostRecord`); com aprovação, a data
  nova no composer o leva para rascunho com o container, e a nova aprovação o
  devolve à fila. A recusa da Meta no `media_publish` (HTTP 4xx: a permanente,
  ou o limite de chamadas e o código desconhecido na 6ª) continua descartando
  o container, sem a marca e com o botão.
- **Motivo "já foi publicada por outro caminho" (INSTAGRAM-346):** o motor
  não recupera o id da mídia (como no Laravel), e "Publicar de novo"
  duplicaria o post: a página troca o botão pelo que conferir
  (`RETRY_MESSAGES.alreadyPublished`) e o caso de uso responde 409
  (`retryWouldDuplicate`). Reagendar pelo calendário continua possível, por
  decisão de quem conferiu o perfil.
- **Aviso do adiamento por cota:** "Agendado" com `last_error` mostra "A conta
  @… atingiu o limite… reagendado automaticamente para {data}". Quando uma
  pessoa muda o post — reagenda pelo calendário ou cria uma versão nova no
  composer (data, legenda, mídia; o post volta para o cliente) —, `last_error`
  sai e o aviso some: a data do aviso era a que o motor escolheu, e sem isso
  ela voltava quando a aprovação com publicação automática devolvia o post a
  "Agendado" (`updatePostRecord`, M09). Em "Falhou" a edição mantém o
  `last_error`, que ali é o motivo da falha.
- **Push da falha (§23):** `notifyPostPublishFailed` manda o push aos mesmos
  destinatários do e-mail; `receivesAgencyPush` passou a incluir o autor de
  post de cliente não arquivado e o owner/admin ativo **enquanto algum
  cliente não arquivado estiver sem gestor ativo** (o único caso em que
  `publishingManagers` os chama), para o botão "Avisos neste aparelho"
  aparecer só para quem pode receber o aviso.
- **`/m/` sem `Content-Length` (§17, MIDIA-370):** continua a limitação do
  route handler. A rota de API do Pages Router (`res` do Node) foi tentada e
  descartada: fora do App Router o Turbopack resolve `server-only` pela
  condição do cliente (o pacote lança o erro) e o `resolveAlias` não alcança
  esse módulo — a rota respondia 500 no standalone. O e2e
  (`tests/e2e/publicacao.spec.ts`) confere que o "Meta" falso baixa o
  original inteiro, em `Transfer-Encoding: chunked`. Se a Meta real recusar,
  a saída é servir `/m/` pelo Caddy (`file_server` no volume de mídia, só
  leitura, com `forward_auth` no web para validar o token) — conferir no dia
  da troca (DEPLOY.md, roteiro 11.4).

### E2E com o motor

- O servidor falso (`scripts/e2e-fake-apis.mjs`) ganhou as rotas de
  publicação; o cenário vai no token da conta, gravado cifrado pelo teste
  (`IGAApub.<base64url>`: falha de container com `error_user_msg` escolhido,
  uso da cota). O `POST /media` baixa a `image_url`/`video_url` como a Meta e
  anota cada download em `/__downloads`.
- Sem corrida com o despachante: o worker do e2e roda o agendador de minuto
  em minuto, que pega todo post vencido (também os da outra instância, em
  paralelo). O post nasce com a data no futuro; `runEngine` o vence logo
  antes de pôr na fila do worker (BullMQ, com o prefixo da execução) o
  `create-container` só dele, na versão atual, e adianta a checagem de status
  com `job.promote()`, em vez de esperar os 60 s. Estado transitório de post
  vencido ("Agendado" logo depois do "Publicar de novo") nunca é afirmado:
  o teste confere versão nova, contador e erro zerados. Conferido com
  `--repeat-each=4 --workers=4`.

### Contratos para o C3

Cumpridos no passo C3 (seção 26): a nuvem entra pelo `cloud` de
`issuePublicMediaUrl` e o `release` apaga o temporário.

- **Mídia da nuvem na publicação:** `PublicMediaBridge`
  (`src/server/modules/publishing/bridge.ts`) é o ponto de extensão:
  `publish(asset, now)` devolve a URL pública e `release(asset)` solta o que
  foi preparado. Hoje o upload emite a URL `/m/` assinada (`issuePublicMediaUrl`)
  e o `release` não faz nada; a origem nuvem deve baixar o original para
  `STORAGE_PATH/tmp` no `publish` (reaproveitando um download recente da mesma
  mídia) e apagar o temporário no `release`. `releasePostMedia` já não solta
  mídia que outro post em "Publicando" ainda usa. Falha de conexão ou de
  download → `MediaBridgeError` (permanente, mensagens MIDIA-170 a MIDIA-175):
  o tratador grava a mensagem no post e avisa. (No C3, a instabilidade do
  provedor no download ficou transitória e entra no retry de negócio, §26,
  MIDIA-267.)
- **Avisos:** `notifyCloudConnectionExpired` (§23) continua esperando a
  renovação diária das conexões; siga o mesmo molde do motor — linha em
  `notifications` na transação, `MailOutbox.flush()` depois do commit.
- **Testes:** `tests/helpers/publishing.ts` (`publishablePost`,
  `engineHarness`, `drain`, `recordingBridge` e as respostas da Graph API) e
  a injeção de `bridge` em `EngineDeps` servem para testar a ponte da nuvem
  sem tocar no motor.

### Testes

- Unitários: `tests/unit/publishing/publishing-rules.test.ts` (backoff,
  parâmetros, cota, decisão de rodar, prazo, classificação — inclusive o
  `media_publish` sem resposta × recusado —, mensagens, link, a marca).
- Integração (Postgres e Redis reais, `fetch` interceptado com as fixtures):
  `tests/integration/publishing/engine.test.ts` (caminho feliz, fila síncrona,
  Reel/vídeo/Story, carrossel de 3 e de 10 em lotes, idempotência, lock,
  versão, status), `failures.test.ts` (190, 10, 100, mídia ausente, sem mídia,
  conta desconectada ou sem token, e-mail sem token, backoff até a 6ª, rede,
  rate limit, malformado, plataforma), `quota.test.ts`, `resilience.test.ts`
  (inclusive a 6ª falha no `media_publish`: container mantido, "Publicar de
  novo" recusado e o calendário que reconsulta o container; com aprovação,
  a data ou o primeiro comentário mudados no composer, que mantêm o container
  até a nova aprovação; e a reconsulta do container de um `media_publish` sem
  resposta que cai — 503, ETIMEDOUT, 6ª tentativa, conta desconectada, 190 —
  e o mantém, enquanto o container recém-criado sai como no Laravel; com o
  processo morto no meio do `media_publish`, a marca gravada antes da
  chamada mantém o container quando a reconsulta cai — 503, ETIMEDOUT — e o
  job reentregue reconsulta antes de chamar de novo; a recusa da Meta (400,
  código 4) antes da 6ª mantém o container sem a marca e, na 6ª, o descarta
  com o "Publicar de novo"; a reconsulta com código 100 descarta o container
  marcado, e a com código 10, ou a conta que deixa de valer no
  `check-container-status`, o mantém),
  `dispatch.test.ts` (seleção, limite, rede de segurança com os seis casos do
  PHP, agendadores, BullMQ, poda), `races.test.ts` (dois workers, redelivery,
  post que muda no meio, isolamento, nenhum token no log, no `publish_logs`
  ou no Redis), `pages.test.ts` (seção da página do post, portal, "Publicar
  de novo", aviso de cota que não volta depois da edição e da aprovação,
  `unconfirmedPublish`),
  `push.test.ts` e `tests/integration/instagram/publisher.test.ts`.
- E2E (celular e desktop, `tests/e2e/publicacao.spec.ts`): aprovado →
  "Publicado" com "Ver no Instagram", download por `/m/`, a chamada e a cota
  na Saúde, o portal só com o status; falha permanente com o motivo longo sem
  alargar a tela, contraste, foco fora do `<body>` e "Publicar de novo" até
  publicar; 6ª falha no `media_publish` sem resposta, com o que conferir no
  perfil no lugar de "Publicar de novo" (contraste, sem alargar a tela; para o
  gestor, "reagende pelo calendário"; para o criador, que não reagenda, "peça
  a quem pode agendar posts deste cliente para reagendar"); cota esgotada com o aviso do adiamento (o @
  de 30 caracteres e a data) sem alargar a tela e com contraste.
- Container × edição e "Publicar de novo" (INSTAGRAM-226, INSTAGRAM-090):
  `tests/integration/publishing/resilience.test.ts` (descrição "container
  mantido × edição e "Publicar de novo""), e a regra pura
  (`containerContentKey`, `retryWouldDuplicate`) em
  `tests/unit/publishing/publishing-rules.test.ts`.

## 26. Fase C — nuvem (Google Drive e OneDrive): como ficou e decisões

Passo C3 da Fase C: conexão do Google Drive e do OneDrive por OAuth,
renovação dos tokens (diária e sob demanda) com o aviso "Reconecte a nuvem",
"Desconectar", token do Google Picker, seletor da nuvem na biblioteca e no
composer, importação para a biblioteca e a origem nuvem na ponte de
publicação do passo C2. Paridade em `docs/paridade/midia-nuvem.md` (e os itens
de nuvem de `telas.md`, `clientes-configuracoes-saude-lgpd.md`,
`auth-usuarios-permissoes.md`, `aprovacao-portal-notificacoes.md` e
`instagram-publicacao.md`). LGPD e backup são da Fase D.

### Onde fica

- `src/shared/rules/cloud.ts`: constantes (margem de 300 s, 100 MB, 8 s por
  chamada, 40 s de download, 2 h de reaproveitamento, 20 arquivos por
  importação), escopos, rotas (`CLOUD_ROUTES`), regras puras
  (`cloudConnectionLabel`, `cloudNeedsReconnection`, `isCloudTokenExpiring`,
  `googleAppId`, `cloudImportProblem`, `cloudFileMayHaveChanged`,
  `missingEssentialScope`) e todos os
  textos (`CLOUD_MESSAGES`, os do Laravel e os novos). `src/shared/schemas/cloud.ts`
  (entradas das ações) e `src/shared/cloud-view.ts` (o que as telas recebem).
- `src/server/integrations/cloud/`: `types.ts` (interface `CloudStorage`),
  `client.ts` (`GoogleDriveClient`, `OneDriveClient`), `errors.ts`
  (`CloudApiError`, classificação e mensagens acionáveis), `index.ts`
  (`getCloudStorage`, configuração do `.env`, hosts por `apiOrigin`).
- `src/server/modules/cloud/`: `oauth-state.ts`, `actions/oauth.ts`
  (`startCloudConnection`, `completeCloudConnection`),
  `actions/connect-account.ts`, `actions/disconnect-account.ts`, `tokens.ts`
  (`validCloudAccessToken`, `cloudTokenSession`, `refreshCloudConnection`,
  `markCloudConnectionExpired`),
  `token-refresh.ts` (job diário), `picker-token.ts`, `requests.ts` (o que os
  route handlers chamam), `queries.ts` (telas), `browse.ts` (listagem do
  seletor), `import.ts` (pedido, situação e o job), `publish-source.ts`
  (leitor da nuvem da ponte), `records.ts`, `form-actions.ts`.
- Rotas: `/painel/integracoes/nuvem/[provedor]/conectar/[ulid]`,
  `/api/oauth/google/callback`, `/api/oauth/microsoft/callback` e
  `/api/nuvem/[ulid]/token` (route handlers que só delegam). Server Actions em
  `src/app/_actions/cloud.ts` (`desconectarNuvem`, `listarPastaDaNuvem`,
  `importarDaNuvem`, `situacaoDaImportacao`).
- Telas: `src/components/integrations/cloud-connections-section.tsx` (página do
  cliente) e `src/components/media/cloud-picker.tsx` (biblioteca e
  `MediaPicker` do composer).
- Jobs: `import-cloud-file` (fila `default`) e o agendador `renovar-tokens-nuvem`
  (03:20 UTC, seção 6).

### Clientes HTTP

- Mesma forma do Instagram (seção 24): `fetch` com `AbortSignal.timeout` de
  8 s por chamada, `redirect: 'error'` nas APIs, `User-Agent: Recjota/1.0
  (+APP_URL)`, `cache: 'no-store'`. O `fetch` do Node não tem prazo de conexão
  separado (no Laravel, 3 s).
- **Um prazo só por requisição do usuário** (listagem do seletor e token do
  Picker): o caso de uso fixa o instante final (`Date.now()` + 8 s) no começo e
  passa **a mesma instância** do cliente (`withDeadline`) à renovação do token e
  à chamada seguinte; a espera pela trava da conexão (`SELECT … FOR UPDATE` de
  outra renovação em curso) também cabe nele (`set_config('lock_timeout', …,
  true)` com o que resta; passou → `CloudApiError` de rede
  `OrcamentoDeTempoEsgotado`, transitório, sem mudar a conexão). Abaixo de
  500 ms sobrando, a chamada nem sai. Jobs não têm prazo por requisição (cada
  chamada tem os 8 s dela).
- Download em stream para o destino, com 40 s, SHA-256 calculado no caminho e
  o teto de 100 MB conferido **no tamanho real** (o provedor pode não informar
  o tamanho): passou, o parcial é apagado (`CloudDownloadTooLargeError`). O
  302 do OneDrive é seguido à mão, até 3 saltos, **sem** o `Authorization`, e só
  para https (fora de produção, também para o servidor falso do e2e). Um
  401/403 vindo desse salto (a URL pré-assinada, que não leva o nosso token)
  não diz nada da conexão: vira `presignedRejected` — transitório, sem
  renovação forçada, sem marcar `expired` e sem aviso, com "recusou o link
  temporário de download… a conexão continua valendo" (M20; antes, a recusa
  confirmada pela renovação marcava a conexão e mandava "Reconecte o
  OneDrive", e reconectar não resolvia).
- Erros viram `CloudApiError` com a classificação do Laravel (HTTP e código)
  e a mensagem acionável; texto técnico só no log, com os segredos mascarados
  (`scrubSecrets`) e o `redact` do pino. **Divergência de MIDIA-357:**
  `error.errors[].reason` é lido só para o limite de uso da Google em 403
  (`userRateLimitExceeded`, `rateLimitExceeded`, `dailyLimitExceeded`; campo
  `rateLimited`): transitório, com a mensagem do 429. No Laravel caía em
  "HTTP 403", permanente, com "negou o acesso… Reconecte a conta", e na
  publicação o post falhava de vez com uma instrução enganosa. O 403 de
  permissão continua permanente.
- **Texto de terceiros limpo:** o perfil da conta (`sub`/`id`, `email`/`mail`/
  `userPrincipalName`, `name`/`displayName`), que vai para `cloud_connections`
  e para a auditoria, e o nome do arquivo (seletor e mensagens) perdem o NUL,
  os demais controles e os de direção (`cleanTextOrNull`, com
  `cleanSingleLineText`), como no Instagram (seção 24): o Postgres recusa o
  NUL e o callback responderia 500; um controle de direção num `displayName`,
  que a pessoa escolhe, inverteria o resto na tela. O que só tinha esses
  caracteres vira nulo (o rótulo cai no seguinte). Os escopos da resposta de
  token do Google e da Microsoft (`scope`, na troca do code e na renovação)
  passam pelo mesmo `cleanSingleLineText` em `scopesFromText`, sem itens
  vazios: vão para `cloud_connections.scopes` (jsonb) e para os `escopos` da
  auditoria no mesmo insert do callback, e um controle de direção grudado no
  escopo essencial o esconderia da conferência (`missingEssentialScope`). O id
  do arquivo não é mexido: é opaco e volta ao provedor, e a entrada do seletor
  o confere pelo schema.

### Conexão (OAuth)

- **Início:** provedor pelo slug (`google`/`microsoft`, senão 404); `view` no
  cliente + `create` em CloudConnection; "configurado" = `client_id` +
  `client_secret` (o redirect tem padrão `${APP_URL}/api/oauth/<slug>/callback`
  e nunca fica vazio). O `state` (40 caracteres) vai para o Redis com o
  SHA-256 dele como chave e usuário, sessão, cliente, provedor e validade de
  15 min; o `state` cru nunca é gravado. Um pedido por `state` (duas abas
  concluem cada uma a sua; no Laravel o segundo apagava o primeiro, MIDIA-354).
- **Callback** (`/api/oauth/{google|microsoft}/callback`, sessão de agência):
  o pedido sai do Redis (GETDEL, uso único) e é comparado em tempo constante;
  de outro provedor, de outra sessão ou de outra pessoa, vencido ou
  reutilizado → página 403 própria com o texto de MIDIA-160 (fora do layout,
  como a do Instagram; Adaptações item 19). O cliente é recarregado sem escopo
  (excluído → 404) e a autorização é refeita. `error` → mensagem com o motivo
  (160 caracteres); com `code`: troca, **escopo essencial** (`drive.file` /
  `Files.Read`; sem ele nada é gravado e a mensagem diz o que marcar,
  MIDIA-356), perfil e gravação numa transação travada por cliente + provedor
  + conta (`pg_advisory_xact_lock`). O refresh token antigo fica quando o
  provedor não manda outro. Auditoria `created`/`updated` + `consent` com o
  token mascarado em `token_mascarado` (no Laravel, `token`; como no Instagram,
  MIDIA-066). O retorno é o aviso de leitura única (`?retorno=`, seção 24).
- **Desconectar:** Server Action com a policy `delete`; trava a linha, apaga
  tokens e validade, `revoked`, `last_error` de MIDIA-165; auditoria
  `disconnect` com `assets_afetados` (sem a lixeira).

### Tokens

- `validCloudAccessToken`: devolve o guardado se faltar mais de 300 s; senão
  renova. A renovação roda numa transação com `SELECT … FOR UPDATE` na
  conexão: duas renovações simultâneas chamam o provedor uma vez (MIDIA-372).
  Autorização perdida (ou conexão sem refresh token) → `expired` com a
  instrução **e o aviso ao gestor** (`notifyCloudConnectionExpired`, §23), uma
  vez por perda de acesso (UPDATE condicional ao status `connected`), em
  qualquer caminho — renovação diária, import, token do Picker, listagem e
  publicação (no Laravel, só na renovação diária, MIDIA-262). Falha
  transitória relança sem mudar a conexão. E-mail depois do commit
  (`MailOutbox`).
- **Recusa fora da renovação** (`cloudTokenSession`, usado pela listagem,
  pelo import e pela ponte): 401/UNAUTHENTICATED na lista, nos metadados ou
  no download (só na ida com o nosso token; a URL pré-assinada fica de fora,
  acima) com o token guardado ainda dentro da validade (a Google revoga
  o acesso na hora) é confirmado por uma renovação forçada, travada como as
  outras e dentro do mesmo prazo da requisição: recusada → `expired` com o
  aviso (a mesma regra acima); aceita → a chamada se repete uma vez com o
  token novo; recusada de novo → `expired` com o aviso (UPDATE condicional,
  só se o token recusado ainda é o guardado). No Laravel a conexão ficava
  "Conectada" até o token vencer: o seletor dizia "Reconectar", a página do
  cliente mostrava "Desconectar" e a publicação falhava de vez. Se outra
  renovação ou uma reconexão trocou o token enquanto isso, vale o novo
  (`rejectedToken`), sem chamar o provedor.
- `renovar-tokens-nuvem` (03:20 UTC, `systemContext()`): força a renovação de
  toda conexão `connected` (mantém vivo o refresh token da Microsoft), com as
  linhas e o resumo do Laravel ("{r} renovada(s), {e} expirada(s), {a}
  adiada(s).").
- **Token do Picker** (`/api/nuvem/[ulid]/token`): o único ponto em que um
  token sai do servidor. Sempre JSON (401 sessão, 403 permissão, 404 OneDrive
  ou inexistente, 409 a refazer ou renovação recusada, 503 serviço fora), com
  `Cache-Control: no-store, private`; `view` na conexão (o criador do cliente
  obtém). O 409 leva `reconectar: true` quando a conexão precisa ser refeita (a
  tela troca o botão pela caixa "Reconectar") e `false` quando a recusa é
  passageira (provedor lento ou instável).

### Importação

- **Pedido** (`importarDaNuvem`, até 20 arquivos): Zod (ids imprimíveis até
  200 caracteres; vazio, longo ou com controle dá `CLOUD_MESSAGES.fileIdInvalid`,
  em pt-BR com o que fazer, nunca o texto do Zod em inglês — M21), `view` na conexão e `media.upload` no cliente dela (403 por
  ULID), pasta do mesmo cliente, conexão saudável. Cada arquivo ganha uma
  situação `pending` no Redis (`cloud-import:<id>`, 1 h, lida só por quem
  pediu; leva o `clientId`, para a exclusão definitiva apagar a do cliente —
  revisão E6, rodada 1, seção 30) e um job (`removeOnComplete`/`removeOnFail`; o
  payload não tem segredo) — inclusive o já vinculado, que o job confere no
  provedor.
- **Job** (worker, `systemContext()`): confere conexão e cliente de novo,
  renova o token se preciso e lê os metadados. **Já vinculado** (a mídia mais
  recente da conexão + arquivo, MIDIA-085): sem mudança no provedor (tamanho
  igual e última alteração anterior ao `created_at` da mídia,
  `cloudFileMayHaveChanged`) ou com o provedor sem responder / o arquivo
  sumido lá → o existente, "já estava na biblioteca", sem baixar (MIDIA-349);
  mudou → segue e baixa; o SHA-256 é comparado **logo depois do download**:
  igual (só os metadados mudaram: renomeado, movido) → o existente na hora,
  sem ler o arquivo (MIME, dimensões, quadro do vídeo) nem gerar derivados;
  a transação confere de novo (outro import pode ter terminado antes);
  diferente → **outra mídia** com a mesma referência ("mudou no {provedor}
  desde a última importação e entrou na biblioteca como uma mídia nova…"; a
  anterior fica, ainda nos posts). É a saída da recusa de MIDIA-400. Depois,
  recusa antes de baixar (pasta, não é mídia, acima de 100 MB); baixa para
  `STORAGE_PATH/tmp/nuvem-import-<ulid>`
  com o teto no tamanho real; MIME pela assinatura (`file-type`; desconhecido
  é recusado, nunca o MIME do provedor, MIDIA-406); dimensões (ffprobe no
  vídeo, com a duração; imagem acima de 120 MP recusada); miniatura e preview
  ali mesmo (vídeo pelo quadro de capa do ffmpeg, MIDIA-245); e grava numa
  transação travada por conexão + arquivo e por cliente + SHA-256 (dois
  imports do mesmo arquivo criam uma mídia só, MIDIA-399). Já vinculado ou
  duplicata → o existente (os derivados gerados saem). A mídia nova tem a
  referência (origem, id do arquivo, conexão), `local_path` nulo (o original
  fica no provedor, R8) e `ready`. O temporário sai no `finally`. Recusa de
  regra vira a mensagem do arquivo; falha técnica vira a mensagem genérica,
  log e o job falha. Depois do commit os derivados pertencem à mídia: nada os
  apaga, e a falha ao gravar a situação (Redis oscilando) só vai para o log (a
  tela, sem resposta, diz que está demorando). O teto no tamanho real diz "tem
  mais de 100 MB" (o corte é logo depois do teto; o parcial não diz nada).
- A tela consulta `situacaoDaImportacao` a cada 1,5 s e mostra o resultado por
  arquivo (MIDIA-350). A lista das importações e a consulta ficam no
  `CloudPicker`, fora do painel do provedor (que desmonta ao fechar e volta à
  raiz ao abrir, MIDIA-092): fechar o painel ou abrir o do outro provedor com
  importação pendente não perde o resultado, a lista continua visível abaixo
  dos botões e a mídia ainda entra no post (composer) ou na grade
  (biblioteca). No composer, a biblioteca do post continua montada
  (escondida) depois de aberta uma vez, então "Fechar biblioteca" também não
  perde um envio ou uma importação em andamento. Enquanto ela está fechada, a
  lista das importações e o aviso "sem conexão" aparecem fora dela, logo
  abaixo de "Escolher da biblioteca", junto da mídia do post: o `CloudPicker`
  os renderiza por portal (`importsOutlet`) num contêiner do composer, e a
  lista continua numa região viva. Ao reabrir, voltam para dentro da
  biblioteca: um lugar só por vez, sem repetir a mensagem. Antes, a falha de
  uma importação que terminava com a biblioteca fechada não aparecia nem era
  anunciada (M19). **O envio de arquivos também** (Fase E): o `MediaUploader` da
  biblioteca do post recebe o mesmo contêiner (`resultsOutlet`) e, com a
  biblioteca fechada, leva para lá o andamento e as recusas do envio, com a
  região viva junto (um lugar só por vez; ao reabrir, voltam para junto do
  "Enviar arquivos"); o foco fica onde a pessoa está, nada o move. Antes, o
  envio que terminava com a biblioteca fechada deixava a recusa escondida no
  `<div hidden>` até reabrir. Na tela Biblioteca, sem o contêiner, tudo fica
  junto do botão (e2e `posts.spec.ts`: "composer: o envio de arquivos que
  termina com a biblioteca do post fechada mostra o andamento e as recusas
  junto da mídia do post, numa região viva, uma vez só, sem tirar o foco do
  botão nem alargar a tela, legível nos dois temas (Fase E, §26)"). O mesmo portal leva o aviso do `MediaPicker` de que o
  arquivo entrou na biblioteca mas a leitura que o põe no post caiu
  (`picker-stored-notice`, `role="alert"`): fechada, ele diz para abrir
  "Escolher da biblioteca" e escolher o arquivo lá; aberta, aponta para a
  lista abaixo — antes ficava escondido e, fora, só aparecia "entrou na
  biblioteca". A consulta passa pela borda de conexão: sem rede, o
  aviso "sem conexão" aparece junto das importações e a consulta continua. Sem
  resposta em ~4 min (worker parado, fila cheia), o arquivo sai de
  "Importando…" com "está demorando mais que o normal. Atualize a página em
  alguns minutos…; se não entrou, importe de novo".

### Seletor (biblioteca e composer)

- `CloudPicker` (componente cliente): "Escolher do {provedor}" / "Fechar
  {provedor}" com `aria-expanded`, "Conectar {provedor}" para quem pode criar
  conexão, conta (select com " (reconectar)" ou "Conta: {label}"), caixa da
  conexão a refazer com "Reconectar {provedor}". Toda chamada passa por
  `callActionSafely` (seção 15).
- **OneDrive:** a navegação é pelo servidor (`listarPastaDaNuvem`); **toda
  listagem autoriza** (no Laravel só abrir e importar, MIDIA-339) e o erro do
  provedor aparece junto da lista (MIDIA-395). A lista só é pedida ao abrir,
  navegar ou trocar de conta (MIDIA-377); no Google, também quando importações
  terminam (o que entrou passa a aparecer em "o que já foi escolhido"). Depois
  de navegar, o foco vai para a pasta atual da trilha. Trocar de conta volta a
  trilha para "Início" e limpa o erro (MIDIA-092).
- **Acesso perdido na tela:** a renovação recusada ao listar (ou o 401 da lista
  confirmado pela renovação) devolve `broken` (a conexão acabou de virar
  `expired`, com o aviso) e o token do Picker
  devolve `reconectar: true`; a tela troca a lista (ou "Abrir o Google Drive")
  pela caixa "precisa ser refeita" com "Reconectar {provedor}" na hora, e o
  foco, se estava no controle que sumiu, vai para a caixa (no Laravel a caixa
  só aparecia ao fechar e abrir o painel, MIDIA-395).
- **Google:** o token é pedido no clique, para a conta escolhida naquele
  momento (MIDIA-396); o `api.js` carrega uma vez (aceito pelo
  `'strict-dynamic'` do CSP); 401, 403, corpo que não é JSON e falta de rede
  têm mensagem própria (MIDIA-351); os documentos escolhidos (`PICKED`) vão
  num pedido só.
- No composer (`MediaPicker`), o que entra vai direto para o post, como o
  arquivo enviado ali (MIDIA-034); na biblioteca, a grade recarrega e sai de
  `?pagina=`. "Conectar"/"Reconectar" levam ao OAuth, que volta à página do
  cliente (MIDIA-355).

### Publicação (ponte)

- `issuePublicMediaUrl(asset, { cloud })`: a conexão é conferida **antes** de
  qualquer reaproveitamento (inexistente → MIDIA-173; a refazer → MIDIA-174;
  decisão de MIDIA-353). O download usa `cloudTokenSession`: o 401 com o
  token ainda válido, confirmado pela renovação, marca a conexão `expired`
  com o aviso antes da falha definitiva (MIDIA-262); o 401/403 da URL
  pré-assinada não é do nosso token e fica transitório, sem marcar (M20). O leitor `cloudPublishPreparer` reaproveita
  `STORAGE_PATH/tmp/nuvem-<ulid>.bin` modificado há menos de 2 h; senão baixa
  com o token válido para um parcial e renomeia (a `/m/` nunca vê arquivo pela
  metade). Falha da API → `MediaBridgeError` com a mensagem de MIDIA-175:
  **permanente** para autorização perdida, arquivo sumido e 403 de permissão;
  **transitória** para rede, 5xx, 429, limite de uso da Google em 403
  (MIDIA-357) e orçamento (inclusive a renovação do token sem rede): o
  post entra no retry de negócio (backoff 1m/5m/15m/1h/4h, sem o aviso de falha
  definitiva até esgotar; no Laravel virava falha permanente, MIDIA-267).
  Arquivo vazio → "original não encontrado"; **SHA-256 diferente do gravado no
  import → recusado** (o cliente aprovou outra versão; decisão de MIDIA-400)
  com a saída que funciona: escolher o arquivo de novo em "Escolher do
  {provedor}" (o job vê a alteração e cria a versão nova como outra mídia),
  trocar a mídia no post e pedir a aprovação outra vez.
- A `/m/<token>` serve esse temporário (`resolvePublicMedia`). O `release` da
  ponte apaga o temporário quando a publicação termina (no Laravel ficava até
  o expurgo, MIDIA-268); o que sobrar sai no `limpar-temporarios` depois de
  6 h. A URL vale de 6 a 7 h e o temporário fica até o `release`, então a Meta
  consegue baixar durante todo o processamento.

### Telas

- Página do cliente, bloco "Arquivos na nuvem" (substitui a `FutureSection`):
  "Conectar Google Drive" e "Conectar OneDrive" sempre para quem tem `create`;
  uma linha por conexão (por criação) com "{provedor} · {label}", arquivos
  importados (sem a lixeira), "autorizado em" no fuso do cliente, último erro,
  selo, "Reconectar" (a refazer) ou "Desconectar" (com confirmação). Vazio diz
  o próximo passo conforme a permissão. O retorno aparece **uma vez**, no
  alerta do topo (no Laravel, também numa faixa da seção, MIDIA-367).
- A Saúde das integrações continua só com o Instagram, como no Laravel
  (MIDIA-373; Adaptações item 20). O portal não mostra nada da nuvem.
- Todo texto com dado do usuário (conta, nome de arquivo, pasta, erro) quebra
  em qualquer ponto (`min-w-0` + `[overflow-wrap:anywhere]`).

### E2E com as APIs falsas

- `scripts/e2e-fake-apis.mjs` ganhou o Google (token, userinfo, lista,
  metadados, `alt=media`) e a Microsoft (token, `/me`, raiz, pasta, item,
  `/content` com 302 para `/cdn/<id>`, que recusa `Authorization`), sem
  estado: o cenário vai no `code` (e-mail da conta, nome da pasta, nome longo).
  As imagens são JPEG gerados com a cor do id. O `playwright.config.ts` passa
  credenciais falsas (`GOOGLE_*`, `MS_*`).
- A ida ao provedor é interceptada com `page.route` (callback com `code` e
  `state`). **Limite:** o Google Picker de verdade precisa da internet e de uma
  conta Google; no e2e o `api.js` é trocado por um seletor falso que devolve
  os arquivos pelo mesmo callback (`PICKED`); o resto (rota do token,
  importação, worker, grade) é o de verdade. Validar o Picker real com uma
  conta de teste fica para o dia da troca (DEPLOY.md, roteiro 11.6).

### Decisões registradas

- Callback em `/api/oauth/{google|microsoft}/callback` (no Laravel,
  `/oauth/...`): recadastrar no Google Cloud e no Entra ID na troca
  (PENDENCIAS, Fase D).
- "Configurado" = `client_id` + `client_secret`; a mensagem cita só o que o
  webapp exige (MIDIA-058, MIDIA-159).
- Pedido de autorização por `state` no Redis (MIDIA-354); 403 em página
  própria (MIDIA-358).
- Escopo essencial conferido na conexão (MIDIA-356).
- Aviso a cada perda de acesso, uma vez (MIDIA-262), inclusive quando a
  perda aparece como 401 fora da renovação (`cloudTokenSession`); renovação
  serializada (MIDIA-372). O 401/403 da URL pré-assinada do download não é
  perda de acesso (transitório, sem aviso; M20).
- Limite de uso da Google em 403 é transitório, com a mensagem do 429
  (MIDIA-357).
- Import em job com situação por arquivo (MIDIA-350, Adaptações item 8), com
  limite de espera na tela e aviso "sem conexão"; "já vinculado" conferido no
  job contra os metadados do provedor: sem mudança, o existente sem baixar;
  conteúdo novo vira outra mídia, e conteúdo igual volta logo depois do
  download, sem ler o arquivo nem gerar derivados (MIDIA-085, MIDIA-349,
  MIDIA-400); arquivo
  sumido no provedor devolve o existente (MIDIA-349); teto no tamanho real,
  com "mais de 100 MB" (MIDIA-257, MIDIA-146); nome até 255 (MIDIA-401);
  travas contra imports simultâneos (MIDIA-399); vídeo com derivados
  (MIDIA-245).
- Ponte: conexão antes do reaproveitamento (MIDIA-353), temporário apagado
  no `release` (MIDIA-268), checksum conferido com a saída da versão nova
  (MIDIA-400), falha transitória do provedor no retry de negócio (MIDIA-267).
- Prazo único de 8 s por requisição do usuário, com `lock_timeout` na trava
  da renovação (MIDIA-237).
- Consentimento auditado com o token mascarado em `token_mascarado` (no
  Laravel, `token`), como no Instagram (MIDIA-066): o importador (seção 31)
  mapeia a chave nos registros antigos.
- Seletor: toda listagem autoriza e mostra o erro; renovação recusada vira a
  caixa "Reconectar" na hora (MIDIA-339, MIDIA-395); token do Picker no
  clique, para a conta escolhida (MIDIA-396); mensagens próprias do Picker
  (MIDIA-351); a lista não é refeita a cada ação, só ao abrir, navegar,
  trocar de conta e (Google) ao terminar importações (MIDIA-377); o seletor
  aparece também no composer (MIDIA-034); a lista das importações fica fora do
  painel do provedor e a biblioteca do post fica montada depois de aberta
  (fechar não perde o resultado); com a biblioteca fechada, a lista e o aviso
  "sem conexão" aparecem junto da mídia do post, uma vez só (MIDIA-350,
  MIDIA-034).
- Retorno da conexão uma vez, no alerta do topo (MIDIA-367); Saúde só com o
  Instagram (MIDIA-373).
- Renovação diária numa consulta só, sem lotes de 50 (MIDIA-211).

### Contratos para os próximos passos

- `getCloudStorage(provider)` e a interface `CloudStorage` (`withDeadline` para
  o prazo único da requisição do usuário); `validCloudAccessToken` (renova e
  marca `expired` com o aviso; com `deadline`, a trava e a renovação cabem
  nele); `cloudTokenSession(connection, deps).call(token => …)` para toda
  chamada à API com o token de uma conexão (confirma o 401 pela renovação e
  marca `expired` com o aviso); `cloudPublishPreparer` e `releaseCloudPublishFile` (ponte);
  `getLibraryCloudPicker` (biblioteca e composer); `JobName.ImportCloudFile`.
- `MediaBridgeError.permanent` deixou de ser sempre `true`: o download da
  nuvem que falha por instabilidade é transitório, e `isPermanentPublishError`
  respeita a classificação (MIDIA-267). Quem lançar `MediaBridgeError` novo
  continua permanente por padrão.
- **LGPD — cumprido (seção 30):** a exportação lista `conexoes_nuvem` sem
  tokens; a exclusão apaga também `STORAGE_PATH/tmp/nuvem-<ulid>.bin` das
  mídias do cliente (CLIENTES-302) e a auditoria com alvo `CloudConnection`
  (MIDIA-404).

### Testes

- Unitário: `tests/unit/cloud/cloud-rules.test.ts` (mensagens e ordem,
  classificação, limite de uso da Google em 403, máscara, label, escopos,
  recusa antes de baixar, textos do Laravel e os próprios do Picker e da
  pasta temporária, schemas).
- Integração (Postgres e Redis reais, `fetch` interceptado com
  `tests/fixtures/{google,microsoft}`): `tests/integration/cloud/oauth.test.ts`
  (início, callback feliz e recusado, `state` inválido/reutilizado/de outra
  sessão ou pessoa, duas abas, escopo, reconexão, sessão do callback,
  desconectar, inclusive conexão expirada pela Server Action, token do
  Picker; o consentimento com `escopos` e `token_mascarado`; perfil com NUL e
  controles de direção gravado limpo),
  `tokens.test.ts` (clientes HTTP e a leitura das respostas — "sem nome" nos
  dois provedores, 3600 s, `refresh_token` só texto, perfil e nome limpos —, renovação, concorrência,
  `invalid_grant` com aviso uma vez, renovação diária e o resultado do job),
  `import.test.ts` (listagem, renovação recusada ao listar, 401 da lista e
  dos metadados confirmado pela renovação — recusada, aceita e recusada de
  novo —, import de imagem e vídeo, recusas, MIME real, já vinculado sem e
  com mudança no provedor, conteúdo igual sem ler o arquivo nem gerar
  derivados, versão nova, duplicata, mídia vinculada na lixeira reimportada
  como nova, 401/403 da URL pré-assinada sem marcar a conexão, falha
  pós-commit, pasta temporária sem gravação, token, concorrência, tenancy e
  entrada com mensagem em pt-BR, segredos fora do Redis e do log), `budget.test.ts` (prazo único da listagem
  e do token do Picker com respostas atrasadas e a trava segurada),
  `publishing.test.ts` (Drive de ponta a ponta, reaproveitamento, conexão
  expirada, arquivo sumido, 5xx, rede e limite de uso em 403 no retry de
  negócio, 401 no download que marca a conexão, 401 da URL pré-assinada no
  retry de negócio sem marcar, checksum com a saída da versão nova, conexão
  desfeita depois do download) e
  `pages.test.ts` (página do cliente, seletor, composer, Saúde, original nunca
  servido).
- E2E (celular e desktop, `tests/e2e/nuvem.spec.ts`): conectar Google Drive e
  OneDrive pelo cliente, seletor do Google (falso) e do OneDrive com pasta,
  importar e ver a miniatura, composer, desconectar e a caixa "Reconectar",
  várias contas (seletor "Conta" com " (reconectar)", troca que volta a trilha
  e limpa o erro, token do Picker da conta escolhida, lista do Google refeita
  depois do import), renovação recusada ao listar, consulta sem rede e sem
  resposta (relógio da página avançado), importação que termina com o painel
  e a biblioteca do post fechados, aviso "sem conexão" e falha da importação
  visíveis com a biblioteca do post fechada (região viva, contraste, foco no
  botão, uma vez só, também ao reabrir), importação concluída com a leitura
  que põe a mídia no post derrubada (o aviso junto da mídia, contraste, foco
  no botão, volta para dentro ao reabrir), conexão expirada sem último erro
  ("Esta conexão precisa ser refeita.", com "Reconectar" só para o gestor),
  "Carregando…" ao entrar numa pasta com a listagem segurada, erros do Picker
  no navegador ("Abrindo…",
  HTML no lugar de JSON, 401, 403, 500 sem `erro`, 409 passageiro, sem rede,
  `api.js` que não carrega, `gapi.load` que falha), pasta vazia do OneDrive e
  "com erro, só o erro", nomes longos sem alargar 390 px, foco nunca no
  `<body>`, contraste, cancelamento, 403 do `state` e o portal sem nada
  disso. O servidor falso tem o cenário `empty` (raiz do OneDrive vazia). As contas extras são gravadas direto no banco com os tokens do
  cenário cifrados (`tests/e2e/app-crypto.ts`); o servidor falso guarda, por
  conta do Google, os arquivos que o app já leu (o que o `drive.file` deixa
  listar).

## 27. Fase D — métricas: como ficou e decisões

Passo D1 da Fase D: coleta diária dos insights do Instagram (contas e posts),
resumo do período, painel de métricas da agência (`/painel/relatorios`) e do
portal (`/portal/relatorios`, com a união dos clientes do usuário), exportação
CSV e o melhor horário do composer passando a ter dado. Paridade em
`docs/paridade/metricas-relatorios.md` (e os itens de relatórios de `telas.md`,
`auth-usuarios-permissoes.md`, `aprovacao-portal-notificacoes.md`,
`instagram-publicacao.md`, `clientes-configuracoes-saude-lgpd.md`,
`midia-nuvem.md` e `posts-calendario-tarefas.md`). O PDF (geração, lista,
download e envio mensal) é do passo D2 (seção 28); LGPD, saúde e backup, do
D3; o importador e a CLI no container, do D4a (seção 31); o guia de implantação, do D4b.

### Onde fica

- **Código puro** (`src/shared/rules/metrics.ts`): `round`/`number_format` do
  PHP (`phpRound`, `phpNumberFormat`: metade para longe do zero com
  pré-arredondamento, nunca "-0"; METRICAS-285), "indisponível"
  (`formatMetricNumber`, `formatMetricPercent`), variações e dicas
  (`followersDelta`/`Hint`/`Tone`, `reachChangePercent`/`Hint`/`Tone`,
  `engagementChangePoints`/`engagementHint`), a taxa (`engagementRateOf`, 4
  casas, teto `ENGAGEMENT_RATE_MAX`), agregações (`sumOrNull`,
  `averageEngagement`, `followersAtEdge`, `dailySeries`, `sortTopPosts`,
  `lastSixMonths`), dias UTC (`utcDayRange`, `previousUtcDayRange`), o gráfico
  (`polyline`), o período (`parseMetricsPeriod`, `dashboardRange`,
  `rangeLabel`, `parseCsvQuery`, `csvRange`, `currentLocalMonth`,
  `csvParamsFor`), a legenda dos melhores posts (`topPostCaption`, 70 de
  largura), o CSV (`csvField`, `buildCsv`, `csvText`, `metricsCsv`,
  `csvFilename`) e os textos (`METRICS_MESSAGES`). `src/shared/metrics-view.ts`:
  o que as telas recebem e `REPORT_ROUTES`.
- **Integração** (`src/server/integrations/instagram/insights.ts`): interface
  `SocialInsights` (`accountSnapshot`, `accountDailyInsights(conta, dia)`,
  `mediaInsights(conta, post)`), separada do `SocialPublisher`, com a
  implementação `InstagramInsights` sobre o mesmo `InstagramClient` do passo C1
  (`getSocialInsights()` em `index.ts`). Conjuntos de métricas do maior para o
  menor (`ACCOUNT_SERIES_SETS`, `ACCOUNT_TOTAL_SETS`, `mediaMetricSets(tipo)`);
  só o código 100 passa ao conjunto seguinte; nenhum aceito → log
  "Instagram: nenhuma métrica aceita para a consulta" e tudo nulo.
- **Servidor** (`src/server/modules/metrics/`): `collection.ts` (despachantes
  e as duas coletas), `summary.ts` (`computeMetricsSummary`, `latestMetricsOf`,
  `hasCollectedAnything`, o cache), `queries.ts` (`getAgencyReports`,
  `getPortalReportsPage` e as versões memorizadas por requisição para a página
  e o `generateMetadata`), `csv.ts` (`exportMetricsCsv`) e `csv-request.ts`
  (o que o route handler chama).
- **Jobs** (fila `metrics`, `attempts: 1`): `dispatch-account-metrics` e
  `dispatch-post-metrics` (agendadores `coletar-metricas-contas` 04:10 e
  `coletar-metricas-posts` 04:40 UTC, seção 6), `sync-account-metrics`
  (`{socialAccountId, date}`) e `sync-post-metrics` (`{postId}`). Concorrência
  da fila `metrics`: **2** (`QUEUE_CONCURRENCY`; METRICAS-292): às 04:40 até
  200 jobs de post entram juntos, e o Laravel os rodava um a um; dois por vez
  não troca o ritmo serial por centenas de chamadas simultâneas à Meta e
  termina o lote em minutos.
- **Telas**: `src/app/painel/relatorios/page.tsx`,
  `src/app/portal/relatorios/page.tsx`, o route handler
  `src/app/painel/relatorios/[ulid]/exportar.csv/route.ts` (só delega) e os
  componentes de `src/components/metrics/` (`MetricsDashboard`, `PeriodNav`,
  `ReportsClientSelector`, `MetricChart`, `TopPostThumb`).

### Coleta

- Despachantes com `tenantScope(systemContext(), …)`: contas do Instagram
  conectadas e não desconectadas, em ordem de id, com o dia de ontem (UTC);
  posts publicados nos últimos 30 dias (instante exato), com
  `external_post_id` e conta conectada, de qualquer tipo e plataforma (como o
  Laravel, METRICAS-198), do mais recente, até 200. O status do cliente não
  conta (METRICAS-279). As linhas do comando (`lines`, `summary`) saem no log
  do job.
- As chamadas à API ficam **fora** da transação; a gravação é upsert pela
  chave única (`(social_account_id, date)` e `(post_id, collected_at)`, o
  `collected_at` no início do dia UTC): repetir no mesmo dia ou duas coletas ao
  mesmo tempo atualizam a mesma linha. A coleta grava o que veio, inclusive
  nulo (uma reexecução que recebe nulo troca o valor bom, como no Laravel,
  METRICAS-289). Seguidores do dia D vêm do snapshot tirado na coleta.
- Erros: só o **190** (token inválido, revogado ou ausente) — da conta, de um
  post ou da confirmação abaixo — marca a conta `expired` com a mensagem
  acionável, auditoria `updated` (status antigo e novo, sem causador) e **sem
  aviso** (como o Laravel: o motor já avisa; METRICAS-259).
- **Permissão de métricas: o código 10 nunca marca a conta** (decisão e
  divergência do Laravel, METRICAS-028, METRICAS-087, METRICAS-222,
  METRICAS-300). Os insights (`GET /{ig-user-id}/insights` e
  `GET /{ig-media-id}/insights`) exigem `instagram_business_basic` +
  `instagram_business_manage_insights`, e para contas de terceiros (as dos
  clientes) a Meta só concede a segunda com Advanced Access (App Review e
  Business Verification; DEPLOY.md, roteiro 11.1). Sem ela a API devolve o
  código 10 ("(#10) Application does not have permission for this action"),
  que não diz nada sobre o token — o sinal de token inválido é o 190. O
  Laravel não pedia o escopo e tratava o 10 como o 190: toda conta conectada
  virava "precisa reconectar" na primeira coleta, a publicação dela parava, e
  reconectar não resolvia. Aqui:
  - o OAuth pede o quarto escopo, sem torná-lo obrigatório (seção 24);
  - conta cujas permissões gravadas (`social_accounts.scopes`) são uma lista
    **sem** o escopo (`insightsScopeMissing`): nenhuma chamada de insights;
    `syncAccountMetrics` e `syncPostMetrics` saem `skipped`, com o aviso
    acionável no log, sem token ("Métricas indisponíveis para a conta: falta a
    permissão de métricas; reconecte aceitando todas as permissões.", com
    `conta`, `client_id` e `motivo`); o `dispatchPostMetrics` nem enfileira os
    posts dela, para que eles não tomem as 200 vagas do limite dos que têm a
    permissão. **A coleta da conta ainda chama o snapshot** (`GET
    /{ig-user-id}?fields=followers_count,follows_count,media_count`, que só
    exige `instagram_business_basic`), sem gravar nada, para conferir o token:
    o 190 — inclusive o de token ausente ou com a cifra ilegível, antes do
    HTTP (METRICAS-088) — marca a conta como em qualquer outra. Sem isso, a
    conta sem a permissão (toda conta importada do Laravel, até reconectar)
    perderia a detecção diária do token revogado e só a veria na publicação
    ou na renovação. A coleta do post não chama nada (o despachante já a
    deixa de fora). `scopes` nulo (desconhecido: conta gravada sem o
    registro) tenta normalmente, e não-lista também. A conta importada do
    Laravel traz a lista que ele gravou (as três permissões, sem a de
    métricas): fica sem insights, com o aviso, até ser reconectada;
  - o 10 em qualquer chamada de insights (conta, mídia ou a confirmação
    abaixo) dá o desfecho `unavailable`: o mesmo aviso no log, nada gravado, a
    conta continua conectada e publicando. O `errors.ts` não distingue a faixa
    200-299 (`isPermissionDenied` é só o 10), e ela continua tratada como os
    demais códigos (só o log);
  - **a negação fica guardada** no Redis até o fim do dia UTC, na mesma chave
    da confirmação (`{REDIS_PREFIX}:metrics-permission:{conta}:{dia UTC}`), com o
    valor `negada:<hash curto do token cifrado>`: os outros posts da conta no
    mesmo dia saem sem chamar a API (`skipped`, com o aviso — um por post, além
    do da coleta da conta), como saíam quando a conta ficava expirada
    (METRICAS-224); a conta reconectada (outro token, talvez já com a
    permissão) não herda a negação; o dia seguinte confere de novo. A coleta
    da conta das 04:10 que recebe o 10 já grava a negação. O despachante filtra
    só pelas permissões gravadas e continua enfileirando os posts dessa conta.
    Efeito colateral aceito: com a negação guardada, os posts do dia não
    chamam a Meta, e um token revogado depois da coleta da conta só é visto na
    coleta da conta do dia seguinte (ou antes, na publicação);
  - **o aviso da tela vem só da lista gravada**: a página do cliente e
    "Integrações" mostram "Métricas indisponíveis: …" quando `scopes` é uma
    lista sem o escopo (`scopeNotices`, seção 24). O 10 recebido de uma conta
    com `scopes` nulo, ou com a lista que já traz o escopo, não grava nada no
    banco: só o aviso no log, e a conta segue "Conectada" sem aviso na tela.
  Só `collection.ts` chama os insights: despachantes, melhor horário, resumo,
  CSV e PDF leem o banco e não marcam conta nenhuma. A renovação de tokens
  (seção 24) e o motor (seção 25) não leem insights e não mudam.
- **O 10 de uma mídia** (METRICAS-300). A Meta usa o 10 em insights de mídia
  também por motivo da própria mídia ("Not enough viewers for the media to show
  insights", Story com menos de 5 visualizações). `mediaFailureOutcome` confere
  a permissão com os insights da conta (`confirmInsightsPermission`: **uma**
  chamada a `/{id}/insights` com uma métrica só, `reach` do dia de ontem UTC,
  sem gravar; o 100 também conta como permissão confirmada): se a conta
  responde, só aquele post falha (log "Métricas: coleta do post falhou" com
  `permissao_da_conta: confirmada`); se também nega com o 10, falta a permissão
  (`unavailable`, `permissao_da_conta: negada`, sem marcar); se responde 190,
  marca (`token inválido`); se falha por outro motivo, só o log, e o post
  seguinte tenta de novo. **O resultado vale para a conta o dia inteiro**
  (passo D2): a confirmação (`1`) e a negação (`negada:…`) ficam no Redis até o
  fim do dia UTC (`insightsPermissionKey`/`secondsUntilEndOfUtcDay`), e a
  coleta da conta das 04:10 grava uma ou outra; dois jobs da mesma conta ao
  mesmo tempo esperam a mesma chamada (memória do processo, chave com o hash do
  token). N posts da mesma conta com o 10 no mesmo dia custam no máximo uma
  chamada a mais, nenhuma se a coleta da conta já passou. A falha transitória
  não guarda nada. Com o Redis fora, aviso no log e confirma direto, uma
  chamada por post. Conferir com a Meta real fica para o dia da troca
  (DEPLOY.md, roteiros 11.1 e 11.3; PENDENCIAS, "conferir no dia da troca").
  A marca é um UPDATE condicional — conta ainda conectada, não desconectada e
  com a mesma cifra do token que a coleta leu —: o 190 que chega depois de uma
  reconexão não marca a conta nova. Cifra que não decifra conta como sem token
  (o 190 antes do HTTP) e marca a conta para reconectar (METRICAS-290).
  Qualquer outro erro da API (rate limit, 5xx, rede, 100 nos campos da mídia
  apagada) só vai para o log ("Métricas: coleta … falhou", com `resultado`),
  sem gravar e sem nova tentativa. Erro que não é da API (banco, bug) derruba o
  job, como no Laravel.
- `raw` (`jsonb`): as chaves do Laravel (`snapshot`, `serie`, `totais`,
  `fields`, `insights`), **sem** o token (as URLs de paginação da Meta o
  trazem; `maskPayloadSecrets`) e sem NUL. Número que não é inteiro finito e
  não negativo vira nulo (a coluna é `bigint` com sinal no Postgres;
  METRICAS-257); taxa acima de 9999,9999 (não cabe em `numeric(8,4)`) vira nula
  com aviso no log, em vez de derrubar a gravação.
- **Decisões mantidas do Laravel, de propósito:** o pedido do dia é
  `since`/`until` do dia UTC e grava `values[0]` na data pedida, embora a
  Meta feche os blocos às 07:00 UTC (METRICAS-286: os dados importados seguem
  essa convenção; conferir com uma chamada real antes de mudar, PENDENCIAS);
  Story conta como medido com a taxa de curtidas + comentários (METRICAS-287) e
  segue a mesma janela de 30 dias (METRICAS-288); sem expurgo de `metrics_*`
  (METRICAS-293). Os meses ("Mês a mês", o `mes` do CSV e o PDF) passaram a
  ser os do calendário do cliente no passo D2 (seção 28, "Mês do relatório").

### Resumo e cache

- `computeMetricsSummary(ctx, clientId, from, to, db?, { timeZone?, window? })`
  devolve `MetricsSummary`, JSON puro: o período em dias UTC inteiros (`from`/`to`
  ISO, `fromDay`/`toDay`; com `window`, exatamente os dias e instantes dados — o
  mês do cliente, seção 28 —, e o período anterior com o mesmo número de dias
  terminando na véspera),
  seguidores nas pontas (soma das contas com dado no primeiro/último dia com
  seguidores, contas desconectadas incluídas), alcance/impressões/visitas/
  cliques somados só do que existe (nulo se nenhum dia informou), publicados e
  medidos **do período**, a média das taxas que existem, o período anterior de
  mesma duração, até 5 melhores posts (taxa, alcance, mais recente; com
  miniatura da primeira mídia pela rota autenticada e o `@` da conta, nulo com
  ela desconectada), a série diária e os 6 meses do calendário do cliente
  (`timeZone`; terminando no mês local de `to`, posts pelas bordas locais de
  cada mês, METRICAS-229). As consultas passam pelo
  `tenantScope` de **quem pede** e filtram o cliente explicitamente; a
  autorização vem antes, na entrada (METRICAS-114).
- Cache: `cachedMetricsSummary(metricsSummaryCacheKey(clientId, periodo, to),
  …)` — Redis, 300 s, chave `{REDIS_PREFIX}:metrics-summary:{client_id}:{periodo}:{dia UTC do fim}`,
  sem invalidação (como o Laravel, METRICAS-218). Com o Redis fora, calcula
  direto e registra um aviso: o painel nunca deixa de abrir por causa do cache.
  A exclusão definitiva do cliente apaga o resumo dele de todos os períodos
  (`forgetClientMetricsSummaries`; revisão E6, rodada 1, seção 30).

### Telas

- **Agência** (`/painel/relatorios`): `reports.viewAny`; cliente pelo
  `resolveClientSelection(…, 'required')` (padrão = primeiro por nome; alheio
  → 403 pela policy, inexistente ou malformado → 404, seção 16) e `view` no
  cliente; sem nenhum cliente, `/painel/clientes?erro=sem-cliente-relatorios`.
  Quatro indicadores, "Alcance por dia" (cor do cliente por
  `resolvePrimaryColor`, ajustada por tema; ver Gráficos) e "Seguidores por dia" (`#059669`), melhores posts,
  "Mês a mês", "Exportar CSV" e a seção "Relatórios em PDF" ("Mês do PDF",
  "Gerar PDF" e a lista; seção 28). Sem dado no período, o vazio com a coleta
  das 04:10 UTC.
- **Portal** (`/portal/relatorios`): `reports.viewAny`; **a união dos
  clientes do usuário** (divergência; METRICAS-110, METRICAS-215,
  TELAS-420): o padrão é o primeiro vínculo por `client_user.id` (o mesmo do
  cabeçalho) e o seletor aparece com mais de um cliente; `?cliente=` alheio →
  403, inexistente ou arquivado → 404. Sem vínculo, "Nenhum perfil vinculado
  à sua conta". Nada técnico: sem CSV, sem gerar PDF (só a lista para baixar,
  seção 28), sem "UTC"; o fuso sai pelo
  nome amigável ("horário de Brasília", `timezoneLabel`), e na agência
  continua o IANA ("fuso America/Sao_Paulo", METRICAS-217).
- **Período** (divergência; METRICAS-063, METRICAS-124): quatro links (7, 30,
  90, Mês atual) com `aria-current`, não `<select>` que recalcula ao mudar a
  opção (no teclado, a seta trocaria de período a cada tecla, WCAG 3.2.2). A
  troca é navegação no navegador (`?periodo=`, o 30 fora da URL): os links
  continuam montados e o foco fica no ativado; "Calculando…" numa região viva
  enquanto a tela nova não chega (`useLinkStatus`). Link cria entrada no
  histórico ("Voltar" desfaz a troca, TELAS-422).
- **Seletor de cliente** (`ReportsClientSelector`): a forma do
  `ClientSelector` (lista + "Ver") com o `<Form>` do Next: a troca é navegação
  sem recarregar, o "Ver" continua com o foco e o período vai junto (campo
  oculto). A lista é controlada e acompanha o cliente da tela sem remontar
  (no voltar do navegador também), em vez da `key` do `ClientSelector`.
- **Gráficos** (`MetricChart`): SVG com `<title>` e descrição, dia sem dado
  quebra a linha (buraco, não zero), e os valores de cada dia numa tabela
  ("Ver os valores por dia"). **Cor da linha por tema** (divergência,
  WCAG 1.4.11): a cor do cliente vale qualquer hex, e um primário quase branco
  sumia no tema claro (≈1:1) enquanto o índigo padrão da agência ficava em
  2,8:1 no escuro (tema que só existe aqui). `chartLineColors`
  (`src/shared/rules/color.ts`) calcula no servidor uma cor para cada tema com
  3:1 contra o fundo do cartão (`CARD_BACKGROUND`: branco e `slate-900`): a do
  cliente quando passa; senão a mesma cor misturada com preto (claro) ou branco
  (escuro) em passos de 5%, só até passar, para manter o tom da marca. A tela
  troca pelas variáveis CSS `--linha-grafico`/`--linha-grafico-escuro`; o
  `#059669` dos seguidores passa nos dois temas e fica. O e2e mede o traço
  calculado contra o cartão nos dois temas, inclusive com `#FEFEFE`. As datas sob o gráfico são o primeiro e o último
  dia **UTC** da série (divergência, METRICAS-185: o Laravel convertia `from`
  e `to` para o fuso do cliente, e em São Paulo o rótulo inicial caía no dia
  anterior ao primeiro ponto); na agência, uma nota diz que os dias são UTC.
  **No portal a série termina no dia de hoje do cliente** (`seriesUpTo` +
  `localDay`, passo D2): à noite em São Paulo o dia UTC seguinte já começou, e
  ele aparecia como último ponto "indisponível" de um dia que, para o cliente,
  ainda não chegou; a agência mantém os dias UTC com a nota.
- **Melhores posts**: a legenda quebra a linha (texto longo sem espaço cabe
  nos 390 px) em vez de `truncate`; "ver no Instagram" só com https do
  instagram.com, em nova aba, `rel="noopener noreferrer"`; miniatura com a
  reserva da `useImageFallback` (quadrado cinza com o ícone). **"Mês a mês"**:
  `@container` — tabela quando o cartão tem largura, um bloco por mês quando é
  estreito (celular e coluna do portal no desktop), sem rolagem lateral (o e2e
  pegou a tabela de 5 colunas passando da coluna do portal).
- Tons dos indicadores: verde/âmbar/neutro como no Laravel, na cor do número
  (texto grande: contraste mínimo 3:1, conferido no e2e nos temas claro e
  escuro).

### CSV

- `GET /painel/relatorios/{ulid}/exportar.csv?dias=7|30|90&mes=AAAA-MM`
  (route handler → `handleMetricsCsv` → `exportMetricsCsv`): sem sessão vai ao
  login, usuário do cliente vai ao portal; cliente pelo ULID sem escopo, `view`
  no cliente e `reports.viewAny` (alheio → 403, inexistente → 404, páginas de
  erro próprias). Só a agência exporta, e a regra mora no **caso de uso**
  (`isAgency` antes de qualquer leitura → 403), não só no redirecionamento do
  route handler: o visualizador do cliente tem `reports.view` e `view` no
  próprio cliente, e outra entrada que reaproveitar `exportMetricsCsv` (o D2,
  por exemplo) não abre o CSV ao portal. Resposta `text/csv; charset=UTF-8`, anexo
  `metricas-{slug}-{AAAA-MM-DD}-a-{AAAA-MM-DD}.csv` (datas do intervalo: com
  `dias`, os dias UTC; com `mes`, o primeiro e o último dia do mês do cliente,
  seção 28),
  `Cache-Control: no-store`, `nosniff`.
- Conteúdo como o `CsvExporter`: BOM, `;`, `\n`, aspas do `fputcsv`; seção 1
  (uma linha por conta e dia, contas desconectadas com o `@`) e seção 2 (posts
  publicados no período pela última coleta; conta desconectada com a coluna
  vazia); célula vazia para indisponível; sem linhas, só títulos e cabeçalhos
  (200).
- Decisões: texto que começa com `=`, `+`, `-`, `@` (ou as formas de largura
  total `＝`, `＋`, `－`, `＠`), tabulação ou quebra de linha ganha `'` (injeção
  de fórmula; METRICAS-294 — a coluna `conta` sai `'@usuario`); `dias` só
  exatamente 7, 30 ou 90 e `mes` só 01–12 com ano de 2000 a 2100
  (`CSV_MONTH_YEARS`), sem transbordo (METRICAS-188, METRICAS-268,
  METRICAS-282): fora da faixa o `mes` é ignorado como o mês 13 — "9999-12" em
  São Paulo terminaria no ano 10000 em UTC, que o Postgres recusa (era 500) —,
  e o ano entra por `setUTCFullYear`, sem a regra dos dois dígitos do
  `Date.UTC` ("0050" virava 1950); em "Mês atual" o link
  leva o mês **no fuso do cliente**, o mesmo do painel — único critério de
  "mês corrente" (METRICAS-187, METRICAS-298), que o "Mês do PDF" e a recusa
  do mês futuro seguem (seção 28). Com `mes`, a seção 1 traz os dias 1 ao
  último do mês e a seção 2 os posts publicados entre as bordas locais do mês
  (`localMonthWindow`), sem o 1º dia do mês seguinte que a janela UTC alargada
  trazia (METRICAS-186).

### Segredos

Token só cifrado: nunca em log (pino com `redact` e as mensagens do cliente
HTTP mascaradas), nunca no `publish_logs`, na auditoria, no payload dos jobs
(só ids e o dia), no `raw`, na resposta, na URL ou no CSV
(`tests/integration/metrics/collection.test.ts`: "nem no log, nem no
publish_logs, nem no Redis (payload dos jobs), nem no raw").

### Contratos para o D2/D3/D4 (o D2 já os usou: seção 28)

- **D2 (PDF e envio mensal):** cumprido no passo D2 — como cada contrato foi
  usado está na seção 28 (o mês do relatório ficou o do calendário do cliente;
  `generate-monthly-report` ganhou `requestId` e `generatedBy`; o agendador
  `relatorios-mensais` foi registrado). Os contratos do PDF para o D3 e o D4
  estão lá (o D4a os cumpriu: seção 31).
- **D3 (LGPD, saúde, auditoria):** a exportação LGPD inclui `metrics_post` e
  `metrics_account_daily` sem o `raw`, como o Laravel (METRICAS-272; seção
  30); a exclusão do cliente apaga as métricas pelas FKs dos posts e contas. Saúde:
  a coleta não grava alerta (como o Laravel); conta marcada `expired` pela
  coleta aparece "Token expirado" em Integrações, que já lê
  `connection_status`.
- **D4 (importador e CLI) — cumprido no passo D4a (seção 31):** colunas iguais às do Laravel.
  `metrics_account_daily`: `date` como `'AAAA-MM-DD'` (dia UTC), contagens
  `bigint` anuláveis (negativo → nulo), `raw` `jsonb` (texto JSON do MySQL
  → objeto; tirar tokens das URLs de paginação com `maskPayloadSecrets`),
  único `(social_account_id, date)`. `metrics_post`: `collected_at`
  `timestamptz` no início do dia UTC (o MySQL guarda `AAAA-MM-DD HH:MM:SS`
  sem fuso, em UTC), `engagement_rate` `numeric(8,4)` (o `decimal:4` vem como
  texto), único `(post_id, collected_at)`. A CLI no container enfileira
  `sync-account-metrics` com `{socialAccountId, date}` para recolher um dia
  (o `--dia` do Laravel; grava os seguidores de hoje naquele dia,
  METRICAS-192) e pode chamar `dispatchPostMetrics({ limit })` para o
  `--limite`.

### Testes

- Unitário: `tests/unit/metrics/metrics-rules.test.ts` (arredondamento e
  formatação do PHP, variações e tons, agregações, gráfico, período no fuso do
  cliente, CSV e a faixa de anos do `mes`, fórmula em largura total, legenda),
  `tests/unit/shared/color.test.ts` (cor da linha com 3:1 nos dois temas) e `tests/unit/metrics/insights-normalize.test.ts`
  (conversão numérica, leitura da série e dos totais, `views` pelo tipo,
  conjuntos de métricas, janela do dia).
- Integração (Postgres e Redis reais, `fetch` interceptado com as fixtures de
  `tests/fixtures/instagram/`): `insights.test.ts` (conta, mídia, conjunto
  menor, nenhum aceito, erros, `raw` sem token), `collection.test.ts`
  (despachantes, agendadores e concorrência, gravação e upsert, 100, 190, 10 —
  inclusive o 10 de uma mídia conferido com a conta —, transitórios, sem token,
  corridas, conta desconectada no meio, post sumido, segredos),
  `insights-permission.test.ts` (a permissão de métricas: permissões gravadas
  sem o escopo — nenhuma chamada de insights, a conta só confere o token pelo
  snapshot e o 190 ou o token ausente ainda a marcam —, `scopes` nulo tentando
  normalmente, o despachante de posts sem a conta sem a permissão, o 10 na
  conta com a publicação seguindo, o 10 na mídia com a confirmação negando, a
  memória da negação por token e dia, e o 190 marcando),
  `summary.test.ts` (agregação, período anterior com bordas, conta
  desconectada, miniaturas, isolamento, cache), `reports.test.ts` (agência,
  seletor e negativas, variação e tons com o período anterior, cor da linha,
  portal e união, CSV e período, só a agência exporta, políticas) e
  `report-pages.test.ts` (páginas renderizadas, vazios, metadata, route handler
  do CSV, `mes` fora da faixa sem 500).
- E2E (`tests/e2e/relatorios.spec.ts`, celular e desktop): o worker coleta de
  verdade contra o servidor falso (`scripts/e2e-fake-apis.mjs` responde aos
  insights com as fixtures), a agência troca o período pelo teclado sem perder
  o foco ("Calculando…" com a tela segurada por `page.route`), baixa o CSV
  (BOM, nome, conteúdo), troca de cliente pelo "Ver" mantendo o período e o
  foco, "Voltar" desfazendo a troca de período e a de cliente (TELAS-422),
  contraste nos dois temas — texto e o traço dos gráficos (3:1), inclusive com
  a cor de cliente `#FEFEFE` — e nada passando de 390 px; o portal abre no
  primeiro vínculo, troca para o outro cliente e não mostra nada técnico.
- Nenhuma dependência nova; nenhuma mudança de schema (sem migration).

## 28. Fase D — relatório mensal em PDF: como ficou e decisões

Passo D2 da Fase D: o PDF white-label do mês (geração sob demanda pela agência
e envio automático no dia 1), a lista "Relatórios em PDF" nas duas telas de
relatórios, o download e o e-mail "Relatório do mês" com o anexo. Paridade em
`docs/paridade/metricas-relatorios.md` (seções do PDF, do job e do comando
`reports:monthly`) e nos itens de relatórios de `telas.md`,
`aprovacao-portal-notificacoes.md`, `auth-usuarios-permissoes.md` e
`clientes-configuracoes-saude-lgpd.md`. Também fechou duas pendências do D1:
a confirmação do 10 de mídia por conta e dia (METRICAS-300, seção 27, "Coleta")
e a série do portal cortada no dia de hoje do cliente (METRICAS-185, seção 27,
"Gráficos").

### Onde fica

- **Código puro**: `src/shared/rules/reports.ts` (mês do relatório:
  `parseReportMonth`, `reportMonthOptions`, `isFutureReportMonth`,
  `previousReportMonth`, `reportPeriodOf`; rótulos `reportMonthLabel`
  "Setembro/2026", `reportLongMonthLabel` "Setembro de 2026",
  `reportTitleMonth` "setembro/2026"; `humanReportSize` "312 KB"/"1,2 MB";
  `weeklyReach` (as semanas de 7 dias do Blade); `reportSentNote`; pedido velho
  `isStaleReportRequest`; os textos `REPORT_MESSAGES`), `src/shared/rules/metrics.ts`
  (`localDay`, `localMonthOf`, `localDayWindow`, `localMonthWindow`,
  `previousDayWindow`, `addMonths`, `seriesUpTo`), `src/shared/report-view.ts`
  (o que as telas recebem e `REPORT_PDF_ROUTES`) e
  `src/shared/schemas/reports.ts` (`generateReportSchema`).
- **Servidor** (`src/server/modules/reports/`): `html.ts`
  (`buildMonthlyReportPage`, `escapeHtml`), `pdf.ts` (interface `PdfRenderer`,
  `ChromiumPdfRenderer`, `PdfRenderError`, `PDF_TIMEOUTS`,
  `resolveChromiumExecutable`, `getPdfRenderer`/`setPdfRenderer`),
  `generation.ts` (o job `generate-monthly-report`), `monthly.ts`
  (`dispatchMonthlyReports`, o job `send-monthly-reports`), `records.ts`
  (trava por cliente e mês, pedido, enfileirar pelo outbox),
  `actions/request-monthly-report.ts` (o caso de uso do "Gerar PDF"),
  `queries.ts` (lista, seções das telas, conferência, download,
  `reportPathsOfClients`), `form-actions.ts` e `download-request.ts` (o que os
  route handlers chamam).
- **Banco**: tabela nova `report_requests` (migration
  `drizzle/0007_report_requests.sql`); `reports` continua com as colunas do
  Laravel.
- **Rotas**: Server Action `gerarRelatorioPdf` (`src/app/_actions/reports.ts`);
  `GET`/`HEAD /relatorios/{ulid}/baixar` (download, painel e portal) e
  `GET /painel/relatorios/{ulid}/pdfs` (a lista em JSON que a agência confere),
  os dois só delegando.
- **Telas**: `src/components/reports/` — `AgencyReportSection` (no lugar do
  `FutureSection` de `/painel/relatorios`), `PortalReportSection`
  (`/portal/relatorios`) e `ReportList`.
- **Worker**: fila `reports` com concorrência 1 (`QUEUE_CONCURRENCY`), o
  agendador `relatorios-mensais` (`0 9 1 * *`, seção 6) e os dois
  processadores em `src/worker/processors.ts`.

### Mês do relatório (decisão)

**O mês do relatório é o mês do calendário do cliente** (`clients.timezone`,
`displayTimezone`), com o mesmo critério em todo lugar: o PDF, o envio do dia
1, o "Mês do PDF", o "Mês a mês" das telas e o `mes` do CSV (METRICAS-191,
METRICAS-229, METRICAS-298, METRICAS-186). O Laravel misturava: o PDF e o
"Mês a mês" usavam o mês UTC (`startOfMonth()` em UTC), o "Mês atual" do
painel já era o do cliente, e a seção de posts alargava o fim até o 1º dia do
mês seguinte. Como ficou:

- **Métricas diárias**: os dias 1 ao último do mês (`localMonthWindow` →
  `fromDay`/`toDay`). A métrica do dia D continua sendo a do dia UTC D (a
  coleta grava o dia UTC, METRICAS-286); "o dia 1 do cliente" é a linha do dia
  1, sem misturar com o dia 31 do mês anterior.
- **Posts**: publicados entre as bordas **locais** do mês (instantes exatos:
  00:00 do dia 1 ao fim do último dia no fuso do cliente). O post das 22:00 de
  30/09 em São Paulo (01:00 de 01/10 em UTC) é de setembro.
- **"Mês a mês"**: os 6 meses locais terminando no mês local do fim do período;
  os posts de cada mês pelas bordas locais (`computeMetricsSummary` com
  `timeZone`). **"Mês corrente"**: `currentLocalMonth`/`localMonthOf` (a mesma
  regra do "Mês atual" do D1); "Mês do PDF" oferece o mês corrente e os 11
  anteriores, e mês futuro é recusado no caso de uso.
- **Envio do dia 1**: `previousReportMonth(now)` — o mês anterior ao mês **UTC**
  corrente às 09:00 UTC do dia 1. Para fusos de UTC−9 a UTC+14 esse é o mês que
  acabou de terminar no calendário do cliente. Para UTC−10 a UTC−12 (Havaí,
  ilhas do Pacífico) às 09:00 UTC ainda é o último dia do mês anterior por até
  3 h: o relatório sai com esse último dia ainda incompleto, como já saía no
  Laravel (que nem considerava o fuso). Nenhum cliente da agência está nesses
  fusos; o "Gerar PDF" do mesmo mês, no dia seguinte, regera completo.
- Os períodos móveis do painel (7/30/90 dias e "Mês atual") continuam com a
  janela UTC do D1 e a nota "dias UTC" na agência (METRICAS-184/185).

### Pedido, estados e corrida (`report_requests`)

No Laravel o PDF saía na própria requisição (Dompdf, `send: false`) e não havia
estado intermediário. Aqui o Chromium roda no worker, e a tabela nova
`report_requests` guarda o "Gerando…" e a falha com a mensagem acionável:
`client_id`, `period_start`, `requested_by` (quem pediu; nulo no envio do dia
1), `send`, `status` (`pending`/`failed`, enum PHP-like com `CHECK`),
`error_message`, `started_at`, `finished_at` e timestamps. Índice único parcial
`report_requests_pending_client_period_unique` (um pendente por cliente e mês).
No sucesso o pedido é **apagado** (o relatório pronto é a linha de `reports`);
a falha fica, e a lista mostra a última por 7 dias (ou até um pedido novo do
mês).

- Toda abertura de pedido e toda gravação do relatório passam pela trava
  `pg_advisory_xact_lock(hashtextextended('report:{cliente}:{mês}'))`
  (`lockReportMonth`): dois "Gerar PDF" ao mesmo tempo, o botão junto com o
  envio do dia 1, ou duas execuções do envio não geram dois pedidos nem dois
  jobs (METRICAS-280). Pedido pendente em andamento é reaproveitado (o envio
  do dia 1 que encontra o pedido do botão passa `send` a verdadeiro). **O job
  relê `send` e quem pediu da linha travada do pedido na transação final**, não
  do payload nem do que leu ao assumir o pedido: se o envio do dia 1 chega com o
  PDF do botão já em impressão, o reenfileiramento com o mesmo `jobId` é
  ignorado pelo BullMQ, mas o job em curso vê o `send` ligado e manda o e-mail
  (uma vez, com `sent_at`). Se o envio chega depois da gravação, o pedido já
  saiu e o envio abre outro (um job novo gera e manda). Quem pediu e foi
  apagado de vez sai como `generated_by` nulo (a FK `set null` já zerou o
  pedido).
- **Pendente velho** (worker morto, fila parada): esperando há mais de 30 min
  ou começado há mais de 5 min (`isStaleReportRequest`). A lista o mostra como
  falho ("A geração deste PDF foi interrompida. Clique em \"Gerar PDF\" de
  novo…") e para de conferir; o próximo pedido do mês o marca falho e abre
  outro, **herdando o `send` do velho** (o "Gerar PDF" que encontra o pedido do
  dia 1 parado na fila não perde o e-mail do mês). O job do pedido velho, se
  ainda rodar, não faz nada (o pedido não está mais pendente). Nunca fica
  "Gerando…" para sempre.
- O job enfileirado leva só ids e o mês (`{clientId, month, send, requestId,
  generatedBy}`), com `jobId` derivado do pedido (`jobIdFor`): reenfileirar o
  mesmo pedido não duplica. Prioridade 1 para o botão e 10 para o envio do dia
  1 (quem espera na tela passa à frente do lote).

### "Gerar PDF" (sob demanda)

- Server Action fina → `requestMonthlyReport(ctx, input, { now })`: Zod
  (`clientUlid` ULID, `month` `AAAA-MM` de 2000 a 2100, no máximo 7
  caracteres), cliente pelo ULID sem escopo e a policy (`clientPolicy.view` +
  `reportPolicy.create`: só a agência, com `reports.view`; portal e cliente
  alheio → 403), mês futuro no calendário do cliente → erro no campo, limite de
  10 pedidos por usuário em 10 min (`RATE_LIMITS.reportGenerate`, mensagem com
  o tempo de espera). Na transação: trava, pedido (`requested_by` = quem pediu,
  METRICAS-056) e o job no `MailOutbox`, enfileirado **depois do commit**. Fila
  fora: o pedido vira falho e a resposta é 503 com a mensagem de tentar de
  novo. Sob demanda não manda e-mail (`send: false`, como o Laravel).
- A resposta traz a lista já com "Gerando…" e a mensagem "Gerando o PDF de
  {Mês/AAAA}. Ele aparece na lista em instantes; você pode continuar usando a
  página." numa região viva educada. Pedido repetido do mesmo mês: "O PDF de
  {Mês/AAAA} já está sendo gerado…", sem outro job.
- **Atualização sem recarregar**: enquanto a lista tem um pendente, a seção
  confere `GET /painel/relatorios/{ulid}/pdfs` a cada 2 s (`REPORT_POLL`;
  10 s depois de 3 falhas seguidas, com o aviso "Não deu para atualizar a
  lista agora (sem conexão?)…") e **para sozinha** quando não há mais pendente.
  Também para (`reportPollAfterFailure`, com o aviso numa região viva) quando a
  resposta não vai melhorar tentando de novo — sessão expirada (401: "Sua
  sessão expirou e a lista parou de se atualizar. Entre de novo…") ou cliente
  fora do alcance (403/404: "…este cliente não está mais disponível para
  você… Recarregue a página.") — e depois de 20 falhas seguidas (uns 3 min:
  "A lista parou de se atualizar depois de várias tentativas…"). Um novo
  pedido aceito recomeça a conferência.
  Quando um item passa de "Gerando…" a pronto, o aviso "Relatório de
  {Mês/AAAA} gerado ({tamanho})." entra na região viva (falha: "Não foi
  possível gerar o PDF de {Mês/AAAA}. Tente de novo; se persistir, fale com o
  suporte."); nada muda de lugar nem rouba o foco (o "Gerar PDF" continua
  montado, `SubmitButton` com "Pedindo…" e foco preservado). Formulário dentro
  da borda de conexão (`withActionConnection`): sem rede, volta com o mês
  escolhido e o aviso. Depois de qualquer resposta (aceito, já em andamento ou
  erro como o limite de pedidos) o "Mês do PDF" continua no mês pedido: o
  formulário do React 19 se reinicia depois da ação, e o seletor é recriado com
  esse mês como `defaultValue` (no Laravel a página recarregava e voltava ao
  primeiro mês).
- **Lugar do formulário (divergência visual)**: "Mês do PDF" + "Gerar PDF"
  ficam no cabeçalho da seção "Relatórios em PDF", no fim da página, junto da
  lista que alimentam (e onde o "Gerando…" aparece); no Blade ficavam no topo,
  à direita, ao lado de "Exportar CSV" (TELAS-150).
- Lista: os 12 relatórios mais recentes do cliente por mês (`tenantScope`),
  com os pedidos pendentes e falhas recentes por cima do mês correspondente, e
  **no máximo 12 itens** no total (o mês de um "Gerar PDF" está sempre entre
  eles: as opções são o mês corrente e os 11 anteriores);
  cada item "{Mês/AAAA}", "gerado {dd/mm/aaaa HH:mm}" no fuso do cliente (e
  " · enviado por e-mail" ou " · regerado depois do envio por e-mail") e
  "Baixar PDF" (com o mês no nome acessível). Vazio da agência: "Escolha o mês
  acima e clique em \"Gerar PDF\". No dia 1 de cada mês o sistema gera e envia
  sozinho.".

### Envio do dia 1 (`send-monthly-reports`)

- Agendador `relatorios-mensais` às 09:00 UTC do dia 1 (o `reports:monthly` do
  Laravel). Elegíveis como no Laravel: cliente `active`, não arquivado, com
  ao menos uma conta social não removida (qualquer estado de conexão;
  `whereHas('socialAccounts')`), em ordem de id. Para cada um, numa transação
  travada: se o relatório do mês já tem `sent_at`, pula ("{cliente}: relatório
  de MM/AAAA já enviado."); senão abre (ou reaproveita) o pedido com envio e
  enfileira o job pelo outbox. Linhas e resumo ("{n} relatório(s)
  enfileirado(s) para MM/AAAA.") no log do job. Cliente cuja transação falha,
  ou cujo job não entra na fila (Redis fora no meio do laço), fica de fora com
  `client_id` e `mes` no log, os demais seguem e o job termina falho com a
  contagem (`MonthlyDispatchError`): entra no alerta de jobs falhados e o
  "Tentar de novo" completa o que faltou (o pedido pendente é reaproveitado
  com o mesmo id de job; seção 29). **Idempotência é divergência**
  (pedida para o webapp): no Laravel o comando rodado de novo no mês
  enfileirava e mandava os e-mails outra vez.
- O job com envio: gera, grava, e **na mesma transação** chama
  `notifyMonthlyReportReady` (linha em `notifications` + e-mail no outbox para
  `client_admin` e gestores vinculados, cada um com o seu link) e marca
  `sent_at` só se houve destinatário (METRICAS-166). Depois do commit o outbox
  é esvaziado; se **nenhum** e-mail entrou na fila, `sent_at` volta a nulo
  (uma nova execução manda). Reexecução no mesmo mês, com `sent_at`, não gera
  nem manda de novo (idempotente). Sem destinatário: o PDF fica no painel,
  `sent_at` nulo e o aviso "Relatório mensal sem destinatário" no log do job
  (com `client_id` e `mes`, as chaves do Laravel). Junto com o "Gerar PDF" do
  mesmo mês (o pedido do botão em impressão, ou o pedido do dia 1 parado que o
  botão substitui), o e-mail sai uma vez: ver "Pedido, estados e corrida".

### Geração (`generate-monthly-report`)

1. Assume o pedido (precisa estar pendente; sem `requestId`, abre um — a CLI do
   D4a, seção 31). Cliente inexistente ou arquivado → o pedido falha com "O cliente foi
   arquivado durante a geração…" (METRICAS-165).
2. Resumo do mês (`computeMetricsSummary` com a janela local), marca da agência
   das configurações salvas (`getAgencyBranding`, também no worker,
   METRICAS-221), cor do cliente por `resolvePrimaryColor` (só hex; senão a da
   agência, METRICAS-299), logo do cliente e miniaturas dos melhores posts lidas
   de `STORAGE_PATH` e embutidas como `data:` (logo até 2 MB, miniatura até
   512 KB, só PNG/JPEG/WebP/GIF pela extensão; ausente, grande ou ilegível → sem
   a imagem, e o cabeçalho mostra o nome da agência na cor, METRICAS-231).
3. HTML no servidor (`buildMonthlyReportPage`) → PDF pelo Chromium, **fora** de
   transação; o resultado precisa começar com `%PDF`.
4. Grava `clients/{id}/relatorios/{AAAA-MM}-{12 aleatórios [a-z0-9]}.pdf`
   (arquivo novo a cada geração, gravação atômica). Disco que recusa →
   falha de geração (METRICAS-296).
5. Transação travada: cliente ainda ativo, pedido ainda pendente; o relatório
   do mês é **atualizado no lugar** (mesmo id e ULID; `sent_at` mantido;
   `generated_by` = quem pediu, nulo no dia 1; METRICAS-054, METRICAS-209) ou
   criado; os pedidos do mês saem. Depois do commit o arquivo antigo é apagado
   (METRICAS-269); se a transação não gravou (cliente arquivado no meio,
   pedido superado), o arquivo novo é apagado. Se o banco recusar a gravação
   (queda, trava, restrição), o arquivo novo é apagado, o pedido vira falho com
   a mensagem de tentar de novo (sem esperar virar "interrompida") e o erro
   sobe (job `failed`).
6. Log "Relatório mensal gerado" com `client_id`, `mes` e `bytes`.

Falha do Chromium (ausente, não abriu, prazo estourado, não devolveu PDF) ou
do disco: o pedido vira falho com "Não foi possível gerar o PDF agora. Tente de
novo; se persistir, fale com o suporte.", o log registra o motivo
(`motivo: browser_missing|launch|timeout|render`, sem conteúdo do relatório
nem segredo) e o erro é relançado: o job fica `failed` no BullMQ (uma
tentativa, METRICAS-213) para a saúde do D3. O relatório anterior do mês fica
intacto.

### O PDF (Chromium) e a página

- `ChromiumPdfRenderer`: `playwright-core` com o Chromium do sistema
  (`PLAYWRIGHT_CHROMIUM_PATH`; sem ele, o do Playwright instalado, depois
  `PLAYWRIGHT_BROWSERS_PATH/chromium*` e `/usr/bin/chromium`; nunca baixa
  navegador). Um por vez (fila de concorrência 1), argumentos
  `--no-sandbox --disable-dev-shm-usage --disable-gpu`, contexto com
  **JavaScript desligado**, `offline`, service workers bloqueados e **toda
  requisição abortada e registrada** (`page.route('**/*')`): a página não busca
  nada na rede; se tentasse, o job registra quantas foram bloqueadas.
  `setContent` → `page.pdf` A4, margens 22 mm × 18 mm (as do Blade),
  `printBackground`, rodapé por `footerTemplate` em toda página.
- O pacote só é carregado ao gerar o PDF (`import('playwright-core')` dentro do
  renderizador, antes do prazo total); em `src` ele só aparece como
  `import type`. O servidor web chega a este módulo por tabela (Saúde do
  sistema → `retryFailedJob` → `commercial/pdf-job` → `documents/render`), e o
  `playwright-core` avaliado lê o próprio `browsers.json`, que o rastreamento
  do standalone não copia: com o import estático a página de Configurações caía
  em erro na imagem e no e2e. O web não gera PDF; o worker gera. Guardado por
  `tests/unit/repo/playwright-core-lazy.test.ts`.
- Prazos explícitos (`PDF_TIMEOUTS`): abrir 15 s, conteúdo 10 s, PDF 20 s e
  **35 s no total** (abaixo dos 48 s do encerramento do worker, seção 6); o
  prazo total fecha o navegador. O navegador é fechado sempre (`finally`),
  também no erro; se o prazo estourar com ele ainda abrindo, o `finally` espera
  a abertura terminar e fecha o que ela devolver (nenhum processo nem perfil
  temporário fica para trás). Exceção: se estoura o próprio prazo de abertura
  (`launchMs`) com um Chromium que não responde, a rejeição chega na hora, mas
  o processo e o perfil temporário só somem quando o Playwright desiste do
  encerramento gracioso e manda SIGKILL (até 30 s, o `closeOrKill` interno; o
  `launch` não expõe o processo para matá-lo antes). No worker, que fica de pé,
  isso se resolve sozinho; se o Node sair antes, sobram. Sem arquivo temporário (o PDF volta em memória e
  vai direto para a gravação atômica do storage).
- **Sinais**: o `chromium.launch` vai com `handleSIGTERM`, `handleSIGINT` e
  `handleSIGHUP` desligados. Com os padrões do Playwright, o SIGTERM do
  `docker stop` (repassado pelo tini) fecharia o navegador na hora e o PDF em
  curso falharia — no lote do dia 1, o cliente do job em curso perderia o
  e-mail do mês —, e o SIGINT chamaria `process.exit(130)`, cortando o
  encerramento gracioso das outras filas. Quem fecha o navegador é o `finally`;
  o encerramento do worker espera o job (seção 6).
- Página (`buildMonthlyReportPage`): os textos, seções, ordem e formatação do
  `monthly.blade.php` — cabeçalho com nome do cliente, "Resultados no
  Instagram · {Mês de AAAA}" e o logo (ou o nome da agência), "Visão geral do
  mês" (4 indicadores com as dicas e o verde/vermelho do Blade), "Comparativo
  com o mês anterior", "Melhores posts do mês" (legenda até 80 de largura ou
  "Sem legenda"), "Alcance semana a semana" e o rodapé "Relatório gerado por
  {agência} em {dd/mm/aaaa HH:mm} · Dados fornecidos pela API do Instagram.
  \"Indisponível\" = a plataforma não informou o dado."; mês sem dado, só o
  parágrafo do Blade. Número ausente = "indisponível", nunca zero.
- **Escape**: todo texto do usuário e da API (nome do cliente e da agência,
  legenda, `@` da conta) passa por `escapeHtml` depois de limpo
  (`cleanSingleLineText`: sem NUL nem controles); `src` de imagem só
  `data:image/(png|jpeg|webp|gif);base64`; CSP na própria página
  (`default-src 'none'; img-src data:; style-src 'unsafe-inline'`). Testado com
  `<script>`, `<img src="http://…">`, aspas e `\u0000`.
- **Cor**: o filete do cabeçalho e dos títulos usa a cor do cliente exata; o
  título e o nome da agência usam a mesma cor escurecida até 4,5:1 sobre o
  branco quando ela não passa (cor clara como `#FACC15` sumia no papel); a
  linha do gráfico, `chartLineColors(cor).light` (3:1).
- **Divergências visuais (Dompdf → Chromium)**: fonte Noto Sans (imagem
  Docker, `fonts-noto-core`; DejaVu Sans e Liberation de reserva) no lugar da
  DejaVu Sans do Dompdf, então quebras de linha e paginação mudam um pouco; o
  rodapé sai pelo rodapé de impressão do Chromium (dentro da margem de baixo,
  em toda página) em vez do `position: fixed; bottom: -12mm`; o cabeçalho de
  tabela se repete na página seguinte e linhas não se partem entre páginas.
  **Acréscimos**: o gráfico "Alcance por dia" (SVG, dia sem dado quebra a
  linha) dentro de "Alcance semana a semana", antes da tabela, e a miniatura
  (28 px) do post na coluna "Post" quando há derivado; nenhum texto, seção ou
  ordem do Blade muda.

### Armazenamento e download

- Arquivo em `STORAGE_PATH/clients/{client_id}/relatorios/` (fora do público,
  como toda mídia); a URL nunca leva o caminho, só o ULID do relatório.
- `GET /relatorios/{ulid}/baixar` (a mesma rota no painel e no portal, o
  `reports.download` do Laravel): sem sessão vai ao login voltando para cá;
  relatório pelo ULID sem escopo + `reportPolicy.view` (agência com
  `reports.view` no cliente; usuário do cliente só os do próprio cliente; outro
  cliente → **403**, página própria); inexistente, ULID malformado (inclusive
  com NUL) ou cliente arquivado → 404; **arquivo sumido do disco** → 404 com
  "Arquivo do relatório não encontrado" e o que fazer (agência: gerar de novo;
  portal: pedir à agência), nunca 500 (METRICAS-253). Resposta em stream,
  `application/pdf`, `Content-Disposition: attachment; filename="relatorio-AAAA-MM-{cliente}.pdf";
  filename*=UTF-8''…` (RFC 6266, `reportFilename`), `Cache-Control: private,
  no-store`; `HEAD` também. O route handler manda o `Content-Length`, mas no
  servidor standalone a resposta sai `chunked`, sem ele: a mesma limitação
  conhecida da mídia (seção 7, "`Content-Length` no servidor real",
  MIDIA-370). Relatório de cliente arquivado responde 404 para todos, também
  para o owner (divergência: no Laravel quem vê todos os clientes baixava como
  `relatorio-AAAA-MM-cliente.pdf`, METRICAS-009).

### Portal

`/portal/relatorios` ganhou a seção "Relatórios em PDF" do cliente escolhido
(segue o seletor da união de clientes): só a lista para baixar, **sem** "Gerar
PDF", sem "Gerando…" e sem falha (nada técnico). Vazio: "O relatório do mês
chega por e-mail no dia 1 e fica guardado aqui." para quem recebe o e-mail
(`reportRecipients`) e "O relatório do mês fica guardado aqui a partir do dia
1." para o visualizador, que não recebe.

### Segredos

Nenhum token passa pelo PDF: o resumo só lê métricas e posts; o payload do job
tem ids e o mês; os logs têm `client_id`, `mes`, `bytes` e o motivo da falha;
a lista e o JSON da conferência não têm caminho de disco
(`tests/integration/reports/monthly-report.test.ts`: "nada de segredo no log
nem no payload: só ids e o mês").

### Contratos para o D3/D4

- **D3 (saúde, auditoria, LGPD, backup):**
  - Saúde: job `generate-monthly-report` falho fica `failed` na fila `reports`
    (uma tentativa) e entra na contagem de jobs falhos do alerta
    (`failedJobsAlert`); o pedido falho em `report_requests` tem a mensagem.
    Pendente velho é tratado na leitura (`isStaleReportRequest`), sem job de
    limpeza; se o D3 quiser expurgar, apague `report_requests` com
    `status = 'failed'` e `updated_at` > 7 dias.
  - LGPD: `reportPathsOfClients(clientIds)` (`src/server/modules/reports/queries.ts`)
    devolve os caminhos dos PDFs para a exportação e a exclusão. A exclusão do
    cliente apaga `reports` e `report_requests` pelas FKs (`cascade`) e, desde
    o passo D3b, os arquivos (seção 30); a exportação inclui as linhas de
    `reports` (sem o caminho) e os PDFs.
  - Auditoria: gerar/enviar não grava auditoria (o Laravel também não);
    `generated_by`, `generated_at` e `sent_at` ficam no próprio relatório.
  - Backup: o `backup.sh` só copia o banco (`pg_dump`); os PDFs, como a
    mídia, estão sob `STORAGE_PATH` (volume `storage`) e **não** entram no
    backup diário — o backup do volume está no DEPLOY.md (8.2, passo D4b).
    O expurgo dos pedidos falhos com mais de 7 dias entrou no
    `limpar-logs` (seção 29).
- **D4 (importador, CLI, deploy) — importador e CLI cumpridos no passo D4a
  (seção 31: PDFs copiados no mesmo caminho relativo, com os ids do Laravel;
  `reports:monthly` na CLI); o deploy, no D4b (seção 32):**
  - `reports` com as colunas do Laravel: `ulid`, `client_id`, `period_start`
    e `period_end` (`'AAAA-MM-DD'`), `path` (relativo), `size_bytes`,
    `generated_by` (id do usuário importado, nulo se não houver),
    `generated_at`, `sent_at` (`timestamptz`, o MySQL guarda UTC sem fuso).
    Copie cada arquivo de `storage/app/<path>` do Laravel para
    `STORAGE_PATH/<path>` **no mesmo caminho relativo** (`clients/{id}/relatorios/…`;
    se o id do cliente mudar na importação, reescreva o caminho e mova o
    arquivo). Relatório sem arquivo continua listado e o download responde o
    404 que manda gerar de novo. `report_requests` não existe no Laravel: não
    importe nada.
  - CLI `reports:monthly [--mes=AAAA-MM] [--sem-envio]`: chamar
    `dispatchMonthlyReports({ now, logger, month, send })` (`month` opcional,
    `send: false` = `--sem-envio`; com envio, o cliente cujo mês já tem
    `sent_at` é pulado — divergência: no Laravel a reexecução reenviava) ou
    enfileirar `generate-monthly-report` com `{clientId, month, send,
    requestId: null, generatedBy: null}` para um cliente.
  - Deploy: a imagem já tem `chromium` e `fonts-noto-core` e define
    `PLAYWRIGHT_CHROMIUM_PATH=/usr/bin/chromium` (o job docker do CI abre o
    Chromium com o `playwright-core` da imagem).

### Testes

- Unitário: `tests/unit/reports/report-rules.test.ts` (mês do relatório, faixa,
  futuro no fuso, mês do envio, rótulos, tamanho, semanas, lista, pedido velho)
  e `tests/unit/reports/report-html.test.ts` (seções e ordem do Blade, KPIs,
  variações, mês sem dado, rodapé no fuso, logo/marca, escape de `<script>`,
  `<img src="http://…">` e NUL, legenda, cor com 4,5:1 e 3:1).
- Integração (Postgres e Redis reais):
  `tests/integration/reports/monthly-report.test.ts` — **PDF de verdade pelo
  Chromium** (começa com `%PDF`, A4, texto extraído pelo `pdftotext` com os
  títulos do Blade, a legenda hostil como texto e nenhuma requisição de rede;
  logo e miniatura em `data:`), prazo estourado (sem processo nem perfil
  temporário do Chromium para trás), nenhum tratador de sinal instalado pelo
  Chromium, regeração no lugar, falha do Chromium, do disco e da gravação no
  banco, quem pediu apagado de vez no meio, cliente arquivado no meio, caso de
  uso (validação, policy, outbox depois do commit, pedido repetido e
  simultâneo, limite), pendente velho, envio do dia 1 (elegíveis,
  idempotência, e-mail com anexo para os destinatários certos, `sent_at`, sem
  destinatário com o log em `client_id`/`mes`), as duas corridas do envio do
  dia 1 com o "Gerar PDF" (envio durante a impressão do botão; botão depois do
  pedido do dia 1 parado — o e-mail sai uma vez nas duas) e segredos;
  `tests/integration/reports/report-download.test.ts` — download (agência,
  portal, visualizador e criador, 403, 404, arquivo sumido, cliente arquivado,
  cabeçalhos), a lista dos 12 mais recentes e a em JSON, a Server Action do
  "Gerar PDF" (erro no campo, sucesso sem redirecionar) e as seções nas duas
  telas (isolamento entre clientes, nada técnico no portal). No CI o Chromium e o `pdftotext` são obrigatórios (o teste falha sem
  eles); fora do CI, sem Chromium, o teste do PDF real é pulado.
- E2E (`tests/e2e/relatorios-pdf.spec.ts`, celular e desktop): a agência pede o
  PDF, vê "Gerando…" (a conferência segurada por `page.route` até a
  checagem), o worker do e2e gera o PDF de verdade e o item pronto aparece sem
  recarregar, com o aviso; o download sai com o nome do relatório e começa com
  `%PDF`; o "Mês do PDF" continua no mês pedido depois do envio e depois de um
  erro do servidor (limite de pedidos); com a sessão expirada (401) a
  conferência para com o aviso; foco nunca no `<body>`; contraste do
  "Gerando…", do "gerado em", da falha e dos avisos; nomes longos sem rolagem
  lateral a 390 px. O portal lista e baixa sem "Gerar PDF"; o vazio diz quando
  o relatório chega.
- Dependências: nenhuma nova (`playwright-core` já estava, seção 14).

## 29. Fase D — saúde do sistema, jobs falhados, backups e retenção: como ficou e decisões

Passo D3a da Fase D: o batimento do worker com os alertas de sistema, a lista
de jobs falhados com "Tentar de novo", os backups do banco em Configurações, o
`/api/health` com a paridade do `HealthController` e a retenção dos logs. A
LGPD é do passo D3b (seção 30; sem tela de auditoria, como no Laravel); o importador e a
CLI de manutenção, do D4a (seção 31); o DEPLOY.md, do D4b (seção 32).

### Onde fica

- Regras puras e textos: `src/shared/rules/system-health.ts` (nome
  `scheduler`, cadência, limites, allowlist do backup, rótulos, textos da
  tela e mensagens do "Tentar de novo").
- Servidor: `src/server/modules/system/` — `heartbeat.ts` (batimento e
  alertas), `failed-jobs.ts` (leitura da fila, limpeza do erro, contagem por
  janela), `actions/retry-failed-job.ts` (caso de uso), `form-actions.ts` +
  `src/app/_actions/system.ts` (Server Action fina), `backups.ts` (lista e
  abertura do arquivo), `backup-download-request.ts` (o route handler
  `src/app/painel/configuracoes/backups/[arquivo]/route.ts` só delega),
  `health.ts` (`/api/health`), `retention.ts` (`limpar-logs`) e `queries.ts`
  (o painel da tela).
- Tela: `src/components/settings/system-health-section.tsx` (componente de
  servidor; só o botão "Tentar de novo" é cliente, o `ActionButton`), primeira
  seção de `/painel/configuracoes`.
- Worker: agendadores `batimento` (fila própria `system`, concorrência 1) e
  `limpar-logs` (`src/server/jobs/schedulers.ts`), processadores `heartbeat` e
  `cleanup-logs` (`src/worker/processors.ts`); o `main` do worker enfileira um
  batimento assim que sobe (`bootHeartbeat`).

### Batimento e alertas (`runHeartbeat`)

- **Cadência e nome:** a cada 5 min (`*/5 * * * *`, UTC; no Laravel, 15 min
  pelo cron) e uma vez quando o worker sobe (instalação nova ou reinício longo
  não ficam "parados" até o próximo disparo), linha `scheduler` em
  `system_heartbeats` (o nome do Laravel, para o `/api/health`, o painel e o
  monitoramento lerem a mesma coisa). Parado = sem linha, sem data ou mais de
  **20 min** (`WORKER_STALE_MINUTES`, o `isStale` do Laravel; 20 min exatos
  ainda não).
- **Fila própria (decisão):** o job `heartbeat` roda na fila `system`
  (concorrência 1, só ele). Na `default` ele esperaria atrás de derivados de
  vídeo (ffmpeg), importações da nuvem e da limpeza, e um acúmulo de 20 min
  daria um "worker parado" falso, com alerta, 503 e aviso vermelho. O
  agendador que estava na `default` sai dela na sincronização da subida.
- **Ordem:** lê o batimento anterior e grava o novo numa transação com
  `pg_advisory_xact_lock` (`system-heartbeat:scheduler`): duas execuções ao
  mesmo tempo (reinício do worker, duas réplicas) se enfileiram, e a segunda
  vê a primeira como anterior — um alerta só. O batimento nunca anda para
  trás: a execução que pega a trava por último com um agora mais velho não
  sobrescreve a linha (`ON CONFLICT … DO UPDATE … WHERE last_run_at <=
  excluded.last_run_at`). Depois, sem segurar a trava, confere três coisas,
  cada uma com prazo e falhando sozinha:
  - worker parado: o anterior estava parado → `workerStoppedAlert` com o
    intervalo em ISO 8601 ("sempre" sem data); a primeira execução (sem
    linha) não avisa. Se o aviso não sai (o banco recusa a gravação), o
    intervalo fica em `{REDIS_PREFIX}:system-heartbeat:stopped-pending`
    (`SET NX`, 15 dias) e o batimento seguinte — cujo anterior já é recente —
    manda o aviso daquele intervalo ("Aviso pendente: o agendador havia
    parado desde …"); a chave sai quando o aviso sai, cai na trava de 12 h ou
    não tem owner;
  - jobs falhados: `ZCOUNT` no conjunto `failed` de todas as filas e, à
    parte, no ZSET dos e-mails com link secreto que falharam (seção 8.1),
    pela hora da falha, na janela `(fim da última contagem, agora]` →
    `failedJobsAlert(jobs, emailsComLink)`. O fim da janela fica no Redis
    (`{REDIS_PREFIX}:system-heartbeat:failed-window`, `ZADD GT`: nunca
    volta), separado do batimento, e só avança depois de contar e de o
    alerta sair (ou estar na trava de 12 h, ou não ter owner): contagem que
    falha (Redis lento) ou alerta que não sai deixam a janela onde estava e a
    falha daquele intervalo entra no batimento seguinte. Sem janela guardada,
    começa no batimento anterior (sem anterior, todos); a primeira contagem
    que falha, ou cujo alerta não sai, guarda onde a janela dela começava
    (`ZADD NX`);
  - tokens: contas do Instagram `connected` de todos os clientes
    (`systemContext()`), com `token_expires_at` ≤ agora + 3 dias (inclusive já
    vencidas) → `expiringTokensAlert`.
- **Uma execução por vez (decisão, pendência da D3a resolvida na D3b):** a
  execução inteira (gravar o batimento, conferir e avisar) segura uma trava de
  sessão do Postgres (`pg_advisory_lock`, chave `system-heartbeat:run:scheduler`)
  numa conexão própria do pool. Antes, dois batimentos sobrepostos (a subida do
  worker junto do agendado, ou um batimento lento) perdiam o alerta de jobs
  falhados: o segundo achava a trava de 12 h do primeiro (ainda sem comitar),
  registrava "já enviado nas últimas 12h", avançava a janela, e o primeiro, ao
  ter o alerta recusado, soltava a trava — a falha daquele intervalo não era
  avisada nunca. Agora o segundo espera o primeiro terminar (até 45 s,
  `lock_timeout`) e vê a janela e a trava como o primeiro as deixou; quem
  espera mais que isso (outro preso com a trava) sai sem gravar, sem contar e
  sem avançar a janela, com uma linha curta no log ("Batimento ignorado: outro
  batimento ainda está em andamento.") — o próximo, 5 min depois, confere.
  A trava de sessão sai no `pg_advisory_unlock` e, se o processo morrer, com a
  conexão. Se o `pg_advisory_unlock` falhar com a conexão viva, ela é
  descartada (`client.release(true)`) em vez de voltar ao pool: o Postgres solta
  a trava ao fechar a sessão; devolvida, ela seguraria a trava e os batimentos
  seguintes, em outra conexão, sairiam "ignorados" depois de esperar 45 s.
- **Alertas:** `notifySystemAlert` (seção 23) numa transação com o
  `MailOutbox` (e-mail depois do commit) e a linha `alerta_sistema` em
  `notifications`. Só owners ativos da agência; no máximo um por tipo a cada
  12 h (`SET NX EX` no Redis). **Decisão (correção, APROVACAO-335):** os
  owners são procurados antes de gravar a trava; sem owner, nada sai e o tipo
  não fica travado (no Laravel, a trava era gravada antes e o alerta se
  perdia por 12 h). **Decisão (correção):** a trava é pega antes da
  gravação (só assim duas execuções juntas mandam um alerta só), com um valor
  único da execução; se a transação não comita, `deliverSystemAlert` a solta
  com um compare-and-delete (nunca a de outra execução) e relança: o
  batimento seguinte manda, em vez de registrar "já enviado nas últimas 12h"
  sem nada ter saído. Se nem soltar der (Redis fora no mesmo instante), fica
  um aviso no log e o tipo só volta quando a trava vence.
- **E-mails com link que não saíram (decisão):** o convite, a redefinição de
  senha e o link de aprovação (`sensitive`) saem do Redis ao falhar, então
  não estão na lista nem no "Tentar de novo". O alerta `jobs_falhados` conta
  esses e-mails à parte e tem o texto próprio: "{n} e-mail(s) com link não
  saíram", com o que fazer — reenviar o convite em "Convites pendentes"
  (Configurações ou a página do cliente), reemitir o link de aprovação na
  página do post, pedir à pessoa que peça a redefinição de novo em "Esqueci a
  senha" e, se continuar, conferir o envio de e-mail nos logs do worker. Com
  jobs falhos no mesmo intervalo, um alerta só, com as duas contagens e os
  dois "o que fazer". A tela não mostra essa contagem (não há o que listar
  nem reenfileirar).
- **Resultado:** as linhas do comando do Laravel vão no resultado do job (e o
  resumo no log): "Agendador havia parado desde …", "{n} job(s) falharam desde
  o último batimento.", "{n} e-mail(s) com link não saíram desde o último
  batimento.", "{n} token(s) vencem em menos de 3 dias.", "Alerta …
  já enviado nas últimas 12h; não repetido.", "Nenhum owner ativo para receber
  o alerta.". **Decisão (CLIENTES-201):** `last_duration_ms` é a duração real,
  `last_status` vira "erro" e `last_message` diz o que ficou incompleto
  ("Conferência incompleta: jobs falhados: Error.") quando uma conferência
  falha; o batimento continua gravado.
- **Texto do worker parado (decisão):** "Nesse intervalo, publicações,
  renovações de token e e-mails podem ter ficado parados." em vez do "nada
  foi publicado, renovado ou enviado" do Laravel: o batimento atrasado não
  prova que as outras filas pararam.
- **Worker parado (CLIENTES-273):** o alerta só sai quando o worker volta —
  quem o envia é o próprio batimento, e o e-mail sai pela fila `mail` do mesmo
  worker. Enquanto isso, quem denuncia é o `/api/health` (503) e o aviso
  vermelho de Configurações. O monitoramento externo do `/api/health` está no
  DEPLOY.md (9.1).

### Jobs falhados e "Tentar de novo"

- **Lista:** os 10 mais recentes de todas as filas pela hora da falha, com o
  nome do job no BullMQ (não o `displayName` da classe do Laravel), a fila, a
  hora no fuso de quem abriu e o erro. O erro passa por
  `failedJobErrorExcerpt`: primeira linha (com o nome do erro quando o stack o
  traz), controles fora, `sanitizeString` do logger (tokens em URL, JSON,
  `Bearer`, links do sistema), e-mails e sequências opacas longas mascarados
  e corte em 200 caracteres; o erro do banco já sai do worker sem os
  parâmetros (`scrubDatabaseErrors`); mesmo assim, tudo depois de `params:`
  sai, o valor de senha/password/token/chave sai em qualquer forma
  (`chave=valor`, `chave: valor` e "token IGAA123…" com cara de token) e o
  `@` codificado em URL (`%40`) é decodificado antes de mascarar o e-mail.
  O payload **nunca** é lido para a tela (o "Tentar de novo" do PDF lê só o
  id do pedido, no servidor).
- **Retenção dos falhos:** a do `DEFAULT_JOB_OPTIONS` (`removeOnFail` 14 dias,
  até 5.000 por fila) foi mantida: o indicador e a contagem "sem anterior"
  enxergam esses 14 dias, e não há botão de descartar (CLIENTES-275). Os
  e-mails com link secreto (`sensitive`) usam `removeOnFail: true`: nunca
  aparecem na lista, para o token não ficar no Redis, mas cada falha entra
  na contagem própria (seção 8.1), que o batimento põe no alerta com o texto
  próprio (acima). Os de um cliente excluído de vez que guardam dado dele além
  de ids saem antes, na própria exclusão (seção 30; lista por tipo de job em
  "Contratos para a D3b/D4", abaixo); o e-mail ou aviso falho que escapou dela
  (Redis fora, job em andamento) volta pelo "Tentar de novo" só para ser
  descartado, sem envio e reduzido aos ids (revisão E5).
- **"Fila"** = `waiting` + `prioritized` de todas as filas: os atrasados
  (inclusive as próximas execuções dos agendadores) e os ativos ficam de fora
  (no Laravel, toda a tabela `jobs`; CLIENTES-059).
- **"Tentar de novo"** (`retryFailedJob(ctx, {ref})`, referência
  `{fila}:{id}`): autoriza `create` em Setting (owner e admin, como o
  Livewire), valida a referência (inválida → "Job não encontrado. Recarregue a
  página para ver a lista atual."), limita 30 por usuário em 10 min e chama
  `job.retry('failed')` do BullMQ. O script do BullMQ é atômico: clique duplo
  ou duas pessoas reenfileiram uma vez só; a outra recebe a mensagem do
  Laravel ("Este job já saiu da lista de falhados — talvez outra pessoa o
  tenha reenfileirado.", 409) e a lista é relida. Sucesso: "Job {nome} ({id})
  devolvido à fila {fila}. O worker o processa em instantes; se falhar de
  novo, ele volta para esta lista." (sem cron, sem a saída em inglês do
  `queue:retry`).
- **PDF mensal (correção):** o `generate-monthly-report` falho já marcou o
  pedido como falho antes de lançar, e o job só assume pedido pendente.
  O "Tentar de novo" reabre o pedido do job (`reopenFailedReportRequest`, na
  trava do mês: pendente de novo, com o mesmo envio, `created_at` = agora
  para o prazo de "interrompido") e só então reenfileira: o job gera e, se
  era o do dia 1, manda o e-mail. Sem pedido a reabrir (outro "Gerar PDF" já
  o trocou, a retenção o apagou, o cliente saiu, ou já há outro pendente), o
  job volta à fila só para sair da lista e a mensagem diz isso ("… ele só
  sai desta lista. Acompanhe o PDF em Relatórios…"). Job que não está mais
  falho → 409 antes de reabrir.
- **Sem duplicar:** o job reenfileirado é o mesmo (id e payload), e cada
  processador já era idempotente — a publicação pelo estado e pela versão do
  post (post publicado → `stale`, nenhuma chamada à Meta), o PDF pelo pedido
  pendente; o e-mail ganhou a **marca de entregue** (seção 8.1).

### Backups

- **Quem gera:** o serviço `backup` do compose (`docker/backup.sh`):
  `pg_dump --clean --if-exists --compress=9` diário às 02:30 UTC
  (`BACKUP_TIME`), `recjota-AAAAMMDD-HHMMSS.sql.gz` em `/backups`, parcial
  apagado na falha, retenção de 14 dias (`BACKUP_RETENTION_DAYS`) só depois de
  um dump bem-sucedido. O web **não** roda `pg_dump`: não há "Fazer backup
  agora" na tela; o vazio diz o comando ("docker compose exec backup backup.sh
  once"), que está no DEPLOY.md (8.1).
- **Lista** (`listBackups`, `viewAny` em Setting): `BACKUP_PATH` (volume
  `backups` montado só leitura no web), só nomes da allowlist estrita
  (`parseBackupFilename`: o formato acima, com data e hora que existem, até 64
  caracteres) e só arquivos comuns (link simbólico fica de fora), do mais novo
  ao mais velho pela data de modificação (a que o Laravel mostra), no máximo
  14, com o total; tamanho em KB como o `number_format` do Blade. Último com
  mais de **36 h** (o do Laravel) → aviso em vermelho com o que conferir no
  compose. Pasta ausente ou ilegível (com prazo de 1,5 s) → a seção explica o
  que conferir, sem 500.
- **Download** (`GET /painel/configuracoes/backups/<arquivo>`): sem sessão →
  login voltando para cá; usuário do cliente → `/portal` (como o resto do
  painel, seção 15); `viewAny` em Setting **antes** de olhar o nome (gestor e
  criador → 403); nome fora da allowlist, `..`, NUL, link simbólico (para
  fora ou para dentro da pasta, recusado com `O_NOFOLLOW` depois do
  `realpath` da pasta) ou inexistente → 404 com "Este backup não existe mais
  no servidor." e o que fazer; pasta ilegível → 503. Resposta em stream
  (nunca o arquivo na memória), `application/gzip`, `Content-Disposition`
  RFC 6266, `Cache-Control: private, no-store`, `nosniff`, `HEAD` só os
  cabeçalhos; sem corpo (HEAD ou arquivo de 0 byte) o arquivo aberto é
  fechado na hora, sem esperar o coletor de lixo.
- **O backup só copia o banco.** A mídia e os PDFs ficam no volume `storage`;
  o backup desse volume está no DEPLOY.md (8.2).

### `/api/health` e `/api/health/live`

- `/api/health` (`checkSystemHealth`): `database` (`select 1`),
  `storage_writable` (grava `health.txt`, sempre o mesmo arquivo, com a
  gravação atômica do storage, e confere que existe; checagem que devolve
  falso sem lançar sai `{ok: false, detail: "ok"}`, como no Laravel),
  `cron_heartbeat` (`detail` = o batimento em ISO 8601 com `+00:00` ou "nunca
  executado"), `redis` (`PING`, a mais: a fila e o agendador dependem dele) e
  `publishing` (desde o D4b, a mais: "suspensa" enquanto a lista do `posts:before-restore` está
  pendente ou ilegível no volume `storage` — o worker não publica nada —, sem o ponto nem o
  caminho; seção 32). Cada checagem com 1,5 s, em paralelo; `detail` é o código ou o nome do
  erro, nunca a mensagem; nada de dado de cliente. Com o Redis ou o banco
  fora, responde 503 em menos de 3 s com o detalhe curto do que caiu. 200 "ok" ou 503
  "degraded", `checked_at` em ISO 8601. Não abre sessão nem devolve cookie
  (no Laravel, o grupo `web` gravava sessão a cada chamada).
- `/api/health/live`: a verificação de vida do Docker (seção 12): continua
  200 com o worker parado e o disco sem escrita.
- As duas passam pelo proxy sem usuários (AUTH-105, fluxo de instalação).

### Retenção (`limpar-logs`, 02:50 UTC)

Desde o passo D4a a mesma execução apaga também os pedidos de redefinição de
senha vencidos (`password_reset_tokens` com mais de 60 min; seção 31,
pendência 2 da D3b).

- `publish_logs` > 90 dias, `activity_log` > 365 dias e `report_requests`
  falhos > 7 dias (pela `updated_at`; o expurgo opcional da seção 28), com o
  corte `<` do Laravel (a linha do limite exato fica).
- **Decisão:** a auditoria sai no mesmo agendador diário, não num
  `limpar-auditoria` do dia 2 de cada mês: cada execução apaga cerca de um dia
  de linhas e nenhuma passa de 365 dias (no Laravel podia chegar a ~396).
- Em lotes de 1.000 por comando (`DELETE … WHERE id IN (SELECT … ORDER BY id
  LIMIT 1000 FOR UPDATE SKIP LOCKED)`), cada um na própria transação curta: sem
  trava longa nem transação gigante; duas execuções dividem as linhas em vez
  de esperar; até 1.000 lotes por tabela por execução (o resto sai no
  disparo seguinte, com aviso no log). Contagens no log.

### Tela (Configurações → Saúde do sistema)

- Só para quem tem `viewAny` em `SystemHeartbeatPolicy` (agência com
  `settings.manage`); os backups pedem `viewAny` em Setting e o botão "Tentar
  de novo", `create` em Setting (hoje os mesmos owner e admin).
- **Fuso:** datas no fuso de **quem abriu** (`users.timezone`, senão
  `AGENCY_DEFAULT_TIMEZONE`), como o `display_datetime($x, auth()->user())` do
  Blade; formatos `HH:mm` e `dd/MM/yyyy HH:mm`.
- Quatro indicadores (2 colunas no celular, 4 no desktop): "Último batimento
  do worker", "Jobs falhados", "Tokens vencendo" (7 dias, só `connected`) e
  "Fila". Zero de verdade é zero; a fila que não responde mostra
  "indisponível" com o que fazer. Aviso vermelho do worker parado com os
  comandos do compose (sem hPanel nem `cron.sh`); sem batimento nenhum
  (instalação nova, worker subindo), aviso âmbar próprio ("O worker ainda não
  registrou nenhum batimento.", indicador âmbar), sem o "há mais de 20
  minutos" — decisão: nunca ter batido não prova que o worker parou; o
  `/api/health` continua 503 até o primeiro batimento; "Tokens que vencem em 7
  dias" some sem conta vencendo; vazios: "Nenhum job falhado. …" e "Nenhum
  backup ainda: o primeiro sai às 02:30 UTC …".
- Todo texto vindo do usuário, da API ou do disco quebra em qualquer ponto
  (`min-w-0` + `[overflow-wrap:anywhere]`); a tela não se atualiza sozinha
  (CLIENTES-277).

### Segredos

- Nenhum token em log, alerta, resposta, tela ou payload: a lista de falhados
  não lê o payload; o erro é limpo antes da tela; o alerta de tokens leva só o
  @ e o cliente; o `/api/health` só códigos curtos. Os testes conferem o token
  da conta fora do alerta, do e-mail e do log, e o payload fora da tela.

### Decisões registradas

- Batimento a cada 5 min e na subida do worker, na fila própria `system`;
  parado acima de 20 min; nome `scheduler`; nunca regride; "nunca bateu" com
  aviso âmbar próprio; texto do worker parado sem afirmar que nada saiu;
  uma execução por vez (trava de sessão do Postgres; quem espera mais de 45 s
  sai sem gravar nada).
- Trava de 12 h gravada depois de achar owner (APROVACAO-335) e solta
  (compare-and-delete) quando o alerta não comita; aviso de worker parado que
  não saiu fica guardado para o batimento seguinte.
- Contagem de falhados pela janela de hora da falha no BullMQ, com o fim da
  janela guardado à parte e só avançado depois de contar e avisar (a primeira
  janela que falha guarda o começo); e-mails com link secreto contados num
  ZSET próprio, à parte, com o texto próprio no alerta (reenviar pela tela de
  origem); falhos guardados 14 dias; "Fila" sem atrasados e ativos.
- "Tentar de novo" no PDF mensal reabre o pedido falho; envio do dia 1 com
  job que não entrou na fila termina falho com a contagem.
- "Tentar de novo" atômico, com limite e mensagem em pt-BR; marca de entregue
  no e-mail.
- Backup pelo compose, sem botão na tela; aviso com 36 h; data de modificação;
  usuário do cliente no download vai para `/portal`.
- Duas rotas de saúde (completa e vida); o Docker usa a de vida.
- Auditoria podada todo dia no `limpar-logs`; pedidos de PDF falhos com mais de
  7 dias também.
- **Conexão emprestada derrubada pelo Postgres não derruba o processo**
  (revisão E3, INFRA-WORKER-PG-ERRO-SEM-OUVINTE): o `pg-pool` tira o ouvinte de
  erro da conexão enquanto ela está emprestada, e o `'error'` sem ouvinte
  derrubava o web e o worker. Agora `src/server/db/client.ts` põe um ouvinte
  em cada conexão no `pool.on('connect')` (aviso "Conexão do Postgres
  perdida" no log); a consulta seguinte rejeita e a conexão sai do pool.
  Quem pega conexão com `pool.connect()` chama `release(true)` quando ela
  quebrou (o batimento e a trava de passo do motor, seção 25). Testes:
  `tests/integration/db/connection-loss.test.ts` ("a conexão emprestada que o
  Postgres derruba não derruba o processo: o erro vai para o log, a consulta
  seguinte rejeita, a conexão sai do pool e o pool segue atendendo" e
  "batimento esperando a própria trava (pg_advisory_lock) com a sessão
  derrubada: runHeartbeat rejeita com o erro do banco e o processo continua de
  pé").

### Contratos para a D3b/D4

- **D3b (LGPD) — cumprido (seção 30):** a exclusão apaga `reports`/`report_requests`
  pelas FKs e os arquivos por `reportPathsOfClients`. **Jobs de um cliente
  excluído, por tipo (conferido na revisão E4):** os que só levam ids —
  publicação (`postId` e versão), métricas (`socialAccountId` e data, ou
  `postId`), PDF mensal (`clientId`, mês, pedido e quem pediu), miniatura
  (`assetId`), importação da nuvem (ids e o id do arquivo no provedor),
  lembrete de aprovação e rotinas (sem dados), batimento — continuam na lista
  de falhados até sair por idade, e "Tentar de novo" num deles termina limpo: o
  PDF diz que não é mais necessário e só sai da lista; a miniatura (e os outros
  jobs que acham o registro sumido) termina `skipped`, sem recriar arquivo nem
  linha. Os que guardam dado do cliente além de ids no payload saem do Redis na
  própria exclusão, falhos, concluídos (histórico de 24 h, desde o passo E5) ou
  ainda na fila — o em andamento, o worker descarta e reduz aos ids (seção 30,
  "O que sai do Redis…", com o que ainda pode restar): `send-mail` (e-mails, nome do
  cliente, legenda; `purgeClientMailJobs`), `request-password-reset` (o e-mail
  de uma pessoa removida, na mesma limpeza da fila `mail`), `send-push` (título
  com o nome do cliente e começo da legenda; `purgeClientPushJobs`, revisão E4)
  e `process-instagram-webhook` (o evento da Meta das contas do cliente, com
  texto de terceiros; `purgeAccountWebhookJobs`, revisão E4). O resultado
  guardado de quatro rotinas tem nome de cliente, @ de conta ou e-mail da conta
  da nuvem — `refresh-social-tokens`, `refresh-cloud-tokens` e
  `send-monthly-reports`, na fila `default`, e `dispatch-account-metrics`, na
  `metrics` (`ROUTINES_WITH_CLIENT_TEXT`, um mapa fila → rotinas em `erase.ts`):
  os concluídos delas saem também na exclusão, o registro de eventos das filas
  limpas (`mail`, `push`, `default` e `metrics`) é esvaziado, e a rotina que
  rodava quando a exclusão confirmou guarda o resultado sem as linhas
  (`withoutLinesIfClientErased`; revisão E6 e rodada 1 dela; seção 30). **Contrato:**
  toda rotina agendada (a lista `schedulers`) está no mapa — e o processador dela
  passa pelo `withoutLinesIfClientErased` — ou na lista das que só guardam
  contagens, datas e motivos, que fica no teste "toda rotina agendada do worker
  está classificada…" de `erase.test.ts`; o teste roda cada uma destas com um
  cliente que tem conta com o token vencendo e confere que o resultado não leva o
  nome nem o @ (revisão E6, rodada 2, CONTRATO-ROTINAS-HEURISTICA: antes o teste
  procurava a palavra `lines` no texto do processador e deixava o batimento de
  fora). A tela de
  auditoria não existe no Laravel (só a exportação) e não existe aqui (seção
  30, "Auditoria na tela").
- **D4 — importador — cumprido no passo D4a (seção 31):** **não** copie `system_heartbeats` (a primeira execução
  do worker cria a linha `scheduler`; copiar o batimento velho do Laravel
  daria um "worker parado" falso no primeiro batimento), nem `failed_jobs`,
  `jobs` ou `cache` (o BullMQ não tem equivalente), nem os backups
  `banco-*.sql.gz` (o formato da allowlist é outro). `activity_log` vem
  inteira; a poda corta o que já passou de 365 dias.
- **D4 — CLI de manutenção** (o console `/manutencao` do Laravel) — **cumprido
  no passo D4a (seção 31)**, com os nomes do Laravel (`system:healthcheck`,
  `logs:cleanup`, `queue:failed`, `queue:retry`):
  `healthcheck` → enfileirar o job `heartbeat` (fila `system`; ou chamar
  `runHeartbeat({ logger })`); `backup` → `docker compose exec backup
  backup.sh once`; limpar logs → enfileirar `cleanup-logs` ou chamar
  `runLogRetention({ now, logger })`; `queue:retry` → `retryFailedJob` (com
  um contexto de owner) ou o `job.retry('failed')` do BullMQ; `queue-drain`,
  `cache-clear`/`cache-build` e `schedule-run` não têm equivalente (worker
  persistente, sem cache de config).
- **D4b — DEPLOY.md (cumprido, seção 32):** os backups ficam no volume `backups` (`/backups` no
  serviço `backup`, `/data/backups` só leitura no `web`); restaurar com
  `gunzip -c recjota-….sql.gz | docker compose exec -T postgres psql -U … -d …`;
  baixar uma cópia por semana para fora do servidor; backup do volume
  `storage` (mídia e PDFs); monitoramento externo do `/api/health` (503 =
  worker parado, disco ou banco); o healthcheck do Docker é o
  `/api/health/live`.

### Testes

- Unitário: `tests/unit/system/system-health-rules.test.ts` (parado, cortes,
  allowlist e nome do backup, tamanho, aviso de 36 h, referência do job,
  textos sem hPanel, limpeza do erro, montagem dos alertas).
- Integração (Postgres e Redis reais, jobs falhos de verdade no BullMQ com o
  prefixo do processo de teste):
  `tests/integration/system/heartbeat.test.ts` (batimento na subida e na
  fila `system`, primeira execução, parado → alerta uma vez em 12 h,
  execuções simultâneas sem regredir, dois batimentos sobrepostos com o
  alerta do primeiro recusado devagar — o segundo espera e o terceiro manda o
  alerta uma vez — e o que espera além do prazo sai sem gravar, janela dos falhados que só avança
  depois de contar, e-mail com link secreto contado à parte com o texto
  próprio, alerta recusado pelo banco que sai no batimento seguinte — falhados
  com e sem janela guardada e worker parado —, tokens, sem owner, fila
  fora), `failed-jobs.test.ts` (lista limpa e sem payload, tamanho da fila,
  policy, job sumido, clique duplo, limite, publicação e e-mail
  reenfileirados sem duplicar com o worker de verdade, marca de entregue com
  id reaproveitado, PDF mensal reaberto e gerado),
  `backups.test.ts` (lista, allowlist, traversal, link simbólico, 404,
  cabeçalhos, stream, arquivo de 0 byte fechado, policy, 503), `backup-script.test.ts` (o `backup.sh` de
  verdade com `pg_dump`: nome, restauração em banco vazio, retenção, falha sem
  parcial; o compose), `health.test.ts` (ok, batimento velho → 503, disco sem
  escrita, `health.txt` atômico, sem batimento 503, Redis e banco fora
  respondendo em menos de 3 s com o detalhe curto, vida 200 com o worker
  parado),
  `retention.test.ts` (cortes, lotes, teto, corrida com gravações e com outra
  limpeza), `settings-health.test.ts` (a seção, o "nunca bateu" âmbar e a
  Server Action com a seção relida); `tests/integration/reports/monthly-report.test.ts`
  (envio do dia 1 com um cliente de fora, pela transação ou pela fila);
  `tests/integration/infra/queues.test.ts` (agendador que mudou de fila sai
  da antiga);
  `tests/integration/notifications/notify.test.ts` (sem owner não trava; a
  trava só é solta por quem a pegou e só quando o alerta não comita). No
  CI o `pg_dump` 16 é instalado com o ffmpeg.
- E2E (`tests/e2e/saude.spec.ts`, celular e desktop): o batimento do worker do
  e2e (o spec enfileira o `heartbeat` na fila `system`), um job falhado de
  verdade com nome longo e "Tentar de novo" (mensagem no topo, foco fora do
  `<body>`), uma conta com o token vencendo em 2 dias (cliente e @ longos sem
  espaço: "Tokens que vencem em 7 dias" sem rolagem lateral, "vence em" e o
  link com contraste nos dois temas), o backup
  falso na pasta de backups do e2e (`BACKUP_PATH` por porta, como o
  `STORAGE_PATH`) baixado com o nome e o conteúdo, 404 e cabeçalhos, gestor e
  criador com 403 na página e no download, nada alarga a tela a 390 px e o
  contraste do erro do job e do backup velho nos dois temas; num teste só do
  desktop, os avisos do worker que nunca bateu e do worker parado nos dois
  temas. A linha do batimento é única no banco do e2e: quem a apaga ou
  envelhece e quem confere o batimento recente seguram a mesma trava do
  Postgres (`withHeartbeatLock`), e o teste dos avisos devolve um batimento
  novo antes de soltá-la (sem a trava, `--repeat-each=10 --workers=4` dava
  "nunca" na conferência do batimento).
- Dependências: nenhuma nova.

### Fase 2: galerias e espaço em disco

- **Linha "Galerias"** (`src/server/modules/galleries/health.ts`, textos em
  `GALLERY_HEALTH_TEXT` de `src/shared/rules/system-health.ts`): "Prévias
  aguardando há mais de 15 min: N" (amarela acima de 0, com a orientação de
  conferir o worker) e "Arquivos .zip guardados: N (X MB)"; banco que não
  responde a tempo mostra o aviso próprio, não zero.
- **Linha "Espaço em disco"**: usado e total do volume de `STORAGE_PATH` por
  `statfs` (`diskUsageFromStatfs`, como o `df`: usado = blocos − livres, total =
  usado + o que ainda cabe sem a reserva do root), amarela a partir de 80%
  (`DISK_WARN_PERCENT`) e vermelha a partir de 90% (`DISK_ALERT_PERCENT`), com o
  aviso "O disco do servidor está N% cheio." e o que fazer; "indisponível" se o
  `statfs` falhar.
- **Alerta `espaco_em_disco`** (`SYSTEM_ALERT_KINDS`): o `runHeartbeat` manda aos
  owners a partir de 90%, com a mesma trava de 12 h dos outros alertas.
- **Jobs falhados:** as filas `galleries` e `deliveries` aparecem sozinhas (vêm
  de `QUEUE_NAMES`). "Tentar de novo" de um `build-gallery-zip` reabre o pedido
  (`failed → pending`) ou, se a liberação mudou ou já há outro .zip ativo, só
  tira o job da lista com o aviso de `retryZipResolvedMessage`. Uma prova
  (`generate-gallery-proof`) que falhou por erro do servidor também fica ali; a
  rotina horária tira esse job falho antigo e põe a prévia de novo na fila
  (polimento da Fase 2, seção 36), e "Tentar de novo" continua valendo para
  não esperar a hora seguinte.
- **Rotinas novas** `galerias-rotina` e `galerias-limpeza` (seção 6): contagens
  só, em `withoutClientText`, e paradas com a lista da guarda pendente.
- Testes: `tests/integration/galleries/health.test.ts` (as duas linhas e o
  alerta do disco pelo batimento) e `tests/unit/system/system-health-rules.test.ts`
  (limiares e `diskUsageFromStatfs`).

### Fase 3: documentos comerciais

- **Linha "Documentos comerciais"** (`src/server/modules/commercial/health.ts`, textos em
  `COMMERCIAL_HEALTH_TEXT` de `src/shared/rules/commercial/routines.ts`): "PDFs com falha: N" e
  "PDFs esperando há mais de 10 min: N" (versão do orçamento, comprovante do aceite, versão e PDF
  final do contrato), amarela acima de 0, e a última execução de "Vencimento dos orçamentos" e
  "Lembretes do comercial" ("ainda não rodou neste servidor" enquanto não rodou: o teste da Saúde
  com o Instagram desligado proíbe "nunca executado" na página). Banco que não responde a tempo
  mostra o aviso próprio, não zero.
- **"Gerar PDF de novo"** (`retryCommercialPdfs`, só quem tem `settingPolicy.create`): até 50 por
  toque, `failed → pending` e job `render-commercial-pdf` com chave nova; fila fora → aviso próprio.
  Contagens globais (a seção só aparece para owner e admin, que alcançam todos os clientes).
- **Rotinas novas** `expirar-orcamentos` e `lembrar-comercial` (seção 37): contagens só, em
  `withoutClientText`, paradas com a lista da guarda pendente, batimento só quando rodam.
- Testes: `tests/integration/commercial/routines.test.ts` e os da Saúde em
  `tests/integration/system/`.

### Fase 4: financeiro

- **Linha "Rotina do financeiro"** (`src/server/modules/finance/health.ts`, textos em
  `FINANCE_HEALTH_TEXT` de `src/shared/rules/finance-health.ts`), lida do batimento `financeiro`
  de `system_heartbeats` que só a rotina `financeiro-diario` grava: "Última execução: …" com o
  resumo (só contagens) como dica; "ainda não rodou neste servidor" sem alarme antes da primeira
  execução (nunca "nunca executado": o teste do modo organizador proíbe); atenção com mais de
  26 h (`isFinanceRoutineStale`), com o texto que aponta o batimento do worker, os jobs falhados,
  o `docker compose logs worker` e o `finance:daily`. Banco que não responde a tempo mostra o
  aviso próprio, não zero.
- **Linha "Conferência do financeiro"**: só quando a última conferência da rotina achou algo
  (`last_status = 'divergencia'`): "Inconsistência no financeiro: …" com a quantidade lida do
  resumo e o `finance:check` como próximo passo. Nada é corrigido sozinho.
- **Rotinas novas** `financeiro-diario` e `lembrar-cobrancas` (seção 6): contagens só, em
  `withoutClientText`; a primeira sai sem tocar no batimento com a lista da guarda pendente ou
  ilegível (a Saúde passa a dizer "não roda desde …", que é verdade); a régua não tem batimento
  próprio (o job falho aparece em "Jobs falhados").
- Testes: `tests/integration/finance/system.test.ts` e `tests/unit/finance/lgpd-restore-health.test.ts`.

## 30. Fase D — LGPD: exportação e exclusão definitiva, como ficou e decisões

Passo D3b. No Laravel: `ExportClientData` (zip num arquivo temporário, `deleteFileAfterSend`),
`DeleteClientData` (arquivos primeiro, depois uma transação) e `ClientDataController`
(`POST /painel/clientes/{client}/exportar`, `DELETE /painel/clientes/{client}`), com o bloco
"Dados do cliente (LGPD)" no fim da página do cliente. Aqui as mesmas duas ações, com o zip em
stream, a ordem da exclusão invertida (banco primeiro) e os caminhos de mídia fechados para o
cliente arquivado ou excluído.

### Onde fica

- `src/shared/rules/lgpd.ts`: textos do Blade, mensagens novas (o que aconteceu e o que fazer),
  `clientErasedMessage`, `deleteConfirmQuestion`, `CONFIRMATION_MAX` (255, o tamanho do nome) e
  `confirmationMatches` (puro, usado no servidor).
- `src/server/modules/lgpd/export-rows.ts` (puro): colunas que nunca saem
  (`EXPORT_SECRET_COLUMNS`, `EXPORT_OMITTED_BY_TABLE`), `exportRow`, `auditEntry`,
  `exportFilename`, `exportReadme`, nomes das entradas (`thumbnailEntryName`,
  `reportEntryName`), `jsonArrayChunks`.
- `src/server/modules/lgpd/records.ts`: `clientAuditCondition` (a auditoria "do cliente", a
  mesma para exportar e para apagar) e `clientWasErased` (há o `erase` deste ULID?).
- `src/server/modules/lgpd/export.ts`: `startClientExport` (autoriza, limita, audita e devolve o
  stream), `zipResponseStream` (o archiver como Web Stream, por `pull`), `activeExportCount`; `export-request.ts`: `handleClientExport` (mesma origem, sessão,
  cabeçalhos, recusa em JSON ou página); rota `POST /painel/clientes/[ulid]/exportar-dados`.
- `src/server/modules/lgpd/erase.ts`: `eraseClient` (o núcleo, sem autorização),
  `eraseClientFiles`, `sweepOrphanClientFolders`, `ORPHAN_FOLDER_GRACE_MS`;
  `actions/delete-client-data.ts` (`deleteClientData`, o caso de uso); `form-actions.ts`
  (`deleteClientDataAction`); Server Action `excluirCliente` em `src/app/_actions/clients.ts`.
- `src/server/storage`: `openForRead` (pasta real dentro de `STORAGE_PATH`, `O_NOFOLLOW`; link
  simbólico, pasta ou ausente → `null`), `remove` e `removeTree` (idempotentes: ENOENT não é erro;
  link simbólico sai sem seguir; a raiz é recusada).
- Tela: `src/components/clients/client-data-section.tsx` na página do cliente; o aviso da
  exclusão na lista de clientes (`PageFeedbackProvider`).

### Exportação

- **Em stream, na requisição (decisão, CLIENTES-303/CLIENTES-270):** nada é gravado no servidor.
  O route handler devolve o `ZipArchive` do archiver (deflate nível 6) como `ReadableStream`
  montado à mão (`zipResponseStream`): cada parte é pedida pelo `pull` ao iterador do archiver, e o
  `cancel` destrói o archiver. **Não** `Readable.toWeb`: o archiver 8 usa o `readable-stream` da
  comunidade, que ainda emite um `data` agendado depois de destruído, e o `toWeb` do Node chamava
  `controller.enqueue` num controller já fechado — um `uncaughtException` (`ERR_INVALID_STATE`) a
  cada aba fechada no meio do download, no servidor do Next;
  cada entrada só é acrescentada quando a anterior saiu (`appendAndWait`), os JSON são escritos
  em partes (`jsonArrayChunks`) a partir de lotes de 200 linhas por chave (keyset) — os filhos de
  cada lote de posts em 7 consultas, **uma de cada vez** (todas na mesma conexão da transação: o
  `pg` avisa, e no pg@9 recusa, consulta nova com outra em andamento) —, e as
  miniaturas e PDFs são lidos do disco em partes, um por vez. Nada vai inteiro para a memória:
  com a conexão lenta, o servidor para de ler. Tudo numa transação `REPEATABLE READ READ ONLY`
  (uma fotografia consistente do cliente, com `idle_in_transaction_session_timeout` de 10 min);
  quem fecha a aba aborta o zip (`ExportAborted`), a transação é desfeita e a conexão volta ao
  pool. No máximo 3 exportações ao mesmo tempo por processo (`exportBusy`, 429) e 5 por pessoa a
  cada 10 min (`clientExport`, 429 com `Retry-After`); a vaga do processo é conferida e
  reservada **antes** do limite por pessoa (passo D4a): a recusa "Há outras exportações sendo
  geradas agora" não gasta uma das 5. A vaga conta a **montagem** do zip, não o download: ela
  sai quando a montagem termina, e um zip que cabe nos buffers do archiver (1 MB de
  `highWaterMark`) termina sem ninguém ler a resposta. O teste do limite (CLIENTES-303) usa 8 MB
  de miniaturas que não comprimem para que as três exportações abertas e não lidas segurem as
  vagas pela contrapressão; com o zip pequeno a vaga saía uns 60 ms depois, e a recusa por
  ocupação dependia da carga da máquina (falha intermitente "429 virou 200" vista no passo E2).
- **Autorização:** mesma origem (senão 403), sessão (sem ela, 401 em JSON para o `fetch` ou o
  login), usuário do portal 403, cliente pelo ULID sem escopo (inexistente ou **arquivado → 404**,
  decisão: o route binding do Laravel também não acha o arquivado), `update` na ClientPolicy
  (criador e gestor de outro cliente → 403). Recusa em JSON (`{ message }`) para o botão, ou a
  página de erro em pt-BR sem JavaScript.
- **Auditoria `export` antes do primeiro byte (divergência, CLIENTES-289):** com `arquivo` (o
  nome do .zip); por isso ela aparece no próprio `auditoria.json`. No Laravel o registro vinha
  depois de montar o arquivo. Desde o passo D4a ela é gravada numa transação curta que trava o
  cliente com `FOR KEY SHARE` (só o não arquivado e não excluído): a exclusão definitiva
  (`FOR UPDATE`) espera esse commit e leva a linha junto; se a exclusão chegou antes, o cliente
  sumiu e a resposta é 404 — nenhuma auditoria `export` sobra de um cliente apagado.
- **Resposta:** `application/zip`, `Content-Disposition: attachment` (RFC 6266, `filename` e
  `filename*`), `Cache-Control: no-store`, `nosniff`. Nome `dados-{slug}-{AAAAMMDD-HHMMSS}.zip` em
  UTC, com o slug do `Str::slug`.
- **Conteúdo:** os JSON do Laravel (`cliente`, `configuracoes`, `pessoas`, `contas_sociais`,
  `conexoes_nuvem`, `posts` com `versoes`, `midias`, `aprovacoes`, `links_de_aprovacao`,
  `comentarios`, `metricas` e `log_de_publicacao`, `campanhas`, `midias`, `tarefas`,
  `briefings`, `eventos_de_agenda`, `relatorios`, `metricas_da_conta`, `auditoria`) e os que
  faltavam (decisão, CLIENTES-269): `comentarios_de_briefings`, `links_de_aprovacao_em_lote`,
  `pastas_de_midia`, `conjuntos_de_hashtags`, `convites`, `ajustes_do_cliente`. Posts e mídias
  levam também os da lixeira (como o Laravel, `withTrashed`); o resto, só os ativos. O
  `LEIA-ME.txt` é o do Laravel com o nome da agência no fim e a linha da pasta `relatorios/`. As
  miniaturas vão em `miniaturas/{ulid}.webp` (também das mídias na lixeira) e os **PDFs dos
  relatórios** em `relatorios/relatorio-AAAA-MM-{ulid}.pdf` (divergência: o Laravel não os
  levava), citados pelo campo `arquivo` de `relatorios.json`. Nada de outro cliente: toda
  consulta passa por `tenantScope` e pelo id do cliente.
- **Valores (decisão, CLIENTES-287):** colunas em snake_case como o `getAttributes()` do Laravel,
  datas em ISO 8601 UTC (`+00:00`), dias `AAAA-MM-DD`, booleanos e JSON de verdade (no MySQL
  saíam crus). Ordem: os filhos de cada post seguem as relações do `Post` do Laravel —
  `comentarios` pela data, do mais novo (`latest()`), `log_de_publicacao` por id decrescente,
  `versoes` da mais nova, `aprovacoes` pelo pedido mais recente, `midias` pela posição —; o resto,
  pelo id. Os ids continuam (CLIENTES-191): ligam os arquivos entre si.
- **Nunca sai:** as colunas do Laravel (`access_token`, `refresh_token`, `password`,
  `remember_token`, `token_hash`, `raw`) e as do webapp (`two_factor_*`, `endpoint`, `p256dh`,
  `auth`) — a coluna inteira, nem cifrada —, o hash do link mágico e do convite (`token`), os
  caminhos internos do disco (`logo_path`, `local_*_path`, `path`, `cover_path`; decisão,
  CLIENTES-304), e as respostas da API (`publish_logs`, `publish_meta`) passam de novo pela
  máscara de segredos. Um teste unitário percorre todas as tabelas do schema: coluna com cara de
  segredo ou caminho que não esteja fora precisa de motivo na lista de liberadas.
- **Notas internas (decisão, CLIENTES-288):** o zip leva os comentários internos e o registro
  técnico das publicações, como o Laravel; a tela avisa para revisar antes de entregar ao
  cliente.
- **Exportação durante a exclusão (corrida):** a primeira leitura da fotografia
  `REPEATABLE READ` confere de novo que o cliente existe — excluído entre a auditoria e ela, a
  resposta é 404 antes do primeiro byte (passo D4a). Depois disso a exclusão não espera o zip: o
  zip termina sem erro com os JSON da fotografia (de antes da exclusão, mesmo os escritos depois
  dela — o teste encadeia a exclusão logo depois de `posts.json` e falha com `READ COMMITTED`) e
  sem os arquivos que a exclusão já apagou (miniaturas e PDFs lidos depois dela faltam, e o
  `relatorios.json` escrito depois disso não cita o PDF ausente). Nada fica no banco (nem a
  auditoria `export`) nem no disco.
- **Tela — download nativo em stream (decisão, Fase E):** com JavaScript, o botão faz antes uma
  **pré-checagem** (o mesmo `POST` com o cabeçalho `x-recjota-export-check`, `precheckClientExport`):
  ela passa pela mesma autorização, pelo limite e pela vaga, sem consumir nada (nem a vaga, nem o
  limite, nem a auditoria), e responde 204 — ou a recusa em JSON (429 do limite e da ocupação,
  403, 404, 401), que aparece junto do botão com o foco nele. Com o 204, o botão envia o próprio
  formulário (`form.submit()`): o navegador baixa o .zip direto da resposta, em stream, sem a
  página ler o arquivo; a página manda um valor aleatório por envio (`aviso_download`) e a
  resposta grava o cookie curto com esse valor no nome (`rj_export_started_<nonce>=1`,
  `exportStartedCookieName`, `Max-Age` 120, `Path=/`, `SameSite=Lax`): é por ele que a tela sabe
  que o download começou e tira o "Gerando o .zip…" (ocupado e focável durante a espera). A
  página espera o cookie do próprio envio e apaga só o seu — duas abas exportando juntas recebem
  cada uma "O download do .zip começou…" (revisão E3, E1-LGPD-DUAS-ABAS; antes, um cookie só e
  cada clique o apagava; e2e `tests/e2e/lgpd.spec.ts`: "duas abas exportando ao mesmo tempo: cada
  uma recebe o próprio aviso de download, sem uma apagar o da outra (cookie por envio)"). Sem JavaScript, o formulário vai direto à rota e o
  navegador baixa, como antes. Antes, o `fetch` lia a resposta inteira (`response.blob()`) antes
  de entregar o arquivo — o zip passava pela memória do navegador. Descartado: a URL `GET` de uso
  único (pede guardar um token por download e abre o .zip para quem tiver o link no histórico).
  Testes: `tests/integration/lgpd/export.test.ts` ("download nativo (Fase E): a pré-checagem do
  botão responde 204 sem consumir nada…") e e2e `tests/e2e/lgpd.spec.ts` ("exportação por download
  nativo (Fase E, §30): o .zip vem do envio do formulário, em stream (não de um blob lido pela
  página), e a recusa do limite (429) aparece na própria tela…"). O servidor continua em stream
  (188 MB de zip com cerca de 40 MB de pico de memória).
- **O corpo do envio só é lido depois da autorização, com teto (decisão, Fase E):** o envio do
  formulário passa primeiro pela pré-checagem (`precheckClientExport`: sessão, permissão, cliente,
  vaga e limite, sem consumir nada) e só então lê o corpo, com `readBodyWithLimit` e o teto
  `EXPORT_FORM_MAX_BYTES` (1 KB; o formulário só manda o `aviso_download`): `Content-Length` maior,
  ou um envio em partes que passa do teto, recebe 413 ("Pedido de exportação inválido", com o que
  fazer e o link de volta), sem ler o resto. Antes, um criador sem `update` (ou um ULID qualquer)
  mandava até o teto do Caddy (1 GB; o proxy do Next guarda até 3 MB) e o processo o guardava
  antes do 403. A página do 429 (sem JavaScript, ou a corrida em que a pré-checagem passa e o
  envio bate no limite) tem "O que fazer" próprio (`LGPD_MESSAGES.exportWaitTodo`: voltar e
  exportar de novo depois do tempo de espera da mensagem), em vez do "Aguarde um minuto… link de
  aprovação" do 429 genérico, que contradizia os 10 minutos da mensagem. Testes:
  `tests/integration/lgpd/export.test.ts` ("o corpo do envio só é lido depois da autorização e com
  teto (Fase E, §30): …" e "a página do 429 da exportação (sem JavaScript, ou a corrida da
  pré-checagem com o limite) diz o que fazer com o tempo de espera da própria mensagem…").

### Exclusão definitiva

- **Ordem da autorização:** cliente pelo ULID, também o arquivado (inexistente → 404), **depois a
  policy** (`delete`: só o owner; admin e gestor → 403 mesmo com o nome certo, CLIENTES-127),
  **depois a confirmação**: limpa de controles (o NUL não dá 500), aparada, no máximo 255;
  vazia → "Digite o nome do cliente no campo…" (no Laravel, a chave crua `validation.required`,
  CLIENTES-094); diferente do nome exato → a mensagem do Laravel (CLIENTES-093) e nada sai.
- **Banco primeiro, arquivos depois do commit (decisão, divergência de CLIENTES-192):** numa
  transação, `SELECT … FOR UPDATE` nas linhas do cliente nas tabelas filhas e só depois no
  cliente (a ordem dos casos de uso, post antes do cliente: seção 21, decisão final da Fase E;
  duas exclusões ao mesmo tempo viram uma; a outra recebe "não encontrado" e volta à lista com
  "já tinha sido excluído"), as pessoas travadas
  (abaixo), os caminhos dos arquivos
  (originais, miniaturas e previews de todas as mídias, inclusive da lixeira; o download da nuvem
  `tmp/nuvem-<ulid>.bin`; capas; PDFs pelo `reportPathsOfClients`; a logo), as pessoas, as
  notificações, a auditoria, o cliente (as chaves estrangeiras em cascata levam o resto) e o
  registro `erase`. Só depois do commit os arquivos saem (os de fora de `clients/{id}` um a um,
  depois a pasta inteira). Banco que recusa no meio: nada sai, nem arquivo, e tentar de novo
  funciona. Arquivo que não sai depois do commit (disco, permissão, processo morto): fica na
  pasta sem cliente, que a varredura recolhe. O número de arquivos é o dos que existiam e saíram
  (divergência de CLIENTES-035, que contava caminhos tentados).
- **Pessoas (decisão, divergência de CLIENTES-193/AUTH-213/CLIENTES-305):** usuário do portal
  sem vínculo com outro cliente (um cliente arquivado conta como vínculo, CLIENTES-194) é
  **apagado de vez** (no Laravel, soft delete: o e-mail ficava preso); sessões, inscrições de
  push e vínculos saem em cascata, e o e-mail pode ser convidado de novo. Equipe da agência e
  quem tem outro cliente ficam. **Corrida (correção):** os candidatos (usuários do portal deste
  cliente) são travados primeiro (`FOR UPDATE OF users`, na ordem do id) e só depois uma
  instrução nova decide quem é exclusivo. Um vínculo com outro cliente que outra aba gravou e
  ainda não confirmou segura a linha do usuário (a chave estrangeira de `client_user`): a trava
  espera o commit e a contagem já o vê — a pessoa fica. Um vínculo que chega depois da trava
  espera a exclusão e falha pela chave estrangeira. Antes, a leitura sem trava não via o vínculo
  pendente e o `DELETE` esperava por ele e apagava a pessoa assim mesmo, com o vínculo novo. Duas
  exclusões com uma pessoa em comum também ficam em fila: a segunda vê que o vínculo da primeira
  saiu e a apaga (antes, as duas a deixavam, sem cliente nenhum). **Pessoa do portal já
  desativada (decisão do passo D4a, CLIENTES-036/193, AUTH-283):** exclusiva do cliente, ela
  também sai de vez (melhor para a LGPD), mas não conta em `pessoas`/`pessoas_removidas` nem na
  mensagem — no Laravel o `$client->users()` aplicava o SoftDeletes e ela nem aparecia. Os
  pedidos de redefinição de senha (`password_reset_tokens`, por e-mail, sem chave estrangeira)
  das pessoas removidas saem na mesma transação (`lower(email)`); os vencidos de qualquer
  pessoa saem na retenção diária (seção 29). Convites de outro cliente que a pessoa mandou ou
  aceitou ficam, com `invited_by`/`accepted_user_id` nulos (AUTH-212).
- **Notificações (decisão, CLIENTES-271):** saem as dos usuários removidos e as de quem fica que
  apontam para o cliente (`client_ulid`, `post_ulid` de um post dele, `report_ulid` de um PDF
  dele) — o nome e os links não sobrevivem ao cliente.
- **Auditoria (decisão, CLIENTES-038, CLIENTES-301, MIDIA-404):** saem as linhas do cliente, as
  dos registros dele que o webapp audita (`client_setting`, `post`, `social_account`,
  `cloud_connection`, inclusive o consentimento da nuvem), as com `properties.client_id` e as dos
  usuários removidos. Fica **um** registro `erase` (`logName` Client, sem alvo) com
  `{ client_id, client_ulid, nome, pessoas_removidas }` (fixado com `toEqual` no teste) e quem
  excluiu: a prestação de contas de que a
  exclusão aconteceu, podada aos 365 dias como o resto (seção 29), com `client_ulid` para a tela
  saber depois que o cliente daquele endereço foi excluído. Nenhum "deleted" automático por linha
  apagada em cascata.
- **Volta:** para `/painel/clientes` com a mensagem do Laravel ("Cliente "X" excluído
  definitivamente: N arquivo(s) e M usuário(s) do portal removidos. Isto não pode ser
  desfeito.") como aviso de leitura única (`?retorno=`); com o Redis fora, o aviso fixo
  `cliente-excluido`. Cliente que não existe mais: "já tinha sido excluído" **só** se há o
  `erase` dele (`clientWasErased`, pelo `client_ulid`); endereço que nunca existiu (ou
  malformado) volta "não encontrado" no formulário — nunca a garantia de uma exclusão que não
  aconteceu.
- **Cliente arquivado no meio do caminho (decisão, CLIENTES-034/CLIENTES-095):** arquivado depois
  de a página abrir (aba velha, outra pessoa, a CLI), ele é excluído de vez como o ativo — a
  pessoa confirmou o nome, e a tela não chega a um arquivado por outro caminho (a página dele é
  404). No Laravel o route binding dava 404; a versão anterior daqui dizia "já tinha sido
  excluído" sem apagar nada. A policy vale igual (só o owner).
- **Varredura (`sweepOrphanClientFolders`, no `limpar-temporarios`):** apaga a pasta
  `clients/{id}` de um id que **a sequência de `clients` já entregou** (não só até o maior id
  que existe: o cliente mais novo pode ter sido o excluído) e que não existe mais — o arquivado
  fica — e que não muda há 1 h (gravação em andamento). Idempotente.
- **Corridas com os jobs:** miniatura (o `UPDATE` condicional não acha a mídia: apaga os
  derivados que gravou), PDF mensal (o pedido sumiu na cascata: `superseded`, o PDF sai),
  importação da nuvem (`FOR KEY SHARE` no cliente dentro da transação: a exclusão espera o
  commit ou a importação recusa com "O cliente foi arquivado ou excluído enquanto o arquivo era
  importado…" e apaga os derivados), publicação em voo (a exclusão roda enquanto o job fala com a
  Meta: o job termina sem exceção com `failed:container` — a falha não acha o post e não grava
  nada —, sem seguir a cadeia nem recriar post, log ou aviso; cliente arquivado não publica,
  INSTAGRAM-364), coleta de métricas (a conta ou o post sumiu durante a chamada: `gone`, nenhuma
  linha recriada), envio do dia 1 (o cliente é relido com `FOR KEY SHARE` na transação de cada
  pedido: excluído ou arquivado no meio do laço, é pulado com uma linha no resultado e não conta
  como falha — antes, a chave estrangeira derrubava o job do dia 1 e gerava o alerta de jobs
  falhados; se a exclusão chega durante a transação, ela espera o pedido, que sai na cascata, e o
  job dele acha o pedido sumido), exportação (acima). A pasta vazia que um job recriar, a
  varredura leva. "Tentar de novo" num job falho de cliente excluído termina limpo (seção 29).
- **E-mails do cliente na fila (revisão E3, LGPD-EMAIL-FALHO-REENVIADO):** depois de apagar os
  arquivos, a exclusão tira do Redis os jobs `send-mail` do cliente (esperando, atrasados,
  priorizados e falhados) que citam o cliente (`purgeClientMailJobs`, `src/server/mail/purge.ts`);
  "Tentar de novo" num deles diz que o job já saiu da lista. **Marcador do cliente (ajuste do
  E3):** o pedido e o prazo de aprovação e o convite não trazem ULID nenhum nos dados (só o link
  com o token, o nome do cliente e a legenda) e, mandados a quem também aprova outro cliente ou a
  um convidado que ainda não tem conta, ficavam na fila depois da exclusão. Agora todo e-mail que
  fala de um cliente leva no job o ULID dele (`clientUlid`, fora dos dados do template, que o
  ignora): o template declara `aboutClient` e `prepareMail` recusa o envio sem o marcador (erro
  de programação, na requisição; um teste confere que todo template com `clientName` o declara).
  A limpeza acha o job pelo marcador e, nos jobs de antes dele, pelo ULID do cliente, de um post
  ou de um relatório nas URLs, pelo anexo em `clients/{id}/` ou pelo e-mail de uma pessoa
  removida. Com o Redis fora, a exclusão segue e deixa aviso no log. O e-mail enfileirado numa
  corrida estreita depois da limpeza é descartado pelo worker, sem envio (`processSendMail`,
  revisão E5, abaixo); o que fica é o e-mail que já estava sendo entregue no instante da exclusão
  (PENDENCIAS, "Melhorias depois da troca"; abaixo, "O que sai do Redis…")
  (`tests/integration/lgpd/erase.test.ts`: "e-mails do cliente excluído saem do Redis junto
  (falhos e ainda na fila: o que cita o post, o anexo ou a pessoa removida); "Tentar de novo" num
  deles diz que o job já saiu da lista e nada é reenviado; os de outro cliente ficam (revisão E3)"
  e "e-mails do cliente excluído sem ULID nos dados (pedido e prazo de aprovação a quem também
  aprova outro cliente, convite a quem ainda não tem conta) saem da fila pelo marcador do cliente;
  os do outro cliente ficam (revisão E3, LGPD-EMAIL-FALHO-REENVIADO)";
  `tests/unit/mail/client-marker.test.ts`).
- **Avisos no aparelho e os outros jobs com dado do cliente (revisão E4,
  LGPD-PUSH-FALHO-REENVIADO):** o `send-push` guarda o título ("Post não publicado — {cliente}",
  "Aprovação pendente — {cliente}", "{quem} aprovou um post — {cliente}") e o começo da legenda;
  falho, ficava 14 dias no Redis, e o "Tentar de novo" da Saúde do sistema o devolvia à fila
  depois da exclusão — o worker entregava a quem continua inscrito (a equipe da agência, o
  aprovador ligado a outro cliente) o nome e a legenda do cliente apagado; o que ainda esperava
  na fila (worker parado) saía do mesmo jeito. **Regra:** depois do commit, a exclusão tira do
  Redis (esperando, atrasado, priorizado, falho ou — desde o passo E5 — concluído) **os jobs cujo
  payload guarda dado do cliente além de ids**, menos o que está em andamento (abaixo, "O que sai
  do Redis…") (`purgeQueuedClientJobs` em `erase.ts`, sobre o `removeQueuedJobs` de
  `src/server/jobs/purge.ts`): os e-mails (acima) e o pedido de redefinição de senha de uma
  pessoa removida (fila `mail`, pelo e-mail digitado); os avisos no aparelho (fila `push`,
  `purgeClientPushJobs`, `src/server/push/purge.ts`: os três avisos que existem — aprovação
  pendente, decisão e falha de publicação — levam o ULID do post no caminho e na `tag`, e todo
  job leva o marcador `clientUlid`, opcional no schema do job, exigido por `MailOutbox.push` e
  que não vai ao aparelho; o aviso a uma pessoa removida sai também pelo `userId`); e os eventos
  do Instagram das contas do cliente (fila `default`, `purgeAccountWebhookJobs`, pelo
  `entry[].id` = `external_id`, também das contas desconectadas: sem isso, o "Tentar de novo"
  gravava a auditoria do evento, sem conta e com o comentário de terceiro, por 365 dias). Os
  outros tipos de job só levam ids no payload (lista na seção 29, "Contratos para a D3b/D4"); o
  resultado guardado de quatro rotinas (três da fila `default` e a coleta diária de métricas, na
  `metrics`) tem nome de cliente ou @ de conta, e o registro de eventos das filas guarda o motivo
  das falhas — os dois saem também desde a revisão E6 e a rodada 1 dela, como os caches do
  cliente no Redis e o alerta de tokens vencendo que o cita ("O que sai do Redis…", abaixo).
  **Defesa em profundidade:** o `processSendPush` confere o que o aviso cita (o marcador e os
  ULIDs do caminho e da `tag`) e descarta sem erro e sem envio (`skipped: 'gone'`), com uma linha
  de log só com ids ("Push descartado: o post ou o cliente citado não existe mais"), o aviso de
  post ou cliente que não existe mais, de post na lixeira ou de cliente arquivado — o job em
  andamento na hora da limpeza, o enfileirado numa corrida logo depois dela ou o que ficou porque
  o Redis estava fora —, e desde o passo E5 reduz os dados do próprio job aos ids (abaixo); o
  `processSendMail` faz o mesmo com o e-mail de cliente que não existe mais (abaixo). **Redis
  fora:** a exclusão segue e cada passo que não deu para limpar (uma fila ou os caches) fica numa
  linha do log (`ERASE_QUEUE_FAILED_MESSAGES`, desde a revisão E6 no mesmo molde da linha da
  conexão fora: o que ficou naquela fila, inclusive os concluídos e o registro de eventos, o que o
  worker faz com isso e o que fazer — conferir em Configurações → Saúde do sistema se a fila voltou
  a responder; antes mandava "conferir os jobs falhados", sem dizer o resto,
  LOG-REDIS-FORA-POR-FILA), com a contagem nula no resumo; quando os jobs saíram e só o corte do
  registro de eventos falhou, a linha é outra (`eraseQueueEventsFailedMessage`: "os jobs que citam
  o cliente saíram da fila …, mas o registro de eventos dela … não foi apagado", e o resumo conta
  os que saíram; revisão E6, rodada 1 — antes a linha dizia que os e-mails não tinham saído); com
  a conexão fora, uma linha só (`ERASE_QUEUES_UNREACHABLE_MESSAGE`, que desde o passo E5 diz tudo
  o que ficou — os e-mails, os pedidos de nova senha, os avisos no aparelho, os eventos do
  Instagram e, desde a revisão E6 e a rodada 1 dela, o histórico das rotinas e da coleta de
  métricas, os caches e o registro de eventos das filas —, o que acontece com isso e o que fazer),
  sem esperar fila por fila; todas vão só com o `client_id`
  (`tests/integration/lgpd/erase.test.ts`: "avisos no aparelho do cliente excluído saem do Redis
  junto (falho e ainda esperando: pelo post no caminho e na tag, pelo marcador do cliente, pela
  pessoa removida), e também o pedido de senha da pessoa removida e o evento do Instagram da
  conta dele; "Tentar de novo" num deles diz que o job já saiu da lista; os do outro cliente
  ficam (revisão E4, LGPD-PUSH-FALHO-REENVIADO)", "o aviso que o fluxo de aprovação enfileira
  para o cliente excluído (ao aprovador que também aprova outro cliente e continua inscrito) sai
  da fila; os do outro cliente, inclusive ao mesmo aprovador, ficam (revisão E4,
  LGPD-PUSH-FALHO-REENVIADO)" e "Redis fora na limpeza das filas: a exclusão termina (banco e
  arquivos) e deixa no log uma linha por fila que não deu para limpar, sem o nome do cliente; com
  a conexão fora, uma linha só e nenhuma espera por fila (revisão E4)";
  `tests/integration/notifications/push.test.ts`: "post e cliente vivos: entrega; cliente
  arquivado, cliente excluído de vez (com os posts), só o marcador de um cliente que sumiu ou só
  o post sumido (job de antes do marcador): descarta sem erro e sem envio, com um log só com
  ids"; `tests/unit/lgpd/queued-jobs.test.ts`).
- **O que sai do Redis, o que acontece com o job em andamento e o que ainda pode restar (revisão
  E5, LGPD-RESTO-NA-FILA):**
  - **Sai, com o Redis no ar:** nas filas `mail` (`send-mail` e `request-password-reset`), `push`
    (`send-push`) e `default` (`process-instagram-webhook`), todo job que cita o cliente (pelas
    regras acima) nos estados `waiting` (também com a fila pausada), `delayed`, `prioritized`,
    `failed` e `completed` (`PURGEABLE_STATES`, `src/server/jobs/purge.ts`; o `job.remove()` do
    BullMQ 6.7 tira o job de qualquer estado que não esteja travado). Até o passo E4 os concluídos
    ficavam: o `send-push` e o `send-mail` sem link secreto guardam o histórico por 24 h
    (`removeOnComplete` do `DEFAULT_JOB_OPTIONS`), com "Post não publicado — {cliente}" e o começo
    da legenda, e o Redis grava em disco (AOF). O `request-password-reset`, o
    `process-instagram-webhook` e os e-mails com link secreto já saem do Redis ao terminar.
  - **Sai também o histórico das rotinas (revisão E6, LGPD-RESTO-RETURNVALUE; rodada 1,
    LGPD-RESTO-METRICS):** o resultado guardado (o `returnvalue`, 24 h no histórico dos
    concluídos, e o evento "completed" no registro da fila) de quatro rotinas agendadas tem nome
    de cliente, @ de conta ou o e-mail da conta da nuvem — na fila `default`,
    `refresh-social-tokens` ("{@conta} ({cliente}): …"), `refresh-cloud-tokens` ("{e-mail da
    conta} (Google Drive ou OneDrive): …": o `cloudConnectionLabel` devolve o e-mail da conta da
    nuvem e, sem ele, o nome dela) e `send-monthly-reports` ("{cliente}: relatório de …
    enfileirado"); na `metrics`, `dispatch-account-metrics` ("{@conta}: coleta de … enfileirada",
    todo dia às 04:10 UTC, uma linha por conta conectada; vista na verificação do E6 — a rodada
    anterior só olhava a `default`). Nada lê esse resultado (nem a Saúde do sistema, nem o
    batimento, nem a CLI; conferido na revisão E6): a exclusão tira os concluídos dessas quatro
    rotinas, de qualquer cliente (`ROUTINES_WITH_CLIENT_TEXT`, um mapa fila → rotinas em
    `erase.ts`), porque são só histórico; o próximo disparo agendado (atrasado), os falhos (o
    "Tentar de novo") e a coleta de cada conta (`sync-account-metrics`, só ids) ficam. As mesmas
    linhas vão para o log do worker (pino), que gira pela rotação dos logs do Docker (5 arquivos de
    20 MB por serviço, `docker-compose.yml`).
  - **A rotina em andamento na hora da exclusão (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO):** a
    limpeza não alcança o job travado, e a rotina que já rodava gravava, depois da limpeza, o nome
    do cliente excluído no resultado e no registro de eventos da fila (o envio do dia 1, a
    renovação de tokens das 03:00, a coleta das 04:10). Agora o processador de cada rotina do mapa
    guarda o resultado pelo `withoutLinesIfClientErased`: se houve uma exclusão definitiva (a linha
    `erase` da auditoria) desde uma hora antes do início da rotina — a folga cobre a transação da
    exclusão que começou antes e confirmou no meio —, as linhas saem do resultado e fica
    `ROUTINE_LINES_OMITTED` ("Linhas fora do resultado: um cliente foi excluído de vez (LGPD)
    enquanto a rotina rodava; elas estão no log do worker."); as contagens e o resumo ficam. A
    conferência erra só para o lado seguro: a exclusão de outro cliente também tira as linhas. A
    linha do cliente pulado no envio do dia 1 ("excluído ou arquivado durante o envio") também
    não leva mais o nome, só o id ("Cliente de id {id}: …"), porque vai para o log. **Contrato:**
    toda rotina agendada está no mapa (e passa pelo `withoutLinesIfClientErased`, conferido no
    texto de `src/worker/processors.ts`) ou na lista do teste das que só guardam contagens, datas
    e motivos — o despachante de publicações (`dispatch-due-posts`, cujas linhas "#{id} despachado
    ({@conta}, v{n})" vão só para o log; o resultado leva as contagens), a checagem de containers,
    a coleta dos posts, os lembretes de aprovação, as limpezas, a poda das sessões e o batimento,
    cujas linhas só têm contagens e datas —; o teste roda cada uma destas com um cliente que tem
    conta com o token vencendo (o batimento monta o alerta de tokens com ela) e confere que o
    resultado não leva o nome nem o @ (revisão E6, rodada 2, CONTRATO-ROTINAS-HEURISTICA).
  - **Saem também os caches do cliente no Redis (revisão E6, rodada 1, LGPD-RESTO-CACHE):** o
    resumo de métricas guardado por 5 minutos (`{prefixo}:metrics-summary:{client_id}:…`, seção
    27, com a legenda dos melhores posts; `forgetClientMetricsSummaries`) e a situação das
    importações da nuvem, guardada por 1 hora e lida só por quem pediu
    (`{prefixo}:cloud-import:{id}`, seção 26, com o nome do arquivo; o registro passou a levar o
    `clientId`, e `forgetClientCloudImports` apaga os do cliente). As duas saem por `SCAN … MATCH`
    (não `KEYS`) e `DEL` (`deleteRedisKeys`, `src/server/jobs/purge.ts`), depois das filas.
  - **Sai também o alerta de tokens vencendo que cita o cliente (revisão E6, rodada 1,
    LGPD-ALERTA-TOKENS):** o alerta do batimento "{n} conta(s) do Instagram param de publicar em
    breve" lista "{@conta} ({cliente})" (APROVACAO-274) e ficava na notificação dos owners (sem
    tela e sem retenção) e no e-mail da fila, com o nome do cliente excluído. O alerta passou a
    levar os ULIDs dos clientes citados (`client_ulids` na notificação, `clientUlids` nos dados do
    e-mail, fora do texto); a exclusão apaga a notificação que cita o cliente, a limpeza da fila
    `mail` tira o e-mail pelo ULID nos dados, e, quando um alerta citava o cliente, a trava de
    12 h dele sai também (`system-alert:tokens_vencendo`): o batimento seguinte avisa de novo, só
    das contas que ficaram. Os outros alertas (worker parado, jobs falhados) não falam de cliente
    e ficam. **Rodada 2 da revisão E6** fechou o que ainda escapava:
    - *Notificação importada do Laravel (LGPD-ALERTA-TOKENS-IMPORTADO):* o `SystemAlert::toArray`
      do Laravel só guarda o texto (sem ULID), e o importador copia `notifications` como está
      (seção 31). A notificação `SystemAlert` de `tokens_vencendo` **sem** `client_ulids` sai pelo
      texto da mensagem: o "(nome do cliente)" ou o ": @conta (" / ", @conta (" de uma conta dele
      (também as desconectadas), na forma da lista que o `SystemHealthcheck` e o
      `expiringTokensAlert` escrevem (`expiringTokensAlertCitation`, `erase.ts`). Erra só para o
      lado seguro (um alerta antigo de outro cliente com o mesmo nome também sai; é histórico, sem
      tela). O cliente arquivado aparece no texto como "sem cliente", mas com o @: o alerta do
      webapp passou a levar também o ULID dele (`connectedAccountsExpiringWithin` lê o ULID do
      cliente da conta mesmo arquivado).
    - *Batimento em voo (LGPD-ALERTA-TOKENS-EM-VOO):* o batimento lê as contas e depois grava o
      alerta numa transação própria; uma exclusão que confirmasse entre as duas coisas deixava a
      notificação gravada depois do `DELETE` dela, e o e-mail entrava na fila depois da limpeza. A
      transação do alerta agora confere os clientes citados com `FOR KEY SHARE` antes de pegar a
      trava (`notifySystemAlert`): a exclusão em andamento (que trava o cliente `FOR UPDATE` antes
      de apagar as notificações) é esperada, e o cliente que ela apagou não volta — o alerta não
      sai (`stale`: nada gravado, nenhum e-mail, a trava livre, a linha "Alerta "tokens_vencendo"
      não enviado: um cliente citado foi excluído de vez no meio; o próximo batimento avisa." no
      resultado do batimento) e o batimento seguinte (5 minutos) avisa só das contas que ficaram;
      a exclusão que chega depois de o alerta travar os clientes espera ele confirmar e apaga a
      notificação dele.
    - *E-mail que escapou da limpeza (LGPD-ALERTA-EMAIL-NAO-DESCARTADO):* o `processSendMail`
      confere, além do marcador `clientUlid`, os ULIDs dos dados (`data.clientUlids`): o alerta
      que cita um cliente que não existe mais é descartado e reduzido aos ids, como os outros — o
      que ficou na fila com o Redis fora no meio da limpeza e o que entrou na fila depois dela (o
      alerta que confirmou um instante antes da exclusão).
    - *Trava solta só se for a do alerta que citava o cliente (LGPD-ALERTA-TRAVA-DUPLICA):* a
      notificação do alerta guarda em `created_at` o mesmo instante que começa o valor da trava
      (`notifySystemAlert`), e a exclusão só solta a trava se ela for de um dos alertas que citavam
      o cliente (`releaseExpiringTokensCooldown`, compare-and-delete). Antes, qualquer notificação
      antiga que citasse o cliente soltava a trava de um alerta mais novo que não o citava, e os
      owners recebiam de novo, nas 12 h, o mesmo alerta sobre as outras contas.
  - **Sai também o registro de eventos das filas (revisão E6, LGPD-RESTO-STREAM-EVENTOS):** o
    BullMQ grava num stream por fila (`{prefixo}:{fila}:events`) o `failedReason` de todo job
    falho — no `send-mail`, a resposta do SMTP, que costuma trazer o endereço recusado — e o
    `returnvalue` de todo concluído, e só corta o stream pela quantidade (cerca de 10 000 entradas
    por fila): remover o job não tira o evento, e na fila `mail`, de pouco movimento, ele podia
    durar meses. O webapp não lê esse stream (não usa `QueueEvents`). Depois da limpeza dos jobs
    (que também grava eventos "removed"), a exclusão apaga o stream inteiro das quatro filas
    limpas — `mail`, `push`, `default` e, desde a rodada 1 da revisão E6, `metrics` (a coleta
    diária guardava o @ das contas no evento "completed"; a fila roda uma coleta por conta e até
    200 posts por dia, e o corte pela quantidade levava semanas) — (`clearQueueEvents`,
    `src/server/jobs/purge.ts`: `DEL` da
    chave; o `Queue.trimEvents` do BullMQ 6.7 usa `XTRIM MAXLEN ~`, aproximado, que pode deixar
    entradas), e o BullMQ o recria no próximo evento. Vão junto os eventos dos outros clientes
    dessas filas: é só registro. Com o Redis fora, o que não saiu entra na linha do log da
    limpeza (acima).
  - **AOF:** o Redis grava em disco (`--appendonly yes`, `docker-compose.yml`), e o arquivo do AOF
    guarda a escrita do que foi apagado até a próxima reescrita automática (`auto-aof-rewrite`).
  - **Em andamento (`active`, travado pelo worker):** não dá para remover. O processador o
    descarta e limpa: o `processSendPush` (post ou cliente que sumiu, como acima) e o
    `processSendMail` (marcador `clientUlid` ou, no alerta de tokens vencendo, um dos ULIDs dos
    dados, `clientUlids`, de um cliente que não existe mais — só o excluído de vez) terminam sem envio e sem erro (`skipped: 'gone'`), com log só de ids ("E-mail
    descartado: o cliente citado não existe mais"), e trocam os dados do próprio job pelos ids
    (`scrubJobData` → `job.updateData`): `{ discarded: true, userId, url, tag, clientUlid }` no
    aviso, `{ discarded: true, template, clientUlid }` no e-mail (`DiscardedJobData`, aceito pelo
    schema dos dois jobs; rodá-lo de novo só o descarta outra vez). Assim o registro concluído
    (24 h) ou falho (14 dias, se a gravação do resultado falhar depois, ex.: trava perdida) não
    guarda nome, legenda nem destinatário, e o "Tentar de novo" da Saúde do sistema num e-mail ou
    aviso falho de cliente excluído não manda nada. O evento do Instagram em andamento é
    registrado (abaixo, "Evento do Instagram depois da exclusão").
  - **E-mail de cliente arquivado continua saindo** (só o excluído de vez é descartado): o aviso de
    conta do Instagram expirada de um cliente arquivado, por exemplo, é legítimo e leva a
    `/painel`. Levam o marcador o convite com cliente, o pedido, o prazo e a decisão de aprovação,
    o post publicado, falho ou remarcado pela cota, a conta do Instagram e a conexão da nuvem
    expiradas e o relatório mensal; a redefinição de senha e os alertas do sistema não levam o
    marcador (o de tokens vencendo cita vários clientes e leva os ULIDs deles nos dados, acima, e
    o worker o descarta se um deles não existir mais; os outros não falam de cliente), e a própria exclusão não manda e-mail nenhum (nem à agência)
    — nenhum e-mail legítimo é descartado.
  - **O que ainda pode restar e por quanto tempo:** (a) o que já estava em andamento quando a
    exclusão confirmou (as corridas do PENDENCIAS, "Melhorias depois da troca"): o e-mail ou aviso
    que já tinha passado pela conferência do worker sai, e o registro do job fica no Redis com os
    dados até 24 h (concluído) ou 14 dias (falho; o "Tentar de novo" nele só descarta e limpa), e
    o evento dele no registro da fila (o motivo da falha) até o corte pela quantidade ou a próxima
    exclusão; a página que calculava o resumo de métricas do cliente pode gravá-lo no cache depois
    da limpeza (até 5 minutos), e a importação da nuvem em andamento, a situação com o nome do
    arquivo (até 1 hora, lida só por quem pediu); a rotina em andamento não deixa mais as linhas
    (acima), e o alerta de tokens vencendo do batimento em andamento não deixa mais a notificação
    nem manda o e-mail (rodada 2, acima); (b) com o Redis fora na limpeza, os jobs falhos (14 dias; o evento do Instagram, 7) e
    concluídos (24 h) do cliente, o histórico das rotinas e da coleta de métricas (24 h), os
    caches (5 minutos e 1 hora), a trava do alerta de tokens (o próximo sai no prazo normal de
    12 h) e o registro de eventos das filas (até o corte pela quantidade ou a próxima exclusão)
    ficam com os dados — os que esperam o worker descarta e limpa (e-mail, inclusive o alerta de
    tokens vencendo, e aviso), não acha a pessoa removida (pedido de nova senha: nada é enviado)
    ou registra como de conta desconhecida (evento do Instagram); (c) o aviso de leitura única do retorno do OAuth e da própria exclusão
    (`flash:{usuário}:{id}`, com o @ da conta e o nome do cliente; seção 24), que sai na primeira
    leitura ou em até 5 minutos — o da exclusão é a mensagem "{cliente} excluído…" a quem
    excluiu; (d) o AOF, até a próxima reescrita automática (acima); (e) a notificação do alerta de
    tokens vencendo importada do Laravel que cita o cliente por um nome e um @ que ele já não tem
    (renomeado e com a conta trocada depois do alerta), ou cujo nome no Laravel tinha um caractere
    invisível de controle (LRM, RLM, C0/C1) que o importador tirou de `clients.name` mas não do
    texto da notificação, quando o @ também não casa mais: a comparação é pelo texto de hoje (rodada
    2, acima). Os e-mails já entregues ficam na caixa de quem os recebeu, fora do sistema.
  - Testes: `tests/integration/lgpd/erase.test.ts` ("jobs concluídos do cliente excluído (o aviso
    no aparelho e o e-mail, que o histórico guarda até 24 h com o nome e a legenda; o evento do
    Instagram entra por defesa, para um job concluído com outras opções — o do webhook sai do
    Redis ao terminar) saem do Redis junto; os do outro cliente ficam (revisão E5,
    LGPD-RESTO-NA-FILA)", "o registro de eventos das filas limpas (mail, push e default) é
    esvaziado na exclusão: a resposta do SMTP com o endereço recusado e o motivo das outras falhas
    não ficam em chave nenhuma do Redis; o job falho do outro cliente fica (revisão E6,
    LGPD-RESTO-STREAM-EVENTOS)", "depois do corte do registro de eventos na exclusão, o worker
    continua processando e o BullMQ recria o stream: o job seguinte termina e o evento "completed"
    dele está no registro da fila (revisão E6, LGPD-RESTO-STREAM-EVENTOS)" e "o histórico das
    rotinas que guardam no resultado o nome do cliente, o @ da conta ou o e-mail da conta da nuvem
    (refresh-social-tokens, refresh-cloud-tokens e send-monthly-reports, concluídos na fila
    default) sai do Redis na exclusão; os outros concluídos, os falhos e o próximo disparo agendado
    ficam (revisão E6, LGPD-RESTO-RETURNVALUE)", "a coleta diária de métricas
    (dispatch-account-metrics, fila metrics) guarda o @ das contas no resultado: o concluído dela e
    o registro de eventos da fila metrics saem do Redis na exclusão; o próximo disparo agendado e a
    coleta de cada conta (só ids) ficam (revisão E6, rodada 1, LGPD-RESTO-METRICS)", "rotina em
    voo: o envio do dia 1 que rodava quando a exclusão confirmou (o cliente sai logo depois de
    entrar na fila) termina sem as linhas no resultado guardado; nada do cliente excluído fica no
    Redis, e as contagens e o resumo ficam (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO)", "sem
    exclusão durante a rotina, o resultado guardado leva as linhas (adaptação 4); exclusão de mais
    de 1 h antes do início não as tira (revisão E6, rodada 1, LGPD-ROTINA-EM-VOO)", "toda rotina
    agendada do worker está classificada: as que guardam nome de cliente, @ de conta ou e-mail da
    conta da nuvem no resultado estão em ROUTINES_WITH_CLIENT_TEXT e passam pelo
    withoutLinesIfClientErased; as outras, rodadas com um cliente que tem conta com o token
    vencendo, devolvem um resultado sem o nome e sem o @ (o contrato da limpeza; revisão E6,
    rodadas 1 e 2, LGPD-RESTO-METRICS e CONTRATO-ROTINAS-HEURISTICA)",
    "só o corte do registro de eventos falha (o Redis cai depois de os e-mails saírem da fila
    mail): a linha do log diz que os jobs saíram e que o registro de eventos ficou, o resumo conta
    os e-mails que saíram, e as outras filas seguem limpas (revisão E6, rodada 1,
    LOG-REDIS-FORA-POR-FILA)", "o cache do resumo de métricas do cliente (com a legenda dos
    melhores posts, 5 min) e a situação das importações da nuvem dele (com o nome do arquivo, 1 h)
    saem do Redis na exclusão; os do outro cliente ficam (revisão E6, rodada 1, LGPD-RESTO-CACHE)"
    e "o alerta de tokens vencendo que cita o cliente pelo nome sai na exclusão (a notificação dos
    owners e o e-mail na fila), e a trava de 12 h dele também: o batimento seguinte avisa só das
    contas que ficaram; o alerta que não fala de cliente fica (revisão E6, rodada 1,
    LGPD-ALERTA-TOKENS)", "Redis fora no meio da limpeza da fila mail: o e-mail do alerta de
    tokens vencendo que cita o cliente excluído (pelos ULIDs dos dados, sem o marcador clientUlid)
    é descartado pelo worker sem enviar, com o job reduzido aos ids; o e-mail do outro cliente sai
    (revisão E6, rodada 2, LGPD-ALERTA-EMAIL-NAO-DESCARTADO)", "batimento em voo, a exclusão
    chega depois de o alerta travar os clientes citados: ela espera o alerta confirmar e apaga a
    notificação dele (e solta a trava); o e-mail não sai com o nome do excluído (a limpeza o tira
    da fila ou o worker o descarta) (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-EM-VOO)", "batimento
    em voo, a exclusão trava o cliente antes do alerta: o batimento, com as contas lidas antes
    dela, espera, vê o cliente sumido e não manda o alerta (nada gravado, nenhum e-mail, a trava de
    12 h livre, a linha "não enviado" no resultado); o batimento seguinte avisa só da conta que
    ficou (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-EM-VOO)", "notificações do alerta de tokens vencendo sem client_ulids (as
    importadas do Laravel, que só guardam o texto) saem na exclusão pelo "(nome do cliente)" ou
    pelo "@conta (" de uma conta dele; a do webapp que cita uma conta de cliente arquivado ("sem
    cliente") leva o ULID dele e também sai; as que citam só outro cliente e o outro tipo de
    alerta ficam (revisão E6, rodada 2, LGPD-ALERTA-TOKENS-IMPORTADO)" e "a trava de 12 h do
    alerta de tokens vencendo só sai na exclusão se for a do alerta que cita o cliente: com a de
    um alerta mais novo que não o cita, ela fica, e o mesmo alerta não sai de novo nas 12 h; a
    notificação antiga que o citava sai (revisão E6, rodada 2, LGPD-ALERTA-TRAVA-DUPLICA)");
    `tests/integration/notifications/push.test.ts` ("aviso em andamento na hora da exclusão (a
    limpeza não alcança o job travado): o worker o descarta e tira o título e a legenda do
    próprio job; falhando depois (trava perdida), o registro falho só tem ids, e o "Tentar de
    novo" nele só o descarta outra vez, sem envio (revisão E5, LGPD-RESTO-NA-FILA)");
    `tests/integration/mail/mail.test.ts` ("e-mail falho de cliente excluído que escapou da
    limpeza (Redis fora na hora): o "Tentar de novo" não manda nada e reduz o job ao template e
    ao marcador; os e-mails de cliente que existe, inclusive arquivado, continuam saindo" e
    "e-mail em andamento na hora da exclusão (a limpeza não alcança o job travado): descartado
    sem envio e sem erro, com log só de ids, e o job reduzido ao template e ao marcador — também o
    registro falho, se a gravação do resultado falhar depois, e o "Tentar de novo" nele só o
    descarta outra vez, sem envio" — este também prova que o schema do `send-mail` aceita a forma
    reduzida, revisão E6, SEND-MAIL-DISCARDED-SEM-TESTE).
- **Evento do Instagram depois da exclusão (decisão, revisão E5, WEBHOOK-DEPOIS-DA-EXCLUSAO):** um
  evento do webhook de uma conta do cliente excluído — que chega depois da exclusão, que estava
  sendo processado nela ou que ficou na fila porque o Redis estava fora na limpeza — é processado
  como o de conta desconhecida, como no Laravel (`ProcessInstagramWebhookJob`, INSTAGRAM-130): a
  conta não existe mais (saiu na cascata), e o worker grava a linha "Webhook do Instagram recebido"
  no log (com `campo`, `external_id` e o `valor`) e uma linha de auditoria (`webhook`,
  `instagram.{campo}`, alvo nulo, `properties` com o `external_id` e o `valor`, que pode ter o
  texto de um comentário e o @ de quem comentou: INSTAGRAM-394). A auditoria fica pela retenção
  dela, 365 dias (`limpar-logs`, seção 29), e não aparece em tela nenhuma; o log, pela rotação dos
  logs do Docker (5 arquivos de 20 MB por serviço, `docker-compose.yml`). O mesmo vale para a conta
  desconectada. **Para a Meta parar de mandar
  eventos daquela conta:** o sistema não chama a Meta nem para assinar nem para cancelar eventos
  de uma conta (não há `subscribed_apps` aqui nem no Laravel) — "Desconectar" (seção 24) e a
  exclusão só apagam aqui o token e a conta, sem chamada à Meta. Quem pode fazer a Meta parar é
  quem administra a conta do Instagram, retirando a permissão do app da agência nas configurações
  do Instagram (apps e sites conectados), ou a agência, tirando a assinatura do campo no painel do
  app da Meta (Webhooks) — o que para os eventos de todas as contas: o sistema só os registra,
  nenhuma tela os usa. Teste do registro sem conta: `tests/integration/instagram/webhook.test.ts`
  ("conta desconhecida: registra sem alvo; sem changes vira "desconhecido"; sem entry não registra
  nada").
- **Tela:** só quem tem `delete` vê o aviso em vermelho, o campo (sem autocompletar,
  `maxlength` 255, o nome como exemplo) e "Excluir definitivamente". Enviar (botão ou Enter no
  campo) abre um diálogo acessível no lugar do `confirm()` do Blade (CLIENTES-096); o foco volta
  a quem o abriu. A recusa leva o foco ao campo, com o erro ligado a ele; sem conexão, o aviso
  junto do botão (tentar de novo é seguro). Fechar o diálogo (Cancelar, Esc, X) devolve o foco
  **na hora** (`flushSync` e o foco no mesmo instante): o Radix só o devolve num `setTimeout`
  depois de desmontar, e nesse intervalo o foco ficava no `<body>`. Durante o envio, "Excluindo…",
  ocupado e focável. O botão de perigo (`btn-danger`, branco sobre rose-600), o aviso
  (rose-700/rose-300), a pergunta e o botão do diálogo e o erro do campo (rose-600/rose-400) passam
  de 4,5:1 nos dois temas (conferido no e2e).
- **Backups e restauração (decisão, quarta rodada do D4b, seção 32):** a exclusão não alcança um
  backup feito antes dela: o cliente continua no dump diário (14 dias), no semanal (duas semanas) e
  nas cópias de fora (só as últimas 4 semanas, DEPLOY.md 8.3). Restaurado um desses backups (8.4,
  também na volta de versão) ou recomeçada a importação do Laravel (6.9), o cliente volta inteiro —
  posts agendados, conta conectada, pessoas —, e o `cli posts:after-restore` refaz a exclusão a
  partir da lista que o `posts:before-restore` guardou com o banco antigo (o registro `erase`, com o
  `client_ulid`). Sem essa lista (servidor perdido), o guia manda excluir de novo com `cli
  clients:erase` antes de ligar o worker. No plano de volta ao Laravel, o `posts:laravel-rollback`
  cancela lá os posts do cliente e o guia manda refazer a exclusão pela tela do Laravel.

### Caminhos fechados para cliente arquivado ou excluído

| Caminho | Arquivado | Excluído de vez |
| --- | --- | --- |
| `/api/midia/<ulid>/<variante>` | 404 antes da policy (novo; owner e admin alcançavam) | 404 (a mídia saiu) |
| `/m/<token>` | 404 (novo; arquivado não publica) | 404 e o arquivo não existe |
| `/api/clientes/<ulid>/logo` | 404 (`findClientByUlid`) | 404 |
| `/relatorios/<ulid>/baixar` | 404 (seção 28) | 404 |
| seletores de mídia e da nuvem | recusam (`findClientByUlid`, seção 26) | idem |
| link mágico | recusa (seção 21) | o link saiu na cascata |
| portal | sem o cliente (seção 22) | o usuário exclusivo saiu |

### Auditoria na tela

As listas de paridade não pedem tela de auditoria: o Laravel só a exporta (`auditoria.json`).
**Decisão final (passo E2 da revisão): sem tela de auditoria, como no Laravel** (CLIENTES-072).
Quem precisa da trilha de um cliente a tem no `auditoria.json` da exportação (seção acima), que é
o que a LGPD pede; uma tela de consulta seria funcionalidade nova, com filtro, paginação e
permissão próprias, sem pedido de ninguém. As colunas auditadas (CLIENTES-069) e a forma das
propriedades por evento, inclusive o `restored` (CLIENTES-068, §5.2), são as do Laravel e têm
teste (`tests/unit/audit/audit.test.ts`).

### Segredos

Nada de token no zip (nem a coluna cifrada), no log da exportação ou da exclusão (só ids,
contagens e nome do arquivo), na auditoria `export`/`erase` (nome do arquivo, nome do cliente,
contagem) ou na resposta de erro. Erro do banco passa pelo `db-errors.ts` antes do log.

### Decisões registradas

- Exportação síncrona em stream, numa fotografia `REPEATABLE READ`, com limite por pessoa e por
  processo; cliente arquivado → 404; auditoria `export` antes do primeiro byte; valores
  normalizados; PDFs e os JSON que faltavam no zip; caminhos internos e hashes de link fora.
- Exclusão com o banco primeiro e os arquivos depois do commit, varredura de hora em hora pela
  sequência; usuário exclusivo do portal apagado de vez, decidido depois de travar os candidatos;
  notificações e auditoria do cliente fora, com um único `erase` (com `client_ulid`); contagem de
  arquivos de verdade; cliente arquivado no meio do caminho excluído de vez; "já tinha sido
  excluído" só com o `erase` do endereço.
- Exportação: Web Stream por `pull` (sem `Readable.toWeb`), filhos dos posts em sequência e na
  ordem do Laravel; exportação e exclusão não se esperam (o zip sai com a fotografia, sem os
  arquivos já apagados); o .zip já não passa pela memória do navegador (download nativo, Fase E).
- Envio do dia 1 pula (sem falhar) o cliente excluído ou arquivado no meio do laço, com uma linha
  só com o id dele (revisão E6, rodada 1).
- A exclusão tira do Redis os jobs cujo payload guarda dado do cliente além de ids (e-mail, pedido
  de senha da pessoa removida, aviso no aparelho, evento do Instagram das contas dele), esperando,
  falhos ou concluídos (revisão E5), o histórico concluído das quatro rotinas que guardam nome de
  cliente ou @ de conta no resultado (três na `default`, a coleta diária na `metrics`), o registro
  de eventos inteiro das filas `mail`, `push`, `default` e `metrics` (revisão E6 e rodada 1) e,
  por fim, os caches do cliente (resumo de métricas, situação das importações da nuvem) e o
  alerta de tokens vencendo que o cita, com a trava de 12 h dele (rodada 1; desde a rodada 2,
  também a notificação importada do Laravel, pelo texto, e só a trava do alerta que o citava; o
  alerta do batimento em andamento confere os clientes citados com `FOR KEY SHARE` e não sai se
  um deles foi excluído); a rotina em andamento guarda o resultado sem as linhas (rodada 1); o worker descarta o aviso no aparelho de
  post ou cliente que sumiu ou foi arquivado (revisão E4) e o e-mail de cliente que não existe
  mais — pelo marcador ou, no alerta de tokens vencendo, pelos ULIDs dos dados (rodada 2) —, e
  reduz os dados do próprio job aos ids (revisão E5); o que ainda pode restar está em "O que sai
  do Redis…".
- Evento do Instagram de conta de cliente excluído: registrado como o de conta desconhecida, como
  no Laravel (INSTAGRAM-130); a Meta só para de mandar quando a permissão do app é retirada na
  conta do Instagram ou a assinatura do campo sai no painel do app (revisão E5).
- Mídia, `/m/` e logo de cliente arquivado → 404; importação da nuvem recusa cliente que sumiu.
- Tela de auditoria: não existe, como no Laravel (decisão final em "Auditoria na tela").

### Contratos para o D4 (cumpridos nos passos D4a, seção 31, e D4b, seção 32)

- **Importador — cumprido:** traz `activity_log` inteira, inclusive os registros das exclusões feitas no
  Laravel — a poda corta o que passou de 365 dias. Cliente excluído no Laravel simplesmente não vem; cliente arquivado vem com
  `deleted_at`. Usuário do portal que o Laravel deixou em soft delete por uma exclusão LGPD
  (`deleted_at` preenchido e sem vínculo) **não** deve ser importado (aqui ele teria saído de
  vez, e o e-mail fica livre). Importe as linhas e acerte as sequências (`setval`) **antes** de
  copiar `clients/{id}` ou de ligar o worker: a varredura só toca ids que a sequência já
  entregou e sem linha; pastas de clientes que o Laravel apagou e deixou no disco (ele apagava os
  arquivos antes do banco, e não apagava os PDFs) saem sozinhas uma hora depois.
- **CLI de exclusão — cumprido (`clients:erase`, pelo `deleteClientData` com o
  `systemContext()`, pedindo o nome):** `eraseClient(id, { causerId: null, logger })` funciona também para um
  cliente arquivado (a tela só o alcança numa aba aberta antes do arquivamento); devolve
  `{ name, files, people }`.
- **CLI de exportação:** não há (a tela cobre o cliente ativo). Para um arquivado, o caminho é
  desarquivar e exportar pela tela.
- **DEPLOY.md (passo D4b, cumprido):** a exportação de um cliente grande leva minutos numa resposta só: o proxy
  (Caddy) não pode cortar por tempo de leitura/escrita nem guardar a resposta em buffer — o
  Caddyfile conferido para o Caddy 2.11.9, mínimo 2.11.5 (seções 12 e 32).

### Testes

- Unitário: `tests/unit/lgpd/rules.test.ts` (todas as tabelas do schema sem coluna de segredo
  exportada, linha normalizada e mascarada, alvo da auditoria, nome do .zip com o `Str::slug`,
  LEIA-ME, entradas só com ULID, JSON em partes igual ao inteiro, confirmação exata, textos).
- Integração (Postgres e Redis reais, arquivos num `STORAGE_PATH` temporário, zip lido por
  `tests/helpers/zip.ts`, cliente com um pouco de tudo em `tests/helpers/lgpd.ts`):
  `tests/integration/lgpd/export.test.ts` (conteúdo dos JSON contra o Laravel, com os excluídos
  de fora e a ordem dos filhos do Laravel, nenhum segredo procurado no zip, nada de outro cliente,
  autorização, limite, stream com contrapressão e cancelamento, aba fechada num servidor HTTP com o
  `pipeToNodeResponse` do Next sem exceção solta, exportação durante a exclusão, zip grande
  completo, link simbólico de fora) e `tests/integration/lgpd/erase.test.ts` (arquivos e pasta,
  cascatas, pessoas, vínculo novo gravado durante a exclusão, duas exclusões com uma pessoa em
  comum, notificações, auditoria com um `erase`, confirmação, policy, Server Action com o aviso,
  cliente arquivado no meio do caminho, duas exclusões juntas, banco que recusa, varredura,
  corridas com miniatura, PDF e envio do dia 1, "Tentar de novo" de job falho de cliente
  excluído, jobs do cliente na fila, falhos e concluídos, revisão E5; histórico das rotinas e
  registro de eventos das filas, revisão E6; coleta de métricas, rotina em voo, caches, alerta de
  tokens vencendo e a linha do log quando só o registro de eventos falha, rodada 1 do E6; o
  alerta importado do Laravel, o batimento em voo, o e-mail do alerta que escapou da limpeza, a
  trava do alerta e o contrato das rotinas agendadas, rodada 2 do E6); o
  descarte do job em
  andamento está em `tests/integration/notifications/push.test.ts` e
  `tests/integration/mail/mail.test.ts`; `tests/integration/publishing/races.test.ts` e
  `tests/integration/metrics/collection.test.ts` (exclusão durante a publicação e a coleta);
  `tests/integration/media/delivery.test.ts` (mídia e `/m/` de cliente arquivado e excluído →
  404); `tests/integration/cloud/import.test.ts` (cliente excluído no meio da importação);
  `tests/integration/clients/pages.test.ts` (seção por papel, aviso na lista, aviso alheio, Redis
  fora); `tests/integration/system/heartbeat.test.ts` (batimentos sobrepostos, unlock que falha).
- E2E (`tests/e2e/lgpd.spec.ts`, celular e desktop, com um owner próprio por teste e uma
  exportação por vez entre os workers): owner baixa o .zip com o nome e os JSON ("Gerando o .zip…"
  focável com a resposta segurada), contraste nos dois temas (botão, aviso, diálogo, erro do
  campo), cancela o diálogo por clique e por Esc (a trilha do foco nunca passa pelo `<body>`), erra
  o nome (erro uma vez, no campo, com o foco), confirma pelo Enter ("Excluindo…" com a resposta
  segurada) e volta à lista com a mensagem e sem o cliente (404 na página dele), nada alarga a tela
  a 390 px com um nome comprido; gestor vê só "Exportar" (e a rota aberta por GET volta à página),
  criador não vê a seção.
- Dependências: nenhuma nova (o archiver já estava, seção 14).

### Fase 2: galerias na exportação e na exclusão

- **Exportação:** nove arquivos novos, um por tabela das galerias
  (`galerias.json`, `galerias_itens.json`, `galerias_pessoas.json`,
  `galerias_escolhas.json`, `galerias_sugestoes.json`,
  `galerias_comentarios.json`, `galerias_envios.json` com IP e navegador do
  envio, `galerias_eventos.json`, `galerias_downloads.json`), lidos na mesma
  transação de leitura do resto. `EXPORT_OMITTED_BY_TABLE` tira o que é segredo
  ou interno: `pin_encrypted`, `watermark_hash` e os contadores de versão
  (`galleries`), `proof_path`, `grid_path` e `proof_watermark_hash`
  (`gallery_items`), `token_encrypted` (`gallery_reviewers`; o `token_hash` já
  sai por `EXPORT_SECRET_COLUMNS`) e `path` (`gallery_downloads`). As prévias e
  os .zip não entram (refazem-se); as fotos originais e as editadas são mídias
  da biblioteca e já saem por `midias.json` e pela pasta de arquivos. O
  `LEIA-ME.txt` diz isso.
- **Exclusão:** tudo em cascata pelo `client_id`; `CLIENT_ROWS_LOCK_ORDER` trava
  `galleries → gallery_items → gallery_reviewers → gallery_downloads` entre as
  conexões de nuvem e as pastas de mídia, a mesma ordem dos casos de uso das
  galerias (sem `40P01` na corrida exclusão × coração, envio ou liberação:
  `tests/integration/lgpd/erase-lock-order.test.ts`). As pastas
  `clients/<id>/galerias/…` saem com a pasta do cliente depois do commit. A
  limpeza da fila de e-mail acha os das galerias pelo `clientUlid` e pelos ULIDs
  das galerias do cliente (as URLs dos convites, lembretes e avisos levam o ULID
  da galeria). As rotinas das galerias estão em `withoutClientText`.
- Testes: `tests/integration/galleries/lgpd.test.ts` e os de `tests/integration/lgpd/`.

### Fase 3: comercial na exportação e na exclusão

- **Exportação:** 11 arquivos JSON do comercial e a pasta de documentos (HTML congelado, PDF da
  versão do orçamento, comprovante, anexo do aceite, HTML do contrato e PDF assinado), pela
  `export-commercial.ts`; os links saem sem o hash do token e a tabela de desafios do código não
  sai. Lista e decisões na seção 37.
- **Exclusão:** `quotes` e `contracts` entram em `CLIENT_ROWS_LOCK_ORDER` depois de
  `reportRequests`; os arquivos do comercial e a pasta `agencia/contatos/<ulid>` do contato
  convertido saem depois do commit; as notificações saem por `quote_ulid`, `contract_ulid` e
  `lead_ulid`, e a auditoria por `Quote`, `Contract` e `CommercialLead`. Com contrato assinado, a
  tela pede a caixa "Já baixei os PDFs assinados…", conferida também no servidor (`ValidationError`
  no campo). O contato em negociação que não virou cliente sai por "Excluir contato"
  (`eraseLead`).
- Testes: `tests/integration/lgpd/commercial.test.ts`, `export.test.ts` (contagem de JSON),
  `erase-lock-order.test.ts` (aceite × exclusão) e `tests/integration/commercial/leads.test.ts`.

### Fase 4: financeiro na exportação e na exclusão

- **Exportação:** oito arquivos (`financeiro_perfil_de_cobranca.json`, `financeiro_fees.json`,
  `financeiro_links_de_cobranca.json` sem o hash do token, `financeiro_historico_de_cobranca.json`
  com IP e navegador do "Já paguei", que são dados do titular, `financeiro_lancamentos.json`,
  `financeiro_pagamentos.json`, `financeiro_notas.json` e `financeiro_arquivos.json`, as linhas de
  `finance_files` sem o caminho do disco, com `arquivo` = a entrada `financeiro/<ulid>.<ext>` no
  .zip ou nulo se o arquivo sumiu) e a pasta `financeiro/` com comprovantes, boletos e notas. O
  gestor (sem `finance.view`) não recebe as notas; o `LEIA-ME.txt` diz quem as exporta. O a pagar
  da agência não entra.
- **Exclusão (retenção fiscal):** o financeiro entra em `CLIENT_ROWS_LOCK_ORDER` depois de
  `client_settings` (fee → título → nota → link → histórico de cobrança → perfil → arquivo) e
  `detachClientFinance` roda logo antes do `DELETE` do cliente. Fica, **sem o nome**, todo a
  receber com recebimento (mesmo estornado: o recebimento é imutável) ou com nota — anonimizado
  pelo banco no próprio `DELETE` do cliente (migration 0015, achado V11-02) —; o resto do a
  receber sai com links, histórico de cobrança e arquivos. As cópias dos arquivos de nota vão,
  dentro da transação, para `agencia/financeiro/<ano>/notas/<ulid>.<ext>`. Evento `client_erased`
  só com contagens. A tela mostra o aviso da retenção (`client-delete-retained-finance`) só quando
  algo fica guardado. Detalhes e decisões na seção 38 ("LGPD, guarda de restauração e Saúde").
- Testes: `tests/integration/finance/lgpd.test.ts`, `tests/integration/lgpd/erase-lock-order.test.ts`
  (exclusão × recebimento e × materialização) e as contagens de JSON em `export.test.ts` e
  `export-races.test.ts`.

## 31. Fase D — importador do Laravel e CLI de manutenção: como ficou e decisões

Passo D4a. O passo D4 foi dividido: aqui o importador dos dados do Laravel, a CLI de manutenção
no container e as pendências que a D3b deixou; o guia de implantação (`docs/DEPLOY.md`), o
manual (`docs/MANUAL.md`) e o roteiro de conferência com as APIs reais no dia da troca são do
passo D4b (seção 32), que cumpriu os contratos do fim desta seção.

### Onde fica

- `src/server/modules/import/` (testável sem processo filho): `laravel-crypto.ts` (o
  `Encrypter` do Laravel: `parseLaravelKey(s)`, `decryptLaravelString`), `convert.ts` (tipos do
  MySQL → Postgres), `rules.ts` (migrations esperadas, papel principal, pedido pendente que
  fica, marca `publish_unconfirmed`, caminho de arquivo, polimórficas, auditoria),
  `mysql-source.ts` (mysql2: `openLaravelSource`, `keysetBatches`), `tables.ts` (o mapeamento
  tabela a tabela, `TABLE_SPECS`, e as tabelas que não entram, `NOT_IMPORTED_TABLES`),
  `files.ts` (cópia dos arquivos), `report.ts` (relatório em pt-BR), `importer.ts`
  (`runImport`, a orquestração) e `command.ts` (`parseImportArgs`, `importCommand`,
  `IMPORT_HELP`, `IMPORT_ENV_VARIABLES`).
- `scripts/import-laravel.ts` → `dist/import-laravel.js` no bundle do worker
  (`node /app/worker/dist/import-laravel.js` no container); fora do Docker,
  `npm run import:laravel -- …`.
- `src/server/modules/cli/commands.ts` (`COMMANDS`, `runCli`, `CLI_HELP`, `EXIT`) e
  `scripts/cli.ts` → `dist/cli.js` (`node /app/worker/dist/cli.js <comando>`; fora do Docker,
  `npm run cli -- <comando>`). `scripts/build-worker.mjs` empacota os dois (e aceita
  `WORKER_OUT_DIR`, que o teste de fumaça usa para não sobrescrever o `dist/`).
- `src/server/auth/password.ts`: `verifyPassword` também verifica o hash bcrypt do Laravel
  (seção 4.1).
- Fixtures do Laravel em `tests/fixtures/laravel/` (`schema.sql` = o DDL depois do
  `php artisan migrate` contra o MariaDB; `data.sql` = linhas de um pouco de tudo gravadas pelos
  models do Laravel; `crypto.json` = payloads do cast `encrypted` com uma APP_KEY de teste fixa
  e um hash do `Hash::make`; `manifest.json` = ids e textos em claro de teste). Regerar:
  `composer install` na raiz, `npm run services:up` e `bash scripts/parity/laravel-fixtures.sh`
  (usa `scripts/parity/laravel-fixtures.php`). O CI não roda PHP: os testes só leem os arquivos.
- `scripts/services.sh` sobe um MariaDB local opcional (porta 33069, só 127.0.0.1, dados em
  `.tmp/mysql`); `tests/helpers/laravel-mysql.ts` cria um banco por teste com o DDL do Laravel
  (`LARAVEL_TEST_MYSQL_URL`, padrão `mysql://root@127.0.0.1:33069`).

### Importador: ordem e garantias

1. **Pré-checagem**, nesta ordem e antes de ler qualquer linha: conexão com o Postgres (erro
   limpo pelo `db-errors.ts`); trava de sessão `pg_try_advisory_lock(7401010)` (`IMPORT_LOCK`:
   uma importação de cada vez; a segunda recusa na hora); Postgres migrado (a última migration
   do `drizzle/meta/_journal.json` aplicada); para importar ou simular, **worker parado**
   (batimento `scheduler` com menos de 20 min recusa: o worker publicaria e coletaria com os
   dados pela metade) e **Postgres vazio** (nenhuma linha em nenhuma tabela que o importador
   grava, inclusive `users`: um proprietário criado pela tela de primeiro acesso também recusa,
   com o que fazer); conexão com o MySQL (sessão `READ ONLY`, `time_zone` =
   `LARAVEL_DB_TIME_ZONE`, datas como texto, JSON como texto; URL com `%` mal codificado e
   conexão que cai no meio da leitura respondem com o que fazer); tabela `migrations` do Laravel
   igual à lista esperada (`EXPECTED_LARAVEL_MIGRATIONS`, as 25 de `../database/migrations`:
   faltando ou sobrando, diz quais); e a chave decifra um valor cifrado de verdade (senão recusa
   com a mensagem do MAC, sem gravar nada).
2. **`--simular`:** lê e converte tudo como na importação (tipos, enums, chaves estrangeiras,
   decifragem, arquivos presentes na pasta do `--arquivos`), imprime o relatório e não grava
   nada. Erro na simulação sai com código 1 e "a importação de verdade recusaria".
3. **Gravação numa transação só** no Postgres, com os ids e ULIDs do Laravel
   (`OVERRIDING SYSTEM VALUE`): os caminhos `clients/{id}` continuam valendo e as chaves batem.
   O MySQL é lido por chave (`id > último`, lotes de 500), tabela a tabela na ordem das chaves
   estrangeiras (`TABLE_SPECS`), nunca uma tabela inteira na memória; a autorreferência que
   aponta para frente (ex.: post derivado de outro ainda não lido) espera e entra no fim da
   tabela, inteira, sem UPDATE (um UPDATE em `posts` somaria `lock_version`). Dentro da
   transação: `lock_timeout` de 30 s, a trava `FIRST_OWNER_LOCK` (a tela de primeiro acesso e o
   `create-owner` esperam o commit e depois recusam, porque `users` tem gente) e uma segunda
   conferência de banco vazio. Qualquer erro no relatório (enum desconhecido, MAC errado,
   referência obrigatória quebrada) ou queda no meio desfaz tudo: nada fica no Postgres.
4. **`setval`** de todas as sequências para o maior entre `max(id)` e o `AUTO_INCREMENT − 1`
   do MySQL, **dentro da transação**, antes de qualquer arquivo e antes de o worker subir: a
   varredura de pastas órfãs (seção 30) só toca ids que a sequência já entregou, e um id
   apagado no Laravel não volta a ser usado.
5. **Arquivos, depois do commit:** a raiz do disco do Laravel é `<pasta>/private` quando existe
   (o disco `local` do Laravel 11+), senão a própria `<pasta>`. Cada caminho do banco (logo,
   original, miniatura e preview da mídia, capa do post, PDF do relatório) passa por
   `checkLaravelPath` (relativo, dentro de `clients/{id do dono}/`, sem `..`, `.`, barra
   invertida, NUL ou controle) e é aberto sem seguir link simbólico em nenhum ponto
   (`O_NOFOLLOW` e `realpath` da pasta igual à esperada; link para fora → recusado). A gravação
   em `STORAGE_PATH` é atômica (`<destino>.<ulid>.importacao.part` + `fsync` + `link`, que não
   sobrescreve); arquivo igual já presente (tamanho e SHA-256) é pulado; diferente no destino é
   mantido e avisado (conflito); faltando no Laravel vira aviso (a tela já mostra
   "indisponível" ou o 404 que manda gerar de novo). Falha de disco ou leitura deixa os dados
   gravados e sai com código 1, dizendo para rodar `--so-arquivos`, que retoma sem precisar do
   MySQL nem da chave. Um processo morto no meio da cópia deixa só o `.importacao.part` (nunca o
   nome final pela metade); a próxima cópia daquele destino apaga esses temporários antes de
   copiar (só o importador usa esse sufixo — o armazenamento do webapp grava `.<ulid>.part` — e
   a trava `IMPORT_LOCK` garante um importador por vez) e o relatório os conta. **Mídia excluída
   no Laravel** (`deleted_at`) não é procurada nem copiada: o `DeleteMediaAsset` apaga os
   arquivos antes do soft delete, e contá-la como "faltando" esconderia o que falta de verdade
   (o relatório diz quantas são; a linha entra com os caminhos como estão).
6. **Derivados (decisão):** o Laravel grava as mesmas miniaturas e previews WebP (320 e 1080
   px) no mesmo layout da seção 7, então eles são copiados como estão. Mídia sem derivado no
   Laravel (vídeo sem ffmpeg na hospedagem, imagem que falhou) entra com
   `processing_status = pending` e os caminhos de derivado nulos; o worker os gera — a limpeza
   de hora em hora reenfileira até 200 pendentes por vez, e `cli media:derivatives` enfileira
   todos de uma vez. Original que chegou mas cujo derivado sumiu no disco também volta a
   `pending` (`requeueMissingDerivatives`).
7. **Relatório em pt-BR:** por tabela, lidas, importadas (ou "válidas" na simulação) e puladas
   com o motivo; avisos agrupados (datas corrigidas, NUL removido, 2FA descartado, arquivos que
   faltam, controles removidos) com até alguns ids; erros que recusam; as tabelas do framework
   que não entram, com a contagem; o fuso da sessão do MySQL usado na leitura (para o operador
   conferir com o de produção); os arquivos (copiados, já presentes, faltando, recusados, em
   conflito, mídias excluídas, temporários apagados); e o próximo passo. **Revisão E3:** a
   seção "Fila do Laravel não processada: N job(s)…" lê a tabela `jobs` só pelo nome curto da
   classe (`displayName` do payload; nome fora de `[A-Za-z_][A-Za-z0-9_]*` vira "desconhecido"),
   sem nada mais do payload, agrupa por tipo e diz o que refazer depois da troca
   (`LARAVEL_QUEUED_JOBS`); com a fila vazia, só a linha neutra (TROCA-FILA-LARAVEL-PERDIDA; o
   DEPLOY 6.3 esvazia a fila antes de parar). E avisa, por ULID, cada post `approved`/`scheduled`
   com a aprovação de outra versão (`APPROVAL_OTHER_VERSION_WARNING`, INSTAGRAM-228): o post
   entra como está e o despachante não o deixa ocupar vaga (seção 25). Testes:
   `tests/integration/import/importer.test.ts` ("fila do Laravel com e-mails que não saíram
   (tabela jobs): o relatório agrupa por tipo e diz o que refazer depois da troca, sem nada do
   payload; com a fila vazia, só a linha neutra" e "post agendado ou aprovado no Laravel com a
   aprovação de outra versão (INSTAGRAM-228): o relatório lista o ULID e o que fazer, e o post
   entra como está; o sem aprovação exigida fica de fora").
8. **Depois do commit**, o cache da marca da agência no Redis (`settings:agency`, 1 h) é
   apagado, com a versão subindo junto (`invalidateAgencySettingsCache`): o web fica no ar
   durante a importação e a tela de login lida antes do commit gravaria o nome e a cor padrão
   por até 1 h. Redis fora do ar não desfaz nada; o relatório traz o `redis-cli DEL`. Só contagens e ids: nenhum nome, e-mail, token, hash ou URL. Código de saída 0
   só com tudo certo; 1 em qualquer falha ou uso errado, com a mensagem do que fazer.

### Mapeamento (decisões)

- **Tipos:** `DATETIME`/`TIMESTAMP` em texto UTC sem fuso → `timestamptz`. Todas as datas do
  Laravel são `TIMESTAMP` (o `timestamps()`), que o MySQL guarda em UTC e converte pelo fuso da
  sessão: o Laravel grava o texto UTC (`APP_TIMEZONE=UTC`) numa sessão com o fuso do servidor —
  ele **não** fixa o fuso da sessão (`config/database.php` não tem `timezone`, e o
  `MySqlConnector` só roda `SET time_zone` com essa chave) —, e o `mysqldump` (e o phpMyAdmin com
  "Dump TIMESTAMP columns in UTC", o padrão) leva os instantes em UTC para o MariaDB temporário.
  Por isso a leitura usa `LARAVEL_DB_TIME_ZONE` = o fuso das sessões do MySQL de **produção**
  (`@@global.time_zone`, ou `@@system_time_zone` quando o global é `SYSTEM`): assim o texto volta
  igual ao que o Laravel gravou. Fuso errado desloca todas as datas em horas sem nenhum erro (a
  simulação não tem como perceber), então o relatório imprime o fuso usado; data zerada (`0000-00-00`) ou
  inválida → nulo com aviso (em coluna obrigatória: `created_at`, depois o início da
  importação, com aviso); `tinyint(1)` → boolean; JSON em texto → `jsonb`; decimal em texto →
  número; inteiro fora da faixa → erro na chave, nulo com aviso na contagem; NUL em texto ou
  JSON (o Postgres recusa) → removido com aviso; controles inseguros no texto (C0 menos
  tabulação e quebras de linha, DEL, C1 e os de direção do Unicode — o que o
  `stripUnsafeCharacters` tira da entrada do webapp) → removidos com aviso (um `ESC [2J` num nome
  de cliente gravado pelo Laravel limparia o terminal de quem roda a CLI); o caminho de arquivo
  não é "consertado" (a checagem o recusa inteiro); emoji e acentos ficam. O JSON só perde o NUL
  (a tela escapa o resto). `created_at`/
  `updated_at` nulos no MySQL recebem o início da importação (as colunas são `NOT NULL` aqui,
  seção 3.1).
- **Enum desconhecido** → recusa com tabela, coluna, id e os valores aceitos; nada é gravado
  em silêncio. Polimórficas (`App\Models\Post` → `post`) e tipos de notificação (classe PHP →
  nome curto, `LARAVEL_NOTIFICATION_CLASSES`) pelo mesmo mapa do webapp. O `data` das
  notificações vem como está: o alerta de tokens vencendo do Laravel não tem `client_ulids`, e
  a exclusão definitiva o reconhece pelo texto (seção 30, rodada 2 da revisão E6).
- **Cast `encrypted`** (`social_accounts`, `cloud_connections`): payload base64 JSON
  `{iv, value, mac, tag}` em AES-256-CBC com MAC HMAC-SHA256 sobre `iv + value`, comparado em
  tempo constante, com a `LARAVEL_APP_KEY` e depois as `LARAVEL_PREVIOUS_KEYS` (o `getAllKeys`
  do Laravel); recifrado com `encryptSecret` (AES-256-GCM, a `APP_KEY` nova). MAC errado ou
  chave errada recusa a importação inteira; o MAC precisa ser exatamente os 64 dígitos hex
  minúsculos do `hash_hmac` (maiúsculas ou sobra no fim não conferem, como no `hash_equals`). Um
  texto decifrado que é serialização do PHP (`s:17:"…";`, gravado com `Crypt::encrypt`) entra
  como está, igual ao que o Laravel usava, com aviso. `two_factor_*` e `remember_token` não são copiados
  (o webapp não tem 2FA nem "lembrar-me"; o relatório diz quantos foram descartados).
- **Senhas:** o hash bcrypt (`$2y$12$`) entra como está; o login o verifica e regrava em
  argon2id (seção 4.1). Hash bcrypt malformado (fora de `$2?$NN$` + 53 caracteres) ou de custo
  diferente de 12 entra com aviso; o login gasta com ele o mesmo bcrypt de custo 12 de mentira
  do e-mail inexistente (o malformado é recusado sem calcular; o de custo menor roda junto com
  um de custo 12), então o tempo não revela a conta. `users.role` sai do `model_has_roles` (o primeiro papel na ordem do id
  do papel, como o `primaryRole()`).
- **Pedido de aprovação:** só o pendente mais recente por (`post_id`, `post_version`) entra
  (seção 21); os outros nasceram da corrida e são pulados com o motivo.
- **Ajuste da agência repetido (decisão):** o único (`key`, `client_id`) do MySQL aceita várias
  linhas com `client_id` nulo, e o `Settings::set` do Laravel faz `updateOrCreate` sem trava —
  dois salvamentos juntos gravam duas linhas `agency.name`. O índice do webapp é `NULLS NOT
  DISTINCT` e recusaria a segunda no meio da transação. Fica a de **maior id** — o valor que o
  Laravel mostrava (o `Settings::all()` faz `pluck('value', 'key')`, que fica com a última linha
  lida, na ordem do índice) —; as outras são puladas com aviso e os ids, nos dois modos. É o
  único índice único do webapp mais estrito que o do MySQL entre as tabelas importadas (o
  parcial de `approvals` está acima; `report_requests` não vem do Laravel).
- **Linha órfã:** `post_media` e `metrics_post` são lidas com `LEFT JOIN` em `posts` (o JOIN
  traz o cliente do caminho da capa e a conta da máscara do `raw`): a linha cujo post sumiu
  com as chaves do MySQL desligadas é lida, contada e recusada pela chave obrigatória, em vez de
  sumir em silêncio.
- **Posts:** `lock_version` 0; a marca `publish_meta.publish_unconfirmed = true` (seção 25) vai
  para o post com container e sem `external_post_id` que está (a) "Falhou" com a última falha
  da etapa `publish` que não é recusa da Meta (ou sem log que decida), ou (b) "Publicando" com a
  checagem de status FINISHED como último log.
- **Links mágicos e convites:** o webapp guarda o SHA-256 do token como o Laravel, então o link
  pendente continua abrindo (testado); o relatório confere o formato do hash.
- **Métricas, relatórios e auditoria:** `metrics_*.raw` passa pela máscara de segredos, e
  `publish_logs.request`/`response` também (tokens e `access_token=` em URL; divergência: o
  Laravel guardava o que o `PublishLogger` gravou);
  `reports.path` pela checagem de caminho; `report_requests` não existe no Laravel;
  `activity_log` vem inteira, com a chave `token` do consentimento da nuvem virando
  `token_mascarado` (seção 26) e chaves sensíveis fora; os `erase` antigos (sem `client_ulid`)
  ficam como estão.
- **LGPD (seção 30):** o usuário do portal que o Laravel deixou em soft delete numa exclusão
  de cliente (`deleted_at` e nenhum vínculo) não entra, nem as notificações e a auditoria
  dele; aqui ele teria saído de vez e o e-mail fica livre.
- **Chave estrangeira quebrada no Laravel:** coluna anulável fica nula com aviso; obrigatória
  recusa. Linha cujo pai foi pulado (ex.: notificação da pessoa removida) é pulada com o motivo.
- **Não entram:** `sessions` (todos entram de novo), `password_reset_tokens` (decisão: o token
  do Laravel é bcrypt e o webapp guarda SHA-256; o pedido vale 60 min — a pessoa pede de novo),
  `system_heartbeats`, `failed_jobs`, `jobs`, `job_batches`, `cache`, `cache_locks`,
  `migrations`, as tabelas de permissão do spatie (a matriz vive no código) e os backups
  `banco-*.sql.gz`. `personal_access_tokens` não existe no Laravel (sem Sanctum: nenhuma
  migration a cria). Um teste confere que toda tabela do DDL do Laravel entra ou tem o motivo.
- **Sem flag de substituir (decisão):** o importador só roda em banco vazio. Para recomeçar, a
  mensagem manda apagar e recriar o banco (`dropdb`/`createdb` no container do Postgres e
  `docker compose run --rm --no-deps migrate`, que recria as tabelas sem subir o site) — nada de
  apagar tabela por tabela. O guia manda importar
  antes de abrir a tela de primeiro acesso.

### Segredos

`LARAVEL_APP_KEY`, a `LARAVEL_DATABASE_URL` (com a senha), tokens decifrados, cifras e hashes
de senha ou de link nunca aparecem na saída, no relatório, no log ou em mensagem de erro (erro
do mysql2 ou do pg passa pelo `db-errors.ts`; a URL nunca é ecoada). A CLI loga em nível `warn`
no stderr; a saída normal é só o texto em pt-BR. Testado com um usuário MySQL de senha
conhecida, URL com senha errada e chave errada.

### CLI de manutenção (o console `/manutencao` e os comandos Artisan)

| Comando | Faz |
|---|---|
| `system:healthcheck` (`healthcheck`) | enfileira o batimento na fila `system` (o worker grava; mesmo efeito do agendador, CLIENTES-274) |
| `reports:monthly [--mes=AAAA-MM] [--sem-envio]` | `dispatchMonthlyReports` (mês validado com Zod antes; padrão o mês anterior) |
| `metrics:sync-accounts [--dia=AAAA-MM-DD]` | um `sync-account-metrics` por conta conectada para o dia (UTC, já terminado; padrão ontem) |
| `metrics:sync-posts [--dias=30] [--limite=200]` | `dispatchPostMetrics` com os limites (até 365 dias, 5.000 posts) |
| `logs:cleanup` (`activitylog:clean`, `model:prune`) | `runLogRetention` (publish_logs 90 dias, auditoria 365, pedidos de PDF falhos 7, redefinições de senha vencidas) |
| `queue:failed` | os jobs falhados (a lista de Configurações → Saúde) |
| `queue:retry <fila:id> …` | `retryFailedJob` em nome do primeiro owner ativo (a tela e a CLI ao mesmo tempo devolvem o job uma vez só) |
| `clients:erase <ULID> [--confirmar="Nome"]` | `deleteClientData` com o `systemContext()` (também o arquivado); sem `--confirmar`, pergunta o nome no terminal; fora de um terminal, recusa |
| `media:cleanup-temp [--orfaos]` | a limpeza de hora em hora (temporários, pendentes velhos, pastas órfãs); o `--orfaos` do Laravel é aceito e não muda nada (as órfãs sempre saem) |
| `media:derivatives [--limite=N]` | enfileira a miniatura de toda mídia `pending` (depois da importação) |
| `posts:due [--limite=N]` | lista o que o despachante publicaria ao ligar o worker (`listPostsDueForPublishing`: o mesmo escopo `eligibleForPublishing`, sem o filtro do lock, menos a aprovação de outra versão); passo D4b, seção 32 |
| `posts:cancel <ULID> [--ja-publicado]` | `cancelDuePost`: tira da fila (→ "Cancelado") um post dessa lista que já está no Instagram, depois de restaurar um backup; recusa o que não sairia e o travado pelo motor. Com `--ja-publicado`, `protectPost`: cancela de qualquer situação menos "Publicado" e "Cancelado" e revoga os links de aprovação; passo D4b, seção 32 |
| `posts:before-restore --desde=<backup \| "AAAA-MM-DD HH:MM" \| importacao>` | `listGuardCandidates` + `saveRestoreList`: com o banco atual, guarda os ULIDs publicados ou alterados desde o ponto no volume `storage`; passo D4b, seção 32 |
| `posts:after-restore --desde=<o mesmo>` | `applyRestoreList`: no banco restaurado, o publicado → "Cancelado", o alterado → "Rascunho", links revogados, versão nova e auditoria; passo D4b, seção 32 |
| `posts:laravel-rollback` | a lista do que o sistema novo publicou ou mudou desde a importação e o SQL do plano de volta para o phpMyAdmin (`laravelRollbackSql`); passo D4b, seção 32 |

Sem equivalente (código 3, com a explicação): `queue-drain`/`queue:work` (o worker é
permanente), `cache-clear`/`optimize:clear` e `cache-build`/`optimize` (sem cache de
configuração), `schedule-run`/`schedule:run` (os agendadores vivem no worker), `backup`
(`docker compose exec backup backup.sh once`), `migrate` (o serviço `migrate` aplica a cada
`docker compose up -d`; à mão, `docker compose run --rm --no-deps migrate`), `sync-roles`
e as rotinas do agendador. Esses aceitam e ignoram as opções de sempre do Laravel
(`backup:database --reter=14`, `tokens:refresh --dias=10`, `approvals:remind --horas=24`…): a
resposta é a explicação com o código 3, nunca "opção inválida". Códigos de saída: 0 feito, 1
falhou (com o que fazer), 2 uso errado (argumento inválido, comando desconhecido; nada
enfileirado; a mensagem cita o nome digitado, inclusive o apelido do Laravel, e o comando
daqui), 3 sem equivalente. `<comando> --help` (ou `-h`, `--ajuda`) mostra o uso. Tudo com
`systemContext()`; argumentos validados com Zod antes de enfileirar (`--mes` e `--dia` com o ano
entre 2000 e 2100: o ano 0000 chegaria ao Postgres e viraria erro inesperado); texto livre limpo
(`stripUnsafeCharacters`); a saída escapa os controles de terminal dos dados que imprime (nome
de cliente, erro de job: `ESC` vira `\x1B` visível); fila fora do ar responde 1 com a mensagem
do Redis. O importador aceita `--ajuda`, `--help` e `-h`; sem o ambiente do webapp, lista as
variáveis que faltam (sem valor) e manda rodar pelo container do worker.

### Pendências da D3b resolvidas aqui

1. **Exportação durante a exclusão:** a auditoria `export` é gravada numa transação curta que
   trava o cliente com `FOR KEY SHARE` (só o não arquivado e não excluído) — a exclusão, com
   `FOR UPDATE`, espera o commit e leva a linha junto; cliente sumido antes → 404. A fotografia
   `REPEATABLE READ` confere de novo que o cliente existe antes de devolver a resposta (404 antes
   do primeiro byte). Nenhuma auditoria sobra de cliente apagado (seção 30).
2. **`password_reset_tokens` da pessoa removida:** a exclusão apaga, na mesma transação, os
   pedidos dos e-mails das pessoas exclusivas (`lower(email)`, lidos com a trava); a retenção
   diária (seção 29) apaga também os pedidos vencidos de qualquer e-mail.
3. **Limite da exportação:** a vaga do processo (3 ao mesmo tempo) é conferida e reservada
   antes do limite por pessoa; a recusa "Há outras exportações…" não gasta uma das 5.
4. **Pessoa do portal já desativada (decisão):** sai de vez junto (melhor para a LGPD), mas não
   conta em `pessoas`/`pessoas_removidas` nem na mensagem — no Laravel ela nem aparecia.
5. **Fotografia da exportação:** o teste encadeia a exclusão logo depois de `posts.json` e
   confere os JSON seguintes; com `READ COMMITTED` ele falha.
6. **Convites de outro cliente:** `invited_by`/`accepted_user_id` da pessoa removida viram
   nulos e o convite continua (testado).
7. **O `erase`** guarda `{client_id, client_ulid, nome, pessoas_removidas}`, fixado com
   `toEqual` no teste; o `client_ulid` é o que o `clientWasErased` usa.

### Decisões registradas

- Importador em banco vazio, sem flag de substituir; uma transação só; ids e ULIDs do Laravel;
  `setval` dentro da transação; arquivos depois do commit, atômicos, idempotentes e retomáveis.
- Worker parado e primeiro acesso esperando durante a importação; uma importação de cada vez.
- Derivados copiados quando existem; os que faltam ficam `pending` para o worker.
- `password_reset_tokens`, sessões e 2FA não entram; bcrypt verificado no login.
- Pessoa do portal desativada sai na exclusão sem contar; reset de senha da pessoa removida e
  os vencidos saem.
- CLI com os nomes do Laravel, códigos de saída 0/1/2/3 e o que não tem equivalente explicado
  (com as opções do Laravel aceitas); saída sem controles de terminal crus.
- `LARAVEL_DB_TIME_ZONE` = o fuso das sessões do MySQL de produção (o Laravel não o fixa),
  impresso no relatório.
- Ajuste da agência repetido: fica o de maior id; mídia excluída no Laravel: arquivos não
  procurados; controles inseguros do texto removidos com aviso; cache da marca limpo depois do
  commit; temporários `.importacao.part` de uma cópia interrompida apagados na retomada.

### Contratos para o D4b (cumpridos no passo D4b, seção 32)

O DEPLOY.md (seção 6) segue esta sequência e estas regras, com os desvios registrados na
seção 32: o dump entra no MariaDB pelo stdin (`docker exec -i … mariadb … < laravel.sql`), não
pela pasta `docker-entrypoint-initdb.d`; o arquivo de segredos fica em
`/root/troca/importacao.env`, com a senha do MariaDB gerada dentro dele; e a pasta
`storage/app` extraída fica em `/root/troca/laravel-storage` (dentro da pasta 0700 do root), não
em `/srv/laravel-storage`.

**Variáveis novas** (no `.env.example`, vazias; só o importador as lê e nunca são gravadas no
`.env` de produção): `LARAVEL_DATABASE_URL` (`mysql://usuario:senha@host:porta/banco` da cópia
do MySQL, com os caracteres especiais da senha codificados: `%` → `%25`, `@` → `%40`),
`LARAVEL_APP_KEY` (a `APP_KEY` do `.env` do Laravel, `base64:…`), `LARAVEL_PREVIOUS_KEYS` (as
`APP_PREVIOUS_KEYS`, se houver, separadas por vírgula) e `LARAVEL_DB_TIME_ZONE` (o fuso das
sessões do MySQL de **produção**: o Laravel não o fixa — `config/database.php` não tem
`timezone` — e vale o do servidor da hospedagem; sai do phpMyAdmin do Laravel com
`SELECT @@global.time_zone, @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP())`: o
deslocamento, como `-03:00`, ou o nome do fuso, como `America/Sao_Paulo`, se o servidor tem
horário de verão; vazio = `+00:00`). A `APP_KEY` do webapp é **outra**, nova
(`openssl rand -base64 32`).

**Segredos fora da linha de comando:** a URL com a senha e a chave nunca vão como
`-e VAR='valor'` (iriam para o histórico do shell e para o `ps` do processo do docker). O
DEPLOY.md manda gravá-las num arquivo só do root (`install -m 600 /dev/null
/root/importacao.env` e um editor, ou `read -rs` para cada valor), carregá-lo no shell sem
passar pelo histórico (`set -a; . /root/importacao.env; set +a`) e passar ao container só os
**nomes** (`-e LARAVEL_DATABASE_URL -e LARAVEL_APP_KEY -e LARAVEL_PREVIOUS_KEYS
-e LARAVEL_DB_TIME_ZONE`: sem `=valor`, o docker lê do ambiente do shell — o `--env-file` do
compose é de interpolação do arquivo, não do container); no passo 11, `shred -u` no arquivo e
`unset` nas variáveis.

**Sequência do dia da troca** (o DEPLOY.md descreve; `<…>` são os valores da instalação):

1. Antes: VPS pronta com o `.env` do webapp (APP_KEY nova, `APP_DOMAIN`, senhas),
   `docker compose build` e o DNS ainda no Laravel.
2. Parar o Laravel: tirar o cron do hPanel (nada mais drena fila nem publica) e deixar o site
   em manutenção — nenhuma escrita no MySQL a partir daqui.
3. Exportar o MySQL (`mysqldump --single-transaction --default-character-set=utf8mb4
   --no-tablespaces <banco> > laravel.sql`, que leva os `TIMESTAMP` em UTC por padrão; ou o
   phpMyAdmin com utf8mb4 e "Dump TIMESTAMP columns in UTC" marcado) e baixar a pasta
   `storage/app` inteira (com `private/`); anotar a `APP_KEY` (e as `APP_PREVIOUS_KEYS`) do
   `.env` do Laravel e o fuso das sessões do MySQL de produção, rodando no phpMyAdmin do Laravel
   `SELECT @@global.time_zone, @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP());` (é o valor
   de `LARAVEL_DB_TIME_ZONE`).
4. Na VPS: `docker compose up -d postgres redis web` (o serviço `migrate` roda antes do web,
   aplica as migrations e cria o papel `app_recjota`; o worker fica parado); **não** abrir a tela
   de primeiro acesso.
5. MariaDB temporário com o dump, na rede do compose:
   `docker run -d --name laravel-mysql --network <projeto>_default -e MARIADB_ROOT_PASSWORD=<senha>
   -e MARIADB_DATABASE=laravel -v "$PWD/laravel.sql:/docker-entrypoint-initdb.d/laravel.sql:ro"
   mariadb:10.11` (esperar o "ready for connections" no `docker logs`).
6. A pasta `storage/app` extraída em `/srv/laravel-storage` (só leitura no container).
7. Simular, com as variáveis no arquivo 0600 (`/root/importacao.env`:
   `LARAVEL_DATABASE_URL=mysql://root:<senha>@laravel-mysql:3306/laravel`,
   `LARAVEL_APP_KEY=<APP_KEY do Laravel>`, `LARAVEL_DB_TIME_ZONE=<fuso da produção, do passo 3>`)
   carregadas no shell (`set -a; . /root/importacao.env; set +a`):
   `docker compose run --rm --no-deps -e LARAVEL_DATABASE_URL -e LARAVEL_APP_KEY
   -e LARAVEL_PREVIOUS_KEYS -e LARAVEL_DB_TIME_ZONE -v /srv/laravel-storage:/import/laravel:ro
   worker node /app/worker/dist/import-laravel.js --simular --arquivos=/import/laravel` — código
   0 e o relatório sem erros; conferir a linha "Fuso da sessão do MySQL" e uma data conhecida (um
   post agendado) contra a tela do Laravel; com erro, corrigir no Laravel e exportar de novo.
8. Importar: o mesmo comando sem `--simular`. Dados, sequências e arquivos numa execução; o
   relatório diz o que foi importado e pulado. Arquivos que falharam (código 1 depois do commit)
   ou cópia interrompida: `docker compose run --rm --no-deps -v
   /srv/laravel-storage:/import/laravel:ro worker node /app/worker/dist/import-laravel.js
   --so-arquivos --arquivos=/import/laravel` (não precisa do MySQL nem da chave; apaga os
   `.importacao.part` que a cópia interrompida deixou). Recomeçar do zero: a mensagem do
   importador traz o `dropdb`/`createdb`.
9. Ligar o worker: `docker compose up -d worker`; depois
   `docker compose exec worker node /app/worker/dist/cli.js media:derivatives` para as
   miniaturas pendentes.
10. Recadastrar os callbacks e o webhook (Meta, Google, Microsoft; PENDENCIAS) e virar o DNS.
11. Limpar: `docker rm -fv laravel-mysql` (com o `-v`: a imagem do MariaDB declara um volume
    com a cópia do banco, que o `rm` sem ele deixava no disco — corrigido no passo D4b),
    `shred -u /root/importacao.env`, `unset` das variáveis `LARAVEL_*` no shell, apagar
    `laravel.sql` e `/srv/laravel-storage` (depois de conferir).

**O que conferir depois:** o relatório (contagens por tabela batem com o Laravel; avisos
lidos); um login com a senha antiga de uma pessoa da agência e de uma do portal (o hash vira
argon2id); `/api/health` 200 depois do primeiro batimento e Configurações → Saúde sem alerta;
Integrações com as contas conectadas (tokens decifrados e recifrados) e uma renovação de token;
a biblioteca com as miniaturas (as pendentes somem em minutos); um post agendado publicando na
hora; posts "Publicando"/"Falhou" com a marca `publish_unconfirmed` olhados um a um antes de
"Publicar de novo"; os PDFs dos relatórios baixando; `cli queue:failed` vazio; um link mágico
pendente abrindo.

**Outros contratos:** a exportação LGPD de um cliente grande leva minutos numa resposta só (o
Caddy não pode cortar nem guardar em buffer, seção 30); o backup do volume `storage` e o
monitoramento externo do `/api/health` (seção 29); as chaves VAPID.

### Testes

- Unitários (`tests/unit/import/`): decifragem com os payloads do PHP (chave atual e anterior,
  MAC adulterado, formato), conversões de tipo (datas zeradas, NUL, JSON, inteiros, booleanos),
  migrations esperadas = a pasta do Laravel, papel principal, pedido pendente que fica, as duas
  regras do `publish_unconfirmed`, caminho de arquivo, auditoria, ajuste da agência repetido,
  controles no texto, MAC fora do formato do PHP e serialização do PHP; o mapeamento contra o
  DDL real (toda tabela tem destino ou motivo, colunas nos dois sentidos, anulabilidade, padrões
  e chaves com as colunas do índice casadas por prefixo de coluna, FKs em ordem, enums
  conferidos, segredos recifrados); argumentos e ambiente do importador (`--help`/`-h`, ambiente
  do webapp inválido), a URL do MySQL (`%` mal codificado) e a queda da conexão; o
  `.env.example`.
- Integração com MariaDB e Postgres reais (`tests/integration/import/importer.test.ts`): importa
  tudo e confere tabela a tabela, sequências e arquivos; login com a senha bcrypt e regravação;
  link mágico e convite pendentes abrindo; `--simular`; banco não vazio; chave errada e MAC
  adulterado sem nada gravado; queda no meio sem nada gravado; `--so-arquivos`; caminho
  malicioso e link simbólico; NUL e data zerada; enum desconhecido; FK quebrada; nenhum segredo
  no relatório e no log; duas importações juntas; worker ligado; primeiro acesso durante a
  importação; ajuste da agência repetido nos dois modos; linha órfã de `post_media` e
  `metrics_post` nos dois modos; controles de terminal no texto; cache da marca limpo depois do
  commit (e o Redis fora); falha de cópia no meio (pasta bloqueada) e a retomada; temporários de
  uma cópia interrompida apagados; conexão do MySQL morta no meio (`KILL`); bcrypt malformado e
  token serializado; o fuso no relatório. No CI os testes falham sem o MariaDB (serviço `mariadb:10.11` no workflow);
  localmente, sem ele, pulam com a mensagem de como subir (`npm run services:up`).
- CLI (`tests/integration/cli/cli.test.ts`): cada comando chamado como função com argv (as
  opções do Laravel nos comandos sem equivalente, `--orfaos`, o nome digitado na opção inválida,
  `--help` por comando, `--mes` fora de 2000–2100, controles de terminal escapados na saída); e
  `tests/integration/cli/bundle.test.ts`, que constrói o bundle numa pasta temporária e roda
  `cli.js` e `import-laravel.js` (inclusive uma simulação de verdade com o MariaDB).
- LGPD: `tests/integration/lgpd/export-races.test.ts` (exclusão entre achar o cliente e a
  auditoria; exclusão esperando a auditoria) e os casos novos de `export.test.ts`,
  `erase.test.ts` e `tests/integration/system/retention.test.ts`.
- E2E: `tests/e2e/importacao.spec.ts` (o usuário importado entra pela tela com a senha antiga,
  o hash vira argon2id).
- Dependências: `@node-rs/bcrypt` (seção 14); `mysql2` já estava.

### Fase 4: o financeiro na CLI

- `finance:daily` roda a rotina `financeiro-diario` agora (mesma trava de sessão do worker:
  código 1 se ela já está rodando, ou com a lista da guarda pendente ou ilegível); as parcelas
  geradas por ela ficam com `source = cli` no histórico.
- `finance:check` roda a conferência e lista cada divergência (código e ULID do título, o que
  houve, esperado e gravado) no terminal do operador, nunca no log; sai com 1 quando acha algo e
  não grava o batimento (só a rotina grava).
- `finance:export --de --ate --tipo=movimentos|titulos` imprime o mesmo CSV da tela (resumo no
  stderr; entrada inválida → uso e código 2).
- `posts:before-restore` e `posts:after-restore` ganharam as linhas do financeiro (seção 38) e os
  links de cobrança no total "retirado(s) de novo"; `posts:laravel-rollback` recusa (código 1)
  quando há título, fee ou nota, a não ser com `--aceito-perder-financeiro`.
- `clients:erase` grava o `client_erased` do financeiro com a origem CLI.
- Testes: `tests/integration/finance/cli.test.ts`, `daily.test.ts` e `export.test.ts`.

## 32. Fase D — implantação e manual: como ficou e decisões

Passo D4b, o último da Fase D: o guia de implantação, o manual de uso, os testes que os conferem
contra o código, o proxy conferido para a versão da imagem e as pendências que a D4a deixou.

### Onde fica

- `docs/DEPLOY.md`: guia para quem não programa, em 12 seções (requisitos; servidor; código e
  imagem; `.env`; primeira subida; dia da troca; Caddy; backups; monitoramento; operação; roteiro
  com as APIs reais; solução de problemas). Todo comando foi rodado aqui ou, o que depende de
  daemon Docker e de contas reais, conferido contra o compose, o Dockerfile e o código (e dito
  como tal no texto). Exemplos só com marcadores (`<seu-domínio>`, `<senha>`).
- `docs/MANUAL.md`: manual da agência e dos clientes, por papel (a tabela vem da matriz de
  `src/shared/enums/permission.ts` e das policies) e por tarefa, com os rótulos exatos das telas
  entre aspas retas; nomes do navegador ou do celular vão em itálico. Descreve só o que existe
  (o portal mostra "Arquivos" e "Solicitações" com "em breve" e, desde a Fase 1, o "Calendário"
  de verdade; instalar como app é pelo menu do navegador, sem botão próprio).
- `tests/unit/docs/implantacao-manual.test.ts`: as checagens da documentação (abaixo).

### Testes da documentação

Funções puras sobre o texto; cada uma roda nos documentos reais (nenhum problema) e em texto
montado com o defeito (citado com a linha). Conferem: (1) toda variável do `.env.example`
explicada no DEPLOY.md, e toda variável citada nos dois documentos existente no `.env.example`,
no `env.ts` ou no importador — as de terceiros (imagem do MariaDB, cliente MySQL, `psql`, o
`.env` do Laravel) numa lista com o motivo; (2) subcomando e serviços de todo `docker compose`,
e volumes e rede `recjota_*`, contra o `docker-compose.yml`; (3) caminhos da imagem: bundles de
`/app/worker/dist` contra o `scripts/build-worker.mjs`, o resto contra Dockerfile e compose
(arquivos dentro das pastas de dados do compose, como `/backups/…`, são do volume); (4) comandos
e opções da CLI (`COMMANDS`, apelidos do Laravel, globais do Artisan), do importador
(`IMPORT_CLI_OPTIONS`, exportado do `command.ts` para isto) e do `create-owner`; a tabela da
seção 10 cita todo comando que faz algo; (5) rotas do webapp contra `src/app` (grupos
transparentes, `<token>`/`[REDACTED]` casam com segmento dinâmico) e as do Laravel citadas na
troca só as listadas e inexistentes no webapp; (6) rótulos entre aspas do MANUAL.md contra o
**texto que a tela mostra** em `src/`: o código passa pelo esbuild (que tira os comentários sem
mudar os literais), e saem os comentários de JSX, os valores de `aria-*`, o conteúdo de elementos
`sr-only` e o `metadata`/`generateMetadata` das páginas (o título da aba não é texto da tela) —
vale o texto visível, o `title` e o `placeholder`; texto com `${…}` que começa por texto fixo
também produz o rótulo; rótulo quebrado em duas linhas vale; (7) nada com cara de segredo (chave
`base64:`, hex longo, blob com maiúsculas, minúsculas e dígitos, prefixos de token, chave privada,
senha em URL, variável secreta com valor que não seja marcador, e `-e NOME=` de variável secreta
com qualquer valor, inclusive `"$NOME"`); (8) a ordem da troca: parar o Laravel e a trava antes do
primeiro comando do importador; o worker — ligado por `up`/`start`/`restart`/`create` (com ou sem
`-d`/`--detach`), por `run` sem script avulso ou por `docker start` do container — só depois do
último comando do importador e de outra trava, e ligado ao menos uma vez; nenhum `up` sem
serviços; o ensaio com a faixa de passos que chega ao simular, citando o "Parar o Laravel", a
importação e o 6.11 só para negá-los; a trava do 6.11 com o Laravel parado, a importação e os
arquivos e as datas; a conferência (6.12) com a troca do monitor, o primeiro post agendado na hora
e a renovação de token; a conferência das datas de ponta a ponta (anotar no 6.2, o `psql` do
`agendamento_utc` no fim do 6.9 e a trava do 6.11); a trava de três caixas do 6.3; o ensaio que
apaga os volumes do webapp; o "Recomeçar do zero" com o worker parado e a lista do
`posts:before-restore --desde=importacao` antes do `dropdb`, o `FLUSHALL` antes do `web`, o
`posts:after-restore` e o `posts:due` e uma trava com a linha "Pronto", sem ligar o worker; o
plano de volta com o cron do Laravel por último — a primeira menção a recriá-lo, em qualquer
passo — (depois de parar o worker, do `posts:laravel-rollback`, de voltar o DNS, de apagar o
`down`, de rodar os `UPDATE` que ele imprimiu e de uma trava com o `SELECT` de conferência vazio),
e nenhum `UPDATE` escrito à mão no guia; a restauração (8.4) com o worker parado, a lista do
`posts:before-restore`, o banco apagado e recriado antes do `psql` (com `ON_ERROR_STOP=1`), o
`FLUSHALL` antes do `web`, o `posts:after-restore` com o mesmo `--desde`, o `posts:due` pelo `run`
e a trava com a linha "Pronto", o `posts:cancel` e o aviso do Story antes do worker; toda
restauração do banco de produção dentro da 8.4; nenhuma trava que aceite "não seria publicado";
nenhum `docker compose exec worker` com o worker parado; a limpeza com `docker rm -v` no MariaDB,
`shred -u` (nunca `rm`) no arquivo de segredos e no dump e `unset` nas variáveis secretas; nenhum
`docker run` com porta publicada, rede do host ou `--privileged`; as permissões e o servidor
(`PasswordAuthentication no`, `ufw enable`, `chmod 600 .env`, `install -d -m 700` nas pastas da
troca e dos backups — nunca `mkdir` —, o arquivo de segredos criado 0600 e nenhum `chmod`/`chown`
que alargue a pasta da troca, `umask 077` e `chmod 600` no script semanal e ele 0700); a cópia
para fora só cifrada (`gpg --symmetric` antes do `scp`, nada de `cp` ou `chmod 644`); o botão que
conclui cada formulário (`submitLabel`) citado no MANUAL.md; (9) a mesma tag **exata** (`x.y.z`) do Caddy no compose,
no CI e no script de logs (comentário não conta), numa versão que conhece as opções do Caddyfile
(`write_idle`/`read_body_idle` a partir da 2.11.5); no Caddyfile a API `admin` no padrão
(localhost) ou desligada, nada de mudança no repasse da resposta (`response_buffers`,
`flush_interval`) nem de prazo do transporte até o web
(`read_timeout`, `write_timeout`), e no bloco `timeouts` só `write_idle`, `read_body_idle`,
`read_header` e `idle` com uma duração só (nem prazo total nem taxa mínima); (10) no compose, só o
`caddy` publica portas, e nenhum serviço usa `network_mode`/`pid`/`ipc` do host nem roda
privilegiado; (11) a conversão do `TIMEDIFF` que o DEPLOY.md ensina passa no importador (o valor de
antes recusado, o de depois aceito), todo exemplo de fuso dos parágrafos do `LARAVEL_DB_TIME_ZONE`
(DEPLOY.md e `.env.example`) o importador aceita, o próximo passo e o recomeçar que o importador
imprime são os comandos do DEPLOY.md (6.11 e 6.9), e o gerador do VAPID é o mesmo no DEPLOY.md,
no `.env.example` e no aviso do start. A seção de um título vai até o próximo título de mesmo
nível **fora** dos blocos de código (o `# …` de um script não corta a seção).

`tests/unit/docs/backup-semanal.test.ts` roda o script do backup semanal (8.2) **de verdade**,
copiado do DEPLOY.md (só o destino e a pasta do compose trocados), com `docker`, `df` e `date`
substitutos que simulam o disco (cada arquivo do destino guarda o tamanho que "ocupa"): o disco
recomendado com as duas cópias antigas faz o backup; a mídia maior que o disco para sem encher,
deixa a cópia mais recente e manda para a 10.5, e seguindo a 10.5 o backup roda; o tar que falha
deixa só o `.part`, que sai na execução seguinte sem levar a última cópia boa; e a conta do disco
lê do guia a base e o múltiplo da mídia (seção 1) e do script a folga e a retenção, para
qualquer tamanho de mídia.

### Decisões registradas

- **Caddy fixado em 2.11.9, a versão exata** (antes `caddy:2`, que muda de versão sem aviso, e
  depois `caddy:2.11`, também flutuante). Conferido no código-fonte do Caddy 2.11.9 (o módulo Go
  baixado pelo proxy de módulos; o binário não foi executado aqui, e o CI roda `caddy validate`
  e `scripts/check-caddy-logs.sh` com a imagem `caddy:2.11.9`): resposta sem `Content-Length` é
  repassada pedaço a pedaço, sem buffer; o `encode` não comprime `application/zip`, `image/*` nem
  `video/*`; não há prazo total de escrita por padrão. O Caddyfile fixa `write_idle 1m` e
  `read_body_idle 1m` (recomeçados a cada escrita ou leitura, sem o segundo valor, que seria uma
  taxa mínima e cortaria o download lento), para não depender do padrão da versão: a exportação
  .zip de minutos continua enquanto anda, e a conexão parada cai. **Versão mínima 2.11.5:** o
  `serveroptions.go` (`caddyconfig/httpcaddyfile`) da v2.11.0 à v2.11.4 não conhece
  `write_idle` nem `read_body_idle` (o bloco `timeouts` só aceita `read_body`, `read_header`,
  `write` e `idle`, e o resto é "unrecognized timeouts option": o Caddy não sobe); a v2.11.5 e a
  v2.11.9 conhecem. A tag flutuante `caddy:2.11` em cache numa VPS ou num espelho podia ser uma
  das antigas e derrubar o site inteiro; com a tag exata, não. O Docker Hub publica `2.11.9` (a
  `2.11.5` não tem tag própria lá).
- **Dia da troca, desvios dos contratos da seção 31:** o dump entra no MariaDB temporário pelo
  stdin (`docker exec -i laravel-mysql sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb
  …' < laravel.sql`), depois de esperar o fim da inicialização (`init process done` no log e
  `mariadb-admin ping`): com a pasta `docker-entrypoint-initdb.d`, o "ready for connections"
  aparece duas vezes (o servidor provisório da carga e o definitivo) e o importador podia
  começar com a carga pela metade; pelo stdin o fim e o erro da carga ficam visíveis. A senha
  do MariaDB é gerada com `openssl rand` direto no arquivo 0600 `/root/troca/importacao.env`
  (nunca na linha de comando) e chega ao container só pelo nome (`-e MARIADB_ROOT_PASSWORD`).
  A restauração do banco usa o `psql` do serviço `backup`, que já tem as credenciais.
- **Parar o Laravel** (o Laravel não tem worker): tirar a tarefa do hPanel › Tarefas Cron e
  criar `storage/framework/down` com `{}` (a manutenção do Laravel por arquivo: 503 em todas as
  rotas e o agendador não roda nada). O DEPLOY.md põe uma "Trava" de três caixas antes do
  importador e outra antes de subir o worker; o teste da ordem da troca impede reordenar.
- **Pendências da D4a resolvidas aqui** (cada uma com teste que falha sem a correção):
  `--so-arquivos` também recusa o worker ligado, e a mídia que o worker marcou falha porque o
  original não tinha chegado volta a `pending` quando o original é copiado (condição otimista:
  ainda falha e sem derivados); a nota dos dados e a falha de cópia dizem "não ligue o worker
  antes de os arquivos chegarem"; o caminho de arquivo é conferido **cru** (NUL no meio é
  recusado com o aviso de caminho recusado, nunca "consertado"); `LARAVEL_DB_TIME_ZONE=SYSTEM`
  é recusado, mandando usar o `@@system_time_zone` ou o `TIMEDIFF` da produção; o worker
  desligado há pouco faz a mensagem dizer a partir de que hora (UTC, último batimento + 20 min,
  arredondado para o minuto seguinte) o importador aceita; a pré-checagem e o `--simular`
  conferem que o `STORAGE_PATH` existe, é pasta e aceita gravação antes de qualquer transação;
  a CLI aceita e ignora, avisando, as opções reais do Laravel nos apelidos (`model:prune
  --model=…`, `activitylog:clean --days=… --force`) e as globais do Artisan (`-q`, `-v`, `-n`,
  `--ansi`…); ambiente inválido mostra a mensagem da validação (qual variável) e manda rodar
  pelo container do worker; o `queue:retry` não fala mais de "recarregar a página".
- **Rodada de ajustes do D4b** (verificação independente; cada item com teste ou checagem da
  documentação que falha sem ele):
  - *Ensaio sem parar o Laravel:* uma semana antes, os passos 6.4 a 6.8 com o Laravel no ar (o
    6.3 é pulado: apagar o cron e criar o `down` derrubariam a produção uma semana antes), só o
    `--simular`; a limpeza do ensaio apaga também o volume do MariaDB e os dados do webapp.
  - *Arquivos da troca fora do alcance de outros usuários:* o `scp` vai para `~/troca` (0700)
    do `deploy`, não `/tmp`; a pasta extraída fica em `/root/troca/laravel-storage` (o `a+rX`
    que o container precisa vale dentro da pasta 0700 do root, e o bind mount do Docker não
    depende do caminho no host); o conserto da pasta `app/` usa `rm -rf` (o `.gitignore` do
    Laravel fica para trás no `mv *`).
  - *MariaDB temporário sem resto:* `docker rm -fv` em todos os pontos (a imagem declara
    `VOLUME /var/lib/mysql`; sem `-v`, uma cópia do banco do Laravel por tentativa ficava no
    disco, fora do `shred` e da exclusão LGPD), com a conferência `docker volume ls -qf
    dangling=true` vazia.
  - *Plano de volta em ordem possível:* parar o worker, listar no sistema novo (ainda no ar,
    `psql` no container `backup`) os posts publicados desde a troca, voltar o DNS, apagar só o
    `down` (o site volta, o cron continua desligado), tirar esses posts da fila do Laravel com
    SQL no phpMyAdmin, trava, e só então o cron. É SQL porque nenhuma tela do Laravel leva a
    "Cancelado" e editar o post (`UpdatePost`) só devolve a "Aguardando cliente" o aprovado e o
    agendado. O filtro desse primeiro `UPDATE` (só os quatro estados que o despachante pega)
    deixava o "Aguardando cliente" para o link antigo aprovar; a terceira rodada (abaixo) troca a
    lista e o `UPDATE` escritos à mão pelo `cli posts:laravel-rollback`.
  - *Restauração sem publicar em dobro:* o backup volta "Agendado" (ou "Falhou" com retry, ou
    "Publicando" sem container) o que foi publicado depois dele, e o despachante não tem piso de
    data. A restauração (8.4) e a volta de versão com migration (10.3) restauram com o worker
    parado, zeram o Redis (`redis-cli FLUSHALL`: os jobs guardados levam a chave do post e da
    versão), sobem só o `web` e listam com `cli posts:due` o que o worker publicaria; o que já
    está no Instagram sai da fila com `cli posts:cancel <ULID>` (→ "Cancelado", pelas transições
    legais, auditado; "Publicando" sem container passa por "Falhou" permanente). Nenhuma tela,
    no Laravel ou aqui, levava a "Cancelado" (POSTS-323): os dois comandos são além do Laravel e
    só existem na CLI do container (o portal e as telas não mudam). "Recomeçar do zero" (6.9)
    também zera o Redis, pelo mesmo motivo. A lista prévia, o agendado futuro e o Story vieram na
    segunda rodada; a lista guardada pela CLI, o "Aguardando cliente", o alterado depois do ponto
    e o banco recriado, na terceira (abaixo).
  - *Backups com permissão e espaço:* `/srv/recjota-backups` é 0700 do root, e tudo passa pelo
    script semanal (que roda como root, com `umask 077` e `chmod 600` no fim, porque o
    `docker compose cp` e o container do `tar` não seguem o `umask`); os `.gpg` vão para a pasta
    do `deploy` e saem da VPS depois de baixados. O espaço e a retenção foram refeitos na
    segunda rodada (abaixo).
  - *Pequenos:* o `TIMEDIFF` sem os segundos e com o sinal (`-03:00:00` vira `-03:00`;
    `00:00:00` vira `+00:00`), também nas mensagens de recusa do importador; o monitor externo
    trocado de `/health` para `/api/health` na conferência do dia; `reports:monthly` descrito como
    o que é (quem já recebeu o mês não recebe de novo; `--sem-envio` só gera); o repositório
    privado clonado com uma chave de implantação só leitura, nunca token na URL; o aviso do
    start e o `.env.example` com o mesmo gerador do VAPID do DEPLOY.md e o caminho
    `/root/troca/importacao.env`.
  - *Importador, mídia `failed` → `pending`:* a condição vale no próprio UPDATE (ainda `failed`
    e sem derivados), nunca no status lido no lote — o worker ligado com a cópia em andamento
    marca falha uma linha que o lote leu `pending` — e vale também para o original já presente
    (o `--so-arquivos` depois da corrida). `ImportOptions.beforeFileCopy` (só testes) põe o job
    real do worker no meio da cópia.
  - *Manual:* os rótulos seguem o que a tela mostra ("Escolher da biblioteca", o segundo
    "Excluir" que confirma, "Nova tarefa" e depois "Criar tarefa", "Escolher do Google Drive",
    os filtros "Todos os status"…); botão só de ícone é descrito pelo ícone e pelo nome do
    `title`; entram "Melhores horários", os contadores da legenda, "Mudar papel" das pessoas do
    cliente, a cota de 50 publicações em 24 h com o reagendamento, o lembrete "Faltam poucas
    horas" e a tabela "Quando algo dá errado"; o Gestor só dá acesso a quem já trabalha com ele
    em outro cliente.
- **Segunda rodada de ajustes do D4b** (verificação independente; cada item com teste ou
  checagem da documentação que falha sem ele):
  - *Backup semanal que não trava:* a primeira versão exigia o dobro do volume livre **antes** de
    apagar as cópias antigas (o `find -mtime +13` vinha depois do `exit 1`): com o disco
    recomendado e as duas cópias semanais, ele recusava sempre que a mídia passasse de ~25 GB e,
    uma vez recusado, nunca mais apagava a cópia velha — e a fronteira do `-mtime +13` (14×24 h)
    deixava às vezes três cópias. Agora o script apaga o `.part` de uma execução interrompida e
    as cópias antigas **por contagem** (fica a mais recente de cada tipo, pela ordem do nome, que
    leva a data e a hora) **antes** de conferir o espaço; exige o volume e mais 2 GB livres; grava
    o `.tar.gz` como `.part` e só renomeia no fim; e, sem espaço, a mensagem manda para a 10.5,
    que diz como apagar a cópia que sobrou (depois de conferir que ela já foi levada para fora,
    8.3) ou aumentar o disco. Depois de cada execução ficam as duas últimas cópias. A conta do
    disco (40 GB + 4× a mídia) cobre o pico real, que é a cópia cifrada da 8.3 ao lado do volume e
    das duas cópias; a 8.3 e a conferência mensal (8.6) conferem esse espaço.
  - *Datas conferidas antes do worker:* o fuso errado do MySQL não dá erro e o worker publicaria
    nas horas erradas. Um dia antes (6.2), anotam-se o ULID e o horário UTC do "Agendamento" de um
    post agendado e de um publicado na tela do Laravel (que mostra o UTC ao lado); depois do 6.9,
    um `psql` no container `postgres` mostra o `scheduled_at` em UTC desses dois, e a trava do
    6.11 só libera o worker com as datas batendo (o 6.8 não confere data: o `--simular` não grava).
  - *Recomeçar do zero sem publicar em dobro* (refeito na terceira rodada, abaixo): se o worker já ligou, o que ele publicou volta
    "Agendado" (ou "Falhou", ou "Publicando") na reimportação. O "#### Recomeçar do zero" (6.9)
    para o worker e lista no `psql` os publicados desde a troca **antes** do `dropdb`; depois de
    recriar o banco, zerar o Redis e reimportar, cancela cada um com `cli posts:cancel`, confere o
    `posts:due` e passa por uma trava antes da do 6.11. A recusa do importador ("O banco do webapp
    já tem dados", `START_OVER`) passou a trazer o `FLUSHALL` e a mandar para esse passo.
  - *Restauração com a lista exata e o Story* (refeita na terceira rodada, abaixo): com o banco atual ainda legível (o caso de voltar
    uma versão, 10.3), a 8.4 lista no `psql`, com o worker já parado e antes de restaurar, os
    publicados desde a hora do backup, e a trava cancela cada um. O `cli posts:cancel` passou a
    aceitar também o post agendado para uma data que ainda não chegou (publicado antes da hora
    depois do backup, ele voltaria agendado e sairia na data): vale tudo o que o despachante
    pegaria agora **ou mais tarde** (`postScopes.pendingPublication`, o `eligibleForPublishing`
    sem o limite da data); rascunho e a aprovação de outra versão continuam recusados. A linha do
    `cli posts:due` mostra o formato (`PostType.label`): um Story some do perfil em 24 h, e a trava
    avisa que, restaurando mais de um dia depois, o perfil não serve para conferi-lo.
  - *Conferência do dia (contratos da seção 31):* a 6.12 ganhou o primeiro post agendado depois da
    troca saindo na hora (antes só no 11.4, com conta de teste) e uma renovação de token no dia
    seguinte às 03:00 UTC ("Token vence em" de uma conta abaixo de 10 dias volta a perto de 60:
    o token importado foi decifrado, renovado na Meta e recifrado). Não há comando da CLI para
    renovar na hora (`tokens:refresh` explica que a rotina roda sozinha às 03:00), então a
    conferência é a da rotina.
  - *Caddy na versão exata:* `caddy:2.11.9` no compose, no CI e no `scripts/check-caddy-logs.sh`
    (antes `caddy:2.11`, flutuante: uma 2.11.0–2.11.4 em cache não sobe com `write_idle` e
    `read_body_idle`); o DEPLOY.md (seção 7) diz a versão mínima 2.11.5. Decisão em §12.
  - *Importador:* o "Próximo passo" do fim da importação (`NEXT_STEP_AFTER_IMPORT`) segue o
    DEPLOY.md — conferir as datas, virar o DNS, a trava, e só então `docker compose up -d caddy
    worker backup` e `docker compose exec worker node /app/worker/dist/cli.js media:derivatives`,
    os comandos completos do shell da VPS — em vez de "ligue o worker"; a ajuda (`--ajuda`) e o
    `.env.example` ensinam o `TIMEDIFF` sem os segundos e com o sinal, como as recusas.
  - *Manual:* "Cadastrar cliente" e o "Início do contrato (opcional)"; a tarefa só depois de
    escolher o cliente no seletor (sem ele, a tela diz "Para criar uma tarefa, escolha o cliente
    no seletor acima."); a recuperação de senha e o convite descritos pelo texto da tela (o
    "Recuperar senha" e o "Aceitar convite" são só o título da aba, que a checagem dos rótulos
    passou a ignorar); os filtros da fila e o "Histórico de publicação" das contas; o PDF mensal
    por e-mail só para quem o recebe (o visualizador do cliente o vê só no portal).
- **Terceira rodada de ajustes do D4b** (verificação independente; cada item com teste que falha
  sem ele ou checagem da documentação provada por mutação):
  - *O banco que volta para trás, protegido pelo código* (substitui as listas por `psql` e o
    `UPDATE` escrito à mão das rodadas anteriores): um post "Aguardando cliente" (ou em revisão,
    ou com ajustes pedidos) no ponto para o qual o banco volta, aprovado e publicado depois,
    voltava aguardando, com os links valendo; o `posts:cancel` o recusava ("não seria publicado
    pelo worker") e a trava aceitava a recusa — o cliente aprovaria de novo e ele sairia em dobro.
    E o que foi cancelado, excluído, editado ou reagendado depois do ponto voltava como era e
    saía na data antiga. Agora, nos três caminhos: `cli posts:before-restore --desde=<ponto>`, com
    o banco atual e o worker parado, acha o que foi **publicado** (`status = published` com
    `published_at` ≥ ponto) e o que foi **alterado** (`lock_version` > 0 e `updated_at` ≥ ponto) e
    guarda só os ULIDs em `manutencao/lista-restauracao.json` no volume `storage` (que o `dropdb`
    e a restauração não tocam); depois de restaurar ou reimportar, `cli posts:after-restore
    --desde=<o mesmo>` leva o publicado a "Cancelado" de qualquer situação menos "Publicado" e
    "Cancelado" e o alterado a "Rascunho" (o rascunho e o reprovado ficam), sempre pelas
    transições legais ("Publicando" passa por "Falhou"), com versão nova (o pedido pendente da
    versão antiga não decide nem é lembrado; no rascunho a aprovação volta a ser pedida), os links
    de aprovação revogados, a versão registrada ("Cancelado: já tinha sido publicado…") e a
    auditoria. A lista vale só para o mesmo ponto (o nome do backup e a data e hora digitada são o
    mesmo ponto); a pendente não vence, e a já aplicada vale por 24 horas (sexta rodada); sem ela, a recusa manda rodar o `before-restore` com o banco
    antigo ou, se ele se perdeu, conferir no Instagram e usar `cli posts:cancel --ja-publicado
    <ULID>` (qualquer situação → "Cancelado", links revogados). O ponto `importacao` (recomeçar do
    zero e plano de volta) não depende de relógio nem do fuso do MySQL: o importador grava
    `lock_version` 0, e qualquer gravação do webapp o soma. No plano de volta, `cli
    posts:laravel-rollback` imprime a lista e o SQL do phpMyAdmin: `canceled` para o publicado
    (`status NOT IN ('published', 'canceled')`), `draft` para o alterado, `revoked_at` nos links e
    `reminded_at` no pedido pendente (o lembrete do Laravel emitiria link novo), e o `SELECT` de
    conferência que a trava exige vazio; o SQL rodou no MariaDB com o esquema e os dados do
    Laravel (`tests/integration/import/restore-guard-laravel.test.ts`). O DEPLOY.md ficou mais
    curto: os passos são os mesmos com ou sem o worker já ligado, e as travas exigem a linha
    "Pronto: nenhum post da lista volta a sair pelo worker". Além do Laravel (nenhuma tela leva a
    "Cancelado", POSTS-323): só a CLI do container, nunca a tela nem o portal.
  - *Restaurar sempre num banco recriado:* o dump do `pg_dump --clean --if-exists` não conhece as
    tabelas de uma versão mais nova; restaurado por cima de um banco migrado à frente (a volta de
    versão com migration, 10.3), o `DROP CONSTRAINT …_pkey` falha por causa da chave estrangeira
    da tabela nova e o `psql` para no meio, com as chaves originais já apagadas. A 8.4 apaga e
    recria o banco (`dropdb`/`createdb`) antes do `psql -v ON_ERROR_STOP=1`; o teste restaura um
    dump de antes de uma tabela nova com chave estrangeira por cima (falha) e num banco recriado
    (volta inteiro) (`tests/integration/system/backup-script.test.ts`). A volta de versão (10.3)
    só manda para a 8.4, com `git reset --hard <versão>` no ramo (sem cabeça solta: o próximo
    `git pull` volta à versão mais nova) e o `git diff --stat <versão> -- drizzle` para saber se
    havia migration.
  - *Pequenos:* no 6.2, dois posts com data no "Agendamento" (o publicado ao aprovar mostra `—`);
    o teste mensal (8.6) começa com `dropdb --if-exists recjota_teste`, sem travar no mês seguinte a
    um teste que falhou; o MANUAL diz quem vê "Avisos neste aparelho" (Gestor e Criador ligados a
    um cliente; Proprietário e Administrador só com cliente sem gestor) e o botão final de cada
    formulário ("Criar campanha", "Criar evento", "Salvar dados do cliente", "Criar pasta"…), com
    checagem que cita qualquer `submitLabel` ausente; a checagem da documentação passou a cobrir
    a restauração fora da 8.4, as datas de ponta a ponta, as três caixas do 6.3, a cópia para
    fora cifrada, `ufw enable`, `PasswordAuthentication no`, o `chmod` que alarga a pasta da troca,
    o `admin` do Caddy, o ensaio que apaga os volumes, a volta de versão pelo `git reset --hard`
    (nenhum `git checkout <versão>` no guia) e o `dropdb --if-exists` antes do `createdb
    recjota_teste`; a conta do disco do backup semanal lê os números do guia.
- **Quarta rodada de ajustes do D4b** (verificação independente; cada item com teste que falha
  sem ele — provado com o código de antes — ou checagem da documentação provada por mutação):
  - *O banco que volta duas vezes:* o `posts:before-restore` sobrescrevia, sem conferir, a lista do
    mesmo ponto ainda não aplicada. No laço do guia (as datas da reimportação não batem, recomece
    do zero), a segunda lista saía do banco recém-reimportado — vazia — e o post já publicado
    voltava "Aguardando cliente" com o link valendo. Agora `saveRestoreList` **soma** os ULIDs a uma
    lista do mesmo ponto com `appliedAt` nulo (de qualquer idade; o publicado vence o alterado) e
    diz na saída que somou; lista aplicada (o banco atual já tem a proteção) ou de outro ponto é
    substituída, e a de outro ponto não aplicada é avisada.
  - *O cancelado volta cancelado:* o post que o próprio guard cancelou (ou o `posts:cancel`, com ou
    sem `--ja-publicado`) caía em "alterado" na volta seguinte e virava "Rascunho" — reenviado pela
    equipe, aprovado de novo pelo cliente, em dobro no Instagram. Decisão: no webapp só a CLI leva a
    "Cancelado", e sempre porque o post já está no Instagram; então **cancelado depois do ponto**
    (`status = canceled` com `lock_version` > 0 e, no instante, `updated_at` ≥ ponto) entra no grupo
    do publicado e volta "Cancelado" — também no `posts:laravel-rollback` ("cancelado no sistema
    novo… → no Laravel fica Cancelado"). Cancelado é sempre o alvo mais seguro: preserva a última
    decisão da equipe e nunca publica.
  - *Cliente excluído de vez (LGPD) depois do ponto:* voltava inteiro com o backup (ou com a
    reimportação): posts agendados, conta conectada com o token, as pessoas removidas. Agora o
    `posts:before-restore` guarda também os ULIDs dos clientes com registro `erase` (com
    `client_ulid`, que só o webapp grava) depois do ponto — na importação, todos —, e o
    `posts:after-restore` refaz a exclusão (`reEraseClient`: o mesmo `eraseClient` da tela, com a
    policy e o contexto de sistema) antes do "Pronto". O `posts:laravel-rollback` lista esses
    clientes e o SQL cancela no Laravel os posts deles pelo `client_id`; o guia manda refazer a
    exclusão pela tela do Laravel antes do cron. As cópias de fora (8.3) ficam só 4 semanas.
  - *Pedido antigo que decidia no Laravel:* o SQL do plano de volta levava a "Rascunho" sem mexer
    na versão, e o `ApprovalQueue::decide` do Laravel (que só confere o pedido pendente da versão
    atual) aprovava o rascunho por uma tela aberta antes — "Agendado", e o cron publicava. Agora o
    SQL soma 1 em `current_version` de todo post da lista (menos o publicado), e a conferência exige
    nenhum pedido pendente da versão atual; testado no MariaDB com o esquema e os dados do Laravel.
  - *O worker ligado:* `posts:before-restore`, `posts:after-restore` e `posts:laravel-rollback`
    recusam com o batimento a menos de 20 min, a mesma regra do importador, e dizem a partir de
    quando rodar.
  - *Sem a lista só com o banco perdido:* o `posts:before-restore` termina sempre com "Lista
    guardada"; com o banco atual fora do ar, sem as tabelas ou vazio (servidor novo) ele diz "não há
    como guardar a lista" e o que conferir sem ela — `posts:due --sem-lista` (novo: tudo o que ainda
    pode sair, pela data ou por uma aprovação, inclusive sem data e rascunho), `posts:cancel
    --ja-publicado` e `clients:erase` dos clientes excluídos depois do backup. O `--desde` aceita o
    nome da cópia cifrada (`.gpg`) e diz quando o ponto está no futuro. Na 8.4, uma trava antes do
    `dropdb` exige uma das duas mensagens.
  - *Guia:* o plano de volta (6.14) para o `web` e o `worker` antes do `posts:laravel-rollback`,
    roda o SQL e a trava (com a caixa do web e do worker parados) antes de tirar o Laravel da
    manutenção e refaz as exclusões LGPD antes do cron; o "Recomeçar do zero" diz que, depois da
    limpeza (6.13), é preciso refazer o 6.4 a 6.7; a volta de versão manda seguir o 8.4 inteiro.
    A checagem da documentação passou a cobrir a ordem do plano de volta (lista depois de parar os
    dois, SQL e trava antes do `down`, as caixas), a trava da lista na 8.4 e o "siga sem ela" só com
    a mensagem do banco perdido, as caixas do `posts:due` nas travas da 8.4 e do recomeçar e a do
    banco perdido na 8.4, o 6.13 no recomeçar, "8.4 inteiro" sem "passo N do 8.4" nem `up -d` no
    ramo com migration, o `daemon.json` do 2.5, o prazo das cópias de fora e `docker compose config`
    só com `-q` (sem ele, o compose imprime as senhas do `.env`).
- **Quinta rodada de ajustes do D4b** (verificação independente; cada item com teste que falha
  sem ele — provado com o código de antes — ou checagem da documentação provada por mutação):
  - *O after-restore impossível de pular:* a reimportação do "Recomeçar do zero" terminava com o
    próximo passo de sempre (o 6.11, com `docker compose up -d caddy worker backup`), sem citar o
    `posts:after-restore`, e a trava do 6.11 não o pedia. Agora, em três camadas: (1) o importador
    lê a lista no volume `storage` ao terminar e, com uma lista não aplicada, troca o próximo passo
    por `nextStepAfterReimport` (o `posts:after-restore` com o ponto da lista e o `posts:due`, sem
    a subida do worker); (2) a trava do 6.11 tem a caixa "Se você recomeçou do zero…", com o
    "Pronto" e o `posts:due` sem lista pendente; (3) enquanto há lista não aplicada
    (`pendingRestoreList`, hoje `restoreListState`, em `restore-list.ts`), o despachante e a rede de segurança do motor não
    publicam nada e dizem no log o que rodar ("Publicação suspensa…"), e o `posts:due` recusa
    (código 1) em vez de dizer "o worker pode ser ligado". Quem desistiu de restaurar descarta a
    lista com `posts:before-restore --descartar` (o worker volta a publicar). (A lista ilegível
    não suspendia; desde a sexta rodada suspende, com o caminho de volta dito — abaixo.)
  - *Acessos retirados voltam com o banco:* a lista cobria posts e clientes excluídos, mas não o
    que foi **retirado** depois do ponto — o link de aprovação revogado (o cliente com ele aprovava
    e o post saía), a conta do Instagram desconectada (voltava com o token, e os posts dela
    saíam), a pessoa desativada, o acesso a um cliente removido (para a pessoa do cliente, é o
    "desativar"), o convite revogado, a conexão de nuvem desfeita e as sessões encerradas. Agora o
    `posts:before-restore` guarda também `revoked` (`RevokedAccess`, só ULIDs; o acesso a cliente
    como `pessoa:cliente`): `approval_links` e `invitations` com `revoked_at`, `social_accounts` com
    `deleted_at`, `cloud_connections` `revoked` sem token, `users` inativos e os `member_removed` da
    auditoria (só do webapp) que continuam removidos — desde o ponto (`revoked_at`, `deleted_at`,
    `updated_at` ou `created_at` ≥ a hora do backup). No ponto `importacao`, desde a **marca da
    importação**: o importador grava, na transação dos dados, a linha `laravel_import` de
    `system_heartbeats` (tabela que não vem do Laravel) com a hora em que começou, pelo relógio do
    webapp — o mesmo das revogações que vierem depois; o que o Laravel já tinha retirado fica de
    fora (o `posts:laravel-rollback` diz "Nada a fazer" logo depois da importação), e sem a marca
    conta tudo o que está retirado (retirar de novo não muda nada). O `posts:after-restore`, depois
    dos posts e dos clientes, chama `reapplyRevocations`: numa transação, com a policy de cada tela
    e o contexto de sistema, revoga links e convites, desconecta contas (`deleted_at` e tokens
    nulos, auditado como o "Desconectar") e nuvens, desativa pessoas (auditado; nunca o último
    proprietário ativo — quem o desativou pode nem existir no banco restaurado, e a saída diz que
    ele ficou ativo), remove acessos a cliente (registrado como o "Remover acesso") e apaga **todas**
    as sessões (as do banco restaurado são as da hora do ponto; todos entram de novo). O
    `posts:laravel-rollback` imprime o SQL que faz o mesmo no Laravel (`revoked_at`, `deleted_at` e
    tokens nulos, `status = 'revoked'`, `is_active = 0` — que o `EnsureUserIsActive` confere — e o
    `DELETE` em `client_user`, o único) e a conferência, um `SELECT` só com as partes unidas por
    `UNION ALL`; rodado no MariaDB com o esquema e os dados do Laravel. Limites registrados:
    senhas trocadas depois do ponto voltam como eram e não entram na lista (o guia manda pedir a
    troca de novo); a conexão de nuvem da agência (sem cliente) não tem "Desconectar" e fica de
    fora. (Os papéis mudados entraram na Fase E, abaixo.)
  - *A lista de outro ponto soma:* o `saveRestoreList` substituía a lista não aplicada de outro
    ponto, e a recusa "outro ponto" do after-restore mandava rodar o `posts:before-restore` com o
    `--desde` novo — no banco já restaurado, que guardava uma lista vazia por cima da boa (o backup
    danificado trocado pelo anterior). Agora a lista não aplicada de **qualquer** ponto e idade é
    somada (os três grupos e os acessos): o publicado depois de um ponto também foi depois de
    qualquer ponto anterior, cancelar o que já está no Instagram nunca publica e retirar de novo
    não muda nada. A lista guarda o `--desde` digitado, e a recusa "outro ponto" manda rodar o
    after-restore com o ponto **da lista** (e diz para não rodar o before-restore no banco
    restaurado), avisando que o que mudou entre os dois backups se confere no Instagram.
  - *Postgres parado não é banco perdido:* conexão recusada, nome que não resolve, tempo esgotado e
    servidor subindo ou desligando (`databaseFailure` → `down`) dizem "suba-o e rode de novo",
    sem a frase "não há como guardar a lista" que a trava da 8.4 aceita para seguir sem a lista; só
    o banco que não existe (`3D000`), sem as tabelas (`42P01`) ou vazio (`missing`) a dizem.
  - *Guia e manual:* o 8.4 para o `web` e o `worker` juntos antes da lista (checado), diz o que a
    restauração retira de novo e o que não (papéis e senhas), e ensina o `--descartar`; a caixa do
    banco perdido manda refazer pela tela o que foi retirado; o 6.14 retira os acessos no Laravel
    (os comandos são `UPDATE` e `DELETE`) e baixa o TTL no passo 1 (checado); o "Recomeçar do zero"
    avisa que, no 6.7 refeito depois do 6.11, o `worker` ainda aparece no `ps` (o passo 1 o para);
    o firewall (2.2) não abre outra porta além de 22, 80 e 443 (checado); e a legenda da tabela de
    papéis do MANUAL diz que "—" é "não pode" (o "Agendar para" aparece só de leitura para o
    Criador). A checagem do plano de volta pega qualquer menção a `storage/framework/down` nos
    passos antes do SQL ou da trava, com qualquer verbo e caixa.
- **Sexta rodada de ajustes do D4b** (verificação independente; cada item com teste que falha
  sem ele — provado com o código de antes — ou checagem da documentação provada por mutação):
  - *Nenhuma janela pública antes do after-restore:* a 8.4 e o "Recomeçar do zero" subiam o `web`
    para aplicar as migrations entre o banco restaurado (ou reimportado) e o `posts:after-restore`
    — o link revogado, a pessoa desativada e a conta desconectada valiam de novo nesse intervalo.
    Agora as migrations saem de `docker compose run --rm --no-deps worker node
    /app/worker/dist/migrate.js` (o site continua parado; com o papel de runtime, AUD-03, virou
    `docker compose run --rm --no-deps migrate`, o único serviço com a conexão do dono), o
    after-restore roda, e só depois da
    trava sobem o `web` e o `worker`; a mensagem do importador (o "Recomeçar do zero" e as
    migrations que faltam) diz o mesmo. A checagem da documentação recusa qualquer subida do site
    (`up`/`start`/`restart` de `web` ou `caddy`, ou `up` sem serviço) entre o `dropdb` e a trava e
    exige o `migrate.js` entre o `createdb`/`psql` e o after-restore.
  - *O entrypoint não intercepta a manutenção:* o `docker/entrypoint.sh` rodava o `--wait-only`
    (esperar o banco até o prazo) antes de **qualquer** comando, e o `posts:before-restore` com o
    banco perdido esperava e saía com "Esperando o banco…" em vez de "não há como guardar a
    lista" — a mensagem que a trava da 8.4 aceita. Agora só `node server.js` e `node worker.js`
    esperam; o teste roda o `entrypoint.sh` de verdade contra o bundle.
  - *O convite aceito volta:* o convite enviado antes do ponto e aceito depois (a conta criada
    sai com o banco) voltava válido, e quem o tinha (às vezes a pessoa desativada depois) entrava
    de novo. Agora `RevokedAccess` tem `acceptedInvitations` (aceitos desde o ponto e não
    revogados): o after-restore revoga o convite e diz para convidar de novo quem ainda deve
    entrar; o `posts:laravel-rollback` inclui esses convites no `UPDATE invitations`. O
    after-restore conta e diz quantos itens da lista não existem no banco restaurado (criados
    depois do ponto: nada a retirar neles).
  - *A lista pendente não vence e a ilegível fecha:* a lista não aplicada valia 24 h; depois
    disso o after-restore a tratava como inexistente e o despachante voltava a publicar sem que
    ela fosse aplicada. Agora a lista pendente vale com qualquer idade (só a já aplicada vence em
    24 h, e de outro ponto conta como nenhuma). A lista ilegível (JSON danificado, formato
    errado, erro de leitura que não seja "não existe") **suspende** a publicação
    (`restoreListState` → `invalid`; o despachante e a rede de segurança dizem
    `restoreInvalidMessage`), o `posts:due` recusa (com `--sem-lista` roda e lembra de descartar),
    o before-restore recusa e o `--descartar` a remove — a mensagem manda descartar se o banco
    não voltou, ou seguir a última caixa da trava da 8.4 se voltou, sem mandar rodar o
    before-restore no banco restaurado.
  - *Suspensão visível:* com a lista pendente ou ilegível, Configurações → Saúde do sistema
    (owner e admin) mostra antes de tudo o aviso vermelho "A publicação está suspensa: nenhum post
    sai pelo worker." com o comando a rodar (o after-restore com o ponto da lista, ou o
    `posts:due`), e o `/api/health` responde 503 com `publishing` "suspensa" (seção 29). O DEPLOY
    cita a causa no 6.12 e na linha "Posts agendados não saem" da seção 12; a caixa do 6.11
    confere sempre o `posts:due` (sem o "depois de o worker já ter ligado").
  - *O storage restaurado não troca a lista:* o `tar` da 8.2 levava a pasta `manutencao` e o da
    8.5 a devolvia — a lista pendente trocada pela da cópia (ou apagada) e a suspensão caía antes
    do after-restore. Os dois agora usam o GNU tar da imagem `postgres:16` (o do busybox do
    `alpine` não tem `--exclude`) com `--exclude=./manutencao`, e a 8.5 diz que, junto com a 8.4,
    vem antes do passo 1 dela ou depois da trava, nunca no meio (checado).
  - *O último proprietário no Laravel:* o SQL do plano de volta desativava no Laravel todas as
    pessoas da lista, inclusive o último proprietário ativo de lá (o passo 6 do plano precisa de
    um). Agora o `UPDATE users` e a conferência poupam o proprietário (papel `owner` do spatie,
    em `model_has_roles`) quando nenhum outro ativo fica de fora da lista, e a CLI avisa quantos
    proprietários estão entre as pessoas desativadas; testado no MariaDB.
  - *Textos:* a CLI manda desativar "pela tela (Configurações › "Usuários da agência")", o rótulo
    que existe. A checagem do plano de volta pega o arquivo `down` com a pasta em trecho separado
    ou sem a pasta ("remova o arquivo down"); a da ordem da troca exige a trava do 6.11 dentro da
    própria subseção, antes do primeiro start do worker; a da trava do 6.11, o "não diz `Há uma
    lista…`" antes do after-restore.
- **Paridade:** as notas que mandavam trabalho para o D4b passaram a citar o teste da
  documentação (CLIENTES-178, 187, 273, 274 e MIDIA-060, já [x]; POSTS-350 virou [x]) ou foram
  para o roteiro do dia da troca (METRICAS-222 e 300). A checagem 7 da consistência recusa
  trabalho mandado para a Fase D (terminada) — seta (`→`, `->`, `=>`) ou "fica/vai/passa para (pra)"
  a Fase D, a um passo D ou a um "D4b" solto, e item [ ] que cita a Fase D sem dizer o destino
  ou que não se aplica — e a checagem 8, item [ ] sem nota: os 205 itens abertos que
  estavam sem nota ganharam uma — 195 de triagem para a revisão (sem teste que os cite nem conferência
  item a item), 9 da ponte `media-tmp` "não se aplica" e APROVACAO-184 com o roteiro do e-mail.

- **Fase E (revisão), proteção ao voltar o banco** — cada item com teste que falha sem ele
  (provado com o código de antes) ou checagem da documentação provada por mutação no DEPLOY.md
  real:
  - *Papel mudado depois do ponto:* o `posts:before-restore` lia da auditoria só o
    `member_removed`, e o papel rebaixado (o gestor que virou criador, o admin que virou gestor)
    voltava com o banco, com o acesso maior. Agora `RevokedAccess.roleChanges` guarda, por pessoa,
    o papel de antes do primeiro `role_changed` desde o ponto e o de depois do último
    (`ULID:de:para`, `mergeRoleChanges`; ida e volta ao mesmo papel some). O after-restore, com a
    trava consultiva do último proprietário (a do "Mudar papel" e do "Desativar") pega antes de
    tudo, **reaplica só os rebaixamentos** (`isRoleDemotion`: mesmo tipo de usuário e papel menor;
    `users.role`, `client_user.role`, revoga os links do e-mail de quem deixa de ser
    `client_admin` e audita `role_changed` sem autor) e **imprime** o que não reaplica: a promoção
    (o banco devolve o papel menor; refazer pela tela, se ainda vale) e o rebaixamento do último
    proprietário ativo (nunca é feito). O before-restore lista cada mudança e, no resumo dos
    acessos retirados ("O posts:after-restore os retira de novo"), conta só os rebaixamentos
    (`papel(is) rebaixado(s)`, `revokedAccessCounts`/`roleChangeCounts`): a promoção aparece à
    parte, "papel(is) promovido(s) a refazer pela tela" na linha da lista guardada, porque o
    after-restore não a reaplica (antes ela entrava como acesso retirado que ele "retira de
    novo"; teste "papel mudado depois do backup (E1, §32): …" e, no unitário, "somar listas
    guarda uma mudança por pessoa…"); o
    `posts:laravel-rollback` imprime o SQL que rebaixa no Laravel também — `DELETE`/`INSERT` em
    `model_has_roles` (o spatie, papel por pessoa; o Laravel não muda papel pela tela) e `UPDATE
    client_user`, com a guarda do último proprietário numa tabela derivada (o MySQL não lê a tabela
    que altera, erro 1093) — e a conferência devolve quem ainda está com o papel antigo; a
    promoção ele só lista (no Laravel a pessoa continua com o papel menor). Testes:
    `tests/integration/cli/restore-guard.test.ts` ("papel mudado depois do backup (E1, §32): …" e
    "o último proprietário ativo nunca perde o papel no after-restore: …"),
    `tests/integration/import/restore-guard-laravel.test.ts` ("papéis mudados no sistema novo (E1,
    §32): …", no MariaDB) e `tests/unit/publishing/restore-guard-rules.test.ts`.
  - *Ordem das travas do after-restore:* ver seção 21 (decisão final da Fase E);
    `tests/integration/cli/restore-guard-lock-order.test.ts`.
  - *Sem a lista (banco antigo perdido):* o `WITHOUT_LIST` da CLI, a `restoreInvalidMessage` e a
    última caixa da trava da 8.4 não falavam das sessões nem dos convites aceitos depois do backup.
    Agora mandam encerrar todas as sessões com o comando novo `cli sessions:end-all`
    (`endAllSessions`; as do banco restaurado são as da hora do backup, e a de quem saiu ou foi
    desativado depois voltaria a valer; rodar de novo encerra só as abertas desde então) e revogar
    em "Convites pendentes" os convites aceitos depois do backup (voltam pendentes, com o link do
    e-mail valendo), além de rebaixar de novo os papéis. Testes:
    `tests/integration/cli/cli.test.ts` ("sessions:end-all encerra todas as sessões — equipe e
    clientes, …") e a caixa do banco perdido na checagem da 8.4.
  - *Recomeçar do zero:* o `migrate.js` num banco vazio imprime o link de primeiro acesso; o passo
    2 do 6.9 manda ignorá-lo (um proprietário criado por ele faria o importador recusar o banco
    com dados), e a checagem do recomeçar exige isso.
  - *Checagens da documentação endurecidas:* no 6.14, a saída da manutenção por paráfrase antes
    do SQL ("tire do modo de manutenção", "desfaça o 6.3", `php artisan up`, o `` `down` ``
    sozinho) e a regra invertida (tirar "antes do passo 3", o SQL "depois de tirar", a trava que
    manda tirar "sem conferir") são pegas; o 6.12 e a linha "Posts agendados não saem" da seção 12
    precisam citar o aviso "A publicação está suspensa" (o título lido de `SYSTEM_HEALTH_TEXT`) e
    o `posts:due`; na 8.5, nenhum `up`/`start` do `web` ou do `worker` entre o `stop` e o `tar`.
    Cada uma provada por mutação no DEPLOY.md real (a checagem da base deixava passar). Na 8.4,
    a frase que põe os papéis mudados fora da lista ("Papéis mudados … não entram na lista",
    "ficam fora da lista") é citada: eles entram nela (o after-restore rebaixa de novo o
    rebaixado e mostra o promovido); só as senhas trocadas ficam de fora (teste "restauração
    (8.4): dizer que os papéis mudados depois do backup ficam fora da lista … é citado; só as
    senhas ficam de fora").

- **Fase E, passo E3 (revisão geral) — a troca e a operação** — cada item com teste que falha sem
  ele (provado com o código de antes) ou checagem da documentação provada por mutação:
  - *A fila do Laravel não se perde* (TROCA-FILA-LARAVEL-PERDIDA): o 6.3 ficou na ordem esvaziar a
    fila (`/manutencao` › "Processar a fila agora") → criar o `storage/framework/down` → apagar o
    cron, e a trava tem quatro caixas, a nova exigindo `SELECT COUNT(*) FROM jobs;` dando `0` (se
    não der: apagar o `down`, esperar um minuto, processar de novo e recriar o `down`). O
    importador relata o que ficou na fila (seção 31).
  - *O Criador de conteúdo depois da troca* (TROCA-CRIADOR-PERDE-AGENDAR-E-ENVIAR): o MANUAL (fim
    da seção 2, "O que muda para a equipe depois da troca"), o 6.1 (combinar quem passa a Gestor de
    contas) e o 6.2 (o aviso à equipe) dizem que o Criador deixa de usar "Agendar para" e "Enviar
    para aprovação".
  - *O papel promovido se refaz na tela certa* (E1-RESTORE-PAPEL-CLIENTE-TELA): o after-restore
    (`roleScreen`) manda a equipe a Configurações › "Usuários da agência" e a pessoa do cliente à
    página do cliente › "Pessoas com acesso" › "Mudar papel"; o 6.9 e a 8.4 dizem o mesmo.
  - *A promessa ao proprietário rebaixado* (E1-BEFORE-RESTORE-PROMESSA-DONO): o before-restore
    promete o rebaixamento só "se outro proprietário continuar ativo no banco restaurado" (como o
    SQL do Laravel); se não, manda mudar pela tela depois.
  - *Operação* (seção 12): o preload do `requestTimeout`, o `stop_grace_period` do `web`, as aspas
    simples no `.env` e a linha fatal do `migrate.js` com o `.env` inválido.
  Testes: `tests/unit/docs/implantacao-manual.test.ts` ("a troca esvazia a fila do Laravel antes
  de parar (o down antes de apagar o cron, a trava com a tabela jobs vazia) e avisa a equipe do que
  muda para o Criador de conteúdo (6.1, 6.2 e o MANUAL)" e "o papel promovido se refaz na tela
  certa (equipe ou página do cliente), web e worker têm encerramento gracioso, o $ do .env vai
  entre aspas simples e o .env inválido aparece como Restarting com a linha fatal") e
  `tests/integration/cli/restore-guard.test.ts` ("papel de pessoa do cliente promovido depois do
  backup (Visualizador → Aprovador): …" e "dois proprietários rebaixados depois do backup: …").

- **Fase E, passo E3 (revisão geral) — o registro da paridade**: uma convenção só para [x] e [ ]
  (abaixo, "Marcação final"), com as notas das oito listas revistas por ela — os itens que
  descrevem um defeito ou uma falta do Laravel que o webapp conserta ficaram [x], com o teste
  (MIDIA-031, MIDIA-037, MIDIA-242, MIDIA-342, CLIENTES-165, CLIENTES-283, TELAS-383, TELAS-385,
  TELAS-393, TELAS-400, TELAS-415, TELAS-427, APROVACAO-290), os que o webapp faz com uma
  diferença registrada também, com o teste citado (AUTH-006, AUTH-147, MIDIA-020, MIDIA-126,
  MIDIA-219, TELAS-038, TELAS-045, TELAS-046, TELAS-079), o 503 do Caddy ficou [x] nas duas
  listas (TELAS-194, CLIENTES-114) e os 43 [ ] que sobraram têm a forma final; as citações de teste
  foram conferidas contra os títulos dos arquivos e as abreviadas com "…" escritas por inteiro;
  as adaptações que deixavam algo "a decidir" dizem o que foi decidido. Checagens 8, 9, 11, 12 e
  13 de `tests/unit/docs/paridade-consistencia.test.ts`, cada uma provada por mutação (título
  renomeado no e2e, citação abreviada, divergência sem teste, "o item fica aberto", "não se
  aplica." sem motivo, divergência sem §N, "fica para o E3", "pendente (E3)", marca diferente
  entre listas, adaptação "a decidir"). Testes novos dos itens marcados: `tests/unit/ui/theme-css.test.tsx`
  ("base igual à do app.css do Laravel: …" e ".card, .badge, .btn-primary, …"; TELAS-045,
  TELAS-046), `tests/integration/posts/pages.test.ts` ("a conversa preserva as quebras de linha
  do comentário, como a legenda (TELAS-383)") e o e2e da biblioteca que muda o "Tipo" na página 2
  (MIDIA-031).

- **Fase E, passo E3 — ajustes da verificação (rodada 1):**
  - *e2e das duas abas exportando (E2E-LGPD-DUAS-ABAS-CORRIDA):* a causa era o teste, não o
    servidor. O `click()` do Playwright espera a navegação que começa durante a ação; com a
    pré-checagem rápida, o envio nativo da segunda aba começava ainda dentro do clique e ficava
    segurado pela rota até as duas chegarem — mas o teste só soltava depois de o clique voltar:
    trava até estourar o tempo, com a vez das exportações presa (os outros testes de LGPD
    esperavam a vez e estouravam 30 s). Regra: nunca esperar a ação cuja navegação está segura
    por `page.route` antes de soltar; espera-se o pedido chegar à rota (`expect.poll`), solta-se,
    e só então os cliques. A vez das exportações (`oneExportAtATime`) agora só é devolvida com o
    .zip inteiro no disco (`download.path()`): nenhum stream de outro teste corre junto. Prova
    numa sonda com a pré-checagem respondida na hora (o envio sempre dentro do clique): a forma
    antiga travou 6 de 6, a nova passou 6 de 6; `lgpd.spec.ts` com `--repeat-each=8
    --workers=4`: 64 de 64.
  - *Limites por pessoa no e2e (E2E-CLIENTES-COTA-CONVITE):* os testes que convidam
    (`clientes.spec.ts` e o TELAS-400 de `acesso.spec.ts`) e os que exportam (`lgpd.spec.ts`)
    entram com um proprietário só do teste (`ownerOfTest` em `tests/e2e/planning-helpers.ts`): o
    limite de 30 convites por hora é por pessoa e o owner do seed o esgotava nas repetições.
  - *E-mails do cliente na fila:* o marcador `clientUlid` (seção 30, "E-mails do cliente na
    fila"); o §29 deixou de dizer que os jobs falhados de cliente excluído "só têm ids".
  - *Marcação:* TELAS-188 e CLIENTES-108 passaram a [x] apontando para AUTH-128 (e CLIENTES-108
    para CLIENTES-113), pelo critério da "Marcação final" abaixo.

- **Fase E, passo E4 — últimos menores da verificação final:**
  - *Avisos no aparelho de cliente excluído (LGPD-PUSH-FALHO-REENVIADO):* a exclusão tira do Redis
    todo job que guarda dado do cliente além de ids — além dos e-mails, o `send-push` (com o
    marcador `clientUlid`), o `request-password-reset` da pessoa removida e o
    `process-instagram-webhook` das contas dele —, e o worker descarta o aviso de post ou cliente
    que sumiu (seção 30; a lista por tipo de job na seção 29, "Contratos para a D3b/D4").
  - *"Desativar" com a página desatualizada (TOGGLE-ATIVO-SEM-ESTADO-ESPERADO):* o pedido leva o
    estado pretendido e não inverte o que encontra (seção 16, AUTH-046); o e2e usa um alvo criado
    pelo próprio teste (`agencyMemberOfTest`) em vez do alvo fixo por projeto, que se atropelava
    com `--repeat-each` e vários workers.

- **Fase E, passo E5 — os quatro menores da verificação do E4:**
  - *O que sobrava do cliente excluído no Redis (LGPD-RESTO-NA-FILA):* a limpeza da exclusão tira
    também os jobs concluídos (`PURGEABLE_STATES` com `completed`); o job em andamento, que não
    sai, é descartado pelo worker e reduzido aos ids (`scrubJobData`) — o aviso no aparelho como
    no E4 e, agora, o e-mail cujo marcador aponta para cliente que não existe mais (o arquivado
    continua recebendo); o que ainda pode restar e por quanto tempo está na seção 30 ("O que sai
    do Redis…").
  - *Log da exclusão com o Redis fora (LOG-REDIS-FORA-TEXTO):* a linha única diz tudo o que ficou
    (e-mails, pedidos de nova senha, avisos no aparelho e eventos do Instagram), o que acontece
    com isso e o que fazer (`ERASE_QUEUES_UNREACHABLE_MESSAGE`, seção 30).
  - *Evento do Instagram depois da exclusão (WEBHOOK-DEPOIS-DA-EXCLUSAO):* decisão registrada na
    seção 30 (registrado como o de conta desconhecida, como no Laravel; como fazer a Meta parar),
    com remissão na seção 24 ("Webhook"); o código do webhook não mudou.
  - *Aviso do topo fora da tela depois do diálogo (CONFIG-AVISO-FORA-DA-TELA-390):* o
    `ConfirmButton` devolve o foco ao gatilho sem rolar a página (seção 15, "O que some leva o
    foco a um alvo previsível").

- **Fase E, passo E6 — o acabamento final (os sete menores da verificação do E5):**
  - *Registro de eventos do BullMQ (LGPD-RESTO-STREAM-EVENTOS):* a exclusão apaga, depois da
    limpeza dos jobs, o stream de eventos inteiro das filas `mail`, `push` e `default`
    (`clearQueueEvents`, `DEL` da chave, não o `trimEvents` aproximado), onde o motivo da falha
    do SMTP guardava o endereço recusado; o BullMQ o recria no próximo evento (seção 30, "O que
    sai do Redis…", com o AOF).
  - *Resultado das rotinas (LGPD-RESTO-RETURNVALUE):* nada lê o resultado de
    `refresh-social-tokens`, `refresh-cloud-tokens` e `send-monthly-reports`, que guarda nome de
    cliente, @ de conta ou o e-mail da conta da nuvem; a exclusão tira os concluídos delas (seção
    30; a §30 dizia "o nome da conexão", mas o texto guardado é o e-mail da conta).
  - *Forma descartada do `send-mail` (SEND-MAIL-DISCARDED-SEM-TESTE):* o "Tentar de novo" no
    e-mail falho já reduzido aos ids roda no worker e termina `{ sent: 0, skipped: 'gone' }`
    (`tests/integration/mail/mail.test.ts`).
  - *Textos (ARQ-30-E3-CORRIDA-DESATUALIZADA, TITULO-TESTE-WEBHOOK-24H,
    LOG-REDIS-FORA-POR-FILA):* a §30 diz que o e-mail enfileirado depois da limpeza é descartado
    pelo worker (o que fica é o já em entrega, do PENDENCIAS); o teste dos concluídos diz que o
    evento do Instagram entra por defesa (o do webhook sai do Redis ao terminar); a linha do log
    de uma fila que falha no meio da limpeza segue o molde da linha da conexão fora
    (`ERASE_QUEUE_FAILED_MESSAGES`).
  - *Foco na recusa com o botão fora da área visível (CONFIG-AVISO-FOCO-FORA-DA-VIEWPORT):* o
    comportamento fica (o foco no botão que a pessoa escolheu, nunca no `<body>`; o aviso é
    anunciado pela região viva); a redação da seção 15 e o título do e2e dizem que o botão
    continua na página, fora da área visível, e levar o foco ao aviso nesse caso ficou no
    PENDENCIAS ("Melhorias depois da troca").

- **Fase E, passo E6, rodada 1 — o que a verificação do E6 achou na limpeza do Redis:**
  - *Coleta de métricas (LGPD-RESTO-METRICS):* a limpeza olha também a fila `metrics`: o
    concluído da coleta diária (`dispatch-account-metrics`, com o @ das contas) sai, e o registro
    de eventos dela é esvaziado; `ROUTINES_WITH_CLIENT_TEXT` virou um mapa fila → rotinas, e um
    teste lê `src/worker/processors.ts` para conferir que toda rotina que devolve linhas está no
    mapa (seção 29, "Contratos para a D3b/D4"; seção 30).
  - *Rotina em voo (LGPD-ROTINA-EM-VOO):* a rotina que rodava quando a exclusão confirmou guarda o
    resultado sem as linhas (`withoutLinesIfClientErased`, pela linha `erase` da auditoria desde
    uma hora antes do início; erra só para o lado seguro), e a linha do cliente pulado no envio do
    dia 1 leva só o id. Decisão: não tirar as linhas do resultado de toda execução, porque elas são
    a adaptação 4 (a saída do comando do Laravel; INSTAGRAM-159, METRICAS-095).
  - *Caches (LGPD-RESTO-CACHE):* o resumo de métricas (5 min) e a situação das importações da
    nuvem (1 h) do cliente saem na exclusão (`deleteRedisKeys`, `SCAN` + `DEL`); o que ainda pode
    restar (o cache gravado por uma página em andamento, o aviso de leitura única do OAuth) está
    na lista da seção 30.
  - *Alerta de tokens vencendo (LGPD-ALERTA-TOKENS, achado nesta rodada):* o alerta do batimento
    cita "{@conta} ({cliente})" e ficava na notificação dos owners (sem retenção) e no e-mail; ele
    passou a levar os ULIDs dos clientes, a exclusão apaga a notificação e o e-mail que citam o
    cliente e solta a trava de 12 h do alerta, para o batimento seguinte avisar das contas que
    ficaram (a seção 30 dizia que o alerta do sistema não falava de cliente).
  - *Linha do log quando só o registro de eventos falha (LOG-REDIS-FORA-POR-FILA):* passo dos jobs
    e corte do registro de eventos têm `try` separados; quando só o corte falha, a linha diz que os
    jobs saíram (`eraseQueueEventsFailedMessage`) e o resumo os conta.
  - *e2e da recusa (CONFIG-AVISO-FOCO-FORA-DA-VIEWPORT-TITULO):* o teste confere que o botão está
    fora da área visível depois da recusa (`not.toBeInViewport`), como o título e a seção 15
    dizem.

- **Fase E, passo E6, rodada 2 — o alerta de tokens vencendo e o contrato das rotinas:**
  - *Notificação importada do Laravel (LGPD-ALERTA-TOKENS-IMPORTADO):* decisão: a exclusão
    reconhece pelo texto ("(nome)" ou "@conta (" de uma conta do cliente) a notificação
    `tokens_vencendo` sem `client_ulids` — a do Laravel, que o importador copia como está —, em vez
    de o importador calcular os ULIDs: o texto do dia da exclusão (nome e contas de hoje) pega
    também o alerta de um cliente arquivado na época ("sem cliente", com o @), e o importador
    continua copiando a tabela sem regra própria (seção 31). O alerta do webapp com uma conta de
    cliente arquivado passou a levar o ULID dele (seção 30).
  - *Batimento em voo (LGPD-ALERTA-TOKENS-EM-VOO):* a transação do alerta confere os clientes
    citados com `FOR KEY SHARE` antes da trava e não sai (`stale`) se um deles sumiu; o batimento
    seguinte (5 min) avisa das contas que ficaram. Decisão: não refazer o alerta na mesma
    execução (a corrida é de milissegundos e rara; refazer pedia reler as contas dentro da
    transação do alerta).
  - *E-mail do alerta (LGPD-ALERTA-EMAIL-NAO-DESCARTADO):* o worker descarta o `system-alert` cujo
    `data.clientUlids` cita cliente que não existe mais. A exclusão já solta a trava quando apaga
    a notificação do alerta (o e-mail só sai da transação que gravou a notificação, e a exclusão
    que chega depois a vê), então o descarte não mexe na trava.
  - *Trava (LGPD-ALERTA-TRAVA-DUPLICA):* a notificação do alerta grava `created_at` = o instante
    do valor da trava; a exclusão só solta a trava cujo instante é o de um alerta que citava o
    cliente.
  - *Contrato das rotinas (CONTRATO-ROTINAS-HEURISTICA):* toda rotina agendada está em
    `ROUTINES_WITH_CLIENT_TEXT` ou na lista das que só guardam contagens (no teste), e o teste
    roda estas com um cliente marcado; a procura pela palavra `lines` deixava o batimento de fora.
  - *Nota de INSTAGRAM-157 (INSTAGRAM-157-NOTA-RESULTADO):* o resultado do `dispatch-due-posts` só
    leva as contagens; as linhas "#{id} despachado ({@conta}, v{n})" vão só para o log (o
    @ não fica no Redis, e a rotina não precisa do `withoutLinesIfClientErased`).
  - *e2e da lista de restauração (E2E-SAUDE-LISTA-RESTAURACAO-CORRIDA):* a conferência "sem aviso"
    depois de apagar a lista é feita dentro da mesma trava que grava o arquivo (a outra instância
    do spec o gravava de novo no meio).
  - *Foco depois do diálogo da exclusão (achado no `npm run e2e` desta rodada):* o Radix chama o
    `onCloseAutoFocus` num `setTimeout`, depois de o `closeDialog` já ter devolvido o foco (seção
    15); ele levava o foco de volta ao campo mesmo quando, nesse intervalo, a pessoa já o tinha
    posto em outro lugar (o botão "Excluindo…"). Agora ele só devolve o foco se ele se perdeu (no
    `<body>`), como o resto do webapp (`tests/e2e/lgpd.spec.ts`, o fechamento e a troca de foco na
    mesma tarefa).

### O que ficou para o dia da troca

O roteiro da seção 11 do DEPLOY.md, que só se faz com as contas reais no dia da troca (a
permissão de métricas — os quatro escopos e o Advanced Access de
`instagram_business_manage_insights` — e o `period=day`, código 10, publicação real por `/m/` e a contingência com
`file_server` + `forward_auth` se a Meta não baixar, webhook, Picker e OneDrive, push num celular,
e-mail com SPF/DKIM, PDF mensal). A triagem final da paridade foi feita no passo E2 da revisão:
nenhuma nota manda mais trabalho para fase nenhuma — seta ou "fica para" apontando para uma fase
(A a E) ou um passo, "fica para a revisão" sem fase ou a nota de triagem ("ainda sem teste do
webapp que cite este item…") são recusadas pela checagem 9 de
`tests/unit/docs/paridade-consistencia.test.ts` (a 7 só cuida da Fase D); o que só se confere
com as contas reais diz "→ conferir no dia da troca (DEPLOY.md, roteiro 11.x)".

**Marcação final ([x] ou [ ]) — uma convenção para todas as listas (revista no passo E3).** [x]
quando o webapp faz o que o item descreve e um teste prova o que ele faz: o mesmo; o mesmo com uma
diferença de forma, texto ou mecanismo, ou com um acréscimo, que a nota registra como divergência
(a página 500 com o "Tentar de novo" a mais, TELAS-193 e CLIENTES-113; o 503 que o Caddy mostra,
com o "o que aconteceu" cobrindo também o reinício, TELAS-194 e CLIENTES-114); ou o conserto de um
defeito ou de uma falta do Laravel que o item aponta (o tipo que volta à página 1, MIDIA-031; o
detalhe da mídia, MIDIA-342; o estado pendente dos botões, TELAS-400; as quebras de linha da
conversa, TELAS-383). Toda nota de divergência de item [x] cita o teste do que o webapp faz — o
arquivo e o título exato — e nenhuma nota de item [x] diz que ele fica aberto (checagem 12). Fica
[ ] quando a peça que o item descreve não existe no webapp, e a nota diz por quê numa destas três
formas (checagem 8): por decisão — a divergência ou a decisão com a §N, o que existe no lugar e o
teste disso: sem a página 429 (TELAS-192, AUTH-130, CLIENTES-112), sem a página "Sem conexão com o
banco" (TELAS-195, TELAS-402, CLIENTES-115), sem o layout de erro autossuficiente (TELAS-031,
CLIENTES-166), sem o "Detalhe" com a mensagem própria da exceção no 403 (AUTH-128), sem o
`client_id` preenchido pelo cliente ativo (AUTH-082);
porque não se aplica, com o motivo (a ponte de mídia por cópia, MIDIA-115 a MIDIA-120; o 419,
TELAS-191 e CLIENTES-111; o `reset()` do contexto, AUTH-078); ou porque só se confere com as
contas reais, "→ conferir no dia da troca (DEPLOY.md, roteiro 11.x)" (MIDIA-370).
Quando só uma parte de um item diverge e essa parte é outro item, o item fica [x] e a nota aponta
o outro: o molde das páginas de erro (TELAS-188 e CLIENTES-108, [x] como AUTH-131) e o 403
(TELAS-189) apontam para AUTH-128, a única peça ausente (nenhuma página de erro recebe a mensagem
própria de uma exceção), e CLIENTES-108 também para CLIENTES-113 (o "Detalhe" com o código do
registro no 500). O critério: a peça ausente por decisão que é o assunto inteiro de outro item
fica [ ] só nesse outro item; o item que a contém junto com o que existe fica [x] e aponta para
ele. Antes do ajuste do E3, TELAS-188 e CLIENTES-108 ficavam [ ] pelo "Detalhe", enquanto
TELAS-108 ficava [x] sem a caixa "Manter conectado" — que não é peça ausente, e sim diferença de
mecanismo com o mesmo efeito (toda sessão dura 30 dias sem uso), [x] em todos os itens que a
descrevem (AUTH-002, AUTH-179, AUTH-323). O mesmo comportamento do Laravel tem a mesma marca em todas as
listas: itens de listas diferentes com a mesma fonte não ficam um [x] e outro [ ] (checagem 10 do
mesmo teste; foi ela que achou o layout do link mágico [x] em APROVACAO-108 e [ ] em TELAS-029,
hoje os dois [x] — o logo de 36 px e o retorno junto do formulário são diferenças de forma, §21).
Nenhuma nota manda trabalho para um passo, nem sem "Fase" e sem seta ("fica para o E3", "a
resolver no passo E3", "vai para a etapa E3", "pendente (E3)"): a checagem 9 recusa.

**Citação de teste nas notas.** Uma nota cita um teste pelo arquivo (o caminho a partir da raiz
do webapp, como `tests/e2e/biblioteca.spec.ts`, ou só o nome, como `biblioteca.spec.ts`) e pelo
título exato do `it`/`test`/`describe` entre aspas, sem abreviar com "…"; vários títulos do mesmo
arquivo vêm em seguida, separados por ";", "," ou "e". A checagem 11 lê os títulos de cada arquivo
de `tests/` (com os `%s` e `$var` do `it.each` e os `${…}` de título montado valendo qualquer
texto) e recusa o arquivo que não existe e o título que não está nele, depois de igualar as aspas
(retas, curvas e escapadas valem o mesmo): renomear um teste quebra a nota que o cita até que ela
seja corrigida.

**Adaptações "a decidir".** Uma adaptação (seção "Adaptações para a VPS" de cada lista) que
deixava algo "a decidir", "a definir" ou para "decidir" diz, na mesma adaptação, o que foi
decidido ("Decidido (§N): …"); a checagem 13 recusa a que não diz (as que diziam "a decidir"
ganharam a decisão no passo E3, entre elas a 17 de telas.md, TELAS-389).

### Fase 2 (galerias) no DEPLOY e no MANUAL

- **DEPLOY.md:** seção 1 (disco: o tamanho de uma sessão com as editadas, as
  prévias e o .zip, e a reserva de 5 GiB que o .zip exige), seção 7 (o regex do
  log do Caddy com `galeria` e como conferir que o caminho do link não chega ao
  log), seção 8.4 (o que a guarda de restauração refaz nas galerias: links
  desativados, reemitidos ou com PIN trocado depois do backup voltam a ficar
  desativados, e as galerias encerradas depois do backup voltam a encerrar; o
  `posts:laravel-rollback` avisa que as galerias saem do ar), seção 8.3/10.5
  (retenção: prévias 90 dias depois de encerrada, .zip 7 dias, trilha 365/90
  dias; a linha "Espaço em disco" da Saúde e o alerta de 90%) e a tabela de
  problemas (prévia presa → "Tentar de novo" em "Jobs falhados"; .zip sem
  espaço).
- **MANUAL.md:** a seção 17 "Galerias de fotos" (agência e cliente, com os
  rótulos exatos), a "Fotos" do portal na seção 16 e o que fazer quando a prévia
  não fica pronta ou o cliente não consegue entrar, na seção 18 ("Quando algo dá
  errado", que era a 17). O teste de rótulos (`labelProblems` e
  `submitLabelProblems` de `tests/unit/docs/implantacao-manual.test.ts`) já
  cobria as telas novas: todo `submitLabel` das galerias aparece entre aspas no
  manual, e todo texto entre aspas existe no código.

### Fase 3 (comercial) no DEPLOY e no MANUAL

- **DEPLOY.md:** passo 2.6 (relógio sincronizado por NTP com `timedatectl`: a hora da assinatura
  e do aceite é a do Postgres, que segue o relógio da VPS), variável `MAIL_FROM` e passo 11.8 (SPF,
  DKIM e DMARC do remetente: o código de 6 números chega por e-mail, e no spam ele não serve),
  seção 7 (o regex do log do Caddy com `orcamento`, `contrato` e `verificar`) e seção 8.4 (o que a
  guarda refaz no comercial: numeração, links revogados, documentos marcados para conferência).
- **MANUAL.md:** a seção 19 "Comercial" (catálogo, contatos, configurações, orçamento, aceite,
  contrato, assinatura, verificação e portal, com os rótulos exatos), a linha da tabela de papéis,
  o bloco do painel inicial (seção 3), "Contratos" no portal (seção 16), a linha "Documentos
  comerciais" da Saúde (seção 14), o aviso da exclusão LGPD (seção 15) e o que fazer quando o
  código não chega ou o link não abre (seção 18). O teste de rótulos cobre as telas novas.

### Fase 4 (financeiro) no DEPLOY e no MANUAL

- **DEPLOY.md:** os três comandos novos na tabela da seção 10 (`finance:daily`, `finance:check`,
  `finance:export`); o passo 6.14 (antes de voltar ao Laravel, exportar os títulos e os
  movimentos com `finance:export` e só então rodar o `posts:laravel-rollback
  --aceito-perder-financeiro`, porque o Laravel não tem financeiro); a seção 8.4 (o que a guarda
  refaz no financeiro: recebimentos registrados, títulos criados e estornos depois do backup,
  links de cobrança desativados e lembretes adiados por 7 dias); o backup dos arquivos inclui
  `agencia/` (comprovantes do a pagar em `agencia/financeiro/<AAAA>/` e as cópias das notas de
  cliente excluído em `agencia/financeiro/<AAAA>/notas/`); a seção 7 já tinha `pagar` no regex
  do Caddy (passo C14).
- **MANUAL.md:** a seção 20 "Financeiro" (resumo, a receber, a pagar, lançamento, título,
  recebimento, cobrança, fee mensal, notas, fluxo, margem, exportar, configurações, seção do
  cliente e o que o gestor vê, com os rótulos exatos), as linhas da tabela de papéis, o bloco
  "Financeiro hoje" do painel (seção 3), o cartão e as linhas da Saúde (seção 14), o aviso da
  retenção fiscal na exclusão (seção 15), "Pagamentos" no portal e a página de cobrança por link
  (seção 16) e as linhas da tabela "Quando algo dá errado" (seção 18). O teste de rótulos cobre as
  telas novas.

## 33. Identidade visual RecJota e página inicial pública

O sistema deixa o visual herdado do Laravel (índigo + slate, fonte do sistema, TELAS-044 e
TELAS-213) e passa a seguir o brand book da RecJota (v1.0, 2026): "estúdio de produção
encontra editorial silencioso; premium sem ser frio".

**Tokens (`src/app/globals.css`, `@theme`).**
- Três cores da marca: `--color-ink` `#0a0a0a` (preto profundo), `--color-paper` `#f4efe6`
  (off-white quente) e `--color-rec` `#e63946` (REC RED, o único acento).
- `brand-*` vira a escala do REC RED (500 = `#e63946`). Texto e fundo de botão no acento usam
  600 (`#c9202f`: 5,6:1 sobre branco, 4,9:1 sobre o papel); no escuro, 400 (`#ea6b75`, 5,9:1
  sobre o cartão).
- `slate-*` é redefinido como a escala quente do papel (50) à tinta (950). Toda tela que usava
  `slate-*` herda a identidade sem reescrever classe. O texto secundário (`slate-500` sobre o
  papel) fica em 4,7:1; `slate-400` sobre o cartão escuro, em 6,3:1.
- Fontes: Inter (texto, `--font-sans`), Inter Tight (títulos `h1`–`h3`, `--font-display`) e
  JetBrains Mono (rótulos, `--font-mono`; classe `.eyebrow`). Todas servidas pelo próprio app
  com `@fontsource-variable` (seção 14), importado no layout raiz.
- Cantos menores (`--radius-lg` 6 px) e sem sombra nas superfícies (`--shadow-xs`/`sm`
  zerados), como pede o brand book; diálogos mantêm a sombra maior para se destacar.
- A ação principal (`.btn-primary`) é em tinta: INK sobre o papel e, no escuro, o inverso. O
  vermelho fica para o acento: foco de link e botão, link, item ativo da barra inferior e o
  ponto de gravação. O campo focado (`.input`) tem anel em tinta, porque o anel vermelho se
  confundia com erro. O item ativo do menu lateral é uma pílula em tinta.

**Símbolo.** `src/components/brand/brand-mark.tsx` desenha o ponto de gravação dentro dos
colchetes de timecode:
- `BrandMark`: só o símbolo. Os colchetes seguem `currentColor` e o ponto é sempre REC RED.
- `BrandLogo`: o símbolo mais "REC JOTA" em mono com tracking aberto, com o descritor
  opcional "MARKETING MÉDICO".

O símbolo aparece no menu lateral, no cabeçalho do celular, nas telas públicas (login,
convite) e nos ícones do PWA (`public/icons/*`: fundo tinta, colchetes papel, ponto vermelho;
`badge-72.png` monocromático). O nome da agência continua vindo do banco (títulos das abas e
e-mails).

**Página inicial pública (`/site`).**
- `src/app/site/page.tsx` com `src/components/site/landing.tsx`. O topo é um visor de câmera:
  os colchetes viram a moldura da tela, com "REC" e um timecode correndo. É o único movimento
  da página e para com `prefers-reduced-motion`.
- Abaixo do topo, as seções em papel:
  - serviços (Gravação, Edição, Amplificação);
  - o mês de trabalho em 5 passos;
  - ética (Resolução CFM nº 2.336/2023 e LGPD);
  - a área do cliente;
  - o contato (WhatsApp e e-mail).
- Os dados públicos (razão social, contatos) ficam em `src/shared/site.ts`. `SITE.cnpj` é `null`:
  o número do material da marca não fecha o dígito verificador e o dono informa o real (decisão
  C-D16 da ESPEC, 2026-12-23). A página só mostra a linha "CNPJ …" quando `SITE.cnpj` existir
  (`siteCnpjLine`). Orçamento, contrato e a futura página Pix usam o CNPJ de Configurações →
  Comercial (`commercial_settings.contractor_document`), nunca o de `SITE`.
- É a única tela indexável (`robots: index, follow`; canonical `https://recjota.com.br`); as
  demais seguem `noindex` (TELAS-390).

**Domínio do site** (passo S0 de `docs/ESPEC-FASES-2-4.md`). `SITE_HOSTS` (separada por vírgula
ou espaço, ex.: `recjota.com.br,www.recjota.com.br`) diz quais domínios são do site. Neles o app
serve só a página inicial e os arquivos que ela pede, e manda todo o resto para o `APP_URL`.
Assim ninguém faz login em `recjota.com.br/entrar` e fica com o cookie de sessão (que não tem
`domain`) preso ao domínio errado.

- **O Caddy atende os dois.** A linha do site no `docker/Caddyfile` é
  `{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {`: os domínios do site herdam do bloco os logs sem segredo,
  os prazos, a página 503, o `encode` e o certificado automático (um por domínio; o DNS de cada
  um aponta para a VPS antes). O Caddy expande `{$VAR}` no texto **antes** de separar os tokens
  (conferido em `caddyconfig/caddyfile/parse.go` da v2.11.9: `Tokenize(replaceEnvVars(input))`)
  e recusa endereço com vírgula ("Site addresses cannot contain a comma"). Por isso o serviço
  `caddy` sobe pelo `docker/caddy-start.sh` (entrypoint do compose, montado só leitura, no molde
  do `backup.sh`), que monta `CADDY_SITE_HOSTS` com a mesma regra do app: só `[a-z0-9.-]` fica,
  qualquer outro caractere separa, em minúsculas (só ASCII), sem repetir e sem o `APP_DOMAIN`
  (endereço repetido é erro). Com `SITE_HOSTS` vazio (ou o Caddy subindo sem o script) a
  variável expande para nada e o bloco atende só o `APP_DOMAIN`. Depois de mudar `SITE_HOSTS`:
  `docker compose up -d caddy web` (o `web` também lê a variável); nunca recarregar o Caddy por
  dentro do container (o processo do `exec` não tem a lista do script). O CI roda o script na
  imagem `caddy:2.11.9` em `validate` e `adapt` e confere a lista `host` de cada rota em três
  cenários (a lista do desenho com maiúsculas, repetidos, vazios e o `APP_DOMAIN`; vazia; e hífen,
  ponto e vírgula e aspas, que testam o `tr` e o `grep` do BusyBox da imagem); a lista é
  comparada sem ordem, porque o Caddy a monta a partir de um mapa (`hostsFromKeys`).
- **O proxy decide antes de tudo.** `src/proxy.ts` calcula nonce e CSP e, se o `Host` (sem
  porta) é do site (`isSiteHost` em `src/server/lib/site-host.ts`), responde ali mesmo, antes do
  redirecionamento para `/primeiro-acesso` (que antes vinha primeiro: num banco vazio, a raiz do
  site ia para `/primeiro-acesso` no domínio errado) e sem nunca renovar a sessão. A tabela é a
  função pura `siteRequestAction` (`src/shared/rules/site-host.ts`):
  - `/` → reescrita para `/site` (a página inicial), com os cabeçalhos de segurança;
  - `SITE_ASSET_PATHS` (`/robots.txt`, `/sitemap.xml`, `/manifest.webmanifest`, `/sw.js`,
    `/favicon.ico`) e a pasta `/icons/` → servidos ali (o layout raiz liga o manifesto, os
    ícones e o service worker em toda página, inclusive na inicial); `/_next/static` e
    `/_next/image` nem passam pelo proxy;
  - `/site` → 308 para `/` no mesmo domínio (um endereço só para a página; o Next devolve o
    `Location: /` relativo, porque o destino tem a origem do próprio servidor);
  - todo o resto (`/entrar`, `/painel`, `/portal`, `/aprovar/…`, `/galeria/…`, `/api/…`, `/m/…`)
    → **308** para o mesmo caminho e a mesma query no `APP_URL` (`siteRedirectUrl`, que troca o
    caminho de uma cópia do `APP_URL`: um caminho com `//` não vira outro host), com
    `Cache-Control: no-store` (mudar `SITE_HOSTS` vale na hora) e os cabeçalhos de segurança. O
    308 preserva método e corpo: um envio de formulário ou Server Action no domínio do site é
    repetido no `APP_URL`.
  - Fora do matcher (o envio de mídia vai em stream para o disco e não passa pelo proxy): o
    `POST /api/midia/enviar` chama `siteHostRedirect` (`src/server/lib/site-host.ts`) antes de ler
    o corpo e responde o mesmo 308 `no-store` para o `APP_URL` (revisão G13-08); o `GET` (e o
    `HEAD` que o Next deriva dele) faz o mesmo no domínio do site e, no do painel, responde 405
    com `Allow: POST`, sem corpo (polimento da Fase 2,
    `tests/integration/media/upload-site-host.test.ts` e o e2e `site-dominio.spec.ts`). Fica de
    fora, de propósito, só o `/_next/image`: sem `images` no `next.config.ts` não há
    `remotePatterns`, e o `fetchInternalImage` do Next 16.4 chama a rota local com cabeçalhos
    vazios (sem cookie nem sessão), então ele só alcança o que já é público (`public/`, a página
    inicial, o `/m/<token>` assinado); a mídia privada responde 401/404 a ele e o app não usa
    `next/image` para ela. Se um dia o otimizador passar a alcançar arquivo que não seja público,
    um 308 no Caddy para `/_next/image` no bloco do domínio do site resolve.
  - Nenhuma resposta no domínio do site leva `Set-Cookie`. O matcher pula o prefetch (cabeçalhos
    `next-router-prefetch`/`purpose: prefetch`): um prefetch ali não passa pelo 308, mas também
    não grava cookie; a página inicial não tem `<Link>` interno (o "Área do cliente" é um `<a>`
    absoluto para o `APP_URL`).
- **`parseSiteHosts` = script do Caddy.** Antes o app só separava por vírgula: "a.com b.com"
  viraria um host no app e dois no Caddy. Agora os dois separam em qualquer caractere fora de
  `[a-z0-9.-]`. O host do `APP_URL` nunca é tratado como site (`isSiteHost` recebe o `appHost`),
  mesmo que alguém o ponha na lista: ali o 308 para o `APP_URL` seria um laço.
- **`www` não redireciona** para o domínio sem `www` (decisão I3): os dois mostram a página
  inicial, e o canonical já aponta para `https://recjota.com.br`. Menos regra no Caddy; o
  buscador segue o canonical.
- **No domínio do painel** nada muda: `/` leva ao login ou à tela do usuário, e a página fica
  acessível em `/site` como prévia.
- **Limitação conhecida (só em desenvolvimento).** O Next relativiza o `Location` de um
  redirecionamento do proxy cuja origem é a do próprio servidor (`initURL` = hostname e porta em
  que ele escuta). Com `next start`/`next dev` sem `-H` (hostname `localhost`) e
  `APP_URL=http://localhost:3000`, o 308 de `http://127.0.0.1:3000/entrar` sairia como
  `Location: /entrar` e daria laço no 127.0.0.1. Em produção o servidor escuta em `0.0.0.0` e o
  `APP_URL` é o domínio https; no e2e o servidor também escuta em `0.0.0.0`.
- **Testes.** Unitários em `tests/unit/site/site.test.ts` (separadores, maiúsculas, repetidos,
  K de Kelvin, a tabela de `siteRequestAction`, `isSiteHost` com porta e com o host do `APP_URL`,
  `siteRedirectUrl` com `//`); integração do proxy em `tests/integration/shell/proxy.test.ts`
  (bloco "domínio do site": banco vazio, 308 com no-store e CSP e sem `Set-Cookie`, POST, `/site`,
  arquivos, cookie de sessão sem renovação, host do `APP_URL` na lista, lista vazia); e2e em
  `tests/e2e/site-dominio.spec.ts` (o servidor do e2e sobe com `SITE_HOSTS=127.0.0.1` e o
  `APP_URL` em `http://localhost:<porta>`: página inicial, "Área do cliente", 308 até o login,
  nenhum cookie no 127.0.0.1 depois do login, ícone, manifesto e service worker); o compose, o
  Caddyfile e o DEPLOY em `tests/unit/docs/implantacao-manual.test.ts` (checagem 12).


## 34. Virada para organizador (Fase 1): como ficou e decisões

A Fase 1 de `docs/PRODUTO.md` tira a publicação automática do caminho principal: a equipe
planeja, o cliente aprova e, quando alguém posta à mão no Instagram, marca o post como publicado
no sistema. O motor de publicação (§25), a renovação de tokens (§24), as métricas (§27) e o
relatório mensal (§28) continuam no código, atrás de `INSTAGRAM_ENABLED` (`src/server/lib/env.ts`,
`z.stringbool`, padrão `false`; lida por `instagramEnabled()` em `src/server/lib/features.ts`).
Com a flag ligada o comportamento é o de antes, mais o "Marcar como publicado".

### Parte de servidor, regras do post e painel

- **Rotinas do worker.** `INSTAGRAM_ROUTINES` (`src/shared/rules/instagram-mode.ts`) lista as seis
  que só existem para a publicação automática: `despachar-publicacoes`, `checar-containers`,
  `renovar-tokens`, `coletar-metricas-contas`, `coletar-metricas-posts` e `relatorios-mensais`.
  A função pura `routinesForInstagramMode` (exposta como `activeSchedulers` em
  `src/server/jobs/schedulers.ts`) tira essas seis da lista quando a flag está desligada; o
  `startWorker` registra `activeSchedulers(schedulers, INSTAGRAM_ENABLED)`, e o `syncSchedulers`
  apaga do Redis as que um deploy anterior tinha registrado. Decisão: `schedulers` continua sendo
  a lista **completa** — é o contrato que os testes de cada rotina e o "Contrato das rotinas" da
  limpeza da LGPD (§30, `ROUTINES_WITH_CLIENT_TEXT`) conferem; o filtro é só do que o worker
  registra. Teste unitário: `tests/unit/jobs/schedulers-instagram.test.ts`; integração (a subida
  tira do Redis as do deploy anterior): `tests/integration/publishing/instagram-disabled.test.ts`.
- **Jobs que já estavam na fila.** Com a flag desligada, `runPostStep` (as três etapas do motor:
  `create-container`, `check-container-status`, `publish-container`) e as rotinas
  `dispatchDuePosts`/`checkContainers` recusam antes de tocar no post: log `warn` (por post) ou
  `info` (rotina) com a frase de `INSTAGRAM_DISABLED_LOG`, resultado `instagram_disabled`/
  `disabled: true`, sem trava, sem jobs seguintes e **sem ir para "Falhou"** (o post fica como
  estava, para a equipe marcar à mão). Um post que estava "Publicando" no deploy continua
  "Publicando": a página diz que a publicação automática foi desligada no meio e para conferir o
  perfil (sair desse estado é coisa do responsável técnico, pela CLI de manutenção).
- **Saúde do sistema** (decisão: mostrar, não omitir). A tela não tem um status por rotina — só o
  batimento, que continua registrado. Com a flag desligada, o painel ganha
  `automaticPublishing: { enabled: false, routines }` e a seção lista as seis rotinas como
  "Desligada (publicação automática desligada)", com a explicação de que isso não é falha; o
  cartão "Tokens vencendo" diz "Desligada" em vez de contar contas que ninguém mais renova, e a
  lista "Tokens que vencem em 7 dias" some. O batimento também deixa de mandar o alerta de
  tokens vencendo (seria um alarme falso a cada 12 h). Nada disso aparece como "nunca executado"
  ou "parado". Testes: `tests/integration/system/instagram-mode.test.ts`.
- **Máquina de estados.** `approved → published` e `scheduled → published` foram acrescentadas
  **no fim** das listas de `PostStatus` (a ordem do PHP fica como prefixo), com
  `PostStatus.canBeMarkedPublished`. É a única divergência da máquina do Laravel: o teste de
  paridade (`tests/unit/enums/parity.test.ts`) registra as duas listas em `DIVERGENCES`, com o valor
  do PHP conferido, e `tests/unit/enums/post-status.test.ts` deriva as transições do webapp das do
  PHP + as duas manuais (41 pares permitidos em vez de 39) e confere que ninguém mais chega a
  "Publicado" sem o motor.
- **"Marcar como publicado"** (`markPostPublished`, `src/server/modules/posts/actions/mark-published.ts`;
  Server Action `marcarComoPublicado`; formulário `PostMarkPublished`):
  - autoriza `publish` no post (posts.publish: owner, admin e gestor vinculado; o criador vê o
    que fazer; o cliente nunca) — post de outro cliente → 403, inexistente/ULID malformado → 404;
  - na transação, com o post `FOR UPDATE`: cliente arquivado → 404; situação que não seja
    aprovado/agendado → 409 com o motivo e o que fazer (`notMarkableMessage`) — conferida
    **antes** do `lock_version`, para quem perde a corrida de dois cliques ler "já está marcado
    como publicado"; `lock_version` diferente do que a tela recebeu → 409 neutro ("o post mudou
    depois que esta tela abriu…"); post travado pelo motor (só com a flag ligada) → 409;
  - `published_at`: agora, ou a data e hora local no fuso do cliente (`localInputToUtc`, a mesma
    regra de horário de verão do composer). Decisão: data no futuro é recusada (folga de 1 min
    para o minuto da tela), o passado é aceito sem limite. O campo chega preenchido com o "agora"
    de quando a página abriu; mandado sem mexer (igual ao oculto `publishedAtShown`), vale o
    agora do envio (`chosenPublishedAt`), não a hora da abertura;
  - `external_permalink` opcional: só `https://instagram.com/…` ou `https://www.instagram.com/…`,
    com caminho, sem porta nem usuário (`parseInstagramPermalink`), guardado normalizado — o
    mesmo formato que `safePermalink` mostra;
  - transita por `transitionPost`, zerando o que era do motor (próxima tentativa, trava, aviso de
    erro, próxima checagem de container); não cria versão (o conteúdo não mudou);
  - revoga os links de aprovação do post que ainda valiam (o link de lote não é tocado: ele
    recusa post fora de "Aguardando cliente"). Pedidos de aprovação pendentes não existem para
    post aprovado/agendado da versão atual, e `ApprovalStatus` não tem estado "cancelado": os de
    versões antigas ficam como estão (a fila e o lembrete só olham a versão atual);
  - auditoria: o `updated` do status (`auditModelChange`) e a linha "Marcado como publicado"
    (`event: marked_published`) com a situação anterior, a data, o link e quantos links caíram.
  - Decisão sobre a tela: o formulário fica numa seção própria ("Marcar como publicado",
    `data-testid="post-mark-published"`) para post aprovado/agendado, nos dois modos; a seção do
    motor continua a de antes com a flag ligada e, desligada, se chama "Publicação" e não mostra
    erro do Instagram, tentativas nem "Publicar de novo" (o post que falhou antes do
    desligamento diz como voltar a "Agendado": reagendar pelo calendário; o aviso do adiamento
    por cota some). O post publicado mostra "Publicado em <data> · Ver no Instagram" (sem link,
    só a data; o aviso "Link do Instagram indisponível" fica só para o publicado pelo motor sem
    o endereço). O sucesso vai para o alerta do topo pela opção nova `onResult` de
    `useConnectedActionState`, chamada dentro da própria ação: a resposta do `refresh()` já traz a
    tela sem a seção, e um efeito sobre o estado do formulário (que desmonta nesse render) não
    rodaria. Sem `onResult`, a Server Action continua indo direto ao `useActionState`.
  - Testes: `tests/integration/posts/mark-published.test.ts` (papéis, tenancy, situações,
    `lock_version`, fuso, link, auditoria, Server Action e página nos dois modos) e
    `tests/unit/publishing/manual-publish.test.ts`. "Desfazer publicado" fica de fora por ora.
- **Painel inicial** (`getAgencyDashboard`, `mode: 'organizer'` com a flag desligada): no lugar de
  "Publicações com falha" e "Contas que vão parar de publicar" (blocos e cartões), "Para publicar
  hoje" e "Atrasados", com o escopo de tenant de sempre. Decisões:
  - "Para publicar hoje" = aprovado/agendado com `scheduled_at` **de agora até o fim do dia no
    fuso de cada cliente** (`isLaterToday`; a consulta pega uma janela de 26 h e confere cada
    linha no fuso do seu cliente, como o volume do mês); "Atrasados" = aprovado/agendado com
    `scheduled_at` **antes de agora**. Assim os dois blocos não repetem post: o das 9h que às 14h
    ainda não foi marcado é atrasado, não "de hoje";
  - "Atrasados" vem do mais recente ao mais antigo (o que acabou de passar é o mais acionável;
    um post esquecido há meses não ocupa o topo), e a linha diz "passou da hora: marque como
    publicado ou reagende";
  - os cartões contam tudo (como os outros indicadores); "Atrasados" fica vermelho com algum.
  - Testes: `tests/integration/dashboard/organizer.test.ts` (os dois modos, fusos, tenancy, página).
- **Textos.** A descrição do manifesto e do layout raiz passou a "Conteúdo, aprovações, galerias e
  financeiro.".
- **Testes com a flag.** O `vitest.config.ts` roda a suíte com `INSTAGRAM_ENABLED=true` (os testes
  do motor, das métricas, do relatório e do painel de sempre continuam valendo sem mudança); os
  testes do modo organizador a desligam com `vi.stubEnv('INSTAGRAM_ENABLED', 'false')` +
  `resetEnvCache()`. O servidor do e2e (`playwright.config.ts`) sobe com `INSTAGRAM_ENABLED: 'true'`
  pelo mesmo motivo; `E2E_INSTAGRAM_ENABLED=false` sobe o servidor no modo organizador
  (`npm run e2e:organizador` roda assim os specs do organizador, e o CI tem um passo para isso).

### Parte de telas: calendário do portal, integrações, composer e cor padrão

- **Calendário do portal** (`/portal/calendario`; `getPortalCalendar` em
  `src/server/modules/portal/calendar.ts`, regras puras em `src/shared/rules/portal-calendar.ts`,
  tela em `src/components/portal/portal-calendar.tsx`). Só leitura. Decisões:
  - **Quem vê:** `viewAny` de Post (`posts.view`: aprovador e visualizador do cliente), como
    `/portal/aprovacoes`; sem ele, 403 e o item some do menu (`PORTAL_CAN_OPEN.calendar`). O item
    deixou de ser "em breve": menu e barra inferior = Seu painel, Calendário, Aprovações,
    Relatórios (Arquivos e Solicitações continuam "em breve"; na Fase 2 Arquivos virou Fotos e
    entrou na barra no lugar de Relatórios, ESPEC-FASES-2-4 A.18). Usuário sem cliente vinculado vê o
    mesmo aviso do resto do portal (`QUEUE_MESSAGES.portalNoClient*`).
  - **O que entra:** `tenantScope` (clientes vinculados, sem arquivados), sem excluídos e sem
    rascunho/revisão interna (`CLIENT_HIDDEN_STATUSES`, a regra de todo o portal). Cancelado,
    reprovado e "Publicando" aparecem, como na fila do portal. O publicado cai no dia em que foi
    ao ar (`published_at`, com `scheduled_at` de reserva); os outros, na data planejada
    (`portalCalendarDate`). Post sem data não entra no mês (aparece em "Aprovações" se precisar
    de decisão).
  - **Datas:** reaproveita `calendarPeriod('mes', …)`, `periodQueryRange` e `dayKeyIn` do calendário
    da agência (semanas inteiras, faixa UTC com folga, dia conferido no fuso de cada cliente) e a
    miniatura (`coverMedia`, agora exportada). "Hoje" e o mês padrão seguem o fuso do portal
    (`portalTimeZone`, extraído de `getPortalHome`); a nota "Dias e horas no seu fuso (…)" diz qual.
    O mês vem de `?mes=AAAA-MM` (`parsePortalMonth`, dentro de `CIVIL_DATE_RANGE`; valor inválido
    volta ao mês atual, sem erro). Navegação por links ("Mês anterior", "Hoje", "Próximo mês"),
    sem JavaScript.
  - **Vocabulário do cliente** (`CLIENT_STATUS_LABELS`): Aguardando você, Ajustes pedidos,
    Reprovado, Aprovado, Agendado, Publicando, Publicado, Aguardando nova data (falhou: o cliente
    não vê erro técnico), Cancelado. Cor = a do `PostStatus` (mesmo contraste já testado), e o
    texto sempre junto da cor. Só o calendário usa esse vocabulário por ora: o "Seu painel" e a
    página do post continuam com os rótulos do `PostStatus`.
  - **Topo:** "N posts aguardando sua aprovação" (quem decide; o visualizador lê "aguardando
    aprovação") com link para "Aprovações" ("Decidir em Aprovações"/"Ver em Aprovações"); conta
    todos os aguardando, de qualquer mês. Sem pendência, "Nada pendente." e, se houver, "Próximo
    post previsto para dd/mm/aaaa." (aprovado/agendado com data a partir de agora).
  - **Layout:** grade de 7 colunas a partir de 640px (`sm:`) e, abaixo, lista por dia só com os
    dias que têm post; cada post leva a `/portal/posts/[ulid]`. Mês vazio: "Nenhum post neste mês"
    com o próximo passo (usar as setas; a equipe planeja e o post aparece aqui).
  - Testes: `tests/unit/portal/portal-calendar.test.ts`, `tests/integration/portal/calendar.test.ts`
    (tenancy, ocultos, fuso, mês, contador, página) e `tests/e2e/portal-calendario.spec.ts`
    (celular e desktop).
- **Integrações sem Instagram** (flag desligada):
  - `/painel/integracoes` vira a visão das nuvens (`getCloudOverview` em
    `src/server/modules/cloud/queries.ts`; `CloudOverviewList`): conexões Google Drive/OneDrive
    por cliente, com contagem de saudáveis e das que precisam ser refeitas e link para a seção
    "Arquivos na nuvem" do cliente; vazio = "Nenhuma nuvem conectada" com "Ir para Clientes". Uma
    nota diz que a conexão com o Instagram está desligada nesta instalação. Com a flag ligada a
    tela é a de antes (saúde das contas do Instagram), sem mudança.
  - Página do cliente: sem a seção "Instagram" (nem a consulta das contas, nem avisos de token);
    "Arquivos na nuvem" ocupa a largura toda. A opção `auto_publish_on_approval` continua (é
    configuração do cliente, não conexão), mas com o nome "Agendar ao aprovar" no modo
    organizador (revisão abaixo).
  - Rotas: `/painel/integracoes/instagram/conectar/[ulid]` e `/api/oauth/instagram/callback`
    respondem 404 com a página de erro própria ("Conexão com o Instagram desligada", com o que
    aconteceu e "Ir para Clientes"); o webhook (`GET`/`POST /api/webhooks/instagram`) responde 404
    em texto puro (a Meta não precisa de página). `instagramRouteDisabled` em
    `src/server/lib/features.ts`; a checagem vem antes de qualquer leitura de sessão ou corpo.
  - Testes: `tests/integration/instagram/organizer-screens.test.ts` e o e2e
    `tests/e2e/organizador-telas.spec.ts` (integrações, cliente, rotas em 404, composer e, desde a
    revisão, o painel e a Saúde), que só roda com o servidor no modo organizador
    (`E2E_INSTAGRAM_ENABLED=false`) e fica pulado no padrão do e2e — o CI o roda num passo
    próprio (`npm run e2e:organizador`).
- **Composer no modo organizador** (`ComposerData.instagramEnabled`; regras com
  `ComposerCheckInput.instagramEnabled`): sem conta do Instagram o post salva e vai para aprovação
  (`composerBlockingIssues` e `composerWarnings` pulam a conta e o aviso de conexão; a checagem
  de Story com conta comercial também); o seletor de conta e "Publicar também em" somem (a conta
  já gravada vai num campo oculto, para não se perder ao salvar); "Agendar para" vira "Data
  planejada", com mensagens próprias de data no passado/inválida; o "melhor horário" (que vem
  das métricas) não aparece. Com a flag ligada, nada muda. Testes: `tests/unit/posts/composer-rules.test.ts`,
  `tests/unit/posts/composer-ui.test.tsx` e a integração acima (salvar e enviar sem conta).
- **Cor padrão da agência:** `#0A0A0A` (a tinta da RecJota, `DEFAULT_PRIMARY_COLOR` em
  `src/shared/rules/color.ts`) em vez do índigo `#4F46E5` do Laravel: padrão de
  `AGENCY_PRIMARY_COLOR`, reserva de `resolvePrimaryColor`, placeholder do campo de cor e exemplo
  das mensagens de formato. Texto sobre ela é branco (19,8:1); no tema escuro o quadrado da
  inicial do portal e do link mágico ganha um anel claro para não sumir no fundo, e a cor dos
  gráficos clareia como já fazia com qualquer cor escura (§27). No `.env.example` o valor vai
  entre aspas (sem elas o `#` vira comentário). Testes: `tests/unit/lib/env.test.ts`,
  `tests/unit/shared/color.test.ts`, `tests/integration/shell/shell-queries.test.ts`.

### Revisão adversarial da Fase 1: achados e correções

Revisão do diff das duas partes (servidor e telas) procurando furos de tenancy/autorização,
transições ilegais, corridas, fuso, rotinas que ainda rodam e textos que prometem publicação com a
flag desligada. O que se confirmou e foi corrigido (cada um com teste que reprovava antes):

- **Rotina do Instagram vencida durante o deploy rodava uma última vez.** O `startWorker` liga os
  workers (`waitUntilReady`) antes do `syncSchedulers` tirar as rotinas do Redis; o job agendado
  que venceu com o worker parado (renovar-tokens às 03:00 — meia-noite em Brasília, hora comum de
  deploy —, as métricas às 04:10/04:40, o relatório do dia 1) é promovido e processado logo na
  subida. A renovação de tokens chamava a Graph API. Decisão: as rotinas só do Instagram
  (`refresh-social-tokens`, `dispatch-account-metrics`, `dispatch-post-metrics`,
  `sync-account-metrics`, `sync-post-metrics`, `send-monthly-reports`) passam por
  `instagramOnly` em `src/worker/processors.ts`: com a flag desligada o job sai da fila com
  `{ disabled: true, summary: INSTAGRAM_ROUTINE_DISABLED_LOG }` e um log `info`, sem chamar o
  Instagram nem enfileirar. Ficam de fora o webhook que já estava na fila (só grava no banco, e
  pedidos de exclusão de dados da Meta devem ser atendidos) e o `generate-monthly-report` (o PDF
  pedido na tela é feito das métricas guardadas). Os comandos `metrics:sync-accounts` e
  `metrics:sync-posts` da CLI recusam com o código 1 e a mesma frase (antes enfileiravam jobs que
  agora seriam recusados); `reports:monthly` continua (ação manual explícita, sem chamar o
  Instagram). Testes: `tests/integration/publishing/instagram-disabled.test.ts` e
  `tests/integration/cli/cli.test.ts`.
- **Dois "Marcar como publicado" ao mesmo tempo:** a trava `FOR UPDATE` + `lock_version` já
  impedia gravar em dobro, mas quem perdia lia o 409 neutro "o post mudou…". A situação passou a
  ser conferida antes do `lock_version` (acima). Teste de corrida com `Promise.allSettled`: uma
  marcação vale, a outra recebe `notMarkableMessage(published)`, uma linha só de auditoria.
- **"Publicado em" velho.** O campo vinha com o "agora" da renderização e a dica "deixe como está
  se ele foi ao ar agora": com a página aberta por horas, o post ficava com a hora da abertura. O
  oculto `publishedAtShown` + `chosenPublishedAt` (regra pura, teste unitário) fazem o valor sem
  mexer valer o agora do envio; o trocado continua valendo.
- **"Publicar ao aprovar" prometia fila de publicação.** No modo organizador a opção só leva o
  post aprovado a "Agendado" (`schedulePostAfterApproval`), sem nada sair sozinho. Na página e no
  formulário do cliente ela vira "Agendar ao aprovar: o post aprovado vai direto para "Agendado",
  na data planejada (sem data, na hora da aprovação)" (`autoPublishOnApprovalLabels`); ligada, o
  texto de sempre. Testes: `tests/integration/instagram/organizer-screens.test.ts` e o unitário em
  `tests/unit/jobs/schedulers-instagram.test.ts`.
- **"Desconectar" da nuvem prometia publicação e "Publicar de novo".** A confirmação e o aviso
  diziam que os arquivos "só publicam depois de reconectar" e mandavam usar "Publicar de novo"
  (que não existe no modo organizador). `CLOUD_MESSAGES.disconnectConfirm`/`disconnected` ganham
  o modo (`automatic`, padrão ligado): desligada, "os arquivos já importados continuam na
  biblioteca; para importar novos, conecte de novo". Testes: `tests/integration/cloud/oauth.test.ts`
  e `tests/unit/cloud/cloud-rules.test.ts`.
- **O modo organizador (o padrão de produção) não tinha e2e no CI.** Os specs do organizador
  ficavam pulados no `npm run e2e` (servidor com a flag ligada). Agora `npm run e2e:organizador`
  sobe o servidor com `E2E_INSTAGRAM_ENABLED=false` e roda `organizador-telas`, `marcar-publicado`
  e `portal-calendario`, e o `.github/workflows/webapp.yml` tem esse passo. O `organizador-telas`
  ganhou o painel ("Para publicar hoje" e "Atrasados", com um gestor só do teste para a lista não
  disputar posts com outros specs; o atrasado leva ao post, que é marcado e sai da lista) e a
  Saúde (as seis rotinas "Desligada (publicação automática desligada)" e "Tokens vencendo" =
  "Desligada").

Conferido e sem furo: autorização do "Marcar como publicado" (posts.publish; criador e cliente
recebem 403; outro cliente 403, ULID malformado 404), tenancy do painel e do calendário do portal
(`tenantScope`, rascunho e revisão interna fora do portal), transições (só approved/scheduled →
published), o motor recusando post já publicado à mão (as etapas conferem a situação na trava), o
"hoje" do painel no fuso de cada cliente com a janela de 26 h (dia de 25 h no fim do horário de
verão) e o `localInputToUtc` no horário de verão.

Fica em aberto (não corrigido nesta revisão): o e-mail "Reconecte a nuvem"
(`cloud-connection-expired`) ainda diz que os posts com arquivos da nuvem "não serão publicados"
até reconectar — o texto é o do Laravel (APROVACAO-175) e o template não sabe o modo; e o aviso do
"Publicar de novo" pela Server Action direta (sem botão na tela no modo organizador) ainda diz que
o despachante publica em até um minuto.



## 35. Peças compartilhadas das Fases 2 a 4

As três áreas novas do produto (galerias na Fase 2, comercial na 3, financeiro na 4) usam as
mesmas peças. O desenho completo está em `docs/ESPEC-FASES-2-4.md` (Parte A); esta seção diz o
que **já existe no código** e as regras que valem para quem acrescentar mais. A Fase 2 criou a
maior parte; a Fase 3 (comercial, §37) acrescentou o código por e-mail, o documento com a marca e o
PDF, a numeração anual, a porta de anexos, os `INTEGRITY_CHECKS` e os triggers genéricos de
imutabilidade (subseções próprias abaixo). A Fase 4 (financeiro, §38) não criou peça nova:
acrescentou entradas às que existiam (subseção "O que a Fase 4 acrescentou", abaixo).

### Permissões, policies e auditoria (A.1 a A.3, A.6 em parte)

- **Catálogo próprio do webapp.** `src/shared/enums/permission.ts` continua igual ao Laravel (32
  permissões, admin com 30; `tests/unit/enums/permission.test.ts` compara item a item). As
  permissões novas moram em `src/shared/enums/webapp-permission.ts` (`WebappPermission`, `forRole`,
  `roleHas`, matriz por papel). Na Fase 2: `galleries.view` (todos), `galleries.manage` (owner,
  admin, gestor, criador), `galleries.share` e `galleries.deliver` (owner, admin, gestor). Na Fase
  3: `commercial.view` e `commercial.manage` (owner, admin, gestor), `commercial.configure` e
  `contracts.sign_for_agency` (owner, admin) e `commercial.portal` (só `client_admin`). O tipo
  `AnyPermission = Permission | WebappPermission` (`src/server/authz/permissions.ts`) decide pela
  origem em `rolesHavePermission`; `hasPermission`, `allows` e `allowsGlobally` aceitam os dois.
  `tests/unit/enums/webapp-permission.test.ts` fixa a matriz e confere que nenhum valor coincide
  com um do Laravel.
- **Registro das policies.** `POLICIES_BY_TABLE` continua sendo só o espelho dos 26 models do
  Laravel. As entidades do webapp ficam em `WEBAPP_POLICIES_BY_TABLE` (sem `model`), e as tabelas
  do webapp sem policy em `WEBAPP_TABLES_WITHOUT_POLICY` (somadas a `TABLES_WITHOUT_POLICY`, com o
  motivo). `tests/unit/authz/policy-coverage.test.ts` deixou de ter contagem fixa: toda tabela está
  num dos três registros, nenhuma chave aponta para tabela que não existe, e o total é 33 + as do
  webapp (42 depois da Fase 2: 6 com policy e 3 sem; 57 depois da Fase 3: mais 9 com policy e 6
  sem). As 5 ações valem nos dois registros.
- **Auditoria de entidade do webapp.** `AUDITABLE_ATTRIBUTES` continua igual ao `$auditable` do
  Laravel. `src/server/audit/webapp.ts` tem `WEBAPP_AUDITABLE_ATTRIBUTES` (Fase 2: `Gallery` com
  título, status, modo, pacote, preço da extra, prazo, validade e paciente; Fase 3: `Quote`,
  `Contract`, `CommercialLead`, `ServiceCatalogItem` e `CommercialSettings`) e
  `auditWebappChange(tx, change)`, no mesmo formato de `auditModelChange` e **sempre** com
  `properties.client_id` (é por ele que a exclusão LGPD apaga a auditoria do cliente).
  `MorphType.Gallery` fica fora de `LARAVEL_MORPH_CLASSES`.
- **Erros 409 e 410.** `ConflictError` e `GoneError` em `src/server/lib/errors.ts`, como os outros
  `DomainError` (as telas e os route handlers já sabem traduzir).
- **Schema (A.3).** Helpers de `src/server/db/schema/_helpers.ts`; enum como `text` + `enumCheck` e
  entrada em `ENUM_COLUMNS`; toda FK com índice simples que começa por ela; dinheiro em
  `bigint({ mode: 'number' })` (centavos) somado com `coalesce(sum(…), 0)` + `assertCents`; data de
  calendário em `date` (string); `lock_version` com soma explícita onde uma escrita do cliente não
  pode dar 409 a quem edita (galerias). A Fase 2 não tem CHECK além dos de enum: "paciente exige
  validade", "preço exigido com extras" e "atalho ou texto" ficam no Zod e no caso de uso, com
  teste de integração. Da Fase 3 em diante, todo CHECK que não é de enum entra em
  `INTEGRITY_CHECKS` (subseção própria abaixo). O inventário das tabelas novas está em `EXPECTED_TABLES` (42),
  `ENUM_COLUMNS` (+10), `WEBAPP_ONLY_TABLES` de `tests/unit/import/tables.test.ts` (+9) e no
  `policy-coverage` (A.16).
- **Evidência (A.6, a parte da Fase 2).** `src/shared/rules/evidence.ts` tem `canonicalJson`
  (chaves ordenadas, sem espaço, NFC), `sha256Hex` e `canonicalSha256` (o `snapshot_sha256` do
  comprovante da galeria). `src/server/lib/evidence.ts` tem `requestEvidence()` (IP e navegador
  cortado em 500 caracteres, de `getRequestMeta()`) e `dbClock(tx)` (`clock_timestamp()`: a hora do
  evento vem do Postgres). Na Fase 3 vieram a cadeia (`CHAIN_GENESIS`, `chainHash(prev, payload)`,
  `verifyChain`, que aceita âncoras e diz onde quebrou: sequência, anterior, hash ou âncora) e as
  máscaras `maskEmail`/`maskDocument` (listas e evidências mostram "a***@clinica.com.br" e o
  documento cortado). Três níveis,
  cada um no seu lugar: `activity_log` (quem mudou o quê, podada aos 365 dias), a trilha da área
  (`gallery_events`) e o comprovante imutável protegido por trigger (`gallery_submissions`).
- **Logger.** `SENSITIVE_KEYS` ganhou `pin`, `encrypted` (pega `token_encrypted` e `pin_encrypted`)
  e `token_hash` (que `token` não pegava: a comparação é pelo fim da chave); na Fase 3, `otp`,
  `otp_code` e `hmac` (pegam `otpCode` e `code_hmac`). O código por e-mail nunca vai na chave
  `code`.

### Link público por token (A.4)

Páginas abertas sem conta seguem o desenho do link mágico de aprovação (§21) e usam as mesmas
funções:

- `src/shared/public-links.ts` (puro): `PUBLIC_TOKEN_PREFIXES` (`/galeria/`; `/orcamento/`,
  `/contrato/` e `/verificar/` da Fase 3; `/pagar/` da Fase 4), `isPublicTokenPath`,
  `firstUnavailableReason` (sempre na mesma ordem: inexistente → cliente arquivado ou excluído →
  substituído → revogado → vencido → encerrado → travado) e `isLinkPreviewBot` (prévia do WhatsApp,
  do Facebook, do Telegram etc. não conta como abertura).
- `src/server/modules/public-links/`: `issuePublicToken()` (64 caracteres alfanuméricos +
  SHA-256 em hex, de `src/server/auth/tokens.ts`), `parsePublicToken()` (lixo na URL nem consulta o
  banco), `publicLinkUrl(prefix, token)` (sempre a partir do `APP_URL`, nunca do `Host`),
  `recordPublicOpen()` (`SET NX EX` no Redis: robô ou dentro da janela não conta; galerias, 30 min)
  e `revokePublicLinksOfEmail()` (abaixo).
- **Contrato de dados.** Cada área guarda o token na sua tabela (não há tabela única de links):
  `token_hash` unique (o nome é de propósito: está em `EXPORT_SECRET_COLUMNS` e sai sozinho da
  exportação LGPD), validade, revogação com motivo e abertura só informativa (abrir nunca muda
  estado de negócio). Padrão: só o hash, e cada envio gera um link novo. Exceção justificada:
  `gallery_reviewers.token_encrypted` (§36), que nunca sai em tela de cliente, log, CSV ou
  exportação.
- **Estados.** A página responde 200 com o estado na tela (como `/aprovar`); só o token inexistente
  ou de cliente excluído usa `notFound()`. 409, 410 e 429 valem nas Server Actions e nos route
  handlers. Limite estourado no GET da página mostra a tela própria "Muitas tentativas em pouco
  tempo" com o tempo de espera.
- **Página com a marca.** `src/components/public/public-shell.tsx` (`PublicShell`: papel, símbolo
  da marca, rótulo em mono, título em Inter Tight, rodapé com a razão social e o botão "Falar com a
  {agência}" pelo WhatsApp) e `public-unavailable.tsx` (`PublicUnavailable`: cada estado
  indisponível com o que aconteceu e o próximo passo). `publicPageMetadata({ title })`
  (`src/server/lib/public-page.ts`) devolve título absoluto, `robots: noindex, nofollow` e
  `referrer: no-referrer`, sem `openGraph` com imagem (a prévia do WhatsApp mostra só o título
  genérico).
- **Cabeçalhos.** `publicTokenHeaders()` (`src/server/lib/security-headers.ts`):
  `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow, noarchive` e
  `X-Frame-Options: DENY`; `buildContentSecurityPolicy` ganhou `frameAncestors: "'none'"`. O
  `src/proxy.ts` aplica os dois em todo caminho de `PUBLIC_TOKEN_PREFIXES` (o do proxy vence o do
  route handler). O proxy **não** grava `Cache-Control` nesses prefixos: as páginas dinâmicas já
  saem `no-store` e a mídia da galeria precisa de `private, max-age=600`.
- **Log do Caddy.** O regex de `log_sem_segredos` (`docker/Caddyfile`) passou a
  `(?:redefinir-senha|convite|aprovar/lote|aprovar|m|galeria|orcamento|contrato|verificar|pagar)/`
  (os três do meio vieram na Fase 3, com os casos SEGREDO23 a SEGREDO28 do
  `scripts/check-caddy-logs.sh`): todo o caminho depois de
  `/galeria/` vira `[REDACTED]` (inclusive `/galeria/s/<pessoa>/…`), e aceita barras repetidas no
  começo (`^/*`; `//galeria/<token>`, que o Next atende com 308, também é redigido — revisão
  G13-09). `scripts/check-caddy-logs.sh` tem os casos (com `//galeria/` e `//convite/`) e
  `tests/unit/infra/caddy-log-redact.test.ts` aplica a regra do Caddyfile com o motor do
  JavaScript; cada fase acrescenta o seu prefixo e o seu caso.
- **Limites.** Cada área declara as suas entradas em `RATE_LIMITS` (`src/server/auth/rate-limit.ts`)
  com a convenção `<area>Page` (GET por IP), `<area>Action` (ações por link) e os específicos; Redis
  fora → 503 (falha fechada).
- **Revogação ao perder acesso.** `revokePublicLinksOfEmail(tx, { email, clientIds, now })`
  (`src/server/modules/public-links/revoke.ts`) chama, na mesma transação e nesta ordem,
  `revokeValidLinksOfEmail` (aprovações), `revokeGalleryLinksOfEmail` (galerias) e
  `revokeCommercialLinksOfEmail` (orçamentos e contratos, Fase 3, §37). Os três casos de uso de
  usuários (`toggle-user-active.ts`,
  `change-user-role.ts`, `client-membership.ts`) chamam só o agregador.

### Dinheiro, WhatsApp, lembretes e fuso (A.8 em parte, A.9 a A.11)

- **Dinheiro** (`src/shared/rules/money.ts`): `formatBrl(cents)` ("R$ 1.234,56" com inteiros, sem
  ponto flutuante), `parseBrlToCents(text)` (aceita "1.234,56", "1234,56", "R$ 1.234,56" e "1234";
  recusa "12.5", "1,234", mais de duas casas e negativo, com a mensagem de `MONEY_MESSAGES`),
  `assertCents` e `centsToInput`. O CSV continua com `buildCsv`, `csvField`, `csvText` e `CSV_BOM`
  de `src/shared/rules/metrics.ts`.
- **WhatsApp** (`src/shared/rules/whatsapp.ts`): `rawUrlEncode` saiu de `approvals.ts` para cá
  (approvals reexporta, sem mudar o comportamento), `normalizeWhatsAppPhone` (só dígitos, 55 na
  frente com 10 ou 11 dígitos) e `whatsAppUrl(phone | null, text)` (sem telefone, o `wa.me/` abre a
  escolha do contato). Cada área tem o seu texto (`whatsAppGalleryText`); a regra comum é que o
  texto leva o link e nunca um segredo (o PIN vai em mensagem separada).
- **Lembretes** (`src/shared/rules/reminders.ts`): `dueReminderStage({ now, dueAt, stages,
  currentStage, timeZone, catchUpDays })` devolve o próximo estágio devido ou `null`; cada estágio
  é `{ offsetDays, notBeforeLocal? }`, e `catchUpDays` limita o atraso aceito (uma fila parada não
  dispara três lembretes de uma vez).
- **Padrão de rotina** (vale para toda rotina nova): candidatos sem trava; por item, uma transação
  com `FOR UPDATE SKIP LOCKED` que confere de novo e **reivindica o estágio** com `UPDATE … WHERE
  stage = n - 1 RETURNING`; e-mail e push pelo `MailOutbox` com `flush()` depois do commit e sempre
  com `clientUlid`; resultado do job só com contagens e ULIDs (a rotina entra em
  `withoutClientText` de `tests/integration/lgpd/erase.test.ts`); **pula enquanto a lista da guarda
  de restauração estiver pendente ou ilegível** (`restoreListState()`), com o motivo no log;
  agendador em UTC fora de `INSTAGRAM_ROUTINES` (roda com a publicação automática desligada).
- **Fuso da agência** (`src/shared/rules/agency-time.ts`): `AGENCY_TIMEZONE = 'America/Recife'`,
  `agencyToday`, `agencyYear`, `endOfAgencyDay` e os auxiliares de dia local. Datas mostradas ao
  cliente ou digitadas para ele seguem o fuso do cliente (`displayTimezone(client.timezone)` e
  `localInputToUtc`), como o prazo e a validade da galeria.

### Arquivos, e-mail, notificações e telas (A.12, A.13, A.19)

- **Caminhos no storage.** Do cliente, em `clients/<id>/<área>/…` (as galerias em
  `clients/<id>/galerias/<ulid da galeria>/{prova,grade,zip}/…`), que sai inteiro na exclusão do
  cliente (`removeTree(clientFolder(id))`); da agência, em `agencia/<área>/…` (o logo da marca
  d'água em `agencia/marca-dagua/<sha256>.webp`, nunca sobrescrito), que não sai com cliente
  nenhum. `sweepOrphanClientFolders` só olha `clients/`; `agencia/` entra no `tar` do backup do
  volume como o resto de `STORAGE_PATH`. A Fase 2 usa só a porta da mídia (`/api/midia/enviar`); a
  porta de anexos (`/api/anexos/enviar`) veio na Fase 3 (subseção própria abaixo). Contato em
  negociação (sem cliente) guarda em `agencia/contatos/<ulid do contato>/…`, que sai com o contato
  ou, convertido, com o cliente.
- **Zip em stream.** `appendAndWait`, `appendStoredFile`, `finalizeArchive` e `zipResponseStream`
  saíram de `lgpd/export.ts` para `src/server/lib/zip-stream.ts`; a exportação LGPD e o .zip das
  galerias usam as mesmas funções (archiver, §14).
- **E-mail.** Template com `define({ schema, subject, text, sensitive, aboutClient })`; todo
  e-mail que fala de cliente leva `clientUlid` (marcador da limpeza LGPD da fila) e o ULID da
  entidade (`galleryUlid`); todo e-mail com link de token é `sensitive: true` (o job sai do Redis ao
  terminar). Os das galerias estão em `src/server/mail/templates/gallery-definitions.ts`.
- **Notificação in-app.** `insertNotification(tx, type, userId, data)` de
  `src/server/modules/notifications/records.ts`, com `data.client_ulid` sempre (a exclusão LGPD
  apaga por ele). `NotificationType` ganhou `GallerySelectionSubmitted` e `GalleryDeadlinePassed`;
  o mapa do importador passou a ser derivado de `LARAVEL_NOTIFICATION_TYPES` (só os tipos que
  existem no PHP).
- **Componentes.** `CopyButton`, `WhatsAppButton` e `MoneyInput` (`src/components/ui/`), além de
  `PublicShell` e `PublicUnavailable`; da Fase 3, `OtpInput` (subseção abaixo). Identidade da §33: REC RED só no acento (coração marcado,
  foco, ponto de gravação), sempre com texto junto; ação principal em tinta; 390 px sem rolagem
  lateral entre 320 e 390; alvos de 44 px.

### Código por e-mail (A.5, Fase 3)

- **Núcleo sem tabela** (`src/server/auth/email-otp.ts`): código de 6 números (`createOtpCode`),
  `otpHmac(ulidDoDesafio, código)` com a chave `deriveKey('email-otp')` (o HMAC amarra o código ao
  desafio: o mesmo número noutro desafio não vale), validade de 10 min (`OTP_TTL_MS`), 5 tentativas
  (`OTP_MAX_ATTEMPTS`), reenvio só depois de 60 s (`OTP_RESEND_INTERVAL_MS`) e `verifyOtp` sempre
  na mesma ordem: consumido → bloqueado → substituído → vencido (`now >= expires_at`) → HMAC em
  tempo constante.
- **Cada área guarda os seus desafios** com as colunas de `otpChallengeColumns()` (`_helpers.ts`):
  e-mail, `code_hmac` (nulo depois de usado ou invalidado), tentativas, envio, validade, consumo,
  invalidação e bloqueio. No comercial, `commercial_otp_challenges` (§37), apagada pela limpeza de
  30 dias e fora da exportação LGPD.
- **O erro conta.** A tentativa errada é gravada (commit) antes do 422, com quantas restam; a 5ª
  bloqueia e já anula o `code_hmac`. O desafio invalidado por um reenvio responde como substituído
  e não conta na espera do reenvio.
- **Envio depois do commit.** Quem pede o código cria o desafio na transação e manda o e-mail
  depois; se o e-mail não entra na fila, o desafio é invalidado numa transação curta e a resposta é
  503 ("Não conseguimos enviar o código agora…"), liberando outro pedido na hora.
- **Limites** (`RATE_LIMITS`): `otpSendLink` (3 por 15 min por alvo), `otpSendEmail` (6/h) e
  `otpSendIp` (10/h), reservados por `reserveOtpSendLimits` depois da validação do formulário e
  devolvidos se a conferência do documento falhar; `otpVerifyIp` (20 por 15 min), devolvido quando
  o código nem chegou a ser conferido. Redis fora → 503, sem desafio válido.
- **E-mail** `email-otp` (`otp-definitions.ts`, `otp-mail.tsx`): sensível, assunto sem o código,
  código só no corpo e na chave `otpCode` dos dados, com `subjectUlid` para a limpeza LGPD achar o
  job na fila.
- **Tela:** `OtpInput` (`src/components/public/otp-input.tsx`) é um `<input>` só
  (`inputmode=numeric`, `autocomplete=one-time-code`, `pattern=[0-9]*`, 16 px) por cima de seis
  caixas `aria-hidden`: o leitor de tela lê um campo com rótulo e valor; colar "123 456" ou
  "123-456" entra de uma vez (sem `maxLength`; `sanitizeOtp`, de `src/shared/rules/otp.ts`, limpa).
- **e2e:** o e-mail vai para o driver `log` e o spec troca o `code_hmac` do desafio aberto pelo de
  um código conhecido (`hmacOtpForApp`, `tests/e2e/app-crypto.ts`, a mesma derivação); o código
  nunca é lido do log.

### Documento com a marca e PDF (A.7, Fase 3)

- `src/server/documents/`: `fonts.ts` (Inter, Inter Tight e JetBrains Mono do
  `@fontsource-variable`, embutidas em `data:`; arquivo ausente lança), `brand-document.ts`
  (`wrapBrandDocument`: CSP `default-src 'none'`, símbolo SVG inline, tokens INK `#0A0A0A`, PAPER
  `#F4EFE6` e REC RED `#E63946` em variáveis `--rj-doc-*`; fundo branco por padrão, `paper: true`
  liga o PAPER), `brand-footer.ts` ("RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR · <referência> ·
  cód. <código> · pág. n/N", com `shortDocumentCode(sha256)`) e `render.ts` (`renderBrandPdf`, pelo
  mesmo `getPdfRenderer()` do relatório mensal, §28: Chromium sem rede e `blockedRequests`
  registrado).
- **O que se guarda é o fragmento.** Cada área monta o HTML do documento com funções puras
  (`escapeHtml` em todo texto do usuário, NUL e caracteres bidi tirados, nenhuma URL externa),
  guarda o fragmento e o `content_sha256` dele; o invólucro e o rodapé ficam fora do hash. A tela
  mostra o fragmento guardado byte a byte **depois** de conferir o hash; divergência → nada é
  mostrado, erro 500 e log com `alert: 'commercial_integrity'` (ligar à Saúde está em PENDENCIAS).
- **PDF fora da transação.** O job gera o PDF a partir do HTML guardado, grava o arquivo com o hash
  no nome e, numa transação curta, confere o hash do HTML e grava caminho e SHA-256 do PDF uma vez
  só. O renderizador é carregado por `import()` só dentro do job: com o import no topo, toda página
  que tocava o comercial puxava o `playwright-core` no `web`, e no standalone (imagem Docker e e2e)
  ele falha ao carregar (decisão do C11a; `src/server/modules/reports/pdf.ts` só importa tipos).
- Teste com o Chromium de verdade (`tests/integration/commercial/documents-pdf.test.ts`): o texto
  extraído tem "ORÇAMENTO 2026/112", "Escopo e valores", "Condições", "Nome, cargo e data" e o
  rodapé; `blockedRequests` vazio; `pdffonts` mostra Inter Tight e Inter.

### Numeração anual (A.8, Fase 3)

- `document_sequences(scope, year, last_value, updated_at)` com `DocumentSequenceScope` (`quote`,
  `contract`, `receivable`) e as funções de `src/server/lib/document-sequences.ts`:
  `nextDocumentNumber(tx, scope)` (`INSERT … ON CONFLICT … DO UPDATE … RETURNING`; o ano é o da
  agência pelo relógio do banco, `clock_timestamp() at time zone 'America/Recife'`),
  `setSequenceFloor` (piso por `greatest`: o número nunca volta), `peekNextDocumentNumber` e
  `readSequences`. `formatDocumentNumber` e `documentHeaderDate`
  (`src/shared/rules/document-number.ts`) dão "2026/112" e "14 SET 2026".
- **Número por último.** Quem numera chama `nextDocumentNumber` depois de todas as conferências e,
  depois dele, só escreve no banco, sem E/S externa: o rollback devolve o número (sem buraco).
  Teste: 20 envios simultâneos ganham 1 a 20; erro depois de alocar não gasta; virada de ano em
  Recife (02:59:59Z ainda é 2026, 03:00Z já é 2027); o índice único pega duplicata manual.

### Porta de anexos (A.12, Fase 3)

- `POST /api/anexos/enviar?alvo=<alvo>&id=<ulid>` (`src/server/lib/attachments.ts`), **fora do
  matcher do proxy** (o literal do matcher em `src/proxy.ts` e `tests/unit/lib/proxy-matcher.test.ts`;
  dentro dele, o proxy guardaria o corpo em memória e cortaria em 3 MB).
- **Autoriza antes de ler o corpo:** mesma origem → sessão (401) → alvo registrado em
  `ATTACHMENT_TARGETS` (404; `Object.hasOwn`, nada de `__proto__`) → policy do alvo (403) → estado
  do alvo (409) → limite por usuário (429) → só então lê. `Content-Length` acima do limite do alvo
  dá 413 sem ler; o tipo é o do conteúdo (`file-type`): MIME ou extensão falsos dão 415 e o
  temporário some.
- **Sem tabela:** o arquivo fica em `<pasta do alvo>/<uploadUlid>.<ext>` e o caso de uso que o usa
  acha caminho, tipo e SHA-256 por `findAttachmentUpload`. Alvo da Fase 3: `quote_acceptance`
  (print ou PDF do aceite informado, até 10 MB, PDF/JPEG/PNG/WebP, em
  `clients/<id>/comercial/anexos` ou `agencia/contatos/<ulid>/anexos`); a Fase 4 acrescenta os
  seus. A entrega do anexo é por route handler próprio de cada área, com a policy.

### `INTEGRITY_CHECKS` e triggers genéricos (A.3 e A.6, Fase 3)

- **`INTEGRITY_CHECKS`** (`tests/integration/db/schema.test.ts`): todo CHECK que não é de enum
  entra na lista com o motivo, com o nome `<tabela>_<regra>_check` (nunca
  `<tabela>_<coluna>_check`, reservado ao enum) e um teste de violação por SQL direto. O teste de
  schema recusa CHECK que não seja de enum nem esteja na lista. Os 14 do comercial:
  `commercial_settings_singleton_check`, `commercial_settings_validity_days_check`,
  `service_catalog_items_price_check`, `quotes_party_check`, `quotes_number_pair_check`,
  `quote_versions_totals_check`, `quote_versions_monthly_due_day_range_check`,
  `quote_versions_frozen_check`, `quote_items_quantity_check`, `quote_items_price_check`,
  `quote_installments_amount_check`, `quote_installments_due_check`,
  `commercial_links_target_check` e `quote_acceptances_document_check` (violados um a um em
  `tests/integration/commercial/immutability.test.ts`).
- **Funções genéricas** (no fim de `drizzle/0009_comercial.sql`): `recjota_forbid_update()` sem
  argumento recusa todo UPDATE; com argumentos, só deixa essas FKs `ON DELETE SET NULL` virarem
  nulas (a trilha comercial usa `recjota_forbid_update('actor_user_id')`); `recjota_forbid_delete()`
  sempre recusa (a Fase 4 liga na trilha dela); `recjota_frozen_row_changes(old, new, mutáveis,
  set_once, anuláveis)` compara a linha inteira (`to_jsonb`) menos as listas e devolve o que mudou,
  e é a base dos guardas de cada área (coluna nova nasce congelada sem editar o trigger). Todas
  lançam `P0001`, que `db-errors.ts` não traduz (é defeito de código, não do usuário).
- **`lock_version` por trigger:** `commercial_bump_lock_version()` soma 1 em todo UPDATE (o valor que
  o UPDATE tentar gravar é ignorado), no molde do `posts_bump_lock_version`, em
  `commercial_settings`, `service_catalog_items`, `commercial_leads`, `quotes` e `contracts`.
- No teste dos CHECKs de enum, os triggers de imutabilidade (`IMMUTABLE_TRIGGERS`) ficam desligados
  e os CHECKs de integridade retirados dentro de uma transação desfeita, para o erro que chega ser
  o do enum.

### LGPD, guarda de restauração e Saúde (A.14, A.15, A.17)

- **Ordem das travas** (`CLIENT_ROWS_LOCK_ORDER`, `src/server/modules/lgpd/erase.ts`): `posts,
  approvalLinks, approvals, socialAccounts, cloudConnections, galleries, galleryItems,
  galleryReviewers, galleryDownloads, mediaFolders, mediaAssets, …` — a mesma ordem dos casos de
  uso das galerias (`galleries → gallery_items → gallery_reviewers → gallery_downloads →
  media_folders → media_assets FOR SHARE`). A Fase 3 pôs `quotes` e `contracts` depois de
  `reportRequests` (a ordem dos casos de uso do comercial começa pelo orçamento). Cada fase
  acrescenta um caso a `tests/integration/lgpd/erase-lock-order.test.ts`. Detalhes na §30, na §36
  e na §37.
- **Guarda de restauração** (`src/shared/rules/restore-guard.ts`): cada tipo de link novo entra em
  `RevokedAccess` com `.default([])` na lista guardada (lista antiga continua legível);
  `WEBAPP_ONLY_REVOKED_KINDS` diz quais o SQL do `posts:laravel-rollback` não cita (as tabelas não
  existem no Laravel) e `laravelRevokedCounts` zera esses tipos na contagem impressa;
  `currentDatabaseIsEmpty` passou a olhar `galleries` (e, na Fase 3, `quotes` e
  `commercial_leads`). A Fase 3 criou a seção `sequences` da lista, compartilhada pelas fases que
  numeram documentos (`[{scope, year, last}]`, a maior por escopo e ano quando a lista soma; o
  after-restore sobe cada uma por `setSequenceFloor`), opcional no schema para a lista antiga
  continuar válida. Detalhes na §32, na §36 e na §37.
- **Saúde.** As filas novas aparecem sozinhas em "Jobs falhados" (`QUEUE_NAMES`). Linhas e alertas
  novos de cada fase ficam na §29 (da Fase 3, "Documentos comerciais", §37).

### O que a Fase 4 acrescentou (financeiro, §38)

- **Permissões e policies:** `finance.view` (owner e admin), `finance.manage` (owner e admin),
  `finance.receivables` (owner, admin e gestor; o gestor só nos clientes vinculados) e
  `finance.portal` (só `client_admin`), num bloco próprio (`FINANCE_MATRIX`, somado em
  `FULL_MATRIX`); dez policies em `WEBAPP_POLICIES_BY_TABLE` e duas tabelas em
  `WEBAPP_TABLES_WITHOUT_POLICY` (`finance_recurrence_amounts`, `finance_events`); total de 69
  tabelas no `policy-coverage` (o caso da fase mais nova é o único que confere o total).
  `settingPolicy.manageFinance` = `billing.manage` do Laravel (só o owner).
- **Schema:** 12 tabelas em `src/server/db/schema/finance.ts`, migration `0010_financeiro`, com
  21 CHECKs novos em `INTEGRITY_CHECKS`, os dois triggers de só-inclusão de `finance_events` em
  `IMMUTABLE_TRIGGERS` (nasceram com `recjota_forbid_update`/`recjota_forbid_delete` da 0009; desde
  a 0012 o de UPDATE chama `finance_events_guard()`, que só abre para a exclusão LGPD: "Revisão
  adversarial da Fase 4" no §38) e dois
  triggers próprios: `finance_entries_bump_lock_version` (a régua e o "Já paguei" não somam a
  versão) e `finance_payments_guard` (o recebimento só aceita o estorno). Valores em centavos
  `bigint`, datas de calendário em `date`.
- **Histórico:** o financeiro usa `finance_events` (sem FK, `created_at` por `clock_timestamp()`),
  não o `activity_log` (A.6 vale sobre o `auditWebappChange` que H.5 citava); nenhum evento guarda
  contato, e o único texto livre é o `reason` (motivo do cancelamento, do estorno, da nota não
  exigida), que a exclusão LGPD troca por texto fixo junto com o `client_ulid` (F415-01, §38).
- **Link público por token:** `/pagar/` em `PUBLIC_TOKEN_PREFIXES` e no regex do Caddy (o C14 já
  tinha posto); `FinanceChargeLinkRevokedReason` (`manual`, `reissued`, `restore`); estados da
  página na ordem cliente arquivado → revogado → vencido → cancelado → pago → em aberto.
- **Numeração anual:** o a receber usa o escopo `receivable` de `nextDocumentNumber` ("COBRANÇA
  2026/0123"), com o mesmo piso da seção `sequences` da guarda; o a pagar não é numerado.
- **Porta de anexos:** os alvos `finance_entry` e `finance_invoice` em `ATTACHMENT_TARGETS`. O
  código compartilhado ganhou o que o financeiro pedia sem mudar o `quote_acceptance`: `authorize`
  recebe os parâmetros da URL; o destino pode estreitar `kinds`, `maxBytes` e `messages` (XML só em
  `invoice_xml`, até 1 MB); gancho opcional `register` (a linha de `finance_files` nasce na mesma
  requisição, com o ULID do arquivo, e o arquivo guardado sai se o registro recusar); `rateLimit`
  opcional por alvo (`financeUpload`, 60 por hora); `originalNameOf` limpa o `X-Filename`.
- **Caminhos no storage:** a receber e nota em `clients/<id>/financeiro/<ulid>.<ext>` (saem com o
  cliente); a pagar em `agencia/financeiro/<AAAA>/<ulid>.<ext>` (pelo ano da competência); as
  cópias das notas de cliente excluído em `agencia/financeiro/<AAAA>/notas/<ulid>.<ext>`. Por isso o
  backup dos arquivos precisa levar `agencia/` (DEPLOY).
- **Dinheiro e CSV:** `splitCents`, `splitWithDownPayment` (o sinal usa o `applyBpsHalfUp` do C0) e
  `formatCentsCsv` no fim de `money.ts`; o CSV do financeiro reusa `csvText`, `buildCsv` e
  `CSV_BOM`.
- **Lembretes:** `dueFinanceReminder` usa `dueReminderStage` com o prazo no fim do dia do
  vencimento em Recife (`endOfAgencyDay`), para o lembrete "no dia" sair no próprio dia.
- **Rotinas:** `financeiro-diario` e `lembrar-cobrancas` seguem o padrão de rotina (seção 6 e
  "Dinheiro, WhatsApp, lembretes e fuso" acima); a primeira tem trava de sessão própria
  (`finance-daily`) e batimento `financeiro`.
- **E-mail, notificação e push:** templates `finance-pix-key-changed`, `finance-receipt`,
  `finance-recurrence-alert`, `finance-charge` e `finance-charge-reminder` (os dois sensíveis, com
  `entryUlid` e `linkUlid` para o descarte no envio) e `finance-payer-notified`; notificações
  `finance_payer_notified`, `finance_recurrence_alert` e `finance_pix_key_changed` (fora de
  `LARAVEL_NOTIFICATION_TYPES`, sempre com `client_ulid` quando falam de cliente).
- **Logger e limites:** `brcode`, `pix_key` e `boleto_line` no `SENSITIVE_KEYS`; `financeUpload`,
  `financePixKey`, `chargePageIp`, `chargePagePerLink`, `chargePayerNotice`, `chargePayerNoticeIp`
  e `chargeEmail` num bloco próprio de `RATE_LIMITS`.
- **Componentes:** `CopyButton` ganhou a prop opcional `manualMessage` (com o texto já à vista, a
  cópia recusada só manda tocar e segurar); `FinanceForm` ganhou `successOnPage` (o sucesso vai ao
  aviso do topo quando o formulário some da página ao dar certo; seção 38, "Telas").
- **LGPD, guarda e Saúde:** `financeRecurrences … financeFiles` no fim de
  `CLIENT_ROWS_LOCK_ORDER` e `detachClientFinance` antes do `DELETE` do cliente; `RevokedAccess.
  financeChargeLinks` (opcional; em `WEBAPP_ONLY_REVOKED_KINDS`) e a seção `finance` da lista;
  `currentDatabaseIsEmpty` passou a olhar `finance_entries`; a linha "Rotina do financeiro" da
  Saúde (seção 29).
- **Dependência:** `uqr@0.1.3`, versão exata (§14).

### Testes das peças

`tests/unit/shared/{money,whatsapp,reminders,agency-time,evidence,public-links,br-document,document-number}.test.ts`,
`tests/unit/auth/email-otp.test.ts`, `tests/unit/lib/proxy-matcher.test.ts`,
`tests/integration/commercial/{numbering,email-otp,attachments,documents-pdf,immutability}.test.ts`,
`tests/integration/db/schema.test.ts` (`INTEGRITY_CHECKS` e `IMMUTABLE_TRIGGERS`),
`tests/unit/enums/webapp-permission.test.ts`, `tests/unit/authz/policy-coverage.test.ts`,
`tests/unit/lib/security-headers.test.ts` (cabeçalhos dos prefixos de token),
`tests/integration/shell/proxy.test.ts` (o proxy aplica `publicTokenHeaders` e não grava
`Cache-Control` em `/galeria/`), `scripts/check-caddy-logs.sh` (o caminho de `/galeria/` não chega
ao log) e o e2e `tests/e2e/cache-cabecalhos.spec.ts` ("galeria por link: …").

## 36. Fase 2: galerias de prova e entrega, como ficou e decisões

A agência sobe as fotos de uma sessão, o cliente escolhe numa prévia com marca d'água (pelo link
pessoal ou pelo portal), a agência entrega as editadas e libera o download. O desenho é a Parte F de
`docs/ESPEC-FASES-2-4.md` (com os ajustes da Parte A, que prevalecem) e o plano foi o D.2 (G1 a
G12). Esta seção diz como ficou e registra as decisões tomadas no caminho.

### Onde fica

- **Schema:** `src/server/db/schema/galleries.ts` (9 tabelas; relações em `relations.ts`),
  migration `drizzle/0008_galerias.sql` com o trigger `gallery_submissions_immutable` acrescentado
  no fim. Enums em `src/shared/enums/gallery-*.ts` (status, modo, tipo do item, situação da prova,
  papel, regra do prazo, atalho do comentário, canal do envio, motivo do encerramento, situação do
  .zip e tipo de evento).
- **Regras puras:** `src/shared/rules/galleries.ts` (`GALLERY_LIMITS`, `extrasOf`,
  `selectionCounterText`, `releaseCheck`, `galleryTimeState`, `isSelectionLocked`,
  `nextReminderStage`, `nextExpiryNotice`, `visitorAccessState`, `watermarkHash`,
  `galleryProofHash`, `watermarkTileOffset`, `filenameStem`, `matchFinal`, `naturalCompare`,
  `lightroomList`, `parsePastedSelection`, `zipEntryName`, `submissionSnapshotSha256`,
  `whatsAppGalleryText`, `GALLERY_MESSAGES`). Zod em `src/shared/schemas/galleries.ts`; tipos e
  textos de tela em `src/shared/galleries-view.ts`.
- **Servidor:** `src/server/modules/galleries/` — `actions/*` (casos de uso da agência: `create`,
  `settings`, `items`, `reviewers`, `pin`, `publish`, `lifecycle`, `review`, `release`,
  `selection`), `access.ts` (link, cookie, ator do portal), `link-actions.ts` (ações do link e do
  portal), `transition.ts`, `records.ts`, `queries.ts`, `viewer.ts` e `pages.ts` (dados das telas),
  `proofs.ts` e `watermark.ts` (provas), `downloads.ts` e `delivery.ts` (download e .zip),
  `export.ts` (CSV e Lightroom), `routines.ts`, `notify.ts`, `media-guard.ts`, `revoke.ts`,
  `health.ts`, `watermark-settings.ts` e `watermark-requests.ts`, `form-actions.ts`.
- **Telas:** `src/app/painel/galerias/` (lista, `nova`, detalhe com as abas em `[ulid]/_abas/` e o
  comprovante em `[ulid]/comprovante/[rodada]`), `src/app/galeria/[token]/page.tsx` (público) e
  `src/app/portal/galerias/` (portal); componentes em `src/components/galleries/admin/` e
  `src/components/galleries/viewer/` (o mesmo `GalleryViewer` no link e no portal).
- **Rotas de arquivo:** `/api/galerias/itens/[ulid]/[variante]` (sessão), `/api/galerias/entregas/[ulid]`
  (.zip com sessão), `/api/galerias/[ulid]/escolha.csv`, `/api/galerias/[ulid]/previa-marca` e
  `/api/galerias/marca-dagua/logo`; no público, `/galeria/s/[pessoa]/midia/[item]/[variante]`,
  `/galeria/s/[pessoa]/baixar/[item]` e `/galeria/s/[pessoa]/pacote/[download]` (cookie da pessoa).

### Modelo de dados

| Tabela | Para quê |
|---|---|
| `galleries` | a galeria do cliente: modo (Seleção e entrega / Só entrega), status, pacote e preço da extra (centavos, `bigint`), prazo e validade (UTC), paciente, PIN cifrado com `pin_version`, marca d'água (`watermark` jsonb + `watermark_hash`), rodada, `selection_version`, `release_version`, estágios de lembrete e aviso, `lock_version` |
| `gallery_items` | uma mídia da biblioteca na galeria: posição, nome original, `filename_stem` (minúsculas, sem extensão), destaque, prova e grade (`proof_status`, caminhos, `proof_watermark_hash`), editada (`final_media_asset_id`) ou link `https://` do vídeo final, `released_at` |
| `gallery_reviewers` | quem escolhe: pela pessoa do link (`token_hash` unique + `token_encrypted`, `link_version`, revogação, falhas de PIN, trava) ou pelo usuário do portal (`user_id`, sem link) |
| `gallery_selection_items`, `gallery_suggestions` | a escolha compartilhada (unique por galeria e item: o coração é idempotente) e as sugestões por pessoa |
| `gallery_comments` | pedido de ajuste (atalho ou texto) e resposta da agência, com "Ajuste feito" |
| `gallery_submissions` | comprovante imutável de cada rodada (snapshot ordenado, `snapshot_sha256`, IP e navegador, extras e total); o trigger só deixa mudar `reopened_*`, `extras_paid_*`, `updated_at` e as FKs que viram nulas |
| `gallery_events` | atividade e acesso (abriu, PIN errado, link bloqueado, enviou, baixou…), com IP e navegador só nos eventos de acesso; nunca token, PIN ou URL |
| `gallery_downloads` | o .zip de uma liberação (`release_version`), com unique parcial dos ativos |

Todas com `client_id` → `clients` em cascata e índice próprio. Nenhuma coluna nova em tabela do
Laravel: a marca padrão e o logo ficam em `settings` (`galleries.watermark_default` e
`galleries.watermark_logo`, `client_id` nulo, upsert próprio fora de `AGENCY_SETTING_KEYS`). A foto
da galeria **é** uma mídia da biblioteca (`media_assets`): envio em stream, deduplicação, nuvem,
exclusão e LGPD continuam como estão; `gallery_items.media_asset_id` é `no action` e a exclusão da
mídia avulsa recusa foto que está numa galeria ("Esta foto está na galeria "…". Tire-a da galeria
antes de excluir.").

Transições só por `transitionGallery` (`transition.ts`, no molde de `transitionPost`): `draft →
open` (publicar) ou `→ delivered` (modo "Só entrega"), `open → submitted` (envio ou registro pela
agência), `open/submitted → delivered` (liberar), `submitted/delivered → open` (reabrir, rodada +
1), qualquer publicada `→ closed` e `closed → status_before_close` (reativar). "Prazo vencido",
"Travada pelo prazo" e "Expirada" são calculados (`galleryTimeState`), não status.

### Casos de uso e travas

- **Padrão da agência:** Zod → carregar por ULID sem escopo (inexistente ou de cliente arquivado
  404) → policy (403) → transação → `auditWebappChange`/`recordActivity` com `properties.client_id`
  → `MailOutbox` depois do commit. Ordem das travas igual à da exclusão LGPD; a galeria é travada
  com `FOR NO KEY UPDATE` (não bloqueia o `FOR KEY SHARE` das FKs de eventos e escolhas).
- **`lock_version` só nos formulários da agência** ("Salvar configurações", "Salvar marca d'água"):
  o coração do cliente soma `selection_version`, nunca `lock_version`, para não dar 409 a quem edita.
- **Escolha concorrente:** `setSelected` faz `UPDATE galleries SET selection_version = … WHERE status
  = 'open' RETURNING` antes do `INSERT … ON CONFLICT DO NOTHING`/`DELETE`; o envio confere a versão
  vista na revisão ("A escolha mudou enquanto você revisava…") e é idempotente para a mesma pessoa
  e o mesmo snapshot.
- **Liberação por contagem:** `releaseCheck` exige o motivo quando a liberação passa do pacote sem
  as extras pagas ("Liberar sem pagamento"); o escopo é "As escolhidas", "Todas as fotos da galeria"
  ou "Escolher quais". Liberar mais fotos numa galeria entregue só soma `release_version`, e o .zip
  da liberação anterior passa a `expired`.
- **Editadas pareadas pelo nome:** o envio com `papel=final` liga a editada à foto de mesmo
  `filename_stem` (`matchFinal`: caixa, extensão e sufixos `-editada`, `-edit`, `_edit`, `-final`,
  ` (1)`); sem par ou com dois candidatos, a agência escolhe na aba Entrega.
- **Registro pela agência:** "Colar lista" (`parsePastedSelection`: "12, 15 e 33", "#12", "IMG_1203
  IMG_1207") cria a submissão com canal `agency`, o motivo e o IP de quem está na agência.

### Provas e marca d'água

- Job `generate-gallery-proof` (fila `galleries`, concorrência 1, sharp): prova de 1600 px (WebP
  q75) e grade de 480 px (q70), sem metadados (EXIF e GPS ficam de fora), em
  `clients/<id>/galerias/<galeria>/{prova,grade}/<item>-<hash8>.webp`. A prova anterior continua no
  ar até a nova ficar pronta (o nome tem o hash; o arquivo velho só sai depois do commit). O
  `UPDATE` confere o hash da galeria na mesma instrução: marca trocada no meio → descarta.
- **`watermark_hash = galleryProofHash(config, watermarkOnGrid)`** (decisão do G3): o hash da marca
  (`sha256(canonicalJson(config) + WATERMARK_RENDERER_VERSION)`) e, com "Marcar também as miniaturas
  da grade" ligado, um derivado dele — a grade muda, então a prova é refeita. Mudar o desenho da
  marca sobe `WATERMARK_RENDERER_VERSION`.
- **O mosaico gira inteiro** (decisão do G3): o bloco de texto (SVG com escape, fontes do
  `Dockerfile`) ou o logo (WebP com alfa) é repetido num padrão que é girado como um todo, com o
  deslocamento `watermarkTileOffset(itemUlid)` por foto (a mesma marca não cai no mesmo lugar em
  todas as fotos, o que dificulta remover por diferença).
- **Logo só PNG ou WebP** (decisão do G3), guardado por sha256 em `agencia/marca-dagua/`. A galeria
  nasce com uma **cópia** da marca padrão (mudar o padrão não mexe nas galerias existentes, e a tela
  diz isso).
- **`jobId` da prova:** item + 12 caracteres do hash (enfileirar de novo com a mesma marca não
  duplica); a reenfileirada da rotina acrescenta a tentativa (`s<updated_at em ms>`), e o caso de
  uso que reenvia acrescenta `v<lockVersion>` ou `r<ms>` (decisão do G3). Defeito do arquivo →
  `failed` ("Falhou ao preparar"); erro do servidor (disco, banco, logo ausente) → o job falha e a
  prova fica `pending`.
- **Prova presa cujo job foi para "Jobs falhados":** a rotina horária reenfileira o que está
  `pending` há mais de 15 min e, antes, tira do conjunto dos falhos os jobs **falhos** do mesmo item
  e da mesma marca (`removeFailedProofJobs`: o do caso de uso e o da rotina com aquela tentativa);
  sem isso o BullMQ recusaria outro job com o mesmo id e a prova não voltaria sozinha. Com um erro
  que persiste (logo ausente), o job falha a cada hora e aparece uma vez só em "Jobs falhados"; com
  o Redis fora, a passada para no primeiro item e a hora seguinte tenta de novo. "Tentar de novo"
  em Configurações › Saúde do sistema continua valendo (polimento da Fase 2, abaixo).
- Publicar exige todas as provas prontas ("Ainda estamos preparando N prévias…"). Vídeo não passa
  pelo worker: a prova é o export leve (até 100 MB) e a grade usa a miniatura da biblioteca.
- **Prévia ao vivo** (`/api/galerias/[ulid]/previa-marca`): WebP de 800 px gerado na hora numa foto
  da galeria, sem gravar. Em Configurações › Galerias (marca padrão), sem galeria para usar, a tela
  mostra só um esboço em CSS ("Esboço da marca. A prévia de verdade aparece na aba Configurações de
  cada galeria."; decisão do G9).

### Link, PIN e sessão do visitante

- Um link por pessoa (`/galeria/<token>`): `token_hash` para a busca e `token_encrypted`
  (`encryptSecret`) para "Copiar link", "Lembrar pelo WhatsApp" e os lembretes — a exceção da A.4:
  reemitir a cada lembrete derrubaria quem está escolhendo. "Gerar link novo" troca hash e cifrado
  e soma `link_version` (as sessões abertas caem na hora); "Desativar link" grava a revogação.
- PIN de 6 dígitos por galeria (gerado pelo sistema, cifrado, conferido com `safeEqual`), em
  Configurações › Acesso (decisão do G9: a aba Pessoas só mostra a situação, com o atalho "Mudar em
  Configurações › Acesso"). "Ver PIN" é auditado sem o valor. Força bruta: `galleryPin` (5 por 15 min
  por pessoa, reservado antes de conferir), `galleryPinIp` (20 por hora por IP) e a trava
  persistente depois de 10 erros seguidos ("Link bloqueado"). Trocar o PIN soma `pin_version`.
  Galeria com paciente exige PIN e validade de no máximo 90 dias e não aparece para o
  `client_viewer`.
- **Sessão:** cookie `rjg_<ulid da pessoa>` = `signPayload({ r, lv, pv })` (propósito
  `gallery-session`), 12 h com PIN e 30 dias sem, nunca além da validade, `HttpOnly`, `SameSite=Lax`,
  `Path=/galeria`. Só a Server Action de entrada grava o cookie: o GET da página não muda nada (a
  prévia do WhatsApp não conta como "abriu"), e "abriu" conta no máximo uma vez a cada 30 min por
  pessoa. Toda mídia e todo download conferem assinatura, `lv`, `pv`, pessoa, galeria, cliente e
  que o item é da galeria da pessoa — cookie de uma galeria com item de outra dá 404.
- **Mídia pública:** a prova e a grade saem com `private, max-age=600` e `nosniff`; a foto liberada
  sai por `/baixar/` como `attachment` com o nome do arquivo entregue, `Range` e `private,
  no-store`; antes da liberação, 404. As imagens não passam pelo Redis (só a sessão é conferida).
- **Limites** (`RATE_LIMITS`): `galleryPage` 120/10 min por IP, `galleryEnter` 30/10 min por IP,
  `galleryPin`, `galleryPinIp`, `galleryAction` 600/10 min por pessoa, `gallerySubmit` 10/h,
  `galleryDownload` 600/h por pessoa e `galleryZip` 5/h por galeria.

### Entrega, .zip, CSV e Lightroom

- Download por foto: a editada, se houver, senão o original, byte a byte, com `Range`.
- **.zip** (job `build-gallery-zip`, fila `deliveries`, concorrência 1): só as liberadas, sem
  compressão (`store`), ZIP64 acima de 4 GiB, teto de 8 GiB (`GALLERY_LIMITS.zipMaxBytes`); antes
  de montar, `statfs(STORAGE_PATH)` exige livre ≥ estimado × 1,1 + 5 GiB de reserva (senão 503 com
  "O servidor está sem espaço para montar o arquivo agora…" e a agência avisada). Guardado 7 dias em
  `clients/<id>/galerias/<galeria>/zip/<pedido>.zip`; o unique parcial devolve o pedido ativo da
  mesma liberação; o e-mail `gallery-zip-ready` leva o link da galeria, nunca o do arquivo.
  "Tentar de novo" de um `build-gallery-zip` falho reabre o pedido (`failed → pending`) ou, se a
  liberação mudou, só tira o job da lista com o aviso próprio (`retryZipResolvedMessage`).
- **CSV** (`/api/galerias/[ulid]/escolha.csv`, `viewActivity`): uma linha por foto da galeria, na
  ordem do número, com `Número;Arquivo;Escolhida;"Sugerida por";Liberada;"Pedidos de ajuste"`, BOM,
  `csvText` contra fórmula, `attachment` com o nome "Escolha - {cliente} - {título}.csv" (ASCII em
  `filename`, UTF-8 em `filename*`) e `no-store`.
- **Lightroom:** "Copiar nomes para o Lightroom" copia os nomes sem extensão separados por ", " e
  diz onde colar ("No Lightroom: Biblioteca › Filtro › Texto › Nome do arquivo › Contém, e cole.").
- **Comprovante:** página imprimível por rodada (`/painel/galerias/[ulid]/comprovante/[rodada]`)
  com o código do comprovante (`snapshot_sha256`); "Imprimir ou salvar em PDF" usa o CSS de
  impressão (sem PDF gerado no servidor).

### Rotinas, avisos e e-mails

- `galerias-rotina` (`25 * * * *`, job `gallery-routines` na `default`): lembretes do prazo (3 dias
  antes, no dia a partir das 09:00 do cliente e 2 dias depois, reivindicando o estágio), aviso à
  equipe do prazo vencido (`GalleryDeadlinePassed`), avisos de validade (7 dias e 1 dia antes),
  encerra as vencidas (`closed_reason = 'expired'`), expira os .zip vencidos e reenfileira as
  provas presas há mais de 15 min.
- `galerias-limpeza` (`40 3 * * *`, `gallery-cleanup`): apaga prova e grade das galerias encerradas
  há mais de 90 dias (voltam a `pending`; reativar reenfileira), a trilha com mais de 365 dias (PIN
  errado e link bloqueado, 90), em lotes de 1.000 com `SKIP LOCKED`, as pastas de galeria sem
  registro e os .zip sem pedido ativo.
- As duas só guardam contagens, estão em `withoutClientText`, ficam fora de `INSTAGRAM_ROUTINES` e
  pulam com a lista da guarda pendente ou ilegível.
- E-mails (todos sobre o cliente, com `clientUlid` e `galleryUlid`; os com link são `sensitive`):
  `gallery-invite`, `gallery-reminder`, `gallery-expiring`, `gallery-submitted` (equipe),
  `gallery-receipt`, `gallery-reopened`, `gallery-released` e `gallery-zip-ready`. Notificação
  in-app `GallerySelectionSubmitted` na transação do envio; push "Escolha recebida — {cliente}" à
  equipe (`publishingManagers` + quem criou, filtrado por `receivesAgencyPush`).

### Brecha fechada na mídia do cliente

Antes, o `client_admin` e o `client_viewer` abriam `/api/midia/<ulid>/original|preview` de qualquer
mídia do próprio cliente. Agora `resolveMediaFile` (`src/server/modules/media/delivery.ts`) responde
404, em todas as variantes e para quem não é da agência, à mídia presa a item de galeria (como
foto ou como editada) ainda não liberado e fora de post não excluído (`isUnreleasedGalleryMedia`,
`media-guard.ts`). A mídia que também está num post continua servida (o portal de aprovação não
muda).

### Telas da agência

- **Lista** (`/painel/galerias`) com filtros Cliente e Situação (inclui "Prazo vencido"), cartão
  por galeria e estado vazio com o próximo passo; **Nova galeria** com prazo (7 dias) e validade (90
  dias) já preenchidos e "Mais opções" recolhido; página do cliente com a seção Galerias (as 5
  últimas) e o bloco "Galerias pedindo ação" no painel inicial (escolhas para entregar, seleções
  paradas há mais de 7 dias, prazos nos próximos 3 dias; "Nenhuma galeria pedindo ação hoje.").
- **Detalhe com abas** (`?aba=fotos|pessoas|escolha|entrega|atividade|configuracoes`, chips roláveis
  no celular): Fotos (envio direto com `?galeria=`, "Adicionar da biblioteca", destaque, tirar),
  Pessoas (quem decide e quem sugere, links, WhatsApp, PIN em resumo), Escolha (quem enviou,
  Lightroom, CSV, comprovante, extras pagas, reabrir, registrar pela agência, ajustes), Entrega
  (editadas, liberar, .zip), Atividade ("Ainda não abriu", nunca "0 visitas") e Configurações
  (dados, marca d'água com a prévia, Acesso, encerrar, reativar, excluir).
- **Número da foto = ordem de entrada na galeria** (decisão do G9/G10): é o mesmo número no CSV, no
  comprovante, no "Registrar escolha pela agência" e na grade do cliente ("Foto 37" é a 37ª); a grade
  da agência mostra em ordem natural do nome, com o número ao lado.
- O criador monta o rascunho e sobe as editadas, mas não publica, não mexe em links nem libera: as
  abas dizem "Peça a um gestor para publicar e enviar o link." e "Peça a um gestor para liberar o
  download.".

### Telas do cliente (link e portal)

- **Um componente para os dois caminhos** (decisão do G10): as ações recebem um `ViewerTarget`
  (`{ kind: 'link', token }` ou `{ kind: 'portal', galleryUlid }`, `link-actions.ts`); o link usa a
  sessão do cookie e o portal, o `RequestContext` e a policy. O token só aparece nos links de filtro
  da própria página.
- **Portal:** "Fotos" substitui "Arquivos" e entra na barra inferior (Seu painel, Calendário,
  Aprovações, Fotos); o cartão "Fotos esperando sua escolha" fica no "Seu painel". O `client_admin`
  decide e o `client_viewer` sugere (sem galeria de paciente). A pessoa do portal entra em
  `gallery_reviewers` na primeira visita à página (no GET, `portalGalleryActor`, com `ON CONFLICT DO
  NOTHING`: decisão do G10, porque o portal já tem sessão e a pessoa precisa existir para sugerir).
  Rascunho no portal responde 404 (`/portal/galerias/[ulid]/not-found.tsx`), de outro cliente ou com
  paciente para quem não decide, 403.
- **Página pública:** boas-vindas com "Ver as fotos" (ou "Digite o PIN"), aviso de uso dos dados,
  grade com filtros (Todas, Destaques, Escolhidas, Não escolhidas, Sugeridas; Liberadas depois da
  liberação), coração de 44 px com `aria-pressed`, contador com `aria-live="polite"`, preço da extra
  antes de escolher ("Agora não" / "Incluir como extra"), foto ampliada com setas e Esc, pedidos de
  ajuste com atalhos, revisão com o aceite das extras, escolha travada depois do envio e, liberada,
  "Baixar" por foto e "Baixar todas (.zip…)" com a dica de celular. Limite estourado no GET mostra a
  tela "Muitas tentativas em pouco tempo" (decisão do G10).
- **Dissuasão honesta:** só na prova (`draggable={false}`, menu de contexto bloqueado,
  `-webkit-touch-callout: none`), nunca nos botões de baixar; o texto diz que a marca dificulta, mas
  não impede prints.
- **Foco devolvido nos diálogos sem gatilho** (decisão do G11): o Radix Dialog só devolve o foco ao
  `DialogTrigger`; a foto ampliada, a revisão e o aviso da foto extra abrem por estado, e o foco
  caía no `<body>` ao fechar. `useReturnFocus` (`src/components/galleries/viewer/return-focus.ts`)
  guarda o elemento focado ao abrir (`onOpenAutoFocus`) e o devolve em `onCloseAutoFocus` quando ele
  ainda está na página. O e2e confere o foco de volta no coração (aviso da extra), no botão de envio
  ("Voltar e ajustar") e no botão da foto (Esc na foto ampliada).

### LGPD, guarda de restauração e Saúde

- **Exportação:** `galerias.json`, `galerias_itens.json`, `galerias_pessoas.json`,
  `galerias_escolhas.json`, `galerias_sugestoes.json`, `galerias_comentarios.json`,
  `galerias_envios.json` (com IP e navegador), `galerias_eventos.json` e `galerias_downloads.json`;
  `EXPORT_OMITTED_BY_TABLE` tira `pin_encrypted`, `watermark_hash` e os contadores de versão das
  galerias, os caminhos e o hash das provas, `token_encrypted` (o `token_hash` já sai por
  `EXPORT_SECRET_COLUMNS`) e o caminho do .zip. Provas e .zip não entram (refazem-se; os originais e
  as editadas são os da biblioteca, em `midias.json`).
- **Exclusão:** em cascata pelo cliente, com a ordem das travas da §35; as pastas saem com
  `clients/<id>/` depois do commit; a limpeza da fila acha os e-mails das galerias pelo
  `clientUlid` e pelos ULIDs das galerias do cliente. Teste de corrida exclusão × ação da galeria em
  `tests/integration/lgpd/erase-lock-order.test.ts`.
- **Guarda de restauração:** `RevokedAccess.galleryLinks` (ULIDs das pessoas com link desativado ou
  reemitido depois do ponto e todos os links das galerias com PIN trocado depois do ponto) e
  `RevokedAccess.closedGalleries` (encerradas depois do ponto). O `posts:after-restore` desativa de
  novo e volta a encerrar; o `posts:laravel-rollback` não cita esses tipos no SQL e avisa que as
  galerias saem do ar (as tabelas não existem no Laravel).
- **Saúde (§29):** linha "Galerias" ("Prévias aguardando há mais de 15 min: N", amarela acima de 0,
  e "Arquivos .zip guardados: N (X MB)") e linha "Espaço em disco" (amarela a partir de 80%,
  vermelha a partir de 90%, "indisponível" se o `statfs` falhar), com o alerta `espaco_em_disco`.

### Decisões registradas

- Constantes em `GALLERY_LIMITS` (7 dias do .zip, 8 GiB, reserva de 5 GiB, 90 dias da prova, 1.000
  fotos por galeria), sem variável de ambiente nova (D19 da ESPEC; variáveis ficam para "Depois").
  A única exceção é só de teste (achado FINAL-02): `E2E_GALLERY_ZIP_DISK_RESERVE_BYTES` troca a
  reserva do .zip no servidor do e2e (o `playwright.config.ts` passa 64 MiB), porque com os 5 GiB
  os specs do .zip falhavam com "O servidor está sem espaço…" em toda máquina com menos de ~5 GiB
  livres. Vale como a `INTEGRATIONS_FAKE_BASE_URL` (seção 24): o `env.ts` recusa no boot em
  produção de verdade (`NODE_ENV=production` com `APP_URL` fora de loopback), onde a reserva fica
  nos 5 GiB (`tests/unit/lib/env.test.ts`); a conta "estimativa × 1,1 + reserva" é
  `zipRequiredFreeBytes` e a decisão é `zipHasRoom` (livre igual ao exigido aceita; fronteira exata
  em `tests/unit/galleries/delivery.test.ts`); `tests/unit/e2e/playwright-config.test.ts` importa o
  `playwright.config.ts` e trava os 64 MiB no servidor do app. O `globalSetup` do Playwright
  (`tests/e2e/disk-guard.ts`) para a suíte antes do primeiro teste se o disco do STORAGE_PATH do
  e2e tiver menos que essa reserva mais 256 MiB, dizendo quanto liberar.
- `src/server/modules/public-links/tokens.ts` mínimo (G3): só emitir, ler e montar a URL; o resto
  do link (estados, cookie) é de cada área.
- O ULID do item nunca é o da mídia (o cliente não recebe o ULID de uma mídia da biblioteca); das
  outras pessoas, só o primeiro nome ("Júlia sugeriu"; "Quem envia a escolha é Dra. Ana.").
- Página pública 200 com o estado (410 só em ação e arquivo); `notFound()` só para token
  inexistente ou de cliente excluído.
- Nada de dependência nova: sharp e archiver já estavam (§14).

### Revisão adversarial da Fase 2: achados e correções

A revisão (passo G13) procurou furos de tenancy, de entrega e de tela com sondas e mutações numa
cópia da árvore; o passo G14 corrigiu tudo o que tinha severidade alta e média e os de baixa que
eram pequenos. Cada correção tem teste que falhou antes dela (ou com a mutação que a revisão usou)
e passa depois.

- **G13-01 (alta, só teste).** Nada quebrava se `itemOfSession` deixasse de filtrar `gallery_id`
  (o cookie da pessoa da galeria A abriria a prova e o download da galeria B do mesmo cliente). O
  código estava certo; faltava a prova. `tests/integration/galleries/media-routes.test.ts` chama
  `/galeria/s/[pessoa]/midia/[item]/prova|grade`, `/baixar/[item]` e `/pacote/[download]` com o
  cookie válido de A e o item (liberado, com arquivo) e o .zip pronto de B: 404, com o controle
  positivo na própria galeria. Falha com a mutação em `itemOfSession` e com a mesma em
  `resolveZipDownload` (visitante).
- **G13-02 (alta, só teste).** Nada quebrava se a rota pública ou a da sessão servissem o preview
  ou o original no lugar da prova ausente. O mesmo arquivo de teste tem a foto sem prova (coluna
  nula) e com a prova expurgada (arquivo apagado), com original, preview e miniatura no disco:
  404 para o visitante e para o `client_admin` (`/api/galerias/itens/<ulid>/prova|grade`); 200 com
  o derivado da biblioteca (nunca o original) para a agência. Falha com `agencyFallback: true` em
  `resolveVisitorMedia` ou em `resolveSessionItemFile`.
- **G13-03 (média).** O .zip levava o export leve do vídeo entregue pelo link do master. Agora uma
  regra pura decide o que sai (`galleryDeliverySource`: editada válida, senão o link, senão o
  original) e vale para o download por foto (`deliveredFile`: editada excluída + link → 303 para o
  link), para o .zip (`releasedFiles` pula o item `link` e conta `linkOnly`) e para a tela (o
  tamanho "cerca de …" não soma esses vídeos; `delivery.linkOnlyCount` mostra "1 vídeo vem pelo
  link do arquivo original e não entra no .zip: toque em Baixar no próprio vídeo."; só vídeos por
  link liberados → sem "Baixar todas", e o pedido responde 409 `zipOnlyLinks`). O link do master
  nunca aparece na página. Testes: `zip.test.ts` (G13-03), `viewer-pages.test.ts` (G13-03) e
  `tests/unit/galleries/delivery.test.ts`.
- **G13-04 (média).** A editada enviada pelo upload (`?galeria=&papel=final`) somava
  `release_version` sem expirar os .zip ativos nem apagar o arquivo: o pronto sumia da tela mas
  ficava no disco 7 dias, e um pendente daquela versão podia terminar `ready` e mandar o e-mail
  "Seu arquivo .zip está pronto". `attachUploadedItem` usa agora o mesmo
  `bumpReleaseIfReleased` do "Trocar editada" (exportado de `actions/release.ts`: soma a versão e
  expira pronto e pendente na transação) e apaga os arquivos depois do commit
  (`removeDownloadFiles`). A mesma editada enviada de novo não muda nada (nem a versão). Teste:
  `zip.test.ts` (G13-04).
- **G13-05 (média).** Depois de "Ver as fotos" ou do PIN certo, o cartão de entrada some na
  releitura e o foco caía no `body`. `EnterGallery` pede o foco (`requestViewerHeadingFocus`, em
  `return-focus.ts`, válido por 15 s e consumido uma vez) e a `GalleryViewer`, ao montar, põe o
  foco no próprio `h1` (`tabIndex={-1}`) se ninguém o levou para outro lugar. Na abertura direta
  da página (cookie já válido) o foco não é movido. Teste: e2e `galeria-cliente.spec.ts` (G13-05),
  celular e desktop.
- **G13-06 (baixa).** Com nome de pessoa ou título longos sem espaço, a entrada do link e a aba
  Fotos do painel rolavam de lado (até 647 px a 320). `[overflow-wrap:anywhere]` no texto de
  boas-vindas e na dica da biblioteca. Testes: e2e com nomes de 90+ caracteres e `expectFitsPhone`
  na entrada, na grade e nas seis abas do painel.
- **G13-07 (baixa).** Liberar entre a leitura da galeria e o INSERT do pedido de .zip fazia o
  pedido nascer na versão velha e expirar em silêncio (a pessoa ouvia que receberia e-mail). A
  transação do pedido relê `release_version` com `FOR SHARE` (espera um `releaseDownloads` em curso
  e o impede até o commit; `FOR KEY SHARE` não serviria, porque não conflita com o
  `FOR NO KEY UPDATE` do `lockGallery`) e, se mudou, devolve o pedido ativo da versão nova ou refaz
  a lista e grava o pedido nela. Ordem de travas: galeria → pedido → cliente. Teste: `zip.test.ts`
  (G13-07), com a liberação feita dentro do `freeBytes`.
- **G13-08 (baixa).** No domínio do site, `/api/midia/enviar` (fora do matcher) respondia ali
  mesmo. Ver §33: `siteHostRedirect` na rota. Teste:
  `tests/integration/media/upload-site-host.test.ts`. O `GET` foi fechado no polimento (abaixo); o
  `/_next/image` fica como decisão registrada na §33.
- **G13-09 (baixa).** O regex de log do Caddy não redigia `//galeria/<token>`. Ver §35 ("Log do
  Caddy"). Teste: `tests/unit/infra/caddy-log-redact.test.ts`; a prova com o Caddy de verdade é o
  `scripts/check-caddy-logs.sh` no CI (não há Docker nesta máquina).
- **G13-10 (baixa).** Textos do .zip para o cliente: `zipNothingReleased(agência)` diz que a agência
  avisa quando liberar; a agência recebe `zipNothingReleasedAgency` ("Libere as fotos na aba
  Entrega…"); o conflito do "Baixar todas" deixou de usar o texto da agência ("enquanto você
  decidia") e usa `zipChanged` (cliente: toque em "Baixar todas" de novo) ou
  `zipChangedAgency` ("Preparar .zip"). Testes: `zip.test.ts` (G13-10) e
  `tests/unit/galleries/delivery.test.ts`.

### Polimento da Fase 2

Depois da revisão, uma frente fechou o que ainda incomodava nas galerias (sem migration):

- **Prévia parada com o job em "Jobs falhados":** a rotina horária tira o job falho antigo e
  reenfileira (`removeFailedProofJobs`, em "Provas e marca d'água" acima). Teste:
  `tests/integration/galleries/routines.test.ts` ("prévia parada com o job em 'Jobs falhados'
  (polimento da Fase 2)"), que falha sem a correção.
- **Foto ampliada:** "Foto anterior", "Próxima foto" e "Fechar a foto" ganharam `title` igual ao
  `aria-label` (a convenção "Como ler" do MANUAL). No desktop, com o formulário de comentário
  abaixo da foto, o contêiner da imagem encolhia e a imagem cobria o botão "Sugerir"/"Incluir"; o
  contêiner passou a `flex-[1_0_auto]` (cresce, não encolhe; o diálogo já rola). Testes:
  `tests/unit/galleries/viewer-ui.test.tsx` e o e2e `tests/e2e/galeria-polimento.spec.ts`.
- **Destaque na grade da agência:** o botão diz "★ Destaque" com a foto destacada e "☆ Destacar"
  sem, mantendo o `aria-pressed`; o nome acessível segue o texto visível sem a estrela, mais o nome
  do arquivo ("Destacar: IMG_0001.jpg"), para o rótulo falado conter o que se vê (WCAG 2.5.3).
  Desvio consciente do padrão ARIA (com `aria-pressed` o ideal seria rótulo fixo): o texto muda com
  o estado e o nome muda junto. Funções puras `highlightToggleText` e `highlightToggleName` em
  `src/shared/galleries-view.ts`; teste em `tests/unit/galleries/admin-ui.test.tsx`.
- **Domínio do site:** `GET /api/midia/enviar` com o mesmo 308 do `POST` (§33); o `/_next/image`
  fica como decisão registrada na §33.
- **"Remover acesso":** o texto do diálogo saiu da página para `MESSAGES.memberUnlinkConfirm`
  (`src/server/modules/users/rules.ts`, teste em `tests/unit/users/messages.test.ts`); para quem é
  do cliente, cita os links de aprovação e de galeria. O ramo da equipe da agência só diz que a
  pessoa perde o acesso; se houver link de galeria no e-mail dela, o retorno depois da remoção diz
  que deixou de valer.
- **E2E que faltavam** (`tests/e2e/galeria-polimento.spec.ts`, celular 390/320 e desktop): galeria
  entregue pelo link (baixar pela grade e pela foto ampliada, o original byte a byte, Esc devolve o
  foco, "Baixar todas" mostra o link do .zip sozinho pela releitura de 15 s, sem recarregar a
  página, e o .zip tem as três fotos); quem só sugere ("Sugerir" → "Sugerida", e quem decide vê "…
  sugeriu" e o filtro "Sugeridas (1)"); contraste AA, claro e escuro, nos filtros, no chip
  "Destaque", no contador, na barra do visualizador e no cartão da galeria do portal (com e sem
  capa).

### Testes

- Unitários: `tests/unit/galleries/{rules,schemas,status,view,viewer,delivery,mail,agency-helpers}.test.ts`
  e os das peças da §35.
- Integração (`tests/integration/galleries/`): `schema`, `agency`, `tenancy`, `proofs`,
  `media-guard`, `access-pin`, `access-removal`, `selection-race`, `submission`, `release`, `zip`,
  `routines`, `health`, `lgpd`, `restore-guard`, `pages`, `viewer-pages` e `media-routes`; mais
  `tests/integration/lgpd/erase-lock-order.test.ts`, `tests/integration/shell/proxy.test.ts` e
  `tests/unit/authz/policy-coverage.test.ts`.
- E2E (celular e desktop, cada um rodado duas vezes no G11): `tests/e2e/galerias-agencia.spec.ts`
  (criar, enviar, trocar a marca e ver as provas refeitas, pessoas, publicar, copiar link, gerar
  link novo, registrar escolha, Lightroom, CSV, reabrir com motivo, rodada 2, editadas pareadas
  pelo nome, liberar e o .zip; criador sem compartilhar nem liberar; 403 e 404),
  `tests/e2e/galeria-cliente.spec.ts` (PIN errado e certo, filtros, coração, extra, foto ampliada
  pelo teclado, ajuste, revisão, envio, escolha travada, download da foto byte a byte e o .zip; sem
  PIN e quem sugere, inclusive sem conexão; encerrada e link desativado; 404),
  `tests/e2e/galeria-portal.spec.ts` (decisor com a mesma grade; visualizador só sugere, paciente e
  outro cliente 403, rascunho 404, encerrada) e `tests/e2e/cache-cabecalhos.spec.ts` (cabeçalhos da
  página e dos arquivos, cookie, GET sem JS não conta abertura). Os dados de cada teste são semeados
  direto no banco por `tests/e2e/gallery-helpers.ts` (`seedGallery`, com JPEG real como original e
  WebP como prova e grade). O nome do CSV e do .zip é conferido pelo `Content-Disposition` da
  resposta (`page.request`), e não por `download.suggestedFilename()`: o Chromium headless shell
  devolve "download" quando o `filename*` tem caractere fora do ASCII.

## 37. Fase 3: comercial (catálogo, orçamentos e contratos), como ficou e decisões

A agência cadastra o catálogo e os contatos, monta o orçamento no layout da marca, manda o link
por e-mail e WhatsApp, o cliente aceita pelo celular com um código no e-mail e, quando o orçamento
exige, as duas partes assinam o contrato eletronicamente (a RecJota primeiro). O desenho é a Parte
G de `docs/ESPEC-FASES-2-4.md` (com os ajustes das Partes A e B, que prevalecem) e o plano foi o
D.3 (C0 a C13). Esta seção diz como ficou e registra as decisões tomadas no caminho; as peças
comuns (código por e-mail, documento e PDF, numeração, anexos, triggers) estão na §35.

**Textos jurídicos.** A minuta `contrato-v1` (`src/shared/rules/commercial/contract-clauses.ts`)
e os textos de aceite e assinatura (`aceite-v1`, `assinatura-v1`) ainda precisam da revisão do
advogado (PENDENCIAS). É assinatura eletrônica simples com evidências: código por e-mail, IP,
navegador, hora do banco e trilha encadeada por hash. A base citada é a MP 2.200-2/2001, art. 10,
§2º; nenhum texto promete validade de cartório, "impossível de contestar" ou título executivo, nem
cita a Lei 14.063/2020 como base (testes unitários e de integração conferem).

### Onde fica

- **Schema:** `src/server/db/schema/commercial.ts` (14 tabelas) e `document_sequences` (§35),
  relações em `relations.ts`, migration `drizzle/0009_comercial.sql` com as funções e os triggers
  escritos à mão no fim. Enums em `src/shared/enums/` (24, com `DocumentSequenceScope`).
- **Regras puras:** `src/shared/rules/commercial/` — `totals` (meio para cima por linha com BigInt,
  grupos, desconto só sobre o cobrado uma vez, fee à parte), `payment-plan`
  (`resolveInstallmentDueDate`), `validity` (15 dias até 23:59:59 de Recife), `quote-blockers`,
  `contract-terms`, `contract-clauses`, `contract-flow`, `license`, `whatsapp`, `messages`
  (`COMMERCIAL_MESSAGES`), `agency-screens`, `quote-screens`, `contract-screens`, `screens`, `hub`,
  `catalog`, `leads`, `next-number`, `settings`, `routines`, `restore`, `lgpd`, `dashboard` e
  `gallery-package`; mais `br-document`, `document-number`, `evidence` e os acréscimos de `money`
  (`parseQuantityMilli`, `applyBpsHalfUp`, `percentToBps`…) em `src/shared/rules/`. Zod em
  `src/shared/schemas/commercial.ts`; tipos de tela em `src/shared/commercial-view.ts`.
- **Servidor:** `src/server/modules/commercial/` — casos de uso em `actions/` (`settings`,
  `catalog`, `leads`, `convert-lead`, `erase-lead`, `quotes`, `send-quote`, `quote-links`,
  `reported-acceptance`, `contracts`, `contract-signatures`, `retry-commercial-pdfs`), o aceite
  (`public-quote.ts`, `portal-quote.ts`, `acceptance.ts`), o contrato (`signatures.ts`,
  `signature-otp.ts`, `public-contract.ts`, `portal-contract.ts`, `contract-pdf.ts`,
  `verification.ts`), as peças (`records.ts`, `numbering.ts`, `events.ts`, `links.ts`, `otp.ts`,
  `settings.ts`, `attachments.ts`, `pdf-job.ts`), a leitura para as outras fases (`billing.ts`,
  `billing-release.ts`), `routines.ts`, `health.ts`, `restore.ts`, `revoke.ts`, consultas em
  `queries/` e os dados das telas (`pages.ts`, `quote-screens.ts`, `contract-screens.ts`,
  `contract-public-screens.ts`, `public-quote-page.ts`). Documentos em `documents/`
  (`quote-html.ts` com o modelo `orcamento-v1`, `contract-html.ts`, `evidence-html.ts`, `parts.ts`).
- **Telas:** `src/app/painel/comercial/` (hub, catálogo, contatos, orçamento novo, editor e página;
  editor e página do contrato), `src/app/painel/configuracoes/comercial/`, `src/app/orcamento/[token]`,
  `src/app/contrato/[token]`, `src/app/verificar/` e `src/app/portal/contratos/`; componentes em
  `src/components/commercial/`. Server Actions finas em `src/app/_actions/commercial.ts`,
  `commercial-documents.ts`, `quote-link.ts`, `contract-link.ts` e `portal-commercial.ts`.
- **Rotas de arquivo:** `/api/comercial/orcamentos/[ulid]/versoes/[versao]/pdf`,
  `/api/comercial/orcamentos/[ulid]/comprovante`, `/api/comercial/aceites/[ulid]/anexo`,
  `/api/comercial/contratos/[ulid]/pdf?tipo=enviado|assinado`, os do portal em
  `/api/portal/contratos/…` e, por token, `/orcamento/<token>/pdf`, `/orcamento/<token>/comprovante`
  e `/contrato/<token>/pdf`. Todas com `private, no-store`, `nosniff` e `attachment`; recusa no
  público vira página própria com o que fazer (nunca corpo vazio).

### Modelo de dados

| Tabela | Para quê |
|---|---|
| `commercial_settings` | linha única (id = 1): dados da contratada, quem assina pela RecJota, condições padrão, validade, prazo para assinar, multa, juros, índice; `lock_version` |
| `service_catalog_items` | catálogo: unidade, preço padrão (centavos), cobrança única ou mensal, rodadas, prazo, licença padrão, arquivamento |
| `commercial_leads` | contato em negociação (sem `client_id`), responsável, situação, motivo de perda, `converted_client_id` |
| `quotes` | o orçamento de um cliente **ou** de um contato: número anual (`number_year` + `number_seq`, nulos até o 1º envio), situação, versão atual, `billing_released_at` e motivo, `restore_attention_at`, `reminder_stage` |
| `quote_versions` | cada versão: contratante, totais, plano, condições, validade, `document_html` + `content_sha256` congelados no envio, PDF (`pdf_status`, caminho e SHA-256 gravados uma vez) |
| `quote_items`, `quote_installments` | itens e parcelas relacionais por versão (presos à versão congelada) |
| `commercial_links` | links por token (`token_hash`) de aceite e de assinatura, por destinatário, com validade, revogação e motivo, abertura só informativa |
| `commercial_otp_challenges` | desafios do código por e-mail (`otpChallengeColumns()`), com propósito, alvo e o retrato do que se confirma |
| `quote_acceptances` | o aceite (link, portal ou informado): quem, CPF/CNPJ, cargo, e-mail confirmado, IP, navegador, hora do banco, hash do documento e do PDF, texto exato das caixas, anexo do informado, comprovante em PDF |
| `contracts`, `contract_versions` | o contrato do orçamento aceito e as versões (termos, HTML congelado, código de verificação, PDF enviado e PDF final com as evidências) |
| `contract_signers` | quem assina e em que ordem (RecJota primeiro), com a evidência de cada assinatura |
| `commercial_events` | a trilha jurídica de cada documento, encadeada por hash (`document_key` + `seq`, `prev_hash`, `event_hash`) |
| `document_sequences` | a numeração anual compartilhada (§35) |

Tudo de cliente cascateia por `client_id` (ou `converted_client_id` do contato) e tem índice
próprio; todas têm `ulid`, menos `commercial_settings` (linha única) e `document_sequences`.
Inventário: `EXPECTED_TABLES` 57 ao fim da Fase 3, `WEBAPP_ONLY_TABLES` +15 (o importador não
muda: orçamento de cliente recusa pelo `clients`, o de contato pela pessoa que o criou), `MorphType`
+5 (`quote`, `contract`, `commercial_lead`, `service_catalog_item`, `commercial_settings`, fora de
`LARAVEL_MORPH_CLASSES`), `NotificationType` +9 (`QuoteAccepted`, `QuoteDeclined`,
`QuoteChangeRequested`, `QuoteRenewalRequested`, `QuoteExpired`, `LeadConversionNeeded`,
`ContractSignatureNeeded`, `ContractSigned`, `ContractSignerDeclined`, com `client_ulid` e/ou
`lead_ulid` nos dados) e `WEBAPP_AUDITABLE_ATTRIBUTES` +5.

**Guardas no banco (decisões do C1).** Os triggers estão na §35. Cada guarda tem três listas —
mutáveis, *set-once* (só de nulo para valor) e anuláveis (FK `ON DELETE SET NULL`) — porque a
exclusão LGPD apaga as pessoas antes do cliente, a limpeza de 30 dias apaga desafios e a exclusão de
usuário anula autoria: sem a terceira lista, o guarda recusaria o `SET NULL` e quebraria a
exclusão. A comparação é de linha inteira, então coluna nova nasce congelada. `contract_signers`
decide pela `signed_at` (assinado e depois anulado continua imutável: só `signed → voided`).
`updated_at` é do app (`$onUpdate`) e entra como mutável. Sem trigger de DELETE no comercial: a
cascata da LGPD passa (testado em `immutability.test.ts`).

### Permissões e policies

- Matriz (`WebappPermission`, §35): owner e admin fazem tudo; o gestor vê e faz orçamentos e
  contratos **dos clientes vinculados** e dos contatos de que é responsável, mas não configura, não
  assina pela RecJota e não converte contato em cliente (não tem `clients.create`); o criador não
  vê o comercial (menu oculto, URL → 403); só o `client_admin` vê, aceita e assina no portal (o
  `client_viewer` não vê valores).
- 9 policies em arquivos próprios (`quote`, `quote-version`, `contract`, `contract-version`,
  `contract-signer`, `commercial-link`, `commercial-lead`, `commercial-settings`,
  `service-catalog-item`) e 6 tabelas sem policy, lidas e escritas só pelo caso de uso do pai.
  Orçamento de contato: `allowsGlobally` + (vê todos os clientes ou é responsável). Rascunho nunca
  sai para o portal (403). `registerReportedAcceptance` exige `update` e ver todos os clientes
  (owner/admin).
- **Contato não é dado de cliente:** `commercial_leads` não tem `client_id`, a lista de contatos
  não passa por `tenantScope` e o filtro de cliente ativo do painel esconde os orçamentos de
  contato na aba Orçamentos.

### Configuração, catálogo e contatos

- `ensureCommercialSettings` cria a linha única sob demanda (`INSERT … ON CONFLICT DO NOTHING`) com
  os padrões de `SITE`. **O CNPJ nasce em branco** (decisão C-D16: o dono cadastra o número real,
  porque o do material da marca não fecha o dígito verificador e o sistema não inventa nem
  "corrige"): Configurações › Comercial salva sem CNPJ, recusa CNPJ inválido e, enquanto faltar,
  mostra o aviso; o envio do orçamento e do contrato bloqueia pela mesma regra pura
  (`contratadaBlocker`). Leitores omitem a linha "CNPJ" quando não há. Uma linha antiga com o CNPJ
  inválido da marca continua lá: a tela avisa e os envios bloqueiam até o dono salvar o número.
- Os dois formulários de Configurações › Comercial dividem a mesma `lock_version`; o gestor lê
  com os campos desabilitados. "Restaurar texto sugerido" só troca o texto no navegador.
- "Próximo número" usa `setSequenceFloor`; `number-floor.ts` só lê o maior número gravado em
  `quotes`/`contracts` para recusar um número que voltaria.
- Catálogo sugerido entra com preço R$ 0,00 ("Preço a definir"): nenhum preço é inventado.
- `insertClientRow` saiu de `create-client.ts` sem mudar o comportamento; `convertLeadToClient`
  usa a mesma inserção (ou vincula a um cliente existente) e leva os orçamentos do contato.
  `requestLeadConversion` grava `LeadConversionNeeded` para owners e admins, que ainda não tem tela
  (PENDENCIAS). `eraseLead` apaga o contato, os orçamentos dele, a auditoria, as notificações com o
  `lead_ulid`, a pasta `agencia/contatos/<ulid>` e os e-mails na fila; contato convertido sai pela
  LGPD do cliente.

### Orçamento: rascunho, envio e versões

- **Rascunho** só nasce no envio do formulário "Novo orçamento" (para um cliente ativo ou um
  contato). O editor calcula os totais ao vivo com a mesma `computeQuoteTotals` do servidor; salvar
  usa `lock_version` (409 com o texto de recarregar).
- **Bloqueios de envio** (`quote-blockers`, textos exatos): sem itens discriminados, revisões,
  prazos, exclusões, plano que feche o total, multa e juros, validade e dados completos da
  contratada (CNPJ válido), o envio responde 422 com a lista.
- **Envio** (`sendQuote`): confere versão, `lock_version`, cliente arquivado (409), marca de
  restauração e bloqueios; **o número vem por último** (§35); congela o HTML e o `content_sha256`,
  marca a versão anterior como `superseded` e revoga os links dela, emite um link por destinatário
  (até 3) e, depois do commit, enfileira o PDF e os e-mails. A resposta traz o link de cada
  destinatário **uma vez só** ("Abrir WhatsApp" e "Copiar link"; no banco fica só o hash).
- **Versões:** "Criar nova versão" copia a anterior em rascunho; a enviada continua valendo até a
  nova sair; descartar a v1 nunca enviada apaga o orçamento. Cancelar (`expectedStatus`) revoga os
  links e derruba os contratos abertos; com contrato assinado, 409.
- **Links:** `reissueQuoteLink` revoga os outros do mesmo e-mail na versão; `revokeQuoteLink`
  (já desativado → 409). Validade do link = validade da versão + 30 dias, só para ler o estado e o
  comprovante.
- **PDF** pelo job `render-commercial-pdf` (`quote_version`, `quote_receipt`, `contract_version`,
  `contract_final`; fila `reports`, prioridade sob demanda): idempotente, confere o hash antes de
  renderizar, falha → `failed` e "Jobs falhados"; "Tentar de novo" reabre (`failed → pending`) por
  `reopenFailedCommercialPdf`. Na página do orçamento, "Gerar PDF de novo".

### Aceite: link, portal e informado

- `applyAcceptance` é o núcleo único dos três canais: trava na ordem global (orçamento → versão →
  link → desafio, `FOR NO KEY UPDATE`), confere o hash do documento, grava o aceite imutável (IP,
  navegador, `clock_timestamp()`, e-mail mascarado no evento, texto exato das caixas), o evento
  `quote.accepted` (cujo hash vira o `event_hash` do aceite), libera a cobrança quando o orçamento
  não exige contrato e, depois do commit, pede o comprovante em PDF e avisa a equipe (notificação,
  e-mail e push só com cliente).
- **Quem aceita:** PF com o CPF de quem aceita (igual ao do orçamento quando o orçamento tem CPF:
  422 "O CPF não confere…"); PJ com o CPF da pessoa, cargo e a caixa de poderes.
- **Corridas:** código errado grava a tentativa e confirma a transação antes do 422; o mesmo
  desafio já consumido por este aceite devolve o mesmo comprovante (toque duplo); revisão em
  rascunho é descartada pelo aceite (aviso à agência); revisão enviada derruba os links da v1 (410);
  vencimento por `now > expires_at` na hora do banco (23:59:59.999 de Recife ainda vale).
- **Recusa, ajuste e versão atualizada** guardam no evento só o SHA-256 do texto do cliente; o
  texto vai para a notificação e o e-mail da equipe. "Pedir versão atualizada" vale para vencido,
  link vencido e substituído (1 por link por dia de Recife).
- **Portal:** `client_admin` com `acceptInPortal`; o código vai para o e-mail da conta e o desafio
  fica preso ao usuário e à versão; nada técnico (token, IP, hash, trilha) sai no portal, só o
  código curto do documento. O portal confere o hash antes de mostrar o documento (decisão do C11a).
- **Aceite informado** (owner/admin): anexo obrigatório por `POST /api/anexos/enviar?alvo=quote_acceptance`
  (§35), data em Recife convertida para UTC, nunca no futuro, antes do envio ou depois do
  vencimento; selo "prova mais fraca" no comprovante. Só com o orçamento `sent` (não há
  `expired → accepted`).
- **Limites:** toda chamada pública passa por `commercialLinkIp` e `commercialLinkPerLink` (pelo
  hash do token); `commercialPublicAction` (5/dia por link) no ajuste e na versão atualizada;
  `documentConfirmLink` (5/h) no pedido de código do contrato; `quoteSend` (30 em 10 min por
  pessoa); `agencyOtp` (5/h); `commercialUpload` (20/h); `verifyDocumentIp` (30/h);
  `contractRemindSigner` (3 em 24 h por signatário). Página que estoura mostra a tela própria (200);
  ação responde 429.

### Contrato: rascunho, assinatura, PDF final e verificação

- **Criar** só do orçamento aceito com "Exige contrato" e com cliente (contato precisa ser
  convertido antes). Termos `contrato-v1` com PF consumidor por padrão (multa 2%, juros pela taxa
  legal, arrependimento de 7 dias) e portfólio desligado; só owner/admin desmarca "consumidor", com
  justificativa. O editor mostra o que o servidor ajustou, os avisos e as pendências.
- **Enviar** congela HTML e `content_sha256`, gera o código de verificação (80 bits, guardado sem
  hífen, mostrado em blocos de 4), pede o PDF da versão e avisa o representante da RecJota. A
  confirmação da cessão dos autores (Lei 9.610, art. 50) é obrigatória no envio.
- **Ordem (C-D7): RecJota primeiro, contratante fecha.** O signatário da RecJota é o usuário de
  Configurações › Comercial; nome, cargo, CNPJ e e-mail são relidos no envio. O link do contratante
  só é emitido depois da assinatura da RecJota (evento `contract.signer_link_issued`); até lá o link
  mostra `waiting_agency` e o portal, "Aguardando a RecJota". Assinar fora da vez → 409.
- **Código:** agência com propósito `agency_signature` (só o signatário configurado, com o e-mail
  dele: senão 403); link com `linkId` + signatário; portal sem link, com o e-mail da conta. O
  desafio guarda o `content_sha256`, a versão dos textos, os textos e o CPF; hash diferente na
  confirmação → 410 "corrigido". A abertura do link só é contada (não há `contract.link_opened`).
- **Conclusão** (`applySignature`, na última assinatura): versão `signed` + `completed_at`,
  contrato `signed`, `quotes.billing_released_at` (motivo `contract_signed`, só se ainda não estava
  liberado), evento `contract.completed`, notificações, auditoria e o pedido do `contract_final`.
- **PDF final:** documento congelado + página de evidências (`buildEvidencePages`: signatários com
  documento e e-mail mascarados, IP, navegador, hora do banco, trilha conferida, código e endereço
  da verificação); grava `final_pdf_sha256`, emite `contract.final_pdf_generated` e manda
  `contract-signed` com o anexo e o SHA-256 a todos os signatários. O carimbo de tempo é o relógio
  do Postgres + NTP no servidor (DEPLOY 2.6) + o e-mail com o hash às partes (D16; RFC 3161 fica
  para depois).
- **Corrigir** cria a versão seguinte (a enviada vira `superseded`, assinaturas anuladas, links
  revogados) com a trava em `contracts.lock_version`; **cancelar** deixa a versão enviada como
  `sent`, descarta o rascunho e revoga os links. Os dois mandam `contract-voided` (template a mais
  que a G.7). Lembrar e trocar e-mail depois do prazo → 409 (o caminho é corrigir).
- **Verificação** (`verifyDocument`, `/verificar/<código>`): número, versão, situação, iniciais,
  `content_sha256`, SHA do PDF enviado e, só depois de concluído, o do PDF assinado. O SHA-256 do
  arquivo é calculado **no navegador** (`crypto.subtle.digest`; o arquivo não sai do aparelho).
  Código malformado e inexistente dão a mesma resposta (sem enumeração). `/verificar` (formulário
  GET sem JavaScript, `noValidate`) não é prefixo de token: tem os cabeçalhos comuns e `no-store`;
  `?codigo=` bem formado vai por 307 para `/verificar/<código>`, que tem os de token.
- **Integridade antes de servir ou assinar:** `assertContractIntegrity` recalcula o SHA do HTML
  congelado; divergência → erro de integridade no log (sem assinar nem servir).

### Liberação da cobrança e leitura para as outras fases

- `billing.ts`: `listReleasedQuotes`, `installmentsOfReleasedQuote` (vencimentos resolvidos com a
  data da liberação), `monthlyFeeOfReleasedQuote` e `activeCommercialTermsOfClient(s)` (termos e
  escopo contado do último contrato assinado).
- **Gancho da Fase 4** (passo F4-8): `onQuoteBillingReleased(tx, quoteId)`
  (`billing-release.ts`) roda `materializeReleasedQuote` num SAVEPOINT dentro da transação de
  `applyAcceptance`, `applySignature` e `convertLeadToClient`: se o financeiro falhar, o aceite e a
  assinatura valem do mesmo jeito (só ids no log) e a rede de segurança da rotina diária tenta de
  novo. O que o financeiro faz com isso está na §38 ("Do orçamento liberado ao financeiro").
- **Galerias** (passo C12): na "Nova galeria", com contrato assinado que traz `photosIncluded`
  (entre 1 e o teto da galeria), o formulário oferece "Usar o combinado do contrato: 25 fotos,
  R$ 40,00 a extra": com JavaScript, um botão que preenche "Fotos incluídas", "Permitir fotos
  extras" e o preço sem apagar o resto; sem JavaScript, um link para `?pacote=contrato`. Tudo
  continua editável.

### Rotinas, e-mails e avisos

- `expirar-orcamentos` (`7 * * * *`, job `expire-quotes` na `default`): vence o orçamento enviado
  sem resposta (`quote.expired` e notificação à equipe; nada ao cliente). **Vencer não revoga o
  link:** ele abre só para leitura na carência.
- `lembrar-comercial` (`20 12 * * *` = 09:20 de Recife, job `remind-commercial`): orçamento 3 dias
  antes e no último dia (e-mail `quote-expiring`), contrato 3 e 7 dias depois da vez do contratante
  (`contract-signature-reminder`). O estágio é reivindicado antes do e-mail (sem destinatário
  válido, reivindica mesmo assim); cada lembrete emite um **link novo** e revoga o anterior do mesmo
  e-mail como `reissued`; cliente arquivado e documento marcado pela restauração não recebem.
- As duas seguem o padrão de rotina da §35 (trava por item com `SKIP LOCKED`, contagens só,
  `withoutClientText`, fora de `INSTAGRAM_ROUTINES`, param com a lista da guarda pendente ou
  ilegível) e gravam batimento só quando rodam. A limpeza `limpar-logs` apaga os desafios de código
  com mais de 30 dias (aceite e signatário ficam: FK `set null`).
- E-mails (`aboutClient` com cliente; o ULID do documento nos dados; os com link são sensíveis):
  `email-otp`, `quote-sent`, `quote-expiring`, `quote-accepted-receipt` (com o PDF da versão, se
  pronto), `quote-accepted-agency`, `quote-declined-agency`, `quote-change-requested`,
  `quote-renewal-requested`, `quote-canceled`, `contract-agency-turn`,
  `contract-signature-request`, `contract-signature-reminder`, `contract-signer-declined`,
  `contract-voided` e `contract-signed` (anexo + SHA-256 + link de verificação). Push só com
  cliente ("… aceitou o orçamento 2026/113", "Contrato 2026/045 assinado").

### LGPD, guarda de restauração, usuários e Saúde

- **Exportação** (`export-commercial.ts`): 11 JSON (`orcamentos`, `versoes_de_orcamento`,
  `itens_de_orcamento`, `parcelas_de_orcamento`, `aceites`, `contratos`, `versoes_de_contrato`,
  `signatarios`, `trilha_comercial`, `links_comerciais` sem o hash do token, `contato_de_origem`) e
  os documentos (HTML congelado, PDF da versão do orçamento, comprovante, anexo do aceite, HTML do
  contrato e PDF assinado; o PDF regenerável da versão do contrato fica de fora). A tabela de
  desafios não sai; `EXPORT_OMITTED_BY_TABLE` tira `lock_version`, caminhos e o HTML guardado das
  linhas (o HTML vai como arquivo).
- **Exclusão:** `quotes` e `contracts` em `CLIENT_ROWS_LOCK_ORDER` depois de `reportRequests`;
  PDFs, comprovantes, anexos e a pasta do contato convertido saem depois do commit; notificações por
  `quote_ulid`, `contract_ulid` e `lead_ulid`, e a auditoria (`Quote`, `Contract`,
  `CommercialLead`). Com contrato assinado, a tela LGPD mostra o aviso da G.9 e exige a caixa
  marcada, conferida também no servidor (a caixa é aviso, não trava de concorrência). Teste da
  corrida aceite × exclusão sem `40P01` em `erase-lock-order.test.ts`.
- **Guarda** (A.15): seções `sequences` (compartilhada) e `commercial` (`acceptedQuotes`,
  `signedContracts`), opcionais no schema (lista antiga continua válida). O `posts:after-restore`
  sobe a numeração por `greatest` com a auditoria "Números … pulados pela restauração", revoga
  **todos** os links comerciais válidos (motivo `restore`), grava `restore_attention_at` + o evento
  `restore.attention` (a tela mostra o aviso e bloqueia enviar, revisar e gerar contrato) e imprime
  "Reenvie ou confira: 2026/113 (Clínica Sol)". O caso de uso `clearRestoreAttention` (owner/admin,
  evento `restore.cleared`) existe, mas o botão que o aviso cita ainda não está na tela
  (PENDENCIAS). `currentDatabaseIsEmpty` olha `quotes` e `commercial_leads`; o
  `posts:laravel-rollback` avisa que orçamentos e contratos não existem no Laravel.
- **Usuários:** `revokeCommercialLinksOfEmail` entra no agregador `revokePublicLinksOfEmail` (§35)
  com o motivo `access_removed`, revoga também o link vencido ainda legível e **não grava evento na
  trilha** (o evento exige a trava do documento, e travar o orçamento dentro do caso de uso de
  usuários inverteria a ordem com um aceite em andamento).
- **Saúde** (§29): linha "Documentos comerciais" (PDFs com falha e presos há mais de 10 min, e a
  última execução das duas rotinas — "ainda não rodou neste servidor" enquanto não rodou) com
  "Gerar PDF de novo" (`retryCommercialPdfs`, owner/admin, até 50 por toque). Contagens globais: a
  seção só aparece para quem alcança todos os clientes.

### Telas

- **Agência:** "Comercial" no menu depois de Briefings (ícone `Handshake`), hub
  `/painel/comercial?aba=` (Orçamentos, Contratos, Contatos, Catálogo; cartões de contagem, filtro,
  busca, paginação e estados vazios com o próximo passo), "Novo orçamento" no hub e na página do
  contato, editor com rodapé preso (`sticky`, com `scroll-padding` próprio acima da barra inferior)
  e "Revisar e enviar" na mesma página (salva antes, mostra a prévia do rascunho salvo, as
  pendências que levam ao campo e até 3 destinatários), página do orçamento (versões, links, aceite,
  contrato, trilha com "Trilha íntegra" e ações), editor e página do contrato, seção "Comercial" na
  página do cliente e bloco "Comercial" no painel inicial (A.18: "Aguardando aceite", "Vencem em 3
  dias", "Aguardando assinatura", "Falta a sua assinatura" e "Aceitos sem contrato", até 5 por grupo,
  some quando nada pede ação; o alcance é o do hub).
- **Cliente:** `/orcamento/<token>` e `/contrato/<token>` na `PublicShell` com o documento guardado,
  rodapé de ações e cada estado com o que aconteceu e o que fazer (404 genérico só para token que
  não existe); `/verificar`. Dois `<h1>` na página do orçamento (o do resumo e o do documento
  imutável), numa região rotulada.
- **Portal:** "Contratos" (ícone `Signature`, `menuOnly`: no menu de cima, fora da barra de baixo no
  celular, E.1 I2) com as abas Orçamentos e Contratos, as páginas de cada documento e o cartão
  "Orçamento ou contrato aguardando você" no "Seu painel" (o caminho no celular). Só `client_admin`.
- **Avisos de redirecionamento** por chave em `PANEL_NOTICES` (orçamento criado, nova versão,
  rascunho descartado, contrato criado, enviado, corrigido).

### Decisões registradas

- **Hash do evento cobre IP e navegador, nunca `actor_user_id`.** `commercialEventHash` usa
  `{documentKey, seq, type, actorKind, actorLabel, data, occurredAt, ip, userAgent}`: IP e navegador
  são evidência e não podem mudar sem quebrar a cadeia; `actor_user_id` vira nulo quando a pessoa é
  excluída e quebraria a cadeia. Conflito de `seq` → 409 (os casos de uso travam o documento antes).
- **Link de uso único na tela:** "Enviar orçamento" e "Assinar pela RecJota" devolvem o link do
  destinatário só uma vez; a Server Action relê a página só na falha (`refreshUnlessOk`), porque no
  Next 16 o `refresh()` desmontava o painel com o link antes do toque (achado do C13).
- **Envio com o `lockVersion` devolvido pelo salvamento** (`sendPayload`, `saveThenSend`,
  `contractSendPayload`): o editor mandava o do estado antigo e o servidor respondia 409 ou "Esta
  página ficou desatualizada" (achados do C13).
- **Anexo sem tabela:** o arquivo fica em `<pasta>/<uploadUlid>.<ext>` e o aceite informado o acha
  por `findAttachmentUpload`. Upload que nunca vira aceite fica no disco (PENDENCIAS).
- **Hub antes do editor**, rotas com "contatos" e `/verificar` no `ALLOWED_ROUTES` do inventário de
  rotas (o teste barra "conta" e "verif" por padrão), `ActionForm` das galerias reaproveitado.
- **Gestor não converte:** ele vê "Pedir para cadastrar o cliente"; o texto não promete aviso de
  volta (não há `NotificationType` para isso).

### Testes

- Unitários: `tests/unit/commercial/*` (totais, plano, validade, bloqueios, termos e cláusulas sem
  "cartório" nem a Lei 14.063, fluxo do contrato, HTML do documento com escape e bytes estáveis,
  limites, telas, payloads do C13), `tests/unit/shared/{br-document,document-number,money,evidence}.test.ts`,
  `tests/unit/auth/email-otp.test.ts`, `tests/unit/authz/commercial-policies.test.ts`,
  `tests/unit/lib/proxy-matcher.test.ts` e os de navegação.
- Integração (`tests/integration/commercial/`): `immutability`, `numbering`, `links`,
  `email-otp`, `trail`, `attachments`, `documents-pdf` (Chromium real), `settings`, `catalog`,
  `leads`, `hub`, `pages`, `drafts`, `send`, `acceptance`, `acceptance-races`, `tenancy`,
  `contracts`, `contract-races`, `finalize`, `routines`, `document-screens`, `c12-pages`,
  `c13-one-time-link` e `restore-guard-commercial`; mais `tests/integration/lgpd/*`, o
  `importer.test.ts` e `tests/integration/db/schema.test.ts`.
- E2E (celular e desktop, duas vezes seguidas no C13, `--workers=1`): `comercial-hub`,
  `comercial-orcamento` (catálogo sugerido → contato de 120 caracteres → orçamento → 50/50 →
  bloqueio → envio → WhatsApp; sem rolagem lateral a 390 e 320; acordeão sem armadilha de Tab),
  `comercial-aceite` (código errado e certo, vencido, orçamento vencido, versão substituída,
  recusa, ajuste, sem conexão, link inexistente), `comercial-contrato` (gerar → enviar → RecJota
  assina → cliente assina → PDF final → `/verificar` com o arquivo idêntico e com um byte trocado),
  `comercial-portal`, `comercial-painel-galeria` e o bloco do comercial em
  `cache-cabecalhos.spec.ts`. O código do e-mail é semeado com `hmacOtpForApp`; o orçamento é
  enviado pelo `sendQuote` de verdade num processo à parte (`tests/e2e/seed-quote.ts`), cada seed
  com um dono próprio (o limite de 30 envios em 10 min é por pessoa). A linha das configurações e
  o CNPJ válido saem do `tests/e2e/seed-contractor.ts` (`ensureCommercialSettings` e o CNPJ
  fictício quando o gravado não vale), sob a trava compartilhada do CNPJ; o teste do CNPJ em
  branco (celular e desktop) segura a exclusiva (§15, "Estado único do banco do e2e").

### Revisão adversarial da Fase 3: achados e correções

A revisão adversarial do comercial (passo C15) não achou falha alta: o acesso entre clientes a
orçamento, contrato, PDF e anexo já era recusado. Achou lacunas de teste e de defesa em
profundidade, corrigidas no passo C16. Cada correção tem teste que reprova sem ela (ou com a
mutação que a revisão usou) e passa com ela.

| Achado | O que era | Correção (C16) | Teste que prova |
|---|---|---|---|
| C15-01 (média) | As guardas de tenancy do PDF do contrato (`resolveContractPdf`) e do portal (`portalContract`) não tinham teste: removê-las não quebrava nada. | Bloco "isolamento do contrato" em `tenancy.test.ts`: gestor de outro cliente recebe 403 no PDF do contrato (rascunho, enviado, assinado) e, vinculado ao cliente, baixa; `client_admin` e `client_viewer` de outro cliente (mesmo com o e-mail do signatário) recebem 403 na página, no PDF e na assinatura do portal; vinculada ao cliente, a signatária assina. | As mutações M01 e M03 agora reprovam. |
| C15-02 (média) | O selo "Trilha íntegra" era calculado sem âncoras: apagar o fim da trilha passava. | Cabeça da trilha (`trail_seq`/`trail_hash`) gravada pelo banco a cada evento; `verifyCommercialTrail` sempre confere a cabeça e os `event_hash` do aceite e dos signatários. | `trail-seal.test.ts` (4 casos) reprova sem a correção; `evidence.test.ts` (cabeça); a mutação R02 reprova. |
| C15-03 (média) | Só havia guardas de UPDATE (DELETE + INSERT trocava o aceite) e o app conectava como superusuário (desligava gatilhos). | BEFORE DELETE nas tabelas de prova (passa só a cascata LGPD e o rascunho nunca enviado) e papel de runtime só com DML (`ensureRuntimeRole`, `MIGRATION_DATABASE_URL`, `APP_DB_PASSWORD`). | `delete-guards.test.ts` reprova sem a migration; `runtime-role.test.ts` (o papel do app não troca `session_replication_role`, não desliga gatilho, não esvazia nem cria tabela, não apaga prova); a mutação R01 reprova. |
| C15-04 (baixa) | Percent-encoding inválido (`%E0%A4%A`, `%C0%AF`) dava 500 sem página. | O proxy responde 307 para o caminho com o trecho trocado por `_invalido` (lá, a resposta do token inexistente); `/verificar` sem segunda decodificação. | `proxy.test.ts` reprova sem a correção; unitário `malformed-path.test.ts`; e2e em `cache-cabecalhos.spec.ts` (307 e depois 404/200 com página e cabeçalhos; antes, 500). |
| C15-05 (baixa) | A conferência do HTML guardado contra o `content_sha256` não tinha teste; o portal do contrato nem conferia. | O portal do contrato confere e mostra o aviso; o pedido do código confere (aceite e assinatura, link e portal). | `document-integrity.test.ts` reprova sem a correção; M11 e M12 reprovam. |
| C15-06 (baixa) | Tirar o `FOR NO KEY UPDATE` de `lockQuote` não quebrava nada. | Teste de ordem de travas com duas conexões: o aceite e a assinatura esperam a trava do orçamento (`pg_stat_activity`) e, parados ali, ainda não travaram versão nem contrato (`NOWAIT` de uma terceira conexão). | `lock-order.test.ts`; M04 reprova. |
| C15-07 (baixa) | "Já assinou", `requestedByUserId` no portal e `linkId` na assinatura pública sem teste. | Testes: a RecJota que já assinou recebe 409 "já registrada" ao pedir código e ao confirmar desafio que sobrou; o código do portal não serve a outra conta (e-mail que mudou de dono) nem pelo link; o código do link antigo não serve no link reemitido. | `signature-guards.test.ts`; M07, M08 e M10 reprovam. |
| C15-09 (baixa) | As linhas de assinatura ficavam sozinhas na última página do PDF. | `break-before: avoid` nas assinaturas, no invólucro do PDF. | `documents-pdf.test.ts` (Chromium + pdftotext, 4 tamanhos) reprova sem a correção. |

O C15-08 (teto acumulado de desafios travados por signatário ou link) ficou de fora: não é pequeno
nem claro (motivo de revogação, tipo de evento e de notificação novos, tela de link suspenso e a
duração da suspensão). Está no PENDENCIAS, com o resto do que a revisão sugeriu.

- **Migration `0011_c16_imutabilidade`** (fora do escopo de schema das frentes, mas necessária para
  o C15-02 e o C15-03): colunas `trail_seq`/`trail_hash` em `quotes`, `contracts` e
  `commercial_leads`, preenchidas com o último evento de cada documento; gatilho
  `commercial_events_advance_head` (AFTER INSERT: avança a cabeça do próprio documento, só na
  ordem `seq = cabeça + 1`); `commercial_document_bump_lock_version` no lugar do gatilho do
  `lock_version` dos três documentos (o avanço da cabeça não soma a versão, senão a tela aberta
  levaria 409 a cada evento, e a cabeça só muda de dentro do gatilho: UPDATE direto é recusado);
  `commercial_forbid_direct_delete` (BEFORE DELETE) em `commercial_events`, `quote_acceptances`,
  `quote_versions` congelada, `contract_versions` congelada, `contract_signers` que assinou e
  `quotes`/`contracts` numerados — passa só o DELETE disparado de outro gatilho
  (`pg_trigger_depth() > 1`): a exclusão LGPD do cliente e do contato e o rascunho nunca enviado.
  Todo evento de orçamento ou contrato atualiza a linha do documento; os casos de uso já travam o
  documento antes de `appendCommercialEvent` (contrato da função), então a ordem de travas não
  mudou.
- **Cabeça da trilha na linha do documento**, e não numa tabela à parte: `verifyChain` ganhou
  `head` (cabeça vazia exige cadeia vazia; diferença responde `anchor`) e quem chamava sem âncoras
  (as telas) passou a ter as âncoras sem mudar a chamada. A cadeia continua SHA-256 sem chave
  (PENDENCIAS: HMAC ou âncora externa).
- **Papel de runtime sem superusuário:** `MIGRATION_DATABASE_URL` (o dono, `POSTGRES_USER`) aplica
  as migrations e o `migrate.js` cria ou acerta, a cada execução, o papel do `DATABASE_URL`
  (`app_recjota` no compose, senha `APP_DB_PASSWORD`), membro do grupo `recjota_runtime` (só
  SELECT/INSERT/UPDATE/DELETE nas tabelas, uso das sequências e leitura de
  `drizzle.__drizzle_migrations`). Papel já existente com poder de administração (superusuário,
  CREATEROLE, CREATEDB, BYPASSRLS, REPLICATION, dono de tabela no esquema public, membro do papel
  dono delas, dono do banco, com CREATE no banco ou com CREATE num esquema) não é rebaixado em
  silêncio: a subida para com `RuntimeRoleError` e diz o que fazer. A recusa vale para o poder
  direto ou herdado e para a pertença aos donos; o que o login só alcança com SET ROLE a outro
  papel não é recusado (PENDENCIAS, VVV-02). O teste tem um caso por poder,
  cada um sozinho, e confere que o papel fica igual (atributos, senha, grupos, tabelas, CREATE no
  banco e nos esquemas, dono do banco) e que a recusa foi a daquele poder; o REPLICATION entrou na
  guarda nessa conferência (FINAL-04: antes o papel perdia o atributo em silêncio), o membro do
  dono, o dono do banco e o CREATE no banco na revisão V11 e o CREATE em esquema na VV11 (abaixo). Fora do Docker, sem
  `MIGRATION_DATABASE_URL`, nada muda (desenvolvimento e a suíte do Vitest seguem com o
  superusuário local; o e2e roda o app com o papel restrito, AUD-05, seção 15 "E2E");
  em produção com o mesmo papel nas duas URLs, o `migrate.js` avisa. DEPLOY (seção 4 e tabela de
  problemas) e `.env.example` documentam as variáveis.
- **Revisão do papel de runtime (rodada seguinte ao C16):** (AUD-01) as guardas de cascata da
  0009/0011 (`pg_trigger_depth() > 1`) eram contornáveis com gatilho em tabela temporária, porque
  TEMP vem para PUBLIC; o `ensureRuntimeRole` tira TEMP de PUBLIC no banco, CREATE no esquema
  public, e UPDATE/DELETE de `commercial_events` e `finance_events` e DELETE de
  `quote_acceptances` e `finance_payments` do grupo (e do login), a cada subida (o GRANT em bloco
  os desfaria numa migration), e recusa a subida se o dono não conseguiu tirar o TEMP; a cascata
  LGPD continua (as ações das chaves estrangeiras rodam como o dono da tabela). (AUD-02) A 0013
  impede anular ou trocar `number_seq`/`number_year` de orçamento e contrato emitidos, que era o
  que tornava o documento apagável; e também tirá-los do dono (VER-03, abaixo). (AUD-03) Serviço `migrate` no compose: o `web` e o `worker`
  ficam sem `MIGRATION_DATABASE_URL` e com `POSTGRES_PASSWORD` vazia, por cima do `env_file` (o
  `.env` de produção traz a senha do dono). O passo de compose do CI confere isso com as senhas
  gravadas no próprio `.env` (com o `.env.example` em branco a checagem passava mesmo sem as
  duas linhas) e `tests/unit/infra/compose-senha-do-dono.test.ts` lê o compose. (AUD-08) O
  CREATE ROLE do grupo só roda quando ele não existe (sem ERROR no log do Postgres a cada subida).
  (SEC-01) URL de conexão que não se lê (senha com `/ # ? %`) é recusada no `env.ts` com a dica
  e sem o valor; o logger mascara `esquema://usuario:senha@`. O `scripts/migrate.ts` não confere
  de novo (IND-03): a segunda conferência que ficava lá (`userOf` das duas URLs) nunca disparava,
  porque o `getEnv()` recusa antes, e nenhum teste falhava sem ela; agora a do `env.ts` é a única,
  e o teste do bundle ("migrate.js com a APP_DB_PASSWORD que quebra a URL") reprova sem ela. Falhas de acesso do papel (28000,
  28P01, 42501) têm mensagem própria no `migrate.js`, na CLI e no `posts:before-restore`
  (`src/server/db/access-errors.ts`).
- **Integração com o F4-16 (achado VER-01, decisão):** a exclusão LGPD do F4-16 limpava o
  histórico do financeiro com um UPDATE do app em `finance_events` (marca
  `recjota.finance_erase_client` + `finance_events_guard` da 0012), e o papel do app não tem esse
  UPDATE: em produção a tela, o `clients:erase` e a reexclusão do `posts:after-restore` davam
  42501 (os testes rodam como superusuário e não viam). Duas saídas foram pesadas. (a) Devolver o
  UPDATE ao papel e confiar no `finance_events_guard`: a marca é um `set_config` que qualquer
  papel põe na própria transação, então o app (uma injeção de SQL, um web comprometido) limparia
  quando quisesse o vínculo e o texto do histórico de um cliente vivo, sem excluí-lo. (b) Manter o
  UPDATE revogado e deixar a limpeza com o banco, como dono: escolhida, porque é o mesmo desenho
  do comercial (a trilha sai pela cascata das chaves estrangeiras, que roda como o dono da tabela)
  e amarra a limpeza à exclusão de fato. A migration `0014_finance_events_exclusao` cria o gatilho
  `clients_finance_events_erase` (AFTER DELETE em `clients`, por linha) com a função SECURITY
  DEFINER `finance_erase_client_events()` (do dono, `search_path` fixo `pg_catalog, public,
  pg_temp`, EXECUTE tirado de PUBLIC); ela põe a marca só durante o próprio UPDATE, então o
  `finance_events_guard` continua valendo (só `client_ulid` vira nulo, o motivo vira o texto
  padrão e a pessoa do portal some; valores, tipo, entidade e hora ficam) e o `client_erased`
  gravado antes do DELETE fica com o ULID. O único caminho até essa limpeza é apagar a linha do
  cliente, e o `clients_ulid_guard` (mesma migration) impede trocar o ULID de um cliente (sem
  ele, o app trocaria o ULID de um cliente vivo, criaria outro com o antigo e apagaria a cópia).
  `detachClientFinance` não toca mais em `finance_events` (só grava o `client_erased`). Testes em
  `runtime-role.test.ts`: a exclusão pela CLI (cliente com contrato assinado, título com
  recebimento e histórico) e pela tela com o papel do app (reprovava com 42501 antes); com a
  marca do próprio cliente ou de outro, o papel do app não faz UPDATE em `finance_events` (nem em
  coluna de valor), não chama a função do gatilho e não troca o ULID. Varredura estática
  (`tests/unit/db/append-only-dml.test.ts`): falha se aparecer `.update`/`.delete` do Drizzle ou
  UPDATE/DELETE/TRUNCATE em SQL cru numa tabela de `APPEND_ONLY_TABLES` em `src/` ou `scripts/`
  fora da lista de exceções justificadas (hoje vazia; os UPDATEs de `quote_acceptances` e
  `finance_payments`, que só perderam o DELETE, são permitidos). Mensagem: o 42501 com as
  permissões do papel em dia (`runtimeGrantsInPlace`: SELECT/INSERT/UPDATE/DELETE em `clients`)
  não manda mais rodar o migrate (que reaplicaria o REVOKE): a CLI diz que é erro do sistema e
  pede um chamado com o comando que falhou (`appOperationRefusedMessage`), e o log leva o erro
  (sem dados sensíveis); sem as permissões (backup restaurado antes do migrate), a mensagem de
  antes. Na tela, o 42501 continua a mensagem genérica de erro inesperado (o portal não exclui
  cliente).
- **Documento numerado preso ao dono (achado VER-03):** a cascata das chaves estrangeiras roda
  como o dono da tabela e chega à profundidade 2 (a exceção de cascata da 0011) a partir de
  qualquer pai que o papel do app pode apagar. Com DML puro, o app movia o contrato assinado e o
  orçamento aceito para um cliente descartável (`client_id`) e apagava o cliente, e o contrato
  sumia inteiro com as versões congeladas, as assinaturas e a trilha. As variantes do mesmo
  desenho: o orçamento para um contato não convertido (`lead_id`) e apagar o contato; o contrato
  para um rascunho apagável (`quote_id`) ou para o aceite de outro orçamento
  (`quote_acceptance_id`); apagar o contato que já virou cliente (pai do orçamento pela
  `lead_id`) ou trocar o cliente dele (`converted_client_id`) e apagar o descartável. A guarda
  foi para o banco, na própria 0013 (é deste branch e não foi aplicada em lugar nenhum; a guarda
  do documento emitido fica numa função só, `commercial_document_number_guard`), e não numa 0014:
  com `number_seq` preenchido, o orçamento não troca de contato nem de cliente, e o cliente só
  passa de nulo para um valor na conversão, conferida com `commercial_leads.converted_client_id =
  NEW.client_id` (o `convertLeadToClient` agora grava o contato convertido antes de levar os
  orçamentos); o contrato não troca de cliente, de orçamento nem de aceite. O gatilho
  `commercial_leads_conversion_guard` impede apagar o contato convertido fora da cascata da
  exclusão do cliente e trocar o cliente dele. Sem número (rascunho), nada muda. A exclusão LGPD
  do cliente (com contrato assinado e contato convertido), a do contato não convertido e a
  conversão com orçamento numerado seguem iguais. Teste: "VER-03: …" em `runtime-role.test.ts`
  (papel do app: onze UPDATE/DELETE recusados com P0001, entre eles o orçamento só do contato
  ganhando cliente sem conversão e o do contato convertido que já tem outro cliente; o rascunho
  continua livre e o cliente e o contato descartáveis continuam apagáveis).
- **Revisão V11 do papel de runtime (achados V11-01, V11-03 e V11-04; migration
  `0015_numeracao_e_anonimizacao`):**
  - (V11-01) A recusa de trocar só o aceite do contrato emitido (`quote_acceptance_id`) não tinha
    teste: o único caso trocava o orçamento e o aceite juntos, e a recusa do `quote_id` já pegava.
    O "VER-03" de `runtime-role.test.ts` ganhou, com o papel do app, a troca só do aceite pelo de
    um rascunho apagável (P0001), e depois apaga o rascunho (o aceite vai junto, em cascata) e
    confere que o contrato assinado, a trilha dele e o aceite a que aponta ficam. Tirar a
    cláusula da função (numa migration temporária, fora do commit) reprova o teste nessa linha.
  - (V11-03) O `ensureRuntimeRole` aceitava como papel do app um login membro do papel dono das
    tabelas (com herança ele altera a tabela e desliga gatilho como o dono; sem herança, faz SET
    ROLE) ou com CREATE no banco (cria esquema, função e gatilho em tabela própria, e o DELETE de
    dentro do gatilho passa pela exceção de cascata, o vetor do AUD-01). Os dois exigem um GRANT
    manual do administrador. Agora `refuseInheritedPowers`, no fim e já com o grupo dado (a
    herança pelo grupo conta), recusa com `RuntimeRoleError` quando
    `pg_has_role(login, dono, 'MEMBER')` vale para o dono de alguma relação do public, quando o
    login é (ou pertence a) o dono do banco — que tem CREATE por padrão e, mesmo que o tire de
    si, pode dá-lo de volta — ou quando `has_database_privilege(login, banco, 'CREATE')`; a
    transação desfaz tudo e o papel fica como estava. Decisão: recusar o CREATE em vez de
    revogá-lo como o TEMP. O TEMP vem de PUBLIC por padrão (ninguém o deu ao app); o CREATE no
    banco alguém deu de propósito, e o REVOKE em PUBLIC tiraria também o CREATE de um dono das
    migrations que só o tem por PUBLIC (o migrator cria o esquema `drizzle`). O erro diz o REVOKE
    a fazer. Quatro casos novos no `it.each` do poder de administração (membro com herança, membro
    só com SET ROLE, CREATE no banco e dono do banco sem o próprio CREATE); tirar a chamada, cada
    uma das três recusas ou trocar `MEMBER` por `USAGE` reprova.
  - (V11-04) A guarda da 0013 só prendia o documento depois de numerado: as ligações postas no
    rascunho valiam para sempre. Um orçamento com cliente e com um contato que não virou esse
    cliente era numerado, aceito e ganhava contrato assinado, e apagar o contato (livre, porque
    não foi convertido) levava tudo em cascata; o mesmo com o contrato rascunho apontado para o
    aceite de um orçamento rascunho apagável. A 0015 refaz `commercial_document_number_guard`
    (agora BEFORE INSERT OR UPDATE) e confere no momento em que o número entra — o envio
    (`number_seq` passando de nulo a um valor) ou um INSERT que já traz o número: orçamento com
    contato e cliente só com `commercial_leads.converted_client_id = client_id`; contrato só com
    o `quote_id` de um orçamento numerado, o `quote_acceptance_id` de um aceite desse orçamento e
    o mesmo `client_id` do orçamento. Depois da numeração vale a 0013, e o rascunho continua
    livre. O fluxo legítimo nunca cria essas combinações (`createQuote` grava o cliente ou o
    contato; a conversão grava o contato convertido antes de levar os orçamentos; o contrato nasce
    do aceite do orçamento do cliente): `tests/integration/commercial` e
    `tests/integration/finance` inteiros passam. Teste "V11-04: …" em `runtime-role.test.ts`
    (papel do app: a numeração recusada no orçamento da sonda B, no INSERT já numerado, no
    contrato com o aceite de outro orçamento, com outro cliente, com o rascunho e o aceite dele —
    direto e em dois passos — e no INSERT do contrato já numerado; numerados o orçamento do
    contato convertido, o só do contato e o contrato coerente). No "VER-03", o orçamento do
    contato convertido com outro cliente (que prova a recusa de trocar o cliente já gravado) virou
    dado anterior à 0015, numerado com os gatilhos desligados pelo superusuário do teste.
- **Revisão VV11 do papel de runtime (achados VV11-01, VV11-03 e VV11-05; migration
  `0016_aceite_congelado_e_cliente_do_titulo`):**
  - (VV11-01) A 0015 conferia, na numeração do contrato, o orçamento e o cliente do aceite, mas não
    a versão: `quote_acceptances.quote_version_id` também é pai do aceite em cascata (e o aceite,
    do contrato). Com INSERT em `quote_acceptances` e em `quote_versions`, o papel do app gravava o
    aceite do orçamento numerado com a versão de um rascunho apagável (ou com uma versão rascunho
    que ele punha no próprio orçamento numerado), numerava o contrato com esse aceite, e apagar o
    rascunho (ou só a versão, livre por não ser congelada) levava o contrato numerado e assinado.
    A 0016 cria `quote_acceptances_version_guard` (BEFORE INSERT OR UPDATE OF `quote_id`,
    `quote_version_id`): o aceite só entra com uma versão do próprio orçamento e congelada
    (`frozen_at` preenchido). A versão congelada não sai por DELETE direto (0011) nem descongela
    ou troca de orçamento (0009), e o orçamento numerado também não sai: o pai em cascata do
    contrato numerado fica preso. A 0016 também refaz `commercial_document_number_guard` (só a
    checagem do contrato muda) para exigir, na numeração, que o aceite aponte para a versão
    congelada do mesmo orçamento — o que cobre o aceite gravado antes da 0016. O UPDATE dessas
    colunas já era recusado pelo `quote_acceptances_guard` (0009); a cláusula fica para o caso de
    alguém afrouxar aquela guarda. O fluxo legítimo (aceite pelo link, pelo portal e informado
    pela agência) usa a versão enviada do próprio orçamento: `tests/integration/commercial` e
    `tests/integration/finance` inteiros passam; o fixture do CHECK do aceite em
    `immutability.test.ts` e os rascunhos com aceite do "VER-03" e do "V11-04" passaram a usar
    versão congelada. Teste "VV11-01: …" em `runtime-role.test.ts` (papel do app: o aceite com a
    versão em rascunho e com a congelada de um rascunho e com uma versão rascunho do próprio
    orçamento dão P0001; aceites anteriores à 0016, gravados com os gatilhos desligados, não
    numeram o contrato; o aceite da versão enviada e o contrato numerado com ele passam, e apagar
    o rascunho e a versão rascunho não leva o contrato assinado; a cláusula do UPDATE, com só o
    `quote_acceptances_guard` desligado numa transação desfeita, também dá P0001).
  - (VV11-03) O `ensureRuntimeRole` recusava CREATE no banco, mas aceitava CREATE num esquema que
    já existe: com `grant create on schema drizzle`, o login criava tabela, função e gatilho no
    `drizzle` e apagava um orçamento numerado de dentro do gatilho (a exceção de cascata da 0011).
    Agora `refuseInheritedPowers` também recusa quando o login tem CREATE em algum esquema
    (`has_schema_privilege(login, esquema, 'CREATE')`) ou é dono de um esquema ou membro do dono
    (`pg_has_role(login, dono, 'MEMBER')`, que pega o membro só com SET ROLE), fora os temporários
    e os de TOAST; dentro da transação, sem mudar o papel. Decisão: recusar, e não revogar o
    CREATE do `drizzle` junto com o do public. O PUBLIC não tem CREATE no `drizzle` (o esquema é do
    dono das migrations, que o cria e continua com tudo por ser o dono): só sobraria tirar um GRANT
    dado de propósito ao app, e só naquele esquema, enquanto a recusa vale para qualquer esquema e
    não toca no que é do dono. É a mesma regra do CREATE no banco (V11-03). Alcance: o
    `has_database_privilege` e o `has_schema_privilege` contam só privilégio direto ou herdado, e a
    pertença só com SET ROLE (`pg_has_role(…, 'MEMBER')`) é olhada só para os donos das tabelas,
    do banco e dos esquemas; os atributos de administração (superusuário e os outros) são olhados
    só no próprio login. Não são recusados a pertença a outro papel com atributo de administração
    (com ou sem herança: o atributo nunca é herdado e só vale depois do `set role`), a pertença só
    com SET ROLE a papel com TEMP ou CREATE, o TRUNCATE e o TRIGGER dados por GRANT manual e a
    pertença a `pg_execute_server_program`; todos exigem um GRANT manual do administrador e ficam no
    PENDENCIAS (VVV-02), com a correção sugerida.
  - (VV11-05) A recusa do membro do dono do banco só com SET ROLE não tinha caso: trocar `MEMBER`
    por `USAGE` na checagem do `datdba` passava, porque o caso "dono do banco" usa o próprio login
    como dono. O `it.each` ganhou "membro do dono do banco só com SET ROLE" (`grant <dono> to login
    with inherit false, set true`), "CREATE no esquema drizzle" e "membro do dono de um esquema só
    com SET ROLE", e cada caso passou a conferir o trecho da mensagem da sua recusa (uma recusa
    cobre a outra: o membro do dono do banco também é membro do dono do esquema public). Trocar
    `MEMBER` por `USAGE` no `datdba`, tirar a recusa nova, o `has_schema_privilege` ou o dono do
    esquema reprova o caso correspondente.
- **Percent-encoding inválido no proxy para todo caminho:** a primeira versão reescrevia a
  requisição (`NextResponse.rewrite`), passou na integração e reprovou no e2e com servidor real (o
  Next 16 casa os parâmetros da rota dinâmica com a URL original mesmo depois da reescrita e o 500
  continuava). O redirecionamento custa uma ida a mais só para URL estragada; `_invalido` é pasta
  privada do App Router, nunca rota fixa. O `/pagar/` da Fase 4 segue a mesma regra (e2e
  "cobrança por link: …" em `cache-cabecalhos.spec.ts`).
- **Integridade do documento:** o portal do orçamento esconde "Aceitar orçamento" e registra o
  alerta `commercial_integrity` quando o documento não confere; o do contrato mostra o aviso
  `portal-contract-integrity`.
- **Assinatura sozinha:** a regra fica no invólucro do PDF (`wrapBrandDocument`), fora do hash, e
  vale também para documento já enviado; o rodapé continua "pág. X/Y" (Parte A.7, que prevalece
  sobre o wireframe).
- **Testes de outras frentes ajustados** (efeito das guardas, sem mudar o que provam):
  `tests/integration/finance/schema.test.ts` apaga o orçamento numerado pelo caminho real (a
  exclusão LGPD do contato) e confere que o DELETE direto é recusado (P0001);
  `tests/unit/lgpd/rules.test.ts` aceita as três colunas `trail_hash` como prova que sai na
  exportação, como `commercial_events.hash`.

## 38. Fase 4: financeiro (a receber, a pagar, fee mensal, cobrança e notas), como ficou e decisões

A agência lança o que tem a receber e a pagar, cria o fee mensal de cada cliente (as parcelas saem
sozinhas), cobra pelo WhatsApp, por e-mail ou por um link com o Pix pronto, registra o recebimento
(baixa manual), registra a nota fiscal emitida no Emissor Nacional, vê o fluxo de caixa com a
projeção e a margem por cliente e exporta o CSV para o contador. O cliente paga pelo link ou pelo
portal ("Pagamentos") e avisa "Já paguei". O desenho é a Parte H de `docs/ESPEC-FASES-2-4.md` (com
os ajustes da Parte A, que prevalecem) e o plano foi o D.4 (F4-1 a F4-14). Esta seção diz como
ficou e registra as decisões tomadas no caminho. O que a fase acrescentou às peças compartilhadas
está na §35; as rotinas, na §6; a segurança, na §10; a Saúde, a LGPD e a CLI, nas §29 a §31.

Não há integração com banco (a baixa é manual; Pix Automático configurado no banco é só
informativo) nem emissão de nota pelo sistema (a nota é emitida no Emissor Nacional e registrada
aqui).

### Onde fica

- **Schema:** `src/server/db/schema/finance.ts` (12 tabelas: contas, categorias, perfil de
  cobrança do cliente, fee e valores do fee, notas, títulos, recebimentos, arquivos, links de
  cobrança, histórico de cobrança e histórico do financeiro), relações no fim de `relations.ts`,
  migration `drizzle/0010_financeiro.sql` com os triggers escritos à mão no fim. Enums em
  `src/shared/enums/finance-*.ts`.
- **Regras puras:** `src/shared/rules/finance.ts` (limites, datas e competência, categorias-modelo,
  vencimentos de fee, parcela e cartão, fee, situação mostrada, parcelamento, recebimento e
  estorno, link e pausa, régua, boleto, WhatsApp, `FINANCE_MESSAGES`), `finance-core.ts`
  (mensagens dos casos de uso, tipos e tetos dos arquivos), `finance-recurrence.ts` (plano do
  gerador e prévia, reajuste, encerramento, avisos), `finance-daily.ts` (agendador, trava,
  batimento, resumo), `finance-charge.ts` (estado da página do link, janela da régua, "Falar no
  WhatsApp" de quem paga, `CHARGE_MESSAGES`), `finance-cashflow.ts` (saldos, realizado, projeção,
  imposto, simulação, margem), `finance-export.ts` (CSV), `finance-from-quote.ts`
  (materialização), `finance-lgpd.ts`, `finance-restore.ts`, `finance-health.ts` e
  `pix-brcode.ts` (chave Pix, BR Code, CRC16, máscara). Dinheiro: o fim de `money.ts`
  (`splitCents`, `splitWithDownPayment`, `formatCentsCsv`). Zod em
  `src/shared/schemas/finance.ts` e `finance-files.ts`; formas e textos das telas em
  `src/shared/finance-view.ts`, `finance-screens.ts` (`FINANCE_SCREEN_TEXT`) e
  `finance-payment-screens.ts` (`PAYMENT_SCREEN_TEXT`).
- **Servidor:** `src/server/modules/finance/` — núcleo (`records`, `events`, `shared`,
  `settings`, `accounts`, `categories`, `defaults`, `profiles`, `entries`, `payments`,
  `invoices`, `files`), fee e rotina (`recurrences`, `generator`, `recurrence-alerts`, `check`,
  `daily`), cobrança (`charge-links`, `charge`, `charge-public`, `charge-mail`, `reminders`,
  `pix-qr`), leitura (`queries`, `cashflow`, `export`, `export-request`, `dashboard`), orçamento
  (`from-quote`), LGPD, guarda e Saúde (`lgpd`, `restore`, `health`) e telas (`form-actions`,
  `pages`, `payment-pages`, `payment-file-response`). Server Actions finas em
  `src/app/_actions/finance.ts` e `finance-payments.ts`.
- **E-mails:** `src/server/mail/templates/finance-definitions.ts` + `finance-mails.tsx`
  (`finance-pix-key-changed`, `finance-receipt`), `finance-recurrence-{definitions.ts,mail.tsx}`
  (`finance-recurrence-alert`) e `finance-charge-{definitions.ts,mails.tsx}` (`finance-charge`,
  `finance-charge-reminder`, `finance-payer-notified`).
- **Telas:** `src/app/painel/financeiro/**` (Resumo, `receber`, `pagar`, `novo`,
  `titulos/[ulid]`, `fees`, `fees/novo`, `fees/[ulid]`, `fluxo`, `margem`, `notas`, `exportar`,
  `configuracoes`), a seção do cliente (`id="financeiro"`), o bloco "Financeiro hoje" do painel, o
  cartão de Configurações; `src/app/pagar/[token]` (+ `arquivo/[fileUlid]` e o `not-found`);
  `src/app/portal/pagamentos/**` e o cartão do "Seu painel"; route handlers
  `/api/financeiro/arquivos/[ulid]` e `/api/financeiro/exportar`. Componentes em
  `src/components/finance/`.
- **Worker:** jobs `run-finance-daily` (agendador `financeiro-diario`) e
  `dispatch-finance-reminders` (agendador `lembrar-cobrancas`), os dois na fila `default`.

### Modelo de dados

- **Título** (`finance_entries`): a receber ou a pagar, com competência (mês), vencimento, valor,
  `paid_cents` e situação (`open`, `paid`, `canceled`; "Vencido" é só da tela). O a receber tem
  sempre `code`/`code_year`/`code_seq` (numeração `receivable` no mesmo INSERT) e cliente (salvo
  anonimizado); o a pagar nunca tem código. Parcelas de um plano dividem `installment_group`.
- **Recebimento** (`finance_payments`): imutável; só o estorno muda (`voided_at` e `void_reason`
  uma vez, `voided_by` junto). `finance_payments_guard` compara a linha inteira (coluna nova num
  ALTER futuro já nasce congelada); DELETE sempre recusado; `recorded_by`/`voided_by` podem virar
  nulos (pessoa removida). Única outra porta (0012): na transação da exclusão LGPD, do recebimento
  de título já anonimizado só saem a observação e o texto do motivo do estorno.
- **`lock_version` do título** (`finance_entries_bump_lock_version`): mudar só
  `reminders_paused`, `reminders_snoozed_until` ou `updated_at` não soma (A.3 item 8: o "Já paguei"
  do cliente não pode dar 409 a quem edita); qualquer outra coluna soma 1, e o valor que o UPDATE
  tenta gravar é ignorado. Contas e fee usam o `recjota_bump_lock_version()` genérico.
- **Nota** (`finance_invoices`): número único entre as emitidas; chave de acesso única entre as
  emitidas que a têm. A cancelada libera número e chave. Uma nota cobre 1..N títulos do mesmo
  cliente.
- **Idempotência** (índices únicos parciais): `(recurrence_id, competence)` do fee; um título por
  `quote_installment_id`; um fee por `quote_id`; `(entry_id, idempotency_key)` do recebimento;
  `(entry_id, offset_days, stage_due_on) where kind = 'reminder_email'` do lembrete;
  `(entry_id, sha256)` do arquivo do título.
- **Boleto:** `boleto_url` só `https://` com host limpo; linha digitável com 47 ou 48 dígitos.
- **Cliente com a receber não sai sem a LGPD:** `client_id` é `SET NULL` e o CHECK
  `finance_entries_client_check` (a receber exige cliente, salvo `anonymized_at`) recusa a cascata
  com 23514 — de propósito (retenção fiscal; "LGPD, guarda de restauração e Saúde" abaixo).
- **`finance_events`:** histórico só de inclusão (UPDATE só na exclusão LGPD daquele cliente,
  0012), sem FK, `entity_ulid` anulável, `created_at` por `clock_timestamp()`. `FinanceEventEntity`: `entry`, `payment`, `recurrence`, `invoice`,
  `account`, `category`, `file`, `charge_link`, `settings`, `client`.
- **Categorias-modelo** (19, `FINANCE_DEFAULT_CATEGORIES`) ficam em código, não na migration (o
  `resetDb` faz TRUNCATE): `ensureFinanceDefaults` com `ON CONFLICT DO NOTHING` sem alvo (pula o
  modelo cujo nome a agência já usou). O sistema só renomeia, nunca arquiva o modelo.

### Permissões e policies

- Owner e admin: o financeiro inteiro (`finance.view` e `finance.manage`); só o owner troca a
  chave Pix, a alíquota e os lembretes (`settingPolicy.manageFinance`); o admin vê a chave
  mascarada e os valores.
- Gestor (`finance.receivables`): vê, cobra e registra contato só no a receber dos clientes
  vinculados (e o contato de cobrança e os fees deles, só leitura). Não registra recebimento, não
  estorna, não envia nem remove arquivo, não cria fee, não vê o a pagar, contas, categorias,
  notas, fluxo, margem nem CSV (403 pela policy em tudo).
- `client_admin` (`finance.portal`): "Pagamentos" no portal (só o a receber "Mostrar ao cliente no
  portal", nunca o cancelado; arquivos e notas visíveis). `client_viewer` e criador: nada (403).
- Título anonimizado: só quem vê todos os clientes vê; mexer nele responde 409 com texto próprio
  antes do 403 de `finance.manage`. `delete` do título, do recebimento, da nota, do link e do
  histórico de cobrança é sempre falso (nem o sistema).
- Acesso direto por ULID carrega sem escopo e responde 403 pela policy; ULID inexistente ou
  malformado, 404. Filtro de cliente com ULID fora do alcance → lista vazia (nunca outro cliente).

### Núcleo: lançamento, recebimento, nota e arquivos

- **Casos de uso** `(ctx, input)`: Zod → policy → transação com travas na ordem de id →
  `finance_events`. Nenhum evento guarda e-mail, telefone, observação, descrição, favorecido ou
  rótulo do job (`entrySnapshot` só leva valores, datas, situação e ULIDs).
- **Lançamento:** título único ou plano de parcelas (a quantidade inclui o sinal; com uma parcela
  o sinal não se aplica; parte zerada recusada); intervalos "Todo mês" (mesmo dia; 31 vira o último
  dia), "A cada 15 dias" e "Toda semana"; código por parcela dentro da transação (rollback devolve
  o número). Cartão: o vencimento vem da fatura (`cardDueDate`: compra até o fechamento entra na
  fatura do mês). Editar exige o `lock_version`; cancelar e reabrir pedem motivo.
- **Recebimento:** total ou parcial, com juros/multa e desconto; o principal precisa ser > 0;
  título pago devolve `already_paid` com texto próprio; idempotência por `(entry_id,
  idempotency_key)` (o replay devolve o mesmo recebimento, "Este recebimento já estava
  registrado."); `expectedPaidCents` divergente → 409; conta arquivada ou de cartão recusada;
  recibo por e-mail (`finance-receipt`) se o contato pediu. Estorno uma vez só, com aviso quando o
  título tem nota emitida. Valor novo do título só em aberto e acima do que já entrou.
- **Nota:** cobre títulos pagos do mesmo cliente; "Nota não exigida" com motivo e desfazer;
  cancelar com motivo.
- **Configurações** em `settings` (linha global): `finance.pix`, `finance.tax`,
  `finance.reminders`; valor ilegível → padrão + `log.warn`. Trocar a chave Pix: só o owner, com a
  senha (limite `financePixKey`), evento `pix_key_changed` só com a chave mascarada, notificação e
  e-mail a **todos** os owners ativos. A chave aceita CNPJ alfanumérico (IN RFB 2.229/2024);
  celular sem "+55" é lido como CPF e a mensagem lembra o "+55".
- **Arquivos:** envio em um passo pela porta de anexos (`finance_entry`, `finance_invoice`; §35),
  com `tipo` (boleto, comprovante, PDF e XML da nota, outro) e, no comprovante, `pagamento=<ulid>`
  de um recebimento do mesmo título (outro → 422). Visíveis por padrão: boleto e PDF da nota (no a
  receber); comprovante, outros e XML, não. O a pagar nunca fica visível (422). Mesmo SHA-256 no
  mesmo título → 409. Entrega por `/api/financeiro/arquivos/[ulid]` (policy), sempre anexo
  `private, no-store`.

### Fee mensal e rotina diária

- **Gerador** (`generateRecurrenceEntries`): trava o fee (`FOR UPDATE`; na rotina, `SKIP
  LOCKED`), confere os meses que já têm título **antes** de pegar o número (nada de número
  queimado) e só avança o cursor (`WHERE next_competence < novo`). Cada parcela: a receber, em
  aberto, código do ano, categoria, conta e forma do fee, visível no portal, descrição
  "{descrição do fee} — {mês}".
- **Criar** gera na mesma transação as parcelas da janela ("hoje" pelo relógio do banco); primeiro
  mês no passado gera desde ele (a prévia mostra quais). Categoria de receita; conta de cartão
  recusada.
- **Cliente arquivado:** o fee não gera nem avisa; ao desarquivar, os meses que ficaram para trás
  saem na rotina seguinte (arquivar não é pausar; para não cobrar, pausar antes).
- **Pausa sem retroativo** (F-D16): retomar pula o cursor para o mês atual e já gera a janela.
- **Reajuste:** a linha de valor do mês; títulos em aberto e sem recebimento da competência em
  diante passam ao valor vigente de cada mês (`amount_changed` em cada um); os com recebimento
  parcial ficam e voltam listados (a tela pergunta antes). Mesmo valor, antes do primeiro mês ou
  acima do teto → 422. Percentual > 0 (meio para cima); reajuste para baixo entra como valor novo.
- **Encerrar:** status `ended` e `ends_on` = último mês; se esse mês ainda não foi gerado, as
  parcelas que faltam saem já (a "última parcela" sempre existe; por isso o último mês vai no
  máximo 24 meses à frente). Com a caixa marcada, os títulos em aberto depois dele saem cancelados
  ("Fee encerrado em {mês}."). Encerrado não muda mais. Não há "editar fee": renovar é criar outro.
- **Avisos de 30 dias** (reajuste e fim): reivindicados por competência com `UPDATE … IS DISTINCT
  FROM … RETURNING`; vão a quem tem `finance.manage` (notificação com `client_ulid`, e-mail
  `finance-recurrence-alert` com `clientUlid`, push a quem recebe push da agência). Fee pausado
  ainda avisa.
- **Rotina `financeiro-diario`** (06:17 de Recife): (1) lista da guarda pendente ou ilegível → sai
  sem fazer nada e sem tocar no batimento; (2) gera os fees, um por transação (até 1.000);
  (3) avisos; (4) rede de segurança da materialização dos orçamentos liberados; (5) conferência;
  (6) batimento `financeiro` (`ok`, `parcial` quando um fee ou aviso falhou, `divergencia` quando a
  conferência achou algo; resumo só com contagens; nunca anda para trás). Trava de sessão
  `finance-daily` (a mesma do `finance:daily`): a segunda execução devolve `busy`.
- **Conferência** (`checkFinanceIntegrity`): Σ principal não estornado = `paid_cents`; `paid_on` =
  data do último recebimento não estornado; situação coerente; numeração do `receivable`. Desvio de
  H.8: só é divergência o maior código **passar** do contador (`sequence_behind`) ou faltar o
  contador do ano (`sequence_missing`); contador à frente acontece por desenho (a LGPD apaga o
  título sem recebimento que tinha o último número; a guarda reaplica o piso). Log só com tipos,
  contagens, ULIDs e anos.

### Cobrança

- **Folha "Cobrar"** (casos de uso em `charge.ts`): "Cobrar no WhatsApp" (texto com o link novo),
  "Copiar código Pix para colar no WhatsApp", "Enviar por e-mail" (limite `chargeEmail`, 10 por
  hora por título), "Copiar link", "Registrar contato", "Pausar lembretes"/"Retomar lembretes" e
  "Revogar links". O link e o código Pix só existem no retorno das ações, nunca no HTML. Cliente
  arquivado não recebe link novo (409 com o texto que manda reativar).
- **Link `/pagar/<token>`:** validade `max(vencimento, hoje) + 60 dias` no fim do dia de Recife;
  abertura contada no máximo uma a cada 10 min (robô de prévia não conta). Pago não revoga (a
  página diz "Pago em …" e mostra a nota visível); vencido mostra "indisponível" mesmo pago (o
  vencimento do link é limite de segurança). Ordem dos estados: cliente arquivado → revogado →
  vencido → cancelado → pago → em aberto. Limites: 60 por hora por IP e 120 por hora por link
  (página, arquivo e "Já paguei"); "Já paguei" 3 por hora por link (no portal, por título e
  pessoa) e 20 por hora por IP; estourou → estado `rate_limited` com o texto, sem 500.
- **Pix:** `chargePixBlock` monta o BR Code (chave das configurações, valor = **saldo** de agora)
  e o QR no servidor (`pix-qr.ts`: `encode` do `uqr` com ECC M e borda 4 → um `<path>` SVG, fundo
  branco fixo, `role="img"`, `aria-label` com o valor; ver §14); erro de montagem → sem bloco, log
  com ULID. Nome e cidade do BR Code: fora de `[A-Z0-9 ]` vira espaço, cortado em 25/15. O
  recebedor mostrado ("Confira o nome no app do banco") é o nome como o banco mostra e o CNPJ de
  Configurações › Comercial só quando válido (`agencyReceiverDocument`, decisão C-D16); sem chave
  Pix, o aviso "O Pix desta cobrança não está disponível agora…".
- **Ordem das travas:** título (`FOR UPDATE`) → link → evento de cobrança → cliente (leitura). Na
  régua, o título é travado com `SKIP LOCKED` e a reivindicação do estágio é o último passo
  (`INSERT … ON CONFLICT DO NOTHING RETURNING` com o link já emitido; se outra execução ganhou, a
  transação inteira é desfeita, link junto).
- **E-mail que não entrou na fila** (Redis fora): na cobrança manual, o registro vira
  `not_queued`, o link que ninguém recebeu é revogado e a tela diz que nada foi enviado (503); na
  régua, `not_queued` ("Não enviado" no histórico) e o estágio não volta (a agência cobra pela
  folha).
- **Pausar lembretes** grava só as colunas da pausa (sem `updated_by`, que somaria a versão);
  quem pausou vai no histórico. `reminders_snoozed_until` é inclusivo (o último dia sem lembrete).
  A pausa é só da régua: "Enviar por e-mail" continua funcionando.
- **"Já paguei"** (link e portal): grava `payer_notice` (recado e, só pelo link, o IP), adia a
  régua até hoje + 3 (nunca encurta uma pausa maior), grava o evento com
  `{ remindersSnoozedUntil, payerNotice: true }` e avisa `finance.manage` e os gestores vinculados
  (notificação `FinancePayerNotified`, e-mail e push com `clientUlid`). Não registra recebimento.
  No portal, pago → 409 e cancelado → 410, conferidos com o título travado.
- **Descarte no envio:** `finance-charge` e `finance-charge-reminder` levam `entryUlid` e
  `linkUlid`; o `processSendMail` relê e descarta (log só com ids) se o título sumiu, não está em
  aberto, o cliente foi arquivado ou o link foi revogado, venceu ou é de outro título — e, **só no
  lembrete**, se os lembretes estão pausados ou adiados (desvio da letra de H.8: quem clicou
  "Enviar por e-mail" quis mandar agora).
- **Régua `lembrar-cobrancas`** (09:10 de Recife): 3 dias antes, no dia, 3 e 10 dias depois
  (configurável); candidatos com e-mail de cobrança e lembretes ligados, na janela de vencimentos
  que ainda podem ter estágio devido (`reminderDueWindow`); estágios por **vencimento**
  (`stage_due_on`: mudar o vencimento reabre a régua); nenhum estágio com mais de 2 dias de
  atraso, e o "−3" e o "no dia" não saem depois do vencimento; até 1.000 títulos por execução. O
  lembrete revoga o link de lembrete anterior do mesmo título (`reissued`).

### Consultas, fluxo, margem e CSV

- **Somas no SQL** (`coalesce(sum(…), 0)` + `assertCents`) entregues às regras puras, que decidem:
  cartão sem saldo, conta sem saldo inicial "indisponível", resultado sem retirada nem aporte,
  semanas, vencidos fora da soma, imposto, simulação e margem. "Hoje" é sempre `agencyToday`.
- **Conta "não é da empresa"** fica fora do "Saldo hoje", da projeção e da simulação; o realizado,
  a margem e a base do imposto contam tudo.
- **Projeção 30/60/90:** semanas de segunda a domingo (a primeira começa hoje); vencidos numa
  linha própria (com "Contar vencidos na projeção", entram na primeira semana e na base do
  imposto). Fora: o a receber anonimizado, fee pausado ou encerrado, fee de cliente arquivado. O
  fee virtual nasce do cursor (nunca conta em dobro um título já gerado). Provisão do imposto no
  dia do DAS do mês seguinte (F-D17); título de imposto já lançado para o mês tira a provisão;
  alíquota não informada → "indisponível", nunca imposto zero. Simulação de atraso por cliente,
  sem gravar nada.
- **Margem:** percentual sobre a receita líquida (recebido − devoluções), em pontos-base; só
  despesas do tipo despesa ligadas ao cliente entram.
- **Listas:** A receber e A pagar abrem em "Em aberto"; os filtros de vencimento forçam "em
  aberto"; em aberto pelo vencimento, o resto do mais recente ao mais antigo.
- **CSV** (`/api/financeiro/exportar?de=&ate=&tipo=movimentos|titulos` e `finance:export`):
  movimentos pela data do crédito, sem estornados; títulos pela competência, cancelados inclusive,
  com a observação interna. Valores positivos com a coluna "Entrada ou saída"; `csvText` em toda
  célula de texto; campo com espaço sai entre aspas; BOM e `;` (abre no Excel com vírgula
  decimal). Rota: sem sessão → login voltando para cá; usuário do cliente → `/portal`; gestor →
  403; período inválido → página 422 própria ("Não deu para gerar o CSV", com "Voltar para
  Exportar"). Data inexistente (30/02) não chega a `daysBetween` (o Zod sai cedo).

### Do orçamento liberado ao financeiro

- `onQuoteBillingReleased` (§37) roda `materializeReleasedQuote` num SAVEPOINT dentro do aceite,
  da última assinatura e da conversão do contato: se o financeiro falhar, o aceite vale do mesmo
  jeito (só `quote_id` no log) e a rede de segurança da rotina diária tenta de novo (passo 4, com
  `SKIP LOCKED`; falha de um orçamento não para os outros; o resumo conta só quando N > 0).
- **Idempotência:** com o orçamento travado, confere o título da parcela e o fee do orçamento
  antes de pegar o número; chamar duas vezes não cria nada nem queima número.
- **Parcelas** viram títulos na categoria de sistema `projeto` (mais de uma → `installment_group`
  = ULID do orçamento e "n de N" pela ordem do plano). A parcela **"na entrega"** não vira título:
  fica em "Parcelas aguardando data" até "Definir vencimento" (`setInstallmentDueDate`, só quem tem
  `finance.manage`; o gestor vê o texto "Quem define o vencimento é o financeiro da agência.").
- **Fee do orçamento** em `fee_mensal`, nunca retroativo: o primeiro mês é no mínimo o da
  liberação (e o seguinte, se o vencimento daquele mês já passou); valores e fim contados do
  início do contrato; itens mensais com prazo viram degraus em `finance_recurrence_amounts`; fee
  já terminado antes da liberação não vira recorrência.
- **Ator:** aceite pelo link e rotina sem pessoa (origem `link`/`rotina`); aceite no portal, a
  pessoa do cliente (origem `portal`); conversão e "Definir vencimento", a pessoa da agência.
- Orçamento cancelado **depois** de liberado mantém os títulos (baixa ou cancelamento manual;
  PENDENCIAS).

### LGPD, guarda de restauração e Saúde

- **Retenção fiscal na exclusão:** fica, sem o nome, o a receber com **qualquer** recebimento
  (mesmo estornado: o recebimento é imutável e a FK é `restrict`) ou com nota; o resto do a
  receber do cliente sai com links, histórico de cobrança e arquivos. A anonimização limpa
  `client_id`, põe "Cliente excluído" no favorecido e o rótulo da categoria na descrição, apaga
  observação, rótulo do job e boleto, e grava `anonymized_at` — desde a 0015 (achado V11-02,
  "Revisão adversarial da Fase 4" abaixo) quem anonimiza o título e limpa os recebimentos dele é o
  banco, no `DELETE FROM clients`, e o `anonymized_at` é definitivo. Desde o F4-16 (F415-01) sai também o
  texto livre que podia citar o cliente: motivo do cancelamento e da nota não exigida do título,
  observação e motivo do estorno do recebimento, observação dos impostos e motivo do cancelamento
  da nota, nome original do PDF da nota, e no histórico do cliente o `client_ulid`, o `reason` e o
  nome de quem avisou pelo portal ("Revisão adversarial da Fase 4" abaixo). O título anonimizado
  em aberto continua em aberto (literal da H.9), fora da projeção e da régua.
- **Arquivos das notas** (inclusive de nota cancelada) são **copiados** para
  `agencia/financeiro/<ano da emissão>/notas/` dentro da transação, antes de a pasta do cliente
  sair (se a exclusão desfizer, sobra uma cópia órfã, sobrescrita na próxima tentativa); SHA-256
  diferente ou original ausente só geram aviso no log (só ULID).
- **Evento `client_erased`** só com contagens e só se havia financeiro; origem painel, CLI ou
  restauração. Exclusão × recebimento: com os títulos na ordem de travas, o "Registrar
  recebimento" que chega durante a exclusão espera e recebe 404; sem impasse.
- **Exportação:** oito JSON e a pasta `financeiro/` (§30); o gestor não recebe as notas; o
  histórico de cobrança sai com IP e navegador (dados do titular); o a pagar não entra.
- **Guarda de restauração** (`finance-restore.ts`, `restore.ts`): o before-restore lista
  `settled` (títulos com recebimento não estornado registrado depois do ponto), `created` (títulos
  criados depois) e `voided` (recebimentos de antes estornados depois, que voltam a valer no banco
  restaurado); o after-restore lista para refazer, desativa os links válidos dos títulos recebidos
  (o cliente abriria o Pix de algo que já pagou), adia os lembretes por 7 dias (nunca encurta) e
  grava `restored_after_backup` só quando algo mudou. `RevokedAccess.financeChargeLinks` = links
  emitidos ou revogados depois do ponto (motivo `restore`), opcional para as listas antigas
  continuarem válidas. `posts:laravel-rollback` recusa com qualquer título, fee ou nota, dizendo
  quantos títulos e recebimentos ficam só no banco novo e como exportar (`finance:export`); com
  `--aceito-perder-financeiro`, avisa e segue.
- **Saúde:** "Rotina do financeiro" e "Conferência do financeiro" (§29).

### Telas

- **Navegação:** "Financeiro" depois de Comercial (ícone `Wallet`, fora da barra de baixo do
  celular); `CAN_OPEN.finance` = agência com `finance.view` ou `finance.receivables`. No portal,
  "Pagamentos" (`menuOnly`, entre Fotos e Contratos) para quem tem `finance.portal`.
- **Abas como chips** (Resumo, A receber, A pagar, Fee mensal, Fluxo, Margem, Notas, Exportar e
  Configurações), roláveis no celular, a atual com `aria-current`: desvio pequeno de H.7, que fala
  num menu "Mais" — assim a aba ativa fica visível e tudo funciona sem JavaScript. O gestor não tem
  abas: `/painel/financeiro` vai para A receber, que se chama "A receber".
- **Primeira abertura:** "Seu financeiro começa aqui." com "Cadastrar conta" e "Configurar Pix".
  As categorias-modelo nascem na primeira tela de quem lança (Resumo, "Novo a receber", "Novo a
  pagar", "Novo fee mensal" e Configurações do financeiro: `ensureFinanceDefaultsIfMissing`, uma
  leitura barata que só grava sem modelo nenhum). **Achado do e2e F4-13:** antes só o Resumo sem
  conta e sem título criava os modelos; quem entrava por Configurações › Financeiro, cadastrava a
  conta e ia ao fee encontrava "Categoria" sem opção, para sempre. Teste: "owner que começa por
  Configurações › Financeiro …" em `tests/integration/finance/pages.test.ts`.
- **Aviso depois de criar:** lançar e criar fee redirecionam com o texto exato ("3 parcelas
  criadas.", "Fee criado. 2 parcelas já estão em A receber.") num retorno de leitura única; com o
  Redis fora, a chave fixa de `PANEL_NOTICES`.
- **Fee novo** em `/painel/financeiro/fees/novo` (H.7 não listava rota; `?cliente=` vindo da seção
  do cliente), com a prévia das parcelas que "Vão ser criadas agora".
- **Recebimento:** o formulário usa JavaScript (o comprovante vai depois, pela porta de anexos); a
  chave de idempotência é um UUID gerado no render do servidor (cada abertura tem a sua; o duplo
  clique repete a mesma); o resumo vivo usa a mesma conta do caso de uso; o valor já vem com o
  saldo; sem conta cadastrada, o aviso e o botão desligado.
- **Notas:** "Registrar nota emitida" é por cliente (`/painel/financeiro/notas?cliente=`): os
  títulos pagos sem nota vêm marcados, o valor vem com a soma e "Dados para copiar" traz tomador,
  CPF/CNPJ, valor, descrição e competência. "Abrir Emissor Nacional ↗" vai a
  `https://www.nfse.gov.br/EmissorNacional` (confirmar com o contador). PDF e XML vão na própria
  nota. **Achado do e2e F4-13:** registrar a nota do último título sem nota troca a seção pelo
  estado vazio e o formulário sumia com a mensagem de sucesso; agora `FinanceForm` tem
  `successOnPage` (o `InvoiceForm` usa), que leva o sucesso ao aviso do topo (`page-success`, foco
  em `page-feedback`) pelo `onResult` do `useConnectedActionState`.
- **Fluxo:** realizado em cartões por mês (cabe a 320 px), projeção por semana com "Saldo
  negativo" em REC RED e texto, simulação num formulário GET.
- **Painel inicial:** "Financeiro hoje" só para quem tem `finance.view` e só com algo vencendo hoje
  ou vencido; usa "Cobranças vencidas", nunca "Atrasados". Selo "Vencido" em REC RED sempre com
  texto.
- **Configurações:** a tela fica em `/painel/financeiro/configuracoes`; Configurações do painel
  tem só o cartão que leva para lá (A.18).
- **Página `/pagar/<token>`:** `PublicShell` com "COBRANÇA 2026/0123", saldo e vencimento, "Pagar
  com Pix" (código, "Copiar código Pix", "Ver QR Code" num `<details>` no celular e aberto a
  partir de 640 px), boleto ("Abrir boleto", "Copiar linha digitável", "Baixar boleto (PDF)"), "Já
  paguei, avisar a RecJota" e "Falar no WhatsApp" (o número de `SITE.whatsapp`); pago, cancelado,
  link sem validade, limite e serviço fora com o próprio texto. Redis fora: a tela "Não
  conseguimos abrir a cobrança agora" em HTTP 200 (página do App Router só troca o status por
  `notFound()`/`forbidden()`); os downloads respondem 503 de verdade. A página não traz o token no
  HTML; só os links de download do próprio título levam o token no caminho (é o endereço que a
  pessoa já abriu). Pelo link, o que não é visível dá 404.
- **Portal "Pagamentos":** abas "Em aberto", "Pagos" (12 meses) e "Notas fiscais", com contagem e
  estado vazio; detalhe com o mesmo bloco do Pix e "Já paguei"; cartão no "Seu painel" ("Você tem N
  pagamento(s) em aberto", "Ver pagamentos") ou o link discreto "Ver pagamentos e notas fiscais".
  Arquivo de outro cliente, oculto ou cancelado → 403 pela policy; arquivo de outro título
  pendurado no ULID ou sumido do disco → 404.
- **`CopyButton.manualMessage`:** com o código à vista, a cópia recusada só manda tocar e segurar
  (sem repetir o texto num campo).

### Decisões registradas

- **Régua no fim do dia do vencimento** (`endOfAgencyDay`): com o prazo no começo do dia, o
  `dueReminderStage` descartaria o "no dia". Estágios às 09:10; 2 dias de atraso aceito.
- **Histórico em `finance_events`**, não em `activity_log` (A.6 vale sobre H.5).
- **Pastas por direção:** o a receber sai com o cliente; o a pagar fica em `agencia/` pelo ano
  da competência.
- **Arquivos separados** para a cobrança (`charge-links`, `charge`, `charge-public`,
  `charge-mail`, `reminders`) e textos das telas de pagamento em `finance-payment-screens.ts`:
  menos conflito entre as frentes paralelas.
- **Gestor cobra mas não recebe** e não vê o a pagar (H.4).
- **"Mais" como chips** (Telas) e **fee novo com rota própria**.
- **CNPJ do recebedor** só de Configurações › Comercial e só quando válido (C-D16): o CNPJ do
  material da marca não fecha o dígito verificador.
- **Projeção sem fee pausado, encerrado ou de cliente arquivado**, e sem o anonimizado.
- **`posts:laravel-rollback` recusa com financeiro** (A.15 vence a H.9).
- **Categorias-modelo em código e na primeira tela de quem lança**; **sucesso no aviso do topo**
  quando o formulário some (achados do e2e, Telas).

### Testes

- Unitários: `tests/unit/finance/*` (regras, dinheiro, BR Code com os vetores de CRC `29B1`,
  `1D3D` e `E08F`, QR, régua −3/0/+3/+10 às 09:10 de Recife, recorrência, fluxo, CSV,
  materialização, LGPD/guarda/Saúde, telas, Zod, enums), `tests/unit/enums/webapp-permission.test.ts`
  (matriz H.4), `tests/unit/authz/finance-policies.test.ts`, `tests/unit/mail/finance-*.test.ts`,
  `tests/unit/jobs/finance-daily.test.ts` e os de navegação.
- Integração (`tests/integration/finance/`): `schema` (cada CHECK e trigger violado por SQL
  direto), `defaults`, `accounts`, `entries`, `payments`, `invoices`, `races` (baixa dupla,
  estorno × baixa, 50 títulos em paralelo sem buraco nem repetição, rollback que devolve o
  número), `tenancy`, `settings`, `files`, `recurrences`, `daily`, `charge-link`, `payer`,
  `reminders`, `queries`, `cashflow`, `margin`, `export`, `from-quote`, `lgpd`, `cli`, `system`,
  `pages` e `payment-pages`; mais `tests/integration/lgpd/{erase-lock-order,export,export-races}.test.ts`.
- E2E (celular e desktop, duas vezes seguidas no F4-13, `--workers=1`, porta própria):
  `financeiro-operacao` (lançar, cobrar, receber, estornar; sem rolagem lateral), `financeiro`
  (owner: conta e Pix com a senha errada e a certa, fee mensal, recebimento parcial, estorno, total,
  nota com PDF, CSV de movimentos e de títulos; gestor: só A receber dos vinculados, contraste nos
  dois temas, anel de foco, folha "Cobrar" com Escape devolvendo o foco, 403 no resto e no CSV),
  `cobranca-publica` (copiar o Pix, QR, "Já paguei" com o adiamento gravado, cópia recusada,
  estados, boleto pelo link com o PDF e o arquivo só da agência em 404, pago com a nota),
  `portal-pagamentos` (cartão, detalhe, "Já paguei", `client_viewer` 403, e o fluxo completo: o
  cliente avisa, a agência registra o recebimento e a nota com PDF, o portal mostra em Pagos e em
  Notas fiscais) e o bloco "cobrança por link: …" de `cache-cabecalhos.spec.ts` (cabeçalhos do
  token no 200 e no 404, anexos privados, título sem valor nem cliente, percent-encoding inválido
  como token inexistente). O seed de pagamento fica em `tests/e2e/payment-helpers.ts`.

### Revisão adversarial da Fase 4: achados e correções

A revisão adversarial do financeiro (passo F4-15: mutações, sondas e telas) não achou falha alta:
valores, tenancy e o link de cobrança resistiram. Achou dois problemas médios de dado pessoal
(texto livre que sobrava na exclusão LGPD e e-mail no log do erro do SMTP) e cinco baixos,
corrigidos no passo F4-16, menos um. Cada correção tem teste que reprova sem ela (ou com a mutação
que a revisão usou) e passa com ela.

| Achado | O que era | Correção (F4-16) | Teste que prova |
|---|---|---|---|
| F415-01 (média) | A exclusão LGPD anonimizava o título, mas deixava texto livre que pode citar o cliente: motivo do cancelamento e da nota não exigida, observação e motivo do estorno do recebimento, observação dos impostos e motivo do cancelamento da nota, nome original do PDF da nota copiado para `agencia/`, e no histórico (`finance_events`) o `client_ulid`, o `reason` e o nome de quem avisou "Já paguei" pelo portal. | `detachClientFinance` troca cada motivo que existia pelo texto fixo `FINANCE_LGPD_TEXT.redactedReason` ("Motivo removido na exclusão definitiva do cliente (LGPD).") e deixa vazio o que era vazio; apaga a observação do recebimento e a dos impostos; renomeia o arquivo da nota para `nota-fiscal.<ext>` (`erasedInvoiceFileName`); no histórico do cliente tira o `client_ulid`, troca o `reason` e, no evento do portal, troca o nome por "Pessoa do cliente excluído" e apaga o `actor_user_ulid`. A migration `0012_f416_lgpd_texto_livre` abre a porta estreita nos gatilhos (abaixo). | `lgpd.test.ts` "… (F415-01)" varre todas as colunas de texto e JSON das tabelas `finance_*` atrás do nome, e-mail, CPF e motivos do cliente: 24 ocorrências antes da correção, nenhuma depois. `schema.test.ts` prova a porta: recusa sem a marca, com a marca de outro cliente, em título não anonimizado, fora das colunas listadas, no segundo UPDATE e no DELETE. |
| F415-02 (média) | O erro do nodemailer (`EENVELOPE`: `message`, `response`, `rejected`, `envelope`) levava o e-mail do destinatário ao log "Job falhou" e ao `failedReason`/`stacktrace` do job no Redis. | O transporte SMTP troca o erro por `SmtpDeliveryError` (código, resposta numérica, comando, permanente e uma mensagem com o e-mail mascarado `a***@dominio` e o próximo passo), sem `cause`; o logger reduz qualquer erro com cara de SMTP a esses campos e mascara e-mail em mensagem e pilha de todo erro (`maskEmails`). | `smtp-timeouts.test.ts` com o servidor falso recusando o RCPT com 550 e o endereço: o erro, a linha "Job falhou" e o `failedReason`/`stacktrace` do Redis não têm o endereço; `logger.test.ts` "erro do SMTP no log (revisão F4-15, F415-02)". Antes: os unitários reprovavam e a integração reprovou com o mutante que devolvia o erro cru. |
| F415-03 (baixa) | A mutação M29 (tirar `anonymized(entry)` de `agencyManagesFinanceEntry`) sobrevivia. | Só teste: para pessoas a mutação é equivalente nos dados reais (o título anonimizado não tem cliente e `reachesClient(null)` é falso); a checagem é a única barreira para o contexto de sistema (que alcança todo cliente) e para o título no meio da exclusão (já com `anonymized_at` e o cliente ainda gravado). | `finance-policies.test.ts` "anonimizado não muda por ninguém, … (F415-03, mutação M29)": M29 e a mesma mutação em `agencyCollectsFinanceEntry` reprovam. `queries.test.ts` "título anonimizado pela LGPD: o owner vê, mas nenhuma ação vem liberada (F415-03)" fixa os botões do detalhe. |
| F415-04 (baixa) | O regex de caminho do logger só conhecia `/galeria/` entre os links públicos: um token em `/pagar/`, `/orcamento/`, `/contrato/` ou `/verificar/` iria inteiro ao log. | `TOKEN_PATH_PATTERN` é gerado de `PUBLIC_TOKEN_PREFIXES` (mais os caminhos privados com token): prefixo público novo já entra. | `logger.test.ts` "tokens nos caminhos públicos (revisão F4-15, F415-04)": reprovava em 4 casos. |
| F415-05 (baixa) | `getEntryDetail` devolvia o nome da conta (do título e de cada recebimento) a quem via o título, gestor incluído, que não vê contas. | O nome só vai a quem passa em `financeAccountPolicy.viewAny` (`finance.view`); `FinancePaymentRow.accountName` aceita `null`; a tela monta a linha do recebimento com `paymentDetailsText` (sem "·" solto quando a conta falta). | `queries.test.ts` "o gestor não vê o nome da conta … (F415-05)" reprovava com "Itaú PJ"; `view.test.ts` cobre `paymentDetailsText`. |
| F415-07 (baixa) | Com `MAIL_DRIVER=log`, o destinatário e o assunto (no recibo: valor e nome do cliente) iam ao log. | O driver de log grava `template`, os destinatários mascarados e a quantidade de anexos; sem assunto nem nome de arquivo. | `tests/unit/mail/log-driver.test.ts` reprovava contra o transporte antigo. |

O F415-06 (o CNPJ do recebedor mostrado em `/pagar` muda em Configurações › Comercial sem senha e
sem aviso aos proprietários, ao contrário da chave Pix) ficou de fora: não é pequeno (tipo de
notificação, modelo de e-mail e texto novos) e pede uma escolha entre as duas saídas sugeridas. A
troca já fica no `activity_log` (`contractor_document` é coluna auditável de `CommercialSettings`)
e não desvia dinheiro (a chave do BR Code não muda). Está no PENDENCIAS.

- **Porta da exclusão nos gatilhos (0012):** a exclusão marca a própria transação com
  `set_config('recjota.finance_erase_client', <ULID do cliente>, true)` logo depois das travas e
  limpa a marca no fim (de qualquer jeito ela some no COMMIT ou ROLLBACK). `finance_payments_guard`
  só aceita, com a marca e em título já anonimizado (`anonymized_at` e sem cliente), anular
  `note`, `recorded_by`, `voided_by` e trocar o texto de `void_reason` (sem criar nem apagar o
  estorno); valor, data e situação seguem congelados e o DELETE segue recusado.
  `finance_events_guard()` substitui `recjota_forbid_update()` no gatilho
  `finance_events_forbid_update` (o nome ficou, por causa do inventário `IMMUTABLE_TRIGGERS`) e só
  aceita, com a marca igual ao `client_ulid` da linha, anular `client_ulid`/`actor_user_ulid` e
  trocar `reason`/`actor_label`; o `client_ulid` tem de sair, então a mesma linha não muda duas
  vezes. A porta do histórico só é usada pela função do gatilho da 0014 (como o dono, no DELETE do
  cliente): o papel do app não tem UPDATE em `finance_events` (§37, achado VER-01), com ou sem a
  marca. A do recebimento, desde a 0015, também só abre com o dono da tabela no comando (abaixo,
  V11-02): antes o app a alcançava com a marca, porque tem UPDATE em `finance_payments` (o
  estorno).
- **Anonimização do título só no DELETE do cliente, e para sempre (achado V11-02, migration
  `0015_numeracao_e_anonimizacao`):** a revisão V11 mostrou que a "porta do recebimento" ia além do
  cliente excluído. O papel do app anonimizava o título de um cliente **vivo** (`anonymized_at` e
  `client_id` nulo: `finance_entries` não tinha guarda nessas colunas), punha a marca, reescrevia a
  observação, o motivo do estorno e quem registrou e estornou o recebimento, e devolvia o título
  ao cliente antes do COMMIT. Duas saídas foram pesadas. (a) Só um gatilho que torna
  `anonymized_at` definitivo: fecha o "desfazer", mas o app continuaria anonimizando para sempre o
  título de um cliente vivo e reescrevendo o recebimento dele. (b) Levar a anonimização dos
  títulos e a limpeza dos recebimentos para uma função SECURITY DEFINER do dono chamada no DELETE
  do cliente e tirar o caminho do app: escolhida, porque é o mesmo desenho do VER-01 (o histórico,
  0014) e amarra a anonimização à exclusão de fato. O que a 0015 faz: gatilho
  `clients_finance_entries_erase` (BEFORE DELETE em `clients`, por linha) com a função
  `finance_erase_client_entries()` (do dono, `search_path` fixo, EXECUTE tirado de PUBLIC) — com o
  título ainda apontando para o cliente que sai (BEFORE, porque o `client_id` é `SET NULL` e o
  `finance_entries_client_check` recusaria o a receber sem cliente nem `anonymized_at`), anonimiza
  os a receber que ficam pela retenção fiscal (com recebimento ou nota) com os mesmos textos do
  app (`FINANCE_ERASED_CLIENT_LABEL`, `anonymizedEntryDescription`,
  `FINANCE_LGPD_TEXT.redactedReason`) e limpa os recebimentos deles (observação nula, motivo do
  estorno trocado), com a marca só durante os próprios UPDATEs; `finance_entries_anonymization_guard`
  (BEFORE UPDATE em `finance_entries`): `anonymized_at` só passa de nulo a um valor com o dono da
  tabela no comando (`pg_has_role(current_user, dono, 'MEMBER')`: a função acima, ou o dono numa
  manutenção) e, uma vez preenchido, não muda nem volta a nulo, e o `client_id` não volta a um
  valor — para todos, dono incluído; o `finance_payments_guard` passa a exigir, além da marca e do
  título anonimizado, o dono da tabela no comando. O `detachClientFinance` não põe mais a marca
  nem anonimiza: trava, apaga o a receber sem recebimento nem nota e conta os que ficam
  (`anonymizedEntries`). O resto do que sai na exclusão segue no app (arquivos e cópia das notas,
  notas sem o cliente, a pagar, fees, perfil, links), porque não é prova imutável. Testes em
  `runtime-role.test.ts`: "VER-01: …" (exclusão pela CLI e pela tela com o papel do app, agora com
  título estornado, título cancelado com estorno e título em aberto: os dois primeiros ficam
  anonimizados pelo banco com os textos do app, o estorno fica com o motivo trocado, o em aberto
  sai) e "V11-02: …" (com o papel do app: a sonda A inteira para no primeiro passo; anonimizar o
  título do cliente vivo, reescrever com a marca o recebimento dele ou o de título já anonimizado,
  e mudar, anular ou devolver o cliente ao título anonimizado dão P0001; o dono também não desfaz).
  Os testes do financeiro (`lgpd.test.ts`, `schema.test.ts`) passam iguais: a exclusão como
  superusuário dá o mesmo resultado. A 0015 sozinha não chegava ao alcance escrito na (b): pelo
  cliente descartável o app ainda anonimizava o título de um cliente vivo (abaixo, VV11-02; a 0016
  fecha a troca direta, e a rota pelo cliente nulo continua aberta, PENDENCIAS VVV-01).
- **Título com recebimento ou nota não troca direto de um cliente para outro (achado VV11-02,
  migration `0016_aceite_congelado_e_cliente_do_titulo`):** depois da 0015, o `client_id` do
  título seguia livre para o papel do app. Ele criava um cliente descartável, passava para ele o
  título com recebimento de um cliente vivo e apagava o descartável: a função do dono anonimizava
  para sempre o título (cliente nulo, observação nula, "Cliente excluído") e apagava a observação
  do recebimento. A 0016 cria `finance_entries_client_guard` (BEFORE UPDATE OF `client_id`): o
  título que tem recebimento (mesmo estornado) ou nota — os que a exclusão guarda e anonimiza pela
  retenção fiscal — não troca de um cliente para outro (com `OLD.client_id` e `NEW.client_id`
  preenchidos e diferentes), para todos, dono incluído; a nota conta antes e depois do UPDATE
  (tirar a nota e trocar o cliente no mesmo comando também é recusado). Ficam livres o cliente
  virar nulo (a exclusão do cliente e o a pagar que fica com a agência) e o título sem recebimento
  nem nota (o app já pode apagá-lo; se o passar a um descartável e apagar o descartável, o a
  receber faz o `finance_entries_client_check` recusar o DELETE, e o a pagar só perde o cliente).
  Nenhum caso de uso troca o cliente ou a direção de um título (`entries.ts` só os grava na
  criação; só a exclusão LGPD anula o cliente). Alcance: com a 0015 e a 0016, o papel do app não
  anonimiza título por UPDATE, não reescreve recebimento com a marca e não passa direto a um
  descartável o título com recebimento ou nota de um cliente vivo. A rota pelo cliente nulo não é
  recusada pelo banco: o a receber vira a pagar sem código e sem cliente e, num segundo UPDATE,
  volta a receber com o código e o descartável (no a pagar com pagamento, cliente → nulo →
  descartável e troca para a receber); apagar o descartável anonimiza o título. O título só com
  nota tem ainda a rota pela nota, sem passar pelo nulo: tirar a nota, trocar o cliente (o título
  já não tem nota nem recebimento) e repor a nota (o gatilho só olha `client_id` e nada confere o
  cliente da nota). As duas exigem o papel do app rodando SQL arbitrário e ficam no PENDENCIAS
  (VVV-01), com a correção sugerida (recusar todo `NEW.client_id` não nulo diferente do antigo no
  título com recebimento ou nota, olhar também `invoice_id` e recusar a nota de outro cliente).
  Teste "VV11-02: …" em `runtime-role.test.ts` (papel do app: passar ao descartável o a receber com
  recebimento, o só com nota e o a pagar com pagamento dá P0001; no mesmo UPDATE da troca, tirar a
  nota do título que a tem e pôr uma nota no título sem nada também dão P0001; o título sem nada
  passa, o DELETE do descartável dá 23514 enquanto o a receber aponta para ele, e sai depois que o
  título volta; o dono também não troca; título e recebimento ficam iguais). Tirar o gatilho, a
  checagem do recebimento, a de `OLD.invoice_id` ou a de `NEW.invoice_id` reprova o teste (as duas
  últimas, cada uma sozinha, passavam antes dos dois casos do mesmo UPDATE).
- **Texto fixo, não nulo,** nos motivos: o título cancelado exige `cancel_reason`
  (`finance_entries_status_coherence_check`) e o estorno exige `void_reason`
  (`finance_payments_void_check`); o texto fixo explica na tela por que o motivo sumiu.
- **Todos os motivos do histórico do cliente saem,** inclusive os de eventos que a agência ou o
  sistema escreveram: não dá para saber se citam o cliente. O `client_erased` continua com o ULID
  (lápide, como no `activity_log`), só com contagens.
- **O a pagar ligado ao cliente** só perde o `client_id` (como antes): descrição, observação,
  favorecido e motivo do cancelamento são da agência e ficam (PENDENCIAS).
- **Job de e-mail falho no Redis:** o erro gravado no job não tem mais o endereço; os dados do job
  (`data.to`) continuam lá até o job sair, porque o "Tentar de novo" da Saúde precisa deles; a
  exclusão LGPD já tira da fila os e-mails marcados com o cliente (`clientUlid`, §30).
