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
- PIN por e-mail (código de uso único), agora que o núcleo `email-otp` existe (ARQUITETURA §35).
- "Remover acesso" de alguém da equipe da agência: o diálogo diz só que a pessoa perde o acesso;
  se havia link de galeria no e-mail dela para aquele cliente, quem avisa é o retorno depois da
  remoção. Avisar antes é trocar o texto desse ramo de `MESSAGES.memberUnlinkConfirm` e o e2e
  `tests/e2e/clientes.spec.ts` que o confere (ARQUITETURA §36, "Polimento da Fase 2").

## Fase 3 — Comercial (orçamentos e contratos)

### Antes de usar com clientes

- **Revisão jurídica.** A minuta `contrato-v1` (`src/shared/rules/commercial/contract-clauses.ts`)
  e os textos de aceite e assinatura (`aceite-v1`, `assinatura-v1`, em `messages.ts` e
  `contract-flow.ts`) precisam da revisão do advogado da RecJota antes do primeiro contrato real.
  Mudança de texto sobe a versão do modelo (o documento já enviado guarda o texto da época). Os
  testes recusam "cartório" e a Lei 14.063 como base (ARQUITETURA §37).
- **Versão PJ do `contrato-v1` (dado que falta; decisão do dono de 27/12/2026, "Clientes mais
  cnpj").** Como a maioria dos clientes é PJ, a versão entre empresas vai ser a mais usada. O texto
  não muda até o advogado olhar (`docs/ESPEC-FASE-5.md`, D-D5); quem resolve é o advogado, antes do
  primeiro contrato PJ real. Ele confere: a declaração de atividade profissional da cláusula 11, que
  substitui os 7 dias de arrependimento; a cláusula 16 sem a ressalva do domicílio do consumidor; a
  multa de 2% e os juros de 1% ao mês das Configurações › Comercial aplicados a PJ; e se clínica
  pequena ou médico com empresa de uma pessoa pode ser tratado como consumidor (a pesquisa só
  sustenta que a PJ "muitas vezes" não é consumidora e que o STJ abranda isso quando há
  vulnerabilidade; `docs/PESQUISA-CAMPO.md`, "Consumidor, arras e juros"). Mudança de texto sobe a
  versão do modelo.
- **CNPJ da contratada.** Configurações › Comercial nasce sem CNPJ (decisão C-D16): o dono
  cadastra o número real antes do primeiro envio; sem ele, nenhum orçamento ou contrato sai. Um
  banco que já tinha gravado o CNPJ do material da marca (que não fecha o dígito verificador)
  mostra o aviso até alguém salvar o número certo.
- **Senha do papel do banco.** Antes da primeira subida com a migration 0011 (revisão C16),
  preencher `APP_DB_PASSWORD` no `.env` (DEPLOY, seção 4): o `migrate.js` cria o papel
  `app_recjota` (só leitura e escrita de linhas, sem DDL) e o `web` e o `worker` passam a usá-lo.
  Sem ela, o `docker compose up -d` recusa subir.

### Deixado pelas frentes da Fase 3 (revisão C15/C16 ou depois)

- **Botão "Conferi o comprovante" sem tela.** Depois de uma restauração, o orçamento ou o
  contrato marcado mostra o aviso e bloqueia enviar, revisar e gerar contrato; o aviso manda tocar
  em "Conferi o comprovante", mas o botão não existe nas páginas (o caso de uso
  `clearRestoreAttention`, de `src/server/modules/commercial/restore.ts`, está pronto e testado).
  Pôr o botão (owner/admin) nas páginas do orçamento e do contrato, com e2e. Até lá, o MANUAL
  manda falar com quem cuida do servidor.
- **"Reenviar link" do orçamento perde o link novo.** `reenviarLinkDoOrcamento` devolve o link de
  uso único e chama `refresh()`: a reemissão revoga a linha antiga e o botão dela some, levando o
  painel com o link novo antes do toque (o e-mail com o link sai mesmo assim). Mostrar o painel do
  link novo fora da linha, ou na linha nova pela chave do link emitido, como o "Enviar orçamento"
  (`refreshUnlessOk`, ARQUITETURA §37).
- **Pedido de conversão do gestor sem tela.** "Pedir para cadastrar o cliente" grava
  `LeadConversionNeeded` para owners e admins, mas nenhuma tela lê essas notificações (sino ou
  lista no hub).
- **Alerta de integridade só no log.** Documento guardado cujo hash não confere (página não mostra
  nada, `alert: 'commercial_integrity'` no log): ligar a um alerta da Saúde do sistema.
- **Anexo enviado e nunca usado.** O print do aceite informado que não virou aceite fica no disco
  (`*/comercial/anexos/*`); falta a limpeza diária (mais de 24 h sem aceite).
- **Portal no celular.** "Contratos" fica fora da barra de baixo (E.1 I2): o caminho é o cartão do
  "Seu painel" ou o link "Ver orçamentos e contratos". Se o portal ganhar um menu "Mais" no
  celular, "Contratos" entra nele. Entre 640 e ~870 px o menu de cima tem sete itens e os rótulos
  podem encolher.
- **Data crua no portal.** A mensagem de orçamento vencido do portal (`portalStateError`) mostra a
  validade como AAAA-MM-DD; a do link já escreve por extenso.
- **e2e do contrato com vários workers.** `seedKnownCode` (`tests/e2e/commercial-helpers.ts`) troca
  o código do desafio aberto mais novo do e-mail; dois testes de contrato ao mesmo tempo com o dono
  DEMO poderiam trocar o código um do outro. Hoje rodam com `--workers=1`; para paralelizar, o seed
  passa a devolver o ULID do desafio.
- **Exclusão LGPD × contrato assinado no mesmo instante.** A caixa "Já baixei os PDFs assinados…"
  é conferida pela contagem antes da exclusão; um contrato assinado entre a contagem e a exclusão
  passa sem a caixa (a caixa é aviso, não trava).
- **Orçamento cancelado depois de liberado** mantém os títulos já gerados no financeiro (a baixa
  ou o cancelamento é manual). Automatizar só se a RecJota pedir.
- **Teto de desafios travados (C15-08, baixa).** Falta um teto acumulado por signatário ou link
  (por exemplo 3 desafios travados em 24 h) que suspenda o link, grave evento na trilha e avise a
  equipe. Pede um motivo novo de revogação (`CommercialLinkRevokedReason`), tipos novos de evento e
  de notificação, a tela de "link suspenso" e a decisão de quanto tempo a suspensão dura. Até lá
  valem os limites atuais: 6 envios de código por hora por e-mail, 3 a cada 15 min por link, 20
  verificações a cada 15 min por IP e 5 tentativas por desafio.
- **Cadeia da trilha sem chave.** A cadeia é SHA-256 sem chave. Com o papel do banco só com DML e
  as guardas de `DELETE`/`UPDATE` (revisão C16), recalcular a cadeia exige o dono do banco. Um HMAC
  (`deriveKey('commercial-chain')`) ou a publicação periódica do último hash fora do banco fecharia
  também esse caso.
- **Condição gigante no PDF.** Cada bloco de condição tem `break-inside: avoid`; uma condição
  sozinha maior que uma página ainda pode deixar as assinaturas sozinhas na última página. O
  conteúdo realista (sugeridas + 5 a 8 itens a mais) está coberto pelo teste; dividir a condição
  longa em blocos menores fica para quando aparecer um caso real.
- **Corridas semânticas em par.** Aceite × nova versão, × cancelamento, × vencimento às 23:59:59 e
  × exclusão LGPD seguem testados em sequência. Com a trava do orçamento e da versão eles se
  serializam; o teste da ordem de travas prova a ordem, não cada par ao mesmo tempo.
- **e2e da conversão por vínculo.** Contato → cliente que já existe está coberto pela integração
  (`tests/integration/commercial/leads.test.ts` e `pages.test.ts`), não pelo e2e.

### Depois (fora do escopo da Fase 3; ESPEC-FASES-2-4 G.1 e G.12)

- Modelos de cláusula editáveis pela tela, com marcadores `{{…}}` (hoje as cláusulas são código
  versionado, `contrato-v1`).
- Aditivo e rescisão de contrato assinado (hoje: novo orçamento, e o texto da tela diz isso), e
  "Gerar aditivo a partir dos extras do mês".
- Registrar uma assinatura feita fora do sistema (papel ou outra plataforma).
- Dossiê .zip do documento (HTML, PDFs, trilha e evidências num arquivo só).
- Conferência semanal das trilhas e comando `commercial:verify` na CLI.
- Guardar os contratos assinados depois da exclusão LGPD do cliente (decisão do advogado; hoje
  saem junto, com o aviso e a caixa na tela).
- Desconto por item e teto de desconto para o gestor.
- Funil de contatos e limpeza automática dos perdidos.
- Testemunhas e carimbo de tempo RFC 3161 (hoje: hora do Postgres + NTP + e-mail com o hash às
  partes, decisão D16).
- Código por SMS para quem não usa e-mail (hoje: aceite informado pela agência).

## Fase 4 — Financeiro

### Antes de usar com clientes

- **Link do Emissor Nacional.** "Abrir Emissor Nacional ↗" (Registrar nota emitida) vai a
  `https://www.nfse.gov.br/EmissorNacional` (`FINANCE_SCREEN_ROUTES.emissorNacional`, em
  `src/shared/finance-screens.ts`). Confirmar o endereço com o contador antes da primeira nota.
- **Emissor Nacional em Recife (dado que falta).** O regime é Simples Nacional (decisão do dono de
  27/12/2026). Quem resolve é o contador: Recife já está 100% no Emissor Nacional para ME/EPP do
  Simples? A pesquisa registra, por fontes secundárias, a obrigação das ME/EPP do Simples no padrão
  nacional desde 1º/11/2026 e pede conferir se houve nova prorrogação (`docs/PESQUISA-CAMPO.md`,
  "NFS-e" e NF-01). Nada no código depende da resposta: ela confirma o fluxo da nota (emitir no
  Emissor Nacional e registrar no sistema).
- **Chave Pix e recebedor.** O Proprietário cadastra a chave, o nome do recebedor e a cidade na
  parte "Chave Pix" das configurações do financeiro (pede a senha). O CNPJ que a página de
  cobrança mostra para conferir o recebedor vem de Configurações › Comercial; sem ele, a página
  mostra só o nome. Conferir nome e chave numa cobrança de teste, pagando pelo aplicativo do banco
  antes de mandar o primeiro link a um cliente.
- **Alíquota e dia do DAS.** A provisão de imposto do fluxo de caixa usa a alíquota efetiva e o
  dia do DAS que o contador informar (parte "Imposto" das configurações do financeiro); sem a
  alíquota, a provisão aparece como indisponível.
- **Alíquota efetiva do DAS (dado que falta).** O dono confirmou o regime em 27/12/2026 ("Regime
  simples nacional, banco sicob"), mas a alíquota efetiva não foi informada. Quem informa é o
  contador; o sistema não inventa número (no Simples, a agência fica no Anexo III ou no V, conforme
  o Fator R, e a alíquota efetiva muda ao longo do ano). Até lá, a provisão do DAS no fluxo de caixa
  fica indisponível. Hoje a parte "Imposto" só salva com uma alíquota (o dia do DAS não salva
  sozinho) e a mensagem de erro dá "6,00" de exemplo: não salve número que o contador não deu. Sem
  salvar, vale o padrão: alíquota em branco e DAS no dia 20. A trilha D1 de `docs/ESPEC-FASE-5.md`
  (D-D6 a D-D8) deixa a alíquota em branco, troca o exemplo por um neutro e mostra "não informada".

### Deixado pelas frentes da Fase 4

- **Título anonimizado em aberto.** Na exclusão LGPD, o a receber que fica (com recebimento,
  mesmo estornado, ou com nota) continua em aberto se não foi quitado (literal da H.9). A projeção
  já o tira e a régua não o alcança (sem cliente). Decidir se a tela oferece "Cancelar" para ele
  ou se a exclusão o cancela.
- **A pagar ligado ao cliente excluído.** Desde o F4-16 (F415-01) a exclusão LGPD tira do a
  receber, dos recebimentos, das notas e do histórico todo texto livre que podia citar o cliente
  (ARQUITETURA §38, "Revisão adversarial da Fase 4"). O a pagar ligado ao cliente só perde o
  `client_id`: descrição, observação, favorecido e motivo do cancelamento são da agência e ficam
  (um "Fotógrafo do evento da Clínica Sol" continua escrito). Revisar com o advogado se esse texto
  também precisa sair na exclusão.
- **CNPJ do recebedor sem senha (F415-06).** O documento que a página `/pagar` mostra para o
  pagador conferir o recebedor vem de Configurações › Comercial (`contractor_document`), que o
  owner e o admin trocam sem senha e sem aviso aos proprietários — ao contrário da chave Pix (só o
  owner, com senha, limite de tentativas e aviso a todos os owners). Não desvia dinheiro (a chave
  do BR Code não muda) e a troca fica no `activity_log`, mas um CNPJ trocado pode fazer um golpe
  parecer legítimo. Ficou de fora do F4-16 por não ser pequeno: escolher entre (1) avisar os
  owners quando o documento mudar (tipo de notificação, modelo de e-mail e texto novos) ou (2)
  guardar o documento do recebedor nas configurações do financeiro, com a mesma proteção da chave
  Pix (e decidir de onde o contrato passa a ler o CNPJ).
- **"Mais" do financeiro.** "Exportar" e "Configurações" ficam como os dois últimos chips da
  barra de abas, não num menu "Mais" (H.7): assim a aba atual continua visível e tudo funciona sem
  JavaScript. Se a RecJota preferir o menu, é só trocar a renderização em `FinanceTabs`.
- **"Registrar recebimento" pede JavaScript.** O formulário do recebimento usa JavaScript (resumo
  vivo e o comprovante, que sobe depois pela rota de anexos ligado ao recebimento); as outras
  telas do financeiro funcionam com o formulário puro.
- **`CopyButton` sem teste unitário.** O projeto não tem jsdom; os dois desfechos (copiado e
  recusado) estão no `cobranca-publica.spec.ts`.
- **"Falar no WhatsApp" da página de cobrança** usa o número de `SITE.whatsapp`, como as outras
  páginas públicas, e não um número por agência.
- **Importador e financeiro sozinho.** O `assertEmpty` do importador só olha as tabelas do
  Laravel. Um banco com dados só do financeiro da agência (contas, categorias, a pagar sem cliente
  e sem autor) não é recusado. Não há conflito de chave (o importador não escreve nessas tabelas),
  então ficou como está.
- **Plano de volta perde o financeiro.** O Laravel não tem financeiro: o `posts:laravel-rollback`
  recusa com qualquer título, fee ou nota até receber `--aceito-perder-financeiro`, e o DEPLOY 6.14
  manda exportar antes com `finance:export`. Os dados exportados não voltam sozinhos se a troca for
  refeita.

### Depois (fora do escopo da Fase 4; ESPEC-FASES-2-4 H.1 e H.12)

- Multa e juros calculados no título (cláusula da Fase 3 + revisão jurídica); hoje juros, multa e
  desconto entram à mão no recebimento.
- Fator R.
- Transferência entre contas, incluindo pagar a fatura do cartão de uma vez.
- Comprovante enviado pelo pagador (hoje: "Já paguei, avisar a RecJota" sem anexo).
- Renegociação de títulos.
- `.zip` para o contador (hoje: os dois CSV).
- Recibo e notificação de cobrança em PDF (com `src/server/documents/`).
- Retirada planejada na projeção e rateio de overhead na margem.
- Importação de OFX e conciliação (o txid do Pix e o código do título já estão prontos para o
  casamento). **OFX do Sicoob (dado que falta):** o banco PJ é o Sicoob (decisão do dono de
  27/12/2026), e o dono não pediu a importação. Antes de fazer, o dono separa um extrato real do
  Sicoob e alguém confere: se o banco exporta OFX; se cada lançamento tem um identificador estável
  (FITID), para a mesma linha não entrar duas vezes; se o txid do Pix aparece no histórico do
  lançamento; e a codificação do arquivo (acentos).
- Expurgo do que fica pela retenção fiscal depois dos 5 anos (o primeiro prazo vence em 2031).

## Fase 5 — Aprofundamento

### Dados que faltam e conferências externas (ESPEC-FASE-5, F.4)

Não mudam o desenho da Fase 5: até a resposta, o sistema cita menos, mostra "indisponível" ou fica
com o padrão conservador. Os dados que faltam do comercial e do financeiro estão nas Fases 3 e 4
acima (versão PJ do contrato, Emissor Nacional em Recife, alíquota do DAS, OFX do Sicoob).

- **Textos oficiais do CFM.** Antes de citar em tela os art. 4º, 5º, 6º e 9º da Res. CFM
  2.336/2023 e o manual da Codame, alguém lê o texto oficial e confere. A pesquisa só teve fontes
  secundárias para esses artigos (verificação parcial; os bloqueios de rede impediram a leitura
  integral) e não confirmou a extensão da identificação às redes sociais (art. 6º), que é a base da
  escolha "em cada peça" ou "basta na bio do perfil" (decisão do dono de 27/12/2026, "Deixe a
  escolha de crm para cada cliente"). Até lá, as telas citam só o que a pesquisa confirmou (Código
  de Ética Médica, art. 75; Res. CFM 2.336/2023, art. 14; artigos da LGPD), e identificação e preço
  citam só a resolução, sem número de artigo (`docs/ESPEC-FASE-5.md`, CFM-D18).
- **Termo de imagem para paciente anonimizado fora da área médica.** O advogado diz se é exigência
  legal ou só prudência (a pesquisa só tem um parecer regional, do CREMAM, de 2018, e a
  observação de que esconder o rosto não basta para anonimizar; `docs/PESQUISA-CAMPO.md`,
  "Clientes (médicos e clínicas) e aprovação de posts"). Até a resposta, fica o padrão
  conservador: o termo é exigido também nesse caso (`docs/ESPEC-FASE-5.md`, F.4).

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

### CSS do build (o defeito fica na dependência)

- O defeito do lightningcss que às vezes apagava uma declaração do tema escuro dos botões
  (ARQUITETURA §15, "CSS do build") continua no lightningcss (1.33.0, usado pelo Tailwind; o
  1.0.0-alpha.72 embutido no Next tem o mesmo código). O `globals.css` saiu da condição que o
  dispara (nenhuma variante dentro de `@apply`) e o `npm run check:css` confere as 33 declarações
  essenciais dos componentes depois de cada build, não o CSS inteiro. Motivo: a correção é no
  lightningcss (a chave da regra removida fica no mapa de regras com a posição velha); falta
  relatar ao projeto, com o caso mínimo (`disabled:`, `aria-disabled:` e `dark:` no mesmo
  `@apply`). Ao atualizar o Tailwind, o lightningcss ou o Next: rodar o build três vezes com o
  `.next` apagado e conferir que o `check:css` passa e que os `.css` saem iguais (mesmo hash).
- **A checagem junta todos os `.css` antes de conferir (baixa).** Com vários arquivos, uma regra
  essencial certa num deles esconde a mesma regra quebrada noutro. Hoje não acontece: o
  `next build` limpa o `.next` e o `globals.css` cai num chunk só. Motivo de ficar: conferir
  arquivo por arquivo pode dar alarme falso se o Next um dia dividir o `globals.css` em chunks, e
  isso pararia o deploy; falta medir antes. Correção sugerida: avisar quando o mesmo seletor
  essencial aparece em mais de um arquivo, com um teste de pasta com uma build boa e uma quebrada.
- **A lista da checagem não cobre todos os estados (baixa).** As 33 declarações cobrem o tema
  escuro de todos os componentes e o hover escuro, onde o defeito apareceu. Ficam de fora os
  hovers claros do `.btn-secondary`, `.btn-ghost` e `.btn-danger`, os contornos de foco, a
  opacidade do desabilitado, o anel de foco do `.input` e a cor clara do `.label` e do
  `.eyebrow`. Correção sugerida: incluí-los na lista de `scripts/check-built-css.mjs`.

### Revisão do papel de runtime (deixado de propósito)

- **Exceção de cascata por profundidade (AUD-01, item 3).** As guardas de DELETE da 0009/0011
  ainda reconhecem a cascata por `pg_trigger_depth() > 1`, e a cabeça da trilha só muda com
  `pg_trigger_depth() >= 2`. O contorno (gatilho em tabela temporária) foi fechado pelos
  privilégios: o papel do app não tem, direto nem herdado, TEMP nem CREATE em esquema nenhum (o
  `ensureRuntimeRole` tira o TEMP de PUBLIC e recusa o papel que tem CREATE no banco ou num
  esquema, ou que pertence ao dono das tabelas, do banco ou de um esquema, VV11-03) e não tem
  DELETE na trilha nem no aceite. A pertença só com SET ROLE a outro papel que tem TEMP ou CREATE,
  e a pertença (com ou sem herança) a um papel superusuário, não são recusadas; elas exigem um
  GRANT manual do administrador (abaixo, VVV-02). Mas a profundidade 2 continua ao alcance do app
  por qualquer pai que ele pode apagar (cliente, contato, orçamento em rascunho): a cascata da chave estrangeira roda como o
  dono. O que segura a prova é o documento numerado não poder ir para um pai descartável (VER-03,
  0013: orçamento e contrato emitidos não trocam de cliente, contato, orçamento nem aceite, e o
  contato convertido não sai fora da exclusão do cliente; desde a 0016, o aceite só aponta para a
  versão congelada do próprio orçamento, VV11-01); uma ligação nova até um documento numerado
  precisa de guarda igual. Trocar a regra por "o pai já não existe" e passar a função
  que avança a cabeça para SECURITY DEFINER conferindo o último seq é defesa a mais; exige uma
  migration que reescreve as funções e reprova a exclusão LGPD se a ordem das cascatas mudar,
  então fica para uma rodada com tempo de teste próprio.
- **Suíte do Vitest com o papel restrito (resto do AUD-05).** O e2e (local e o job `checks` do CI)
  já roda o servidor e o worker com o papel só de leitura e escrita (`recjota_e2e_app`, criado
  pelo `scripts/e2e-db.ts` com o dono, como o serviço `migrate`), e o smoke do job `docker` sobe o
  web e o worker como `app_recjota`; com o papel restrito, o `lgpd.spec.ts` reprova a versão do
  VER-01. A suíte de integração do Vitest continua como superusuário (ela clona um banco por
  processo e desliga gatilho em alguns preparos): o caminho do papel do app nela é coberto pelos
  testes de `runtime-role.test.ts` (exclusão LGPD pela CLI e pela tela, recusas das guardas) e pela
  varredura `tests/unit/db/append-only-dml.test.ts`. Levar a suíte inteira para o papel restrito
  pede separar, em cada teste, o preparo (dono) da operação (app).
- **Porta do recebimento na exclusão LGPD (0012) — fechada na 0015 (achado V11-02).** O texto
  daqui dizia que a marca forjada `recjota.finance_erase_client` só alcançava recebimento de
  cliente já excluído. Não era só isso: o papel do app anonimizava o título de um cliente vivo
  (`anonymized_at` e `client_id` nulo), reescrevia com a marca a observação, o motivo do estorno e
  quem registrou e estornou o recebimento, e devolvia o título ao cliente na mesma transação. A
  0015 levou a anonimização dos títulos e a limpeza dos recebimentos para a função do dono chamada
  no DELETE do cliente (`clients_finance_entries_erase`, como o histórico na 0014), tornou o
  `anonymized_at` definitivo (não muda, não volta a nulo, o título não volta a ter cliente) e só
  abre a porta do recebimento com o dono da tabela no comando (ARQUITETURA §38, "Anonimização do
  título só no DELETE do cliente"). A 0015 sozinha não bastava (achado VV11-02): o papel do app
  passava o título com recebimento do cliente vivo para um cliente descartável e apagava o
  descartável, e o banco anonimizava para sempre o título e apagava a observação do recebimento. A
  0016 recusa a troca direta de um cliente para outro no título com recebimento ou nota
  (`finance_entries_client_guard`; ARQUITETURA §38, "Título com recebimento ou nota não troca
  direto de um cliente para outro"). Com as duas, o papel do app não anonimiza título por UPDATE,
  não reescreve recebimento com a marca e não passa direto a um descartável o título com
  recebimento ou nota de um cliente vivo. A rota pelo cliente nulo (o título fica sem cliente como
  a pagar e depois vai para o descartável) não é recusada pelo banco: nenhum caso de uso faz isso,
  e ela exige o papel do app rodando SQL arbitrário (abaixo, VVV-01). O que fica: o papel
  do app ainda tem UPDATE em `finance_payments` por causa do estorno, e o estorno continua sendo
  dele (o `finance_payments_guard` aceita só o estorno, uma vez, e as chaves que viram nulas quando
  a pessoa sai); e o título sem recebimento nem nota troca de cliente, porque o app já pode
  apagá-lo.
- **Título com recebimento ou nota pela rota do cliente nulo (VVV-01, baixa).** O
  `finance_entries_client_guard` (0016) só olha a troca com `OLD.client_id` e `NEW.client_id`
  preenchidos. Com SQL à mão, o papel do app ainda leva a um cliente descartável o título de um
  cliente vivo passando pelo nulo: o a receber com recebimento vira a pagar sem código e sem
  cliente (o `finance_entries_client_check` aceita o a pagar sem cliente) e, num segundo UPDATE,
  volta a receber com o código e o descartável; o a pagar com pagamento vai ao nulo e depois ao
  descartável, e vira a receber. O título só com nota tem ainda a rota pela nota, sem passar pelo
  nulo: tirar a nota (UPDATE só de `invoice_id`), trocar o cliente (o título já não tem nota nem
  recebimento) e repor a nota (o gatilho só olha `client_id`, e nada confere o cliente da nota nem
  impede trocar o `client_id` da própria nota). Apagar o descartável faz a função do dono
  anonimizar o título para sempre e apagar a observação do recebimento. Motivo de ficar: nenhum caso de uso grava cliente
  ou direção num título que já existe (só a exclusão LGPD anula o cliente), e o caminho exige o
  papel do app rodando SQL arbitrário (injeção ou web comprometido). Correção sugerida, numa
  migration nova: no `finance_entries_client_guard`, recusar `NEW.client_id IS NOT NULL AND
  NEW.client_id IS DISTINCT FROM OLD.client_id` quando o título tem recebimento ou nota (o cliente
  virar nulo continua livre) e, talvez, a troca de `direction` nesse título; estender o gatilho a
  `UPDATE OF client_id, invoice_id` e recusar ligar ao título uma nota cujo
  `finance_invoices.client_id` difere do do título, com o `client_id` da nota imutável depois de
  preenchido; as duas rotas (nulo e nota, em comandos separados) entram no teste "VV11-02: …" de
  `runtime-role.test.ts`.
- **Poderes alcançados só com SET ROLE e privilégios fora do DML (VVV-02, baixa).** O
  `ensureRuntimeRole` recusa privilégio direto ou herdado (os atributos de administração, CREATE no
  banco ou num esquema) e a pertença, mesmo só com SET ROLE, ao dono das tabelas, do banco ou de um
  esquema; os atributos de administração são olhados só no próprio login. Não recusa: a pertença
  a outro papel que é superusuário, com ou sem herança (o atributo nunca é herdado e só vale depois
  do `set role`; depois dele, o app liga `session_replication_role = replica`, que desliga todos
  os gatilhos); a pertença só com SET ROLE (`with inherit false, set true`) a papel que tem TEMP
  no banco ou CREATE num esquema (o
  `has_*_privilege` só conta privilégio herdado; com o SET ROLE o app cria tabela temporária,
  função e gatilho e apaga um documento numerado pela exceção de cascata); TRUNCATE e TRIGGER
  dados por GRANT manual (`grant all on all tables`: o `revokeRuntimeEscapes` só tira
  UPDATE/DELETE das tabelas só de inclusão, e o `truncate … cascade` não passa pelos gatilhos de
  DELETE); e a pertença a `pg_execute_server_program` (o `copy … to program` roda um comando no servidor do banco; na
  sonda, um `psql` como superusuário). Motivo de ficar: tudo isso exige um GRANT manual do
  administrador, o mesmo pré-requisito do V11-03 e do VV11-03. Correção sugerida: no
  `refuseInheritedPowers`, olhar todo papel que o login alcança (`pg_has_role(login, r.oid,
  'MEMBER')`, o grupo `recjota_runtime` incluído) e recusar se algum tem atributo de
  administração, CREATE ou TEMP no banco, CREATE num esquema fora de `pg_temp*` e `pg_toast*`, ou
  é `pg_execute_server_program`, `pg_write_server_files` ou `pg_read_server_files` (regra mais
  simples: recusar toda pertença do login que não seja ao `recjota_runtime`, e o grupo pertencer a
  alguém); no `revokeRuntimeEscapes`, tirar TRUNCATE, TRIGGER e REFERENCES de todas as tabelas do
  public do grupo e do login (ou recusar se `has_table_privilege` der TRUNCATE ou TRIGGER); um caso
  de cada no `it.each` do poder de administração.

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
- E-mail real (11.8): SPF, DKIM e DMARC do domínio do remetente, chegada na
  caixa de entrada (APROVACAO-184) e o código de 6 números do aceite chegando
  em menos de 1 minuto no Gmail e no Outlook (sem ele, o cliente não aceita nem
  assina).
- PDF mensal (11.9): "Gerar PDF" e o envio do dia 1 com dados reais.
