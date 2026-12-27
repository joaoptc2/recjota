/**
 * Nomes dos campos dos formulários de Configurações › Comercial, do catálogo e dos contatos
 * (ESPEC-FASES-2-4, G.5.2): os mesmos nomes das chaves do Zod (`src/shared/schemas/commercial.ts`),
 * para a tela e as funções prontas das Server Actions não divergirem. Código puro.
 */

export const SETTINGS_FORM_FIELDS = Object.freeze([
  'legalName',
  'tradeName',
  'document',
  'address',
  'cityUf',
  'email',
  'phone',
  'website',
  'signerUserUlid',
  'signerTitle',
  'forumCityUf',
  'quoteValidityDays',
  'signatureDeadlineDays',
  'lateFeeBpsPj',
  'interestMonthlyBpsPj',
  'correctionIndex',
  'incidentNoticeBusinessDays',
  'suboperators',
  'nextQuoteNumber',
  'nextContractNumber',
  'lockVersion',
] as const);

/** "Condições padrão": um bloco por linha, na ordem da tela (campos repetidos). */
export const CONDITION_FORM_FIELDS = Object.freeze({
  key: 'conditionKey',
  title: 'conditionTitle',
  body: 'conditionBody',
  lockVersion: 'lockVersion',
});

export const CATALOG_FORM_FIELDS = Object.freeze([
  'name',
  'description',
  'unit',
  'unitLabel',
  'defaultPrice',
  'billing',
  'includedRevisionRounds',
  'deliveryBusinessDays',
  'photosIncluded',
  'extraPhotoPrice',
  'lockVersion',
] as const);

/** A licença padrão do serviço "Licença de uso" (só com a unidade `licenca_uso`). */
export const LICENSE_FORM_FIELDS = Object.freeze({
  kind: 'licenseKind',
  exclusive: 'licenseExclusive',
  purposes: 'licensePurposes',
  media: 'licenseMedia',
  termMonths: 'licenseTermMonths',
  territory: 'licenseTerritory',
  creditRequired: 'licenseCreditRequired',
  editsAllowed: 'licenseEditsAllowed',
  portfolioUse: 'licensePortfolioUse',
});

export const LEAD_FORM_FIELDS = Object.freeze([
  'contactName',
  'organizationName',
  'document',
  'email',
  'phone',
  'city',
  'source',
  'notes',
  'ownerUserUlid',
  'lockVersion',
] as const);

export const LEAD_LOST_FIELDS = Object.freeze(['reason', 'lockVersion'] as const);

export const CONVERT_LEAD_FIELDS = Object.freeze([
  'mode',
  'clientUlid',
  'name',
  'legalName',
  'document',
  'timezone',
  'grantAccessToOwner',
  'lockVersion',
] as const);

export const ERASE_LEAD_FIELDS = Object.freeze(['confirmName'] as const);
