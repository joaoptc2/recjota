import 'server-only';
import { and, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import { linkedClientIds } from '@/server/authz/tenancy';
import { withTransaction } from '@/server/db/client';
import { MorphType, users } from '@/server/db/schema';
import { ConflictError, DomainError, ForbiddenError, NotFoundError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { revokeValidLinksOfEmail } from '@/server/modules/approvals/links';
import { revokeCommercialLinksOfEmail } from '@/server/modules/commercial/revoke';
import { revokeGalleryLinksOfEmail } from '@/server/modules/galleries/revoke';
import {
  type RevokedPublicLinks,
  revokedPublicLinksTotal,
} from '@/server/modules/public-links/revoke';
import { AppModule, RoleName, UserType } from '@/shared/enums';
import {
  effectiveModules,
  grantableChange,
  moduleCeiling,
  modulesSignature,
  normalizeModules,
  removedModules,
} from '@/shared/rules/modules';
import { setUserModulesSchema } from '@/shared/schemas/users';
import {
  actorModules,
  audienceOf,
  canEditModulesOf,
  moduleErrorMessages,
  moduleValidationError,
} from '../module-edit';
import { MESSAGES, revokedLinksNoun } from '../rules';

/**
 * "Salvar módulos" na página "Acesso de {nome}" (ESPEC-FASE-5, P.4; trilha P2):
 *
 * 1. ULID malformado ou usuário inexistente/excluído → 404;
 * 2. Zod (`setUserModulesSchema`): modo, caixas (só chaves do catálogo, sem repetição) e a assinatura
 *    da lista mostrada (`expected`);
 * 3. numa transação, o alvo `FOR UPDATE` (ordem das travas, A.8: `users` primeiro; a troca de papel
 *    trava a mesma linha);
 * 4. `canEditModulesOf` (owner/admin com Configurações e `userPolicy.update`) → senão 403;
 * 5. a própria pessoa → 422; proprietário → 422 (P-D8); sem papel → 422;
 * 6. assinatura diferente da gravada → 409 (alguém mudou enquanto a tela estava aberta);
 * 7. `grantableChange` (sem escalada: só liga ou desliga módulos que quem edita tem; "todos" só
 *    com todo o teto do alvo; dependências; ao menos um) → 422 no campo `modules`;
 * 8. igual ao gravado → "Nada mudou";
 * 9. grava `users.modules` (nulo = todos os que o papel permite);
 * 10. pessoa do cliente: revoga, na mesma transação, os links públicos das áreas que ela perdeu
 *     (P-D13: Aprovações → aprovação, Fotos → galeria, Contratos → orçamento e contrato), em todos
 *     os clientes vinculados — o link é a credencial;
 * 11. auditoria `modules_changed` (antes e depois; nulo = "todos", P-D16).
 *
 * O CHECK do banco é a última barreira (lista vazia, módulo fora do público, proprietário).
 */

/** Área do link público que cada módulo revoga ao sair (P-D13). */
const LINK_MODULES = Object.freeze([AppModule.Aprovacoes, AppModule.Galerias, AppModule.Comercial]);

export interface SetUserModulesResult {
  message: string;
  changed: boolean;
  revoked: RevokedPublicLinks | null;
}

export async function setUserModules(
  ctx: RequestContext,
  targetUlid: string,
  input: unknown,
  now: Date = new Date(),
): Promise<SetUserModulesResult> {
  const actor = requireContextUser(ctx);
  if (!isUlid(targetUlid)) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }
  const data = parseInput(setUserModulesSchema, input);

  return withTransaction(async (tx) => {
    const [target] = await tx
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        type: users.type,
        role: users.role,
        modules: users.modules,
      })
      .from(users)
      .where(and(eq(users.ulid, targetUlid), isNull(users.deletedAt)))
      .limit(1)
      .for('update');
    if (target === undefined) {
      throw new NotFoundError(MESSAGES.userNotFound);
    }
    const clientIds = await linkedClientIds(target.id, tx);
    if (!canEditModulesOf(ctx, { id: target.id, type: target.type, clientIds })) {
      throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'setModules' } });
    }
    if (target.id === actor.id) {
      throw new DomainError(MESSAGES.cannotChangeOwnModules, {
        code: 'cannot_change_own_modules',
        status: 422,
      });
    }
    if (target.role === RoleName.Owner) {
      throw new DomainError(MESSAGES.ownerHasAllModules, {
        code: 'owner_has_all_modules',
        status: 422,
      });
    }
    if (target.role === null) {
      throw new DomainError(MESSAGES.modulesNoRole, { code: 'modules_without_role', status: 422 });
    }
    if (modulesSignature(target.modules) !== data.expected) {
      throw new ConflictError(MESSAGES.modulesChangedMeanwhile(target.name), {
        code: 'modules_changed_meanwhile',
      });
    }

    const audience = audienceOf(target.type);
    const result = grantableChange({
      actorEffective: actorModules(ctx),
      targetCurrent: target.modules,
      requested: data.mode === 'all' ? { mode: 'all' } : { mode: 'custom', modules: data.modules },
      ceiling: moduleCeiling(target.type, target.role),
    });
    if (!result.ok) {
      throw moduleValidationError(moduleErrorMessages(result.errors, audience, target.role));
    }
    const before = target.modules === null ? null : normalizeModules(target.modules);
    const after = result.modules;
    if (modulesSignature(before) === modulesSignature(after)) {
      return { message: MESSAGES.modulesUnchanged(target.name), changed: false, revoked: null };
    }

    await tx.update(users).set({ modules: after }).where(eq(users.id, target.id));

    let revoked: RevokedPublicLinks | null = null;
    if (target.type === UserType.Client) {
      const lost = new Set(
        removedModules(
          effectiveModules({ type: target.type, role: target.role, modules: before }),
          effectiveModules({ type: target.type, role: target.role, modules: after }),
        ),
      );
      if (LINK_MODULES.some((module) => lost.has(module))) {
        const scope = { email: target.email, clientIds, now };
        revoked = {
          approvalLinks: lost.has(AppModule.Aprovacoes)
            ? await revokeValidLinksOfEmail(tx, scope)
            : 0,
          galleryLinks: lost.has(AppModule.Galerias)
            ? await revokeGalleryLinksOfEmail(tx, scope)
            : 0,
          commercialLinks: lost.has(AppModule.Comercial)
            ? await revokeCommercialLinksOfEmail(tx, scope)
            : 0,
        };
      }
    }

    await recordActivity(
      {
        logName: 'User',
        description: 'Módulos alterados',
        event: 'modules_changed',
        subject: { type: MorphType.User, id: target.id },
        causerId: actor.id,
        properties: { attributes: { modules: after }, old: { modules: before } },
      },
      tx,
    );

    return {
      message:
        revoked !== null && revokedPublicLinksTotal(revoked) > 0
          ? MESSAGES.modulesSavedLinksRevoked(target.name, revokedLinksNoun(revoked))
          : MESSAGES.modulesSaved(target.name),
      changed: true,
      revoked,
    };
  });
}
