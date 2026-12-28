import { formatBrl } from '../money';

/**
 * Textos das telas da agência do orçamento e do contrato (ESPEC-FASES-2-4, G.2.2 e G.2.4; passo
 * C10b): o editor, "Revisar e enviar", a página do orçamento, o editor do contrato e a página do
 * contrato com "Assinar pela RecJota". Os textos que a ESPEC cita ao pé da letra continuam em
 * `messages.ts` (`COMMERCIAL_MESSAGES`); os do servidor, em `quote-flow.ts`/`contract-flow.ts`.
 * Toda mensagem diz o que aconteceu e o que fazer; todo vazio diz o próximo passo. Código puro.
 */

export const QUOTE_EDITOR_MESSAGES = Object.freeze({
  newTitle: 'Novo orçamento',
  newSubtitle: 'Escolha para quem é e dê um título. O orçamento nasce como rascunho, sem número.',
  newPartyLabel: 'Para quem é o orçamento',
  newPartyClient: 'Cliente',
  newPartyLead: 'Contato em negociação',
  newPartyNone:
    'Nenhum cliente ativo nem contato em negociação. Cadastre um contato em Comercial → Contatos ou um cliente em Clientes e volte aqui.',
  newTitleLabel: 'Título do orçamento',
  newTitleHint: 'Ex.: Proposta de conteúdo mensal. Aparece no documento e no e-mail.',
  newSubmit: 'Criar orçamento',
  newCreating: 'Criando…',
  newChoose: 'Escolha na lista',

  editTitle: (number: string, version: number) => `Editar orçamento ${number} · v${version}`,
  draftEyebrow: (version: number) => `RASCUNHO · VERSÃO ${version}`,
  frozenRedirect:
    "Esta versão já foi enviada e não muda mais. Toque em 'Criar nova versão' na página do orçamento para alterar.",

  sections: Object.freeze({
    general: 'Título',
    contratante: 'Contratante',
    items: 'Itens',
    discount: 'Desconto geral',
    plan: 'Plano de pagamento',
    conditions: 'Condições',
    validity: 'Validade, contrato e tributos',
  }),

  titleLabel: 'Título',
  subtitleLabel: 'Subtítulo (opcional)',
  partyKindLabel: 'Quem contrata',
  /** "Empresa (CNPJ)" vem primeiro: a maioria dos clientes é PJ (ESPEC-FASE-5, D-D1). */
  partyKind: Object.freeze({ cnpj: 'Empresa (CNPJ)', cpf: 'Pessoa física (CPF)' }),
  partyNamePf: 'Nome completo',
  partyNamePj: 'Razão social',
  partyTradeName: 'Clínica ou nome profissional (opcional)',
  partyDocumentPf: 'CPF (opcional no rascunho)',
  partyDocumentPj: 'CNPJ (opcional no rascunho)',
  partyCity: 'Cidade/UF',
  partyAddress: 'Endereço (opcional)',
  partyEmail: 'E-mail (opcional)',
  partyPhone: 'WhatsApp (opcional)',
  partyRepresentative: 'Representante que assina',
  partyRepresentativeRole: 'Cargo do representante',

  itemsEmpty:
    'Nenhum item ainda. Toque em "Adicionar do catálogo" para usar um serviço cadastrado ou em "Item em branco" para escrever um.',
  addFromCatalog: 'Adicionar do catálogo',
  addBlank: 'Item em branco',
  catalogSearch: 'Buscar no catálogo',
  catalogEmpty:
    'O catálogo está vazio. Cadastre os serviços em Comercial → Catálogo ou use "Item em branco".',
  catalogNoMatch: 'Nenhum serviço com este nome. Limpe a busca ou use "Item em branco".',
  catalogPick: (name: string) => `Adicionar ${name}`,
  catalogZeroPrice: 'Preço a definir',
  itemHeading: (position: number, name: string) =>
    name.trim() === '' ? `Item ${position}` : `Item ${position}: ${name}`,
  itemName: 'Nome',
  itemDescription: 'Descrição (o que está incluído)',
  itemDescriptionHint: 'Ex.: até 8 horas, fotógrafo e assistente, 40 fotos tratadas.',
  itemQuantity: 'Quantidade',
  itemQuantityHint: 'Use vírgula, como em 1,5.',
  itemUnit: 'Unidade',
  itemUnitLabel: 'Nome da unidade',
  itemPrice: 'Preço unitário',
  itemGroup: 'Grupo (opcional)',
  itemGroupHint: 'Itens do mesmo grupo saem com subtotal no documento.',
  itemBilling: 'Cobrança',
  itemMonths: 'Por quantos meses (opcional)',
  itemRounds: 'Rodadas de revisão incluídas',
  itemDeadline: 'Prazo (dias úteis)',
  itemTotal: (amount: string) => `Total do item: ${amount}`,
  itemTotalMonthly: (amount: string) => `Total do item: ${amount}/mês`,
  itemUnreadable: 'Quantidade ou preço que não deu para ler: o item entra como zero até corrigir.',
  itemMoveUp: (position: number) => `Subir o item ${position}`,
  itemMoveDown: (position: number) => `Descer o item ${position}`,
  itemRemove: (position: number) => `Remover o item ${position}`,
  itemRemoved: (name: string) => `Item ${name} removido. Salve o rascunho para guardar a mudança.`,
  licenseNote:
    'Licença de uso: os termos vêm do catálogo (licença não exclusiva durante a vigência por padrão). O contrato detalha a licença.',

  discountKind: 'Tipo de desconto',
  discountKinds: Object.freeze({
    none: 'Sem desconto',
    percent: 'Percentual (%)',
    amount: 'Valor (R$)',
  }),
  discountPercent: 'Desconto (%)',
  discountAmount: 'Desconto (R$)',
  discountHint: 'Vale só sobre os itens cobrados uma vez; o fee mensal fica sem desconto.',

  planPresetLabel: 'Plano pronto',
  planApply: 'Usar este plano',
  planApplied: (label: string) =>
    `Plano "${label}" aplicado ao total de agora. Se mudar os itens, aplique de novo ou ajuste as parcelas.`,
  planEmpty:
    'Nenhuma parcela. Escolha um plano pronto ou toque em "Adicionar parcela". Orçamento só com fee mensal não precisa de parcela.',
  planAdd: 'Adicionar parcela',
  planRemove: (position: number) => `Remover a parcela ${position}`,
  planSum: (sum: string, total: string) => `Parcelas: ${sum} de ${total}`,
  planMatches: 'As parcelas fecham o total.',
  installmentHeading: (position: number) => `Parcela ${position}`,
  installmentLabel: 'Nome da parcela',
  installmentKind: 'Tipo',
  installmentAmount: 'Valor',
  installmentDueKind: 'Vencimento',
  installmentDueDays: 'Dias depois do aceite',
  installmentDueDate: 'Data de vencimento',
  installmentMilestone: 'Entrega',
  installmentMethod: 'Forma de pagamento',
  monthlyDueDay: 'Dia do vencimento do fee (1 a 28)',

  conditionBody: (title: string) => `Texto do bloco ${title}`,
  conditionTitle: (title: string) => `Título do bloco ${title}`,
  conditionAdd: 'Adicionar bloco',
  conditionAddLabel: 'Bloco opcional',
  conditionRemove: (title: string) => `Remover o bloco ${title}`,

  validDays: 'Validade (dias)',
  validDaysHint: 'Conta a partir do envio, até as 23:59 de Recife do último dia.',
  contractRequired: 'Exige contrato',
  contractRequiredHint:
    'Marcado: depois do aceite, a cobrança só é liberada quando o contrato for assinado.',
  estimatedTaxes: 'Tributos estimados (%) (opcional)',
  estimatedTaxesHint: 'Só informativo no documento; não muda o total.',

  totalLabel: 'Total',
  footerLabel: 'Total e ações do orçamento',
  save: 'Salvar rascunho',
  saving: 'Salvando…',
  saved: 'Rascunho salvo.',
  savedWithBlockers: (count: number) =>
    count === 1
      ? 'Rascunho salvo. Falta 1 pendência para enviar: veja em "Revisar e enviar".'
      : `Rascunho salvo. Faltam ${count} pendências para enviar: veja em "Revisar e enviar".`,
  review: 'Revisar e enviar',
  backToEdit: 'Voltar para a edição',
  retry: 'Tentar de novo',
  reload: 'Recarregar a página',

  reviewTitle: 'Revisar e enviar',
  reviewIntro:
    'Confira a prévia do documento e quem vai receber. Ao enviar, o orçamento ganha número e vai por e-mail com o link de aceite.',
  previewTitle: 'Prévia do documento',
  previewNote:
    'Prévia do rascunho salvo: o número, a data e a validade definitivos entram no envio.',
  blockersTitle: 'O que falta para enviar',
  blockersIntro: 'Toque numa pendência para ir ao campo.',
  noBlockers: 'Nada pendente. Confira os destinatários e envie.',
  recipientsTitle: 'Quem vai receber',
  recipientsHint: 'Até 3 pessoas. Cada uma recebe um link próprio por e-mail.',
  recipientHeading: (position: number) => `Destinatário ${position}`,
  recipientName: 'Nome',
  recipientEmail: 'E-mail',
  recipientPhone: 'WhatsApp (opcional)',
  recipientAdd: 'Adicionar destinatário',
  recipientRemove: (position: number) => `Remover o destinatário ${position}`,
  send: 'Enviar orçamento',
  sending: 'Enviando…',
  sentTitle: 'Orçamento enviado',
  openWhatsApp: 'Abrir WhatsApp',
  copyLink: 'Copiar link',
  copyLinkOf: (name: string) => `Copiar link de ${name}`,
  whatsAppOf: (name: string) => `Abrir WhatsApp para ${name}`,
  linkCopied: 'Link copiado. Cole na conversa com o cliente.',
  openQuote: 'Abrir a página do orçamento',
  nextNumberHint: (number: string) => `Número previsto: ${number}.`,
});

export const QUOTE_DETAIL_MESSAGES = Object.freeze({
  back: 'Orçamentos',
  sentLine: (sent: string, opens: number, expires: string | null) =>
    [
      `Enviado em ${sent}`,
      opens === 0 ? 'ainda não aberto' : opens === 1 ? 'aberto 1×' : `aberto ${opens}×`,
      expires === null ? null : `vence em ${expires}`,
    ]
      .filter((part) => part !== null)
      .join(' · '),
  draftLine: 'Rascunho: ainda não foi enviado.',
  partyClient: 'Cliente',
  partyLead: 'Contato',
  owner: (name: string) => `Responsável: ${name}`,
  totals: 'Valores da versão atual',
  versionsTitle: 'Versões',
  versionLine: (version: number, status: string) => `v${version} · ${status}`,
  versionPdf: 'Baixar PDF',
  versionPdfPreparing: 'Preparando o PDF… leva alguns segundos. Atualize a página para baixar.',
  versionPdfRetry: 'Gerar PDF de novo',
  linksTitle: 'Links de aceite',
  linksEmpty:
    'Nenhum link de aceite. Os links nascem no envio, um por destinatário; para mandar a mais alguém, crie uma versão nova.',
  linkActive: 'Ativo',
  linkRevoked: 'Desativado',
  linkExpired: 'Vencido',
  linkOpens: (opens: number, last: string | null) =>
    opens === 0
      ? 'Ainda não aberto'
      : `Aberto ${opens === 1 ? '1×' : `${opens}×`}${last === null ? '' : `, por último em ${last}`}`,
  linkReissue: 'Reenviar link',
  linkRevoke: 'Revogar link',
  linkRevokeConfirm: (name: string) =>
    `Desativar o link de ${name}? Quem abrir o link antigo vê o aviso e o caminho para pedir outro.`,
  acceptanceTitle: 'Aceite',
  acceptedBy: (name: string, date: string, time: string, channel: string) =>
    `Aceito por ${name} em ${date} às ${time} (horário de Recife), ${channel}.`,
  acceptanceChannel: Object.freeze({
    link: 'pelo link',
    portal: 'pelo portal',
    agency_reported: 'informado pela agência',
  }),
  weakerProofSeal: 'Prova mais fraca: aceite informado pela agência.',
  receipt: 'Baixar comprovante',
  receiptPreparing: 'O comprovante fica pronto em alguns segundos. Atualize a página para baixar.',
  attachment: 'Ver o anexo do aceite',
  needsClient: (name: string, date: string) =>
    `Aceito por ${name} em ${date}. Para gerar o contrato, cadastre o cliente.`,
  openLead: 'Abrir o contato',
  contractTitle: 'Contrato',
  contractNone: 'Este orçamento ainda não tem contrato.',
  contractNotRequired:
    'Este orçamento foi aceito sem exigir contrato: a cobrança foi liberada no aceite.',
  createContract: 'Gerar contrato',
  creatingContract: 'Gerando…',
  openContract: (number: string) => `Abrir o contrato ${number}`,
  actionsTitle: 'Ações',
  continueEditing: 'Continuar editando',
  discardDraft: 'Descartar rascunho',
  discardDraftConfirm: (version: number) =>
    version === 1
      ? 'Apagar este rascunho? Ele nunca foi enviado e sai da lista.'
      : `Descartar o rascunho da versão ${version}? A versão enviada continua valendo.`,
  revise: 'Criar nova versão',
  cancel: 'Cancelar orçamento',
  cancelReason: 'Motivo (opcional)',
  cancelNotify: 'Avisar por e-mail quem recebeu o orçamento',
  cancelIntro:
    'Cancelar desativa os links de aceite e encerra o orçamento. O documento enviado continua guardado.',
  reported: 'Registrar aceite informado',
  reportedTitle: 'Registrar aceite informado',
  reportedName: 'Nome de quem aceitou',
  reportedDocument: 'CPF ou CNPJ',
  reportedRole: 'Cargo (opcional)',
  reportedAt: 'Data e hora do aceite (horário de Recife)',
  reportedChannel: 'Por onde aceitou',
  reportedChannels: Object.freeze({
    whatsapp: 'WhatsApp',
    email: 'E-mail',
    presencial: 'Presencial',
  }),
  reportedNote: 'Observação (opcional)',
  reportedFile: 'Print ou PDF da conversa (até 10 MB)',
  reportedFileHint: 'PDF, JPG, PNG ou WebP.',
  reportedUploading: 'Enviando o anexo…',
  reportedSubmit: 'Registrar aceite',
  reportedUploadFailed:
    'Não conseguimos enviar o anexo agora (sem conexão ou servidor fora). Confira a conexão e tente de novo.',
  trailTitle: 'Trilha',
  trailIntro: 'Só a agência vê a trilha. Cada registro leva o código do anterior.',
  trailEmpty: 'Nenhum registro ainda.',
  trailWhen: (date: string, time: string) => `${date} às ${time}`,
  openedHint: '(pode ser a verificação automática do e-mail)',
  notFound:
    'Não encontramos este orçamento. Ele pode ter sido apagado (rascunho descartado) ou o endereço está incompleto. Volte para a lista de orçamentos.',
});

export const CONTRACT_SCREEN_MESSAGES = Object.freeze({
  back: 'Contratos',
  editTitle: (label: string, version: number) => `Editar contrato ${label} · v${version}`,
  draftLabel: 'Rascunho',
  quoteLine: (number: string, version: number) => `Do orçamento ${number} (v${version})`,
  sections: Object.freeze({
    scope: 'Escopo',
    monthly: 'Peças e rodadas por mês',
    deadlines: 'Prazos',
    license: 'Licença de uso',
    lgpd: 'LGPD e imagens de paciente',
    payment: 'Pagamento',
    deposit: 'Sinal',
    consumer: 'Consumidor (pessoa física)',
    term: 'Vigência e fidelidade',
    termination: 'Rescisão',
    forum: 'Foro',
    special: 'Condições especiais',
    signers: 'Quem assina pelo contratante',
  }),
  scopeSummary: 'Resumo do escopo',
  scopeHint: 'Vem dos itens do orçamento aceito. Ajuste o texto se precisar.',
  piecesPerMonth: 'Peças por mês',
  roundsPerPiece: 'Rodadas de revisão por peça',
  extraPiece: 'Valor da peça extra',
  extraRound: 'Valor da rodada extra',
  photosIncluded: 'Fotos incluídas',
  extraPhoto: 'Preço da foto extra',
  photosHint: 'As galerias usam estes números para sugerir o pacote e o preço da foto extra.',
  startDate: 'Início (opcional)',
  deliveryDays: 'Prazo de entrega (dias úteis)',
  feedbackDays: 'Prazo do contratante para responder (dias úteis)',
  feedbackHint: 'O atraso do contratante prorroga o prazo da agência.',
  licenseKind: 'Tipo',
  licenseExclusive: 'Exclusiva',
  licensePurposes: 'Finalidades',
  licenseMedia: 'Mídias (nenhuma marcada = todas as das finalidades)',
  licenseTerm: 'Prazo em meses (vazio = durante a vigência)',
  licenseTerritory: 'Território',
  licenseCredit: 'Exige crédito ao autor',
  licenseEdits: 'Permite edições pelo contratante',
  licensePortfolio: 'A agência pode usar em portfólio',
  incidentDays: 'Aviso de incidente (dias úteis)',
  retentionDays: 'Guardar os dados depois do fim (dias)',
  suboperators: 'Suboperadores (opcional)',
  patientImages: 'Haverá imagem de paciente',
  lateFee: 'Multa por atraso (%)',
  interestMode: 'Juros',
  interestModes: Object.freeze({
    legal: 'Taxa legal (CC, art. 406)',
    fixed: 'Percentual fixo ao mês',
  }),
  interestMonthly: 'Juros ao mês (%)',
  correctionIndex: 'Índice de correção',
  planReadOnly: 'Plano de pagamento do orçamento aceito (não muda no contrato):',
  depositKind: 'Tipo de sinal',
  isConsumer: 'Contratante é consumidor (CDC)',
  withdrawalDays: 'Prazo de arrependimento (dias)',
  uncheckedReason: 'Justificativa para não tratar como consumidor',
  termKind: 'Tipo de vigência',
  termKinds: Object.freeze({ projeto: 'Até o fim do projeto', meses: 'Em meses' }),
  termMonths: 'Meses de vigência',
  fidelityMonths: 'Fidelidade (meses, opcional)',
  autoRenew: 'Renova sozinho no fim',
  noticeDays: 'Aviso prévio para rescindir (dias)',
  penaltyKind: 'Multa por rescisão',
  penaltyKinds: Object.freeze({
    sem_multa: 'Sem multa',
    mensalidades: 'Mensalidades',
    percentual_restante: '% do valor restante',
  }),
  penaltyValue: 'Quantidade (mensalidades ou %)',
  retainDeliverables: 'Reter entregas em caso de atraso (só se a agência decidir em cada caso)',
  forumCity: 'Cidade do foro',
  consumerDomicile: 'Consumidor pode processar no próprio domicílio',
  specialConditions: 'Condições especiais (opcional)',
  signerName: 'Nome de quem assina',
  signerCpf: 'CPF de quem assina',
  signerRole: 'Cargo (opcional)',
  signerEmail: 'E-mail de quem assina (o link e o código vão para ele)',
  agencySigner: (name: string, title: string | null) =>
    `Pela RecJota assina ${name}${title === null ? '' : ` (${title})`}, o representante de Configurações → Comercial.`,
  agencySignerMissing:
    'O representante da RecJota não está definido. Peça a um proprietário para configurar em Configurações → Comercial.',
  save: 'Salvar rascunho do contrato',
  saving: 'Salvando…',
  adjustmentsTitle: 'Ajustamos sozinhos',
  warningsTitle: 'Atenção',
  blockersTitle: 'O que falta para enviar',
  noBlockers: 'Nada pendente. Envie para assinatura quando quiser.',
  sendTitle: 'Enviar para assinatura',
  sendIntro: 'Quem envia o contrato e assina pela RecJota recebe o código no próprio e-mail.',
  send: 'Enviar para assinatura',
  sending: 'Enviando…',
  legalNote:
    'Minuta contrato-v1, a revisar com o advogado. Assinatura eletrônica simples com evidências: código por e-mail, IP, hora do servidor e trilha encadeada por hash.',
  statusTitle: 'Situação',
  signersTitle: 'Assinaturas',
  signerParty: Object.freeze({ contratada: 'RecJota', contratante: 'Contratante' }),
  signerStatus: (status: string, when: string | null) =>
    when === null ? status : `${status} em ${when}`,
  signAsAgency: 'Assinar pela RecJota',
  signAgencyTitle: 'Assinar pela RecJota',
  signAgencyIntro:
    'Enviamos um código de 6 números para o seu e-mail. Digite abaixo para confirmar a assinatura.',
  requestCode: 'Enviar código',
  requestingCode: 'Enviando código…',
  confirmSignature: 'Confirmar assinatura',
  confirming: 'Confirmando…',
  agencyWaiting: (name: string) =>
    `Falta a assinatura de ${name} pela RecJota. Ele recebeu o aviso por e-mail; depois dela, o link vai sozinho para o contratante.`,
  contratanteWaiting: (name: string) =>
    `Falta a assinatura de ${name}. Ele recebeu o link por e-mail.`,
  remind: 'Lembrar signatário',
  replaceEmail: 'Trocar e-mail do signatário',
  replaceEmailLabel: 'E-mail novo',
  correct: 'Corrigir contrato',
  correctReason: 'O que precisa ser corrigido',
  cancel: 'Cancelar contrato',
  cancelReason: 'Por que o contrato foi cancelado',
  sentPdf: 'PDF enviado',
  signedPdf: 'PDF assinado',
  pdfPreparing: 'Preparando o PDF… leva alguns segundos. Atualize a página para baixar.',
  pdfRetry: 'Gerar PDF de novo',
  verification: (code: string) => `Código de verificação: ${code}`,
  verificationHint: 'Quem tem o PDF confere em /verificar com este código.',
  deadline: (date: string) => `Prazo para assinar: até ${date} (23:59 de Recife).`,
  editDraft: 'Editar rascunho',
  restoreAttention: 'Confira o comprovante antes de mexer: o banco foi restaurado.',
  notFound:
    'Não encontramos este contrato. O endereço pode estar incompleto. Volte para a lista de contratos.',
  createdNotice: 'Contrato criado em rascunho. Confira os campos e envie para assinatura.',
  linkSentTitle: 'Link de assinatura do contratante',
  totalsLine: (once: number, monthly: number) =>
    monthly > 0 ? `${formatBrl(once)} + ${formatBrl(monthly)}/mês` : formatBrl(once),
});

/**
 * Avisos depois do redirecionamento (as chaves de `PANEL_NOTICES`, `?aviso=`): a URL leva só a
 * chave; o texto vem daqui.
 */
export const AGENCY_DOCUMENT_NOTICES = Object.freeze({
  quoteCreated:
    'Orçamento criado em rascunho. Adicione os itens e toque em "Revisar e enviar" quando estiver pronto.',
  quoteRevised:
    'Nova versão aberta em rascunho, copiada da anterior. A versão enviada continua valendo até você enviar esta.',
  quoteDiscarded: 'Rascunho apagado. Ele nunca tinha sido enviado.',
  contractCreated: CONTRACT_SCREEN_MESSAGES.createdNotice,
  contractSentSignNow:
    "Contrato enviado para assinatura. Agora assine pela RecJota: toque em 'Assinar pela RecJota' e confirme com o código do seu e-mail.",
  contractSentWaiting:
    'Contrato enviado para assinatura. O representante da RecJota recebeu o aviso; depois da assinatura dele, o link vai sozinho para o contratante.',
  contractCorrected:
    'Contrato corrigido: a versão nova começa como rascunho, copiada da anterior. As assinaturas já feitas foram anuladas e todos assinam de novo.',
});
