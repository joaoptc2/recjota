import 'server-only';
import { RateLimitedError, ServiceUnavailableError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { getShellBranding } from '@/server/modules/shell/queries';
import { agencyDateTimeBr, COMMERCIAL_ROUTES } from '@/shared/commercial-view';
import { QUOTE_FLOW_MESSAGES } from '@/shared/rules/commercial/quote-flow';
import {
  QUOTE_SCREEN_MESSAGES,
  quoteEyebrowOf,
  waitLabel,
} from '@/shared/rules/commercial/quote-screens';
import {
  CommercialIntegrityError,
  type OpenQuoteLinkResult,
  openQuoteLink,
  type PublicQuoteView,
} from './public-quote';

/**
 * Leitura da página pública do orçamento (`/orcamento/<token>`; ESPEC-FASES-2-4, A.4 e G.2.5;
 * passo C11a). Junta o `openQuoteLink` do C6 (limites, estado do link, documento conferido pelo
 * hash, abertura contada) com o que a tela precisa: o nome da agência, o cabeçalho em mono, os
 * endereços do PDF e do comprovante (o token só volta para quem já o tem na barra de endereço) e
 * os estados próprios da página — limite estourado e Redis fora (tela própria, 200), documento que
 * não confere com o hash (nada é mostrado; o log já registrou o alerta). Token inexistente →
 * `not_found` (a página chama `notFound()`).
 */

export type PublicQuoteState = Exclude<OpenQuoteLinkResult, { state: 'open' | 'not_found' }>;

export type PublicQuotePage =
  | { kind: 'not_found'; agencyName: string }
  | { kind: 'blocked'; agencyName: string; title: string; message: string; testId: string }
  | {
      kind: 'state';
      agencyName: string;
      title: string;
      result: PublicQuoteState;
      /** "Pedir versão atualizada" / "Pedir o link novo" (vencido ou substituído). */
      renewal: { label: string } | null;
      /** Aceito: o comprovante (pronto ou em preparo) e o PDF da versão aceita. */
      accepted: {
        receiptHref: string;
        receiptReady: boolean;
        pdfHref: string;
        acceptedLine: string;
      } | null;
    }
  | {
      kind: 'open';
      agencyName: string;
      eyebrow: string;
      view: PublicQuoteView;
      pdfHref: string;
    };

function renewalFor(state: PublicQuoteState['state']): { label: string } | null {
  switch (state) {
    case 'expired':
    case 'link_expired':
      return { label: QUOTE_SCREEN_MESSAGES.renewal };
    case 'superseded':
      return { label: QUOTE_SCREEN_MESSAGES.renewalNewLink };
    default:
      return null;
  }
}

export async function loadPublicQuotePage(token: string): Promise<PublicQuotePage> {
  const agencyName = (await getShellBranding()).name;
  let result: OpenQuoteLinkResult;
  try {
    result = await openQuoteLink(token);
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return {
        kind: 'blocked',
        agencyName,
        title: QUOTE_SCREEN_MESSAGES.throttledTitle,
        message: QUOTE_SCREEN_MESSAGES.throttled(waitLabel(error.retryAfterSeconds)),
        testId: 'quote-throttled',
      };
    }
    if (error instanceof ServiceUnavailableError) {
      return {
        kind: 'blocked',
        agencyName,
        title: QUOTE_SCREEN_MESSAGES.serviceDownTitle,
        message: QUOTE_SCREEN_MESSAGES.serviceDown,
        testId: 'quote-service-down',
      };
    }
    if (error instanceof CommercialIntegrityError) {
      // O alerta (`commercial_integrity`) já foi para o log: a tela não mostra documento nenhum.
      logger.warn({ path: 'orcamento' }, 'Comercial: página do orçamento sem o documento');
      return {
        kind: 'blocked',
        agencyName,
        title: QUOTE_SCREEN_MESSAGES.integrityTitle,
        message: QUOTE_FLOW_MESSAGES.integrityBroken,
        testId: 'quote-integrity',
      };
    }
    throw error;
  }
  if (result.state === 'not_found') {
    return { kind: 'not_found', agencyName };
  }
  if (result.state === 'open') {
    const { view } = result;
    return {
      kind: 'open',
      agencyName,
      eyebrow: quoteEyebrowOf(view),
      view,
      pdfHref: COMMERCIAL_ROUTES.publicQuotePdf(token),
    };
  }
  const accepted =
    result.state === 'accepted'
      ? (() => {
          const when = agencyDateTimeBr(new Date(result.receipt.acceptedAt));
          return {
            receiptHref: COMMERCIAL_ROUTES.publicQuoteReceipt(token),
            receiptReady: result.receipt.receiptReady,
            pdfHref: COMMERCIAL_ROUTES.publicQuotePdf(token),
            acceptedLine: QUOTE_SCREEN_MESSAGES.portalAcceptedBy(
              result.receipt.signerName,
              when.date,
              when.time,
            ),
          };
        })()
      : null;
  return {
    kind: 'state',
    agencyName,
    title: QUOTE_SCREEN_MESSAGES.stateTitles[result.state],
    result,
    renewal: renewalFor(result.state),
    accepted,
  };
}
