# Trilha V — Revisão de vídeo (notas para a X1, a X3 e o integrador)

Notas da trilha V da Fase 5 (ESPEC-FASE-5, B.6 trilha V e Frente V, V.1 a V.11; a Parte A, a Parte B e a
revisão adversarial valem por cima da Frente V). A X3 usa este arquivo para a ARQUITETURA §41, a
PENDENCIAS e o MANUAL §22 e o apaga no fim. **Sem migration:** tudo cabe nas colunas da 0019 (F0):
`comments.ulid`, `comments.media_asset_id`, `comments.timecode_ms`, `comments.resolved_at/resolved_by`,
`approvals.round_excluded_at/by/reason` e `client_settings.revision_rounds_limit`.

## O que entrou

- **Regras puras** (`src/shared/rules/video-review.ts`, novo): `parseTimecode`/`formatTimecode` ("12",
  "0:12", "1:05", "1:02:03"; até 3 h), `timecodeFitsDuration` (1 s de folga), `deliveryLabels` (V = dense
  rank de `approvals.post_version`; reenvio da mesma versão não cria V; pendente de versão antiga =
  "Substituída antes da decisão"), `deliveryOfVersion`, `deliveryOptionLabel` ("V3 (atual)"),
  `versionSentAsLabel` ("enviada como V2"), `clientDeliveryHeading`, `chooseRevisionLimit` (contrato
  assinado → configuração do cliente → nenhum), `revisionRounds`, `agencyRoundsText`, `clientRoundsText`,
  `clientExtraWarning`, `queueRoundBadge`, `teamRoundNote`, `hasPlayableVideo` e todos os textos
  (`VIDEO_REVIEW_MESSAGES`). Unit em `tests/unit/rules/video-review.test.ts`.
- **Zod** (`src/shared/schemas/approvals.ts`): `commentSchema` ganhou `mediaUlid` e `timecode` (vazio =
  nulo); `magicLinkCommentSchema`, `commentDoneSchema`, `revisionRoundSchema` (motivo obrigatório para
  tirar da conta, até 500).
- **Servidor:**
  - `rounds.ts` (novo): linhas de aprovação por post, entregas, limite por cliente (contrato assinado com
    versão assinada via `activeCommercialTermsOfClients`, senão `client_settings.revision_rounds_limit`),
    `revisionStates`/`revisionStateOfPost`, mídias de cada entrega (foto da versão em `post_versions`;
    a atual em `post_media`), `reviewableMediaIds`, `postsDeliveringMedia`, `clientRounds`.
  - `actions/comment.ts`: comentário com mídia e momento (painel e portal) e `commentByMagicLink` (link
    `decide` ou `comment`; não gasta uso do link; nome obrigatório sem destinatário; lote exige
    `expectedVersion`); `setCommentDone` ("Marcar como feito", só pedido do cliente com `ulid`).
  - `actions/rounds.ts` (novo): "Não contar esta rodada" / "Contar esta rodada de novo" (policy
    `manageRounds` da F0; trava o post FOR UPDATE; auditoria `revision_round_excluded/included` com
    `has_reason`, nunca o texto do motivo).
  - `media.ts`: variante `v` da URL assinada do link (o original, só vídeo, só do post e da versão do
    link; 206 com `Range`).
  - `comments-view.ts`, `queries.ts`, `queue.ts`, `magic-link.ts`, `notify.ts`, `form-actions.ts`,
    `posts/queries.ts`, `portal/queries.ts`: entregas, rodadas, "O que mudou na V2", campos de revisão em
    cada comentário (entrega, "Vídeo 1", `[0:12]`, "Feito", "vídeo removido do post") e o aviso à
    equipe "Rodadas: 3ª rodada; o combinado é 2." no e-mail da decisão.
  - `rate-limit.ts`: limites do comentário pelo link (por link e por IP, no Redis real).
  - Server Actions (`src/app/_actions/approvals.ts`): `comentarPorLink(token, prev, fd)`,
    `marcarComoFeito(postUlid, commentUlid, done)`, `naoContarRodada(postUlid, prev, fd)`.
- **Telas:**
  - `src/components/video/video-review-player.tsx` (novo): `VideoReviewProvider` + `VideoReviewPlayer`
    (seletor "Entrega", abas "Mídias do post", `<video preload="metadata" playsInline>` com
    `aria-label` "Vídeo 1 de 2", tempo à vista, "Voltar 5 s", "Avançar 5 s", "Comentar neste momento"
    com o tempo em `aria-describedby`, região viva só ao pausar ou saltar, "Tentar de novo" no erro,
    altura máxima de 60% da tela).
  - `src/components/video/timecode-button.tsx` (novo): `TimecodeButton` ("Ir para 0:12 do vídeo 1":
    troca de entrega se preciso, pausa e foca o vídeo) e `ReviewCommentMeta` ("V2 · Vídeo 1 · 0:12",
    "Feito", "Ver vídeo da V1", "O vídeo da V1 não está neste link").
  - `post-comment-form.tsx`: `VideoMomentFields` ("Sobre qual mídia", "Momento do vídeo (m:ss)", "Usar o
    momento atual") e `CommentDoneButton`.
  - Página do post (painel), página do post (portal), link mágico (post e lote), fila de aprovações:
    player no lugar da grade quando há vídeo que toca; "Rodadas de ajuste" e "Entregas" (com "Não contar
    esta rodada") no painel; contador e aviso de rodada extra no portal, no link e na fila (selo
    "Rodada 1 de 2"/"Rodada extra"); "O que mudou na V2"; "Comentar" no link (só `decide`/`comment`).

## Decisões e desvios (para a ARQUITETURA §41)

- **Erros do link no comentário:** revogado → 404; vencido ou post editado (versão diferente da do link)
  → 410; esgotado (`used_count`) não impede comentar (ler a página já conta o uso; o comentário não);
  link `view` ou destinatário rebaixado → 403; lote com versão diferente da do cartão → 409; post já
  decidido → 409 com "Os comentários desta versão estão fechados".
- **Ordem de travas do comentário pelo link:** post FOR SHARE → pessoas (`users → client_user →
  approval_guests`, como a A1) → link. A decisão continua na ordem A.8.
- **`clientRestrictedContext` não foi usado** (desvio de V.4.2): o caso de uso do link monta o ator a
  partir do link e confere tenancy pelo `client_id` do link e da mídia; não há sessão para restringir.
- **Nomes:** `revisionStateOfPost`/`revisionStates` no lugar de `revisionSummary*` da ESPEC (o retorno
  junta entregas, rodadas e limite).
- **Rótulo da mídia na fila** sem posição conhecida cai em "Vídeo"/"Foto".
- **Player só com vídeo que toca** (`hasPlayableVideo`): vídeo sem arquivo original (processando, falho,
  importado sem arquivo) deixa a tela na grade de sempre, com a reserva "Sem miniatura"/"Processando…"
  (TELAS-429, `tests/e2e/aprovacao.spec.ts` continua valendo). Post sem vídeo também fica na grade.
- **"Comentar" continua sendo o botão do formulário;** "Comentar neste momento" é botão do player: pausa,
  põe o momento e a mídia no formulário e o foco no texto.
- **Lote:** cada cartão tem "Comentar este post" (detalhes; o player só monta quando aberto); o pedido de
  ajuste continua só na tela do post.
- **Portal vê a mídia de V anterior:** `postsDeliveringMedia` deixa o usuário do cliente abrir pela
  `/api/midia` o original de um vídeo que esteve numa entrega já enviada a ele (sem isso, "Ver vídeo da
  V1" daria 403).
- **E2E com WebM (VP8):** a ESPEC pedia MP4; o Chromium do Playwright não toca H.264, então o spec gera
  com ffmpeg um WebM de 20 s e grava `mime_type = 'video/webm'`. A rota é a mesma do MP4 de produção.
- **Motivo de "Não contar esta rodada"** é só da equipe: nunca vai ao portal, ao link, ao e-mail nem à
  auditoria (que guarda `has_reason`).

## Arquivos fora da lista da trilha (registrar na integração)

- `src/app/aprovar/[token]/page.tsx` e `src/app/aprovar/lote/[token]/page.tsx`: passam
  `commentAction={comentarPorLink.bind(null, token)}` (e `canComment`/`needsName` no lote). A regra 3 de
  `tests/unit/ui/action-connection-coverage.test.ts` proíbe importar a Server Action dentro do componente.
- `src/server/modules/media/delivery.ts`: `postsDeliveringMedia` na policy de entrega (portal e V antiga).
- `src/shared/approval-queue-view.ts`: campos de entrega e rodada no cartão da fila.
- `src/server/mail/templates/definitions.ts` e `approval-decided.tsx`: linha `roundNote` no e-mail da
  decisão à equipe.
- `tests/unit/approvals/approval-rules.test.ts`: a expectativa de `commentSchema.parse` ganhou
  `mediaUlid: null, timecode: null` (contrato novo do schema; nada mais mudou no teste).
- `tests/helpers/video-review.ts` (novo): `recordVersionSnapshot`, `videoPost`, `newVersionWith`.

## MANUAL

Nenhum teste de `tests/unit/docs` pediu rótulo novo; o MANUAL não foi tocado. Para a X3 (§22 nova):
"Comentar num ponto do vídeo" (pause, toque em Comentar neste momento, escreva, Comentar), "Entregas
V1/V2" (seletor Entrega; "Ver vídeo da V1"), "Rodadas de ajuste" e "Não contar esta rodada" (motivo só
para a equipe), "Marcar como feito" e "O que mudou na V2", "Comentar pelo link" (Só para comentar não vê
Aprovar), e a orientação de subir o export leve do vídeo (até 100 MB, sem transcodificação).

## Para a PENDENCIAS (X3)

Vs lado a lado; marcadores dos comentários na barra do vídeo; legenda `.vtt`; conta a receber
pré-preenchida da rodada extra; "Anexar referência" no comentário; "mudança de escopo" separada de rodada.

## Para a X1 (LGPD)

O comentário exporta `ulid`, `timecode_ms` e o ULID da mídia (nunca o id); a entrega exporta
`round_excluded_reason` (texto livre, na lista da F416 se ela cobre `approvals`).

## Testes

- Unit: `tests/unit/rules/video-review.test.ts`.
- Integração: `tests/integration/approvals/video-comments.test.ts`, `magic-link-comments.test.ts`,
  `revision-rounds.test.ts`, `approval-media-video.test.ts`.
- E2E (celular 390/320 e desktop, teclado): `tests/e2e/revisao-video.spec.ts` (painel, link de quem
  decide, link "Só para comentar", portal com V2).
