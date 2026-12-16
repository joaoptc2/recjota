import 'server-only';
import { lte } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import { sessions } from '@/server/db/schema';
import type { Logger } from '@/server/lib/logger';

/**
 * Limpeza das sessões vencidas (`expires_at <= agora`): a validação já as
 * recusa, mas a linha só some quando alguém usa o cookie de novo — a de quem
 * nunca voltou ficava para sempre, e com ela, presas por chave estrangeira em
 * cascata, as inscrições de avisos do aparelho (seção 23). Separada de
 * `session.ts` porque o worker a chama (agendamento `limpar-sessoes`) e não
 * carrega `next/headers`. Idempotente: rodar duas vezes apaga as mesmas linhas
 * uma vez só.
 */
export async function purgeExpiredSessions(
  options: { db?: DbOrTx; now?: Date } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const deleted = await (options.db ?? getDb())
    .delete(sessions)
    .where(lte(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  return deleted.length;
}

/** Processador do job `purge-expired-sessions` (agendamento diário `limpar-sessoes`). */
export async function runSessionCleanup(
  logger: Logger,
  now: Date = new Date(),
): Promise<{ removed: number }> {
  const removed = await purgeExpiredSessions({ now });
  logger.info({ removed }, 'Sessões vencidas apagadas');
  return { removed };
}

/**
 * Encerra **todas** as sessões (o `cli sessions:end-all`): quem estava no painel ou no portal entra
 * de novo (a senha não muda). Para o banco que voltou sem a lista do `posts:before-restore`
 * (DEPLOY.md 8.4): as sessões dele são as da hora do backup, e a de quem saiu ou foi desativado
 * depois voltaria a valer. As inscrições de avisos do aparelho saem junto (chave estrangeira em
 * cascata, seção 23). Idempotente: rodar de novo encerra só as sessões abertas desde então.
 */
export async function endAllSessions(db: DbOrTx = getDb()): Promise<number> {
  const deleted = await db.delete(sessions).returning({ id: sessions.id });
  return deleted.length;
}
