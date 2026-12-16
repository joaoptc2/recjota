# Pendências conhecidas

Itens já identificados e aceitos, com a fase em que serão tratados. Quem
revisar não precisa relatar de novo o que está aqui, a não ser que haja fato
novo. Ao resolver um item, apague-o daqui no mesmo commit.

## Fase E — Revisão

- Triagem final da paridade: os 189 itens abertos com a nota "ainda sem
  teste do webapp que cite este item nem conferência item a item contra o
  código" (a maioria em `paridade/auth-usuarios-permissoes.md` e
  `paridade/telas.md`, mais as páginas de erro e os cabeçalhos de segurança
  em `paridade/clientes-configuracoes-saude-lgpd.md`) — conferir cada um e
  marcar ou registrar a divergência; com eles, as partes sem teste de
  TELAS-378 (autor de comentário "Convidado" e rótulo cru do papel) e de
  TELAS-430 (imagens decorativas com `alt=""`).
- Notas "→ Fase E" que não são da triagem acima nem do dia da troca — cada
  uma termina com teste ou com a decisão registrada:
  - Tela de auditoria por cliente: CLIENTES-068 e CLIENTES-069 (conferir
    cada caminho de gravação e cada model auditado junto com a tela) e
    CLIENTES-072 (a tela em si; no Laravel não existe), mais as menções da
    ARQUITETURA que a mandam para cá (§29, "a auditoria na tela, da Fase E"
    e "auditoria não existe no Laravel (só a exportação): fica → Fase E";
    §30, "Auditoria na tela" e os contratos para o D4, "Tela de auditoria →
    Fase E"). Fazer a tela, ou registrar a decisão de não fazer (como no
    Laravel), e fechar as quatro menções.
  - TELAS-415: conferir que o selo de status (Ativo/Pausado/Encerrado) só
    aparece na lista de Clientes.
  - TELAS-422: e2e do "Voltar" no calendário, na fila de aprovação, na
    biblioteca e nas tarefas (o de Relatórios já existe).
  - TELAS-029 (logo de 36 px contra 32 px no Laravel, "na revisão das
    cascas da Fase E") e TELAS-423 com a menção da ARQUITETURA §18 (lista
    geral de posts e rascunhos sem data, "revisão de interface da Fase E"):
    dar a nota final. A checagem 7 do
    `tests/unit/docs/paridade-consistencia.test.ts` passa a pegar também
    "da Fase E" usado como destino.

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
