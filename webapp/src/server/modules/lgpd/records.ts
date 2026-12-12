import 'server-only';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { type DbOrTx, getDb } from '@/server/db/client';
import {
  activityLog,
  clientSettings,
  cloudConnections,
  MorphType,
  posts,
  socialAccounts,
} from '@/server/db/schema';
import { isUlid } from '@/server/lib/ulid';

/**
 * Auditoria "do cliente" (ARQUITETURA §30) — o mesmo conjunto vai para o `auditoria.json` da
 * exportação e sai na exclusão definitiva:
 *
 * - alvo no próprio cliente (`client`), como o Laravel (os automáticos, `export`,
 *   `member_added`/`member_removed`);
 * - `properties.client_id` igual ao id, como o Laravel (na prática, um `erase` antigo);
 * - **a mais (decisão, CLIENTES-190/CLIENTES-195/MIDIA-404):** alvo nos registros do cliente —
 *   a configuração (`client_setting`), os posts (também os excluídos), as contas do Instagram
 *   (`social_account`, inclusive os eventos do webhook) e as conexões de nuvem
 *   (`cloud_connection`: o consentimento e a desconexão, com o e-mail da conta do provedor). No
 *   Laravel ficavam de fora da exportação e sobreviviam à exclusão.
 */
export function clientAuditCondition(clientId: number): SQL {
  return or(
    and(eq(activityLog.subjectType, MorphType.Client), eq(activityLog.subjectId, clientId)),
    sql`${activityLog.properties} ->> 'client_id' = ${String(clientId)}`,
    and(
      eq(activityLog.subjectType, MorphType.ClientSetting),
      inArray(
        activityLog.subjectId,
        sql`(select ${clientSettings.id} from ${clientSettings} where ${clientSettings.clientId} = ${clientId})`,
      ),
    ),
    and(
      eq(activityLog.subjectType, MorphType.Post),
      inArray(
        activityLog.subjectId,
        sql`(select ${posts.id} from ${posts} where ${posts.clientId} = ${clientId})`,
      ),
    ),
    and(
      eq(activityLog.subjectType, MorphType.SocialAccount),
      inArray(
        activityLog.subjectId,
        sql`(select ${socialAccounts.id} from ${socialAccounts} where ${socialAccounts.clientId} = ${clientId})`,
      ),
    ),
    and(
      eq(activityLog.subjectType, MorphType.CloudConnection),
      inArray(
        activityLog.subjectId,
        sql`(select ${cloudConnections.id} from ${cloudConnections} where ${cloudConnections.clientId} = ${clientId})`,
      ),
    ),
  ) as SQL;
}

/**
 * O cliente deste ULID foi excluído de vez (há um registro `erase` dele)? Distingue "já tinha
 * sido excluído" (clique duplo, outra aba, outra pessoa) de um endereço que nunca existiu: só no
 * primeiro caso a tela diz que a exclusão aconteceu (ARQUITETURA §30). A auditoria é podada aos
 * 365 dias (seção 29); depois disso, o endereço volta a ser só "não encontrado".
 */
export async function clientWasErased(clientUlid: string, db: DbOrTx = getDb()): Promise<boolean> {
  if (!isUlid(clientUlid)) {
    return false;
  }
  const [row] = await db
    .select({ id: activityLog.id })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.event, 'erase'),
        eq(activityLog.logName, 'Client'),
        sql`${activityLog.properties} ->> 'client_ulid' = ${clientUlid}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}
