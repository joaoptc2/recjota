# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase D — Operação

- Importador do Laravel: aceitar hashes bcrypt; recusar tabela de usuários não
  vazia; importar só o pedido de aprovação pendente mais recente por
  (`post_id`, `post_version`) por causa do índice da migration 0003;
  `lock_version` começa em 0; a marca `publish_meta.publish_unconfirmed = true`
  ("o `media_publish` pode ter sido chamado e nenhuma resposta disse o
  resultado", §25) vai para o post com `external_container_id` e sem
  `external_post_id` quando ele está (a) "Falhou" — no Laravel o container só
  ficava depois de uma falha transitória no `media_publish` — e a última falha
  da etapa `publish` desse post no `publish_logs` não é recusa da Meta
  (`response.error.http_status` 4xx com `code` diferente de 1 e 2, a regra de
  `mediaPublishUnanswered`), gravando também sem log que decida; ou (b)
  "Publicando" (o Laravel parado no meio) e a última linha do `publish_logs`
  do post é a checagem de status com `status_code` FINISHED (o
  `PublishContainerJob` sai logo depois, e a chamada só vai para o log quando
  volta). Ainda processando (IN_PROGRESS, só o container criado), sem marca.
  Sem a marca, a primeira reconsulta que cair depois do prazo descarta o
  container como no Laravel, e o retry pode publicar em dobro.
- Importador (passo D4), LGPD (§30, "Contratos para o D4"): não importar o
  usuário do portal que o Laravel deixou em soft delete numa exclusão de
  cliente; acertar as sequências (`setval`) antes de copiar `clients/{id}` ou
  de ligar o worker (a varredura de pastas órfãs usa a sequência de
  `clients`). `docs/DEPLOY.md`: o proxy não corta nem guarda em buffer a
  resposta longa da exportação do .zip.
- Importador (passo D4): copiar os PDFs dos relatórios do Laravel
  (`storage/app/<path>`) para `STORAGE_PATH/<path>`, no mesmo caminho relativo
  (reescrevendo-o se o id do cliente mudar); `report_requests` não se importa
  (§28).
- Na troca do Laravel (passo D4), conferir com a Meta real, numa conta de
  teste: se os insights respondem com os três escopos que o OAuth pede (sem
  escopo próprio de insights; com 10, a coleta marca a conta para reconectar,
  METRICAS-222) e a que dia o bloco `period=day` pedido com `since`/`until` do
  dia UTC se refere (`end_time` às 07:00 UTC na fixture; hoje grava na data
  pedida, como o Laravel, METRICAS-286; §27); e em que casos os insights de
  uma mídia (Story com pouca audiência, Reel recente) respondem 10 sem que a
  conta tenha perdido a permissão — hoje esse 10 só marca a conta se os
  insights da conta também negarem, numa confirmação guardada por conta e dia
  UTC (METRICAS-300; §27).
- `docs/DEPLOY.md` (passo D4): o serviço `backup` só copia o banco
  (`recjota-AAAAMMDD-HHMMSS.sql.gz` no volume `backups`, 14 dias; §28 e §29).
  Documentar o backup do volume `storage` (mídia da biblioteca e PDFs dos
  relatórios em `STORAGE_PATH`) e a cópia dos dois volumes para fora da VPS;
  a restauração (`gunzip -c … | psql` e o volume de volta); o
  `docker compose exec backup backup.sh once` para um backup na hora; e o
  monitoramento externo de `/api/health` (503 quando o batimento para,
  §29), com `/api/health/live` só para o healthcheck do container.
- Gerar as chaves VAPID em produção e documentar em `docs/DEPLOY.md`.
- `docs/DEPLOY.md`: recadastrar no app da Meta o callback
  `/api/oauth/instagram/callback` (o `IG_REDIRECT_URI`) e o webhook
  `/api/webhooks/instagram` na troca do Laravel (§24).
- `docs/DEPLOY.md`: recadastrar os callbacks da nuvem na troca do Laravel
  (§26): `/api/oauth/google/callback` no Google Cloud (o `GOOGLE_REDIRECT_URI`)
  e `/api/oauth/microsoft/callback` no Entra ID (o `MS_REDIRECT_URI`); no
  Laravel eram `/oauth/{google|microsoft}/callback`.

## Fase E — Revisão

- `docs/MANUAL.md` (documentação final, ARQUITETURA §2 e §13): o manual do
  webapp descreve só o que existe (CLIENTES-186/187, POSTS-350), com o
  limite de 20 min do worker parado, o batimento na subida e a cada 5 min e
  o aviso âmbar de "nunca bateu" (§29).

- Google Picker de verdade: o e2e troca o `api.js` por um seletor falso
  (§26). Conferir com uma conta Google de teste, na troca do Laravel, que o
  Picker abre com o token da rota, mostra os arquivos e devolve os escolhidos
  (e o mesmo com uma conta Microsoft no OneDrive real).
- Publicação real na Meta (imagem e vídeo) por `/m/<token>`: a resposta sai
  sem `Content-Length`, em partes (o Next descarta o cabeçalho do route
  handler; §17 e §25). O e2e só confere com o "Meta" falso. Se a Meta
  recusar, servir `/m/` pelo Caddy (`file_server` + `forward_auth`), com
  teste atrás do Caddy. Conferir na troca do Laravel, antes de desligar a
  ponte antiga.

- SEC-04: tempo de resposta do "esqueci a senha" (diferença entre e-mail
  existente e inexistente).
- e2e do Web Push precisa de Chromium completo (o headless shell não tem
  serviço de push).
- Triar os cerca de 180 itens da Fase A sem nota em
  `paridade/auth-usuarios-permissoes.md` e `paridade/telas.md` — com eles,
  as partes sem teste de TELAS-378 (autor de comentário "Convidado" e rótulo
  cru do papel) e de TELAS-430 (imagens decorativas com `alt=""`).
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
