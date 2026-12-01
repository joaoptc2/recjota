import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { MAIL_TEMPLATE_NAMES } from '@/server/mail/templates/definitions';

const BRANDING: AgencyBranding = {
  name: 'Agência Sol',
  primaryColor: '#FF6600',
  supportEmail: null,
};

describe('templates de e-mail', () => {
  it('catálogo tem redefinição de senha e convite', () => {
    expect(MAIL_TEMPLATE_NAMES.sort()).toEqual(['password-reset', 'user-invited']);
  });

  it('convite: assunto, frase, botão, validade no fuso e branding', () => {
    const mail = renderMail(
      'user-invited',
      {
        acceptUrl: 'https://app.test/convite/TOKEN',
        inviterName: 'Dona Ana',
        roleLabel: 'Aprovador do cliente',
        clientName: 'Acme',
        expiresAt: '2026-12-08T15:30:00.000Z',
        timezone: 'America/Manaus',
      },
      BRANDING,
    );
    expect(mail.subject).toBe('Convite para o Agência Sol');
    expect(mail.html).toContain('Você foi convidado para o Agência Sol');
    expect(mail.html).toContain('<strong>Dona Ana</strong> convidou você');
    expect(mail.html).toContain('no cliente <strong>Acme</strong>');
    expect(mail.html).toContain('href="https://app.test/convite/TOKEN"');
    expect(mail.html).toContain('Aceitar o convite');
    expect(mail.html).toContain('#FF6600');
    expect(mail.text).toContain(
      'Dona Ana convidou você para entrar como Aprovador do cliente no cliente Acme.',
    );
    expect(mail.text).toContain('vale até 08/12/2026 11:30');
    expect(mail.text).toContain('nada acontece sem o aceite');
  });

  it('sem convidante: "Você foi convidado"', () => {
    const mail = renderMail(
      'user-invited',
      {
        acceptUrl: 'https://app.test/convite/T',
        inviterName: null,
        roleLabel: 'Gestor de contas',
        clientName: null,
        expiresAt: '2026-12-08T15:30:00.000Z',
        timezone: 'America/Sao_Paulo',
      },
      BRANDING,
    );
    expect(mail.text).toContain('Você foi convidado para entrar como Gestor de contas.');
  });

  it('redefinição de senha em pt-BR; nomes com HTML são escapados', () => {
    const mail = renderMail(
      'password-reset',
      {
        name: '<b>Ana</b>',
        resetUrl: 'https://app.test/redefinir-senha/T?email=a',
        expiresInMinutes: 60,
      },
      { ...BRANDING, supportEmail: 'ajuda@sol.test' },
    );
    expect(mail.subject).toBe('Redefinição de senha — Agência Sol');
    expect(mail.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>Ana</b>');
    expect(mail.html).toContain('Redefinir senha');
    expect(mail.html).toContain('mailto:ajuda@sol.test');
    expect(mail.text).toContain('60 minutos');
  });

  it('dados inválidos não renderizam', () => {
    expect(() => renderMail('password-reset', { name: 'x' }, BRANDING)).toThrow();
  });
});
