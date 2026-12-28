/**
 * Textos do comercial (ESPEC-FASES-2-4, G.2): sucesso, erro e estados, todos em pt-BR, dizendo o
 * que aconteceu e o que fazer. Casos de uso e telas usam os mesmos textos (os testes comparam).
 * Nada de jargão na tela: o jurídico fica no documento. Nenhum texto promete validade de
 * cartório, título executivo ou que o aceite é impossível de contestar. Código puro.
 */

const quote = (number: string) => `orçamento ${number}`;

export const COMMERCIAL_MESSAGES = Object.freeze({
  // -------------------------------------------------------------------------
  // Configurações → Comercial (G.2.1)
  settings: Object.freeze({
    saved:
      'Dados salvos. Os próximos orçamentos e contratos já saem com eles; os já enviados guardam os dados da época.',
    conditionsSaved: 'Condições salvas. Os próximos orçamentos já começam com elas.',
    signerMustBeManager:
      'O representante precisa ser um proprietário ou administrador ativo. Escolha outra pessoa na lista.',
    numberCannotGoBack: (existing: string, next: number) =>
      `O próximo número não pode voltar: o orçamento ${existing} já existe. Use ${next} ou mais.`,
    contractNumberCannotGoBack: (existing: string, next: number) =>
      `O próximo número não pode voltar: o contrato ${existing} já existe. Use ${next} ou mais.`,
    invalidCnpj:
      'O CNPJ da contratada não é válido. Confira os números e as letras e tente de novo.',
    conflict:
      'Outra pessoa salvou as configurações enquanto você editava. Recarregue para ver a versão atual; suas alterações não foram salvas.',
  }),

  // -------------------------------------------------------------------------
  // Catálogo (G.2.1, item 3)
  catalog: Object.freeze({
    empty:
      'O catálogo está vazio. Cadastre os serviços que você mais vende (diária de foto, reels editado, pacote mensal) para montar orçamentos em poucos toques.',
    saved: "Serviço salvo. Ele já aparece em 'Adicionar do catálogo'.",
    archived: 'Serviço arquivado. Os orçamentos que já o usam não mudam.',
    duplicateName: 'Já existe um serviço com este nome. Use outro nome ou edite o existente.',
    nameRequired: 'Dê um nome ao serviço (até 120 caracteres).',
    conflict:
      'Outra pessoa salvou este serviço enquanto você editava. Recarregue para ver a versão atual; suas alterações não foram salvas.',
  }),

  // -------------------------------------------------------------------------
  // Contatos (G.2.2, item 1; G.2.3)
  leads: Object.freeze({
    empty: 'Nenhum contato em negociação. Cadastre quem pediu orçamento e ainda não é cliente.',
    duplicateEmail: (organization: string) =>
      `Já existe um contato com este e-mail (${organization}). Abra o contato existente ou use outro e-mail.`,
    nameRequired: 'Informe o nome do contato.',
    alreadyConverted: (clientName: string) => `Este contato já virou cliente (${clientName}).`,
    acceptedNeedsClient: (name: string, date: string) =>
      `Aceito por ${name} em ${date}. Para gerar o contrato, cadastre o cliente.`,
    converted: (clientName: string, number: string) =>
      `Cliente ${clientName} criado. O ${quote(number)} agora está nele.`,
    gestorCannotConvert:
      'Só um proprietário ou administrador cadastra cliente. Pedimos a eles: assim que o cliente for criado, você recebe um aviso.',
    documentInOtherClient: (clientName: string) =>
      `Já existe o cliente ${clientName} com este CNPJ. Vincule o orçamento a ele ou crie um cliente novo.`,
    eraseConverted:
      'Este contato já virou cliente. Para apagar os dados, use a exclusão LGPD do cliente.',
    conflict:
      'Outra pessoa salvou este contato enquanto você editava. Recarregue para ver a versão atual; suas alterações não foram salvas.',
  }),

  // -------------------------------------------------------------------------
  // Orçamento: editor, envio e página (G.2.2)
  quote: Object.freeze({
    empty: 'Nenhum orçamento ainda. Comece pelo catálogo ou crie um orçamento em branco.',
    emptyFiltered: 'Nenhum orçamento com estes filtros. Limpe os filtros para ver todos.',
    clientArchived: 'Este cliente está arquivado. Reative o cliente para fazer um orçamento.',
    offline:
      "Sem conexão com o servidor: não deu para confirmar se o rascunho foi salvo. Toque em 'Tentar de novo'.",
    conflict:
      'Outra pessoa salvou este orçamento enquanto você editava. Recarregue para ver a versão atual; suas alterações não foram salvas.',
    frozen:
      "Esta versão já foi enviada e não muda mais. Toque em 'Criar nova versão' para alterar.",
    sendNotice: (number: string, nextVersion: number) =>
      `Ao enviar, esta versão ganha o número ${number} e não muda mais. Para alterar depois, você cria a versão ${nextVersion}; esta continua valendo até a nova sair.`,
    sent: (number: string, recipient: string, email: string, validUntil: string) =>
      `Orçamento ${number} enviado para ${recipient} (${email}). Vale até ${validUntil}. Mande também pelo WhatsApp:`,
    mailQueueDown: (recipient: string) =>
      `O orçamento foi enviado e o link já vale, mas o e-mail para ${recipient} não saiu agora (um serviço interno está fora do ar). Mande o link pelo WhatsApp ou toque em 'Reenviar link' daqui a pouco.`,
    pdfPreparing: 'Preparando o PDF… leva alguns segundos.',
    pdfNotReady: 'O PDF ainda está sendo gerado. Tente de novo em alguns segundos.',
    pdfFailed:
      "O PDF não foi gerado (o gerador de PDF falhou). Toque em 'Gerar PDF de novo'; se repetir, avise o suporte.",
    reviseNotice: (next: number, current: number) =>
      `A versão ${next} começa como rascunho, copiada da versão ${current}. O cliente continua podendo aceitar a versão ${current} até você enviar a ${next}.`,
    revisionDiscarded: (name: string, accepted: number, draft: number) =>
      `${name} aceitou a versão ${accepted} enquanto a versão ${draft} estava em rascunho; a versão ${draft} foi descartada.`,
    alreadyAccepted:
      'Este orçamento já foi aceito. Para mudar o combinado, faça um novo orçamento.',
    contractSigned:
      'O contrato deste orçamento já foi assinado. Ele só pode ser encerrado por rescisão, que ainda não está no sistema: fale com o advogado.',
    linkVersionNotSent:
      'Este link é de uma versão que não está mais valendo. Envie a versão atual.',
    openedHint: '(pode ser a verificação automática do e-mail)',
    accepted: (name: string, number: string, total: string) =>
      `${name} aceitou o ${quote(number)} (${total}). Gere o contrato para mandar para assinatura.`,
    expired: (number: string) =>
      `O ${quote(number)} venceu sem resposta. Crie uma versão nova para renovar a validade.`,
    restoreAttention: (date: string) =>
      `O banco foi restaurado para antes de ${date}. O aceite ou a assinatura feita depois disso está no comprovante enviado por e-mail às partes e nos PDFs em Comercial. Confira com o cliente e toque em 'Conferi o comprovante' para liberar.`,
  }),

  // -------------------------------------------------------------------------
  // Aceite informado pela agência (G.2.2, item 9)
  reported: Object.freeze({
    weakerProof:
      'Aceite informado pela agência vale menos como prova que o aceite pelo link. Sempre que puder, peça ao cliente para aceitar pelo link.',
    attachmentRequired: 'Anexe o print ou o PDF da conversa em que o cliente aceitou.',
    futureDate: 'A data do aceite não pode estar no futuro.',
    expiredAtDate:
      'Na data informada este orçamento já tinha vencido. Crie uma versão nova e peça o aceite dela.',
    attachmentTooLarge: 'O arquivo passa de 10 MB. Mande um PDF ou um print menor.',
    attachmentType: 'Envie PDF, JPG, PNG ou WebP (XML só para a nota).',
  }),

  // -------------------------------------------------------------------------
  // Link público do orçamento (G.2.5)
  publicQuote: Object.freeze({
    notFound:
      'Não encontramos este link. Confira se ele chegou inteiro (às vezes o WhatsApp corta o fim). Se continuar, peça um link novo à RecJota.',
    revoked:
      'Este link foi desativado pela RecJota. Fale com ela pelo WhatsApp para receber um link novo.',
    superseded:
      "A RecJota atualizou este orçamento. Use o link da versão nova que ela enviou; se não recebeu, toque em 'Pedir o link novo'.",
    expired: (date: string) =>
      `Este orçamento venceu em ${date}. Preços e prazos podem ter mudado.`,
    canceled:
      'Este orçamento foi cancelado pela RecJota. Se ainda tiver interesse, fale com ela pelo WhatsApp.',
    clientArchived:
      'Este documento não aceita mais aceite nem assinatura: o cadastro do cliente está arquivado. Fale com a RecJota.',
    alreadyAccepted: (date: string, time: string, name: string, maskedEmail: string) =>
      `Orçamento aceito em ${date} às ${time} por ${name}. O comprovante foi para ${maskedEmail}.`,
    alreadyDeclined: (date: string) =>
      `Este orçamento foi recusado em ${date}. Se mudou de ideia, fale com a RecJota para receber uma versão nova.`,
    whatIsRecorded:
      'O que fica registrado: seu nome, CPF/CNPJ, e-mail confirmado, data e hora, endereço IP, navegador e o código deste documento. Não registramos sua localização.',
    readConfirm: (number: string, version: number, code: string) =>
      `Li o orçamento ${number}, versão ${version} (código ${code}), e concordo com os itens, valores e condições.`,
    esignConfirm:
      'Concordo em aceitar eletronicamente, com código enviado ao meu e-mail (MP 2.200-2/2001, art. 10, §2º).',
    powersConfirm: (company: string) =>
      `Declaro que tenho poderes para contratar em nome de ${company}.`,
    representing: (company: string, document: string) =>
      `Você está aceitando em nome de ${company} (CNPJ ${document}).`,
    codeSent: (maskedEmail: string) =>
      `Enviamos um código de 6 números para ${maskedEmail}. Ele vale por 10 minutos. Não chegou? Confira a caixa de spam.`,
    done: (name: string, number: string, date: string, time: string, maskedEmail: string) =>
      `Pronto, ${name}. Orçamento ${number} aceito em ${date} às ${time} (horário de Recife). O comprovante foi para ${maskedEmail}. Próximo passo: a RecJota envia o contrato para você assinar.`,
    changeRequestPrompt: 'O que você gostaria de mudar?',
    changeRequested: 'Pedido enviado. A RecJota vai preparar uma versão nova e mandar para você.',
    declined: 'Obrigado por avisar. A RecJota recebeu sua resposta.',
    renewalRequested: 'Pedido enviado. A RecJota vai responder pelo WhatsApp ou e-mail.',
    renewalAlreadyToday: 'Seu pedido já foi enviado hoje. A RecJota vai responder.',
    invalidDocument: 'Este CPF ou CNPJ não é válido. Confira os números e tente de novo.',
    documentMismatch:
      'O CPF não confere com o do orçamento. Confira os números; se o orçamento estiver errado, peça à RecJota uma versão corrigida.',
    acceptedByOther: (name: string, time: string) =>
      `Este orçamento acabou de ser aceito por outra pessoa da sua equipe (${name}, ${time}).`,
    versionChanged:
      'A RecJota atualizou este orçamento enquanto você confirmava. Nada foi aceito. Abra a versão nova pelo link que ela enviar.',
    unavailable:
      'Não conseguimos registrar agora (instabilidade no servidor). Nada foi aceito. Tente de novo em alguns minutos.',
  }),

  // -------------------------------------------------------------------------
  // Código por e-mail (A.5; textos de G.2.5)
  otp: Object.freeze({
    wrong: (remaining: number) =>
      `Código incorreto. Confira o último e-mail que enviamos. ${remaining === 1 ? 'Resta 1 tentativa.' : `Restam ${remaining} tentativas.`}`,
    locked: "Este código foi bloqueado depois de 5 tentativas. Toque em 'Enviar outro código'.",
    expired: "Este código venceu. Toque em 'Enviar outro código'; ele chega em instantes.",
    resendTooSoon: (wait: string) =>
      `Já enviamos um código há pouco. Espere ${wait} para pedir outro e confira a caixa de spam.`,
    tooMany: (wait: string) => `Muitas tentativas em pouco tempo. Espere ${wait} e tente de novo.`,
    sendFailed:
      'Não conseguimos enviar o código agora. Nada foi registrado. Tente de novo em alguns minutos ou fale com a RecJota.',
    agencyCodeSent: (maskedEmail: string) => `Enviamos um código para ${maskedEmail}.`,
  }),

  // -------------------------------------------------------------------------
  // Contrato (G.2.4)
  contract: Object.freeze({
    needsClient: 'Cadastre o cliente antes de gerar o contrato.',
    alreadyExists: (number: string) => `Este orçamento já tem contrato (CONTRATO ${number}).`,
    authorRightsAttest:
      'Confirmo que a RecJota tem cessão escrita dos fotógrafos e videomakers para licenciar estas obras (Lei 9.610, art. 50).',
    authorRightsRequired:
      'Marque a confirmação da cessão dos fotógrafos e videomakers para enviar o contrato.',
    sendNotice: (number: string) =>
      `O contrato ganha o número CONTRATO ${number} e não muda mais. Se precisar corrigir, você cria uma nova versão e as assinaturas recomeçam.`,
    noSigner:
      'O representante da RecJota não está definido. Peça a um proprietário para configurar em Configurações → Comercial.',
    onlySigner: 'Só o representante cadastrado em Configurações → Comercial assina pela RecJota.',
    signedByAgency: (number: string, recipient: string) =>
      `Contrato ${number} assinado pela RecJota e enviado para ${recipient}. Mande também pelo WhatsApp:`,
    agencyTurn: (number: string, client: string) =>
      `Falta a sua assinatura no contrato ${number} (${client})`,
    correctNotice:
      'Corrigir cria a versão 2 e anula as assinaturas já feitas, inclusive a da RecJota. Todos assinam de novo.',
    signedImmutable:
      'Contrato assinado não muda. Para mudar o combinado, faça um novo orçamento (o aditivo ainda não está no sistema).',
    agencyFirst: 'Ainda falta a assinatura da RecJota.',
    completed: (date: string, time: string) =>
      `Contrato assinado por todos em ${date} às ${time}. O PDF final, com a página de evidências, foi para todos os signatários.`,
    finalPdfPreparing: 'PDF final em preparo; o PDF enviado e a trilha continuam disponíveis.',
    conflict:
      'Outra pessoa salvou este contrato enquanto você editava. Recarregue para ver a versão atual; suas alterações não foram salvas.',
    remindLimit: 'Já lembramos este signatário 3 vezes hoje. Tente de novo amanhã.',
    consumerUncheckOnlyManagers:
      "Só um proprietário ou administrador desmarca 'consumidor' num contratante pessoa física.",
  }),

  // -------------------------------------------------------------------------
  // Link público do contrato (G.2.6)
  publicContract: Object.freeze({
    whatHappens:
      'Registramos seu nome, CPF, e-mail confirmado por código, data e hora, endereço IP, navegador e o código deste contrato. As partes admitem a assinatura eletrônica na cláusula 15, conforme o art. 10, §2º, da MP 2.200-2/2001. Você recebe o PDF final por e-mail.',
    readConfirm: (number: string, version: number, code: string) =>
      `Li o contrato ${number}, versão ${version} (código ${code}), e concordo com todas as cláusulas.`,
    esignConfirm: 'Concordo em assinar eletronicamente, com código enviado ao meu e-mail.',
    agencySeal: (date: string, time: string, name: string, title: string) =>
      `Assinado pela RecJota em ${date} às ${time} (${name}, ${title})`,
    done: (number: string, maskedEmail: string) =>
      `Contrato ${number} assinado por todos. Enviamos o PDF final, com a página de evidências, para ${maskedEmail}.`,
    corrected:
      'A RecJota corrigiu este contrato. Sua assinatura não foi registrada. Use o link da versão nova.',
    documentMismatch:
      'O CPF não confere com o do contrato. Confira os números; se o contrato estiver errado, fale com a RecJota.',
    declined: 'Obrigado por avisar. A RecJota recebeu sua resposta.',
  }),

  // -------------------------------------------------------------------------
  // Portal (G.2.7)
  portal: Object.freeze({
    empty:
      'Nenhum orçamento ou contrato por aqui ainda. Quando a RecJota enviar um, ele aparece nesta tela e no seu e-mail.',
    signerIsOther: (name: string) =>
      `A assinatura deste contrato está com ${name}. Ele recebeu o link por e-mail.`,
    pendingCard: 'Orçamento ou contrato aguardando você',
  }),

  // -------------------------------------------------------------------------
  // Verificação pública (G.2.8)
  verify: Object.freeze({
    fileStaysHere: 'O arquivo não sai do seu aparelho.',
    identical: (number: string) => `Este arquivo é idêntico ao contrato assinado ${number}.`,
    different:
      'Este arquivo não é o contrato assinado: o conteúdo foi alterado ou é outro documento.',
    notFound:
      'Não encontramos documento com este código. Confira as letras e os números (o código tem 16 caracteres, em grupos de 4).',
  }),

  // -------------------------------------------------------------------------
  // Trilha
  trail: Object.freeze({
    intact: 'Trilha íntegra',
    broken:
      'A trilha deste documento não confere (um registro foi alterado ou apagado). Avise o suporte antes de usar este documento como prova.',
    conflict: 'Outra ação mudou este documento agora. Atualize a página.',
  }),
});

/** Motivos de "Não vou seguir" (G.2.5, item 8). */
export const QUOTE_DECLINE_REASONS = Object.freeze([
  'preco',
  'prazo',
  'escopo',
  'outra_empresa',
  'outro',
] as const);
export type QuoteDeclineReason = (typeof QUOTE_DECLINE_REASONS)[number];

export const QUOTE_DECLINE_REASON_LABELS: Readonly<Record<QuoteDeclineReason, string>> =
  Object.freeze({
    preco: 'Preço',
    prazo: 'Prazo',
    escopo: 'Escopo',
    outra_empresa: 'Fechei com outra empresa',
    outro: 'Outro',
  });
