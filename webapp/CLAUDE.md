# Recjota WebApp — regras do projeto (TypeScript, VPS)

Este diretório é a **reescrita do Recjota em TypeScript** para rodar numa VPS
com Docker. O Laravel na raiz do repositório continua sendo a versão em
produção até a troca e é a **especificação viva**: quando em dúvida sobre uma
regra de negócio, leia o código PHP correspondente (`../app`, `../tests`).

As regras do `../CLAUDE.md` (hospedagem compartilhada, PHP 8.2, sem worker,
`Schedule::call`, ponte de mídia por cópia, sem Redis) **não se aplicam aqui**.
O que vale aqui está neste arquivo e em `docs/ARQUITETURA.md`.

## Stack (não troque sem decisão registrada em docs/ARQUITETURA.md)

- Node 22 LTS, TypeScript `strict`, npm (não pnpm/yarn).
- Next.js 16 (App Router, Server Components, Server Actions, Route Handlers),
  React 19, Tailwind CSS 4.
- PostgreSQL 16 + Drizzle ORM (`drizzle-orm/node-postgres`) + drizzle-kit.
- Redis 7 + BullMQ: fila e agendador. Worker é um processo separado
  (`src/worker/main.ts`).
- Zod para toda entrada externa (formulários, query string, webhooks, APIs).
- Testes: Vitest contra **Postgres e Redis reais** (nunca mock de banco);
  Playwright para e2e. Lint/format: Biome.
- As versões instaladas são mais novas que o seu treinamento. **Antes de usar
  uma API de Next.js, Drizzle, BullMQ, Zod ou Vitest, confira a versão
  instalada**: tipos em `node_modules/<pkg>`, e para o Next a documentação que
  acompanha o pacote (`node_modules/next/dist/docs/`, se existir). Nunca
  escreva de memória uma API que mudou (ex.: no Next 16 o `middleware.ts`
  passou a se chamar `proxy.ts`; `params`, `cookies()` e `headers()` são
  assíncronos).

## Arquitetura (resumo; detalhes em docs/ARQUITETURA.md)

- `src/app` só apresenta: lê dados por funções de `src/server/modules/*/queries`
  e muta por Server Actions finas que chamam um **caso de uso** em
  `src/server/modules/*/actions`. **Nenhuma regra de negócio em page,
  componente ou route handler.**
- Todo código de servidor importa `server-only`. Nada de `src/server` vaza para
  componente cliente.
- Caso de uso recebe `(ctx: RequestContext, input)`: `ctx` traz usuário, papéis
  e clientes acessíveis. Valida `input` com Zod, **autoriza com a policy**,
  executa em transação, grava auditoria quando a entidade é auditável.
- **Multi-tenancy:** toda consulta de dado de cliente passa por
  `tenantScope(ctx, tabela.clientId)` (ou equivalente) — nunca uma consulta
  "solta" sobre tabela com `client_id`. Acesso direto por ULID carrega o
  registro sem escopo e responde **403 pela policy** (não 404), como no Laravel.
  Jobs do worker usam um contexto de sistema explícito (`systemContext()`).
- Permissões: `src/server/authz/permissions.ts` replica exatamente
  `Permission` e `Permission::forRole()` do Laravel. Papéis: owner, admin,
  gestor, criador, client_admin, client_viewer.
- Chave pública em URL é sempre `ulid`. Id inteiro nunca sai do servidor.
- Status do post só muda por `transitionPost()`; transição ilegal lança
  `InvalidStateTransition`.
- Banco: nomes de tabela e coluna em snake_case **iguais aos do Laravel**
  (facilita a importação dos dados de produção). `timestamptz` sempre; tudo em
  UTC; conversão para o fuso do cliente só na apresentação (`src/server/lib/dates`).
- Segredos (tokens de API) em coluna cifrada com AES-256-GCM
  (`encryptSecret`/`decryptSecret`, chave `APP_KEY`). Nunca em log, nunca
  serializados para o cliente. O logger (pino) tem `redact` para tokens.
- Mídia em disco (`STORAGE_PATH`), fora do diretório público, entregue por
  route handler que checa a policy. A URL pública que a Meta baixa é
  `/m/<token>` assinada com HMAC e expiração — **sem cópia de arquivo**.
- Trabalho pesado ou lento vai para job BullMQ. Retry de publicação é regra de
  negócio no post (backoff 1m/5m/15m/1h/4h, `next_attempt_at`,
  `publish_attempts`), não o retry da fila. Todo job é idempotente
  (chave `post_id + current_version`).

## Qualidade

- Antes de terminar qualquer tarefa: `npm run typecheck`, `npm run lint` e
  `npm test` passando. Funcionalidade nova vem com teste de integração (fluxo,
  contra banco real) e, havendo lógica pura, teste unitário.
- Serviços de teste: `npm run services:up` sobe Postgres (porta 54329) e Redis
  (porta 63799) locais em `.tmp/`; `npm run services:down` para.
- Integrações externas sempre atrás de interface; testes usam as fixtures reais
  de `tests/fixtures/` (copiadas de `../tests/Fixtures`) com fetch interceptado
  (undici `MockAgent` ou equivalente), nunca chamada real.
- UI: mobile-first, pt-BR, estados vazios dizem o próximo passo, toda mensagem
  de erro diz o que aconteceu e o que fazer. Métrica ausente aparece como
  "indisponível", nunca zero. Portal do cliente (`/portal`) nunca mostra tela
  técnica (token, fila, API).
- Não faça commit nem push: quem integra é o agente principal.
- Não adicione dependência nova sem necessidade; se adicionar, registre o
  motivo em docs/ARQUITETURA.md (seção Dependências).
