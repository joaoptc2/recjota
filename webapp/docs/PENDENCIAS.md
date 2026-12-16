# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase E — Revisão

- Foco do teclado depois do login: a navegação para `/painel` (ou o destino
  do `?voltar=`) deixa `document.activeElement` no `<body>` (visto no e2e
  `tests/e2e/importacao.spec.ts`, que por isso não confere o foco nesse
  ponto). Vale para todo login, não só o do usuário importado; levar o foco
  ao título da página como o `FocusAfterNavigation` faz nas outras trocas.

### Fase E — conferir no dia da troca (DEPLOY.md, roteiro)

O que só se confere com as contas e os serviços reais. O passo a passo, o que
observar e o que fazer se falhar estão na seção 11 do `docs/DEPLOY.md`; o
resultado volta para cá (resolvido ou com a correção a fazer).

- Insights da Meta (11.1 a 11.3), numa conta de teste: se respondem com os
  três escopos que o OAuth pede (sem escopo próprio de insights; com 10, a
  coleta marca a conta para reconectar, METRICAS-222); a que dia o bloco
  `period=day` pedido com `since`/`until` do dia UTC se refere (`end_time` às
  07:00 UTC na fixture; hoje grava na data pedida, como o Laravel,
  METRICAS-286; §27); e em que casos os insights de uma mídia (Story com pouca
  audiência, Reel recente) respondem 10 sem que a conta tenha perdido a
  permissão — hoje esse 10 só marca a conta se os insights da conta também
  negarem, numa confirmação guardada por conta e dia UTC (METRICAS-300; §27).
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
  Início) recebem o push; o e2e do Web Push precisa de Chromium completo.
- E-mail real (11.8): SPF e DKIM do domínio do remetente, chegada na caixa de
  entrada (APROVACAO-184).
- PDF mensal (11.9): "Gerar PDF" e o envio do dia 1 com dados reais.

- SEC-04: tempo de resposta do "esqueci a senha" (diferença entre e-mail
  existente e inexistente).
- e2e do Web Push precisa de Chromium completo (o headless shell não tem
  serviço de push).
- Triagem final da paridade: os 195 itens abertos com a nota "ainda sem
  teste do webapp que cite este item nem conferência item a item contra o
  código" (a maioria em `paridade/auth-usuarios-permissoes.md` e
  `paridade/telas.md`, mais as páginas de erro e os cabeçalhos de segurança
  em `paridade/clientes-configuracoes-saude-lgpd.md`) — conferir cada um e
  marcar ou registrar a divergência; com eles, as partes sem teste de
  TELAS-378 (autor de comentário "Convidado" e rótulo cru do papel) e de
  TELAS-430 (imagens decorativas com `alt=""`).
- `withTransaction` não repete a transação em impasse (`40P01`/`40001`).
  Decisão registrada no §21 (a ordem única de travas evita o ciclo);
  reavaliar se aparecer em produção.
- O push não tem fila própria: o job `send-push` usa a fila `mail` (§8.1,
  "fila própria fica como evolução").
- `--spacing-topbar` é um valor fixo (3,5rem, §15); se a altura do cabeçalho
  do painel mudar, o `scroll-padding-top` fica errado.
- Composer com a biblioteca do post fechada (mesma classe do M19 da Fase C,
  §26 "Importação"): as importações da nuvem e o aviso `picker-stored-notice`
  do `MediaPicker` (o arquivo entrou na biblioteca, por envio ou importação da
  nuvem, mas a leitura que o põe no post caiu) já aparecem fora dela, pelo
  mesmo portal (`cloudImportsOutlet`; e2e `tests/e2e/nuvem.spec.ts`:
  "composer: a importação termina com a biblioteca do post fechada, mas a
  leitura que põe a mídia no post cai: o aviso aparece junto da mídia, não só
  "entrou na biblioteca" (M19)"). Falta só o `MediaUploader`: o progresso e as
  recusas de um **envio** que termina com a biblioteca fechada continuam
  dentro do `<div hidden>` até reabrir. Corrigir levando a lista do envio para
  o mesmo portal, com um e2e que fecha a biblioteca durante o envio. Motivo de
  ficar para a revisão: o uploader é compartilhado com a tela Biblioteca e a
  mudança pede rever o foco e a região viva dele nas duas telas.
- Publicação em dobro por clique (§25, "Risco residual"): o `media_publish`
  sem resposta (processo morto ou prazo de 8 s) que a Meta ainda processa
  quando a reconsulta lê FINISHED tira a marca; a segunda chamada no mesmo
  container, recusada como permanente ou na 6ª, descarta o container e libera
  o "Publicar de novo", que cria outro. Endurecimento opcional: guardar no
  container que houve uma chamada sem resposta (por exemplo
  `publish_meta.unanswered_at`) até PUBLISHED, ERROR ou EXPIRED e, nesse
  caso, não descartá-lo na recusa da segunda chamada, com teste que segue a
  sequência prazo → FINISHED → recusa 100 → "Publicar de novo".

- LGPD, exportação (ARQUITETURA §30, "O .zip passa pela memória do
  navegador"): com JavaScript, o botão lê o .zip inteiro (`response.blob()`)
  antes de salvar. Trocar por download nativo em stream — o POST do formulário
  depois de uma pré-checagem que não consome o limite, ou uma URL GET de uso
  único — com e2e que confere o download e a recusa (429) na própria tela.
- TELAS-400: "Entrar", "Salvar dados da agência" e "Enviar convite" já mostram
  "Entrando…", "Salvando…" e "Enviando…" (`SubmitButton`), mas nenhum teste
  segura o envio para conferir o estado pendente e o foco; acrescentar ao e2e.

- Proteção ao voltar o banco (§32), menores da última verificação da D4b:
  - Papel rebaixado depois do ponto volta com o banco. O
    `posts:before-restore` lê da auditoria só o `member_removed`. O
    `role_changed` (papel antes e depois) não entra na lista, e o guia manda
    refazer pela tela sem dizer quem mudou. Guardar os `role_changed` desde o
    ponto e fazer o `posts:after-restore` reaplicar os rebaixamentos (sem
    deixar a agência sem proprietário ativo) e imprimir os demais. O mesmo
    vale para o SQL do `posts:laravel-rollback`, ou ao menos imprimir.
  - Caminho sem lista (`WITHOUT_LIST` da CLI, última caixa da trava da 8.4,
    `restoreInvalidMessage`): não fala dos convites aceitos depois do backup
    (voltam pendentes) nem das sessões (continuam valendo). Acrescentar os
    dois, com um comando da CLI que encerre todas as sessões.
  - 6.9, passo 2: o `migrate.js` num banco vazio imprime o link de primeiro
    acesso, e o guia não diz para ignorá-lo (a importação traz os usuários).
  - Checagens da documentação (`tests/unit/docs/implantacao-manual.test.ts`):
    - No 6.14, uma saída da manutenção por paráfrase antes do SQL do
      `posts:laravel-rollback` passa. Exemplos: "tire do modo de manutenção",
      "desfaça o 6.3", `php artisan up`, o `` `down` `` sozinho.
    - O 6.12 e a linha "Posts agendados não saem" da seção 12 podem perder a
      causa "A publicação está suspensa".
    - Na 8.5, um `up` entre o stop e o tar passa.

### Menores da última verificação da Fase B (aprovada)

- **VC-01:** enquanto a releitura do composer restaurado pelo Voltar não
  responde, nenhuma navegação dentro do app acontece (o link "Post", o menu,
  o Avançar do navegador ficam esperando a resposta). O "Recarregar" é a
  saída, mas a tela não diz isso. Registrar no §18 como risco residual ou
  fazer os links dessa tela por navegação completa (com e2e que segura a
  releitura e clica num link).
- **VC-02:** no estado `failed` do `ComposerReload` (a releitura terminou
  sem dados mais novos), a tela ainda diz "Carregando…" e "Está demorando".
  Trocar por um texto próprio, por exemplo "Não deu para carregar a versão
  atual do post. Recarregue a página para continuar.", e ajustar o e2e e o
  §18.
- **VP-01:** itens `[ ]` sem nota que repetem itens `[x]`: METRICAS-047
  (POSTS-082), AUTH-228 e TELAS-265 (TELAS-016/AUTH-007), METRICAS-205
  (METRICAS-048/049), TELAS-057 (CLIENTES-006, com a divergência de fuso),
  AUTH-205 (AUTH-054).
- **VP-02:** item sem nota de fase: APROVACAO-184. Itens de assunto da Fase B
  sem nota: TELAS-051 (selos de aprovação e de status do cliente) e TELAS-418
  (navegação do composer depois de salvar ou enviar).
