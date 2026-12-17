import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as logoRoute, POST as logoUpload } from '@/app/api/clientes/[ulid]/logo/route';
import { createSession, SESSION_COOKIE } from '@/server/auth/session';
import { getDb } from '@/server/db/client';
import { clients } from '@/server/db/schema';
import { resetEnvCache } from '@/server/lib/env';
import { ForbiddenError, ValidationError } from '@/server/lib/errors';
import { removeClientLogo, uploadClientLogo } from '@/server/modules/clients/actions/client-logo';
import { LOGO_MAX_INPUT_PIXELS } from '@/server/modules/clients/logo-image';
import { resolveStoragePath } from '@/server/modules/clients/logo-storage';
import { getClientDetail } from '@/server/modules/clients/queries';
import { getPortalClient } from '@/server/modules/shell/queries';
import { RoleName } from '@/shared/enums';
import { contextFor } from '../../helpers/auth';
import { resetDb } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { fakeRequest, resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

let storageRoot = '';

beforeAll(() => {
  storageRoot = mkdtempSync(path.join(tmpdir(), 'rj-logo-'));
  process.env.STORAGE_PATH = storageRoot;
  resetEnvCache();
});

afterAll(() => {
  rmSync(storageRoot, { recursive: true, force: true });
  delete process.env.STORAGE_PATH;
  resetEnvCache();
});

async function png(width = 800, height = 400): Promise<Blob> {
  const buffer = await sharp({
    create: { width, height, channels: 3, background: { r: 180, g: 83, b: 9 } },
  })
    .png()
    .toBuffer();
  return new Blob([new Uint8Array(buffer)], { type: 'image/png' });
}

async function fieldError(promise: Promise<unknown>): Promise<string | undefined> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors.logo?.[0];
}

async function signIn(userId: number) {
  const { token } = await createSession(userId, {});
  fakeRequest.cookies.set(SESSION_COOKIE, { name: SESSION_COOKIE, value: token, options: {} });
}

type UploadOptions = {
  body?: BodyInit;
  headers?: Record<string, string>;
  json?: boolean;
  origin?: string | null;
};

/** POST do envio da logo como o navegador manda (multipart, mesma origem). */
function post(ulid: string, options: UploadOptions = {}) {
  const headers = new Headers(options.headers);
  if (options.origin !== null) {
    headers.set('origin', options.origin ?? 'http://localhost:3000');
  }
  headers.set('accept', options.json === false ? 'text/html' : 'application/json');
  return logoUpload(
    new Request(`http://localhost:3000/api/clientes/${ulid}/logo`, {
      method: 'POST',
      headers,
      body: options.body ?? null,
      duplex: 'half',
    } as RequestInit),
    { params: Promise.resolve({ ulid }) },
  );
}

function multipart(file: Blob, name = 'logo.png'): FormData {
  const data = new FormData();
  data.set('logo', file, name);
  return data;
}

/** Corpo em partes, sem Content-Length, que conta quanto foi lido. */
function chunkedBody(totalBytes: number, chunkBytes = 64 * 1024) {
  const counter = { read: 0 };
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkBytes, totalBytes - sent);
      sent += size;
      counter.read = sent;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { stream, counter };
}

function get(ulid: string, headers: Record<string, string> = {}) {
  return logoRoute(new Request(`http://localhost:3000/api/clientes/${ulid}/logo`, { headers }), {
    params: Promise.resolve({ ulid }),
  });
}

describe('logo do cliente', () => {
  beforeEach(async () => {
    await resetDb();
    resetFakeRequest();
  });

  it('gestor envia PNG: vira WebP de até 512 px fora da pasta pública; trocar apaga a anterior', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const ctx = await contextFor(gestor);

    const first = await uploadClientLogo(ctx, client.ulid, await png());
    expect(first.message).toBe(
      'Logo salva. Ela aparece no portal do cliente a partir da próxima página aberta.',
    );
    expect(first.logoPath).toMatch(
      new RegExp(`^clients/${client.id}/logo-[0-9A-HJKMNP-TV-Z]{26}\\.webp$`),
    );
    const absolute = path.join(storageRoot, first.logoPath);
    const meta = await sharp(await readFile(absolute)).metadata();
    expect(meta).toMatchObject({ format: 'webp', width: 512, height: 256 });

    const second = await uploadClientLogo(ctx, client.ulid, await png(100, 100));
    expect(existsSync(absolute)).toBe(false);
    const [row] = await getDb().select().from(clients).where(eq(clients.id, client.id));
    expect(row?.logoPath).toBe(second.logoPath);
    // Imagem pequena não é ampliada.
    expect((await sharp(path.join(storageRoot, second.logoPath)).metadata()).width).toBe(100);

    const detail = await getClientDetail(ctx, client.ulid);
    expect(detail.logoUrl).toBe(
      `/api/clientes/${client.ulid}/logo?v=${encodeURIComponent(second.logoPath.split('/').pop() ?? '')}`,
    );
  });

  it('recusa arquivo ausente, grande demais, de outro tipo (pela assinatura) ou ilegível', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);

    expect(await fieldError(uploadClientLogo(ctx, client.ulid, null))).toBe(
      'Escolha um arquivo de imagem (PNG, JPEG ou WebP) para a logo.',
    );
    expect(await fieldError(uploadClientLogo(ctx, client.ulid, new Blob([])))).toBe(
      'Escolha um arquivo de imagem (PNG, JPEG ou WebP) para a logo.',
    );
    const big = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'image/png' });
    expect(await fieldError(uploadClientLogo(ctx, client.ulid, big))).toBe(
      'A logo pode ter no máximo 2 MB. Reduza a imagem e envie de novo.',
    );
    // Texto com o tipo "image/png" declarado: a assinatura manda.
    const fake = new Blob(['<svg onload="alert(1)"></svg>'], { type: 'image/png' });
    expect(await fieldError(uploadClientLogo(ctx, client.ulid, fake))).toBe(
      'Tipo de arquivo não aceito para a logo. Envie uma imagem PNG, JPEG ou WebP.',
    );
    const gif = await sharp({
      create: { width: 10, height: 10, channels: 3, background: '#000' },
    })
      .gif()
      .toBuffer();
    expect(
      await fieldError(uploadClientLogo(ctx, client.ulid, new Blob([new Uint8Array(gif)]))),
    ).toBe('Tipo de arquivo não aceito para a logo. Envie uma imagem PNG, JPEG ou WebP.');
    // Cabeçalho de PNG com o resto corrompido.
    const real = new Uint8Array(await (await png()).arrayBuffer());
    const broken = new Blob([real.slice(0, 64)]);
    expect(await fieldError(uploadClientLogo(ctx, client.ulid, broken))).toBe(
      'Não foi possível ler esta imagem. Confira se o arquivo abre no computador e envie de novo.',
    );

    const [row] = await getDb().select().from(clients).where(eq(clients.id, client.id));
    expect(row?.logoPath).toBeNull();
  });

  it('criador e gestor de outro cliente recebem 403 ao enviar ou remover', async () => {
    const client = await createClient();
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const gestorAlheio = await createUser({ role: RoleName.Gestor });
    for (const user of [criador, gestorAlheio]) {
      const ctx = await contextFor(user);
      await expect(uploadClientLogo(ctx, client.ulid, await png())).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(removeClientLogo(ctx, client.ulid)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it('rota: 200 com WebP e cabeçalhos para quem vê o cliente; 401 sem sessão; 403 para outro cliente; 404 sem logo', async () => {
    const acme = await createClient({ name: 'Acme' });
    const bonsai = await createClient({ name: 'Bonsai' });
    const owner = await createUser({ role: RoleName.Owner });
    const { logoPath } = await uploadClientLogo(await contextFor(owner), acme.ulid, await png());

    // Sem sessão.
    expect((await get(acme.ulid)).status).toBe(401);

    // Aprovador da Acme (portal) vê a logo do próprio cliente.
    const acmeAdmin = await createUser({ role: RoleName.ClientAdmin, clients: [acme] });
    await signIn(acmeAdmin.id);
    const ok = await get(acme.ulid);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/webp');
    expect(ok.headers.get('cache-control')).toBe('private, no-cache');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await ok.arrayBuffer())).toEqual(
      await readFile(path.join(storageRoot, logoPath)),
    );
    // Revalidação (revisão E3): a mesma ETag → 304 sem corpo; sem sessão → 401, não a cópia.
    const etag = ok.headers.get('etag') ?? '';
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    const same = await get(acme.ulid, { 'if-none-match': etag });
    expect(same.status).toBe(304);
    expect(same.headers.get('cache-control')).toBe('private, no-cache');
    expect((await same.arrayBuffer()).byteLength).toBe(0);
    expect((await get(acme.ulid, { 'if-none-match': '"outra"' })).status).toBe(200);
    // Portal liga a logo no cabeçalho.
    expect((await getPortalClient(acmeAdmin.id))?.logoUrl).toContain(
      `/api/clientes/${acme.ulid}/logo`,
    );

    // Cliente alheio: 403 (por ULID direto), mesmo sem logo.
    expect((await get(bonsai.ulid)).status).toBe(403);

    // Saiu: a revalidação do navegador (com a ETag) não passa sem sessão.
    resetFakeRequest();
    expect((await get(acme.ulid, { 'if-none-match': etag })).status).toBe(401);

    // Owner: Bonsai sem logo → 404; ULID inválido → 404.
    await signIn(owner.id);
    expect((await get(bonsai.ulid)).status).toBe(404);
    expect((await get('nao-existe')).status).toBe(404);

    // Arquivo sumiu do disco → 404.
    await rm(path.join(storageRoot, logoPath));
    expect((await get(acme.ulid)).status).toBe(404);
  });

  it('envio pela rota (POST): grava, responde JSON e confere origem, sessão e permissão', async () => {
    const acme = await createClient({ name: 'Acme' });
    const bonsai = await createClient({ name: 'Bonsai' });
    const gestor = await createUser({ role: RoleName.Gestor, clients: [acme] });

    // Sem sessão: 401 com mensagem (o fetch não segue para a tela de login).
    const anonymous = await post(acme.ulid, { body: multipart(await png()) });
    expect(anonymous.status).toBe(401);
    expect(await anonymous.json()).toMatchObject({
      ok: false,
      message: 'Sua sessão terminou. Entre de novo e envie a logo outra vez.',
    });

    await signIn(gestor.id);
    // Outra origem (CSRF): 403 sem gravar.
    const cross = await post(acme.ulid, {
      body: multipart(await png()),
      origin: 'https://evil.test',
    });
    expect(cross.status).toBe(403);
    expect((await cross.json()).message).toContain('não veio de uma página do próprio sistema');

    const ok = await post(acme.ulid, { body: multipart(await png()) });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({
      ok: true,
      message: 'Logo salva. Ela aparece no portal do cliente a partir da próxima página aberta.',
    });
    const [row] = await getDb().select().from(clients).where(eq(clients.id, acme.id));
    expect(row?.logoPath).toMatch(/^clients\/\d+\/logo-[0-9A-HJKMNP-TV-Z]{26}\.webp$/);

    // Cliente alheio: 403 pela policy; tipo errado: 422 no campo.
    expect((await post(bonsai.ulid, { body: multipart(await png()) })).status).toBe(403);
    const wrong = await post(acme.ulid, {
      body: multipart(new Blob(['<svg></svg>'], { type: 'image/png' })),
    });
    expect(wrong.status).toBe(422);
    expect((await wrong.json()).errors).toEqual({
      logo: ['Tipo de arquivo não aceito para a logo. Envie uma imagem PNG, JPEG ou WebP.'],
    });
    // Corpo que não é formulário.
    const notForm = await post(acme.ulid, {
      body: 'logo=1',
      headers: { 'content-type': 'text/plain' },
    });
    expect(notForm.status).toBe(422);
  });

  it('arquivo acima do teto: 413 com a mensagem do campo, sem ler o resto (CLIENTES-186, logo > 3 MB)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const tooLarge = {
      ok: false,
      message: 'A logo pode ter no máximo 2 MB. Reduza a imagem e envie de novo.',
      errors: { logo: ['A logo pode ter no máximo 2 MB. Reduza a imagem e envie de novo.'] },
      status: 413,
    };

    // Foto de celular (~9 MB) com Content-Length: recusada antes de ler.
    const photo = new Blob([new Uint8Array(9 * 1024 * 1024)], { type: 'image/png' });
    const declared = await post(client.ulid, { body: multipart(photo) });
    expect(declared.status).toBe(413);
    expect(await declared.json()).toEqual(tooLarge);

    // Envio em partes (sem Content-Length): para de ler logo depois do teto.
    const { stream, counter } = chunkedBody(9 * 1024 * 1024);
    const chunked = await post(client.ulid, {
      body: stream,
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
    });
    expect(chunked.status).toBe(413);
    expect(await chunked.json()).toEqual(tooLarge);
    expect(counter.read).toBeLessThan(3 * 1024 * 1024);

    // Arquivo de 2 MB + 1 byte (corpo abaixo do teto do corpo): o caso de uso recusa.
    const justOver = new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'image/png' });
    const over = await post(client.ulid, { body: multipart(justOver) });
    expect(over.status).toBe(422);
    expect((await over.json()).errors).toEqual(tooLarge.errors);

    const [row] = await getDb().select().from(clients).where(eq(clients.id, client.id));
    expect(row?.logoPath).toBeNull();
  });

  it('sem JavaScript (envio nativo do formulário): 303 de volta à edição com aviso ou erro por chave', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const edit = `/painel/clientes/${client.ulid}/editar`;

    const anonymous = await post(client.ulid, { body: multipart(await png()), json: false });
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get('location')).toBe('/entrar');

    await signIn(owner.id);
    const ok = await post(client.ulid, { body: multipart(await png()), json: false });
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe(`${edit}?aviso=logo-salva`);

    const big = new Blob([new Uint8Array(9 * 1024 * 1024)], { type: 'image/png' });
    const refused = await post(client.ulid, { body: multipart(big), json: false });
    expect(refused.headers.get('location')).toBe(`${edit}?erro=logo-recusada`);

    const gestor = await createUser({ role: RoleName.Gestor, clients: [other] });
    resetFakeRequest();
    await signIn(gestor.id);
    const forbidden = await post(client.ulid, { body: multipart(await png()), json: false });
    expect(forbidden.headers.get('location')).toBe(`${edit}?erro=logo-falhou`);
  });

  it('trava de caminho do disco: recusa sair de STORAGE_PATH (relativo, absoluto e pasta irmã)', () => {
    expect(resolveStoragePath('clients/1/logo-x.webp')).toBe(
      path.join(storageRoot, 'clients/1/logo-x.webp'),
    );
    const sibling = `../${path.basename(storageRoot)}-evil/x`;
    for (const outside of ['../x', '../../etc/passwd', '/etc/passwd', sibling, 'clients/../../x']) {
      expect(() => resolveStoragePath(outside)).toThrow('Caminho de arquivo fora de STORAGE_PATH.');
    }
  });

  it('imagem acima do teto de pixels é recusada sem decodificar (poucos bytes, muitos pixels)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    // 8000 × 8000 = 64 milhões de pixels (> 50 milhões), PNG de poucos KB.
    expect(8000 * 8000).toBeGreaterThan(LOGO_MAX_INPUT_PIXELS);
    const huge = await sharp({
      create: { width: 8000, height: 8000, channels: 3, background: '#fff' },
      limitInputPixels: false,
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(huge.byteLength).toBeLessThan(2 * 1024 * 1024);
    expect(
      await fieldError(
        uploadClientLogo(await contextFor(owner), client.ulid, new Blob([new Uint8Array(huge)])),
      ),
    ).toBe(
      'Não foi possível ler esta imagem. Confira se o arquivo abre no computador e envie de novo.',
    );
  });

  it('remover a logo limpa logo_path, apaga o arquivo e a rota passa a responder 404', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { logoPath } = await uploadClientLogo(ctx, client.ulid, await png());
    const result = await removeClientLogo(ctx, client.ulid);
    expect(result.message).toBe('Logo removida. O portal volta a mostrar a inicial do cliente.');
    expect(existsSync(path.join(storageRoot, logoPath))).toBe(false);
    const [row] = await getDb().select().from(clients).where(eq(clients.id, client.id));
    expect(row?.logoPath).toBeNull();
    await signIn(owner.id);
    expect((await get(client.ulid)).status).toBe(404);
  });
});
