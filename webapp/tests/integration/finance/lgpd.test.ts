import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as exportRoute } from '@/app/painel/clientes/[ulid]/exportar-dados/route';
import { getDb, getPool } from '@/server/db/client';
import {
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeEvents,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrences,
} from '@/server/db/schema';
import { notifyPayerPaidInPortal } from '@/server/modules/finance/charge-public';
import { cancelEntry, reopenEntry } from '@/server/modules/finance/entries';
import { cancelInvoice, registerInvoice, waiveInvoice } from '@/server/modules/finance/invoices';
import { registerPayment, voidPayment } from '@/server/modules/finance/payments';
import { deleteClientData } from '@/server/modules/lgpd/actions/delete-client-data';
import { retainedFinanceForErase } from '@/server/modules/lgpd/queries';
import { resolveStoragePath } from '@/server/storage';
import { FinanceDirection, FinanceEventSource, FinanceEventType, RoleName } from '@/shared/enums';
import { FINANCE_ERASED_CLIENT_LABEL } from '@/shared/finance-view';
import { FINANCE_LGPD_TEXT } from '@/shared/rules/finance-lgpd';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceChargeLink,
  createFinanceClientProfile,
  createFinanceCollectionEvent,
  createFinanceEntry,
  createFinanceFile,
  createFinanceInvoice,
  createFinancePayment,
  createFinanceRecurrence,
  financeCategory,
  reloadFinanceEntry,
} from '../../helpers/finance';
import { paymentInput } from '../../helpers/finance-core';
import { useInlineMail } from '../../helpers/mail';
import { setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';
import { readZip } from '../../helpers/zip';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * O financeiro na LGPD do cliente (ESPEC-FASES-2-4, A.14 e H.9; passo F4-9): a exportação traz o a
 * receber, os recebimentos, as notas (só para quem as vê), os fees, os links (sem o hash), o
 * histórico de cobrança e os arquivos; a exclusão guarda sem o nome o que tem recebimento ou nota
 * (retenção fiscal), copia os arquivos das notas para a pasta da agência, apaga o resto do
 * financeiro do cliente e devolve o a pagar à agência — sem nenhuma linha com o `client_id` dele.
 */

setupTemporaryStorage('rj-finance-lgpd-');
const ORIGIN = 'http://localhost:3000';
const INVOICE_PDF = Buffer.from('%PDF-1.7\nNota fiscal 123\n%%EOF\n');

function exportRequest(ulid: string) {
  return exportRoute(
    new Request(`${ORIGIN}/painel/clientes/${ulid}/exportar-dados`, {
      method: 'POST',
      headers: { origin: ORIGIN },
    }),
    { params: Promise.resolve({ ulid }) },
  );
}

async function plant(relative: string, content: Buffer = Buffer.from('%PDF-1.7\n%%EOF\n')) {
  const absolute = resolveStoragePath(relative);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  return absolute;
}

async function exists(relative: string): Promise<boolean> {
  try {
    await access(resolveStoragePath(relative));
    return true;
  } catch {
    return false;
  }
}

/** Tabelas com linhas que ainda apontam para o cliente (`client_id`). */
async function rowsReferencing(column: string, id: number): Promise<Record<string, number>> {
  const tables = await getPool().query<{ table_name: string }>(
    `select table_name from information_schema.columns
      where table_schema = 'public' and column_name = $1 order by table_name`,
    [column],
  );
  const leftovers: Record<string, number> = {};
  for (const { table_name: table } of tables.rows) {
    const result = await getPool().query<{ n: string }>(
      `select count(*)::text as n from public."${table}" where "${column}" = $1`,
      [id],
    );
    const count = Number(result.rows[0]?.n ?? 0);
    if (count > 0) leftovers[table] = count;
  }
  return leftovers;
}

/**
 * Onde cada texto ainda aparece, em toda coluna de texto ou JSON das tabelas `finance_*` (a
 * regressão do F415-01: a exclusão LGPD deixava nome, CPF e e-mail nos textos livres que ficam).
 */
async function financeTextLeftovers(needles: readonly string[]): Promise<string[]> {
  const columns = await getPool().query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = 'public' and table_name like 'finance\\_%'
        and data_type in ('text', 'character varying', 'jsonb', 'json')
      order by table_name, column_name`,
  );
  expect(columns.rows.length).toBeGreaterThan(20);
  const found: string[] = [];
  for (const { table_name: table, column_name: column } of columns.rows) {
    for (const needle of needles) {
      const result = await getPool().query<{ n: string }>(
        `select count(*)::text as n from public."${table}"
          where position(lower($1) in lower("${column}"::text)) > 0`,
        [needle],
      );
      const count = Number(result.rows[0]?.n ?? 0);
      if (count > 0) found.push(`${table}.${column} (${needle}): ${count}`);
    }
  }
  return found;
}

/** Um cliente com um pouco de todo o financeiro, os arquivos no disco e o financeiro de outro. */
async function financeWorld() {
  const owner = await createUser({ role: RoleName.Owner });
  const client = await createClient({ name: 'Clínica Sol' });
  const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
  const other = await createClient({ name: 'Padaria Lua' });
  const category = await financeCategory('producao_foto');

  const profile = await createFinanceClientProfile({ clientId: client.id });
  const { recurrence } = await createFinanceRecurrence({ clientId: client.id });
  // Recebido: fica sem o nome (os textos escritos pela agência saem).
  const paid = await createFinanceEntry({
    clientId: client.id,
    description: 'Ensaio da Dra. Ana Souza, consultório da Rua das Flores',
    notes: 'Paciente pediu nota no CPF dela',
    jobLabel: 'Ensaio Dra. Ana',
    boletoLine: '23790000000000000000000000000000000000000000000',
    boletoUrl: 'https://boletos.exemplo.test/2027/0012',
  });
  const payment = await createFinancePayment({ entry: paid });
  // Recebimento estornado: o recebimento nunca se apaga, então o título fica (sem o nome).
  const voided = await createFinanceEntry({ clientId: client.id });
  const voidedPayment = await createFinancePayment({
    entry: voided,
    settle: false,
    columns: { voidedAt: new Date(), voidReason: 'Lançado em dobro' },
  });
  // Com nota: fica (sem o nome); a nota fica sem o cliente e o arquivo vai para a agência.
  const invoice = await createFinanceInvoice({ clientId: client.id, issuedOn: '2027-01-08' });
  const invoiced = await createFinanceEntry({ clientId: client.id, invoiceId: invoice.id });
  // Em aberto, sem recebimento nem nota: sai, com o link, o histórico e o boleto.
  const open = await createFinanceEntry({ clientId: client.id });
  const { link } = await createFinanceChargeLink({ entry: open });
  const collection = await createFinanceCollectionEvent({ entry: open });
  // A pagar ligado ao cliente: fica com a agência.
  const payable = await createFinanceEntry({
    direction: FinanceDirection.Payable,
    clientId: client.id,
    description: 'Maquiadora do ensaio',
  });

  const receipt = await createFinanceFile({ entry: paid });
  const boleto = await createFinanceFile({ entry: open });
  const invoiceFile = await createFinanceFile({
    invoice,
    columns: { sha256: createHash('sha256').update(INVOICE_PDF).digest('hex') },
  });
  await plant(receipt.path);
  await plant(boleto.path);
  await plant(invoiceFile.path, INVOICE_PDF);

  const otherEntry = await createFinanceEntry({ clientId: other.id });
  return {
    owner,
    ownerCtx: await contextFor(owner),
    gestor,
    client,
    other,
    otherEntry,
    category,
    profile,
    recurrence,
    paid,
    payment,
    voided,
    voidedPayment,
    invoice,
    invoiced,
    open,
    link,
    collection,
    payable,
    receipt,
    boleto,
    invoiceFile,
  };
}

describe('LGPD: financeiro do cliente', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('a exportação do owner traz o financeiro do cliente (JSON e arquivos), sem hash de token, sem o a pagar e sem o outro cliente', async () => {
    const w = await financeWorld();
    await signIn(w.owner.id);

    const response = await exportRequest(w.client.ulid);
    expect(response.status).toBe(200);
    const zip = readZip(Buffer.from(await response.arrayBuffer()));
    for (const name of [
      'financeiro_perfil_de_cobranca.json',
      'financeiro_fees.json',
      'financeiro_links_de_cobranca.json',
      'financeiro_historico_de_cobranca.json',
      'financeiro_lancamentos.json',
      'financeiro_pagamentos.json',
      'financeiro_notas.json',
      'financeiro_arquivos.json',
    ]) {
      expect(zip.has(name), name).toBe(true);
    }
    const entries = zip.json<Array<{ ulid: string }>>('financeiro_lancamentos.json');
    expect(entries.map((row) => row.ulid).sort()).toEqual(
      [w.paid.ulid, w.voided.ulid, w.invoiced.ulid, w.open.ulid].sort(),
    );
    expect(zip.text('financeiro_lancamentos.json')).not.toContain(w.payable.ulid);
    expect(zip.text('financeiro_lancamentos.json')).not.toContain(w.otherEntry.ulid);
    expect(zip.json<unknown[]>('financeiro_pagamentos.json')).toHaveLength(2);
    expect(zip.text('financeiro_notas.json')).toContain(w.invoice.ulid);
    const fees = zip.json<Array<{ ulid: string; valores: unknown[] }>>('financeiro_fees.json');
    expect(fees.map((fee) => fee.ulid)).toEqual([w.recurrence.ulid]);
    expect(fees[0]?.valores).toHaveLength(1);
    expect(zip.text('financeiro_links_de_cobranca.json')).toContain(w.link.ulid);
    expect(zip.text('financeiro_links_de_cobranca.json')).not.toContain('token_hash');
    expect(zip.allText()).not.toContain(w.link.tokenHash);
    expect(zip.text('financeiro_historico_de_cobranca.json')).toContain(
      'Liguei e ela pediu o link de novo.',
    );
    expect(zip.text('financeiro_perfil_de_cobranca.json')).toContain(w.profile.contactEmail ?? '');

    // Arquivos: comprovante, boleto e nota, pelo ULID; o caminho do disco não sai.
    const files = zip.json<Array<{ ulid: string; arquivo: string | null }>>(
      'financeiro_arquivos.json',
    );
    expect(files.map((file) => file.ulid).sort()).toEqual(
      [w.receipt.ulid, w.boleto.ulid, w.invoiceFile.ulid].sort(),
    );
    for (const file of files) {
      expect(file.arquivo).toBe(`financeiro/${file.ulid}.pdf`);
      expect(zip.has(file.arquivo ?? ''), file.ulid).toBe(true);
    }
    expect(zip.text('financeiro_arquivos.json')).not.toContain('clients/');
    expect(zip.text(`financeiro/${w.invoiceFile.ulid}.pdf`)).toBe(INVOICE_PDF.toString());
    const readme = zip.text('LEIA-ME.txt');
    for (const line of FINANCE_LGPD_TEXT.readme) {
      expect(readme).toContain(line);
    }
    expect(readme).not.toContain(FINANCE_LGPD_TEXT.readmeWithoutInvoices);
  });

  it('a exportação do gestor não traz as notas fiscais (nem o arquivo delas) e o LEIA-ME diz quem as exporta', async () => {
    const w = await financeWorld();
    await signIn(w.gestor.id);

    const response = await exportRequest(w.client.ulid);
    expect(response.status).toBe(200);
    const zip = readZip(Buffer.from(await response.arrayBuffer()));
    expect(zip.has('financeiro_lancamentos.json')).toBe(true);
    expect(zip.has('financeiro_notas.json')).toBe(false);
    expect(zip.has(`financeiro/${w.invoiceFile.ulid}.pdf`)).toBe(false);
    expect(zip.has(`financeiro/${w.receipt.ulid}.pdf`)).toBe(true);
    expect(zip.text('financeiro_arquivos.json')).not.toContain(w.invoiceFile.ulid);
    expect(zip.text('LEIA-ME.txt')).toContain(FINANCE_LGPD_TEXT.readmeWithoutInvoices);
  });

  it('o aviso da retenção fiscal só aparece para quem exclui e só quando algo fica guardado', async () => {
    const w = await financeWorld();
    expect(await retainedFinanceForErase(w.ownerCtx, w.client.ulid)).toBe(true);
    // O gestor não exclui o cliente: nada a avisar.
    expect(await retainedFinanceForErase(await contextFor(w.gestor), w.client.ulid)).toBe(false);
    // Só um título em aberto (sem recebimento nem nota): tudo sai, sem aviso.
    expect(await retainedFinanceForErase(w.ownerCtx, w.other.ulid)).toBe(false);
    await createFinancePayment({ entry: w.otherEntry });
    expect(await retainedFinanceForErase(w.ownerCtx, w.other.ulid)).toBe(true);
  });

  it('a exclusão guarda sem o nome o que tem recebimento ou nota, copia a nota para a agência, apaga o resto e não deixa linha com o client_id', async () => {
    const w = await financeWorld();
    const db = getDb();

    await deleteClientData(w.ownerCtx, w.client.ulid, { confirmacao: w.client.name });

    expect(await rowsReferencing('client_id', w.client.id)).toEqual({});

    // Recebido, estornado e com nota: ficam, sem o nome e sem os textos da agência.
    for (const kept of [w.paid, w.voided, w.invoiced]) {
      const row = await reloadFinanceEntry(kept.id);
      expect(row).toMatchObject({
        clientId: null,
        counterpartyName: FINANCE_ERASED_CLIENT_LABEL,
        description: w.category.name,
        notes: null,
        jobLabel: null,
        boletoLine: null,
        boletoUrl: null,
      });
      expect(row.anonymizedAt).not.toBeNull();
    }
    expect((await reloadFinanceEntry(w.paid.id)).status).toBe('paid');
    // Os recebimentos ficam (imutáveis), inclusive o estornado.
    expect((await db.select().from(financePayments)).map((p) => p.ulid).sort()).toEqual(
      [w.payment.ulid, w.voidedPayment.ulid].sort(),
    );
    // Em aberto sem recebimento nem nota: sai, com o link e o histórico de cobrança.
    expect(await db.select().from(financeEntries).where(eq(financeEntries.id, w.open.id))).toEqual(
      [],
    );
    expect(await db.select().from(financeChargeLinks)).toEqual([]);
    expect(await db.select().from(financeCollectionEvents)).toEqual([]);
    expect(await db.select().from(financeClientProfiles)).toEqual([]);
    expect(await db.select().from(financeRecurrences)).toEqual([]);
    // A nota fica, sem o cliente; o arquivo dela foi copiado para a pasta da agência.
    const [invoice] = await db
      .select()
      .from(financeInvoices)
      .where(eq(financeInvoices.id, w.invoice.id));
    expect(invoice?.clientId).toBeNull();
    const expectedPath = `agencia/financeiro/2027/notas/${w.invoiceFile.ulid}.pdf`;
    const files = await db.select().from(financeFiles);
    expect(
      files.map((file) => ({ ulid: file.ulid, path: file.path, clientId: file.clientId })),
    ).toEqual([{ ulid: w.invoiceFile.ulid, path: expectedPath, clientId: null }]);
    expect(await readFile(resolveStoragePath(expectedPath))).toEqual(INVOICE_PDF);
    // Comprovante e boleto saem com a pasta do cliente.
    expect(await exists(w.receipt.path)).toBe(false);
    expect(await exists(w.boleto.path)).toBe(false);
    expect(await exists(w.invoiceFile.path)).toBe(false);
    expect(await exists(`clients/${w.client.id}`)).toBe(false);
    // O a pagar fica com a agência.
    const payable = await reloadFinanceEntry(w.payable.id);
    expect(payable).toMatchObject({ clientId: null, description: 'Maquiadora do ensaio' });
    expect(payable.anonymizedAt).toBeNull();
    // O outro cliente: intacto.
    expect((await reloadFinanceEntry(w.otherEntry.id)).clientId).toBe(w.other.id);

    // O histórico: um `client_erased` só com contagens, de quem excluiu, pelo painel.
    const [event] = await db
      .select()
      .from(financeEvents)
      .where(
        and(
          eq(financeEvents.event, FinanceEventType.ClientErased),
          eq(financeEvents.entityUlid, w.client.ulid),
        ),
      );
    expect(event).toMatchObject({
      clientUlid: w.client.ulid,
      source: FinanceEventSource.Painel,
      actorUserUlid: w.owner.ulid,
      reason: FINANCE_LGPD_TEXT.eventReason,
      after: {
        anonymizedEntries: 3,
        deletedEntries: 1,
        keptInvoices: 1,
        detachedPayables: 1,
        deletedRecurrences: 1,
        deletedFiles: 2,
        copiedInvoiceFiles: 1,
      },
    });
    expect(JSON.stringify(event)).not.toContain('Clínica Sol');
  });

  it('nota sem o arquivo no disco: a exclusão segue e a linha aponta para a pasta da agência; cliente sem financeiro não deixa evento', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient({ name: 'Ótica Mar' });
    const invoice = await createFinanceInvoice({ clientId: client.id, issuedOn: '2026-11-03' });
    const file = await createFinanceFile({ invoice, columns: { mimeType: 'application/xml' } });
    const bare = await createClient({ name: 'Sem Financeiro' });

    await deleteClientData(ctx, client.ulid, { confirmacao: client.name });
    await deleteClientData(ctx, bare.ulid, { confirmacao: bare.name });

    const [row] = await getDb().select().from(financeFiles).where(eq(financeFiles.id, file.id));
    expect(row?.path).toBe(`agencia/financeiro/2026/notas/${file.ulid}.pdf`);
    expect(row?.clientId).toBeNull();
    const events = await getDb().select().from(financeEvents);
    expect(events.map((event) => event.entityUlid)).toEqual([client.ulid]);
  });

  it('a exclusão não deixa nome, CPF nem e-mail da pessoa nos textos livres que ficam (motivos, observações, histórico, nota e arquivo), e o histórico mantido deixa de apontar para o cliente (F415-01)', async () => {
    const PERSON = 'Ana Souza CPF 529.982.247-25 ana@clinica.test';
    const NEEDLES = ['Ana Souza', '529.982.247-25', 'ana@clinica.test', 'Clínica Sol'];
    const owner = await createUser({ role: RoleName.Owner, name: 'Dona Rita' });
    const ctx = await contextFor(owner);
    const client = await createClient({ name: 'Clínica Sol' });
    const person = await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      name: 'Ana Souza',
      email: 'ana@clinica.test',
    });
    const account = await createFinanceAccount();

    // Recebido com "Nota não exigida" e observação no recebimento: fica (retenção fiscal).
    const waived = await createFinanceEntry({ clientId: client.id });
    await waiveInvoice(ctx, { entryUlid: waived.ulid, reason: `Pessoa física: ${PERSON}` });
    await registerPayment(ctx, paymentInput(waived, account, { note: `Pix de ${PERSON}` }));
    // Recebimento estornado e título cancelado: fica (o recebimento nunca sai).
    const voided = await createFinanceEntry({ clientId: client.id });
    const { payment } = await registerPayment(ctx, paymentInput(voided, account));
    await voidPayment(ctx, { paymentUlid: payment.ulid, reason: `Devolvido para ${PERSON}` });
    await cancelEntry(ctx, {
      entryUlid: voided.ulid,
      lockVersion: String((await reloadFinanceEntry(voided.id)).lockVersion),
      reason: `Desistiu: ${PERSON}`,
    });
    // Com nota (observação dos impostos e arquivo com o nome da pessoa): fica.
    const invoiced = await createFinanceEntry({ clientId: client.id });
    const { invoice } = await registerInvoice(ctx, {
      clientUlid: client.ulid,
      number: '4321',
      issuedOn: '2027-01-08',
      amount: '1.500,00',
      accessKey: '',
      verificationUrl: 'https://www.nfse.gov.br/consulta/4321',
      taxesNote: `ISS retido de ${PERSON}`,
      entryUlids: [invoiced.ulid],
      visibleToClient: 'on',
    });
    await createFinanceFile({
      invoice,
      columns: { originalName: 'NFSe Ana Souza 529.982.247-25.pdf' },
    });
    // Nota cancelada com motivo: a nota fica; o título dela, sem recebimento, sai.
    const reinvoiced = await createFinanceEntry({ clientId: client.id });
    const { invoice: canceledInvoice } = await registerInvoice(ctx, {
      clientUlid: client.ulid,
      number: '4322',
      issuedOn: '2027-01-09',
      amount: '1.500,00',
      accessKey: '',
      verificationUrl: '',
      entryUlids: [reinvoiced.ulid],
      visibleToClient: 'on',
    });
    await cancelInvoice(ctx, {
      invoiceUlid: canceledInvoice.ulid,
      reason: `Emitida no CPF errado: ${PERSON}`,
    });
    // Cancelado e reaberto (sem recebimento: sai, o histórico dele fica).
    const reopened = await createFinanceEntry({ clientId: client.id });
    const canceled = await cancelEntry(ctx, {
      entryUlid: reopened.ulid,
      lockVersion: String(reopened.lockVersion),
      reason: `Pedido de ${PERSON}`,
    });
    await reopenEntry(ctx, {
      entryUlid: reopened.ulid,
      lockVersion: String(canceled.entry.lockVersion),
      reason: `Voltou: ${PERSON}`,
    });
    // "Já paguei" pelo portal: o histórico guarda quem avisou (a pessoa do cliente).
    await notifyPayerPaidInPortal(await contextFor(person), {
      entryUlid: reopened.ulid,
      message: 'Paguei hoje.',
    });
    // Antes da exclusão, os textos estão lá (a sonda enxerga o que deveria sumir).
    expect((await financeTextLeftovers(NEEDLES)).length).toBeGreaterThan(5);

    await deleteClientData(ctx, client.ulid, { confirmacao: client.name });

    expect(await rowsReferencing('client_id', client.id)).toEqual({});
    expect(await financeTextLeftovers(NEEDLES)).toEqual([]);
    // O histórico mantido não aponta mais para o cliente: só o `client_erased` guarda o ULID dele.
    const pointing = await getDb()
      .select({ event: financeEvents.event })
      .from(financeEvents)
      .where(eq(financeEvents.clientUlid, client.ulid));
    expect(pointing.map((row) => row.event)).toEqual([FinanceEventType.ClientErased]);
    // O que fica continua coerente: motivo padrão onde o banco exige motivo, "Nota não exigida"
    // continua marcada, o estorno continua estornado e a nota cancelada continua com motivo.
    const keptWaived = await reloadFinanceEntry(waived.id);
    expect(keptWaived.invoiceWaivedReason).toBe(FINANCE_LGPD_TEXT.redactedReason);
    const keptVoided = await reloadFinanceEntry(voided.id);
    expect(keptVoided).toMatchObject({
      status: 'canceled',
      cancelReason: FINANCE_LGPD_TEXT.redactedReason,
    });
    const payments = await getDb().select().from(financePayments);
    expect(payments.map((row) => row.note)).toEqual([null, null]);
    expect(payments.find((row) => row.voidedAt !== null)?.voidReason).toBe(
      FINANCE_LGPD_TEXT.redactedReason,
    );
    const [keptCanceledInvoice] = await getDb()
      .select()
      .from(financeInvoices)
      .where(eq(financeInvoices.id, canceledInvoice.id));
    expect(keptCanceledInvoice).toMatchObject({
      status: 'canceled',
      cancelReason: FINANCE_LGPD_TEXT.redactedReason,
    });
    const [keptFile] = await getDb()
      .select({ originalName: financeFiles.originalName })
      .from(financeFiles)
      .where(eq(financeFiles.invoiceId, invoice.id));
    expect(keptFile?.originalName).toBe('nota-fiscal.pdf');
  });
});
