import { asc, eq } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import {
  commercialSettings,
  contractSigners,
  contracts,
  contractVersions,
} from '@/server/db/schema';
import {
  confirmAgencySignature,
  requestAgencySignatureCode,
} from '@/server/modules/commercial/actions/contract-signatures';
import {
  createContractFromQuote,
  sendContractForSignature,
} from '@/server/modules/commercial/actions/contracts';
import {
  confirmSignature,
  openContractLink,
  requestSignatureCode,
} from '@/server/modules/commercial/public-contract';
import {
  confirmAcceptance,
  openQuoteLink,
  requestAcceptanceCode,
} from '@/server/modules/commercial/public-quote';
import type { ContractTerms } from '@/shared/rules/commercial/contract-terms';
import type { PartySnapshot } from '@/shared/rules/commercial/party';
import { TEST_CPF } from './commercial';
import {
  ANA,
  lastCodeTo,
  pfContratante,
  pjCodeInput,
  type QuoteWorld,
  quoteWorld,
  sentQuote,
  tokenOf,
} from './quote-flow';

/**
 * O fluxo do contrato nos testes do C7 (ESPEC-FASES-2-4, G.2.4, G.2.6 e G.5.5): o representante
 * da RecJota configurado (a dona do mundo), o orçamento aceito pelo link real (exige contrato),
 * o contrato gerado e enviado pelos casos de uso reais, a assinatura da RecJota com o código que
 * chega no e-mail dela e a do contratante pelo link que a assinatura da RecJota emitiu.
 */

export const SIGNER_TITLE = 'Sócia-administradora';

export async function contractWorld(): Promise<QuoteWorld> {
  const world = await quoteWorld();
  await getDb()
    .update(commercialSettings)
    .set({ signerUserId: world.owner.id, signerTitle: SIGNER_TITLE });
  return world;
}

/** Orçamento enviado e aceito por Ana pelo link (PJ por padrão; `pf` = consumidor). */
export async function acceptedQuote(world: QuoteWorld, options: { pf?: boolean } = {}) {
  const contratante: PartySnapshot | undefined = options.pf ? pfContratante() : undefined;
  const sent = await sentQuote(world, { contratante, contractRequired: true });
  const token = sent.tokens[0] as string;
  const opened = await openQuoteLink(token);
  if (opened.state !== 'open') {
    throw new Error(`Link do orçamento não está aberto: ${opened.state}`);
  }
  const code = await requestAcceptanceCode(token, pjCodeInput(opened.view.contentSha256));
  await confirmAcceptance(token, {
    challengeUlid: code.challengeUlid,
    code: lastCodeTo(ANA.email),
  });
  return sent.quote;
}

export async function contractRow(contractUlid: string) {
  const [row] = await getDb().select().from(contracts).where(eq(contracts.ulid, contractUlid));
  if (row === undefined) {
    throw new Error('Contrato não encontrado.');
  }
  return row;
}

export async function versionRow(versionUlid: string) {
  const [row] = await getDb()
    .select()
    .from(contractVersions)
    .where(eq(contractVersions.ulid, versionUlid));
  if (row === undefined) {
    throw new Error('Versão não encontrada.');
  }
  return row;
}

export async function signersOf(versionId: number) {
  return getDb()
    .select()
    .from(contractSigners)
    .where(eq(contractSigners.contractVersionId, versionId))
    .orderBy(asc(contractSigners.signOrder));
}

/** Contrato gerado do orçamento aceito (rascunho v1). */
export async function draftContract(world: QuoteWorld, options: { pf?: boolean } = {}) {
  const quote = await acceptedQuote(world, options);
  const created = await createContractFromQuote(world.ownerCtx, { quoteUlid: quote.ulid });
  return { quote, ...created };
}

/** Envia a versão em rascunho (a cessão confirmada). */
export async function sendDraftContract(
  world: QuoteWorld,
  draft: { contractUlid: string; versionUlid: string },
) {
  const version = await versionRow(draft.versionUlid);
  return sendContractForSignature(world.ownerCtx, {
    contractUlid: draft.contractUlid,
    versionUlid: draft.versionUlid,
    lockVersion: version.lockVersion,
    authorRightsAttested: true,
  });
}

/** Contrato enviado para assinatura (aguardando a RecJota). */
export async function sentContract(world: QuoteWorld, options: { pf?: boolean } = {}) {
  const draft = await draftContract(world, options);
  const sent = await sendDraftContract(world, draft);
  return { ...draft, sent };
}

/** A RecJota assina (código no e-mail da dona); devolve o token do link do contratante. */
export async function signAsAgency(world: QuoteWorld, contractUlid: string) {
  const requested = await requestAgencySignatureCode(world.ownerCtx, { contractUlid });
  const done = await confirmAgencySignature(world.ownerCtx, {
    contractUlid,
    challengeUlid: requested.challengeUlid,
    code: lastCodeTo(world.owner.email),
  });
  if (done.url === null) {
    throw new Error('A assinatura da RecJota não emitiu o link do contratante.');
  }
  return { done, token: tokenOf(done.url) };
}

/** Pede o código pelo link (CPF de Ana, caixas marcadas, hash mostrado). */
export async function requestCodeByLink(token: string, overrides: Record<string, unknown> = {}) {
  const opened = await openContractLink(token);
  if (opened.state !== 'open') {
    throw new Error(`Link do contrato não está aberto: ${opened.state}`);
  }
  const sent = await requestSignatureCode(token, {
    documentConfirm: TEST_CPF,
    readConfirmed: true,
    esignConfirmed: true,
    contentSha256: opened.view.contentSha256,
    ...overrides,
  });
  return { view: opened.view, sent };
}

/** O contratante assina pelo link (pedido + confirmação com o último código de Ana). */
export async function signByLink(token: string) {
  const { view, sent } = await requestCodeByLink(token);
  const done = await confirmSignature(token, {
    challengeUlid: sent.challengeUlid,
    code: lastCodeTo(ANA.email),
  });
  return { view, sent, done };
}

/** Do orçamento aceito ao contrato assinado por todos. */
export async function signedContract(world: QuoteWorld, options: { pf?: boolean } = {}) {
  const contract = await sentContract(world, options);
  const agency = await signAsAgency(world, contract.contractUlid);
  const contratante = await signByLink(agency.token);
  return { ...contract, agency, contratante };
}

/** Os termos como o formulário manda (percentuais em "2,5", não em pontos-base). */
export function termsForm(terms: ContractTerms): Record<string, unknown> {
  const percent = (bps: number) => (bps / 100).toString().replace('.', ',');
  return {
    ...terms,
    payment: {
      ...terms.payment,
      lateFeeBps: percent(terms.payment.lateFeeBps),
      interestMonthlyBps:
        terms.payment.interestMonthlyBps === null
          ? null
          : percent(terms.payment.interestMonthlyBps),
    },
  };
}
