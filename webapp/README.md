# Recjota WebApp

Reescrita em TypeScript do Recjota (gestão de conteúdo, aprovação e publicação
no Instagram para agência de marketing), para rodar como WebApp instalável
(PWA) numa VPS com Docker. O Laravel na raiz do repositório continua em
produção até a troca e é a especificação: cada módulo tem uma lista de
paridade em [`docs/paridade/`](docs/paridade/).

Stack: Next.js 16 (App Router), React 19, Tailwind 4, PostgreSQL 16 com
Drizzle, Redis 7 com BullMQ (worker separado), Vitest e Playwright.

Situação: Fases A a D prontas ([seção 13](docs/ARQUITETURA.md#13-fases)):
fundação, clientes e usuários, mídia, posts, calendário, tarefas, aprovação e
portal, Instagram e nuvem, métricas e relatórios, saúde do sistema, LGPD, o
importador do Laravel e a CLI de manutenção, o guia de implantação e o manual.
A próxima é a Fase E (revisão); o que só se confere com as contas reais está
no roteiro do dia da troca ([`docs/DEPLOY.md`](docs/DEPLOY.md), seção 11).

## Rodar localmente

Requisitos: Node 22, npm, PostgreSQL 16 e Redis 7 instalados. Não precisa de
Docker: o `services.sh` sobe instâncias próprias, com os dados em `.tmp/`.

```bash
npm ci
npm run services:up   # Postgres na porta 54329 e Redis na 63799
npm run db:migrate
npm run db:seed       # agência de demonstração (pode rodar de novo, não duplica)
npm run dev           # http://localhost:3000
npm run worker        # em outro terminal: filas e agendadores
```

Sem `.env`, os padrões de desenvolvimento já apontam para esses serviços. Para
mudar alguma configuração, rode `cp .env.example .env`. O `next dev`, o worker
e os comandos `db:*` e `create-owner` leem o mesmo arquivo. Para parar os
serviços: `npm run services:down`.

Se o banco estiver vazio (sem seed), a aplicação abre em `/primeiro-acesso`
para criar o proprietário. O formulário pede o link com a chave de
instalação, que o `npm run db:migrate` imprime (ou `npm run create-owner --
--link`). Também dá para criá-lo pela linha de comando:
`npm run create-owner -- --name "Seu nome" --email voce@agencia.com.br`.

### Usuários de demonstração

Todos usam a senha `senha-demo-2026`.

| E-mail | Papel | Entra em |
|---|---|---|
| owner@agencia.test | owner (vê todos os clientes) | `/painel` |
| gestor@agencia.test | gestor da Acme Café e do Bonsai Studio | `/painel` |
| criador@agencia.test | criador da Acme Café e do Bonsai Studio | `/painel` |
| aprovador@acme.test | client_admin da Acme Café | `/portal` |
| leitor@bonsai.test | client_viewer do Bonsai Studio | `/portal` |

## Testes e qualidade

```bash
npm run typecheck
npm run lint                     # npm run format corrige a formatação
npm test                         # unitários + integração (precisa do services:up)
npx vitest run --project unit    # só os unitários, sem serviços
npm run build && npm run e2e     # Playwright, celular e desktop, sobre o build standalone
npm run worker:build             # empacota worker, migrate e create-owner em dist/
```

Os testes de integração rodam contra Postgres e Redis de verdade. Cada
arquivo de teste usa um banco clonado e um prefixo próprio no Redis, e tudo é
apagado no fim. O e2e recria o banco `recjota_e2e` a cada execução e roda o
servidor e o worker com um papel só de leitura e escrita (`recjota_e2e_app`),
como o `app_recjota` de produção: as migrations e o papel saem com o dono
(`E2E_OWNER_DATABASE_URL`, o superusuário local), e os helpers dos specs que
mexem direto no banco usam o dono (`tests/e2e/run-env.ts`). O CI
(`.github/workflows/webapp.yml`) roda esses mesmos comandos e, num job à
parte, constrói a imagem Docker e sobe o `web` e o `worker` dela contra
Postgres e Redis de verdade (migrations, `/api/health/live` e `/api/health`,
encerramento limpo do worker).

## Produção (VPS)

Para instalar de verdade, e para a troca do Laravel, siga o
[`docs/DEPLOY.md`](docs/DEPLOY.md): servidor, `.env` variável por variável,
primeira subida, dia da troca com a importação, HTTPS, backups,
monitoramento, operação e solução de problemas. Abaixo, só o resumo.

```bash
cp .env.example .env   # revise APP_KEY, APP_DOMAIN, ACME_EMAIL, POSTGRES_PASSWORD, APP_DB_PASSWORD, MAIL_DRIVER e SMTP_*
docker compose up -d --build
```

No Docker, o `APP_URL` vem de `APP_DOMAIN` (`https://APP_DOMAIN`); o valor do
`.env` só vale fora dele. `MAIL_DRIVER` vazio vale `smtp` (envio real); com
`log` os e-mails só vão para o log. O compose não sobe sem `APP_DOMAIN`,
`ACME_EMAIL`, `POSTGRES_PASSWORD` e `APP_DB_PASSWORD` (as duas senhas
diferentes e só com letras e números: gere cada uma com
`openssl rand -hex 24`). A `APP_DB_PASSWORD` é do papel `app_recjota`, só de
leitura e escrita, com que o `web` e o `worker` conectam; a senha do dono das
tabelas fica só com o serviço `migrate` e o `backup`. Instalação de antes dessa
variável: DEPLOY.md 10.3.

Os logs dos containers têm rotação no próprio compose (driver `local`, 5
arquivos de 20 MB por container); mudar o bloco `logging` recria os containers
no próximo `docker compose up -d`. Alternativa global, só para containers
criados depois: `/etc/docker/daemon.json` com
`{"log-driver":"local","log-opts":{"max-size":"20m","max-file":"5"}}` e
`systemctl restart docker`. O compose continua sendo a fonte de verdade.

O compose sobe os serviços `caddy` (HTTPS), `web`, `worker`, `postgres`,
`redis`, `backup` e `migrate`, que aplica as migrations (e acerta o papel
`app_recjota`) e sai antes do `web` subir. Enquanto não existe nenhum usuário,
o `migrate` imprime o link de primeiro acesso com a chave de instalação: rode
`docker compose logs migrate | grep "Primeiro acesso"` e abra o
endereço para criar o proprietário (sem a chave, `/primeiro-acesso` não mostra
o formulário). Também dá para criá-lo com
`docker compose exec web node /app/worker/dist/create-owner.js --name "..." --email ...`
ou rever o link com `... create-owner.js --link`.

## Documentação

- [`CLAUDE.md`](CLAUDE.md): regras para quem codifica aqui.
- [`docs/ARQUITETURA.md`](docs/ARQUITETURA.md): o contrato da arquitetura, as
  decisões tomadas e as dependências.
- [`docs/paridade/`](docs/paridade/): o que cada módulo precisa manter do Laravel.
- [`docs/DEPLOY.md`](docs/DEPLOY.md): o guia de implantação na VPS e do dia da
  troca do Laravel, para quem não programa.
- [`docs/MANUAL.md`](docs/MANUAL.md): o manual de uso, por papel e por tarefa,
  para a agência e os clientes.
- [`docs/PENDENCIAS.md`](docs/PENDENCIAS.md): o que já se sabe que falta, com a
  fase de destino.

Os testes em `tests/unit/docs` conferem o DEPLOY.md, o MANUAL.md e as listas
de paridade contra o código (variáveis, serviços, comandos, rotas, rótulos de
tela e nenhum segredo).
