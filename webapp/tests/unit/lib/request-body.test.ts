import { describe, expect, it } from 'vitest';
import { PayloadTooLargeError, ValidationError } from '@/server/lib/errors';
import { readBodyWithLimit, readFormDataWithLimit } from '@/server/lib/request-body';
import {
  checkLogoFile,
  LOGO_MAX_BYTES,
  LOGO_MESSAGES,
  LOGO_REQUEST_MAX_BYTES,
} from '@/shared/schemas/clients';
import nextConfig from '../../../next.config';

function post(body: BodyInit | null, headers: Record<string, string> = {}): Request {
  return new Request('http://localhost:3000/api/x', {
    method: 'POST',
    body,
    headers,
    duplex: 'half',
  } as RequestInit);
}

/** Corpo em partes sem Content-Length; `read` conta o que foi entregue. */
function chunked(total: number, chunk = 16 * 1024) {
  const counter = { read: 0 };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (counter.read >= total) {
        controller.close();
        return;
      }
      const size = Math.min(chunk, total - counter.read);
      counter.read += size;
      controller.enqueue(new Uint8Array(size));
    },
  });
  return { stream, counter };
}

function toBytes(value: string): number {
  const match = /^(\d+)(b|kb|mb)$/i.exec(value);
  if (match === null) {
    throw new Error(`tamanho em formato inesperado: ${value}`);
  }
  const unit = { b: 1, kb: 1024, mb: 1024 * 1024 }[match[2]?.toLowerCase() as 'b' | 'kb' | 'mb'];
  return Number(match[1]) * unit;
}

describe('readBodyWithLimit / readFormDataWithLimit', () => {
  it('Content-Length acima do teto: 413 sem ler o corpo', async () => {
    const { stream, counter } = chunked(1024 * 1024);
    const request = post(stream, { 'content-length': String(10 * 1024 * 1024) });
    await expect(readBodyWithLimit(request, 1000)).rejects.toBeInstanceOf(PayloadTooLargeError);
    expect(counter.read).toBeLessThanOrEqual(64 * 1024);
  });

  it('sem Content-Length: para de ler logo depois do teto', async () => {
    const { stream, counter } = chunked(5 * 1024 * 1024);
    const error = await readBodyWithLimit(post(stream), 100 * 1024).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PayloadTooLargeError);
    expect((error as PayloadTooLargeError).status).toBe(413);
    expect(counter.read).toBeLessThan(200 * 1024);
  });

  it('dentro do teto devolve os bytes; o formulário multipart chega inteiro', async () => {
    expect((await readBodyWithLimit(post('abc'), 3)).byteLength).toBe(3);
    expect((await readBodyWithLimit(post(null), 3)).byteLength).toBe(0);
    const form = new FormData();
    form.set('logo', new Blob([new Uint8Array(1500)], { type: 'image/png' }), 'logo.png');
    form.set('nome', 'Acme');
    const request = new Request('http://localhost:3000/api/x', { method: 'POST', body: form });
    const parsed = await readFormDataWithLimit(request, 64 * 1024, 'inválido');
    expect(parsed.get('nome')).toBe('Acme');
    expect((parsed.get('logo') as Blob).size).toBe(1500);
  });

  it('corpo que não é formulário vira erro de validação com a mensagem dada', async () => {
    const error = await readFormDataWithLimit(
      post('{"logo":1}', { 'content-type': 'application/json' }),
      1024,
      'Escolha um arquivo.',
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).fieldErrors).toEqual({ _form: ['Escolha um arquivo.'] });
  });
});

describe('limites de corpo do next.config.ts', () => {
  it('Server Actions no padrão (1 MB): nenhum bodySizeLimit global', () => {
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBeUndefined();
  });

  it('o proxy guarda mais que o maior teto de route handler (corpo cortado nunca parece completo)', () => {
    const proxyLimit = nextConfig.experimental?.proxyClientMaxBodySize;
    expect(typeof proxyLimit).toBe('string');
    const bytes = toBytes(String(proxyLimit));
    expect(bytes).toBeGreaterThan(LOGO_REQUEST_MAX_BYTES);
    // E não mais que o necessário: o padrão do Next (10 MB) fica para trás.
    expect(bytes).toBeLessThan(10 * 1024 * 1024);
  });
});

describe('checkLogoFile (conferência no navegador antes de enviar)', () => {
  it('ausente ou vazio, grande demais e tipo que o navegador já conhece', () => {
    expect(checkLogoFile(undefined)).toBe(LOGO_MESSAGES.required);
    expect(checkLogoFile({ size: 0, type: 'image/png' })).toBe(LOGO_MESSAGES.required);
    expect(checkLogoFile({ size: LOGO_MAX_BYTES + 1, type: 'image/png' })).toBe(
      'A logo pode ter no máximo 2 MB. Reduza a imagem e envie de novo.',
    );
    expect(checkLogoFile({ size: 9_737_426, type: 'image/jpeg' })).toBe(LOGO_MESSAGES.tooLarge);
    expect(checkLogoFile({ size: 10, type: 'image/gif' })).toBe(LOGO_MESSAGES.wrongType);
    expect(checkLogoFile({ size: 10, type: 'image/svg+xml' })).toBe(LOGO_MESSAGES.wrongType);
  });

  it('dentro do limite (ou tipo desconhecido do navegador) segue para o servidor', () => {
    expect(checkLogoFile({ size: LOGO_MAX_BYTES, type: 'image/webp' })).toBeNull();
    expect(checkLogoFile({ size: 100, type: '' })).toBeNull();
  });
});
