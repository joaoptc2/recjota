import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb, withTransaction } from '@/server/db/client';
import { commercialLinks } from '@/server/db/schema';
import {
  countCommercialLinkOpen,
  issueCommercialLink,
  QUOTE_LINK_READ_GRACE_MS,
  quoteLinkExpiresAt,
  resolveCommercialLink,
  revokeCommercialLinks,
} from '@/server/modules/commercial/links';
import { parsePublicToken } from '@/server/modules/public-links';
import { createContract, createSentQuote } from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';

/**
 * Links públicos do comercial (ESPEC-FASES-2-4, A.4 e G.5; passo C2) sobre o núcleo `public-links`:
 * só o SHA-256 do token vai ao banco, a URL usa o prefixo do propósito, e o motivo de não abrir sai
 * na ordem substituído → revogado → vencido.
 */

const NOW = new Date('2026-12-24T13:40:00Z');
const LATER = new Date('2027-02-01T00:00:00Z');

async function issueQuoteLink(email = 'Ana@Clinica.TEST') {
  const sent = await createSentQuote();
  const issued = await withTransaction((tx) =>
    issueCommercialLink(
      tx,
      { purpose: 'quote_acceptance', quoteId: sent.quote.id, quoteVersionId: sent.version.id },
      { name: ' Ana Souza ', email, phone: null },
      LATER,
      null,
    ),
  );
  return { sent, ...issued };
}

describe('links do comercial', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('emite com URL /orcamento/, guarda só o hash do token e o e-mail em minúsculas', async () => {
    const { link, token, url } = await issueQuoteLink();

    expect(new URL(url).pathname).toBe(`/orcamento/${token}`);
    const [row] = await getDb()
      .select()
      .from(commercialLinks)
      .where(eq(commercialLinks.id, link.id));
    expect(row?.tokenHash).toBe(parsePublicToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row?.recipientEmail).toBe('ana@clinica.test');
    expect(row?.recipientName).toBe('Ana Souza');

    const resolved = await resolveCommercialLink(token, 'quote_acceptance', { now: NOW });
    expect(resolved).toMatchObject({ status: 'ok', link: { id: link.id } });
  });

  it('o link do contrato usa /contrato/ e não abre como orçamento', async () => {
    const contract = await createContract();
    const signer = contract.signers.find((row) => row.party === 'contratante');
    if (signer === undefined) throw new Error('a fábrica do contrato não criou o contratante');
    const issued = await withTransaction((tx) =>
      issueCommercialLink(
        tx,
        { purpose: 'contract_signature', contractSignerId: signer.id },
        { name: 'Ana', email: 'ana@clinica.test' },
        LATER,
        null,
      ),
    );
    expect(new URL(issued.url).pathname).toBe(`/contrato/${issued.token}`);
    expect(await resolveCommercialLink(issued.token, 'quote_acceptance', { now: NOW })).toEqual({
      status: 'not_found',
    });
    expect(
      await resolveCommercialLink(issued.token, 'contract_signature', { now: NOW }),
    ).toMatchObject({
      status: 'ok',
    });
  });

  it('token malformado ou desconhecido: not_found sem consultar nada útil', async () => {
    for (const token of ['', 'curto', null, 42, 'a'.repeat(200), `${'A'.repeat(63)}!`]) {
      expect(await resolveCommercialLink(token, 'quote_acceptance', { now: NOW })).toEqual({
        status: 'not_found',
      });
    }
    expect(await resolveCommercialLink('A'.repeat(64), 'quote_acceptance', { now: NOW })).toEqual({
      status: 'not_found',
    });
  });

  it('motivos na ordem: substituído antes de revogado antes de vencido', async () => {
    const superseded = await issueQuoteLink('a@clinica.test');
    const revoked = await issueQuoteLink('b@clinica.test');
    const expiring = await issueQuoteLink('c@clinica.test');

    await withTransaction(async (tx) => {
      await revokeCommercialLinks(tx, { linkId: superseded.link.id }, 'superseded', NOW);
      await revokeCommercialLinks(tx, { linkId: revoked.link.id }, 'manual', NOW);
    });

    // Depois da validade: o substituído e o revogado continuam com o próprio motivo.
    const after = new Date(LATER.getTime() + 1);
    expect(
      await resolveCommercialLink(superseded.token, 'quote_acceptance', { now: after }),
    ).toMatchObject({
      status: 'unavailable',
      reason: 'superseded',
    });
    expect(
      await resolveCommercialLink(revoked.token, 'quote_acceptance', { now: after }),
    ).toMatchObject({
      status: 'unavailable',
      reason: 'revoked',
    });
    expect(
      await resolveCommercialLink(expiring.token, 'quote_acceptance', { now: LATER }),
    ).toMatchObject({
      status: 'unavailable',
      reason: 'expired',
    });
  });

  it('revogar por destinatário pega maiúsculas, só links válidos, e exige filtro', async () => {
    const { sent, link } = await issueQuoteLink('Ana@Clinica.test');
    const other = await withTransaction((tx) =>
      issueCommercialLink(
        tx,
        { purpose: 'quote_acceptance', quoteId: sent.quote.id, quoteVersionId: sent.version.id },
        { name: 'Bruno', email: 'bruno@clinica.test' },
        LATER,
        null,
      ),
    );

    const count = await withTransaction((tx) =>
      revokeCommercialLinks(
        tx,
        { quoteId: sent.quote.id, recipientEmail: 'ANA@clinica.test' },
        'reissued',
        NOW,
      ),
    );
    expect(count).toBe(1);
    const again = await withTransaction((tx) =>
      revokeCommercialLinks(tx, { linkId: link.id }, 'manual', NOW),
    );
    expect(again).toBe(0);
    expect(
      await resolveCommercialLink(other.token, 'quote_acceptance', { now: NOW }),
    ).toMatchObject({
      status: 'ok',
    });

    await expect(
      withTransaction((tx) => revokeCommercialLinks(tx, {}, 'manual', NOW)),
    ).rejects.toThrow('exige um filtro');
  });

  it('validade do link de orçamento: a da versão + 30 dias', () => {
    const versionExpiry = new Date('2027-01-09T02:59:59.999Z');
    expect(quoteLinkExpiresAt(versionExpiry).getTime() - versionExpiry.getTime()).toBe(
      QUOTE_LINK_READ_GRACE_MS,
    );
  });

  it('abertura: conta uma vez por janela e ignora o robô da prévia', async () => {
    const { link } = await issueQuoteLink();
    const browser = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

    expect(await countCommercialLinkOpen(link, 'WhatsApp/2.23.20.0 A')).toBe(false);
    expect(await countCommercialLinkOpen(link, browser, { now: NOW })).toBe(true);
    expect(await countCommercialLinkOpen(link, browser, { now: NOW })).toBe(false);

    const [row] = await getDb()
      .select()
      .from(commercialLinks)
      .where(eq(commercialLinks.id, link.id));
    expect(row?.openCount).toBe(1);
    expect(row?.lastOpenedAt?.toISOString()).toBe(NOW.toISOString());
  });
});
