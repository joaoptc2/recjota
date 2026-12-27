/**
 * Textos das telas do hub Comercial, do catálogo, dos contatos e de Configurações › Comercial
 * (ESPEC-FASES-2-4, G.2.1 a G.2.3 e G.6; passos C4 e C10a) que não estão em
 * `COMMERCIAL_MESSAGES` (`messages.ts`, os textos da ESPEC citados ao pé da letra). Ficam num
 * arquivo próprio para a junção das frentes não disputar o mesmo bloco. Toda mensagem diz o que
 * aconteceu e o que fazer; todo vazio diz o próximo passo. Código puro.
 */

export const COMMERCIAL_SCREEN_MESSAGES = Object.freeze({
  hub: Object.freeze({
    subtitle: 'Orçamentos, contratos, contatos e o catálogo de serviços',
    quotesEmpty:
      'Nenhum orçamento ainda. Comece pelo catálogo ou crie um orçamento em branco em "Novo orçamento".',
    contractsEmpty:
      'Nenhum contrato ainda. O contrato nasce de um orçamento aceito: abra o orçamento aceito e gere o contrato a partir dele.',
    contractsEmptyFiltered: 'Nenhum contrato com estes filtros. Limpe os filtros para ver todos.',
    leadsEmptyFiltered: 'Nenhum contato com estes filtros. Limpe os filtros para ver todos.',
    catalogArchivedEmpty:
      'Nenhum serviço arquivado. Quando você arquivar um serviço, ele aparece aqui.',
    catalogPackagesEmpty:
      "Nenhum pacote de fotos ainda. Toque em 'Novo item' e escolha a unidade 'Pacote de fotos'.",
    catalogReadOnly:
      'Só um proprietário ou administrador cadastra e muda os serviços. Fale com eles se faltar algum.',
    quotesFromCatalogHint: 'Ir para o catálogo',
    leadsHidden:
      'Os contatos em negociação ficam com quem faz orçamentos. Peça acesso a um proprietário ou administrador.',
  }),
  settings: Object.freeze({
    title: 'Configurações › Comercial',
    subtitle: 'Dados da contratada, numeração e condições padrão dos orçamentos',
    readOnly:
      'Só um proprietário ou administrador muda estes dados. Fale com eles se algo estiver errado.',
    usingDefaults:
      'Os campos vêm com os dados públicos da RecJota, menos o CNPJ, que fica em branco até você preencher. Confira e salve: os orçamentos e contratos saem com o que estiver aqui.',
    cnpjMissing:
      "Falta o CNPJ da agência. Sem ele, nenhum orçamento ou contrato pode ser enviado. Preencha o campo CNPJ abaixo e toque em 'Salvar dados da contratada'.",
    cnpjMissingReadOnly:
      'Falta o CNPJ da agência. Sem ele, nenhum orçamento ou contrato pode ser enviado. Peça a um proprietário ou administrador para preencher nesta tela.',
    cnpjInvalid:
      "O CNPJ salvo não é válido (o dígito verificador não confere). Até ele ser corrigido, nenhum orçamento ou contrato pode ser enviado. Corrija o campo CNPJ abaixo e toque em 'Salvar dados da contratada'.",
    cnpjInvalidReadOnly:
      'O CNPJ salvo não é válido (o dígito verificador não confere). Até ele ser corrigido, nenhum orçamento ou contrato pode ser enviado. Peça a um proprietário ou administrador para corrigir nesta tela.',
    cnpjHint:
      'Com ou sem pontuação, como 12.345.678/0001-95. Pode ficar em branco por enquanto, mas sem ele orçamentos e contratos não são enviados.',
    noSignerCandidates:
      'Nenhum proprietário ou administrador ativo para assinar pela RecJota. Ative ou convide um em Configurações › Usuários da agência.',
    conditionsRestored:
      "Texto sugerido de volta nos campos. Toque em 'Salvar condições' para guardar.",
    nextNumberHint: (current: number) =>
      `Hoje o próximo é ${current}. O número só aumenta: use um valor maior para seguir a série que você já usava.`,
    settingsLink: 'Abrir Configurações › Comercial',
    settingsLinkHint:
      'Dados da contratada que saem nos orçamentos e contratos, numeração e condições padrão.',
  }),
  catalog: Object.freeze({
    seeded: (count: number) =>
      count === 1
        ? 'Catálogo sugerido adicionado: 1 serviço. Confira o preço: ele entra como R$ 0,00 para você pôr o seu.'
        : `Catálogo sugerido adicionado: ${count} serviços. Confira os preços: eles entram como R$ 0,00 para você pôr os seus.`,
    seedNothing:
      'Os serviços sugeridos já estão no catálogo. Edite os que quiser ou cadastre um serviço novo.',
    archiveConfirm: (name: string) =>
      `Arquivar "${name}"? Ele some de "Adicionar do catálogo"; os orçamentos que já o usam não mudam.`,
    licenseHint:
      'Usada quando a unidade é "Licença de uso". O padrão recomendado é licença não exclusiva durante a vigência do contrato.',
    priceHint: 'Valor em reais, como 2.500,00. Pode mudar em cada orçamento.',
    packagePriceLabel: 'Valor do pacote (R$)',
    photosIncludedLabel: 'Fotos incluídas',
    photosIncludedHint: 'De 1 a 1.000. A galeria nova já vem com esse número.',
    extraPhotoLabel: 'Preço da foto extra (R$)',
    extraPhotoHint: 'Vazio = este pacote não vende fotos extras.',
    zeroPrice: 'Preço a definir',
    archivedBadge: 'Arquivado',
  }),
  leads: Object.freeze({
    created: 'Contato cadastrado. Quando ele pedir orçamento, ele já aparece para você escolher.',
    saved: 'Contato salvo.',
    lost: 'Contato marcado como perdido. Os orçamentos dele continuam guardados.',
    reopened: 'O contato voltou para Em negociação.',
    erased: (name: string) =>
      `Contato ${name} excluído, com os orçamentos, os registros e os arquivos dele.`,
    erasedNotice: 'Contato excluído, com os orçamentos, os registros e os arquivos dele.',
    eraseIntro:
      'Excluir apaga de vez o contato, os orçamentos dele (com aceites e links) e os arquivos guardados. Não dá para desfazer.',
    eraseConfirmHint: (name: string) => `Digite o nome do contato (${name}) para confirmar.`,
    eraseNameMismatch:
      'O nome digitado não confere. Digite o nome do contato exatamente como aparece.',
    convertIntro:
      'Os dados abaixo vêm do aceite (ou do contato). Confira antes de criar: o cliente nasce com eles e os orçamentos do contato passam para ele.',
    linkIntro: 'Escolha o cliente que já existe para levar os orçamentos deste contato para ele.',
    linkClientArchived:
      'Este cliente está arquivado. Reative o cliente ou escolha outro para vincular o contato.',
    grantAccess: (name: string) =>
      `Dar acesso ao cliente para ${name} (responsável pelo orçamento)`,
    linked: (clientName: string) =>
      `Contato vinculado ao cliente ${clientName}. Os orçamentos dele agora estão no cliente.`,
    converted: (clientName: string) =>
      `Cliente ${clientName} criado. Os orçamentos do contato agora estão nele.`,
    convertedBanner: (clientName: string) =>
      `Este contato virou o cliente ${clientName}. Os orçamentos dele estão no cliente.`,
    lostBanner:
      'Contato marcado como perdido. Toque em "Voltar para em negociação" se ele retomar a conversa.',
    requestSent:
      'Só um proprietário ou administrador cadastra cliente. Avisamos a eles agora; quando o cliente for criado, este contato mostra o cliente dele.',
    noOwner: 'Sem responsável',
    quotesEmpty:
      'Nenhum orçamento para este contato ainda. Os orçamentos feitos para ele aparecem aqui.',
    notFound:
      'Não encontramos este contato. Ele pode ter sido excluído. Volte para a lista de contatos.',
  }),
  clientSection: Object.freeze({
    title: 'Comercial',
    empty:
      'Nenhum orçamento ou contrato para este cliente ainda. Os orçamentos e contratos dele aparecem aqui assim que forem criados no Comercial.',
    openHub: 'Abrir o Comercial',
    quotes: 'Orçamentos',
    contracts: 'Contratos',
  }),
});
