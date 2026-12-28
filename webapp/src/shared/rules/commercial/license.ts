/**
 * Direitos de uso das obras (ESPEC-FASES-2-4, G.2.1, item 3; G.5.5). O padrão recomendado é
 * licença não exclusiva para redes sociais e site durante a vigência do contrato, no Brasil.
 * Cessão de direitos só com o item "Licença de uso" precificado e prazo escrito (Lei 9.610,
 * arts. 49 e 50): nunca "cessão de todos os direitos para sempre" (C-D1). Uso em portfólio vem
 * desligado (C-D15: LGPD, art. 11, §4º, quando há imagem de paciente). Código puro.
 */

export const LICENSE_KINDS = Object.freeze(['licenca', 'cessao'] as const);
export type LicenseKind = (typeof LICENSE_KINDS)[number];

export const LICENSE_KIND_LABELS: Readonly<Record<LicenseKind, string>> = Object.freeze({
  licenca: 'Licença de uso',
  cessao: 'Cessão de direitos',
});

export const LICENSE_PURPOSES = Object.freeze([
  'redes_sociais',
  'site',
  'anuncios_pagos',
  'material_impresso',
  'apresentacoes',
  'imprensa',
] as const);
export type LicensePurpose = (typeof LICENSE_PURPOSES)[number];

export const LICENSE_PURPOSE_LABELS: Readonly<Record<LicensePurpose, string>> = Object.freeze({
  redes_sociais: 'redes sociais',
  site: 'site',
  anuncios_pagos: 'anúncios pagos',
  material_impresso: 'material impresso',
  apresentacoes: 'apresentações',
  imprensa: 'imprensa',
});

export const LICENSE_MEDIA = Object.freeze([
  'instagram',
  'facebook',
  'tiktok',
  'youtube',
  'linkedin',
  'google',
  'whatsapp',
] as const);
export type LicenseMedium = (typeof LICENSE_MEDIA)[number];

export const LICENSE_MEDIUM_LABELS: Readonly<Record<LicenseMedium, string>> = Object.freeze({
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  google: 'Google (perfil da empresa)',
  whatsapp: 'WhatsApp',
});

/** Termos de licença: `license_defaults` do catálogo, `license` do item e `terms.license` do contrato. */
export interface LicenseTerms {
  kind: LicenseKind;
  exclusive: boolean;
  purposes: LicensePurpose[];
  /** Mídias específicas; vazio = todas as das finalidades. */
  media: LicenseMedium[];
  /** Prazo em meses; nulo = durante a vigência do contrato (só na licença). */
  termMonths: number | null;
  territory: string;
  creditRequired: boolean;
  editsAllowed: boolean;
  portfolioUse: boolean;
}

export const LICENSE_LIMITS = Object.freeze({ termMonthsMax: 120, territoryMax: 80 });

/** Licença não exclusiva para redes sociais e site, durante a vigência, no Brasil. */
export function defaultLicenseTerms(): LicenseTerms {
  return {
    kind: 'licenca',
    exclusive: false,
    purposes: ['redes_sociais', 'site'],
    media: [],
    termMonths: null,
    territory: 'Brasil',
    creditRequired: false,
    editsAllowed: false,
    portfolioUse: false,
  };
}

function joinList(items: readonly string[]): string {
  if (items.length <= 1) {
    return items[0] ?? '';
  }
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

/** Prazo por extenso: "durante a vigência do contrato", "por 12 meses", "por 1 mês". */
export function licenseTermText(terms: Pick<LicenseTerms, 'termMonths'>): string {
  if (terms.termMonths === null) {
    return 'durante a vigência do contrato';
  }
  return terms.termMonths === 1 ? 'por 1 mês' : `por ${terms.termMonths} meses`;
}

/**
 * A licença em uma frase, para o item, a condição e a cláusula: "Licença de uso não exclusiva,
 * para redes sociais e site, durante a vigência do contrato, no território Brasil, sem crédito
 * obrigatório, sem edição pelo contratante e sem uso em portfólio da agência."
 */
export function describeLicense(terms: LicenseTerms): string {
  const kind =
    terms.kind === 'cessao'
      ? `Cessão ${terms.exclusive ? 'exclusiva' : 'não exclusiva'} dos direitos patrimoniais`
      : `Licença de uso ${terms.exclusive ? 'exclusiva' : 'não exclusiva'}`;
  const purposes = terms.purposes.map((purpose) => LICENSE_PURPOSE_LABELS[purpose]);
  const media = terms.media.map((medium) => LICENSE_MEDIUM_LABELS[medium]);
  const parts = [kind];
  if (purposes.length > 0) {
    parts.push(`para ${joinList(purposes)}`);
  }
  if (media.length > 0) {
    parts.push(`nas mídias ${joinList(media)}`);
  }
  parts.push(licenseTermText(terms));
  parts.push(`no território ${terms.territory}`);
  parts.push(terms.creditRequired ? 'com crédito à agência' : 'sem crédito obrigatório');
  parts.push(
    terms.editsAllowed ? 'com edição permitida ao contratante' : 'sem edição pelo contratante',
  );
  parts.push(
    terms.portfolioUse ? 'com uso em portfólio da agência' : 'sem uso em portfólio da agência',
  );
  return `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}.`;
}
