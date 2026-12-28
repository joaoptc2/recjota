import 'server-only';
import { desc, eq } from 'drizzle-orm';
import type { RequestContext } from '@/server/authz/context';
import { WebappPermission } from '@/server/authz/permissions';
import {
  approvalGuestPolicy,
  approvalLinkPolicy,
  approvalPolicy,
  clientPolicy,
  postPolicy,
} from '@/server/authz/policies';
import { allowsGlobally, assertCan, can, isAgency } from '@/server/authz/policy';
import { getDb } from '@/server/db/client';
import { approvalLinks, users } from '@/server/db/schema';
import { displayTimezone, findClientByUlid } from '@/server/modules/clients/queries';
import { findPostByUlid } from '@/server/modules/posts/records';
import type {
  ApprovalLinkRowView,
  ApprovalPeopleSectionView,
  ApprovalPersonLinkOption,
  ApprovalPersonRowView,
  DeliveryRowView,
  PostApprovalPanel,
} from '@/shared/approvals-view';
import { ApprovalLinkAccess, ApprovalRole, ApprovalStatus, DecisionChannel } from '@/shared/enums';
import { approvalSendLabel } from '@/shared/rules/approval-queue';
import {
  APPROVAL_ROLE_MESSAGES,
  linkAccessFor,
  roleFitsAccount,
} from '@/shared/rules/approval-roles';
import {
  APPROVAL_MESSAGES,
  decisionVerb,
  isApprovalOverdue,
  MAGIC_LINK_REASONS,
  magicLinkUnavailableReason,
} from '@/shared/rules/approvals';
import { formatDateTimeIn } from '@/shared/rules/datetime';
import { agencyRoundsText, deliveryStateLabel } from '@/shared/rules/video-review';
import {
  type ApprovalPerson,
  approvalPeopleOf,
  emailRecipients,
  isEffectiveDecider,
  personByEmail,
} from './people';
import { approvalsOfPost, clientBasics, settingsOfClient } from './records';
import { revisionStateOfPost } from './rounds';

/**
 * Seção "Aprovação" da página do post: o pedido pendente da versão atual
 * (desde quando, prazo, atraso), a última decisão (quem, quando, por onde e
 * qual versão — no Laravel nenhuma tela mostrava, APROVACAO-291), o botão de
 * envio que cabe na situação e os links emitidos (destinatário, validade,
 * usos e situação, **sem o token**), com "Revogar" e "Reemitir" para quem
 * gere os links.
 */

const NO_PERMISSION_NOTE =
  'Seu papel não envia posts para aprovação: quando estiver pronto, avise um gestor.';

const CLIENT_ARCHIVED_NOTE =
  'O cliente deste post foi arquivado, e os posts dele não vão mais para aprovação.';

/** Quantos links a lista "Links enviados" mostra por post (os mais recentes). */
export const LINKS_PER_POST = 30;

/**
 * Linhas de "Links enviados" (página do post e painel da fila da agência):
 * destinatário, validade, usos e situação — **sem o token** —, com
 * "Revogar" (link válido, policy `revoke`) e "Reemitir" (link da versão
 * atual com pedido pendente dessa versão, policy `update`; cliente
 * arquivado, não). O link com e-mail de quem não está mais entre as
 * pessoas da aprovação do cliente (`people`, de `approvalPeopleOf`) não
 * oferece "Reemitir": a linha diz por quê, e o servidor recusaria (VS-02);
 * nem o da pessoa com conta sem o módulo Aprovações (A.6 item 5). Cada linha
 * diz o acesso gravado no link ("Decide", "Só comenta", "Só vê"; A-D6).
 */
export function toLinkRows(
  ctx: RequestContext,
  rows: ReadonlyArray<typeof approvalLinks.$inferSelect>,
  state: {
    currentVersion: number;
    hasPending: boolean;
    clientArchived: boolean;
    people: readonly ApprovalPerson[];
    timeZone: string;
    now: Date;
  },
): ApprovalLinkRowView[] {
  return rows.map((link) => {
    const reason = magicLinkUnavailableReason(link, state.currentVersion, state.now);
    const reissuable =
      state.hasPending &&
      !state.clientArchived &&
      link.boundVersion === state.currentVersion &&
      can(ctx, approvalLinkPolicy, 'update', link);
    const person =
      link.recipientEmail === null ? undefined : personByEmail(state.people, link.recipientEmail);
    const stillApproves = link.recipientEmail === null || person !== undefined;
    const withoutModule = person !== undefined && !person.hasApprovalsModule;
    return {
      ulid: link.ulid,
      recipientLabel: link.recipientName ?? link.recipientEmail ?? 'Link avulso',
      createdAtLabel: formatDateTimeIn(link.createdAt, state.timeZone),
      expiresAtLabel: formatDateTimeIn(link.expiresAt, state.timeZone),
      usesLabel: `${link.usedCount}/${link.maxUses} usos`,
      unavailableReason: reason === null ? null : MAGIC_LINK_REASONS[reason],
      hasRecipient: link.recipientName !== null || link.recipientEmail !== null,
      accessLabel: ApprovalLinkAccess.label(link.access),
      canRevoke: reason === null && can(ctx, approvalLinkPolicy, 'revoke', link),
      canReissue: reissuable && stillApproves && !withoutModule,
      reissueEmails: person?.receivesEmail === true,
      notApproverNote: !reissuable
        ? null
        : !stillApproves
          ? APPROVAL_MESSAGES.linkRecipientNotApprover
          : withoutModule && person !== undefined
            ? APPROVAL_ROLE_MESSAGES.noModuleForLink(person.name)
            : null,
    };
  });
}

export async function getPostApprovalPanel(
  ctx: RequestContext,
  postUlid: string,
  now: Date = new Date(),
): Promise<PostApprovalPanel> {
  const db = getDb();
  const post = await findPostByUlid(postUlid, db);
  assertCan(ctx, postPolicy, 'view', post);
  const client = await clientBasics(post.clientId, db);
  const timeZone = displayTimezone(client.timezone);
  const settings = await settingsOfClient(post.clientId, db);
  const history = await approvalsOfPost(post.id, db);
  const pending =
    history.find(
      (row) => row.status === ApprovalStatus.Pending && row.postVersion === post.currentVersion,
    ) ?? null;
  const decided = history.find((row) => ApprovalStatus.isDecision(row.status)) ?? null;
  const requester =
    pending?.requestedBy == null
      ? null
      : ((
          await db
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, pending.requestedBy))
            .limit(1)
        )[0]?.name ?? null);
  const canRequest = can(ctx, postPolicy, 'requestApproval', post);
  // Pessoas da aprovação (A1): "tem decisor" é o critério do envio (decide, com o módulo e
  // e-mail); sem ele, o envio gera o link avulso e a tela pergunta o acesso dele (A-D6).
  const { people } = await approvalPeopleOf(post.clientId, db);
  const hasApprovers = emailRecipients(people).some(isEffectiveDecider);
  const internalReview = settings?.internalReviewRequired === true;

  const clientArchived = client.deletedAt !== null;
  // Os links emitidos (destinatário, datas, usos) só são lidos para quem os
  // gere (ApprovalLinkPolicy `view`, AUTH-136), como na fila da agência: o
  // painel inteiro vai ao componente cliente, e esconder só na tela deixava
  // os dados no payload do navegador do criador (B-04).
  const canManageLinks = can(ctx, approvalLinkPolicy, 'view', { clientId: post.clientId });
  const linkRows = canManageLinks
    ? await db
        .select()
        .from(approvalLinks)
        .where(eq(approvalLinks.postId, post.id))
        .orderBy(desc(approvalLinks.createdAt), desc(approvalLinks.id))
        .limit(LINKS_PER_POST)
    : [];
  const links = toLinkRows(ctx, linkRows, {
    currentVersion: post.currentVersion,
    hasPending: pending !== null,
    clientArchived,
    people,
    timeZone,
    now,
  });
  // "Gerar link para {pessoa}" (A-D10): com pedido pendente da versão atual, para quem gere os
  // links; a pessoa sem o módulo aparece com o motivo, sem o botão.
  const personLinks: ApprovalPersonLinkOption[] =
    canManageLinks &&
    pending !== null &&
    !clientArchived &&
    can(ctx, approvalLinkPolicy, 'update', { clientId: post.clientId })
      ? people.map((person) => ({
          ulid: person.ulid,
          name: person.name,
          roleLabel: ApprovalRole.label(person.role),
          accessLabel: ApprovalLinkAccess.label(linkAccessFor(person.role)),
          withAccount: person.kind === 'member',
          receivesEmail: person.receivesEmail,
          note: person.hasApprovalsModule
            ? null
            : APPROVAL_ROLE_MESSAGES.noModuleForLink(person.name),
        }))
      : [];

  return {
    postUlid: post.ulid,
    status: post.status,
    version: post.currentVersion,
    approvalStatus: post.approvalStatus,
    pending:
      pending === null
        ? null
        : {
            requestedAtLabel: formatDateTimeIn(pending.requestedAt, timeZone),
            dueAtLabel: pending.dueAt === null ? null : formatDateTimeIn(pending.dueAt, timeZone),
            overdue: isApprovalOverdue(pending, now),
            requestedBy: requester,
          },
    lastDecision:
      decided === null || decided.decidedAt === null
        ? null
        : {
            label: `${decided.decidedByName ?? 'O cliente'} ${
              decided.status === ApprovalStatus.ChangesRequested
                ? `pediu ajustes na versão ${decided.postVersion}`
                : `${decisionVerb(decided.status)} a versão ${decided.postVersion}`
            } em ${formatDateTimeIn(decided.decidedAt, timeZone)}${
              decided.decidedVia === null
                ? ''
                : ` (${DecisionChannel.label(decided.decidedVia).toLowerCase()})`
            }.`,
            note: decided.decisionNote,
          },
    internalReviewRequired: internalReview,
    sendLabel:
      canRequest && !clientArchived
        ? approvalSendLabel(post.status, internalReview, pending !== null, hasApprovers)
        : null,
    sendNote: !canRequest ? NO_PERMISSION_NOTE : clientArchived ? CLIENT_ARCHIVED_NOTE : null,
    links,
    canManageLinks,
    hasApprovers,
    personLinks,
    ...(await revisionPanel(ctx, post, client.name)),
  };
}

/**
 * Blocos "Rodadas de ajuste" e "Entregas" da seção "Aprovação" (V-D3, V-D5 a V-D8): a contagem
 * com o limite lido na hora (o valor da rodada extra só para quem vê o comercial) e as entregas
 * da mais nova para a mais antiga, com o motivo de "Não contar" (só a agência vê esta seção).
 */
async function revisionPanel(
  ctx: RequestContext,
  post: { id: number; clientId: number; currentVersion: number },
  clientName: string,
): Promise<Pick<PostApprovalPanel, 'rounds' | 'deliveries' | 'canManageRounds'>> {
  const state = await revisionStateOfPost(getDb(), post);
  const showValue = isAgency(ctx) && allowsGlobally(ctx, WebappPermission.CommercialView);
  const reasons = new Map<number, string>();
  for (const row of state.rows) {
    if (row.roundExcludedReason !== null && !reasons.has(row.postVersion)) {
      reasons.set(row.postVersion, row.roundExcludedReason);
    }
  }
  const deliveries: DeliveryRowView[] = [...state.deliveries].reverse().map((delivery) => {
    const excluded = delivery.returns > 0 && delivery.excluded === delivery.returns;
    return {
      number: delivery.number,
      label: delivery.label,
      versionLabel: `versão ${delivery.postVersion}`,
      stateLabel: deliveryStateLabel(delivery.state),
      isRound: delivery.returns > 0,
      excluded,
      excludedReason: excluded ? (reasons.get(delivery.postVersion) ?? null) : null,
    };
  });
  return {
    rounds:
      state.deliveries.length === 0
        ? null
        : {
            text: agencyRoundsText(state.rounds, { showValue, clientName }),
            extra: state.rounds.isExtra,
          },
    deliveries,
    canManageRounds: can(ctx, approvalPolicy, 'manageRounds', { clientId: post.clientId }),
  };
}

function personRow(person: ApprovalPerson): ApprovalPersonRowView {
  return {
    kind: person.kind,
    ulid: person.ulid,
    name: person.name,
    email: person.kind === 'guest' ? person.email : null,
    phone: person.phone,
    role: person.role,
    roleLabel: ApprovalRole.label(person.role),
    chosenRole: person.chosenRole,
    receivesEmail: person.receivesEmail,
    chosenReceivesEmail: person.chosenReceivesEmail,
    canDecide: roleFitsAccount(person.accountRole, ApprovalRole.Decider),
    note: person.hasApprovalsModule ? null : APPROVAL_ROLE_MESSAGES.noApprovalsModule,
  };
}

/**
 * Seção "Pessoas da aprovação" da página do cliente (ESPEC-FASE-5, FA.5): as pessoas com conta
 * (papel efetivo, "recebe e-mail", módulo) e as sem conta, com a faixa "Qualquer decisor aprova".
 * Só para quem abre a página do cliente (`clientPolicy.open`); quem muda é quem tem
 * `clients.manage_team` no cliente (`approvalGuestPolicy`).
 */
export async function getApprovalPeopleSection(
  ctx: RequestContext,
  clientUlid: string,
): Promise<ApprovalPeopleSectionView> {
  const db = getDb();
  const client = await findClientByUlid(clientUlid, db);
  // A mesma regra da página do cliente (403 pela policy para cliente fora do alcance).
  assertCan(ctx, clientPolicy, 'open', client);
  const { people, shadowed } = await approvalPeopleOf(client.id, db);
  return {
    clientUlid: client.ulid,
    canManage: can(ctx, approvalGuestPolicy, 'update', { clientId: client.id }),
    hasDecider: emailRecipients(people).some(isEffectiveDecider),
    people: people.map(personRow),
    shadowed: shadowed.map(personRow),
  };
}
