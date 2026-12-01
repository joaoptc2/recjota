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
| Instalador web, console `/manutencao`, `diagnostico.php`, `cron.php`, pacotes zip | Fora: `.env` + `docker compose`; migrations rodam no start; CLI no container. Fica só a tela de primeiro acesso para criar o proprietário quando o banco está vazio |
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
  docker/                   Caddyfile, entrypoint.sh, backup.sh
  Dockerfile, docker-compose.yml, .env.example
  src/
    app/                    Next.js (apresentação)
      (publico)/entrar, esqueci-a-senha, redefinir-senha/[token], convite/[token], primeiro-acesso
      painel/               área da agência (layout com sidebar)
      portal/               área do cliente (layout enxuto, white-label)
      aprovar/[token]       link mágico (sem login), aprovar/lote/[token]
      m/[token]/route.ts    mídia pública assinada para a Meta
      api/                  health, webhooks/instagram, oauth/*/callback, midia/[ulid]/*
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
      push/                 Web Push (VAPID) para o PWA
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
máquina de estados), `calendar`, `tasks`, `campaigns`, `briefs`, `approvals`
(pedido, decisão, links mágicos, lembretes), `comments`, `notifications`
(in-app, e-mail, push, WhatsApp wa.me), `instagram` (conexão, tokens, saúde),
`publishing` (motor, cota, backoff, logs), `cloud` (Drive/OneDrive), `metrics`,
`reports`, `settings` (agência, saúde do sistema), `lgpd`.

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

## 6. Jobs e agendamento (worker)

- Filas BullMQ: `publishing`, `metrics`, `mail`, `default`. Payload validado com
  zod. Uma tentativa na fila (`attempts: 1`): retry de negócio fica no banco.
- Agendadores registrados no start do worker (idempotentes), em UTC:

| Nome | Quando | Faz |
|---|---|---|
| despachar-publicacoes | a cada minuto | enfileira posts elegíveis (aprovados/agendados vencidos, retry vencido, presos sem container) |
| checar-containers | a cada minuto | reenfileira checagens de container vencidas |
| lembrar-aprovacoes | de hora em hora | lembrete único 24 h antes do prazo |
| renovar-tokens | diário 03:00 | renova tokens do Instagram que vencem em 10 dias |
| renovar-tokens-nuvem | diário 03:20 | renova tokens Drive/OneDrive, avisa quando revogado |
| limpar-temporarios | de hora em hora | apaga downloads temporários da nuvem vencidos |
| coletar-metricas-contas | diário 04:10 | insights de conta (dia anterior) |
| coletar-metricas-posts | diário 04:40 | insights dos posts dos últimos 30 dias |
| relatorios-mensais | dia 1, 09:00 | gera PDF do mês anterior e envia |
| limpar-logs | diário 02:50 | log de publicação > 90 dias, auditoria > 365 dias |
| batimento | a cada 5 min | grava batimento do worker e dispara alertas de saúde |

- Motor de publicação: exatamente o desenho do Laravel (ver
  `../app/Jobs/Publishing`, `../app/Services/Publishing`, revisões da Fase 4):
  lock pessimista por UPDATE condicional, cota 50/24 h com reserva, container
  → status → publish, carrossel 2–10 itens em lotes, falha transitória x
  permanente, backoff 1m/5m/15m/1h/4h com a 6ª tentativa como última,
  reaproveitamento de container após falha transitória no publish, alerta
  acionável e notificação.

## 7. Mídia

- Disco local em `STORAGE_PATH` (volume Docker `/data/storage`), interface
  `Storage` permitindo trocar por S3 depois. Layout:
  `clients/<id>/midia/<ulid>-<nome>`, `clients/<id>/derivados/<ulid>-thumb.webp`.
- Upload: MIME real por assinatura (`file-type`), allowlist, tamanho máximo,
  nome sanitizado, checksum SHA-256 para duplicata, sharp para miniatura e
  preview WebP, ffprobe/ffmpeg para duração e quadro de capa de vídeo.
- Entrega autenticada por `/api/midia/[ulid]/{miniatura,preview,original}`
  com a policy; `Cache-Control: private`.
- Para a Meta: `/m/<token>` com token HMAC (`ulid`, expiração de 6 h),
  `Content-Type` exato, sem listagem, `X-Robots-Tag: noindex`. Origem nuvem
  (Drive/OneDrive): baixa para `STORAGE_PATH/tmp` na hora de publicar e serve
  dali; o temporário expira.

## 8. E-mail, notificações e push

- nodemailer (SMTP do `.env`), envio sempre pela fila `mail`. Templates em JSX
  renderizados no servidor, com branding da agência. Mesmos eventos do Laravel
  (pedido de aprovação, decisão, prazo em 24 h, publicado, falhou, token
  expirando, convite, relatório mensal, conta de nuvem expirada, alerta de
  sistema).
- Notificações in-app na tabela `notifications` (forma do Laravel).
- Web Push (pacote `web-push`, chaves VAPID no `.env`) para o PWA: aprovador
  recebe push de "post aguardando aprovação"; equipe recebe falhas.
- Mensagem pronta de WhatsApp: link `wa.me` com texto pré-preenchido.

## 9. Relatórios

- PDF white-label renderizado a partir de uma página HTML interna com
  Playwright (Chromium headless) no worker. CSV com BOM e `;`.
- Métricas: mesma coleta tolerante ao catálogo da Meta (código 100 → conjunto
  menor), "indisponível" quando a API não informa.

## 10. Segurança

- `proxy.ts` (Next 16) aplica CSP com nonce (`script-src 'nonce-…'
  'strict-dynamic'`), `frame-src` só para o Google Picker, `form-action`
  restrito aos provedores OAuth, HSTS, `X-Content-Type-Options`,
  `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: SAMEORIGIN`.
- Rate limit em login, link mágico, webhooks.
- Webhook do Instagram valida assinatura HMAC (`X-Hub-Signature-256`).
- LGPD: exportação em zip e exclusão definitiva por cliente, retenção de logs,
  consentimento registrado na conexão de contas.

## 11. Testes e CI

- Vitest com Postgres e Redis reais. `tests/helpers/db.ts`: no setup global
  aplica as migrations num banco-modelo; cada worker do Vitest usa um banco
  clonado do modelo; `resetDb()` trunca as tabelas entre testes.
- Fetch para APIs externas interceptado com undici `MockAgent` usando as
  fixtures reais. Nenhum teste fala com a internet.
- Playwright e2e (projeto mobile 390 px e desktop) para os fluxos críticos:
  login, compor post, aprovar por link mágico no celular, publicar (com API
  falsa), relatório.
- GitHub Actions (`.github/workflows/webapp.yml`): typecheck, lint, test com
  serviços postgres e redis, build, e2e.

## 12. Deploy na VPS

- `docker-compose.yml`: `caddy` (HTTPS automático), `web` (Next standalone),
  `worker`, `postgres`, `redis`, `backup` (pg_dump diário, 14 dias).
- Volumes: `pgdata`, `redisdata`, `storage`, `backups`, `caddy_data`.
- `docker/entrypoint.sh` roda as migrations no start do `web`.
- `docs/DEPLOY.md`: Ubuntu, Docker, DNS, `.env`, `docker compose up -d`,
  atualização com `git pull && docker compose up -d --build`, restauração de
  backup, importação dos dados do Laravel (`scripts/import-laravel.ts`, que lê
  o MySQL, decifra os tokens com a `APP_KEY` do Laravel e cifra com a nova).

## 13. Fases

| Fase | Escopo |
|---|---|
| A — Fundação | projeto, ferramentas, banco completo, auth, autorização/tenancy, shells de UI, testes, CI, Docker |
| B — Núcleo | clientes, usuários/convites, mídia, posts/composer, calendário, tarefas, campanhas, briefings, aprovação/portal/link mágico, comentários, notificações |
| C — Integrações | Instagram (OAuth, tokens, motor de publicação, webhook, saúde), Drive/OneDrive |
| D — Operação | métricas, relatórios, configurações/saúde, auditoria, LGPD, backup, importador do Laravel, deploy |
| E — Revisão | revisão multilente, e2e completos, documentação final |

## 14. Dependências

Registrar aqui toda dependência adicionada e o porquê. Todas foram instaladas
de uma vez na Fase A (versões atuais do registro em 2026-12), para que passos
paralelos não disputem o `package.json`. Versão = a instalada (faixa `^`).

### Execução (dependencies)

| Pacote | Versão | Por quê |
|---|---|---|
| next | 16.4 | Framework web: App Router, Server Components, Server Actions, Route Handlers, saída `standalone` para o Docker |
| react, react-dom | 19.3 | UI (exigidos pelo Next 16) |
| drizzle-orm | 0.45 | ORM/consultas tipadas sobre o Postgres (`drizzle-orm/node-postgres`) e migrator usado no start do container e nos testes |
| pg | 8.23 | Driver do Postgres (pool do node-postgres) |
| zod | 4.6 | Validação de toda entrada externa, do `.env` e dos payloads de job |
| @node-rs/argon2 | 2.2 | Hash de senha argon2id (binário nativo pré-compilado, sem node-gyp) |
| bullmq | 6.7 | Filas e agendadores (`upsertJobScheduler`) do worker |
| ioredis | 6.1 | Cliente Redis (conexão do BullMQ, rate limit) — o mesmo que o BullMQ usa (deduplicado) |
| pino | 10.4 | Log estruturado em JSON com `redact` de segredos |
| sharp | 0.35 | Miniaturas e previews WebP de imagem |
| file-type | 22.3 | Detecção do MIME real do upload pela assinatura do arquivo |
| nodemailer | 10.6 | Envio de e-mail por SMTP (fila `mail`) |
| web-push | 4.0 | Notificações Web Push (VAPID) do PWA |
| date-fns, @date-fns/tz | 4.4 / 1.5 | Formatação em pt-BR e conversão de fuso (`TZDate`) em `src/server/lib/dates.ts` |
| ulid | 3.0 | Chave pública das entidades (ULID monotônico) |
| server-only | 0.0.1 | Impede que módulos de `src/server` entrem em componente cliente (no worker e nos testes vira módulo vazio) |
| clsx, tailwind-merge | 2.1 / 3.7 | Composição de classes Tailwind nos componentes de UI |
| lucide-react | 1.84 | Ícones |
| @radix-ui/react-dialog, -dropdown-menu, -popover, -tabs, -tooltip | 1.x / 2.x | Primitivos acessíveis (foco, teclado, ARIA) para Dialog, menus, popovers, abas e dicas |
| @dnd-kit/core, @dnd-kit/sortable | 6.3 / 10.0 | Arrastar e soltar (calendário, ordem do carrossel, kanban de tarefas) |
| playwright-core | 1.65 | PDF dos relatórios com o Chromium do sistema (sem baixar navegador) |
| mysql2 | 3.26 | Leitura do MySQL do Laravel no importador (`scripts/import-laravel.ts`) |
| archiver | 8.0 | Zip da exportação LGPD |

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
| esbuild | 0.28 | Empacota worker, migrate e create-owner em `dist/` para a imagem (`npm run worker:build`), com os pacotes nativos como `external` |

### Decisões de ferramenta

- `server-only` lança erro fora do Next. No worker e nos scripts (tsx) o hook
  `scripts/server-only-hook.mjs` o troca por um módulo vazio; no bundle do
  esbuild um plugin faz o mesmo; no Vitest, um alias (`tests/helpers/server-only.ts`).
- Pacotes nativos ou que leem arquivos próprios em tempo de execução ficam
  fora do bundle: `serverExternalPackages` no `next.config.ts` (sharp,
  @node-rs/argon2, pg, bullmq, ioredis, playwright-core, pino) e
  `EXTERNAL_PACKAGES` em `scripts/build-worker.mjs` (os mesmos + mysql2).
  Na imagem, o worker os resolve de `/app/worker/node_modules` (produção).
- Testes de integração: o `globalSetup` cria o banco-modelo
  `rjt_<host>_<pid>_tpl` com as migrations; cada arquivo de teste roda num
  processo próprio (pool `forks`) com o banco `rjt_<host>_<pid>_w<worker>_<pid
  do processo>` clonado do modelo e o mesmo nome como `REDIS_PREFIX`; tudo é
  apagado no fim. Execuções mortas deixam sobras que o próximo `npm test`
  remove. Os testes rodam com `TZ=America/Manaus` para pegar dependência do
  fuso da máquina.
