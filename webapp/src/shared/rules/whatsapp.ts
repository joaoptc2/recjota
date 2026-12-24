/**
 * Mensagem pronta de WhatsApp (ESPEC-FASES-2-4, A.10). Código puro. Só o `wa.me` (sem API): a
 * pessoa toca no botão, o WhatsApp abre com o texto e ela escolhe enviar.
 *
 * Regra comum dos textos das áreas (`whatsAppGalleryText`, e depois orçamento, contrato e
 * cobrança): o texto leva o link e nunca um segredo (PIN, código, Pix copia-e-cola), que vai numa
 * mensagem separada.
 */

/**
 * Como o `rawurlencode` do PHP: espaço vira `%20` e `!'()*` também são codificados (o
 * `encodeURIComponent` os deixa como estão). Saiu de `approvals.ts`, que reexporta.
 */
export function rawUrlEncode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Telefone para o `wa.me`: só os dígitos, com o 55 do Brasil na frente quando vierem 10 ou 11
 * (DDD + número). Com outro tamanho (já com o 55, ou de fora), fica como veio. Escrito com `+` na
 * frente, o número já traz o país e também fica como veio (um "+1 415 555 0100" tem 11 dígitos e
 * não é do Brasil). Sem dígito, `''`.
 */
export function normalizeWhatsAppPhone(text: string | null | undefined): string {
  const trimmed = (text ?? '').trim();
  const digits = trimmed.replace(/\D+/g, '');
  if (trimmed.startsWith('+')) {
    return digits;
  }
  return digits.length === 10 || digits.length === 11 ? `55${digits}` : digits;
}

/**
 * `https://wa.me/<dígitos>?text=<texto>`. Sem telefone, `https://wa.me/?text=…` abre a escolha do
 * contato no WhatsApp.
 */
export function whatsAppUrl(phone: string | null | undefined, text: string): string {
  return `https://wa.me/${normalizeWhatsAppPhone(phone)}?text=${rawUrlEncode(text)}`;
}
