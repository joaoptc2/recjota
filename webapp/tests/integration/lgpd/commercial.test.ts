import { access, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as exportRoute } from '@/app/painel/clientes/[ulid]/exportar-dados/route';
import { getDb } from '@/server/db/client';
import {
  commercialEvents,
  commercialLeads,
  commercialLinks,
  contracts,
  contractVersions,
  quoteAcceptances,
  quotes,
  quoteVersions,
} from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import { signedContractsForErase } from '@/server/modules/lgpd/queries';
import { resolveStoragePath } from '@/server/storage';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { createLead } from '../../helpers/commercial';
import { contractWorld, signedContract } from '../../helpers/contract-flow';
import { resetDb, resetRedis } from '../../helpers/db';
import { createUser } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { readZip } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O comercial na LGPD do cliente (ESPEC-FASES-2-4, A.14 e G.9; passo C9): a exportação traz
 * orçamentos, versões, itens, parcelas, aceites, contratos, signatários, trilha e links (sem
 * token) com os documentos; a exclusão pede a caixa quando há contrato assinado e apaga tudo do
 * comercial do cliente — linhas, PDFs, anexos do aceite e a pasta do contato convertido.
 */

setupTemporaryStorage('rj-lgpd-comercial-');
const ORIGIN = 'http://localhost:3000';

function exportRequest(ulid: string) {
  return exportRoute(
    new Request(`${ORIGIN}/painel/clientes/${ulid}/exportar-dados`, {
      method: 'POST',
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ ulid }) },
  );
}

async function plantFile(relative: string): Promise<string> {
  const absolute = resolveStoragePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, Buffer.from('%PDF-1.7\n%%EOF\n'));
  return absolute;
}

async function exists(absolute: string): Promise<boolean> {
  try {
    await access(absolute);
    return true;
  } catch {
    return false;
  }
}

/** Grava colunas de arquivo em tabelas congeladas por gatilho (só o teste precisa). */
async function withTriggersOff(table: string, run: () => Promise<unknown>): Promise<void> {
  await getDb().execute(sql.raw(`alter table ${table} disable trigger user`));
  try {
    await run();
  } finally {
    await getDb().execute(sql.raw(`alter table ${table} enable trigger user`));
  }
}

describe('LGPD: comercial do cliente', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('a exportação traz o comercial inteiro (JSON e documentos) sem hash de token', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    await signIn(world.owner.id);

    const response = await exportRequest(world.client.ulid);
    expect(response.status).toBe(200);
    const zip = readZip(Buffer.from(await response.arrayBuffer()));
    for (const name of [
      'orcamentos.json',
      'versoes_de_orcamento.json',
      'itens_de_orcamento.json',
      'parcelas_de_orcamento.json',
      'aceites.json',
      'contratos.json',
      'versoes_de_contrato.json',
      'signatarios.json',
      'trilha_comercial.json',
      'links_comerciais.json',
    ]) {
      expect(zip.has(name), name).toBe(true);
    }
    expect(zip.text('orcamentos.json')).toContain(signed.quote.ulid);
    expect(zip.text('contratos.json')).toContain(signed.contractUlid);
    expect(zip.json<unknown[]>('signatarios.json').length).toBeGreaterThanOrEqual(2);
    expect(zip.json<unknown[]>('aceites.json')).toHaveLength(1);
    expect(zip.json<unknown[]>('trilha_comercial.json').length).toBeGreaterThan(0);
    expect(zip.text('links_comerciais.json')).not.toContain('token_hash');
    expect(zip.names.some((name) => /^orcamentos\/.+\.html$/.test(name))).toBe(true);
    expect(zip.names.some((name) => /^contratos\/.+\.html$/.test(name))).toBe(true);
    const hashes = await getDb().select({ hash: commercialLinks.tokenHash }).from(commercialLinks);
    for (const { hash } of hashes) {
      expect(zip.allText()).not.toContain(hash);
    }
  });

  it('com contrato assinado, a exclusão exige a caixa; marcada, apaga linhas, PDFs, anexo do aceite e a pasta do contato convertido', async () => {
    const world = await contractWorld();
    const signed = await signedContract(world);
    const clientId = world.client.id;
    const dir = `clients/${clientId}/comercial`;
    const versionPdf = await plantFile(`${dir}/orcamento-v1.pdf`);
    const evidence = await plantFile(`${dir}/anexo-aceite.pdf`);
    const finalPdf = await plantFile(`${dir}/contrato-assinado.pdf`);
    await withTriggersOff('quote_versions', () =>
      getDb()
        .update(quoteVersions)
        .set({ pdfPath: `${dir}/orcamento-v1.pdf` })
        .where(eq(quoteVersions.quoteId, signed.quote.id)),
    );
    await withTriggersOff('quote_acceptances', () =>
      getDb()
        .update(quoteAcceptances)
        .set({ reportedEvidencePath: `${dir}/anexo-aceite.pdf` })
        .where(eq(quoteAcceptances.quoteId, signed.quote.id)),
    );
    const [contract] = await getDb()
      .select()
      .from(contracts)
      .where(eq(contracts.ulid, signed.contractUlid));
    if (contract === undefined) throw new Error('contrato sumiu');
    await withTriggersOff('contract_versions', () =>
      getDb()
        .update(contractVersions)
        .set({ finalPdfPath: `${dir}/contrato-assinado.pdf` })
        .where(eq(contractVersions.contractId, contract.id)),
    );
    const lead = await createLead({ convertedClientId: clientId });
    const leadFile = await plantFile(`agencia/contatos/${lead.ulid}/anexo.pdf`);

    expect(await signedContractsForErase(world.ownerCtx, world.client.ulid)).toBe(1);
    const viewer = await createUser({ role: RoleName.Criador });
    expect(await signedContractsForErase(await contextFor(viewer), world.client.ulid)).toBe(0);

    await expect(
      deleteClientData(world.ownerCtx, world.client.ulid, { confirmacao: world.client.name }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await getDb().select().from(quotes).where(eq(quotes.clientId, clientId))).toHaveLength(
      1,
    );

    await deleteClientData(world.ownerCtx, world.client.ulid, {
      confirmacao: world.client.name,
      contratosBaixados: true,
    });
    expect(await getDb().select().from(quotes).where(eq(quotes.clientId, clientId))).toEqual([]);
    expect(await getDb().select().from(contracts).where(eq(contracts.id, contract.id))).toEqual([]);
    expect(
      await getDb()
        .select()
        .from(commercialLinks)
        .where(inArray(commercialLinks.quoteId, [signed.quote.id])),
    ).toEqual([]);
    const events = await getDb().select().from(commercialEvents);
    expect(events.filter((event) => JSON.stringify(event).includes(signed.quote.ulid))).toEqual([]);
    const [leadRow] = await getDb()
      .select()
      .from(commercialLeads)
      .where(eq(commercialLeads.id, lead.id));
    expect(leadRow?.convertedClientId ?? null).toBeNull();
    for (const file of [versionPdf, evidence, finalPdf, leadFile]) {
      expect(await exists(file), file).toBe(false);
    }
  });
});
