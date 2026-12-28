# Produto: o novo escopo da RecJota

Este documento registra a virada de produto pedida em 22/12/2026 e o plano em fases.
A pesquisa que sustenta cada decisão está em `docs/PESQUISA-CAMPO.md` (os códigos
FOTO-, VID-, APROV-, GAL-, FIN-, ORC-, CTR-, COB- e NF- apontam para lá).

## O que muda

O sistema **deixa de publicar no Instagram**. Ele passa a ser o lugar onde a RecJota
organiza o trabalho com cada cliente, do orçamento ao relatório:

1. **Conteúdo e aprovação.** Planejar e estruturar os posts de cada cliente,
   acompanhar as aprovações e marcar o que já foi ao ar.
2. **Galerias de fotos.** Páginas interativas com marca d'água para o cliente escolher,
   comentar e aprovar fotos (e, depois de liberado, baixar).
3. **Comercial.** Orçamentos e contratos no layout da marca, com aceite e assinatura
   eletrônica pelo celular.
4. **Financeiro.** Contas a receber e a pagar, fee mensal recorrente, Pix, fluxo de
   caixa e margem por cliente.
5. **Marca.** Página inicial pública e o sistema inteiro na identidade RecJota
   (ARQUITETURA §33).

## Princípios (vindos da pesquisa)

- **O cliente não cria conta.** Aprovar post, escolher foto, aceitar orçamento e
  assinar contrato acontecem por link no celular, aberto do WhatsApp (APROV-01,
  VID-15, GAL-17).
- **O WhatsApp avisa, o sistema decide.** O link chega pelo WhatsApp com mensagem
  pronta. A decisão fica registrada no sistema, com prova: quem, quando, qual versão,
  IP e navegador (APROV-03, APROV-05, VID-04).
- **Prazo visível e lembrete automático.** Aprovação, seleção de fotos e pagamento
  têm data na tela e lembrete sem ninguém precisar cobrar (APROV-04, FOTO-01, FIN-04).
- **Escopo combinado é escopo contado.** Fotos incluídas, rodadas de revisão e peças
  por mês saem do orçamento e aparecem como contador ("Rodada 2 de 2",
  "25 de 30 fotos") (FOTO-03, VID-03, CTR-02).
- **Arquivo bom só depois do combinado.** A prova é uma cópia reduzida com marca
  d'água em mosaico, e o original só sai depois da liberação (FOTO-05, GAL-03, GAL-16).
- **Publicidade médica com regra.** Checklist CFM antes de pedir aprovação e
  autorização de imagem de paciente ligada à mídia (APROV-12, APROV-13, VID-11).
- **Não virar ERP fiscal.** O sistema não emite NFS-e nem boleto, não calcula
  CBS/IBS e não integra com banco na primeira versão. Ele registra a nota, gera
  Pix copia-e-cola e exporta para o contador (FIN-07, NF-01, NF-02, COB-02).

## Fases

### Fase 1: Organizador (sem publicação automática)

**Feita** (ARQUITETURA §34). O desenho e o plano de implementação das Fases 2, 3 e 4 estão em
`docs/ESPEC-FASES-2-4.md` (peças compartilhadas, modelo de dados, telas, testes e as decisões
que ainda dependem da RecJota, cada uma com o padrão adotado enquanto não houver resposta).

- A publicação automática no Instagram e as rotinas que dependem dela ficam
  desligadas (despachar publicações, checar containers, renovar tokens do Instagram
  e coletar métricas). O código fica guardado atrás de `INSTAGRAM_ENABLED`, desligado
  por padrão.
- Os posts aprovados ou agendados recebem **"Marcar como publicado"**, com a data e o
  link opcional do post no ar. O painel inicial troca os blocos do Instagram
  ("Publicações com falha", "Tokens expirando") por **"Para publicar hoje"** e
  **"Atrasados"**.
- A conexão do Instagram some das Integrações. Google Drive e OneDrive continuam.
- O portal do cliente ganha o **calendário do mês** (hoje "em breve"), com o status de
  cada post em texto e cor (APROV-09).
- Identidade visual e página inicial (feitas: ARQUITETURA §33).

### Fase 2: Galerias de prova e entrega

**Feita** (ARQUITETURA §35 e §36; uso no MANUAL, seção 17). O que ficou para depois, de
propósito, está em `docs/PENDENCIAS.md` ("Fase 2 — Galerias de prova e entrega").

**Decidido em 27/12/2026** (decisões 3 a 6 em "Decisões do dono"; entra na Fase 5, frente G de
`docs/ESPEC-FASE-5.md`). Pacotes de fotos personalizados, com nome, valor, fotos incluídas e preço da
extra. Prazo de escolha vencido vira link expirado, e as fotos ficam no servidor até a agência excluir.
Tempo de guarda configurável, com o padrão "até a agência excluir". A foto extra é cobrada pelo
financeiro, sem Pix na galeria; quando isso entrar, "marcar as extras como pagas" sai, porque o pago
passa a vir do financeiro.

- **Galeria por cliente.** Fotos enviadas para a biblioteca e derivados com marca
  d'água:
  - em mosaico, com texto ou logo;
  - opacidade e tamanho configuráveis;
  - prévia de até 1600 px;
  - regerados se a marca mudar.
- **Acesso por link.** Token longo e revogável, PIN opcional e data de expiração com
  aviso.
- **Seleção.**
  - Coração por foto, com o contador "X de N incluídas".
  - Preço da foto extra, avisado antes da escolha.
  - "Enviar minha escolha" trava a seleção, e só a agência reabre.
  - Comentário por foto, com atalhos ("clarear", "retocar").
  - Vários revisores, e só o decisor envia.
- **Para a agência.**
  - Quem abriu, quando e o que escolheu.
  - "Copiar nomes para o Lightroom" e CSV da escolha.
  - Reabrir a seleção, marcar as extras como pagas e liberar o download.
- **Entrega.** Download por foto e .zip gerado em job, só das fotos liberadas, sem
  marca d'água.

### Fase 3: Comercial (orçamentos e contratos)

**Feita** (ARQUITETURA §35 e §37; uso no MANUAL, seção 19). Antes do primeiro contrato real, o
advogado revisa a minuta `contrato-v1` e os textos de aceite e assinatura, e o dono cadastra o CNPJ
da agência em Configurações › Comercial. O que ficou para depois, de propósito, e o que as frentes
deixaram estão em `docs/PENDENCIAS.md` ("Fase 3 — Comercial").

**Decidido em 27/12/2026** (decisão 7). Clientes são, na maioria, empresas: CNPJ é o padrão do
cadastro e do contratante. O contrato PJ já sai sem as regras de consumidor; o advogado confere essa
versão (PENDENCIAS). O CNPJ como padrão entra na Fase 5 (frente D de `docs/ESPEC-FASE-5.md`).

- **Catálogo de serviços.** Unidade (diária, peça, pacote mensal), preço padrão,
  rodadas incluídas e prazo.
- **Orçamento** no layout do modelo "Orçamento 2026/112":
  - numeração anual;
  - contratante e contratada;
  - itens com descrição;
  - subtotais;
  - condições em blocos (pagamento, prazos, garantia, suporte, validade);
  - validade de 15 dias por padrão;
  - PDF gerado pelo Chromium.
- **Aceite online pelo link.** Nome, CPF/CNPJ e e-mail confirmado por código. O
  registro guarda IP, data e hora em UTC, navegador e o hash do documento aceito.
- **Contrato** a partir do orçamento aceito:
  - cláusulas montadas pelos campos (escopo, rodadas, prazos, licença de uso das
    imagens, LGPD com a clínica controladora e a agência operadora, multa, juros,
    rescisão e foro);
  - assinatura eletrônica simples com código por e-mail e trilha de auditoria;
  - página de evidências no PDF final. A base legal é a MP 2.200-2/2001, art. 10,
    §2º; a Lei 14.063/2020 só serve de referência técnica, porque afasta as relações
    entre particulares.
- O plano de pagamento do orçamento aceito vira contas a receber (Fase 4), e o combinado de
  fotos do contrato assinado pré-preenche a "Nova galeria" (Fase 2).

### Fase 4: Financeiro

**Feita** (ARQUITETURA §35 e §38; uso no MANUAL, seção 20). Antes da primeira cobrança real, o
Proprietário cadastra a chave Pix e o nome do recebedor nas configurações do financeiro (e confere
numa cobrança de teste), informa a alíquota e o dia do DAS que o contador usa, e o contador confirma
o endereço do Emissor Nacional. O que ficou para depois, de propósito, e o que as frentes deixaram
estão em `docs/PENDENCIAS.md` ("Fase 4 — Financeiro").

**Decidido em 27/12/2026** (decisão 8). Regime: Simples Nacional (o imposto aparece como DAS). Banco
PJ: Sicoob (a primeira conta vem sugerida). A alíquota efetiva fica em branco até o contador
informar; nenhum número é inventado. OFX continua para depois. Entra na Fase 5 (frente D de
`docs/ESPEC-FASE-5.md`); até lá, a parte "Imposto" das configurações só salva com uma alíquota, e
quem não tem o número do contador deixa sem salvar (PENDENCIAS).

- **Contas e categorias.** Banco PJ, caixa e cartão. "Retirada dos sócios" fica
  separada de despesa.
- **Lançamentos a receber e a pagar.**
  - Vencimento e status: aberto, pago, vencido ou cancelado.
  - Ligados a cliente e, se quiser, a projeto.
  - Anexo do comprovante.
- **Fee mensal recorrente.** Gera as parcelas por rotina diária idempotente, com aviso
  de reajuste e de fim de vigência.
- **Cobrança.**
  - Pix copia-e-cola e QR (BR Code estático com o código do título, sem API de banco).
  - Lembretes por e-mail antes do vencimento, no dia e depois.
  - Link do boleto emitido no banco, se houver.
- **Fluxo de caixa.** Realizado e projetado em 30, 60 e 90 dias, com a provisão de
  imposto pela alíquota efetiva que o contador informar.
- **Margem por cliente.**
- **Registro da NFS-e** emitida no Emissor Nacional (número, link e PDF), com a lista
  "Recebimentos sem nota".
- **Exportação CSV** para o contador. A importação de OFX fica para depois.

### Fase 5: Aprofundamento

- **Checklist CFM** obrigatório antes de enviar para aprovação:
  - identificação com CRM e RQE;
  - paciente identificável;
  - antes e depois;
  - preço ou promoção;
  - termos de risco ("garantido", "100%").
- **Autorização de uso de imagem de paciente** ligada à mídia. Um post com paciente
  não sai para aprovação sem ela, e peça publicitária com paciente reconhecível fica
  bloqueada mesmo com o termo (Código de Ética, art. 75; Res. 2.336, art. 14).
- **Revisão de vídeo:**
  - comentário preso ao segundo do vídeo;
  - versões V1, V2, V3;
  - contador de rodadas pelo limite do contrato.
- **Aprovadores com papel.** Decisor final, revisor que só comenta e quem só
  acompanha.
- **Pauta aprovada antes da produção** e pedido de material ao cliente com checklist.

## Decisões do dono (27/12/2026)

Respostas do dono às perguntas da pesquisa e um pedido novo (permissões por módulo). O texto entre
aspas é literal. O desenho de cada decisão e a ordem de implementação estão em
`docs/ESPEC-FASE-5.md` (Parte 0 e as frentes indicadas); até a implementação, o sistema funciona como
descrito nas fases acima. As perguntas continuam em `docs/PESQUISA-CAMPO.md` ("Perguntas em aberto
para a RecJota"), com a resposta embaixo de cada uma.

| # | O dono disse | O que muda no sistema | Onde entra |
|---|---|---|---|
| 1 | "Vamos fazer as permissões de forma que eu possa selecionar o que cada usuário tem acesso, com uma lógica de módulos." | Cada usuário ganha a lista de módulos que pode abrir. O papel continua dizendo o que a pessoa faz; o módulo só corta. | todo o sistema (frente P) |
| 2 | "Deixe a escolha de crm para cada cliente" | Cada cliente escolhe se a identificação do médico (CRM com a palavra MÉDICO, RQE) vai em cada peça ou basta na bio do perfil. Padrão: em cada peça. | Fase 5, checklist CFM (frente C) |
| 3 | "Vai ser possível criar pacotes de foto personalizados com valor, quantidade e extra" | Pacote = nome, valor total, fotos incluídas e preço da foto extra. Mora no catálogo do Comercial e pode ser escolhido ou personalizado na galeria. | Fases 2 e 3 (frente G) |
| 4 | "O link não funciona mais mas as fotos permanecem no servidor até que eu exclua" | Prazo de escolha vencido sem escolha enviada = link expirado. Nada é apagado: a agência prorroga, registra a escolha, encerra ou exclui. | Fase 2 (frente G) |
| 5 | "O tempo de guardar vai ser configurável" | Tempo de guarda das fotos de galeria, não entregues e entregues, nas configurações das galerias. Padrão: até a agência excluir. | Fase 2 (frente G) |
| 6 | "A foto extra é cobrada pelo financeiro" | Sem Pix na galeria. A escolha com extras vira conta a receber no Financeiro, na mesma hora em que é enviada. | Fases 2 e 4 (frente G) |
| 7 | "Clientes mais cnpj" | A maioria é PJ (clínicas). CNPJ é o padrão onde há escolha; o CPF continua aceito. | cadastro de clientes e Fase 3 (frente D) |
| 8 | "Regime simples nacional, banco sicob" | Simples Nacional (o imposto aparece como DAS) e banco PJ Sicoob (a primeira conta vem sugerida). A alíquota efetiva do DAS não foi informada: nenhum número é inventado. | Fase 4 (frente D) |

**Aprovação: "qualquer decisor aprova".** Fica o padrão já adotado: qualquer decisor aprova, a
primeira decisão vale para todos e não há aprovação em sequência. A Fase 5 acrescenta o papel de cada
pessoa na aprovação (decide, revisa ou acompanha), por cliente (frente A).

**O que o dono já tinha dito e continua valendo.** O CNPJ da agência o dono cadastra depois (decisão
C-D16, de 23/12/2026, em `docs/ESPEC-FASES-2-4.md`): nenhum CNPJ é inventado nem pré-preenchido, e
orçamento e contrato continuam travados até o cadastro.

**O que ficou sem resposta** (o sistema mostra "indisponível" ou continua travado até lá; lista em
`docs/PENDENCIAS.md`): a alíquota efetiva do DAS (contador), o Emissor Nacional em Recife
(contador), a revisão da versão PJ do contrato (advogado), o OFX do Sicoob (extrato real) e a
conferência dos artigos da Res. CFM 2.336/2023 e do manual da Codame antes de citá-los em tela.

## O que o sistema não faz (de propósito)

- Publicar no Instagram ou em outra rede. O código fica desligado e pode voltar se a
  Meta liberar o app.
- Emitir NFS-e ou boleto, calcular CBS, IBS ou ISS, ou fazer cobrança automática no
  cartão.
- Marca d'água em vídeo (sem transcodificação): a prova de vídeo é o export leve que a
  equipe sobe.

## Perguntas para a RecJota

Respondidas em 27/12/2026 (veja PESQUISA-CAMPO); seguem abertas a alíquota efetiva, o Emissor
Nacional em Recife, o OFX do Sicoob e a conferência da identificação CRM/RQE.

As oito perguntas da pesquisa continuam em `docs/PESQUISA-CAMPO.md`, seção "Perguntas em aberto
para a RecJota", com a resposta embaixo de cada uma. Como previsto, as respostas ajustaram padrões
(fotos incluídas por pacote, prazo de guarda, regime tributário), não a estrutura das fases. O que
cada uma muda está em "Decisões do dono (27/12/2026)", acima.

Perguntas novas, da Fase 5 (`docs/ESPEC-FASE-5.md`, F.4). Cada uma já tem um padrão, e a
implementação segue com ele até a resposta:

1. As clínicas têm **mais de um médico** que aparece nos posts? Padrão: um responsável por cliente
   (o médico ou o diretor técnico-médico). Se a resposta for sim, entra a lista de médicos por
   cliente, e cada post escolhe o médico da peça, com CRM e RQE próprios.
2. A agência **reposta depoimento de paciente** pelo sistema? Padrão: não; o bloqueio de paciente
   reconhecível vale para toda peça. Se a resposta for sim, a repostagem vira um tipo de post à
   parte, com regras próprias, depois de conferido o texto oficial da Res. CFM 2.336/2023.
3. Em cliente **da área médica**, a agência continua podendo **aprovar post em nome do cliente**
   pela fila? Padrão: não (CFM-D16a): quem aprova é o decisor da clínica, que assume a
   responsabilidade; nos outros clientes, a agência continua aprovando como hoje. Se a resposta for
   sim, a fila volta a decidir para todo cliente, gravando que a decisão foi da agência.
