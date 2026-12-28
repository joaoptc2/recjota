import { describe, expect, it } from 'vitest';
import { approvalSentNoticeUrl, postPageNoticeText } from '@/shared/panel-notices';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';

/**
 * Aviso da página do post depois de "Enviar para aprovação" no composer
 * (POSTS-076, POSTS-077, POSTS-135): a URL leva só a chave (e o número de
 * e-mails); o texto sai daqui, e valor adulterado não vira aviso.
 */
describe('aviso do envio para aprovação', () => {
  const path = '/painel/posts/01JPOST0000000000000000000';

  it('revisão interna, sem aprovador e envio ao cliente', () => {
    const internal = approvalSentNoticeUrl(path, {
      outcome: 'internal_review',
      emails: 0,
      withoutApprover: false,
    });
    expect(internal).toBe(`${path}?aviso=enviado-revisao-interna`);
    expect(postPageNoticeText({ aviso: 'enviado-revisao-interna' })).toBe(
      'Enviado para revisão interna.',
    );

    const none = approvalSentNoticeUrl(path, {
      outcome: 'client',
      emails: 0,
      withoutApprover: true,
    });
    expect(none).toBe(`${path}?aviso=pedido-sem-aprovador`);
    expect(postPageNoticeText({ aviso: 'pedido-sem-aprovador' })).toBe(
      APPROVAL_MESSAGES.sentWithoutApprover,
    );

    expect(
      approvalSentNoticeUrl(path, { outcome: 'client', emails: 2, withoutApprover: false }),
    ).toBe(`${path}?aviso=enviado-cliente&emails=2`);
    expect(postPageNoticeText({ aviso: 'enviado-cliente', emails: '2' })).toBe(
      'Enviado para o cliente aprovar — 2 e-mail(s) a caminho.',
    );
  });

  it('número adulterado ou chave desconhecida não vira aviso', () => {
    expect(postPageNoticeText({ aviso: 'enviado-cliente', emails: 'abc' })).toBeNull();
    expect(postPageNoticeText({ aviso: 'enviado-cliente', emails: '0' })).toBeNull();
    expect(postPageNoticeText({ aviso: 'enviado-cliente', emails: '100000' })).toBeNull();
    expect(postPageNoticeText({ aviso: '<script>' })).toBeNull();
  });
});
