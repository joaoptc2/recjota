/**
 * Dados públicos da RecJota usados na página inicial (brand book v1.0 e papelaria):
 * razão social, CNPJ e contatos que já saem impressos nos orçamentos.
 */
export const SITE = Object.freeze({
  url: 'https://recjota.com.br',
  legalName: 'RecJota Comunicação Ltda.',
  cnpj: '41.882.106/0001-47',
  city: 'Recife, PE',
  email: 'contato@recjota.com.br',
  phoneDisplay: '+55 81 99412-3340',
  /** Número no formato do wa.me (só dígitos, com DDI). */
  whatsapp: '5581994123340',
  tagline: 'Gravamos a presença de quem cuida de pessoas.',
});

/** Link do WhatsApp com a primeira mensagem já escrita. */
export function whatsappLink(message: string): string {
  return `https://wa.me/${SITE.whatsapp}?text=${encodeURIComponent(message)}`;
}
