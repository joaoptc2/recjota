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

## O que o sistema não faz (de propósito)

- Publicar no Instagram ou em outra rede. O código fica desligado e pode voltar se a
  Meta liberar o app.
- Emitir NFS-e ou boleto, calcular CBS, IBS ou ISS, ou fazer cobrança automática no
  cartão.
- Marca d'água em vídeo (sem transcodificação): a prova de vídeo é o export leve que a
  equipe sobe.

## Perguntas para a RecJota

Ficam em aberto em `docs/PESQUISA-CAMPO.md`, seção "Perguntas em aberto". As
respostas ajustam padrões (fotos incluídas por pacote, prazo de guarda, regime
tributário), não a estrutura das fases.
