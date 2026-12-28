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
17. [Galerias de fotos](#17-galerias-de-fotos)
18. [Quando algo dá errado](#18-quando-algo-dá-errado)
19. [Comercial: orçamentos, contratos e assinatura](#19-comercial-orçamentos-contratos-e-assinatura)
20. [Financeiro: a receber, a pagar, cobrança e notas](#20-financeiro-a-receber-a-pagar-cobrança-e-notas)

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
| Galerias: ver, criar, enviar fotos e editadas, mudar os dados e a marca d'água | sim | sim | sim | sim | — | — |
| Galerias: publicar, pessoas e links, PIN, reabrir a seleção, registrar escolha, encerrar, reativar e excluir | sim | sim | sim | — | — | — |
| Galerias: "Liberar download" (o pago das extras vem do recebimento em Financeiro) | sim | sim | sim | — | — | — |
| Galerias no portal ("Fotos"): escolher e enviar a escolha | — | — | — | — | sim | — |
| Galerias no portal ("Fotos"): sugerir fotos para quem decide | — | — | — | — | — | sim |
| Galerias no portal ("Fotos"): pedir ajuste numa foto | — | — | — | — | sim | sim |
| Comercial: ver orçamentos, contratos, contatos e catálogo | sim | sim | sim | — | — | — |
| Comercial: fazer e enviar orçamentos e contratos, cuidar de contatos e links | sim | sim | sim | — | — | — |
| Comercial: catálogo, Configurações › Comercial, converter contato em cliente, "Registrar aceite informado" | sim | sim | — | — | — | — |
| "Assinar pela RecJota" (só quem está cadastrado como representante) | sim | sim | — | — | — | — |
| Comercial no portal ("Contratos"): ver, aceitar e assinar | — | — | — | — | sim | — |
| Financeiro inteiro: "Resumo", "A pagar", "Fee mensal", "Fluxo", "Margem", "Notas", "Exportar" | sim | sim | — | — | — | — |
| Financeiro: "A receber" e "Cobrar" (o Gestor, só dos clientes a que tem acesso) | sim | sim | sim | — | — | — |
| Financeiro: lançar, "Registrar recebimento", "Estornar", criar e mudar o fee, registrar nota | sim | sim | — | — | — | — |
| Financeiro: trocar a chave Pix, o imposto e os lembretes | sim | — | — | — | — | — |
| Financeiro no portal ("Pagamentos"): ver, pagar com Pix e "Já paguei, avisar a RecJota" | — | — | — | — | sim | — |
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
cujo acesso vai vencer. O bloco "Galerias pedindo ação" junta as galerias de
fotos ([seção 17](#17-galerias-de-fotos)) em "Escolha recebida: falta entregar",
"Paradas há 7 dias ou mais" e "Prazo de escolha nos próximos 3 dias"; sem
nenhuma, ele diz "Nenhuma galeria pedindo ação hoje." e oferece "Ver galerias".
Para quem abre o Comercial ([seção 19](#19-comercial-orçamentos-contratos-e-assinatura)),
o bloco "Comercial" mostra o que pede ação: "Aguardando aceite", "Vencem em 3
dias", "Aguardando assinatura", "Falta a sua assinatura" e "Aceitos sem
contrato", até cinco em cada grupo, com "Ver todos (N)" quando há mais. Sem nada
pendente, o bloco não aparece.
Para o Proprietário e o Administrador, o bloco "Financeiro hoje" ("Vencem hoje e
cobranças vencidas") lista "Vencem hoje" e "Cobranças vencidas", com o atalho para
"A receber" ([seção 20](#20-financeiro-a-receber-a-pagar-cobrança-e-notas)). Sem nada
vencendo nem vencido, o bloco não aparece.
No fim da tela fica o botão "Avisos neste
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
   - No "CNPJ ou CPF (opcional)", digite o CNPJ: quase todo cliente é empresa.
     Para médico sem empresa, use o CPF. Pode colar com ou sem pontuação; ao sair
     do campo, a pontuação entra sozinha. O CNPJ novo, com letras, também vale (o
     celular abre o teclado de letras).
   - Número que não fecha volta com o erro embaixo do campo, dizendo o que
     conferir (por exemplo, "O CNPJ tem 14 caracteres e o CPF tem 11"). O
     documento cadastrado vai para o orçamento e o contrato do cliente; o envio
     do orçamento não exige o documento.
3. Escolha o "Fuso horário" do cliente: as datas que ele vê no portal e no
   e-mail seguem esse fuso.
4. Escolha a "Situação": "Ativo", "Pausado" ou "Encerrado".
5. Clique em "Cadastrar cliente" ("Cancelar" volta sem salvar).

**Editar.** Na página do cliente, "Editar cliente" abre os dados (mude o que
precisar e clique em "Salvar dados do cliente"), a "Logo" ("Enviar logo",
"Remover logo") e a "Configuração de aprovação". Um documento antigo que não
fecha como CNPJ nem como CPF (de antes desta versão) não impede salvar os outros
dados: ele só é conferido quando você o troca.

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

**Paciente na imagem.** Cada foto ou vídeo diz se aparece paciente. Na grade,
o selo "Paciente" marca as mídias com paciente e, em cliente da área médica, o
selo "Sem classificação" marca as que ainda não foram classificadas. O filtro
"Paciente" separa "Sem classificação", "Com paciente" e "Sem autorização
válida". No detalhe da mídia, "Paciente na imagem" tem três escolhas: "Não
aparece paciente", "Aparece sem identificação" e "Aparece e pode ser
reconhecido"; clique em "Salvar marcação". Quem envia arquivos pode marcar que
aparece paciente; tirar a marcação, ou passar de "Aparece e pode ser
reconhecido" para "Aparece sem identificação", fica com quem cuida das
autorizações de imagem. Se a mudança deixa a mídia sem autorização válida, os
posts ainda não publicados com ela voltam para rascunho. Em "Autorizações
ligadas" aparecem os termos da mídia, e "Ligar autorização" liga um termo do
cliente (passo a passo na [seção 21](#21-publicidade-médica-conferência-cfm-e-autorizações-de-imagem)).

**Galerias.** As fotos de uma sessão para o cliente escolher e baixar ficam em
"Galerias", com passo a passo próprio na [seção 17](#17-galerias-de-fotos). As
fotos enviadas por uma galeria entram também na Biblioteca do cliente; uma foto
que está numa galeria não pode ser excluída da Biblioteca enquanto não sair da
galeria.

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

"Configurações" (Proprietário e Administrador) tem sete partes.

**"Dados e branding da agência".** "Nome da agência", "E-mail de suporte" e
"Cor primária". Aparecem no painel, nos e-mails e nos relatórios. Clique em
"Salvar dados da agência".

**"Galerias".** A marca d'água das galerias novas ([seção 17](#17-galerias-de-fotos)).
Em "Logo da marca d'água", "Enviar logo" guarda o logo usado quando a marca é
"Logo da agência" (PNG ou WebP, de preferência com fundo transparente; depois
aparece "Trocar logo"). Em "Marca d'água padrão" ficam os mesmos campos da
marca de cada galeria; clique em "Salvar marca d'água padrão". Ela vale para as
galerias criadas daqui em diante; cada galeria pode mudar a sua.

Ainda em "Galerias": os pacotes de fotos ficam em Comercial › Catálogo. Em
"Fotos extras", o "Vencimento da cobrança" diz em quantos dias depois da
escolha vence a cobrança das fotos extras (o padrão é 7; a cobrança vai para
Financeiro › A receber); clique em "Salvar vencimento". Em "Tempo de guarda",
escolha por quanto tempo guardar as fotos que não foram entregues e as
entregues ao cliente, contado do encerramento da galeria ("Até eu excluir", 3,
6, 12 ou 24 meses). O padrão é "Até eu excluir": nada sai do servidor sem você
apagar. Ao trocar, a tela mostra quantas galerias encerradas entram na fila e
quando saem as primeiras fotos (nunca antes de 15 dias; você recebe avisos 15
dias e 1 dia antes). Marque "Entendi que as fotos apagadas não voltam." e
clique em "Salvar tempo de guarda". Só o proprietário e o admin mudam o tempo
de guarda; os demais veem a regra só para ler. A lista "Apagam nos próximos 30
dias" mostra as galerias que vão perder fotos e leva a cada uma.

**"Comercial".** O cartão "Comercial" leva aos dados da contratada, à
numeração e às condições padrão dos orçamentos (veja a
[seção 19](#19-comercial-orçamentos-contratos-e-assinatura)). O Gestor também
abre essa tela, só para ler.

**"Financeiro".** "Contas, categorias, chave Pix, imposto e lembretes de
cobrança.": o botão "Abrir configurações do financeiro" leva à tela
"Configurações do financeiro" (veja a
[seção 20](#20-financeiro-a-receber-a-pagar-cobrança-e-notas)).

**"Usuários da agência".** Lista a equipe. "Mudar papel" troca o papel de uma
pessoa; se a troca tira módulos que tinham sido escolhidos para ela, o aviso diz
quantos ficam e traz "Revisar módulos", que abre o acesso dela. "Desativar" bloqueia o acesso sem apagar o histórico, e "Ativar"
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
- "Galerias": as prévias com marca d'água que esperam há mais de 15 minutos
  (por exemplo, "Prévias aguardando há mais de 15 min: 2") e os arquivos .zip
  guardados. Se o número de prévias não baixar, abra "Jobs falhados": a prévia
  que deu erro aparece lá e volta com "Tentar de novo"; sem nada lá, avise
  quem cuida do servidor.
- "Documentos comerciais": os PDFs de orçamento e de contrato que deram erro
  ("PDFs com falha") ou que esperam há mais de 10 minutos, e quando rodaram o
  vencimento dos orçamentos e os lembretes do comercial. "Gerar PDF de novo"
  põe esses PDFs na fila outra vez; se voltarem a falhar, avise quem cuida do
  servidor.
- "Rotina do financeiro": quando rodou a rotina que gera as parcelas do fee
  mensal, avisa reajustes e confere os recebimentos (todo dia de madrugada;
  antes da primeira vez, "ainda não rodou neste servidor"). Mais de um dia sem
  rodar vira atenção: os fees do mês e os lembretes podem não ter saído; avise
  quem cuida do servidor. "Conferência do financeiro" só aparece quando a
  conferência achou algo (a linha começa com "Inconsistência no financeiro"): nada é corrigido
  sozinho; confira os títulos citados e avise quem cuida do servidor.
- "Espaço em disco": quanto do disco do servidor está usado. Fica amarelo a
  partir de 80% e vermelho a partir de 90%, com o aviso "O disco do servidor
  está 92% cheio." (o número muda). Com o disco cheio, envios de fotos, prévias,
  arquivos .zip e backups falham: avise quem cuida do servidor (o DEPLOY.md diz
  o que apagar).

O Proprietário também recebe por e-mail, no máximo uma vez a cada 12 horas
por assunto, os alertas de tarefas internas que falharam e de contas do
Instagram com o acesso vencendo em até 3 dias, e o de disco do servidor a
partir de 90% cheio. Se um cliente citado no alerta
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
  cliente para confirmar" e confirme. Se o cliente tem contrato assinado, a
  tela avisa, por exemplo, "Este cliente tem 2 contratos assinados. A exclusão
  apaga também os contratos e as evidências de assinatura. Baixe os PDFs
  assinados antes, em Comercial → Contratos.", e só exclui com a caixa "Já
  baixei os PDFs assinados (ou não preciso deles) e entendo que os contratos e
  as evidências de assinatura serão apagados." marcada.
  Se o cliente já tem recebimento ou nota fiscal registrada no Financeiro, a
  tela avisa "Os recebimentos e as notas fiscais deste cliente ficam guardados
  sem o nome por 5 anos, por obrigação fiscal. O resto do financeiro dele será
  apagado.": esses títulos continuam no Financeiro como "Cliente excluído" e
  não mudam mais.

---

## 16. Portal do cliente

O portal é a área do cliente. Ele mostra só o que é do próprio cliente, com o
nome e as cores da agência.

**"Seu painel".** A primeira tela tem "O que precisa de você agora" (os posts
esperando a sua decisão), as "Próximas publicações" e os "Publicados no mês".
O "Aprovador do cliente" também encontra ali o botão "Avisos neste aparelho".
Quando há galeria de fotos esperando escolha, aparece o cartão "Fotos esperando
sua escolha" (para o "Visualizador do cliente", "Fotos esperando a escolha"),
com até três galerias e o caminho "Ver todas em Fotos".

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

**"Fotos".** "Suas galerias de fotos e vídeos": as galerias que a agência
publicou para o cliente, cada uma com a situação ("Aguardando escolha",
"Escolha enviada", "Fotos liberadas" ou "Encerrada") e, quando houver, o prazo
para escolher. Abrir uma galeria mostra as mesmas telas de quem recebe o link
([seção 17](#17-galerias-de-fotos)), sem precisar de link nem de PIN. O
"Aprovador do cliente" escolhe as fotos e envia a escolha; o "Visualizador do
cliente" sugere fotos e pede ajustes, e quem decide vê as sugestões dele. Galeria
com fotos de paciente só aparece para o "Aprovador do cliente". Sem galeria
publicada, a tela diz "Nenhuma galeria ainda". Uma galeria que saiu do ar ou
que não é deste perfil mostra "Galeria não disponível", com o botão "Ver suas
galerias".

**"Contratos".** Só para o "Aprovador do cliente": "Orçamentos e contratos com
a RecJota", nas abas "Orçamentos" e "Contratos", cada um com a situação em
palavras ("Aguardando sua resposta", "Aceito", "Aguardando sua assinatura",
"Aguardando a RecJota", "Assinado"…). "Ver orçamento" abre o documento com
"Aceitar orçamento" e "Ver contrato" abre o contrato com a assinatura; o código
de 6 números vai para o e-mail da conta e vale 10 minutos. Os PDFs e o
comprovante ficam ali para baixar. No computador, "Contratos" fica no menu de
cima; no celular, fora da barra de baixo: chegue pelo cartão "Orçamento ou
contrato aguardando você" do "Seu painel" ("Ver todos em Contratos") ou pelo
link "Ver orçamentos e contratos". Sem nada enviado ainda, a tela diz "Nenhum
orçamento ou contrato ainda".

**"Pagamentos".** Só para o "Aprovador do cliente": "Suas cobranças com o Pix
pronto, os pagamentos confirmados e as notas fiscais", nas abas "Em aberto",
"Pagos" (os dos últimos 12 meses) e "Notas fiscais", cada uma com a contagem.
Em cada cobrança em aberto, "Pagar com Pix" abre o detalhe com o código ("Copiar
código Pix" e "Ver QR Code") e, se houver, o boleto. Depois de pagar, "Já paguei,
avisar a RecJota" abre um recado opcional e "Avisar que paguei" manda o aviso: a
agência confere e registra o pagamento (o aviso não confirma sozinho). Em
"Notas fiscais", "Baixar PDF" baixa a nota. No computador, "Pagamentos" fica no
menu de cima; no celular, chegue pelo cartão "Você tem 1 pagamento em aberto"
do "Seu painel" ("Ver pagamentos") ou pelo link "Ver pagamentos e notas
fiscais". O "Visualizador do cliente" não vê pagamentos.

**Cobrança por link.** A agência também pode mandar a cobrança por um link que
abre sem senha: a página mostra o valor, "Pagar com Pix", o boleto (quando há),
"Já paguei, avisar a RecJota" e "Falar no WhatsApp". Depois de pago, o mesmo
link mostra "Pagamento confirmado" e, quando a agência já registrou, "Baixar
nota fiscal (PDF)". O link vale até 60 dias depois do vencimento.

**Link do e-mail.** O aprovador também pode decidir sem entrar no portal,
direto pelo link do e-mail (veja a [seção 9](#9-aprovação-link-por-e-mail-fila-e-portal)).

**Esqueceu a senha?** Na tela de entrada, use "Esqueci a senha" (veja a
[seção 1](#1-entrar-senha-e-convite)).

---

## 17. Galerias de fotos

Em "Galerias" a agência entrega as fotos de uma sessão. O cliente vê as prévias
com marca d'água, escolhe as fotos pelo link que recebeu (sem criar conta) e,
depois da edição, baixa as fotos em alta. Também dá para só entregar, sem
escolha. Quem pode fazer o quê está na tabela da [seção 2](#2-papéis-quem-vê-e-faz-o-quê):
o "Criador de conteúdo" monta a galeria (fotos, editadas, marca d'água), mas
não publica nem manda o link ("Peça a um gestor para publicar e enviar o link.")
e não libera o download ("Peça a um gestor para liberar o download.").

**Onde fica.** "Galerias" no menu da agência lista as galerias, com os filtros
"Cliente" e "Situação" ("Rascunho", "Aguardando escolha", "Escolha enviada",
"Entregue", "Encerrada" ou "Link expirado") e o botão "Filtrar". A página do
cliente tem a seção "Galerias", com "Nova galeria" e "Ver todas". No "Painel",
o bloco "Galerias pedindo ação" mostra o que espera a agência
([seção 3](#3-painel-da-agência)). A página de cada galeria tem as abas
"Fotos", "Pessoas", "Escolha", "Entrega", "Atividade" e "Configurações".

**Criar uma galeria.**

1. Clique em "Nova galeria" (na lista ou na página do cliente).
2. Escolha o modo: "Seleção e entrega" (o cliente escolhe; depois a agência
   entrega as editadas) ou "Só entrega" (as fotos já vão liberadas para baixar,
   sem escolha). O modo só muda enquanto a galeria é rascunho.
3. Preencha o "Título" e, se quiser, a "Data da sessão (opcional)".
4. No modo "Seleção e entrega", escolha o "Pacote": o combinado do contrato
   assinado do cliente (por exemplo, "Combinado do contrato: 25 fotos, R$ 40,00
   a extra", que já vem escolhido), um pacote de fotos do catálogo
   ([seção 19](#19-comercial-orçamentos-contratos-e-assinatura)) ou
   "Personalizado". Escolher um pacote preenche "Fotos incluídas no pacote"
   (vazio = sem limite), liga "Permitir fotos extras" e põe o "Preço da foto
   extra (R$)"; a tela confirma com "Pacote aplicado. Confira os campos
   abaixo." e tudo continua editável. Sem pacote no catálogo, a tela diz
   "Nenhum pacote cadastrado. Preencha os campos abaixo ou cadastre pacotes em
   Comercial › Catálogo." A galeria guarda uma cópia do nome e do valor do
   pacote: mudar ou arquivar o pacote no catálogo depois não muda a galeria.
5. Confira o "Prazo para escolher" e "Disponível até" (depois desse dia a
   galeria sai do ar sozinha); os dois já vêm preenchidos e seguem o fuso do
   cliente. "Quando o prazo vencer, o link para de abrir. As fotos continuam
   guardadas e você pode prorrogar o prazo." Marque "Tem fotos de paciente"
   quando for o caso. Em "Mais opções" fica o "Recado para o cliente
   (opcional)", que aparece no topo da galeria.
6. Clique em "Criar galeria".

Galeria com fotos de paciente exige PIN e validade de no máximo 90 dias, e não
aparece para o "Visualizador do cliente" no portal: foto de paciente é dado de
saúde (LGPD).

**Fotos.** Na aba "Fotos", use "Enviar fotos" ou "Adicionar da biblioteca"
(marque as fotos e clique em "Adicionar à galeria"). As fotos enviadas também
ficam na Biblioteca do cliente. As prévias com a marca d'água ficam prontas em
poucos minutos: enquanto isso a foto mostra "Preparando a prévia…" e a página
se atualiza sozinha. Em cada foto: "☆ Destacar" marca a foto como destaque (os
destaques ajudam o cliente a começar); o botão passa a "★ Destaque", e tocar de
novo desfaz. "Tirar da galeria" tira a foto (ela continua na Biblioteca). Uma
foto com "Falhou ao preparar" tem o arquivo com problema: tire-a da galeria e
envie de novo. As fotos são numeradas na ordem da galeria, e o cliente vê os
mesmos números.

**Pessoas.** Cada pessoa que vai ver as fotos ganha o próprio link: assim fica
registrado quem escolheu o quê. Na aba "Pessoas", dê o nome, escolha "Decide e
envia a escolha" ou "Só sugere e comenta", preencha, se tiver, "E-mail
(opcional)" e "WhatsApp (opcional)" e clique em "Adicionar pessoa". A galeria
precisa de pelo menos uma pessoa que decide. Os aprovadores do cliente com
acesso ao portal entram sozinhos, sem link (veja "Fotos" na
[seção 16](#16-portal-do-cliente)).

**PIN.** O PIN fica na aba "Configurações", em "Acesso" (a aba "Pessoas" leva
até lá por "Mudar em Configurações › Acesso"). "Proteger com PIN" gera um PIN
de 6 números; "Ver PIN" e "Copiar PIN" mostram e copiam. Mande o PIN numa
mensagem separada do link. "Gerar outro PIN" troca o PIN (quem já tinha entrado
vai precisar do novo) e "Desligar PIN" deixa entrar só com o link. Depois de
10 PINs errados o link da pessoa fica com "Link bloqueado": use "Desbloquear"
na aba "Pessoas".

**Publicar e mandar o link.**

1. Com fotos, prévias prontas e alguém que decide, clique em "Publicar galeria".
   Marque "Enviar convite por e-mail a quem tem e-mail" para mandar os links
   por e-mail na hora.
2. Para cada pessoa, na aba "Pessoas": "Copiar link" (mande só para aquela
   pessoa), "Enviar por e-mail" ou "Enviar pelo WhatsApp" (abre o WhatsApp com a
   mensagem pronta).

"Gerar link novo" troca o link da pessoa: o anterior deixa de valer na hora.
"Desativar link" corta o acesso daquela pessoa, e "Remover" tira a pessoa da
galeria (as escolhas e os pedidos dela continuam com o nome).

**Acompanhar e receber a escolha.** A aba "Atividade" lista cada pessoa com o
papel, quando abriu o link (ou que ainda não abriu), as sugestões e os pedidos
de ajuste; "Lembrar pelo WhatsApp" manda de novo o link de quem precisa de um
empurrão. Logo abaixo, o "Histórico" mostra quem abriu, escolheu, pediu ajuste
ou baixou fotos. Quando a escolha chega,
a aba "Escolha" mostra quem enviou, quando, quantas fotos (incluídas e extras,
com o valor das extras) e oferece:

- "Copiar nomes para o Lightroom": copia os nomes dos arquivos escolhidos. No
  Lightroom, use *Biblioteca › Filtro › Texto › Nome do arquivo › Contém* e
  cole.
- "Baixar CSV": a lista das fotos escolhidas em planilha.
- "Ver comprovante": quem enviou, quando, por onde e quais fotos, com um código
  que não muda depois de enviado; "Imprimir ou salvar em PDF" guarda uma cópia.
- Fotos extras: a escolha com extras já vira um título a receber no Financeiro
  (categoria "Fotos extras"), com o vencimento escolhido em Configurações ›
  Galerias. A aba mostra a situação da cobrança e "Ver no financeiro" (para quem
  vê o Financeiro). O pagamento é registrado no Financeiro, nunca na galeria.
  No título, o Financeiro mostra de qual galeria e rodada a cobrança veio, com
  "Abrir galeria" para quem pode ver a galeria.
  Escolha antiga com extras e sem cobrança mostra "Lançar cobrança no
  financeiro".
- "Reabrir seleção": o cliente volta a poder mudar a escolha. Escreva o "Motivo
  (o cliente vai ver)" e, se quiser, um "Novo prazo para escolher (opcional)",
  e clique em "Reabrir seleção". O comprovante anterior fica em "Rodadas
  anteriores".
- "Registrar escolha pela agência": quando o cliente mandou a lista por
  mensagem. Cole os números ou os nomes em "Fotos escolhidas (números ou
  nomes)", escreva o "Motivo do registro" e clique em "Registrar escolha".

Os pedidos de ajuste do cliente aparecem em "Ajustes pedidos": "Responder" e
"Enviar resposta" (o cliente vê a resposta junto da foto); "Ajuste feito" marca
o pedido como resolvido e "Marcar como pendente" volta atrás.

**Entregar.** Na aba "Entrega":

1. "Enviar fotos editadas": mande as editadas com o mesmo nome da foto
   original, e elas se juntam sozinhas. A que não achar par aparece logo abaixo
   para você escolher a foto. Em cada foto há "Trocar arquivo" e "Tirar
   editada"; foto sem editada é baixada na versão original.
2. Vídeo maior que 100 MB vai por link (Google Drive, WeTransfer…): preencha
   o "Link do arquivo final" (começando com https://) e clique em "Salvar
   link".
3. "Liberar download": escolha "As escolhidas", "Todas as fotos da galeria" ou
   "Escolher quais". Se as extras ainda não foram pagas no Financeiro, a
   liberação pede o "Motivo para liberar sem esperar o pagamento (fica
   registrado)" e o botão vira "Liberar sem esperar o pagamento". Cada pessoa da
   galeria que tem e-mail recebe o aviso.
4. "Preparar .zip" junta as fotos liberadas num arquivo para baixar no
   computador (fica disponível por 7 dias); quando estiver pronto, aparece
   "Baixar .zip". "Preparar de novo" monta outra vez.

**Prazo vencido = link expirado.** Quando o "Prazo para escolher" passa sem a
escolha enviada, o link de cada pessoa e a galeria no portal deixam de abrir;
nada é apagado (as fotos, as escolhas feitas até ali e os links continuam
guardados). O cabeçalho da galeria mostra, por exemplo, "Link expirado — prazo
vencido em sex., 15/01, 18:00", com duas saídas:

- "Prorrogar prazo": escolha o "Novo prazo para escolher" (no fuso do cliente;
  precisa ser depois de agora e antes de "Disponível até"), deixe marcado
  "Avisar por e-mail quem decide" para mandar o novo prazo por e-mail e clique
  em "Prorrogar prazo". O mesmo link volta a abrir, e o aviso no topo da
  página diz o novo prazo, que o link voltou a abrir e quem foi avisado por
  e-mail. Se "Disponível até" vier antes do novo prazo, mude "Disponível até"
  em Configurações › Acesso e prorrogue de novo.
- "Registrar escolha pela agência": quando o cliente mandou a lista por
  mensagem (veja **Acompanhar e receber a escolha**).

Se a agência já tinha liberado fotos para baixar, o prazo vencido só trava a
escolha: as fotos liberadas continuam baixando pelo mesmo link até "Disponível
até".

**Configurações da galeria.** Na aba "Configurações":

- "Dados da galeria": os mesmos campos da criação; clique em "Salvar
  configurações". Acima do formulário aparece o pacote que a galeria guardou,
  com o valor. Depois que a escolha é enviada, o pacote não muda mais.
- "Acesso": o PIN (veja acima).
- "Marca d'água": "Tipo" ("Texto" ou "Logo da agência"), "Texto",
  "Opacidade", "Tamanho" ("Pequeno", "Médio" ou "Grande") e "Marcar também as
  miniaturas da grade". A prévia mostra a marca numa foto desta galeria antes
  de salvar. "Salvar marca d'água" refaz as prévias em poucos minutos; enquanto
  isso, o cliente vê as anteriores. A marca d'água dificulta, mas não impede
  prints: a proteção de verdade é que o arquivo em alta só sai depois da
  liberação. O logo e a marca padrão das galerias novas ficam em Configurações
  da agência ([seção 14](#14-configurações-da-agência)).
- "Encerrar galeria": o link e o portal passam a mostrar que ela não está mais
  disponível. "Reativar galeria" devolve (se a data de "Disponível até" já
  passou, escolha uma nova).
- "Tempo de guarda": mostra até quando as fotos desta galeria ficam no
  servidor: a data em que saem as fotos não entregues e a das entregues, ou
  que ficam até você excluir. O proprietário e o admin veem "Guardar até
  eu excluir" (nada desta galeria sai sozinho; clique de novo em "Desligar
  Guardar até eu excluir" para voltar ao tempo de guarda) e, com a galeria
  encerrada, "Apagar fotos agora": escolha o que apagar, digite o título e
  clique em "Apagar fotos". Apagar não tem volta; a escolha e o comprovante
  continuam aqui, e as fotos usadas em post ficam na Biblioteca. Depois,
  a galeria avisa no topo que as fotos foram apagadas e a grade da aba "Fotos"
  mostra "Arquivo apagado" no lugar da prévia.
- "Excluir galeria": só para galeria em rascunho ou encerrada. Digite o título
  da galeria para confirmar. Excluir apaga as prévias, os links, as escolhas e
  o comprovante; as fotos continuam na Biblioteca do cliente. O proprietário e
  o admin também podem marcar "Apagar também da biblioteca as fotos que não
  estão em post" para tirar as fotos do servidor junto.

**O que o cliente vê pelo link.**

1. A tela "Suas fotos" mostra o nome da agência e o botão "Ver as fotos". Com
   PIN, a tela pede "Digite o PIN" e "Entrar"; o PIN errado diz quantas
   tentativas restam antes de uma pausa.
2. A grade tem os filtros "Todas", "Destaques", "Escolhidas" e "Não
   escolhidas" (quem decide também vê "Sugeridas"). O topo mostra quantas fotos
   o pacote inclui, quantas já foram escolhidas e o prazo. Quando a galeria
   veio de um pacote, uma faixa diz o nome do pacote, quantas fotos ele inclui e
   quanto custa cada foto extra (por exemplo, Seu pacote Essencial inclui 25
   fotos. Cada foto extra custa R$ 60,00.); o valor total do pacote nunca
   aparece para o cliente.
3. Quem decide toca no coração da foto para incluí-la na escolha; quem só
   sugere toca para sugerir, e quem decide vê as sugestões. Tocar na foto abre
   a foto grande, com as setas para a anterior e a próxima, o X para fechar e
   o botão "Incluir" (ou "Na escolha") para quem decide, "Sugerir" (ou
   "Sugerida") para quem sugere.
4. Quando a escolha passa do pacote e a galeria aceita extras, aparece "Foto
   extra" com o preço, e os botões "Incluir como extra" e "Agora não".
5. "Pedir ajuste" numa foto: os atalhos "Clarear", "Retocar pele", "Cortar",
   "Endireitar" e "Trocar por outra parecida", ou "Outro pedido…" com texto
   livre; depois, "Enviar pedido". A resposta da agência aparece junto da foto.
6. "Enviar minha escolha" abre "Revise sua escolha", com as fotos, as extras e
   o total (com extras, é preciso marcar que está de acordo). O segundo "Enviar
   minha escolha" confirma; "Voltar e ajustar" volta à grade. Depois de
   enviada, a escolha fica travada: para mudar, o cliente fala com a agência,
   que pode reabrir a seleção.
7. Quando a agência libera o download, a tela diz "Suas fotos estão
   liberadas." (no modo "Só entrega", desde o começo) e o filtro "Liberadas"
   aparece. Cada foto tem "Baixar"; "Baixar todas" pede o arquivo .zip, que
   aparece ali com "Baixar o arquivo .zip" quando fica pronto (e chega por
   e-mail a quem tem e-mail). Se falhar, "Tentar de novo". No celular, baixe
   foto por foto: no iPhone a foto vai para *Arquivos*; abra e toque em
   *Compartilhar › Salvar imagem*. O .zip funciona melhor no computador.
   Vídeo que a agência entrega pelo link do arquivo original baixa pelo
   "Baixar" do próprio vídeo e não entra no .zip (a tela avisa).

**Quando o link não abre.** O cliente vê uma destas telas, cada uma dizendo o
que fazer: "Galeria não encontrada" (o link chegou cortado: confira se ele veio
inteiro na mensagem ou mande de novo), "Este link não vale mais" (o link foi
trocado ou desativado: mande o link novo), "Link bloqueado" (10 PINs errados:
use "Desbloquear" na aba "Pessoas"), "Este link expirou" (o prazo para
escolher venceu: a tela mostra a data, diz que as fotos continuam guardadas e
traz o botão para falar com a agência; use "Prorrogar prazo") ou "Galeria
encerrada" (encerrada ou passou de "Disponível até": use "Reativar galeria" se
for o caso). No portal, o cartão da galeria com o prazo vencido diz, por
exemplo, "Prazo encerrado em 15/01 · Fale com a Agência Demo".

---

## 18. Quando algo dá errado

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
| Foto da galeria parada em "Preparando a prévia…" | a prévia com a marca d'água não ficou pronta | espere alguns minutos (a página se atualiza sozinha); a prévia que deu erro volta sozinha na hora seguinte. Para não esperar, o Proprietário ou o Administrador abre "Saúde do sistema": a prévia aparece em "Jobs falhados" e volta com "Tentar de novo". Se continuar parada, avise quem cuida do servidor ([seção 14](#14-configurações-da-agência)) |
| "Falhou ao preparar" numa foto da galeria | o arquivo da foto parece corrompido | tire a foto da galeria e envie de novo ([seção 17](#17-galerias-de-fotos)) |
| "Peça a um gestor para publicar e enviar o link." | o "Criador de conteúdo" monta a galeria, mas não publica nem manda o link | avise um gestor |
| O cliente vê "Este link não vale mais" | o link dele foi trocado ("Gerar link novo") ou desativado | mande o link atual pela aba "Pessoas" da galeria |
| O cliente vê "Link bloqueado" | houve 10 PINs errados nesse link | use "Desbloquear" na aba "Pessoas" e mande o PIN de novo, numa mensagem separada do link |
| O cliente vê "Galeria encerrada" | a galeria foi encerrada ou passou da data de "Disponível até" | se ainda for preciso, use "Reativar galeria" na aba "Configurações" da galeria, com uma nova data |
| "O que falta para enviar" ao revisar um orçamento ou contrato | falta algo que o orçamento ou o contrato precisa ter (itens, prazos, plano que feche o total, dados da contratada…) | toque em cada pendência: ela leva ao campo. Se for o CNPJ, o Proprietário ou o Administrador preenche em Configurações › Comercial ([seção 19](#19-comercial-orçamentos-contratos-e-assinatura)) |
| "Outra pessoa salvou este orçamento enquanto você editava." | duas pessoas mexeram no mesmo rascunho | recarregue a página e refaça a sua mudança |
| O cliente diz que o código de 6 números não chegou | o e-mail caiu no spam ou atrasou | peça para conferir o spam e tocar em "Enviar outro código" depois de 1 minuto. Se ele só usa WhatsApp, registre o aceite com "Registrar aceite informado" |
| O cliente vê "Código incorreto" ou "Este código foi bloqueado depois de 5 tentativas" | o código digitado não é o último que chegou | ele toca em "Enviar outro código" e usa o último e-mail |
| O cliente vê "Este orçamento venceu" ou "Este orçamento foi atualizado" | passou a validade ou a agência mandou uma versão nova | ele usa "Pedir versão atualizada" (ou "Pedir o link novo"); a agência cria uma versão nova e envia |
| "Ainda falta a assinatura da RecJota." | o contratante tentou assinar antes da RecJota | o representante da RecJota usa "Assinar pela RecJota" no contrato; depois o link vai sozinho para o contratante |
| "Gerar PDF de novo" na página do orçamento ou do contrato | o PDF não saiu (o gerador falhou) | toque em "Gerar PDF de novo"; se repetir, avise quem cuida do servidor (a linha "Documentos comerciais" da Saúde mostra quantos) |
| "O servidor está sem espaço para montar o arquivo agora" ao baixar o .zip | o disco do servidor está cheio | o cliente baixa as fotos uma a uma; avise quem cuida do servidor (veja "Espaço em disco" na [seção 14](#14-configurações-da-agência)) |
| O cliente vê "Cobrança não encontrada" | o link chegou cortado (às vezes o WhatsApp corta o fim) | mande o link de novo pela folha "Cobrar" do título ("Copiar link") ([seção 20](#20-financeiro-a-receber-a-pagar-cobrança-e-notas)) |
| O cliente vê "Este link não vale mais" numa cobrança | o link foi revogado ou passou de 60 dias depois do vencimento | gere um link novo com "Copiar link" na folha "Cobrar" |
| "O Pix desta cobrança não está disponível agora" | a chave Pix das cobranças ainda não foi cadastrada | o Proprietário cadastra em Financeiro › "Configurações" › "Chave Pix" |
| "Este cliente não tem e-mail de cobrança" ao enviar por e-mail | falta o contato de cobrança do cliente | use "Editar contato de cobrança" e preencha o "E-mail de cobrança" |
| "Este título mudou enquanto você editava" | outra pessoa registrou ou mudou algo no mesmo título | atualize a página, confira e repita |
| "Inconsistência no financeiro" na "Saúde do sistema" | a conferência diária achou recebimentos, situações ou numeração que não batem | confira os títulos no painel antes de mexer e avise quem cuida do servidor |

Se o problema continuar, avise quem cuida do servidor: o DEPLOY.md tem a
lista de conferências e a solução dos problemas mais comuns.

---

## 19. Comercial: orçamentos, contratos e assinatura

O "Comercial" fica no menu da agência, depois de "Briefings". O Proprietário, o
Administrador e o Gestor abrem; o "Criador de conteúdo" e os usuários do
cliente não veem o item ("Você não tem acesso a isto" se abrirem o endereço).
A página tem as abas "Orçamentos", "Contratos", "Contatos" e "Catálogo". Cada
aba tem o filtro "Situação", a busca e o botão "Filtrar" ("Limpar filtros"
volta para a lista inteira). Em "Orçamentos", os cartões "Aguardando aceite" e
"Vencem em 3 dias" abrem a lista já filtrada; em "Contratos", "Aguardando
assinatura" e "Falta a sua assinatura". Cada linha abre a página do orçamento
ou do contrato. A página do cliente tem a seção "Comercial", com os últimos
orçamentos e contratos dele e o atalho "Abrir o Comercial".

Os textos jurídicos (a minuta do contrato e as frases de aceite e assinatura)
ainda serão revisados pelo advogado da RecJota. A assinatura é eletrônica
simples, com evidências (código por e-mail, IP, data e hora do servidor e a
trilha de cada documento); o sistema não promete validade de cartório.

**Catálogo de serviços.** Só o Proprietário e o Administrador cadastram; o
Gestor só consulta.

1. Em "Catálogo", use "Usar catálogo sugerido" para começar com sete serviços
   prontos (os preços entram em R$ 0,00: confira e ponha os seus) ou
   "Cadastrar serviço".
2. Preencha o nome, a unidade, o "Preço padrão (R$)", a cobrança ("Uma vez" ou
   "Todo mês"), as rodadas de revisão, o prazo em dias úteis e a descrição. Na
   unidade "Licença de uso" aparece a "Licença padrão": finalidades, mídias,
   prazo, território e se a agência pode usar no portfólio (deixe desmarcado
   quando houver imagem de paciente). Na unidade "Pacote de fotos" o preço
   vira "Valor do pacote (R$)" e aparecem "Fotos incluídas" (de 1 a 1.000,
   obrigatório) e "Preço da foto extra (R$)" ("Vazio = este pacote não vende
   fotos extras."). O filtro "Pacotes de fotos" da lista mostra só os pacotes,
   e a Nova galeria os oferece no campo "Pacote"
   ([seção 17](#17-galerias-de-fotos)). No orçamento, o item de pacote leva as
   fotos incluídas e o preço da extra (dá para mudar enquanto é rascunho), e o
   contrato assinado passa esse combinado para a galeria.
3. Clique em "Salvar serviço". Para tirar um serviço da lista, abra-o e use
   "Arquivar": os orçamentos que já o usam não mudam.

**Contatos em negociação.** Quem pediu orçamento e ainda não é cliente.

1. Em "Contatos", clique em "Novo contato", preencha o nome, a clínica ou o
   nome profissional, o e-mail, o WhatsApp, o "CNPJ ou CPF (opcional)" e a
   origem, e clique em "Cadastrar contato". O responsável é quem faz os
   orçamentos dele.
2. Na página do contato, mude os dados e clique em "Salvar contato". Se a
   negociação não seguir, use "Marcar como perdido" (o motivo é opcional) e,
   se ele voltar, "Voltar para em negociação".
3. Para virar cliente, o Proprietário ou o Administrador usa a parte "Virar
   cliente": "Criar cliente" com os dados (o nome, o "CNPJ ou CPF" e o fuso vêm
   preenchidos) ou "Vincular ao cliente" que já existe. Os orçamentos do
   contato passam para o cliente. O Gestor vê "Pedir para cadastrar o cliente":
   o pedido fica registrado para o Proprietário e o Administrador.
4. "Excluir contato" (Proprietário e Administrador) apaga de vez o contato, os
   orçamentos dele e os arquivos guardados: digite o nome do contato e clique
   em "Excluir de vez". Contato que já virou cliente sai pela exclusão LGPD do
   cliente ([seção 15](#15-dados-do-cliente-lgpd)).

**Configurações › Comercial.** Em "Configurações", o cartão "Comercial" tem
"Abrir Configurações › Comercial". Lá ficam os dados da contratada que saem
nos orçamentos e contratos (razão social, CNPJ, contato, quem assina, foro,
validade, prazo para assinar, multa e juros, índice e o aviso de incidente
LGPD), a numeração ("Próximo número de orçamento em" e "Próximo número de
contrato em" com o ano: o número só aumenta) e as "Condições padrão" dos
orçamentos. O CNPJ vem em branco: preencha com o CNPJ da agência. Enquanto ele
faltar, a tela avisa e nenhum orçamento ou contrato é enviado. Confira tudo e
clique em "Salvar dados da contratada"; nas condições, mude os blocos e clique
em "Salvar condições" ("Restaurar texto sugerido" põe o texto sugerido de volta
nos campos, sem salvar). O Gestor só lê esta tela.

**Fazer um orçamento.** Proprietário, Administrador e Gestor (o Gestor só para
os clientes a que tem acesso e para os contatos de que é responsável).

1. Em "Comercial" (ou na página do contato), clique em "Novo orçamento".
   Escolha em "Para quem é o orçamento" o "Cliente" ou o "Contato em
   negociação", dê o "Título do orçamento" e clique em "Criar orçamento". Ele
   nasce como rascunho, sem número.
2. No editor, preencha o "Contratante": em "Quem contrata", "Empresa (CNPJ)" vem
   primeiro e já fica marcada para cliente com CNPJ ou sem documento e para
   contato sem documento; "Pessoa física (CPF)" vale para quem não tem empresa.
   O documento do cliente vem do cadastro e pode ficar para depois enquanto for
   rascunho. Depois preencha os "Itens":
   "Adicionar do catálogo" traz um serviço cadastrado e "Item em branco" abre um
   item para escrever. Cada item tem nome, descrição do que está incluído,
   quantidade, preço unitário, cobrança ("Uma vez" ou "Todo mês") e, se quiser,
   um grupo (itens do mesmo grupo saem com subtotal). O total aparece no rodapé
   enquanto você digita.
3. Em "Plano de pagamento", escolha um "Plano pronto" e clique em "Usar este
   plano", ou monte as parcelas com "Adicionar parcela". As parcelas precisam
   fechar o total ("As parcelas fecham o total."); orçamento só com fee mensal
   não precisa de parcela. Se mudar um preço depois, aplique o plano de novo.
4. Confira as "Condições" (vêm das condições padrão de Configurações ›
   Comercial; "Adicionar bloco" põe um bloco opcional) e a validade. Marque
   "Exige contrato" quando o serviço precisar de contrato assinado antes da
   cobrança.
5. "Salvar rascunho" guarda sem enviar. Quando estiver pronto, clique em
   "Revisar e enviar": a página salva, mostra a "Prévia do documento", "O que
   falta para enviar" (toque numa pendência para ir ao campo) e "Quem vai
   receber" (até 3 pessoas, cada uma com um link próprio). Sem pendências, a
   tela diz "Nada pendente. Confira os destinatários e envie." e você clica em
   "Enviar orçamento".
6. Aparece "Orçamento enviado", com "Abrir WhatsApp" e "Copiar link" para cada
   pessoa. **Mande o link agora**: ele só aparece nesta hora (por segurança,
   o sistema não guarda o link, só uma marca dele). Cada pessoa também recebe o
   link por e-mail. O orçamento ganha o número do ano (por exemplo, 2026/112) e
   o PDF fica pronto em segundos.

O envio é recusado com a lista do que falta quando o orçamento não tem itens
discriminados, revisões, prazos, o que não está incluído, um plano que feche o
total, multa e juros, validade ou os dados da contratada (o CNPJ de
Configurações › Comercial). Cliente arquivado não recebe orçamento.

**Página do orçamento.** Abra o orçamento pela lista. Ali ficam:

- as "Versões", cada uma com "Baixar PDF" (ou "Gerar PDF de novo", se o PDF não
  saiu);
- os "Links de aceite": se cada pessoa já abriu ("Ainda não aberto" ou
  quantas vezes e quando foi a última; uma abertura logo depois do envio pode
  ser a verificação automática do e-mail), "Reenviar link" (manda um link novo e
  desativa o antigo daquela pessoa) e "Revogar link";
- o "Aceite": quem aceitou, quando e por onde, com "Baixar comprovante";
- o "Contrato" e a "Trilha" (cada registro com data e hora; "Trilha íntegra"
  quando nada foi alterado);
- as ações: "Continuar editando" e "Descartar rascunho" (enquanto há
  rascunho), "Criar nova versão" (copia a versão enviada num rascunho; a
  enviada continua valendo até a nova sair), "Cancelar orçamento" (desativa os
  links; marque "Avisar por e-mail quem recebeu o orçamento" se quiser) e
  "Gerar contrato".

**Aceite informado pela agência.** Quando o cliente aceitou por WhatsApp, por
e-mail ou pessoalmente, o Proprietário ou o Administrador usa "Registrar aceite
informado": "Nome de quem aceitou", "CPF ou CNPJ", a data e a hora, "Por onde
aceitou" e o "Print ou PDF da conversa (até 10 MB)" (obrigatório), e clica em
"Registrar aceite". O comprovante sai com o selo "Prova mais fraca: aceite
informado pela agência." Sempre que puder, peça ao cliente para aceitar pelo
link.

**Contato que aceitou.** O orçamento de um contato em negociação mostra "Para
gerar o contrato, cadastre o cliente": converta o contato em cliente (acima) e
o orçamento passa para ele.

**O cliente aceita pelo link.** Quem recebe o link abre o orçamento no celular,
sem conta, com o documento inteiro e o "Total". No rodapé:

1. "Aceitar orçamento" abre "Confirme seus dados" (passo 1 de 2): "Seu nome
   completo", "Seu CPF", o cargo (só quando quem contrata é empresa, com a
   caixa de poderes) e "Seu e-mail (o código vai para ele)", mais as duas caixas
   de concordância. "Enviar código" manda um código de 6 números ao e-mail; ele
   vale por 10 minutos.
2. Em "Digite o código" (passo 2 de 2), o cliente digita (ou cola) o código e
   clica em "Confirmar aceite". "Enviar outro código" libera depois de 1 minuto;
   "Trocar e-mail" volta ao passo 1. Depois de 5 códigos errados, o código é
   bloqueado e é preciso pedir outro.
3. A tela "Orçamento aceito" oferece "Baixar comprovante"; o comprovante também
   vai para o e-mail. A agência recebe o aviso.

"Pedir ajuste" manda um recado à agência ("Enviar pedido"), e "Não vou seguir"
registra a recusa com o motivo ("Enviar resposta"). Com o orçamento vencido ou
trocado por uma versão nova, o link mostra o que aconteceu e oferece "Pedir
versão atualizada" ou "Pedir o link novo". O que fica registrado no aceite está
escrito na própria tela: nome, CPF ou CNPJ, e-mail confirmado, data e hora,
endereço IP, navegador e o código do documento (sem localização).

**Contrato.** Só do orçamento aceito que exige contrato, e só com cliente
cadastrado.

1. Na página do orçamento, clique em "Gerar contrato". O editor do contrato
   abre com os campos vindos do orçamento, por seção (escopo, peças e rodadas por
   mês, prazos, licença de uso, LGPD, pagamento, sinal, consumidor, vigência,
   rescisão, foro, condições especiais) e "Quem assina pelo contratante" (nome,
   CPF, cargo e o e-mail que recebe o link e o código). Contratante pessoa física
   é tratado como consumidor; só o Proprietário ou o Administrador desmarca
   "Contratante é consumidor (CDC)", com a justificativa.
2. "Salvar rascunho do contrato" guarda e mostra "Ajustamos sozinhos" (o que o
   sistema corrigiu pelas regras), "Atenção" e "O que falta para enviar". A
   nota no fim lembra que a minuta ainda será revisada pelo advogado e que a
   assinatura é eletrônica simples, com evidências.
3. Em "Enviar para assinatura", marque a confirmação de que a RecJota tem a
   cessão escrita dos fotógrafos e videomakers e clique em "Enviar para
   assinatura". O contrato ganha o número e um código de verificação.
4. **A RecJota assina primeiro.** Quem está cadastrado como representante em
   Configurações › Comercial abre o contrato e clica em "Assinar pela RecJota",
   depois em "Enviar código", digita o código que chegou ao próprio e-mail e
   clica em "Confirmar assinatura". Só então o link vai para o contratante; a
   tela mostra o "Link de assinatura do contratante" com "Abrir WhatsApp" e
   "Copiar link" (de novo, só nesta hora).
5. O contratante abre o link, confere o documento, clica em "Assinar contrato",
   confirma o CPF ("Confirme seu CPF"), marca as duas caixas, recebe o código
   por e-mail e clica em "Confirmar assinatura". A tela diz "Assinatura
   registrada" e, em segundos, oferece "Baixar contrato assinado": o PDF final,
   com a página de evidências, vai por e-mail para todos que assinaram.
   "Não vou assinar" registra a recusa e avisa a agência.

Na página do contrato ficam as "Assinaturas" na ordem, o "PDF enviado" e o "PDF
assinado", o código de verificação, o prazo para assinar e a trilha.
"Lembrar signatário" reenvia o link (até 3 vezes por dia), "Trocar e-mail do
signatário" corrige o endereço, "Corrigir contrato" cria uma versão nova (as
assinaturas feitas são anuladas e todos assinam de novo) e "Cancelar contrato"
encerra. Contrato assinado não muda: para mudar o combinado, faça um novo
orçamento.

**Conferir um contrato assinado.** Qualquer pessoa com o PDF assinado abre
`/verificar` no endereço do sistema, digita o "Código de verificação" impresso
no PDF (16 caracteres; maiúsculas e traços não importam) e clica em
"Verificar". A página mostra o número, a situação e as iniciais de quem assinou;
em "Confira seu arquivo", "Escolher PDF" compara o arquivo com o assinado sem
enviá-lo a lugar nenhum e diz se ele é idêntico ou não.

**No portal.** O "Aprovador do cliente" encontra os orçamentos e contratos em
"Contratos" (veja a [seção 16](#16-portal-do-cliente)), aceita e assina com o
código que chega ao e-mail da própria conta. O "Visualizador do cliente" não vê
essa área.

**Avisos e prazos automáticos.** O orçamento enviado e sem resposta vence
sozinho no fim da validade (a agência recebe o aviso; o link continua abrindo
só para leitura). Três dias antes e no último dia, quem recebeu o orçamento
ganha um lembrete por e-mail com um link novo; o contratante que ainda não
assinou recebe lembretes 3 e 7 dias depois de chegar a vez dele.

**Depois de uma restauração do banco.** Se quem cuida do servidor restaurou um
backup, os orçamentos aceitos e os contratos assinados depois daquele ponto
aparecem com o aviso de que o banco foi restaurado, e a tela não deixa enviar,
revisar nem gerar contrato. O comprovante enviado por e-mail às partes e os PDFs
continuam valendo: confira com o cliente. O botão para liberar o documento
ainda não está na tela; até lá, fale com quem cuida do servidor (DEPLOY 8.4).

---

## 20. Financeiro: a receber, a pagar, cobrança e notas

O "Financeiro" fica no menu da agência, depois de "Comercial". O Proprietário e o
Administrador veem tudo; o Gestor vê só "A receber" dos clientes a que tem
acesso (veja **O que o Gestor vê**, no fim). O sistema não fala com o banco: quem
recebe confere o extrato e registra o recebimento. A nota fiscal é emitida no
Emissor Nacional e registrada aqui.

**Abas.** "Resumo", "A receber", "A pagar", "Fee mensal", "Fluxo", "Margem",
"Notas", "Exportar" e "Configurações", em botões no topo (no celular, deslize
para os lados).

**Primeira vez.** O "Resumo" mostra "Seu financeiro começa aqui.", com
"Cadastrar conta" e "Configurar Pix". As categorias para foto, vídeo e social
("Fee mensal", "Produção de fotos", "Impostos (DAS)"…) já vêm prontas.

**Configurações do financeiro.** Em "Configurações" (a aba, ou Configurações ›
"Financeiro" › "Abrir configurações do financeiro"):

- "Contas": "Cadastrar conta" com "Nome", "Tipo" ("Conta bancária", "Caixa
  (dinheiro)" ou "Cartão de crédito"), "Esta conta é da empresa", "Banco
  (opcional)", "Saldo" e "Saldo em (data)" (no cartão, "Fecha no dia" e "Vence no
  dia"). Na primeira conta, o formulário já vem com a conta PJ do Sicoob: "Sicoob
  PJ", "Conta bancária" e o banco "Sicoob" ("Já vem com a conta PJ do Sicoob.
  Mude o que precisar antes de salvar."); agência e número da conta não vêm
  preenchidos, e contas já cadastradas nunca mudam sozinhas. Clique em "Salvar
  conta"; o aviso diz "Conta salva. O saldo de hoje já entra no fluxo de caixa.".
  Sem o saldo inicial, o saldo aparece como "indisponível". "Arquivar conta" tira
  a conta das listas sem apagar o que já foi registrado.
- "Categorias": "Salvar categoria" cria uma nova; "Renomear" e "Arquivar" mudam
  as existentes (as do sistema só mudam de nome).
- "Chave Pix" (só o Proprietário): "Chave", "Nome do recebedor", "Cidade" e
  "Digite sua senha para confirmar"; clique em "Salvar chave Pix". Com a senha
  errada, a tela diz "Senha incorreta. Digite a senha que você usa para
  entrar.". Todos os proprietários recebem um e-mail quando a chave muda. Sem
  chave, as cobranças saem sem o código Pix.
- "Imposto" (só o Proprietário): "Regime tributário" ("Simples Nacional", que
  já vem escolhido, ou "Outro regime"), "Alíquota efetiva que o contador usa (%)"
  e "O DAS vence no dia" (em outro regime, "O imposto vence no dia"); clique em
  "Salvar imposto". No Simples Nacional o imposto aparece como DAS. A alíquota
  pode ficar em branco até o contador informar: a tela diz "não informada", pede
  o número ao contador, e a provisão do DAS no fluxo de caixa fica indisponível
  (o sistema nunca põe um número no lugar). Para escrever, use vírgula e até
  duas casas, como "12,34". Serve só para estimar o imposto no fluxo de caixa;
  não é o cálculo oficial.
- "Lembretes" (só o Proprietário): "Enviar lembretes por e-mail" e "Quando
  lembrar" ("3 dias antes", "No dia", "3 dias depois", "10 dias depois").

O Administrador vê a chave Pix mascarada, o imposto (regime, alíquota ou "não
informada", e o dia) e os lembretes, sem mudar: "Só o proprietário muda o
regime, a alíquota e o dia."

**Contato de cobrança do cliente.** Na página do cliente, a seção "Financeiro"
mostra "A receber deste cliente", o fee mensal e os títulos. Em "Contato de
cobrança", preencha "E-mail de cobrança" e "WhatsApp de cobrança", marque
"Enviar lembretes por e-mail a este contato" e, se quiser, "Mandar recibo por
e-mail quando o recebimento for registrado"; clique em "Salvar contato de
cobrança".

**Lançar um a receber ou a pagar.**

1. Em "A receber", clique em "Novo a receber" (ou, em "A pagar", em "Novo a
   pagar").
2. Escolha o "Cliente" (no a pagar, "Cliente (opcional)": ligue a um cliente
   para entrar na margem), a "Categoria", a "Descrição", o "Valor total", a
   "Competência" e o "1º vencimento" (no cartão, a "Data da compra (no
   cartão)": o vencimento vem da fatura).
3. Para parcelar, use "Dividir em parcelas", "Sinal (%)" e "Intervalo"; a
   "Prévia das parcelas" mostra cada uma.
4. No a receber, "Mostrar ao cliente no portal" deixa o cliente ver o título em
   "Pagamentos". "Link do boleto (opcional)" e "Linha digitável (opcional)"
   guardam o boleto do banco.
5. Clique em "Criar lançamento" (ou "Criar 3 parcelas"). O aviso diz quantas
   parcelas foram criadas.

**A receber e A pagar.** As listas abrem em "Em aberto". Filtre por
"Vencimento" ("Vencidos", "Esta semana", "Este mês", "Todos"), "Situação" e
"Cliente" e clique em "Filtrar"; "Limpar filtros" volta ao começo. Cada linha
tem a situação em palavras ("Em aberto", "Vencido", "Pago em parte", "Pago",
"Cancelado") e os botões "Cobrar" e "Registrar recebimento" (no a pagar,
"Registrar pagamento"). Abaixo de "A receber", "Parcelas aguardando data" lista
as parcelas "na entrega" dos orçamentos aceitos: quando a entrega tiver data,
use "Definir vencimento" e a parcela vira um título.

**Registrar um recebimento.** Na página do título (ou na lista), "Registrar
recebimento" abre "Valor recebido" (já vem com o que falta), "Data do crédito",
"Conta" e "Forma"; "Juros, multa ou desconto" abre "Juros e multa" e
"Desconto". O resumo embaixo diz quanto abate e como o título fica. Clique em
"Registrar recebimento": o aviso diz "Título pago." ou quanto falta. Repetir o
clique não registra duas vezes ("Este recebimento já estava registrado."). Para
corrigir um registro feito por engano, use "Estornar" no recebimento e preencha
o "Motivo do estorno": o título volta a ficar em aberto e o estorno fica no
"Histórico".

**Página do título.** Mostra "Valores", "Recebimentos", "Arquivos", "Nota
fiscal", "Cobranças" e "Histórico". "Editar título" muda os dados ("Salvar
título"); "Cancelar título" e "Reabrir título" pedem o motivo. Em "Arquivos",
escolha o "Tipo" e o "Arquivo" e clique em "Enviar arquivo"; cada arquivo diz
"O cliente vê" ou "Só a agência vê", com "Mostrar ao cliente" e "Esconder do
cliente". O boleto e o PDF da nota já entram visíveis; o comprovante e o XML,
não. Os arquivos do a pagar nunca ficam visíveis ao cliente. O título das fotos
extras de uma galeria diz de que galeria e de que rodada veio, com "Abrir
galeria" para quem pode ver a galeria; registrar o recebimento dele é o que dá
as extras como pagas na galeria.

**Cobrar.** O botão "Cobrar" abre a folha com:

- "Cobrar no WhatsApp": abre o WhatsApp do contato com a mensagem e o link da
  cobrança.
- "Copiar código Pix para colar no WhatsApp": mande numa mensagem separada,
  depois da que tem o link.
- "Enviar por e-mail": manda a cobrança ao "E-mail de cobrança"; o aviso diz
  "Cobrança enviada para" e o e-mail.
- "Copiar link": "Link copiado. Ele vale até 60 dias depois do vencimento.".
- "Registrar contato": anote em "O que foi combinado" uma conversa por telefone
  ou pessoalmente; fica em "Cobranças".
- "Pausar lembretes" ("Pausar até (vazio = sem prazo)") e "Retomar lembretes":
  pausam só os lembretes automáticos; as cobranças manuais continuam
  funcionando.
- "Revogar links": desativa os links já enviados.

Sem contato de cobrança, a página do título avisa e oferece "Editar contato de
cobrança". Os lembretes automáticos saem às 9h10 (horário de Recife) nos dias
escolhidos em "Lembretes", só para títulos em aberto de clientes com "E-mail de
cobrança". Quando o cliente toca em "Já paguei, avisar a RecJota" (no link ou
no portal), a agência recebe o aviso, "Cobranças" mostra "Cliente avisou que
pagou" com o recado e os lembretes param por 3 dias; o recebimento continua a
ser registrado por quem confere o extrato.

**Fee mensal.** "Novo fee mensal" (na aba "Fee mensal" ou na seção do cliente)
pede "Cliente", "Descrição", "Valor", "Categoria", "Conta prevista
(opcional)", "Vence todo dia", "Vence no" ("mês do serviço" ou "mês
seguinte"), "Primeiro mês", "Último mês (opcional)", "Índice" ("Sem reajuste",
"IPCA", "IGP-M" ou "% fixo") com o "Mês do reajuste", e "Gerar com quantos meses
de antecedência". O texto embaixo diz quais parcelas "Vão ser criadas agora".
Clique em "Criar fee mensal": as parcelas entram em "A receber" e as próximas
saem sozinhas todo mês. Na página do fee:

- "Aplicar reajuste" ("Percentual (%)" ou "Valor novo", "A partir de"): muda as
  parcelas em aberto daquele mês em diante; as que já têm recebimento parcial
  ficam como estão e a tela lista quais.
- "Pausar fee": nenhuma parcela nova sai; "Retomar fee" volta a partir do mês
  atual, sem cobrar os meses da pausa.
- "Encerrar fee": escolha o "Último mês" e se quer cancelar as parcelas em
  aberto depois dele. Para renovar, crie um fee novo.

Trinta dias antes do reajuste e do último mês, o Proprietário e o Administrador
recebem um aviso. Cliente arquivado não gera parcelas; para não cobrar os meses
em que ele ficar arquivado, pause o fee antes. Orçamento aceito (e contrato
assinado, quando há) vira cobrança sozinho: as parcelas e o fee aparecem no
Financeiro ([seção 19](#19-comercial-orçamentos-contratos-e-assinatura)).

**Notas fiscais.** Em "Notas", "Recebimentos sem nota" lista os títulos pagos
ainda sem nota, por cliente. "Registrar nota emitida" abre o formulário do
cliente com os títulos pagos marcados e o "Valor da nota" já somado; "Dados para
copiar" traz o tomador, o CPF/CNPJ, o valor, a descrição e a competência para
colar no Emissor Nacional ("Abrir Emissor Nacional ↗"). Preencha o "Número da
nota" e a "Data de emissão", confira "Títulos que esta nota cobre" e "Mostrar a
nota ao cliente em Pagamentos" e clique em "Registrar nota". O aviso no topo
diz "Nota" com o número e "registrada. O cliente vê o PDF em Pagamentos.".
Depois, envie o "PDF da nota" e o "XML da nota" na lista de notas. "Cancelar
nota" pede o motivo. Quando um título não precisa de nota, use "Nota não
exigida" na página dele ("Voltar a exigir nota" desfaz).

**Fluxo de caixa.** "Fluxo de caixa" mostra o "Realizado por mês" (pela data do
crédito; retirada e aporte ficam fora do resultado) e a "Projeção" para 30, 60
ou 90 dias ("Horizonte"), semana a semana, com o imposto estimado no dia do DAS.
Semana com "Saldo negativo" aparece em vermelho, com o texto. Os vencidos ficam
em "Vencidos (fora da soma)"; marque "Contar vencidos na projeção" para
incluí-los. Em "Simular atraso", escolha "Se este cliente atrasar" e os "Dias de
atraso (0 a 90)" e clique em "Simular": nada é gravado. Com a alíquota, cada
provisão aparece com o mês, o dia do vencimento e o valor (por exemplo, DAS de
jan/2027 em 20/02/2027; em outro regime, Imposto de jan/2027). Sem a alíquota,
o fluxo diz "Provisão do DAS indisponível" e
avisa que o saldo projetado não desconta o DAS; o Proprietário tem o botão
"Informar a alíquota", e o Administrador vê "Peça ao proprietário para informar
a alíquota em Configurações › Financeiro."

**Margem.** "Margem por cliente" mostra, no "Período", o recebido, as despesas
ligadas ao cliente e a margem.

**Exportar para o contador.** Em "CSV para o contador", escolha "De", "Até" e "O
que exportar" ("Movimentos (recebimentos e pagamentos)" ou "Títulos (a receber
e a pagar)") e clique em "Baixar CSV". O arquivo abre no Excel com vírgula
decimal.

**O que o Gestor vê.** O Gestor abre "Financeiro" direto em "A receber", só com
os clientes a que tem acesso. Ele usa "Cobrar" e edita o contato de cobrança na
página do cliente; no lugar de "Registrar recebimento", a página do título diz
"Quem registra o recebimento é o financeiro da agência. Avise pelo canal
interno quando o cliente mandar o comprovante.". As outras abas não abrem para
ele.

**Cliente excluído.** Depois de "Excluir definitivamente" um cliente
([seção 15](#15-dados-do-cliente-lgpd)), os títulos com recebimento ou nota
continuam no Financeiro como "Cliente excluído", por obrigação fiscal, e não
mudam mais.

**Depois de uma restauração do banco.** Se quem cuida do servidor restaurou um
backup, os recebimentos registrados depois daquele ponto somem e os links de
cobrança enviados depois dele deixam de valer; quem cuida do servidor recebe a
lista do que registrar de novo (DEPLOY 8.4), e os lembretes automáticos desses
títulos ficam parados por 7 dias, para o cliente não ser cobrado do que já
pagou.

---

## 21. Publicidade médica: conferência CFM e autorizações de imagem

### Autorizações de imagem

Foto ou vídeo em que aparece paciente só vai para o ar com o termo de
autorização de imagem assinado (Código de Ética Médica, art. 75; Resolução
CFM 2.336, art. 14). O sistema guarda o termo de cada pessoa, liga o termo às
mídias em que ela aparece e não deixa uma mídia com paciente seguir sem
autorização válida. Quem cadastra, liga, revoga e exclui é quem cuida das
autorizações de imagem do cliente; as outras pessoas da agência veem só a
situação.

**A lista.** A página "Autorizações de imagem" do cliente mostra um cartão por
termo, com a situação ("Válida", "Incompleta", "Vencida" ou "Revogada"), a
validade e quantas mídias o termo liga. Os filtros "Todas", "Válidas",
"Incompletas", "Vencidas" e "Revogadas" mostram quantos há em cada situação.

**Cadastrar.** Use "Cadastrar autorização" e preencha "Quem aparece na imagem"
("Paciente", "Equipe" ou "Outra pessoa"), o "Nome de quem aparece, como está no
termo", a "Finalidade autorizada no termo", "Onde a imagem pode ser usada"
("Instagram", "Facebook", "Site", "Anúncios pagos", "Material impresso" ou
"Outro"), a "Data da assinatura" e, se o termo tiver prazo, "Válida até
(opcional)"; em branco, o termo não vence. Para menor de idade, marque "Pessoa
menor de idade" e informe o "Nome de quem assinou como responsável".

O termo assinado vai junto, no mesmo formulário: "Escolher arquivo" aceita PDF,
JPEG, PNG ou WebP de até 10 MB; no celular, "Tirar foto do termo" abre a
câmera. A tela mostra só o tipo e o tamanho do arquivo escolhido: o nome do
arquivo não é guardado. Sem o arquivo, a autorização fica "Incompleta" e não
vale; na página dela, "Enviar termo" completa. Se a conexão cair no envio, a
autorização fica cadastrada e a página dela pede o termo de novo.

**A página da autorização.** Mostra os dados do termo, "Baixar termo" (o
arquivo sai com o nome da autorização, sem o nome da pessoa), "Trocar termo"
enquanto nenhum post usa as mídias, as "Mídias ligadas" e o formulário para
corrigir os dados ("Salvar autorização"). Depois que o termo está em uso, a
finalidade, os canais e as datas não mudam mais: para mudar, revogue e cadastre
outra.

**Ligar às mídias.** A ligação é feita na Biblioteca (veja a
[seção 5](#5-biblioteca-e-arquivos-da-nuvem)): abra a foto ou o vídeo, marque em
"Paciente na imagem" como o paciente aparece e, em "Ligar autorização", escolha
o termo em "Autorização" e clique em "Ligar". Só termos válidos ou incompletos
aparecem na lista. Na página da autorização, "Ligar mídias na Biblioteca" abre a
Biblioteca já filtrada pelas mídias com paciente sem autorização válida, e
"Desligar" tira uma mídia do termo (mídia já publicada com o termo não sai:
revogue a autorização).

**Revogar.** Quando a pessoa retira a autorização, use "Revogar autorização". A
pergunta diz quantos posts voltam para rascunho e quantos publicados vão para a
retirada. Os posts ainda não publicados com as mídias do termo voltam para
rascunho, com o motivo no histórico. Os publicados aparecem em "Posts
publicados para retirar do ar": o sistema não apaga posts no Instagram; retire
cada um à mão e depois clique em "Já retirei do ar".

**Vencimento.** Quinze dias antes do fim da validade, quem cuida das
autorizações recebe um aviso se algum post em andamento usa as mídias do termo.
No dia seguinte ao fim da validade, a autorização fica "Vencida", os posts não
publicados com as mídias voltam para rascunho e chega outro aviso. Os avisos e
os e-mails não trazem o nome da pessoa.

**Marcar como publicado.** Um post com mídia de paciente sem autorização válida
não pode ser marcado como publicado: a tela diz qual mídia falta e o que fazer
(atualizar a autorização ou trocar a mídia).

**Excluir.** "Excluir autorização" apaga o termo e o arquivo de vez; use quando
a pessoa pedir a exclusão dos dados. A confirmação pede para digitar
excluir e clicar em "Excluir de vez". Enquanto houver post publicado com as
mídias do termo ainda não retirado do ar, a exclusão é recusada: revogue,
retire os posts e marque "Já retirei do ar" antes.

---

## 23. Pauta do mês e pedidos de material

### Pedidos de material

Quando faltam fotos, a logo ou um texto do cliente (o horário de
funcionamento, a lista de serviços), a agência pede pelo sistema em vez de
cobrar pelo WhatsApp. O pedido é um checklist: cada item diz o que mandar, e o
cliente responde pelo portal, item por item, do próprio celular.

**Montar o pedido (agência).** Em "Pedidos", escolha o cliente e use "Novo
pedido". Preencha o "Título" (o cliente vê este título), a "Mensagem para o
cliente (opcional)" e o "Prazo (opcional)". Em "O que o cliente precisa
mandar", cada item tem "O que mandar", o "Tipo" ("Foto ou vídeo" ou "Texto"),
se é "Obrigatório" ou "Opcional" e a "Dica para o cliente (opcional)"; use
"Adicionar item" para mais linhas (até 30) e "Subir", "Descer" e "Remover" para
arrumar a ordem. Linha sem nada escrito é ignorada. "Salvar rascunho" guarda o
pedido sem avisar ninguém; o rascunho pode ser editado em "Editar rascunho".

**Enviar.** Na página do pedido, "Quem recebe o aviso:" mostra quem do cliente
vai receber o e-mail. "Enviar ao cliente" abre o pedido, cria a pasta dele na
Biblioteca (dentro de "Pedidos de material") e avisa o cliente. Se ninguém do
cliente pode responder pelo portal, a página diz isso: convide alguém do
cliente ou registre o material em nome dele.

**Responder (cliente).** No portal, "Pedidos" lista os pedidos abertos, com o
que falta ("Faltam 2 de 5") e o prazo. No celular, "Pedidos" fica no menu do
cabeçalho (o ícone de três linhas, ao lado do tema), junto com Relatórios,
Contratos e Pagamentos. Abrindo um pedido, cada item é um
cartão:

- Item de foto ou vídeo: "Enviar fotos" abre a galeria ou a câmera do
  aparelho. O andamento do envio aparece no próprio cartão. Se a conexão cair
  no meio, o cartão diz "O envio parou por falta de conexão. Os arquivos que já
  subiram estão salvos. Toque em Enviar fotos para mandar o resto." Cada item
  aceita até 30 arquivos.
- Item de texto: escreva em "Sua resposta".
- Depois, "Marcar como enviado" avisa a agência. Se não tem o material, use
  "Não tenho isso"; o "Recado para a agência (opcional)" vai junto.

Enquanto a agência não conferiu, quem enviou um arquivo pode tirá-lo com
"Remover". Arquivo que a agência já usou num post não sai: a tela diz "Este
arquivo já está em uso pela agência. Peça à agência para tirá-lo." O
"Visualizador do cliente" vê os pedidos, mas não envia nem marca.

**Conferir (agência).** A página do pedido mostra o "Andamento" e, em "Itens do
pedido", o que chegou de cada item ("Baixar" baixa o arquivo; "Abrir a pasta na
Biblioteca" leva aos arquivos). Em cada item respondido:

- "Aceitar" dá o item por conferido.
- "Pedir de novo" pede outra vez, com o recado em "O que o cliente precisa
  mandar de novo" e o botão "Pedir de novo ao cliente".
- "Dispensar" tira o item do que falta.
- "Registrar em nome do cliente" serve para o material que chegou por outro
  caminho (o arquivo por "Enviar arquivos" ou o texto em "Resposta que o
  cliente mandou").

Quando o último item obrigatório é aceito, o pedido fica "Concluído" sozinho;
"Concluir pedido" fecha antes disso e "Cancelar pedido" encerra sem o
material. Na lista, os filtros "Abertos", "Para conferir", "Atrasados",
"Concluídos" e "Todos" separam os pedidos.

**Lembretes.** Com prazo, o cliente recebe um lembrete por e-mail dois dias
antes, no dia e dois dias depois, às 9h no fuso do cliente, só enquanto
algum item estiver sem resposta.

**Limites.** Pelo portal, cada pessoa envia até 50 arquivos por hora; cada
pedido recebe até 200 arquivos e 5 GB. Passando disso, a tela diz o que fazer.
