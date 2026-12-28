# Especificação integrada das Fases 2, 3 e 4 (galerias, comercial e financeiro)

Documento do integrador. Ele junta os desenhos finais das três trilhas (galerias, comercial e
financeiro), desenha uma vez só as peças que as três usam, resolve os conflitos entre elas,
corrige o que estava errado sobre o código existente e ordena a implementação em passos de um
agente cada. Foi escrito em leitura (nada em `/home/user/recjota` foi alterado), em 23/12/2026,
com a Fase 1 em andamento na mesma árvore.

**Como ler.**

| Parte | O que tem | Quem precisa ler |
|---|---|---|
| 0 | Estado do repositório e regras de convivência | todos |
| A | Peças compartilhadas (onde mora cada uma, quem cria, contrato) | todos os agentes de servidor e de telas |
| B | Conflitos entre as trilhas e a decisão tomada | todos |
| C | Conferência no código: o que foi confirmado e o que foi corrigido | revisão e servidor |
| D | Plano de implementação: passo S0 (domínio do site) e Fases 2, 3 e 4 | orquestrador e cada agente |
| E | Decisões que precisam da RecJota, com o padrão adotado | orquestrador, docs |
| F, G, H | Os três desenhos finais revisados (Fase 2, 3 e 4) | o agente de cada passo |

**Regra de precedência.** Quando um desenho (partes F, G ou H) disser uma coisa e as partes A ou B
disserem outra, valem A e B. Cada desenho começa com uma caixa "Ajustes da integração" que lista o
que mudou; o texto do desenho já foi reescrito nos pontos principais, mas a caixa é a referência.

**Marcadores.** `[F1]` = o passo toca arquivo que a Fase 1 está editando e só começa depois que ela
for integrada. Nada de emoji nas telas: os símbolos ♥, ♡ e ★ dos wireframes são caracteres de texto.

---

## Parte 0. Estado do repositório e convivência com a Fase 1

**Conferido em 23/12/2026.**

- Migrations em `drizzle/`: `0000_init.sql` a `0007_report_requests.sql`. A Fase 1 não criou
  migration até agora (`git status` não mostra nada em `drizzle/`).
- 33 tabelas no schema (`tests/unit/authz/policy-coverage.test.ts`: `expect(tables.length).toBe(33)`).
- A Fase 1 está editando, entre outros: `src/server/jobs/schedulers.ts`, `src/worker/main.ts`,
  `src/server/lib/env.ts`, `src/server/modules/system/{heartbeat,queries}.ts`,
  `src/components/settings/system-health-section.tsx`, `src/server/modules/dashboard/queries.ts`,
  `src/shared/dashboard-view.ts`, `src/shared/rules/dashboard.ts`, `tests/unit/enums/parity.test.ts`,
  `playwright.config.ts`, `docs/ARQUITETURA.md` (§34), `docs/DEPLOY.md`, `docs/MANUAL.md`. Ela ainda
  vai mexer em `src/shared/navigation.ts` (Calendário do portal, regras já em
  `src/shared/rules/portal-calendar.ts`).
- A Fase 1 **não** mexe em `src/proxy.ts`, `src/server/lib/security-headers.ts`,
  `src/server/lib/site-host.ts`, `docker/Caddyfile` nem `docker-compose.yml`.

**Regras de convivência.**

1. O passo S0 (domínio do site) e todos os passos `[F1]` começam depois da integração da Fase 1.
   Os passos sem `[F1]` das regras puras (G1 e G2, sem a migration) podem começar antes.
2. **Uma migration por fase**, numerada na sequência: `0008_galerias.sql` (Fase 2),
   `0009_comercial.sql` (Fase 3) e `0010_financeiro.sql` (Fase 4). Se a Fase 1 acabar criando uma
   migration, todos os números sobem um. A migration é gerada com `npm run db:generate -- --name
   <nome>` só depois que o `drizzle/meta/_journal.json` da fase anterior estiver na árvore. O SQL
   escrito à mão (triggers, funções) é **acrescentado no fim do mesmo arquivo gerado**, separado por
   `--> statement-breakpoint`, antes de qualquer `db:migrate` (o snapshot do drizzle não registra
   trigger, então gerações futuras não o tocam). Migration aplicada nunca é editada.
3. **Seções novas da ARQUITETURA:** §35 "Peças compartilhadas das Fases 2 a 4" (criada no fim da
   Fase 2 e ampliada nas Fases 3 e 4), §36 "Fase 2: galerias", §37 "Fase 3: comercial" e §38 "Fase 4:
   financeiro". O passo S0 atualiza a §33 ("Domínio do site").
4. Nenhum agente faz commit; quem integra é o agente principal (CLAUDE.md do webapp).
5. Todo passo termina com `npm run typecheck`, `npm run lint` e `npm test`. Passo com schema roda
   também `npx drizzle-kit check`; passo que toca o worker roda `npm run worker:build`; passo com
   tela roda os e2e tocados (`npm run e2e -- <spec>`), nos projetos de celular (390 px) e desktop.

---

## Parte A. Peças compartilhadas

### A.0 Mapa das peças

| # | Peça | Onde mora | Fase que cria | Quem usa |
|---|---|---|---|---|
| 1 | Catálogo de permissões do webapp | `src/shared/enums/webapp-permission.ts` (`WebappPermission`, `forRole`, `roleHas`); tipo `AnyPermission` em `src/server/authz/permissions.ts` | 2 (G1) | 2, 3, 4 |
| 2 | Registro de policies do webapp | `WEBAPP_POLICIES_BY_TABLE` em `src/server/authz/policies/index.ts` | 2 (G1) | 2, 3, 4 |
| 3 | Auditoria de entidades do webapp | `src/server/audit/webapp.ts` (`WEBAPP_AUDITABLE_ATTRIBUTES`, `auditWebappChange`) | 2 (G1) | 2, 3 |
| 4 | Erros 409 e 410 | `ConflictError` e `GoneError` em `src/server/lib/errors.ts` | 2 (G1) | 2, 3, 4 |
| 5 | Regras de schema (CHECK de integridade, dinheiro, datas) | `tests/integration/db/schema.test.ts` (`INTEGRITY_CHECKS`), convenção em §35 | 3 (C1) cria `INTEGRITY_CHECKS`; a convenção vale desde a 2 | 3, 4 |
| 6 | Link público por token | `src/shared/public-links.ts` (puro) e `src/server/modules/public-links/` (servidor) | 2 (G2 e G5) | 2, 3, 4 |
| 7 | Página pública com a marca | `src/components/public/{public-shell,public-unavailable}.tsx`, `publicPageMetadata()` em `src/server/lib/public-page.ts` | 2 (G10) | 2, 3, 4 |
| 8 | Cabeçalhos das páginas de token e log do Caddy | `PUBLIC_TOKEN_PREFIXES` + `publicTokenHeaders()` em `src/server/lib/security-headers.ts`, aplicados em `src/proxy.ts`; regex em `docker/Caddyfile` | 2 (G5) | 2, 3, 4 |
| 9 | Revogação de links ao perder acesso | `revokePublicLinksOfEmail()` em `src/server/modules/public-links/revoke.ts` | 2 (G8) | 2, 3 (aprovações já existentes entram também) |
| 10 | Código por e-mail (OTP) | `src/server/auth/email-otp.ts`, template `email-otp`, `otpChallengeColumns()` em `src/server/db/schema/_helpers.ts`, `OtpInput` em `src/components/public/otp-input.tsx` | 3 (C2) | 3 (aceite e assinatura); depois 2 (PIN por e-mail) e 5 (autorização de imagem) |
| 11 | Evidência (JSON canônico, hash, cadeia, máscaras) | `src/shared/rules/evidence.ts`; `requestEvidence()` em `src/server/lib/evidence.ts` | 2 (G2: `canonicalJson`, `sha256` do comprovante); 3 (C0: cadeia e máscaras) | 2, 3, 4 |
| 12 | Triggers genéricos de imutabilidade | funções `recjota_forbid_update()` e `recjota_forbid_delete()` (SQL) | 3 (C1) | 3, 4 |
| 13 | Documento e PDF com a marca | `src/server/documents/` (`brand-document.ts`, `brand-footer.ts`, `fonts.ts`, `render.ts`) | 3 (C3) | 3; depois 4 (recibo) |
| 14 | Numeração anual sem buraco | tabela `document_sequences`; `src/server/lib/document-sequences.ts`; `src/shared/rules/document-number.ts` | 3 (C1 tabela, C2 funções) | 3, 4 |
| 15 | Fuso da agência | `AGENCY_TIMEZONE = 'America/Recife'` em `src/shared/rules/agency-time.ts` | 2 (G2) | 2, 3, 4 |
| 16 | Dinheiro em centavos e BRL | `src/shared/rules/money.ts` | 2 (G2) e ampliado em 3 (C0) e 4 (F4-1) | 2, 3, 4 |
| 17 | CPF e CNPJ (com alfanumérico) | `src/shared/rules/br-document.ts` | 3 (C0) | 3, 4 |
| 18 | Mensagem pronta de WhatsApp | `src/shared/rules/whatsapp.ts`; `WhatsAppButton` e `CopyButton` em `src/components/ui/` | 2 (G2, G9) | 2, 3, 4 |
| 19 | Lembretes com prazo e rotinas | `src/shared/rules/reminders.ts`; padrão de rotina em §35 | 2 (G2, G7) | 2, 3, 4 |
| 20 | Anexos (arquivo que não é mídia) | `src/server/lib/attachments.ts`; rota `POST /api/anexos/enviar` fora do matcher | 3 (C3) | 3, 4 |
| 21 | Convenção de caminhos no storage | `clients/<id>/<área>/...` e `agencia/<área>/...` (§A.12) | 2 | 2, 3, 4 |
| 22 | LGPD: exportação, exclusão e ordem das travas | `src/server/modules/lgpd/{export,export-rows,erase}.ts` (tabela consolidada em A.14) | cada fase | 2, 3, 4 |
| 23 | Guarda de restauração | `src/shared/rules/restore-guard.ts`, `src/server/modules/publishing/{restore-guard,restore-list}.ts` (A.15) | cada fase; seção `sequences` na 3 | 2, 3, 4 |
| 24 | Inventário de tabelas nos testes | `EXPECTED_TABLES`, `ENUM_COLUMNS`, `INTEGRITY_CHECKS`, `WEBAPP_ONLY_TABLES`, contagem do `policy-coverage` (A.16) | cada fase | 2, 3, 4 |
| 25 | Saúde do sistema | `src/server/modules/system/queries.ts` e `system-health-section.tsx` (A.17) | 2, 3, 4 `[F1]` | — |
| 26 | Navegação final, painel inicial e "Seu painel" | `src/shared/navigation.ts`, `src/server/modules/shell/navigation.ts`, `src/components/ui/icons.tsx` (A.18) | cada fase | — |

### A.1 Permissões do webapp (`WebappPermission`)

`src/shared/enums/permission.ts` continua idêntico ao Laravel: `tests/unit/enums/permission.test.ts`
exige as 32 permissões do PHP, a matriz igual item a item e o admin com 30, e o CLAUDE.md do webapp
diz que `permissions.ts` "replica exatamente" o Laravel. As permissões novas moram num catálogo
separado.

- **Arquivo:** `src/shared/enums/webapp-permission.ts`, com `defineEnum('WebappPermission', …)`,
  `forRole(role)` e `roleHas(role, p)`, matriz própria. Criado no G1 (Fase 2); as Fases 3 e 4 só
  acrescentam entradas.
- **Tipo:** `export type AnyPermission = Permission | WebappPermission` em
  `src/server/authz/permissions.ts`; `rolesHavePermission(roles, p)` decide pela origem
  (`Permission.is(p)` → matriz do Laravel; senão → `WebappPermission.forRole`).
- `hasPermission`, `allows` e `allowsGlobally` (`src/server/authz/policy.ts`) passam a aceitar
  `AnyPermission`, sem mudar o comportamento das policies atuais.
- **Teste:** `tests/unit/enums/webapp-permission.test.ts` fixa a matriz abaixo e confere que nenhum
  valor do `WebappPermission` coincide com um do `Permission`. `permission.test.ts` e
  `parity.test.ts` não mudam.

**Matriz final (as três fases).** ✓ = tem.

| Permissão | Fase | owner | admin | gestor | criador | client_admin | client_viewer |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| `galleries.view` | 2 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `galleries.manage` | 2 | ✓ | ✓ | ✓ | ✓ | | |
| `galleries.share` | 2 | ✓ | ✓ | ✓ | | | |
| `galleries.deliver` | 2 | ✓ | ✓ | ✓ | | | |
| `commercial.view` | 3 | ✓ | ✓ | ✓ | | | |
| `commercial.manage` | 3 | ✓ | ✓ | ✓ | | | |
| `commercial.configure` | 3 | ✓ | ✓ | | | | |
| `contracts.sign_for_agency` | 3 | ✓ | ✓ | | | | |
| `commercial.portal` | 3 | | | | | ✓ | |
| `finance.view` | 4 | ✓ | ✓ | | | | |
| `finance.manage` | 4 | ✓ | ✓ | | | | |
| `finance.receivables` | 4 | ✓ | ✓ | ✓ (só vinculados, por `allows`) | | | |
| `finance.portal` | 4 | | | | | ✓ | |

Permissões do Laravel reaproveitadas: `approvals.decide` (decisor da galeria no portal),
`comments.create` (quem sugere na galeria), `clients.create` (converter contato em cliente),
`clients.manage_team` (dar acesso ao responsável na conversão), `settings.manage` (marca d'água
padrão), `billing.manage` (só owner: chave Pix, alíquota, régua de cobrança).

### A.2 Registro das policies e teste de cobertura

O teste `tests/unit/authz/policy-coverage.test.ts` hoje (1) conta 33 tabelas, (2) compara os
`model` de `POLICIES_BY_TABLE` exatamente com os 26 models do Laravel e (3) exige as 5 ações em toda
policy. As três trilhas propuseram três jeitos diferentes; fica um só:

- `POLICIES_BY_TABLE` continua sendo **só** o espelho do Laravel (26 models, sem mudança).
- Nasce no G1 `WEBAPP_POLICIES_BY_TABLE` (mesmo arquivo), `Record<string, { policy: BasicPolicy }>`
  (sem `model`, que é conceito do Laravel).
- `TABLES_WITHOUT_POLICY` continua um mapa único (tabela → motivo), com as tabelas novas de
  infraestrutura.
- O teste muda assim:
  1. toda tabela está em `POLICIES_BY_TABLE ∪ WEBAPP_POLICIES_BY_TABLE ∪ TABLES_WITHOUT_POLICY`, e
     nenhuma chave dos três registros aponta para tabela inexistente;
  2. `tables.length` é igual a `33 + Object.keys(WEBAPP_POLICIES_BY_TABLE).length +
     <tabelas do webapp em TABLES_WITHOUT_POLICY>` (lista `WEBAPP_TABLES_WITHOUT_POLICY` exportada
     para o teste); a contagem fixa deixa de existir, mas uma tabela a mais sem registro continua
     quebrando o teste;
  3. o caso "todo model do Laravel tem a sua policy" não muda;
  4. o caso das 5 ações percorre os dois registros.
- Totais esperados: 33 hoje, **42** depois da Fase 2 (6 policies + 3 sem policy), **57** depois da
  Fase 3 (9 + 6), **69** depois da Fase 4 (10 + 2; `document_sequences` já entrou na Fase 3).

`CAN_OPEN` (painel) é `Record<AgencyNavKey, …>`: o typecheck exige a entrada de cada item novo.
`PORTAL_CAN_OPEN` é `Partial`: item sem entrada aparece para **todos** os usuários de cliente. Por
isso Contratos e Pagamentos precisam de entrada explícita (só client_admin).

### A.3 Regras de schema que valem para as três fases

1. **Helpers** de `src/server/db/schema/_helpers.ts`: `primaryId`, `ulidColumn` (só em tabela cujo
   registro aparece em URL), `bigintRef`, `timestamptz`, `timestamps`, `createdAtOnly`, `enumCheck`.
2. **Enum** é `text(..., { enum })` + `enumCheck()`, com o CHECK chamado `<tabela>_<coluna>_check` e a
   entrada em `ENUM_COLUMNS` (`tests/integration/db/schema.test.ts`). Enum novo do webapp não quebra
   `parity.test.ts`, que só percorre os 22 enums do Laravel.
3. **CHECK que não é de enum.** Hoje o teste "nenhuma coluna de enum ficou sem check" exige que
   **todo** `contype = 'c'` do schema `public` esteja em `ENUM_COLUMNS`. A Fase 2 não precisa de outro
   CHECK (o desenho das galerias levou essas regras para o Zod). As Fases 3 e 4 precisam (imutabilidade
   lógica, coerência de status e de valores em dinheiro). Decisão: o C1 acrescenta ao teste a lista
   `INTEGRITY_CHECKS: Array<[nome, motivo]>`; o caso passa a exigir que todo CHECK esteja em
   `ENUM_COLUMNS` **ou** em `INTEGRITY_CHECKS`. Convenção de nome: `<tabela>_<regra>_check` (por
   exemplo `finance_entries_status_coherence_check`, `quotes_party_check`), nunca
   `<tabela>_<coluna>_check` (reservado ao enum). Cada CHECK de integridade tem um teste de integração
   que tenta violá-lo por SQL direto.
4. **Toda FK tem índice simples (não parcial) que começa por ela** (teste "toda chave estrangeira tem
   índice que começa por ela"; índice parcial não conta).
5. **Dinheiro:** `bigint(..., { mode: 'number' })` em centavos, nas três fases (a coluna
   `extra_price_cents` das galerias, que estava `integer`, passa a `bigint`). Soma no SQL sempre com
   `sql<number>\`coalesce(sum(${col}), 0)\`.mapWith(Number)` + `assertCents` (o `pg` devolve `int8` cru
   como string e o projeto não tem `setTypeParser`).
6. **Percentual** em pontos-base inteiros (`*_bps`: 462 = 4,62%); **quantidade** fracionária em
   milésimos (`*_milli`: 1500 = 1,5).
7. **Data de calendário** em `date(..., { mode: 'string' })` (`AAAA-MM-DD`), como `clients.contract_start`;
   instante em `timestamptz` UTC; "hoje" da agência por `AGENCY_TIMEZONE` (A.8).
8. **`lock_version`** nas edições concorrentes da agência: trigger genérico só onde toda escrita deve
   somar (Fase 3); soma explícita onde uma escrita do cliente mexe na linha e não pode dar 409 a quem
   edita (galerias, por causa do ♥).
9. **Toda tabela com `client_id`** tem FK para `clients` (cascade, salvo a retenção fiscal da Fase 4)
   e entra na exportação e na exclusão LGPD (A.14). A exceção é `finance_events`, que não tem
   `client_id` (guarda só `client_ulid`) para sobreviver à exclusão.

### A.4 Link público por token

Três áreas têm páginas abertas sem conta: `/galeria/<token>` (Fase 2), `/orcamento/<token>`,
`/contrato/<token>` e `/verificar/<código>` (Fase 3) e `/pagar/<token>` (Fase 4). Elas seguem o
desenho do link mágico de aprovação (ARQUITETURA §21) e passam a usar as mesmas funções.

**Onde mora.**

- `src/shared/public-links.ts` (puro, G2):
  - `PUBLIC_TOKEN_PREFIXES = ['/galeria/', '/orcamento/', '/contrato/', '/verificar/', '/pagar/']`
    (a Fase 2 cria com `/galeria/`; as Fases 3 e 4 acrescentam os seus);
  - `type PublicLinkUnavailable = 'not_found' | 'revoked' | 'superseded' | 'expired' | 'closed' |
    'locked' | 'client_archived'` e `firstUnavailableReason(checks)`, que aplica sempre a mesma ordem:
    inexistente → cliente arquivado ou excluído → substituído → revogado → vencido → encerrado →
    travado;
  - `isLinkPreviewBot(userAgent)`: `WhatsApp/`, `facebookexternalhit`, `Facebot`, `Twitterbot`,
    `TelegramBot`, `Slackbot`, `Discordbot`, `LinkedInBot`, `SkypeUriPreview`, `Googlebot`. Abertura de
    robô não conta.
- `src/server/modules/public-links/` (servidor, G5):
  - `issuePublicToken()` → `{ token, tokenHash }` (`generateToken()` de 64 caracteres alfanuméricos e
    `hashToken()` SHA-256 em hex, de `src/server/auth/tokens.ts`);
  - `parsePublicToken(value)` → `tokenHash | null` (usa `isWellFormedToken`: lixo na URL não
    consulta o banco);
  - `publicLinkUrl(prefix, token)` a partir de `getEnv().APP_URL`, nunca do cabeçalho `Host`;
  - `recordPublicOpen(key, { windowSeconds, userAgent })` → `boolean`: `SET NX EX` no Redis; devolve
    `false` para robô ou dentro da janela (galerias 30 min, comercial 10 min, cobrança 10 min);
  - `revoke.ts`: `revokePublicLinksOfEmail(tx, { email, clientIds, now })` (A.4, revogação).

**Contrato de dados (cada área guarda o token na sua tabela).** Não há tabela única de links: os
alvos e os ciclos de vida são diferentes (pessoa da galeria, destinatário do orçamento, signatário do
contrato, título a receber), e as FKs em cascata deixam a LGPD simples. Toda tabela de link tem:

| Coluna | Regra |
|---|---|
| `token_hash text` | **unique**; só o SHA-256. O nome é de propósito: `token_hash` está em `EXPORT_SECRET_COLUMNS` e sai sozinho da exportação LGPD |
| `expires_at timestamptz` | validade (ou a da entidade, nas galerias) |
| `revoked_at timestamptz`, `revoked_reason text` | revogação; o motivo é enum da área (`manual`, `reissued`, `superseded`, `canceled`, `access_removed`, `restore`) |
| `last_opened_at`, `open_count` (ou `first_opened_at`/`last_opened_at`) | só informativo; abrir nunca muda estado de negócio |

**Política de guarda do token.** Padrão: só o hash, e cada envio gera um link novo (reenviar e o
lembrete reemitem e revogam o anterior do mesmo destinatário), como as aprovações. **Exceção
justificada:** `gallery_reviewers.token_encrypted` (cópia cifrada com `encryptSecret`) — a galeria tem
um link por pessoa com sessão por cookie amarrada a `link_version`; reemitir a cada lembrete
derrubaria quem está escolhendo. O cifrado nunca sai em tela de cliente, log, CSV ou exportação.

**Estados na página.** A página pública responde 200 com o estado na tela, como `/aprovar` faz hoje;
só o token inexistente (ou de cliente excluído) usa `notFound()` com o `not-found.tsx` da área. Os
códigos 409, 410 e 429 valem nas Server Actions e nos route handlers. Limite estourado no GET da
página mostra uma tela própria ("Muitas tentativas em pouco tempo. Espere {tempo} e tente de novo.").

**Página com a marca (G10).** `src/components/public/public-shell.tsx`: fundo PAPER `#F4EFE6`,
`BrandMark` com "[•] RECJOTA" (nome da agência de `getShellBranding()`), rótulo em JetBrains Mono
(`.eyebrow`), título em Inter Tight, rodapé "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR" e o botão
**Falar com a {agência}** (WhatsApp de `SITE`). `public-unavailable.tsx` mostra cada estado
indisponível com o próximo passo. `publicPageMetadata({ title })` em `src/server/lib/public-page.ts`
devolve `{ title: { absolute }, robots: { index: false, follow: false }, referrer: 'no-referrer' }`, sem
`openGraph` com imagem (a prévia do WhatsApp mostra só o título genérico, sem valor nem nome).

**Cabeçalhos (G5).** Em `src/server/lib/security-headers.ts`, `publicTokenHeaders()` devolve
`Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow, noarchive` e `X-Frame-Options:
DENY`; `buildContentSecurityPolicy` ganha a opção `frameAncestors: "'none'"`. O `src/proxy.ts` aplica
os dois quando o caminho começa por um item de `PUBLIC_TOKEN_PREFIXES` (o cabeçalho do proxy vence o
do route handler). O proxy **não** grava `Cache-Control` nesses prefixos: as páginas dinâmicas já saem
`no-store`, e a mídia da galeria precisa de `private, max-age=600`. O `robots.ts` não muda
(TELAS-390: o `noindex` só funciona se o buscador puder abrir a página).

**Log do Caddy (G5, C2, F4-12).** O regex de `log_sem_segredos` em `docker/Caddyfile` termina assim
depois das três fases:
`(?:redefinir-senha|convite|aprovar/lote|aprovar|m|galeria|orcamento|contrato|verificar|pagar)/`.
Cada fase acrescenta o seu prefixo e um caso em `scripts/check-caddy-logs.sh`.

**Limites.** Cada área declara as suas entradas em `RATE_LIMITS` (`src/server/auth/rate-limit.ts`),
com a convenção `<area>Page` (GET da página por IP, `rateLimitIp`), `<area>Action` (ações por link) e
os limites de envio de código compartilhados (A.5). Com o Redis fora, as rotas com limite respondem
503 (falha fechada, como o resto do sistema).

**Revogação ao perder acesso (G8).** Hoje `revokeValidLinksOfEmail` (aprovações) é chamada em três
casos de uso de usuários (`toggle-user-active.ts`, `change-user-role.ts`, `client-membership.ts`) e na
guarda de restauração. Passa a existir `revokePublicLinksOfEmail(tx, { email, clientIds, now })`, que
chama, na mesma transação e nesta ordem, `revokeValidLinksOfEmail` (aprovações),
`revokeGalleryLinksOfEmail` (G8) e, na Fase 3, `revokeCommercialLinksOfEmail` (C9). Os três casos de
uso de usuários chamam só o agregador. Os links de cobrança (Fase 4) não entram: o destinatário é o
contato de cobrança do cliente, não uma conta do sistema.

**Guarda de restauração.** Cada tipo de link entra em `RevokedAccess` (A.15).

### A.5 Código por e-mail (OTP)

Usado na Fase 3 (aceite do orçamento, assinatura do contrato, assinatura pela agência). Fica pronto
para a Fase 2 (PIN por e-mail, depois) e a Fase 5 (autorização de imagem).

- **Núcleo:** `src/server/auth/email-otp.ts` (C2):
  - `createOtpCode()` → 6 dígitos com `randomInt(0, 1_000_000)`;
  - `otpHmac(challengeUlid, code)` = `hmacSign(\`${challengeUlid}:${code}\`, deriveKey('email-otp'))`
    (um SHA-256 puro de 6 dígitos se quebra offline);
  - `verifyOtp(row, code, now)` → `ok | wrong(remaining) | expired | locked | consumed`, com
    `hmacVerify` (tempo constante);
  - constantes: validade 10 min, 5 tentativas, um código novo invalida os abertos do mesmo alvo,
    reenvio só 60 s depois.
- **Tabela por área**, com as colunas padrão de `otpChallengeColumns()` (`_helpers.ts`): `email`
  (minúsculas), `code_hmac` (zerado ao consumir ou invalidar), `expires_at`, `attempts`,
  `max_attempts`, `locked_at`, `invalidated_at`, `verified_at`, `consumed_at`, `requested_ip`,
  `requested_user_agent`, `created_at`. Na Fase 3 a tabela é `commercial_otp_challenges` (com as FKs
  de link, versão e signatário).
- **Regra da contagem:** o código errado **confirma** a transação com `attempts + 1` (a função
  devolve um valor; não lança dentro da transação); a Server Action responde 422 com as tentativas
  restantes.
- **Envio:** grava o desafio, confirma, e só depois enfileira `sendMail('email-otp', …)` (template
  `sensitive: true`, código só no corpo, nunca no assunto). Se a fila recusar, uma transação curta
  marca `invalidated_at` e a ação responde 503 "Não conseguimos enviar o código agora. Nada foi
  registrado. Tente de novo em alguns minutos." Nada de Redis com transação aberta.
- **Limites compartilhados** em `RATE_LIMITS`: `otpSendLink` (3/15 min por link ou alvo),
  `otpSendEmail` (6/h por e-mail), `otpSendIp` (10/h por IP), `otpVerifyIp` (20/15 min por IP), com
  `reserveRateLimit` e `release()` quando a validação falha.
- **Tela:** `OtpInput` (`inputmode="numeric"`, `autocomplete="one-time-code"`, 44 px, `aria-live` nas
  mensagens) e "Enviar outro código" com contagem regressiva.
- **Log:** o código nunca vai para o log com a chave `code` (o logger só redige `code` quando o texto
  tem 32 caracteres ou mais). Entram em `SENSITIVE_KEYS` (`src/server/lib/logger.ts`): `otp` e `hmac`
  no C2 (cobre `otp_code` e `code_hmac`).
- **e2e:** o servidor do e2e roda com `MAIL_DRIVER=log`; o código conhecido é semeado no desafio com
  `hmacOtpForApp(challengeUlid, code)` em `tests/e2e/app-crypto.ts`, derivando a chave como o
  `encryptForApp` já faz.

### A.6 Evidência e auditoria

**Três níveis, cada um com seu lugar.**

| Nível | Onde | Retenção | Exemplo |
|---|---|---|---|
| Auditoria da agência (quem mudou o quê) | `activity_log` | podada aos 365 dias (`src/server/modules/system/retention.ts`); apagada na exclusão LGPD por `properties.client_id` | galeria criada, orçamento editado, contato convertido |
| Trilha da área | tabela própria | a da área | `gallery_events` (atividade e acesso), `commercial_events` (cadeia de hash), `finance_events` (só inclusão, sem `client_id`) |
| Comprovante imutável | linha protegida por trigger | enquanto a entidade existir (financeiro: retenção fiscal) | `gallery_submissions`, `quote_acceptances`, `contract_signers` assinados, `finance_payments` |

- **Auditoria de entidade do webapp (G1).** `AUDITABLE_ATTRIBUTES` continua igual ao `$auditable` do
  Laravel (`tests/unit/audit/audit.test.ts` usa `toEqual`). Nasce `src/server/audit/webapp.ts` com
  `WEBAPP_AUDITABLE_ATTRIBUTES` e `auditWebappChange(tx, change)`, que grava em `activity_log` no mesmo
  formato de `auditModelChange` (created/updated/deleted com `attributes`/`old`), com `MorphType` novo e
  **sempre** `properties.client_id` quando houver cliente (é o que `clientAuditCondition` usa para
  apagar na exclusão). Fase 2: `Gallery: ['title','status','mode','included_count','extra_price_cents',
  'selection_due_at','expires_at','contains_patients']`. Fase 3: `Quote`, `Contract`, `CommercialLead`,
  `ServiceCatalogItem`, `CommercialSettings` (colunas do desenho G, §3.4). A Fase 4 não usa
  `activity_log` (o histórico financeiro precisa durar 5 anos e sobreviver à exclusão).
- **Funções puras (`src/shared/rules/evidence.ts`):** `canonicalJson(value)` (chaves ordenadas, sem
  espaço, Unicode normalizado em NFC) e `sha256Hex` de texto (G2, para o `snapshot_sha256` do
  comprovante da galeria); `chainHash(prev, payload)`, `verifyChain(events)`, `maskEmail`
  ("a•••@clinica.com.br"), `maskDocument` ("***.456.789-**" e "**.***.106/0001-**") (C0).
- **Servidor (`src/server/lib/evidence.ts`, G5):** `requestEvidence()` → `{ ip, userAgent }` a partir de
  `getRequestMeta()` (o navegador cortado em 500 caracteres) e `dbClock(tx)` → `select clock_timestamp()`
  (a hora do evento vem do Postgres, não do Node).
- **Triggers (C1):** funções SQL genéricas `recjota_forbid_update()` e `recjota_forbid_delete()` (lançam
  `P0001` com mensagem fixa), usadas por `commercial_events` (UPDATE) e `finance_events` (UPDATE e
  DELETE). Tabelas que permitem mudar algumas colunas (comprovante da galeria, versões congeladas,
  signatários, pagamentos) têm trigger próprio, no molde de `0006_posts_lock_version_trigger.sql`.
  `db-errors.ts` não traduz `P0001`: violação de trigger é bug (500 com log), e todo caso de uso recusa
  antes, com 409 e texto próprio.
- **Sem geolocalização em lugar nenhum.** IP e navegador só nos eventos que precisam (abertura,
  PIN, envio, aceite, assinatura, "Já paguei").

### A.7 Documento e PDF com a marca

- **Onde mora:** `src/server/documents/` (C3), ao lado de `src/server/mail` e `src/server/storage`:
  - `fonts.ts`: `@font-face` com `data:` a partir de
    `@fontsource-variable/{inter,inter-tight,jetbrains-mono}/files/*-latin-wght-normal.woff2`, achados
    por `createRequire(import.meta.url).resolve(...)` (os pacotes estão em `dependencies` e entram no
    `worker/node_modules` da imagem; `scripts/build-worker.mjs` não muda);
  - `brand-document.ts`: `wrapBrandDocument(fragment, { paper })` monta o HTML A4 com os tokens da
    §33 (INK `#0A0A0A`, PAPER `#F4EFE6` opcional, REC RED `#E63946` só no ponto [•]) e o símbolo em SVG
    inline (colchetes em tinta, ponto vermelho);
  - `brand-footer.ts`: `brandFooterHtml({ reference, code })` → "RECJOTA COMUNICAÇÃO LTDA. ·
    RECJOTA.COM.BR · {referência} · cód. {código} · pág. X/Y" (classes `pageNumber`/`totalPages` do
    Chromium), sempre fora do hash do documento;
  - `render.ts`: `renderBrandPdf({ fragment, reference, code })` → `{ pdf, sha256, blockedRequests }`,
    usando `getPdfRenderer()` de `src/server/modules/reports/pdf.ts` (sem JS, sem rede, `PDF_TIMEOUTS`,
    `PDF_MARGINS`). Todo texto passa antes por `escapeHtml` (`src/server/modules/reports/html.ts`).
- **Fila e job:** a geração roda na fila `reports` (um Chromium por vez), com prioridade
  `REPORT_JOB_PRIORITY.onDemand` à frente do relatório mensal. Cada área tem o seu job
  (`render-commercial-pdf` na Fase 3), idempotente pelo `jobIdFor`, e um ramo em
  `src/server/modules/system/actions/retry-failed-job.ts`.
- **Prova:** o que se aceita ou assina é o HTML guardado, conferido contra o SHA-256 antes de mostrar;
  cada PDF tem o seu hash gravado uma vez e nunca é regerado para provar nada (o Chromium não gera PDF
  determinístico).
- **Fase 2 não usa:** o comprovante da escolha é página imprimível ("Imprimir ou salvar em PDF").

### A.8 Numeração anual sem buraco e fuso da agência

- **Tabela** (C1, Fase 3): `document_sequences (scope text, year smallint, last_value integer not null
  default 0, updated_at timestamptz not null default now())`, PK `(scope, year)`. `scope` é o enum
  `DocumentSequenceScope` (`src/shared/enums/document-sequence-scope.ts`) com **os três valores já na
  Fase 3**: `quote`, `contract`, `receivable` (o último fica reservado para a Fase 4, para a Fase 4 não
  precisar mexer no CHECK). Sem policy (`TABLES_WITHOUT_POLICY`: "contador da numeração; só os casos
  de uso que numeram leem e gravam").
- **Funções** (`src/server/lib/document-sequences.ts`, C2):
  - `nextDocumentNumber(tx, scope)` → `{ year, seq }`: `INSERT … VALUES ($scope, $ano, 1) ON CONFLICT
    (scope, year) DO UPDATE SET last_value = document_sequences.last_value + 1, updated_at = now()
    RETURNING last_value`. O ano é o de `AGENCY_TIMEZONE` em `clock_timestamp()`. Trava só a linha; um
    rollback devolve o número; chamar como **última escrita** antes do commit, sem I/O externo na
    transação; o índice único da tabela de destino é a rede de segurança;
  - `setSequenceFloor(tx, scope, year, next)` → `last_value = greatest(last_value, next - 1)` (usado
    pelo "Próximo número" das configurações e pela restauração);
  - `readSequences(tx)` (para a guarda).
- **Formato** (`src/shared/rules/document-number.ts`, C0): `formatDocumentNumber(scope, year, seq)`
  com o preenchimento por escopo: orçamento `2026/112` (3 dígitos), contrato `2026/045` (3), cobrança
  `2026/0123` (4); `documentHeaderDate(date)` → `14 SET 2026`; `pixTxidOf("2026/0123")` → `RJ20260123`
  (Fase 4).
- **Fuso:** `AGENCY_TIMEZONE = 'America/Recife'` (`src/shared/rules/agency-time.ts`, G2), com
  `agencyToday(now)` e `endOfAgencyDay(date)`. Vale para o calendário da agência (ano da numeração,
  validade do orçamento, "hoje" do financeiro, dia do DAS, régua de cobrança). Datas mostradas ao
  cliente ou digitadas para ele seguem o fuso do cliente (`displayTimezone(client.timezone)` e
  `localInputToUtc`), como prazos de galeria e de aprovação. O campo `commercial_settings.timezone` e
  a constante `FINANCE_TIMEZONE` dos desenhos saem: um só valor, imune à volta do horário de verão em
  São Paulo (`BRASILIA_TIMEZONE` é `America/Sao_Paulo`).

### A.9 Dinheiro em centavos e BRL (`src/shared/rules/money.ts`)

| Função | Fase | Regra |
|---|---|---|
| `formatBrl(cents)` | 2 | "R$ 1.234,56" com inteiros (sem divisão em ponto flutuante); espaço não separável normalizado nos testes |
| `parseBrlToCents(text)` | 2 | aceita "1.234,56", "1234,56", "R$ 1.234,56", "1234"; recusa "12.5", "1,234", mais de 2 casas e negativo; mensagem "Não entendemos o valor "12.5". Use vírgula para os centavos, como em 12,50." |
| `assertCents(n)` | 2 | `Number.isSafeInteger` e ≥ 0 |
| `parseQuantityMilli("1,5")`, `applyBpsHalfUp`, `percentToBps("4,62")` | 3 | `BigInt`, meio para cima |
| `formatCentsCsv` ("1500,00"), `splitCents(total, n)` (maior resto, extras nas primeiras), `splitWithDownPayment(total, n, downBps)` | 4 | soma sempre igual ao total |

Os nomes `formatBRL` (galerias e comercial) viram `formatBrl`. O CSV continua com `buildCsv`,
`csvField`, `csvText` (contra fórmula) e `CSV_BOM` de `src/shared/rules/metrics.ts`.

### A.10 Mensagem pronta de WhatsApp (`src/shared/rules/whatsapp.ts`, G2)

- `rawUrlEncode` sai de `src/shared/rules/approvals.ts` para cá (approvals reexporta, sem mudar
  comportamento: espaço vira `%20` e `!'()*` são codificados, como o `rawurlencode` do PHP).
- `normalizeWhatsAppPhone(text)` → só dígitos, com 55 na frente quando vierem 10 ou 11 dígitos.
- `whatsAppUrl(phone | null, text)` → `https://wa.me/<dígitos>?text=<texto>`; sem telefone, o
  `wa.me/` abre a escolha do contato.
- Cada área tem o seu texto: `whatsAppGalleryText`, `whatsAppQuoteText`/`whatsAppContractText`,
  `whatsAppChargeText`. Regra comum: o texto leva o link e nunca um segredo (PIN, código, código Pix
  copia-e-cola), que vai em mensagem separada.
- Componentes: `WhatsAppButton` e `CopyButton` (`src/components/ui/`), generalizando o que
  `src/components/approvals/issued-links.tsx` já faz.

### A.11 Lembretes com prazo e rotinas

- **Regra pura** (`src/shared/rules/reminders.ts`, G2): `dueReminderStage({ now, dueAt, stages,
  currentStage, timeZone, catchUpDays })` → o próximo estágio devido ou `null`. Cada estágio é
  `{ offsetDays, notBeforeLocal?: 'HH:mm' }`; `catchUpDays` limita o atraso aceito (uma fila parada não
  dispara três lembretes de uma vez).
- **Padrão de rotina** (vale para toda rotina nova):
  1. candidatos sem trava; por item, uma transação com `FOR UPDATE SKIP LOCKED`, confere de novo e
     **reivindica o estágio** por `UPDATE … SET stage = n WHERE id = $1 AND stage = n - 1 RETURNING`
     (ou `INSERT … ON CONFLICT` no evento único, no financeiro);
  2. e-mail e push pelo `MailOutbox`, com `flush()` depois do commit e sempre com `clientUlid`;
  3. o resultado guardado no job tem **só contagens** e ULIDs; a rotina entra na lista
     `withoutClientText` do teste "toda rotina agendada do worker está classificada"
     (`tests/integration/lgpd/erase.test.ts`) e **não** em `ROUTINES_WITH_CLIENT_TEXT`;
  4. **pula enquanto a lista da guarda de restauração estiver pendente ou ilegível**
     (`restoreListState()`, como o despachante de publicações) e grava o motivo no log; isso vale em
     especial para quem reemite link (`lembrar-comercial`, `lembrar-cobrancas`);
  5. agendador com `defineScheduler` em UTC, fora de `INSTAGRAM_ROUTINES` (roda com a flag desligada).
- **Agendadores novos** (horários em UTC; Recife = UTC−3):

| id | Quando | Job | Fase |
|---|---|---|---|
| `galerias-rotina` | `25 * * * *` | `gallery-routines` | 2 |
| `galerias-limpeza` | `40 3 * * *` | `gallery-cleanup` | 2 |
| `expirar-orcamentos` | `7 * * * *` | `expire-quotes` | 3 |
| `lembrar-comercial` | `20 12 * * *` (09:20) | `remind-commercial` | 3 |
| `financeiro-diario` | `17 9 * * *` (06:17) | `run-finance-daily` | 4 |
| `lembrar-cobrancas` | `10 12 * * *` (09:10) | `dispatch-finance-reminders` | 4 |

  O `limpar-logs` (02:50) ganha, na Fase 3, a limpeza de `commercial_otp_challenges` com mais de 30
  dias. Todos os processadores ficam em `src/worker/processors.ts`; `QUEUE_CONCURRENCY`
  (`Record<QueueName, number>`, em `src/worker/main.ts` `[F1]`) exige as filas novas da Fase 2
  (`galleries` e `deliveries`, concorrência 1).

### A.12 Anexos e caminhos no storage

**Duas portas de entrada de arquivo.**

1. **Mídia** (foto e vídeo): o envio em stream que já existe (`/api/midia/enviar`, `uploadMediaRequest`,
   `storeUploadedMedia`), com deduplicação por SHA-256 e derivados. A Fase 2 usa só esta porta
   (`?galeria=` e `papel=final`).
2. **Anexo** (comprovante, print, PDF, XML de nota): rota nova `POST /api/anexos/enviar?alvo=<alvo>&id=<ulid>&tipo=<tipo>`
   (C3), com corpo = o arquivo e o nome em `X-Filename`.
   - Fica **fora do matcher** do `src/proxy.ts` (o proxy guarda em memória até
     `proxyClientMaxBodySize` = 3 MB e corta o resto em silêncio). O literal passa a
     `'/((?!_next/static|_next/image|api/midia/enviar|api/anexos/enviar).*)'`, com
     `tests/unit/lib/proxy-matcher.test.ts` junto. Sem isso, o upload de 10 MB do aceite informado, que o
     desenho comercial punha em `/api/comercial/aceites/anexo`, seria cortado.
   - Registro `ATTACHMENT_TARGETS` em `src/server/lib/attachments.ts`: cada alvo declara a autorização
     (rodada **antes** de ler o corpo, junto com sessão e `assertSameOrigin`), os tipos aceitos, o teto e
     o caminho de destino. Fase 3: `quote_acceptance` (print ou PDF, 10 MB). Fase 4: `finance_entry` e
     `finance_invoice` (PDF, JPEG, PNG, WebP; XML só em nota, 1 MB).
   - Recebe com `receiveToTemporary` (`src/server/modules/media/upload-stream.ts`), confere o tipo real
     por `fileTypeFromFile` (`file-type` 22.3.0; XML por inspeção de texto), calcula o SHA-256 e faz
     `moveIn`. Devolve `{ uploadUlid }`. 413 "O arquivo passa de 10 MB. Mande um PDF ou um print menor."
     e 415 "Envie PDF, JPG, PNG ou WebP (XML só para a nota)."
   - Entrega sempre por route handler com policy, `fileResponse` + `contentDisposition('attachment', …)`,
     `nosniff`, `Cache-Control: private, no-store`.

**Caminhos.**

| Dono | Prefixo | Exemplos | Sai na exclusão do cliente? |
|---|---|---|---|
| Cliente | `clients/<id>/` | `clients/<id>/galerias/<gUlid>/{prova,grade,zip}/…`, `clients/<id>/comercial/{orcamentos,contratos,anexos}/…`, `clients/<id>/financeiro/<ulid>.<ext>` | sim, por `removeTree(clientFolder(id))` |
| Agência | `agencia/` | `agencia/marca-dagua/<sha256>.webp` (logo da marca d'água), `agencia/financeiro/<AAAA>/<ulid>.<ext>` (a pagar), `agencia/contatos/<leadUlid>/…` (documentos de contato ainda não convertido) | não (o contato sai por "Excluir contato") |
| Sistema | `tmp/`, `manutencao/` | já existem | — |

`sweepOrphanClientFolders` só olha `clients/`; `agencia/` entra no `tar` do backup do volume
(DEPLOY 8.2/8.5) como o resto de `STORAGE_PATH`.

### A.13 E-mail, notificações e push

- **E-mail:** template em `src/server/mail/templates/definitions.ts` com `define({ schema, subject,
  text, sensitive, aboutClient })`; todo e-mail que fala de cliente leva `clientUlid` (marcador da
  limpeza LGPD da fila); todo e-mail com link de token é `sensitive: true` (o job sai do Redis ao
  terminar). Os dados do job levam também o ULID da entidade (`galleryUlid`, `quoteUlid`,
  `contractUlid`, `entryUlid`), que `mailJobMentionsClient` acha na exclusão (inclusive os da época de
  contato, sem `clientUlid`). O template de código é um só: `email-otp`.
- **Notificação in-app:** `insertNotification(tx, type, userId, data)` de
  `src/server/modules/notifications/records.ts` (a de `approvals/notify.ts` é privada). `data` leva
  sempre `client_ulid` quando há cliente (a exclusão LGPD apaga por `data->>'client_ulid'`) e
  `lead_ulid` quando há contato.
- **`NotificationType`** ganha os tipos de cada fase. Hoje `LARAVEL_NOTIFICATION_CLASSES` é derivado de
  **todos** os valores do enum; com os novos, o mapa ganharia classes PHP que não existem. G1 restringe
  o mapa à lista dos tipos do Laravel (`LARAVEL_NOTIFICATION_TYPES`).
- **Push:** `MailOutbox.push(userId, msg, { clientUlid })` exige cliente. Aviso sem cliente (contato do
  comercial, troca da chave Pix) fica só com e-mail e notificação in-app.
- **Equipe a avisar:** `publishingManagers(db, clientId)` + quem criou o registro, sem repetir; push
  filtrado por `receivesAgencyPush`.

### A.14 LGPD: exportação, exclusão e ordem das travas

**Ordem final de `CLIENT_ROWS_LOCK_ORDER`** (`src/server/modules/lgpd/erase.ts`, constante interna):

```
posts, approvalLinks, approvals, socialAccounts, cloudConnections,
galleries, galleryItems, galleryReviewers, galleryDownloads,          ← Fase 2 (G8)
mediaFolders, mediaAssets,
tasks, briefs, campaigns, calendarEvents, reportRequests,
quotes, contracts,                                                    ← Fase 3 (C9)
clientSettings,
financeRecurrences, financeEntries, financeInvoices, financeChargeLinks,
financeCollectionEvents, financeClientProfiles, financeFiles          ← Fase 4 (F4-9)
```

Coerência com os casos de uso: galerias travam `galleries → gallery_items → gallery_reviewers →
gallery_downloads → media_folders → media_assets (FOR SHARE)`; comercial trava `quotes →
quote_versions → contracts → contract_versions → contract_signers → commercial_links →
commercial_otp_challenges`; o aceite que libera a cobrança (Fase 4) trava `quotes …` e depois insere em
`finance_recurrences`/`finance_entries`; o financeiro trava `fee → título → (pagamento | nota | link |
arquivo) → evento de cobrança → cliente FOR KEY SHARE`. Cada fase acrescenta um caso a
`tests/integration/lgpd/erase-lock-order.test.ts` (exclusão × ação principal, sem `40P01`).

**Tabela consolidada.**

| Fase | Tabela | Exportação (`jsonEntries`) | Omitido (`EXPORT_OMITTED_BY_TABLE`) | Exclusão |
|---|---|---|---|---|
| 2 | `galleries` | `galerias.json` | `pin_encrypted`, `watermark_hash`, `lock_version`, `selection_version`, `release_version` | cascata |
| 2 | `gallery_items` | `galerias_itens.json` | `proof_path`, `grid_path`, `proof_watermark_hash` | cascata |
| 2 | `gallery_reviewers` | `galerias_pessoas.json` | `token_encrypted` (`token_hash` já sai por `EXPORT_SECRET_COLUMNS`) | cascata |
| 2 | `gallery_selection_items`, `gallery_suggestions`, `gallery_comments` | `galerias_escolhas.json`, `galerias_sugestoes.json`, `galerias_comentarios.json` | — | cascata |
| 2 | `gallery_submissions` | `galerias_envios.json` (com IP e navegador) | — | cascata |
| 2 | `gallery_events`, `gallery_downloads` | `galerias_eventos.json`, `galerias_downloads.json` | `gallery_downloads.path` | cascata; .zip não entra na exportação |
| 3 | `quotes`, `quote_versions`, `quote_items`, `quote_installments`, `quote_acceptances` | `orcamentos.json`, `versoes_de_orcamento.json`, `itens_de_orcamento.json`, `parcelas_de_orcamento.json`, `aceites.json` + `orcamentos/<numero>-v<n>.html` + PDFs | `quote_versions: pdf_path, document_html, lock_version`; `quote_acceptances: reported_evidence_path, receipt_pdf_path`; `quotes: lock_version` | cascata; arquivos lidos na transação e apagados um a um |
| 3 | `contracts`, `contract_versions`, `contract_signers`, `commercial_events`, `commercial_links` | `contratos.json`, `versoes_de_contrato.json`, `signatarios.json`, `trilha_comercial.json`, `links_comerciais.json` + `contratos/<numero>-v<n>.html` + PDFs | `contract_versions: pdf_path, final_pdf_path, document_html, lock_version`; `contracts: lock_version` | cascata; aviso obrigatório na tela LGPD quando há contrato assinado |
| 3 | `commercial_leads` (convertido) | `contato_de_origem.json` | `lock_version` | cascata por `converted_client_id` |
| 3 | `commercial_otp_challenges` | não exporta | — | cascata |
| 4 | `finance_client_profiles`, `finance_recurrences`, `finance_charge_links`, `finance_collection_events` | `financeiro_perfil_de_cobranca.json`, `financeiro_fees.json`, `financeiro_links_de_cobranca.json`, `financeiro_historico_de_cobranca.json` | `finance_recurrences: lock_version` | cascata |
| 4 | `finance_entries` (só a receber), `finance_payments`, `finance_invoices`, `finance_files` | `financeiro_lancamentos.json`, `financeiro_pagamentos.json`, `financeiro_notas.json` + arquivos a receber | `finance_entries: lock_version`; `finance_payments: idempotency_key`; `finance_files: path` | **retenção fiscal**: `detachClientFinance` anonimiza o que teve pagamento ou nota e apaga o resto (H.9) |

Os .zip, as provas e os PDFs regeráveis não entram na exportação; os PDFs de prova (orçamento
enviado, comprovante, contrato assinado) e os anexos entram.

### A.15 Guarda de restauração

| Fase | Mudança |
|---|---|
| 2 | `RevokedAccess.galleryLinks` (ULIDs das pessoas com link revogado ou reemitido depois do ponto, e todos os links das galerias com PIN trocado depois do ponto) e `RevokedAccess.closedGalleries`; o `posts:after-restore` revoga de novo e volta a encerrar |
| 3 | seção **`sequences`** (compartilhada) na lista: `[{ scope, year, last }]` de `document_sequences`, reaplicada por `setSequenceFloor` com a linha de auditoria "Números … pulados pela restauração"; seção `commercial` com `acceptedQuotes` e `signedContracts` (marca `restore_attention_at`); o after-restore revoga **todos** os links comerciais válidos (`revoked_reason='restore'`) |
| 4 | `RevokedAccess.financeChargeLinks`; seção `finance` com `settled` (adia lembretes e imprime a lista para registrar de novo) e `created`; usa a mesma seção `sequences` |

Comum: `storedListSchema` com `.default(...)` em cada seção nova (lista antiga continua legível);
`currentDatabaseIsEmpty` passa a olhar `galleries`, `quotes`, `commercial_leads` e `finance_entries`;
`laravelRollbackSql` ignora os tipos novos (as tabelas não existem no Laravel) e o
`posts:laravel-rollback` avisa: na Fase 2 "as galerias saem do ar"; na Fase 3 "N orçamentos e M
contratos não existem no Laravel"; na Fase 4 recusa sem `--aceito-perder-financeiro`. As rotinas novas
pulam com a lista pendente (A.11).

### A.16 Inventário de tabelas nos testes

| Teste | Fase 2 | Fase 3 | Fase 4 |
|---|---|---|---|
| `tests/integration/db/schema.test.ts` `EXPECTED_TABLES` | +9 (42) | +15 (57) | +12 (69) |
| `ENUM_COLUMNS` | +10 colunas de enum | as do desenho G | as do desenho H |
| `INTEGRITY_CHECKS` (novo) | — | criado com os CHECKs do comercial | + os do financeiro |
| `tests/unit/import/tables.test.ts` `WEBAPP_ONLY_TABLES` (hoje `push_subscriptions`, `report_requests`) | +9 | +15 | +12 |
| `policy-coverage.test.ts` | 6 em `WEBAPP_POLICIES_BY_TABLE`, 3 sem policy | 9 + 6 | 10 + 2 |

O importador (`src/server/modules/import/importer.ts`) não muda: o `assertEmpty` só olha `TABLE_SPECS`.
Cada fase acrescenta um teste "importar num banco com {galeria | orçamento | lançamento} recusa".

### A.17 Saúde do sistema `[F1]`

| Linha nova | Fase | Conteúdo |
|---|---|---|
| Galerias | 2 | "Prévias aguardando há mais de 15 min: N" (amarelo acima de 0); "Arquivos .zip guardados: N (X MB)" |
| Espaço em disco | 2 | usado/total do volume de `STORAGE_PATH` por `statfs` (amarelo ≥ 80%, vermelho ≥ 90%; "indisponível" se falhar); alerta `espaco_em_disco` em `SYSTEM_ALERT_KINDS`, pelo `runHeartbeat` |
| Documentos comerciais | 3 | PDFs com falha e presos (`pending` há mais de 10 min) com "Gerar PDF de novo"; última execução de `expirar-orcamentos` e `lembrar-comercial` |
| Rotina do financeiro | 4 | batimento `financeiro` em `system_heartbeats`; "Inconsistência no financeiro: …" quando a conferência falha |

As filas novas aparecem sozinhas em "Jobs falhados" (`QUEUE_NAMES`). "Tentar de novo" ganha ramos
especiais para `build-gallery-zip` (Fase 2) e `render-commercial-pdf` (Fase 3).

### A.18 Navegação final

**Painel (`AGENCY_NAV`, `src/shared/navigation.ts`).**

| # | Item | Rota | Ícone (lucide-react 1.84.0) | Fase | Quem vê |
|---|---|---|---|---|---|
| 1 | Painel | `/painel` | `LayoutDashboard` | — | todos |
| 2 | Clientes | `/painel/clientes` | já existe | — | quem tem `clients.view` |
| 3 | Calendário | `/painel/calendario` | já existe | — | — |
| 4 | Aprovações | `/painel/aprovacoes` | já existe | — | — |
| 5 | Biblioteca | `/painel/biblioteca` | já existe | — | — |
| 6 | **Galerias** | `/painel/galerias` | `Images` | 2 | todos da agência (`galleries.view`) |
| 7 | Tarefas | `/painel/tarefas` | já existe | — | — |
| 8 | Campanhas | `/painel/campanhas` | já existe | — | — |
| 9 | Briefings | `/painel/briefings` | já existe | — | — |
| 10 | **Comercial** | `/painel/comercial` (abas Orçamentos · Contratos · Contatos · Catálogo) | `Handshake` | 3 | owner, admin, gestor |
| 11 | **Financeiro** | `/painel/financeiro` (gestor cai em A receber) | `Wallet` | 4 | owner, admin; gestor (só A receber) |
| 12 | Relatórios | `/painel/relatorios` | já existe | — | — |
| 13 | Integrações | `/painel/integracoes` | já existe | — | — |
| 14 | Configurações | `/painel/configuracoes` (+ seções Galerias, Comercial, Financeiro) | já existe | — | — |

- **Celular (agência):** a barra inferior continua com os 4 primeiros itens que a pessoa pode abrir
  (Painel, Clientes, Calendário, Aprovações): nenhuma área nova entra nela. As áreas novas ficam no
  menu ≡ (`AgencyMenuDrawer`) e têm atalhos no Painel inicial (blocos "Galerias pedindo ação",
  "Comercial" e "Financeiro hoje") e na página do cliente (seções Galerias, Comercial e Financeiro).
  Dentro de cada área, as abas viram chips roláveis no celular.
- "Comercial" é um item só (decisão I1 da Parte E: a RecJota pode preferir dois itens, Orçamentos e
  Contratos; o padrão evita um menu de 15 itens).

**Portal (`PORTAL_NAV`).**

| # | Item | Rota | Fase | client_admin | client_viewer |
|---|---|---|---|:-:|:-:|
| 1 | Seu painel | `/portal` | — | ✓ | ✓ |
| 2 | Calendário | `/portal/calendario` | 1 | ✓ | ✓ |
| 3 | Aprovações | `/portal/aprovacoes` | — | ✓ | ✓ |
| 4 | **Fotos** (substitui "Arquivos", em breve) | `/portal/galerias` | 2 | ✓ (decide) | ✓ (sugere; sem galeria de paciente) |
| 5 | **Pagamentos** | `/portal/pagamentos` | 4 | ✓ | |
| 6 | **Contratos** (abas Orçamentos e Contratos) | `/portal/contratos` | 3 | ✓ | |
| 7 | Relatórios | `/portal/relatorios` | — | ✓ | ✓ |
| 8 | Solicitações | em breve | — | ✓ | ✓ |

- **Celular (portal):** `portalBottomNav` pega os 4 primeiros prontos → **Seu painel, Calendário,
  Aprovações, Fotos** para os dois papéis. Pagamentos, Contratos e Relatórios ficam no menu do topo
  (≥ 640 px) e nos cartões do "Seu painel". Relatórios sai da barra porque, com o Instagram desligado,
  as métricas ficam quase sempre "indisponível". Isso resolve o conflito entre as trilhas (galerias
  queriam Fotos na barra; financeiro queria Pagamentos): Pagamentos chega quase sempre pelo link do
  WhatsApp (`/pagar/<token>`) e pelo cartão do "Seu painel".
- A chave `files` do `PORTAL_NAV` vira `galleries`: os testes que procuram "Arquivos" em breve
  (navegação e cascas) mudam junto, no G10.
- `PORTAL_CAN_OPEN` ganha `galleries` (`galleryPolicy.viewAny`), `contracts` (`isClient &&
  quotePolicy.viewAny`) e `payments` (`allowsGlobally(WebappPermission.FinancePortal)`).

**Painel inicial da agência (modo organizador)**, nesta ordem: Para publicar hoje, Atrasados
(Fase 1), Galerias pedindo ação (Fase 2: escolhas recebidas para entregar, seleções paradas há mais de 7
dias, prazos nos próximos 3 dias), Comercial (Fase 3: aguardando aceite, vencem em 3 dias, aguardando
assinatura, falta a sua assinatura, aceitos sem contrato), Financeiro hoje (Fase 4, só `finance.view`:
vencem hoje, cobranças vencidas). Bloco sem itens não aparece (estado vazio só no bloco das galerias:
"Nenhuma galeria pedindo ação hoje."). O financeiro usa "Vencidos"/"Cobranças vencidas", nunca
"Atrasados", que é dos posts.

**"Seu painel" do portal:** um cartão por pendência, cada fase acrescenta o seu: aprovações (já
existe), "Fotos esperando sua escolha" (Fase 2), "Orçamento ou contrato aguardando você" (Fase 3, só
client_admin), "Você tem N pagamento(s) em aberto" (Fase 4, só client_admin).

### A.19 Componentes de tela compartilhados

| Componente | Onde | Fase | Uso |
|---|---|---|---|
| `PublicShell`, `PublicUnavailable` | `src/components/public/` | 2 (G10) | todas as páginas de token |
| `OtpInput` | `src/components/public/otp-input.tsx` | 3 (C11) | aceite, assinatura (público e portal) |
| `WhatsAppButton`, `CopyButton` | `src/components/ui/` | 2 (G9) | links das três áreas, Pix |
| `MoneyInput` (aceita "1.234,56", mostra o erro de `parseBrlToCents`) | `src/components/ui/money-input.tsx` | 2 (G9) | preço da extra, itens, lançamentos |
| `StatusBadge` (texto + cor, nunca só cor) | `src/components/ui/` (já há `Badge`) | 2 | status das três áreas |
| `ConnectionBoundary` | `src/components/approvals/connection-boundary.tsx` (já existe) | — | toda ação pública e de dinheiro |

Identidade (§33): REC RED só no acento (♥ marcado, ponto [•], valor vencido, semana negativa, foco),
sempre com texto junto; ação principal em tinta (`.btn-primary`); títulos em Inter Tight; rótulos e
códigos em JetBrains Mono (`.eyebrow`); cantos de 6 px; sem sombra. Mobile-first em 390 px, sem rolagem
lateral entre 320 e 390 px, alvos de 44 px.

---

## Parte B. Conflitos entre as trilhas e como ficaram

| # | Tema | Galerias | Comercial | Financeiro | Decisão |
|---|---|---|---|---|---|
| B1 | Catálogo de permissões | `WebappPermission` em `webapp-permission.ts`, tipo `AnyPermission` | `AppPermission` em `app-permission.ts`, tipo `AnyPermission` | `WebappPermission` em `webapp-permission.ts`, tipo `AppPermission = Permission \| WebappPermission` | `WebappPermission` em `src/shared/enums/webapp-permission.ts`, tipo `AnyPermission`; criado no G1 (A.1) |
| B2 | Registro das policies | `POLICIES_BY_TABLE` com `webapp: true` e filtro no teste | `WEBAPP_POLICIES_BY_TABLE` separado | entradas com `model` em `POLICIES_BY_TABLE` + `WEBAPP_MODELS` | `WEBAPP_POLICIES_BY_TABLE` separado, sem `model`; `POLICIES_BY_TABLE` continua espelho do Laravel (A.2) |
| B3 | CHECK que não é de enum | levou tudo para o Zod | vários CHECKs (`id = 1`, partes, parcelas, links, congelamento) | vários CHECKs (status, valores, coerência) | permitido só com registro em `INTEGRITY_CHECKS` (criado no C1); galerias continuam sem (A.3) |
| B4 | Auditoria | `recordActivity` direto | entradas novas em `AUDITABLE_ATTRIBUTES` (quebraria `audit.test.ts`) | `finance_events`, fora do `activity_log` | `WEBAPP_AUDITABLE_ATTRIBUTES` + `auditWebappChange` (G1) para galerias e comercial; financeiro fica em `finance_events` (A.6) |
| B5 | Erros 409/410 | `DomainError` com `status` | cria `ConflictError` e `GoneError` | `DomainError` com `status` | cria `ConflictError` e `GoneError` no G1, no padrão das classes por status de `errors.ts`; o código existente não muda |
| B6 | Numeração | — | `document_sequences(kind, year, last_number)`, check `quote\|contract` | `document_sequences(scope, year, last_value)`, escopos `finance_receivable` e `quote` | `document_sequences(scope, year, last_value, updated_at)`, enum `DocumentSequenceScope` com `quote`, `contract`, `receivable` já na Fase 3 (A.8) |
| B7 | Fuso da agência | fuso do cliente nas datas da galeria | `commercial_settings.timezone` (configurável) | constante `FINANCE_TIMEZONE` | constante única `AGENCY_TIMEZONE = 'America/Recife'`; fuso do cliente para o que o cliente vê/digita; sai a coluna `timezone` (A.8) |
| B8 | Dinheiro | `integer`, `formatBRL` próprio | `bigint`, `commercial/money.ts` com `formatBRL` | `bigint`, `money.ts` com `formatBrl` | `bigint` centavos nas três; `src/shared/rules/money.ts` com `formatBrl` (A.9) |
| B9 | CPF/CNPJ | — | `rules/commercial/br-document.ts` | `rules/br-documents.ts` | `src/shared/rules/br-document.ts` (C0), reaproveitado pela Fase 4 |
| B10 | Upload que não é mídia | — | `POST /api/comercial/aceites/anexo` (10 MB) **dentro** do matcher do proxy (3 MB: cortaria) | `POST /api/financeiro/arquivos/enviar` fora do matcher | uma rota `POST /api/anexos/enviar` fora do matcher, com registro de alvos (A.12) |
| B11 | Caminhos da agência no storage | `agency/marca-dagua/` | `comercial/leads/<ulid>/` | `financeiro/<AAAA>/` | prefixo único `agencia/` (`agencia/marca-dagua`, `agencia/contatos`, `agencia/financeiro`) (A.12) |
| B12 | Guarda do token | hash + cópia cifrada | só hash; lembrete reemite | só hash; um link por envio | só hash é o padrão; galerias ficam com a exceção registrada (A.4) |
| B13 | Cabeçalhos das páginas de token | `no-referrer` e `X-Robots-Tag` no proxy para `/galeria/` | `tokenPageHeaders` no proxy com `Cache-Control: no-store` | só `Metadata.referrer` | `PUBLIC_TOKEN_PREFIXES` + `publicTokenHeaders()` no proxy **e** `publicPageMetadata`; sem `Cache-Control` no proxy (quebraria o cache da mídia da galeria) (A.4) |
| B14 | Código por e-mail | "fora desta fase, depois" | `commercial-otp`, `deriveKey('commercial-otp')` | — | núcleo genérico `email-otp` (C2); tabela por área (A.5) |
| B15 | PDF com a marca | sem PDF (página imprimível) | wrapper dentro de `commercial/documents/` | recibo em PDF fica para depois | wrapper em `src/server/documents/` (C3); HTML do orçamento/contrato fica no módulo comercial (A.7) |
| B16 | Liberação da cobrança | — | Fase 4 **lê** (`listReleasedQuotes`, chave `quote_installment:<ulid>`) | Fase 3 **chama** `createReceivablesFromQuote` dentro do aceite | a Fase 4 acrescenta o gancho `materializeReleasedQuote(tx, quoteId)` nos pontos em que a Fase 3 grava `billing_released_at` e na conversão do contato; `financeiro-diario` é a rede de segurança; idempotência por `finance_entries.quote_installment_id` e `finance_recurrences.quote_id` (únicos parciais) (passo F4-8) |
| B17 | FK `quote_id` no financeiro | — | — | "entra na migration de quem chegar depois" | a Fase 4 vem depois: as FKs `quote_id` e `quote_installment_id` entram na `0010` |
| B18 | Barra inferior do portal | Seu painel, Calendário, Aprovações, Fotos | — | Seu painel, Calendário, Aprovações, Pagamentos | Fotos na barra; Pagamentos e Contratos no menu e no "Seu painel" (A.18; decisão I2) |
| B19 | Posição no menu do painel | Galerias depois de Biblioteca | Comercial depois de Briefings | Financeiro depois de Briefings, antes de Relatórios | Biblioteca → Galerias → … → Briefings → Comercial → Financeiro → Relatórios (A.18) |
| B20 | Posição no menu do portal | Fotos no lugar de Arquivos | Contratos depois de Relatórios | Pagamentos logo depois de Aprovações | Aprovações → Fotos → Pagamentos → Contratos → Relatórios (A.18) |
| B21 | Rotinas com a lista da guarda pendente | não previa | não previa (e `lembrar-comercial` reemite link) | pula (como o despachante) | toda rotina nova pula com a lista pendente ou ilegível (A.11) |
| B22 | Seção da ARQUITETURA | "§35" | "próxima livre" | "a que a integração der" | §35 compartilhada, §36 galerias, §37 comercial, §38 financeiro (Parte 0) |
| B23 | Contagem de tabelas | 33 + 9 = 42 | +15 | "13 tabelas" (contava `document_sequences`) | 42 → 57 → 69 (A.16) |
| B24 | Logger | `pin` | `code`, `token`, `code_hmac`, `token_hash` | nada | `pin`, `encrypted`, `token_hash` (G1); `otp`, `hmac` (C2); OTP nunca na chave `code` (Parte C, item C-1) |
| B25 | Ícone de Contratos | — | `Signature` ("`FileSignature` não existe") | `Wallet` para Pagamentos | `Signature` (Contratos no portal), `Handshake` (Comercial), `Wallet` (Financeiro e Pagamentos), `Images` (Galerias e Fotos). `FileSignature` existe como apelido no 1.84.0, mas não é usado |
| B26 | Cobrança das fotos extras | só "Marcar extras como pagas" | `photosIncluded`/`extraPhotoCents` nos termos | "fica para a pergunta 3" | padrão: a galeria registra; a agência lança a cobrança à mão no financeiro; o pré-preenchimento do pacote vem do contrato (passo C12). Cobrança automática só se a RecJota pedir (decisão I6) |

---

## Parte C. Conferência no código

### C.1 Confirmado (amostra dos nomes e regras citados pelos desenhos)

- **Testes que travam a estrutura:** `policy-coverage.test.ts` (33 tabelas, 26 models exatos, 5 ações);
  `schema.test.ts` (todo CHECK é de enum e está em `ENUM_COLUMNS`; toda FK tem índice simples que começa
  por ela); `audit.test.ts` (`AUDITABLE_ATTRIBUTES` igual ao Laravel); `tables.test.ts`
  (`WEBAPP_ONLY_TABLES = ['push_subscriptions', 'report_requests']`); `erase.test.ts` (lista
  `withoutClientText` no caso "toda rotina agendada do worker está classificada").
- **Autorização e navegação:** `CAN_OPEN` é `Record<AgencyNavKey, …>`; `PORTAL_CAN_OPEN` é `Partial`;
  `portalBottomNav` põe os prontos primeiro; `BOTTOM_NAV_SIZE = 4`; `assertCanOpenAgencyArea`,
  `titleOrHttpInterrupt`, `withPageErrors`, `getShellBranding` existem.
- **Tokens e segredos:** `generateToken` (64 alfanuméricos, `randomInt`), `hashToken` (SHA-256),
  `isWellFormedToken` (`/^[A-Za-z0-9]{16,128}$/`); `encryptSecret`, `decryptSecret`, `safeEqual`,
  `hmacSign`, `hmacVerify`, `deriveKey`, `sha256Hex` em `src/server/lib/crypto.ts`; `signPayload`,
  `verifySignedPayload`, `signedUrl` em `src/server/lib/signed-url.ts`; `getRequestMeta` e
  `clientIpFromHeaders`.
- **Limites:** `RATE_LIMITS`, `throttle`, `reserveRateLimit`, `rateLimitIp` (IPv6 /64); `magicLink` é
  10 por hora por IP.
- **Mídia e storage:** `resolveMediaFile` só confere `mediaAssetPolicy.view` (a brecha que a Fase 2
  fecha existe); `deleteMediaAsset`, `storeUploadedMedia`, `uploadMediaRequest`, `resolveUploadTarget`,
  `createMediaFolder` (com `lockSiblings` e `assertNameFree`), `MEDIA_MAX_INPUT_PIXELS`,
  `MediaReadError`, `UploadWriteError`, `cleanupTemporaryMedia`, `receiveToTemporary`; `getStorage()`
  com `absolutePath`, `stat`, `write`, `moveIn`, `createReadStream`, `delete`, `temporaryPath`,
  `purgeTemporary`, `openForRead`, `remove`, `removeTree`; `fileTypeFromFile` (`file-type` 22.3.0) já é
  usado em `media-tools.ts`.
- **Aprovações, e-mail e notificações:** `revokeValidLinksOfEmail(db, { email, clientIds, now })`
  chamada em `toggle-user-active.ts`, `change-user-role.ts`, `client-membership.ts` e na guarda;
  `openMagicLinkPost`; `whatsAppApprovalUrl`, `rawUrlEncode`, `firstName`; `MailOutbox`
  (`add`, `push` com `{ clientUlid: string }` obrigatório, `job`, `flush`); `define` com `sensitive` e
  `aboutClient`; `publishingManagers`, `activeOwners`, `notifySystemAlert`, `receivesAgencyPush`;
  `NotificationType` em `src/server/db/schema/notifications.ts`.
- **LGPD e guarda:** `EXPORT_SECRET_COLUMNS` contém `token_hash`; `EXPORT_OMITTED_BY_TABLE`;
  `CLIENT_ROWS_LOCK_ORDER` (13 tabelas, constante interna); `ROUTINES_WITH_CLIENT_TEXT`;
  `appendAndWait` e `appendStoredFile` (privados em `lgpd/export.ts`); `clientFolder`,
  `eraseClientFiles`, `sweepOrphanClientFolders`, `clientAuditCondition` (usa
  `properties ->> 'client_id'`); `purgeClientMailJobs`, `purgeClientPushJobs`, `mailJobMentionsClient`;
  `RevokedAccess`, `REVOKED_KINDS`, `mergeRevokedAccess`, `laravelRollbackSql`; `listRevokedAccess`,
  `reapplyRevocations`, `applyRestoreList`, `currentDatabaseIsEmpty`, `restoreListState`.
- **Filas e worker:** filas `publishing`, `metrics`, `mail`, `default`, `push`, `reports`, `system`;
  `QUEUE_CONCURRENCY: Record<QueueName, number>`; `jobIdFor`, `enqueueMany`, `tickPayload`,
  `defineScheduler`, `activeSchedulers`; agendadores atuais (nenhum colide com os novos).
- **PDF:** `getPdfRenderer`/`setPdfRenderer`, `PdfRenderInput { html, footerHtml }`, `PdfRenderError`,
  `PDF_TIMEOUTS`, `PDF_MARGINS`, `REPORT_JOB_PRIORITY`, `escapeHtml`; os três pacotes
  `@fontsource-variable/*` em `dependencies`, com os `.woff2` latin no `node_modules`.
- **Configurações e textos:** `settings.value` é `jsonb`, com unique `(key, client_id)`
  `nullsNotDistinct`; `AGENCY_SETTING_KEYS`, `writeAgencySetting`, `assertKnownSettingKey`;
  `cleanSingleLineText`, `cleanMultilineText`; `buildCsv`, `csvText`; `localInputToUtc` e
  `formatDateTimeIn` (`src/shared/rules/datetime.ts`); `displayTimezone`
  (`src/server/modules/clients/queries.ts`); `toUtc` (`src/server/lib/dates.ts`); `BRAZIL_TIMEZONES`;
  `SITE` com razão social "RecJota Comunicação Ltda." e **sem CNPJ** (`SITE.cnpj = null`): o número
  impresso no material da marca não fecha o dígito verificador e o dono informa o real (decisão C-D16,
  de 2026-12-23, em E.3). A página inicial só mostra a linha "CNPJ …" quando `SITE.cnpj` existir.
- **Versões instaladas:** next 16.4.6, drizzle-orm 0.45.4, zod 4.6.7, bullmq 6.7.10, sharp 0.35.6,
  archiver 8.0.0, file-type 22.3.0, lucide-react 1.84.0 (`Images`, `Handshake`, `Signature`, `Wallet`
  existem).
- **Helpers de teste:** `holdLock`, `waitForLockWaiters`, `sqlState`, `useInlineMail`, `mailsTo`,
  `linkIn`, `captureLogger`, `jpeg`, `jpegWithOrientation`, `readZip`, `encryptForApp`.
- **Domínio do site:** `SITE_HOSTS` (`z.string().default('')`), `siteHosts()` só separa por vírgula,
  `isSiteHost()` tira a porta; o Caddyfile atende só `{$APP_DOMAIN}`; o serviço `caddy` do
  `docker-compose.yml` não recebe `SITE_HOSTS`; o CI valida o Caddyfile com `caddy validate` em
  `.github/workflows/webapp.yml` (na raiz do repositório, fora de `webapp/`); o cookie de sessão não tem
  `domain` (é só do host que o gravou).

### C.2 Corrigido (estava errado ou faltava nos desenhos)

| # | O que os desenhos diziam ou supunham | O que o código mostra | Correção |
|---|---|---|---|
| C-1 | Comercial: "entram as chaves `code`, `token`, `code_hmac` e `token_hash`" no redact; galerias: só `pin` | `isSensitiveKey` compara o fim da chave normalizada; `code` só é redigido quando o texto tem ≥ 32 caracteres (um código de 6 dígitos sairia no log); `token_hash`, `token_encrypted`, `pin_encrypted`, `code_hmac` e `pin` não batem com nenhuma entrada | G1 acrescenta `pin`, `encrypted` (cobre `*_encrypted`) e `token_hash`; C2 acrescenta `otp` e `hmac`; o código nunca vai para o log com a chave `code` |
| C-2 | Comercial e financeiro: vários CHECKs de integridade "no banco" | `schema.test.ts` recusa todo CHECK que não esteja em `ENUM_COLUMNS` | `INTEGRITY_CHECKS` (A.3, B3) |
| C-3 | Comercial: entradas novas em `AUDITABLE_ATTRIBUTES` | `audit.test.ts` exige igualdade com o `$auditable` do Laravel | `WEBAPP_AUDITABLE_ATTRIBUTES` (A.6, B4) |
| C-4 | Três propostas de cobertura de policies | o teste compara os models com a lista exata do Laravel e fixa 33 | `WEBAPP_POLICIES_BY_TABLE` e contagem derivada (A.2) |
| C-5 | Comercial: upload de 10 MB em `/api/comercial/aceites/anexo` | o proxy corta em silêncio todo corpo acima de 3 MB (`proxyClientMaxBodySize`); o matcher só exclui `api/midia/enviar` | `/api/anexos/enviar` fora do matcher (A.12) |
| C-6 | Comercial (nota 27): "`FileSignature` não existe no lucide-react 1.84.0" | existe como apelido (`… as FileSignature`) | sem efeito prático: fica `Signature` |
| C-7 | Galerias e financeiro citam `insertNotification` | existem duas: a de `approvals/notify.ts` é privada; a pública é `src/server/modules/notifications/records.ts` | usar a de `notifications/records.ts` |
| C-8 | Os três acrescentam valores a `NotificationType` | `LARAVEL_NOTIFICATION_CLASSES` é gerado de todos os valores: ganharia classes PHP inexistentes | restringir o mapa à lista do Laravel (G1) |
| C-9 | Financeiro: "13 tabelas" | `document_sequences` nasce na Fase 3 | 12 tabelas na Fase 4; total final 69 (A.16) |
| C-10 | Comercial: `lembrar-comercial` reemite link a cada lembrete | com a lista da guarda pendente, reemitiria link de orçamento aceito depois do ponto | toda rotina nova pula com a lista pendente (A.11) |
| C-11 | Comercial × financeiro: contrato de liberação incompatível (leitura × chamada) | — | gancho + rede de segurança (B16, passo F4-8) |
| C-12 | Comercial: `commercial_settings.timezone`; financeiro: `FINANCE_TIMEZONE` | dois relógios para o mesmo "hoje" da agência | `AGENCY_TIMEZONE` (A.8) |
| C-13 | Galerias: `agency/…`; comercial: `comercial/leads/…`; financeiro: `financeiro/…` | o storage tem `clients/`, `tmp/` e `manutencao/` | prefixo `agencia/` (A.12) |
| C-14 | Galerias: seção "§35" | as três trilhas pediam uma seção | §35 a §38 (Parte 0) |
| C-15 | Domínio do site (pedido do passo S0) | no `src/proxy.ts` o redirecionamento para `/primeiro-acesso` (banco sem usuário) vem **antes** da reescrita do site: num banco vazio o domínio do site mandaria para `/primeiro-acesso` no domínio errado; `siteHosts()` só separa por vírgula, enquanto o Caddy precisa de espaço; nada impede que o domínio do `APP_URL` esteja em `SITE_HOSTS` (laço de redirecionamento) | S0 põe a decisão do site em primeiro lugar, separa por vírgula **ou** espaço, ignora o host do `APP_URL` e filtra o `APP_DOMAIN` no script do Caddy (passo S0) |
| C-16 | Galerias: `extra_price_cents integer` | o comercial e o financeiro usam `bigint` | `bigint` (A.3) |
| C-17 | Comercial: `ConflictError`/`GoneError` "existem em B" | não existem | criadas no G1 (B5) |
| C-18 | Site (`src/shared/site.ts`): `whatsappLink` usa `encodeURIComponent` | o resto usa `rawUrlEncode` | sem efeito para o usuário; o site pode migrar para `whatsAppUrl` no G2 (opcional) |

---

## Parte D. Plano de implementação

**Ordem:** Fase 1 (em andamento) → **S0** (domínio do site) → **Fase 2** → **Fase 3** → **Fase 4**.
Cada passo cabe num agente e tem um papel: **servidor**, **telas**, **docs/e2e** ou **revisão
adversarial** (somente leitura, sondas no scratchpad, relatório de achados). Todo passo termina com as
checagens da Parte 0, regra 5. Uma fase só é dada como pronta quando:

1. todos os passos estão integrados e o CI está verde, inclusive o job `docker` (Caddyfile, logs sem
   segredo, build da imagem);
2. os e2e da fase passam nos projetos de celular (390 px) e desktop, duas vezes seguidas;
3. a migration da fase aplica limpa num banco com dados da fase anterior (factories) e
   `npx drizzle-kit check` não acusa nada;
4. a revisão adversarial não deixou achado de severidade alta aberto, e cada correção veio com teste que
   falha sem ela;
5. ARQUITETURA, MANUAL, DEPLOY, PENDENCIAS e PRODUTO estão atualizados e `tests/unit/docs/*` passa.

### D.1 Passo S0 · Domínio do site (antes da Fase 2)

- **Papel:** servidor e infraestrutura. **Depende de:** Fase 1 integrada `[F1]` (toca `docs/DEPLOY.md`,
  `docs/ARQUITETURA.md` e `playwright.config.ts`). **Migration:** nenhuma.
- **Objetivo:** o Caddy atende também os domínios de `SITE_HOSTS`; nesses domínios o app serve só a
  página inicial e os arquivos estáticos e manda todo o resto (308) para o mesmo caminho no `APP_URL`.
  Assim ninguém faz login em `recjota.com.br/entrar` e fica com o cookie de sessão (que não tem
  `domain`) preso ao domínio errado.

**1. Caddy: lista de domínios sem vírgula.** O Caddy 2.11.9 expande `{$VAR}` no texto do Caddyfile
**antes** de separar os tokens, e recusa endereço com vírgula sem espaço (`a.com,b.com` vira um endereço
só, inválido). `SITE_HOSTS` é separada por vírgula. Solução: um script de entrada no serviço `caddy`,
no molde do `docker/backup.sh` do serviço `backup`, que monta a lista com espaço e sobe o Caddy.

`docker/caddy-start.sh` (novo, montado só leitura):

```sh
#!/bin/sh
# Sobe o Caddy com os domínios do site (SITE_HOSTS) no mesmo bloco do APP_DOMAIN.
# O Caddy expande {$VAR} antes de separar os tokens e recusa "a.com,b.com": aqui a lista vira
# "a.com b.com". Só letras, dígitos, ponto e hífen ficam (qualquer outro caractere separa: vírgula,
# espaço, ponto e vírgula, aspas, chaves), em minúsculas, sem repetir e sem o APP_DOMAIN (endereço
# repetido no Caddyfile é erro). Sem pipefail de propósito: grep sem linha devolve 1.
set -eu
app=$(printf '%s' "${APP_DOMAIN:-}" | tr 'A-Z' 'a-z')
CADDY_SITE_HOSTS=$(printf '%s' "${SITE_HOSTS:-}" | tr 'A-Z' 'a-z' | tr -cs 'a-z0-9.-' '\n' \
  | grep -vxF -e '' -e "$app" | sort -u | tr '\n' ' ')
export CADDY_SITE_HOSTS
case "${1:-run}" in
  run) exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  validate) exec caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  adapt) exec caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile ;;
  *) echo "uso: caddy-start.sh [run|validate|adapt]" >&2; exit 2 ;;
esac
```

- `docker/Caddyfile`: a linha do site passa a `{$APP_DOMAIN} {$CADDY_SITE_HOSTS} {`, com comentário
  explicando a expansão e o script. Com `SITE_HOSTS` vazio a variável expande para nada e o bloco fica
  como hoje. Os domínios do site herdam tudo do bloco: logs sem segredo, prazos, página 503, `encode`,
  certificado automático (um por domínio; o DNS de cada um precisa apontar para a VPS antes).
- `docker-compose.yml`, serviço `caddy`: `entrypoint: ["/bin/sh", "/usr/local/bin/caddy-start.sh"]`,
  `command: ["run"]`, `SITE_HOSTS: "${SITE_HOSTS:-}"` no `environment` e o volume
  `./docker/caddy-start.sh:/usr/local/bin/caddy-start.sh:ro`. A imagem continua `caddy:2.11.9` (o
  `CMD` oficial é o mesmo `caddy run --config /etc/caddy/Caddyfile --adapter caddyfile`; o `sh` do
  Alpine tem `tr -c -s`, `grep -F -x -v` e `sort -u`).
- **Recarga:** depois de mudar `SITE_HOSTS` no `.env`, recriar com `docker compose up -d caddy web`
  (o `web` também lê `SITE_HOSTS`). Nunca `docker compose exec caddy caddy reload`: o processo do
  `exec` não tem a variável montada pelo script e o Caddy perderia os domínios do site. Para conferir:
  `docker compose run --rm --no-deps caddy adapt`, procurando os domínios no `"host"`.
- **CI** (`.github/workflows/webapp.yml`, passo "Caddyfile válido e logs do Caddy sem segredos"): além
  do `caddy validate` de hoje, roda o script com
  `SITE_HOSTS='exemplo.com.br, WWW.exemplo.com.br,app.exemplo.com.br,,'` e
  `APP_DOMAIN=app.exemplo.com.br` em `validate` e em `adapt`, e confere com `node -e` que a lista
  `host` da rota é exatamente `["app.exemplo.com.br","exemplo.com.br","www.exemplo.com.br"]`; e com
  `SITE_HOSTS` vazio, `["app.exemplo.com.br"]`. `scripts/check-caddy-logs.sh` passa a subir o
  container pelo script (`--entrypoint /bin/sh … caddy-start.sh run`), para o teste de log cobrir a
  entrada de verdade.

**2. App: só a página inicial no domínio do site.**

- `src/shared/rules/site-host.ts` (novo, puro):
  - `parseSiteHosts(raw)` com a mesma regra do script (separa em qualquer caractere fora de
    `[a-z0-9.-]`, minúsculas, sem repetir). Hoje `siteHosts()` só separa por vírgula: "a.com b.com"
    viraria um host só no app e dois no Caddy.
  - `SITE_ASSET_PATHS = ['/robots.txt', '/sitemap.xml', '/manifest.webmanifest', '/sw.js',
    '/favicon.ico']` e o prefixo `/icons/`. O layout raiz registra o service worker e liga o manifesto
    em toda página, inclusive `/site`, então os dois precisam responder no domínio do site.
    `/_next/static` e `/_next/image` já ficam fora do matcher do proxy.
  - `siteRequestAction(pathname)` → `'home'` (`/`), `'canonical-home'` (`/site`: 308 para `/` no
    mesmo domínio), `'asset'` (lista acima) ou `'redirect'` (todo o resto: `/entrar`, `/painel`,
    `/portal`, `/aprovar/…`, `/galeria/…`, `/api/…`, `/m/…`).
- `src/server/lib/site-host.ts`: `siteHosts()` passa a usar `parseSiteHosts`; `isSiteHost(host, hosts,
  appHost)` devolve `false` quando o host é o do `APP_URL` (protege contra laço se alguém puser o
  domínio do painel em `SITE_HOSTS`); `siteRedirectUrl(pathname, search)` = `new URL(pathname + search,
  getEnv().APP_URL)`.
- `src/proxy.ts`: a decisão do domínio do site vem **logo depois** de calcular nonce e CSP e **antes** do
  redirecionamento para `/primeiro-acesso` (hoje vem depois: num banco vazio, a raiz do site ia para
  `/primeiro-acesso` no domínio errado).
  - `home` → reescreve para `/site` (como hoje), com os cabeçalhos de segurança;
  - `asset` → `NextResponse.next` com os cabeçalhos de segurança, sem renovar sessão;
  - `canonical-home` → 308 para `/` no mesmo domínio;
  - `redirect` → **308** para `siteRedirectUrl(...)` (preserva método e corpo; a query vai junto),
    com `Cache-Control: no-store` (uma mudança de `SITE_HOSTS` passa a valer na hora) e os cabeçalhos
    de segurança;
  - nenhum `Set-Cookie` sai no domínio do site (a renovação da sessão nunca roda lá).
  - Observação: o matcher pula as requisições de prefetch (`missing`); um prefetch no domínio do site
    não passa pelo redirecionamento, mas também não grava cookie, e o envio do formulário (Server Action,
    sem cabeçalho de prefetch) passa e recebe o 308 para outra origem.

**3. Testes.**

| Teste | Casos |
|---|---|
| `tests/unit/site/site.test.ts` | `parseSiteHosts` com vírgula, espaço, ponto e vírgula, maiúsculas, repetidos e vazio; tabela de `siteRequestAction` (todos os caminhos citados); `isSiteHost` com porta e com o host do `APP_URL` na lista |
| `tests/integration/shell/proxy.test.ts` (bloco "domínio do site", com `vi.stubEnv('SITE_HOSTS', …)` + `resetEnvCache()`) | `/` reescrito para `/site` **com a tabela de usuários vazia** (sem 302 para `/primeiro-acesso`); `GET /entrar?voltar=%2Fpainel` → 308 com `Location: <APP_URL>/entrar?voltar=%2Fpainel`, `Cache-Control: no-store`, CSP e sem `Set-Cookie`; `POST /entrar` → 308; `/site` → 308 para `/`; `/sw.js`, `/manifest.webmanifest`, `/icons/icon-192.png`, `/robots.txt` passam; requisição com cookie de sessão no domínio do site não regrava o cookie; o host do `APP_URL` segue o fluxo normal mesmo se estiver na lista |
| `tests/e2e/site-dominio.spec.ts` (o servidor do e2e sobe com `SITE_HOSTS=127.0.0.1`; o `APP_URL` é `http://localhost:<porta>`) | `http://127.0.0.1:<porta>/` mostra a página inicial; "Área do cliente" leva a `http://localhost:<porta>/entrar`; abrir `http://127.0.0.1:<porta>/entrar` termina em `http://localhost:<porta>/entrar`; depois do login, `context.cookies('http://127.0.0.1:<porta>')` não tem o cookie de sessão; ícone e manifesto respondem 200; celular e desktop |
| `tests/unit/docs/implantacao-manual.test.ts` | o `caddy` usa o script (entrypoint e volume), só o `caddy` publica portas, o DEPLOY manda recriar `caddy web` depois de mudar `SITE_HOSTS` e não cita `caddy reload` |
| `tests/unit/lib/proxy-matcher.test.ts` | sem mudança |

**4. Docs.** DEPLOY (variável `SITE_HOSTS`: vírgula ou espaço, DNS antes, um certificado por domínio,
recriar `caddy web`, como conferir) e ARQUITETURA §33 ("Domínio do site": o Caddy atende os dois, o
proxy decide antes do primeiro acesso, só `/` e estáticos, resto 308 sem cookie, `www` não redireciona
para o domínio sem `www`, decisão I3).

**Pronto quando:** o passo do CI confere a lista de hosts nos dois cenários; testes unitários, de
integração e o e2e passam; `docker compose config` valida; a página inicial abre nos dois domínios de
`SITE_HOSTS` num ensaio com DNS de teste (DEPLOY).

### D.2 Fase 2 · Galerias (migration `0008_galerias.sql`, ARQUITETURA §35 e §36)

Desenho detalhado: Parte F. Os passos abaixo substituem o §11 do desenho.

**G1 · Base compartilhada, dados e autorização** — servidor.
- **Entrega (compartilhado):** `WebappPermission` + `AnyPermission` (A.1); `WEBAPP_POLICIES_BY_TABLE` e o
  teste de cobertura novo (A.2); `ConflictError` e `GoneError`; `src/server/audit/webapp.ts` com
  `WEBAPP_AUDITABLE_ATTRIBUTES.Gallery`; `pin`, `encrypted` e `token_hash` em `SENSITIVE_KEYS`;
  `LARAVEL_NOTIFICATION_TYPES` restringindo `LARAVEL_NOTIFICATION_CLASSES`.
- **Entrega (galerias):** os enums `gallery-*`; o schema das 9 tabelas (`galleries.ts`, relações, export
  em `index.ts`), com dinheiro em `bigint`; `MorphType.Gallery`; `NotificationType`
  `GallerySelectionSubmitted` e `GalleryDeadlinePassed`; as 6 policies e os registros; os 3 itens em
  `TABLES_WITHOUT_POLICY`; a migration `0008_galerias.sql` gerada, com o trigger
  `gallery_submissions_immutable` acrescentado no fim; fábricas.
- **Arquivos:** `src/shared/enums/{webapp-permission,gallery-*}.ts`, `src/shared/enums/index.ts`,
  `src/server/authz/{permissions,policy}.ts`, `src/server/authz/policies/{gallery,gallery-item,
  gallery-reviewer,gallery-comment,gallery-submission,gallery-download,index,records}.ts`,
  `src/server/lib/errors.ts`, `src/server/audit/webapp.ts`, `src/server/lib/logger.ts`,
  `src/server/db/schema/{galleries,index,relations,morph,notifications}.ts`, `drizzle/0008_galerias.sql`
  + `drizzle/meta/*`, `tests/unit/enums/webapp-permission.test.ts`,
  `tests/unit/authz/policy-coverage.test.ts`, `tests/unit/audit/webapp-audit.test.ts`,
  `tests/unit/lib/logger.test.ts`, `tests/integration/db/schema.test.ts`, `tests/unit/import/tables.test.ts`,
  `tests/helpers/factories.ts`, `tests/integration/db/factories.test.ts`,
  `tests/integration/galleries/submission-trigger.test.ts`.
- **Depende de:** nada para o código; a migration é gerada por último, depois do journal da Fase 1.
- **Pronto quando:** `permission.test.ts`, `parity.test.ts` e `audit.test.ts` passam **sem mudança**;
  `EXPECTED_TABLES` com 42; o trigger recusa `UPDATE` em `items` e aceita `extras_paid_*`.

**G2 · Regras puras e schemas** — servidor.
- **Entrega (compartilhado):** `src/shared/rules/{money,whatsapp,reminders,agency-time}.ts`,
  `src/shared/public-links.ts`, `canonicalJson` em `src/shared/rules/evidence.ts`; `rawUrlEncode`
  movido para `whatsapp.ts` com reexport em `approvals.ts`.
- **Entrega (galerias):** §5.4 do desenho (`extrasOf`, `releaseCheck`, `galleryTimeState`,
  `nextReminderStage` sobre `dueReminderStage`, `watermarkHash`, `matchFinal`, `parsePastedSelection`,
  `zipEntryName`, `whatsAppGalleryText`…), Zod em `src/shared/schemas/galleries.ts`, tipos de tela e
  `GALLERY_ROUTES` em `src/shared/galleries-view.ts`, `GALLERY_MESSAGES`.
- **Testes:** `tests/unit/rules/{money,whatsapp,reminders,agency-time,evidence,public-links}.test.ts`,
  `tests/unit/galleries/*`. **Depende de:** G1.

**G3 · Provas e marca d'água** `[F1]` — servidor.
- **Entrega:** `watermark.ts`, `proofs.ts`, filas `galleries` e `deliveries` (com `QUEUE_CONCURRENCY` em
  `src/worker/main.ts`), job `generate-gallery-proof`, marca padrão e logo (em
  `agencia/marca-dagua/<sha256>.webp`), rota de prévia.
- **Arquivos e testes:** os do G3 do desenho (Parte F, §11 original), mais `tests/integration/galleries/proofs.test.ts`.
- **Depende de:** G2 e Fase 1 integrada.

**G4 · Casos de uso da agência** — servidor. Criar (com `insertFolderInTx` extraído de
`media/actions/folders.ts`), configurar com `lock_version`, itens (`?galeria=` e da biblioteca),
pessoas, links, PIN, publicar, encerrar, reativar, excluir; transição; consultas; guardas de mídia
(`resolveMediaFile` e `deleteMediaAsset`); e-mail de convite. Testes `agency`, `tenancy`, `media-guard`.
**Depende de:** G3.

**G5 · Link público, acesso e seleção** — servidor.
- **Entrega (compartilhado):** `src/server/modules/public-links/` (`issuePublicToken`,
  `parsePublicToken`, `publicLinkUrl`, `recordPublicOpen`), `src/server/lib/evidence.ts`
  (`requestEvidence`, `dbClock`), `publicTokenHeaders()` + opção `frameAncestors` em
  `security-headers.ts`, aplicação em `src/proxy.ts` para `PUBLIC_TOKEN_PREFIXES`, regex do Caddy com
  `galeria` e o caso em `scripts/check-caddy-logs.sh`.
- **Entrega (galerias):** `resolveGalleryLink`, cookie de sessão, `entrarNaGaleria`, PIN com trava,
  ♥, sugestões, comentários, envio com comprovante, abertura; `RATE_LIMITS` da galeria; rotas de mídia
  pública e de itens.
- **Testes:** `access-pin`, `selection-race`, `submission`; `tests/integration/shell/proxy.test.ts`
  (cabeçalhos dos prefixos); `tests/unit/lib/security-headers.test.ts`. **Depende de:** G4.

**G6 · Revisão, liberação e entrega** — servidor. Reabrir, registrar pela agência, extras pagas,
liberar, editadas e link externo, downloads, `src/server/lib/zip-stream.ts` (extraído de
`lgpd/export.ts`), job `build-gallery-zip`, CSV, Lightroom, comprovante, ramo em
`retry-failed-job.ts`, e-mails. Testes `release`, `zip` (e os da LGPD como rede da extração).
**Depende de:** G5.

**G7 · Rotinas, avisos e operação** `[F1]` — servidor. `gallery-routines` e `gallery-cleanup` (pulam com a
lista da guarda pendente), agendadores, notificações e push, e-mails de lembrete e expiração, Saúde
(Galerias, Espaço em disco), alerta `espaco_em_disco`, classificação em `withoutClientText`.
**Depende de:** G6 e Fase 1.

**G8 · LGPD, guarda e revogação** — servidor.
- **Entrega (compartilhado):** `src/server/modules/public-links/revoke.ts`
  (`revokePublicLinksOfEmail`) e a troca das chamadas nos três casos de uso de usuários.
- **Entrega (galerias):** exportação, exclusão (ordem das travas de A.14), guarda (`galleryLinks`,
  `closedGalleries`), `revokeGalleryLinksOfEmail`, `currentDatabaseIsEmpty`.
- **Testes:** `tests/integration/lgpd/*`, `erase-lock-order` (exclusão × enviar escolha),
  `tests/integration/galleries/restore-guard.test.ts`, os testes de usuários que já cobrem a revogação.
- **Depende de:** G6 (em paralelo com G7).

**G9 · Telas do painel** `[F1]` — telas. Lista, nova, detalhe com abas, comprovante, Configurações ›
Galerias, seção na página do cliente, `AGENCY_NAV` (Galerias depois de Biblioteca), ícone `Images`,
bloco do painel inicial; componentes compartilhados `WhatsAppButton`, `CopyButton`, `MoneyInput`.
**Depende de:** G4 e G6 (G7 para o bloco do painel).

**G10 · Telas públicas e portal** `[F1]` — telas. Componentes compartilhados `PublicShell`,
`PublicUnavailable` e `publicPageMetadata`; `/galeria/[token]` inteira; `/portal/galerias/**`;
`PORTAL_NAV` (`files` → `galleries`, "Fotos") e `PORTAL_CAN_OPEN.galleries`; cartão "Fotos esperando sua
escolha" no "Seu painel"; testes de navegação e cascas que citavam "Arquivos". **Depende de:** G5, G6.

**G11 · E2E** — docs/e2e. `galerias-agencia`, `galeria-cliente`, `galeria-portal`, acréscimos em
`cache-cabecalhos.spec.ts` (§10 do desenho). **Depende de:** G9, G10.

**G12 · Documentação** — docs. ARQUITETURA §35 (as peças compartilhadas criadas nesta fase: A.1 a A.4,
A.6 em parte, A.9 a A.12, A.13) e §36 (galerias), §6, §7, §10, §29, §30, §32 e "Dependências" (nenhuma
nova); MANUAL ("Galerias", rótulos exatos); DEPLOY (regex do Caddy, disco, retenção, guarda); PENDENCIAS
(o "Depois" do desenho); PRODUTO (Fase 2 feita); `tests/unit/docs/*`. **Depende de:** G11.

**G13 · Revisão adversarial** — revisão (somente leitura, sondas em
`/tmp/.../scratchpad/`). Roteiro mínimo: ULIDs cruzados entre clientes e entre galerias do mesmo
cliente (403 no painel/portal, 404 no público); cookie da pessoa A com item da galeria B; original antes
da liberação (mutação: tirar a guarda de `resolveMediaFile` tem de quebrar teste); força bruta do PIN em
paralelo; corridas (♥ × envio, dois envios, liberar × .zip, exclusão LGPD × envio); token, PIN e cookie
fora dos logs (`captureLogger`) e do Caddy; cabeçalhos dos prefixos; 320/390 px, foco, contraste, textos
(o que aconteceu + o que fazer), estados vazios. Saída: lista de achados com severidade e prova.
**Depende de:** G12.

**G14 · Correções da revisão** — servidor ou telas, conforme os achados; cada correção com teste que
falha sem ela; checagens completas. **Depende de:** G13.

```
G1 ── G2 ── G3[F1] ── G4 ── G5 ── G6 ─┬─ G7[F1] ─┐
                                      ├─ G8 ─────┤
                                      ├─ G9[F1] ─┼─ G11 ── G12 ── G13 ── G14
                                      └─ G10[F1] ┘
```

### D.3 Fase 3 · Comercial (migration `0009_comercial.sql`, ARQUITETURA §37)

Desenho detalhado: Parte G. Os passos abaixo substituem o §11 do desenho.

**C0 · Regras puras, enums e permissões** — servidor.
- **Entrega (compartilhado):** `src/shared/rules/br-document.ts` (CPF e CNPJ, inclusive alfanumérico),
  `src/shared/rules/document-number.ts`, acréscimos a `money.ts` (`parseQuantityMilli`,
  `applyBpsHalfUp`, `percentToBps`), `chainHash`/`verifyChain`/`maskEmail`/`maskDocument` em
  `evidence.ts`, enum `DocumentSequenceScope` (`quote`, `contract`, `receivable`).
- **Entrega (comercial):** os enums do desenho; as entradas `commercial.*`, `contracts.sign_for_agency`
  e `commercial.portal` no `WebappPermission`; regras em `src/shared/rules/commercial/` (`totals`,
  `payment-plan`, `validity` com `AGENCY_TIMEZONE`, `quote-blockers`, `contract-terms`,
  `contract-clauses`, `license`, `whatsapp` de orçamento e contrato, `messages`); Zod em
  `src/shared/schemas/commercial.ts`; `src/shared/commercial-view.ts`.
- **Testes:** os unitários do §10 do desenho, `webapp-permission.test.ts` atualizado.
- **Depende de:** Fase 2 integrada.

**C1 · Schema, triggers, policies e `INTEGRITY_CHECKS`** — servidor.
- **Entrega (compartilhado):** `document_sequences`; funções SQL `recjota_forbid_update()` e
  `recjota_forbid_delete()`; `INTEGRITY_CHECKS` em `schema.test.ts` (A.3); `otpChallengeColumns()` em
  `_helpers.ts`.
- **Entrega (comercial):** as 15 tabelas (`commercial.ts`), relações, triggers (cópia do
  `posts_bump_lock_version` para as tabelas com `lock_version`, guardas de versão congelada, itens,
  parcelas, aceite, signatários, eventos); `MorphType` (`quote`, `contract`, `commercial_lead`,
  `service_catalog_item`, `commercial_settings`); `WEBAPP_AUDITABLE_ATTRIBUTES` (5 entradas);
  `NotificationType` (9 tipos); policies e registros (9 em `WEBAPP_POLICIES_BY_TABLE`, 6 sem policy);
  `WEBAPP_ONLY_TABLES`; fábricas; migration `0009_comercial.sql` gerada com os triggers no fim.
- **Testes:** `immutability.test.ts`, cada CHECK de integridade violado por SQL direto,
  `policy-coverage` (57), schema, import.
- **Depende de:** C0.

**C2 · Núcleo de prova compartilhado** — servidor.
- **Entrega (compartilhado):** `src/server/lib/document-sequences.ts`; `src/server/auth/email-otp.ts`;
  template `email-otp`; limites `otp*`; `otp` e `hmac` em `SENSITIVE_KEYS`; `PUBLIC_TOKEN_PREFIXES` +=
  `/orcamento/`, `/contrato/`, `/verificar/`; regex do Caddy e casos em `check-caddy-logs.sh`.
- **Entrega (comercial):** `numbering` (chama o compartilhado), `events.ts` (cadeia), `links.ts` (sobre
  `public-links`), `otp.ts` (desafios da tabela comercial), `settings.ts` (`ensureCommercialSettings`),
  `records.ts`, limites `commercial*`.
- **Testes:** `numbering` (20 envios simultâneos sem buraco; rollback não gasta; piso; virada de ano em
  Recife), `links`, `rate-limits`, `email-otp.test.ts` (unitário e integração: contagem confirmada no
  erro, bloqueio, validade, reenvio).
- **Depende de:** C1.

**C3 · Documento com a marca e anexos** — servidor.
- **Entrega (compartilhado):** `src/server/documents/` (`fonts`, `brand-document`, `brand-footer`,
  `render`); `src/server/lib/attachments.ts` + `src/app/api/anexos/enviar/route.ts` (alvo
  `quote_acceptance`) + entrega; literal do matcher do proxy e `proxy-matcher.test.ts`.
- **Entrega (comercial):** `commercial/documents/{quote-html,contract-html,evidence-html}.ts`
  (fragmentos puros com `escapeHtml`).
- **Testes:** `quote-html.test.ts` (escape, bytes estáveis, sem URL externa); um teste com o Chromium de
  verdade (texto extraído com "ORÇAMENTO 2026/112", "Escopo e valores", "Condições", "Nome, cargo e data",
  "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR"; `blockedRequests` vazio; fonte "Inter Tight" no PDF);
  `attachments.test.ts` (autoriza antes de ler, 413 sem ler, MIME falso 415, fora do matcher).
- **Depende de:** C2.

**C4 · Configuração, catálogo e contatos** — servidor. Ações, consultas e form-actions;
`insertClientRow` extraído de `src/server/modules/clients/actions/create-client.ts` sem mudar o
comportamento; `convertLeadToClient`; `eraseLead` (purga por ULID na fila, `agencia/contatos/<ulid>`).
Testes `leads`, `settings`, `catalog`. **Depende de:** C2 (pode correr em paralelo com C3).

**C5 · Orçamento** — servidor. Rascunho, bloqueios, envio (número por último), revisão, cancelamento,
links, aceite informado (anexo pelo C3), job `render-commercial-pdf` (`quote_version`), templates,
ramo em `retry-failed-job.ts`, route handlers de PDF da agência. Testes `drafts`, `send`.
**Depende de:** C3 (C4 para contato).

**C6 · Aceite público e portal** — servidor. `openQuoteLink`, código, confirmação (`applyAcceptance`),
recusa, ajuste, renovação, aceite no portal, job do comprovante, notificações e push. Testes
`acceptance`, `acceptance-races`, `tenancy`. **Depende de:** C5.

**C7a · Contrato: rascunho e envio** — servidor. Termos, cláusulas `contrato-v1`, criar, salvar,
enviar, corrigir, cancelar, signatários. Testes `contracts` (parte de rascunho e envio).
**Depende de:** C5.

**C7b · Assinatura, PDF final e verificação** — servidor. Código da agência e público, conclusão,
`billing_released_at`, `contract_final` com página de evidências, `verifyDocument`, `billing.ts`
(API de leitura e `activeCommercialTermsOfClient`). Testes `contracts`, `contract-races`, `finalize`.
**Depende de:** C6 e C7a.

**C8 · Rotinas e Saúde** `[F1]` — servidor. `expirar-orcamentos`, `lembrar-comercial` (pulam com a lista
pendente; o lembrete reemite link), limpeza de desafios no `limpar-logs`, classificação em
`withoutClientText`, linha "Documentos comerciais". Testes `routines`. **Depende de:** C7b.

**C9 · LGPD, restauração, usuários e importador** — servidor. Exportação e exclusão (A.14, com
`quotes, contracts` na ordem), aviso na tela LGPD do cliente, seção `sequences` da lista e seção
`commercial`, revogação de todos os links no after-restore, `revokeCommercialLinksOfEmail` no agregador,
`currentDatabaseIsEmpty`, teste do importador. Testes `lgpd`, `restore-guard-commercial`,
`import/commercial-guard`. **Depende de:** C7b (em paralelo com C8).

**C10a · Telas do painel I** `[F1]` — telas. `AGENCY_NAV` (Comercial depois de Briefings, ícone
`Handshake`), `CAN_OPEN.commercial`, hub com abas, catálogo, contatos e conversão,
Configurações › Comercial, seção "Comercial" na página do cliente. **Depende de:** C4.

**C10b · Telas do painel II** — telas. Editor (totais ao vivo, plano, condições), revisar e enviar,
detalhe (versões, links, trilha com "Trilha íntegra", WhatsApp), contrato (campos, avisos, assinar pela
RecJota). **Depende de:** C7b, C10a.

**C11 · Público e portal** — telas. `/orcamento/[token]`, `/contrato/[token]`, `/verificar` (hash no
navegador), `OtpInput`, `PORTAL_NAV.contracts` (ícone `Signature`) e `PORTAL_CAN_OPEN.contracts`,
`/portal/contratos/**`, cartão "Orçamento ou contrato aguardando você". Teste `pages`.
**Depende de:** C6, C7b, C10b (componente do documento).

**C12 · Painel inicial e integração com as galerias** `[F1]` — telas e servidor. Bloco "Comercial" no
painel inicial; na "Nova galeria", quando o cliente tem contrato assinado com `photosIncluded`, o
formulário oferece "Usar o combinado do contrato: 25 fotos, R$ 40,00 a extra" (lido de
`activeCommercialTermsOfClient`), sem travar a edição. Testes de página e um de integração.
**Depende de:** C11.

**C13 · E2E** — docs/e2e. `comercial-orcamento`, `comercial-aceite`, `comercial-contrato`,
`comercial-portal`, acréscimo em `cache-cabecalhos.spec.ts`, helper `hmacOtpForApp`. **Depende de:** C12.

**C14 · Documentação** — docs. §35 (OTP, documento e PDF, numeração, anexos, `INTEGRITY_CHECKS`,
triggers genéricos), §37, MANUAL, DEPLOY (NTP com `timedatectl`, SPF/DKIM do e-mail do código),
PENDENCIAS, PRODUTO, `tests/unit/docs/*`. **Depende de:** C13.

**C15 · Revisão adversarial** — revisão. Roteiro: ULIDs cruzados (orçamento, contrato, PDF, anexo); link
de A abrindo B; força bruta de código (por link, e-mail e IP); contagem de tentativas em paralelo;
corridas (aceite × versão nova, aceite × expiração às 23:59:59, aceite × cancelamento, aceite × exclusão
LGPD, duas assinaturas finais); trigger burlado por SQL; XSS no documento e no PDF; clickjacking e
Referer; código e token fora do log, do Redis depois do envio e da exportação; upload com MIME falso;
enumeração do `/verificar`; textos jurídicos sem "cartório" nem a Lei 14.063 como base.
**Depende de:** C14.

**C16 · Correções da revisão.** **Depende de:** C15.

```
C0 ── C1 ── C2 ─┬─ C3 ── C5 ─┬─ C6 ──┐
                │            └─ C7a ─┴─ C7b ─┬─ C8[F1] ─┐
                └─ C4 ─ C10a[F1]             ├─ C9 ─────┤
                                             └─ C10b ── C11 ── C12[F1] ── C13 ── C14 ── C15 ── C16
```

### D.4 Fase 4 · Financeiro (migration `0010_financeiro.sql`, ARQUITETURA §38)

Desenho detalhado: Parte H. Os passos abaixo substituem o §11 do desenho.

**F4-1 · Regras puras** — servidor. `splitCents`, `splitWithDownPayment`, `formatCentsCsv` em
`money.ts`; `src/shared/rules/{finance,finance-cashflow,pix-brcode}.ts` (com `agencyToday` e
`dueReminderStage`); enums `finance-*`; Zod; `src/shared/finance-view.ts`; entradas `finance.*` no
`WebappPermission`. Testes `tests/unit/finance/*` (vetores de CRC `29B1`, `1D3D` e `E08F`).
**Depende de:** Fase 3 integrada.

**F4-2 · Banco e autorização** — servidor. As 12 tabelas, com as FKs `quote_id` (orçamento) e
`quote_installment_id` (parcela) e os índices únicos parciais de idempotência; triggers (`lock_version`,
`finance_payments_guard`, `finance_events` com `recjota_forbid_update`/`recjota_forbid_delete`);
CHECKs em `INTEGRITY_CHECKS`; 10 policies em `WEBAPP_POLICIES_BY_TABLE` e 2 sem policy;
`settingPolicy.manageFinance` (`billing.manage`); `NotificationType` (3 tipos); fábricas
(`tests/helpers/finance.ts` chama `ensureFinanceDefaults`); migration `0010_financeiro.sql`. Testes de
schema (69 tabelas), cobertura, importador, `tests/integration/finance/schema.test.ts`.
**Depende de:** F4-1.

**F4-3 · Núcleo** — servidor. Registros, eventos, `ensureFinanceDefaults`, configurações (Pix com senha,
imposto, lembretes), contas, categorias, perfil, títulos (único e plano; código por
`nextDocumentNumber(tx, 'receivable')`), recebimentos e estornos, notas. Testes `entries`, `payments`,
`invoices`, `races`, `tenancy`, `settings`. **Depende de:** F4-2.

**F4-4 · Arquivos** — servidor. Alvos `finance_entry` e `finance_invoice` no registro de anexos (A.12),
caminhos por direção (`clients/<id>/financeiro/…` e `agencia/financeiro/<AAAA>/…`), entrega, remoção.
Testes `files`. **Depende de:** F4-3.

**F4-5 · Fee e rotina diária** `[F1]` — servidor. Fees, valores, reajuste, gerador, avisos, conferência,
batimento `financeiro`, agendador `financeiro-diario` (pula com a lista pendente), CLI `finance:daily` e
`finance:check`. Testes `recurrences`, `tests/unit/jobs/*`. **Depende de:** F4-3 e Fase 1.

**F4-6 · Cobrança** — servidor. Links (`public-links`), `openChargeLink`, "Já paguei", QR (`uqr@0.1.3`,
registrado na ARQUITETURA §14), WhatsApp, e-mail manual, régua `lembrar-cobrancas`, descarte no
`processSendMail`, templates, limites, chaves `brcode`, `pixKey` e `boletoLine` no `SENSITIVE_KEYS` do logger; `PUBLIC_TOKEN_PREFIXES` += `/pagar/`, regex do Caddy e caso no
script. A conferência do recebedor na página `/pagar/<token>` usa o CNPJ de Configurações → Comercial
(`commercial_settings.contractor_document`) e só aparece quando cadastrado e válido
(`agencyReceiverDocument`; H.2.5; nunca `SITE.cnpj`, decisão C-D16). Testes `charge-link`, `reminders`, `payer`. **Depende de:** F4-3, F4-5.

**F4-7 · Consultas e exportação** — servidor. Resumo, listas, saldos, fluxo, margem, sem nota, portal,
CSV (`/api/financeiro/exportar`), CLI `finance:export`. Testes `queries`, `cashflow`, `margin`, `export`.
**Depende de:** F4-3, F4-5.

**F4-8 · Integração com o comercial** — servidor.
- `materializeReleasedQuote(tx, quoteId)` em `src/server/modules/finance/from-quote.ts`: com o orçamento
  liberado (`billing_released_at` preenchido) e com cliente, cria os títulos das parcelas da versão
  aceita com vencimento resolvido (`resolveInstallmentDueDate`) e o fee mensal (`finance_recurrences`
  com `quote_id`), de forma idempotente pelos únicos parciais. Parcela `on_delivery` não vira título:
  aparece em "A receber" › "Parcelas aguardando data", com **Definir vencimento**.
- O gancho entra, na mesma transação e depois das travas do orçamento, em três pontos da Fase 3:
  `applyAcceptance` (quando `contract_required` é falso), `confirmSignature` (última assinatura) e
  `convertLeadToClient` (orçamento de contato liberado antes de ter cliente).
- Rede de segurança no `financeiro-diario`: orçamentos liberados, com cliente e sem título materializado.
- **Testes:** idempotência (chamar duas vezes), aceite × materialização × exclusão LGPD sem `40P01`,
  conversão de contato, `on_delivery`, soma das parcelas igual ao total, fee a partir do início do
  contrato. **Depende de:** F4-5, F4-7.

**F4-9 · LGPD, guarda e Saúde** `[F1]` — servidor. `detachClientFinance`, ordem das travas (A.14),
exportação, `financeChargeLinks` e seção `finance` na guarda (a seção `sequences` já existe), recusa do
`laravel-rollback`, linha "Rotina do financeiro". Testes `lgpd`, `cli`, `system`.
**Depende de:** F4-4, F4-6, F4-7.

**F4-10 · Telas do painel (operação)** — telas. `AGENCY_NAV` (Financeiro depois de Comercial, ícone
`Wallet`), `CAN_OPEN.finance`, Resumo, A receber (com "Parcelas aguardando data"), A pagar, detalhe,
formulários, folha Cobrar, recebimento, nota, envio de arquivo, Configurações. Teste `pages`.
**Depende de:** F4-4, F4-6, F4-7, F4-8.

**F4-11 · Telas do painel (gestão)** `[F1]` — telas. Fee mensal, Fluxo, Margem, Notas, Exportar, seção do
cliente, bloco "Financeiro hoje" no painel inicial. **Depende de:** F4-10.

**F4-12 · Portal e página pública** — telas. `/portal/pagamentos/**`, `/pagar/[token]` (+ arquivo e
not-found) com `PublicShell`, `PixBlock` (copiar + QR em SVG), `PORTAL_NAV.payments` e
`PORTAL_CAN_OPEN.payments`, cartão no "Seu painel". **Depende de:** F4-6, F4-10.

**F4-13 · E2E** — docs/e2e. `financeiro`, `cobranca-publica`, `portal-pagamentos`. **Depende de:** F4-11,
F4-12.

**F4-14 · Documentação** — docs. §35 (o que a Fase 4 acrescenta às peças), §38, §5.1, §6, §10, §14
(`uqr`), §30, §32; MANUAL; DEPLOY (6.14, 8.4, backup de `agencia/`); PENDENCIAS; PRODUTO.
**Depende de:** F4-13.

**F4-15 · Revisão adversarial** — revisão. Roteiro: gestor vendo a pagar, caixa ou margem; título de
outro cliente pelo link e pelo portal; baixa dupla e idempotência; estorno × baixa; 50 títulos em
paralelo (códigos sem buraco); duas rotinas diárias em paralelo; BR Code (CRC, txid, nome com acento);
troca da chave Pix por admin ou sem senha; CSV com fórmula; logs sem token, CPF/CNPJ, e-mail ou valor;
exclusão LGPD (anonimiza, apaga, `rowsReferencing` vazio); restauração (adiamento, sequências, links);
materialização duplicada. **Depende de:** F4-14.

**F4-16 · Correções da revisão.** **Depende de:** F4-15.

```
F4-1 ── F4-2 ── F4-3 ─┬─ F4-4 ─────────────────────┐
                      └─ F4-5[F1] ─┬─ F4-6 ─┐       ├─ F4-9[F1]
                                   └─ F4-7 ─┴─ F4-8 ┴─ F4-10 ─┬─ F4-11[F1] ─┐
                                                              └─ F4-12 ─────┴─ F4-13 ── F4-14 ── F4-15 ── F4-16
```

---

## Parte E. Decisões que precisam da RecJota (com o padrão adotado)

O desenho inteiro segue o padrão da coluna "Padrão" até a resposta. Nenhuma resposta muda a estrutura
das fases; elas ajustam valores, textos e quem pode o quê.

### E.1 Decisões da integração

| # | Decisão | Padrão | Por quê |
|---|---|---|---|
| I1 | Menu do painel: "Comercial" (abas Orçamentos, Contratos, Contatos, Catálogo) ou dois itens, "Orçamentos" e "Contratos" | um item, "Comercial" | menu com 14 itens em vez de 15; contato e catálogo ficam juntos de quem usa |
| I2 | Barra inferior do portal no celular | Seu painel, Calendário, Aprovações, Fotos; Pagamentos, Contratos e Relatórios no menu | pagamento chega pelo link do WhatsApp e pelo cartão do "Seu painel"; relatórios ficam quase sempre "indisponível" sem o Instagram |
| I3 | Domínios do site | `recjota.com.br` e `www.recjota.com.br` mostram a página inicial; sem redirecionar `www` para o domínio sem `www` (o canonical já aponta para `https://recjota.com.br`); painel em `APP_DOMAIN` (ex.: `app.recjota.com.br`) | menos regra no Caddy; o buscador segue o canonical |
| I4 | Fuso da agência | `America/Recife` para numeração, validade, "hoje" do financeiro e régua | a agência é de Recife; não depende do horário de verão de São Paulo |
| I5 | Numeração | orçamento `2026/112`, contrato `2026/045`, cobrança `2026/0123`; "Próximo número" configurável para seguir a série atual | o modelo da marca mostra 112 |
| I6 | Fotos extras | a galeria registra o aceite e "Marcar extras como pagas"; a agência lança a cobrança à mão no financeiro | "não virar ERP"; pergunta 3 da pesquisa |
| I7 | Retenção | originais seguem a biblioteca; provas da galeria saem 90 dias depois de encerrada; contratos saem na exclusão LGPD (com aviso para baixar antes); recebimentos e notas ficam anonimizados por 5 anos | minimização com obrigação fiscal; confirmar com contador e advogado |
| I8 | Poderes do gestor | libera download sem pagamento com motivo registrado; vê e cobra o a receber dos clientes vinculados, sem caixa nem margem; não converte contato em cliente | agência pequena, exceção registrada; alternativa: só owner e admin |

### E.2 Galerias (Fase 2)

| # | Decisão | Padrão |
|---|---|---|
| G-D1 | Marca d'água na grade de 480 px | sem marca, com a opção "Marcar também as miniaturas" |
| G-D2 | Prova | WebP q75, 1600 px no lado maior |
| G-D3 | Marca padrão | "{AGÊNCIA} · PROVA", mosaico a −30°, opacidade 25%, tamanho médio; mudar o padrão vale só para galerias novas |
| G-D5 | Vários decisores | escolha compartilhada; quem sugere só sugere |
| G-D8 | Prazo vencido | continua aberta, avisa a equipe e entra em "Seleções paradas" |
| G-D9 | Prazo e validade | escolha em 7 dias; disponível por 90 dias (no máximo 90 com paciente) |
| G-D10 | PIN | desligado; gerado pelo sistema; obrigatório com paciente |
| G-D11 | Quem baixa | toda pessoa com acesso, depois da liberação |
| G-D12 | Download | byte a byte (a editada, senão o original) |
| G-D14 | Limites | 1.000 fotos por galeria (aviso a partir de 150); 100 MB por arquivo; vídeo maior por link `https://` |
| G-D16 | Excluir galeria | definitiva, só rascunho ou encerrada, com o título digitado |
| G-D18 | .zip | um por versão liberada, 7 dias, teto de 8 GiB |

### E.3 Comercial (Fase 3)

| # | Decisão | Padrão |
|---|---|---|
| C-D1 | Texto das cláusulas | `contrato-v1`, marcado como minuta a revisar com advogado; nunca "cessão de todos os direitos para sempre" |
| C-D2 | Quando sai o número | no 1º envio; a revisão mantém o número com "vN" |
| C-D3 | Validade | 15 dias corridos a partir do envio, até 23:59:59 em Recife |
| C-D4 | Contato e cliente | contrato e cobrança exigem cliente; conversão por owner ou admin, com dados pré-preenchidos |
| C-D6 | Exclusão LGPD com contrato assinado | apaga tudo, com aviso e caixa obrigatória para baixar os PDFs antes |
| C-D7 | Ordem das assinaturas | RecJota primeiro, contratante fecha |
| C-D8/D9 | Pessoa física | consumidor por padrão (multa ≤ 2%, juros pela taxa legal, arrependimento de 7 dias); só owner ou admin desmarca, com justificativa |
| C-D10 | Contrato obrigatório | sim, com "Exige contrato" por orçamento; sem contrato, a cobrança é liberada no aceite |
| C-D11 | CNPJ alfanumérico | aceitar desde já; conferir o dígito na IN RFB 2.229/2024 antes de fechar a regra |
| C-D12 | Aceite informado | só owner ou admin, com anexo obrigatório e selo de prova mais fraca |
| C-D14 | Fundo do PDF | papel `#F4EFE6` (troca para branco numa linha) |
| C-D15 | Uso em portfólio | não, por padrão (LGPD, art. 11, §4º) |
| C-D16 | CNPJ da contratada (decidido em 2026-12-23) | nenhum CNPJ pré-preenchido: Configurações → Comercial nasce com o CNPJ em branco e o dono cadastra o número real ("Eu cadastro o CNPJ depois"). Motivo: o CNPJ impresso no material da marca (41.882.106/0001-47) não fecha o dígito verificador, e o sistema não inventa nem "corrige" o número. Até o cadastro, orçamento e contrato não são enviados (`contratadaBlocker`, mesmo texto nos dois), a tela avisa, a página inicial não mostra CNPJ (`SITE.cnpj = null`) e a página Pix (F4-6) mostra o CNPJ das Configurações → Comercial só quando cadastrado e válido (`agencyReceiverDocument`) |

### E.4 Financeiro (Fase 4)

| # | Decisão | Padrão |
|---|---|---|
| F-D1 | Exclusão LGPD com financeiro | anonimizar e manter recebimentos e notas; apagar o resto e os arquivos do cliente; manter os a pagar da agência |
| F-D2 | Pagamento parcial | sim; Pix e link passam a cobrar o saldo |
| F-D6 | Multa e juros | fora da v1 (o recebimento aceita "Juros e multa" digitados) |
| F-D8 | QR | `uqr@0.1.3`, `ecc 'M'`, `border 4`; BR Code estático sem o campo 01 e sem 26-02 |
| F-D12 | Segurança | link sem PIN; troca da chave Pix só pelo owner, com senha, avisando todos os owners |
| F-D14 | Cartão | despesa vence na fatura e é paga pela conta do banco |
| F-D16 | Fee | 2 meses à frente; dia 31 = último dia; vence no mês do serviço; pausa sem retroativo |
| F-D17 | Imposto na projeção | pela alíquota efetiva informada, no dia do DAS do mês seguinte |
| F-D20 | Régua | −3, 0, +3 e +10 dias, às 09:10 de Recife |
| F-D22 | Vencimento em fim de semana | sem ajuste (Pix 24/7) |

### E.5 Perguntas para a RecJota (e para o advogado e o contador)

Integração e operação:
1. Qual o domínio do painel (`APP_DOMAIN`) e quais domínios do site (`SITE_HOSTS`)? `www` precisa
   redirecionar? (I3)
2. Menu: "Comercial" num item só ou "Orçamentos" e "Contratos" separados? Barra do portal com Fotos
   está boa? (I1, I2)
3. Quantos GB tem o disco da VPS e quanto já está usado? (alerta de disco e reserva do .zip)

Fotos e galerias:
4. Quantas fotos uma sessão gera, quantas vão para a galeria, quantas o pacote inclui e quanto custa a
   extra? (pesquisa 1)
   (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
   Segue aberto: quantas fotos uma sessão típica gera.
5. Quando o prazo de escolha vence: vocês escolhem pelo cliente, travam ou cobram reativação?
   (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
6. Por quanto tempo guardar galerias, originais e finais? Dá para apagar o original depois da entrega?
   (pesquisa 2) (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
7. Quem escolhe, aprova e paga em cada clínica (médico, sócio, secretária, financeiro)? Pode haver mais
   de um decisor? Qual e-mail e WhatsApp recebem a cobrança? (pesquisa 7)
   (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
   Segue aberto: quem recebe a cobrança em cada clínica.
8. A prova é o arquivo sem tratamento e a entrega é a editada, ou vocês já sobem editadas?
9. Mostrar "IMG_1237" ao cliente ajuda ou confunde?
10. Marca d'água: texto ou logo? Qual texto? Marcar também as miniaturas?
11. PIN numa mensagem separada atrapalha os médicos? Usar só com paciente?
12. Liberar o download sem pagamento: qualquer gestor ou só owner e admin? (I8)
13. Qual o tamanho típico do master de vídeo? Ele precisa sair pelo sistema?
14. Fotógrafo e videomaker são da equipe ou parceiros? Precisa de crédito nos finais? A RecJota tem
    cessão escrita dos parceiros?
15. Fotos extras: cobrar dentro da galeria ou só registrar e cobrar pelo financeiro? (I6, pesquisa 3)
    (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)

Comercial:
16. Os clientes são mais PJ (clínicas) ou PF (médicos)? Médico que contrata para o consultório é
    consumidor? (pesquisa 4)
    (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
    Segue com o advogado: se o médico que contrata como PF é consumidor.
17. Quem assina pela RecJota (nome, cargo, e-mail)? Um ou dois sócios?
18. Qual o próximo número de orçamento em 2026 (o modelo mostra 112)? Existe numeração de contratos?
19. Formas de pagamento mais usadas, percentual e tipo de sinal (confirmatório ou penitencial), dia do
    fee, Pix Automático?
20. Licença de uso padrão: prazo, mídias, crédito ao fotógrafo, uso em portfólio?
21. Os blocos "Garantia", "Infraestrutura" e "Suporte" do modelo fazem sentido para foto, vídeo e
    redes? Mandem os textos que já usam.
22. O advogado pode revisar as cláusulas `contrato-v1` e a guarda de contratos depois da exclusão LGPD?
23. Já pediram assinatura por gov.br ou ICP? Com que frequência?
24. 15 dias de validade servem para todos os serviços? Há teto de desconto para quem não é sócio?

Financeiro:
25. Qual o banco PJ? Ele mostra o txid do Pix no extrato e exporta OFX? (pesquisa 6)
    (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
    Segue aberto: o OFX e o txid, conferidos num extrato real.
26. Qual chave Pix vai nas cobranças? Quem pode trocá-la?
27. A régua de 3 dias antes, no dia, 3 e 10 dias depois serve? E-mail mesmo, ou só WhatsApp?
28. Vocês cobram multa e juros hoje? Quanto?
29. Qual o regime, a alíquota efetiva e o dia do DAS? Qual leiaute de planilha o contador quer?
    (pesquisa 5)
    (respondida em 27/12/2026: veja ESPEC-FASE-5, Parte 0)
    Seguem abertos: a alíquota efetiva, o dia do DAS e o leiaute da planilha do contador.
30. NFS-e: uma por recebimento ou uma por mês por cliente? Algum cliente dispensa nota?
31. Emitem boleto? Em qual banco? Mandam PDF ou só a linha digitável?
32. Fees: quantos são, dia de vencimento, mês e índice de reajuste, mês do serviço ou seguinte, vigência?
33. Quem da equipe vê o financeiro? O gestor deve cobrar os clientes dele?
34. Quais contas (PJ, caixa, cartão empresarial com fechamento e vencimento)? Existe conta pessoal
    recebendo de cliente?
35. Guardar por 5 anos os recebimentos anonimizados depois de excluir um cliente está de acordo com o
    contador?

---

## Parte F. Fase 2: Galerias de prova e entrega (desenho final revisado)

> **Ajustes da integração (prevalecem sobre o texto abaixo).**
> 1. Permissões em `WebappPermission` (criado no G1) com tipo `AnyPermission`; policies em
>    `WEBAPP_POLICIES_BY_TABLE` (sem o campo `webapp: true`) — A.1 e A.2.
> 2. Erros 409/410 com `ConflictError` e `GoneError` (criadas no G1), em vez de `DomainError` com `status`.
> 3. Auditoria por `auditWebappChange('Gallery', …)` (created/updated/deleted) e `recordActivity` para os
>    eventos; `AUDITABLE_ATTRIBUTES` não muda — A.6.
> 4. Dinheiro em `bigint({ mode: 'number' })` (inclusive `extra_price_cents`); `formatBrl` de
>    `src/shared/rules/money.ts`; WhatsApp por `whatsAppUrl` de `src/shared/rules/whatsapp.ts`; lembretes
>    sobre `dueReminderStage` de `src/shared/rules/reminders.ts` — A.9 a A.11.
> 5. Link público pelas funções de `src/server/modules/public-links` (G5); `/galeria/` em
>    `PUBLIC_TOKEN_PREFIXES`; cabeçalhos por `publicTokenHeaders()` (com `X-Frame-Options: DENY` e
>    `frame-ancestors 'none'`); páginas com `PublicShell` e `publicPageMetadata` — A.4.
> 6. Revogação por e-mail registrada no agregador `revokePublicLinksOfEmail` — A.4.
> 7. Logo da marca d'água em `agencia/marca-dagua/<sha256>.webp` — A.12.
> 8. Logger: `pin`, `encrypted` e `token_hash` em `SENSITIVE_KEYS` — Parte C, C-1.
> 9. Rotinas `galerias-rotina` e `galerias-limpeza` pulam com a lista da guarda pendente — A.11.
> 10. Migration única `0008_galerias.sql`; seção da ARQUITETURA §36 (a §35 é das peças compartilhadas).
> 11. `insertNotification` de `src/server/modules/notifications/records.ts`.
> 12. Barra inferior do portal confirmada com Fotos; o cartão "Fotos esperando sua escolha" no "Seu
>     painel" entra no G10 (saiu do "Depois").
> 13. O fatiamento do §11 original foi substituído pela Parte D (D.2).

**Coordenação com a Fase 1.** A Fase 1 mexe em `src/server/jobs/schedulers.ts`, `src/worker/main.ts`,
`src/server/lib/env.ts`, `src/server/modules/system/{heartbeat,queries}.ts`,
`src/components/settings/system-health-section.tsx`, `src/server/modules/dashboard/queries.ts`,
`src/shared/rules/dashboard.ts`, `tests/unit/enums/parity.test.ts` e na §34; o calendário do portal
ainda vai mexer em `src/shared/navigation.ts`. Os passos `[F1]` esperam a integração da Fase 1.

### Resumo em uma tela

- **A foto da galeria é uma mídia da biblioteca** (`media_assets`): envio em stream, deduplicação por
  SHA-256, nuvem, exclusão e LGPD continuam como estão. Por foto, esta fase acrescenta a **prova**
  (1600 px, WebP, marca d'água em mosaico) e a **grade** (480 px), geradas no worker numa fila nova
  `galleries` e regeradas quando o `watermark_hash` muda; enquanto a prova nova não fica pronta, a
  antiga continua no ar.
- **Envio direto para a galeria:** `POST /api/midia/enviar?cliente=&pasta=&galeria=`; o servidor liga
  cada arquivo à galeria assim que ele é guardado. A galeria tem uma pasta própria: "Galerias › {título}".
- **O cliente entra por link pessoal** (`/galeria/<token>`), sem conta: token de 64 caracteres; no
  banco, o SHA-256 (busca) e uma cópia cifrada (reenviar e lembrar, a exceção de A.4); PIN de 6 dígitos
  opcional, obrigatório com paciente; depois de entrar, a sessão fica num cookie assinado que só uma
  Server Action grava (a prévia do WhatsApp não conta como "abriu").
- **Papéis do cliente:** quem **Decide e envia** monta a escolha (compartilhada) e envia; quem **Sugere e
  comenta** só sugere. No portal, o `client_admin` decide e o `client_viewer` sugere.
- **A seleção:** coração por foto e contador "12 de 25 incluídas"; preço da extra antes de escolher;
  revisão com caixa obrigatória para as extras; "Enviar minha escolha" trava a galeria e grava um
  comprovante imutável (snapshot, SHA-256, IP e navegador, protegido por trigger); só a agência reabre,
  com motivo.
- **A agência:** vê quem abriu e quando; "Copiar nomes para o Lightroom" e CSV; "Registrar escolha pela
  agência" com colagem de lista; "Marcar extras como pagas"; "Liberar download" (motivo quando a regra
  das extras não fecha); "Enviar fotos editadas" com pareamento pelo nome do arquivo.
- **Entrega:** download por foto (a editada, se houver, senão o original, byte a byte), com `Range`; .zip
  montado num job da fila `deliveries`, só com as liberadas, guardado por 7 dias.
- **Vídeo:** a prova é o export leve que a equipe sobe, sem marca d'água nem transcodificação; o master
  pode ser outro arquivo ou um link externo.
- **Brecha que existe hoje e esta fase fecha:** o `client_admin` e o `client_viewer` abrem
  `/api/midia/<ulid>/original|preview` de qualquer mídia do próprio cliente, porque `resolveMediaFile` só
  confere `mediaAssetPolicy.view`. Passa a valer: mídia presa a item de galeria ainda não liberado
  responde 404 para usuário de cliente.
- **Integrações:** prazo com 3 lembretes e regra do prazo vencido; expiração com avisos de 7 dias e de
  1 dia; LGPD; guarda de restauração; Saúde (filas e espaço em disco); `no-referrer` e `noindex` no
  proxy; log do Caddy sem o caminho `/galeria/`.

### F.1 Escopo e não-escopo

**Entra nesta fase.**

| # | O que entra | Achados |
|---|---|---|
| E1 | Galeria por cliente, em dois modos ("Seleção e entrega" e "Só entrega"); fotos da biblioteca numa pasta automática "Galerias › {título}"; envio direto (`?galeria=`) e "Adicionar da biblioteca" | FOTO-02, FOTO-14, GAL-15 |
| E2 | Prova com marca d'água em mosaico diagonal (texto ou logo da agência), opacidade e tamanho configuráveis, prévia ao vivo; prova de 1600 px e grade de 480 px; regerada quando a marca muda, sem tirar a anterior do ar; deslocamento do padrão por foto | FOTO-05, FOTO-06, GAL-03, GAL-04, GAL-16 |
| E3 | Marca padrão da agência (Configurações), copiada para cada galeria nova e editável por galeria | FOTO-06, GAL-04 |
| E4 | Link pessoal: token longo, revogável, reemitido com um toque; PIN opcional com trava depois de 10 erros; "Disponível até" com avisos 7 dias e 1 dia antes; tela de encerrada com o próximo passo | GAL-11, GAL-12, FOTO-07, FOTO-08, APROV-01, VID-15 |
| E5 | Seleção: coração, contador "X de N incluídas", preço da extra visível antes, revisão com aceite das extras, "Enviar minha escolha" que trava; só a agência reabre | FOTO-02, FOTO-03, FOTO-04, GAL-02, GAL-05, GAL-06 |
| E6 | Comentário por foto com atalhos ("Clarear", "Retocar pele", "Cortar", "Endireitar", "Trocar por outra parecida") e texto livre; a agência responde e marca "Ajuste feito" | GAL-09 |
| E7 | Vários revisores: "Decide e envia" (escolha compartilhada) e "Sugere e comenta" | GAL-08, APROV-07, VID-06 |
| E8 | Prazo de seleção com lembretes 3 dias antes, no dia e 2 dias depois; regra do prazo vencido ("Continuar aberta e avisar a agência" ou "Travar a escolha"); "Registrar escolha pela agência" | FOTO-01, GAL-02, FOTO-11 |
| E9 | Visão da agência: quem abriu e quando ("Ainda não abriu", nunca "0 visitas"), o que escolheu, sugestões e ajustes; Lightroom, CSV, reabrir com motivo, extras pagas, liberar download | GAL-07, GAL-14, GAL-18, FOTO-09 |
| E10 | Entrega: download por foto (com `Range`) e .zip em job, só das liberadas e sem marca; editadas pareadas pelo nome; dica de celular | FOTO-08, GAL-01, VID-08 |
| E11 | Vídeo: prova é o export leve (até 100 MB), com `Range`; o final é outro arquivo da biblioteca ou link `https://` | GAL-10 (parcial), VID-08 |
| E12 | Galeria com paciente: PIN e validade obrigatórios (no máximo 90 dias) e invisível para o `client_viewer` | LGPD art. 5º, II e art. 11; CTR-04; APROV-13 (só a marcação) |
| E13 | Portal: menu "Fotos" e a mesma tela de seleção; `client_admin` decide, `client_viewer` sugere; cartão "Fotos esperando sua escolha" | APROV-09, GAL-08, GAL-17 |
| E14 | Operação: filas próprias, retenção (prévias e .zip), linha "Espaço em disco" na Saúde, conferência de espaço antes do .zip | GAL-13, FOTO-14, VID-09 |
| E15 | Evidência e LGPD: comprovante imutável, exportação e exclusão, aviso de uso dos dados na entrada | GAL-06 |

**Fica de fora de propósito.**

| O que não entra | Por quê / quando |
|---|---|
| Cobrar as extras (Pix, conta a receber) e liberar sozinho quando o pagamento entrar | Fase 4 e decisão I6; aqui só o aceite e "Marcar extras como pagas" |
| Puxar "fotos incluídas" e "preço da extra" do contrato | Fase 3, passo C12 (pré-preenchimento); aqui os campos são manuais |
| Comentário no segundo do vídeo, versões V1/V2/V3 | Fase 5 |
| Marca d'água em vídeo e transcodificação | PRODUTO, "O que o sistema não faz" |
| Bloquear print, marca com o nome do visitante | só dissuasão por CSS, com texto honesto (a marca por visitante custaria um derivado por pessoa) |
| Termo de autorização de imagem de paciente ligado à foto | Fase 5 |
| WhatsApp automático (API) | só a mensagem pronta (`wa.me`) |
| Política de retenção dos originais | pergunta aberta (E.5, 6); os originais seguem a biblioteca |
| IPTC/EXIF de autoria nos finais; comprovante em PDF | download byte a byte; comprovante é página imprimível |
| Seções/capítulos, limite máximo além do pacote, ordenação manual, "aberto em N aparelhos", anonimizar uma pessoa, .zip em partes, base 1600 sem marca, CLI própria, prazo no calendário | "Depois" (F.12.4) |

### F.2 Jornadas

Voz da marca: direta e calorosa, sem jargão. Para o cliente: "galeria", "escolha", "prévia", "liberar",
nunca "token" ou "derivado". Toda mensagem de erro diz o que aconteceu e o que fazer; todo estado vazio
diz o próximo passo. Textos em `GALLERY_MESSAGES` (`src/shared/rules/galleries.ts`). Datas no fuso do
cliente (`displayTimezone` + `formatDateTimeIn`); dinheiro com `formatBrl`.

#### F.2.1 Agência (o gestor, caminho principal)

**A. Criar.** Pela página do cliente (seção "Galerias" → **Nova galeria**) ou por `/painel/galerias` →
**Nova galeria**, escolhendo o cliente. Campos: **Título**; **Data da sessão**; **Modo** ("Seleção e
entrega" ou "Só entrega"); **Fotos incluídas no pacote** (vazio = sem limite); ☐ **Permitir fotos
extras** com **Preço da foto extra (R$)** (`MoneyInput`); **Prazo para escolher** (padrão 7 dias) e
**Quando o prazo vencer** ("Continuar aberta e avisar a agência" ou "Travar a escolha"); **Disponível
até** (padrão 90 dias); ☐ **Tem fotos de paciente** (ajuda: "Com fotos de paciente, a galeria exige PIN
e data de validade de no máximo 90 dias, e não aparece para quem só acompanha no portal. Foto de paciente
é dado de saúde (LGPD)."); **Recado para o cliente** (opcional). Os avançados ficam em "Mais opções". Na
Fase 3 (passo C12), com contrato assinado, aparece "Usar o combinado do contrato: 25 fotos, R$ 40,00 a
extra". Botão **Criar galeria**; sucesso: "Galeria criada. Agora envie as fotos." Erros: "Dê um título à
galeria."; "Informe o preço da foto extra ou desmarque 'Permitir fotos extras'."; "O prazo para escolher
precisa ser depois de agora."; "'Disponível até' precisa ser depois do prazo para escolher."; "Galeria
com fotos de paciente precisa de data de validade de no máximo 90 dias."

**B. Enviar fotos.** Aba **Fotos** → **Enviar fotos** (o `MediaUploader` com a pasta da galeria e o
parâmetro `galeria`) ou **Adicionar da biblioteca**. A tela mostra: "Enviando 12 de 300…"; "Prévias
prontas: 120 de 300. Pode fechar a página: o servidor continua."; "IMG_0042.jpg já estava na biblioteca e
entrou na galeria."; "3 fotos não puderam ser preparadas (o arquivo parece corrompido). Tire-as da galeria
e envie de novo."; disco cheio (`UploadWriteError`): "O servidor está sem espaço para receber fotos
agora. Avise o administrador (Configurações › Saúde do sistema) e tente de novo depois."; acima de 150:
"Galerias com mais de 150 fotos costumam atrasar a escolha. Marque alguns Destaques para ajudar."; teto:
"Uma galeria aceita até 1.000 fotos. Divida em duas galerias."; galeria enviada: "A foto foi para a
biblioteca, mas não entrou na galeria: a escolha já foi enviada. Reabra a seleção para acrescentar
fotos." Na grade: **★ Destaque** e **Tirar da galeria** ("A foto continua na biblioteca"). Ordem natural
do nome do arquivo.

**C. Marca d'água.** Aba **Configurações** → "Marca d'água": Tipo (Texto/Logo da agência), Texto
(padrão "{NOME DA AGÊNCIA} · PROVA"), Opacidade (10–60%, padrão 25%), Tamanho (Pequeno/Médio/Grande),
☐ "Marcar também as miniaturas da grade"; prévia ao vivo numa foto da galeria; aviso fixo: "A marca
d'água dificulta, mas não impede prints. A proteção de verdade é que o arquivo em alta só sai depois da
liberação." **Salvar marca d'água** → "Marca d'água salva. As prévias estão sendo refeitas (0 de 300).
Enquanto isso, o cliente vê as anteriores."

**D. Pessoas.** Aba **Pessoas**: os aprovadores do portal aparecem sozinhos ("Dra. Ana · Decide
(portal)", "Júlia · Sugere (portal)"). **Adicionar pessoa**: Nome, E-mail (opcional), WhatsApp
(opcional), Papel ("Decide e envia a escolha" / "Só sugere e comenta"); ajuda "Um link por pessoa: assim
a gente sabe quem escolheu o quê." **Proteger com PIN** gera 6 números e mostra "PIN da galeria: 482 913.
Mande numa mensagem separada do link." (**Copiar PIN**, **Gerar outro PIN**, depois **Ver PIN**,
auditado). Erro: "Este e-mail já tem um link ativo nesta galeria. Use 'Copiar link' ou 'Gerar link novo'."

**E. Publicar.** **Publicar galeria**, com as conferências: "Envie ao menos uma foto antes de publicar.";
"Ainda estamos preparando 37 prévias com a marca d'água. Leva poucos minutos; a página atualiza
sozinha."; "3 fotos não puderam ser preparadas. Tire-as da galeria ou envie de novo."; "Adicione quem
decide antes de publicar: uma pessoa com o papel 'Decide e envia' ou um aprovador do cliente com acesso
ao portal."; "Galeria com fotos de paciente precisa de PIN e de data de validade. Defina em Configurações
› Acesso." Sucesso: "Galeria publicada. Envie o link para cada pessoa." Por pessoa: **Enviar pelo
WhatsApp** (`WhatsAppButton`), **Copiar link** (`CopyButton`), **Enviar por e-mail** (com e-mail).
Mensagem pronta: "Olá, Dra. Ana! As fotos da sessão de 12/12 estão prontas para você escolher: {link}.
Seu pacote inclui 25 fotos; cada extra custa R$ 40,00. Escolha até sex., 15/01. O PIN vai numa mensagem
separada. Qualquer dúvida, responda aqui. — {agência}"

**F. Acompanhar.** Cabeçalho com status em texto e cor, prazo ("Prazo: sex., 15/01, 18:00 · faltam 3
dias" ou "Prazo vencido em 10/01") e contador. Aba **Atividade**: "Dra. Ana · decide · abriu há 2 dias ·
12 na escolha · 3 pedidos de ajuste"; "Júlia · sugere · ainda não abriu", com **Lembrar pelo WhatsApp**.
Link travado: "Link bloqueado depois de 10 PINs errados." (**Desbloquear** / **Gerar link novo**).

**G. Escolha recebida.** Aviso no app, e-mail e push "Escolha recebida — {cliente}". Aba **Escolha**:
"Dra. Ana enviou 27 fotos em 22/12 às 14:03 · 25 incluídas + 2 extras (R$ 80,00) · extras não pagas".
**Copiar nomes para o Lightroom** → "27 nomes copiados. No Lightroom: Biblioteca › Filtro › Texto › Nome
do arquivo › Contém, e cole."; **Baixar CSV**; **Ver comprovante**; **Marcar extras como pagas** →
"Extras marcadas como pagas em 23/12 por Rafael."; **Reabrir seleção** (diálogo com **Motivo (o cliente
vai ver)**, obrigatório, e novo prazo opcional) → "Seleção reaberta. Avisamos Dra. Ana."; lista **Ajustes
pedidos** com **Responder** e **Ajuste feito**.

**H. Entrega.** Aba **Entrega**: **Enviar fotos editadas** (envio com `papel=final`) → "25 editadas
pareadas pelo nome. 2 sem par: escolha a foto de cada uma." (**Trocar arquivo** por foto; no vídeo,
**Link do arquivo final**). **Liberar download** abre: (•) "As escolhidas (27)"; ( ) "Todas as fotos da
galeria (300)"; ( ) "Escolher quais liberar". Quando a regra das extras não fecha: "2 fotos extras ainda
não foram marcadas como pagas." com **Marcar extras como pagas e liberar**, **Liberar sem pagamento**
(pede motivo, registrado) e **Cancelar**. Sucesso: "Download liberado: 27 fotos. Avisamos Dra. Ana."

**I. Encerrar, reativar e excluir.** **Encerrar galeria**; **Reativar** exige nova "Disponível até" se a
anterior passou (as prévias expurgadas são refeitas); **Excluir galeria** só para rascunho ou encerrada,
com o título digitado: "Excluir apaga as prévias, os links, as escolhas e o comprovante. As fotos
continuam na biblioteca do cliente."

#### F.2.2 Outros papéis da agência

| Papel | O que faz |
|---|---|
| owner / admin | tudo do gestor, em todos os clientes, e a marca d'água padrão e a logo (Configurações › Galerias) |
| gestor | tudo nos clientes vinculados |
| criador | cria o rascunho, envia, tira e destaca fotos, ajusta a marca da galeria, sobe as editadas, responde e marca "Ajuste feito"; não publica, não mexe em pessoas, links ou PIN, não reabre, não registra escolha, não libera, não marca extras, não exclui; os botões aparecem desabilitados com "Peça a um gestor para publicar e enviar o link" |

#### F.2.3 Cliente pelo link (médico no celular, sem conta)

1. **Abre do WhatsApp.** A prévia mostra só "Suas fotos estão prontas · {agência}". O GET não tem
   efeito colateral.
2. **Entrada.** Sem PIN e na primeira vez: "Olá, Dra. Ana. Suas fotos estão prontas para escolher. Você
   não precisa criar conta." (**Ver as fotos**: a Server Action grava o cookie e conta a abertura). Com
   PIN: "Digite o PIN de 6 números que a {agência} enviou." (`inputmode="numeric"`,
   `autocomplete="one-time-code"`, **Entrar**). Erros: "PIN incorreto. Confira o PIN enviado pela
   {agência}. Restam 4 tentativas antes de uma pausa de 15 minutos."; "Muitas tentativas a partir desta
   rede. Aguarde 15 minutos e tente de novo."; "Muitas tentativas erradas. Este link foi bloqueado por
   segurança. Fale com a {agência} para receber um novo." (**Falar com a {agência}**). Aviso em toda tela
   de entrada: "Usamos seu nome e suas escolhas só para registrar a seleção com a {agência}." Com cookie
   válido, vai direto à grade.
3. **Faixa no topo:** "Seu pacote inclui **25 fotos**. Cada foto extra custa **R$ 40,00**." · "Escolha
   até **sex., 15/01, 18:00**" · "Disponível até 15/03/2027". Sem extras: "Seu pacote inclui 25 fotos."
4. **Grade** em 2 colunas (3 a 5 no desktop), com carregamento progressivo; chips "Todas (300)",
   "Destaques (40)", "Escolhidas (12)", "Não escolhidas" e, para o decisor, "Sugeridas (6)"; coração com
   alvo de 44 px; barra fixa com `aria-live`: "12 DE 25 INCLUÍDAS" + **Enviar minha escolha**; acima do
   pacote: "27 de 25 incluídas · 2 extras = R$ 80,00".
5. **Foto ampliada:** desliza entre fotos; ♡ **Incluir** / ♥ **Na escolha**; **Pedir ajuste** (atalhos e
   "Outro pedido…", até 500 caracteres); "Foto 37 · IMG_1237"; aviso "As prévias têm marca d'água e
   resolução reduzida. As fotos finais são liberadas depois da escolha."; "Pedido salvo: Clarear."
6. **Primeira extra** (uma vez por visita): "Esta foto passa do seu pacote de 25. Cada foto extra custa
   R$ 40,00." (**Incluir como extra** / **Agora não**). Sem extras: "Seu pacote inclui 25 fotos e você já
   escolheu 25. Tire uma foto da escolha para incluir outra."
7. **Revisar e enviar:** miniaturas e "27 fotos: 25 incluídas + 2 extras × R$ 40,00 = R$ 80,00"; com
   extras, ☐ "Estou de acordo com as 2 fotos extras (R$ 80,00), cobradas pela {agência}."; "Depois de
   enviar, a escolha fica travada. Para mudar, só falando com a {agência}."; **Voltar e ajustar** /
   **Enviar minha escolha**.
8. **Confirmação:** "Recebemos sua escolha em 22/12 às 14:03. A {agência} já foi avisada e avisa você
   quando as fotos editadas forem liberadas." Quem tem e-mail recebe o comprovante; a grade fica só
   leitura.
9. **Liberado:** "Suas fotos estão liberadas." (**Baixar** por foto; **Baixar todas (.zip, cerca de 410
   MB)**); dica: "No celular, baixe foto por foto: toque em Baixar. No iPhone, a foto vai para Arquivos;
   abra e toque em Compartilhar › Salvar imagem. O .zip funciona melhor no computador."; .zip em preparo:
   "Estamos preparando o arquivo. Pode fechar esta página: avisamos por e-mail quando ficar pronto." (sem
   e-mail: "Volte a esta página em alguns minutos"); falha: "Não conseguimos preparar o arquivo. Tente de
   novo ou baixe as fotos uma a uma."

**Quem sugere** vê "Você pode sugerir fotos e pedir ajustes. Quem envia a escolha é Dra. Ana."; o coração
vira **Sugerir** (polegar para cima), a marca "Na escolha" aparece nas fotos que o decisor incluiu, e não
há botão de envio.

**Estados (cliente).** A página responde 200 com o estado na tela (A.4); só o token inexistente usa
`notFound()`.

| Situação | Onde | Texto | Próximo passo |
|---|---|---|---|
| Token inexistente ou malformado, galeria em rascunho, cliente arquivado ou excluído | página, 404 (`/galeria/not-found.tsx`) | "Não encontramos esta galeria. Confira se o link chegou inteiro na mensagem ou peça um novo à {agência}." | **Falar com a {agência}** |
| Link revogado | página, 200 | "Este link não vale mais. Peça um novo à {agência}." | idem |
| Expirada ou encerrada | página, 200 | "Esta galeria ficou disponível até 15/03/2027. Fale com a {agência} para reabrir." | idem |
| Prazo vencido com "travar" | grade só leitura | "O prazo para escolher terminou em 10/01. A {agência} vai finalizar a escolha com você." | idem |
| Escolha já enviada | ação, 409 | "A escolha já foi enviada por Dra. Ana em 22/12 às 14:03. Para mudar, fale com a {agência}." | recarrega travada |
| A escolha mudou durante a revisão | ação, 409 | "A escolha mudou enquanto você revisava (outra pessoa incluiu ou tirou fotos). Confira a lista de novo e envie." | revisão atualizada |
| Preço ou pacote mudou | ação, 409 | "O preço da foto extra mudou para R$ 45,00. Confira o total e envie de novo." | revisão atualizada |
| Sem conexão no ♡ | cliente | "Não deu para salvar agora (sem conexão). Toque de novo quando a internet voltar." | o coração volta |
| Muitas ações | ação, 429 | "Muitas ações em pouco tempo. Espere um minuto e tente de novo." | — |
| Imagem com sessão vencida | rota, 404 | (a grade mostra "Recarregue a página para ver as fotos.") | recarregar |

#### F.2.4 Cliente no portal

1. Menu **Fotos** (no lugar de "Arquivos") → `/portal/galerias`; na barra inferior do celular (A.18).
2. Cartões com capa (grade com marca), título, status, prazo e contador. Vazio: "Nenhuma galeria por aqui
   ainda. Quando a {agência} publicar suas fotos, elas aparecem nesta página."
3. A tela da galeria é o mesmo `GalleryViewer` do link: `client_admin` decide (`approvals.decide`),
   `client_viewer` sugere (`comments.create`); na primeira visita a pessoa entra em `gallery_reviewers`
   com `user_id`; galeria com paciente não aparece para o `client_viewer`.
4. As fotos vêm de `/api/galerias/itens/<ulid>/<variante>` (sessão + policy). Nada técnico: só
   "Preparando".
5. Cartão "Fotos esperando sua escolha" no "Seu painel" (G10).

### F.3 Modelo de dados

Schema em `src/server/db/schema/galleries.ts` (exportado em `index.ts`, relações em `relations.ts`), com
os helpers de A.3. Dinheiro em `bigint` (centavos). Data da sessão `date` (string). Só CHECK de enum
(nenhum em `INTEGRITY_CHECKS`); as regras "paciente exige validade", "preço exigido com extras" e
"atalho ou texto" ficam no Zod e no caso de uso, com teste de integração. Toda FK com índice simples.
Migration `0008_galerias.sql` gerada, com o trigger do comprovante acrescentado no fim.

**F.3.1 Enums novos** (`src/shared/enums/*.ts`, `defineEnum`, rótulos em pt-BR):

| Enum | Valores (rótulo) |
|---|---|
| `GalleryStatus` | `draft` (Rascunho), `open` (Aguardando escolha), `submitted` (Escolha enviada), `delivered` (Entregue), `closed` (Encerrada); `allowedTransitions`, `canTransitionTo`, `clientCanSee` |
| `GalleryMode` | `selection` (Seleção e entrega), `delivery` (Só entrega) |
| `GalleryItemKind` | `photo`, `video` |
| `GalleryProofStatus` | `pending` (Preparando), `ready` (Pronta), `failed` (Falhou) |
| `GalleryReviewerRole` | `decider` (Decide e envia), `reviewer` (Sugere e comenta) |
| `GalleryDeadlineRule` | `keep_open` (Continuar aberta e avisar a agência), `lock` (Travar a escolha) |
| `GalleryCommentShortcut` | `lighten` (Clarear), `retouch_skin` (Retocar pele), `crop` (Cortar), `straighten` (Endireitar), `swap` (Trocar por outra parecida) |
| `GallerySubmissionChannel` | `link`, `portal`, `agency` (Pela agência) |
| `GalleryClosedReason` | `agency` (Encerrada pela agência), `expired` (Prazo de disponibilidade) |
| `GalleryDownloadStatus` | `pending`, `ready`, `failed`, `expired` |
| `GalleryEventKind` | `opened`, `pin_failed`, `link_locked`, `link_issued`, `link_revoked`, `published`, `submitted`, `reopened`, `selection_registered`, `released`, `extras_paid`, `downloaded_item`, `zip_requested`, `zip_downloaded`, `closed`, `reactivated`, `reminder_sent`, `deadline_passed` |

**Transições** (`transitionGallery(tx, gallery, to, meta)` em `src/server/modules/galleries/transition.ts`,
no molde de `transitionPost`; ilegal lança `InvalidStateTransition`, 409):

| De → Para | Ação |
|---|---|
| `draft` → `open` | Publicar (modo seleção) |
| `draft` → `delivered` | Publicar no modo "Só entrega" (libera tudo) |
| `open` → `submitted` | Enviar minha escolha, ou Registrar escolha pela agência |
| `open` → `delivered` | Liberar "Todas" sem escolha |
| `submitted` → `open` | Reabrir (`round + 1`) |
| `submitted` → `delivered` | Liberar |
| `delivered` → `open` | Reabrir (o liberado continua liberado) |
| `open`, `submitted`, `delivered` → `closed` | Encerrar (agência) ou expiração (rotina) |
| `closed` → `status_before_close` | Reativar |

Liberar mais fotos numa galeria `delivered` só soma `release_version`. "Prazo vencido", "Travada pelo
prazo" e "Expirada" são calculados (`galleryTimeState`, `isSelectionLocked`), não status.

**F.3.2 Tabelas novas (9).** Todas com `client_id bigint not null` → `clients.id` on delete cascade,
com índice próprio.

`galleries`:

| Coluna | Tipo | Nulo / padrão / FK |
|---|---|---|
| `id`, `ulid` | | PK, unique |
| `client_id` | bigint | not null, FK cascade |
| `title` | text | not null (1–120) |
| `message` | text | null (≤ 1000) |
| `session_date` | date (string) | null |
| `mode` | text | `'selection'`, `enumCheck` |
| `status` | text | `'draft'`, `enumCheck` |
| `status_before_close` | text | null, `enumCheck(GalleryStatus)` |
| `media_folder_id` | bigint | null, FK `media_folders` set null |
| `included_count` | integer | null (sem limite) |
| `allow_extras` | boolean | not null, true |
| `extra_price_cents` | **bigint** | null (obrigatório no Zod com `allow_extras` e `included_count`) |
| `selection_due_at`, `expires_at` | timestamptz | null |
| `deadline_rule` | text | `'keep_open'`, `enumCheck` |
| `contains_patients` | boolean | not null, false |
| `pin_encrypted` | text | null (`encryptSecret`) |
| `pin_version` | integer | not null, 0 (sobe a cada troca: derruba as sessões) |
| `pin_changed_at` | timestamptz | null (guarda) |
| `watermark` | jsonb | not null (`WatermarkConfig`) |
| `watermark_hash` | text | not null |
| `watermark_on_grid` | boolean | not null, false |
| `round` | integer | not null, 1 |
| `selection_version`, `release_version` | integer | not null, 0 |
| `deadline_reminder_stage` | smallint | not null, 0 (1 antes, 2 no dia, 3 depois; volta a 0 quando o prazo muda) |
| `expiry_notice_stage` | smallint | not null, 0 (1 = 7 dias, 2 = 1 dia) |
| `deadline_handled_at`, `published_at`, `submitted_at`, `delivered_at`, `closed_at`, `last_activity_at` | timestamptz | null |
| `closed_reason` | text | null, `enumCheck` |
| `lock_version` | integer | not null, 0; soma **explícita** só nos formulários da agência (o ♥ do cliente não pode dar 409 a quem edita) |
| `created_by` | bigint | null, FK `users` set null |
| `created_at`, `updated_at` | | |

Índices: `(client_id, status)`, `(status, selection_due_at)`, `(status, expires_at)`, `(status, closed_at)`,
`media_folder_id`, `created_by`.

`gallery_items`: `id`, `ulid` (o cliente só vê este ULID, nunca o da mídia); `client_id` (copiado da
galeria travada); `gallery_id` (cascade); `media_asset_id` not null FK `media_assets` **no action** (a
exclusão do cliente apaga as duas em cascata na mesma instrução; mídia avulsa é soft delete e o
`deleteMediaAsset` ganha guarda); `final_media_asset_id` (set null); `external_final_url` (só vídeo,
`https://`, Zod); `kind`; `original_filename`; `filename_stem` (minúsculas, sem extensão);
`position`; `highlighted`; `proof_status` (`'pending'`; vídeo entra `ready`); `proof_watermark_hash`;
`proof_path`, `grid_path` (`clients/<id>/galerias/<gUlid>/{prova,grade}/<itemUlid>-<hash8>.webp`);
`proof_width`, `proof_height`; `released_at`, `released_by` (set null); timestamps. Índices: **unique**
`(gallery_id, media_asset_id)`, `(gallery_id, position)`, `(gallery_id, filename_stem)`, `client_id`,
`media_asset_id`, `final_media_asset_id`, `released_by`.

`gallery_reviewers` (pessoa do link ou usuário do portal): `id`, `ulid`, `client_id`, `gallery_id`
(cascade), `user_id` (set null; preenchido = portal, sem link), `name` (1–80), `email` (minúsculas),
`phone` (dígitos), `role`, `token_hash` (null, **unique**), `token_encrypted` (null), `link_version`
(0), `token_issued_at`, `link_revoked_at`, `link_revoked_by` (set null), `pin_failures` (0),
`locked_at`, `first_opened_at`, `last_opened_at`, `created_by` (set null), timestamps. Índices: unique
parcial `(gallery_id, user_id) where user_id is not null`; unique parcial `(gallery_id, lower(email))
where email is not null and link_revoked_at is null`; `(gallery_id, role)`; `lower(email)`; FKs.

`gallery_selection_items` (escolha compartilhada): `id`, `client_id`, `gallery_id` (cascade), `item_id`
(cascade), `added_by_reviewer_id` (set null), `added_by_user_id` (set null), `created_at`. Índices:
**unique** `(gallery_id, item_id)` (o ♥ é idempotente: `selected: true|false`), FKs.

`gallery_suggestions`: `id`, `client_id`, `gallery_id`, `item_id`, `reviewer_id` (cascade), `created_at`;
**unique** `(reviewer_id, item_id)`, `(gallery_id, item_id)`, FKs.

`gallery_comments`: `id`, `ulid`, `client_id`, `gallery_id`, `item_id` (cascade), `reviewer_id` e
`user_id` (set null), `author_name` (cópia), `shortcut` (null, `enumCheck`), `body` (null, ≤ 500),
`round`, `resolved_at`, `resolved_by` (set null), timestamps. Índices: `(item_id, created_at)`,
`(gallery_id, resolved_at)`, FKs. Não reaproveita `comments` (o check de lá só aceita `post` e `brief`).

`gallery_submissions` (comprovante imutável): `id`, `ulid`, `client_id`, `gallery_id` (cascade),
`round` (**unique** `(gallery_id, round)`), `channel`, `reviewer_id` e `user_id` (set null),
`submitted_by_name`, `submitted_by_email`, `reason` (obrigatório no Zod com canal `agency`), `ip`,
`user_agent` (≤ 500), `item_count`, `extra_count`, `included_count_snapshot` (integer null),
`extra_unit_price_cents` (**bigint** null), `extra_total_cents` (**bigint** not null 0),
`extras_acknowledged_at`, `items` jsonb (`[{ "u": itemUlid, "f": filename, "p": position }]`, ordenado),
`snapshot_sha256`, `submitted_at`, `reopened_at`/`reopened_by`/`reopen_reason`,
`extras_paid_at`/`extras_paid_by`/`extras_paid_note`, timestamps. **Trigger
`gallery_submissions_immutable`** (BEFORE UPDATE): recusa mudança fora de `reopened_*`, `extras_paid_*`,
`updated_at` e das FKs que viram nulas por `set null`. Índices nas FKs.

`gallery_events`: `id`, `client_id`, `gallery_id` (cascade), `kind`, `reviewer_id`, `user_id`, `item_id`
(set null), `ip` e `user_agent` (≤ 300) só em `opened`, `pin_failed`, `link_locked`, `submitted`,
`downloaded_item` e `zip_downloaded`, `details` jsonb (contagens e motivo; nunca token, PIN ou URL),
`created_at`. Índices `(gallery_id, created_at)`, `(created_at)`, FKs. Os corações não viram evento;
"abriu" no máximo um por pessoa a cada 30 min (`recordPublicOpen`).

`gallery_downloads` (.zip): `id`, `ulid`, `client_id`, `gallery_id` (cascade), `release_version`,
`status` (`'pending'`), `item_count`, `estimated_bytes` bigint, `size_bytes` bigint null, `path`
(`clients/<id>/galerias/<gUlid>/zip/<dUlid>.zip`), `error_message`, `requested_by_reviewer_id` e
`requested_by_user_id` (set null), `started_at`, `finished_at`, `expires_at`, timestamps. Índices:
**unique** parcial `(gallery_id, release_version) where status in ('pending','ready')`,
`(status, expires_at)`, FKs.

**F.3.3 Tabelas existentes que mudam.** Nenhuma coluna nova em tabela do Laravel.
- `settings`: chaves `galleries.watermark_default` (`WatermarkConfig`) e `galleries.watermark_logo`
  (`{ sha256 }`), com `client_id` nulo, gravadas por funções do módulo com upsert `ON CONFLICT (key,
  client_id)` (o unique `nullsNotDistinct` existe); **não** passam por `writeAgencySetting` (recusa chave
  fora de `AGENCY_SETTING_KEYS`).
- `NotificationType`: `GallerySelectionSubmitted` e `GalleryDeadlinePassed`; `data` sempre com
  `client_ulid` e `gallery_ulid`.
- `MorphType.Gallery = 'gallery'` (fora de `LARAVEL_MORPH_CLASSES`); auditoria por `auditWebappChange` e
  `recordActivity`, sempre com `properties.client_id`.
- `media_assets` e `media_folders`: sem schema novo; muda o comportamento da entrega e da exclusão (F.9).

**F.3.4 `WatermarkConfig` e hash** (`src/shared/rules/galleries.ts`):

```ts
type WatermarkConfig =
  | { kind: 'text'; text: string /* 1–40 */; opacity: number /* 0.10–0.60, padrão 0.25 */; size: 'sm' | 'md' | 'lg' }
  | { kind: 'logo'; logoSha256: string; opacity: number; size: 'sm' | 'md' | 'lg' };

watermarkHash(config) = sha256(canonicalJson(config) + WATERMARK_RENDERER_VERSION)
```

A galeria nasce com **uma cópia** do padrão da agência (mudar o padrão não mexe nas existentes, e a tela
diz isso). A logo fica em `agencia/marca-dagua/<sha256>.webp`, nunca sobrescrita.
`WATERMARK_RENDERER_VERSION = 1`; mudar o desenho sobe a versão.

### F.4 Permissões

Matriz em A.1 (`galleries.view`, `galleries.manage`, `galleries.share`, `galleries.deliver`; e
`approvals.decide`/`comments.create` no portal).

**Policies** (`src/server/authz/policies/`, `definePolicy`, `allows`, `allowsGlobally`, `isAgency`,
`isClient`):
- `galleryPolicy` (registro `{ clientId, status, containsPatients }`): `viewAny` =
  `allowsGlobally(galleries.view)`; `view` = `allows(galleries.view, clientId)` e, para usuário de
  cliente, `status !== 'draft'` e, com paciente, só quem tem `approvals.decide`; `create` = `isAgency &&
  allowsGlobally(galleries.manage)`; `update` = `isAgency && allows(galleries.manage)`; `delete` =
  `isAgency && allows(galleries.share)`; extras `share`, `deliver`, `viewActivity`, `decide`
  (`isClient && view && approvals.decide`), `suggest` (`isClient && view && comments.create`),
  `download` (`view`; a liberação é conferida no caso de uso).
- Filhos (pai nulo nega): `galleryItemPolicy` (view da galeria; update/delete do update);
  `galleryReviewerPolicy` (view = `viewActivity`; create/update/delete = `share`);
  `galleryCommentPolicy` (create por `decide`/`suggest` ou `update`; update = resolver, agência);
  `gallerySubmissionPolicy` (view = `viewActivity` ou o decisor do portal; create só pelo caso de uso;
  update/delete sempre falsos; extra `markPaid` = `deliver`); `galleryDownloadPolicy` (de `download`).
- **Registro:** `WEBAPP_POLICIES_BY_TABLE` ganha `galleries`, `gallery_items`, `gallery_reviewers`,
  `gallery_comments`, `gallery_submissions`, `gallery_downloads`; `TABLES_WITHOUT_POLICY` ganha
  `gallery_selection_items` ("a escolha; quem decide é a GalleryPolicy (decide/share)"),
  `gallery_suggestions` ("sugestão; GalleryPolicy (suggest)") e `gallery_events` ("atividade;
  GalleryPolicy (viewActivity)").
- **Navegação:** `CAN_OPEN.galleries` e `PORTAL_CAN_OPEN.galleries` = `can(ctx, galleryPolicy, 'viewAny')`.

**O link é a credencial.** O caso de uso confere o link (válido, papel, galeria e cliente ativos) e
consulta com `clientRestrictedContext(clientId)` + `tenantScope`, como o link mágico.

| Pode | Não pode |
|---|---|
| Ver prova e grade **com marca** das fotos da sua galeria | Ver original, preview de 1080 px ou miniatura da biblioteca, ou receber o ULID de uma mídia |
| Decisor: incluir e tirar da escolha, comentar, enviar | Quem sugere: enviar (403 "Quem envia a escolha é Dra. Ana. Você pode sugerir fotos e pedir ajustes.") |
| Quem sugere: sugerir e comentar | Mudar depois de enviada, reabrir, ver a atividade, ver os outros links, e-mails e telefones |
| Baixar o liberado e pedir o .zip das liberadas | Baixar o não liberado; ver outra galeria (mesmo do mesmo cliente); ver rascunho |

O decisor vê só o primeiro nome de quem sugeriu ("Júlia sugeriu").

### F.5 Casos de uso e consultas

**Onde fica.** `src/server/modules/galleries/`: `actions/*.ts`, `queries.ts`, `records.ts` (carregar por
ULID sem escopo e travar), `transition.ts`, `access.ts` (resolver o link, cookie, ator do portal),
`media.ts` (arquivo das rotas), `watermark.ts`, `proofs.ts`, `zip.ts`, `routines.ts`, `notify.ts`,
`form-actions.ts`. Fora: Zod em `src/shared/schemas/galleries.ts` (texto sem NUL), regras em
`src/shared/rules/galleries.ts`, tipos de tela e `GALLERY_ROUTES` em `src/shared/galleries-view.ts`,
Server Actions finas em `src/app/_actions/galleries.ts` (agência e portal) e
`src/app/_actions/gallery-link.ts` (públicas, com o token amarrado por `.bind(null, token)`, como
`decidirPorLink`).

**Padrão (agência):** `parseInput` → carregar por ULID **sem escopo** (inexistente 404; cliente
arquivado 404, como `resolveMediaFile`) → `assertCan` (403 `FORBIDDEN_MESSAGE`) → `withTransaction` com
as travas → `auditWebappChange`/`recordActivity` com `properties.client_id` → `MailOutbox` com `flush()`
depois do commit, sempre com `clientUlid`.

**Ordem das travas** (igual à da exclusão LGPD, A.14): `galleries` → `gallery_items` →
`gallery_reviewers` → `gallery_downloads` → `media_folders` → `media_assets` (FOR SHARE). A galeria é
travada com `.for('no key update')` (`LockStrength` do drizzle-orm 0.45.4), que serializa os casos de uso
sem bloquear o `FOR KEY SHARE` das FKs de `gallery_events` e `gallery_selection_items`.

**Erros:** `ConflictError` (409), `GoneError` (410), `ForbiddenError`, `NotFoundError`,
`ValidationError` (422), `RateLimitedError` (429), `ServiceUnavailableError` (503).

**F.5.1 Agência**

| Caso de uso | Entrada (Zod) | Autoriza | Transação, travas e efeitos | Erros |
|---|---|---|---|---|
| `createGallery` | `{ clientUlid, title, mode, sessionDate?, includedCount? (1–1000), allowExtras, extraPrice? (BRL → centavos, 0–1.000.000), dueLocal?, deadlineRule, expiresOn?, containsPatients, message? }`; data local → UTC por `localInputToUtc(v, displayTimezone(client.timezone))` | `clientPolicy.view` + `galleryPolicy.create` + `update({clientId})` | cliente ativo; cria "Galerias" (se faltar) e "Galerias › {título}" na mesma transação por `insertFolderInTx` (extraído de `media/actions/folders.ts`, com `lockSiblings`/`assertNameFree`; título repetido ganha " (2)"); copia `galleries.watermark_default` e grava o hash; auditoria `created` | 404 cliente; 422 (textos de F.2.1-A) |
| `updateGallerySettings` | campos parciais + `lockVersion` | `update`; pacote, preço, prazo e validade com a galeria publicada exigem `share` | `UPDATE … lock_version = lock_version + 1 WHERE id = $1 AND lock_version = $v` (0 linhas → 409); pacote/preço com `submitted`/`delivered` → 409; prazo mudou → `deadline_reminder_stage = 0`, `deadline_handled_at = null`; validade mudou → `expiry_notice_stage = 0` | 409 "Outra pessoa salvou esta galeria enquanto você editava. Recarregue a página e salve de novo."; 409 "A escolha já foi enviada com o pacote de 25 fotos e R$ 40,00 por extra. Reabra a seleção para mudar o pacote ou o preço." |
| `saveGalleryWatermark` | `{ galleryUlid, watermark, watermarkOnGrid, lockVersion }` | `update` | novo hash; depois do commit, `enqueueMany` de `generate-gallery-proof` para as provas com hash diferente | 409 lock |
| `saveAgencyWatermarkDefault` / `uploadWatermarkLogo` | config / PNG ou WebP ≤ 2 MB | `settingPolicy` (`settings.manage`) | upsert em `settings`; logo por `prepareLogo` (`clients/logo-image.ts`, WebP com alfa) em `agencia/marca-dagua/<sha256>.webp` | textos de `CLIENT_MESSAGES.logo*` |
| `attachUploadedItem` | `{ galleryUlid, role: 'proof' \| 'final' }` + `StoredMedia` | `update` (conferido **antes** de ler o corpo, com `resolveUploadTarget`) | chamado por `uploadMediaRequest` depois de `storeUploadedMedia`, em transação própria; galeria `draft`/`open`/`delivered`; mídia FOR SHARE (sem `deleted_at`, mesmo cliente); `INSERT … ON CONFLICT (gallery_id, media_asset_id) DO NOTHING`; teto de 1.000; com `final`, pareia por `filename_stem` (`matchFinal`); depois do commit, enfileira a prova (foto) | 409 "A foto foi para a biblioteca, mas não entrou na galeria…"; 422 teto |
| `addItemsFromLibrary` | `{ galleryUlid, assetUlids[1..500] }` | `update` | em lote (FOR SHARE) | 404 "Algumas fotos não estão mais na biblioteca. Atualize a página e tente de novo." |
| `removeGalleryItems` | `{ galleryUlid, itemUlids[1..500] }` | `update` | só `draft`/`open`; cascata leva escolha, sugestões e comentários; soma `selection_version`; arquivos apagados depois do commit | 409 "A escolha já foi enviada. Reabra a seleção para mudar as fotos." |
| `setItemHighlight` | `{ itemUlid, highlighted }` | `update` | `UPDATE` | — |
| `setItemFinal` / `setExternalFinalUrl` | `{ itemUlid, assetUlid \| null }` / `{ itemUlid, url }` | `update` | foto liberada soma `release_version` | 422 "Use um link que comece com https://." |
| `saveGalleryReviewer` | `{ galleryUlid, reviewerUlid?, name, email?, phone?, role }` | `share` | galeria FOR NO KEY UPDATE; publicada → emite token (`issuePublicToken` + `encryptSecret`) | 422 "Informe o nome da pessoa."; 409 e-mail repetido |
| `issueReviewerLink` | `{ reviewerUlid, sendEmail }` | `share` | reviewer FOR UPDATE: troca hash e cifrado, `link_version + 1`, zera revogação, trava e falhas; evento `link_issued`; e-mail `gallery-invite` opcional | 409 "Esta pessoa entra pelo portal e não usa link." |
| `revokeReviewerLink` / `unlockReviewerLink` | `{ reviewerUlid }` | `share` | `link_revoked_at` / `locked_at = null, pin_failures = 0` | — |
| `removeGalleryReviewer` | `{ reviewerUlid }` | `share` | DELETE; sugestões em cascata; escolha e comentários ficam com o nome copiado | 409 "Esta é a única pessoa que decide. Adicione outra antes de remover." |
| `setGalleryPin` / `revealGalleryPin` | `{ galleryUlid, enabled }` / `{ galleryUlid }` | `share` | PIN de 6 dígitos (`randomInt`), `encryptSecret`, `pin_version + 1`, `pin_changed_at`, `pin_failures = 0` nos links; Ver PIN: `decryptSecret` + auditoria `pin_revealed` sem o valor | 422 "Galeria com fotos de paciente precisa de PIN." |
| `publishGallery` | `{ galleryUlid, notifyByEmail }` | `share` | pré-condições de F.2.1-E; `transitionGallery` (`draft` → `open`, ou → `delivered` no modo entrega, com `released_at` em todas e `release_version + 1`); emite os tokens que faltam | 422 (F.2.1-E) |
| `reopenSelection` | `{ galleryUlid, reason (5–500), newDueLocal? }` | `share` | `submitted`/`delivered` → `open`; a última submissão recebe `reopened_*`; `round + 1`; e-mail `gallery-reopened` | 409 "A seleção já está aberta." |
| `registerSelectionOnBehalf` | `{ galleryUlid, itemUlids[], reason (3–300), expectedSelectionVersion }` ("Colar lista": `parsePastedSelection`) | `share` | substitui a escolha e cria a submissão `channel = 'agency'` com IP e navegador de quem está na agência; e-mail ao decisor | 409 versão |
| `markExtrasPaid` | `{ submissionUlid, note? }` | `deliver` | `extras_paid_*` só se nulo | 409 "As extras já estavam marcadas como pagas em 23/12 por Rafael."; 409 "Esta escolha não tem fotos extras." |
| `releaseDownloads` | `{ galleryUlid, scope: 'selection' \| 'all' \| 'items', itemUlids?, unpaidReason?, expectedReleaseVersion }` | `deliver` | `releaseCheck` (F.5.4): passando de `included_count` sem extras pagas, exige `unpaidReason`; grava `released_at/by`, soma `release_version`, transita para `delivered`; downloads velhos → `expired` (arquivos apagados depois do commit); e-mail `gallery-released` | 409 "2 fotos extras ainda não foram marcadas como pagas. Marque como pagas ou informe o motivo para liberar mesmo assim."; 409 "Outra pessoa liberou fotos enquanto você decidia. Confira a lista de novo." |
| `resolveGalleryComment` / `replyToGalleryComment` | `{ commentUlid, resolved }` / `{ itemUlid, body }` | `update` | simples | — |
| `closeGallery` / `reactivateGallery` | `{ galleryUlid }` / `{ galleryUlid, expiresOn? }` | `share` | `transitionGallery`; reativar exige validade futura e reenfileira provas expurgadas | 422 "A data de disponibilidade já passou. Escolha uma nova data para reabrir." |
| `deleteGallery` | `{ galleryUlid, confirmTitle }` | `delete` | só `draft`/`closed`; DELETE em cascata; depois do commit `removeTree('clients/<id>/galerias/<gUlid>')` | 409 "Encerre a galeria antes de excluir."; 422 "Digite o título da galeria para confirmar." |

**F.5.2 Link e portal.** `resolveGalleryLink(token, now)` (`access.ts`): `parsePublicToken` (lixo não
consulta) → busca por `token_hash` → confere pessoa, galeria e cliente → `ok | not_found | revoked |
locked | needs_pin | expired | closed` (`visitorAccessState`). No portal, `portalGalleryActor(ctx,
galleryUlid)` confere `galleryPolicy.view` e insere o reviewer com `user_id` (`ON CONFLICT DO NOTHING`):
`decider` se `can(decide)`, senão `reviewer`.

| Caso de uso | Entrada | Confere | Transação e efeitos | Erros |
|---|---|---|---|---|
| `enterGallery` (`entrarNaGaleria`) | `{ pin?: /^\d{6}$/ }` + token | `throttle(galleryEnter, rateLimitIp(ip))`; estado do link | Com PIN: `reserveRateLimit(galleryPin, reviewerUlid)` + `reserveRateLimit(galleryPinIp, ip)` → `decryptSecret` + `safeEqual`; erro: `UPDATE … pin_failures = pin_failures + 1, locked_at = CASE WHEN pin_failures + 1 >= 10 THEN now() END … RETURNING` e evento `pin_failed`/`link_locked` com IP; acerto: `release()` e `pin_failures = 0`. Sempre: cookie de sessão (F.8.3), `first/last_opened_at`, evento `opened` (`recordPublicOpen`, 30 min) | textos de F.2.3; 429; 503 |
| `registerGalleryOpen` | — | sessão | depois da hidratação, nas visitas com cookie | — |
| `setSelected` | `{ itemUlid, selected }` | decisor (link) ou `decide` (portal); `throttle(galleryAction)` | `UPDATE galleries SET selection_version = selection_version + 1, last_activity_at = now() WHERE id = $1 AND status = 'open' RETURNING …` (0 → 409 com o motivo); `isSelectionLocked` → 409; sem extras e no limite → 409; `INSERT … ON CONFLICT DO NOTHING` ou `DELETE`; devolve `{ selectionVersion, summary }` | 403 (quem sugere); 409 |
| `setSuggested` | `{ itemUlid, suggested }` | quem sugere ou `suggest` | `status = 'open'` | 409 |
| `commentOnItem` | `{ itemUlid, shortcut?, body? }` | qualquer pessoa válida | `status = 'open'`; INSERT com `round`; sem e-mail por comentário | 422 "Escolha um atalho ou escreva o pedido."; 409 "Sua escolha já foi enviada. Para pedir ajustes, fale com a {agência}." |
| `submitSelection` | `{ expectedSelectionVersion, acknowledgeExtras }` | decisor ou `decide`; `throttle(gallerySubmit)` | galeria FOR NO KEY UPDATE; já enviada pela mesma pessoa com o mesmo `snapshot_sha256` → devolve (idempotente); `open`, não travada, versão igual, ≥ 1 foto; `extrasOf()`; extras exigem o aceite; insere a submissão; `transitionGallery` → `submitted`; notificação in-app na transação; depois: e-mail e push à equipe e comprovante a quem enviou | 409 versão / já enviada / preço mudou / travada; 422 "Escolha ao menos uma foto antes de enviar."; 422 "Confirme que está de acordo com as 2 fotos extras (R$ 80,00) antes de enviar." |
| `requestGalleryZip` | — | `download`; ≥ 1 liberada; não encerrada; `throttle(galleryZip, galleryUlid)` | estima bytes; `statfs(STORAGE_PATH)` exige livre ≥ estimado × 1,1 + reserva; `INSERT … ON CONFLICT` no unique parcial → devolve o existente; `build-gallery-zip` com `jobId` fixo; evento `zip_requested` | 409 "Ainda não há fotos liberadas para baixar."; 503 "O servidor está sem espaço para montar o arquivo agora. Baixe as fotos uma a uma; a {agência} já foi avisada." |

**F.5.3 Consultas** (`queries.ts`): `listGalleries(ctx, { clientUlid?, status?, page })` (`tenantScope`,
contadores, prazo, última atividade); `listClientGalleries` (5 últimas); `getGalleryAdmin` (pessoas sem
token: "Link ativo desde…/desativado/bloqueado"); `getGallerySelection`; `getGalleryActivity` (50 por
página, resumo por pessoa); `getSelectionExport` (CSV por `buildCsv` + `csvText` e a lista do Lightroom);
`getGallerySubmission`; `galleryDashboardSummary` (escolhas para entregar, seleções paradas há mais de 7
dias, prazos nos próximos 3 dias); `getVisitorGallery` / `getPortalGallery` (sem id interno; acima de 300
itens pagina de 120); `listPortalGalleries` (`status <> 'draft'`, sem paciente para quem não decide);
`portalPendingGalleries` (cartão do "Seu painel").

**F.5.4 Regras puras** (`src/shared/rules/galleries.ts`, com testes): `extrasOf({ selected, included,
allowExtras, priceCents })` → `{ extras, totalCents, blocked }`; `selectionCounterText`; `releaseCheck({
included, alreadyReleased, toRelease, extrasPaid })` → `ok | needs_reason(extraCount)`;
`galleryTimeState`, `isSelectionLocked`; `nextReminderStage` (sobre `dueReminderStage`: 3 dias antes,
no dia a partir das 09:00 locais, 2 dias depois); `nextExpiryNotice`; `visitorAccessState`;
`watermarkHash`, `watermarkTileOffset(itemUlid, tileSize)`; `filenameStem`, `matchFinal` (caixa e
sufixos `-editada`, `-edit`, `_edit`, `-final`, ` (1)`; `ambiguous` com 2 candidatos), `naturalCompare`;
`lightroomList` (", "); `parsePastedSelection` ("12, 15 e 33", "#12", "IMG_1203 IMG_1207", com extensão);
`zipEntryName` (sem `/`, `\`, `..` nem controle; repetido vira "IMG_0001 (2).jpg");
`whatsAppGalleryText` (+ `whatsAppUrl`); `GALLERY_MESSAGES`.

### F.6 Rotas e telas

**F.6.1 Rotas**

| Rota | Tipo | Acesso | Notas |
|---|---|---|---|
| `/painel/galerias` | página | `viewAny` (agência) | filtros Cliente e Status (inclui "Prazo vencido"); vazio: "Nenhuma galeria ainda. Crie a primeira com 'Nova galeria' e envie as fotos da sessão." |
| `/painel/galerias/nova?cliente=` | página | `create` | |
| `/painel/galerias/[ulid]?aba=fotos\|pessoas\|escolha\|entrega\|atividade\|configuracoes` | página | `view` | `generateMetadata` com `titleOrHttpInterrupt` |
| `/painel/galerias/[ulid]/comprovante/[rodada]` | página | `gallerySubmissionPolicy.view` | CSS de impressão, "Imprimir ou salvar em PDF" |
| `/painel/configuracoes` (seção "Galerias") | página | `settings.manage` | marca padrão e logo |
| `/api/galerias/[ulid]/escolha.csv` | GET | `viewActivity` | `attachment` "Escolha - {cliente} - {título}.csv", `nosniff`, `no-store` |
| `/api/galerias/[ulid]/previa-marca?item=&config=` | GET | `update`; `watermarkPreview` | WebP de 800 px na hora, sem gravar |
| `/api/galerias/marca-dagua/logo` | GET/POST | `settings.manage` | |
| `/api/galerias/itens/[ulid]/[variante]` (`grade` \| `prova` \| `arquivo`) | GET | sessão + `view`; `arquivo` exige `released_at` para usuário de cliente | `fileResponse` com `Range`, `private, no-cache` + ETag |
| `/api/galerias/entregas/[ulid]` | GET | sessão + `download` | .zip pronto |
| `/api/midia/enviar?cliente=&pasta=&galeria=[&papel=final]` | POST (existe) | sessão + `update` na galeria | continua fora do matcher |
| `/galeria/[token]` | página pública | link | `publicPageMetadata({ title: 'Suas fotos · {agência}' })`; `PublicShell`; sem `og:image` |
| `/galeria/s/[pessoa]/midia/[item]/[variante]` (`grade` \| `prova`) | GET | cookie `rjg_<pessoa>` | `private, max-age=600`; vídeo com `Range` |
| `/galeria/s/[pessoa]/baixar/[item]` | GET | cookie + `released_at` | `attachment` com o nome do arquivo entregue, `Range`, `private, no-store` |
| `/galeria/s/[pessoa]/pacote/[download]` | GET | cookie | .zip pronto |
| `/galeria/not-found.tsx` | 404 da área | | |
| `/portal/galerias`, `/portal/galerias/[ulid]` | páginas | `view` (cliente) | o mesmo `GalleryViewer` |

**F.6.2 Navegação:** A.18 (Galerias depois de Biblioteca, ícone `Images`; "Fotos" no portal, na barra
inferior). Página do cliente: seção "Galerias" com **Nova galeria** e as 5 últimas.

**F.6.3 Componentes** (`src/components/galleries/`): visitante e portal (`viewer/`):
`gallery-viewer.tsx` (grade, filtros, coração otimista com `useOptimistic` + `callActionSafely`),
`photo-lightbox.tsx` (deslizar, setas, Esc, foco devolvido), `selection-bar.tsx` (`aria-live="polite"`),
`review-sheet.tsx`, `pin-form.tsx`, `welcome.tsx`, `delivered.tsx`; agência (`admin/`): `gallery-form.tsx`,
`items-grid.tsx`, `gallery-uploader.tsx` (envolve o `MediaUploader`), `people-section.tsx`,
`selection-tab.tsx`, `release-dialog.tsx`, `activity-list.tsx`, `copy-lightroom-button.tsx`;
`watermark-form.tsx` (também em Configurações). Primitivos de `src/components/ui` e os compartilhados de
A.19. Identidade: papel e tinta; REC RED só no coração marcado, no foco e no [•] (texto no acento em
`brand-600`, 4,9:1 no papel); "Enviar minha escolha" em tinta; títulos em Inter Tight; contadores em
JetBrains Mono (`.eyebrow`: "GALERIA · 300 FOTOS"). Acessibilidade: coração com `aria-pressed` e rótulo
"Incluir IMG_0042 na escolha"; 44 px; sem rolagem lateral entre 320 e 390 px; dissuasão só na prova
(`draggable={false}`, `contextmenu` bloqueado, `-webkit-touch-callout: none`), nunca nos botões de baixar.

**F.6.4 Wireframes (390 px)**

```
Cliente: grade                          Cliente: foto ampliada
┌──────────────────────────────────┐    ┌──────────────────────────────────┐
│ [•] RECJOTA                      │    │ ✕                   Foto 37/300  │
│ GALERIA · 300 FOTOS              │    │ ┌──────────────────────────────┐ │
│ Sessão consultório, dezembro     │    │ │ prova 1600 com mosaico ‹  ›  │ │
│ Pacote: 25 fotos · extra R$ 40,00│    │ └──────────────────────────────┘ │
│ Escolha até sex., 15/01, 18:00   │    │ IMG_1237                         │
├──────────────────────────────────┤    │ [ ♡ Incluir ]    [ Pedir ajuste ]│
│ (Todas 300)(Destaques 40)(Esc.12)│    │ (Clarear)(Retocar pele)(Cortar)  │
│ ┌────────────┐ ┌────────────┐    │    │ (Endireitar)(Trocar por parecida)│
│ │ ░ prova ░  │ │ ░ prova ░ ★│    │    │ [ Outro pedido…                ] │
│ │         ♥  │ │         ♡  │    │    │ As prévias têm marca d'água. As  │
│ │Júlia sugeriu│ │ 1 pedido   │    │    │ fotos finais vêm depois da       │
│ └────────────┘ └────────────┘    │    │ escolha.                         │
├──────────────────────────────────┤    └──────────────────────────────────┘
│ 12 DE 25 INCLUÍDAS               │
│ [     Enviar minha escolha     ] │
└──────────────────────────────────┘

Cliente: revisar e enviar               Agência: detalhe (celular)
┌──────────────────────────────────┐    ┌──────────────────────────────────┐
│ ‹ Voltar       Revise sua escolha│    │ ‹ Clínica Vida                   │
│ 27 fotos                         │    │ Sessão consultório, dezembro     │
│ 25 incluídas + 2 extras ×        │    │ ESCOLHA ENVIADA · RODADA 1       │
│ R$ 40,00 = R$ 80,00              │    │ 27 de 25 incluídas · 3 ajustes   │
│ [▢][▢][▢][▢][▢][▢] …             │    │ (Fotos)(Pessoas)(Escolha)(Entr.)›│
│ 3 pedidos de ajuste              │    ├──────────────────────────────────┤
│ ☐ Estou de acordo com as 2 fotos │    │ Dra. Ana enviou 27 fotos         │
│   extras (R$ 80,00).             │    │ 22/12 às 14:03 · 25 + 2 extras   │
│ Depois de enviar, a escolha fica │    │ Extras: R$ 80,00 · não pagas     │
│ travada.                         │    │ [Copiar nomes para o Lightroom]  │
│ [Voltar e ajustar][Enviar minha…]│    │ [Baixar CSV] [Ver comprovante]   │
└──────────────────────────────────┘    │ [Marcar extras como pagas]       │
                                        │ [Reabrir seleção][Liberar downl.]│
                                        └──────────────────────────────────┘
```

As telas de PIN, liberado, nova galeria e marca d'água seguem os mesmos padrões (PIN com
`OtpInput`-like de 6 casas, "Baixar todas (.zip, ~410 MB)" com a dica de celular, formulário com "Mais
opções" recolhido, prévia da marca com "Dificulta, mas não impede prints. Vale para galerias novas.").

### F.7 Jobs e rotinas

Onde mexer: `QueueName`, `JobName`, `jobDefinitions` em `src/server/jobs/queues.ts`; processadores em
`src/worker/processors.ts`; `QUEUE_CONCURRENCY` em `src/worker/main.ts` `[F1]`; `schedulers` `[F1]`.
Payload só com ids; processadores descartam o que sumiu; `jobId` por `jobIdFor`. Filas novas:
`galleries` (concorrência 1, provas, CPU) e `deliveries` (concorrência 1, .zip, E/S).

| Job / rotina | Fila | Payload e `jobId` | O que faz | Idempotência e falhas |
|---|---|---|---|---|
| `generate-gallery-proof` | `galleries` | `{ itemId, watermarkHash }`; `jobIdFor(name, itemId, hash12)` | lê o original (`storage.absolutePath`), gera prova e grade (F.7.1) em caminho com `hash8`; `UPDATE gallery_items … WHERE id = $1 AND (SELECT watermark_hash FROM galleries …) = $hash RETURNING` os caminhos antigos; apaga o antigo depois do commit | hash mudou → descarta; `MediaReadError('unreadable')` → `failed`; `tool_missing`, disco ou banco → lança e fica `pending`; item ou cliente sumiu → apaga o que gravou |
| `build-gallery-zip` | `deliveries` | `{ downloadId }` | confere `pending` e `release_version` (diferente → `expired`); `statfs`; grava em `storage.temporaryPath('galeria-zip', '.zip')` com `new ZipArchive({ store: true, forceZip64: estimado > 4 GiB })` (archiver 8.0.0) e `appendAndWait`/`appendStoredFile`, extraídos de `lgpd/export.ts` para `src/server/lib/zip-stream.ts`; leitura por `openForRead`; `moveIn`; `UPDATE … status = 'ready', expires_at = now() + 7d WHERE status = 'pending' RETURNING` (0 → apaga); e-mail `gallery-zip-ready` | falha → `failed` + texto acionável; interrompido no deploy (48 s de `jobsTimeoutMs`) → recomeça do zero; `.part` órfão sai em `cleanupTemporaryMedia` |
| `gallery-routines` | `default` | `{}`; agendador `galerias-rotina` (`25 * * * *`) | lembretes de prazo (claim por estágio), prazo vencido (`GalleryDeadlinePassed`), avisos de expiração, vencidas → `closed`, .zip vencidos → `expired`, provas `pending` há mais de 15 min → reenfileira | só contagens; `withoutClientText`; pula com a lista da guarda pendente |
| `gallery-cleanup` | `default` | `{}`; agendador `galerias-limpeza` (`40 3 * * *`) | prova e grade de galerias encerradas há mais de 90 dias (volta a `pending`); `gallery_events` com mais de 365 dias (`pin_failed`/`link_locked`, 90), em lotes de 1.000 com `SKIP LOCKED`; pastas `clients/<id>/galerias/<ulid>` sem linha → `removeTree` | idem |
| `send-mail` / `send-push` | existentes | | templates novos (F.9) | `clientUlid` obrigatório |

Os agendadores novos não entram em `INSTAGRAM_ROUTINES`.

**F.7.1 Marca d'água** (`watermark.ts`, sharp 0.35.6): base `sharp(abs, { limitInputPixels:
MEDIA_MAX_INPUT_PIXELS, sequentialRead: true, animated: false }).rotate()` + `resize({ width: 1600,
height: 1600, fit: 'inside', withoutEnlargement: true })`, sem `withMetadata` (EXIF e GPS ficam de fora).
Bloco de texto: SVG gerado no código com escape XML, `font-family="Noto Sans, Liberation Sans,
sans-serif"` (fontes já no `Dockerfile`), `fill-opacity`; de logo: o WebP por sha com `ensureAlpha()` e
`linear([1,1,1,α],[0,0,0,0])`; depois `.rotate(-30, { background: transparente })`, espaçamento por
`extend` e deslocamento `watermarkTileOffset(itemUlid)`. Composição `.composite([{ input: tile, tile:
true, gravity: 'northwest' }])`; prova `.webp({ quality: 75 })`; grade `resize({ width: 480 })` +
`.webp({ quality: 70 })`, com marca só se `watermark_on_grid`. Vídeo: sem processamento; a grade usa o
`local_thumb_path` da biblioteca.

**F.7.2 Custo estimado** (VPS de 4 vCPU e SSD; medir no ensaio): por sessão de 300 fotos, originais ≈
3,6 GB, prova + grade ≈ 100 MB, derivados da biblioteca ≈ 60 MB, finais até + 3,6 GB, .zip de 30
escolhidas ≈ 400 MB por 7 dias. CPU: 0,4–0,6 s por prova de 24 MP (2–3 min para 300).

**F.7.3 Saúde `[F1]`:** A.17 (Galerias, Espaço em disco, alerta `espaco_em_disco`, "Tentar de novo" de
`build-gallery-zip` reabrindo `failed → pending`).

### F.8 Segurança e privacidade

**F.8.1 Token:** `issuePublicToken()` (64 caracteres, ~381 bits); `token_hash` (busca, unique) e
`token_encrypted` (AES-256-GCM com a `APP_KEY`, fora do banco) para "Copiar link", "Lembrar pelo WhatsApp"
e lembretes; o cifrado nunca sai em tela de cliente, log, exportação ou CSV. URL por `publicLinkUrl`.
Validade = a da galeria + revogação. Reemitir troca hash e cifrado e soma `link_version` (as sessões caem
na hora); revogar grava `link_revoked_at`; tudo é relido em cada página, mídia e download. O ULID nunca
é segredo.

**F.8.2 PIN:** um por galeria, 6 dígitos gerados pelo sistema, `encryptSecret`, conferido com
`safeEqual` depois de `decryptSecret`; "Ver PIN" auditado sem o valor. Força bruta: `galleryPin` (5 por
15 min por pessoa, `reserveRateLimit`), `galleryPinIp` (20 por hora por IP) e trava persistente com 10
erros seguidos (incremento atômico com `RETURNING`): no máximo 10 palpites em 10⁶ antes de a agência
intervir. Trocar o PIN soma `pin_version` (sessões caem, falhas zeram). Nunca em log, URL, CSV, convite
ou exportação (`pin_encrypted` em `EXPORT_OMITTED_BY_TABLE`; `pin` e `encrypted` no logger). PIN por
e-mail: depois, com o núcleo `email-otp` da Fase 3.

**F.8.3 Sessão do visitante:** cookie `rjg_<ulid da pessoa>` = `signPayload({ r, lv: link_version, pv:
pin_version }, { purpose: 'gallery-session', expiresInSeconds })`; 12 h com PIN, 30 dias sem PIN, nunca
além de `expires_at`; `HttpOnly`, `Secure` em produção (critério de `sessionCookieOptions`),
`SameSite=Lax`, `Path=/galeria`; só a Server Action `entrarNaGaleria` grava (`cookies()` assíncrono).
Toda mídia ou download confere assinatura, `lv` e `pv` atuais, pessoa/galeria (`open`/`submitted`/
`delivered`, sem expirar)/cliente válidos e que o item é da galeria da pessoa **e** do mesmo `client_id`.
Cookie de A com item de B → 404. `SameSite=Lax` impede hotlink.

**F.8.4 Limites** (`RATE_LIMITS`): `galleryPage` 120/10 min por IP; `galleryEnter` 30/10 min por IP;
`galleryPin` 5/15 min por pessoa; `galleryPinIp` 20/h; `galleryAction` 600/10 min por pessoa;
`gallerySubmit` 10/h; `galleryDownload` 600/h por pessoa; `galleryZip` 5/h por galeria;
`watermarkPreview` 30/10 min por usuário. Imagens não passam pelo Redis. Redis fora → 503.

**F.8.5 Cabeçalhos:** `/galeria/` em `PUBLIC_TOKEN_PREFIXES` (A.4): `Referrer-Policy: no-referrer`,
`X-Robots-Tag: noindex, nofollow, noarchive`, `X-Frame-Options: DENY` e `frame-ancestors 'none'`,
aplicados pelo proxy; Metadata com `referrer` e `robots`. CSP atual basta; `public/sw.js` só guarda
`_next/static` e ícones. Caddy: `galeria` no regex (todo o caminho depois de `/galeria/` vira
`[REDACTED]`), com caso em `scripts/check-caddy-logs.sh`.

**F.8.6 O que nunca vaza:** original antes da liberação (rotas públicas só leem `proof_path` e
`grid_path`); defesa em profundidade em `resolveMediaFile` para contexto não agência (mídia em
`gallery_items` como item ou final, com `released_at` nulo, e fora de `post_media` de post não excluído →
404, em todas as variantes); dados de outro cliente (filtro por `client_id` e `gallery_id`;
`tenantScope`; ULID direto → 403 no painel/portal, 404 no público); outras pessoas (só o primeiro nome);
metadados (sem EXIF/GPS); logs (token, PIN, cookie e cifrados nunca); prévia de link (sem `og:image`,
título genérico, GET sem efeito).

**F.8.7 LGPD, evidência e retenção:** aviso de uso dos dados na entrada e no PIN; comprovante em
`gallery_submissions` com `snapshot_sha256 = sha256(canonicalJson({ galeria, rodada, itens ordenados,
incluídas, extras, preço, enviado_em ISO, quem }))`, protegido por trigger (reabrir preenche `reopened_*`
e abre rodada nova); galeria com paciente com PIN, validade ≤ 90 dias e invisível ao `client_viewer`.
Retenção: prova e grade 90 dias depois de encerrada; .zip 7 dias ou até a próxima liberação; eventos 365
dias (de segurança, 90); comprovantes enquanto a galeria existir; originais seguem a biblioteca.
Auditoria: `created`, `published`, `pin_changed`, `pin_revealed`, `link_issued`, `link_revoked`,
`reopened`, `selection_registered`, `released` (com `unpaidReason`), `extras_paid`, `closed`,
`reactivated`, `deleted`.

### F.9 Integrações com o que existe

- **Mídia:** `uploadMediaRequest` e `src/app/api/midia/enviar/route.ts` aceitam `galeria` e `papel`
  (autorização antes de ler o corpo) e chamam `attachUploadedItem` depois de `storeUploadedMedia`
  (duplicata entra na galeria do mesmo jeito). `deleteMediaAsset` (na mesma transação que conta
  `post_media`) conta `gallery_items` (item ou final) → 409 "Esta foto está na galeria 'Sessão
  consultório, dezembro'. Tire-a da galeria antes de excluir."
- **Aprovações:** desenho do link mágico, `rawUrlEncode` (agora em `whatsapp.ts`), `MailOutbox`;
  `revokeGalleryLinksOfEmail(tx, { email, clientIds, now })` registrado no agregador (A.4).
- **E-mails** (todos `aboutClient`, com `clientUlid`): `gallery-invite` (sensível) "Suas fotos estão
  prontas para escolher — {cliente}"; `gallery-reminder` (sensível) "Faltam 3 dias para escolher suas
  fotos" / "Hoje é o último dia para escolher" / "O prazo para escolher passou"; `gallery-expiring`
  (sensível) "Sua galeria fica disponível até {data}"; `gallery-submitted` (equipe) "Escolha recebida —
  {cliente}: {N} fotos"; `gallery-receipt` (sensível) "Recebemos sua escolha"; `gallery-reopened`
  (sensível) "Sua seleção foi reaberta"; `gallery-released` (sensível) "Suas fotos estão liberadas para
  baixar"; `gallery-zip-ready` (sensível) "Seu arquivo .zip está pronto" (link para a galeria, nunca para
  o arquivo).
- **Notificações e push:** equipe = `publishingManagers(db, clientId)` + quem criou; na transação,
  `insertNotification(tx, GallerySelectionSubmitted, userId, { client_ulid, gallery_ulid, … })`; depois,
  `outbox.push(userId, msg, { clientUlid })`, com regra nova em `src/shared/rules/push.ts` (título
  "Escolha recebida — {cliente}", `tag` com o ULID da galeria).
- **Painel inicial `[F1]`:** bloco "Galerias pedindo ação" (A.18).
- **LGPD, guarda, importador:** A.14, A.15, A.16.
- **Configurações:** seção "Galerias" (marca padrão e logo).

### F.10 Plano de testes

**Que mudam:** `policy-coverage.test.ts` (registro do webapp e contagem), `schema.test.ts`
(`EXPECTED_TABLES` 42 e as 10 colunas de enum), `tables.test.ts`, `erase.test.ts` (`withoutClientText`
com os 2 jobs), `tests/unit/docs/*` (regex do Caddy e rótulos do MANUAL), testes de navegação/cascas que
citavam "Arquivos". `permission.test.ts`, `parity.test.ts` e `audit.test.ts` **não** mudam.

**Unit** (`tests/unit/galleries/*`): `extrasOf` e `selectionCounterText` (sem pacote, abaixo, no e acima
do limite, sem extras, BRL); `releaseCheck`; `GalleryStatus.canTransitionTo` (matriz completa) e
`transitionGallery`; `nextReminderStage` e `nextExpiryNotice` (virada de dia em `America/Sao_Paulo` e
`America/Noronha`); `isSelectionLocked`; `visitorAccessState`; `watermarkHash` (estável, independe da
ordem das chaves, muda com a versão); `watermarkTileOffset`; `filenameStem`, `matchFinal`,
`naturalCompare` ("IMG_2" < "IMG_10"), `lightroomList`, `parsePastedSelection`, `zipEntryName`; CSV
contra fórmula; `webapp-permission.test.ts`; policies por papel.

**Integração** (`tests/integration/galleries/`, Postgres e Redis reais; fábricas `createGallery`,
`createGalleryItem` sobre `createMediaAsset`, `createGalleryReviewer` que devolve o token em claro):
- fluxo feliz: criar → enviar 3 fotos (`jpeg()`, `jpegWithOrientation()`) → prova → publicar → entrar →
  ♥ → enviar → reabrir → enviar (rodada 2) → liberar → baixar (bytes iguais, 206 com `Range`) → .zip
  (`readZip`);
- provas: ≤ 1600 e 480 px, sem EXIF, pixels diferentes da base, regeração só apaga o antigo depois, hash
  mudando no meio descarta, corrompido → `failed`, `tool_missing` → `pending`, item removido → arquivo
  apagado;
- tenancy: ULIDs de outro cliente → 403 (painel/portal) e 404 (público); cookie de A em item de B (mesmo
  cliente) → 404; `client_viewer` sem galeria de paciente; `client_id` do item = da galeria;
- vazamento (com mutação): `/api/midia/<asset de galeria>/original|preview|miniatura` → 404 para cliente
  antes da liberação, 200 para a agência, 200 se a mídia também está num post; `/galeria/…/midia` nunca
  entrega `local_path`; download antes da liberação → 404;
- corridas (`holdLock`, `waitForLockWaiters`): dois decisores, corações no limite, ♥ × envio, dois envios
  (uma submissão, um 409 com o nome), envio duplo idempotente, reabrir × enviar, liberar × .zip, dois
  pedidos de .zip, exclusão LGPD × enviar sem `40P01`, `lock_version` velho, excluir mídia × adicionar;
- PIN: 15 tentativas paralelas (`pin_failures` exato, `locked_at`), limite por IP, troca de PIN e
  reemissão derrubam a sessão, Redis fora → 503;
- trigger: `UPDATE` em `items`/`snapshot_sha256` recusado; `extras_paid_at`/`reopened_*` aceitos;
  `set null` passa;
- rotinas: cada lembrete uma vez mesmo com duas execuções (`useInlineMail`/`mailsTo`); prazo mudado zera;
  `lock` trava; expiração encerra; limpeza; **lista da guarda pendente → pula**;
- LGPD: 9 entradas, sem `token_hash`, `token_encrypted`, `pin_encrypted` nem caminhos; exclusão apaga
  linhas, arquivos e jobs;
- guarda: link revogado, reemitido ou com PIN trocado depois do ponto fica revogado depois do
  after-restore;
- páginas (`pages.test.ts`), logs (`captureLogger` sem token, PIN nem cookie).

**E2E** (celular 390 px e desktop): `galerias-agencia.spec.ts` (criar, enviar, prévias prontas, marca,
pessoas, publicar, copiar link, escolha, Lightroom com `navigator.clipboard`, CSV, reabrir, editadas,
liberar; criador vê "Peça a um gestor…"); `galeria-cliente.spec.ts` (link → PIN erro/acerto →
boas-vindas → filtros → ♥ anunciado → folha da extra → ajuste → revisão com caixa → enviar → travado →
baixar → .zip; quem sugere sem envio; encerrada, revogada, 404; sem conexão com `context.setOffline`);
`galeria-portal.spec.ts`; qualidade (sem transbordo em 390 e 320 px, foco devolvido, 44 px, contraste do
♥ sobre a foto com anel, teclado no visualizador); `cache-cabecalhos.spec.ts` (`/galeria/*` com
`no-referrer`, `X-Robots-Tag`, `X-Frame-Options: DENY`, `<meta name="referrer">`; arquivos com
`nosniff`); mídia sem cookie → 404; GET sem JS não conta abertura; regex do Caddy (job `docker`).

### F.11 Fatiamento

Substituído pela Parte D, seção D.2 (G1 a G14).

### F.12 Decisões, riscos, perguntas e "Depois"

**Decisões:** Parte E (E.2 e I6/I8). D19: as constantes (7 dias do .zip, 90 dias da prova, reserva de
5 GiB, `GALLERY_ZIP_MAX_BYTES` = 8 GiB) ficam em `src/shared/rules/galleries.ts`, sem variável de
ambiente nova.

**Riscos e mitigação:**

| Risco | Mitigação |
|---|---|
| Disco (4–8 GB por sessão com finais) | linha e alerta na Saúde, `statfs` antes do .zip, .zip só das liberadas por 7 dias, prova expurgada em 90 dias, pergunta sobre originais |
| CPU disputada com o web | filas com concorrência 1; publicar bloqueado com provas pendentes; `sharp.concurrency()` se doer |
| Envio de 300 fotos pelo Wi-Fi da clínica | ligação à galeria no servidor, arquivo a arquivo |
| Print e remoção de marca com IA | texto honesto; original só depois; deslocamento do padrão por foto; aviso legal (Lei 9.610, art. 107, conferir o texto antes) |
| Prévia de link (WhatsApp, Gmail) | GET sem efeito; cookie só por Server Action; `og` genérico |
| Token cifrado no banco | `APP_KEY` fora do banco; omitido na exportação; redigido no log |
| Fonte da marca ausente fora do Docker | fallback `sans-serif`; o teste confere pixel alterado |
| Decisor sem e-mail | "Lembrar pelo WhatsApp" a qualquer momento (o cifrado permite); o painel destaca quem não tem e-mail |
| Link repassado | um link por pessoa, PIN em mensagem separada, revogar e reemitir, validade |
| A guarda nova em `resolveMediaFile` muda o portal | a mídia que também está num post continua servida; e2e do portal conferidos |

**Perguntas:** E.5, itens 4 a 15.

**F.12.4 Depois:** seções/capítulos e ordenação manual; limite máximo além do pacote; "aberto em N
aparelhos"; anonimizar uma pessoa a pedido (o snapshot fica); .zip em partes; base 1600 sem marca;
logo do cliente na marca; CLI (`galleries:proofs`, `galleries:purge`, `storage:usage`); prazo de
seleção no calendário; variáveis de ambiente para os tetos; FK composta `(gallery_id, client_id)`;
formato "OR" do Windows Explorer; excluir a galeria apagando da biblioteca as fotos que não estão em
post; PIN por e-mail (núcleo `email-otp` da Fase 3).

**Notas do juiz (condensadas).** As correções do juiz da trilha continuam valendo: catálogo separado do
`Permission` (32 do PHP, admin 30); auditoria fora de `AUDITABLE_ATTRIBUTES`; só CHECK de enum; filtro do
teste de cobertura (agora por registro separado); `token_encrypted` para poder reenviar o link; página
responde 200 com o estado (410 só em ação e arquivo); `link_version` no cookie para reemitir derrubar
quem está dentro; trava persistente do PIN; liberação por contagem (`releaseCheck`) com escopo `items`;
`?galeria=` no servidor (o `onStored` do `MediaUploader` só dispara depois do lote inteiro); fila
`galleries` própria e `QUEUE_CONCURRENCY` exigindo as filas novas; rotinas classificadas em
`withoutClientText`; reenfileirar provas pendentes de hora em hora; `pin` no redact (ampliado para
`encrypted` e `token_hash`); rotas de mídia só com cookie (sem URL assinada); .zip único com `Range`,
`statfs` e teto; marca copiada na criação, logo por sha256; tabelas `gallery_participants`,
`gallery_access_links` e `gallery_releases` cortadas; exclusão definitiva só de rascunho ou encerrada;
`no-referrer` só nos prefixos públicos; erros por classe por status (agora `ConflictError`/`GoneError`);
sem FK composta; rota `/galeria/` em pt-BR; comentário com um atalho só; "Sugere e comenta"; lembretes em
estágio; ordem das travas igual à da LGPD; `insertFolderInTx` em vez de duplicar a regra das pastas.

---

## Parte G. Fase 3: Comercial (catálogo, orçamentos e contratos), desenho final revisado

> **Ajustes da integração (prevalecem sobre o texto abaixo).**
> 1. `AppPermission`/`app-permission.ts` → entradas no `WebappPermission` (já criado na Fase 2), tipo
>    `AnyPermission`; `WEBAPP_POLICIES_BY_TABLE` já existe — A.1, A.2.
> 2. `AUDITABLE_ATTRIBUTES` não muda: as 5 entradas vão para `WEBAPP_AUDITABLE_ATTRIBUTES`
>    (`auditWebappChange`) — A.6.
> 3. Todo CHECK que não é de enum entra em `INTEGRITY_CHECKS` (criado no C1), com nome
>    `<tabela>_<regra>_check` e teste de violação — A.3 (lista em G.3.5).
> 4. `document_sequences` é a forma compartilhada `(scope, year, last_value, updated_at)` com o enum
>    `DocumentSequenceScope` (`quote`, `contract`, `receivable`); funções em
>    `src/server/lib/document-sequences.ts` — A.8.
> 5. `commercial_settings.timezone` sai: vale `AGENCY_TIMEZONE` — A.8.
> 6. Código por e-mail: núcleo `src/server/auth/email-otp.ts`, template `email-otp`, chave
>    `deriveKey('email-otp')`, colunas por `otpChallengeColumns()`; a tabela continua
>    `commercial_otp_challenges` — A.5.
> 7. PDF: o invólucro com fontes, símbolo e rodapé fica em `src/server/documents/`; os construtores de
>    HTML do orçamento, do contrato e das evidências ficam em `src/server/modules/commercial/documents/`
>    — A.7.
> 8. Upload do aceite informado por `POST /api/anexos/enviar?alvo=quote_acceptance&id=<quoteUlid>`, fora
>    do matcher do proxy (a rota `/api/comercial/aceites/anexo` passaria pelo corte de 3 MB) — A.12.
> 9. Documentos de contato em `agencia/contatos/<leadUlid>/…` — A.12.
> 10. Regras compartilhadas em `src/shared/rules/{money,br-document,evidence,document-number,whatsapp}.ts`
>     (em vez de `rules/commercial/{money,br-document,canonical-json,event-chain,document-number,whatsapp}.ts`);
>     o resto fica em `src/shared/rules/commercial/`.
> 11. Logger: `otp` e `hmac` em `SENSITIVE_KEYS`; o código nunca na chave `code` — Parte C, C-1.
> 12. `expirar-orcamentos` e `lembrar-comercial` pulam com a lista da guarda pendente — A.11.
> 13. Restauração: seção `sequences` compartilhada (em vez de `commercial.sequences`) — A.15.
> 14. Páginas de token pelos `PUBLIC_TOKEN_PREFIXES` (`/orcamento/`, `/contrato/`, `/verificar/`) e
>     `publicTokenHeaders()` criados na Fase 2; o proxy **não** grava `Cache-Control` (as páginas
>     dinâmicas já saem `no-store`) — A.4.
> 15. `ConflictError` e `GoneError` já existem (G1).
> 16. Liberação da cobrança: a Fase 4 acrescenta o gancho `materializeReleasedQuote` em
>     `applyAcceptance`, `confirmSignature` e `convertLeadToClient`; a API de leitura vira rede de
>     segurança — B16, passo F4-8.
> 17. `revokeCommercialLinksOfEmail` registrado no agregador `revokePublicLinksOfEmail` — A.4.
> 18. Migration única `0009_comercial.sql`; ARQUITETURA §37.
> 19. Portal: "Contratos" entra depois de "Fotos"; na Fase 4, "Pagamentos" entra entre os dois — A.18.
> 20. Integração com as galerias: passo C12 (pré-preencher pacote e preço da extra).
> 21. O fatiamento do §11 original foi substituído pela Parte D (D.3).

Versões conferidas: next 16.4.6, drizzle-orm 0.45.4, zod 4.6.7 (`z.email()`, `z.ulid()`, `z.int()`,
`z.iso.date()`), bullmq 6.7.10, playwright-core 1.65.1, lucide-react 1.84.0.

### G.1 Escopo e não-escopo

**Entra nesta fase.**

| # | Entrega | Achados |
|---|---|---|
| E1 | **Catálogo de serviços:** unidade (diária, meia-diária, hora, peça, foto tratada, vídeo editado, km, pacote mensal, licença de uso, outro), preço padrão em centavos, cobrança única ou mensal, rodadas incluídas, prazo em dias úteis, descrição padrão e licença padrão no item "Licença de uso"; "Usar catálogo sugerido" | ORC-02, FIN-07, CTR-02, CTR-03 |
| E2 | **Contato em negociação (lead):** orçar quem ainda não é cliente; depois do aceite, owner ou admin converte em cliente com os dados do aceite | ORC-03 |
| E3 | **Orçamento no layout da marca:** número anual `2026/112`, data e validade de 15 dias; Contratante e Contratada; itens com descrição e grupos com subtotal; desconto geral e Total; fee mensal separado; "Tributos estimados" só informativo; condições em blocos (Pagamento, Prazos, Revisões, Direitos de uso, Não inclui, Validade; Garantia, Infraestrutura e Suporte opcionais); plano de pagamento (sinal, parcelas, saldo na entrega); "Nome, cargo e data"; rodapé "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR"; PDF pelo Chromium | ORC-01, ORC-02, FIN-06, NF-02 |
| E4 | **Bloqueios de envio:** sem itens discriminados, revisões, prazos, exclusões, plano que feche o total, multa e juros, validade e dados da contratada, o orçamento não sai | ORC-01, CDC art. 39, XII, e art. 40 |
| E5 | **Versões:** revisão abre a versão seguinte em rascunho; a enviada vale até a nova sair; enviada é imutável e o aceite fica amarrado a ela | ORC-01, APROV-05 |
| E6 | **Envio por e-mail e WhatsApp** com link (token longo, sem conta) e mensagem pronta | ORC-03 |
| E7 | **Aceite online pelo link** com nome, CPF ou CNPJ (cargo e poderes em PJ) e e-mail confirmado por código de 6 dígitos; registro imutável com IP, UTC, navegador, hash do documento mostrado, hash do PDF (se pronto) e o texto exato das caixas; recusar, pedir ajuste ou pedir versão atualizada | ORC-03, CTR-01, APROV-03 |
| E8 | **Aceite informado pela agência** (owner/admin), com print obrigatório e selo "prova mais fraca" | ORC-03 |
| E9 | **Contrato a partir do orçamento aceito**, com cláusulas montadas pelos campos (escopo, rodadas e peças por mês, prazos, licença de uso, LGPD com a clínica controladora e a agência operadora, publicidade médica, pagamento, multa, juros, correção, sinal, arrependimento PF, vigência, rescisão, foro, aceite do meio eletrônico, condições especiais) e regras legais no servidor | CTR-02..05 |
| E10 | **Assinatura eletrônica simples:** RecJota assina primeiro, contratante depois; código no e-mail para cada um; trilha encadeada por hash; página de evidências no PDF final; verificação pública por código. Base: MP 2.200-2/2001, art. 10, §2º (a Lei 14.063/2020 só como referência técnica) | CTR-01, CPC art. 784, §4º (sem prometer executividade) |
| E11 | **Contrato de dados com a Fase 4** (parcelas imutáveis e liberação da cobrança) e com as Fases 2 e 5 (escopo contado vindo do contrato assinado) | FIN-03, FIN-06, COB-03, FOTO-03, GAL-05, VID-03 |
| E12 | **Portal "Contratos"**, só client_admin: lista, PDFs, aceitar e assinar quando for o signatário | APROV-01, CTR-04 |
| E13 | Lembretes (orçamento vencendo, assinatura pendente) e vencimento automático | APROV-04, ORC-01 |
| E14 | LGPD, guarda de restauração, Saúde, e-mails, notificações, push e painel inicial | §29, §30, §32 |

**Fora de propósito:** NFS-e, boleto, Pix e baixa (Fase 4); cálculo de CBS, IBS ou ISS (só "Tributos
estimados (%)"); itens opcionais escolhidos pelo cliente no aceite (pacotes alternativos viram versões ou
orçamentos separados); ICP-Brasil ou gov.br; autorização de imagem por pessoa retratada (Fase 5);
contador de rodadas preso à aprovação de post (Fase 5); bloqueio de acesso por atraso (nunca automático;
a cláusula de retenção vem desligada); prometer "validade de cartório", "impossível de contestar" ou
"título executivo" em qualquer tela.

**Depois (PENDENCIAS):** modelos de cláusula editáveis com `{{…}}`; aditivo e rescisão; registro de
assinatura feita fora; dossiê .zip; conferência semanal e `commercial:verify`; guarda de contratos depois
da exclusão LGPD (advogado); desconto por item e teto para o gestor; funil de contatos e limpeza de
perdidos; testemunhas e carimbo RFC 3161; "Gerar aditivo a partir dos extras do mês".

### G.2 Jornadas

Voz direta e calma, sem jargão na tela (o jurídico fica no documento). Na tela, datas `dd/mm/aaaa` em
`AGENCY_TIMEZONE`; no documento, o cabeçalho em mono e caixa alta (`14 SET 2026`); no banco, UTC.

**G.2.1 Preparar uma vez (owner e admin).**
1. **Configurações → Comercial → "Dados da contratada"**, preenchidos com `SITE` (`legalName`, `city`,
   `email`, `phoneDisplay`, `url`); o **CNPJ nasce em branco** e o dono cadastra o número real (decisão
   C-D16): o campo pode ser salvo em branco; preenchido, só CNPJ válido ("Este CNPJ não é válido. Confira
   os números e as letras e tente de novo."). Sem CNPJ válido, a tela avisa "Falta o CNPJ da agência.
   Sem ele, nenhum orçamento ou contrato pode ser enviado. Preencha o campo CNPJ abaixo e toque em
   'Salvar dados da contratada'." (quem só lê: "… Peça a um proprietário ou administrador para preencher
   nesta tela.") e o envio do orçamento (item 4 de G.2.2) e o do contrato (item 3 de G.2.4) bloqueiam.
   Campos: razão social, CNPJ, endereço, cidade/UF, e-mail, telefone,
   site; representante que assina (owner ou admin ativo) e cargo; foro (Recife/PE), validade (15 dias),
   prazo para assinar (30 dias); multa e juros para PJ (2% e 1% a.m.), índice (IPCA), aviso de incidente
   LGPD (2 dias úteis) e suboperadores; "Próximo número de orçamento em 2026" e "Próximo número de
   contrato em 2026" (só aumentam). **"Salvar dados da contratada"** → "Dados salvos. Os próximos
   orçamentos e contratos já saem com eles; os já enviados guardam os dados da época." Erros: "O
   representante precisa ser um proprietário ou administrador ativo. Escolha outra pessoa na lista."; "O
   próximo número não pode voltar: o orçamento 2026/112 já existe. Use 113 ou mais."
2. **"Condições padrão":** blocos (Pagamento, Prazos, Revisões, Direitos de uso, Não inclui, Validade,
   Garantia, Infraestrutura, Suporte) com título e texto; **"Salvar condições"** e "Restaurar texto
   sugerido".
3. **Comercial → "Catálogo":** vazio: "O catálogo está vazio. Cadastre os serviços que você mais vende
   (diária de foto, reels editado, pacote mensal) para montar orçamentos em poucos toques."
   (**"Cadastrar serviço"**, **"Usar catálogo sugerido"**: Diária de foto, Meia-diária, Reels editado (até
   1min30), Foto tratada, Pacote mensal de social, Deslocamento (km), Licença de uso de imagem).
   Formulário: Nome, Unidade, Preço padrão (R$), Cobrança ("Uma vez"/"Todo mês"), Rodadas incluídas,
   Prazo (dias úteis), Descrição; na "Licença de uso", finalidade, mídias, prazo em meses, território,
   exclusividade, crédito e portfólio. **"Salvar serviço"** → "Serviço salvo. Ele já aparece em
   'Adicionar do catálogo'." **"Arquivar"** → "Serviço arquivado. Os orçamentos que já o usam não
   mudam."

**G.2.2 Contato, orçamento e envio (owner, admin, gestor).** O criador não vê o Comercial (menu oculto,
URL → 403 pela policy).
1. **Contatos → "Novo contato":** Nome, Clínica ou nome profissional, CPF/CNPJ (opcional), E-mail,
   WhatsApp, Origem, Observações. E-mail repetido: "Já existe um contato com este e-mail (Clínica Boa
   Vista). Abra o contato existente ou use outro e-mail." Vazio: "Nenhum contato em negociação. Cadastre
   quem pediu orçamento e ainda não é cliente."
2. **"Novo orçamento"** (do contato, da página do cliente ou de Orçamentos): nasce em **Rascunho, sem
   número**, com contratante e condições padrão.
3. **Editor** (uma coluna no celular, total fixo no rodapé): Título, Subtítulo, **Contratante** (PF ou PJ;
   nome ou razão social; CPF/CNPJ; cidade; representante em PJ); **Itens** ("Adicionar do catálogo" com
   busca; "Item em branco"; nome, descrição, quantidade com "1,5", unidade, preço, grupo, rodadas,
   prazo); **Desconto geral** (R$ ou %, só sobre itens únicos); **Total** ("Total R$ 8.400,00" e
   "+ R$ 2.900,00/mês"), com a mesma função pura no navegador e no servidor; **Plano de pagamento**
   ("À vista na aprovação", "50% sinal + 50% na entrega", "3x mensais", "Personalizar"; vencimentos "no
   aceite", "N dias após o aceite", "data fixa", "na entrega de…"; dia do fee 1–28); **Condições**,
   "Validade (dias)" 15, "Exige contrato" marcado, "Tributos estimados (%)". **"Salvar rascunho"** sempre
   visível; sem rede: "Sem conexão com o servidor: não deu para confirmar se o rascunho foi salvo. Toque
   em 'Tentar de novo'." (`ConnectionBoundary`); conflito: "Outra pessoa salvou este orçamento enquanto
   você editava. Recarregue para ver a versão atual; suas alterações não foram salvas."
4. **"Revisar e enviar"**: prévia (o próprio documento) e pendências que levam ao campo: "Falta a
   validade do orçamento. Defina até quando o preço vale."; "O plano de pagamento soma R$ 8.000,00, mas
   o total é R$ 8.400,00. Ajuste as parcelas para fechar o total."; "Faltam os prazos de entrega. Diga em
   quantos dias úteis cada entrega sai, ou escreva 'a combinar na pauta' no bloco Prazos."; "Faltam as
   exclusões. Liste o que não está incluído (ex.: impulsionamento pago, figurino) no bloco Não inclui, ou
   escreva 'Não se aplica'."; "Falta o número de revisões. Diga quantas rodadas cada peça inclui, no item
   ou no bloco Revisões."; "Falta multa e juros no bloco Pagamento. Use o texto sugerido ou escreva os
   seus."; "O item 'Diária de foto' está sem descrição. Diga o que está incluído (horas, equipe,
   locações)."; "Há fee mensal sem dia de vencimento. Escolha o dia do mês (1 a 28)."; "Faltam os dados da
   contratada (CNPJ). Peça a um proprietário para preencher em Configurações → Comercial."; "Falta o
   e-mail de quem vai receber. O link de aceite e o comprovante vão para ele."
5. **Envio:** 1 a 3 destinatários (nome, e-mail, WhatsApp); aviso "Ao enviar, esta versão ganha o número
   2026/113 e não muda mais. Para alterar depois, você cria a versão 2; esta continua valendo até a nova
   sair."; **"Enviar orçamento"**.
6. **Sucesso:** "Orçamento 2026/113 enviado para Ana Souza (ana@clinica.com.br). Vale até 08/01/2027.
   Mande também pelo WhatsApp:" com **"Abrir WhatsApp"** e **"Copiar link"** por destinatário. Mensagem:
   "Olá, Ana! Segue o orçamento 2026/113 da RecJota: Proposta de conteúdo mensal. Total R$ 8.400,00,
   válido até 08/01/2027. Para ver e aceitar pelo celular: https://…/orcamento/…". Fila fora: "O
   orçamento foi enviado e o link já vale, mas o e-mail para Ana não saiu agora (um serviço interno está
   fora do ar). Mande o link pelo WhatsApp ou toque em 'Reenviar link' daqui a pouco." PDF: "Preparando o
   PDF… leva alguns segundos." (o envio não espera).
7. **Página do orçamento:** "Enviado em 24/12 · aberto 2× · vence em 08/01"; versões; **"Reenviar
   link"**, **"Revogar link"**; trilha (só agência); aceite; **"Criar nova versão"**, **"Cancelar
   orçamento"**, **"Registrar aceite informado"** (owner/admin), **"Baixar PDF"**; abertura com "(pode
   ser a verificação automática do e-mail)".
8. **"Criar nova versão":** "A versão 2 começa como rascunho, copiada da versão 1. O cliente continua
   podendo aceitar a versão 1 até você enviar a 2." Se o cliente aceitar a v1 nesse meio-tempo, a v2 é
   descartada: "Ana Souza aceitou a versão 1 enquanto a versão 2 estava em rascunho; a versão 2 foi
   descartada."
9. **"Registrar aceite informado":** nome, CPF/CNPJ, data e hora, canal (WhatsApp, e-mail, presencial),
   observação e **anexo obrigatório** (print ou PDF, até 10 MB, por `/api/anexos/enviar`). Aviso: "Aceite
   informado pela agência vale menos como prova que o aceite pelo link. Sempre que puder, peça ao cliente
   para aceitar pelo link." Erros: "Anexe o print ou o PDF da conversa em que o cliente aceitou."; "A
   data do aceite não pode estar no futuro."
10. **Aceite recebido:** notificação, e-mail ao responsável e aos owners, push com cliente: "Ana Souza
    aceitou o orçamento 2026/113 (R$ 8.400,00). Gere o contrato para mandar para assinatura."
11. **Vazios:** "Nenhum orçamento ainda. Comece pelo catálogo ou crie um orçamento em branco."; filtro:
    "Nenhum orçamento com estes filtros. Limpe os filtros para ver todos."

**G.2.3 Contato vira cliente (owner e admin).** "Aceito por Ana Souza em 24/12. Para gerar o contrato,
cadastre o cliente." → **"Criar cliente com os dados do aceite"** (formulário pré-preenchido; caixa
"Dar acesso ao cliente para Marina (responsável pelo orçamento)"). Sucesso: "Cliente Clínica Sol criado.
O orçamento 2026/113 agora está nele." Gestor: "Só um proprietário ou administrador cadastra cliente.
Pedimos a eles: assim que o cliente for criado, você recebe um aviso." (owners e admins notificados).
Documento já cadastrado: "Já existe o cliente Clínica Boa Vista com este CNPJ. Vincule o orçamento a ele
ou crie um cliente novo." (**Vincular** / **Criar cliente novo**). Na Fase 4, a conversão também
materializa a cobrança liberada (F4-8).

**G.2.4 Contrato e assinatura (agência).**
1. **"Gerar contrato"** no orçamento aceito; contato não convertido: "Cadastre o cliente antes de gerar
   o contrato."; já existe: "Este orçamento já tem contrato (CONTRATO 2026/045)."
2. **Editor por campos:** escopo e rodadas/peças por mês (valor da peça e da rodada extra; fotos
   incluídas e preço da extra, que a Fase 2 usa no C12); prazos; licença, LGPD, publicidade médica;
   pagamento (plano do orçamento, só leitura, + multa, juros, correção); sinal; consumidor (PF); vigência
   e fidelidade; rescisão; foro; condições especiais; signatários; prévia. Avisos e bloqueios: PF ("Contratante
   pessoa física: a multa por atraso fica em até 2% e os juros seguem a taxa legal (CC, art. 406). Já
   ajustamos."); cessão sem item precificado ("Cessão total dos direitos só com o item 'Licença de uso'
   com preço no orçamento e prazo escrito (Lei 9.610, arts. 49 e 50). O padrão recomendado é licença não
   exclusiva durante a vigência."); portfólio com paciente ("Uso em portfólio com imagem de paciente exige
   base legal própria da agência (LGPD, art. 11, §4º). Escolha 'Não usar em portfólio'."); desmarcar
   "consumidor" em PF só owner ou admin, com justificativa.
3. **"Enviar para assinatura"** com a caixa "Confirmo que a RecJota tem cessão escrita dos fotógrafos e
   videomakers para licenciar estas obras (Lei 9.610, art. 50)." e a confirmação "O contrato ganha o
   número CONTRATO 2026/045 e não muda mais. Se precisar corrigir, você cria uma nova versão e as
   assinaturas recomeçam." Erros: sem a caixa; sem representante ("O representante da RecJota não está
   definido. Peça a um proprietário para configurar em Configurações → Comercial."); contratada sem
   razão social ou sem CNPJ válido (422 na lista, campo `contratada`, com o mesmo texto do orçamento:
   "Faltam os dados da contratada (CNPJ). Peça a um proprietário para preencher em Configurações →
   Comercial."; regra pura `contratadaBlocker`, a mesma dos dois envios). O rascunho do contrato nasce
   sem essa conferência; o envio (inclusive o da versão corrigida) confere antes de qualquer gravação:
   bloqueado, nada sai, nenhum número, evento ou link é gasto.
4. **A RecJota assina primeiro:** se quem enviou é o representante, abre **"Assinar pela RecJota"**
   ("Enviamos um código para r•••@recjota.com.br." → **"Confirmar assinatura"**) → "Contrato 2026/045
   assinado pela RecJota e enviado para Ana Souza. Mande também pelo WhatsApp:". Se não, o representante
   recebe "Falta a sua assinatura no contrato 2026/045 (Clínica Sol)" por e-mail, push e no painel; ao
   assinar, o link vai sozinho ao contratante.
5. Antes da conclusão: **"Corrigir contrato"** ("Corrigir cria a versão 2 e anula as assinaturas já
   feitas, inclusive a da RecJota. Todos assinam de novo."), **"Trocar e-mail do signatário"** (só de quem
   não assinou), **"Lembrar signatário"**, **"Cancelar contrato"**.
6. **Assinado:** "Contrato assinado por todos em 16/01/2027 às 15:20. O PDF final, com a página de
   evidências, foi para todos os signatários." (**"PDF assinado"**, **"PDF enviado"**; enquanto prepara:
   "PDF final em preparo; o PDF enviado e a trilha continuam disponíveis.").

**G.2.5 Cliente pelo link (`/orcamento/<token>`).**
1. `PublicShell` com "[•] RECJOTA" e, em mono, "ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN
   2027"; título; **Total** em destaque; plano.
2. Documento inteiro (cartões no celular, tabela no desktop), "Código do documento: 3F2A-91C0-7B1E" e
   **"Baixar PDF"**.
3. Rodapé fixo: **"Aceitar orçamento"** (tinta) e "Pedir ajuste", "Não vou seguir", "Baixar PDF".
4. **Passo 1, "Confirme seus dados":** PF ("Seu nome completo", "Seu CPF", "Seu e-mail (o código vai
   para ele)"); PJ ("Você está aceitando em nome de Clínica Sol Ltda. (CNPJ …)" + nome, CPF, cargo,
   e-mail). Caixas: "Li o orçamento 2026/113, versão 2 (código 3F2A-91C0-7B1E), e concordo com os itens,
   valores e condições."; "Concordo em aceitar eletronicamente, com código enviado ao meu e-mail (MP
   2.200-2/2001, art. 10, §2º)."; PJ: "Declaro que tenho poderes para contratar em nome de Clínica Sol
   Ltda." Informativo: "O que fica registrado: seu nome, CPF/CNPJ, e-mail confirmado, data e hora,
   endereço IP, navegador e o código deste documento. Não registramos sua localização." **"Enviar
   código"**.
5. **Passo 2, "Digite o código"** (`OtpInput`): "Enviamos um código de 6 números para a•••@clinica.com.br.
   Ele vale por 10 minutos. Não chegou? Confira a caixa de spam." **"Confirmar aceite"**; "Enviar outro
   código" (em 0:45); "Trocar e-mail".
6. **Pronto** (foco na mensagem): "Pronto, Ana. Orçamento 2026/113 aceito em 24/12/2026 às 10:44 (horário
   de Recife). O comprovante foi para a•••@clinica.com.br. Próximo passo: a RecJota envia o contrato para
   você assinar." (**"Baixar comprovante"**).
7. **"Pedir ajuste":** "O que você gostaria de mudar?" (obrigatório, até 2.000) → "Pedido enviado. A
   RecJota vai preparar uma versão nova e mandar para você." (status não muda).
8. **"Não vou seguir":** motivos (Preço, Prazo, Escopo, Fechei com outra empresa, Outro) e texto →
   "Obrigado por avisar. A RecJota recebeu sua resposta."
9. **Vencido:** "Este orçamento venceu em 08/01/2027. Preços e prazos podem ter mudado." (**"Pedir versão
   atualizada"** → "Pedido enviado. A RecJota vai responder pelo WhatsApp ou e-mail.").

| Situação | Texto | Página | Ação |
|---|---|---|---|
| Token inexistente ou malformado | "Não encontramos este link. Confira se ele chegou inteiro (às vezes o WhatsApp corta o fim). Se continuar, peça um link novo à RecJota." | 404 | 404 |
| Link revogado | "Este link foi desativado pela RecJota. Fale com ela pelo WhatsApp para receber um link novo." | 200 | 410 |
| Versão substituída | "A RecJota atualizou este orçamento. Use o link da versão nova que ela enviou; se não recebeu, toque em 'Pedir o link novo'." | 200 | 410 |
| Vencido | o texto do item 9 | 200 | 410 ao aceitar |
| Cancelado | "Este orçamento foi cancelado pela RecJota. Se ainda tiver interesse, fale com ela pelo WhatsApp." | 200 | 410 |
| Já aceito | "Orçamento aceito em 24/12/2026 às 10:44 por Ana Souza. O comprovante foi para a•••@clinica.com.br." + "Baixar comprovante" | 200 | 409 |
| Já recusado | "Este orçamento foi recusado em 24/12/2026. Se mudou de ideia, fale com a RecJota para receber uma versão nova." | 200 | 409 |
| CPF/CNPJ inválido | "Este CPF ou CNPJ não é válido. Confira os números e tente de novo." | — | 422 |
| CPF diferente (PF) | "O CPF não confere com o do orçamento. Confira os números; se o orçamento estiver errado, peça à RecJota uma versão corrigida." | — | 422 |
| Código errado | "Código incorreto. Confira o último e-mail que enviamos. Restam 3 tentativas." | — | 422 |
| Código bloqueado | "Este código foi bloqueado depois de 5 tentativas. Toque em 'Enviar outro código'." | — | 422 |
| Código vencido | "Este código venceu. Toque em 'Enviar outro código'; ele chega em instantes." | — | 422 |
| Reenvio cedo | "Já enviamos um código há pouco. Espere 0:45 para pedir outro e confira a caixa de spam." | — | 429 |
| Muitas tentativas | "Muitas tentativas em pouco tempo. Espere {tempo} e tente de novo." | 200 (tela própria) | 429 |
| Outra pessoa aceitou antes | "Este orçamento acabou de ser aceito por outra pessoa da sua equipe (Carlos Lima, 10:41)." | — | 409 |
| Versão nova durante o aceite | "A RecJota atualizou este orçamento enquanto você confirmava. Nada foi aceito. Abra a versão nova pelo link que ela enviar." | — | 410 |
| Redis ou banco fora | "Não conseguimos registrar agora (instabilidade no servidor). Nada foi aceito. Tente de novo em alguns minutos." | — | 503 |
| E-mail do código não saiu | "Não conseguimos enviar o código agora. Nada foi registrado. Tente de novo em alguns minutos ou fale com a RecJota." | — | 503 |

**G.2.6 Cliente assinando (`/contrato/<token>`).** Cabeçalho "CONTRATO 2026/045 · v1 · ORÇAMENTO
2026/113 (v2)" e o selo "Assinado pela RecJota em 16/01/2027 às 09:12 (Rafael J., Sócio-administrador)";
contrato inteiro com sumário por âncora e **"Baixar PDF"**; bloco "**O que acontece quando você
assina**": "Registramos seu nome, CPF, e-mail confirmado por código, data e hora, endereço IP, navegador
e o código deste contrato. As partes admitem a assinatura eletrônica na cláusula 15, conforme o art. 10,
§2º, da MP 2.200-2/2001. Você recebe o PDF final por e-mail." **"Assinar contrato"** pede "Confirme seu
CPF" (igual ao do signatário) e as caixas "Li o contrato 2026/045, versão 1 (código 8C11-…), e concordo
com todas as cláusulas." e "Concordo em assinar eletronicamente, com código enviado ao meu e-mail."; o
e-mail é o definido pela agência (o cliente não troca). Pronto: "Contrato 2026/045 assinado por todos.
Enviamos o PDF final, com a página de evidências, para a•••@clinica.com.br." (**"Baixar contrato
assinado"**). **"Não vou assinar"** (motivo opcional) avisa a agência. Erros extras: "A RecJota corrigiu
este contrato. Sua assinatura não foi registrada. Use o link da versão nova." (410); "O CPF não confere
com o do contrato. Confira os números; se o contrato estiver errado, fale com a RecJota." (422; 5 por
link por hora).

**G.2.7 Portal.** client_admin: item **"Contratos"** (`/portal/contratos`, abas "Orçamentos" e
"Contratos"), com estado, valor, datas, PDFs e resumo do aceite (quem, quando, e-mail mascarado);
**"Aceitar orçamento"** para qualquer client_admin do cliente (mesmo fluxo, código para o e-mail da
conta); **"Assinar contrato"** só se o e-mail logado for o do signatário (senão: "A assinatura deste
contrato está com Dr. Paulo Lima. Ele recebeu o link por e-mail."); vazio: "Nenhum orçamento ou contrato
por aqui ainda. Quando a RecJota enviar um, ele aparece nesta tela e no seu e-mail."; cartão no "Seu
painel". client_viewer: não vê; URL → 403. Nada de token, fila, IP, hash ou trilha técnica.

**G.2.8 Verificação pública (`/verificar/<código>`).** "Contrato 2026/045 v1 · Situação: Assinado por
todos em 16/01/2027 15:20 (Recife) · Signatários: A. S. · R. J. · SHA-256 do PDF assinado: 9b1e…c7"; "Confira
seu arquivo" com [Escolher PDF], hash calculado no navegador ("O arquivo não sai do seu aparelho."):
"Este arquivo é idêntico ao contrato assinado 2026/045." ou "Este arquivo não é o contrato assinado: o
conteúdo foi alterado ou é outro documento."

### G.3 Modelo de dados

Schema em `src/server/db/schema/commercial.ts` (reexportado em `index.ts`, relações em `relations.ts`),
helpers de A.3. Dinheiro `bigint(..., { mode: 'number' })` em centavos; percentuais em pontos-base;
quantidade em milésimos; conta com `BigInt` na regra pura, meio para cima por linha. Datas de calendário
em `date` string. Migration `0009_comercial.sql` gerada, com os triggers de G.3.3 acrescentados no fim.

**G.3.1 Enums novos** (`src/shared/enums/*.ts`, só do webapp): `ServiceUnit` (`diaria, meia_diaria,
hora, peca, foto_tratada, video_editado, km, pacote_mensal, licenca_uso, outro`); `BillingKind`
(`once` Uma vez, `monthly` Todo mês); `LeadStatus` (`open` Em negociação, `converted` Virou cliente,
`lost` Perdido); `QuoteStatus` (`draft, sent, accepted, declined, expired, canceled`);
`QuoteVersionStatus` (`draft, sent, superseded, discarded`); `ContractStatus` (`draft,
awaiting_signatures, signed, canceled`); `ContractVersionStatus` (`draft, sent, superseded, signed,
discarded`); `SignerParty` (`contratada, contratante`); `SignerStatus` (`pending, signed, declined,
voided`); `CommercialLinkPurpose` (`quote_acceptance, contract_signature`); `AcceptanceChannel`
(`link, portal, agency_reported`); `InstallmentDueKind` (`on_acceptance, days_after_acceptance,
fixed_date, on_delivery`); `PaymentMethodHint` (`pix, transferencia, boleto, cartao, pix_automatico,
outro`); `BrDocumentKind` (`cpf, cnpj`); `CommercialEventType` (`lead.created, lead.converted, lead.lost,
quote.created, quote.version_frozen, quote.sent, quote.link_issued, quote.link_revoked, quote.link_opened,
quote.pdf_downloaded, otp.sent, otp.failed, otp.locked, otp.verified, quote.accepted,
quote.accepted_reported, quote.declined, quote.change_requested, quote.renewal_requested, quote.expired,
quote.superseded, quote.canceled, contract.created, contract.version_frozen, contract.sent,
contract.signer_link_issued, contract.signer_signed, contract.signer_declined,
contract.signer_email_replaced, contract.completed, contract.final_pdf_generated, contract.version_voided,
contract.canceled, consumer.unchecked, restore.attention, restore.cleared`); e o compartilhado
`DocumentSequenceScope` (`quote, contract, receivable`).

**Transições** (puras, `canTransitionTo` + `transitionQuote`/`transitionContract`, lançam
`InvalidStateTransition`):

```
QuoteStatus:
draft     → sent                      (1º envio; rascunho nunca enviado se apaga)
sent      → sent (vN+1) | accepted | declined | expired | canceled
declined  → sent (vN+1) | canceled
expired   → sent (vN+1) | canceled
accepted  → canceled                 (só sem contrato assinado; cancela junto o contrato não assinado)
canceled  → (terminal)
QuoteVersionStatus: draft → sent → superseded;  draft → discarded
ContractStatus: draft → awaiting_signatures → signed;  awaiting_signatures → draft (corrigir: vN+1);
                draft | awaiting_signatures → canceled;  signed (terminal na v1)
ContractVersionStatus: draft → sent → signed | superseded;  draft → discarded
SignerStatus: pending → signed | declined | voided
LeadStatus: open → converted | lost;  lost → open
```

**G.3.2 Tabelas novas (15).** `nn` = NOT NULL; toda FK com índice `<tabela>_<coluna>_index`;
`lock_version integer nn default 0` com o trigger `commercial_bump_lock_version()`.

1. **`commercial_settings`** (linha única criada sob demanda por `ensureCommercialSettings(tx)` com
   `INSERT … ON CONFLICT DO NOTHING` e os padrões de `SITE`, com `contractor_document = ''` até o dono
   cadastrar o CNPJ (decisão C-D16; a coluna é `nn` sem CHECK); a migration não cria a linha): `id smallint`
   PK (CHECK `commercial_settings_singleton_check`: `id = 1`); `contractor_legal_name nn`,
   `contractor_trade_name`, `contractor_document nn`, `contractor_address`, `contractor_city_uf`,
   `contractor_email`, `contractor_phone`, `contractor_website`; `signer_user_id` → users set null,
   `signer_title`; `forum_city_uf nn 'Recife/PE'`; `quote_validity_days smallint nn 15` (CHECK
   `commercial_settings_validity_days_check` 1..90), `signature_deadline_days smallint nn 30`;
   `default_conditions jsonb nn` (`[{key,title,body}]`); `late_fee_bps_pj int nn 200`,
   `interest_monthly_bps_pj int nn 100`, `correction_index text nn 'IPCA'`;
   `incident_notice_business_days smallint nn 2`, `suboperators text`; `updated_by` → users set null,
   `lock_version`, `timestamps()`. **Sem coluna `timezone`** (A.8). Índices: `signer_user_id`,
   `updated_by`.
2. **`document_sequences`** (compartilhada, A.8): `scope` (enum, `document_sequences_scope_check`),
   `year smallint`, `last_value int nn 0`, `updated_at`; PK `(scope, year)`; sem policy.
3. **`service_catalog_items`** (da agência): `id`, `ulid`, `name nn`, `description`, `unit nn`,
   `unit_label`, `default_price_cents bigint nn` (CHECK `service_catalog_items_price_check` ≥ 0),
   `billing nn 'once'`, `included_revision_rounds smallint`, `delivery_business_days smallint`,
   `license_defaults jsonb` (`LicenseTerms`), `position int nn 0`, `archived_at`, `created_by` → users
   set null, `lock_version`, `timestamps()`. Índices: único `lower(name) where archived_at is null`,
   `(archived_at, position)`, `created_by`.
4. **`commercial_leads`**: `id`, `ulid`, `contact_name nn`, `organization_name`, `document`,
   `document_kind`, `email`, `phone` (dígitos com DDI), `city`, `source`, `notes`, `status nn 'open'`,
   `lost_reason`, `owner_user_id` → users set null, `converted_client_id` → clients **cascade**,
   `converted_at`, `created_by`, `lock_version`, `timestamps()`. Índices: `status`, `lower(email)`, FKs.
5. **`quotes`** (cabeçalho): `id`, `ulid`; `client_id` → clients cascade (nulo) e `lead_id` →
   commercial_leads cascade (nulo); `number_year smallint` e `number_seq int` (nulos até o 1º envio);
   `title nn`, `status nn 'draft'`, `current_version int nn 1`, `accepted_version int`, `expires_at`
   (da versão viva), `owner_user_id`, `created_by`; `sent_at`, `accepted_at`, `declined_at`,
   `decline_reason`, `canceled_at`, `cancel_reason`, `expired_at`; `billing_released_at` e
   `billing_released_reason` (`accepted_without_contract | contract_signed`), o contrato com a Fase 4;
   `restore_attention_at`, `reminder_stage smallint nn 0`, `lock_version`, `timestamps()`. CHECKs
   `quotes_party_check` (`client_id is not null or lead_id is not null`) e `quotes_number_pair_check`
   (`(number_year is null) = (number_seq is null)`). Índices: **único parcial** `(number_year, number_seq)
   where number_seq is not null`; FKs; `status`; **parcial** `expires_at where status = 'sent'`;
   `(status, updated_at desc)`; **parcial** `billing_released_at where billing_released_at is not null`.
6. **`quote_versions`** (o documento): `id`, `ulid`, `quote_id` → cascade nn, `version int nn`, `status
   nn 'draft'`, `title nn`, `subtitle`, `contratante jsonb nn` (`PartySnapshot`), `contratada jsonb`
   (cópia no congelamento), `conditions jsonb nn`, `discount_kind nn 'none'` (`none|percent|amount`),
   `discount_bps int nn 0`, `discount_cents bigint nn 0`, `subtotal_cents`, `discount_total_cents`,
   `total_once_cents`, `total_monthly_cents` (`bigint nn 0`, calculados no servidor; CHECK
   `quote_versions_totals_check` ≥ 0), `monthly_due_day smallint` (CHECK
   `quote_versions_monthly_due_day_range_check` 1–28), `estimated_taxes_bps int`, `valid_days smallint nn 15`,
   `contract_required boolean nn true`, `issued_on date`, `valid_until date`, `expires_at`, `frozen_at`,
   `template_version` (`orcamento-v1`), `snapshot jsonb`, `document_html text`, `content_sha256` (SHA-256
   dos bytes UTF-8 de `document_html`), `pdf_status nn 'none'` (`none|pending|ready|failed`), `pdf_path`,
   `pdf_sha256`, `pdf_error` (só o tipo `PdfRenderFailure`), `sent_by`, `created_by`, `superseded_at`,
   `lock_version`, `timestamps()`. CHECK `quote_versions_frozen_check` (`frozen_at is null or (document_html,
   content_sha256, snapshot, expires_at) não nulos`). Índices: único `(quote_id, version)`; **único
   parcial** `(quote_id) where status='draft'`; **único parcial** `(quote_id) where status='sent'`;
   **parcial** `pdf_status where pdf_status in ('pending','failed')`; FKs.
7. **`quote_items`**: `id`, `ulid`, `quote_version_id` → cascade nn, `position smallint nn`,
   `catalog_item_id` → set null, `group_label`, `name nn`, `description nn ''` (o envio exige que não
   esteja vazia), `unit nn`, `unit_label`, `quantity_milli int nn` (CHECK `quote_items_quantity_check` > 0),
   `unit_price_cents bigint nn` (CHECK `quote_items_price_check` ≥ 0), `line_total_cents bigint nn`,
   `billing nn 'once'`, `months smallint`, `included_revision_rounds`, `delivery_business_days`,
   `license jsonb`, `created_at`. Índices: único `(quote_version_id, position)`, `catalog_item_id`.
8. **`quote_installments`** (plano; contrato com a Fase 4): `id`, `ulid`, `quote_version_id` → cascade
   nn, `seq smallint nn`, `label nn` ("Sinal", "Parcela 2 de 3", "Saldo na entrega"), `kind nn`
   (`sinal|parcela|saldo`), `amount_cents bigint nn` (CHECK `quote_installments_amount_check` > 0; o
   percentual da tela vira centavos na regra pura, com o resto na última), `due_kind nn`, `due_days
   smallint`, `due_date date`, `milestone_label`, `method_hint nn 'pix'`, `created_at`. Único
   `(quote_version_id, seq)`; CHECK `quote_installments_due_check` (`fixed_date ⇒ due_date`,
   `days_after_acceptance ⇒ due_days`, `on_delivery ⇒ milestone_label`).
9. **`commercial_links`** (contrato de A.4): `id`, `ulid`, `token_hash nn unique`, `purpose nn`,
   `quote_id` → cascade, `quote_version_id` → cascade, `contract_signer_id` → cascade,
   `recipient_name`, `recipient_email`, `recipient_phone`, `expires_at nn`, `revoked_at`,
   `revoked_reason` (`superseded|manual|reissued|canceled|access_removed|restore`), `last_opened_at`,
   `open_count int nn 0`, `created_by`, `timestamps()`. CHECK `commercial_links_target_check`
   (`quote_acceptance ⇒ quote_id e quote_version_id`; `contract_signature ⇒ contract_signer_id`).
   Índices: FKs, `expires_at`, `lower(recipient_email)`.
10. **`commercial_otp_challenges`** (colunas de `otpChallengeColumns()` + as da área): `id`, `ulid`,
    `purpose nn` (`quote_acceptance|contract_signature|agency_signature`), `link_id` → commercial_links
    cascade (nulo no portal e na agência), `quote_version_id` → cascade, `contract_signer_id` → cascade,
    `payload jsonb nn` (nome, documento, tipo, cargo, empresa representada, textos das caixas e o
    `content_sha256` mostrado), `requested_by_user_id` → users set null, mais as colunas padrão. Índices:
    FKs, `(lower(email), created_at)`, `created_at`, **parcial** `(link_id) where consumed_at is null and
    invalidated_at is null and locked_at is null`.
11. **`quote_acceptances`** (evidência imutável): `id`, `ulid`, `quote_id` → cascade nn **único**,
    `quote_version_id` → cascade nn, `channel nn`, `link_id`, `otp_challenge_id`, `portal_user_id` (set
    null), `signer_name nn`, `signer_document`, `signer_document_kind`, `signer_role`, `represents`,
    `signer_email` (CHECK `quote_acceptances_document_check`: documento obrigatório nos canais `link` e
    `portal`), `email_verified_at`, `ip`, `user_agent`, `accepted_at nn` (relógio do banco, ou a data
    informada no `agency_reported`), `content_sha256 nn`, `pdf_sha256`, `consent_version nn`
    (`aceite-v1`), `consent_texts jsonb nn`, `reported_by`, `reported_channel`, `reported_note`,
    `reported_evidence_path`, `reported_evidence_sha256`, `receipt_pdf_status nn 'pending'`,
    `receipt_pdf_path`, `receipt_pdf_sha256`, `event_hash nn`, `created_at`.
12. **`contracts`**: `id`, `ulid`, `client_id` → clients cascade **nn**, `quote_id` → cascade nn,
    `quote_acceptance_id` → cascade nn, `number_year`, `number_seq`, `title nn`, `status nn 'draft'`,
    `current_version int nn 1`, `signed_version`, `signed_at`, `canceled_at`, `cancel_reason`,
    `restore_attention_at`, `reminder_stage smallint nn 0`, `created_by`, `lock_version`, `timestamps()`.
    Índices: **único parcial** do número; **único parcial** `(quote_id) where status <> 'canceled'`; FKs;
    `status`.
13. **`contract_versions`**: `id`, `ulid`, `contract_id` → cascade nn, `version`, `status nn 'draft'`,
    `terms jsonb nn` (`contractTermsSchema`), `contratante jsonb nn`, `contratada jsonb`,
    `special_conditions`, `clauses jsonb` (`[{n,title,text}]`), `template_version` (`contrato-v1`),
    `snapshot`, `document_html`, `content_sha256`, `verification_code text unique` (16 caracteres
    Crockford, `XXXX-XXXX-XXXX-XXXX`), `author_rights_attested_by`, `author_rights_attested_at`,
    `frozen_at`, `sent_at`, `signing_deadline_at`, `completed_at`, `pdf_status|pdf_path|pdf_sha256|pdf_error`,
    `final_pdf_status|final_pdf_path|final_pdf_sha256|final_pdf_error`, `superseded_at`, `void_reason`,
    `created_by`, `lock_version`, `timestamps()`. Índices: único `(contract_id, version)`; únicos
    parciais de `draft` e `sent`; parcial de `final_pdf_status` em `pending`/`failed`; FKs.
14. **`contract_signers`**: `id`, `ulid`, `contract_version_id` → cascade nn, `party nn`, `sign_order
    smallint nn` (contratada 1, contratante 2), `name nn`, `document nn`, `document_kind nn`,
    `role_title`, `email nn`, `user_id` → set null, `status nn 'pending'`, `signed_at`, `ip`,
    `user_agent`, `otp_challenge_id` → set null, `email_verified_at`, `consent_texts`, `event_hash`,
    `declined_at`, `decline_reason`, `voided_at`, `timestamps()`. Índices: único `(contract_version_id,
    party, sign_order)`, FKs, `lower(email)`.
15. **`commercial_events`** (trilha só de inclusão, fora da retenção do `activity_log`): `id`, `ulid`,
    `quote_id`, `contract_id`, `lead_id` (cascade), `document_key nn` (`quote:<ulid>`, `contract:<ulid>`,
    `lead:<ulid>`), `seq int nn`, `type nn`, `actor_kind nn` (`user|signer|system`), `actor_user_id` (set
    null), `actor_label nn`, `ip`, `user_agent`, `data jsonb nn '{}'` (só ULIDs, hashes, versão e e-mail
    mascarado), `occurred_at nn` (`clock_timestamp()`), `prev_hash`, `hash nn`. Índices: **único**
    `(document_key, seq)`, FKs.

**G.3.3 Triggers (acrescentados no fim da `0009`).** `commercial_bump_lock_version()` em
`commercial_settings`, `service_catalog_items`, `commercial_leads`, `quotes` e `contracts`;
`quote_versions_guard()` (com `frozen_at`, recusa mudar `document_html`, `content_sha256`, `snapshot`,
`contratante`, `contratada`, `conditions`, totais, `valid_until`, `expires_at`, `issued_on`, `frozen_at`
e `pdf_sha256` já preenchido; podem mudar `status`, `superseded_at` e `pdf_*` de nulo para valor; sempre
soma `lock_version`); `contract_versions_guard()` (o mesmo, mais `final_pdf_*`); `quote_items` e
`quote_installments` (recusam INSERT/UPDATE/DELETE com a versão congelada, salvo o DELETE em cascata,
`pg_trigger_depth() > 1`); `quote_acceptances` (só `receipt_pdf_*`); `contract_signers` (depois de
`signed`, só `status → voided` e `voided_at`); `commercial_events` (BEFORE UPDATE com a função genérica
`recjota_forbid_update()`). Sem trigger de DELETE (a cascata da exclusão LGPD passa). `P0001` não é
traduzido: todo caso de uso recusa antes, com 409 e texto.

**G.3.4 Tabelas existentes.** Nenhuma coluna muda. Listas em código: `MorphType` (`quote`, `contract`,
`commercial_lead`, `service_catalog_item`, `commercial_settings`); `WEBAPP_AUDITABLE_ATTRIBUTES`
(Quote: `title,status,owner_user_id,number_seq`; Contract: `title,status,number_seq`; CommercialLead:
`contact_name,organization_name,status,email`; ServiceCatalogItem: `name,unit,default_price_cents,
archived_at`; CommercialSettings: `contractor_legal_name,contractor_document,signer_user_id,
quote_validity_days`); `NotificationType` (`QuoteAccepted`, `QuoteDeclined`, `QuoteChangeRequested`,
`QuoteRenewalRequested`, `QuoteExpired`, `LeadConversionNeeded`, `ContractSignatureNeeded`,
`ContractSigned`, `ContractSignerDeclined`; `data` com `client_ulid` e/ou `lead_ulid`).

**G.3.5 `INTEGRITY_CHECKS` desta fase:** `commercial_settings_singleton_check`,
`commercial_settings_validity_days_check`, `service_catalog_items_price_check`, `quotes_party_check`,
`quotes_number_pair_check`, `quote_versions_totals_check`, `quote_versions_monthly_due_day_range_check`,
`quote_versions_frozen_check`, `quote_items_quantity_check`, `quote_items_price_check`,
`quote_installments_amount_check`, `quote_installments_due_check`, `commercial_links_target_check`,
`quote_acceptances_document_check`. Cada um com teste de violação por SQL direto.

### G.4 Permissões

Matriz em A.1 (`commercial.view`, `commercial.manage`, `commercial.configure`,
`contracts.sign_for_agency`, `commercial.portal`; e `clients.create`/`clients.manage_team`
reaproveitadas). Aceite informado e exclusão de contato exigem `seesEveryClient` (owner e admin).

Registros em `records.ts`: `QuoteRecord { clientId: number|null; leadId: number|null; ownerUserId:
number|null; leadOwnerUserId: number|null; status }` e `ContractRecord extends ClientOwned { status }`.

| Policy | viewAny | view | create | update | delete | Extras |
|---|---|---|---|---|---|---|
| `quotePolicy` | agência `allowsGlobally(commercial.view)` ou cliente `allowsGlobally(commercial.portal)` | com cliente: agência `allows(view, clientId)`; client_admin `allows(portal, clientId)` e status ≠ draft; com contato: agência com `view` e (`seesEveryClient` ou responsável pelo orçamento ou pelo contato) | agência `manage` | `manage` com o mesmo alcance; status ∉ {accepted, canceled} | `manage`, `draft` e sem número | `send`, `revise`, `cancel`, `manageLinks`, `viewTrail`; `registerReportedAcceptance` (update e `seesEveryClient`); `acceptInPortal` (client_admin, `sent`); `downloadPdf` |
| `contractPolicy` | idem | agência `allows(view)`; client_admin `allows(portal)` e ≠ draft | `manage` + alcance | `manage`, `draft` | sempre falso (só `cancel`) | `send`, `correct`, `cancel`, `manageSigners`; `signAsAgency` (`contracts.sign_for_agency`); `signInPortal` (portal e e-mail = signatário); `downloadFinal` (`signed`) |
| `serviceCatalogItemPolicy` | `commercial.view` | idem | `configure` | `configure` | `configure` (arquivar) | — |
| `commercialLeadPolicy` | `manage` | `seesEveryClient` ou responsável ou criador | `manage` | view + manage | `seesEveryClient` e `manage`, só não convertido | `convert` (`clients.create`) |
| `commercialSettingsPolicy` | `commercial.view` | idem | falso | `configure` | falso | — |
| `quoteVersionPolicy`, `contractVersionPolicy`, `contractSignerPolicy`, `commercialLinkPolicy` | delegam ao pai; sem pai, negam | | | | | `revoke` no link |

`WEBAPP_POLICIES_BY_TABLE`: `commercial_settings`, `service_catalog_items`, `commercial_leads`,
`quotes`, `quote_versions`, `contracts`, `contract_versions`, `contract_signers`, `commercial_links`.
`TABLES_WITHOUT_POLICY`: `document_sequences`, `quote_items`, `quote_installments`,
`commercial_otp_challenges`, `quote_acceptances` ("evidência, lida pela view do pai"),
`commercial_events` ("trilha imutável, lida pelo `viewTrail` do pai"). Navegação:
`CAN_OPEN.commercial = (ctx) => isAgency(ctx) && can(ctx, quotePolicy, 'viewAny')`;
`PORTAL_CAN_OPEN.contracts = (ctx) => isClient(ctx) && can(ctx, quotePolicy, 'viewAny')`.

**O que o cliente pelo link pode e não pode.** Contexto `clientRestrictedContext(clientId)` com
cliente; sem cliente (contato), o caso de uso confere o próprio link, como `openMagicLinkPost`. Pode: ver
a versão do link e baixar o PDF dela; pedir código, aceitar, recusar e pedir ajuste enquanto `sent` e
antes de `expires_at`; pedir versão atualizada quando venceu; baixar o comprovante; assinar na sua vez,
com e-mail e CPF definidos; baixar o PDF final. Não pode: ver outra versão, rascunho, outro documento,
dado de outro cliente, trilha, IPs ou e-mails completos; trocar o e-mail; assinar com CPF diferente;
usar link substituído ou revogado; reabrir uma recusa.

### G.5 Casos de uso e consultas

**Módulo** `src/server/modules/commercial/` (`import 'server-only'`): `actions/`, `queries/`,
`records.ts` (carga sem escopo e `lock…ForUpdate`), `numbering.ts` (sobre `document-sequences.ts`),
`events.ts`, `links.ts` (sobre `public-links`), `otp.ts` (sobre `email-otp`), `settings.ts`,
`notify.ts`, `documents/` (`quote-html.ts`, `contract-html.ts`, `evidence-html.ts`; o invólucro é
`src/server/documents/`), `pdf-job.ts`, `routines.ts`, `public-quote.ts`, `public-contract.ts`,
`verification.ts`, `billing.ts`, `restore.ts`, `lgpd.ts`, `form-actions.ts`. Server Actions em
`src/app/_actions/commercial.ts`. Regras específicas em `src/shared/rules/commercial/` (`totals`,
`payment-plan`, `validity`, `quote-blockers`, `contract-terms`, `contract-clauses`, `license`,
`whatsapp`, `messages`); compartilhadas em `src/shared/rules/` (A.0). Zod em
`src/shared/schemas/commercial.ts` (textos por `cleanSingleLineText`/`cleanMultilineText`). View models
em `src/shared/commercial-view.ts`.

**Padrão:** `parseInput`, `assertCan`, `withTransaction`; `auditWebappChange`/`recordActivity` e evento
encadeado na mesma transação; e-mails, push e jobs pelo `MailOutbox` depois do commit; `lock_version`
nos rascunhos com UPDATE condicional (409). **Ordem global das travas:** `quotes → quote_versions →
contracts → contract_versions → contract_signers → commercial_links → commercial_otp_challenges` (o
contrato trava antes o orçamento dele). Erros: `ConflictError`, `GoneError`, `ValidationError`,
`ForbiddenError`, `NotFoundError`, `RateLimitedError`, `ServiceUnavailableError`, `PayloadTooLargeError`.

**G.5.1 Núcleo.**
- `allocateDocumentNumber(tx, kind)` = `nextDocumentNumber(tx, 'quote' | 'contract')` (A.8): última
  escrita antes do commit; dois envios simultâneos saem com N e N+1; rollback devolve o número.
  `setSequenceFloor` nas configurações e na restauração.
- `appendCommercialEvent(tx, { documentKey, type, actor, ip, userAgent, data, refs })`: quem chama já
  segura a trava do documento; lê `seq, hash` do último evento da chave e `dbClock(tx)`; `hash =
  chainHash(prev ?? 'GENESIS', canonicalJson(payload))`; conflito em `(document_key, seq)` →
  `ConflictError("Outra ação mudou este documento agora. Atualize a página.")`. `verifyChain` serve para
  o selo "Trilha íntegra", a página de evidências e os testes.
- Links: `issueCommercialLink(tx, target, recipient, expiresAt, createdBy)` sobre `issuePublicToken` e
  `publicLinkUrl` (o token em claro só no retorno); `resolveCommercialLink(token, purpose)` sobre
  `parsePublicToken`, com os motivos na ordem de A.4 (substituído → revogado → vencido).
- Código: `createOtpChallenge(tx, …)` (código e HMAC do núcleo `email-otp`, invalida os abertos do mesmo
  alvo); `verifyOtp` → `ok | wrong(remaining) | expired | locked`.
- Documento: `buildQuoteDocument(snapshot)`, `buildContractDocument(snapshot)`, `buildEvidencePages(…)`
  (puros, `<article class="rj-doc">…</article>`, `<style>` com escopo em `.rj-doc`, cartões até 640 px e
  tabela acima, todo texto por `escapeHtml`, sem script nem URL externa); `wrapBrandDocument` e
  `renderBrandPdf` de `src/server/documents/` (rodapé "RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR ·
  2026/113 v2 · cód. 3F2A-91C0 · pág. X/Y", fora do hash).

**G.5.2 Configuração, catálogo e contatos.**

| Caso de uso | Entrada (Zod) | Autoriza | Transação | Efeitos | Erros |
|---|---|---|---|---|---|
| `saveCommercialSettings` | `{ legalName, tradeName?, document? (em branco grava vazio; preenchido, CNPJ válido), address?, cityUf?, email?: z.email(), phone?, website?, signerUserUlid?: z.ulid(), signerTitle?, forumCityUf, quoteValidityDays: z.int().min(1).max(90), signatureDeadlineDays, lateFeeBpsPj, interestMonthlyBpsPj, correctionIndex, incidentNoticeBusinessDays, suboperators?, nextQuoteNumber?, nextContractNumber?, lockVersion }` | `commercialSettingsPolicy.update` | `ensureCommercialSettings`, linha 1 `FOR UPDATE` + lock; `setSequenceFloor` | auditoria | 422 representante e número; 409 lock |
| `saveDefaultConditions` | `{ conditions: [{key,title ..80,body ..4000}] (..12), lockVersion }` | update | idem | auditoria | 409 |
| `createCatalogItem` / `updateCatalogItem` / `archiveCatalogItem` / `seedSuggestedCatalog` | `{ name 1..120, description? ..2000, unit, unitLabel?, defaultPrice (BRL → centavos, 0..1e9), billing, includedRevisionRounds? 0..20, deliveryBusinessDays? 0..365, licenseDefaults? }` | catálogo | `FOR UPDATE` + lock; sugestão idempotente por nome | auditoria | 422 "Já existe um serviço com este nome. Use outro nome ou edite o existente."; 409 |
| `createLead` / `updateLead` / `markLeadLost` / `reopenLead` | `{ contactName, organizationName?, document? (válido), email?, phone?, city?, source?, notes?, ownerUserUlid? }` | lead | lead `FOR UPDATE` | evento `lead.*` | 422; 409 |
| `convertLeadToClient` | `{ leadUlid, mode: 'create'\|'link', clientUlid?, name, legalName?, document, timezone, grantAccessToOwner, lockVersion }` | `convert` (`clients.create`); no `link`, `allows(clients.view, client)` | lead `FOR UPDATE` → quotes do lead (`FOR UPDATE`, ordem de id) → `insertClientRow(tx, data, actorId)` (extraído de `create-client.ts`) → `update quotes set client_id` → `client_user` do responsável (se pedido e se gestor) → lead `converted`; na Fase 4, `materializeReleasedQuote` dos orçamentos liberados | auditoria `created` do Client; `lead.converted`; notificação ao responsável | 409 "Este contato já virou cliente (Clínica Sol)."; 409 documento em outro cliente |
| `eraseLead` | `{ leadUlid, confirmName }` | lead `delete` | lead `FOR UPDATE`, delete (cascata leva orçamentos, versões, links, desafios, aceites e eventos) | depois do commit: `removeTree('agencia/contatos/<ulid>')`, purga da fila por ULID (contato + orçamentos), notificações com `lead_ulid`; `recordActivity` `erase` | 409 "Este contato já virou cliente. Para apagar os dados, use a exclusão LGPD do cliente." |

**G.5.3 Orçamento.**

| Caso de uso | Entrada | Autoriza | Transação e travas | Efeitos | Erros |
|---|---|---|---|---|---|
| `createQuote` | `{ clientUlid?, leadUlid?, title 1..160 }` (exatamente um) | `create` + alcance | quote + v1 draft (contratante pré-preenchido, condições padrão, `valid_days`) | `quote.created`; auditoria | 409 "Este cliente está arquivado. Reative o cliente para fazer um orçamento." |
| `saveQuoteDraft` | `{ quoteUlid, versionUlid, lockVersion, title, subtitle?, contratante, items[..60]{…quantity "1,5" → milli, unitPrice BRL → centavos…}, discount, installments[..24]{…dueDate?: z.iso.date()…}, monthlyDueDay?, conditions[..12], validDays 1..90, contractRequired, estimatedTaxesBps? }` | update | quote → version `FOR UPDATE` (draft + lock) → regrava itens e parcelas → `computeQuoteTotals` | auditoria | 409 "Esta versão já foi enviada e não muda mais. Toque em 'Criar nova versão' para alterar."; 409 lock; 422 |
| consulta `quoteEditorView` | ULID | view | — | totais e `quoteSendBlockers` | 403/404 |
| `sendQuote` | `{ quoteUlid, versionUlid, lockVersion, recipients[1..3]{name, email: z.email(), phone?} }` | `send`; `quoteSend` | (1) `quoteSendBlockers` → 422 com a lista; (2) quote → version `FOR UPDATE`; (3) `contratada` copiada; `issued_on`/`valid_until`/`expires_at = endOfAgencyDay(hoje + validDays)` pelo relógio do banco; (4) snapshot → `document_html` → `content_sha256`; `frozen_at`; `sent`; `pdf_status='pending'`; (5) versão anterior → `superseded` e links revogados; (6) quote `sent`, `expires_at`, `title`, `sent_at`, `reminder_stage=0`; (7) um link por destinatário; (8) eventos; (9) no 1º envio, número por último | job `render-commercial-pdf` (`quote_version`) e e-mail `quote-sent` (sensível) por destinatário; devolve URLs e `wa.me` | 422; 409; fila fora não desfaz |
| `reviseQuote` | `{ quoteUlid }` | `revise` | quote `FOR UPDATE`; status ∈ {sent, declined, expired}; draft existente é devolvido | v(n+1) draft copiada; `current_version++` | 409 "Este orçamento já foi aceito. Para mudar o combinado, faça um novo orçamento." |
| `discardQuoteDraft` / `deleteQuote` | `{ versionUlid, lockVersion }` | update / delete | v1 nunca enviada apaga o quote; senão draft → `discarded` | evento | 409 |
| `cancelQuote` | `{ quoteUlid, expectedStatus, reason ..500, notifyRecipients }` | `cancel` | quote → versão viva → contrato (aceito: exige não assinado e cancela junto) → links revogados | evento; e-mail opcional | 409 "O contrato deste orçamento já foi assinado. Ele só pode ser encerrado por rescisão, que ainda não está no sistema: fale com o advogado." |
| `reissueQuoteLink` / `revokeCommercialLink` | `{ linkUlid }` | `manageLinks` | quote → version → link `FOR UPDATE`; reemitir revoga os outros do mesmo e-mail na versão | e-mail com link novo; evento | 409 se a versão não está `sent` |
| `registerReportedAcceptance` | `{ quoteUlid, versionUlid, signerName, signerDocument, signerRole?, acceptedAtLocal, channel, note? ..1000, evidenceUploadUlid }` | `registerReportedAcceptance` | quote → version (`sent`; não vencida **na data informada**, convertida por `toUtc`, nunca no futuro); anexo existe e SHA-256 confere → `applyAcceptance(tx, {channel:'agency_reported', …})` | `quote.accepted_reported` (data informada e do registro) | 422; 409 vencido |

**G.5.4 Link público, aceite e portal** (`public-quote.ts`). IP e navegador de `requestEvidence()`;
toda requisição passa por `throttle(commercialLinkIp, rateLimitIp(ip))` e pelo limite por link.
- `openQuoteLink(token, meta)` → `notFound | unavailable(reason) | expired | accepted(receipt) | declined
  | open(view)`; o `view` traz o `document_html` guardado, conferido antes por `sha256 === content_sha256`
  (se não bater: 500 com alerta, nada mostrado); abertura com `recordPublicOpen` (10 min) numa transação
  curta.
- `requestAcceptanceCode(token, input, meta)`: entrada `{ name 3..160, document, role?, email: z.email(),
  readConfirmed: z.literal(true), esignConfirmed: z.literal(true), powersConfirmed?: true, contentSha256 }`;
  limites `otpSendLink`, `otpSendEmail`, `otpSendIp` (com `release()` na validação que falha); transação:
  quote → version `FOR UPDATE` (`sent`, `expires_at > clock_timestamp()`, `content_sha256` igual, senão
  409), link `FOR UPDATE`, documento válido (`br-document.ts`; PF com documento preenchido precisa ser
  igual), invalida os desafios abertos, cria o desafio com `payload`, evento `otp.sent` com e-mail
  mascarado; depois do commit, `sendMail('email-otp', …)` (fila recusou → `invalidated_at` em transação
  curta e 503). Erros: 422, 409, 410, 429, 503.
- `confirmAcceptance(token, { challengeUlid: z.ulid(), code: /^\d{6}$/ }, meta)` (`otpVerifyIp`), núcleo
  `applyAcceptance`: (1) quote `FOR UPDATE`; (2) version `FOR UPDATE`, a do link e `sent` (senão 410);
  (3) link `FOR UPDATE`, válido; (4) desafio `FOR UPDATE` (do link, aberto, não travado, no prazo); (5)
  `verifyOtp` — errado: `attempts + 1` (na 5ª, `locked_at` e `otp.locked`) e `otp.failed`, **a transação
  confirma** e a ação responde 422 com as restantes; certo: (6) quote `sent` e no prazo (senão 409/410);
  (7) desafio `verified_at`, `consumed_at`, `code_hmac = null`; (8) INSERT em `quote_acceptances` (o único
  em `quote_id` barra o segundo, 409); (9) quote `accepted`, `accepted_at`, `accepted_version`, draft de
  revisão → `discarded` com aviso; (10) sem contrato, `billing_released_at` (`accepted_without_contract`)
  — e, na Fase 4, `materializeReleasedQuote(tx, quoteId)`; (11) eventos `otp.verified` e
  `quote.accepted`; (12) notificação (`QuoteAccepted` ou `LeadConversionNeeded`). Depois do commit: job
  `render-commercial-pdf` (`quote_receipt`), e-mails `quote-accepted-receipt` (com o PDF da versão se
  pronto) e `quote-accepted-agency`, push com cliente. Idempotência: desafio já consumido por este aceite
  devolve o comprovante.
- `declineQuote(token, { reason, note? ..2000 })` (409/410); `requestQuoteChange(token, { message
  1..2000 })` (`commercialPublicAction`); `requestUpdatedQuote(token, { message? })` (só vencido ou
  substituído; 429 "Seu pedido já foi enviado hoje. A RecJota vai responder."); `acceptQuoteInPortal` e
  `requestPortalAcceptanceCode` (`acceptInPortal`, mesmo núcleo, `channel='portal'`, sem `link_id`, e-mail
  da conta).
- Consultas: `commercialHub(ctx, { tab, status?, q?, page })` (`tenantScope` ou, com contato, o alcance
  da policy; 20 por página); `quoteDetail` (403 por ULID de outro cliente); `quoteTrail` (com
  `verifyChain`); `clientCommercialSection`; `portalCommercialList`; `portalQuoteDetail`;
  `dashboardCommercialBlock`; `portalPendingCommercial` (cartão do "Seu painel").

**G.5.5 Contrato e assinatura.** `contractTermsSchema` com `validateContractTerms(terms, contratanteKind,
acceptedSnapshot)` pura:

| Campo | Padrão | Regra |
|---|---|---|
| `scopeSummary` | gerado dos itens | ≤ 6000 |
| `monthly { piecesPerMonth, revisionRoundsPerPiece, extraPieceCents, extraRoundCents, photosIncluded, extraPhotoCents }` | dos itens | rodadas obrigatórias com item mensal; `photosIncluded`/`extraPhotoCents` alimentam a Fase 2 (C12) |
| `deadlines { startDate, deliveryBusinessDays, clientFeedbackBusinessDays=3 }` | dos itens | prazo obrigatório (CDC art. 39, XII); "o atraso do contratante prorroga o prazo" |
| `license { kind: licenca\|cessao, exclusive=false, purposes, media, termMonths, territory='Brasil', creditRequired, editsAllowed, portfolioUse=false }` | licença não exclusiva para redes e site durante a vigência | `cessao` exige item `licenca_uso` com preço > 0 e `termMonths` (Lei 9.610, arts. 49 e 50) |
| `lgpd { incidentNoticeBusinessDays, retentionAfterEndDays=90, suboperators, patientImages }` | configurações | controladora e operadora fixas; `portfolioUse && patientImages` → bloqueio |
| `payment { lateFeeBps, interestMode: 'legal'\|'fixed', interestMonthlyBps?, correctionIndex }` | PJ: 200 + fixo 100 + IPCA; **PF: 200 + `legal`** | PF: multa ≤ 200 e só `legal` (Lei 14.905/2024); PJ: aviso acima de 1000 |
| `deposit { kind: confirmatorias\|penitenciais\|sem_sinal }` | confirmatórias com parcela `sinal` | nunca "não reembolsável" (FIN-06) |
| `consumer { isConsumer, withdrawalDays=7, uncheckedReason? }` | `true` em PF | só owner/admin desmarca, com justificativa ≤ 500 (`consumer.unchecked`) |
| `term { kind: projeto\|meses, months?, fidelityMonths?, autoRenew }` | 12 meses com item mensal | — |
| `termination { noticeDays=30, penaltyKind, penaltyValue }` | 1 mensalidade com fidelidade | — |
| `retainDeliverablesOnDefault` | `false` | `true` só por ação manual (CTR-05) |
| `forum { cityUf, consumerDomicileException=true }` | configurações | — |

Cláusulas por `buildContractClauses(terms, snapshot)` (`contrato-v1`, minuta a revisar com advogado), com
as fixas: publicidade médica (o médico aprova cada peça, Res. CFM 2.336/2023); "a inadimplência não
autoriza bloqueio de acesso às contas e arquivos do contratante"; aceite do meio eletrônico (MP
2.200-2/2001, art. 10, §2º); arrependimento de 7 dias em PF (CDC, art. 49). Um teste garante que nenhum
texto cita "cartório" nem a Lei 14.063 como base.

| Caso de uso | Entrada | Autoriza | Travas | Efeitos | Erros |
|---|---|---|---|---|---|
| `createContractFromQuote` | `{ quoteUlid }` | `contractPolicy.create` + view | quote `FOR UPDATE` (accepted, `contract_required`, com cliente) | contract + v1 draft (`defaultContractTerms`); signatários; `contract.created` | 409 "Cadastre o cliente antes de gerar o contrato."; 409 "Este orçamento já tem contrato (CONTRATO 2026/045)." |
| `saveContractDraft` | `{ contractUlid, versionUlid, lockVersion, terms, specialConditions? ..4000, signers: { contratante } }` | update | quote → contract → version | auditoria | 409; 422 |
| `sendContractForSignature` | `{ contractUlid, versionUlid, lockVersion, authorRightsAttested: z.literal(true) }` | `send` | quote → contract → version → `validateContractTerms` + signatário + contratada (`contratadaBlocker`: razão social e CNPJ válido), antes de gravar → cláusulas → snapshot → HTML → hash → `verification_code` → `frozen_at`, `sent`, `signing_deadline_at` → signatários → contract `awaiting_signatures` → 1º envio: número por último | job PDF (`contract_version`); `ContractSignatureNeeded` ao representante | 422; 409 sem representante |
| `requestAgencySignatureCode` / `confirmAgencySignature` | `{ contractUlid }` / `{ challengeUlid, code }` | `signAsAgency`, `user.id = signer_user_id` e e-mail = signatário contratada; `agencyOtp` | … → signer (vez 1) → desafio | signer `signed`; link do contratante e `contract-signature-request` (sensível) | 403 "Só o representante cadastrado em Configurações → Comercial assina pela RecJota." |
| `openContractLink` / `requestSignatureCode` / `confirmSignature` | token; `{ documentConfirm, readConfirmed, esignConfirmed, contentSha256 }`; `{ challengeUlid, code }` | link; limites + `documentConfirmLink` | quote → contract → version (`sent`) → signer (pending, **na vez**) → link → desafio | última assinatura: version `signed`, `completed_at`, contract `signed`, **`quotes.billing_released_at`** (`contract_signed`) — e, na Fase 4, `materializeReleasedQuote` —, `contract.completed`, job `contract_final` | os do aceite; 409 "Ainda falta a assinatura da RecJota."; 422 CPF |
| `declineSignature` | `{ reason? ..500 }` | link | idem | signer `declined`; `ContractSignerDeclined` | 409 |
| `correctContract` | `{ contractUlid, lockVersion, reason ..500 }` | `correct` | quote → contract → version → signers `voided` → links revogados | v(n+1) draft; e-mail a quem assinou | 409 "Contrato assinado não muda. Para mudar o combinado, faça um novo orçamento (o aditivo ainda não está no sistema)." |
| `cancelContract` | `{ contractUlid, reason }` | `cancel` | idem | links revogados; evento; e-mails | 409 se `signed` |
| `replaceSignerEmail` / `remindSigner` | `{ signerUlid, email }` / `{ signerUlid }` | `manageSigners` | … → signer → links | revoga e emite link novo | 409; 429 (3 por dia) |
| `signContractInPortal` | como o público | `signInPortal` | idem | idem | idem |

Consultas: `contractDetail`, `contractEditor`, `contractTrail`, `portalContractDetail`;
`verifyDocument(code)` público (tipo, número, versão, situação, conclusão, iniciais e hashes; limite
`verifyDocumentIp`).

**G.5.6 Contrato de dados com as Fases 2, 4 e 5** (`billing.ts`, só leitura): liberação =
`quotes.billing_released_at` não nulo, gravada no aceite (sem contrato) ou na última assinatura, na mesma
transação do fato; parcelas = `quote_installments` da versão aceita (imutáveis), com
`resolveInstallmentDueDate(inst, { acceptedAt, signedAt })` pura (`on_acceptance` → data do aceite em
Recife; `days_after_acceptance` → + N; `fixed_date`; `on_delivery` → `null`); fee =
`total_monthly_cents` + `monthly_due_day` + itens `monthly` com `months`, a partir de
`terms.deadlines.startDate` ou do mês seguinte ao aceite. API: `listReleasedQuotes`,
`installmentsOfReleasedQuote`, `monthlyFeeOfReleasedQuote` (rede de segurança da Fase 4) e
`activeCommercialTermsOfClient(tx, clientId)` → `entitlementsFromTerms(terms)` (Fases 2 e 5). A Fase 4
grava os títulos pelo gancho `materializeReleasedQuote` (F4-8); idempotência por
`finance_entries.quote_installment_id` e `finance_recurrences.quote_id`.

### G.6 Rotas e telas

**Navegação:** A.18 (Comercial depois de Briefings, `Handshake`; Contratos no portal, `Signature`).

| Rota (painel) | Tela |
|---|---|
| `/painel/comercial` | abas `?aba=orcamentos\|contratos\|contatos\|catalogo`, com "Aguardando aceite", "Vencem em 3 dias", "Aguardando assinatura", "Falta a sua assinatura" |
| `/painel/comercial/orcamentos/novo?cliente=\|contato=` | cria e redireciona ao editor |
| `/painel/comercial/orcamentos/[ulid]` e `…/editar` | detalhe (estado, versões, links, aceite, contrato, trilha) e editor |
| `/painel/comercial/contratos/[ulid]` e `…/editar` | detalhe e editor de campos |
| `/painel/comercial/contatos/novo`, `/painel/comercial/contatos/[ulid]` | contato e conversão |
| `/painel/comercial/catalogo/novo`, `/painel/comercial/catalogo/[ulid]` | catálogo |
| `/painel/configuracoes/comercial` | Dados da contratada e Condições padrão |
| `/painel/clientes/[ulid]` | seção "Comercial" |

Toda página com `generateMetadata` + `titleOrHttpInterrupt`, `withPageErrors` e
`assertCanOpenAgencyArea(ctx, 'commercial')`. Portal: `/portal/contratos`,
`/portal/contratos/orcamentos/[ulid]`, `/portal/contratos/[ulid]` (o documento usa o mesmo componente da
página pública). Público: `/orcamento/[token]` (+ `not-found.tsx`), `/orcamento/[token]/pdf`,
`/contrato/[token]` (+ `not-found.tsx`), `/contrato/[token]/pdf`, `/verificar` e `/verificar/[codigo]`
(hash no navegador por `crypto.subtle.digest('SHA-256')`). Páginas com `PublicShell` e
`publicPageMetadata`; cabeçalhos pelos prefixos (A.4); o documento guardado vai por
`dangerouslySetInnerHTML` com `// biome-ignore lint/security/noDangerouslySetInnerHtml: fragmento gerado
no servidor com escapeHtml e conferido contra content_sha256` (padrão de `src/app/layout.tsx`).

**Route handlers** (`fileResponse`, `contentDisposition`, `openForRead`, `nosniff`, `private, no-store`):
`GET /api/comercial/orcamentos/[ulid]/versoes/[versao]/pdf` (`downloadPdf`; sem PDF: 409 "O PDF ainda
está sendo gerado. Tente de novo em alguns segundos."; falhou: 409 com "Gerar PDF de novo");
`GET /api/comercial/orcamentos/[ulid]/comprovante`; `GET /api/comercial/contratos/[ulid]/pdf?tipo=enviado|assinado`;
`GET /api/comercial/aceites/[ulid]/anexo` (agência); `GET /api/portal/contratos/[ulid]/pdf` e
`…/orcamentos/[ulid]/pdf`. O envio do anexo é `POST /api/anexos/enviar?alvo=quote_acceptance&id=<quoteUlid>`
(A.12).

**Armazenamento:** `clients/<id>/comercial/orcamentos/<quoteUlid>/v<n>-<sha8>.pdf` e
`comprovante-<aceiteUlid>.pdf`; `clients/<id>/comercial/contratos/<contractUlid>/v<n>-<sha8>.pdf` e
`final-<sha8>.pdf`; `clients/<id>/comercial/anexos/<ulid>.<ext>`; contato:
`agencia/contatos/<leadUlid>/…` (o gerado antes da conversão fica ali; a exclusão acha pela coluna).

**Wireframes (390 px).**

```
Comercial (celular)                     Link do cliente: orçamento
┌──────────────────────────────────┐    ┌──────────────────────────────┐
│ ≡  Comercial                 [•] │    │ [•] RECJOTA                  │
│ (Orçamentos)(Contratos)(Contatos)│    │ ORÇAMENTO 2026/113 · v2      │
│ ┌──────────┐ ┌──────────┐        │    │ 24 DEZ 2026 · ATÉ 08 JAN 2027│
│ │ 3 aguard.│ │ 1 vence  │        │    │ Proposta de conteúdo mensal. │
│ │ aceite   │ │ em 3 dias│        │    │ ┌──────────────────────────┐ │
│ └──────────┘ └──────────┘        │    │ │ TOTAL R$ 8.400,00        │ │
│ [ Buscar cliente ou número     ] │    │ │ + R$ 2.900,00/mês        │ │
│ 2026/113 · v2          ENVIADO   │    │ │ Sinal 50% no aceite      │ │
│ Clínica Sol · R$ 8.400,00        │    │ └──────────────────────────┘ │
│ vale até 08/01 · aberto 2×       │    │ … itens, condições …         │
│ RASCUNHO                         │    │ Código 3F2A-91C0-7B1E        │
│ Dr. Paulo (contato) · R$ 3.200   │    ├──────────────────────────────┤
│ [     + Novo orçamento     ]     │    │ [   Aceitar orçamento    ]   │
└──────────────────────────────────┘    │ Pedir ajuste · Não vou seguir│
                                        └──────────────────────────────┘
PDF A4 (orçamento)
[•] RECJOTA            ORÇAMENTO 2026/112 · 14 SET 2026 · VÁLIDO 15 DIAS (mono, caixa alta)
Proposta de estrutura de rede e instalação.                (Inter Tight)
CONTRATANTE                         CONTRATADA
ESCOPO E VALORES — Item / Qtd. / Unitário / Total (descrição em texto secundário)
Subtotal por grupo · Desconto · TOTAL · Fee mensal
CONDIÇÕES (duas colunas): Pagamento · Prazos · Revisões · Direitos de uso · Não inclui · Validade
_____________________________       _____________________________
Contratante                         RecJota
Nome, cargo e data                  Nome, cargo e data
RECJOTA COMUNICAÇÃO LTDA. · RECJOTA.COM.BR · 2026/112 v1 · cód. 3F2A-91C0 · 1/2
(comprovante: as linhas viram "ACEITO ELETRONICAMENTE em … por …, CPF ***.456.789-**, e-mail
confirmado a•••@…, IP …, versão 2, SHA-256 do conteúdo …"; contrato final: última página
"EVIDÊNCIAS DA ASSINATURA ELETRÔNICA" com hashes, verificação, signatários, linha do tempo com hash de
cada evento e a base legal da MP 2.200-2/2001, art. 10, §2º)
```

Marca: REC RED só no [•] e no foco; Total e botões em tinta; fundo papel; rótulos em JetBrains Mono; a
390 px a tabela vira cartões, sem rolagem lateral. Editor, revisar-e-enviar, detalhe desktop, dados do
aceite, código e assinatura seguem os textos de G.2.

### G.7 Jobs e rotinas

| Job / agendamento | Fila | Quando | Idempotência | Falha e reprocesso | Saúde |
|---|---|---|---|---|---|
| `render-commercial-pdf` `{ kind: 'quote_version'\|'quote_receipt'\|'contract_version'\|'contract_final', id }` | `reports` (prioridade `onDemand`) | envio, aceite, última assinatura | `jobIdFor(...)`; `ready` com arquivo existente sai sem refazer; gera fora da transação a partir do HTML guardado (+ fragmento do aceite ou das evidências) com `renderBrandPdf`; grava `v<n>-<sha8>.pdf`; transação curta na ordem global, confere o hash do HTML e grava `*_pdf_path`, `*_pdf_sha256` (só uma vez) e `ready`; no `contract_final`, e-mail `contract-signed` com anexo | `PdfRenderError` → `failed` e `*_error`; tela "O PDF não foi gerado (o gerador de PDF falhou). Toque em 'Gerar PDF de novo'; se repetir, avise o suporte."; ramo em `retryFailedJob` e `retryCommercialPdf`; cliente excluído no meio → apaga o arquivo | "Documentos comerciais" |
| `expire-quotes` / `expirar-orcamentos` | `default` | `7 * * * *` | lotes de 200 com `for update skip locked`; quote → expired; `quote.expired`; notificação "O orçamento 2026/113 venceu sem resposta. Crie uma versão nova para renovar a validade." | condicional; pula com a lista da guarda pendente | última execução |
| `remind-commercial` / `lembrar-comercial` | `default` | `20 12 * * *` (09:20) | orçamento a 3 dias do fim (`reminder_stage < 1`) e no último dia (`< 2`); contrato com contratante pendente há 3 e 7 dias; estágio gravado antes; o e-mail leva **link novo** (reemite e revoga o anterior do mesmo e-mail) | e-mail que não entrou fica no log; não tenta de novo no dia; **pula com a lista da guarda pendente** | última execução |
| limpeza no `limpar-logs` | `default` | 02:50 | apaga `commercial_otp_challenges` com mais de 30 dias, em lotes; não toca em eventos nem aceites | — | — |
| e-mails | `mail` | — | `email-otp` (sensível), `quote-sent` (s), `quote-expiring` (s), `quote-accepted-receipt`, `quote-accepted-agency`, `quote-declined-agency`, `quote-change-requested`, `quote-renewal-requested`, `quote-canceled`, `contract-signature-request` (s), `contract-signature-reminder` (s), `contract-agency-turn`, `contract-signer-declined`, `contract-signed` (anexo + SHA-256 + link de verificação no corpo) | `aboutClient` com cliente; ULID do orçamento/contrato nos dados | — |
| push | `push` | — | "Ana Souza aceitou o orçamento 2026/113", "Contrato 2026/045 assinado"; só com cliente | — | — |

As duas rotinas devolvem só contagens e entram em `withoutClientText`.

### G.8 Segurança e privacidade

1. **Tokens:** A.4; validade do orçamento = `expires_at` da versão + 30 dias (só para ler o estado e o
   comprovante); contrato = `signing_deadline_at`; revogação manual, por reemissão, versão substituída ou
   cancelada, perda de acesso no portal e restauração; abrir não muda estado de negócio.
2. **Código:** A.5 (HMAC, 10 min, 5 tentativas, uso único, reenvio em 60 s, tempo constante, só no corpo
   do e-mail sensível, fora do log).
3. **Limites** (`RATE_LIMITS`): `commercialLinkIp` 60/h; `commercialLinkPerLink` 120/h;
   `otpSendLink`/`otpSendEmail`/`otpSendIp` 3/15 min · 6/h · 10/h; `otpVerifyIp` 20/15 min;
   `documentConfirmLink` 5/h; `commercialPublicAction` 5/dia; `quoteSend` 30/10 min por usuário;
   `agencyOtp` 5/h; `commercialUpload` 20/h; `verifyDocumentIp` 30/h. Página que estoura mostra a tela
   própria (200); a ação responde 429.
4. **Cabeçalhos:** A.4 (`no-referrer`, `noindex`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`);
   formulários só por Server Action; upload por `assertSameOrigin`.
5. **O que nunca vaza:** outra versão, rascunho, outro documento ou outro cliente pelo link (rota por
   ULID → 403); IP e trilha no portal; token, `token_hash`, `code_hmac` e `payload` na exportação (a
   tabela de desafios não é exportada); caminhos; PDF final antes da conclusão; valores para criador e
   client_viewer; e-mail completo na tela pública.
6. **Integridade:** HTML guardado mostrado byte a byte depois de conferido; hash de cada PDF gravado uma
   vez; triggers; trilha com hash encadeado e `clock_timestamp()` (DEPLOY com NTP); e-mail de conclusão
   com o hash para as partes; verificação pública por código de 80 bits.
7. **Minimização:** sem geolocalização; navegador cortado em 500; CPF completo só no aceite, no
   signatário e nas evidências; mascarado nas listas. Base legal dos dados do aceite: LGPD art. 7º, V e VI.
8. **LGPD:** A.14 e o aviso na tela LGPD; contato perdido sai por "Excluir contato".
9. **Auditoria:** `auditWebappChange` em orçamento, contrato, contato, catálogo e configurações;
   `recordActivity` em envio, cancelamento, conversão e exclusão; a trilha jurídica é
   `commercial_events`.

### G.9 Integrações com o que existe

- **LGPD** (A.14): exportação com JSONs, HTMLs e PDFs (`appendStoredFile`); exclusão com `quotes,
  contracts` em `CLIENT_ROWS_LOCK_ORDER`, `filesOfClient` somando os caminhos comerciais (inclusive os de
  `agencia/contatos/…` do contato convertido), notificações por `client_ulid` e `lead_ulid` dos contatos
  convertidos, `clientAuditCondition` somando `quote`, `contract` e `commercial_lead`, fila pelos ULIDs;
  tela LGPD com caixa obrigatória: "Este cliente tem 2 contratos assinados. A exclusão apaga também os
  contratos e as evidências de assinatura. Baixe os PDFs assinados antes, em Comercial → Contratos."
  `eraseLead` reaproveita `purgeClientMailJobs` com ULIDs do contato e dos orçamentos e
  `storagePrefix = 'agencia/contatos/<ulid>/'`.
- **Guarda** (A.15): seção `sequences` (compartilhada) e `commercial` (`acceptedQuotes`,
  `signedContracts`); after-restore: `setSequenceFloor` com auditoria dos números pulados, revoga **todos**
  os links comerciais válidos, grava `restore_attention_at` + `restore.attention` (a tela bloqueia enviar,
  revisar e gerar contrato: "O banco foi restaurado para antes de {data}. O aceite ou a assinatura feita
  depois disso está no comprovante enviado por e-mail às partes e nos PDFs em Comercial. Confira com o
  cliente e toque em 'Conferi o comprovante' para liberar."; `clearRestoreAttention` de owner/admin) e
  imprime "Reenvie ou confira: 2026/113 (Clínica Sol)…"; `currentDatabaseIsEmpty` olha `quotes` e
  `commercial_leads`; `laravel-rollback` avisa.
- **Importador:** não muda; 15 nomes em `WEBAPP_ONLY_TABLES`; teste "importar num banco com orçamento
  recusa".
- **Saúde:** linha "Documentos comerciais" (A.17).
- **Usuários:** `revokeCommercialLinksOfEmail(tx, { email, clientIds, now })` no agregador.
- **Clientes, painel e calendário:** seção "Comercial" no cliente; `insertClientRow`; cliente arquivado
  não recebe orçamento nem contrato novo (409) e os links existentes só leem ("Este documento não aceita
  mais aceite nem assinatura: o cadastro do cliente está arquivado. Fale com a RecJota.", 410); bloco
  "Comercial" no painel inicial (A.18); calendário: nada.
- **Galerias (C12):** pré-preenchimento do pacote e do preço da extra.
- **Reaproveitamento:** padrão de link de `approvals/links.ts`; `rawUrlEncode` (em `whatsapp.ts`);
  `ConnectionBoundary`, `IssuedLinks` (generalizado em `CopyButton`/`WhatsAppButton`), `ConfirmButton`;
  o renderizador de PDF e o `escapeHtml` de `reports`.

### G.10 Plano de testes

**Unit** (`tests/unit/commercial/*` e `tests/unit/rules/*`): `money` (`parseBrlToCents("1.234,56")`,
recusas, "1,5" → 1500 milésimos, `formatBrl` com NBSP); `totals` (meio para cima por linha com BigInt,
grupos, desconto só sobre o único, nunca negativo, fee à parte, 60 itens); `payment-plan` (resto na última,
soma igual, `resolveInstallmentDueDate` com aceite às 23:30 em Recife virando o dia em UTC, virada de ano,
`on_delivery` nulo); `br-document` (CPF e CNPJ válidos e inválidos, sequências repetidas, CNPJ
alfanumérico com DV por ASCII − 48 e os exemplos oficiais, máscara); `validity` (15 dias até 23:59:59 de
Recife); `document-number` (`2026/112`, `14 SET 2026`); `quote-blockers` (textos exatos);
`contract-terms`; `contract-clauses` (snapshot por combinação; MP citada; sem "cartório" nem Lei 14.063
como base); `evidence` (`canonicalJson` com ordem de chaves e Unicode; mudar 1 byte, reordenar ou apagar
um evento quebra a cadeia); `quote-html` (escape de `<script>`, aspas, NUL e bidi; mesmos bytes e hash;
sem URL externa); `whatsapp`; transições; `webapp-permission`; `policy-coverage`; `navigation`;
`tables.test`. `permission.test.ts` e `parity.test.ts` sem mudança.

**Integração** (`tests/integration/commercial/*`; fábricas `createLead`, `createQuote`,
`createQuoteVersion`, `createSentQuote`, `createContract`, `createCommercialLink`; `useInlineMail`,
`mailsTo`, `linkIn`): `numbering` (20 envios simultâneos 1..20; erro depois de alocar não gasta; piso;
virada de ano em Recife; índice pega duplicata manual); `immutability` (triggers e CHECKs de integridade;
cascata da exclusão passa); `drafts` (lock 409, cliente arquivado, totais recalculados); `send`
(congelamento, links, marcador dos e-mails, versão anterior substituída, fila fora, PDF falso com
`setPdfRenderer` ready/failed/retry, **um teste com o Chromium real**); `acceptance` (fluxo feliz com
ip, ua, hashes e consentimentos; liberação sem contrato; PJ com poderes; PF divergente; 5 códigos errados
→ bloqueado com as tentativas gravadas; vencido; código antigo; idempotência; código fora de coluna e de
log); `acceptance-races` (dois aceites; aceite × vN+1; aceite × expiração às 23:59:59; aceite ×
cancelamento; aceite × `eraseClient` sem `40P01`; 5 verificações paralelas); `links`; `rate-limits`
(Redis fora → 503 sem desafio válido); `tenancy`; `leads` (conversão com acesso, documento existente,
gestor 403, `eraseLead` apaga linhas, arquivos e fila); `contracts`; `contract-races`; `finalize`
(página de evidências, `final_pdf_sha256`, anexo, `verifyDocument` só com o permitido); `routines`
(vencimento, lembretes por estágio idempotentes com link novo, limpeza de desafios, classificação, **pula
com a lista da guarda pendente**); `lgpd` (export sem `token_hash`, `code_hmac` nem caminhos; erase sem
sobra; export × aceite); `restore-guard-commercial` (sequências por `greatest`, links revogados, atenção,
idempotente); `import/commercial-guard`; `pages` (títulos, 403/404, `noindex`, `no-referrer`);
`attachments` (A.12).

**E2E** (celular e desktop, `MAIL_DRIVER=log`, código semeado com `hmacOtpForApp`):
`comercial-orcamento.spec.ts` (catálogo sugerido → orçamento para contato novo → 2 itens, 50/50 →
bloqueio → corrigir → enviar → "Abrir WhatsApp" com `wa.me` certo; nome de 120 caracteres sem espaço sem
rolagem lateral; foco no aviso; contraste); `comercial-aceite.spec.ts` (link → aceitar no celular →
comprovante; código errado, vencido, versão substituída; recusa, ajuste, versão atualizada;
`ConnectionBoundary`); `comercial-contrato.spec.ts` (gerar → enviar → RecJota assina → cliente assina →
PDF final → `/verificar/<código>` com arquivo certo "idêntico" e alterado "não é");
`comercial-portal.spec.ts` (client_admin vê "Contratos" e aceita; client_viewer não vê e recebe 403);
`cache-cabecalhos.spec.ts` (prefixos); acessibilidade (`one-time-code`, rótulos, `aria-live`, 44 px, Tab
sem armadilha no acordeão). **Segurança:** token malformado não consulta o banco; força bruta de código;
enumeração do `/verificar`; XSS; clickjacking; Referer; token e código fora de log, Redis e exportação;
upload com MIME falso ou acima de 10 MB → 413/415; CSRF.

### G.11 Fatiamento

Substituído pela Parte D, seção D.3 (C0 a C16).

### G.12 Decisões, riscos e perguntas

**Decisões:** Parte E (E.3, I1, I4, I5). D16: carimbo de tempo = relógio do Postgres + NTP + e-mail com o
hash às partes; RFC 3161 depois.

**Riscos:** texto jurídico sem revisão (C-D1, nenhuma promessa na interface); e-mail do código no spam ou
atrasado (SPF/DKIM/DMARC no DEPLOY, "confira o spam", reenvio com intervalo, fila `mail` rápida; cliente
só com WhatsApp fica com o aceite informado; SMS é v2); robôs de e-mail abrindo links (abrir não é
prova; a tela diz "pode ser a verificação automática do e-mail"); restauração depois de um aceite
(G.9, DEPLOY 8.4); fontes no PDF (teste com o Chromium real); carga do Chromium (concorrência 1, prioridade
do orçamento); conflito entre fases (resolvido na Parte B).

**Perguntas:** E.5, itens 14 e 16 a 24.

**Notas do juiz (condensadas).** Continuam valendo: catálogo de permissões separado (agora
`WebappPermission`); registro de policies do webapp separado; `WEBAPP_ONLY_TABLES`; página não devolve
410/429 (tabela com a coluna da ação); `robots.ts` sem `Disallow` (TELAS-390); fontes do worker por
`createRequire` (sem mexer no `build-worker.mjs`); processadores em `src/worker/processors.ts`;
`ConflictError`/`GoneError` criadas (agora no G1) e `P0001` sem tradução; e2e com código semeado
(`MAIL_DRIVER=log`); conversão de contato explícita (o `tenantScope` depende de `client_user`); envio
síncrono com o PDF depois e hash do HTML guardado; número no envio, "Próximo número" configurável; a
versão enviada vale enquanto a próxima está em rascunho; itens e parcelas relacionais por versão;
cláusulas em código versionadas (modelos editáveis em "Depois"); parcelas imutáveis + função de
vencimento, marca de liberação em `quotes.billing_released_at` (agora com o gancho da Fase 4); ordem
global das travas única; sem trigger de DELETE; restauração com piso das sequências, revogação de todos os
links e marca de atenção; envio do código depois do commit, com invalidação em transação curta e 503;
erro de código confirma a contagem; `token_hash` como nome de coluna; notificações com `client_ulid` e
`lead_ulid`; purga da fila de contato pelo ULID; rotinas classificadas no teste da LGPD; verificação de
arquivo no navegador; juros PF só "taxa legal"; `biome-ignore` com justificativa; `Signature` e
`Handshake`; `ensureCommercialSettings` sob demanda; escopo enxuto (o "Depois" de G.1).

---

## Parte H. Fase 4: Financeiro (desenho final revisado)

> **Ajustes da integração (prevalecem sobre o texto abaixo).**
> 1. `type AppPermission = Permission | WebappPermission` → `AnyPermission`; o `WebappPermission` já
>    existe (Fase 2): acrescentar `finance.view`, `finance.manage`, `finance.receivables` e
>    `finance.portal` — A.1.
> 2. Policies em `WEBAPP_POLICIES_BY_TABLE` (sem `model`); o teste de cobertura não compara com
>    `WEBAPP_MODELS` — A.2.
> 3. CHECKs que não são de enum entram em `INTEGRITY_CHECKS` (já existe desde a Fase 3) — lista em H.3.5.
> 4. `document_sequences` já existe (Fase 3): escopo `receivable` (não `finance_receivable`), colunas
>    `scope/year/last_value`; a Fase 4 cria **12** tabelas, não 13 — A.8, A.16.
> 5. `FINANCE_TIMEZONE` → `AGENCY_TIMEZONE` (`agencyToday`) — A.8.
> 6. `money.ts` e `br-document.ts` (singular) são os compartilhados; esta fase acrescenta `splitCents`,
>    `splitWithDownPayment` e `formatCentsCsv` — A.9.
> 7. Envio de arquivo por `POST /api/anexos/enviar?alvo=finance_entry|finance_invoice` (não
>    `/api/financeiro/arquivos/enviar`); a pagar em `agencia/financeiro/<AAAA>/…` — A.12.
> 8. Integração com o comercial pelo gancho `materializeReleasedQuote` (passo F4-8): idempotência por
>    `finance_entries.quote_installment_id` (único parcial) e `finance_recurrences.quote_id` (único
>    parcial); as FKs para `quotes` e `quote_installments` entram na `0010` — B16, B17.
> 9. `/pagar/` em `PUBLIC_TOKEN_PREFIXES` (cabeçalho no proxy, além do `Metadata.referrer`), página com
>    `PublicShell` — A.4.
> 10. Lembretes sobre `dueReminderStage`; WhatsApp por `whatsAppUrl` — A.10, A.11.
> 11. Guarda: seção `sequences` compartilhada (em vez de `finance.sequences`) — A.15.
> 12. Barra inferior do portal: Fotos, não Pagamentos (Pagamentos no menu e no "Seu painel") — A.18, I2.
> 13. Migration única `0010_financeiro.sql`; ARQUITETURA §38; `uqr@0.1.3` registrado na §14.
> 14. O fatiamento do §11 original foi substituído pela Parte D (D.4).

**Base:** `docs/PRODUTO.md`, `docs/PESQUISA-CAMPO.md` (FIN-01 a FIN-09, COB-01 a COB-03, NF-01, NF-02,
ORC-03, CTR-05, FOTO-09, GAL-05; regras "Consumidor, arras e juros", "Pix" e "NFS-e"; perguntas 3 a 6),
ARQUITETURA §3.1, §5.1, §6, §8.1, §10, §14, §29, §30, §32, §33, §34. Reaproveitados (conferidos):
`tenantScope` (para quem vê todos devolve `true` e inclui `client_id` nulo; lista restrita usa `IN (…)`;
com cliente ativo, filtra por ele), `canAccessClient`, `definePolicy`, `allows`, `allowsGlobally`,
`isAgency`, `isClient`, `seesEveryClient`, `can`, `assertCan`, `systemContext`,
`clientRestrictedContext`, `withActiveClient`, `generateToken`, `hashToken`, `isWellFormedToken`,
`RATE_LIMITS`, `throttle`, `rateLimitIp`, `getRequestMeta`, `verifyPassword`, `withTransaction` (sem
`setTypeParser`), `DomainError`, `parseInput`, `actionFailure`, `isUlid`, `getStorage()`,
`receiveToTemporary`, `fileResponse`, `contentDisposition`, `assertSameOrigin`, `fileTypeFromFile`,
`sendMail`, `MailOutbox`, `processSendMail`, `enqueue`, `jobIdFor`, `tickPayload`, `defineScheduler`,
`restoreListState()`, `insertNotification`, `activeOwners`, `receivesAgencyPush`, `buildCsv`,
`csvField`, `csvText`, `CSV_BOM`, `eraseClient`, `clientFolder`, `ROUTINES_WITH_CLIENT_TEXT`,
`EXPORT_SECRET_COLUMNS`, `clientAuditCondition`, guarda (`RevokedAccess`, `REVOKED_KINDS`,
`listRevokedAccess`, `reapplyRevocations`, `applyRestoreList`), `settings`, `BrandMark`, `SITE`,
`ConnectionBoundary`, helpers de teste. Versões: next 16.4.6, drizzle-orm 0.45.4, zod 4.6.7, bullmq
6.7.10, file-type 22.3.0, archiver 8.0.0, lucide-react 1.84.0 (`Wallet`). **Não instalado:** biblioteca
de QR; `uqr@0.1.3` (MIT, sem dependências) foi conferido no tarball: `encode(data, { ecc, border })` →
`{ size, data: boolean[][] }`, padrões `ecc: 'L'` e `border: 1` (o desenho usa `M` e 4); o
`qrcode@1.5.4` puxa `yargs`, `pngjs` e `dijkstrajs`.

### H.1 Escopo e não-escopo

**Entra.**

| # | Entrega | Pesquisa |
|---|---|---|
| E1 | **Contas** (banco PJ, caixa, cartão) com saldo inicial e data; "Esta conta é da empresa" desmarcado tira do saldo e da projeção; cartão com dia de fechamento e vencimento (a despesa vence na fatura) | FIN-01, FIN-05 |
| E2 | **Categorias** com modelos para foto, vídeo e social; seis tipos (receita, devolução a cliente, despesa, imposto, retirada e aporte dos sócios); "Pró-labore" e "Distribuição de lucros" são retirada, nunca despesa | FIN-01, FIN-02, FIN-07 |
| E3 | **Títulos a receber e a pagar**; o a receber tem código `2026/0123`; vencimento e competência; cliente obrigatório no a receber; rótulo de job; orçamento da Fase 3; parcelamento até 36 com sinal em % e soma exata | FIN-02, FIN-06, ORC-03 |
| E4 | **Recebimentos e pagamentos** parciais, com juros/multa e desconto separados do principal; estorno com motivo (nada se apaga); comprovante anexo | FIN-04, FIN-06 |
| E5 | **Fee mensal** por rotina diária idempotente, N meses à frente; histórico de valor para reajuste; avisos 30 dias antes do reajuste e do fim; "Pix Automático (configurado no banco)" só informativo | FIN-03, COB-03 |
| E6 | **Cobrança:** Pix copia-e-cola e QR (BR Code estático EMV, txid = código do título, CRC16); link sem conta (`/pagar/<token>`); "Cobrar no WhatsApp"; lembretes por e-mail 3 dias antes, no dia, 3 e 10 dias depois; link, linha digitável e PDF do boleto do banco; histórico de contatos; "Já paguei" sem anexo | COB-01, COB-02, FIN-04, FOTO-09 |
| E7 | **Fluxo de caixa:** realizado por mês; projetado em 30, 60 e 90 dias por semana; provisão de imposto pela alíquota efetiva no dia do DAS; semanas negativas; simulação "e se {cliente} atrasar N dias"; aviso de retiradas acima do resultado | FIN-05, FIN-08, FIN-01 |
| E8 | **Margem por cliente** (mês, trimestre, 12 meses) em regime de caixa; sem custo ligado, "indisponível", nunca 100% | FIN-02 |
| E9 | **Registro da NFS-e** do Emissor Nacional (número, chave, link, data, valor, PDF, XML); uma nota cobre vários títulos; "Recebimentos sem nota"; "Nota não exigida" com motivo; "Abrir Emissor Nacional" com dados para copiar | NF-01, NF-02 |
| E10 | **CSV para o contador:** movimentos e títulos, com BOM, `;` e vírgula decimal | FIN-07 |
| E11 | **Portal "Pagamentos"** (só client_admin): em aberto com Pix e boleto, pagos em 12 meses, notas | APROV-01 |
| E12 | **Integrações:** LGPD com retenção fiscal anonimizada, guarda, Saúde, e-mails, painel inicial, página do cliente e o comercial (F4-8) | — |

**Fora de propósito:** emitir NFS-e ou boleto; Pix dinâmico, Pix Automático por API, PSP, Open Finance,
webhook (a baixa é manual); calcular tributo (só provisão pela alíquota informada); OFX e conciliação
(txid e código já prontos para o casamento); contabilidade; bloquear entrega ou acesso por atraso (nunca
automático); cartão como meio de cobrança.

**Depois:** multa e juros calculados no título (cláusula da Fase 3 + revisão jurídica); Fator R;
transferência entre contas (inclui pagar a fatura do cartão de uma vez); comprovante enviado pelo
pagador; renegociação; .zip para o contador; recibo e notificação de cobrança em PDF (com
`src/server/documents/`); retirada planejada na projeção; rateio de overhead; expurgo depois da retenção
(o prazo de 5 anos só vence em 2031).

### H.2 Jornadas

**Negrito** é botão; {x} é variável; nome da agência de `getShellBranding().name`.

**H.2.1 Owner: primeira configuração.**
1. **Financeiro** pela primeira vez: "Seu financeiro começa aqui." / "Cadastre a conta PJ onde o dinheiro
   entra e a chave Pix que vai nas cobranças. Depois, crie o fee mensal de cada cliente." (**Cadastrar
   conta**, **Configurar Pix**); a primeira abertura chama `ensureFinanceDefaults()`.
2. **Cadastrar conta:** Nome ("Itaú PJ"); Tipo (Conta bancária / Caixa (dinheiro) / Cartão de crédito);
   "Esta conta é da empresa"; "Saldo em {data}" (`MoneyInput`); no cartão, "Fecha no dia" e "Vence no
   dia". **Salvar conta** → "Conta salva. O saldo de hoje já entra no fluxo de caixa." Erro de valor:
   "Não entendemos o valor "12.5". Use vírgula para os centavos, como em 12,50."
3. **Configurar Pix** (só owner): Chave; Nome do recebedor (até 25 letras, padrão "RECJOTA COMUNICACAO
   LTDA"); Cidade ("RECIFE"); "Digite sua senha para confirmar"; prévia "No app do banco do cliente vai
   aparecer: RECJOTA COMUNICACAO LTDA · RECIFE." **Salvar chave Pix** → "Chave Pix salva. Mandamos um
   aviso por e-mail a todos os proprietários." Erros: "Esta chave não parece um CNPJ, CPF, e-mail, celular
   (+55…) ou chave aleatória válida. Confira os caracteres e tente de novo."; "O CNPJ informado não confere
   (dígito verificador). Copie a chave direto do app do banco."; "Senha incorreta. Digite a senha que você
   usa para entrar."
4. **Imposto:** "Alíquota efetiva que o contador usa (%)" e "O DAS vence no dia" (padrão 20); ajuda "Serve
   só para estimar o imposto no fluxo de caixa. Não é o cálculo oficial: confirme com seu contador."
5. **Lembretes:** "Enviar lembretes por e-mail" e os dias (3 antes / no dia / 3 depois / 10 depois).

**H.2.2 Owner e admin: o dia a dia.**

**A. Resumo** (`/painel/financeiro`): cartões "A receber até domingo" (valor e quantidade), "Vencidos"
(valor e clientes, em REC RED com texto), "Saldo hoje (empresa)" (sem dados: "indisponível" + **Informar
saldos das contas**) e "Sem nota"; listas do que vence até domingo e dos vencidos.

**B. Fee mensal** (página do cliente, seção **Financeiro** → **Novo fee mensal**): Descrição, Valor,
"Vence todo dia" (1–31), "Vence no mês do serviço / no mês seguinte", Primeiro mês, Último mês, "Mês do
reajuste" e Índice (IPCA, IGP-M, % fixo, sem reajuste), Conta prevista, Forma de pagamento, "Gerar com
quantos meses de antecedência" (2). Prévia: "Vão ser criadas agora: jan/2027 (vence 10/01/2027) e
fev/2027 (vence 10/02/2027). As próximas saem sozinhas todo mês, 2 meses antes."; dia 29–31: "Nos meses
sem esse dia, o vencimento fica no último dia do mês." **Criar fee mensal** → "Fee criado. 2 parcelas já
estão em A receber." Aviso 30 dias antes: "Reajuste do fee de {cliente} em {mar/2027}: confira o índice
do período e aplique em Financeiro → Fee mensal." Faixa "Reajuste em mar/2027" com **Aplicar reajuste**
("Percentual (%)", "A partir de"; prévia "R$ 3.000,00 → R$ 3.138,60") → "Reajuste aplicado. As parcelas
em aberto a partir de mar/2027 foram atualizadas; as pagas não mudam." Fim: "O fee de {cliente} termina
em {mar/2027} (última parcela). Renove ou encerre." **Encerrar fee**: "Cancelar também as parcelas em
aberto depois de {mês}?" O fee de um orçamento aceito nasce sozinho (F4-8).

**C. Lançamento** (**Novo a receber** / **Novo a pagar**): Cliente (obrigatório no a receber; no a pagar,
"Ligue a um cliente para entrar na margem"), Categoria (por tipo), Descrição, Valor total, Competência,
1º vencimento, "Dividir em parcelas" (1–36), "Sinal (%)", Intervalo, "Mostrar ao cliente no portal",
link e linha do boleto. Prévia das parcelas ("A diferença de centavos fica nas primeiras parcelas."); no
cartão: "Vence com a fatura do cartão em 10/01/2027." **Criar 3 parcelas** / **Criar lançamento**. Erro:
"A categoria "Freelancer" é de despesa e não pode ser usada num a receber. Escolha uma categoria de
receita."

**D. Registrar recebimento** (**Registrar pagamento** no a pagar): "Valor recebido" (já com o saldo),
"Data do crédito" (hoje em Recife), Conta, Forma (Pix / Boleto / Transferência / Dinheiro / Cartão / Pix
Automático / Outra), ▸ "Juros, multa ou desconto", "Comprovante (opcional)", Observação; resumo vivo
(`aria-live`): "Abate R$ 1.000,00 · o título fica PAGO."

| Situação | Mensagem |
|---|---|
| Total | "Recebimento de R$ 1.500,00 registrado. Título pago." (entra em "Recebimentos sem nota": "Registre a nota quando emitir no Emissor Nacional.") |
| Parcial | "Recebimento de R$ 500,00 registrado. Faltam R$ 1.000,00." |
| Duplo clique ou rede caiu | "Este recebimento já estava registrado." |
| 409 | "Este título mudou enquanto você registrava (agora: R$ 500,00 de R$ 1.500,00 recebidos). Confira antes de registrar de novo." |
| Acima do saldo | "O valor abatido (R$ 1.600,00) passa do saldo em aberto (R$ 1.500,00). Confira o valor ou lance a diferença em "Juros e multa"." |
| Data futura | "A data do crédito não pode ser depois de hoje. Registre no dia em que o dinheiro entrou." |
| Título cancelado | "Este título foi cancelado em 05/01 por Ana. Reabra o título antes de registrar." |

**E. Estornar:** "Estornar este recebimento? Use só para corrigir um registro feito por engano. O título
volta a ficar em aberto e o estorno fica no histórico." (motivo obrigatório; com nota: "Este título tem a
NFS-e {número} registrada. Se o recebimento não aconteceu, cancele a nota no Emissor Nacional.").
**F. Cancelar e reabrir:** motivo obrigatório ("O título sai das cobranças e dos lembretes, mas continua
no histórico."; parcial: "Já entraram R$ 500,00. O saldo de R$ 1.000,00 será cancelado."). **G. Nota
fiscal:** **Abrir Emissor Nacional ↗** com "Dados para copiar" (tomador, CPF/CNPJ, valor, descrição,
competência); **Registrar nota emitida** (número, data, valor, chave e link opcionais, PDF e XML, títulos
cobertos) → "Nota {número} registrada. O cliente vê o PDF em Pagamentos."; **Nota não exigida** com
motivo. **H. Fluxo, margem e exportar:** H.6.

**H.2.3 Gestor:** **Financeiro** abre em **A receber**, só com os vinculados; pode **Cobrar** (WhatsApp,
e-mail, copiar link, copiar Pix), **Registrar contato**, **Pausar lembretes** e editar o contato de
cobrança; no lugar de **Registrar recebimento**: "Quem registra o recebimento é o financeiro da agência.
Avise pelo canal interno quando o cliente mandar o comprovante."; cartão "A receber deste cliente" na
página do cliente; outras áreas → 403. **H.2.4 Criador:** não vê.

**H.2.5 Cliente pelo link (`/pagar/<token>`).** Prévia do WhatsApp: "Cobrança — RecJota", sem valor.
`PublicShell` com "COBRANÇA 2026/0123", cliente e descrição, saldo em destaque e "Vence em 10/01/2027" ou
"Venceu em 10/01/2027 (há 5 dias)". **Pagar com Pix:** código numa caixa e **Copiar código Pix** ("Código
copiado. Abra o app do banco, escolha Pix copia e cola e cole."; falha: "Não deu para copiar
automaticamente. Toque e segure no código acima para copiar."); QR (aberto no desktop; **Ver QR Code** no
celular); "Recebedor: RECJOTA COMUNICACAO LTDA · CNPJ {CNPJ}. Confira o nome no app do banco antes de
confirmar.", com o CNPJ de Configurações → Comercial (`contractor_document`, formatado, o mesmo dos
orçamentos e contratos) e só quando cadastrado; sem ele, "Recebedor: RECJOTA COMUNICACAO LTDA. Confira o
nome no app do banco antes de confirmar." (`FINANCE_MESSAGES.receiverCheck`; nunca o CNPJ de `SITE`,
decisão C-D16). Boleto: **Abrir boleto (bb.com.br) ↗**, **Copiar linha digitável**, **Baixar boleto
(PDF)**. "Depois de pagar, a RecJota confirma o recebimento em até 1 dia útil." **Já paguei, avisar a
RecJota** ("Algum recado? (opcional)" → **Avisar que paguei** → "Pronto, avisamos a RecJota. A confirmação
sai em até 1 dia útil. Se tiver o comprovante, mande pelo WhatsApp.") e **Falar no WhatsApp**. Estados
(200): pago ("Pago em 08/01/2027. Obrigado!" + nota visível); cancelado ("Esta cobrança foi cancelada pela
RecJota. Se você já pagou, avise pelo WhatsApp para a gente conferir."); revogado ou vencido ("Este link
de cobrança não vale mais. Peça um link novo à RecJota pelo WhatsApp."); limite ("Muitas tentativas em
pouco tempo. Espere até uma hora e abra o link de novo."); sem conexão (`ConnectionBoundary`); token
inexistente ou cliente excluído → 404 (`src/app/pagar/not-found.tsx`).

**H.2.6 Portal (client_admin, `/portal/pagamentos`):** abas **Em aberto**, **Pagos** (12 meses), **Notas
fiscais**; cartão "Gestão de redes — jan/2027 · R$ 1.500,00 · Vence em 3 dias (10/01)" com **Pagar com
Pix** (`/portal/pagamentos/<ulid>`, mesmo bloco e "Já paguei"); vazios "Nada em aberto. Quando a RecJota
lançar uma cobrança, ela aparece aqui com o Pix pronto." e "Os pagamentos confirmados aparecem aqui, com a
nota fiscal."; nada técnico. Cartão "Você tem N pagamento(s) em aberto" no "Seu painel". **H.2.7
client_viewer:** não vê; quem paga recebe pelo link como "Contato de cobrança".

### H.3 Modelo de dados

`src/server/db/schema/finance.ts` (reexportado, relações); migration `0010_financeiro.sql` gerada, com os
triggers no fim. Convenções de A.3 (dinheiro `bigint` centavos com teto R$ 9.999.999,99 por título; data
`date` string no calendário de Recife; `*_bps`).

**H.3.1 Enums** (`src/shared/enums/finance-*.ts`): `FinanceDirection` (`receivable` A receber, `payable`
A pagar); `FinanceEntryStatus` (`open` Em aberto, `paid` Pago, `canceled` Cancelado, com
`canTransitionTo`); `FinanceAccountKind` (`bank`, `cash`, `card`); `FinanceCategoryKind` (`income`,
`income_refund`, `expense`, `tax`, `owner_draw`, `owner_contribution`); `FinancePaymentMethod` (`pix`,
`boleto`, `transfer`, `cash`, `card`, `pix_automatico`, `other`); `FinanceRecurrenceStatus` (`active`,
`paused`, `ended`); `FinanceAdjustmentIndex` (`none`, `ipca`, `igpm`, `fixed`); `FinanceInvoiceStatus`
(`issued`, `canceled`); `FinanceFileKind` (`receipt`, `boleto`, `invoice_pdf`, `invoice_xml`, `other`);
`FinanceCollectionKind` (`reminder_email`, `manual_email`, `whatsapp`, `link_copied`, `payer_notice`,
`note`); `FinanceEventType` (`created`, `updated`, `amount_changed`, `due_date_changed`,
`payment_registered`, `payment_voided`, `canceled`, `reopened`, `recurrence_created`,
`recurrence_adjusted`, `recurrence_paused`, `recurrence_resumed`, `recurrence_ended`,
`invoice_registered`, `invoice_canceled`, `invoice_waived`, `file_added`, `file_removed`,
`opening_balance_changed`, `pix_key_changed`, `tax_rate_changed`, `client_erased`,
`restored_after_backup`, `materialized_from_quote`).

Transições (`transitionFinanceEntry()`): `open → paid` (quando `paid_cents` chega a `amount_cents`);
`open → canceled` (com motivo; parcial cancela o saldo); `paid → open` (estorno); `canceled → open`
(reabrir); `paid → canceled` proibido ("Este título já está pago. Estorne o recebimento antes de
cancelar."). Status mostrado (`displayStatus(entry, today)`, nunca gravado): Cancelado; Pago; Vencido
(`due_on < today`; "Vencido · pago em parte" com `paid_cents > 0`); Pago em parte; Em aberto. O dia do
vencimento ainda não é atraso; `today` = `agencyToday(now)`. Fee: `active ⇄ paused`, `active|paused →
ended`. Nota: `issued → canceled`.

**H.3.2 Tabelas novas (12).**

- **`finance_accounts`** (agência): `id`, `ulid`, timestamps, `name` (1..60), `kind`, `is_business`
  (true), `bank_name`, `opening_balance_cents` (pode ser negativo), `opening_balance_on` (CHECK
  `finance_accounts_opening_balance_pair_check`), `card_closing_day`/`card_due_day` (CHECK
  `finance_accounts_card_days_check`), `archived_at`, `sort_order`, `created_by` (set null),
  `lock_version` + trigger. Único `lower(name) where archived_at is null`.
- **`finance_categories`** (agência): `id`, `ulid`, timestamps, `name`, `kind`, `system_key` (único
  parcial), `archived_at`, `sort_order`. Único `(kind, lower(name))`. Modelos por
  **`ensureFinanceDefaults(tx)`** em código (`INSERT … ON CONFLICT (system_key) DO NOTHING`), na primeira
  abertura e na fábrica de teste (migration não serve: `resetDb` faz `TRUNCATE` de tudo): receita
  (`fee_mensal`, `producao_foto`, `producao_video`, `projeto`, `outras_receitas`); devolução
  (`devolucao_cliente`); despesa (`freelancer`, `locacao_equipamento`, `deslocamento`,
  `musica_banco_imagens`, `ferramentas`, `escritorio`, `contabilidade`, `tarifas_bancarias`, `folha`);
  imposto (`impostos_das`); retirada (`pro_labore`, `distribuicao_lucros`); aporte (`aporte_socios`).
  Categoria de sistema só renomeia. A receber aceita `income` e `owner_contribution`; a pagar aceita
  `expense`, `tax`, `owner_draw` e `income_refund`.
- **`finance_client_profiles`**: `id`, timestamps, `client_id` (cascade, **único**), `contact_name`,
  `contact_email`, `contact_phone` (dígitos com DDI), `reminders_enabled` (true),
  `receipt_email_enabled` (true). Razão social e documento vêm de `clients`.
- **`finance_recurrences`** (fee): `id`, `ulid`, timestamps, `client_id` (cascade), `description`
  (1..140), `category_id` (restrict), `account_id` (set null), `due_day` (CHECK
  `finance_recurrences_due_day_range_check` 1..31; 31 = último), `due_month_offset` (CHECK
  `finance_recurrences_month_offset_range_check` 0..1), `starts_on` e `ends_on` (dia 1; CHECK
  `finance_recurrences_dates_check`), `next_competence` (cursor), `months_ahead` (2; CHECK
  `finance_recurrences_months_ahead_range_check` 0..6), `adjustment_month` (1..12), `adjustment_index`
  (`none`), `adjustment_alerted_for`, `end_alerted_for`, `payment_method` (`pix`), `status` (`active`),
  **`quote_id` → quotes set null (único parcial `where quote_id is not null`)**, `created_by`,
  `lock_version` + trigger. Índices: `(status, next_competence)`, FKs.
- **`finance_recurrence_amounts`**: `id`, `recurrence_id` (cascade), `valid_from` (dia 1), `amount_cents`
  (CHECK `finance_recurrence_amounts_positive_check` > 0), `reason`, `created_by`, `created_at`; único
  `(recurrence_id, valid_from)`; o valor de uma competência é o da linha com o maior `valid_from` ≤
  competência.
- **`finance_entries`** (título): `id`, `ulid`, timestamps, `direction`, `status` (`open`), `code`/
  `code_year`/`code_seq` (só a receber: CHECK `finance_entries_code_direction_check`; únicos `code` e
  `(code_year, code_seq)`), `client_id` (set null; CHECK `finance_entries_client_check`: `direction =
  'payable' or client_id is not null or anonymized_at is not null`), `counterparty_name`, `category_id`
  (restrict), `account_id` (set null), `recurrence_id` (set null), `competence` (dia 1; CHECK
  `finance_entries_competence_first_day_check`), `due_on`, `description` (1..140), `notes` (≤ 2.000;
  nunca no portal nem no link), `job_label`, `amount_cents` (CHECK `finance_entries_amount_range_check`
  `> 0 and <= 999999999`), `paid_cents` (0; CHECK `finance_entries_paid_range_check` `between 0 and
  amount_cents`), `paid_on`, `canceled_at`/`canceled_by`/`cancel_reason`, `installment_group`,
  `installment_number`/`installment_count` (CHECK `finance_entries_installment_check`), **`quote_id` →
  quotes set null** e **`quote_installment_id` → quote_installments set null (único parcial `where
  quote_installment_id is not null`)**, `payment_method`, `boleto_url` (só `https:`; CHECK
  `finance_entries_boleto_check`), `boleto_line` (47 ou 48 dígitos), `client_visible` (true),
  `invoice_id` (set null), `invoice_waived_reason`, `reminders_paused` (false),
  `reminders_snoozed_until`, `anonymized_at`, `created_by`/`updated_by`, `lock_version` + trigger. CHECK
  `finance_entries_status_coherence_check`:

  ```sql
  check (case status
    when 'paid' then paid_cents = amount_cents
    when 'open' then paid_cents < amount_cents
    when 'canceled' then paid_cents < amount_cents and canceled_at is not null and cancel_reason is not null
  end)
  ```

  Índices: `(direction, status, due_on)`; parcial `(due_on) where status = 'open' and direction =
  'receivable'`; `(client_id, due_on)`; `(competence)`; **único parcial `(recurrence_id, competence) where
  recurrence_id is not null`**; `installment_group`; FKs. Título nunca é apagado pela tela (só cancelado);
  a única exclusão é a da LGPD.
- **`finance_payments`** (imutáveis, salvo o estorno): `id`, `ulid`, timestamps, `entry_id` (restrict),
  `account_id` (restrict), `paid_on` (não futuro), `cash_cents` (CHECK `finance_payments_cash_positive_check`
  > 0), `principal_cents`, `charges_cents`, `discount_cents` (CHECK `finance_payments_parts_check` ≥ 0),
  `method`, `idempotency_key uuid` (**único `(entry_id, idempotency_key)`**), `note` (≤ 500),
  `voided_at`/`voided_by`/`void_reason` (CHECK `finance_payments_void_check`), `recorded_by`. CHECK
  `finance_payments_balance_check` (`cash_cents = principal_cents + charges_cents - discount_cents`).
  Índices `(account_id, paid_on)`, `paid_on`, FKs. Trigger `finance_payments_guard`: recusa UPDATE de
  `entry_id`, `account_id`, `paid_on`, `*_cents`, `idempotency_key` e todo DELETE (o `TRUNCATE` do
  `resetDb` não dispara trigger de linha).
- **`finance_invoices`**: `id`, `ulid`, timestamps, `client_id` (set null), `number` (1..30; único parcial
  `where status = 'issued'`), `access_key` (único parcial), `verification_url` (`https:`), `issued_on`,
  `amount_cents` (CHECK `finance_invoices_amount_positive_check`), `taxes_note`, `status` (`issued`),
  `canceled_at`/`cancel_reason`, `visible_to_client` (true), `recorded_by`.
- **`finance_files`**: `id`, `ulid`, `created_at`, `entry_id` e `invoice_id` (cascade; CHECK
  `finance_files_owner_check` `num_nonnulls(entry_id, invoice_id) = 1`), `payment_id` (set null),
  `client_id` (set null), `kind`, `path` (a receber e nota: `clients/<id>/financeiro/<ulid>.<ext>`; a
  pagar: `agencia/financeiro/<AAAA>/<ulid>.<ext>`), `original_name`, `mime_type` (PDF, JPEG, PNG, WebP;
  XML só em `invoice_xml`), `size_bytes`, `sha256` (único parcial `(entry_id, sha256) where entry_id is not
  null`), `visible_to_client` (false; true por padrão em `boleto` e `invoice_pdf`), `uploaded_by`.
- **`finance_charge_links`** (contrato de A.4): `id`, `ulid`, timestamps, `token_hash` (**único**),
  `client_id` (cascade), `entry_id` (cascade), `channel` (`email`, `whatsapp`, `copy`, `reminder`),
  `expires_at`, `revoked_at`/`revoked_by`, `open_count` (robô de prévia não conta: `isLinkPreviewBot`),
  `first_opened_at`/`last_opened_at`, `created_by`.
- **`finance_collection_events`**: `id`, `created_at`, `entry_id` (cascade), `client_id` (cascade),
  `kind`, `offset_days` (só `reminder_email`), `stage_due_on`, `outcome` (`queued`, `not_queued`,
  `skipped`, `recorded`), `charge_link_id` (set null), `actor_id` (set null), `message` (≤ 500), `ip` (só
  `payer_notice`). **Único parcial `(entry_id, offset_days, stage_due_on) where kind = 'reminder_email'`**
  (mudar o vencimento reabre as etapas).
- **`finance_events`** (só inclusão, fora da poda de 365 dias): `id`, `entity`/`entity_ulid`,
  `client_ulid` (**sem FK e sem `client_id`**), `event`, `actor_user_ulid`/`actor_label`, `source`
  (`painel`, `portal`, `link`, `rotina`, `cli`, `restauracao`), `before`/`after` jsonb (só campos
  financeiros: valores, datas, status, código, conta, categoria; nunca e-mail, telefone ou notas),
  `reason`, `created_at`. Índices `(entity_ulid, created_at)`, `client_ulid`, `created_at`. Triggers com
  `recjota_forbid_update()` e `recjota_forbid_delete()`. Sem `client_id`, passa no
  `rowsReferencing('client_id', …)` do teste de exclusão.

`document_sequences` (Fase 3) é usada com o escopo `receivable` (A.8).

**H.3.3 Tabelas existentes.** Nenhuma coluna nova em tabela do Laravel. `settings` (agência) ganha
`finance.pix` (`{ keyType, key, merchantName, merchantCity, updatedAt, updatedByUlid }`), `finance.tax`
(`{ effectiveRateBps, dasDueDay }`) e `finance.reminders` (`{ enabled, offsets: [-3, 0, 3, 10] }`),
lidas e gravadas por `src/server/modules/finance/settings.ts` (fora de `AGENCY_SETTING_KEYS`, que é a
lista da marca com cache próprio). `NotificationType`: `FinancePayerNotified`, `FinanceRecurrenceAlert`,
`FinancePixKeyChanged` (com `client_ulid` quando falam de cliente). `system_heartbeats`: linha
`financeiro`. `activity_log`: não muda.

**H.3.4 Armazenamento:** A.12 (`clients/<id>/financeiro/…` sai com o cliente; `agencia/financeiro/…`
fica; entra no `tar` do backup).

**H.3.5 `INTEGRITY_CHECKS` desta fase:** `finance_accounts_opening_balance_pair_check`,
`finance_accounts_card_days_check`, `finance_recurrences_due_day_range_check`,
`finance_recurrences_month_offset_range_check`, `finance_recurrences_dates_check`,
`finance_recurrences_months_ahead_range_check`, `finance_recurrence_amounts_positive_check`,
`finance_entries_code_direction_check`, `finance_entries_client_check`,
`finance_entries_competence_first_day_check`, `finance_entries_amount_range_check`,
`finance_entries_paid_range_check`, `finance_entries_status_coherence_check`,
`finance_entries_installment_check`, `finance_entries_boleto_check`,
`finance_payments_cash_positive_check`, `finance_payments_parts_check`, `finance_payments_balance_check`,
`finance_payments_void_check`, `finance_invoices_amount_positive_check`, `finance_files_owner_check`.

### H.4 Permissões

Catálogo de A.1 (`finance.view`, `finance.manage`, `finance.receivables`, `finance.portal`) +
`billing.manage` do Laravel (só owner). `allows(ctx, p, clientId)` resolve o vínculo do gestor; o a
pagar, as contas, o caixa, o fluxo, a margem, as notas e a exportação são da agência
(`allowsGlobally`).

| Ação | owner | admin | gestor | client_admin | Regra |
|---|:-:|:-:|:-:|:-:|---|
| Resumo, A pagar, contas, fluxo, margem, notas, exportar | ✓ | ✓ | | | `finance.view` global |
| A receber: listar, detalhe, histórico | ✓ | ✓ | vinculados | | `finance.receivables` + `allows` por cliente |
| Cobrar (WhatsApp, e-mail, copiar link e Pix), registrar contato, pausar lembretes, editar contato de cobrança | ✓ | ✓ | vinculados | | `finance.receivables` + `allows` |
| Criar e editar título, parcelar, cancelar, reabrir | ✓ | ✓ | | | `finance.manage` |
| Registrar recebimento ou pagamento, estornar | ✓ | ✓ | | | `finance.manage` |
| Fee mensal (criar, reajustar, pausar, encerrar) | ✓ | ✓ | | | `finance.manage` |
| Registrar ou cancelar nota, "Nota não exigida" | ✓ | ✓ | | | `finance.manage` |
| Contas e categorias | ✓ | ✓ | | | `finance.manage` |
| Chave Pix, alíquota e régua | ✓ | | | | `settingPolicy.manageFinance` (`billing.manage`) + senha na chave Pix |
| Portal Pagamentos | | | | ✓ | `finance.portal` + `canAccessClient` + `withActiveClient` |
| Página `/pagar/<token>` | — | — | — | — | só o token (qualquer pessoa com o link) |

**Policies** (10, em `WEBAPP_POLICIES_BY_TABLE`, todas com `TenantAware`/`definePolicy` e as 5 ações):
`financeAccountPolicy` e `financeCategoryPolicy` (ver: `finance.view`; criar, editar e "apagar" =
arquivar: `finance.manage`); `financeClientProfilePolicy` (ver, criar, editar: `finance.receivables`
por cliente; apagar: `finance.manage`); `financeRecurrencePolicy` (ver: `finance.receivables` por
cliente; o resto: `finance.manage`); `financeEntryPolicy` (a receber: ver com `finance.receivables` por
cliente; a pagar: `finance.view` global; criar, editar e cancelar: `finance.manage`; ações extras
`collect` e `registerPayment`); `financePaymentPolicy` (ver: como o título; criar e estornar:
`finance.manage`; `delete` sempre falso); `financeInvoicePolicy` (ver: `finance.view` ou portal com
`visible_to_client`; criar e cancelar: `finance.manage`; `delete` sempre falso); `financeFilePolicy`
(ver: como o dono, ou portal/link quando `visible_to_client`; criar e remover: `finance.manage`);
`financeChargeLinkPolicy` (emitir, ver e revogar: `finance.receivables` por cliente);
`financeCollectionEventPolicy` (ver e criar: `finance.receivables` por cliente; editar e apagar: falso).
**Sem policy** (2, em `TABLES_WITHOUT_POLICY`, com motivo): `finance_recurrence_amounts` ("linha filha
do fee: lida e gravada só pelo caso de uso do fee, que já checa `financeRecurrencePolicy`") e
`finance_events` ("trilha só de inclusão; lida pela tela do registro, que já checa a policy dele").

**Navegação.** `CAN_OPEN.finance = can(finance.view) || can(finance.receivables)`; o gestor abre em
**A receber** (`/painel/financeiro` redireciona); as abas Resumo, A pagar, Fee mensal, Fluxo, Margem,
Notas, Exportar e Configurações não aparecem para ele, e a rota responde 403 com o texto padrão.
`PORTAL_CAN_OPEN.payments = allowsGlobally(WebappPermission.FinancePortal)` (A.18; só client_admin tem
a permissão; entrada explícita, porque o mapa é `Partial`).

### H.5 Casos de uso e consultas

Módulo `src/server/modules/finance/` (camadas da ARQUITETURA §3.1: Server Action/route handler → caso
de uso com `parseInput` e policy → registros). Toda escrita em `withTransaction`; e-mail e push pelo
`MailOutbox` com `flush()` depois do commit; toda mudança grava `finance_events` (`events.ts`,
`recordFinanceEvent(tx, …)`), e a mudança de configuração grava também `auditWebappChange`.

| Arquivo | Funções | Notas |
|---|---|---|
| `settings.ts` | `getFinanceSettings`, `savePixKey(ctx, input, password)`, `saveTaxSettings`, `saveReminderSettings` | chave Pix: `verifyPassword`, `validatePixKey`, evento `pix_key_changed` com a chave mascarada (últimos 4), e-mail `finance-pix-key-changed` e notificação `FinancePixKeyChanged` a **todos** os owners ativos (`activeOwners`), sem push (sem cliente) |
| `categories.ts` | `ensureFinanceDefaults(tx)`, `createCategory`, `renameCategory`, `archiveCategory` | categoria de sistema só renomeia |
| `accounts.ts` | `createAccount`, `updateAccount`, `archiveAccount` | evento `opening_balance_changed`; conta com movimento não muda de tipo |
| `profiles.ts` | `upsertClientFinanceProfile` | telefone por `normalizeWhatsAppPhone`; e-mail em minúsculas |
| `entries.ts` | `createEntry`, `createInstallmentPlan`, `updateEntry`, `cancelEntry`, `reopenEntry`, `setInstallmentDueDate` | ver abaixo |
| `payments.ts` | `registerPayment`, `voidPayment` | ver abaixo |
| `invoices.ts` | `registerInvoice`, `cancelInvoice`, `waiveInvoice`, `clearInvoiceWaiver` | nota cobre vários títulos do mesmo cliente; soma dos títulos ≠ valor da nota só avisa |
| `recurrences.ts` | `createRecurrence`, `adjustRecurrence`, `pauseRecurrence`, `resumeRecurrence`, `endRecurrence` | ver abaixo |
| `generator.ts` | `generateRecurrenceEntries(tx, recurrenceId, today)` | ver abaixo |
| `from-quote.ts` | `materializeReleasedQuote(tx, quoteId)`, `findUnmaterializedQuotes(db)` | passo F4-8 |
| `charge.ts` | `issueChargeLink`, `openChargeLink`, `notifyPayerPaid`, `chargeWhatsAppUrl`, `sendChargeEmail`, `recordCollectionNote`, `pauseReminders`, `revokeChargeLinks` | sobre `public-links` (A.4); `notifyPayerPaid` grava `payer_notice`, põe `reminders_snoozed_until = hoje + 3 dias` e avisa quem tem `finance.manage` e os gestores do cliente (`FinancePayerNotified`, e-mail e push com `clientUlid`) |
| `reminders.ts` | `dispatchFinanceReminders(now)` | rotina de A.11 |
| `queries.ts` | `getFinanceSummary`, `listReceivables`, `listPayables`, `getEntryDetail`, `listPendingQuoteInstallments`, `listWithoutInvoice`, `accountBalances`, `listRecurrences`, `clientFinanceCard`, `portalPayments`, `portalPaymentDetail` | todas com `tenantScope` ou `allowsGlobally` |
| `cashflow.ts` | `realizedByMonth`, `projection`, `simulateDelay`, `marginByClient` | regras puras em `src/shared/rules/finance-cashflow.ts` |
| `export.ts` | `exportMovementsCsv`, `exportEntriesCsv` | `buildCsv`, `csvText`, `CSV_BOM`, `formatCentsCsv` |
| `files.ts` | alvos `finance_entry` e `finance_invoice` de `ATTACHMENT_TARGETS`, `deliverFinanceFile`, `removeFinanceFile` | A.12 |
| `lgpd.ts` | `exportClientFinance`, `detachClientFinance` | H.9 |
| `check.ts` | `checkFinanceIntegrity(db)` | `finance:check` e rotina diária |

**Títulos.** `createEntry` valida a combinação direção × categoria (`categoryAllowedFor(direction,
kind)`), cliente obrigatório no a receber, competência no dia 1, vencimento (no cartão,
`cardDueDate(spentOn, closingDay, dueDay)`). O código do a receber sai de `nextDocumentNumber(tx,
'receivable')` **na mesma transação** e só depois de todas as validações (número queimado só se a
transação inteira cair, e aí volta junto: a sequência é linha travada, não `SEQUENCE`). `createInstallmentPlan`
usa `splitWithDownPayment(total, count, downPaymentBps)` (soma exata, centavos nas primeiras) e cria as N
parcelas com `installment_group` (ULID), números na ordem das parcelas. `updateEntry` exige
`lock_version` (409 com o estado atual por `ConflictError`); valor novo não pode ficar abaixo de
`paid_cents`; mudar o vencimento reabre as etapas da régua (a chave única inclui `stage_due_on`).
`cancelEntry` exige motivo; parcial vira "cancelado o saldo" (status `canceled` com `paid_cents` mantido);
pago → recusa com o texto de H.3.1. `setInstallmentDueDate` resolve a parcela `on_delivery` (cria o
título que faltava, F4-8).

**Recebimento** (`registerPayment(ctx, entryUlid, input)`; `input.idempotencyKey` é um UUID gerado no
formulário a cada abertura):

1. `SELECT … FOR UPDATE` do título; se já existe pagamento com `(entry_id, idempotency_key)`, devolve o
   mesmo resultado com `alreadyRecorded: true` ("Este recebimento já estava registrado.").
2. Status `canceled` → `DomainError` com o texto de H.2.2-D; `expectedPaidCents` diferente do atual →
   `ConflictError` (409) com o estado novo.
3. `principal = cash − charges + discount`; `principal ≤ amount − paid` (senão o texto "passa do saldo");
   `paid_on ≤ agencyToday(now)`.
4. Insere o pagamento, soma `paid_cents`, ajusta `status`/`paid_on` (`transitionFinanceEntry`), evento
   `payment_registered`; com `receipt_email_enabled` e e-mail de cobrança, e-mail `finance-receipt`
   ("Recebemos R$ … de {cliente} — obrigado") com `clientUlid` e `entryUlid`.
5. Pago por inteiro: revoga os links de cobrança válidos? **Não**: a página passa a mostrar "Pago em …"
   (estado 200). Os lembretes param porque a rotina só olha título `open`.

`voidPayment` exige motivo, marca `voided_*` (único UPDATE que o trigger aceita), subtrai de
`paid_cents`, volta o título a `open` se preciso, evento `payment_voided`; com nota registrada, mostra o
aviso de H.2.2-E.

**Fee** (`createRecurrence`): grava o fee, a primeira linha de `finance_recurrence_amounts` e chama
`generateRecurrenceEntries` na mesma transação (a prévia de H.2.2-B é a mesma função em modo seco).
`generateRecurrenceEntries`: trava o fee (`FOR UPDATE`); enquanto `next_competence ≤
min(addMonths(monthOf(today), months_ahead), ends_on)` e `status = 'active'`: valor =
`amountFor(competence)`, vencimento = `recurrenceDueDate(competence, due_day, due_month_offset)`
(31 → último dia); **confere antes** se já há título `(recurrence_id, competence)` — só então pega o
número e insere (o `ON CONFLICT DO NOTHING` sozinho queimaria um número, abrindo buraco na sequência);
avança `next_competence`. Pausa não gera retroativo: ao retomar, `next_competence` pula para o mês atual.
`adjustRecurrence(percent | newAmount, validFrom)`: nova linha de valor; atualiza os títulos **em aberto
e sem recebimento** a partir de `validFrom` (evento `amount_changed` em cada um); os com recebimento
parcial ficam e aparecem listados na confirmação. `endRecurrence(lastCompetence, cancelOpenAfter)`.

**Consultas e regras do caixa** (`src/shared/rules/finance-cashflow.ts`, puras e testadas):

- **Saldo da conta** em D = `opening_balance_cents` + Σ `cash_cents` dos pagamentos não estornados do
  a receber naquela conta com `opening_balance_on < paid_on ≤ D` − Σ do a pagar. Cartão não tem saldo
  próprio (a despesa vence na fatura e é paga pela conta do banco, F-D14). "Saldo hoje (empresa)" soma
  as contas `bank` e `cash` com `is_business` e não arquivadas; se uma delas não tem saldo inicial, o
  cartão mostra "indisponível" (nunca zero).
- **Realizado por mês** (regime de caixa, por `paid_on`): receitas, devoluções, despesas, impostos,
  retiradas e aportes; **resultado** = receitas − devoluções − despesas − impostos; retirada e aporte
  ficam fora do resultado. Aviso quando as retiradas dos últimos 3 meses passam do resultado dos mesmos
  meses: "As retiradas dos últimos 3 meses (R$ …) passaram do resultado (R$ …). Confira com seu
  contador."
- **Projeção 30/60/90** por semana (segunda a domingo, calendário de Recife): saldo de hoje + a receber
  em aberto por vencimento − a pagar em aberto + fees ainda não gerados (virtuais, pelo valor vigente) −
  imposto provisionado (alíquota efetiva × receitas do mês, lançado no dia do DAS do mês seguinte;
  meses passados usam o recebido, futuros o previsto). Vencidos aparecem numa linha própria, **fora** da
  soma, com "Contar vencidos na projeção" (desligado). Semana com saldo negativo em REC RED + texto.
- **Simulação** "e se {cliente} atrasar N dias" (0 a 90): desloca só os títulos desse cliente; nada é
  gravado.
- **Margem por cliente** (mês, trimestre, 12 meses): recebido − devoluções − despesas pagas ligadas ao
  cliente. Sem despesa ligada no período: margem "indisponível" e a dica "Ligue as despesas de
  freelancer e locação ao cliente para ver a margem."; sem receita: "indisponível".
- **Sem nota:** a receber `paid` sem `invoice_id` e sem `invoice_waived_reason`, de cliente não
  excluído; o Resumo mostra a contagem.
- Somas com `coalesce(sum(...), 0)` + `assertCents` (A.3); data de hoje sempre por `agencyToday(now)`.

### H.6 Pix: BR Code estático e QR

`src/shared/rules/pix-brcode.ts` (puro):

- `validatePixKey(raw)` → `{ type: 'cnpj' | 'cpf' | 'email' | 'phone' | 'evp', key }` ou erro com o
  texto de H.2.1: CNPJ (14 dígitos e DV, por `br-document.ts`), CPF (11 e DV), e-mail (minúsculas, ≤ 77),
  celular (`+55` + 10 ou 11 dígitos), aleatória (UUID em minúsculas, 36 caracteres).
- `normalizePixText(text, max)`: NFD, remove acentos, maiúsculas, só `[A-Z0-9 ]`, espaços simples,
  corta em `max` (nome 25, cidade 15).
- `pixTxid(code)`: `2026/0123` → `RJ20260123` (só `[A-Za-z0-9]`, ≤ 25).
- `buildPixBrCode({ key, merchantName, merchantCity, amountCents, txid })` monta os campos EMV-MPM na
  ordem: `00` = `01`; `26` = (`00` `br.gov.bcb.pix`, `01` chave); `52` = `0000`; `53` = `986`; `54` =
  valor com ponto e duas casas (`1500.00`); `58` = `BR`; `59` nome; `60` cidade; `62` = (`05` txid);
  `63` = CRC16-CCITT-FALSE (polinômio `0x1021`, início `0xFFFF`) calculado sobre todo o texto incluindo
  `6304`, em hexadecimal maiúsculo com 4 dígitos. **Sem** o campo `01` (estático) e **sem** `26-02`
  (F-D8). Recusa se o `26` passar de 99 caracteres.
- `crc16ccitt(text)` exportada para o teste. Vetores conferidos pelo integrador: `123456789` → `29B1`;
  exemplo do manual do BR Code (chave aleatória, "Fulano de Tal", "BRASILIA", txid `***`) → `1D3D`;
  caso RecJota completo (chave CNPJ fictícia `12345678000195`, R$ 1.500,00, txid `RJ20260123`):
  `00020126360014br.gov.bcb.pix01141234567800019552040000530398654071500.005802BR5924RECJOTA COMUNICACAO LTDA6006RECIFE62140510RJ202601236304E08F`.
- O valor é sempre o **saldo** (`amount − paid`) no momento em que a página abre; título pago ou
  cancelado não mostra Pix.

**QR** (`src/server/modules/finance/pix-qr.ts`): `encode(brcode, { ecc: 'M', border: 4 })` do
`uqr@0.1.3` → matriz → SVG montado no servidor (um `<path>` com os módulos escuros, `shape-rendering:
crispEdges`, fundo branco fixo mesmo no tema escuro, `role="img"` e `aria-label="QR Code do Pix de R$
1.500,00"`). Nada de imagem gravada, serviço externo ou biblioteca no cliente. `PixBlock`
(`src/components/finance/pix-block.tsx`): código numa caixa selecionável (`CopyButton`), QR (aberto no
desktop, **Ver QR Code** no celular), recebedor e aviso de conferir o nome.

### H.7 Rotas e telas

**Painel** (`src/app/painel/financeiro/…`, ícone `Wallet`, depois de Comercial no menu):

| Rota | Tela | Quem |
|---|---|---|
| `/painel/financeiro` | Resumo (gestor → redireciona para A receber) | owner, admin |
| `/painel/financeiro/receber` | A receber: filtros Vencidos / Esta semana / Este mês / Todos, cliente, status; bloco "Parcelas aguardando data" | owner, admin, gestor (vinculados) |
| `/painel/financeiro/pagar` | A pagar | owner, admin |
| `/painel/financeiro/novo?tipo=receber\|pagar` | formulário de lançamento e parcelamento | owner, admin |
| `/painel/financeiro/titulos/[ulid]` | detalhe: valores, recebimentos, arquivos, nota, cobranças (links, contatos, lembretes) e histórico (`finance_events`) | como a policy |
| `/painel/financeiro/fees` e `/fees/[ulid]` | fees, valores, reajuste, encerrar | owner, admin |
| `/painel/financeiro/fluxo` | realizado, projeção 30/60/90, simulação | owner, admin |
| `/painel/financeiro/margem` | margem por cliente | owner, admin |
| `/painel/financeiro/notas` | Sem nota, notas registradas, Emissor Nacional | owner, admin |
| `/painel/financeiro/exportar` | CSV para o contador | owner, admin |
| `/painel/financeiro/configuracoes` | contas, categorias, Pix (owner), imposto (owner), lembretes (owner) | owner, admin |
| seção **Financeiro** em `/painel/clientes/[ulid]` | cartão "A receber deste cliente", fees, títulos, contato de cobrança | como a policy |

Route handlers: `GET /api/financeiro/exportar?de=&ate=&tipo=movimentos|titulos` (CSV, `finance.view`,
`Cache-Control: private, no-store`); `GET /api/financeiro/arquivos/[ulid]` (entrega com
`financeFilePolicy`); envio por `POST /api/anexos/enviar?alvo=finance_entry|finance_invoice&id=<ulid>&tipo=<kind>`
(A.12). Abas internas (`FinanceTabs`): Resumo · A receber · A pagar · Fee mensal · Fluxo · Margem ·
Notas · Mais (Exportar, Configurações); no celular rolam na horizontal, com a aba ativa visível.

**Portal:** `/portal/pagamentos` (abas Em aberto, Pagos, Notas fiscais) e `/portal/pagamentos/[ulid]`
(PixBlock, boleto, "Já paguei"); arquivo `GET /portal/pagamentos/[ulid]/arquivo/[fileUlid]` (só
`visible_to_client`). **Público:** `/pagar/[token]` (página), `/pagar/[token]/arquivo/[fileUlid]`
(boleto visível), `src/app/pagar/not-found.tsx`; Server Action `notifyPaidAction` (Já paguei).

**Wireframes** (celular, 390 px; desktop em duas colunas onde couber).

```
┌ Financeiro ─────────────────────┐   ┌ COBRANÇA 2026/0123 ─────────────┐
│ [Resumo][A receber][A pagar][…] │   │ [•] RECJOTA                     │
│ A receber até domingo           │   │ Gestão de redes — jan/2027      │
│ R$ 4.500,00 · 3 títulos         │   │ Cliente: Padaria Sol            │
│ Vencidos  R$ 1.500,00 · 1 cli.  │   │ R$ 1.500,00                     │
│ Saldo hoje (empresa)            │   │ Vence em 10/01/2027             │
│ indisponível [Informar saldos]  │   │ ┌ Pix copia e cola ───────────┐ │
│ Sem nota  2                     │   │ │ 00020126…6304A1B2           │ │
│ ─ Vence até domingo ──────────  │   │ └─────────────────────────────┘ │
│ Padaria Sol · 10/01 · R$ 1.500  │   │ [Copiar código Pix]             │
│   [Cobrar] [Registrar receb.]   │   │ [Ver QR Code]                   │
│ ─ Vencidos ───────────────────  │   │ Recebedor: RECJOTA COMUNICACAO… │
│ Estúdio Mar · 02/01 · há 5 dias │   │ [Abrir boleto (bb.com.br) ↗]    │
│   [Cobrar] [Registrar receb.]   │   │ [Já paguei, avisar a RecJota]   │
└─────────────────────────────────┘   │ [Falar no WhatsApp]             │
                                      └─────────────────────────────────┘
```

Estados vazios (dizem o próximo passo): A receber "Nenhum título em aberto. Crie um fee mensal ou um
lançamento a receber." (**Novo fee mensal**, **Novo a receber**); A pagar "Nada a pagar por aqui.
Lance as despesas do mês para ver o fluxo de caixa." (**Novo a pagar**); Fluxo sem saldo inicial "O
fluxo de caixa precisa do saldo de cada conta numa data. Informe em Configurações → Contas."; Margem
sem dados "Ainda não há recebimentos neste período."; Notas "Nenhum recebimento sem nota. Quando um
título for pago, ele aparece aqui até você registrar a nota."

**Folha Cobrar** (`ChargeSheet`, folha inferior no celular, diálogo no desktop): **Cobrar no WhatsApp**
(abre `whatsAppUrl(contato, whatsAppChargeText(...))`, com o link novo; o código Pix vai **separado**:
**Copiar código Pix para colar no WhatsApp**), **Enviar por e-mail** (para o contato de cobrança;
"Cobrança enviada para financeiro@padaria.com.br."), **Copiar link**, **Registrar contato** (nota
livre), **Pausar lembretes** (até uma data ou sem prazo), **Revogar links**. Sem contato: "Cadastre o
e-mail ou o WhatsApp de cobrança deste cliente para enviar lembretes." (**Editar contato de cobrança**).
Texto do WhatsApp: "Olá, {nome}! Segue a cobrança {descrição} de {valor}, com vencimento em {data}.
Pague pelo Pix ou pelo boleto neste link: {link}. Qualquer dúvida, é só responder. — {agência}".

**Acessibilidade e celular:** valores com `tabular-nums`; status com texto além da cor (Vencido em REC
RED, Pago em verde com ícone); alvos de 44 px; `MoneyInput` com `inputmode="decimal"`; resumo do
recebimento em `aria-live="polite"`; foco volta ao botão que abriu a folha; barra inferior do painel
inalterada (o Financeiro fica em **Mais**, A.18).

### H.8 Jobs e rotinas

| Agendador | Quando (UTC) | Job | Fila | O que faz |
|---|---|---|---|---|
| `financeiro-diario` | `17 9 * * *` (06:17 Recife) | `run-finance-daily` | `default` (job único por `jobIdFor`, trava do agendador) | (1) pula com a lista da guarda pendente ou ilegível; (2) gera os meses dos fees ativos (`generateRecurrenceEntries`, um fee por transação, `FOR UPDATE SKIP LOCKED`); (3) avisos de reajuste e de fim 30 dias antes (`adjustment_alerted_for`/`end_alerted_for` reivindicados por `UPDATE … WHERE … IS DISTINCT FROM … RETURNING`), notificação `FinanceRecurrenceAlert` + e-mail + push com `clientUlid` a quem tem `finance.manage`; (4) rede de segurança da F4-8 (`findUnmaterializedQuotes` → `materializeReleasedQuote`); (5) `checkFinanceIntegrity` (Σ principal não estornado = `paid_cents`; status coerente; último código do ano = `document_sequences.last_value`), divergência vira log `error` e linha na Saúde; (6) batimento `financeiro` |
| `lembrar-cobrancas` | `10 12 * * *` (09:10 Recife) | `dispatch-finance-reminders` | `default` (o envio vai para a `mail`) | candidatos: a receber `open`, cliente ativo, `finance.reminders.enabled`, perfil com e-mail e `reminders_enabled`, título sem `reminders_paused` e fora de `reminders_snoozed_until`; estágio por `dueReminderStage({ stages: [-3, 0, 3, 10], catchUpDays: 2, timeZone: AGENCY_TIMEZONE })`; reivindica por `INSERT INTO finance_collection_events … ON CONFLICT DO NOTHING RETURNING`; emite link novo (`channel = 'reminder'`, revoga só o link de lembrete anterior do mesmo título); e-mail `finance-charge-reminder` (`sensitive: true`, `clientUlid`, `entryUlid`) |

- **Descarte no `processSendMail`:** e-mails `finance-charge-reminder` e `finance-charge` releem o título
  antes de enviar e descartam se ele foi pago, cancelado, pausado ou o cliente excluído (o lembrete
  enfileirado às 09:10 não sai para quem pagou às 09:11).
- Resultado guardado no job: só contagens e ULIDs; as duas rotinas entram em `withoutClientText`
  (A.11). Fora de `INSTAGRAM_ROUTINES`.
- **CLI** (`scripts/cli.ts`): `finance:daily` (roda a rotina agora, mesma trava), `finance:check`
  (imprime divergências; código de saída 1 se houver), `finance:export --de AAAA-MM-DD --ate AAAA-MM-DD
  --tipo movimentos|titulos > arquivo.csv`.
- **Saúde do sistema:** linha "Rotina do financeiro" (batimento de mais de 26 h → atenção: "A rotina
  do financeiro não roda desde {data}. Os fees do mês e os lembretes podem não ter saído. Confira o
  worker em Saúde do sistema."), e "Conferência do financeiro" quando a última `checkFinanceIntegrity`
  achou divergência.
- **E-mails** (`definitions.ts`): `finance-charge` e `finance-charge-reminder` (com link, sensíveis),
  `finance-receipt`, `finance-payer-notified` (para a agência: "{cliente} avisou que pagou a cobrança
  {código}"), `finance-recurrence-alert`, `finance-pix-key-changed`. Nenhum leva o código Pix, CPF/CNPJ
  completo ou chave Pix inteira.

### H.9 Segurança, privacidade e LGPD

**Link de cobrança.**
- Token de 64 caracteres, só o hash (`finance_charge_links.token_hash`); `parsePublicToken` antes do
  banco; inexistente → 404; estados da página como em H.2.5; abertura conta uma vez a cada 10 minutos
  e nunca para robô de prévia.
- `/pagar/` em `PUBLIC_TOKEN_PREFIXES`: o proxy aplica `Referrer-Policy: no-referrer`, `Cache-Control:
  private, no-store` e `X-Robots-Tag: noindex, nofollow`; o regex `log_sem_segredos` do Caddy ganha
  `pagar` (e `scripts/check-caddy-logs.sh` o caso); `publicPageMetadata({ title: 'Cobrança — RecJota' })`
  (prévia sem valor nem nome).
- A página mostra só: agência, nome de exibição do cliente, código, descrição, saldo, vencimento, Pix,
  boleto e arquivos `visible_to_client`; **nunca** `notes`, outros títulos, valores pagos parciais
  detalhados, e-mail, telefone ou ULID interno de outra entidade.
- Limites (`RATE_LIMITS`): abertura da página por IP (como o link de aprovação); "Já paguei" 3 por hora
  por link e 20 por hora por IP; envio de cobrança por e-mail 10 por hora por título. 429 com o texto de
  H.2.5.
- Link vale até `max(due_on, hoje) + 60 dias` (lembrete reemite); revogado na troca da chave Pix?
  **Não** (o QR é montado na hora com a chave nova); revogado manualmente, na restauração (guarda) e na
  exclusão do cliente (cascata).

**Chave Pix** é o ponto de fraude: só owner (`billing.manage`), com senha, evento com a chave mascarada,
aviso por e-mail a todos os owners e notificação; a página mostra o nome do recebedor e, quando cadastrado,
o CNPJ de Configurações → Comercial (`contractor_document`, nunca o de `SITE`; decisão C-D16) para o
cliente conferir no app do banco. Admin vê a chave, não troca.

**Boleto:** só URL `https:` (CHECK + Zod), mostrada com o host ("Abrir boleto (bb.com.br) ↗"),
`rel="noopener noreferrer"`, `target="_blank"`; linha digitável com 47 ou 48 dígitos.

**Arquivos:** A.12 (tipo real, teto, SHA-256, entrega com policy, `nosniff`, `attachment`); comprovante
do a receber fica com o cliente (`clients/<id>/financeiro/`), do a pagar com a agência.

**Logs:** nunca token, BR Code, chave Pix, CPF/CNPJ, e-mail de cobrança ou telefone; valores só em
contagens. `SENSITIVE_KEYS` ganha `brcode`, `pixKey`/`pix_key` e `boletoLine` (C-1); logs do módulo
levam ULIDs.

**CSV:** `csvText` contra fórmula em toda coluna de texto (descrição, cliente, categoria, observação);
valor por `formatCentsCsv` (`1500,00`); datas `DD/MM/AAAA`; `;` e BOM.

**Concorrência:** recebimento × estorno × edição no mesmo título serializados pelo `FOR UPDATE` do
título; códigos sem buraco pela linha travada de `document_sequences`; duas rotinas diárias não
duplicam mês (trava do fee + único parcial `(recurrence_id, competence)`); duas materializações não
duplicam parcela (únicos parciais de F4-8); lembrete único por `(entry, offset, stage_due_on)`.

**LGPD** (`src/server/modules/finance/lgpd.ts`; A.14):
- **Exportação** (`exportClientFinance`): perfil de cobrança, fees (com valores), a receber do
  cliente, pagamentos (sem `idempotency_key`), notas, links (sem `token_hash`, por
  `EXPORT_SECRET_COLUMNS`), histórico de cobrança e os arquivos do a receber; a pagar da agência não
  entra (mesmo ligado ao cliente, é custo da agência; o vínculo sai na exclusão).
- **Exclusão** (`detachClientFinance(tx, clientId)`, chamada por `eraseClient` na ordem de A.14, antes
  do `DELETE FROM clients`):
  1. trava `finance_recurrences → finance_entries → finance_payments/invoices/charge_links/files →
     finance_collection_events` do cliente;
  2. títulos a receber **com** pagamento não estornado ou nota: anonimiza (`client_id = null`,
     `counterparty_name = 'Cliente excluído'`, `description` mantém só o rótulo da categoria, `notes`,
     `job_label`, `boleto_*` = null, `anonymized_at = now()`), mantém pagamentos e notas (retenção
     fiscal de 5 anos; CHECK `finance_entries_client_check` aceita por `anonymized_at`); notas: `client_id
     = null`; arquivos de nota (PDF e XML) são **copiados** para `agencia/financeiro/<AAAA>/notas/` antes
     da remoção da pasta do cliente;
  3. títulos sem pagamento nem nota, fees, perfil, links, eventos de cobrança e os demais arquivos:
     apagados (cascata ou `DELETE` explícito);
  4. a pagar ligado ao cliente: `client_id = null` (fica, é da agência);
  5. `finance_events` não muda (sem `client_id`; guarda `client_ulid`, que deixa de apontar para algo),
     e recebe o evento `client_erased` com contagens;
  6. e-mails e jobs na fila com `clientUlid`/`entryUlid` saem pela limpeza que já existe
     (`mailJobMentionsClient`).
- Tela LGPD do cliente ganha o aviso: "Os recebimentos e as notas fiscais deste cliente ficam guardados
  sem o nome por 5 anos, por obrigação fiscal. O resto do financeiro dele será apagado."
- Teste `rowsReferencing('client_id', …)` vazio depois da exclusão; caso novo em
  `erase-lock-order.test.ts` (exclusão × recebimento × materialização, sem `40P01`).

**Guarda de restauração** (A.15): `RevokedAccess.financeChargeLinks` (links emitidos ou revogados depois
do ponto são revogados de novo); seção `finance` com `settled` (títulos pagos depois do ponto: o
after-restore adia os lembretes deles por 7 dias via `reminders_snoozed_until` e imprime a lista
"Registre de novo estes recebimentos: …") e `created` (títulos criados depois do ponto, impressos para
lançar de novo); a seção `sequences` reaplica o piso do `receivable`. `posts:laravel-rollback` avisa
"o financeiro sai do ar (N títulos, M recebimentos ficam só no banco novo)".

### H.10 Integrações com o que existe

| Onde | O que muda | Passo |
|---|---|---|
| `src/shared/navigation.ts` + `shell/navigation.ts` | `AGENCY_NAV.finance` (depois de Comercial, `Wallet`), `CAN_OPEN.finance`; `PORTAL_NAV.payments` (entre Fotos e Contratos), `PORTAL_CAN_OPEN.payments`; fora da barra inferior do portal | F4-10, F4-12 |
| Painel inicial (`dashboard`) `[F1]` | bloco "Financeiro hoje" (só `finance.view`): a receber até domingo, vencidos, sem nota | F4-11 |
| "Seu painel" do portal | cartão "Você tem N pagamento(s) em aberto" (só client_admin) | F4-12 |
| Página do cliente | seção Financeiro (H.7) | F4-11 |
| Comercial (Fase 3) | gancho `materializeReleasedQuote` em `applyAcceptance`, `confirmSignature`, `convertLeadToClient`; rede de segurança na rotina | F4-8 |
| `document_sequences` | escopo `receivable` no `DocumentSequenceScope` (já previsto em A.8) | F4-2 |
| Anexos (`ATTACHMENT_TARGETS`) | alvos `finance_entry` e `finance_invoice` | F4-4 |
| `public-links` | prefixo `/pagar/`, janela de 10 min | F4-6 |
| E-mail, notificações, push | 6 templates; 3 tipos em `NotificationType` (fora de `LARAVEL_NOTIFICATION_TYPES`) | F4-2, F4-6 |
| LGPD, guarda, Saúde, CLI | H.8, H.9 | F4-9 |
| Importador do Laravel | as 12 tabelas entram em `WEBAPP_ONLY_TABLES` (`tests/unit/import/tables.test.ts`) | F4-2 |
| Caddy e `scripts/check-caddy-logs.sh` | `pagar` no regex | F4-6 |
| ARQUITETURA | §38 (novo), §35 (o que a fase acrescenta às peças), §5.1, §6, §10, §14 (`uqr`), §30, §32 | F4-14 |
| DEPLOY e MANUAL | 6.14 (volta ao Laravel com financeiro), 8.4 (restauração), backup de `agencia/`; MANUAL por papel | F4-14 |

### H.11 Plano de testes

**Unit** (`tests/unit/finance/`): `money.test.ts` (`splitCents`, `splitWithDownPayment` — soma exata,
36 parcelas, sinal 0% e 100%, centavos nas primeiras; `formatCentsCsv`); `pix-brcode.test.ts` (CRC
`29B1`, `1D3D`, `E08F`; campos e tamanhos; acento e corte do nome; txid; chave de cada tipo e DV;
`26` acima de 99 recusa); `finance-rules.test.ts` (`displayStatus`, transições, `categoryAllowedFor`,
`recurrenceDueDate` com 29–31 e fevereiro bissexto, `cardDueDate`, `amountFor`); `cashflow.test.ts`
(saldo, realizado, projeção semanal, imposto no dia do DAS, vencidos fora, simulação, margem
"indisponível"); `reminders-finance.test.ts` (estágios −3/0/+3/+10, `catchUpDays`, virada de dia em
Recife); `webapp-permission.test.ts` (entradas `finance.*`).

**Integração** (`tests/integration/finance/`, banco real): `schema.test.ts` (cada CHECK de H.3.5
violado por SQL direto; triggers de `finance_payments` e `finance_events` recusam UPDATE/DELETE;
`TRUNCATE` do `resetDb` passa); `entries.test.ts` (criar, parcelar, editar com 409, cancelar parcial,
reabrir, código sequencial); `payments.test.ts` (total, parcial, idempotência, acima do saldo, data
futura, cancelado, estorno, 409); `races.test.ts` (50 títulos em paralelo sem buraco nem repetição;
recebimento × estorno; duas rotinas diárias; duas materializações); `recurrences.test.ts` (geração N
meses, dia 31, pausa sem retroativo, reajuste só em aberto sem recebimento, fim com e sem cancelamento,
avisos uma vez só); `charge-link.test.ts` (estados, 404, robô não conta, limite, cabeçalhos do proxy,
saldo no Pix depois de parcial); `payer.test.ts` ("Já paguei" grava evento, notifica, limita);
`reminders.test.ts` (régua, reivindicação única, descarte no `processSendMail`, pausa, sem e-mail,
lista da guarda pendente pula); `invoices.test.ts`; `files.test.ts` (tipo real, XML só em nota,
caminhos por direção, entrega com policy, portal só visível); `queries.test.ts`, `cashflow.test.ts`,
`margin.test.ts`, `export.test.ts` (BOM, `;`, vírgula, fórmula neutralizada); `tenancy.test.ts` (gestor
sem vínculo, gestor no a pagar, client_admin de outro cliente, client_viewer, criador); `settings.test.ts`
(Pix só owner com senha, aviso a todos os owners); `from-quote.test.ts` (F4-8); `lgpd.test.ts`
(exportação, anonimização, cópia das notas, `rowsReferencing` vazio, ordem das travas); `cli.test.ts`;
`system.test.ts` (linha da Saúde). Mais: cobertura de policies (69 tabelas), importador
(`WEBAPP_ONLY_TABLES`), `erase.test.ts` (rotinas em `withoutClientText`), `proxy.test.ts` (`/pagar/`).

**E2E** (`e2e/`, celular e desktop): `financeiro.spec.ts` (owner configura conta e Pix, cria fee,
registra recebimento parcial e total, estorna, registra nota, exporta CSV; gestor só vê A receber;
overflow em 390 px; foco e contraste); `cobranca-publica.spec.ts` (abre o link, copia o Pix, vê o QR,
"Já paguei", pago, cancelado, revogado, 404, cabeçalhos); `portal-pagamentos.spec.ts` (client_admin vê
em aberto, paga, notas; client_viewer não vê o menu).

**Critérios de pronto da fase:** `npm run typecheck`, `lint`, `test`, `build`, `e2e` (duas vezes),
`worker:build` e `drizzle-kit check` verdes; `finance:check` sem divergência no banco de teste; MANUAL
com os rótulos exatos; revisão adversarial (F4-15) sem achado aberto.

### H.11.1 Fatiamento

Substituído pela Parte D (D.4, passos F4-1 a F4-16).

### H.12 Decisões, riscos, perguntas e "Depois"

**Decisões já tomadas** (padrões; as que pedem a RecJota estão em E.4): títulos nunca apagados pela
tela; regime de caixa no realizado e na margem; competência guardada para o contador; imposto só como
provisão; baixa sempre manual; Pix estático com o saldo; link sem PIN; um fee por cliente e serviço;
retenção fiscal anonimizada.

**Riscos e mitigação.**

| Risco | Mitigação |
|---|---|
| Troca maliciosa da chave Pix desvia pagamentos | só owner, senha, aviso a todos os owners, evento imutável, nome do recebedor na página |
| Cliente paga e ninguém dá baixa (lembrete continua) | "Já paguei" pausa a régua por 3 dias e avisa a agência; descarte no `processSendMail` |
| Buraco na numeração | linha travada em `document_sequences`; gerador confere antes de alocar; teste de 50 em paralelo; `finance:check` |
| Restauração de backup com recebimentos depois do ponto | guarda (`settled`, `created`, `sequences`), lembretes adiados, lista impressa |
| Valor errado do fee depois de reajuste | reajuste só em aberto sem recebimento, prévia, evento por título |
| Centavos somando errado no parcelamento | `splitWithDownPayment` puro com teste de soma |
| Prévia do WhatsApp vaza valor | título genérico, sem `openGraph` com dados |
| Lentidão do fluxo com muitos anos | consultas por período com índices `(account_id, paid_on)`, `(due_on)`, `(competence)` |

**Perguntas** (consolidadas em E.5): alíquota efetiva e dia do DAS; banco do boleto; se o cliente pode
ver os pagos de 12 meses; se "Já paguei" deve pausar a régua (padrão: 3 dias); se a margem deve
considerar o rateio da equipe; qual índice de reajuste por contrato; se a nota é exigida para pessoa
física.

**Depois:** H.1 ("Depois").

**Notas do julgamento (condensadas).** O desenho do financeiro passou pelo juiz com estes pontos já
incorporados acima: baixa idempotente por UUID do formulário; código só no a receber e sem buraco;
status mostrado calculado (nunca gravado como "vencido"); vencimento no fim de semana sem ajuste;
cartão sem saldo próprio; projeção sem vencidos por padrão; margem "indisponível" em vez de 100%;
`finance_events` sem `client_id` para sobreviver à exclusão; descarte do lembrete na hora do envio;
link sem PIN mas com conferência do recebedor; QR montado no servidor sem biblioteca no cliente; e o
gancho com o comercial no lugar da leitura periódica.
