# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase D — Operação

- LGPD: mídia de cliente excluído (definitivo ou soft-deleted) ainda é
  servida em alguns caminhos.
- Importador do Laravel: aceitar hashes bcrypt; recusar tabela de usuários não
  vazia; importar só o pedido de aprovação pendente mais recente por
  (`post_id`, `post_version`) por causa do índice da migration 0003;
  `lock_version` começa em 0; post "Falhou" com `external_container_id` ganha
  `publish_meta.publish_unconfirmed = true` (no Laravel o container só ficava
  depois de uma falha transitória no `media_publish`; sem a marca, a primeira
  reconsulta que cair o descarta como no Laravel, §25).
- Relatórios do portal com a união dos clientes do usuário (hoje só o
  primeiro vínculo; contrato no §22).
- METRICAS-166: o job do relatório grava `sent_at` só quando o aviso saiu.
- Gerar as chaves VAPID em produção e documentar em `docs/DEPLOY.md`.
- `docs/DEPLOY.md`: recadastrar no app da Meta o callback
  `/api/oauth/instagram/callback` (o `IG_REDIRECT_URI`) e o webhook
  `/api/webhooks/instagram` na troca do Laravel (§24).
- `docs/DEPLOY.md`: recadastrar os callbacks da nuvem na troca do Laravel
  (§26): `/api/oauth/google/callback` no Google Cloud (o `GOOGLE_REDIRECT_URI`)
  e `/api/oauth/microsoft/callback` no Entra ID (o `MS_REDIRECT_URI`); no
  Laravel eram `/oauth/{google|microsoft}/callback`.
- LGPD: a exclusão do cliente apaga também os downloads da nuvem para
  publicar (`STORAGE_PATH/tmp/nuvem-<ulid>.bin`, CLIENTES-302) e decide a
  auditoria com alvo `CloudConnection` (MIDIA-404); a exportação lista
  `conexoes_nuvem` sem tokens (§26).

## Fase E — Revisão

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
