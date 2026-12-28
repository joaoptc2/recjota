import 'server-only';
import { getRequestMeta } from '@/server/auth/request-meta';
import { getRequestContext } from '@/server/authz/context';
import {
  type ActionFailure,
  type ActionResult,
  actionFailure,
  formText,
} from '@/server/lib/action-result';
import { ValidationError } from '@/server/lib/errors';
import type {
  IssuedLink,
  MagicLinkCommentData,
  MagicLinkDecisionData,
} from '@/shared/approvals-view';
import { approvalSentNoticeUrl } from '@/shared/panel-notices';
import { POST_ROUTES } from '@/shared/posts-view';
import { withRefreshHint } from '@/shared/rules/approval-queue';
import { APPROVAL_ROLE_MESSAGES } from '@/shared/rules/approval-roles';
import { APPROVAL_MESSAGES } from '@/shared/rules/approvals';
import { APPROVAL_FORM_FIELDS as F, APPROVAL_PEOPLE_FIELDS as P } from '@/shared/schemas/approvals';
import { POST_FORM_FIELDS } from '@/shared/schemas/posts';
import { commentByMagicLink, createPostComment, setCommentDone } from './actions/comment';
import { approveAllPending, decideByMagicLink, decideFromPortal } from './actions/decide';
import { issuePersonApprovalLink, reissueApprovalLink, revokeApprovalLink } from './actions/links';
import { removeApprovalGuest, saveApprovalGuest, setMemberApprovalRole } from './actions/people';
import { setRevisionRoundCounted } from './actions/rounds';
import { saveAndSubmitForApproval, submitPostForApproval } from './actions/submit';
import { throttleMagicLink } from './magic-link';

/**
 * Funções prontas para as Server Actions de aprovação (`src/app/_actions/approvals.ts`):
 * recebem o FormData, chamam o caso de uso e devolvem `ActionResult` em
 * pt-BR. Erro de domínio vira mensagem na tela (nunca erro 500, nunca o
 * texto cru da máquina de estados).
 */

/**
 * Decisão pelo link mágico. Conta uma das 10 requisições por hora do IP
 * (como o POST do Laravel). O que a pessoa digitou volta no erro, para não
 * se perder (no Laravel a nota voltava vazia, APROVACAO-079).
 */
export async function decideByMagicLinkAction(
  token: string,
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult<MagicLinkDecisionData>> {
  const values = {
    note: formText(formData, F.note) ?? '',
    name: formText(formData, F.name) ?? '',
  };
  try {
    const meta = await getRequestMeta();
    await throttleMagicLink(meta.ip);
    const result = await decideByMagicLink(
      token,
      {
        postUlid: formText(formData, F.postUlid),
        decision: formText(formData, F.decision),
        note: formText(formData, F.note),
        name: formText(formData, F.name),
        // Só o lote manda (a versão do cartão); o link de um post é preso à versão.
        expectedVersion: formText(formData, F.expectedVersion),
      },
      now,
    );
    return { ok: true, message: result.message, data: result.data };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

function composerInput(formData: FormData) {
  const F2 = POST_FORM_FIELDS;
  const list = (name: string) =>
    formData.getAll(name).filter((value): value is string => typeof value === 'string');
  return {
    clientUlid: formText(formData, F2.clientUlid),
    postUlid: formText(formData, F2.postUlid),
    expectedVersion: formText(formData, F2.expectedVersion),
    expectedLockVersion: formText(formData, F2.expectedLockVersion),
    expectedStatus: formText(formData, F.expectedStatus),
    type: formText(formData, F2.type),
    caption: formText(formData, F2.caption),
    firstComment: formText(formData, F2.firstComment),
    socialAccount: formText(formData, F2.socialAccount),
    campaign: formText(formData, F2.campaign),
    scheduledAt: formText(formData, F2.scheduledAt),
    media: list(F2.media),
    extraAccounts: list(F2.extraAccounts),
  };
}

/**
 * "Enviar para aprovação" do composer (POSTS-075 a POSTS-077): salva e envia
 * na mesma transação e leva à página do post com o retorno do envio
 * (APROVACAO-049, APROVACAO-050).
 */
export async function submitFromComposerAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await saveAndSubmitForApproval(ctx, composerInput(formData), now);
    return {
      ok: true,
      redirectTo: approvalSentNoticeUrl(POST_ROUTES.show(result.post.ulid), {
        outcome: result.outcome,
        emails: result.emails,
        withoutApprover: result.withoutApprover,
        emailsFailed: result.emailsFailed,
      }),
    };
  } catch (error) {
    return withBlockers(error);
  }
}

export interface SubmitPanelData {
  links: IssuedLink[];
}

/** "Enviar para aprovação" / "Reenviar link" / "Gerar link" da página do post. */
export async function submitFromPostPageAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult<SubmitPanelData>> {
  try {
    return await submitFromPostPage(formData, now);
  } catch (error) {
    return withBlockers(error);
  }
}

/**
 * Recusa por bloqueios: a lista "Resolva antes de enviar para aprovação"
 * vem em `errors.blockers`, para a tela mostrar o que falta (o contrato de
 * `approval-readiness.ts` a leva em `details.blockers`).
 */
export function withBlockers(error: unknown): ActionFailure {
  const failure = actionFailure(error);
  const blockers = error instanceof ValidationError ? error.details?.blockers : undefined;
  if (Array.isArray(blockers) && blockers.length > 0) {
    return { ...failure, errors: { ...failure.errors, blockers: blockers.map(String) } };
  }
  return failure;
}

async function submitFromPostPage(
  formData: FormData,
  now: Date,
  channel: 'page' | 'queue' = 'page',
): Promise<ActionResult<SubmitPanelData>> {
  const ctx = await getRequestContext();
  const result = await submitPostForApproval(
    ctx,
    {
      postUlid: formText(formData, F.postUlid),
      expectedVersion: formText(formData, F.expectedVersion),
      expectedStatus: formText(formData, F.expectedStatus),
      // "Gerar link" sem decisor: o acesso do link avulso (A-D6); sem o campo, para decidir.
      anonymousAccess: formText(formData, P.anonymousAccess),
    },
    now,
  );
  let message: string;
  if (result.outcome === 'internal_review') {
    message = APPROVAL_MESSAGES.sentToInternalReview;
  } else if (result.withoutApprover) {
    message = APPROVAL_MESSAGES.linkWithoutApprover;
  } else if (result.emailsFailed > 0) {
    // O e-mail não entrou na fila (B-14): nada de "a caminho"; os links estão abaixo.
    message = APPROVAL_MESSAGES.emailNotSent(result.emailsFailed, !result.approvalCreated);
  } else if (channel === 'queue') {
    // Os textos da fila do Laravel (APROVACAO-082): quantas pessoas receberam o link.
    message = APPROVAL_MESSAGES.linksSent(result.links.length);
  } else if (result.approvalCreated) {
    message = APPROVAL_MESSAGES.sentToClient(result.emails);
  } else {
    message = APPROVAL_MESSAGES.resent(result.emails);
  }
  return { ok: true, message, data: { links: result.links } };
}

/**
 * "Enviar para aprovação"/"Reenviar link"/"Enviar ao cliente" do cartão da
 * fila da agência (`ApprovalQueue::send`, APROVACAO-082, APROVACAO-094): o
 * mesmo caso de uso da página do post (situação e versão da tela, bloqueios
 * recalculados no servidor), com os textos da fila.
 */
export async function submitFromQueueAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult<SubmitPanelData>> {
  try {
    return await submitFromPostPage(formData, now, 'queue');
  } catch (error) {
    return withBlockers(error);
  }
}

/**
 * Decisão na fila (portal do cliente e, para owner/admin, a da agência,
 * `ApprovalQueue::decide`, APROVACAO-083): canal `portal`, com a versão que o
 * cartão mostrava. O "Comentário da decisão" volta no erro, para não se
 * perder; a recusa porque a situação mudou por fora diz para atualizar a
 * página.
 */
export async function decideFromQueueAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult> {
  const values = { note: formText(formData, F.note) ?? '' };
  try {
    const ctx = await getRequestContext();
    const result = await decideFromPortal(
      ctx,
      {
        postUlid: formText(formData, F.postUlid),
        decision: formText(formData, F.decision),
        note: formText(formData, F.note),
        expectedVersion: formText(formData, F.expectedVersion),
      },
      now,
    );
    return { ok: true, message: result.message };
  } catch (error) {
    const failure = actionFailure(error, { values });
    // A mensagem geral é a do campo quando há uma (o cartão a mostra junto do botão; a da nota
    // fica também abaixo do campo), senão a recusa com o próximo passo.
    const fieldMessage = failure.errors[F.decision]?.[0] ?? failure.errors[F.note]?.[0];
    return { ...failure, message: fieldMessage ?? withRefreshHint(failure.message) };
  }
}

/**
 * "Aprovar todos" do portal (`ApprovalQueue::approveAll`, APROVACAO-084,
 * APROVACAO-096): os posts e as versões que a lista mostrava
 * (`item` = `ulid:versão`); um post que mudou de versão desde então fica de
 * fora, e a mensagem diz quantos.
 */
export async function approveAllAction(
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const items = formData.getAll(F.item).filter((value) => typeof value === 'string');
    const result = await approveAllPending(ctx, { items }, now);
    // Nada aprovado é recusa (alerta vermelho), não sucesso: no Laravel "Nada pendente
    // para aprovar." saía no mesmo alerta verde do sucesso (APROVACAO-205).
    return result.approved > 0
      ? { ok: true, message: result.message }
      : { ok: false, message: result.message, errors: {}, status: 409 };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Revogar" de um link da seção "Aprovação" (ULID ligado ao botão). */
export async function revokeLinkAction(linkUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await revokeApprovalLink(ctx, { linkUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Reemitir" de um link da seção "Aprovação" (ULID ligado ao botão), com o link novo. */
export async function reissueLinkAction(linkUlid: string): Promise<ActionResult<SubmitPanelData>> {
  try {
    const ctx = await getRequestContext();
    const result = await reissueApprovalLink(ctx, { linkUlid });
    // O link novo leva o destinatário do reemitido (e-mail, só o nome ou nenhum): o link só com
    // nome continua sendo de uma pessoa e recebe o texto "desta pessoa", como o diálogo dele
    // promete; antes saía avulso e o retorno dizia que os avulsos do post caíram (LT-01).
    const avulso = result.link.recipientEmail === null && result.link.recipientName === null;
    // O lote revoga os links de lote da pessoa no cliente inteiro: o texto não fala
    // em "este post" (B-13).
    const message = result.batch
      ? avulso
        ? APPROVAL_MESSAGES.linkReissuedBatchAvulso
        : APPROVAL_MESSAGES.linkReissuedBatch
      : result.emailFailed
        ? APPROVAL_MESSAGES.linkReissuedEmailFailed
        : result.emailed
          ? APPROVAL_MESSAGES.linkReissuedEmailed
          : avulso
            ? APPROVAL_MESSAGES.linkReissuedAvulso
            : APPROVAL_MESSAGES.linkReissued;
    return { ok: true, message, data: { links: [result.link] } };
  } catch (error) {
    return actionFailure(error);
  }
}

/**
 * Comentário na conversa do post. No erro, o texto **e a marca "Interno"**
 * voltam em `values`: o formulário os repõe (o React 19 recria os campos não
 * controlados depois do envio, e a marca perdida fazia o texto corrigido sair
 * público, para o cliente).
 */
export async function commentAction(formData: FormData): Promise<ActionResult> {
  const body = formText(formData, F.body) ?? '';
  const internal = formData.get(F.internal) !== null ? '1' : '';
  // Revisão de vídeo (trilha V): o momento e a mídia também voltam no erro.
  const timecode = formText(formData, F.timecode) ?? '';
  const mediaUlid = formText(formData, F.mediaUlid) ?? '';
  try {
    const ctx = await getRequestContext();
    const result = await createPostComment(ctx, {
      postUlid: formText(formData, F.postUlid),
      body: formText(formData, F.body),
      internal: formText(formData, F.internal),
      mediaUlid: formText(formData, F.mediaUlid),
      timecode: formText(formData, F.timecode),
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { body, internal, timecode, mediaUlid } });
  }
}

// ---------------------------------------------------------------------------
// Revisão de vídeo (ESPEC-FASE-5, trilha V)

/**
 * "Comentar neste momento" pelo link mágico (V-D12): sem login, não gasta uso do link e tem
 * limites próprios (por IP e por link). O texto, o nome e o momento voltam no erro: o que a pessoa
 * escreveu continua no campo.
 */
export async function magicLinkCommentAction(
  token: string,
  formData: FormData,
  now: Date = new Date(),
): Promise<ActionResult<MagicLinkCommentData>> {
  const values = {
    body: formText(formData, F.body) ?? '',
    name: formText(formData, F.name) ?? '',
    timecode: formText(formData, F.timecode) ?? '',
    mediaUlid: formText(formData, F.mediaUlid) ?? '',
  };
  try {
    const meta = await getRequestMeta();
    const result = await commentByMagicLink(
      token,
      {
        postUlid: formText(formData, F.postUlid),
        body: formText(formData, F.body),
        name: formText(formData, F.name),
        mediaUlid: formText(formData, F.mediaUlid),
        timecode: formText(formData, F.timecode),
        expectedVersion: formText(formData, F.expectedVersion),
      },
      { ip: meta.ip, now },
    );
    return { ok: true, message: result.message, data: result.data };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

/** "Marcar como feito" / "Desfazer feito" num pedido do cliente (V-D14). */
export async function commentDoneAction(
  postUlid: string,
  commentUlid: string,
  done: boolean,
): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await setCommentDone(ctx, { postUlid, commentUlid, done });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Não contar esta rodada" / "Contar esta rodada de novo" (V-D8); o motivo volta no erro. */
export async function revisionRoundAction(
  postUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const reason = formText(formData, F.reason) ?? '';
  try {
    const ctx = await getRequestContext();
    const result = await setRevisionRoundCounted(ctx, {
      postUlid,
      delivery: formText(formData, F.delivery),
      counted: formText(formData, F.counted),
      reason: formText(formData, F.reason),
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values: { reason } });
  }
}

// ---------------------------------------------------------------------------
// Pessoas da aprovação (ESPEC-FASE-5, trilha A1)

/**
 * "Gerar link para {pessoa}" na página do post (A-D10): o link pessoal com o acesso do papel. O
 * retorno diz o acesso e se o e-mail saiu; o link vem em `data` para copiar ou mandar por WhatsApp.
 */
export async function issuePersonLinkAction(
  postUlid: string,
  personUlid: string,
  expectedVersion: number,
): Promise<ActionResult<SubmitPanelData>> {
  try {
    const ctx = await getRequestContext();
    const result = await issuePersonApprovalLink(ctx, { postUlid, personUlid, expectedVersion });
    const message = result.emailFailed
      ? APPROVAL_ROLE_MESSAGES.personLinkEmailFailed(result.personName)
      : APPROVAL_ROLE_MESSAGES.personLinkIssued(
          result.personName,
          result.link.accessLabel,
          result.emailed,
        );
    return { ok: true, message, data: { links: [result.link] } };
  } catch (error) {
    return actionFailure(error);
  }
}

/** "Mudar papel" de uma pessoa com conta (papel e "recebe e-mail" na aprovação do cliente). */
export async function setMemberApprovalRoleAction(
  clientUlid: string,
  userUlid: string,
  formData: FormData,
): Promise<ActionResult> {
  const values = {
    role: formText(formData, P.role) ?? '',
    receivesEmail: formText(formData, P.receivesEmail) ?? '',
  };
  try {
    const ctx = await getRequestContext();
    const result = await setMemberApprovalRole(ctx, {
      clientUlid,
      userUlid,
      role: values.role,
      receivesEmail: values.receivesEmail,
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

/** "Adicionar pessoa sem conta" e a edição dela (o `guestUlid` vazio cadastra). */
export async function saveApprovalGuestAction(
  clientUlid: string,
  guestUlid: string | null,
  formData: FormData,
): Promise<ActionResult> {
  const values = {
    name: formText(formData, P.name) ?? '',
    email: formText(formData, P.email) ?? '',
    phone: formText(formData, P.phone) ?? '',
    role: formText(formData, P.role) ?? '',
    receivesEmail: formData.get(P.receivesEmail) !== null ? '1' : '',
  };
  try {
    const ctx = await getRequestContext();
    const result = await saveApprovalGuest(ctx, {
      clientUlid,
      guestUlid,
      name: values.name,
      email: values.email,
      phone: values.phone,
      role: values.role,
      receivesEmail: values.receivesEmail === '1',
    });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error, { values });
  }
}

/** "Remover" uma pessoa sem conta (ULID ligado ao botão; o diálogo confirma antes). */
export async function removeApprovalGuestAction(guestUlid: string): Promise<ActionResult> {
  try {
    const ctx = await getRequestContext();
    const result = await removeApprovalGuest(ctx, { guestUlid });
    return { ok: true, message: result.message };
  } catch (error) {
    return actionFailure(error);
  }
}
