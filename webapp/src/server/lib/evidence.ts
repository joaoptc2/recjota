import 'server-only';
import { sql } from 'drizzle-orm';
import { getRequestMeta } from '@/server/auth/request-meta';
import type { DbOrTx } from '@/server/db/client';

/**
 * Evidência de quem agiu (ESPEC-FASES-2-4, A.6): IP e navegador da requisição, só nos eventos que
 * precisam (abertura, PIN, envio, aceite, assinatura, "Já paguei"), e a hora do evento tirada do
 * Postgres (`clock_timestamp()`), não do relógio do Node: num comprovante, a hora vem de um só
 * relógio e é a do instante da instrução (não a do começo da transação, como `now()`). Sem
 * geolocalização em lugar nenhum.
 */

export const EVIDENCE_USER_AGENT_MAX = 500;

export interface RequestEvidence {
  ip: string;
  /** Navegador cortado em 500 caracteres (`null` sem o cabeçalho). */
  userAgent: string | null;
}

/** IP (o último do `X-Forwarded-For`, gravado pelo Caddy) e navegador da requisição atual. */
export async function requestEvidence(): Promise<RequestEvidence> {
  const meta = await getRequestMeta();
  return {
    ip: meta.ip,
    userAgent: meta.userAgent === null ? null : meta.userAgent.slice(0, EVIDENCE_USER_AGENT_MAX),
  };
}

/** A hora do banco agora (`clock_timestamp()`), para gravar no comprovante. */
export async function dbClock(db: DbOrTx): Promise<Date> {
  const result = await db.execute<{ now: string | Date }>(sql`select clock_timestamp() as now`);
  const value = result.rows[0]?.now;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    throw new Error('O banco não devolveu a hora (clock_timestamp).');
  }
  return date;
}
