# Manual de uso

Este manual é para quem usa o sistema no dia a dia: as pessoas da agência e os
clientes. Ele descreve só o que existe hoje. A instalação no servidor, a troca
do sistema antigo pelo novo e a manutenção ficam no [DEPLOY.md](DEPLOY.md); o
que muda para a equipe com a troca está no fim da [seção 2](#2-papéis-quem-vê-e-faz-o-quê).

**Como ler.** Tudo que aparece entre aspas retas, como "Salvar rascunho", é o
texto exato que a tela mostra num botão, campo, menu ou aviso. Botões só com
ícone (setas, lixeira, sol e lua) são descritos pelo ícone, com o nome que
aparece ao parar o mouse sobre eles. Nomes de menus do navegador ou do
celular, que não são do sistema, aparecem em *itálico*.

**Onde fica cada parte.**

- A agência usa o painel: o endereço do sistema seguido de `/painel`.
- O cliente usa o portal: o endereço do sistema seguido de `/portal`. Quem
  entra com um usuário de cliente cai direto no portal.
- Os dois funcionam no celular e no computador. No celular, o menu fica na
  barra de baixo e em "Menu"; no computador, na lateral.
- O botão com o ícone de sol ou lua ("Alternar tema claro e escuro") troca as
  cores da tela; "Sair" encerra a sessão neste aparelho.

Sumário:

1. [Entrar, senha e convite](#1-entrar-senha-e-convite)
2. [Papéis: quem vê e faz o quê](#2-papéis-quem-vê-e-faz-o-quê)
3. [Painel da agência](#3-painel-da-agência)
4. [Clientes](#4-clientes)
5. [Biblioteca e arquivos da nuvem](#5-biblioteca-e-arquivos-da-nuvem)
6. [Criar e editar um post](#6-criar-e-editar-um-post)
7. [Calendário](#7-calendário)
8. [Tarefas, campanhas, briefings e eventos](#8-tarefas-campanhas-briefings-e-eventos)
9. [Aprovação: link por e-mail, fila e portal](#9-aprovação-link-por-e-mail-fila-e-portal)
10. [Publicação no Instagram](#10-publicação-no-instagram)
11. [Métricas e relatórios](#11-métricas-e-relatórios)
12. [Integrações: Instagram, Google Drive e OneDrive](#12-integrações-instagram-google-drive-e-onedrive)
13. [Avisos neste aparelho e instalar como app](#13-avisos-neste-aparelho-e-instalar-como-app)
14. [Configurações da agência](#14-configurações-da-agência)
15. [Dados do cliente (LGPD)](#15-dados-do-cliente-lgpd)
16. [Portal do cliente](#16-portal-do-cliente)
17. [Quando algo dá errado](#17-quando-algo-dá-errado)

---

## 1. Entrar, senha e convite

**Entrar.** Abra o endereço do sistema, preencha "E-mail" e "Senha" e clique em
"Entrar". Depois da troca do sistema antigo pelo novo, cada pessoa entra com o
**mesmo e-mail e a mesma senha de antes**: não é preciso cadastrar de novo.

**Esqueci a senha.**

1. Na tela de entrada, clique em "Esqueci a senha".
2. A tela seguinte diz "Enviaremos um link para você criar uma nova senha":
   preencha o "E-mail" e clique em "Enviar link".
3. Abra o e-mail recebido e clique no link.
4. Preencha "Nova senha" e "Confirme a nova senha" e clique em "Redefinir
   senha".

A senha precisa de pelo menos 10 caracteres, com ao menos uma letra e um
número, e o sistema recusa senhas que já apareceram em vazamentos conhecidos
(a mensagem diz o que mudar). Se aparecer "Muitas tentativas em pouco tempo",
espere alguns minutos e tente de novo.

**Aceitar um convite.** Ninguém se cadastra sozinho: toda pessoa entra por
convite. Quem foi convidado recebe um e-mail com um link.

1. Abra o link do e-mail. A tela diz "Você foi convidado como", com o papel
   do convite (e, no topo, o nome do cliente ou da agência).
2. Preencha "Seu nome", "Senha" e "Confirme a senha".
3. Clique em "Ativar meu acesso". Você já entra no sistema.

Se o link disser que o convite não vale mais, peça a quem convidou para
reenviá-lo (veja [Clientes](#4-clientes) e [Configurações](#14-configurações-da-agência)).

O "Primeiro acesso" (o botão "Concluir instalação") só aparece uma vez, na
instalação do servidor, para criar o primeiro proprietário; o passo a passo
está no DEPLOY.md.

---

## 2. Papéis: quem vê e faz o quê

Cada pessoa tem um papel. Os nomes abaixo são os que aparecem na tela.

| Papel na tela | Quem é |
|---|---|
| "Proprietário" | Dono da agência. Pode tudo, inclusive excluir um cliente de vez. |
| "Administrador" | Cuida da agência inteira, menos excluir cliente. |
| "Gestor de contas" | Atende os clientes a que tem acesso: agenda, manda para aprovação, conecta contas. |
| "Criador de conteúdo" | Produz os posts dos clientes a que tem acesso; não agenda nem manda para aprovação. |
| "Aprovador do cliente" | Pessoa do cliente que aprova ou pede ajustes nos posts, pelo portal ou pelo link do e-mail. |
| "Visualizador do cliente" | Pessoa do cliente que só acompanha pelo portal. |

**Quais clientes cada um vê.** Proprietário e Administrador veem todos os
clientes. Gestor e Criador veem só os clientes a que foram vinculados (na
página do cliente, em "Pessoas com acesso"); sem vínculo, a tela diz "Nenhum
cliente atribuído a você". As pessoas do cliente veem só o próprio cliente.

**O que cada papel pode fazer** (sim = pode; "—" = não pode: o botão não aparece ou o campo fica só de leitura):

| Ação | Proprietário | Administrador | Gestor | Criador | Aprovador do cliente | Visualizador do cliente |
|---|---|---|---|---|---|---|
| Ver clientes, calendário e biblioteca (painel) | sim | sim | sim | sim | — | — |
| Ver os posts do próprio cliente (portal) | — | — | — | — | sim | sim |
| Criar cliente ("Novo cliente") | sim | sim | — | — | — | — |
| Editar cliente e a configuração de aprovação | sim | sim | sim | — | — | — |
| Dar e remover acesso da equipe a um cliente | sim | sim | sim (veja abaixo) | — | — | — |
| Convidar pessoas do cliente | sim | sim | sim | — | — | — |
| Convidar a equipe, mudar papel, desativar usuário | sim | sim | — | — | — | — |
| Criar e editar posts, salvar rascunho | sim | sim | sim | sim | — | — |
| Definir a data ("Data planejada"; "Agendar para" com a publicação automática ligada) e reagendar | sim | sim | sim | — | — | — |
| Mandar para aprovação, gerar e revogar links | sim | sim | sim | — | — | — |
| Aprovar, pedir ajustes ou reprovar | sim | sim | — | — | sim | — |
| Comentar no post | sim | sim | sim | sim | sim | sim |
| Comentário interno (o cliente não vê) | sim | sim | sim | sim | — | — |
| Enviar arquivos para a biblioteca | sim | sim | sim | sim | — | — |
| Excluir arquivos da biblioteca | sim | sim | sim | — | — | — |
| Tarefas: ver, criar e mover | sim | sim | sim | sim | — | — |
| Campanhas e eventos do calendário: criar e editar | sim | sim | sim | — | — | — |
| Briefings: ver | sim | sim | sim | sim | — | — |
| Briefings: registrar e mudar a situação | sim | sim | sim | — | — | — |
| Ver métricas e relatórios em PDF | sim | sim | sim | sim | portal | portal |
| "Exportar CSV" e "Gerar PDF" | sim | sim | sim | sim | — | — |
| Conectar Instagram, Google Drive e OneDrive; página "Integrações" | sim | sim | sim | — | — | — |
| "Configurações" (agência, usuários, "Saúde do sistema") | sim | sim | — | — | — | — |
| "Exportar dados (.zip)" do cliente (LGPD) | sim | sim | sim | — | — | — |
| "Excluir definitivamente" um cliente | sim | — | — | — | — | — |

O Gestor dá acesso a um cliente só a quem da equipe já trabalha com ele em
outro cliente (as outras pessoas da equipe não aparecem para ele em "Escolha
um gestor ou criador"); o Proprietário e o Administrador dão acesso a qualquer
gestor ou criador.

O menu de cada pessoa mostra só o que o papel dela permite. Se alguém abrir
direto o endereço de uma tela que não pode ver, aparece "Você não tem acesso a
isto".

**O que muda para a equipe depois da troca.** Quem usava o sistema antigo
entra com o mesmo e-mail e a mesma senha (veja a [seção 1](#1-entrar-senha-e-convite)),
e os papéis são os mesmos. A mudança que mais aparece é a do "Criador de
conteúdo": no sistema antigo ele também preenchia "Agendar para" e clicava em
"Enviar para aprovação"; no novo, como mostra a tabela acima, ele não define a
data nem manda o post ao cliente. Ele salva o rascunho e avisa um gestor — o
composer diz "Seu papel não define a data planejada: um gestor define a data do
post." (com a publicação automática ligada, "Seu papel não define a data de
publicação: um gestor agenda o post.") e "Seu papel não envia posts para
aprovação: quando estiver pronto, avise um gestor.". Se na sua agência os criadores mandavam os posts ao
cliente, quem cuida disso passa a "Gestor de contas": o Proprietário ou o
Administrador muda o papel em Configurações › "Usuários da agência" › "Mudar
papel" (veja a [seção 14](#14-configurações-da-agência)).

---

## 3. Painel da agência

"Painel" é a primeira tela da agência: "O que exige ação agora". Ela reúne os
posts parados com o cliente, os posts "Para publicar hoje" (aprovados ou agendados
para o resto do dia, no fuso de cada cliente), os "Atrasados" (a hora passou e
ninguém marcou como publicado), as suas tarefas e as próximas publicações. Cada
bloco vazio diz o que acontece quando houver algo. Com a publicação automática
ligada no servidor (veja a [seção 10](#10-publicação-no-instagram)), no lugar de
"Para publicar hoje" e "Atrasados" aparecem as publicações com falha e as contas
cujo acesso vai vencer. No fim da tela fica o botão "Avisos neste
aparelho" (veja a [seção 13](#13-avisos-neste-aparelho-e-instalar-como-app))
para quem recebe avisos da agência: o Gestor e o Criador ligados a algum
cliente, e o Proprietário e o Administrador só enquanto algum cliente estiver
sem gestor (são eles que recebem, então, o aviso de publicação com falha).

---

## 4. Clientes

**Cadastrar um cliente** (Proprietário e Administrador):

1. Em "Clientes", clique em "Novo cliente".
2. Preencha "Nome do cliente" e, se quiser, "Razão social (opcional)", "CNPJ ou
   CPF (opcional)", "Cor do cliente (opcional)", "Início do contrato
   (opcional)" e "Observações (opcional)".
3. Escolha o "Fuso horário" do cliente: as datas que ele vê no portal e no
   e-mail seguem esse fuso.
4. Escolha a "Situação": "Ativo", "Pausado" ou "Encerrado".
5. Clique em "Cadastrar cliente" ("Cancelar" volta sem salvar).

**Editar.** Na página do cliente, "Editar cliente" abre os dados (mude o que
precisar e clique em "Salvar dados do cliente"), a "Logo" ("Enviar logo",
"Remover logo") e a "Configuração de aprovação".

**Configuração de aprovação.** Em "Editar configuração":

- "Aprovação obrigatória: o cliente precisa aprovar antes de publicar";
- "Revisão interna antes: a equipe revisa antes de enviar ao cliente";
- "Agendar ao aprovar: o post aprovado vai direto para "Agendado", na data
  planejada (sem data, na hora da aprovação)" — com a publicação automática
  ligada, a mesma opção se chama "Publicar ao aprovar: o post aprovado já vai
  para a fila de publicação";
- "Prazo de decisão (horas)": quanto tempo o cliente tem para decidir;
- "Diretrizes da marca (opcional)": texto de apoio para a equipe.

Clique em "Salvar configuração de aprovação".

**Quem trabalha no cliente.** Em "Pessoas com acesso":

- "Dar acesso a alguém da equipe": escolha em "Escolha um gestor ou criador" e
  clique em "Dar acesso". O Gestor só vê aqui quem já trabalha com ele em
  outro cliente; sem ninguém para escolher, a parte não aparece;
- "Mudar papel", ao lado de uma pessoa, troca o papel dela (por exemplo, de
  "Visualizador do cliente" para "Aprovador do cliente"); aparece para quem
  pode mudar o papel daquela pessoa;
- "Remover acesso" tira a pessoa do cliente;
- "Convidar pessoa": informe o e-mail, escolha o "Papel" e clique em "Enviar
  convite". Para pessoas do cliente, o papel é "Aprovador do cliente" ou
  "Visualizador do cliente"; Proprietário e Administrador também podem
  convidar daqui alguém da equipe já ligado a este cliente. O convite aparece
  em "Convites pendentes deste cliente", onde dá para "Reenviar" ou
  "Cancelar".

A página do cliente também mostra os "Últimos posts" e os "Arquivos na nuvem"
e, com a publicação automática ligada, as contas do Instagram conectadas (veja
a [seção 12](#12-integrações-instagram-google-drive-e-onedrive)).

---

## 5. Biblioteca e arquivos da nuvem

A "Biblioteca" guarda as imagens e vídeos de cada cliente. Escolha o cliente
no topo da tela.

- **Enviar:** clique em "Enviar arquivos". São aceitos JPEG, PNG, WebP, GIF,
  MP4 e MOV, até 100 MB por arquivo. Logo depois do envio aparece "A miniatura
  está sendo gerada e aparece em instantes.".
- **Pastas:** "Nova pasta" (dê o nome e clique em "Criar pasta"), "Renomear"
  ("Salvar nome") e "Excluir pasta". "Todas as mídias" mostra tudo; "Sem pasta"
  mostra o que não está em nenhuma.
- **Buscar:** use "Buscar" (pelo nome do arquivo) e "Tipo", e clique em
  "Filtrar".
- **Mover ou excluir vários:** marque os arquivos (ou "Selecionar todas desta
  página"), escolha "Mover para" e clique em "Mover"; ou clique em "Excluir": a
  tela pergunta se pode excluir, e o segundo "Excluir" confirma ("Voltar"
  desiste). A exclusão não pode ser desfeita.
- **Detalhe:** clicar num arquivo mostra tipo, dimensões, tamanho e data, e os
  botões "Baixar original" e "Excluir" (que também pede a confirmação no
  segundo "Excluir").

**Trazer da nuvem.** Com o Google Drive ou o OneDrive conectado ao cliente
(veja a [seção 12](#12-integrações-instagram-google-drive-e-onedrive)), a
Biblioteca mostra os botões "Escolher do Google Drive" e "Escolher do
OneDrive" (o mesmo seletor aparece na mídia do composer).

- **Google Drive:** clique em "Abrir o Google Drive" e escolha os arquivos;
  todos os escolhidos são importados de uma vez.
- **OneDrive:** navegue pelas pastas e clique em "Importar" ao lado de cada
  arquivo.

O andamento de cada arquivo aparece logo abaixo dos botões. Quando termina, o
arquivo está na Biblioteca como se tivesse sido enviado daqui.

---

## 6. Criar e editar um post

1. Clique em "Novo post" (no "Calendário", na página do cliente ou nos
   "Últimos posts").
2. Escolha o "Cliente".
3. Escolha o "Tipo" ("Imagem no feed", "Vídeo no feed", "Carrossel", "Reel" ou
   "Story"). Com a publicação automática ligada, escolha também a "Conta" do
   Instagram; em "Publicar também em" dá para criar o mesmo post em outras
   contas do cliente: cada conta recebe um post independente, com sua própria
   aprovação. Com ela desligada (o padrão), o post não precisa de conta: quem
   posta no Instagram é a equipe, à mão (veja a [seção 10](#10-publicação-no-instagram)).
4. Em "Mídia", clique em "Escolher da biblioteca" e escolha os arquivos (o
   seletor tem busca e filtro por tipo; "Fechar biblioteca" o esconde). As
   mídias escolhidas aparecem em fila, na ordem do post; arrume com os botões
   de seta ("Mover para a esquerda", "Mover para a direita") e o de lixeira
   ("Remover") de cada uma.
5. Escreva a "Legenda". Abaixo dela, o contador mostra os caracteres (até
   2.200), as hashtags (até 30) e as menções (até 50); acima do limite o
   número fica vermelho e o post não vai para aprovação até corrigir (aparece
   em "Resolva antes de enviar para aprovação"). Os botões com "+" e o nome de um
   conjunto inserem grupos de hashtags prontos. O "Primeiro comentário" sai
   logo depois do post.
6. Quem pode agendar preenche a "Data planejada" (o dia e a hora em que o post
   deve ir ao ar) e escolhe a "Campanha" (ou "Sem campanha"). Com a publicação
   automática ligada, o campo se chama "Agendar para" e, ao lado da data,
   aparece a sugestão "Melhores horários" da conta, tirada dos posts já
   publicados com métricas; sem histórico suficiente, ela diz que está
   indisponível e por quê. O Criador de conteúdo vê "Seu papel não define a
   data planejada: um gestor define a data do post.".
7. "Como vai aparecer" mostra a prévia do post no Instagram.
8. Clique em "Salvar rascunho" para guardar, ou em "Enviar para aprovação"
   quando estiver pronto (veja a [seção 9](#9-aprovação-link-por-e-mail-fila-e-portal)).

Se faltar algo para enviar (mídia, data no passado e, com a publicação
automática ligada, a conta), o composer lista os pontos em "Resolva antes de
enviar para aprovação". O Criador de conteúdo
vê "Seu papel não envia posts para aprovação: quando estiver pronto, avise um
gestor.".

**Situações do post.** "Rascunho", "Em revisão interna", "Aguardando cliente",
"Ajustes solicitados", "Reprovado", "Aprovado", "Agendado", "Publicando",
"Publicado", "Falhou" e "Cancelado".

**Página do post.** Mostra o conteúdo, a "Conversa" (comentários), o
"Histórico de versões", a seção "Aprovação" e a "Publicação no Instagram".
"Editar post" abre o composer de novo. Para comentar, escreva e clique em
"Comentar"; marque "Interno — o cliente não vê" para um comentário só da
equipe.

Editar o conteúdo de um post já aprovado cria uma versão nova e devolve o post
para aprovação: a aprovação vale para a versão que o cliente viu.

---

## 7. Calendário

O "Calendário" mostra os posts e eventos do cliente escolhido.

- **Visões:** "Mês", "Semana", "Lista" e "Grade" (a grade mostra como o perfil
  vai ficar). "Hoje" volta para a data atual; as setas dos lados andam um
  período para trás ou para a frente.
- **Filtros:** troque "Todos os status", "Todos os tipos", "Todas as contas" e
  "Todas as campanhas" pelo que quiser ver e clique em "Filtrar". "Limpar
  filtros" tira todos.
- **Reagendar** (quem pode agendar): arraste o post para outro dia, ou use o
  botão de setas do post ("Reagendar post"), escolha o dia e clique em "Mover
  para este dia". O horário fica o mesmo; só o dia muda.
- "Novo post" e "Novo evento" ficam no topo da tela.

---

## 8. Tarefas, campanhas, briefings e eventos

**Tarefas.** Em "Tarefas", o quadro tem as colunas "A fazer", "Em andamento",
"Em revisão" e "Concluída".

1. Escolha o cliente no seletor do topo da tela e clique em "Nova tarefa".
   Sem cliente escolhido o botão não aparece, e a tela diz "Para criar uma
   tarefa, escolha o cliente no seletor acima.". Preencha "Título",
   "Responsável", "Prazo" e "Prioridade" ("Baixa", "Normal", "Alta" ou
   "Urgente") e clique em "Criar tarefa".
2. Arraste a tarefa para outra coluna pelo puxador, ou use o puxador como
   botão ("Mover tarefa") e escolha a coluna.
3. "Todas as tarefas" e "Só as minhas" alternam o que aparece.

**Campanhas.** Agrupam os posts de um lançamento ou de uma data. Em
"Campanhas", clique em "Nova campanha", preencha "Nome", "Objetivo
(opcional)", "Início (opcional)", "Fim (opcional)" e "Cor" e clique em "Criar
campanha". Em cada campanha,
"Ver no calendário" filtra o calendário por ela e "Editar" muda os dados
("Salvar campanha").

**Briefings.** Registram o que o cliente pediu. Em "Briefings", clique em
"Novo briefing", preencha "Título" e "Briefing (opcional)" e clique em
"Registrar briefing". "Mudar situação" passa o briefing por "Rascunho",
"Enviado", "Em produção", "Atendido" e "Arquivado".

**Eventos do calendário.** Reuniões, prazos e datas comemorativas. Clique em
"Novo evento" e preencha "Título", "Tipo" ("Reunião", "Prazo", "Campanha",
"Data comemorativa" ou "Outro"), "Dia" e, se quiser, "Começa às (opcional)",
"Termina às (opcional)", "Local (opcional)" e "Descrição (opcional)", e
clique em "Criar evento". No evento, "Editar evento" (com "Salvar evento") e
"Excluir evento".

---

## 9. Aprovação: link por e-mail, fila e portal

**Mandar para aprovação** (Proprietário, Administrador e Gestor):

1. No composer, clique em "Enviar para aprovação"; ou, na página do post, use
   o botão da seção "Aprovação".
2. O texto do botão muda conforme a situação: "Enviar para aprovação",
   "Enviar para revisão interna" (quando o cliente exige revisão interna),
   "Enviar ao cliente" (saindo da revisão interna), "Reenviar link" (o post já
   está com o cliente) ou "Gerar link" (o cliente não tem aprovador
   cadastrado).
3. Cada "Aprovador do cliente" recebe um e-mail com um link pessoal. Quem não
   tem aprovador cadastrado usa "Gerar link" e manda o link à mão, copiando ou
   pelo "WhatsApp".

Os links enviados ficam em "Links enviados", na seção "Aprovação" do post.
"Revogar" desliga um link; "Reemitir" manda um link novo para a mesma pessoa
(o anterior para de valer). O link vale até 3 vezes o prazo de decisão, no
máximo 7 dias, e deixa de valer se o post for editado. Nas últimas 24 horas
do prazo, cada aprovador que ainda não decidiu recebe um lembrete por e-mail
("Faltam poucas horas"), com um link novo. Passado o prazo de decisão sem
resposta, o pedido aparece com "prazo vencido".

**Decidir pelo link do e-mail** (cliente, sem precisar entrar):

1. Abra o link. A tela "Aprovar post" mostra o post, as mídias e o "Prazo para
   responder".
2. Clique em "Aprovar"; ou em "Solicitar ajustes" (escreva em "O que precisa
   mudar?") ou "Reprovar" (escreva em "Por que reprovar?").
3. Um link com vários posts mostra "Aprovações pendentes"; use "Aprovar este"
   em cada um.

Se o post já tiver sido decidido, a tela diz "Este post já foi decidido.". Se
o link tiver sido revogado, vencido ou trocado por um novo, aparece "Este link
não está mais válido": peça à agência um link novo.

**Decidir pela fila** ("Aprovações"): a agência vê todos os posts aguardando o
cliente; o Proprietário e o Administrador também podem decidir ali, post a
post, com "Aprovar", "Solicitar ajustes" ou "Reprovar" e o "Comentário da
decisão". Os filtros do topo separam os posts pela situação: "Pendentes" (o
padrão: esperando o cliente e, na agência, a revisão interna), "Com ajustes",
"Reprovados" e "Aprovados" (aprovados e agendados). O portal tem os mesmos
filtros. O "Aprovador do cliente" faz o mesmo pelo portal e ainda tem
"Aprovar todos" (veja a [seção 16](#16-portal-do-cliente)).

**Depois da decisão.** Aprovado, o post vai para "Aprovado" e espera a data
planejada, quando a equipe posta no Instagram e marca como publicado; com
"Agendar ao aprovar" ligado no cliente, ele vai direto para "Agendado" (sem
data, fica com a hora da aprovação e aparece em "Atrasados" no "Painel" até ser
marcado). Com a publicação automática ligada, a opção se chama "Publicar ao
aprovar" e o post entra na fila de publicação (sem data, sai logo). Ajustes ou
reprovação devolvem o post para a equipe, com o comentário do cliente na
"Conversa".

---

## 10. Publicação no Instagram

**Como funciona hoje (o organizador).** O sistema não posta no Instagram: a
equipe planeja, o cliente aprova e, na hora marcada, alguém posta direto no
Instagram. Depois, na página do post, use "Marcar como publicado" (Proprietário,
Administrador e Gestor do cliente; o Criador vê o aviso para pedir a quem pode):

1. Abra o post aprovado ou agendado (o "Painel" lista os "Para publicar hoje" e
   os "Atrasados").
2. Em "Publicado em", deixe como está se ele foi ao ar agora (vale a hora do
   clique, mesmo que a página tenha ficado aberta por horas) ou troque pela hora
   em que ele foi ao ar (no fuso do cliente). Data no futuro não é aceita.
3. Se quiser, cole em "Link do post no Instagram (opcional)" o endereço copiado
   pelo menu "Compartilhar" do post no Instagram (https://www.instagram.com/…).
4. Clique em "Marcar como publicado".

O post vira "Publicado", sai do "Painel" e a seção "Publicação" mostra "Publicado
em" a data e, com o link, "Ver no Instagram". Os links de aprovação que ainda
valiam para esse post deixam de funcionar. Se outra pessoa mudou o post enquanto
a tela estava aberta, o sistema avisa: recarregue a página e marque de novo. Se
outra pessoa marcou o mesmo post antes de você, o aviso diz que ele já está
marcado como publicado (nada é gravado em dobro). Um
post que tinha falhado na publicação automática antes de ela ser desligada volta
pelo calendário: reagende-o, e ele fica "Agendado", pronto para ser marcado.

**Com a publicação automática ligada** (só com um app da Meta aprovado; quem
cuida do servidor liga em `INSTAGRAM_ENABLED`, DEPLOY.md), o sistema publica
sozinho na data marcada, e "Marcar como publicado" continua disponível para o
que for postado à mão. A seção "Publicação no Instagram" da página do post mostra
a situação:

- "Agendado": esperando a data;
- "Publicando": enviando para o Instagram;
- "Publicado": já saiu; "Ver no Instagram" abre o post no perfil;
- "Falhou": não saiu. A tela diz o que aconteceu e o que fazer.

Quando o Instagram falha por um problema passageiro, o sistema tenta de novo
sozinho, com espera crescente (1 minuto, 5 minutos, 15 minutos, 1 hora e
4 horas). Quando o problema exige uma ação (por exemplo, a conta precisa ser
reconectada ou a mídia não é aceita), ele para e avisa: corrija o que a
mensagem pede e clique em "Publicar de novo". Quem não pode agendar vê "Para
publicar de novo, peça a quem pode agendar posts deste cliente.".

Se a mensagem disser que o post pode já estar no perfil, confira o perfil
antes: publicar de novo o duplicaria.

O próprio Instagram limita cada conta a 50 publicações em 24 horas. Quando a
conta chega ao limite, o sistema não perde o post: ele é reagendado sozinho
para quando houver vaga, e a página do post diz "O post foi reagendado
automaticamente para" e a nova data. A página "Integrações" mostra quanto da
cota cada conta já usou.

---

## 11. Métricas e relatórios

Em "Relatórios", escolha o "Cliente", clique em "Ver" e escolha o "Período".

- Os números do perfil (alcance, seguidores, engajamento) aparecem por
  período, com "Ver os valores por dia", "Melhores posts do período" e "Mês a
  mês".
- Quando o Instagram não entregou um número, a tela mostra "indisponível",
  nunca zero.
- "Exportar CSV" baixa os números do período para planilha (só a agência).

**Relatórios em PDF.** Na seção "Relatórios em PDF", escolha o "Mês do PDF" e
clique em "Gerar PDF". O PDF aparece na lista em instantes e você pode
continuar usando a página. No dia 1 de cada mês o sistema gera sozinho o
relatório do mês anterior e o envia por e-mail aos aprovadores do cliente; ele
também fica guardado no portal, onde o visualizador do cliente (que não recebe
o e-mail) o encontra.

---

## 12. Integrações: Instagram, Google Drive e OneDrive

Proprietário, Administrador e Gestor conectam as contas na página do cliente.

**Com a publicação automática desligada (o padrão).** O sistema não se conecta
ao Instagram: a página do cliente não tem a seção do Instagram e "Integrações"
mostra só as conexões do Google Drive e do OneDrive (veja abaixo). O que vem a
seguir sobre o Instagram vale só quando quem cuida do servidor liga a
publicação automática.

**Instagram.** Em "Contas conectadas", clique em "Conectar Instagram", entre
na conta do Instagram do cliente e autorize. A conta aparece na lista e passa
a poder publicar. O acesso é renovado sozinho; se a renovação falhar ou a
senha da conta mudar, a conta aparece para reconectar: clique em "Reconectar"
e autorize de novo. "Desconectar" tira a conta do sistema.

Na tela de autorização do Instagram, aceite **todas** as permissões. Sem a de
métricas, a conta conecta e publica normalmente, mas os relatórios dela ficam
vazios: a conta continua "Conectada" e mostra, em âmbar, "Métricas
indisponíveis: reconecte e aceite a permissão de métricas." (na página do
cliente e em "Integrações"). Sem a de comentários, o aviso é "Primeiro
comentário dos posts não será publicado: reconecte e aceite a permissão de
comentários.". Esses avisos não bloqueiam nada; para tirá-los, clique em
"Reconectar" ao lado da conta e, no Instagram, aceite todas as permissões.
Se o aviso de métricas continuar depois de reconectar aceitando tudo, ou se
ele sumir e os relatórios continuarem sem números no dia seguinte, avise quem
cuida do sistema: a permissão de métricas depende de uma aprovação do app na
Meta (DEPLOY.md, seção 11.1), e a recusa da Meta não aparece na tela, só no
registro do sistema.

**Google Drive e OneDrive.** Em "Arquivos na nuvem", clique em "Conectar
Google Drive" ou "Conectar OneDrive" e autorize. Depois disso, a Biblioteca
desse cliente mostra "Escolher do Google Drive" ou "Escolher do OneDrive"
(veja a [seção 5](#5-biblioteca-e-arquivos-da-nuvem)). Se aparecer "Esta
conexão precisa ser refeita.", use "Reconectar".

**Página "Integrações" com a publicação automática desligada.** Lista as
conexões do Google Drive e do OneDrive de cada cliente, com "Conexões",
"Saudáveis" e "Precisam reconectar"; o nome do cliente leva aos "Arquivos na
nuvem" dele, onde se reconecta. Sem nenhuma conexão, a tela diz "Nenhuma nuvem
conectada" e "Ir para Clientes" leva à lista para conectar.

**Página "Integrações" com a publicação automática ligada.** Mostra a saúde de todas as contas conectadas:
"Saudáveis", "Precisam reconectar", "Token vence em" (quando o acesso vence) e
"Cota (24h)" (quantas publicações a conta usou nas últimas 24 horas, diante do
limite do próprio Instagram). Em cada conta, "Histórico de publicação"
(Proprietário, Administrador e Gestor) abre as últimas chamadas ao Instagram
daquela conta — a etapa, a tentativa, a data e se deu "ok" ou "falha" — para
entender um post que não saiu; "Fechar histórico" fecha a lista.

---

## 13. Avisos neste aparelho e instalar como app

**Avisos neste aparelho.** Além do e-mail, o sistema pode avisar no celular ou
no computador:

- na agência, quando um cliente decide um post que você acompanha e quando uma
  publicação no Instagram falha (o botão fica no fim do "Painel"). Ele aparece
  para o Gestor e o Criador ligados a algum cliente; para o Proprietário e o
  Administrador, só enquanto algum cliente estiver sem gestor;
- no portal, quando um post precisa da sua aprovação (só para o "Aprovador do
  cliente", em "Seu painel").

Em "Avisos neste aparelho", clique em "Ativar avisos" e permita quando o
navegador perguntar. "Desativar avisos" para de receber neste aparelho. O
aviso vale por aparelho: ative em cada celular ou computador que quiser.

**Instalar como app.** O sistema pode ficar na tela inicial como um aplicativo:

- **Android e computador (Chrome ou Edge):** abra o sistema e use o menu do
  navegador, opção *Instalar app* (ou *Adicionar à tela inicial*).
- **iPhone (Safari):** toque em *Compartilhar* e depois em *Adicionar à Tela
  de Início*. No iPhone, os avisos só funcionam abrindo o sistema por esse
  ícone.

---

## 14. Configurações da agência

"Configurações" (Proprietário e Administrador) tem quatro partes.

**"Dados e branding da agência".** "Nome da agência", "E-mail de suporte" e
"Cor primária". Aparecem no painel, nos e-mails e nos relatórios. Clique em
"Salvar dados da agência".

**"Usuários da agência".** Lista a equipe. "Mudar papel" troca o papel de uma
pessoa; "Desativar" bloqueia o acesso sem apagar o histórico, e "Ativar"
devolve. Se outra pessoa já tinha feito o mesmo (a página estava desatualizada),
nada muda e o aviso diz como a conta está.

**"Convites pendentes".** Para convidar alguém da equipe, preencha "Nome
(opcional)", "E-mail" e "Papel" e clique em "Enviar convite". Cada convite
pendente tem "Reenviar" e "Cancelar".

**"Saúde do sistema".** Mostra se o sistema está trabalhando por trás da tela:

- Aviso vermelho no topo "A publicação está suspensa: nenhum post sai pelo
  worker.": uma restauração do banco no servidor ainda não terminou. Nenhum
  post sai até quem cuida do servidor rodar o comando que o aviso mostra:
  avise-o.
- "Último batimento do worker": o worker é a parte que publica, renova os
  acessos e envia e-mails. Ele registra um batimento assim que sobe e depois
  a cada 5 minutos. Sem batimento há mais de 20 minutos, a tela mostra o
  aviso vermelho "O worker não bate há mais de 20 minutos."; logo depois de
  uma instalação, enquanto o primeiro batimento não chega, aparece o aviso
  âmbar "O worker ainda não registrou nenhum batimento.". Nos dois casos,
  avise quem cuida do servidor (o DEPLOY.md diz o que conferir).
- "Jobs falhados": as tarefas internas que deram erro, com o motivo. "Tentar
  de novo" põe a tarefa na fila outra vez.
- "Tokens vencendo": contas cujo acesso vence nos próximos 7 dias, com o
  atalho "Abrir saúde das integrações".
- "Backups do banco": as cópias diárias do banco dos últimos 14 dias, com
  "Baixar". Baixe uma cópia por semana e guarde fora do servidor.

O Proprietário também recebe por e-mail, no máximo uma vez a cada 12 horas
por assunto, os alertas de tarefas internas que falharam e de contas do
Instagram com o acesso vencendo em até 3 dias. Se um cliente citado no alerta
de contas vencendo for excluído definitivamente, esse alerta pode chegar de
novo antes das 12 horas, só com as contas que ficaram. O alerta de worker parado sai
quando o worker volta (é ele quem envia os e-mails): enquanto ele está parado,
quem denuncia é a "Saúde do sistema".

---

## 15. Dados do cliente (LGPD)

Na página do cliente, a seção "Dados do cliente (LGPD)":

- **"Exportar dados (.zip)"** (Proprietário, Administrador e Gestor): baixa um
  .zip com tudo o que o sistema guarda sobre o cliente (posts, aprovações,
  comentários, miniaturas das mídias, contas conectadas sem os tokens de
  acesso, pessoas e o registro de alterações). O arquivo inclui os comentários
  internos da equipe: revise antes de entregar ao cliente.
- **"Excluir definitivamente"** (só o Proprietário): apaga o cliente com
  posts, mídias, relatórios, contas e os usuários do portal que só pertencem a
  ele. Não pode ser desfeito. Digite o nome do cliente em "Digite o nome do
  cliente para confirmar" e confirme.

---

## 16. Portal do cliente

O portal é a área do cliente. Ele mostra só o que é do próprio cliente, com o
nome e as cores da agência.

**"Seu painel".** A primeira tela tem "O que precisa de você agora" (os posts
esperando a sua decisão), as "Próximas publicações" e os "Publicados no mês".
O "Aprovador do cliente" também encontra ali o botão "Avisos neste aparelho".

**"Aprovações".** "O que precisa da sua decisão": cada post aparece com as
mídias e a legenda. O "Aprovador do cliente" decide com "Aprovar",
"Solicitar ajustes" ou "Reprovar" e pode escrever o "Comentário da decisão";
"Aprovar todos" aprova de uma vez o que estiver pendente. O "Visualizador do
cliente" acompanha, sem decidir.

**"Calendário".** Os seus posts do mês, numa grade (no computador) ou numa
lista por dia (no celular), com a situação de cada um em palavras: "Aguardando
você", "Ajustes pedidos", "Aprovado", "Agendado", "Publicado" (e, quando for o
caso, "Reprovado", "Publicando", "Aguardando nova data" ou "Cancelado"). O post
publicado aparece no dia em que foi ao ar; os outros, no dia planejado. Use
"Mês anterior", "Próximo mês" e "Hoje" para navegar; tocar num post abre a
página dele. No topo, quando há posts esperando decisão, aparece quantos são
(por exemplo, 2 posts aguardando sua aprovação) e o botão "Decidir em
Aprovações" (o "Visualizador do cliente" vê "Ver em Aprovações"). Mês sem posts
mostra "Nenhum post neste mês". Os horários seguem o fuso do cliente, dito
abaixo do mês. O calendário só mostra; para decidir, use "Aprovações".

**Página do post.** Abrindo um post, você vê o conteúdo, as mídias e os
"Comentários", e pode comentar. Se o post aguarda a sua decisão, a tela diz
"Este post aguarda a sua decisão." e o botão "Decidir em Aprovações" leva até
a fila.

**"Relatórios".** "Como o perfil está indo": os números do perfil no período e
os relatórios mensais em PDF, guardados aqui a partir do dia 1 de cada mês
("Baixar PDF"). O "Aprovador do cliente" também recebe cada relatório por
e-mail; o "Visualizador do cliente" não recebe e-mail e o encontra só aqui.
Número que o Instagram não entregou aparece como "indisponível".

**Link do e-mail.** O aprovador também pode decidir sem entrar no portal,
direto pelo link do e-mail (veja a [seção 9](#9-aprovação-link-por-e-mail-fila-e-portal)).

**Ainda não disponível.** "Arquivos" e "Solicitações" aparecem no menu com a
marca "em breve" e ainda não abrem.

**Esqueceu a senha?** Na tela de entrada, use "Esqueci a senha" (veja a
[seção 1](#1-entrar-senha-e-convite)).

---

## 17. Quando algo dá errado

Toda mensagem de erro do sistema diz o que aconteceu e o que fazer. As mais
comuns:

| O que aparece | O que quer dizer | O que fazer |
|---|---|---|
| "Muitas tentativas em pouco tempo" | o sistema segurou as tentativas de entrar ou de pedir o link | espere alguns minutos e tente de novo |
| "Você não tem acesso a isto" | o seu papel não permite essa tela, ou o cliente não está entre os seus | peça a quem administra a agência (veja a [seção 2](#2-papéis-quem-vê-e-faz-o-quê)) |
| "Este link não está mais válido" | o link de aprovação foi revogado, venceu ou foi trocado por um novo | peça à agência um link novo |
| Uma mensagem que começa com "Sem conexão com o servidor" | a internet caiu no meio da ação e a tela não sabe se ela chegou | confira a conexão e atualize a página antes de repetir: a mensagem diz o que conferir |
| "Falhou" na publicação do post | o Instagram recusou ou não respondeu | leia a mensagem na seção "Publicação no Instagram" do post; corrija o que ela pede e use "Publicar de novo" ([seção 10](#10-publicação-no-instagram)). Com a publicação automática desligada, reagende o post pelo calendário e use "Marcar como publicado" depois de postar |
| Post aparece em "Atrasados" no "Painel" | a hora marcada passou e ninguém marcou o post como publicado | se ele já foi ao ar, abra o post e use "Marcar como publicado" com a hora certa; se não, reagende pelo calendário ([seção 10](#10-publicação-no-instagram)) |
| "Reconectar" numa conta do Instagram, ou "Esta conexão precisa ser refeita." | o acesso à conta venceu ou foi retirado | clique em "Reconectar" e autorize de novo ([seção 12](#12-integrações-instagram-google-drive-e-onedrive)) |
| "Métricas indisponíveis: reconecte e aceite a permissão de métricas." numa conta "Conectada" | a conta foi conectada sem a permissão de métricas; ela publica normalmente, mas os relatórios dela ficam vazios | clique em "Reconectar" e aceite todas as permissões no Instagram ([seção 12](#12-integrações-instagram-google-drive-e-onedrive)) |
| "O post foi reagendado automaticamente para" e uma data | a conta chegou ao limite de 50 publicações em 24 horas | nada: ele sai na nova data ([seção 10](#10-publicação-no-instagram)) |
| "indisponível" no lugar de um número | o Instagram não entregou esse dado | nada a fazer; o número aparece quando o Instagram o entregar |
| "Resolva antes de enviar para aprovação" | falta algo no post (mídia, conta, data no passado) | corrija os pontos listados logo abaixo e envie de novo |

Se o problema continuar, avise quem cuida do servidor: o DEPLOY.md tem a
lista de conferências e a solução dos problemas mais comuns.
