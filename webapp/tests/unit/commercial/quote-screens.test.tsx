import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QuoteAcceptance } from '@/components/commercial/quote/quote-acceptance';
import { QuoteSummary } from '@/components/commercial/quote/quote-summary';
import { OtpInput } from '@/components/public/otp-input';
import {
  countdownLabel,
  PORTAL_QUOTE_STATUS_LABELS,
  QUOTE_ACCEPT_FIELDS,
  QUOTE_ACCEPT_TEXT_FIELDS,
  QUOTE_DECLINE_OPTIONS,
  QUOTE_SCREEN_MESSAGES,
  quoteEyebrowOf,
  waitLabel,
} from '@/shared/rules/commercial/quote-screens';
import { OTP_LENGTH, sanitizeOtp } from '@/shared/rules/otp';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, replace: () => undefined, push: () => undefined }),
  usePathname: () => '/orcamento/x',
}));

/**
 * Regras puras e componentes das telas do aceite do orçamento (ESPEC-FASES-2-4, A.5, A.19 e G.2.5;
 * passo C11a): o cabeçalho em mono, as esperas ("0:45", "3 minutos"), o código só com números, o
 * campo do código acessível (um campo só, teclado numérico, sugestão do código) e o passo 1 com os
 * campos certos para PF e PJ. Nada de promessa de validade em cartório nem de Lei 14.063.
 */

describe('textos e regras das telas do orçamento', () => {
  it('cabeçalho em mono com número, versão, data e validade; sem data, a parte some', () => {
    expect(
      quoteEyebrowOf({
        number: '2026/113',
        version: 2,
        issuedOn: '2026-12-24',
        validUntil: '2027-01-08',
      }),
    ).toBe('ORÇAMENTO 2026/113 · v2 · 24 DEZ 2026 · VÁLIDO ATÉ 08 JAN 2027');
    expect(quoteEyebrowOf({ number: '2026/7', version: 1, issuedOn: null, validUntil: null })).toBe(
      'ORÇAMENTO 2026/7 · v1',
    );
  });

  it('contagem do "Enviar outro código" e espera do limite em português', () => {
    expect(countdownLabel(45)).toBe('0:45');
    expect(countdownLabel(60)).toBe('1:00');
    expect(countdownLabel(0)).toBe('0:00');
    expect(countdownLabel(-3)).toBe('0:00');
    expect(countdownLabel(59.2)).toBe('1:00');
    expect(waitLabel(1)).toBe('1 segundo');
    expect(waitLabel(30)).toBe('30 segundos');
    expect(waitLabel(60)).toBe('1 minuto');
    expect(waitLabel(61)).toBe('2 minutos');
    expect(waitLabel(0)).toBe('1 segundo');
  });

  it('o código fica só com os números e no máximo 6 (colar "123 456" ou "123-456" funciona)', () => {
    expect(OTP_LENGTH).toBe(6);
    expect(sanitizeOtp('123 456')).toBe('123456');
    expect(sanitizeOtp('123-456')).toBe('123456');
    expect(sanitizeOtp('Seu código: 482913.')).toBe('482913');
    expect(sanitizeOtp('12345678')).toBe('123456');
    expect(sanitizeOtp('abc')).toBe('');
  });

  it('campos com os nomes do Zod; só os de texto voltam no erro (nunca o código)', () => {
    expect(QUOTE_ACCEPT_FIELDS.code).toBe('code');
    expect(QUOTE_ACCEPT_TEXT_FIELDS).not.toContain('code');
    expect(QUOTE_ACCEPT_TEXT_FIELDS).not.toContain('challengeUlid');
    expect(QUOTE_DECLINE_OPTIONS.map((option) => option.value)).toEqual([
      'preco',
      'prazo',
      'escopo',
      'outra_empresa',
      'outro',
    ]);
    expect(PORTAL_QUOTE_STATUS_LABELS.open).toBe('Aguardando sua resposta');
  });

  it('nenhum texto promete validade em cartório nem cita a Lei 14.063', () => {
    const all = JSON.stringify(QUOTE_SCREEN_MESSAGES);
    expect(all).not.toMatch(/cart[óo]rio|14\.063|reconhecid/i);
  });
});

describe('campo do código (OtpInput)', () => {
  it('um campo só, com rótulo, teclado numérico, sugestão do código e as seis caixas escondidas do leitor de tela', () => {
    const html = renderToStaticMarkup(
      <OtpInput
        id="codigo"
        name="code"
        value="48"
        onChange={() => undefined}
        label="Código de 6 números"
        describedBy="codigo-ajuda"
      />,
    );
    expect(html).toContain('<label for="codigo"');
    expect(html.match(/<input/g)).toHaveLength(1);
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('autoComplete="one-time-code"');
    expect(html).toContain('pattern="[0-9]*"');
    expect(html).toContain('aria-describedby="codigo-ajuda"');
    expect(html).toContain('value="48"');
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/data-testid="otp-box"/g)).toHaveLength(6);
    expect(html).toContain('text-base');
    expect(html).not.toContain('aria-invalid');
  });

  it('com erro: aria-invalid e borda de erro; valor sujo chega limpo', () => {
    const html = renderToStaticMarkup(
      <OtpInput name="code" value="12 34ab" onChange={() => undefined} label="Código" invalid />,
    );
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('value="1234"');
    expect(html).toContain('border-rose-700');
  });
});

describe('passo 1 do aceite e resumo', () => {
  const base = {
    contentSha256: 'a'.repeat(64),
    consentTexts: {
      read: 'Li o orçamento ABCD-1234-EF56 inteiro.',
      esign: 'Concordo em aceitar por assinatura eletrônica simples.',
      powers: 'Tenho poderes para contratar em nome de Clínica Sol Ltda.',
    },
    prefill: { name: '', email: '' },
    accountEmail: null,
    requestCode: async () => ({ ok: true as const, message: '' }),
    confirm: async () => ({ ok: true as const, message: '' }),
    receiptHref: '/orcamento/x/comprovante',
    pdfHref: '/orcamento/x/pdf',
    onClose: () => undefined,
  };

  it('PJ pelo link: nome, CPF, cargo, e-mail e as três caixas com o texto do servidor', () => {
    const html = renderToStaticMarkup(
      <QuoteAcceptance
        {...base}
        mode="link"
        contratante={{ kind: 'cnpj', name: 'Clínica Sol Ltda.', document: '11222333000181' }}
      />,
    );
    for (const label of [
      'Seu nome completo',
      'Seu CPF',
      'Seu cargo na empresa',
      'Seu e-mail (o código vai para ele)',
    ]) {
      expect(html).toContain(label);
    }
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain(base.consentTexts.powers);
    expect(html).toContain(`value="${base.contentSha256}"`);
    expect(html).toContain('Enviar código');
    expect(html).toContain('noValidate');
  });

  it('PF no portal: sem cargo, sem poderes, sem campo de e-mail (vai para o da conta)', () => {
    const html = renderToStaticMarkup(
      <QuoteAcceptance
        {...base}
        mode="portal"
        accountEmail="c***@clinica.test"
        contratante={{ kind: 'cpf', name: 'Ana Souza', document: '52998224725' }}
      />,
    );
    expect(html).not.toContain('Seu cargo na empresa');
    expect(html).not.toContain('Seu e-mail (o código vai para ele)');
    expect(html).toContain('c***@clinica.test');
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  });

  it('resumo: total, mensal, plano e o PDF (ou o aviso de que fica pronto em segundos)', () => {
    // O real formatado usa espaço inseparável entre "R$" e o número.
    const ready = renderToStaticMarkup(
      <QuoteSummary
        eyebrow="ORÇAMENTO 2026/113 · v1"
        title="Cobertura do evento"
        totalOnceCents={250_000}
        totalMonthlyCents={90_000}
        monthlyDueDay={10}
        plan={[{ label: 'Entrada', amountCents: 125_000, due: 'no aceite' }]}
        documentCode="ABCD-1234-EF56"
        pdf={{ href: '/orcamento/x/pdf', ready: true }}
      />,
    ).replaceAll('\u00a0', ' ');
    expect(ready).toContain('R$ 2.500,00');
    expect(ready).toContain('R$ 900,00/mês');
    expect(ready).toContain('todo dia 10');
    expect(ready).toContain('Entrada');
    expect(ready).toContain('ABCD-1234-EF56');
    expect(ready).toContain('href="/orcamento/x/pdf"');

    const preparing = renderToStaticMarkup(
      <QuoteSummary
        title="Cobertura"
        totalOnceCents={100}
        totalMonthlyCents={0}
        monthlyDueDay={null}
        plan={[]}
        documentCode={null}
        pdf={{ href: '/orcamento/x/pdf', ready: false }}
      />,
    );
    expect(preparing).toContain('data-testid="quote-pdf-preparing"');
    expect(preparing).not.toContain('href="/orcamento/x/pdf"');
    expect(preparing).not.toContain('/mês');
  });
});
