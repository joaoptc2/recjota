import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { mailTemplates } from '@/server/mail/templates/definitions';
import { formatBrl } from '@/shared/rules/money';

/**
 * E-mails da cobrança (ESPEC-FASES-2-4, H.7 a H.9; passo F4-6): a cobrança enviada pela agência, o
 * lembrete automático e o aviso "Já paguei" para a agência. O link `/pagar/<token>` só vai nos dois
 * primeiros (e-mails sensíveis: falha não guarda o conteúdo); o código Pix nunca vai em e-mail.
 */

const BRANDING: AgencyBranding = {
  name: 'Agência Sol',
  primaryColor: '#FF6600',
  supportEmail: null,
};
const ENTRY_ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const LINK_ULID = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const PAY_URL = `https://app.test/pagar/${'a1B2'.repeat(16)}`;

const charge = {
  recipientName: 'Ana Souza',
  clientName: 'Clínica Sorriso',
  code: '2026/0123',
  description: 'Gestão de redes — jan/2027',
  balanceCents: 150_000,
  dueOn: '2027-01-10',
  linkExpiresOn: '2027-03-11',
  payUrl: PAY_URL,
  entryUlid: ENTRY_ULID,
  linkUlid: LINK_ULID,
};

describe('e-mails da cobrança', () => {
  it('cobrança: assunto, saldo, vencimento, botão para o link, validade; sem código Pix', () => {
    const mail = renderMail('finance-charge', charge, BRANDING);
    expect(mail.subject).toBe('Cobrança 2026/0123 — Agência Sol');
    expect(mail.text).toContain('Olá, Ana.');
    expect(mail.text).toContain(
      `Segue a cobrança 2026/0123 de Clínica Sorriso: Gestão de redes — jan/2027, no valor de ${formatBrl(150_000)}.`,
    );
    expect(mail.text).toContain('Vencimento: 10/01/2027.');
    expect(mail.text).toContain(`Ver e pagar com Pix: ${PAY_URL}`);
    expect(mail.text).toContain('O link vale até 11/03/2027.');
    expect(mail.html).toContain(`href="${PAY_URL}"`);
    expect(`${mail.text}${mail.html}`).not.toMatch(/000201/);
    expect(mailTemplates['finance-charge'].sensitive).toBe(true);
  });

  it('lembrete: título por estágio (3 dias antes, no dia, 3 e 10 dias depois)', () => {
    const titles = new Map<number, string>([
      [-3, 'A cobrança 2026/0123 vence em 3 dias'],
      [0, 'A cobrança 2026/0123 vence hoje'],
      [3, 'A cobrança 2026/0123 venceu há 3 dias'],
      [10, 'A cobrança 2026/0123 venceu há 10 dias'],
    ]);
    for (const [offsetDays, title] of titles) {
      const mail = renderMail('finance-charge-reminder', { ...charge, offsetDays }, BRANDING);
      expect(mail.subject).toBe(`${title} — Agência Sol`);
      expect(mail.text).toContain(`Ver e pagar com Pix: ${PAY_URL}`);
      expect(mail.text).not.toMatch(/000201/);
    }
    const late = renderMail('finance-charge-reminder', { ...charge, offsetDays: 10 }, BRANDING);
    expect(late.text).toContain('ainda aparece em aberto para nós');
    expect(late.text).toContain('Se você já pagou, desconsidere');
    expect(mailTemplates['finance-charge-reminder'].sensitive).toBe(true);
  });

  it('lembrete com estágio fora da régua, valor zero ou link sem http(s) não passa pelo schema', () => {
    for (const bad of [
      { ...charge, offsetDays: 7 },
      { ...charge, offsetDays: 0, balanceCents: 0 },
      { ...charge, offsetDays: 0, payUrl: 'javascript:alert(1)' },
    ]) {
      expect(() => renderMail('finance-charge-reminder', bad, BRANDING)).toThrow();
    }
  });

  it('"Já paguei": quem avisou, por onde, o recado (como texto) e o botão para o título', () => {
    const mail = renderMail(
      'finance-payer-notified',
      {
        recipientName: 'Rafael Lima',
        clientName: 'Clínica Sorriso',
        code: '2026/0123',
        description: 'Gestão de redes — jan/2027',
        balanceCents: 150_000,
        message: 'Paguei <b>hoje</b> às 10h.',
        via: 'link',
        entryUrl: `https://app.test/painel/financeiro/titulos/${ENTRY_ULID}`,
        entryUlid: ENTRY_ULID,
      },
      BRANDING,
    );
    expect(mail.subject).toBe('Clínica Sorriso avisou que pagou a cobrança 2026/0123');
    expect(mail.text).toContain('avisou pelo link de cobrança que pagou a cobrança 2026/0123');
    expect(mail.text).toContain('Paguei <b>hoje</b> às 10h.');
    expect(mail.html).not.toContain('<b>hoje</b>');
    expect(mail.text).toContain('registre o recebimento no título');
    expect(mail.html).toContain(`href="https://app.test/painel/financeiro/titulos/${ENTRY_ULID}"`);
    expect(mail.text).not.toContain('/pagar/');
    expect(mailTemplates['finance-payer-notified'].sensitive).toBe(false);
  });

  it('"Já paguei" pelo portal, sem recado', () => {
    const mail = renderMail(
      'finance-payer-notified',
      {
        recipientName: null,
        clientName: 'Clínica Sorriso',
        code: '2026/0123',
        description: 'Gestão de redes — jan/2027',
        balanceCents: 0,
        message: null,
        via: 'portal',
        entryUrl: `https://app.test/painel/financeiro/titulos/${ENTRY_ULID}`,
        entryUlid: ENTRY_ULID,
      },
      BRANDING,
    );
    expect(mail.text).toContain('avisou pelo portal que pagou');
    expect(mail.text).not.toContain('Recado de quem pagou');
  });
});
