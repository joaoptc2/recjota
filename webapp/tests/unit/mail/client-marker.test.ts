import { describe, expect, it } from 'vitest';
import { type ClientMailMarkers, mailJobMentionsClient } from '@/server/mail/purge';
import { MissingClientMarkerError, prepareMail } from '@/server/mail/send';
import { MAIL_TEMPLATE_NAMES, mailTemplates } from '@/server/mail/templates/definitions';

/**
 * O marcador do cliente nos jobs de e-mail (revisão E3, LGPD-EMAIL-FALHO-REENVIADO; ARQUITETURA
 * §30): todo e-mail que fala de um cliente leva o ULID dele no job, fora dos dados do template, e a
 * exclusão LGPD acha o job por ele — o pedido e o prazo de aprovação e o convite não trazem ULID
 * nenhum nos dados.
 */

const CLIENT_ULID = '01JD0000000000000000000000';
const OTHER_ULID = '01JD0000000000000000000001';

const REQUESTED = {
  recipientName: 'Marcos',
  clientName: 'Acme',
  postTypeLabel: 'Imagem',
  captionExcerpt: 'Legenda',
  scheduledAt: null,
  dueAt: null,
  linkExpiresAt: '2026-03-16T15:00:00.000Z',
  timezone: 'America/Sao_Paulo',
  approvalUrl: 'http://localhost:3000/aprovar/abc',
};

const INVITE = {
  acceptUrl: 'http://localhost:3000/convite/abc',
  inviterName: 'Dona Ana',
  roleLabel: 'Visualizador',
  expiresAt: '2026-12-08T15:30:00.000Z',
  timezone: 'America/Sao_Paulo',
};

function markers(ulid: string): ClientMailMarkers {
  return { ulids: new Set([ulid]), storagePrefix: 'clients/9/', emails: new Set() };
}

describe('marcador do cliente nos e-mails (LGPD)', () => {
  it('todo template com o nome do cliente nos dados declara que fala de um cliente', () => {
    const missing = MAIL_TEMPLATE_NAMES.filter((name) => {
      const definition = mailTemplates[name] as {
        schema: { shape?: Record<string, unknown> };
        aboutClient?: unknown;
      };
      return (
        'clientName' in (definition.schema.shape ?? {}) && definition.aboutClient === undefined
      );
    });
    expect(missing).toEqual([]);
  });

  it('e-mail sobre um cliente sem o clientUlid é recusado na requisição (erro de programação); com ele, o job leva o marcador fora dos dados', () => {
    expect(() => prepareMail('approval-requested', 'a@cliente.test', REQUESTED)).toThrow(
      MissingClientMarkerError,
    );
    expect(() =>
      prepareMail('user-invited', 'a@cliente.test', { ...INVITE, clientName: 'Acme' }),
    ).toThrow(MissingClientMarkerError);

    const prepared = prepareMail('approval-requested', 'a@cliente.test', REQUESTED, {
      clientUlid: CLIENT_ULID,
    });
    expect(prepared?.item.payload).toMatchObject({ clientUlid: CLIENT_ULID });
    expect(prepared?.item.payload.data).not.toHaveProperty('clientUlid');
    expect(prepared?.job.clientUlid).toBe(CLIENT_ULID);
  });

  it('e-mail que não fala de cliente dispensa o marcador (convite da equipe, redefinição de senha)', () => {
    const invite = prepareMail('user-invited', 'a@agencia.test', { ...INVITE, clientName: null });
    expect(invite?.item.payload).not.toHaveProperty('clientUlid');
    const reset = prepareMail('password-reset', 'a@agencia.test', {
      name: 'Ana',
      resetUrl: 'http://localhost:3000/redefinir-senha/abc',
      expiresInMinutes: 60,
    });
    expect(reset?.item.payload).not.toHaveProperty('clientUlid');
  });

  it('a limpeza reconhece o job pelo marcador, mesmo sem ULID nos dados; o de outro cliente não', () => {
    const prepared = prepareMail('approval-requested', 'a@cliente.test', REQUESTED, {
      clientUlid: CLIENT_ULID,
    });
    const payload = prepared?.item.payload;
    expect(mailJobMentionsClient(payload, markers(CLIENT_ULID))).toBe(true);
    expect(mailJobMentionsClient(payload, markers(OTHER_ULID))).toBe(false);
    expect(mailJobMentionsClient({ ...payload, clientUlid: undefined }, markers(CLIENT_ULID))).toBe(
      false,
    );
  });
});
