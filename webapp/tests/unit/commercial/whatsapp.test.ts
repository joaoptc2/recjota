import { describe, expect, it } from 'vitest';
import { whatsAppContractText, whatsAppQuoteText } from '@/shared/rules/commercial/whatsapp';

/** Mensagens prontas de WhatsApp do comercial (ESPEC-FASES-2-4, A.10): link, nunca segredo. */

const plain = (text: string) => text.replace(/\u00a0/g, ' ');

describe('whatsApp do comercial', () => {
  it('orçamento: primeiro nome, número, título, total, validade e link', () => {
    expect(
      plain(
        whatsAppQuoteText({
          recipientName: 'Ana Souza',
          agencyName: 'RecJota',
          number: '2026/113',
          title: ' Proposta de conteúdo mensal ',
          totalOnceCents: 840_000,
          totalMonthlyCents: 0,
          validUntil: '2027-01-08',
          url: 'https://recjota.com.br/orcamento/abc',
        }),
      ),
    ).toBe(
      'Olá, Ana! Segue o orçamento 2026/113 da RecJota: Proposta de conteúdo mensal. Total R$ 8.400,00, válido até 08/01/2027. Para ver e aceitar pelo celular: https://recjota.com.br/orcamento/abc',
    );
  });

  it('orçamento só com fee mensal, ou com os dois; sem nome vira "Olá!"', () => {
    const base = {
      recipientName: null,
      agencyName: 'RecJota',
      number: '2026/114',
      title: 'Social',
      validUntil: '2027-01-08',
      url: 'https://x/orcamento/t',
    };
    expect(
      plain(whatsAppQuoteText({ ...base, totalOnceCents: 0, totalMonthlyCents: 290_000 })),
    ).toContain('Olá! Segue o orçamento 2026/114 da RecJota: Social. Total R$ 2.900,00/mês,');
    expect(
      plain(whatsAppQuoteText({ ...base, totalOnceCents: 100_000, totalMonthlyCents: 290_000 })),
    ).toContain('Total R$ 1.000,00 + R$ 2.900,00/mês,');
  });

  it('contrato: pronto para assinar, com o link', () => {
    expect(
      whatsAppContractText({
        recipientName: 'Ana',
        agencyName: 'RecJota',
        number: '2026/045',
        url: 'https://x/contrato/t',
      }),
    ).toBe(
      'Olá, Ana! O contrato 2026/045 da RecJota está pronto para você assinar. Para ler e assinar pelo celular: https://x/contrato/t',
    );
  });
});
