import { describe, expect, it } from 'vitest';
import { ulidsIn } from '@/server/jobs/purge';
import { mailJobMentionsClient } from '@/server/mail/purge';
import { webhookJobMentionsAccounts } from '@/server/modules/instagram/webhook';
import { pushJobMentionsClient } from '@/server/push/purge';
import {
  approvalRequestedPush,
  decisionPush,
  type PushMessage,
  publishFailedPush,
} from '@/shared/rules/push';

/**
 * Como a exclusão LGPD reconhece, no Redis, os jobs que guardam dados do cliente além de ids
 * (revisão E4, LGPD-PUSH-FALHO-REENVIADO; ARQUITETURA §30): todo aviso no aparelho que existe, o
 * pedido de redefinição de senha da pessoa removida e o evento do Instagram da conta dele.
 */

const CLIENT_ULID = '01JD0000000000000000000000';
const POST_ULID = '01JD0000000000000000000002';
const OTHER_ULID = '01JD0000000000000000000001';

const post = {
  clientName: 'Cliente Que Sai',
  caption: 'Legenda',
  typeLabel: 'Imagem',
  postUlid: POST_ULID,
  version: 3,
};

const markers = { ulids: new Set([CLIENT_ULID, POST_ULID]), userIds: new Set([42]) };

describe('jobs com dados do cliente na exclusão LGPD', () => {
  it('ulidsIn acha os ULIDs de um texto, sem repetir', () => {
    expect(ulidsIn(`/portal/aprovacoes?post=${POST_ULID}#post-${POST_ULID}`)).toEqual([POST_ULID]);
    expect(ulidsIn('/painel/posts/01J')).toEqual([]);
  });

  it('todo tipo de aviso no aparelho é achado pelo post no caminho e na tag, sem o marcador; o de outro cliente não', () => {
    const messages: PushMessage[] = [
      approvalRequestedPush(post),
      decisionPush({ ...post, deciderName: 'Marcos', verb: 'aprovou' }),
      publishFailedPush(post),
    ];
    for (const message of messages) {
      const job = { userId: 7, ...message };
      expect(pushJobMentionsClient(job, markers)).toBe(true);
      expect(pushJobMentionsClient({ ...job, url: '/painel' }, markers)).toBe(true);
      expect(pushJobMentionsClient({ ...job, tag: 'x' }, markers)).toBe(true);
      expect(pushJobMentionsClient(job, { ulids: new Set([OTHER_ULID]), userIds: new Set() })).toBe(
        false,
      );
    }
  });

  it('aviso só com o marcador do cliente ou só da pessoa removida também é achado', () => {
    const bare = { userId: 7, title: 't', body: '', url: '/painel', tag: 'x' };
    expect(pushJobMentionsClient(bare, markers)).toBe(false);
    expect(pushJobMentionsClient({ ...bare, clientUlid: CLIENT_ULID }, markers)).toBe(true);
    expect(pushJobMentionsClient({ ...bare, userId: 42 }, markers)).toBe(true);
    expect(pushJobMentionsClient(null, markers)).toBe(false);
  });

  it('pedido de redefinição de senha da pessoa removida (fila mail) é achado pelo e-mail, sem diferença de maiúsculas', () => {
    const mail = {
      ulids: new Set([CLIENT_ULID]),
      storagePrefix: 'clients/9/',
      emails: new Set(['pessoa@cliente.test']),
    };
    expect(mailJobMentionsClient({ email: 'Pessoa@Cliente.test' }, mail)).toBe(true);
    expect(mailJobMentionsClient({ email: 'outra@cliente.test' }, mail)).toBe(false);
  });

  it('evento do Instagram é achado pelo id da conta (texto ou número); o de outra conta não', () => {
    const accounts = new Set(['17841400000000001']);
    const event = (id: unknown) => ({
      payload: { object: 'instagram', entry: [{ id, changes: [{ field: 'comments' }] }] },
    });
    expect(webhookJobMentionsAccounts(event('17841400000000001'), accounts)).toBe(true);
    expect(webhookJobMentionsAccounts(event(17841400000000), new Set(['17841400000000']))).toBe(
      true,
    );
    expect(webhookJobMentionsAccounts(event('17841400000000002'), accounts)).toBe(false);
    expect(webhookJobMentionsAccounts({ payload: null }, accounts)).toBe(false);
    expect(webhookJobMentionsAccounts({ payload: { entry: 'x' } }, accounts)).toBe(false);
  });
});
