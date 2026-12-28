import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { mailTemplates } from '@/server/mail/templates/definitions';

/**
 * E-mails por papel na aprovação (ESPEC-FASE-5, trilha A1, A-D1/A-D6): quem **revisa** recebe o link
 * "comentar"; quem **acompanha** recebe o link "só ver". Nenhum dos dois promete decidir.
 */

const BRANDING: AgencyBranding = {
  name: 'Agência Sol',
  primaryColor: '#FF6600',
  supportEmail: null,
};

const BASE = {
  recipientName: 'Marcos da Acme',
  clientName: 'Acme',
  postTypeLabel: 'Carrossel',
  captionExcerpt: 'Linha 1\nLinha 2 <b>sem tag</b>',
  scheduledAt: '2026-03-15T21:00:00.000Z',
  linkExpiresAt: '2026-03-16T15:00:00.000Z',
  timezone: 'America/Sao_Paulo',
  linkUrl: 'https://app.test/aprovar/TOKEN',
};

describe('e-mails por papel na aprovação (A1)', () => {
  it('"Revise um post": comentar (não aprovar), prazo e validade no fuso, legenda literal', () => {
    const mail = renderMail(
      'approval-review-requested',
      { ...BASE, dueAt: '2026-03-12T15:00:00.000Z' },
      BRANDING,
    );
    expect(mail.subject).toBe('Revise um post — Acme');
    expect(mail.text).toContain('Olá, Marcos.');
    expect(mail.text).toContain('Comente o que achar');
    expect(mail.text).toContain('Ver e comentar: https://app.test/aprovar/TOKEN');
    expect(mail.text).toContain('Previsto para 15/03/2026 18:00.');
    expect(mail.text).toContain('Se puder comentar até 12/03/2026 12:00');
    expect(mail.text).toContain(
      'serve para comentar (não para aprovar) e vale até 16/03/2026 12:00',
    );
    expect(mail.text).not.toMatch(/\bAprovar\b/);
    expect(mail.html).toContain('href="https://app.test/aprovar/TOKEN"');
    expect(mail.html).toContain('&lt;b&gt;sem tag&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>sem tag</b>');
  });

  it('"Revise um post" sem nome, sem agendamento e sem prazo: nenhuma linha vazia de dado', () => {
    const mail = renderMail(
      'approval-review-requested',
      { ...BASE, recipientName: null, scheduledAt: null, dueAt: null },
      BRANDING,
    );
    expect(mail.text).not.toContain('Olá,');
    expect(mail.text).not.toContain('Previsto para');
    expect(mail.text).not.toContain('Se puder comentar até');
  });

  it('"Para acompanhar": só ver, sem pedir nada, e diz como passar a opinar', () => {
    const mail = renderMail('approval-follow-up', BASE, BRANDING);
    expect(mail.subject).toBe('Para acompanhar: um post de Acme');
    expect(mail.text).toContain('Você acompanha e não precisa fazer nada.');
    expect(mail.text).toContain('Ver o post: https://app.test/aprovar/TOKEN');
    expect(mail.text).toContain('só para ver, e vale até 16/03/2026 12:00');
    expect(mail.text).toContain('peça à agência para mudar o seu papel para Revisa');
    expect(mail.text).not.toContain('comentar');
    expect(mail.text).not.toMatch(/\bAprovar\b/);
  });

  it('os dois levam token (sensitive) e falam de um cliente (marcador LGPD)', () => {
    for (const name of ['approval-review-requested', 'approval-follow-up'] as const) {
      const template = mailTemplates[name];
      expect(template.sensitive, name).toBe(true);
      expect(template.aboutClient?.({ ...BASE, dueAt: null } as never), name).toBe(true);
    }
  });

  it('URL que não é http(s) não passa pelo schema', () => {
    expect(() =>
      renderMail('approval-follow-up', { ...BASE, linkUrl: 'javascript:alert(1)' }, BRANDING),
    ).toThrow();
  });
});
