import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { mailTemplates } from '@/server/mail/templates/definitions';
import { formatBrl } from '@/shared/rules/money';

/**
 * E-mails do núcleo do financeiro (ESPEC-FASES-2-4, H.5 e H.8; passo F4-3): o aviso da troca da
 * chave Pix e o recibo. Nenhum leva a chave inteira, o código Pix, CPF/CNPJ nem link com token.
 */

const BRANDING: AgencyBranding = {
  name: 'Agência Sol',
  primaryColor: '#FF6600',
  supportEmail: null,
};

const ENTRY_ULID = '01JABCDEFGHJKMNPQRSTVWXYZ0';

describe('e-mails do financeiro', () => {
  it('"A chave Pix das cobranças foi trocada": quem, quando (no fuso), chave mascarada e o alerta', () => {
    const mail = renderMail(
      'finance-pix-key-changed',
      {
        recipientName: 'Joana Lima',
        changedByName: 'Rafael',
        keyTypeLabel: 'CNPJ',
        keyMasked: '••••0195',
        merchantName: 'AGENCIA SOL',
        merchantCity: 'RECIFE',
        changedAt: '2026-12-09T15:30:00.000Z',
        timezone: 'America/Recife',
        settingsUrl: 'https://app.test/painel/financeiro/configuracoes',
      },
      BRANDING,
    );
    expect(mail.subject).toBe('A chave Pix das cobranças foi trocada — Agência Sol');
    expect(mail.text).toContain('Olá, Joana.');
    expect(mail.text).toContain(
      'Rafael trocou a chave Pix que vai nas cobranças em 09/12/2026 12:30.',
    );
    expect(mail.text).toContain('Nova chave: CNPJ ••••0195.');
    expect(mail.text).toContain('No app do banco do cliente vai aparecer: AGENCIA SOL · RECIFE.');
    expect(mail.text).toContain('troque a sua senha');
    expect(mail.html).toContain('href="https://app.test/painel/financeiro/configuracoes"');
    expect(mail.text).not.toMatch(/\d{14}/);
  });

  it('a chave inteira não passa pelo schema do e-mail', () => {
    expect(() =>
      renderMail(
        'finance-pix-key-changed',
        {
          recipientName: null,
          changedByName: 'Rafael',
          keyTypeLabel: 'CNPJ',
          keyMasked: '11222333000181',
          merchantName: 'AGENCIA SOL',
          merchantCity: 'RECIFE',
          changedAt: '2026-12-09T15:30:00.000Z',
          timezone: 'America/Recife',
          settingsUrl: 'https://app.test/x',
        },
        BRANDING,
      ),
    ).toThrow();
  });

  it('recibo: valor, data, código e saldo; quitado agradece; fala de um cliente', () => {
    const partial = renderMail(
      'finance-receipt',
      {
        recipientName: 'Marta Souza',
        clientName: 'Padaria Boa',
        description: 'Gestão de redes — jan/2027',
        code: '2026/0007',
        cashCents: 50_000,
        paidOn: '2027-01-08',
        remainingCents: 100_000,
        entryUlid: ENTRY_ULID,
      },
      BRANDING,
    );
    expect(partial.subject).toBe(`Recebemos ${formatBrl(50_000)} de Padaria Boa — obrigado`);
    expect(partial.text).toContain('Olá, Marta.');
    expect(partial.text).toContain(
      `Recebemos ${formatBrl(50_000)} em 08/01/2027, referente a 2026/0007 · Gestão de redes — jan/2027.`,
    );
    expect(partial.text).toContain(`Ainda falta ${formatBrl(100_000)} desta cobrança.`);

    const paid = renderMail(
      'finance-receipt',
      {
        recipientName: null,
        clientName: 'Padaria Boa',
        description: 'Diária extra',
        code: null,
        cashCents: 1_500,
        paidOn: '2027-01-08',
        remainingCents: 0,
        entryUlid: ENTRY_ULID,
      },
      BRANDING,
    );
    expect(paid.text).toContain('referente a Diária extra.');
    expect(paid.text).toContain('Esta cobrança está quitada. Obrigado!');
    expect(paid.text).not.toContain('Olá');

    const definition = mailTemplates['finance-receipt'] as {
      aboutClient?: (data: unknown) => boolean;
    };
    expect(definition.aboutClient?.({})).toBe(true);
  });
});

describe('aviso do fee mensal (F4-5)', () => {
  const RECURRENCE_ULID = '01JABCDEFGHJKMNPQRSTVWXYZ1';

  it('reajuste: assunto e frase de H.2.2-B com cliente e mês, botão para o fee; fala de um cliente', () => {
    const mail = renderMail(
      'finance-recurrence-alert',
      {
        recipientName: 'Ana Souza',
        clientName: 'Padaria Sol',
        kind: 'adjustment',
        competence: '2027-03-01',
        recurrenceUlid: RECURRENCE_ULID,
        feeUrl: `https://app.test/painel/financeiro/fees/${RECURRENCE_ULID}`,
      },
      BRANDING,
    );
    expect(mail.subject).toBe('Reajuste do fee de Padaria Sol em mar/2027');
    expect(mail.text).toContain('Olá, Ana.');
    expect(mail.text).toContain(
      'Reajuste do fee de Padaria Sol em mar/2027: confira o índice do período e aplique em Financeiro → Fee mensal.',
    );
    expect(mail.text).toContain(
      `Abrir o fee e aplicar o reajuste: https://app.test/painel/financeiro/fees/${RECURRENCE_ULID}`,
    );
    expect(mail.html).toContain(
      `href="https://app.test/painel/financeiro/fees/${RECURRENCE_ULID}"`,
    );
    expect(mail.text).not.toMatch(/R\$/);
    const definition = mailTemplates['finance-recurrence-alert'] as {
      aboutClient?: (data: unknown) => boolean;
      sensitive: boolean;
    };
    expect(definition.aboutClient?.({})).toBe(true);
    expect(definition.sensitive).toBe(false);
  });

  it('fim: "O fee de {cliente} termina em {mês} (última parcela). Renove ou encerre."', () => {
    const mail = renderMail(
      'finance-recurrence-alert',
      {
        recipientName: null,
        clientName: 'Estúdio Mar',
        kind: 'end',
        competence: '2027-06-01',
        recurrenceUlid: RECURRENCE_ULID,
        feeUrl: `https://app.test/painel/financeiro/fees/${RECURRENCE_ULID}`,
      },
      BRANDING,
    );
    expect(mail.subject).toBe('O fee de Estúdio Mar termina em jun/2027');
    expect(mail.text).toContain(
      'O fee de Estúdio Mar termina em jun/2027 (última parcela). Renove ou encerre.',
    );
    expect(mail.text).not.toContain('Olá');
  });

  it('competência fora do dia 1 ou tipo desconhecido não passa pelo schema', () => {
    const base = {
      recipientName: null,
      clientName: 'X',
      recurrenceUlid: RECURRENCE_ULID,
      feeUrl: 'https://app.test/x',
    };
    expect(() =>
      renderMail(
        'finance-recurrence-alert',
        { ...base, kind: 'end', competence: '2027-06-10' },
        BRANDING,
      ),
    ).toThrow();
    expect(() =>
      renderMail(
        'finance-recurrence-alert',
        { ...base, kind: 'pix', competence: '2027-06-01' },
        BRANDING,
      ),
    ).toThrow();
  });
});
