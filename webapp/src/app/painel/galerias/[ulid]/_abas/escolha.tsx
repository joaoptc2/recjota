import {
  lancarCobrancaDasExtras,
  marcarAjuste,
  reabrirSelecao,
  registrarEscolhaPelaAgencia,
  responderAjuste,
} from '@/app/_actions/galleries';
import { ActionButton } from '@/components/feedback/page-feedback';
import { ActionFormDialog } from '@/components/galleries/admin/action-form-dialog';
import { CopyLightroomButton } from '@/components/galleries/admin/copy-lightroom-button';
import { buttonClasses } from '@/components/ui/button';
import { Badge, Card, EmptyState } from '@/components/ui/display';
import type { SelectionExtrasView } from '@/server/modules/galleries/extras';
import type {
  GalleryAdmin,
  GalleryCommentRow,
  GallerySelectionScreen,
  GallerySubmissionSummary,
} from '@/server/modules/galleries/queries';
import {
  GalleryCommentShortcut,
  GalleryMode,
  GalleryReviewerRole,
  GalleryStatus,
  GallerySubmissionChannel,
} from '@/shared/enums';
import { GALLERY_NEUTRAL_BADGE, GALLERY_ROUTES } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import { formatBrl } from '@/shared/rules/money';
import { GALLERY_ACTION_FIELDS as A } from '@/shared/schemas/galleries';

function photos(count: number): string {
  return count === 1 ? '1 foto' : `${count} fotos`;
}

/** "Dra. Ana enviou 27 fotos em 22/12 às 14:03 · 25 incluídas + 2 extras (R$ 80,00) · extras em aberto no financeiro". */
function submissionLine(submission: GallerySubmissionSummary, timeZone: string): string {
  const when = formatIn(submission.submittedAt, "dd/MM 'às' HH:mm", timeZone);
  const who =
    submission.channel === GallerySubmissionChannel.Agency
      ? `A agência registrou ${photos(submission.itemCount)}`
      : `${submission.submittedByName} enviou ${photos(submission.itemCount)}`;
  const parts = [`${who} em ${when}`];
  if (submission.includedCount !== null) {
    const included = Math.min(submission.itemCount, submission.includedCount);
    parts.push(
      submission.extraCount > 0
        ? `${included} incluídas + ${submission.extraCount} ${submission.extraCount === 1 ? 'extra' : 'extras'} (${formatBrl(submission.extraTotalCents)})`
        : `${included} incluídas`,
    );
  }
  const extras = extrasLabel(submission, timeZone);
  if (extras !== null) {
    parts.push(extras);
  }
  return parts.join(' · ');
}

/** "dd/mm" de uma data `yyyy-mm-dd` (dia do recebimento no financeiro). */
function dayMonth(isoDate: string): string {
  const [, month = '', day = ''] = isoDate.split('-');
  return `${day}/${month}`;
}

/**
 * Situação das extras da rodada (ESPEC-FASE-5, G5-D20): o "pago" vem do título no financeiro.
 * `covered` com data e sem título é a escolha antiga marcada paga antes da cobrança (legado) ou a
 * coberta pelo que já foi pago.
 */
function extrasLabel(submission: GallerySubmissionSummary, timeZone: string): string | null {
  switch (submission.extrasState) {
    case 'paid':
      return submission.extrasPaidOn === null
        ? 'extras pagas no financeiro'
        : `extras pagas no financeiro em ${dayMonth(submission.extrasPaidOn)}`;
    case 'partial':
      return 'extras pagas em parte no financeiro';
    case 'open':
      return 'extras em aberto no financeiro';
    case 'canceled':
      return 'cobrança das extras cancelada no financeiro';
    case 'not_billed':
      return 'extras sem cobrança no financeiro';
    case 'covered':
      return submission.extrasPaidAt === null
        ? 'extras cobertas'
        : `extras cobertas em ${formatIn(submission.extrasPaidAt, 'dd/MM', timeZone)}${submission.extrasPaidByName === null ? '' : ` por ${submission.extrasPaidByName}`}`;
    default:
      return null;
  }
}

/**
 * Aba **Escolha** (F.2.1-G): a escolha recebida ("Dra. Ana enviou 27 fotos em 22/12 às 14:03 · 25
 * incluídas + 2 extras (R$ 80,00) · extras em aberto no financeiro"), **Copiar nomes para o Lightroom**,
 * **Baixar CSV**, **Ver comprovante**, a cobrança das extras no financeiro ("Cobrança 2026/0123 · Em
 * aberto · vence 29/12", **Ver no financeiro**, **Lançar cobrança no financeiro**), **Reabrir seleção** (motivo
 * que o cliente vê e novo prazo opcional), **Registrar escolha pela agência** (para a escolha que
 * chegou por mensagem) e a lista **Ajustes pedidos** com **Responder** e **Ajuste feito**. As
 * rodadas anteriores ficam embaixo, cada uma com o comprovante.
 */
export function SelectionTab({
  admin,
  selection,
  extras = null,
}: {
  admin: GalleryAdmin;
  selection: GallerySelectionScreen;
  /** A cobrança das extras no financeiro (ESPEC-FASE-5, G.5); `null` sem extras. */
  extras?: SelectionExtrasView | null;
}) {
  const { gallery, client } = admin;
  if (gallery.mode === GalleryMode.Delivery) {
    return (
      <Card>
        <EmptyState
          title="Esta galeria é só de entrega"
          action={{ label: 'Ir para Entrega', href: GALLERY_ROUTES.show(gallery.ulid, 'entrega') }}
        >
          Não há escolha nesta galeria: as fotos vão direto para o cliente. Libere o download na aba
          Entrega.
        </EmptyState>
      </Card>
    );
  }
  const [latest, ...previous] = selection.submissions;
  const decider = admin.reviewers.find((reviewer) => reviewer.role === GalleryReviewerRole.Decider);
  const canReopen =
    admin.can.share &&
    (gallery.status === GalleryStatus.Submitted || gallery.status === GalleryStatus.Delivered);
  const canRegister = admin.can.share && gallery.status === GalleryStatus.Open;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {latest === undefined ? (
        <Card>
          <EmptyState title="A escolha ainda não chegou">
            {gallery.status === GalleryStatus.Draft
              ? 'Publique a galeria e mande o link para quem decide. Quando a escolha chegar, ela aparece aqui.'
              : `${selection.selectedCount === 0 ? 'Ninguém escolheu fotos ainda.' : `${photos(selection.selectedCount)} na escolha até agora.`} Quando ${decider?.name ?? 'quem decide'} enviar, a escolha aparece aqui. Se o cliente escolheu por mensagem, use "Registrar escolha pela agência".`}
          </EmptyState>
        </Card>
      ) : (
        <Card className="flex min-w-0 flex-col gap-3 p-4" data-testid="gallery-submission">
          <p className="eyebrow">ESCOLHA · RODADA {latest.round}</p>
          <p className="text-base font-medium [overflow-wrap:anywhere]">
            {submissionLine(latest, client.timeZone)}
          </p>
          {extras !== null && (
            <ul
              className="flex min-w-0 flex-col gap-1 text-sm [overflow-wrap:anywhere]"
              data-testid="gallery-extras"
            >
              {extras.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          {latest.reason !== null && (
            <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
              Motivo do registro: {latest.reason}
            </p>
          )}
          {latest.reopenedAt !== null && (
            <p className="text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
              Reaberta em {formatIn(latest.reopenedAt, 'dd/MM', client.timeZone)}
              {latest.reopenReason === null ? '.' : `: ${latest.reopenReason}`}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <CopyLightroomButton galleryUlid={gallery.ulid} />
            <a
              href={GALLERY_ROUTES.selectionCsv(gallery.ulid)}
              className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
              download
            >
              Baixar CSV
            </a>
            <a
              href={GALLERY_ROUTES.receipt(gallery.ulid, latest.round)}
              className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
            >
              Ver comprovante
            </a>
            {extras?.canBillLegacy && (
              <ActionButton
                action={lancarCobrancaDasExtras.bind(null, extras.submissionUlid)}
                confirm="Lançar no financeiro a cobrança das fotos extras desta escolha?"
                confirmLabel="Lançar cobrança"
                confirmVariant="primary"
              >
                Lançar cobrança no financeiro
              </ActionButton>
            )}
            {extras?.entryHref ? (
              <a
                href={extras.entryHref}
                className={buttonClasses('secondary', { className: 'px-3 py-1.5 text-xs' })}
              >
                Ver no financeiro
              </a>
            ) : null}
            {canReopen && (
              <ActionFormDialog
                triggerLabel="Reabrir seleção"
                title="Reabrir seleção"
                description="O cliente volta a poder mudar a escolha. O comprovante desta rodada continua guardado."
                action={reabrirSelecao.bind(null, gallery.ulid)}
                idPrefix="reabrir"
                submitLabel="Reabrir seleção"
                pendingLabel="Reabrindo…"
                testId="reopen-form"
                fields={[
                  {
                    name: A.reason,
                    label: 'Motivo (o cliente vai ver)',
                    kind: 'textarea',
                    required: true,
                    maxLength: GALLERY_LIMITS.reopenReasonMax,
                  },
                  {
                    name: A.newDueLocal,
                    label: 'Novo prazo para escolher (opcional)',
                    kind: 'datetime-local',
                    hint: `No fuso do cliente. Vazio: sem prazo novo.`,
                  },
                ]}
              />
            )}
          </div>
        </Card>
      )}

      {canRegister && (
        <Card className="flex min-w-0 flex-col gap-2 p-4">
          <h2 className="text-base font-semibold">Escolha que chegou por mensagem</h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Cole os números ou os nomes das fotos que o cliente mandou ("12, 15 e 33" ou "IMG_1203
            IMG_1207"). A escolha fica registrada como feita pela agência, com o motivo.
          </p>
          <div>
            <ActionFormDialog
              triggerLabel="Registrar escolha pela agência"
              title="Registrar escolha pela agência"
              description={`A galeria tem ${photos(selection.itemCount)}, numeradas de 1 a ${selection.itemCount}.`}
              action={registrarEscolhaPelaAgencia.bind(null, gallery.ulid)}
              idPrefix="registrar"
              submitLabel="Registrar escolha"
              pendingLabel="Registrando…"
              testId="register-form"
              hidden={{ [A.expectedSelectionVersion]: String(selection.selectionVersion) }}
              fields={[
                {
                  name: A.pasted,
                  label: 'Fotos escolhidas (números ou nomes)',
                  kind: 'textarea',
                  required: true,
                  placeholder: '12, 15, 33 ou IMG_1203 IMG_1207',
                },
                {
                  name: A.reason,
                  label: 'Motivo do registro',
                  required: true,
                  maxLength: GALLERY_LIMITS.registerReasonMax,
                  placeholder: 'Ex.: o cliente mandou a lista pelo WhatsApp',
                },
              ]}
            />
          </div>
        </Card>
      )}

      <Card className="flex min-w-0 flex-col gap-3 p-4">
        <h2 className="text-base font-semibold">Ajustes pedidos</h2>
        {selection.comments.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Nenhum ajuste pedido. Quando o cliente pedir um ajuste numa foto ("Clarear", "Retocar
            pele"…), ele aparece aqui para você responder e marcar como feito.
          </p>
        ) : (
          <ul
            className="flex flex-col divide-y divide-slate-200 dark:divide-slate-800"
            data-testid="gallery-comments"
          >
            {selection.comments.map((comment) => (
              <CommentRow
                key={comment.ulid}
                comment={comment}
                timeZone={client.timeZone}
                canReply={admin.can.manage}
              />
            ))}
          </ul>
        )}
      </Card>

      {previous.length > 0 && (
        <Card className="flex min-w-0 flex-col gap-2 p-4">
          <h2 className="text-base font-semibold">Rodadas anteriores</h2>
          <ul className="flex flex-col gap-2">
            {previous.map((submission) => (
              <li key={submission.ulid} className="flex min-w-0 flex-col gap-1 text-sm">
                <p className="[overflow-wrap:anywhere]">
                  <span className="font-mono text-xs">RODADA {submission.round}</span> ·{' '}
                  {submissionLine(submission, client.timeZone)}
                </p>
                {submission.reopenReason !== null && (
                  <p className="text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                    Reaberta: {submission.reopenReason}
                  </p>
                )}
                <a
                  href={GALLERY_ROUTES.receipt(gallery.ulid, submission.round)}
                  className="font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
                >
                  Ver comprovante da rodada {submission.round}
                </a>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function CommentRow({
  comment,
  timeZone,
  canReply,
}: {
  comment: GalleryCommentRow;
  timeZone: string;
  canReply: boolean;
}) {
  const text = [
    comment.shortcut === null ? null : GalleryCommentShortcut.label(comment.shortcut),
    comment.body,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="flex min-w-0 flex-col gap-1.5 py-3" data-testid="gallery-comment">
      <p className="font-mono text-xs text-slate-600 tabular-nums dark:text-slate-300">
        FOTO {comment.itemNumber} · RODADA {comment.round}
      </p>
      <p className="text-sm font-medium [overflow-wrap:anywhere]">{comment.itemFilename}</p>
      <p className="text-sm [overflow-wrap:anywhere]">
        <span className="font-medium">{comment.authorName}</span>
        {comment.fromAgency ? ' (agência)' : ''}: {text}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-600 dark:text-slate-300">
          {formatIn(comment.createdAt, "dd/MM 'às' HH:mm", timeZone)}
        </span>
        {!comment.fromAgency && comment.resolved && (
          <Badge classes={GALLERY_NEUTRAL_BADGE}>Ajuste feito</Badge>
        )}
      </div>
      {canReply && !comment.fromAgency && (
        <div className="flex flex-wrap gap-2">
          <ActionFormDialog
            triggerLabel="Responder"
            title={`Responder sobre ${comment.itemFilename}`}
            description="A resposta aparece para o cliente junto da foto."
            action={responderAjuste.bind(null, comment.itemUlid)}
            idPrefix={`responder-${comment.ulid}`}
            submitLabel="Enviar resposta"
            fields={[
              {
                name: A.body,
                label: 'Resposta',
                kind: 'textarea',
                required: true,
                maxLength: GALLERY_LIMITS.commentMax,
              },
            ]}
          />
          <ActionButton action={marcarAjuste.bind(null, comment.ulid, !comment.resolved)}>
            {comment.resolved ? 'Marcar como pendente' : 'Ajuste feito'}
          </ActionButton>
        </div>
      )}
    </li>
  );
}
