import 'server-only';
import { DomainError } from '@/server/lib/errors';
import { MAGIC_LINK_REASONS, type MagicLinkUnavailableReason } from '@/shared/rules/approvals';

/**
 * Link mágico que não serve mais na hora de decidir (410 no Laravel, que
 * caía na página genérica do framework, sem o motivo, APROVACAO-081): a
 * mensagem é o motivo, e a tela mostra também o próximo passo.
 */
export class MagicLinkUnavailableError extends DomainError {
  readonly reason: MagicLinkUnavailableReason;

  constructor(reason: MagicLinkUnavailableReason) {
    super(MAGIC_LINK_REASONS[reason], {
      code: 'magic_link_unavailable',
      status: 410,
      details: { reason },
    });
    this.reason = reason;
  }
}
