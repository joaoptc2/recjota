import { describe, expect, it } from 'vitest';
import { rawUrlEncode as approvalsRawUrlEncode } from '@/shared/rules/approvals';
import { normalizeWhatsAppPhone, rawUrlEncode, whatsAppUrl } from '@/shared/rules/whatsapp';

/** Mensagem pronta de WhatsApp (ESPEC-FASES-2-4, A.10). */
describe('whatsapp', () => {
  it('rawUrlEncode codifica como o rawurlencode do PHP; approvals reexporta a mesma função', () => {
    expect(rawUrlEncode("a b!'()*")).toBe('a%20b%21%27%28%29%2A');
    expect(rawUrlEncode('Olá, Ana')).toBe('Ol%C3%A1%2C%20Ana');
    expect(approvalsRawUrlEncode).toBe(rawUrlEncode);
  });

  it('normalizeWhatsAppPhone: só dígitos, com 55 quando vêm 10 ou 11', () => {
    expect(normalizeWhatsAppPhone('(81) 99999-0000')).toBe('5581999990000');
    expect(normalizeWhatsAppPhone('81 3333-0000')).toBe('558133330000');
    expect(normalizeWhatsAppPhone('+55 (81) 99999-0000')).toBe('5581999990000');
    expect(normalizeWhatsAppPhone('+1 415 555 0100')).toBe('14155550100');
    expect(normalizeWhatsAppPhone('')).toBe('');
    expect(normalizeWhatsAppPhone(null)).toBe('');
    expect(normalizeWhatsAppPhone(undefined)).toBe('');
  });

  it('whatsAppUrl: wa.me com o número; sem telefone abre a escolha do contato', () => {
    expect(whatsAppUrl('(81) 99999-0000', 'Oi!')).toBe('https://wa.me/5581999990000?text=Oi%21');
    expect(whatsAppUrl(null, 'Olá, mundo')).toBe('https://wa.me/?text=Ol%C3%A1%2C%20mundo');
  });
});
