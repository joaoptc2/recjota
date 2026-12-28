import 'server-only';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { recordActivity } from '@/server/audit';
import { type RequestContext, requireContextUser } from '@/server/authz/context';
import { FORBIDDEN_MESSAGE } from '@/server/authz/policy';
import { RoleName } from '@/server/authz/roles';
import { linkedClientIds } from '@/server/authz/tenancy';
import { withTransaction } from '@/server/db/client';
import { clientUser, MorphType, users } from '@/server/db/schema';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/server/lib/errors';
import { isUlid } from '@/server/lib/ulid';
import { parseInput } from '@/server/lib/validation';
import { revokePublicLinksOfEmail } from '@/server/modules/public-links/revoke';
import type { AppModule } from '@/shared/enums';
import {
  effectiveModules,
  grantableRoleChange,
  moduleCeiling,
  normalizeModules,
  removedModules,
} from '@/shared/rules/modules';
import { changeUserRoleSchema } from '@/shared/schemas/users';
import { actorModules, audienceOf, moduleLabels, userAccessHref } from '../module-edit';
import { canChangeRoleOf } from '../role-change';
import { MESSAGES, OWNER_GUARD_LOCK, revokedLinksNoun } from '../rules';

/**
 * Muda o papel global de um usuário (tela nova: no Laravel não havia como,
 * AUTH-312; decisão em docs/ARQUITETURA.md, "Fase B — clientes e usuários"):
 * - só owner/admin da agência, com UserPolicy `update` no alvo
 *   (`canChangeRoleOf`): o aprovador do cliente tem `users.manage` e passaria
 *   na policy, mas não muda o papel de colegas (decisão da agência);
 * - ninguém muda o próprio papel;
 * - o papel continua do mesmo tipo do usuário (agência ↔ agência, cliente ↔
 *   cliente): o tipo decide a área (painel × portal);
 * - dar ou tirar o papel de proprietário só por quem é proprietário (como
 *   "só o owner convida owner", AUTH-038, e "só o owner desativa owner",
 *   AUTH-048), e o último proprietário ativo nunca perde o papel (mesma
 *   trava de transação da desativação);
 * - o papel dos vínculos em `client_user` acompanha o papel global (ele
 *   escolhe os destinatários: aprovadores, gestores, AUTH-069);
 * - o aprovador (`client_admin`) que passa a outro papel perde, na mesma
 *   transação, os links de aprovação ainda válidos enviados ao e-mail dele em
 *   todos os clientes a que está vinculado (post e lote): o visualizador não
 *   decide, nem pelo link que já recebeu (divergência de segurança do Laravel,
 *   APROVACAO-329);
 * - grava na auditoria um registro explícito `role_changed` com o papel
 *   antes e depois (no Laravel a atribuição de papel não era auditada,
 *   AUTH-313; aqui a troca é decisão de segurança e fica registrada).
 *
 * Módulos (ESPEC-FASE-5, P-D11 e revisão adversarial; trilha P2):
 * - o alvo é lido `FOR UPDATE` (ordem das travas, A.8: `users` antes de
 *   `client_user`), como em `setUserModules`, que trava a mesma linha;
 * - mudar o papel não mexe nos módulos: o efetivo é recalculado (∩ teto);
 * - virar proprietário grava `modules = null` no mesmo UPDATE (CHECK);
 * - sem escalada (`grantableRoleChange`): com a lista nula, quem troca e não
 *   tem todos os módulos do teto novo grava `teto novo ∩ (efetivo antes ∪
 *   efetivo de quem troca)` (a lista explícita); vazia → 422;
 * - a mensagem avisa quando a lista escolhida perdeu módulos com o papel
 *   novo (ou ficou vazia) e quando a troca deu só os módulos de quem trocou;
 * - o `role_changed` leva também `modules` antes e depois quando mudarem.
 */
export async function changeUserRole(
  ctx: RequestContext,
  targetUlid: string,
  input: unknown,
  now: Date = new Date(),
): Promise<{ message: string; changed: boolean; reviewHref: string | null }> {
  const actor = requireContextUser(ctx);
  if (!isUlid(targetUlid)) {
    throw new NotFoundError(MESSAGES.userNotFound);
  }
  const data = parseInput(changeUserRoleSchema, input);

  return withTransaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_GUARD_LOCK})`);
    const [target] = await tx
      .select()
      .from(users)
      .where(and(eq(users.ulid, targetUlid), isNull(users.deletedAt)))
      .limit(1)
      .for('update');
    if (target === undefined) {
      throw new NotFoundError(MESSAGES.userNotFound);
    }
    const targetRecord = {
      id: target.id,
      type: target.type,
      clientIds: await linkedClientIds(target.id, tx),
    };
    if (!canChangeRoleOf(ctx, targetRecord)) {
      throw new ForbiddenError(FORBIDDEN_MESSAGE, { details: { action: 'changeRole' } });
    }
    if (target.id === actor.id) {
      throw new DomainError(MESSAGES.cannotChangeOwnRole, {
        code: 'cannot_change_own_role',
        status: 422,
      });
    }
    if (RoleName.userType(data.role) !== target.type) {
      throw ValidationError.field('role', MESSAGES.roleOutsideUserType(target.type));
    }
    if (target.role === data.role) {
      return {
        message: MESSAGES.roleUnchanged(target.name, RoleName.label(data.role)),
        changed: false,
        reviewHref: null,
      };
    }
    if (
      (data.role === RoleName.Owner || target.role === RoleName.Owner) &&
      actor.role !== RoleName.Owner
    ) {
      throw new DomainError(MESSAGES.onlyOwnerManagesOwner, {
        code: 'only_owner_manages_owner',
        status: 403,
      });
    }
    if (target.role === RoleName.Owner && target.isActive) {
      const [otherOwner] = await tx
        .select({ id: users.id })
        .from(users)
        .where(
          and(
            ne(users.id, target.id),
            eq(users.isActive, true),
            eq(users.role, RoleName.Owner),
            isNull(users.deletedAt),
          ),
        )
        .limit(1);
      if (otherOwner === undefined) {
        throw new DomainError(MESSAGES.lastActiveOwnerRole, {
          code: 'last_active_owner',
          status: 422,
        });
      }
    }

    // Módulos (P-D11): o efetivo de antes, o teto do papel novo e o que a troca grava.
    const modulesBefore = target.modules === null ? null : normalizeModules(target.modules);
    const effectiveBefore = effectiveModules({
      type: target.type,
      role: target.role,
      modules: modulesBefore,
    });
    const roleModules = grantableRoleChange({
      actorEffective: actorModules(ctx),
      targetModules: modulesBefore,
      targetEffectiveBefore: effectiveBefore,
      newRole: data.role,
      newCeiling: moduleCeiling(target.type, data.role),
    });
    if (roleModules.kind === 'explicit' && roleModules.modules.length === 0) {
      throw new DomainError(
        MESSAGES.roleChangeNoGrantableModules(target.name, RoleName.label(data.role)),
        { code: 'role_change_without_modules', status: 422 },
      );
    }
    const modulesAfter: AppModule[] | null =
      roleModules.kind === 'clear'
        ? null
        : roleModules.kind === 'explicit'
          ? roleModules.modules
          : modulesBefore;
    const effectiveAfter = effectiveModules({
      type: target.type,
      role: data.role,
      modules: modulesAfter,
    });

    await tx
      .update(users)
      .set(
        roleModules.kind === 'keep'
          ? { role: data.role }
          : { role: data.role, modules: modulesAfter },
      )
      .where(eq(users.id, target.id));
    // Quem chega aqui enxerga todos os clientes (canChangeRoleOf): trocar o
    // papel de todos os vínculos do alvo não alcança cliente alheio.
    const links = await tx
      .update(clientUser)
      .set({ role: data.role })
      .where(eq(clientUser.userId, target.id))
      .returning({ clientId: clientUser.clientId });
    const leavesApprover =
      target.role === RoleName.ClientAdmin && data.role !== RoleName.ClientAdmin;
    const modulesChanged =
      roleModules.kind !== 'keep' && JSON.stringify(modulesBefore) !== JSON.stringify(modulesAfter);
    const revokedLinks = leavesApprover
      ? await revokePublicLinksOfEmail(tx, {
          email: target.email,
          clientIds: links.map((link) => link.clientId),
          now,
        })
      : null;
    await recordActivity(
      {
        logName: 'User',
        description: 'Papel alterado',
        event: 'role_changed',
        subject: { type: MorphType.User, id: target.id },
        causerId: actor.id,
        properties: modulesChanged
          ? {
              attributes: { role: data.role, modules: modulesAfter },
              old: { role: target.role, modules: modulesBefore },
            }
          : { attributes: { role: data.role }, old: { role: target.role } },
      },
      tx,
    );
    // Só a lista escolhida "perde" módulos: com a lista nula, a pessoa fica com o padrão do papel
    // novo, sem nada a revisar (P-D11).
    const lostFromChoice =
      modulesBefore !== null && removedModules(effectiveBefore, effectiveAfter).length > 0;
    return {
      message: roleChangeMessage({
        name: target.name,
        roleLabel: RoleName.label(data.role),
        explicit: roleModules.kind === 'explicit' ? roleModules.modules : null,
        audience: audienceOf(target.type),
        lostFromChoice,
        effectiveCount: effectiveAfter.length,
        // Como antes: quem deixa de ser aprovador sempre lê a frase dos links revogados.
        links: revokedLinks === null ? null : revokedLinksNoun(revokedLinks),
      }),
      changed: true,
      // "Revisar módulos" junto do aviso de módulos perdidos (LENTE-07 da revisão das ondas 1 a
      // 4): o caminho do "Editar acesso" da pessoa, quando quem trocou pode editá-lo.
      reviewHref:
        lostFromChoice && roleModules.kind !== 'explicit'
          ? userAccessHref(ctx, { ...targetRecord, ulid: target.ulid })
          : null,
    };
  });
}

/**
 * A mensagem da troca de papel: a base ("{nome} agora é {papel}."), trocada pela da troca sem
 * escalada (os módulos que quem trocou pode dar) ou pelo aviso de módulos perdidos da lista
 * escolhida (P-D11), e a frase dos links revogados no fim.
 */
function roleChangeMessage(input: {
  name: string;
  roleLabel: string;
  explicit: readonly AppModule[] | null;
  audience: 'agency' | 'portal';
  lostFromChoice: boolean;
  effectiveCount: number;
  links: string | null;
}): string {
  let base: string;
  if (input.explicit !== null) {
    base = MESSAGES.roleChangedGrantable(
      input.name,
      input.roleLabel,
      moduleLabels(input.explicit, input.audience),
    );
  } else if (input.lostFromChoice && input.effectiveCount === 0) {
    base = MESSAGES.roleChangedNoModules(input.name, input.roleLabel);
  } else if (input.lostFromChoice) {
    base = MESSAGES.roleChangedModulesLost(input.name, input.roleLabel, input.effectiveCount);
  } else if (input.links !== null) {
    return MESSAGES.roleChangedLinksRevoked(input.name, input.roleLabel, input.links);
  } else {
    return MESSAGES.roleChanged(input.name, input.roleLabel);
  }
  return input.links === null ? base : `${base} ${MESSAGES.linksRevokedSentence(input.links)}`;
}
