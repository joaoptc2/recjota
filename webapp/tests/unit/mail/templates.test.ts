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
  it('catálogo: redefinição de senha, convite, os três de aprovação, os sete operacionais (passo D3), os oito da galeria (Fase 2), o código por e-mail (Fase 3, C2), os sete do orçamento (C5/C6) mais o lembrete (C8), os dois do núcleo do financeiro (Fase 4, F4-3), os seis do contrato (C7), o aviso do fee (F4-5) e os três da cobrança (F4-6)', () => {
    expect(MAIL_TEMPLATE_NAMES.sort()).toEqual([
      'approval-deadline',
      'approval-decided',
      // Pessoas da aprovação com papel (Fase 5, trilha A1; grupo approval-role-definitions.ts).
      'approval-follow-up',
      'approval-requested',
      // Pessoas da aprovação com papel (Fase 5, trilha A1; grupo approval-role-definitions.ts).
      'approval-review-requested',
      'cloud-connection-expired',
      // Autorizações de imagem (Fase 5, trilha C1; grupo consent-definitions.ts).
      'consent-expired',
      'consent-expiring',
      'consent-revoked',
      'contract-agency-turn',
      'contract-signature-reminder',
      'contract-signature-request',
      'contract-signed',
      'contract-signer-declined',
      'contract-voided',
      'email-otp',
      'finance-charge',
      'finance-charge-reminder',
      'finance-payer-notified',
      'finance-pix-key-changed',
      'finance-receipt',
      'finance-recurrence-alert',
      'gallery-deadline-extended',
      'gallery-expiring',
      'gallery-invite',
      'gallery-purge-scheduled',
      'gallery-receipt',
      'gallery-released',
      'gallery-reminder',
      'gallery-reopened',
      'gallery-submitted',
      'gallery-zip-ready',
      // Pedidos de material (Fase 5, trilha A2; grupo material-definitions.ts).
      'material-ready',
      'material-reminder',
      'material-requested',
      'monthly-report-ready',
      'password-reset',
      'post-publish-failed',
      'post-published',
      'post-rescheduled-by-quota',
      'quote-accepted-agency',
      'quote-accepted-receipt',
      'quote-canceled',
      'quote-change-requested',
      'quote-declined-agency',
      'quote-expiring',
      'quote-renewal-requested',
      'quote-sent',
      'social-account-expired',
      'system-alert',
      'user-invited',
    ]);
  });

  it('"Aprovação pendente": assunto, saudação, tipo e legenda em linhas próprias, prazo e validade no fuso (APROVACAO-152 a 154, 196, 336)', () => {
    const mail = renderMail(
      'approval-requested',
      {
        recipientName: 'Marcos da Acme',
        clientName: 'Acme',
        postTypeLabel: 'Carrossel',
        captionExcerpt: 'Linha 1\nLinha 2 **sem negrito** <b>sem tag</b>',
        scheduledAt: '2026-03-15T21:00:00.000Z',
        dueAt: '2026-03-12T15:00:00.000Z',
        linkExpiresAt: '2026-03-16T15:00:00.000Z',
        timezone: 'America/Sao_Paulo',
        approvalUrl: 'https://app.test/aprovar/TOKEN',
      },
      BRANDING,
    );
    expect(mail.subject).toBe('Aprovação pendente — Acme');
    expect(mail.html).toContain('Um post espera por você');
    expect(mail.html).toContain('Olá, Marcos.');
    expect(mail.html).toContain('href="https://app.test/aprovar/TOKEN"');
    expect(mail.html).toContain('Ver e aprovar');
    // Texto do usuário literal: sem Markdown nem HTML interpretados, quebras preservadas.
    expect(mail.html).toContain('**sem negrito** &lt;b&gt;sem tag&lt;/b&gt;');
    expect(mail.html).toContain('white-space:pre-line');
    expect(mail.text).toContain('Carrossel\nLinha 1\nLinha 2');
    expect(mail.text).toContain('Previsto para 15/03/2026 18:00.');
    expect(mail.text).toContain(
      'Se puder responder até 12/03/2026 12:00, mantemos o calendário no lugar.',
    );
    expect(mail.text).toContain('Este link é pessoal e vale até 16/03/2026 12:00.');
    expect(mail.text).toContain('Obrigado,\nAgência Sol');
  });

  it('"Aprovação pendente" sem nome, data e prazo', () => {
    const mail = renderMail(
      'approval-requested',
      {
        recipientName: null,
        clientName: 'Acme',
        postTypeLabel: 'Reel',
        captionExcerpt: 'Sem legenda.',
        scheduledAt: null,
        dueAt: null,
        linkExpiresAt: '2026-03-16T15:00:00.000Z',
        timezone: 'UTC',
        approvalUrl: 'https://app.test/aprovar/T',
      },
      BRANDING,
    );
    expect(mail.text).not.toContain('Olá');
    expect(mail.text).not.toContain('Previsto para');
    expect(mail.text).not.toContain('Se puder responder');
  });

  it('"Faltam poucas horas" e "decidiu um post" (APROVACAO-156, 157, 159, 160, 197)', () => {
    const deadline = renderMail(
      'approval-deadline',
      {
        clientName: 'Acme',
        postLabel: 'Legenda',
        dueAt: '2026-03-10T21:00:00.000Z',
        timezone: 'America/Sao_Paulo',
        approvalUrl: 'https://app.test/aprovar/T',
      },
      BRANDING,
    );
    expect(deadline.subject).toBe('Faltam poucas horas — Acme');
    expect(deadline.text).toContain('termina em 10/03/2026 18:00');
    expect(deadline.html).toContain('Decidir agora');
    expect(deadline.text).not.toContain('responda este e-mail');

    const decided = renderMail(
      'approval-decided',
      {
        deciderName: null,
        verb: 'pediu ajustes em',
        clientName: 'Acme',
        postLabel: 'Legenda',
        postVersion: 3,
        note: 'Troque a foto\n<script>x</script>',
        postUrl: 'https://app.test/painel/posts/01H',
      },
      BRANDING,
    );
    expect(decided.subject).toBe('O cliente pediu ajustes em um post — Acme');
    expect(decided.html).toContain(
      '<strong>Cliente:</strong> Acme<br/><strong>Post:</strong> Legenda<br/><strong>Versão decidida:</strong> 3',
    );
    expect(decided.html).toContain('&lt;script&gt;');
    expect(decided.html).not.toContain('<script>');
    expect(decided.text).toContain('Versão decidida: 3\n\nTroque a foto\n<script>x</script>');
    expect(decided.html).toContain('Abrir no painel');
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
