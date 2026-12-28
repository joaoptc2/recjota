import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { getDb, getPool } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { getQueue, JobName, jobIdFor, QueueName } from '@/server/jobs/queues';
import { UNEXPECTED_ERROR_MESSAGE } from '@/server/lib/action-result';
import { NotFoundError, PayloadTooLargeError } from '@/server/lib/errors';
import { logger } from '@/server/lib/logger';
import { createMediaFolder } from '@/server/modules/media/actions/folders';
import { getMediaLibrary } from '@/server/modules/media/queries';
import { receiveToTemporary } from '@/server/modules/media/upload-stream';
import { getStorage } from '@/server/storage';
import { ClientStatus, MediaProcessingStatus, RoleName } from '@/shared/enums';
import { MEDIA_MAX_UPLOAD_BYTES } from '@/shared/rules/media';
import { contextFor } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createMediaAsset, createUser } from '../../helpers/factories';
import {
  chunkedBody,
  gif,
  jpeg,
  jpegWithOrientation,
  makeVideo,
  png,
  requireFfmpeg,
  setupTemporaryStorage,
  signIn,
  skipVideoTests,
  webp,
} from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-upload-');
const scratch = mkdtempSync(path.join(tmpdir(), 'rj-upload-src-'));

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

type UploadOptions = {
  filename?: string | null;
  folder?: string | null;
  origin?: string | null;
  contentLength?: string;
  contentType?: string;
};

interface UploadJson {
  ok: boolean;
  message: string;
  status?: number;
  errors?: Record<string, string[]>;
  data?: { ulid: string; filename: string; duplicate: boolean };
}

/** POST do envio como o navegador manda: corpo cru, nome em X-Filename, mesma origem. */
async function upload(clientUlid: string, body: BodyInit | null, options: UploadOptions = {}) {
  const params = new URLSearchParams({ cliente: clientUlid });
  if (options.folder) params.set('pasta', options.folder);
  const headers = new Headers({ accept: 'application/json' });
  if (options.origin !== null) headers.set('origin', options.origin ?? 'http://localhost:3000');
  if (options.filename !== null) {
    headers.set('x-filename', encodeURIComponent(options.filename ?? 'foto-do-cliente.jpg'));
  }
  headers.set('content-type', options.contentType ?? 'application/octet-stream');
  if (options.contentLength !== undefined) headers.set('content-length', options.contentLength);
  const response = await uploadRoute(
    new Request(`http://localhost:3000/api/midia/enviar?${params.toString()}`, {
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

async function assetRow(ulid: string) {
  const [row] = await getDb().select().from(mediaAssets).where(eq(mediaAssets.ulid, ulid));
  if (row === undefined) throw new Error('mídia não gravada');
  return row;
}

function temporaryFiles(): string[] {
  const dir = path.join(storage.root(), 'tmp');
  return existsSync(dir) ? readdirSync(dir) : [];
}

async function assetCount(): Promise<number> {
  return (await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).length;
}

describe('envio para a biblioteca (POST /api/midia/enviar)', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  it('JPEG 1080×1350: grava original fora da pasta pública, MIME real, dimensões, checksum e enfileira a miniatura (MIDIA-276)', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    await signIn(gestor.id);
    const content = await jpeg(1080, 1350);

    const { response, json } = await upload(client.ulid, bytes(content));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(json).toMatchObject({
      ok: true,
      message: 'Entrou na biblioteca. A miniatura aparece em instantes.',
      data: { filename: 'foto-do-cliente.jpg', duplicate: false },
    });
    const asset = await assetRow(json.data?.ulid ?? '');
    expect(asset).toMatchObject({
      clientId: client.id,
      uploadedBy: gestor.id,
      folderId: null,
      source: 'upload',
      filename: 'foto-do-cliente.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: content.byteLength,
      width: 1080,
      height: 1350,
      durationMs: null,
      checksum: createHash('sha256').update(content).digest('hex'),
      processingStatus: MediaProcessingStatus.Pending,
      localThumbPath: null,
      localPreviewPath: null,
    });
    // clients/<id>/midia/<ulid do asset>-<nome-seguro>-<8>.jpg (MIDIA-022, MIDIA-023, MIDIA-392)
    expect(asset.localPath).toMatch(
      new RegExp(`^clients/${client.id}/midia/${asset.ulid}-foto-do-cliente-[A-Za-z0-9]{8}\\.jpg$`),
    );
    expect(asset.localPath).not.toContain('public');
    const stored = await readFile(path.join(storage.root(), asset.localPath ?? ''));
    expect(stored.equals(content)).toBe(true);
    expect(temporaryFiles()).toEqual([]);

    const job = await getQueue(QueueName.Default).getJob(
      jobIdFor(JobName.GenerateMediaDerivatives, asset.id),
    );
    expect(job?.name).toBe(JobName.GenerateMediaDerivatives);
    expect(job?.data).toEqual({ assetId: asset.id });
  });

  it('arquivo idêntico com outro nome devolve o existente, sem gravar de novo (MIDIA-021, MIDIA-277)', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const content = await png();

    const first = await upload(client.ulid, bytes(content), { filename: 'original.png' });
    const again = await upload(client.ulid, bytes(content), { filename: 'outro-nome.png' });

    expect(again.response.status).toBe(200);
    expect(again.json).toMatchObject({
      ok: true,
      message:
        'Já estava na biblioteca como "original.png" (arquivo idêntico); nada foi enviado de novo.',
      data: { ulid: first.json.data?.ulid, filename: 'original.png', duplicate: true },
    });
    expect(await assetCount()).toBe(1);
    const stored = readdirSync(path.join(storage.root(), `clients/${client.id}/midia`));
    expect(stored.filter((name) => name.includes('outro-nome'))).toEqual([]);
    expect(stored.filter((name) => name.startsWith(first.json.data?.ulid ?? '-'))).toHaveLength(1);
    expect(temporaryFiles()).toEqual([]);

    // A busca é por cliente: o mesmo arquivo em outro cliente vira outra mídia.
    const elsewhere = await upload(other.ulid, bytes(content), { filename: 'original.png' });
    expect(elsewhere.json.data?.duplicate).toBe(false);
    expect(await assetCount()).toBe(2);
  });

  it('mídia excluída não conta como duplicata: reenviar cria outra (MIDIA-243)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const content = await png();
    await createMediaAsset({
      clientId: client.id,
      checksum: createHash('sha256').update(content).digest('hex'),
      deletedAt: new Date(),
    });

    const { json } = await upload(client.ulid, bytes(content), { filename: 'de-novo.png' });

    expect(json.data?.duplicate).toBe(false);
    expect(await assetCount()).toBe(2);
  });

  it('dois envios simultâneos do mesmo arquivo criam uma mídia só (MIDIA-399)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const content = await jpeg(640, 800);

    const results = await Promise.all([
      upload(client.ulid, bytes(content), { filename: 'aba-1.jpg' }),
      upload(client.ulid, bytes(content), { filename: 'aba-2.jpg' }),
      upload(client.ulid, bytes(content), { filename: 'aba-3.jpg' }),
    ]);

    expect(results.map((result) => result.json.ok)).toEqual([true, true, true]);
    expect(results.filter((result) => result.json.data?.duplicate === false)).toHaveLength(1);
    expect(new Set(results.map((result) => result.json.data?.ulid)).size).toBe(1);
    expect(await assetCount()).toBe(1);
  });

  it('tipo não aceito é recusado pelo conteúdo, não pelo nome nem pelo tipo do navegador (MIDIA-124, MIDIA-278, MIDIA-279, MIDIA-406)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const text = await upload(client.ulid, new TextEncoder().encode('isto não é imagem'), {
      filename: 'contrato.txt',
      contentType: 'text/plain',
    });
    // Texto chamado .jpg, com o tipo do navegador dizendo image/jpeg.
    const lying = await upload(client.ulid, new TextEncoder().encode('<?php echo "oi";'), {
      filename: 'imagem.jpg',
      contentType: 'image/jpeg',
    });
    const pdf = await upload(client.ulid, new TextEncoder().encode('%PDF-1.4\n%âãÏÓ\n1 0 obj\n'), {
      filename: 'foto.jpg',
    });

    for (const { response, json } of [text, lying]) {
      expect(response.status).toBe(422);
      expect(json.errors?.arquivo).toEqual([
        'Tipo de arquivo não aceito (desconhecido). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
      ]);
      // A tela do envio não tem campos: a mensagem é a do arquivo, não a genérica.
      expect(json.message).toBe(
        'Tipo de arquivo não aceito (desconhecido). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
      );
    }
    expect(pdf.json.errors?.arquivo).toEqual([
      'Tipo de arquivo não aceito (application/pdf). Envie JPEG, PNG, WebP, GIF, MP4 ou MOV.',
    ]);
    expect(await assetCount()).toBe(0);
    expect(temporaryFiles()).toEqual([]);
  });

  it('aceita JPEG, PNG, WebP e GIF; a extensão no disco vem do MIME real, não do nome (MIDIA-018, MIDIA-345)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const cases: Array<[Buffer, string, string, string]> = [
      [await png(), 'foto.php', 'image/png', 'png'],
      [await webp(), 'arte.jpg', 'image/webp', 'webp'],
      [await gif(), 'animacao', 'image/gif', 'gif'],
    ];
    for (const [content, filename, mime, extension] of cases) {
      const { json } = await upload(client.ulid, bytes(content), { filename });
      expect(json.ok, filename).toBe(true);
      const asset = await assetRow(json.data?.ulid ?? '');
      expect(asset.mimeType).toBe(mime);
      expect(asset.filename).toBe(filename);
      expect(asset.localPath).toMatch(new RegExp(`\\.${extension}$`));
      expect(asset.localPath).not.toMatch(/\.php$/);
    }
  });

  it('nome original com acento fica como veio; no disco vira ASCII, slug e até 60 caracteres (MIDIA-022, MIDIA-274)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const accented = await upload(client.ulid, bytes(await png()), {
      filename: 'Café & Ação (final).png',
    });
    const longName = `${'a'.repeat(80)}.png`;
    const long = await upload(client.ulid, bytes(await png()), { filename: longName });
    const symbols = await upload(client.ulid, bytes(await png()), { filename: '###.png' });

    const first = await assetRow(accented.json.data?.ulid ?? '');
    expect(first.filename).toBe('Café & Ação (final).png');
    expect(path.basename(first.localPath ?? '')).toMatch(
      new RegExp(`^${first.ulid}-cafe-acao-final-[A-Za-z0-9]{8}\\.png$`),
    );
    const second = await assetRow(long.json.data?.ulid ?? '');
    expect(path.basename(second.localPath ?? '')).toMatch(
      new RegExp(`^${second.ulid}-a{60}-[A-Za-z0-9]{8}\\.png$`),
    );
    const third = await assetRow(symbols.json.data?.ulid ?? '');
    expect(path.basename(third.localPath ?? '')).toMatch(
      new RegExp(`^${third.ulid}-arquivo-[A-Za-z0-9]{8}\\.png$`),
    );
  });

  it('nome com mais de 255 caracteres é recusado antes de ler o arquivo (MIDIA-401)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { stream, counter } = chunkedBody(1024 * 1024);

    const { response, json } = await upload(client.ulid, stream, {
      filename: `${'n'.repeat(256)}.jpg`,
    });

    expect(response.status).toBe(422);
    expect(json.errors?.arquivo).toEqual([
      'O nome do arquivo tem mais de 255 caracteres. Renomeie o arquivo com um nome mais curto e envie de novo.',
    ]);
    expect(counter.read).toBeLessThan(1024 * 1024);
  });

  it('foto de celular com EXIF Orientation 6 grava as dimensões como ela aparece, em pé (decisão de MIDIA-346)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const { json } = await upload(client.ulid, bytes(await jpegWithOrientation(400, 300, 6)));

    const asset = await assetRow(json.data?.ulid ?? '');
    expect([asset.width, asset.height]).toEqual([300, 400]);
  });

  it('imagem com pixels demais é recusada com mensagem, sem criar registro (MIDIA-402)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const { response, json } = await upload(client.ulid, bytes(hugePngHeader(20_000, 20_000)), {
      filename: 'panorama.png',
    });

    expect(response.status).toBe(422);
    expect(json.errors?.arquivo).toEqual([
      'A imagem tem pixels demais para o sistema processar (acima de 120 megapixels). Reduza a resolução da foto e envie de novo.',
    ]);
    expect(await assetCount()).toBe(0);
    expect(temporaryFiles()).toEqual([]);
  });

  it('Content-Length acima de 100 MB: 413 sem ler o corpo', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const { stream, counter } = chunkedBody(8 * 1024 * 1024);

    const { response, json } = await upload(client.ulid, stream, {
      contentLength: String(MEDIA_MAX_UPLOAD_BYTES + 1),
    });

    expect(response.status).toBe(413);
    expect(json.errors?.arquivo).toEqual([
      'O arquivo passa de 100 MB, o máximo aceito. Reduza o arquivo (ou exporte o vídeo com menos qualidade) e envie de novo.',
    ]);
    expect(counter.read).toBeLessThan(1024 * 1024);
    expect(await assetCount()).toBe(0);
  });

  it('envio em partes (sem Content-Length) para de ler logo depois do teto e apaga o parcial', async () => {
    const limit = 1024 * 1024;
    const { stream, counter } = chunkedBody(5 * limit, 64 * 1024);

    await expect(
      receiveToTemporary(stream, { maxBytes: limit, declaredLength: null }),
    ).rejects.toBeInstanceOf(PayloadTooLargeError);

    // O stream lê um pouco à frente (buffer interno), mas para logo depois do teto.
    expect(counter.read).toBeLessThan(2 * limit);
    expect(temporaryFiles()).toEqual([]);
  });

  it('envio vazio é recusado como ilegível (MIDIA-125)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);

    const { response, json } = await upload(client.ulid, new Uint8Array(0));

    expect(response.status).toBe(422);
    expect(json.errors?.arquivo).toEqual(['O arquivo enviado não pôde ser lido.']);
  });

  it('sem sessão: 401 com mensagem, sem ler o corpo; de outra origem: 403', async () => {
    const client = await createClient();
    const { stream, counter } = chunkedBody(4 * 1024 * 1024);

    const anonymous = await upload(client.ulid, stream);
    expect(anonymous.response.status).toBe(401);
    expect(anonymous.json.message).toBe(
      'Sua sessão terminou. Entre de novo e envie os arquivos outra vez; este arquivo não foi enviado.',
    );
    expect(counter.read).toBeLessThan(4 * 1024 * 1024);

    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const crossSite = await upload(client.ulid, bytes(await png()), {
      origin: 'https://evil.example',
    });
    expect(crossSite.response.status).toBe(403);
    expect(await assetCount()).toBe(0);
  });

  it('permissão no cliente: gestor de outro cliente 403, cliente inexistente 404, criador envia, usuários do portal não (MIDIA-177, MIDIA-184, MIDIA-339)', async () => {
    const client = await createClient();
    const other = await createClient();
    const outsider = await createUser({ role: RoleName.Gestor, clients: [other] });
    const criador = await createUser({ role: RoleName.Criador, clients: [client] });
    const approver = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    const viewer = await createUser({ role: RoleName.ClientViewer, clients: [client] });

    await signIn(outsider.id);
    expect((await upload(client.ulid, bytes(await png()))).response.status).toBe(403);
    expect((await upload('01HZZZZZZZZZZZZZZZZZZZZZZZ', bytes(await png()))).response.status).toBe(
      404,
    );

    resetFakeRequest();
    await signIn(criador.id);
    expect((await upload(client.ulid, bytes(await png()))).json.ok).toBe(true);

    for (const user of [approver, viewer]) {
      resetFakeRequest();
      await signIn(user.id);
      expect((await upload(client.ulid, bytes(await png()))).response.status).toBe(403);
    }
    expect(await assetCount()).toBe(1);
  });

  it('falha técnica no envio: mensagem pt-BR sem detalhe interno, vai para o log e não deixa registro nem arquivo (MIDIA-340)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const errorLog = vi.spyOn(logger, 'error');
    // A pasta do armazenamento é do arquivo de teste inteiro (o id do cliente se repete).
    const clientDir = path.join(storage.root(), 'clients', String(client.id), 'midia');
    const listClientDir = () => (existsSync(clientDir) ? readdirSync(clientDir).sort() : []);
    const before = listClientDir();

    // Disco: o arquivo não é movido para o lugar definitivo (MIDIA-126 adaptada).
    const move = vi
      .spyOn(getStorage(), 'moveIn')
      .mockRejectedValueOnce(new Error('EIO: i/o error, rename /data/storage/tmp/x'));
    try {
      const { response, json } = await upload(client.ulid, bytes(await png()));
      expect(response.status).toBe(422);
      expect(json.message).toBe(
        'Não foi possível gravar o arquivo. Verifique se a pasta de STORAGE_PATH existe e aceita gravação, e tente de novo.',
      );
      expect(json.message).not.toContain('EIO');
    } finally {
      move.mockRestore();
    }

    // Banco: a gravação do registro falha depois de mover o arquivo. No Laravel o asset
    // ficava criado, sem miniatura, e a mensagem crua (em inglês) ia para a tela.
    await getPool().query(`
      create function rj_test_fail_media() returns trigger language plpgsql as $$
      begin raise exception 'disk quota exceeded in tablespace pg_default'; end $$;
      create trigger rj_test_fail_media before insert on media_assets
        for each row execute function rj_test_fail_media();
    `);
    const sameFile = await png();
    try {
      resetFakeRequest();
      await signIn(owner.id);
      const { response, json } = await upload(client.ulid, bytes(sameFile));
      expect(response.status).toBe(500);
      expect(json.message).toBe(UNEXPECTED_ERROR_MESSAGE);
      expect(json.message).not.toMatch(/quota|tablespace|insert/i);
    } finally {
      await getPool().query(
        'drop trigger rj_test_fail_media on media_assets; drop function rj_test_fail_media();',
      );
    }
    expect(errorLog).toHaveBeenCalledWith(expect.anything(), 'Falha ao gravar o arquivo enviado');
    expect(errorLog).toHaveBeenCalledWith(
      expect.anything(),
      'Erro inesperado numa ação de formulário',
    );
    errorLog.mockRestore();
    expect(await assetCount()).toBe(0);
    expect(temporaryFiles()).toEqual([]);
    // O arquivo movido antes da falha do banco foi apagado: nada novo fica em clients/.
    expect(listClientDir()).toEqual(before);

    // Resolvido o problema, o mesmo arquivo entra normalmente (não cai em "duplicata").
    resetFakeRequest();
    await signIn(owner.id);
    const again = await upload(client.ulid, bytes(sameFile));
    expect(again.json.ok).toBe(true);
    expect(again.json.data?.duplicate).toBe(false);
  });

  it('cliente pausado ou encerrado aparece no seletor da biblioteca e aceita envio; excluído não (MIDIA-343)', async () => {
    const active = await createClient({ name: 'Ativo' });
    const paused = await createClient({ name: 'Pausado', status: ClientStatus.Paused });
    const churned = await createClient({ name: 'Encerrado', status: ClientStatus.Churned });
    const removed = await createClient({ name: 'Excluído', deletedAt: new Date() });
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);

    // Como o `Client::query()->orderBy('name')` do Laravel: qualquer situação, sem os excluídos.
    const page = await getMediaLibrary(ctx, {});
    if (page.kind !== 'library') throw new Error('sem cliente');
    expect(page.clientOptions.map((option) => option.name)).toEqual([
      'Ativo',
      'Encerrado',
      'Pausado',
    ]);
    expect(page.client.ulid).toBe(active.ulid);
    for (const client of [paused, churned]) {
      const opened = await getMediaLibrary(ctx, { cliente: client.ulid });
      if (opened.kind !== 'library') throw new Error('sem cliente');
      expect(opened.client.ulid).toBe(client.ulid);
    }
    await expect(getMediaLibrary(ctx, { cliente: removed.ulid })).rejects.toBeInstanceOf(
      NotFoundError,
    );

    await signIn(owner.id);
    for (const client of [paused, churned]) {
      const { response, json } = await upload(client.ulid, bytes(await png()));
      expect(response.status).toBe(200);
      expect(json.ok).toBe(true);
      expect((await assetRow(json.data?.ulid ?? '')).clientId).toBe(client.id);
    }
    const refused = await upload(removed.ulid, bytes(await png()));
    expect(refused.response.status).toBe(404);
    expect(refused.json.ok).toBe(false);
    expect(await assetCount()).toBe(2);
    expect(temporaryFiles()).toEqual([]);
  });

  it('pasta: o arquivo entra na pasta aberta; pasta de outro cliente é recusada (MIDIA-032, MIDIA-339)', async () => {
    const client = await createClient();
    const other = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const { folder } = await createMediaFolder(ctx, {
      clientUlid: client.ulid,
      parentUlid: null,
      name: 'Campanha de maio',
    });
    const { folder: foreign } = await createMediaFolder(ctx, {
      clientUlid: other.ulid,
      parentUlid: null,
      name: 'Outra',
    });
    await signIn(owner.id);

    const inside = await upload(client.ulid, bytes(await png()), { folder: folder.ulid });
    expect((await assetRow(inside.json.data?.ulid ?? '')).folderId).toBe(folder.id);

    const wrong = await upload(client.ulid, bytes(await png()), { folder: foreign.ulid });
    expect(wrong.response.status).toBe(404);
    expect(wrong.json.message).toBe(
      'Esta pasta não existe mais nesta biblioteca. Atualize a página e escolha outra pasta.',
    );

    // Gestor só do cliente: a pasta de um cliente que ele não alcança é 403 pela policy.
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    resetFakeRequest();
    await signIn(gestor.id);
    expect(
      (await upload(client.ulid, bytes(await png()), { folder: foreign.ulid })).response.status,
    ).toBe(403);
  });

  describe.skipIf(skipVideoTests())('vídeo (ffprobe)', () => {
    beforeAll(requireFfmpeg);

    it('MP4 e MOV: MIME real, dimensões e duração pelo ffprobe; rotação do celular troca largura e altura', async () => {
      const client = await createClient();
      const owner = await createUser({ role: RoleName.Owner });
      await signIn(owner.id);

      const mp4 = await readFile(makeVideo(scratch, { seconds: 1.5, width: 320, height: 240 }));
      const mov = await readFile(
        makeVideo(scratch, { seconds: 2, width: 320, height: 240, format: 'mov' }),
      );
      const rotated = await readFile(
        makeVideo(scratch, { seconds: 1, width: 320, height: 240, rotation: 90 }),
      );

      const first = await assetRow(
        (await upload(client.ulid, bytes(mp4), { filename: 'clipe.bin' })).json.data?.ulid ?? '',
      );
      expect(first).toMatchObject({
        mimeType: 'video/mp4',
        width: 320,
        height: 240,
        durationMs: 1500,
      });
      expect(first.localPath).toMatch(/\.mp4$/);

      const second = await assetRow(
        (await upload(client.ulid, bytes(mov), { filename: 'bastidores.mov' })).json.data?.ulid ??
          '',
      );
      expect(second).toMatchObject({ mimeType: 'video/quicktime', durationMs: 2000 });

      const third = await assetRow(
        (await upload(client.ulid, bytes(rotated), { filename: 'vertical.mp4' })).json.data?.ulid ??
          '',
      );
      expect([third.width, third.height]).toEqual([240, 320]);
    });

    it('vídeo com assinatura de MP4 mas conteúdo corrompido é recusado com mensagem', async () => {
      const client = await createClient();
      const owner = await createUser({ role: RoleName.Owner });
      await signIn(owner.id);
      const broken = Buffer.concat([
        Buffer.from('\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41', 'latin1'),
        Buffer.alloc(256, 7),
      ]);
      const file = path.join(scratch, 'quebrado.mp4');
      writeFileSync(file, broken);

      const { response, json } = await upload(client.ulid, bytes(await readFile(file)), {
        filename: 'quebrado.mp4',
      });

      expect(response.status).toBe(422);
      expect(json.errors?.arquivo).toEqual([
        'O vídeo parece corrompido e não pôde ser lido. Exporte o vídeo de novo (MP4 ou MOV) e envie outra vez.',
      ]);
      expect(await assetCount()).toBe(0);
    });
  });
});

/** PNG mínimo cujo cabeçalho diz `width × height` (poucos bytes, muitos pixels). */
function hugePngHeader(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
  });
  const crc32 = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) {
      c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // profundidade
  ihdr.writeUInt8(0, 9); // tons de cinza
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
