import { expect } from 'vitest';

/**
 * Requisição falsa para os testes do que usa `next/headers` (cookies e
 * cabeçalhos só existem dentro de uma requisição do Next). Uso no arquivo de
 * teste:
 *
 *   vi.mock('next/headers', async () => (await import('../../helpers/next')).nextHeadersMock);
 *
 * `redirect()` de next/navigation funciona fora do Next (lança o erro
 * NEXT_REDIRECT); use `expectRedirect` para conferir o destino.
 */

export interface FakeCookie {
  name: string;
  value: string;
  options: Record<string, unknown>;
}

export const fakeRequest = {
  cookies: new Map<string, FakeCookie>(),
  headers: new Headers(),
  /** Simula Server Component: gravar cookie lança, como no Next. */
  cookiesReadOnly: false,
};

export function resetFakeRequest(
  options: { headers?: Record<string, string>; cookiesReadOnly?: boolean } = {},
): void {
  fakeRequest.cookies.clear();
  fakeRequest.headers = new Headers(options.headers ?? { 'x-forwarded-for': '203.0.113.10' });
  fakeRequest.cookiesReadOnly = options.cookiesReadOnly ?? false;
}

function assertWritable(): void {
  if (fakeRequest.cookiesReadOnly) {
    throw new Error('Cookies can only be modified in a Server Action or Route Handler.');
  }
}

const cookieStore = {
  get(name: string) {
    const cookie = fakeRequest.cookies.get(name);
    return cookie ? { name, value: cookie.value } : undefined;
  },
  has(name: string) {
    return fakeRequest.cookies.has(name);
  },
  getAll() {
    return [...fakeRequest.cookies.values()].map(({ name, value }) => ({ name, value }));
  },
  set(...args: unknown[]) {
    assertWritable();
    const [first, second, third] = args;
    if (typeof first === 'object' && first !== null) {
      const { name, value, ...options } = first as { name: string; value: string };
      fakeRequest.cookies.set(name, { name, value, options });
    } else {
      fakeRequest.cookies.set(String(first), {
        name: String(first),
        value: String(second),
        options: (third as Record<string, unknown>) ?? {},
      });
    }
    return cookieStore;
  },
  delete(nameOrOptions: string | { name: string }) {
    assertWritable();
    fakeRequest.cookies.delete(
      typeof nameOrOptions === 'string' ? nameOrOptions : nameOrOptions.name,
    );
    return cookieStore;
  },
};

export const nextHeadersMock = {
  cookies: async () => cookieStore,
  headers: async () => fakeRequest.headers,
};

/** Destino de um erro de redirect do Next (`NEXT_REDIRECT;replace;/url;307;`), ou null. */
export function redirectTarget(error: unknown): string | null {
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT')) {
    return null;
  }
  return digest.split(';').slice(2, -2).join(';');
}

export async function expectRedirect(promise: Promise<unknown>, url: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(redirectTarget(error)).toBe(url);
    return;
  }
  throw new Error(
    `Esperava redirecionamento para ${url}, mas a chamada terminou sem redirecionar.`,
  );
}
