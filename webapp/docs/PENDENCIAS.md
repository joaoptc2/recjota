# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase E — Revisão

### Fase E — menores da última verificação do E1 (aprovada)

- Exportação LGPD em duas abas: todas usam o mesmo cookie
  `rj_export_started` (Path=/) e cada clique o apaga antes do envio; com
  duas abas exportando juntas, uma fica em "Gerando o .zip…" sem o aviso
  "O download do .zip começou" (`client-data-section.tsx`). Cookie próprio
  por envio e e2e com duas páginas.
- `posts:after-restore`, papel de pessoa do cliente: a linha para refazer o
  papel pela tela (`roleToRedoLine` em `cli/commands.ts`) manda sempre a
  Configurações › "Usuários da agência", que só lista a equipe; o papel de
  Aprovador/Visualizador se muda na página do cliente. Destino conforme o
  tipo de usuário, o mesmo na abertura da 8.4 e no 6.9 do DEPLOY, e teste
  com papel de cliente promovido.
- `posts:before-restore` promete, para cada proprietário rebaixado, que o
  after-restore "o rebaixa de novo", mas o after-restore mantém o que seria
  o último proprietário ativo; dizer "se outro proprietário continuar ativo
  no banco restaurado", como o SQL do Laravel.
- Foco depois de entrar: na navegação suave, o anunciador de rotas do Next
  (aria-live assertive) lê "Painel" e o foco no `<h1>` lê de novo. Evitar a
  leitura dupla ou registrar a decisão no §15 (o `FocusAfterNavigation` tem
  o mesmo padrão).
- e2e "navegar pelas páginas renova o cookie junto com a sessão do banco"
  (PUSH-SESSAO-COOKIE, `acesso.spec.ts`): falhou 1 em 96 com
  `--repeat-each=4 --workers=4` (validade do cookie 1 s maior que a do
  banco: renovação depois da leitura). Comparar com a leitura do banco
  feita depois que a página assentou.

### Fase E — menores da última verificação do E2 (aprovada)

- Marcação de divergência: o §32 ("Marcação final") diz que divergência por
  decisão fica [ ], mas 28 itens do E2 ficaram [x] com nota de divergência
  que descreve uma substituição (AUTH-004, 077, 095, 102, 200, 207, 218,
  304, 308, 316, 323, 324, 333 e TELAS-003, 020, 021, 030, 039, 040, 042,
  047, 067, 108, 189, 206, 380, 390, 401). Ex.: TELAS-108 [x] e TELAS-188
  [ ]; AUTH-077 [x] e AUTH-078 [ ] pelo mesmo motivo. Aplicar a regra ou
  reescrever o §32 com o critério usado, deixando as listas coerentes.
- Forma final do item aberto: a checagem 8 aceita qualquer nota e a 9 deixa
  passar "fica para o E3", "a resolver no passo E3" e "pendente (E3)".
  Treze itens [ ] não têm forma final (AUTH-006, AUTH-147, CLIENTES-165,
  MIDIA-020, 126, 219, 269, 362, TELAS-038, 045, 079, 383, 393), e MIDIA-031
  e MIDIA-342 dizem "divergência" sem a seção. Exigir a forma final em todo
  item [ ] e dar a nota que falta.
- TELAS-422: a nota cita `relatorios.spec.ts` sem título, e só o e2e da
  biblioteca prova a restauração do foco pelo id no Voltar (os de
  calendário, tarefas e fila passam sem o tratamento de popstate). Ajustar a
  nota ou acrescentar o caso.
- Cabeçalhos no prefetch: o matcher do proxy pula requisições com
  `next-router-prefetch` ou `purpose: prefetch`; nesse caminho a página
  avulsa (callback OAuth, 404 do backup) sai sem CSP, nosniff e
  Referrer-Policy, que o E2 tirou de `standalone-page.ts`. A §10 diz o
  contrário. Devolver os cabeçalhos próprios à página avulsa (o do proxy
  vence quando ele roda) e corrigir a §10.
- e2e "teclado: o salvamento automático não tira o foco do "Salvar
  rascunho", e o Enter seguinte salva" (`posts.spec.ts`): estourou 90 s
  uma vez sob carga (16/16 sozinho). O `captureAutosaveTimer` guarda o tick
  e ainda agenda o intervalo real de 20 s; devolver um id falso.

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
  Início) recebem o push. Nenhum Chromium de teste consegue uma inscrição de
  push de verdade (nem o completo no modo headless novo: "permission denied",
  e a inscrição dependeria do serviço do Google), então o e2e usa um
  `PushManager` falso e o envio VAPID é conferido na integração (§23).
- E-mail real (11.8): SPF e DKIM do domínio do remetente, chegada na caixa de
  entrada (APROVACAO-184).
- PDF mensal (11.9): "Gerar PDF" e o envio do dia 1 com dados reais.
