import 'server-only';
import { headers } from 'next/headers';
import type { SessionMeta } from './session';

/**
 * IP e navegador de quem faz a requisição, para os limites de tentativas e
 * para o registro da sessão.
 *
 * Na VPS a aplicação fica atrás do Caddy, que grava o IP real da conexão em
 * `X-Forwarded-For` (e descarta o valor que o navegador mandou, porque não
 * há proxy confiável antes dele). Por isso vale o **último** item do
 * cabeçalho: é o que o Caddy acrescentou, não o que o visitante inventou
 * (AUTH-307). Sem o cabeçalho (desenvolvimento), usa `X-Real-IP` ou "local".
 */

export interface RequestMeta extends SessionMeta {
  ip: string;
  userAgent: string | null;
}

interface HeaderSource {
  get(name: string): string | null;
}

const UNKNOWN_IP = 'local';

export function clientIpFromHeaders(source: HeaderSource): string {
  const forwarded = source.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    const last = parts.at(-1);
    if (last && isPlausibleIp(last)) {
      return last;
    }
  }
  const real = source.get('x-real-ip')?.trim();
  if (real && isPlausibleIp(real)) {
    return real;
  }
  return UNKNOWN_IP;
}

function isPlausibleIp(value: string): boolean {
  return value.length <= 64 && /^[0-9a-fA-F:.[\]%]+$/.test(value);
}

export function requestMetaFromHeaders(source: HeaderSource): RequestMeta {
  const userAgent = source.get('user-agent');
  return {
    ip: clientIpFromHeaders(source),
    userAgent: userAgent ? userAgent.slice(0, 500) : null,
  };
}

/** IP e navegador da requisição atual (Server Action, Route Handler ou página). */
export async function getRequestMeta(): Promise<RequestMeta> {
  return requestMetaFromHeaders(await headers());
}
