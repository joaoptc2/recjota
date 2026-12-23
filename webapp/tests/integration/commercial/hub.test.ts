import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { contractSigners, contracts } from '@/server/db/schema';
import { ForbiddenError } from '@/server/lib/errors';
import { clientCommercialSection } from '@/server/modules/commercial/queries/client-section';
import {
  commercialHubCounts,
  listHubContracts,
  listHubQuotes,
} from '@/server/modules/commercial/queries/hub';
import { ContractStatus, QuoteStatus, RoleName, SignerParty } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import {
  createContract,
  createLead,
  createQuote,
  createQuoteVersion,
} from '../../helpers/commercial';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';

/**
 * Hub Comercial e seção "Comercial" da página do cliente (ESPEC-FASES-2-4, G.5.4 e G.6; passo
 * C10a): o alcance dos orçamentos (cliente pelo `tenantScope`, contato pela regra da policy), os
 * contratos só dos clientes alcançados, os quatro atalhos com contagem e a busca por número.
 */

beforeEach(async () => {
  await resetDb();
});

const HOUR = 60 * 60 * 1000;

async function expectForbidden(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ForbiddenError);
}

describe('hub Comercial', () => {
  it('gestor vê orçamentos dos clientes dele e dos contatos de que é responsável', async () => {
    const mine = await createClient({ name: 'Clínica Sol' });
    const other = await createClient({ name: 'Clínica Lua' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const colleague = await createUser({ role: RoleName.Gestor });
    const myLead = await createLead({ ownerUserId: gestor.id, organizationName: 'Consultório X' });
    const theirLead = await createLead({ ownerUserId: colleague.id });
    const visible = [
      await createQuote({ clientId: mine.id, title: 'Do meu cliente' }),
      await createQuote({ leadId: myLead.id, title: 'Do meu contato' }),
      await createQuote({
        leadId: theirLead.id,
        ownerUserId: gestor.id,
        title: 'Sou o responsável',
      }),
    ];
    await createQuote({ clientId: other.id, title: 'De outro cliente' });
    await createQuote({ leadId: theirLead.id, title: 'De contato de outro' });
    for (const quote of visible) {
      await createQuoteVersion({ quote });
    }
    const page = await listHubQuotes(await contextFor(gestor));
    expect(page.rows.map((row) => row.title).sort()).toEqual(
      ['Do meu cliente', 'Do meu contato', 'Sou o responsável'].sort(),
    );
    const leadRow = page.rows.find((row) => row.title === 'Do meu contato');
    expect(leadRow?.isLead).toBe(true);
    expect(leadRow?.partyName).toBe('Consultório X');
    expect(leadRow?.numberLabel).toBe('Rascunho');
    expect(leadRow?.totalOnceCents).toBeGreaterThan(0);

    const owner = await createUser({ role: RoleName.Owner });
    expect((await listHubQuotes(await contextFor(owner))).total).toBe(5);
  });

  it('cliente arquivado some da lista; criador e cliente não abrem o hub', async () => {
    const archived = await createClient({ deletedAt: new Date() });
    await createQuote({ clientId: archived.id });
    const owner = await createUser({ role: RoleName.Owner });
    expect((await listHubQuotes(await contextFor(owner))).total).toBe(0);
    const criador = await createUser({ role: RoleName.Criador });
    await expectForbidden(listHubQuotes(await contextFor(criador)));
    const client = await createClient();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await expectForbidden(listHubQuotes(await contextFor(viewer)));
  });

  it('filtros e busca: aguardando aceite, vencem em 3 dias, número e nome', async () => {
    const client = await createClient({ name: 'Clínica Mar' });
    const owner = await createUser({ role: RoleName.Owner });
    const soon = await createQuote({
      clientId: client.id,
      status: QuoteStatus.Sent,
      numberYear: 2026,
      numberSeq: 113,
      expiresAt: new Date(Date.now() + 30 * HOUR),
      title: 'Vence logo',
    });
    await createQuote({
      clientId: client.id,
      status: QuoteStatus.Sent,
      numberYear: 2026,
      numberSeq: 114,
      expiresAt: new Date(Date.now() + 10 * 24 * HOUR),
      title: 'Vence depois',
    });
    await createQuote({ clientId: client.id, title: 'Rascunho solto' });
    const ctx = await contextFor(owner);
    expect(
      (await listHubQuotes(ctx, { filter: { kind: 'status', status: QuoteStatus.Sent } })).total,
    ).toBe(2);
    const expiring = await listHubQuotes(ctx, { filter: { kind: 'expiring-soon' } });
    expect(expiring.rows.map((row) => row.ulid)).toEqual([soon.ulid]);
    expect(expiring.unfilteredTotal).toBe(3);
    expect((await listHubQuotes(ctx, { q: '2026/113' })).rows.map((row) => row.ulid)).toEqual([
      soon.ulid,
    ]);
    expect((await listHubQuotes(ctx, { q: '114' })).total).toBe(1);
    expect((await listHubQuotes(ctx, { q: 'clínica mar' })).total).toBe(3);
    const counts = await commercialHubCounts(ctx);
    expect(counts.awaitingAcceptance).toBe(2);
    expect(counts.expiringSoon).toBe(1);
  });

  it('contratos: só dos clientes alcançados; "Falta a sua assinatura" é do representante', async () => {
    const mine = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [mine] });
    const { contract: myContract, version } = await createContract({ clientId: mine.id });
    await createContract({ clientId: other.id });
    await getDb()
      .update(contracts)
      .set({ status: ContractStatus.AwaitingSignatures })
      .where(eq(contracts.id, myContract.id));
    await getDb()
      .update(contractSigners)
      .set({ userId: owner.id })
      .where(eq(contractSigners.contractVersionId, version.id));
    const gestorPage = await listHubContracts(await contextFor(gestor));
    expect(gestorPage.rows.map((row) => row.ulid)).toEqual([myContract.ulid]);
    expect(gestorPage.rows[0]?.mineToSign).toBe(false);

    const ownerCtx = await contextFor(owner);
    const mineToSign = await listHubContracts(ownerCtx, { filter: { kind: 'mine-to-sign' } });
    expect(mineToSign.rows.map((row) => row.ulid)).toEqual([myContract.ulid]);
    expect(mineToSign.rows[0]?.mineToSign).toBe(true);
    const counts = await commercialHubCounts(ownerCtx);
    expect(counts.awaitingSignatures).toBe(1);
    expect(counts.mineToSign).toBe(1);
    // O signatário da contratada é quem assina pela agência (o do contratante não conta).
    const signers = await getDb()
      .select({ party: contractSigners.party })
      .from(contractSigners)
      .where(eq(contractSigners.contractVersionId, version.id));
    expect(signers.map((signer) => signer.party)).toContain(SignerParty.Contratada);
  });

  it('seção "Comercial" do cliente: últimos orçamentos e contratos; sem comercial, nada', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const quote = await createQuote({ clientId: client.id, title: 'Proposta mensal' });
    await createQuoteVersion({ quote });
    const section = await clientCommercialSection(await contextFor(owner), client.ulid);
    expect(section?.quotes.map((row) => row.title)).toEqual(['Proposta mensal']);
    expect(section?.contracts).toEqual([]);
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    expect(await clientCommercialSection(await contextFor(criador), client.ulid)).toBeNull();
    const stranger = await createUser({ role: RoleName.Gestor });
    await expectForbidden(clientCommercialSection(await contextFor(stranger), client.ulid));
  });
});
