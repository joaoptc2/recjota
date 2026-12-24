# Implantação na VPS — guia passo a passo

Este guia leva o Recjota WebApp de uma VPS vazia até o sistema no ar, e cobre o
dia da troca do Laravel (Hostinger) para a VPS, os backups, o monitoramento e a
operação do dia a dia. Foi escrito para quem não é desenvolvedor mas segue
comandos num terminal: cada passo diz **o que faz**, **como conferir que deu
certo** e **o que fazer se der errado**.

Convenções:

- Tudo entre `<` e `>` é um valor da sua instalação: troque pelo seu, sem os
  sinais. Exemplos: `<seu-domínio>` (como `app.suaagencia.com.br`),
  `<ip-da-vps>`, `<dono>/<repositório>` (o endereço do repositório no GitHub).
- Os comandos começam no seu computador (`ssh …`) ou na VPS. Na VPS, quase
  todos rodam na pasta do webapp: `cd /srv/recjota/webapp`.
- Nenhum valor secreto (senha, chave, token) aparece neste guia, e nenhum
  comando recomendado leva um segredo na linha de comando: eles vão para
  arquivos com permissão `0600` e, de lá, para os containers.
- O que este guia não tem como conferir daqui (não há Docker nem contas reais
  no ambiente de desenvolvimento) foi conferido contra o `docker-compose.yml`,
  o `Dockerfile` e o código, e está marcado como tal. O roteiro da seção 11
  lista o que só dá para conferir com as contas reais, no dia da troca.

O que muda em relação à Hostinger (o equivalente de cada coisa que se faz hoje):

| Hoje no Laravel (Hostinger) | Na VPS |
|---|---|
| Pacote `.zip` enviado por FTP | `git clone` + `docker compose build` (seção 3) |
| Instalador web (`/instalar`) | `.env` (seção 4) + migrations automáticas + link de primeiro acesso (seção 5) |
| Cron do hPanel a cada minuto | Worker permanente (serviço `worker`): fila e agendadores sem cron |
| Console `/manutencao` | CLI no container: `docker compose exec worker node /app/worker/dist/cli.js …` (seção 10) |
| Backup diário em PHP em `storage/app/backups` | Serviço `backup` (pg_dump diário, 14 dias, volume `backups`) (seção 8) |
| `/health` | `/api/health` (seção 9) |
| `diagnostico.php` | `docker compose ps`, `docker compose logs` (seções 10 e 12) |
| SSL do hPanel | Caddy com certificado automático (seção 7) |

---

## 1. Requisitos

### VPS

O que roda na VPS: o `web` (Next.js), o `worker` (fila, agendadores, miniaturas
com sharp e ffmpeg, PDFs com o Chromium), o PostgreSQL 16, o Redis 7, o Caddy e
o serviço de backup.

| Recurso | Mínimo | Recomendado | Por quê |
|---|---|---|---|
| CPU | 2 vCPU | 4 vCPU | o Chromium do PDF e o ffmpeg dos vídeos rodam ao lado do site |
| RAM | 4 GB | 8 GB | Next (~0,5 GB), worker com Chromium (pico de ~1 GB), Postgres, Redis; o `docker compose build` usa ~2 GB |
| Disco | 40 GB SSD | 40 GB + 4× o tamanho da pasta `storage/app` do Laravel | o pico é a cópia para fora (8.3): a mídia no volume, as duas cópias semanais dela (8.2) e a cifrada; os 40 GB são o sistema, as imagens Docker, os logs, 14 dias de backup do banco e os 2 GB que o backup semanal deixa livres |
| Sistema | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS | os comandos deste guia são para ele |

Com menos de 4 GB de RAM, crie um arquivo de swap de 2 GB antes do primeiro
build (passo 2.7).

No dia da troca o pico é de 3× a pasta `storage/app` (o `.zip`, a pasta extraída
e a cópia no volume), e cai para 1× depois da limpeza (6.13). Dali em diante a
mídia só cresce. O backup semanal (8.2) apaga a cópia mais antiga antes de
começar, confere que cabe mais uma (o tamanho do volume e mais 2 GB) e, se não
couber, para e registra o motivo em vez de encher o disco; a cópia para fora
(8.3) precisa, enquanto vai, de mais um espaço do tamanho de uma cópia. Confira
todo mês (8.6) que o espaço livre é maior que uma cópia semanal; quando não
for, aumente o disco.

**Galerias de fotos.** As galerias (MANUAL, seção 17) são o que mais cresce o
disco: as fotos originais de uma sessão de 300 fotos ocupam uns 3,6 GB na
biblioteca, as editadas outro tanto, as prévias com marca d'água uns 100 MB e o
.zip que o cliente baixa (só as liberadas, guardado 7 dias) uns 400 MB a cada 30
fotos. As prévias saem sozinhas 90 dias depois de a galeria ser encerrada e o
.zip, depois de 7 dias; as fotos originais e as editadas ficam na biblioteca
até alguém excluir. O sistema só monta um .zip se sobrarem livres, além do
tamanho dele, mais 5 GB (o teto de um .zip é 8 GB); sem esse espaço o cliente
vê que deve baixar foto por foto e a agência é avisada. A linha "Espaço em
disco" da Saúde do sistema fica amarela a partir de 80% e vermelha a partir de
90% (com um e-mail aos proprietários): siga o 10.5. Some à conta do disco o que
a agência espera entregar por mês.

### Domínio e DNS

- Um domínio (ou subdomínio) só para o sistema, ex.: `<seu-domínio>`. Na troca
  do Laravel é o **mesmo** domínio de hoje: os e-mails já enviados e os links
  de aprovação continuam valendo.
- No painel do seu provedor de DNS: um registro **A** de `<seu-domínio>` para o
  `<ip-da-vps>` (e **AAAA** para o IPv6, se a VPS tiver). Na troca do Laravel,
  baixe o TTL desse registro para 300 segundos um dia antes (seção 6.2).
- Para conferir: `dig +short <seu-domínio>` no seu computador mostra o
  `<ip-da-vps>`. Se mostrar outro, espere a propagação (até o TTL antigo).
- Site público (opcional, variável `SITE_HOSTS` da seção 4): cada domínio do
  site, ex.: `<domínio-do-site>` e `www.<domínio-do-site>`, também precisa de um
  registro **A** (e **AAAA**) para o `<ip-da-vps>`, **antes** de entrar em
  `SITE_HOSTS`: o Caddy pede um certificado para cada um, e um domínio sem DNS
  fica falhando. O `www` mostra a mesma página inicial (não redireciona para o
  domínio sem `www`; o canonical da página já aponta para o domínio principal).
  Como ligar: seção 7, "Domínios do site".

---

## 2. Preparar o servidor

Faça uma vez, logo depois de criar a VPS.

### 2.1 Usuário sem root e SSH por chave

No seu computador, entre como root (a senha ou a chave que o provedor deu):

```bash
ssh root@<ip-da-vps>
```

Na VPS, crie o usuário que vai operar o sistema e dê a ele `sudo`:

```bash
adduser deploy
usermod -aG sudo deploy
```

No seu computador (em outro terminal), copie a sua chave SSH para ele. Se você
ainda não tem uma chave, crie antes com `ssh-keygen -t ed25519`.

```bash
ssh-copy-id deploy@<ip-da-vps>
ssh deploy@<ip-da-vps>
```

- Para conferir: o segundo comando entra **sem pedir a senha da VPS**.
- Se pedir senha: a chave não foi copiada; rode o `ssh-copy-id` de novo e
  confira a mensagem.

Só depois de entrar com a chave, desligue o login por senha e o do root. Na
VPS, como `deploy`:

```bash
printf 'PasswordAuthentication no\nPermitRootLogin no\n' | sudo tee /etc/ssh/sshd_config.d/10-recjota.conf
sudo sshd -t && sudo systemctl restart ssh
```

- Para conferir: abra **outro** terminal e rode `ssh deploy@<ip-da-vps>` — entra
  com a chave. `ssh root@<ip-da-vps>` é recusado.
- Se o `sshd -t` acusar erro, não reinicie: apague o arquivo
  (`sudo rm /etc/ssh/sshd_config.d/10-recjota.conf`) e confira o que digitou.
  Não feche o terminal que está aberto até conferir que o novo entra.

### 2.2 Firewall: só 22, 80 e 443

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow 443/udp
sudo ufw enable
sudo ufw status verbose
```

O `443/udp` é o HTTP/3 que o Caddy também atende. Para conferir: o `status`
lista só OpenSSH (22), 80 e 443.

Atenção: o Docker abre as portas que um serviço publica por fora do `ufw`. No
`docker-compose.yml` só o `caddy` publica portas (80 e 443); o Postgres e o
Redis não são publicados e só são alcançáveis entre os containers. Não
acrescente `ports:` a outros serviços.

### 2.3 Atualizações automáticas de segurança

```bash
sudo apt-get update && sudo apt-get -y upgrade
sudo apt-get install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

Responda "Sim" para instalar as atualizações de segurança automaticamente. Para
conferir: `systemctl status unattended-upgrades` mostra `active`.

### 2.4 Docker Engine e o plugin compose (repositório oficial do Docker)

Não use o pacote `docker.io` do Ubuntu: o plugin `docker compose` dele vem
desatualizado.

```bash
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(lsb_release -cs) stable" | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker deploy
```

Saia (`exit`) e entre de novo para o grupo `docker` valer. Quem está no grupo
`docker` tem poder de root na VPS: só o `deploy` entra nele.

- Para conferir: `docker compose version` mostra a versão e `docker run --rm hello-world`
  termina com "Hello from Docker!".
- Se der "permission denied" no socket do Docker: você ainda não saiu e entrou
  de novo depois do `usermod`.

### 2.5 Rotação dos logs do Docker

O `docker-compose.yml` já limita os logs de cada serviço (5 arquivos de 20 MB).
Para valer também em qualquer container criado à mão (o MariaDB temporário da
troca, por exemplo):

```bash
echo '{"log-driver":"local","log-opts":{"max-size":"20m","max-file":"5"}}' | sudo tee /etc/docker/daemon.json
sudo systemctl restart docker
docker info --format '{{.LoggingDriver}}'
```

Para conferir: o último comando mostra `local`. Vale só para containers criados
depois; os do compose seguem o que está no `docker-compose.yml`.

### 2.6 Relógio em UTC

O banco e os agendadores trabalham em UTC (como o Laravel); o fuso de cada
cliente só aparece na tela.

```bash
sudo timedatectl set-timezone UTC
timedatectl
```

Para conferir: `Time zone: Etc/UTC`, `System clock synchronized: yes` e
`NTP service: active`. Se o relógio não estiver sincronizado, rode
`sudo timedatectl set-ntp true` e confira de novo com `timedatectl` depois de
um minuto.

O relógio certo não é só conforto: a hora do aceite de um orçamento e de cada
assinatura de contrato (o comercial, MANUAL seção 19) é a hora do Postgres,
que segue o relógio da VPS, e vai para a trilha e para a página de evidências
do PDF assinado. Com o NTP desligado essa hora deriva. Depois de cada
reinício da VPS, `timedatectl` deve continuar dizendo `System clock
synchronized: yes`.

### 2.7 Swap (só com menos de 4 GB de RAM)

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

Para conferir: a linha `Swap:` do `free -h` mostra 2,0Gi.

---

## 3. Código e imagem

O `docker-compose.yml` **constrói** a imagem na própria VPS (`build:` com
`image: recjota-webapp:latest`): não há registro de imagens nem `docker pull`
da aplicação. Os serviços `web` e `worker` usam a mesma imagem.

Se o repositório é privado, a VPS entra nele com uma **chave de implantação
só de leitura** (nunca com uma senha ou um token colado na URL do clone: ele
ficaria gravado no `.git/config` e no histórico do shell). Na VPS, como
`deploy`:

```bash
ssh-keygen -t ed25519 -N '' -C 'recjota-vps' -f ~/.ssh/recjota-deploy
cat ~/.ssh/recjota-deploy.pub
printf 'Host github.com\n  IdentityFile ~/.ssh/recjota-deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
chmod 600 ~/.ssh/config
```

No GitHub, no repositório: *Settings › Deploy keys › Add deploy key*. Cole a
linha que o `cat` mostrou (a chave **pública**, que termina em `recjota-vps`),
dê o nome "VPS" e **não** marque *Allow write access*. A chave privada
(`~/.ssh/recjota-deploy`, sem `.pub`) nunca sai da VPS.

```bash
sudo mkdir -p /srv/recjota && sudo chown deploy:deploy /srv/recjota
git clone git@github.com:<dono>/<repositório>.git /srv/recjota
cd /srv/recjota/webapp
```

- Para conferir: o clone termina sem pedir senha. Na primeira vez o `ssh`
  pergunta se confia em `github.com`: confira a impressão digital com a que o
  GitHub publica (*SSH key fingerprints*, na documentação dele) e responda
  `yes`.
- Se der `Permission denied (publickey)`: a chave pública não foi cadastrada
  naquele repositório, ou o `~/.ssh/config` não foi criado. Repositório
  público dispensa a chave: `git clone https://github.com/<dono>/<repositório>.git /srv/recjota`.

O repositório tem o Laravel na raiz e o webapp na pasta `webapp/`: todos os
comandos `docker compose` rodam em `/srv/recjota/webapp`. O compose fixa o
nome do projeto (`name: recjota`), então os volumes e a rede se chamam
`recjota_storage`, `recjota_backups`, `recjota_default`… em qualquer pasta.

A construção vem depois do `.env` (seção 4), porque o compose não aceita rodar
sem `POSTGRES_PASSWORD`:

```bash
docker compose build
```

- Leva de 5 a 15 minutos na primeira vez. Para conferir: termina sem `ERROR` e
  `docker image ls recjota-webapp` mostra a imagem `latest`.
- Se parar por falta de memória (`Killed`, `exit code 137`): crie o swap
  (passo 2.7) e rode de novo.
- Se acusar `defina POSTGRES_PASSWORD no .env` (ou `APP_DB_PASSWORD`, `APP_DOMAIN`,
  `ACME_EMAIL`): falta preencher o `.env` (seção 4).
- Logo depois do build do Next, a construção confere o CSS gerado
  (`npm run check:css`). Se parar com
  `O CSS gerado pelo build está incompleto` (seguida das linhas com o
  componente, o tema e a cor que faltaram), a imagem não foi gerada: rode
  `docker compose build` de novo. Se a mensagem voltar, não tire a
  conferência do Dockerfile: guarde a saída e avise quem mantém o código
  (ARQUITETURA §15, "CSS do build").

---

## 4. O `.env` de produção

```bash
cd /srv/recjota/webapp
cp .env.example .env
chmod 600 .env
nano .env
```

O `.env` fica só na VPS, com permissão `0600` (só o `deploy` lê), e nunca vai
para o Git (o `.gitignore` já o exclui). Guarde uma cópia dele num cofre de
senhas: sem a `APP_KEY` dele os tokens das contas conectadas ficam ilegíveis.

**Valor com `$`, `#` ou espaço vai entre aspas simples.** Senhas de SMTP e
segredos dos provedores costumam ter símbolos: escreva
`SMTP_PASS='<a senha, com o $ como está>'`. Sem aspas, o `#` começa um
comentário; sem aspas ou entre aspas duplas, o `docker compose` lê o `$` e o
que vem depois como outra variável (vazia) e a senha chega cortada ao sistema
— os e-mails param de sair por falha de autenticação. Valor com aspa simples
dentro: entre aspas duplas, com cada `$` escrito `$$`.

Para conferir depois de editar: `ls -l .env` mostra `-rw-------` e
`docker compose config -q` termina sem mensagem nenhuma (o arquivo tem o que o
compose exige). Um aviso `The "…" variable is not set` nessa hora é um `$` sem
aspas simples (veja acima): corrija antes de subir. Se uma variável da aplicação
estiver errada, o serviço `migrate` para antes de tocar no banco, o `web` não
sobe e o log diz qual é e como corrigir (`docker compose logs migrate`).

Ordem: preencha primeiro as obrigatórias (✱) — o compose não constrói nem sobe
sem `APP_DOMAIN`, `ACME_EMAIL`, `POSTGRES_PASSWORD` e `APP_DB_PASSWORD` —, construa a imagem
(seção 3) e só então gere as chaves VAPID, que usam a imagem.

### Geradores usados abaixo

```bash
openssl rand -base64 32    # APP_KEY
openssl rand -hex 24       # POSTGRES_PASSWORD
openssl rand -hex 24       # APP_DB_PASSWORD (outra execução, outro valor)
openssl rand -hex 16       # IG_WEBHOOK_VERIFY_TOKEN
```

Cada comando imprime um valor novo: copie para o `.env` no editor. Gerar no
terminal e colar no editor não deixa o valor no histórico do shell (só o
comando fica).

### Variável por variável

**Obrigatórias** marcadas com ✱. "No Docker" = o `docker-compose.yml` define
ou sobrescreve o valor; o que estiver no `.env` não vale dentro dos containers.

Aplicação:

- `NODE_ENV` — No Docker o compose força `production`. Deixe como está.
- `APP_URL` — No Docker vem de `APP_DOMAIN` (`https://<seu-domínio>`); o valor
  do `.env` só vale fora do Docker. Deixe como está.
- `APP_KEY` ✱ — Chave de 32 bytes em base64 que cifra os tokens das integrações
  e assina os links e a chave do primeiro acesso. Gere com
  `openssl rand -base64 32`. **Nunca troque depois de ir para produção**: os
  tokens cifrados e os links já enviados deixam de valer. Na troca do Laravel,
  ela é **nova** (não é a `APP_KEY` do Laravel; essa vai só para o importador,
  seção 6).
- `LOG_LEVEL` — Vazio = `info`. `warn` deixa os logs mais curtos; `debug` só
  para investigar um problema.

Docker:

- `APP_DOMAIN` ✱ — O domínio servido pelo Caddy, sem `https://`: `<seu-domínio>`.
  O DNS precisa apontar para a VPS antes de o Caddy subir (seção 7).
- `ACME_EMAIL` ✱ — E-mail para o certificado HTTPS (a Let's Encrypt avisa por
  ele se algo der errado com a renovação).
- `POSTGRES_USER` — Usuário do banco. Deixe `recjota`.
- `POSTGRES_PASSWORD` ✱ — Senha do banco. Gere com `openssl rand -hex 24` (só
  letras e números: ela entra numa URL de conexão). O compose não sobe com ela
  vazia. Defina antes da primeira subida: depois, o Postgres já criou o banco
  com ela.
- `POSTGRES_DB` — Nome do banco. Deixe `recjota`.
- `APP_DB_PASSWORD` ✱ — Senha do papel `app_recjota`, com que o `web` e o
  `worker` conectam ao banco. Use só letras e números (ela entra crua na URL de
  conexão: `/`, `#`, `?`, `%`, `@`, `:` ou espaço quebram a URL e o sistema não
  sobe). Gere com `openssl rand -hex 24` (outro valor, não a
  `POSTGRES_PASSWORD`). Esse papel só lê e grava dados: não é superusuário nem
  dono das tabelas, não cria tabela temporária e não apaga nem altera a trilha
  e os comprovantes, então quem tiver a conexão do app não consegue desligar as
  proteções do Comercial (aceite, assinatura e trilha). O `POSTGRES_USER`
  continua sendo o dono, e só o serviço `migrate` recebe a senha dele (o `web`
  e o `worker` não): a cada `docker compose up -d` o `migrate` aplica as
  migrations, cria ou atualiza o `app_recjota` com esta senha e dá a ele as
  permissões, e só então o `web` sobe. Para trocar a senha: mude no `.env` e
  rode `docker compose up -d`. Numa instalação que já existia antes desta
  variável, veja o 10.3.
- `BACKUP_TIME` — Horário do backup diário do banco, em UTC (`02:30` = 23:30 de
  Brasília).
- `BACKUP_RETENTION_DAYS` — Quantos dias de backup ficam no volume (padrão 14).

Banco, Redis e arquivos — no Docker o compose define estas (deixe como estão no
`.env`; elas só valem fora do Docker):

- `DATABASE_URL` — No Docker: o serviço `postgres` com o papel `app_recjota`, a
  `APP_DB_PASSWORD` e o banco acima.
- `MIGRATION_DATABASE_URL` — No Docker: o mesmo banco com o `POSTGRES_USER` e a
  `POSTGRES_PASSWORD` (o dono), só no serviço `migrate` (no `web` e no `worker`
  ela e a `POSTGRES_PASSWORD` ficam vazias). Fora do Docker, vazia: as
  migrations usam a `DATABASE_URL`.
- `DATABASE_POOL_MAX` — Conexões por processo (padrão 10). Não precisa mudar.
- `REDIS_URL` — No Docker: o serviço `redis`.
- `REDIS_PREFIX` — Prefixo das chaves no Redis. Deixe `recjota`.
- `STORAGE_PATH` — No Docker: `/data/storage`, o volume `storage` (mídia,
  miniaturas, logos e PDFs).
- `BACKUP_PATH` — No Docker: `/data/backups`, o volume `backups` montado só
  leitura no `web` (a tela de Configurações lista e baixa os backups).

E-mail:

- `MAIL_DRIVER` — Vazio = `smtp` (envio de verdade). `log` só registra no log,
  sem enviar (o start avisa). Não use `memory` (recusado em produção).
- `SMTP_HOST` ✱ — O servidor SMTP da sua caixa de e-mail ou do serviço de envio
  (ex.: `smtp.suaagencia.com.br`).
- `SMTP_PORT` — `587` (STARTTLS) ou `465` (TLS direto).
- `SMTP_SECURE` — `false` com a porta 587; `true` com a 465.
- `SMTP_USER` / `SMTP_PASS` — Usuário e senha do SMTP (no painel do seu
  provedor de e-mail). Com `$`, `#` ou espaço, entre aspas simples (veja o
  começo desta seção).
- `SMTP_CONNECTION_TIMEOUT_MS`, `SMTP_SOCKET_TIMEOUT_MS`,
  `SMTP_SEND_DEADLINE_MS` — Prazos do SMTP em milissegundos. Deixe vazios (10 s
  para conectar, 30 s por silêncio do servidor, 40 s para o envio inteiro).
- `MAIL_FROM` — Remetente, entre aspas: `"Nome <nao-responda@suaagencia.com.br>"`.
  O domínio do remetente precisa de SPF e DKIM configurados no DNS, e de
  preferência de um registro DMARC (passo 11.8), senão os e-mails caem no spam.
  Isso pesa mais no comercial: o cliente aceita o orçamento e assina o contrato
  com um código de 6 números que chega por e-mail e vale 10 minutos; no spam ou
  atrasado, ele não consegue confirmar.

Agência (valores de reserva até alguém salvar em Configurações):

- `AGENCY_NAME` — Nome da agência nos e-mails e nas telas públicas.
- `AGENCY_SUPPORT_EMAIL` — E-mail de suporte no rodapé (vazio = sem rodapé).
- `AGENCY_PRIMARY_COLOR` — Cor principal, **entre aspas** (`"#0A0A0A"`, a tinta da RecJota, é o padrão): sem
  elas o `#` vira comentário.
- `AGENCY_DEFAULT_TIMEZONE` — Fuso padrão dos clientes novos
  (`America/Sao_Paulo`).
- `SITE_HOSTS` — Domínios do site público, separados por vírgula ou espaço
  (ex.: `recjota.com.br,www.recjota.com.br`). Neles só a raiz responde, com a
  página inicial da RecJota (e os arquivos dela: ícones, manifesto, `robots.txt`);
  qualquer outro endereço (`/entrar`, `/portal`, links de aprovação) vai para o
  mesmo caminho no `APP_URL`, para ninguém entrar pelo domínio do site. O
  `APP_DOMAIN` nunca entra na lista (se estiver, é ignorado). Vazio: nenhum (a
  página segue acessível em `/site` no `APP_URL`). O DNS de cada domínio vem
  antes (seção 1), e depois de mudar a variável recrie os dois serviços que a
  leem: `docker compose up -d caddy web` (seção 7, "Domínios do site").

Instagram (painel da Meta for Developers › seu app › Instagram › API setup with
Instagram login). O app pede quatro permissões, e as quatro precisam de
Advanced Access (App Review e Business Verification) para funcionar com as
contas dos clientes: `instagram_business_basic`,
`instagram_business_content_publish`, `instagram_business_manage_comments` e
`instagram_business_manage_insights` (sem a última, a conta publica mas fica
sem métricas; seção 11.1).

- `INSTAGRAM_ENABLED` — Publicação automática no Instagram (e, com ela, a
  renovação dos tokens, a coleta de métricas e o relatório mensal por e-mail).
  Padrão `false`: o sistema organiza os posts e a equipe marca cada um como
  publicado (ARQUITETURA §34). Só mude para `true` com o app da Meta aprovado e
  as variáveis abaixo preenchidas; reinicie o worker (`docker compose restart
  worker`) para ele registrar ou tirar as rotinas do Instagram. Com `false`, o
  "Conectar Instagram", o retorno da autorização e o webhook do Instagram
  respondem 404, e a página "Integrações" mostra só o Google Drive e o OneDrive.
  Uma rotina do Instagram que já estava na fila quando o worker subiu (por
  exemplo, a renovação das 03:00 vencida durante o deploy) sai da fila sem
  rodar, e os comandos `metrics:sync-accounts` e `metrics:sync-posts` recusam
  com o código 1, dizendo por quê.
- `IG_APP_ID` / `IG_APP_SECRET` — O "Instagram app ID" e o "Instagram app
  secret" do app. Sem eles, "Conectar Instagram" avisa que a integração não
  está configurada.
- `IG_REDIRECT_URI` — Deixe vazio: vale `https://<seu-domínio>/api/oauth/instagram/callback`,
  a URL que você cadastra na Meta (passo 6.10).
- `IG_API_VERSION` — Versão da Graph API (padrão `v23.0`). Só mude depois de
  conferir as mudanças da Meta.
- `IG_WEBHOOK_VERIFY_TOKEN` — Texto livre que você também informa na Meta ao
  cadastrar o webhook. Gere com `openssl rand -hex 16`.

Google Drive (Google Cloud Console › APIs e serviços):

- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` — Credencial OAuth do tipo
  "Aplicativo da Web".
- `GOOGLE_API_KEY` — Chave de API para o Google Picker (restrinja à Picker API
  e ao seu domínio).
- `GOOGLE_REDIRECT_URI` — Deixe vazio: vale
  `https://<seu-domínio>/api/oauth/google/callback` (cadastre no console,
  passo 6.10).

Microsoft OneDrive (portal do Azure › Microsoft Entra ID › Registros de
aplicativo):

- `MS_CLIENT_ID` / `MS_CLIENT_SECRET` — O "ID do aplicativo (cliente)" e um
  segredo do cliente (anote a validade: a Microsoft expira o segredo).
- `MS_TENANT` — `common` (contas pessoais e corporativas).
- `MS_REDIRECT_URI` — Deixe vazio: vale
  `https://<seu-domínio>/api/oauth/microsoft/callback` (cadastre no Entra ID,
  passo 6.10).

Avisos no aparelho (Web Push, opcional):

- `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` — O par de chaves dos avisos do PWA.
  Sem elas o sistema sobe normalmente, sem o botão "Avisos neste aparelho"
  funcionar (o log do start diz o motivo). Gere depois do `docker compose build`
  (seção 3), com a imagem, que traz o pacote `web-push`:

  ```bash
  docker compose run --rm --no-deps --entrypoint node -w /app/worker worker -e "console.log(require('web-push').generateVAPIDKeys())"
  ```

  O comando imprime `publicKey` e `privateKey`: copie cada um para a variável
  correspondente. Gere uma vez e guarde: trocar o par desliga os avisos de
  todos os aparelhos já inscritos.
- `VAPID_SUBJECT` — `mailto:` de contato (ex.: `mailto:ti@suaagencia.com.br`),
  exigido pelos serviços de push.

PDF dos relatórios:

- `PLAYWRIGHT_CHROMIUM_PATH` — No Docker: `/usr/bin/chromium` (o Chromium que
  vem na imagem). Deixe vazio.

Importação do Laravel (só no dia da troca, **fora** deste `.env`):

- `LARAVEL_DATABASE_URL`, `LARAVEL_APP_KEY`, `LARAVEL_PREVIOUS_KEYS`,
  `LARAVEL_DB_TIME_ZONE` — Deixe **vazias** no `.env`. No dia da troca elas vão
  num arquivo à parte, só do root (seção 6.6).

Só testes automatizados:

- `INTEGRATIONS_FAKE_BASE_URL` — Deixe vazia. Em produção o valor é recusado.
- `E2E_GALLERY_ZIP_DISK_RESERVE_BYTES` — Deixe vazia. Só o e2e a usa (troca a
  reserva de disco do .zip das galerias); em produção o valor é recusado e a
  reserva fica fixa em 5 GiB.

---

## 5. Primeira subida

### 5.1 Instalação nova (sem dados do Laravel)

Pré-requisitos: o DNS de `<seu-domínio>` já aponta para a VPS (seção 1), o
`.env` está preenchido (seção 4) e a imagem foi construída (seção 3).

```bash
cd /srv/recjota/webapp
docker compose up -d
docker compose ps
```

O que acontece: sobem o `postgres` e o `redis`; o `migrate` espera o banco,
aplica as migrations, cria o papel `app_recjota` (log: "Papel do app no banco
conferido") e sai; o `web` sobe em seguida e fica "healthy"; depois sobem o
`worker` e o `caddy` (que pede o certificado HTTPS na primeira requisição) e o
`backup`. O `migrate` aparece como `exited (0)` no `docker compose ps -a`: é o
esperado.

- Para conferir: em até 2 minutos, `docker compose ps` mostra todos `running`
  e o `web` `(healthy)`.
- Se o `docker compose up -d` parar com `service "migrate" didn't complete
  successfully`: `docker compose logs migrate` — a última linha
  (`"level":"fatal"`) diz o que corrigir. Com o `.env` inválido ela começa com
  "Configuração de ambiente inválida (.env)" e diz a variável e como corrigir
  (ex.: `APP_KEY`); corrija e rode `docker compose up -d`. Sem essa frase, o
  problema é o banco (`docker compose ps postgres`; a linha diz se foi a senha
  do dono ou do app).
- Se o `web` ficar reiniciando (`Restarting` no `docker compose ps`) ou
  `starting` e depois `unhealthy`: `docker compose logs web` — a última linha
  (`"level":"fatal"`) diz o que corrigir, como acima.

Com o banco vazio, o `migrate` imprime o link de primeiro acesso, com a chave
de instalação:

```bash
docker compose logs migrate | grep "Primeiro acesso"
```

Abra o endereço (`https://<seu-domínio>/primeiro-acesso?chave=…`) e crie o
proprietário da agência. Sem a chave, a página não mostra o formulário. O link
só vale enquanto não existe nenhum usuário.

- Para conferir: depois de criar, você entra no Painel; em Configurações › Saúde
  do sistema aparece o "Último batimento do worker" (o worker bate assim que
  sobe e a cada 5 minutos).
- Se o link não aparecer no log: ou já existe usuário (entre pela tela de
  login), ou o banco não respondeu. Para ver o link de novo:
  `docker compose exec web node /app/worker/dist/create-owner.js --link`.

### 5.2 Com migração do Laravel

**Importe antes do primeiro acesso.** O importador só roda com o banco do
webapp vazio — um proprietário criado pela tela de primeiro acesso já o recusa.
Na migração, **não** rode `docker compose up -d` sem nomes de serviço (ele
subiria o worker antes da hora): siga a seção 6, que sobe só o
`postgres`, o `redis` e o `web`, importa, e só então liga o resto.

---

## 6. Dia da troca do Laravel

A ordem importa. Os dois pontos que não podem falhar:

1. **O Laravel parado antes de o worker novo ligar.** Os dois publicando ao
   mesmo tempo publicam cada post agendado duas vezes no Instagram.
2. **Os arquivos copiados antes de o worker ligar.** Ligado antes, ele marca as
   mídias sem original como falhas e tenta publicar posts sem o arquivo. O
   importador recusa o `--so-arquivos` com o worker ligado.

Tempo total: de 1 a 3 horas, conforme o tamanho da pasta `storage/app`. Faça
num horário sem posts agendados (o calendário do Laravel mostra).

### 6.1 Antes do dia (uma semana antes)

- [ ] VPS pronta (seção 2), `.env` preenchido com a `APP_KEY` **nova**, o
  `APP_DOMAIN` = o domínio de hoje, as senhas e as credenciais das integrações
  (seção 4), e `docker compose build` feito (seção 3).
- [ ] O DNS **ainda aponta para a Hostinger**.
- [ ] Nos consoles da Meta, do Google e da Microsoft, **acrescente** as URLs de
  callback novas sem apagar as antigas (passo 6.10): no dia, só o webhook da
  Meta muda.
- [ ] No painel da Meta (seu app › App Review › Permissions and Features),
  confira que as quatro permissões estão com **Advanced Access**:
  `instagram_business_basic`, `instagram_business_content_publish`,
  `instagram_business_manage_comments` e `instagram_business_manage_insights`.
  A de métricas é nova (o Laravel não a pedia) e depende do App Review e da
  Business Verification; sem ela as contas conectam e publicam, mas ficam sem
  métricas (seção 11.1). Peça a revisão com antecedência: a Meta leva dias.
- [ ] Ensaio, **com o Laravel no ar**: faça os passos 6.4 a 6.8 com um dump do
  dia. **Pule o 6.3 inteiro** (não apague o cron nem crie o arquivo `down`: o
  dump e o `.zip` saem com o Laravel funcionando) e, no 6.8, rode só o
  `--simular` — nunca o 6.9 nem o 6.11: o ensaio tem os tokens reais e
  publicaria em dobro. Corrija no Laravel, pelas telas dele, o que o relatório
  apontar. Depois do ensaio, ainda no shell de root do 6.5, apague a cópia
  (`docker rm -fv laravel-mysql`, `shred -u /root/troca/importacao.env /root/troca/laravel.sql`,
  `rm -rf /root/troca/laravel-storage`) e os dados do webapp
  (`cd /srv/recjota/webapp`, `docker compose down` e
  `docker volume rm recjota_pgdata recjota_redisdata recjota_storage recjota_backups`).
- [ ] Opcional, recomendado: teste a publicação real por `/m/` (passo 11.4)
  com uma conta de teste do Instagram, numa instalação de teste — sem importar
  nada — com `APP_DOMAIN` = um subdomínio temporário apontado para a VPS (e o
  callback dele cadastrado na Meta). Antes do dia, apague os dados do teste
  (`docker compose down` e
  `docker volume rm recjota_pgdata recjota_redisdata recjota_storage recjota_backups`)
  e volte o `APP_DOMAIN` para o domínio de verdade.
- [ ] Combine com a agência quem passa a "Gestor de contas": no sistema novo o
  "Criador de conteúdo" não põe nem muda a data do post ("Agendar para") e não
  manda posts para aprovação — no Laravel ele fazia as duas coisas (MANUAL.md,
  seção 2, "O que muda para a equipe depois da troca"). Anote quem muda: na
  conferência (6.12), o proprietário troca o papel em Configurações › "Usuários
  da agência" › "Mudar papel".
- [ ] Combine com a equipe e os clientes a janela da troca.

### 6.2 Avisar, baixar o TTL e anotar duas datas (um dia antes)

- Avise a equipe da agência e os aprovadores dos clientes: na janela da troca
  o sistema fica fora do ar; os links de aprovação já enviados continuam
  valendo depois. Diga à equipe o que muda (MANUAL.md, seção 2, "O que muda
  para a equipe depois da troca"): o Criador de conteúdo deixa de agendar e de
  mandar posts para aprovação; quem fazia isso passa a Gestor de contas, como
  combinado no 6.1.
- Baixe o TTL do registro A de `<seu-domínio>` para 300 segundos.
- Anote, para conferir as datas depois da importação (fim do 6.9): no Laravel,
  abra dois posts com data no campo "Agendamento" — um **agendado** e um já
  **publicado** — e anote de cada um o código do fim do endereço da página
  (`/painel/posts/<ULID>`: 26 letras e números) e o horário UTC do campo
  "Agendamento" (o que vem depois do travessão: `… — <data> <hora> UTC`). Um post
  publicado ao aprovar, sem data, mostra só `—` ali e não serve: escolha outro
  publicado ou, se nenhum tiver data, um segundo agendado. No dia, o Laravel fica
  em manutenção e essa tela não abre mais.

### 6.3 Parar o Laravel (antes de qualquer outra coisa)

Nesta ordem, no Laravel e no hPanel da Hostinger:

1. **Esvazie a fila do Laravel.** Com a equipe já avisada (6.2), entre no
   Laravel como proprietário, abra `https://<seu-domínio>/manutencao` (o console
   de manutenção do Laravel) e clique em "Processar a fila agora"; repita até
   ele não processar mais nada. A fila guarda os e-mails que ainda não saíram —
   o pedido de aprovação com o link para o cliente, o convite com o link de
   cadastro, os avisos à equipe. O sistema novo não traz a fila do Laravel: o
   que ficar nela nunca é enviado.
2. **Gerenciador de Arquivos**: na pasta do Laravel (a que tem o `artisan` e o
   `.env`), dentro de `storage/framework/`, crie o arquivo `down` com o
   conteúdo `{}`. Isso coloca o Laravel em manutenção: nenhuma tela grava
   nada, nenhum link de aprovação decide nada, nenhum e-mail novo entra na
   fila, e o agendador do Laravel não roda tarefa nenhuma mesmo com o cron
   ainda ligado ou se ele voltar por engano.
3. **Avançado › Tarefas Cron**: apague a tarefa do Laravel (`cron.php` ou
   `cron.sh`). Sem cron, nada mais drena a fila nem publica.

**Trava — não siga sem conferir as quatro coisas:**

- [ ] Tarefas Cron do hPanel **não** lista nenhuma tarefa do Laravel.
- [ ] `https://<seu-domínio>` mostra a página "O sistema está em manutenção"
  (erro 503).
- [ ] Dois minutos depois, o arquivo `storage/logs/cron.log` do Laravel não
  mudou de horário (Gerenciador de Arquivos; se o cron era do tipo PHP, o
  arquivo pode nem existir — vale o primeiro item).
- [ ] No phpMyAdmin do Laravel (hPanel › Bancos de dados › phpMyAdmin, aba
  **SQL**), `SELECT COUNT(*) FROM jobs;` dá `0` (a fila está vazia). Se não der:
  apague o arquivo `down`, espere um minuto (um passo de publicação pode estar
  esperando a vez), rode de novo o "Processar a fila agora" do passo 1, crie o
  `down` outra vez e confira de novo. Se ainda assim sobrar alguma linha, o
  relatório do importador (6.8) diz o que ficou sem sair e o que refazer depois
  da troca.

A partir daqui nada escreve no MySQL do Laravel.

### 6.4 Exportar o MySQL, baixar os arquivos e anotar a chave e o fuso

No phpMyAdmin do Laravel (hPanel › Bancos de dados › phpMyAdmin):

1. Anote a versão do servidor que aparece na página inicial ("Versão do
   servidor").
2. Na aba **SQL**, rode e anote o resultado (é o `LARAVEL_DB_TIME_ZONE`):

   ```sql
   SELECT @@global.time_zone, @@system_time_zone, TIMEDIFF(NOW(), UTC_TIMESTAMP());
   ```

   O Laravel não fixa o fuso das sessões do MySQL: vale o do servidor da
   hospedagem. Use o deslocamento do `TIMEDIFF` **sem os segundos e com o
   sinal**: `-03:00:00` vira `-03:00`; `00:00:00` vira `+00:00`. Se o servidor
   tem horário de verão, use o nome do fuso do `@@system_time_zone`
   (ex.: `America/Sao_Paulo`). `SYSTEM` **não** serve (no MariaDB temporário
   seria o fuso do container) e o importador o recusa. Errado, todas as datas
   entram deslocadas em horas sem nenhum erro.
3. Selecione o banco do Laravel › **Exportar** › método **Personalizado**:
   formato SQL, conjunto de caracteres `utf8mb4`, marque **"Dump TIMESTAMP
   columns in UTC"** (vem marcado), e exporte para um arquivo. Renomeie para
   `laravel.sql`.

No Gerenciador de Arquivos do hPanel:

4. Clique com o botão direito na pasta `storage/app` do Laravel › **Compactar**
   (zip), baixe o `.zip` e renomeie para `storage-app.zip` (originais,
   miniaturas, logos e PDFs ficam em `storage/app/private`).
5. Abra o `.env` do Laravel e anote a `APP_KEY` (começa com `base64:`) e, se
   existir, `APP_PREVIOUS_KEYS`. Não cole esses valores em chat nem em e-mail.

Na VPS, como `deploy`, crie uma pasta que só você lê para receber os
arquivos (eles têm os dados de todos os clientes; em `/tmp` qualquer usuário
da VPS os leria):

```bash
install -d -m 700 ~/troca
```

Do seu computador, envie os dois arquivos para ela:

```bash
scp laravel.sql storage-app.zip deploy@<ip-da-vps>:troca/
```

### 6.5 Preparar os arquivos na VPS

Daqui até o passo 6.13 trabalhe num shell de root (o arquivo de segredos é só
do root):

```bash
sudo -i
apt-get install -y unzip
install -d -m 700 /root/troca /root/troca/laravel-storage
mv /home/deploy/troca/laravel.sql /root/troca/laravel.sql && chmod 600 /root/troca/laravel.sql
unzip -q /home/deploy/troca/storage-app.zip -d /root/troca/laravel-storage && rm /home/deploy/troca/storage-app.zip
rmdir /home/deploy/troca
ls /root/troca/laravel-storage
```

- Para conferir: o `ls` mostra `private` (e talvez `public`). Se mostrar
  `app/`, a compactação levou a pasta junto: rode
  `mv /root/troca/laravel-storage/app/* /root/troca/laravel-storage/ && rm -rf /root/troca/laravel-storage/app`
  (o `rm -rf` leva junto o `.gitignore` que o `*` deixa para trás).
- Dê leitura aos arquivos para o container (ele roda como o usuário `node`):
  `chmod -R a+rX /root/troca/laravel-storage`. Pela VPS, só o root chega a
  eles: a pasta fica dentro de `/root/troca` (0700).
- Se a versão anotada no 6.4 era **MySQL 8** (não MariaDB) e o dump tiver a
  collation `utf8mb4_0900_ai_ci`, troque-a pela do MariaDB:
  `sed -i 's/utf8mb4_0900_ai_ci/utf8mb4_unicode_ci/g' /root/troca/laravel.sql`.

### 6.6 O arquivo de segredos (0600, nada na linha de comando)

A URL do MySQL (com a senha) e a chave do Laravel nunca vão como
`-e VAR=valor` na linha de comando (iriam para o histórico do shell e para a
lista de processos). Elas ficam num arquivo só do root:

```bash
install -m 600 /dev/null /root/troca/importacao.env
printf "MARIADB_ROOT_PASSWORD='%s'\n" "$(openssl rand -hex 24)" >> /root/troca/importacao.env
nano /root/troca/importacao.env
```

O `printf` grava uma senha nova para o MariaDB temporário sem mostrá-la. No
editor, acrescente as linhas abaixo (troque os marcadores; a URL reaproveita a
senha da linha de cima):

```bash
LARAVEL_DATABASE_URL="mysql://root:${MARIADB_ROOT_PASSWORD}@laravel-mysql:3306/laravel"
LARAVEL_APP_KEY='<APP_KEY do .env do Laravel, base64:…>'
LARAVEL_PREVIOUS_KEYS='<APP_PREVIOUS_KEYS do Laravel, ou deixe vazio>'
LARAVEL_DB_TIME_ZONE='<o fuso anotado no 6.4, ex.: -03:00>'
```

Carregue o arquivo no shell (só neste terminal; nada vai para o histórico além
do comando):

```bash
set -a; . /root/troca/importacao.env; set +a
```

Para conferir sem mostrar os valores: `test -n "$LARAVEL_APP_KEY" && echo ok`
imprime `ok`. Se abrir outro terminal, carregue de novo.

### 6.7 Subir o banco do webapp e o MariaDB temporário

```bash
cd /srv/recjota/webapp
docker compose up -d postgres redis web
docker compose ps
```

O serviço `migrate` aplica as migrations (e cria o papel `app_recjota`) antes
do `web` subir. O worker **fica parado**. **Não** abra a tela de primeiro acesso
(o link aparece no log do `migrate`; ignore).

- Para conferir: `web` `(healthy)` e nenhum `worker` na lista do `ps`.

MariaDB temporário com o dump, na rede do compose, sem porta publicada:

```bash
docker run -d --name laravel-mysql --network recjota_default -e MARIADB_ROOT_PASSWORD -e MARIADB_DATABASE=laravel mariadb:10.11
until docker logs laravel-mysql 2>&1 | grep -q 'init process done'; do sleep 2; done
until docker exec laravel-mysql sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb-admin -uroot ping --silent'; do sleep 2; done
docker exec -i laravel-mysql sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot --default-character-set=utf8mb4 laravel' < /root/troca/laravel.sql
```

As duas esperas: a primeira até a inicialização do MariaDB terminar (ela
reinicia o servidor uma vez), a segunda até ele aceitar conexões.

O `-e MARIADB_ROOT_PASSWORD` sem `=` passa só o nome: o Docker lê o valor do
shell (carregado no 6.6). A senha é expandida dentro do container (as aspas
simples impedem o shell da VPS de expandi-la).

- Para conferir: o último comando volta sem mensagem (pode levar minutos), e
  `docker exec laravel-mysql sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -uroot laravel -e "SELECT COUNT(*) FROM posts"'`
  mostra o número de posts do Laravel.
- Se der `ERROR 1273 … Unknown collation`: o dump é de MySQL 8; aplique o `sed`
  do passo 6.5, apague o container com o volume dele
  (`docker rm -fv laravel-mysql`) e repita este passo.

### 6.8 Simular

```bash
docker compose run --rm --no-deps -e LARAVEL_DATABASE_URL -e LARAVEL_APP_KEY -e LARAVEL_PREVIOUS_KEYS -e LARAVEL_DB_TIME_ZONE -v /root/troca/laravel-storage:/import/laravel:ro worker node /app/worker/dist/import-laravel.js --simular --arquivos=/import/laravel
```

Lê e confere tudo (tipos, chaves estrangeiras, decifragem dos tokens, os
arquivos na pasta) e imprime o relatório, **sem gravar nada**. O container é
o da imagem do worker, mas só roda o importador (o worker não liga).

- Para conferir: termina com `Resultado: simulação sem erros` e código de saída
  0 (`echo $?` mostra `0`). Confira:
  - a linha `Fuso da sessão do MySQL (LARAVEL_DB_TIME_ZONE)`: é o anotado (as
    datas em si são conferidas depois de importar, no fim do 6.9);
  - as contagens por tabela batem com o Laravel;
  - os avisos (arquivos que faltam, datas corrigidas).
- Se falhar, a mensagem diz o que fazer. Os casos comuns:
  - "O worker do webapp está ligado ou foi desligado há pouco": desligue
    (`docker compose stop worker`) e rode de novo **a partir do horário (UTC)
    que a mensagem dá** — 20 minutos depois do último batimento. Repetir antes
    dá a mesma recusa.
  - "A LARAVEL_APP_KEY não decifra os tokens": a chave não é a de produção do
    Laravel (ou faltam as `LARAVEL_PREVIOUS_KEYS`). Corrija no arquivo de
    segredos e carregue de novo (6.6).
  - "LARAVEL_DB_TIME_ZONE=SYSTEM não serve": use o deslocamento do `TIMEDIFF`.
  - "A pasta de arquivos do webapp (STORAGE_PATH…)": o volume `storage` não
    está acessível; rode o comando exatamente como acima (pelo serviço
    `worker`).
  - Erros de dados (enum desconhecido, chave estrangeira quebrada): corrija no
    Laravel (no dia, ele está em manutenção, mas o phpMyAdmin funciona; no
    ensaio, pelas telas dele), exporte de
    novo (6.4) e recarregue o MariaDB (apague com `docker rm -fv laravel-mysql`
    e repita o 6.7).

### 6.9 Importar

O mesmo comando, sem `--simular`:

```bash
docker compose run --rm --no-deps -e LARAVEL_DATABASE_URL -e LARAVEL_APP_KEY -e LARAVEL_PREVIOUS_KEYS -e LARAVEL_DB_TIME_ZONE -v /root/troca/laravel-storage:/import/laravel:ro worker node /app/worker/dist/import-laravel.js --arquivos=/import/laravel
```

Grava os dados numa transação só (com os ids e ULIDs do Laravel), acerta as
sequências e copia os arquivos para o volume `storage`. O relatório diz o que
foi importado e pulado, e termina com o próximo passo: o fim deste 6.9 e o
6.11 — ou, numa reimportação do "Recomeçar do zero" (abaixo), o
`posts:after-restore` da lista guardada, que vem antes de tudo.

- Para conferir: `Resultado: importação concluída` e código de saída 0.
- Se a cópia de arquivos falhar (código 1 **depois** de gravar os dados, ou a
  cópia foi interrompida): os dados ficaram; corrija o motivo (espaço em disco:
  `df -h`) e retome só os arquivos — não precisa do MySQL nem da chave, e o
  worker continua parado:

  ```bash
  docker compose run --rm --no-deps -v /root/troca/laravel-storage:/import/laravel:ro worker node /app/worker/dist/import-laravel.js --so-arquivos --arquivos=/import/laravel
  ```

  A retomada pula o que já veio igual e apaga os temporários `.importacao.part`
  de uma cópia interrompida.

**Confira as datas** antes de seguir: o fuso errado não dá erro nenhum, só
desloca todas as datas em horas — e o worker publicaria os posts nessas horas.
Troque os marcadores pelos dois códigos anotados no 6.2:

```bash
docker compose exec postgres psql -U recjota recjota -c "select ulid, status, to_char(scheduled_at at time zone 'UTC', 'DD/MM/YYYY HH24:MI') as agendamento_utc from posts where ulid in ('<ulid-agendado>', '<ulid-publicado>')"
```

- Para conferir: as duas linhas mostram, em `agendamento_utc`, o mesmo horário
  UTC anotado do Laravel (6.2) — nunca vazio (vazio é um post sem data: anote
  outro). Com outro `POSTGRES_USER`/`POSTGRES_DB` no `.env`, troque `recjota`
  pelos seus (aqui e abaixo).
- Se diferem em horas: o `LARAVEL_DB_TIME_ZONE` está errado. Corrija no arquivo
  de segredos (6.6) com o fuso certo (6.4), carregue de novo e recomece do zero
  (abaixo). O worker não ligou: nada foi publicado.

#### Recomeçar do zero

Para apagar o que foi importado (dados errados, datas deslocadas) e importar de
novo. A recusa do importador "O banco do webapp já tem dados" traz os mesmos
comandos. Os passos são sempre os mesmos, com ou sem o worker já ligado. Depois
da limpeza (6.13) o MariaDB temporário, o arquivo de segredos e os arquivos do
Laravel não existem mais: antes do passo 1, refaça o 6.4 a 6.7 (num terminal
novo, os segredos precisam ser carregados de novo, 6.6). Nesse caso o worker
está ligado desde o 6.11: no 6.7 refeito, o `docker compose ps` ainda mostra o
`worker` — é esperado, o passo 1 o para (confira só o `web` `(healthy)`).

1. Pare o `web` e o `worker` e guarde a lista do que o sistema novo já publicou,
   cancelou ou mudou, dos clientes que ele excluiu e dos acessos que ele retirou
   (links e convites revogados, contas desconectadas, pessoas desativadas,
   acessos removidos, papéis mudados) desde a importação (se o worker nunca
   ligou, ela pode sair vazia):

   ```bash
   docker compose stop web worker
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=importacao
   ```

   Ele termina com `Lista guardada`; com outra mensagem, faça o que ela diz e
   rode de novo antes do passo 2 (o worker ligado há pouco: a partir do horário
   que ela dá). A reimportação traz cada post como estava no Laravel: um
   publicado pelo sistema novo voltaria "Agendado" ou "Aguardando cliente" e
   sairia de novo no Instagram. A lista fica no volume `storage`, que o `dropdb`
   não apaga, e rodar de novo (outro recomeço antes do passo 4) soma, sem apagar.
   Enquanto ela não for aplicada (passo 4), o worker não publica nada, o
   `posts:due` avisa e o relatório da reimportação manda aplicá-la. O resto do
   que foi feito no sistema novo desde a troca (posts criados, aprovações, mídias
   enviadas, pessoas convidadas, contas reconectadas) se perde, como no plano de
   volta (6.14); senhas trocadas voltam como estavam no Laravel (peça a quem
   trocou a senha que troque de novo); um papel rebaixado no sistema novo é
   rebaixado de novo no passo 4, e um promovido volta ao papel do Laravel (o
   passo 4 mostra quem e onde refazer: a equipe em Configurações › "Usuários da
   agência"; a pessoa do cliente em "Mudar papel", na página do cliente); contas
   com o token renovado pelo sistema novo podem pedir "Reconectar".
2. Apague e recrie o banco, zere o Redis e crie as tabelas, sem subir o site:

   ```bash
   docker compose exec postgres dropdb -U recjota recjota
   docker compose exec postgres createdb -U recjota recjota
   docker compose exec redis redis-cli FLUSHALL
   docker compose run --rm --no-deps migrate
   ```

   O `FLUSHALL` zera a fila: se o worker já tinha rodado, os jobs que ele
   guardou (os concluídos por 24 horas, os falhados por 14 dias) têm a chave de
   cada post e mídia com os mesmos ids que a reimportação traz, e fariam o
   despacho e as miniaturas deles não saírem. O `migrate` cria as tabelas no
   banco novo e dá ao papel do app (`app_recjota`) as permissões nelas; com ele vazio, imprime também `Primeiro acesso:` e um link —
   ignore esse link (não o abra nem o repasse): a reimportação do passo 3 traz
   os usuários do Laravel, e um proprietário criado por ele faria o importador
   recusar o banco por já ter dados. O site fica fora do ar até a trava do fim: no banco reimportado,
   o que o sistema novo retirou (o link revogado, a pessoa desativada) vale de
   novo até o `posts:after-restore`.
3. Importe de novo (o comando do começo deste 6.9) e confira as datas.
4. Aplique a lista e veja o que ainda sairia:

   ```bash
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=importacao
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due
   ```

   O `posts:after-restore` deixa "Cancelado" cada post que o sistema novo já
   publicou ou cancelou (de qualquer situação, também "Aguardando cliente"),
   volta a "Rascunho" o que ele mudou, revoga os links de aprovação deles,
   exclui de novo os clientes que ele excluiu (LGPD), retira de novo os acessos
   que ele retirou e encerra todas as sessões (todos entram de novo); a equipe
   confere os rascunhos e reenvia o que ainda deve sair.

**Trava — antes de subir o site e o worker de novo** (eles sobem no 6.11, com a
trava de lá):

- [ ] O `posts:after-restore` terminou com `Pronto: nenhum post da lista volta a sair pelo worker`.
- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só posts que
  você conferiu que não estão no Instagram (um Story some do perfil em 24 h:
  veja o 8.4).

### 6.10 Recadastrar os callbacks e o webhook

As rotas mudaram de lugar (no Laravel ficavam em `/oauth/…` e
`/webhooks/instagram`). Se você acrescentou as novas uma semana antes (6.1),
só o webhook muda agora.

- **Meta** (developers.facebook.com › seu app › Instagram › API setup with
  Instagram login):
  - "Valid OAuth Redirect URIs": `https://<seu-domínio>/api/oauth/instagram/callback`.
  - Permissões (App Review): as quatro do 6.1 com Advanced Access.
  - Webhooks: "Callback URL" = `https://<seu-domínio>/api/webhooks/instagram` e
    "Verify token" = o `IG_WEBHOOK_VERIFY_TOKEN` do `.env`. A Meta confere a
    URL na hora: faça isto **depois** da virada do DNS (6.11) e com o `web` no
    ar.
- **Google** (Google Cloud Console › APIs e serviços › Credenciais › seu
  cliente OAuth): "URIs de redirecionamento autorizados" =
  `https://<seu-domínio>/api/oauth/google/callback`. As "Origens JavaScript
  autorizadas" (`https://<seu-domínio>`, para o Picker) continuam as mesmas.
- **Microsoft** (portal do Azure › Microsoft Entra ID › Registros de aplicativo
  › seu app › Autenticação › Web): "URIs de redirecionamento" =
  `https://<seu-domínio>/api/oauth/microsoft/callback`.

### 6.11 Virar o DNS e subir o resto

No provedor de DNS, troque o registro A de `<seu-domínio>` para o
`<ip-da-vps>`. Espere até `dig +short <seu-domínio>` mostrar o `<ip-da-vps>`
(com TTL de 300 s, alguns minutos).

**Trava — antes de ligar o worker, confira:**

- [ ] O Laravel continua parado (as três caixas do 6.3).
- [ ] A importação terminou com código 0 e a cópia dos arquivos sem falhas
  (6.9).
- [ ] As datas conferidas no fim do 6.9: o `agendamento_utc` dos dois posts é o
  horário UTC anotado do Laravel (6.2).
- [ ] O `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due`
  não diz `Há uma lista do posts:before-restore`. Se disser (você recomeçou do
  zero, 6.9, e a lista não foi aplicada), rode o `posts:after-restore` que ele
  mostra até o `Pronto: nenhum post da lista volta a sair pelo worker`: com a
  lista pendente, o worker liga mas não publica nada.

```bash
docker compose up -d caddy worker backup
docker compose exec worker node /app/worker/dist/cli.js media:derivatives
```

O primeiro comando sobe o Caddy (certificado HTTPS), o worker e o backup (e o
`web`, se estiver parado). O segundo enfileira as miniaturas que ficaram pendentes (vídeos e imagens sem
miniatura no Laravel).

- Para conferir: `docker compose ps` com todos `running`; em 1 a 2 minutos
  `https://<seu-domínio>/api/health` responde 200 com `"status":"ok"`.
- Agora cadastre o webhook da Meta (6.10).

### 6.12 Conferência

Marque cada item; se algum falhar, veja a seção 12 antes de seguir.

- [ ] O relatório da importação foi lido inteiro (contagens batem, avisos
  entendidos). Se ele listar e-mails que ficaram na fila do Laravel, refaça o
  que ele manda: "Reenviar link" (ou "Reemitir") nos posts aguardando o cliente
  e "Reenviar" nos convites pendentes. Se listar posts com a aprovação de outra
  versão, siga o que ele diz para cada um.
- [ ] Os papéis combinados no 6.1: o proprietário mudou para "Gestor de contas"
  quem deve agendar e mandar para aprovação (Configurações › "Usuários da
  agência" › "Mudar papel").
- [ ] Entrar com a senha antiga de uma pessoa da agência e de uma do portal (o
  sistema troca o hash para argon2id no primeiro login).
- [ ] `https://<seu-domínio>/api/health` → 200; em Configurações › Saúde do
  sistema, nenhum aviso vermelho e o "Último batimento do worker" recente.
- [ ] No serviço de monitoramento externo, troque o endereço `/health` (do
  Laravel) por `https://<seu-domínio>/api/health` (9.1): o webapp não tem
  `/health`, e o monitor antigo passaria a alertar sem parar.
- [ ] Integrações: as contas conectadas aparecem saudáveis (tokens decifrados
  e recifrados).
- [ ] O primeiro post agendado depois da troca saiu na hora: no calendário, ele
  virou "Publicado" no horário marcado, com "Ver no Instagram". Se continuar
  "Agendado" depois da hora: Configurações › Saúde do sistema (o worker, e o
  aviso vermelho "A publicação está suspensa", que diz o comando a rodar; o
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due`
  diz o mesmo) e Integrações (a conta).
- [ ] Uma renovação de token (no dia seguinte, depois das 03:00 UTC): em
  Integrações, uma conta cujo "Token vence em" estava abaixo de 10 dias passou a
  perto de 60 — o token importado foi decifrado, renovado na Meta e recifrado
  com a chave nova. Se nenhuma estava abaixo de 10 dias, confira na primeira que
  chegar lá. Se a conta ficar com "Último erro" e "Reconectar", reconecte.
- [ ] Biblioteca de um cliente: as miniaturas aparecem (as pendentes somem em
  minutos).
- [ ] Um post: abre com a mídia; posts "Publicando" ou "Falhou" com o aviso de
  publicação não confirmada foram olhados um a um no Instagram antes de
  "Publicar de novo".
- [ ] Relatórios: um PDF antigo baixa.
- [ ] Um link de aprovação pendente (de um e-mail enviado pelo Laravel) abre.
- [ ] O portal de um cliente abre ("Seu painel").
- [ ] `docker compose exec worker node /app/worker/dist/cli.js queue:failed`
  diz "Nenhum job falhado".
- [ ] O roteiro da seção 11 (APIs reais) foi seguido.

### 6.13 Limpar

Só depois da conferência:

```bash
docker rm -fv laravel-mysql
docker volume ls -qf dangling=true
shred -u /root/troca/importacao.env /root/troca/laravel.sql
unset LARAVEL_DATABASE_URL LARAVEL_APP_KEY LARAVEL_PREVIOUS_KEYS LARAVEL_DB_TIME_ZONE MARIADB_ROOT_PASSWORD
rm -rf /root/troca/laravel-storage
rmdir /root/troca
exit
```

O `-v` do `docker rm` apaga junto o volume em que o MariaDB guardou a cópia do
banco do Laravel (a imagem dele declara um volume para os dados): sem ele, a
cópia inteira — pessoas, hashes de senha e tokens cifrados com a chave antiga —
ficaria no disco, fora do alcance da exclusão LGPD e do `shred`.

- Para conferir: `docker ps -a` não lista `laravel-mysql`; o
  `docker volume ls -qf dangling=true` não imprime nada (com os serviços do
  compose no ar, os volumes deles estão em uso e não aparecem; um nome de
  letras e números ali é uma cópia que sobrou de uma tentativa: apague com
  `docker volume rm <nome>`); `ls /root/troca` diz que a pasta não existe.
- Apague também o `laravel.sql` e o `storage-app.zip` do seu computador.

### 6.14 Plano de volta

Mantenha o Laravel **parado e intacto** (arquivos e banco na Hostinger, cron
desligado, arquivo `down` no lugar) por **pelo menos 14 dias** depois da troca.
Não cancele o plano da Hostinger antes disso.

Para voltar ao Laravel, nesta ordem (o cron do Laravel é o **último** passo):

1. Avise a equipe e os clientes: os dois sistemas ficam fora do ar por alguns
   minutos. Se o TTL do registro A subiu depois da troca, baixe-o de novo para
   300 segundos (6.2). Na VPS, pare o sistema novo inteiro (daqui em diante
   ninguém muda nada nele):

   ```bash
   docker compose stop web worker
   ```

2. Se o sistema novo já tem financeiro (títulos, fees ou notas), exporte-o
   antes: o Laravel não tem financeiro, e tudo isso fica só no banco novo.
   Troque as datas pelo período desde a troca (até 5 anos por arquivo) e
   copie os dois arquivos para fora do servidor:

   ```bash
   docker compose run --rm --no-deps -T worker node /app/worker/dist/cli.js finance:export --de=2027-01-01 --ate=2027-12-31 --tipo=titulos > financeiro-titulos.csv
   docker compose run --rm --no-deps -T worker node /app/worker/dist/cli.js finance:export --de=2027-01-01 --ate=2027-12-31 --tipo=movimentos > financeiro-movimentos.csv
   ```

   Depois, gere a lista e o SQL para o Laravel:

   ```bash
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:laravel-rollback
   ```

   Com financeiro no banco, o comando recusa antes de gerar qualquer coisa
   ("O financeiro só existe no sistema novo…", com quantos títulos e
   recebimentos ficam só no banco novo). Depois de exportar, rode de novo com
   a confirmação:

   ```bash
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:laravel-rollback --aceito-perder-financeiro
   ```

   Se ele recusar porque o worker bateu há pouco, rode de novo a partir do
   horário que a mensagem dá. O comando lista cada post que o sistema novo
   publicou, cancelou ou mudou desde a importação, cada cliente que ele excluiu
   (LGPD) e os acessos que ele retirou (links e convites revogados, contas do
   Instagram e de nuvem desconectadas, pessoas desativadas, acessos a cliente
   removidos, papéis rebaixados), e imprime o SQL que, no Laravel, deixa
   "Cancelado" o que já está no Instagram (de qualquer situação, também
   "Aguardando cliente") e os posts
   dos clientes excluídos, volta a "Rascunho" o que o sistema novo mudou (o
   Laravel tem a versão antiga e a publicaria na data antiga), sobe a versão
   desses posts (um pedido de aprovação antigo não decide mais, nem numa tela
   aberta antes), revoga os links de aprovação deles e retira de novo esses
   acessos (a conta desconectada fica sem o token: o cron do Laravel não publica
   por ela). Guarde a saída inteira. O resto do que foi feito desde a troca não
   existe no banco do Laravel e se perde (posts criados, comentários, mídias
   enviadas, pessoas convidadas, contas conectadas ou reconectadas): anote.
   As galerias de fotos só existem no sistema novo: o comando avisa quantas
   há, e com a volta elas saem do ar (os links e o portal deixam de abrir as
   fotos). Avise os clientes antes e combine outro jeito de entregar o que
   falta. O mesmo vale para o comercial: orçamentos e contratos só existem no
   sistema novo (o comando avisa quantos); baixe antes os PDFs assinados em
   Comercial › Contratos e guarde-os fora do servidor. E o financeiro: com a
   volta, as cobranças por link e "Pagamentos" do portal saem do ar; avise os
   clientes com cobrança em aberto e combine outro jeito de pagar.
   Um papel promovido no sistema novo continua o antigo no Laravel (que não muda
   papel pela tela; o comando mostra quem), e o SQL nunca rebaixa o último
   proprietário ativo. Senhas trocadas no sistema novo voltam como estavam no
   Laravel: peça a quem trocou que troque de novo depois do passo 5.
3. No phpMyAdmin do Laravel (aba **SQL**; ele funciona com o site em
   manutenção), cole e execute os comandos que o passo 2 imprimiu (`UPDATE` e
   `DELETE`), todos de uma vez, e depois o `SELECT` de conferência que ele
   imprimiu em seguida. Se o passo 2 disse `Nada a fazer no Laravel`, pule este
   passo.

**Trava — não tire o Laravel da manutenção sem conferir:**

- [ ] O `web` e o `worker` da VPS estão parados (`docker compose ps` não lista
  nenhum dos dois).
- [ ] O `SELECT` de conferência do passo 2, no phpMyAdmin, não devolve nenhuma
  linha (ou o passo 2 disse `Nada a fazer no Laravel`).

4. Volte o registro A do DNS para a Hostinger e espere o
   `dig +short <seu-domínio>` mostrar o IP dela. Volte o webhook da Meta para
   `https://<seu-domínio>/webhooks/instagram`.
5. No Laravel (Gerenciador de Arquivos do hPanel): apague só o arquivo
   `storage/framework/down`. O site volta; o cron **continua desligado**, então
   nada é publicado ainda. Avise a equipe: os posts que voltaram a "Rascunho" e
   ainda devem sair precisam ser reagendados no Laravel, pelas telas dele; os
   "Cancelado" já estão no Instagram.
6. Se o passo 2 listou algum cliente `excluído definitivamente (LGPD)`, exclua-o
   de novo no Laravel: na página dele, "Excluir definitivamente" (os posts já
   estão cancelados, mas os dados, os arquivos e a conta conectada continuam lá).
7. Recrie a tarefa no hPanel › Tarefas Cron (a mesma que foi apagada no 6.3).
8. Contas reconectadas ou com o token renovado pelo sistema novo podem pedir
   "Reconectar" no Laravel.

---

## 7. HTTPS (Caddy) e o proxy

O serviço `caddy` (imagem `caddy:2.11.9`, versão exata fixada de propósito) recebe tudo
nas portas 80 e 443 e repassa para o `web`. O certificado é emitido e renovado
sozinho (Let's Encrypt, com o `ACME_EMAIL`); fica no volume `caddy_data`.

- Pré-requisito: o DNS apontando para a VPS e as portas 80 e 443 abertas
  (passo 2.2). Sem isso o certificado não sai.
- Para conferir: `docker compose logs caddy | grep -i "certificate obtained"`
  depois do primeiro acesso por `https://`.
- Se o log mostrar erros de `acme`/`challenge`: o DNS ainda não aponta para a
  VPS ou o firewall bloqueia a 80. Corrija e rode `docker compose restart caddy`.
  Não fique reiniciando à toa: a Let's Encrypt limita as tentativas que falham
  (5 por hora por domínio).

**A exportação de dados (.zip) e respostas longas.** A exportação LGPD de um
cliente grande sai numa resposta só, que leva minutos. O `docker/Caddyfile`
foi conferido para o Caddy 2.11.9 e exige o **2.11.5 ou mais novo** (da 2.11.0 à
2.11.4 ele é recusado com `unrecognized timeouts option` e o Caddy não sobe —
por isso a tag tem a versão exata, nunca `caddy:2.11`):

- não há prazo total de resposta (a opção `write` dos `timeouts` fica sem
  valor) — só cai a conexão que fica 1 minuto sem conseguir entregar nada
  (`write_idle 1m`, recomeçado a cada pedaço entregue) ou sem mandar o corpo de
  um envio (`read_body_idle 1m`); sem taxa mínima (um segundo valor nessas
  opções cortaria o download lento);
- não há prazo total de envio no `web`: o Node daria 5 minutos para receber um
  envio inteiro (`requestTimeout`) e cortaria com erro o vídeo lento que continua
  chegando (100 MB abaixo de ~2,7 Mbit/s, comum pelo celular). A imagem desliga
  esse prazo com o `docker/http-timeouts.cjs`, carregado pelo `NODE_OPTIONS` do
  `Dockerfile` (não sobrescreva o `NODE_OPTIONS` no `.env` nem no compose); os
  cabeçalhos continuam com 60 s, e o envio parado cai pelo `read_body_idle 1m`;
- não há buffer: resposta sem `Content-Length` (a exportação e a mídia de
  `/m/<token>`) é repassada pedaço a pedaço. Não acrescente `response_buffers`
  nem `flush_interval` ao `reverse_proxy`.

Ao trocar a versão do Caddy (a tag no `docker-compose.yml`, sempre com os três
números), confira de novo essas opções na documentação da versão nova e rode o
CI (ele valida o Caddyfile com `caddy validate`). Para conferir a versão que
está rodando: `docker compose exec caddy caddy version`.

**Domínios do site (`SITE_HOSTS`).** O Caddy atende os domínios de `SITE_HOSTS`
no mesmo bloco do `APP_DOMAIN` (mesmos logs sem segredo, prazos e página de
manutenção), com um certificado para cada domínio. Quem monta a lista é o
`docker/caddy-start.sh`, o ponto de entrada do serviço `caddy` (o Caddyfile não
aceita vírgula entre os endereços); quem decide o que cada domínio mostra é o
`web` (ARQUITETURA §33). O login só acontece no `APP_DOMAIN`: o cookie da sessão
fica preso ao domínio em que foi gravado, e no domínio do site nenhum cookie é
gravado.

1. Aponte o DNS de cada domínio para a VPS (seção 1) e confira com
   `dig +short <domínio-do-site>`.
2. Ponha os domínios em `SITE_HOSTS` no `.env` (vírgula ou espaço).
3. Recrie os dois serviços que leem a variável, nesta forma:
   `docker compose up -d caddy web`. Reiniciar o container (restart) não relê o
   `.env`, e recarregar só o Caddy por dentro do container também não serve: a
   lista é montada quando o container sobe.
4. Confira a lista que o Caddy carregou:
   `docker compose run --rm --no-deps caddy adapt | grep -o '"host":\[[^]]*\]'`
   mostra o `APP_DOMAIN` e cada domínio do site. Depois do primeiro acesso,
   `docker compose logs caddy | grep -i "certificate obtained"` mostra um
   certificado por domínio.
5. No navegador, `https://<domínio-do-site>/` e `https://www.<domínio-do-site>/`
   mostram a página inicial; "Área do cliente" leva a `https://<seu-domínio>/entrar`;
   e `curl -sI https://<domínio-do-site>/entrar` responde `308` com
   `location: https://<seu-domínio>/entrar`.

Ensaio antes de apontar os domínios de verdade: crie dois registros de teste
(ex.: `site-teste.<seu-domínio>` e `www.site-teste.<seu-domínio>`, tipo **A**
para o `<ip-da-vps>`), ponha os dois em `SITE_HOSTS`, recrie com
`docker compose up -d caddy web` e faça os passos 4 e 5 com eles. Deu certo:
troque pelos domínios de verdade (passos 1 a 5). Para tirar um domínio, apague-o
de `SITE_HOSTS` e recrie do mesmo jeito (o certificado antigo fica no volume
`caddy_data` até vencer, sem efeito).

**Logs sem os links secretos.** O log de acesso do Caddy (`docker compose logs
caddy`) troca por `[REDACTED]` tudo o que vem depois de `/redefinir-senha/`,
`/convite/`, `/aprovar/lote/`, `/aprovar/`, `/m/`, `/galeria/`, `/orcamento/`,
`/contrato/`, `/verificar/` e `/pagar/` (o regex de `log_sem_segredos` no
`docker/Caddyfile`): o token de um link de galeria (e o caminho das fotos,
`/galeria/s/…`), de um orçamento, de um contrato, o código de verificação de um
contrato assinado e o link de uma cobrança nunca vão para o log. O CI confere
isso com o `scripts/check-caddy-logs.sh`. Para conferir na VPS, abra um link de
galeria ou de orçamento e rode `docker compose logs caddy | grep -E
'galeria|orcamento'`: as linhas mostram `/galeria/[REDACTED]` e
`/orcamento/[REDACTED]`, nunca o código do link. As páginas e os arquivos desses
links saem com `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow,
noarchive` e sem poder abrir dentro de outro site (`curl -sI
https://<seu-domínio>/galeria/<link>` mostra os cabeçalhos; vale o mesmo para
`/orcamento/<link>`, `/contrato/<link>` e `/verificar/<código>`); não os remova
num `header` do Caddy.

**Contingência do `/m/<token>`.** A Meta baixa a mídia de cada publicação por
`https://<seu-domínio>/m/<token>`. Essa resposta sai sem `Content-Length`, em
partes (o Next descarta o cabeçalho). Se o teste real (passo 11.4) mostrar que
a Meta recusa assim, a correção é servir `/m/` pelo próprio Caddy
(`file_server`, que manda o tamanho, com `forward_auth` no `web` para conferir
o token), com teste atrás do Caddy — uma mudança de código que não está pronta.
Nesse caso **não faça a troca**: mantenha o Laravel e registre a pendência
(ela está no `docs/PENDENCIAS.md`, Fase E).

---

## 8. Backups

### 8.1 O backup diário do banco

O serviço `backup` faz um `pg_dump` por dia no horário `BACKUP_TIME` (UTC),
grava `recjota-AAAAMMDD-HHMMSS.sql.gz` no volume `backups` e apaga os com mais
de `BACKUP_RETENTION_DAYS` dias (14). A lista aparece em Configurações › Saúde
do sistema › Backups do banco, com o botão "Baixar".

Backup na hora (antes de uma atualização, por exemplo):

```bash
docker compose exec backup backup.sh once
docker compose exec backup ls -lh /backups
```

- Para conferir: a mensagem `Backup concluído` e o arquivo novo na lista.
- Se der `pg_dump falhou`: o Postgres não está no ar (`docker compose ps postgres`).

O backup do banco **não** inclui a mídia nem os PDFs: eles ficam no volume
`storage` (8.2).

### 8.2 Backup semanal do volume `storage` (mídia e PDFs) e do banco

Uma pasta da VPS guarda, toda semana, uma cópia do volume `storage` e do backup
mais recente do banco. São os dados de todos os clientes (e os tokens
cifrados): a pasta é só do root.

```bash
sudo install -d -m 700 /srv/recjota-backups
sudo nano /usr/local/sbin/recjota-backup-semanal.sh
```

Conteúdo do script:

```bash
#!/bin/sh
# Backup semanal do Recjota: o banco e o volume storage em /srv/recjota-backups (só o root lê).
set -eu
umask 077
destino=/srv/recjota-backups
cd /srv/recjota/webapp
# Resto de uma execução interrompida: o .tar.gz é gravado como .part e só ganha o nome no fim.
rm -f "$destino"/*.part
# Fica só a cópia mais recente de cada tipo antes de gravar a nova (no fim, ficam as duas
# últimas). Apagar antes, e não depois, é o que faz a nova caber no disco recomendado.
for tipo in 'storage-*.tar.gz' 'recjota-*.sql.gz'; do
  ls -1 "$destino"/$tipo 2>/dev/null | sort -r | tail -n +2 | xargs -r rm -f --
done
# Espaço: o .tar.gz novo tem até o tamanho do volume, e ficam livres mais 2 GB (o Postgres, o
# Redis e a mídia nova). Sem isso, para antes de encher o disco.
volume_kb=$(docker run --rm -v recjota_storage:/dados:ro alpine:3 du -sk /dados | cut -f1)
precisa_kb=$((volume_kb + 2097152))
livre_kb=$(df -Pk "$destino" | awk 'NR == 2 { print $4 }')
if [ "$livre_kb" -lt "$precisa_kb" ]; then
  echo "$(date -u '+%F %T UTC') backup semanal NÃO feito: falta espaço em disco (livres ${livre_kb} KB; precisa de ${precisa_kb} KB: o volume storage e mais 2 GB). Libere espaço (DEPLOY.md, seção 10.5: a cópia que sobrou em $destino, se já foi levada para fora, ou um disco maior) e rode de novo."
  exit 1
fi
docker compose exec -T backup backup.sh once
ultimo=$(docker compose exec -T backup sh -c 'ls -1t /backups/recjota-*.sql.gz | head -n 1')
docker compose cp "backup:$ultimo" "$destino/"
nome="storage-$(date -u +%Y%m%d-%H%M%S).tar.gz"
docker run --rm -v recjota_storage:/dados:ro -v "$destino":/destino postgres:16 tar --numeric-owner --exclude=./manutencao -czf "/destino/$nome.part" -C /dados .
mv "$destino/$nome.part" "$destino/$nome"
chmod 600 "$destino"/*
echo "$(date -u '+%F %T UTC') backup semanal concluído: $(ls -1 "$destino" | wc -l) arquivo(s) em $destino."
```

O que ele faz: apaga o resto de uma execução interrompida e as cópias antigas,
ficando só com a mais recente de cada tipo (por nome, que leva a data e a hora:
nada depende da idade do arquivo); confere o espaço livre (o tamanho do volume
e mais 2 GB) e, sem ele, para e registra o motivo; faz um backup do banco na
hora e copia para a pasta; um container temporário lê o volume `storage` (só
leitura) e grava o `.tar.gz` (com `.part` até terminar, para uma cópia pela
metade nunca passar por inteira), sem a pasta `manutencao` (a lista do
`posts:before-restore`, 8.4: restaurar o storage nunca a troca), mas **com** a
pasta `agencia/` inteira — ali ficam o logo da marca d'água, os arquivos dos
contatos do comercial e, no financeiro, os comprovantes do a pagar
(`agencia/financeiro/<AAAA>/`) e as cópias das notas fiscais dos clientes
excluídos (`agencia/financeiro/<AAAA>/notas/`), que ficam guardadas por
obrigação fiscal; não acrescente um `--exclude` para ela — o `tar` é o
da imagem do Postgres, a mesma do serviço `backup`, porque o do `alpine` não
tem o `--exclude`; deixa os arquivos só para o root
(`chmod 600`: o `docker compose cp` e o container não seguem o `umask` do
script). Depois de cada execução ficam as duas últimas cópias de cada tipo.

Agende no cron do root (domingo, 04:15 UTC), com o registro de cada execução:

```bash
sudo chmod 700 /usr/local/sbin/recjota-backup-semanal.sh
echo '15 4 * * 0 root /usr/local/sbin/recjota-backup-semanal.sh >> /var/log/recjota-backup.log 2>&1' | sudo tee /etc/cron.d/recjota-backup
```

Para fazer um agora (antes de uma atualização, por exemplo) e conferir:

```bash
sudo /usr/local/sbin/recjota-backup-semanal.sh
sudo ls -lh /srv/recjota-backups
```

- Para conferir: a última linha diz `backup semanal concluído`, e a lista tem
  o `storage-<data>.tar.gz` (tamanho parecido com o da mídia; o `<data>` é
  `AAAAMMDD-HHMMSS`, em UTC) e o `recjota-<data>.sql.gz`, todos com
  `-rw-------`, no máximo dois de cada. Depois de um domingo:
  `sudo tail -n 3 /var/log/recjota-backup.log`.
- Se disser `backup semanal NÃO feito: falta espaço em disco`: o backup da
  semana não foi feito; libere espaço como diz a seção 10.5 e rode de novo.

### 8.3 Cópia para fora da VPS (semanal, cifrada)

O backup no mesmo disco não protege contra a perda da VPS. Uma vez por semana,
depois do backup de domingo, leve os arquivos de `/srv/recjota-backups` para
fora, **cifrados** (eles têm os dados de todos os clientes e os tokens
cifrados).

Na VPS, cifre com uma frase-senha guardada no cofre de senhas (o `gpg` pede a
frase sem eco). Os `.gpg` vão para a pasta do `deploy`, de onde você os baixa.
Antes, confira que cabem: o espaço livre (`df -h /home/deploy`, coluna
`Avail`) tem de ser maior que o `storage-<data>.tar.gz`
(`sudo ls -lh /srv/recjota-backups`); se não for, aumente o disco (10.5).

```bash
sudo gpg --pinentry-mode loopback --symmetric --cipher-algo AES256 -o ~/storage-<data>.tar.gz.gpg /srv/recjota-backups/storage-<data>.tar.gz
sudo gpg --pinentry-mode loopback --symmetric --cipher-algo AES256 -o ~/recjota-<data>.sql.gz.gpg /srv/recjota-backups/recjota-<data>.sql.gz
sudo chown deploy:deploy ~/*.gpg
```

No seu computador, baixe os `.gpg`:

```bash
scp 'deploy@<ip-da-vps>:*.gpg' .
```

Confira que os arquivos chegaram inteiros (`ls -l` mostra os mesmos tamanhos
que `ls -l ~/*.gpg` na VPS) e apague-os da VPS: `rm ~/*.gpg`. Assim a cópia
cifrada não ocupa o disco da VPS (ela já tem as duas semanas em texto claro,
só do root).

Guarde fora só as cópias das **últimas 4 semanas**: a cada semana, apague as
mais antigas. Um cliente excluído definitivamente (LGPD) continua nas cópias de
antes da exclusão, e restaurar uma delas o traz de volta (8.4).

Guarde também, à parte e no cofre, uma cópia do `.env` (a `APP_KEY`). Para
abrir um arquivo cifrado: `gpg -o storage-<data>.tar.gz -d storage-<data>.tar.gz.gpg`.

### 8.4 Restaurar o banco

Cuidado: substitui o banco inteiro pelo do backup, e cada post volta ao estado
da hora do backup. Um post publicado **depois** dela volta "Agendado",
"Aguardando cliente" ou rascunho e sairia de novo pelo worker ou por uma nova
aprovação do cliente; um post cancelado, excluído ou editado depois dela volta
como era e sairia na data antiga; um cliente excluído definitivamente (LGPD)
depois dela volta inteiro, com os posts agendados e a conta conectada; e o que
foi retirado depois dela volta a valer — o link de aprovação revogado (quem o
tem aprova o post), a conta do Instagram desconectada (com o token: os posts
dela sairiam), a pessoa desativada, o acesso a um cliente removido, o convite
revogado, a nuvem desconectada e as sessões encerradas. Por isso a restauração
começa guardando, com o banco atual, a lista do que mudou desde o backup, e o
site e o worker só voltam depois de aplicá-la (enquanto ela não for aplicada, o
worker não publica nada). Os papéis mudados depois do backup entram na lista: o
`posts:after-restore` rebaixa de novo quem foi rebaixado (um proprietário, só se
outro continuar ativo no banco restaurado) e mostra quem foi promovido (o banco o
devolve ao papel menor), para refazer pela tela: a equipe em Configurações ›
"Usuários da agência"; a pessoa do cliente em "Mudar papel", na página do
cliente. Só as senhas trocadas depois do backup voltam como eram
sem entrar na lista: peça a quem trocou a senha por segurança que troque de
novo. Para restaurar um backup trazido
de fora, copie antes para o volume:
`docker compose cp recjota-<data>.sql.gz backup:/backups/`.

**Galerias na restauração.** A mesma lista guarda o que foi retirado nas
galerias depois do backup: o link de uma pessoa desativado ou trocado por
"Gerar link novo" (o link antigo voltaria a abrir as fotos), todos os links de
uma galeria cujo PIN foi trocado ou desligado (o PIN antigo voltaria a valer) e
as galerias encerradas (voltariam ao ar). O `posts:after-restore` desativa de
novo esses links e encerra de novo essas galerias; a agência gera um link novo
pela tela para quem ainda precisa ("Gerar link novo", MANUAL, seção 17). O
resto das galerias volta como estava no backup: escolhas, envios, liberações e
fotos enviadas depois dele se perdem (as pastas de galeria sem registro e os
.zip sem pedido saem na limpeza das galerias). As rotinas das galerias (lembretes,
encerramento, limpeza) não rodam enquanto a lista não for aplicada.

**Comercial na restauração.** A lista também guarda a numeração dos
orçamentos e contratos e quais foram aceitos ou assinados depois do backup. O
`posts:after-restore` sobe a numeração (um número já usado num documento
enviado não se repete; os números pulados ficam registrados no histórico),
desativa **todos** os links de orçamento e de contrato que ainda valiam e marca
os documentos aceitos ou assinados depois do ponto: a página deles mostra o
aviso de que o banco foi restaurado e não deixa enviar, revisar nem gerar
contrato até alguém conferir o comprovante que foi por e-mail às partes. A
saída do comando termina com a lista "Reenvie ou confira: 2026/113 (Clínica
Sol)…" e com o que "Não existe no banco restaurado": guarde-a e passe à
agência, que reenvia os links pela tela (MANUAL, seção 19). As rotinas do
comercial (vencimento e lembretes) também não rodam enquanto a lista não for
aplicada.

**Financeiro na restauração.** A lista guarda também, na parte "Financeiro:",
os títulos com recebimento registrado depois do backup, os títulos criados
depois dele e os recebimentos estornados depois dele, e os links de cobrança
emitidos ou desativados depois do ponto. O `posts:after-restore` desativa de
novo esses links e os links que ainda valiam dos títulos recebidos (o cliente
abriria o Pix de algo que já pagou), adia por 7 dias os lembretes desses
títulos e imprime três listas para a agência: "Registre de novo estes
recebimentos", "Lance de novo estes títulos" e "Estorne de novo estes
recebimentos". Guarde a saída e passe à agência, que refaz tudo pelo painel
(MANUAL, seção 20); a numeração das cobranças sobe junto com a do comercial (um
código já usado não se repete). A rotina diária do financeiro e os lembretes
de cobrança também não rodam enquanto a lista não for aplicada.

1. Pare o `web` e o `worker` e guarde a lista do que foi publicado, cancelado ou
   alterado, dos clientes excluídos e dos acessos retirados desde a hora do
   backup (o nome do arquivo é o ponto):

   ```bash
   cd /srv/recjota/webapp
   docker compose stop web worker
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=recjota-<data>.sql.gz
   ```

   Ele termina com `Lista guardada`. Se disser `não há como guardar a lista` (o
   banco antigo não existe, não tem as tabelas ou está vazio: servidor perdido),
   siga sem ela e veja a última caixa da trava do fim. Com qualquer outra
   mensagem, faça o que ela diz e rode de novo (o Postgres parado: suba-o com
   `docker compose up -d postgres`; o worker ligado há pouco: a partir do horário
   que ela dá). Se você desistir de restaurar depois deste passo (o banco atual
   continua o que estava no ar), descarte a lista antes de religar tudo:
   `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --descartar`
   — sem isso, o worker não publica nada.

**Trava — não apague o banco sem conferir:**

- [ ] O `posts:before-restore` terminou com `Lista guardada` ou disse
  `não há como guardar a lista`.

2. Apague e recrie o banco e carregue o backup nele:

   ```bash
   docker compose exec postgres dropdb -U recjota recjota
   docker compose exec postgres createdb -U recjota recjota
   docker compose exec backup sh -c 'gunzip -c /backups/recjota-<data>.sql.gz | psql -v ON_ERROR_STOP=1'
   ```

   Recriar o banco é o que permite restaurar também um backup de antes de uma
   versão nova (10.3): por cima do banco atual, as tabelas que a versão nova criou
   fariam o `psql` parar no meio. O serviço `backup` já tem a conexão com o banco.
   Com outro `POSTGRES_USER`/`POSTGRES_DB` no `.env`, troque `recjota` pelos seus.
3. Zere o Redis, aplique as migrations e a lista, sem subir o site, e veja o
   que o worker publicaria:

   ```bash
   docker compose exec redis redis-cli FLUSHALL
   docker compose run --rm --no-deps migrate
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=recjota-<data>.sql.gz
   docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due
   ```

   O site continua fora do ar até a trava do fim: no banco restaurado, o que foi
   retirado depois do backup (o link revogado, a pessoa desativada, as sessões)
   vale de novo até o `posts:after-restore`. O `migrate` aplica as migrations
   que o backup não tem (um backup de antes de uma versão nova, 10.3), como na
   subida normal do sistema, e é obrigatório mesmo com um backup desta
   versão: ele também dá ao papel do app (`app_recjota`) as permissões nas
   tabelas recriadas, que o backup não leva (`pg_dump --no-privileges`). Sem
   ele, os comandos seguintes param com "O papel do app no banco está sem
   permissão nas tabelas". O `FLUSHALL` zera a fila do Redis: os jobs guardados de
   antes (os concluídos por 24 horas, os falhados por 14 dias) levam a chave de
   cada post e versão e atrapalhariam o despacho dos posts restaurados. Os
   agendadores voltam sozinhos quando o worker liga. O `posts:after-restore` deixa "Cancelado" o que foi
   publicado ou cancelado depois do backup (de qualquer situação, também
   "Aguardando cliente"), volta a "Rascunho" o que foi alterado, revoga os links
   de aprovação deles, exclui de novo os clientes excluídos depois do backup,
   retira de novo os acessos retirados depois dele (também rebaixa de novo os
   papéis rebaixados; quem foi promovido volta ao papel do backup e o comando
   mostra quem, para refazer pela tela) e encerra todas as sessões (todos entram
   de novo); a equipe confere os rascunhos e reenvia o que ainda
   deve sair. O `posts:due`
   lista o que o worker publicaria assim que ligar, com o formato de cada post (o
   `run` usa a imagem do worker só para a CLI; o worker não liga; com ele parado,
   o `exec worker` não funciona).

**Trava — antes de subir o site e o worker:**

- [ ] O `posts:after-restore` terminou com `Pronto: nenhum post da lista volta a sair pelo worker`.
- [ ] O `posts:due` mostra `Nenhum post seria publicado agora` ou só posts que
  você conferiu, no perfil do cliente no Instagram, que não estão lá. O que já
  está lá, cancele:
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID>`.
  Um **Story** (o formato aparece na linha do `posts:due`) some do perfil 24 h
  depois de publicado: restaurando mais de um dia depois, o perfil não serve
  para conferir; veja o Arquivo de stories no app do Instagram da conta (só a
  própria conta vê) ou pergunte ao cliente antes de deixá-lo sair.
- [ ] Só se o `posts:before-restore` disse `não há como guardar a lista` (sem
  lista, o `posts:after-restore` recusa): rode
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due --sem-lista`,
  confira no Instagram cada post que ele mostra (também os que aguardam
  aprovação, os sem data e os rascunhos) e cancele o que já está lá com
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel --ja-publicado <ULID>`;
  exclua de novo, com
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js clients:erase <ULID do cliente>`
  (com contrato assinado, acrescente `--contratos-baixados` depois de baixar os
  PDFs assinados, como a caixa da tela), os clientes que a agência excluiu
  definitivamente depois da data do backup;
  encerre todas as sessões com
  `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js sessions:end-all`
  (as do banco restaurado são as da hora do backup: a de quem saiu ou foi
  desativado depois voltaria a valer; todos entram de novo com a mesma senha);
  e, logo que o site voltar, refaça pela tela o que a agência retirou depois do
  backup (desconectar contas, desativar pessoas, remover acessos, rebaixar
  papéis, revogar links e convites). Os convites aceitos depois do backup
  voltam pendentes, com o link do e-mail valendo: revogue-os em "Convites
  pendentes" e convide de novo quem ainda deve entrar. Antes de ligar o worker,
  desconecte ao menos as contas do Instagram desconectadas depois dele.

Suba o site e, depois, o worker:

```bash
docker compose up -d web
docker compose up -d worker
```

Sem a lista (a última caixa), entre os dois comandos refaça pela tela o que foi
retirado depois do backup e revogue os convites aceitos depois dele — ao menos
desconecte as contas do Instagram.

- Para conferir: o site abre e mostra os dados da data do backup.
- Se o `dropdb` disser que o banco está em uso: o `web` ou o `worker` ainda está
  no ar (`docker compose ps`); pare-os e rode de novo.
- Se o `psql` parar com `ERROR`: o banco ficou pela metade; repita o passo 2
  inteiro com o mesmo backup (com o banco recriado, ele não depende do que havia
  antes). Se parar de novo, o arquivo está danificado: repita o passo 2 com o
  backup anterior e siga o passo 3 com o mesmo `--desde` de antes (a lista é do
  ponto do backup danificado) — e confira no Instagram, como na última caixa da
  trava, o que mudou entre os dois backups.

### 8.5 Restaurar o volume `storage`

```bash
cd /srv/recjota/webapp
docker compose stop web worker
docker run --rm -v recjota_storage:/dados -v /srv/recjota-backups:/origem:ro postgres:16 tar --numeric-owner --exclude=./manutencao -xzf /origem/storage-<data>.tar.gz -C /dados
docker compose up -d web worker
```

A pasta `manutencao` (a lista do `posts:before-restore`, 8.4) fica de fora:
uma cópia de antes não troca a lista de agora (o `--exclude` vale também para
as cópias antigas, que a levavam). Para restaurar o banco e o `storage`, faça
esta 8.5 antes do passo 1 da 8.4 ou depois da trava do fim dela, nunca no meio:
o `up -d web worker` do fim ligaria o site e o worker antes do
`posts:after-restore`.

Para conferir: a biblioteca mostra as miniaturas e os PDFs baixam.

### 8.6 Testar a restauração (todo mês)

Restaure o backup mais recente num banco de teste, sem tocar no de produção:

```bash
docker compose exec backup sh -c 'dropdb --if-exists recjota_teste && createdb recjota_teste && gunzip -c "$(ls -1t /backups/recjota-*.sql.gz | head -n 1)" | psql -q -v ON_ERROR_STOP=1 -d recjota_teste && psql -d recjota_teste -c "select count(*) as usuarios from users" && dropdb recjota_teste'
```

Para conferir: mostra o número de usuários e termina sem `ERROR`. Se der
`ERROR`, o backup mais recente não restaura: avise quem mantém o sistema e teste
o anterior (troque o `"$(ls … | head -n 1)"` por
`/backups/recjota-<data>.sql.gz`); o banco de teste que sobrar sai sozinho no
começo do próximo teste (`dropdb --if-exists`). Para o
`storage`, liste um `.tar.gz`: `sudo tar -tzf /srv/recjota-backups/storage-<data>.tar.gz | head`.
Confira também o backup semanal (`sudo tail -n 5 /var/log/recjota-backup.log`)
e o espaço em disco: no `df -h`, a linha do `/` com menos de 80% em uso e o
`Avail` maior que um `storage-<data>.tar.gz` (a cópia para fora, 8.3, precisa
dele); senão, aumente o disco (10.5).

---

## 9. Monitoramento

### 9.1 `/api/health` por um serviço externo

Cadastre `https://<seu-domínio>/api/health` num serviço de monitoramento
externo (UptimeRobot, Better Stack, Healthchecks…), a cada 5 minutos, alertando
por e-mail ou celular quando a resposta não for **200**. É a única defesa
quando o worker para: o e-mail de alerta do sistema sai pelo próprio worker e
só chega quando ele volta.

A resposta é JSON: `status` (`ok` ou `degraded`), `checked_at` e cinco
checagens, cada uma com `ok` e `detail`. Com qualquer uma falhando, 503:

| Checagem com `ok: false` | O que quer dizer | O que fazer |
|---|---|---|
| `database` | o Postgres não respondeu | `docker compose ps postgres`; `docker compose logs postgres` |
| `storage_writable` | não deu para gravar no volume `storage` | `df -h` (disco cheio?) |
| `cron_heartbeat` | o worker não bate há mais de 20 min (`detail` = o último batimento) ou nunca bateu (`nunca executado`) | `docker compose ps worker`; `docker compose logs --tail=100 worker`; `docker compose up -d worker` |
| `redis` | o Redis não respondeu | `docker compose ps redis`; `docker compose logs redis` |
| `publishing` | a publicação está suspensa (`detail` = `suspensa`): há uma lista do `posts:before-restore` não aplicada ou ilegível (8.4) | Configurações › Saúde do sistema mostra o comando; ou `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due`, que diz o que fazer |

### 9.2 `/api/health/live` (só para o Docker)

O healthcheck do `web` no compose usa `/api/health/live`, que confere só o
banco e o Redis. Não use no monitoramento externo: ele continua 200 com o
worker parado (de propósito, para o Docker não reiniciar o `web` em laço).

### 9.3 Alertas por e-mail e a tela

- Os proprietários (owners ativos) recebem e-mail quando o worker volta depois
  de parar, quando jobs falham e quando tokens do Instagram vencem em menos de
  3 dias — no máximo um de cada tipo a cada 12 horas.
- Configurações › Saúde do sistema mostra o último batimento, os jobs falhados
  (com "Tentar de novo"), os tokens vencendo e os backups. O aviso vermelho
  aparece com o worker parado há mais de 20 minutos; o âmbar, numa instalação
  em que ele ainda não bateu nenhuma vez.

---

## 10. Operação do dia a dia

Todos os comandos em `/srv/recjota/webapp`.

### 10.1 Ver o que está rodando e os logs

```bash
docker compose ps
docker compose logs --tail=100 web
docker compose logs -f worker
docker compose logs --tail=100 caddy
```

`-f` acompanha ao vivo (Ctrl+C sai). Os logs são JSON, sem tokens nem senhas.

### 10.2 A CLI de manutenção (o console `/manutencao` do Laravel)

```bash
docker compose exec worker node /app/worker/dist/cli.js ajuda
```

Os nomes dos comandos do Laravel também valem. Códigos de saída: 0 feito; 1
falhou (a mensagem diz o que fazer); 2 uso errado; 3 sem equivalente aqui (a
mensagem diz o que usar). As opções globais do Artisan (`-q`, `-v`, `-n`,
`--ansi`) são aceitas e não mudam nada.

| Quando | Comando completo |
|---|---|
| Conferir se o worker está vivo (grava o batimento; o painel e o `/api/health` ficam verdes por 20 min mesmo que o worker pare logo depois) | `docker compose exec worker node /app/worker/dist/cli.js system:healthcheck` |
| Ver os jobs que falharam | `docker compose exec worker node /app/worker/dist/cli.js queue:failed` |
| Tentar de novo um job (o `fila:id` vem da lista acima) | `docker compose exec worker node /app/worker/dist/cli.js queue:retry <fila:id>` |
| Gerar e enviar o relatório de um mês a quem ainda não recebeu o daquele mês (quem já recebeu é pulado, e a saída diz) | `docker compose exec worker node /app/worker/dist/cli.js reports:monthly --mes=<AAAA-MM>` |
| Só gerar (ou gerar de novo) os PDFs de um mês, sem e-mail, inclusive os já enviados | `docker compose exec worker node /app/worker/dist/cli.js reports:monthly --mes=<AAAA-MM> --sem-envio` |
| Coletar de novo as métricas das contas de um dia (UTC, já terminado; só com `INSTAGRAM_ENABLED=true`) | `docker compose exec worker node /app/worker/dist/cli.js metrics:sync-accounts --dia=<AAAA-MM-DD>` |
| Coletar as métricas dos posts recentes (só com `INSTAGRAM_ENABLED=true`) | `docker compose exec worker node /app/worker/dist/cli.js metrics:sync-posts --dias=30 --limite=200` |
| Limpar logs antigos agora (o mesmo de todo dia às 02:50) | `docker compose exec worker node /app/worker/dist/cli.js logs:cleanup` |
| Limpar temporários e reenfileirar miniaturas pendentes | `docker compose exec worker node /app/worker/dist/cli.js media:cleanup-temp` |
| Rodar agora a rotina diária do financeiro (parcelas dos fees do mês, avisos de reajuste e de fim, conferência; a mesma de todo dia às 06:17 de Recife, com a mesma trava: se ela já estiver rodando, sai sem fazer nada) | `docker compose exec worker node /app/worker/dist/cli.js finance:daily` |
| Conferir o financeiro (recebimentos × títulos, situações, numeração das cobranças) e listar as divergências; sai com o código 1 se houver alguma e não corrige nada | `docker compose exec worker node /app/worker/dist/cli.js finance:check` |
| Gerar o CSV para o contador sem abrir o painel (o mesmo de Financeiro → Exportar): movimentos pela data do crédito ou títulos pela competência (`--tipo=titulos`), período de até 5 anos. O CSV sai na saída do comando (o `-T` evita que o terminal estrague o arquivo): redirecione para um arquivo e copie do servidor | `docker compose exec -T worker node /app/worker/dist/cli.js finance:export --de=2027-01-01 --ate=2027-01-31 --tipo=movimentos > financeiro-movimentos.csv` |
| Gerar todas as miniaturas pendentes (depois da importação) | `docker compose exec worker node /app/worker/dist/cli.js media:derivatives` |
| Exclusão definitiva (LGPD) de um cliente, também arquivado; pede o nome digitado (com contrato assinado, também `--contratos-baixados`, a caixa "Já baixei os PDFs assinados" da tela) | `docker compose exec worker node /app/worker/dist/cli.js clients:erase <ULID do cliente>` |
| Antes de restaurar um backup do banco (8.4) ou de recomeçar a importação (6.9), com o worker parado: guardar a lista do que foi publicado, cancelado ou alterado, dos clientes excluídos (LGPD) e dos acessos retirados desde o ponto para o qual o banco volta | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --desde=<recjota-AAAAMMDD-HHMMSS.sql.gz ou importacao>` |
| Depois de restaurar ou de reimportar, antes de ligar o worker: aplicar a lista (o publicado ou cancelado fica "Cancelado", o alterado volta a "Rascunho", os links de aprovação deles são revogados, os clientes excluídos são excluídos de novo, os acessos retirados são retirados de novo, os papéis rebaixados são rebaixados de novo e todas as sessões caem). Enquanto ela não for aplicada, o worker não publica nada | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:after-restore --desde=<o mesmo de antes>` |
| Desistiu de restaurar depois de guardar a lista (o banco atual é o que estava no ar): apagar a lista não aplicada, para o worker voltar a publicar | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:before-restore --descartar` |
| Ver o que o worker publicaria assim que ligar, com o formato de cada post (depois de restaurar um backup, 8.4, ou de recomeçar a importação, 6.9) | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due` |
| Sem a lista (o banco antigo se perdeu, 8.4): ver tudo o que ainda pode sair, pela data ou por uma aprovação | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due --sem-lista` |
| Tirar da fila um post que já está no Instagram, da lista do `posts:due` ou agendado para depois (fica "Cancelado") | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID do post>` |
| Cancelar um post que já está no Instagram e voltou a aguardar aprovação ou a rascunho (sem a lista do `posts:before-restore`); revoga os links de aprovação dele | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:cancel <ULID do post> --ja-publicado` |
| Sem a lista (o banco antigo se perdeu, 8.4): encerrar todas as sessões — todos (equipe e clientes) entram de novo, com a mesma senha | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js sessions:end-all` |
| Plano de volta ao Laravel (6.14), com o web e o worker parados: a lista do que o sistema novo publicou, cancelou ou mudou, dos clientes que ele excluiu e dos acessos que ele retirou, e o SQL para o phpMyAdmin do Laravel | `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:laravel-rollback` |

O `<ULID do cliente>` é o código de 26 letras e números do endereço da página
do cliente (`/painel/clientes/<ULID>`). A exclusão não pode ser desfeita: faça
um backup antes (8.1).

O que não tem equivalente (a CLI explica e sai com 3): processar a fila, limpar
ou reconstruir caches, rodar o agendador, migrar o banco, sincronizar papéis.
O worker é permanente, os agendadores vivem nele e as migrations rodam quando o
`web` sobe. Backup na hora: `docker compose exec backup backup.sh once`.

Com o worker parado, `docker compose exec worker` não funciona; use
`docker compose run --rm --no-deps worker node /app/worker/dist/cli.js <comando>`
(o que for enfileirado só roda quando o worker voltar).

### 10.3 Atualizar para uma versão nova

> **Instalação de antes do papel `app_recjota` (o `.env` sem `APP_DB_PASSWORD`).**
> A versão com o serviço `migrate` exige a `APP_DB_PASSWORD` no `.env`. Antes do
> `git pull` desta versão, gere e acrescente a senha (o comando não a mostra na
> tela, não duplica a linha se ela já existir preenchida e começa numa linha
> nova, mesmo que o `.env` não termine com quebra de linha):
>
> ```bash
> cd /srv/recjota/webapp
> grep -q '^APP_DB_PASSWORD=..*' .env || { sed -i '/^APP_DB_PASSWORD=/d' .env; printf '\nAPP_DB_PASSWORD=%s\n' "$(openssl rand -hex 24)" >> .env; }
> grep -c '^APP_DB_PASSWORD=' .env
> ```
>
> O `grep -c` tem de mostrar `1` (uma linha só). Guarde a nova cópia do `.env`
> no cofre (seção 4). Se esquecer: depois do `git pull`, todo `docker compose`
> (também `ps`, `logs`, o backup e os comandos de volta abaixo) para com
> `required variable APP_DB_PASSWORD is missing a value`; os containers antigos
> continuam no ar como estavam. Acrescente a senha com o comando acima e siga.

```bash
cd /srv/recjota/webapp
docker compose exec backup backup.sh once
git pull
docker compose config -q
docker compose build &&
  docker compose run --rm --no-deps migrate &&
  docker compose up -d
docker compose ps
```

O backup vem primeiro. O `config -q` confere o `.env` com o compose novo antes
de reconstruir (sem mensagem = tudo certo; com mensagem, corrija o que ela diz).
Os três comandos seguintes vão encadeados (`&&`: cada um só roda se o anterior
deu certo, mesmo colando o bloco inteiro de uma vez):

1. O `build` reconstrói a imagem. O `web` e o `worker` continuam no ar com a
   imagem antiga.
2. O `run --rm --no-deps migrate` roda só o serviço `migrate`, já com a imagem
   nova: aplica as migrations novas e acerta o papel `app_recjota` (a primeira
   atualização desta versão o cria com a `APP_DB_PASSWORD`). O `web` e o
   `worker` antigos continuam no ar enquanto ele roda.
3. O `up -d` recria o `web` e o `worker` com a imagem nova (antes do `web`, o
   `migrate` roda de novo, agora sem nada pendente). O worker termina os jobs em
   andamento antes de sair (até 90 s), e o `web` espera os envios de mídia e as
   exportações .zip em curso por até 60 s: o que passar disso cai no meio e
   precisa ser refeito. Atualize fora do horário de uso da agência (o mesmo vale
   para o `restart` do 10.4).

Não troque os três por `docker compose up -d --build`: nele o compose recria o
`web` e o `worker` com a imagem nova antes de rodar o `migrate`, e um migrate
que falha deixa o site fora do ar até ser corrigido.

- Para conferir: todos `running` (o `migrate` em `exited (0)` no
  `docker compose ps -a`), o `web` `(healthy)`, o `/api/health` 200 e
  `docker compose logs migrate | grep "Papel do app no banco conferido"`
  mostrando a linha.
- Se o `docker compose run --rm --no-deps migrate` falhar, o `up -d` não roda:
  o `web` e o `worker` antigos continuam no ar, com a imagem antiga. A última
  linha da saída do próprio `run` (`"level":"fatal"`) diz o motivo: a variável
  do `.env` a corrigir (começa com "Configuração de ambiente inválida (.env)")
  ou o problema no banco (a senha do dono ou o papel do app). As migrations
  entram numa transação só: se uma delas falha, o banco fica como estava. Se a
  falha veio depois delas (no papel `app_recjota`), elas já ficaram aplicadas e
  a linha diz o que trocar. Corrija e rode de novo a partir do
  `docker compose run --rm --no-deps migrate`. Se a correção é voltar o código,
  siga a volta de versão abaixo.
- Se o `build` parar com `O CSS gerado pelo build está incompleto`, o
  `migrate` e o `up -d` não rodam: o `web` e o `worker` antigos continuam no
  ar, com a imagem antiga. Rode de novo os três comandos encadeados, a partir
  do `docker compose build`; se a mensagem voltar, deixe o site como está,
  guarde a saída e avise quem mantém o código (seção 3).
- Se o `up -d` parar com `service "migrate" didn't complete successfully` (o
  migrate passou no `run` e falhou na segunda vez, por exemplo com o banco
  reiniciando no meio), o `web` e o `worker` já foram recriados e ficam parados
  até ele passar: `docker compose logs migrate` diz o motivo; corrija e rode
  `docker compose up -d`.
- Se a versão nova quebrar, volte o código para a versão anterior com o worker
  parado (`git log --oneline` mostra as versões, da mais nova para a mais antiga;
  o código da versão é o do começo da linha):

  ```bash
  docker compose stop web worker
  git log --oneline
  git diff --stat <versão-anterior> -- drizzle
  git reset --hard <versão-anterior>
  docker compose build
  ```

  O `git diff` mostra se a versão nova tinha migration (arquivos novos em
  `drizzle/`). O `git reset --hard` volta o ramo para a versão anterior (o `.env`
  e o que não está no Git ficam). Sem migration nova, suba tudo:
  `docker compose up -d`. Com migration, o código antigo não conhece as tabelas
  novas: restaure o backup do banco feito antes da atualização seguindo o 8.4
  inteiro (ele guarda a lista do que mudou desde o backup, recria o banco e só
  libera o worker depois da trava).
- Quando a correção sair, atualize como sempre (os comandos do começo deste
  10.3): o `git pull` leva o ramo de volta à versão mais nova, já com a correção.

### 10.4 Reiniciar

```bash
docker compose restart worker
docker compose restart web
```

Mudou o `.env`? `restart` **não** relê o arquivo: rode `docker compose up -d`
(recria só os containers cuja configuração mudou).

### 10.5 Espaço em disco

```bash
df -h
docker system df
docker image prune -f
docker builder prune -f
```

O `image prune -f` apaga só as imagens sem nome que sobram de builds antigos;
o `builder prune -f`, o cache de build. Nunca rode `docker volume prune`: ele
apaga volumes sem container ligado — com os serviços parados, inclusive o banco
e a mídia.

**O backup semanal não coube** (`backup semanal NÃO feito: falta espaço em
disco` no `/var/log/recjota-backup.log`). O script já apagou as cópias antigas
de `/srv/recjota-backups` e ficou só com a mais recente. Se ela **já foi levada
para fora** (8.3: o `.gpg` dela está no seu computador e abre), apague-a e rode
o backup de novo:

```bash
sudo ls -lh /srv/recjota-backups
sudo rm /srv/recjota-backups/storage-<data>.tar.gz
sudo /usr/local/sbin/recjota-backup-semanal.sh
```

Se ela ainda não foi levada para fora, leve antes (8.3). Se nem sem ela couber,
a mídia cresceu além do disco: aumente o disco da VPS no painel do provedor
(a conta da seção 1, com o tamanho atual do volume) — o backup só volta a rodar
com espaço para mais uma cópia.

**Aviso "O disco do servidor está N% cheio."** Aparece na Saúde do sistema
(linha "Espaço em disco", vermelha a partir de 90%; amarela a partir de 80%) e
chega por e-mail aos proprietários, no máximo uma vez a cada 12 horas. O que
ocupa o volume é a mídia dos clientes, as galerias e os backups. Nesta ordem:
apague em `/srv/recjota-backups` as cópias que já foram levadas para fora
(8.3); peça à agência que encerre as galerias já entregues (as prévias delas
saem sozinhas 90 dias depois do encerramento, e os .zip, 7 dias depois de
prontos) e que exclua da biblioteca o que não vai mais usar; se não bastar,
aumente o disco. Não apague nada à mão dentro do volume `storage`: a limpeza
das galerias (`galerias-limpeza`, todo dia às 03:40 UTC) e a dos temporários
cuidam do que pode sair.

**Retenção do que as galerias geram.** Prova e grade (as prévias com marca
d'água): 90 dias depois de a galeria ser encerrada (reativar a galeria as
refaz). Arquivo .zip: 7 dias, ou até a próxima liberação de fotos. Trilha de
acesso da galeria: 365 dias (PIN errado e link bloqueado, 90). Comprovante da
escolha: enquanto a galeria existir. As fotos originais e as editadas seguem a
biblioteca (só saem quando alguém as exclui ou com a exclusão do cliente).

**Prévia que não fica pronta.** A linha "Galerias" da Saúde mostra "Prévias
aguardando há mais de 15 min: N" acima de zero. A rotina das galerias devolve
essas prévias à fila de hora em hora, inclusive as que deram erro (ela tira o
job falho antigo de "Jobs falhados" antes); se o número não baixar, veja `docker
compose logs --tail=100 worker`: um erro que se repete (disco cheio, logo da
marca d'água ausente) aparece uma vez em "Jobs falhados" e volta a falhar a cada
hora até ser corrigido. "Tentar de novo" nos `generate-gallery-proof` põe a
prévia na fila na hora, sem esperar a rotina.

**PDF de orçamento ou de contrato que não fica pronto.** A linha "Documentos
comerciais" da Saúde mostra "PDFs com falha" e "PDFs esperando há mais de 10
min" acima de zero. Veja `docker compose logs --tail=100 worker` (o Chromium do
worker gera o PDF; disco cheio ou memória curta o derrubam) e toque em "Gerar
PDF de novo" na própria linha (ou "Tentar de novo" nos `render-commercial-pdf`
de "Jobs falhados"). O documento enviado continua valendo enquanto isso: o
cliente lê e aceita pela página do link, e o PDF chega depois.

### 10.6 Certificados

O Caddy renova sozinho, 30 dias antes de vencer. Para ver a validade:
`echo | openssl s_client -connect <seu-domínio>:443 -servername <seu-domínio> 2>/dev/null | openssl x509 -noout -dates`.

---

## 11. Roteiro de conferência com as APIs reais (dia da troca)

O que os testes automatizados não alcançam, porque usam respostas gravadas em
vez das contas reais. Siga logo depois da conferência (6.12), ou no teste com
uma conta de teste (6.1). Para cada item: o que fazer, o que observar e o que
fazer se falhar.

### 11.1 Permissão de métricas (os quatro escopos e o App Review)

O OAuth pede quatro escopos: `instagram_business_basic`,
`instagram_business_content_publish`, `instagram_business_manage_comments` e
`instagram_business_manage_insights`. O quarto é o das métricas (os insights
da conta e de cada post); o Laravel não o pedia, e por isso toda conta virava
"precisa reconectar" na primeira coleta. Para contas de **clientes** (contas
que não são do próprio app), a Meta só concede `instagram_business_manage_insights`
com **Advanced Access**: o app precisa passar pelo App Review dessa permissão
e pela Business Verification da empresa (painel da Meta for Developers › seu
app › App Review). Sem isso, o Instagram aceita a conexão mas responde o
código 10 em todo insight.

O sistema trata a falta da permissão sem parar nada:

- Conexão sem a permissão (a pessoa desmarcou, ou o app ainda não tem o
  Advanced Access): a conta conecta e publica normalmente; o retorno avisa, e
  a página do cliente e "Integrações" mostram "Métricas indisponíveis:
  reconecte e aceite a permissão de métricas.". A coleta não pede as métricas
  dessa conta (o log do worker diz "Métricas indisponíveis para a conta: falta a
  permissão de métricas; reconecte aceitando todas as permissões."), mas
  continua conferindo o token uma vez por dia pelos dados básicos do perfil:
  token revogado ou ausente ainda marca a conta para reconectar, como em
  qualquer outra.
- Contas importadas do Laravel: chegam com as três permissões que ele pedia,
  então logo depois da troca todas mostram esse aviso e ficam sem métricas
  (a coleta só confere o token delas), mas continuam publicando. Assim que o
  app tiver o Advanced Access, peça a cada cliente (ou faça com ele) o
  "Reconectar" aceitando todas as permissões.
- Código 10 nos insights (conta com a permissão gravada, ou com as permissões
  desconhecidas, mas a Meta nega): a conta **continua conectada**, sem aviso
  na tela, e a publicação segue. Só o mesmo aviso no log: um pela coleta da
  conta e um por post dela, a cada dia (os posts não chamam a Meta de novo
  naquele dia). Só o código 190 (token inválido) marca a conta para
  reconectar.

Conferência:

- Fazer: antes do dia, confira no painel da Meta que as quatro permissões estão
  com Advanced Access (seção 6.1). No dia seguinte à troca, depois da coleta
  das 04:10 UTC, abra Relatórios de um cliente com conta conectada.
- Observar: alcance e seguidores do dia anterior aparecem; a conta continua
  "Conectada" em Integrações, sem o aviso de métricas.
- Se falhar: com o aviso "Métricas indisponíveis" na conta, clique em
  "Reconectar" e aceite todas as permissões. Se o aviso some e os números
  continuam sem aparecer, veja
  `docker compose logs worker | grep -i "falta a permissão de métricas"`: com
  essa linha, o app ainda não tem o Advanced Access de
  `instagram_business_manage_insights` — peça a revisão na Meta. A
  publicação não é afetada enquanto isso; avise quem mantém o sistema se a
  conta for marcada para reconectar sem o código 190.

### 11.2 A que dia se refere o bloco `period=day`

- Fazer: compare o alcance de um dia no Relatórios com o do Instagram (app ›
  Painel profissional) para a mesma data.
- Observar: os números batem na **mesma** data. Hoje o sistema grava na data
  pedida, como o Laravel.
- Se o número aparecer um dia antes ou depois: registre a diferença (Fase E);
  não mexa nos dados.

### 11.3 Código 10 nos insights de uma mídia

O código 10 também aparece sem relação com a permissão: "Not enough viewers
for the media to show insights" num Story com menos de 5 visualizações. O
sistema confere a permissão da conta uma vez por dia antes de concluir: se a
conta responde, só aquele post fica sem métricas; se ela também nega, é a falta
da permissão de métricas (11.1). Nos dois casos a conta não é marcada.

- Fazer: um dia depois de publicar um Story ou Reel com pouca audiência, veja
  Integrações e `docker compose logs worker | grep -i insights`.
- Observar: a conta **continua conectada**; só aquele post fica sem métricas
  ("indisponível").
- Se a conta for marcada para reconectar: veja no log se foi o código 190
  (token inválido: reconecte); com outro código, registre o caso e avise quem
  mantém o sistema.

### 11.4 Publicação real de imagem e de vídeo por `/m/`

- Fazer: agende para daqui a 2 minutos um post de **imagem** e um de **vídeo**
  (Reel) numa conta de teste.
- Observar: os dois viram "Publicado" com o link "Ver no Instagram", e o
  `docker compose logs caddy` mostra os pedidos da Meta a `/m/[REDACTED]` com
  status 200.
- Se falhar com erro de download da mídia: é a contingência da seção 7 — não
  desligue o Laravel definitivamente; registre e avise quem mantém o sistema.

### 11.5 Webhook do Instagram

- Fazer: no painel da Meta, em Webhooks, "Test" num campo assinado.
- Observar: `docker compose logs worker | grep "Webhook do Instagram recebido"`.
- Se falhar: confira a URL e o `IG_WEBHOOK_VERIFY_TOKEN` (6.10), e que o `web`
  responde (`/api/health`).

### 11.6 Google Picker e OneDrive reais

- Fazer: num cliente, "Conectar Google Drive"; na Biblioteca, abra o Google
  Drive, escolha dois arquivos e importe. Repita com "Conectar OneDrive".
- Observar: os arquivos entram na biblioteca com miniatura.
- Se o Picker não abrir: confira a `GOOGLE_API_KEY` (restrita à Picker API e ao
  domínio) e as "Origens JavaScript autorizadas". Se o callback der erro:
  confira as URIs de redirecionamento (6.10).

### 11.7 Avisos num celular real

- Fazer: entre pelo celular (Chrome no Android ou o app instalado na tela de
  início no iPhone), ative "Avisos neste aparelho" e envie um post para
  aprovação a um aprovador daquele celular.
- Observar: o aviso chega.
- Se o botão disser que não está disponível: faltam as chaves VAPID no `.env`
  (seção 4) ou o `docker compose up -d` depois de colocá-las.

### 11.8 E-mail real (SPF, DKIM e DMARC)

- Fazer: em Configurações, convide a si mesmo e peça "Esqueci a senha". Depois,
  envie um orçamento de teste para um e-mail seu num provedor grande (Gmail e
  Outlook) e, pelo link, peça o código de aceite.
- Observar: chegam na caixa de entrada (não no spam), e o código em menos de 1
  minuto. No e-mail recebido, "Mostrar original" diz `SPF: PASS`, `DKIM: PASS`
  e, com o registro publicado, `DMARC: PASS`.
- Se cair no spam ou não chegar: configure no DNS o SPF e o DKIM que o seu
  provedor de e-mail indicar e um registro DMARC (`_dmarc.<seu-domínio>`, tipo
  TXT, começando por `p=none` para observar); confira `docker compose logs
  worker | grep -i smtp`. Sem isso, o cliente não recebe o código e não consegue
  aceitar nem assinar.

### 11.9 PDF mensal

- Fazer: em Relatórios, "Gerar PDF" do mês anterior para um cliente.
- Observar: em até 1 minuto o PDF aparece na lista e abre com a logo e a cor do
  cliente. No dia 1, às 09:00 UTC, o envio automático manda o e-mail com o PDF.
- Se ficar "Gerando…" e depois falhar: `docker compose logs worker | grep -i pdf`
  e Configurações › Saúde do sistema (jobs falhados).

---

## 12. Solução de problemas

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| `docker compose` diz `defina POSTGRES_PASSWORD no .env` (ou `APP_DB_PASSWORD`) | variável obrigatória vazia; a `APP_DB_PASSWORD` é nova para quem já tinha a instalação | preencha no `.env` (seção 4); a `APP_DB_PASSWORD` com o comando do 10.3, que gera e acrescenta sem mostrar a senha |
| `docker compose up` para com `service "migrate" didn't complete successfully` (ou, na atualização do 10.3, o `docker compose run --rm --no-deps migrate` sai com erro) | o `.env` inválido ou o banco recusou o dono das tabelas | `docker compose logs migrate` (no 10.3, a saída do próprio `run`): a última linha (`fatal`) diz a variável a corrigir ou que a `POSTGRES_PASSWORD` não confere com a do volume (ela só vale na criação do volume: volte a senha antiga no `.env`); depois, `docker compose up -d` (no 10.3, rode de novo a partir do `run`) |
| No log do `web`, do `worker` ou da CLI: `password authentication failed`, `role "app_recjota" does not exist` ou "O banco recusou o papel do app" | o papel do app ainda não foi criado ou a `APP_DB_PASSWORD` do `.env` mudou e o `migrate` não rodou | `docker compose run --rm --no-deps migrate` (cria o papel e acerta a senha) e `docker compose up -d` |
| `permission denied for table …` ou "O papel do app no banco está sem permissão nas tabelas" | banco restaurado (o backup não leva as permissões) sem o `migrate` depois | `docker compose run --rm --no-deps migrate` e rode de novo o que falhou (8.4, passo 3) |
| "não é uma URL de conexão válida" ou "a senha ou o usuário da URL tem…" | a `APP_DB_PASSWORD` (ou a `POSTGRES_PASSWORD`) tem `/`, `#`, `?`, `%`, `@`, `:` ou espaço | gere outra só com letras e números (`openssl rand -hex 24`), troque no `.env` e rode `docker compose up -d` (para a `POSTGRES_PASSWORD`, troque antes no banco: ela só vale na criação do volume) |
| `docker compose` avisa `The "…" variable is not set. Defaulting to a blank string.` | um valor do `.env` tem `$` sem aspas simples (uma senha, por exemplo): o compose cortou o valor ali | ponha o valor entre aspas simples no `.env` (seção 4) e rode `docker compose up -d` |
| O `web` fica reiniciando (`Restarting`) ou `unhealthy` | `.env` inválido ou banco/Redis fora | `docker compose logs migrate` e `docker compose logs web`: a última linha (`fatal`) com "Configuração de ambiente inválida (.env)" diz qual variável corrigir (depois, `docker compose up -d`); sem ela, `docker compose ps postgres redis` |
| O site não abre (erro de certificado ou conexão recusada) | DNS não aponta para a VPS, porta 80/443 fechada ou Caddy parado | `dig +short <seu-domínio>`; `sudo ufw status`; `docker compose logs caddy` |
| O domínio do site (`SITE_HOSTS`) não abre ou mostra o login | DNS do domínio fora da VPS, domínio fora da lista do Caddy ou o `web` sem a lista nova | seção 7, "Domínios do site": `dig +short <domínio-do-site>`, o `adapt` do passo 4 e `docker compose up -d caddy web` |
| Página "O sistema está em manutenção" (erro 503) no navegador | o `web` está sendo recriado (deploy), reiniciando ou caiu: é o Caddy que responde no lugar dele | se passar de alguns minutos: `docker compose ps web`; `docker compose logs --tail=100 web`; o motivo do Caddy está no campo `upstream_error` de `docker compose logs --tail=20 caddy` |
| Aviso vermelho "O worker não bate há mais de 20 minutos" | worker parado ou em erro | `docker compose ps worker`; `docker compose logs --tail=100 worker`; `docker compose up -d worker` |
| Aviso âmbar "O worker ainda não registrou nenhum batimento" | instalação nova, worker subindo | espere alguns minutos; se continuar, como acima |
| "Prévias aguardando há mais de 15 min" acima de zero na linha "Galerias" (a agência não consegue publicar a galeria) | worker parado ou a prova falhou por erro do servidor (disco cheio, logo da marca d'água ausente) | `docker compose ps worker`; `docker compose logs --tail=100 worker`; em "Jobs falhados", "Tentar de novo" nos `generate-gallery-proof` (seção 10.5, "Prévia que não fica pronta") |
| O cliente vê "O servidor está sem espaço para montar o arquivo agora" ao pedir o .zip | o disco não tem o tamanho do .zip mais 5 GB livres | seção 10.5, aviso do disco; o cliente pode baixar foto por foto enquanto isso |
| A Saúde mostra "O disco do servidor está N% cheio." | volume do `storage` acima de 90% | seção 10.5 |
| Posts agendados não saem | worker parado, conta desconectada, cota de 50 por dia ou publicação suspensa (lista do `posts:before-restore` pendente ou ilegível: o aviso vermelho "A publicação está suspensa") | Saúde do sistema; Integrações; a mensagem na página do post; `docker compose run --rm --no-deps worker node /app/worker/dist/cli.js posts:due` (com a lista, diz o que rodar) |
| E-mails não chegam | SMTP errado, `MAIL_DRIVER=log` ou sem SPF/DKIM | `docker compose logs worker | grep -i smtp`; seção 4 (E-mail); passo 11.8 |
| O cliente não recebe o código de 6 números do orçamento ou do contrato | e-mail no spam ou atrasado (sem SPF, DKIM ou DMARC), fila de e-mail parada ou o worker fora | peça para conferir o spam e usar "Enviar outro código" depois de 1 minuto; `docker compose logs worker | grep -i smtp`; passo 11.8. Se ele só usa WhatsApp, a agência registra o aceite informado (MANUAL, seção 19) |
| "PDFs com falha" acima de zero na linha "Documentos comerciais" | o Chromium do worker falhou (memória, disco) ou o worker estava parado | seção 10.5, "PDF de orçamento ou de contrato que não fica pronto" |
| A hora do aceite ou da assinatura parece errada | relógio da VPS fora de sincronia (NTP desligado) | passo 2.6: `timedatectl` e `sudo timedatectl set-ntp true` |
| "Avisos neste aparelho" indisponível | sem chaves VAPID | seção 4 (VAPID) e `docker compose up -d` |
| Miniaturas não aparecem | worker parado ou mídia pendente | `docker compose exec worker node /app/worker/dist/cli.js media:derivatives` |
| A exportação .zip para no meio | a conexão do navegador caiu (o servidor não corta por tempo) | exporte de novo numa conexão estável |
| O importador recusa "O banco do webapp já tem dados" | alguém usou o primeiro acesso, ou importação anterior | recomece do zero (6.9, "Recomeçar do zero") |
| O importador recusa "O worker do webapp está ligado ou foi desligado há pouco" | worker ligado agora ou nos últimos 20 min | `docker compose stop worker` e rode de novo a partir do horário da mensagem |
| O importador recusa `--so-arquivos` | worker ligado | `docker compose stop worker`; espere o horário da mensagem |
| Mídias importadas ficaram "falhou" (sem miniatura) | o worker foi ligado antes de os arquivos chegarem | `docker compose stop worker`; espere o horário que o importador disser; rode o `--so-arquivos` (6.9): a mídia com o original no volume (copiado agora ou já presente) volta a pendente; `docker compose up -d worker` e `docker compose exec worker node /app/worker/dist/cli.js media:derivatives` |
| Datas importadas deslocadas em horas | `LARAVEL_DB_TIME_ZONE` errado | recomece do zero (6.9, "Recomeçar do zero") com o fuso certo (6.4): ele guarda antes de apagar a lista do que o sistema novo já publicou ou mudou, zera o Redis e aplica a lista depois de reimportar, com a trava antes do worker |
| Disco cheio | mídia, backups ou imagens antigas | seção 10.5; leve os backups para fora (8.3) |
| O backup semanal não foi feito | falta espaço (o script apaga as cópias antigas e, se mesmo assim não couber, para antes de encher o disco) ou o Docker estava fora | `sudo tail -n 5 /var/log/recjota-backup.log` diz o motivo; sem espaço, apague a cópia que sobrou em `/srv/recjota-backups` (`storage-<data>.tar.gz`) se ela já foi levada para fora (8.3), ou aumente o disco (10.5); rode `sudo /usr/local/sbin/recjota-backup-semanal.sh` |
| `/api/health` 503 com `storage_writable` | disco cheio ou volume com problema | `df -h`; `docker compose logs web` |
| A CLI mostra "Configuração de ambiente inválida" | está rodando fora do container ou com o `.env` errado | rode pelo `docker compose exec worker …`; corrija a variável que a mensagem cita |
| Jobs falhados na Saúde do sistema | erro de uma integração ou do servidor | leia o erro; "Tentar de novo" na tela ou `queue:retry` (10.2) |
