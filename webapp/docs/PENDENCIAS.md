# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase 2 — Galerias de prova e entrega

### Depois (fora do escopo da Fase 2; ESPEC-FASES-2-4 F.12.4)

O que o desenho das galerias deixou de propósito para depois. Nada aqui bloqueia o uso; cada item
diz o que muda e onde mexer quando vier a vez (ARQUITETURA §36).

- Seções ou capítulos dentro da galeria e ordenação manual das fotos. Hoje a ordem é a de entrada
  na galeria (a posição), e o número que o cliente vê é essa posição.
- Limite máximo de escolha além do pacote (hoje o pacote limita só o que entra sem custo; as extras
  não têm teto quando a galeria aceita extras).
- Mostrar à agência em quantos aparelhos cada link foi aberto ("aberto em N aparelhos"); hoje a aba
  "Atividade" mostra só a última abertura e o histórico.
- Anonimizar uma pessoa a pedido (LGPD) sem apagar a galeria: o nome no comprovante (o snapshot)
  continua como foi enviado; hoje só a exclusão da galeria ou do cliente apaga.
- .zip em partes para galerias liberadas acima do teto de 8 GB (hoje o cliente baixa foto por foto
  e a tela diz isso).
- Base de 1600 px sem marca d'água guardada à parte, para refazer a marca sem voltar ao original.
- Logo do cliente (e não só o da agência) como marca d'água.
- Comandos de manutenção próprios das galerias na CLI (`galleries:proofs`, `galleries:purge`,
  `storage:usage`); hoje as rotinas `galerias-rotina` e `galerias-limpeza` fazem isso sozinhas.
- Prazo de escolha das galerias no Calendário da agência (hoje aparece no "Painel", em "Galerias
  pedindo ação", e na lista de galerias).
- Variáveis de ambiente para os tetos (.zip, retenção, reserva de disco); hoje são constantes em
  `src/shared/rules/galleries.ts` (decisão D19).
- Chave estrangeira composta `(gallery_id, client_id)` nas tabelas filhas da galeria; hoje o
  `client_id` de cada linha é conferido pelos casos de uso e pelos testes de tenancy.
- Formato "OR" do Windows Explorer na cópia de nomes (hoje só o formato do Lightroom: nomes
  separados por vírgula, para o filtro "Contém").
- Excluir a galeria apagando da Biblioteca as fotos que não estão em nenhum post (hoje as fotos
  sempre continuam na Biblioteca do cliente).
- PIN por e-mail (código de uso único), quando existir o núcleo `email-otp` da Fase 3.
- Prévia que fica parada com o job dela em "Jobs falhados": a rotina de hora em hora não a põe de
  novo na fila enquanto o job falho existe com o mesmo identificador, e ela só volta com "Tentar de
  novo" na "Saúde do sistema" (MANUAL seção 18; DEPLOY 10.5). Tratar quando houver caso real:
  a rotina pode remover o job falho antigo antes de reenfileirar.
- Resto do achado G13-08 da revisão adversarial (ARQUITETURA §33 e §36): no domínio do site, o
  `GET /api/midia/enviar` responde 405 (do próprio Next, sem corpo) e o `/_next/image` otimiza os
  arquivos públicos do build ali mesmo, sem o 308 para o `APP_URL`. Nenhum dos dois lê sessão nem
  devolve dado de cliente; o `POST` do envio já vai com 308. Fechar se algum dia o otimizador de
  imagens passar a servir arquivo que não seja público (ex.: um handler leve que recuse o host do
  site).

## Fase E — Revisão

### Melhorias depois da troca (não bloqueiam)

Menores achados na revisão geral (passo E3) que não foram corrigidos agora, cada um com o motivo.
Nenhum é bloqueante nem importante.

- Conta do Instagram desconectada e conectada a outro cliente leva junto as métricas diárias já
  coletadas (`metrics_account_daily` não tem `client_id`), que somem dos relatórios do cliente
  antigo (CONTA-MOVIDA-LEVA-HISTORICO). Motivo: pede `client_id` na tabela, migration, mudança no
  importador e uma decisão sobre o efeito da exclusão LGPD nessas métricas; o diálogo de
  "Desconectar" já avisa (ARQUITETURA §24).
- Redirecionamentos de route handlers no caminho de prefetch (download de relatório e de backup,
  OAuth) saem sem CSP, `nosniff` e `Referrer-Policy` próprios quando o proxy é pulado. Motivo: não
  têm corpo; a página avulsa, que tem, já declara os seus (ARQUITETURA §10).
- `Clear-Site-Data` em "Sair". Motivo: opcional depois do `no-cache` da mídia (a revalidação sem
  sessão já dá 401); o logout é Server Action, que não grava esse cabeçalho com facilidade.
- E-mail ou aviso no aparelho de cliente excluído que já estava sendo entregue no instante da
  exclusão (passou pela conferência do worker antes do commit): sai, e o registro do job fica no
  Redis com os dados até 24 h (concluído) ou 14 dias (falho), e o evento dele no registro da fila
  até o corte pela quantidade ou a próxima exclusão; do mesmo jeito, a página que calculava o
  resumo de métricas do cliente na hora pode gravá-lo no cache depois da limpeza (até 5 min), e a
  importação da nuvem em andamento, a situação com o nome do arquivo (até 1 h, lida só por quem
  pediu); com o Redis fora durante a exclusão, os jobs falhos e concluídos do cliente, o histórico
  das rotinas e da coleta de métricas e os caches ficam até sair por idade, e o registro de
  eventos das filas até o corte ou a próxima exclusão (os que esperam, o worker descarta sem
  enviar e limpa). Motivo: raro e registrado no log; o "Tentar de novo" num deles só descarta e
  limpa; fechar a corrida pede trava entre a exclusão e toda entrega ou gravação no Redis (a
  rotina em andamento já não deixa as linhas, e o alerta de tokens vencendo do batimento em
  andamento não fica nem sai: ARQUITETURA §30, "O que sai do Redis…").
- Notificação do alerta de tokens vencendo importada do Laravel (só o texto, sem `client_ulids`)
  que cita um cliente excluído por um nome e um @ que ele já não tinha no dia da exclusão
  (renomeado e com a conta trocada depois do alerta), ou com um caractere invisível de controle no
  nome do Laravel que o importador tirou de `clients.name` e não do texto da notificação, quando o
  @ também não casa: fica. Motivo: a exclusão reconhece essas
  notificações pelo texto de hoje, "(nome)" ou "@conta (" (ARQUITETURA §30, rodada 2 da revisão
  E6); o histórico de nomes e @ não é guardado. A notificação não tem tela; apagar as
  `SystemAlert` de `tokens_vencendo` importadas resolve, se incomodar.
- Abrir direto, sem sessão, a URL de uma mídia: o 401 sem corpo e sem `Content-Type` vira download
  vazio no Chromium. Motivo: comportamento anterior, só pela barra de endereços; dar `text/plain`
  ao 401 se incomodar.
- Aviso na página do post quando a aprovação é de outra versão ("envie para aprovação de novo"),
  para os posts que vêm presos do Laravel (INSTAGRAM-228). Motivo: pede o `approvedVersion` e o
  `currentVersion` em `publicationView()` (`src/server/modules/posts/queries.ts`),
  `src/shared/posts-view.ts` e `post-publication-section.tsx`; o despachante já não os deixa
  ocupar vaga e o relatório do importador lista cada um pelo ULID (ARQUITETURA §25 e §31).
- Opcional: o relatório do importador contar as aprovações e as datas pendentes de quem era
  Criador de conteúdo, para a equipe saber quantas ficam com o Gestor. Motivo: o MANUAL (seção 2)
  e o DEPLOY (6.1 e 6.2) já avisam a equipe do que muda.
- Calendário a 320 px com a letra do navegador em 125%: a barra Mês/Semana/Lista/Grade passa da
  largura (o "Grade" termina em 323 px e a página rola 9 px). Motivo: combinação extrema (WCAG
  1.4.10 com zoom de texto), em componente fora da correção do seletor; o e2e "320 px com a letra
  do navegador em 125%: …" (`tests/e2e/navegacao.spec.ts`) confere ali só o seletor — tirar a
  exceção `pageScroll` do Calendário quando corrigir.
- Página do cliente a 320 px com a letra em 125%: "Editar configuração" (`shrink-0
  whitespace-nowrap`, `src/app/painel/clientes/[ulid]/page.tsx`) passa 21 px. Motivo: o mesmo do
  item acima; o mesmo e2e confere ali só o papel — tirar a exceção `pageScroll` quando corrigir.
- Levar o foco ao aviso do topo quando, depois de uma recusa confirmada no diálogo, o botão que a
  pessoa escolheu continua na página, fora da área visível (Configurações com a pessoa no fim da
  lista: o foco volta ao botão, sem rolar, e o aviso aparece no topo;
  CONFIG-AVISO-FOCO-FORA-DA-VIEWPORT). Motivo: mexe no `PageFeedbackProvider` compartilhado e no
  "sucesso perto do botão" de todas as telas; o aviso já é anunciado pela região viva
  (ARQUITETURA §15).
- e2e "teclado: o salvamento automático não tira o foco do "Salvar rascunho", e o Enter
  seguinte salva" (`tests/e2e/posts.spec.ts`) estourou 90 s uma vez sob carga. Motivo: não
  reproduzido na conferência da revisão (24 de 24 com `--repeat-each=12 --workers=6`), e a causa
  apontada (o intervalo real de 20 s que o `captureAutosaveTimer` ainda agenda) não se sustenta no
  código: o tique real sai sem fazer nada com o salvamento em curso ou sem mudança. Trocar o
  intervalo por um id falso não faz mal, se voltar a falhar.

### Fase E — conferir no dia da troca (DEPLOY.md, roteiro)

O que só se confere com as contas e os serviços reais. O passo a passo, o que
observar e o que fazer se falhar estão na seção 11 do `docs/DEPLOY.md`; o
resultado volta para cá (resolvido ou com a correção a fazer).

- Insights da Meta (11.1 a 11.3), numa conta de teste e numa de cliente: que o
  app tem o Advanced Access das quatro permissões (App Review e Business
  Verification) — sem o de `instagram_business_manage_insights`, as contas dos
  clientes conectam e publicam, mas ficam sem métricas, com o aviso "Métricas
  indisponíveis" na tela quando a lista de permissões gravada na conexão não
  traz a de métricas, e só no log quando a Meta nega com o código 10 (o 10 não
  marca mais a conta nem muda a tela, METRICAS-222, METRICAS-259; §24 e §27)
  —; a que dia o bloco `period=day` pedido com
  `since`/`until` do dia UTC se refere (`end_time` às 07:00 UTC na fixture;
  hoje grava na data pedida, como o Laravel, METRICAS-286; §27); e em que casos
  os insights de uma mídia (Story com pouca audiência, Reel recente) respondem
  10 sem que a conta tenha perdido a permissão — a coleta confere com os
  insights da conta uma vez por conta e dia UTC e, em nenhum caso, marca a
  conta pelo 10 (METRICAS-300; §27).
- As contas importadas do Laravel (e as conectadas no webapp antes desta
  mudança) trazem gravadas as três permissões que eram pedidas, sem a de
  métricas: aparecem com o aviso "Métricas indisponíveis" e ficam sem
  insights até alguém clicar em "Reconectar" e aceitar todas as permissões
  (DEPLOY.md, roteiro 11.1); a coleta diária continua conferindo o token delas
  pelo snapshot, e o token revogado ainda as marca para reconectar (§27).
  Conta com `scopes` nulo (sem o registro) é
  coletada e, se a Meta negar, fica conectada com o aviso só no log (§24 e
  §27).
- Publicação real na Meta, imagem e vídeo, por `/m/<token>` (11.4): a
  resposta sai sem `Content-Length`, em partes (o Next descarta o cabeçalho do
  route handler; §17 e §25), e o Caddy 2.11 a repassa sem buffer (§32). O e2e
  só confere com a "Meta" falsa. Se a Meta recusar o download, servir `/m/`
  pelo Caddy (`file_server` + `forward_auth`), com teste atrás do Caddy —
  antes de desligar o Laravel de vez.
- Webhook do Instagram (11.5): o "Test" do painel da Meta chega ao
  `/api/webhooks/instagram` e o worker registra.
- Google Picker e OneDrive de verdade (11.6): o e2e troca o `api.js` por um
  seletor falso (§26). Conferir com uma conta Google de teste que o Picker
  abre com o token da rota, mostra os arquivos e devolve os escolhidos, e o
  mesmo com uma conta Microsoft no OneDrive.
- Avisos num celular real (11.7): Android (Chrome) e iPhone (app na Tela de
  Início) recebem o push. Nenhum Chromium de teste consegue uma inscrição de
  push de verdade (nem o completo no modo headless novo: "permission denied",
  e a inscrição dependeria do serviço do Google), então o e2e usa um
  `PushManager` falso e o envio VAPID é conferido na integração (§23).
- E-mail real (11.8): SPF e DKIM do domínio do remetente, chegada na caixa de
  entrada (APROVACAO-184).
- PDF mensal (11.9): "Gerar PDF" e o envio do dia 1 com dados reais.
