/**
 * Dados públicos da RecJota usados na página inicial (brand book v1.0 e papelaria): razão social,
 * contatos e, quando houver, o CNPJ.
 */
export const SITE = Object.freeze({
  url: 'https://recjota.com.br',
  legalName: 'RecJota Comunicação Ltda.',
  /**
   * CNPJ que a página inicial mostra (formatado, como "12.345.678/0001-95"), ou `null` para não
   * mostrar nada. O número impresso no material da marca não fecha o dígito verificador, então não
   * entra aqui nem é "corrigido": o dono informa o número real (decisão de 2026-12-23,
   * ESPEC-FASES-2-4, Parte E). Nos orçamentos, contratos e na tela Pix vale o CNPJ de
   * Configurações → Comercial (`commercial_settings.contractor_document`), nunca este.
   */
  cnpj: null as string | null,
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

/** A linha "CNPJ …" do rodapé da página inicial; sem CNPJ cadastrado em `SITE`, `null` (a linha some). */
export function siteCnpjLine(cnpj: string | null = SITE.cnpj): string | null {
  const text = (cnpj ?? '').trim();
  return text === '' ? null : `CNPJ ${text}`;
}
