import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as uploadRoute } from '@/app/api/midia/enviar/route';
import { getDb } from '@/server/db/client';
import { mediaAssets } from '@/server/db/schema';
import { logger } from '@/server/lib/logger';
import { getStorage } from '@/server/storage';
import { RoleName } from '@/shared/enums';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createUser } from '../../helpers/factories';
import { png, setupTemporaryStorage, signIn } from '../../helpers/media';
import { resetFakeRequest } from '../../helpers/next';

/**
 * Disco cheio, sem permissão ou com erro de E/S ao gravar o **temporário** do envio (revisão
 * E3, MIDIA-DISCO-CHEIO-ENVIO). É onde o disco cheio aparece primeiro: antes, todo erro do
 * pipeline que não era de tamanho virava "O arquivo enviado não pôde ser lido." (400), sem
 * nenhuma linha no log — quem enviava achava o arquivo estragado e o operador não sabia que o
 * volume encheu. A gravação vai para `/dev/full` (ENOSPC de verdade, do kernel) só neste
 * arquivo de teste.
 */

const fsControl = vi.hoisted(() => ({ full: false, slowOpenMs: 0 }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const createWriteStream = ((target: Parameters<typeof actual.createWriteStream>[0], options) => {
    const isUpload = String(target).includes(`${path.sep}envio-`);
    if (fsControl.full && isUpload) {
      return actual.createWriteStream('/dev/full', { flags: 'w' });
    }
    if (fsControl.slowOpenMs > 0 && isUpload) {
      // Abertura lenta (disco ocupado): o arquivo só passa a existir depois que o corpo já falhou.
      const delay = fsControl.slowOpenMs;
      const slowOpen = ((...args: Parameters<typeof actual.open>) => {
        setTimeout(() => (actual.open as (...a: unknown[]) => void)(...args), delay);
      }) as typeof actual.open;
      return actual.createWriteStream(target, {
        ...(typeof options === 'object' ? options : {}),
        fs: { open: slowOpen, write: actual.write, writev: actual.writev, close: actual.close },
      });
    }
    return actual.createWriteStream(target, options);
  }) as typeof actual.createWriteStream;
  return { ...actual, createWriteStream, default: { ...actual, createWriteStream } };
});
vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);

const storage = setupTemporaryStorage('rj-upload-disk-');

const WRITE_FAILED =
  'Não foi possível gravar o arquivo. Verifique se a pasta de STORAGE_PATH existe e aceita gravação, e tente de novo.';

interface UploadJson {
  ok: boolean;
  message: string;
}

async function upload(clientUlid: string, body: BodyInit) {
  const response = await uploadRoute(
    new Request(`http://localhost:3000/api/midia/enviar?cliente=${clientUlid}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        origin: 'http://localhost:3000',
        'x-filename': 'foto.png',
        'content-type': 'application/octet-stream',
      },
      body,
      duplex: 'half',
    } as RequestInit),
  );
  return { response, json: (await response.json()) as UploadJson };
}

function temporaryFiles(): string[] {
  const dir = path.join(storage.root(), 'tmp');
  return existsSync(dir) ? readdirSync(dir) : [];
}

describe('envio com o disco cheio ou sem permissão na pasta temporária', () => {
  beforeEach(async () => {
    await resetDb();
    await resetRedis();
    resetFakeRequest();
  });

  afterEach(() => {
    fsControl.full = false;
    fsControl.slowOpenMs = 0;
    vi.restoreAllMocks();
  });

  it('disco cheio (ENOSPC) ao gravar o temporário: 500 com "Não foi possível gravar o arquivo…", linha no log com o código e sem o caminho, sem registro nem parcial; com espaço de novo, o mesmo envio entra (MIDIA-126, MIDIA-340)', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const errorLog = vi.spyOn(logger, 'error');
    const content = Uint8Array.from(await png());

    fsControl.full = true;
    const full = await upload(client.ulid, content);
    expect(full.response.status).toBe(500);
    expect(full.json.ok).toBe(false);
    expect(full.json.message).toBe(WRITE_FAILED);
    expect(full.json.message).not.toContain('ENOSPC');
    expect(errorLog).toHaveBeenCalledTimes(1);
    const [fields, message] = errorLog.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toBe('Envio: não foi possível gravar o arquivo na pasta temporária');
    expect(fields).toMatchObject({ code: 'ENOSPC', client: client.ulid });
    expect(JSON.stringify(fields)).not.toContain(storage.root());
    expect(temporaryFiles().filter((name) => name.startsWith('envio-'))).toEqual([]);
    expect(await getDb().select({ id: mediaAssets.id }).from(mediaAssets)).toEqual([]);

    fsControl.full = false;
    const ok = await upload(client.ulid, content);
    expect(ok.response.status).toBe(200);
    expect(ok.json.ok).toBe(true);
  });

  it('pasta temporária sem permissão (EACCES ao criar): a mesma mensagem e o log com o código, sem o caminho', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const errorLog = vi.spyOn(logger, 'error');
    const denied = Object.assign(
      new Error(`EACCES: permission denied, mkdir '${storage.root()}/tmp'`),
      { code: 'EACCES', syscall: 'mkdir', path: `${storage.root()}/tmp` },
    );
    vi.spyOn(getStorage(), 'temporaryPath').mockRejectedValueOnce(denied);

    const { response, json } = await upload(client.ulid, Uint8Array.from(await png()));
    expect(response.status).toBe(500);
    expect(json.message).toBe(WRITE_FAILED);
    const [fields] = errorLog.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toMatchObject({ code: 'EACCES' });
    expect(JSON.stringify(fields)).not.toContain(storage.root());
  });

  it('envio que o navegador interrompe no meio continua "O arquivo enviado não pôde ser lido." (400), sem linha de erro no log', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    const errorLog = vi.spyOn(logger, 'error');
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024));
        controller.error(new Error('aborted'));
      },
    });
    const { response, json } = await upload(client.ulid, broken);
    expect(response.status).toBe(400);
    expect(json.message).toBe('O arquivo enviado não pôde ser lido.');
    expect(errorLog).not.toHaveBeenCalled();
    expect(temporaryFiles().filter((name) => name.startsWith('envio-'))).toEqual([]);
  });

  it('envio interrompido antes de o temporário terminar de abrir não deixa o .part: o apagamento espera o arquivo fechar', async () => {
    // A abertura (assíncrona) terminava depois do apagamento e o envio-….part ficava órfão até a
    // limpeza horária (falha intermitente do CI). Aqui a abertura demora de propósito.
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    await signIn(owner.id);
    fsControl.slowOpenMs = 80;
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1024));
        controller.error(new Error('aborted'));
      },
    });
    const { response, json } = await upload(client.ulid, broken);
    expect(response.status).toBe(400);
    expect(json.message).toBe('O arquivo enviado não pôde ser lido.');
    // Tempo de sobra para uma abertura atrasada aparecer, se a resposta tivesse saído antes dela.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(temporaryFiles().filter((name) => name.startsWith('envio-'))).toEqual([]);
  });
});
