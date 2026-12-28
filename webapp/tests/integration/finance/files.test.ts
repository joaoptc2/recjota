import { createHash } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/anexos/enviar/route';
import { GET as fileGet, HEAD as fileHead } from '@/app/api/financeiro/arquivos/[ulid]/route';
import { getDb } from '@/server/db/client';
import { financeFiles } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { removeFinanceFile, setFinanceFileVisibility } from '@/server/modules/finance/files';
import { RoleName } from '@/shared/enums';
import { FINANCE_CORE_MESSAGES } from '@/shared/rules/finance-core';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import {
  createFinanceAccount,
  createFinanceEntry,
  createFinanceInvoice,
  createFinancePayment,
} from '../../helpers/finance';
import { eventsOf, expectRejects } from '../../helpers/finance-core';
import { chunkedBody, png, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

/**
 * Arquivos do financeiro (ESPEC-FASES-2-4, A.12, H.3.2 e H.9; passo F4-4): envio pela porta única
 * de anexos com `alvo=finance_entry|finance_invoice&tipo=…`, caminho por direção, registro na mesma
 * requisição, entrega pela policy e remoção.
 */

const storage = setupTemporaryStorage('rj-financeiro-');

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const XML = Buffer.from(
  '<?xml version="1.0" encoding="UTF-8"?>\n<NFSe><infNFSe><nNFSe>123</nNFSe></infNFSe></NFSe>\n',
);

interface UploadJson {
  ok: boolean;
  message: string;
  status?: number;
  errors?: Record<string, string[]>;
  data?: { uploadUlid: string; fileUlid: string; kind: string; size: number };
}

async function upload(
  params: Record<string, string>,
  body: BodyInit | null,
  options: { contentType?: string; filename?: string } = {},
) {
  const headers = new Headers({
    accept: 'application/json',
    origin: 'http://localhost:3000',
    'x-filename': encodeURIComponent(options.filename ?? 'comprovante-pix.pdf'),
    'content-type': options.contentType ?? 'application/octet-stream',
  });
  const response = await uploadRoute(
    new Request(`http://localhost:3000/api/anexos/enviar?${new URLSearchParams(params)}`, {
      method: 'POST',
      headers,
      body,
      duplex: 'half',
    } as RequestInit),
  );
  return { response, json: (await response.json()) as UploadJson };
}

function bytes(buffer: Buffer): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(buffer);
}

function filesUnder(relative: string): string[] {
  const dir = path.join(storage.root(), relative);
  return existsSync(dir) ? readdirSync(dir) : [];
}

function get(ulid: string) {
  return fileGet(new Request(`http://localhost:3000/api/financeiro/arquivos/${ulid}`), {
    params: Promise.resolve({ ulid }),
  });
}

async function fileRow(ulid: string) {
  const [row] = await getDb().select().from(financeFiles).where(eq(financeFiles.ulid, ulid));
  return row;
}

async function signedOwner() {
  const owner = await createUser({ role: RoleName.Owner });
  await signIn(owner.id);
  return owner;
}

beforeEach(async () => {
  await resetDb();
  await resetRedis();
  for (const dir of ['clients', 'agencia', 'tmp']) {
    rmSync(path.join(storage.root(), dir), { recursive: true, force: true });
  }
  resetFakeRequest();
});

describe('envio de arquivo do título (alvo finance_entry)', () => {
  it('a receber: comprovante em clients/<id>/financeiro, linha com SHA-256 e evento; o ULID é o do arquivo', async () => {
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    await signedOwner();

    const { response, json } = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(PDF),
    );

    expect(response.status).toBe(200);
    expect(json.ok).toBe(true);
    const fileUlid = json.data?.fileUlid ?? '';
    expect(fileUlid).toBe(json.data?.uploadUlid);
    expect(JSON.stringify(json)).not.toContain('clients/');
    expect(filesUnder(`clients/${client.id}/financeiro`)).toEqual([`${fileUlid}.pdf`]);
    expect(await fileRow(fileUlid)).toMatchObject({
      entryId: entry.id,
      invoiceId: null,
      paymentId: null,
      clientId: client.id,
      kind: 'receipt',
      path: `clients/${client.id}/financeiro/${fileUlid}.pdf`,
      originalName: 'comprovante-pix.pdf',
      mimeType: 'application/pdf',
      sha256: createHash('sha256').update(PDF).digest('hex'),
      visibleToClient: false,
    });
    const events = await eventsOf(entry.ulid);
    expect(events.map((event) => event.event)).toEqual(['file_added']);
    expect(events[0]?.after).toMatchObject({ fileUlid, kind: 'receipt' });
    expect(JSON.stringify(events)).not.toContain('comprovante-pix');
  });

  it('a pagar: agencia/financeiro/<ano da competência>, sem cliente, nunca visível (nem o boleto)', async () => {
    const bill = await createFinanceEntry({ direction: 'payable', competence: '2027-01-01' });
    await signedOwner();
    const image = await png(320, 240);

    const { response, json } = await upload(
      { alvo: 'finance_entry', id: bill.ulid, tipo: 'boleto' },
      bytes(image),
      { filename: 'boleto.png' },
    );

    expect(response.status).toBe(200);
    const fileUlid = json.data?.fileUlid ?? '';
    expect(filesUnder('agencia/financeiro/2027')).toEqual([`${fileUlid}.png`]);
    expect(await fileRow(fileUlid)).toMatchObject({
      clientId: null,
      kind: 'boleto',
      mimeType: 'image/png',
      visibleToClient: false,
    });
  });

  it('o boleto do a receber nasce visível ao cliente', async () => {
    const entry = await createFinanceEntry();
    await signedOwner();
    const { json } = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'boleto' },
      bytes(PDF),
    );
    expect((await fileRow(json.data?.fileUlid ?? ''))?.visibleToClient).toBe(true);
  });

  it('tipo ausente ou de nota: 422 antes de ler o corpo', async () => {
    const entry = await createFinanceEntry();
    await signedOwner();
    for (const tipo of [undefined, 'invoice_xml', 'qualquer']) {
      const { stream, counter } = chunkedBody(2 * 1024 * 1024);
      const params: Record<string, string> = { alvo: 'finance_entry', id: entry.ulid };
      if (tipo !== undefined) params.tipo = tipo;
      const { response, json } = await upload(params, stream);
      expect(response.status).toBe(422);
      expect(json.errors?.tipo).toEqual([FINANCE_CORE_MESSAGES.fileKindInvalid]);
      expect(counter.read).toBeLessThan(2 * 1024 * 1024);
    }
  });

  it('XML no título e texto qualquer: 415 com o texto do financeiro, nada fica no disco', async () => {
    const entry = await createFinanceEntry();
    await signedOwner();
    const xml = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(XML),
    );
    expect(xml.response.status).toBe(415);
    expect(xml.json.message).toBe(FINANCE_CORE_MESSAGES.badType);
    const text = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'other' },
      bytes(Buffer.from('só texto')),
    );
    expect(text.response.status).toBe(415);
    expect(filesUnder(`clients/${entry.clientId}/financeiro`)).toEqual([]);
    expect(filesUnder('tmp')).toEqual([]);
  });

  it('o mesmo arquivo duas vezes no título: 409 e o segundo não fica no disco', async () => {
    const entry = await createFinanceEntry();
    await signedOwner();
    const first = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(PDF),
    );
    expect(first.response.status).toBe(200);
    const second = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'other' },
      bytes(PDF),
    );
    expect(second.response.status).toBe(409);
    expect(second.json.message).toBe(FINANCE_CORE_MESSAGES.fileDuplicate);
    expect(filesUnder(`clients/${entry.clientId}/financeiro`)).toEqual([
      `${first.json.data?.fileUlid}.pdf`,
    ]);
    expect(await getDb().select().from(financeFiles)).toHaveLength(1);
  });

  it('pagamento= liga ao recebimento do mesmo título; de outro título, 422', async () => {
    const entry = await createFinanceEntry();
    const other = await createFinanceEntry();
    const account = await createFinanceAccount();
    const payment = await createFinancePayment({ entry, account, principalCents: 50_000 });
    const foreign = await createFinancePayment({ entry: other, account });
    await signedOwner();

    const linked = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt', pagamento: payment.ulid },
      bytes(PDF),
    );
    expect(linked.response.status).toBe(200);
    expect((await fileRow(linked.json.data?.fileUlid ?? ''))?.paymentId).toBe(payment.id);

    const wrong = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt', pagamento: foreign.ulid },
      bytes(await png(10, 10)),
    );
    expect(wrong.response.status).toBe(422);
    expect(wrong.json.errors?.pagamento).toEqual([FINANCE_CORE_MESSAGES.filePaymentMismatch]);
  });

  it('gestor (vinculado ou não), cliente e ULID inexistente: recusa antes de ler o corpo', async () => {
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    const linked = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(linked.id);
    const denied = chunkedBody(4 * 1024 * 1024);
    const a = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      denied.stream,
    );
    expect(a.response.status).toBe(403);
    expect(denied.counter.read).toBeLessThan(4 * 1024 * 1024);

    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    resetFakeRequest();
    await signIn(portal.id);
    const b = await upload({ alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' }, bytes(PDF));
    expect(b.response.status).toBe(403);

    resetFakeRequest();
    await signedOwner();
    const c = await upload(
      { alvo: 'finance_entry', id: '01JZZZZZZZZZZZZZZZZZZZZZZZ', tipo: 'receipt' },
      bytes(PDF),
    );
    expect(c.response.status).toBe(404);
    expect(await getDb().select().from(financeFiles)).toHaveLength(0);
  });
});

describe('envio de arquivo da nota (alvo finance_invoice)', () => {
  it('PDF e XML da nota em clients/<id>/financeiro; o PDF nasce visível, o XML não', async () => {
    const client = await createClient();
    const invoice = await createFinanceInvoice({ clientId: client.id });
    await signedOwner();

    const pdf = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'invoice_pdf' },
      bytes(PDF),
      { filename: 'nfse-123.pdf' },
    );
    const xml = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'invoice_xml' },
      bytes(XML),
      { filename: 'nfse-123.xml' },
    );
    expect(pdf.response.status).toBe(200);
    expect(xml.response.status).toBe(200);
    expect(xml.json.data?.kind).toBe('xml');
    expect(filesUnder(`clients/${client.id}/financeiro`).sort()).toEqual(
      [`${pdf.json.data?.fileUlid}.pdf`, `${xml.json.data?.fileUlid}.xml`].sort(),
    );
    expect(await fileRow(pdf.json.data?.fileUlid ?? '')).toMatchObject({
      invoiceId: invoice.id,
      entryId: null,
      kind: 'invoice_pdf',
      visibleToClient: true,
    });
    expect(await fileRow(xml.json.data?.fileUlid ?? '')).toMatchObject({
      kind: 'invoice_xml',
      mimeType: 'application/xml',
      visibleToClient: false,
    });
    expect((await eventsOf(invoice.ulid)).map((event) => event.event)).toEqual([
      'file_added',
      'file_added',
    ]);
  });

  it('tipo do título na nota: 422; PNG como PDF da nota: 415; XML acima de 1 MB: 413', async () => {
    const invoice = await createFinanceInvoice();
    await signedOwner();
    const kind = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'receipt' },
      bytes(PDF),
    );
    expect(kind.response.status).toBe(422);

    const image = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'invoice_pdf' },
      bytes(await png(10, 10)),
    );
    expect(image.response.status).toBe(415);
    expect(image.json.message).toBe(FINANCE_CORE_MESSAGES.invoicePdfBadType);

    const big = Buffer.concat([XML, Buffer.alloc(1024 * 1024 + 10, 0x20)]);
    const large = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'invoice_xml' },
      bytes(big),
    );
    expect(large.response.status).toBe(413);
    expect(large.json.message).toBe(FINANCE_CORE_MESSAGES.xmlTooLarge);
  });

  it('nota cancelada: 409 antes de ler o corpo', async () => {
    const invoice = await createFinanceInvoice({
      status: 'canceled',
      canceledAt: new Date(),
      cancelReason: 'Valor errado',
    });
    await signedOwner();
    const { stream, counter } = chunkedBody(2 * 1024 * 1024);
    const { response, json } = await upload(
      { alvo: 'finance_invoice', id: invoice.ulid, tipo: 'invoice_pdf' },
      stream,
    );
    expect(response.status).toBe(409);
    expect(json.message).toBe(FINANCE_CORE_MESSAGES.fileInvoiceCanceled);
    expect(counter.read).toBeLessThan(2 * 1024 * 1024);
  });
});

describe('entrega (GET /api/financeiro/arquivos/[ulid])', () => {
  async function uploadedBoleto() {
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    await signedOwner();
    const visible = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'boleto' },
      bytes(PDF),
      { filename: 'boleto janeiro.pdf' },
    );
    const hidden = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(await png(12, 12)),
    );
    resetFakeRequest();
    return {
      client,
      entry,
      visibleUlid: visible.json.data?.fileUlid ?? '',
      hiddenUlid: hidden.json.data?.fileUlid ?? '',
    };
  }

  it('owner baixa como anexo, private no-store e nosniff; HEAD sem corpo', async () => {
    const { visibleUlid } = await uploadedBoleto();
    await signedOwner();
    const response = await get(visibleUlid);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(Buffer.from(await response.arrayBuffer()).equals(PDF)).toBe(true);
    const head = await fileHead(
      new Request(`http://localhost:3000/api/financeiro/arquivos/${visibleUlid}`, {
        method: 'HEAD',
      }),
      { params: Promise.resolve({ ulid: visibleUlid }) },
    );
    expect(head.status).toBe(200);
  });

  it('sem sessão 401; client_admin só o visível; de outro cliente e viewer 403; ULID ruim ou sumido 404', async () => {
    const { client, visibleUlid, hiddenUlid } = await uploadedBoleto();
    expect((await get(visibleUlid)).status).toBe(401);

    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(portal.id);
    expect((await get(visibleUlid)).status).toBe(200);
    expect((await get(hiddenUlid)).status).toBe(403);

    resetFakeRequest();
    const stranger = await createUser({
      role: RoleName.ClientAdmin,
      clients: [await createClient()],
    });
    await signIn(stranger.id);
    expect((await get(visibleUlid)).status).toBe(403);

    resetFakeRequest();
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });
    await signIn(viewer.id);
    expect((await get(visibleUlid)).status).toBe(403);

    resetFakeRequest();
    await signedOwner();
    expect((await get('nao-e-ulid')).status).toBe(404);
    const row = await fileRow(visibleUlid);
    rmSync(path.join(storage.root(), row?.path ?? 'x'));
    expect((await get(visibleUlid)).status).toBe(404);
  });
});

describe('remover e mostrar ao cliente', () => {
  it('remover apaga a linha e o arquivo e grava file_removed', async () => {
    const entry = await createFinanceEntry();
    const owner = await signedOwner();
    const { json } = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(PDF),
    );
    const fileUlid = json.data?.fileUlid ?? '';
    const row = await fileRow(fileUlid);
    const absolute = path.join(storage.root(), row?.path ?? 'x');
    expect(await readFile(absolute)).toEqual(PDF);

    const result = await removeFinanceFile(await contextFor(owner), { fileUlid });
    expect(result.message).toBe(FINANCE_CORE_MESSAGES.fileRemoved);
    expect(await fileRow(fileUlid)).toBeUndefined();
    expect(existsSync(absolute)).toBe(false);
    expect((await eventsOf(entry.ulid)).map((event) => event.event)).toEqual([
      'file_added',
      'file_removed',
    ]);
  });

  it('gestor não remove (403); o a pagar não fica visível (422); o a receber alterna com evento', async () => {
    const client = await createClient();
    const entry = await createFinanceEntry({ clientId: client.id });
    const bill = await createFinanceEntry({ direction: 'payable' });
    const owner = await signedOwner();
    const receipt = await upload(
      { alvo: 'finance_entry', id: entry.ulid, tipo: 'receipt' },
      bytes(PDF),
    );
    const billFile = await upload(
      { alvo: 'finance_entry', id: bill.ulid, tipo: 'receipt' },
      bytes(PDF),
    );
    const ctx = await contextFor(owner);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const gestorCtx = await contextFor(gestor);
    const denied = await removeFinanceFile(gestorCtx, {
      fileUlid: receipt.json.data?.fileUlid,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect((denied as { status?: number } | null)?.status).toBe(403);

    const error = await expectRejects(
      setFinanceFileVisibility(ctx, {
        fileUlid: billFile.json.data?.fileUlid,
        visibleToClient: 'on',
      }),
      ValidationError,
    );
    expect(error.fieldErrors.visibleToClient).toEqual([
      FINANCE_CORE_MESSAGES.filePayableNotVisible,
    ]);

    const shown = await setFinanceFileVisibility(ctx, {
      fileUlid: receipt.json.data?.fileUlid,
      visibleToClient: 'on',
    });
    expect(shown.file.visibleToClient).toBe(true);
    expect(shown.message).toBe(FINANCE_CORE_MESSAGES.fileVisibilitySaved(true));
    const events = await eventsOf(entry.ulid);
    expect(events.map((event) => event.event)).toEqual(['file_added', 'updated']);
    expect(events[1]?.after).toMatchObject({ visibleToClient: true });
  });
});
