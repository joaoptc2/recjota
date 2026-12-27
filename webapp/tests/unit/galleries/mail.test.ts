import { describe, expect, it } from 'vitest';
import type { AgencyBranding } from '@/server/mail/branding';
import { renderMail } from '@/server/mail/render';
import { MissingClientMarkerError, prepareMail } from '@/server/mail/send';
import { mailTemplates } from '@/server/mail/templates/definitions';

const BRANDING: AgencyBranding = { name: 'RecJota', primaryColor: '#0A0A0A', supportEmail: null };

const INVITE = {
  recipientName: 'Dra. Ana Souza',
  clientName: 'Clínica Vida',
  galleryTitle: 'Sessão consultório, dezembro',
  galleryUlid: '01JD0000000000000000000GA1',
  mode: 'selection' as const,
  packageText: 'Seu pacote inclui 25 fotos; cada extra custa R$ 40,00.',
  dueAt: '2027-01-15T21:00:00.000Z',
  expiresAt: '2027-03-15T02:59:59.999Z',
  timezone: 'America/Sao_Paulo',
  hasPin: true,
  galleryUrl: 'http://localhost:3000/galeria/TOKENSECRETO',
};

describe('e-mail de convite da galeria (gallery-invite)', () => {
  it('assunto com o cliente, link pessoal, pacote, prazo e validade no fuso; o PIN só é anunciado', () => {
    const mail = renderMail('gallery-invite', INVITE, BRANDING);
    expect(mail.subject).toBe('Suas fotos estão prontas para escolher — Clínica Vida');
    expect(mail.html).toContain('href="http://localhost:3000/galeria/TOKENSECRETO"');
    expect(mail.html).toContain('Ver as fotos');
    expect(mail.text).toContain('Olá, Dra.');
    expect(mail.text).toContain('Seu pacote inclui 25 fotos; cada extra custa R$ 40,00.');
    expect(mail.text).toContain('Escolha até 15/01/2027 18:00.');
    expect(mail.text).toContain('A galeria fica disponível até 14/03/2027 23:59.');
    expect(mail.text).toContain('Ele vai numa mensagem separada.');
    expect(mail.text).not.toMatch(/\b\d{3} ?\d{3}\b/);
  });

  it('no modo "Só entrega" o texto fala em baixar', () => {
    const mail = renderMail(
      'gallery-invite',
      { ...INVITE, mode: 'delivery', packageText: null, dueAt: null, hasPin: false },
      BRANDING,
    );
    expect(mail.subject).toBe('Suas fotos estão liberadas para baixar — Clínica Vida');
    expect(mail.text).toContain('Ver e baixar as fotos: http://localhost:3000/galeria/');
    expect(mail.text).not.toContain('PIN');
  });

  it('é sensível (sai do Redis ao terminar) e exige o marcador do cliente', () => {
    expect(mailTemplates['gallery-invite'].sensitive).toBe(true);
    expect(() => prepareMail('gallery-invite', 'ana@clinica.test', INVITE)).toThrow(
      MissingClientMarkerError,
    );
    const prepared = prepareMail('gallery-invite', 'ana@clinica.test', INVITE, {
      clientUlid: '01JD0000000000000000000000',
    });
    expect(prepared?.job.clientUlid).toBe('01JD0000000000000000000000');
  });
});

const SUBMITTED = {
  clientName: 'Clínica Vida',
  galleryTitle: 'Sessão consultório',
  galleryUlid: '01JD0000000000000000000GA1',
  submittedByName: 'Dra. Ana Souza',
  channel: 'link' as const,
  itemCount: 27,
  extraCount: 2,
  extraTotalCents: 8000,
  submittedAt: '2026-12-23T17:30:00.000Z',
  timezone: 'America/Sao_Paulo',
  galleryUrl: 'http://localhost:3000/painel/galerias/01JD0000000000000000000GA1?aba=escolha',
};

describe('e-mails da escolha, reabertura, liberação e .zip (Fase 2, F.9)', () => {
  it('"Escolha recebida" para a equipe: contagem com extras, hora no fuso, link do painel; não é sensível', () => {
    const mail = renderMail('gallery-submitted', SUBMITTED, BRANDING);
    expect(mail.subject).toContain('Clínica Vida');
    expect(mail.text).toContain('27 fotos');
    expect(mail.text).toContain('2 extras');
    expect(mail.text).toMatch(/R\$\s80,00/);
    expect(mail.text).toContain('23/12/2026 14:30');
    expect(mail.text).toContain('?aba=escolha');
    expect(mailTemplates['gallery-submitted'].sensitive).toBe(false);
  });

  it('comprovante para quem enviou: código curto do SHA-256 e link pessoal; sensível; pela agência mostra o motivo', () => {
    const receipt = {
      ...SUBMITTED,
      recipientName: 'Dra. Ana Souza',
      reason: null,
      receiptCode: 'a1b2c3d4e5f6',
      galleryUrl: 'http://localhost:3000/galeria/TOKENSECRETO',
    };
    const { submittedByName: _name, ...data } = receipt;
    const mail = renderMail('gallery-receipt', data, BRANDING);
    expect(mail.subject).toBe('Recebemos sua escolha — Clínica Vida');
    expect(mail.text).toContain('a1b2c3d4e5f6');
    expect(mail.text).toContain('http://localhost:3000/galeria/TOKENSECRETO');
    expect(mailTemplates['gallery-receipt'].sensitive).toBe(true);

    const agency = renderMail(
      'gallery-receipt',
      { ...data, channel: 'agency' as const, reason: 'Pelo WhatsApp' },
      BRANDING,
    );
    expect(agency.text).toContain('Sua escolha foi registrada');
    expect(agency.text).toContain('Pelo WhatsApp');
  });

  it('reabertura com motivo e prazo novo; liberação com contagem; .zip pronto com tamanho e validade', () => {
    const reopened = renderMail(
      'gallery-reopened',
      {
        recipientName: 'Ana',
        clientName: 'Clínica Vida',
        galleryTitle: 'Sessão',
        galleryUlid: SUBMITTED.galleryUlid,
        reason: 'Faltou a foto da recepção',
        dueAt: '2027-01-10T21:00:00.000Z',
        timezone: 'America/Sao_Paulo',
        galleryUrl: 'http://localhost:3000/galeria/T',
      },
      BRANDING,
    );
    expect(reopened.text).toContain('Motivo: Faltou a foto da recepção');
    expect(reopened.text).toContain('10/01/2027 18:00');

    const released = renderMail(
      'gallery-released',
      {
        recipientName: null,
        clientName: 'Clínica Vida',
        galleryTitle: 'Sessão',
        galleryUlid: SUBMITTED.galleryUlid,
        count: 1,
        expiresAt: null,
        timezone: 'America/Sao_Paulo',
        galleryUrl: 'http://localhost:3000/galeria/T',
      },
      BRANDING,
    );
    expect(released.text).toContain('1 foto de "Sessão" está liberada');

    const zip = renderMail(
      'gallery-zip-ready',
      {
        recipientName: 'Ana',
        clientName: 'Clínica Vida',
        galleryTitle: 'Sessão',
        galleryUlid: SUBMITTED.galleryUlid,
        sizeBytes: 410 * 1024 * 1024,
        expiresAt: '2026-12-30T17:00:00.000Z',
        timezone: 'America/Sao_Paulo',
        galleryUrl: 'http://localhost:3000/galeria/T',
      },
      BRANDING,
    );
    expect(zip.text).toContain('410 MB');
    expect(zip.text).toContain('não encaminhe');
    for (const name of ['gallery-reopened', 'gallery-released', 'gallery-zip-ready'] as const) {
      expect(mailTemplates[name].sensitive).toBe(true);
    }
  });
});

describe('lembretes do prazo e aviso de validade (Fase 2, F.9)', () => {
  const REMINDER = {
    recipientName: 'Dra. Ana Souza',
    clientName: 'Clínica Vida',
    galleryTitle: 'Sessão dezembro',
    galleryUlid: '01JD0000000000000000000GA1',
    stage: 'before' as const,
    dueAt: '2027-01-15T21:00:00.000Z',
    timezone: 'America/Sao_Paulo',
    galleryUrl: 'http://localhost:3000/galeria/TOKENSECRETO',
  };

  it('os três lembretes (−3, no dia, +2) com o título da F.9, o prazo no fuso e o link pessoal; sensíveis e do cliente', () => {
    const before = renderMail('gallery-reminder', REMINDER, BRANDING);
    expect(before.subject).toBe('Faltam 3 dias para escolher suas fotos — Clínica Vida');
    expect(before.text).toContain('Olá, Dra.');
    expect(before.text).toContain('Escolha até 15/01/2027 18:00.');
    expect(before.html).toContain('href="http://localhost:3000/galeria/TOKENSECRETO"');

    const today = renderMail('gallery-reminder', { ...REMINDER, stage: 'today' }, BRANDING);
    expect(today.subject).toBe('Hoje é o último dia para escolher — Clínica Vida');
    expect(today.text).toContain('o prazo termina em 15/01/2027 18:00');

    // ESPEC-FASE-5, G.5: o link expirou; nada foi apagado; sem botão nem link.
    const after = renderMail('gallery-reminder', { ...REMINDER, stage: 'after' }, BRANDING);
    expect(after.subject).toBe('O prazo para escolher passou — Clínica Vida');
    expect(after.text).toContain(
      'O prazo para escolher terminou em 15/01. Suas fotos continuam guardadas: fale com a RecJota para combinar um novo prazo.',
    );
    expect(after.text).not.toContain('TOKENSECRETO');
    expect(after.html).not.toContain('TOKENSECRETO');
    // Um job antigo na fila, com o campo `deadlineRule`, ainda renderiza.
    const legacy = renderMail(
      'gallery-reminder',
      { ...REMINDER, stage: 'after', deadlineRule: 'lock' } as unknown as typeof REMINDER,
      BRANDING,
    );
    expect(legacy.text).toBe(after.text);

    expect(mailTemplates['gallery-reminder'].sensitive).toBe(true);
    expect(() => prepareMail('gallery-reminder', 'ana@clinica.test', REMINDER)).toThrow(
      MissingClientMarkerError,
    );
  });

  it('prazo prorrogado (G5-D8): assunto da ESPEC, o novo prazo no fuso e o mesmo link; sensível e do cliente', () => {
    const DATA = {
      recipientName: 'Dra. Ana Souza',
      clientName: 'Clínica Vida',
      galleryTitle: 'Sessão dezembro',
      galleryUlid: '01JD0000000000000000000GA1',
      dueAt: '2027-01-22T21:00:00.000Z',
      timezone: 'America/Sao_Paulo',
      galleryUrl: 'http://localhost:3000/galeria/TOKENSECRETO',
    };
    const mail = renderMail('gallery-deadline-extended', DATA, BRANDING);
    expect(mail.subject).toBe('Novo prazo para escolher suas fotos — Clínica Vida');
    expect(mail.text).toContain('Olá, Dra.');
    expect(mail.text).toContain(
      'A RecJota deu um novo prazo para escolher as fotos de "Sessão dezembro": até sex., 22/01, 18:00. O mesmo link voltou a abrir.',
    );
    expect(mail.html).toContain('href="http://localhost:3000/galeria/TOKENSECRETO"');
    expect(mailTemplates['gallery-deadline-extended'].sensitive).toBe(true);
    expect(() => prepareMail('gallery-deadline-extended', 'ana@clinica.test', DATA)).toThrow(
      MissingClientMarkerError,
    );
  });

  it('aviso de validade: 7 dias e 1 dia antes, a data no fuso do cliente; com fotos liberadas manda baixar', () => {
    const EXPIRING = {
      recipientName: null,
      clientName: 'Clínica Vida',
      galleryTitle: 'Sessão dezembro',
      galleryUlid: '01JD0000000000000000000GA1',
      stage: 'week' as const,
      expiresAt: '2027-03-15T02:59:59.999Z',
      hasDownloads: false,
      timezone: 'America/Sao_Paulo',
      galleryUrl: 'http://localhost:3000/portal/galerias/01JD0000000000000000000GA1',
    };
    const week = renderMail('gallery-expiring', EXPIRING, BRANDING);
    expect(week.subject).toBe('Sua galeria fica disponível até 14/03/2027 — Clínica Vida');
    expect(week.text).toContain('sai do ar em 7 dias');
    expect(week.text).not.toContain('Olá');
    const day = renderMail(
      'gallery-expiring',
      { ...EXPIRING, stage: 'day', hasDownloads: true },
      BRANDING,
    );
    expect(day.text).toContain('sai do ar amanhã');
    expect(day.text).toContain('Baixe as fotos liberadas antes disso.');
    expect(mailTemplates['gallery-expiring'].sensitive).toBe(true);
  });
});
