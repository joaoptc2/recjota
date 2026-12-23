import { createHash } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as uploadGet, POST as uploadRoute } from '@/app/api/anexos/enviar/route';
import { GET as attachmentGet } from '@/app/api/comercial/aceites/[ulid]/anexo/route';
import { config as proxyConfig } from '@/proxy';
import { findAttachmentUpload } from '@/server/lib/attachments';
import {
  QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES,
  QUOTE_ACCEPTANCE_NOT_WAITING,
  quoteAcceptanceAttachmentTarget,
} from '@/server/modules/commercial/attachments';
import { RoleName } from '@/shared/enums';
import { COMMERCIAL_MESSAGES } from '@/shared/rules/commercial/messages';
import {
  createLead,
  createQuote,
  createQuoteAcceptance,
  createSentQuote,
} from '../../helpers/commercial';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { chunkedBody, png, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-anexos-');

/** PDF mínimo (o `file-type` reconhece pelo `%PDF`). */
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

interface UploadJson {
  ok: boolean;
  message: string;
  status?: number;
  data?: { uploadUlid: string; kind: string; size: number };
}

async function upload(
  params: Record<string, string>,
  body: BodyInit | null,
  options: { origin?: string | null; contentLength?: string; contentType?: string } = {},
) {
  const headers = new Headers({ accept: 'application/json' });
  if (options.origin !== null) headers.set('origin', options.origin ?? 'http://localhost:3000');
  headers.set('x-filename', encodeURIComponent('print-da-conversa.png'));
  headers.set('content-type', options.contentType ?? 'application/octet-stream');
  if (options.contentLength !== undefined) headers.set('content-length', options.contentLength);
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

function temporaryFiles(): string[] {
  const dir = path.join(storage.root(), 'tmp');
  return existsSync(dir) ? readdirSync(dir) : [];
}

function filesUnder(relative: string): string[] {
  const dir = path.join(storage.root(), relative);
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** Os ids recomeçam a cada teste (TRUNCATE … RESTART IDENTITY): as pastas também. */
function clearStoredAttachments(): void {
  for (const dir of ['clients', 'agencia', 'tmp']) {
    rmSync(path.join(storage.root(), dir), { recursive: true, force: true });
  }
}

describe('envio de anexo (POST /api/anexos/enviar, alvo quote_acceptance)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    clearStoredAttachments();
    resetFakeRequest();
  });

  it('fica fora do matcher do proxy (o corpo não passa pela memória do proxy)', () => {
    const source = proxyConfig.matcher[0]?.source ?? '';
    expect(new RegExp(`^${source}$`).test('/api/anexos/enviar')).toBe(false);
    expect(new RegExp(`^${source}$`).test('/api/comercial/aceites/x/anexo')).toBe(true);
  });

  it('owner anexa o print de um orçamento de cliente: guarda em clients/<id>/comercial/anexos e devolve só o ULID', async () => {
    const client = await createClient();
    const { quote } = await createSentQuote({ clientId: client.id });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const image = await png(320, 240);

    const { response, json } = await upload(
      { alvo: 'quote_acceptance', id: quote.ulid },
      bytes(image),
      { contentType: 'image/png' },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(json.ok).toBe(true);
    expect(json.message).toBe('Arquivo recebido.');
    const uploadUlid = json.data?.uploadUlid ?? '';
    expect(uploadUlid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(json.data?.kind).toBe('png');
    expect(JSON.stringify(json)).not.toContain('clients/');

    const directory = `clients/${client.id}/comercial/anexos`;
    expect(filesUnder(directory)).toEqual([`${uploadUlid}.png`]);
    const found = await findAttachmentUpload(
      quoteAcceptanceAttachmentTarget,
      directory,
      uploadUlid,
    );
    expect(found).toEqual({
      relativePath: `${directory}/${uploadUlid}.png`,
      kind: 'png',
      size: image.length,
      sha256: createHash('sha256').update(image).digest('hex'),
    });
    expect(await findAttachmentUpload(quoteAcceptanceAttachmentTarget, directory, 'x')).toBeNull();
    expect(temporaryFiles()).toEqual([]);
  });

  it('orçamento de contato (ainda não cliente): PDF vai para agencia/contatos/<leadUlid>/anexos', async () => {
    const lead = await createLead();
    const { quote } = await createSentQuote({ leadId: lead.id });
    const admin = await createUser({ role: RoleName.Admin });
    await signIn(admin.id);

    const { response, json } = await upload(
      { alvo: 'quote_acceptance', id: quote.ulid },
      bytes(PDF),
    );

    expect(response.status).toBe(200);
    expect(json.data?.kind).toBe('pdf');
    const stored = path.join(
      storage.root(),
      `agencia/contatos/${lead.ulid}/anexos/${json.data?.uploadUlid}.pdf`,
    );
    expect(await readFile(stored)).toEqual(PDF);
  });

  it('autoriza antes de ler o corpo: sem sessão 401, outra origem 403, gestor 403 pela policy, sem ler o arquivo', async () => {
    const client = await createClient();
    const { quote } = await createSentQuote({ clientId: client.id });
    const total = 4 * 1024 * 1024;

    const anonymous = chunkedBody(total);
    const first = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, anonymous.stream);
    expect(first.response.status).toBe(401);
    expect(first.json.message).toBe(
      'Sua sessão terminou. Entre de novo e envie o arquivo outra vez.',
    );
    expect(anonymous.counter.read).toBeLessThan(total);

    // Gestor com acesso ao cliente: o aceite informado é só de owner e admin (C-D12).
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const denied = chunkedBody(total);
    const second = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, denied.stream);
    expect(second.response.status).toBe(403);
    expect(denied.counter.read).toBeLessThan(total);

    resetFakeRequest();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const crossSite = chunkedBody(total);
    const third = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, crossSite.stream, {
      origin: 'https://evil.example',
    });
    expect(third.response.status).toBe(403);
    expect(crossSite.counter.read).toBeLessThan(total);

    expect(filesUnder(`clients/${client.id}/comercial/anexos`)).toEqual([]);
    expect(temporaryFiles()).toEqual([]);
  });

  it('alvo desconhecido 404, orçamento inexistente 404, rascunho 409 — tudo antes de ler o corpo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const draft = await createQuote();
    const total = 2 * 1024 * 1024;

    const unknown = chunkedBody(total);
    // `finance_entry` e `finance_invoice` existem desde o F4-4: o alvo desconhecido é outro nome.
    const a = await upload({ alvo: 'alvo_inexistente', id: draft.ulid }, unknown.stream);
    expect(a.response.status).toBe(404);
    expect(unknown.counter.read).toBeLessThan(total);

    const prototype = await upload({ alvo: '__proto__', id: draft.ulid }, bytes(PDF));
    expect(prototype.response.status).toBe(404);

    const missing = await upload(
      { alvo: 'quote_acceptance', id: '01HZZZZZZZZZZZZZZZZZZZZZZZ' },
      bytes(PDF),
    );
    expect(missing.response.status).toBe(404);

    const notSent = chunkedBody(total);
    const c = await upload({ alvo: 'quote_acceptance', id: draft.ulid }, notSent.stream);
    expect(c.response.status).toBe(409);
    expect(c.json.message).toBe(QUOTE_ACCEPTANCE_NOT_WAITING);
    expect(notSent.counter.read).toBeLessThan(total);
  });

  it('Content-Length acima de 10 MB: 413 com o texto do comercial, sem ler o corpo', async () => {
    const { quote } = await createSentQuote();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { stream, counter } = chunkedBody(8 * 1024 * 1024);

    const { response, json } = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, stream, {
      contentLength: String(QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES + 1),
    });

    expect(response.status).toBe(413);
    expect(json.message).toBe(COMMERCIAL_MESSAGES.reported.attachmentTooLarge);
    expect(counter.read).toBeLessThan(1024 * 1024);
    expect(temporaryFiles()).toEqual([]);
  });

  it('sem Content-Length, o stream é cortado no teto: 413 e nenhum parcial fica', async () => {
    const { quote } = await createSentQuote();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { stream, counter } = chunkedBody(3 * QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES, 256 * 1024);

    const { response } = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, stream);

    expect(response.status).toBe(413);
    expect(counter.read).toBeLessThan(2 * QUOTE_ACCEPTANCE_ATTACHMENT_MAX_BYTES);
    expect(temporaryFiles()).toEqual([]);
  });

  it('MIME falso (texto com Content-Type image/png e nome .png) e GIF fora da lista: 415 e o temporário some', async () => {
    const client = await createClient();
    const { quote } = await createSentQuote({ clientId: client.id });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const fake = await upload(
      { alvo: 'quote_acceptance', id: quote.ulid },
      bytes(Buffer.from('<?xml version="1.0"?><nota>não é imagem</nota>')),
      { contentType: 'image/png' },
    );
    expect(fake.response.status).toBe(415);
    expect(fake.json.message).toBe(COMMERCIAL_MESSAGES.reported.attachmentType);

    const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const other = await upload({ alvo: 'quote_acceptance', id: quote.ulid }, bytes(gif));
    expect(other.response.status).toBe(415);

    expect(filesUnder(`clients/${client.id}/comercial/anexos`)).toEqual([]);
    expect(temporaryFiles()).toEqual([]);
  });

  it('GET no caminho do envio: 405 com Allow: POST', async () => {
    const response = await uploadGet(new Request('http://localhost:3000/api/anexos/enviar'));
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});

describe('entrega do anexo (GET /api/comercial/aceites/[ulid]/anexo)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    clearStoredAttachments();
    resetFakeRequest();
  });

  async function reportedAcceptance() {
    const client = await createClient();
    const sent = await createSentQuote({ clientId: client.id, numberYear: 2026, numberSeq: 113 });
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { json } = await upload({ alvo: 'quote_acceptance', id: sent.quote.ulid }, bytes(PDF));
    const relative = `clients/${client.id}/comercial/anexos/${json.data?.uploadUlid}.pdf`;
    const acceptance = await createQuoteAcceptance({
      quote: sent.quote,
      version: sent.version,
      columns: {
        channel: 'agency_reported',
        signerDocument: null,
        signerDocumentKind: null,
        reportedChannel: 'whatsapp',
        reportedBy: owner.id,
        reportedEvidencePath: relative,
        reportedEvidenceSha256: createHash('sha256').update(PDF).digest('hex'),
      },
    });
    resetFakeRequest();
    return { client, acceptance, owner };
  }

  function get(ulid: string) {
    return attachmentGet(new Request(`http://localhost:3000/api/comercial/aceites/${ulid}/anexo`), {
      params: Promise.resolve({ ulid }),
    });
  }

  it('owner baixa como anexo, com nosniff e private no-store', async () => {
    const { acceptance, owner } = await reportedAcceptance();
    await signIn(owner.id);

    const response = await get(acceptance.ulid);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-disposition')).toContain('attachment;');
    expect(response.headers.get('content-disposition')).toContain('aceite-2026-113.pdf');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PDF);
  });

  it('sem sessão 401; gestor de outro cliente e usuário do portal 403; ULID ruim ou sem anexo 404', async () => {
    const { client, acceptance } = await reportedAcceptance();

    expect((await get(acceptance.ulid)).status).toBe(401);

    const outsider = await createUser({ role: RoleName.Gestor, clients: [await createClient()] });
    await signIn(outsider.id);
    expect((await get(acceptance.ulid)).status).toBe(403);

    resetFakeRequest();
    const portal = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await signIn(portal.id);
    expect((await get(acceptance.ulid)).status).toBe(403);

    resetFakeRequest();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    expect((await get(acceptance.ulid)).status).toBe(200);
    expect((await get('nao-e-ulid')).status).toBe(404);

    const linkAcceptanceQuote = await createSentQuote({ clientId: client.id });
    const viaLink = await createQuoteAcceptance({
      quote: linkAcceptanceQuote.quote,
      version: linkAcceptanceQuote.version,
    });
    expect((await get(viaLink.ulid)).status).toBe(404);
  });
});
