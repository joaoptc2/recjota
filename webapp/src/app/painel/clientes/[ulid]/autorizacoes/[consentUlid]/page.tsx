import type { Metadata } from 'next';
import Link from 'next/link';
import {
  desligarMidiaAutorizacao,
  registrarRetirada,
  revogarAutorizacao,
} from '@/app/_actions/consents';
import {
  ConsentDeleteButton,
  ConsentFileUpload,
} from '@/components/consents/consent-detail-actions';
import { ConsentForm } from '@/components/consents/consent-form';
import { consentStatusBadgeClasses } from '@/components/consents/status-badge';
import { ActionButton, PageFeedbackProvider } from '@/components/feedback/page-feedback';
import { BackLink } from '@/components/layout/back-link';
import { PageHeader } from '@/components/layout/page-header';
import { Alert, Badge, Card } from '@/components/ui/display';
import { titleOrHttpInterrupt, withPageErrors } from '@/server/lib/page-guards';
import { presenceLabel } from '@/server/modules/consents/library';
import { loadImageConsent } from '@/server/modules/consents/queries';
import { requireAgencyContext } from '@/server/modules/shell/guards';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { panelNoticeText } from '@/shared/panel-notices';
import { CONSENT_MESSAGES, CONSENT_ROUTES, withPatientFilter } from '@/shared/rules/consents';

type Props = {
  params: Promise<{ ulid: string; consentUlid: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Título da aba: o nome de quem aparece, ou o do 403/404 quando a leitura nega (B-26). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const ctx = await requireAgencyContext();
  const { ulid, consentUlid } = await params;
  return titleOrHttpInterrupt(
    () => loadImageConsent(ctx, { cliente: ulid, termo: consentUlid }),
    (detail) => `Autorização de ${detail.consent.subjectName}`,
  );
}

const LINK_CLASSES =
  'font-medium text-brand-700 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:text-brand-300';

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function Term({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="font-medium text-slate-600 dark:text-slate-400">{label}</dt>
      <dd className="mt-0.5 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
 * `/painel/clientes/<ulid>/autorizacoes/<consentUlid>` (ESPEC-FASE-5, C.5; trilha C1): o termo de
 * quem aparece na imagem. Dados do termo, "Baixar termo" (o arquivo sai pela rota com a policy, sem
 * o nome original), anexar ou trocar o termo (foto do celular vale), as mídias ligadas com
 * "Desligar" (a ligação é feita na Biblioteca, "Ligar autorização"), os posts publicados que
 * precisam sair do ar com "Já retirei do ar", "Revogar autorização" (diz quantos posts voltam a
 * rascunho e quantos vão para a retirada) e "Excluir autorização". Sem `consents.view` → 403.
 */
export default async function ConsentDetailPage({ params, searchParams }: Props) {
  const ctx = await requireAgencyContext();
  const { ulid, consentUlid } = await params;
  const query = await searchParams;
  const detail = await withPageErrors(() =>
    loadImageConsent(ctx, { cliente: ulid, termo: consentUlid }),
  );
  const { consent, client, permissions } = detail;
  const listHref = CONSENT_ROUTES.list(client.ulid);
  const libraryHref = withPatientFilter(
    MEDIA_ROUTES.library({ cliente: client.ulid }),
    'sem-autorizacao',
  );

  return (
    <>
      <BackLink href={listHref}>Autorizações de imagem</BackLink>
      <PageFeedbackProvider initial={panelNoticeText(query.aviso)} consumeUrlNotice>
        <PageHeader
          titleOnMobile
          title={consent.subjectName}
          subtitle={`Autorização de imagem · ${client.name}`}
          actions={
            <Badge
              classes={consentStatusBadgeClasses(consent.status)}
              className="shrink-0"
              data-testid="consent-status"
            >
              {consent.statusLabel}
            </Badge>
          }
        />
        <div className="mt-4 space-y-4 lg:mt-6">
          {consent.status === 'incomplete' && (
            <Alert type="info" live={false}>
              {CONSENT_MESSAGES.incomplete}
            </Alert>
          )}
          {consent.status === 'expired' && (
            <Alert type="error" live={false}>
              Esta autorização venceu em {consent.validUntilLabel}. As mídias ligadas não podem ser
              publicadas. Cadastre um termo novo e ligue as mídias a ele.
            </Alert>
          )}
          {consent.expiringSoon && (
            <Alert type="info" live={false}>
              Esta autorização vence em {consent.validUntilLabel}. Peça um termo novo para continuar
              usando as imagens depois dessa data.
            </Alert>
          )}
          {client.archived && (
            <Alert type="info" live={false}>
              Este cliente está arquivado: dá para revogar, excluir e registrar retiradas, mas não
              editar, anexar nem ligar mídias. Reative o cliente para continuar.
            </Alert>
          )}

          <Card className="space-y-3 p-4 sm:p-6">
            <h2 className="text-base font-semibold">Termo</h2>
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <Term label="Quem aparece">
                {consent.subjectKindLabel}
                {consent.subjectIsMinor && ' · menor de idade'}
              </Term>
              {consent.guardianName !== null && (
                <Term label="Responsável que assinou">{consent.guardianName}</Term>
              )}
              <Term label="Assinado em">{consent.signedOnLabel}</Term>
              <Term label="Validade">{consent.validUntilLabel}</Term>
              <Term label="Canais">{consent.channelLabels.join(', ')}</Term>
              <Term label="Cadastrada em">{consent.createdAtLabel}</Term>
            </dl>
            <div className="text-sm">
              <p className="font-medium text-slate-600 dark:text-slate-400">Finalidade</p>
              <p className="mt-0.5 whitespace-pre-line [overflow-wrap:anywhere]">
                {consent.purpose}
              </p>
            </div>
            {consent.revokedAtLabel !== null && (
              <div className="text-sm" data-testid="consent-revoked">
                <p className="font-medium text-slate-600 dark:text-slate-400">Revogada</p>
                <p className="mt-0.5 [overflow-wrap:anywhere]">
                  {consent.revokedAtLabel}
                  {consent.revokedByName !== null && ` por ${consent.revokedByName}`}
                </p>
                {consent.revocationNote !== null && (
                  <p className="mt-0.5 whitespace-pre-line [overflow-wrap:anywhere]">
                    {consent.revocationNote}
                  </p>
                )}
              </div>
            )}
          </Card>

          <Card className="space-y-3 p-4 sm:p-6">
            <h2 className="text-base font-semibold">Termo assinado</h2>
            {consent.fileUrl !== null ? (
              <p className="text-sm">
                <a
                  href={consent.fileUrl}
                  download
                  className={`inline-flex min-h-11 items-center ${LINK_CLASSES}`}
                  data-testid="consent-file-download"
                >
                  Baixar termo
                </a>
              </p>
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-200">
                Nenhum arquivo anexado ainda.
              </p>
            )}
            {permissions.canUpload ? (
              <ConsentFileUpload
                uploadUrl={CONSENT_ROUTES.upload(consent.ulid)}
                hasFile={consent.hasFile}
              />
            ) : (
              consent.hasFile &&
              consent.inUse &&
              permissions.canManage && (
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {CONSENT_MESSAGES.fileInUse}
                </p>
              )
            )}
          </Card>

          <Card className="space-y-3 p-4 sm:p-6" data-testid="consent-media">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 className="text-base font-semibold">Mídias ligadas</h2>
              {permissions.canLink && (
                <Link href={libraryHref} prefetch={false} className={`text-sm ${LINK_CLASSES}`}>
                  Ligar mídias na Biblioteca
                </Link>
              )}
            </div>
            {detail.media.length === 0 ? (
              <p className="text-sm text-slate-700 dark:text-slate-200">
                Nenhuma mídia ligada.{' '}
                {permissions.canLink
                  ? 'Na Biblioteca, abra a foto ou o vídeo com o paciente e use "Ligar autorização".'
                  : 'Quem cuida das autorizações liga as mídias pela Biblioteca.'}
              </p>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                {detail.media.map((media) => (
                  <li
                    key={media.ulid}
                    data-consent-media={media.ulid}
                    className="flex min-w-0 flex-wrap items-center gap-3 py-3"
                  >
                    {media.thumbUrl !== null ? (
                      // biome-ignore lint/performance/noImgElement: miniatura pela rota com policy (sem otimização do Next)
                      <img
                        src={media.thumbUrl}
                        alt=""
                        width={56}
                        height={56}
                        loading="lazy"
                        className="size-14 shrink-0 rounded-md bg-slate-100 object-cover dark:bg-slate-800"
                      />
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex size-14 shrink-0 items-center justify-center rounded-md bg-slate-100 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {media.isImage ? 'Foto' : 'Vídeo'}
                      </span>
                    )}
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="font-medium [overflow-wrap:anywhere]">{media.filename}</p>
                      <p className="text-slate-600 dark:text-slate-400">
                        {presenceLabel(media.presence)}
                        {media.inFlightPosts > 0 &&
                          ` · ${plural(media.inFlightPosts, 'post em andamento', 'posts em andamento')}`}
                        {media.publishedPosts > 0 &&
                          ` · ${plural(media.publishedPosts, 'post publicado', 'posts publicados')}`}
                      </p>
                    </div>
                    {permissions.canManage && media.publishedPosts === 0 && (
                      <ActionButton
                        action={desligarMidiaAutorizacao.bind(null, consent.ulid, media.ulid)}
                        confirm={`Desligar ${media.filename} desta autorização?${media.inFlightPosts > 0 ? ' Se a mídia ficar sem autorização válida, os posts em andamento com ela voltam para rascunho.' : ''}`}
                        confirmLabel="Desligar"
                        pendingLabel="Desligando…"
                        className="min-h-11 px-3 py-1.5 text-sm"
                      >
                        Desligar
                      </ActionButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {(detail.pendingTakedowns.length > 0 || detail.doneTakedowns.length > 0) && (
            <Card className="space-y-3 p-4 sm:p-6" data-testid="consent-takedowns">
              <h2 className="text-base font-semibold">Posts publicados para retirar do ar</h2>
              {detail.pendingTakedowns.length > 0 ? (
                <>
                  <p className="text-sm text-slate-700 dark:text-slate-200">
                    A RecJota não apaga posts no Instagram. Retire cada post à mão no Instagram e
                    depois toque em "Já retirei do ar".
                  </p>
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                    {detail.pendingTakedowns.map((post) => (
                      <li
                        key={post.postUlid}
                        data-takedown={post.postUlid}
                        className="flex min-w-0 flex-wrap items-center gap-3 py-3"
                      >
                        <div className="min-w-0 flex-1 text-sm">
                          <p className="[overflow-wrap:anywhere]">
                            {post.excerpt || 'Post sem legenda'}
                          </p>
                          <p className="mt-0.5 text-slate-600 dark:text-slate-400">
                            {post.publishedAtLabel !== null
                              ? `Publicado em ${post.publishedAtLabel}`
                              : 'Publicado'}
                            {' · '}
                            <Link href={post.postUrl} prefetch={false} className={LINK_CLASSES}>
                              Abrir post
                            </Link>
                            {post.permalink !== null && (
                              <>
                                {' · '}
                                <a
                                  href={post.permalink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className={LINK_CLASSES}
                                >
                                  Ver no Instagram
                                </a>
                              </>
                            )}
                          </p>
                        </div>
                        {permissions.canAcknowledge && (
                          <ActionButton
                            action={registrarRetirada.bind(null, consent.ulid, post.postUlid, null)}
                            confirm="Confirma que este post já saiu do ar no Instagram?"
                            confirmLabel="Já retirei do ar"
                            confirmVariant="primary"
                            pendingLabel="Registrando…"
                            className="min-h-11 px-3 py-1.5 text-sm"
                          >
                            Já retirei do ar
                          </ActionButton>
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-sm text-slate-700 dark:text-slate-200">
                  Todos os posts publicados com estas mídias já foram retirados do ar.
                </p>
              )}
              {detail.doneTakedowns.length > 0 && (
                <div className="text-sm">
                  <p className="font-medium text-slate-600 dark:text-slate-400">Já retirados</p>
                  <ul className="mt-1 space-y-1">
                    {detail.doneTakedowns.map((done) => (
                      <li key={done.postUlid} className="[overflow-wrap:anywhere]">
                        <Link href={done.postUrl} prefetch={false} className={LINK_CLASSES}>
                          Post
                        </Link>{' '}
                        retirado por {done.byName} em {done.atLabel}
                        {done.note !== null && ` — ${done.note}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

          {permissions.canEdit && (
            <Card className="space-y-3 p-4 sm:p-6">
              <h2 className="text-base font-semibold">Editar autorização</h2>
              {consent.inUse && (
                <p className="text-sm text-slate-600 dark:text-slate-400">
                  {CONSENT_MESSAGES.inUse}
                </p>
              )}
              <ConsentForm
                clientUlid={client.ulid}
                consentUlid={consent.ulid}
                initial={{
                  subjectKind: consent.subjectKind,
                  subjectName: consent.subjectName,
                  subjectIsMinor: consent.subjectIsMinor,
                  guardianName: consent.guardianName ?? '',
                  purpose: consent.purpose,
                  channels: consent.channels,
                  signedOn: consent.signedOn,
                  validUntil: consent.validUntil ?? '',
                }}
                today={detail.today}
                cancelHref={listHref}
                termsLocked={consent.inUse}
              />
            </Card>
          )}

          {(permissions.canRevoke || permissions.canDelete) && (
            <Card className="space-y-3 p-4 sm:p-6">
              <h2 className="text-base font-semibold">Revogar ou excluir</h2>
              {permissions.canRevoke && (
                <div className="space-y-2">
                  <p className="text-sm text-slate-700 dark:text-slate-200">
                    Revogue quando a pessoa retirar a autorização. Os posts ainda não publicados com
                    estas mídias voltam para rascunho; os publicados vão para a lista de retirada.
                  </p>
                  <ActionButton
                    action={revogarAutorizacao.bind(null, consent.ulid, null)}
                    confirm={detail.impact.question}
                    confirmLabel="Revogar"
                    pendingLabel="Revogando…"
                    variant="danger"
                    className="min-h-11 px-4 py-2 text-sm"
                  >
                    Revogar autorização
                  </ActionButton>
                </div>
              )}
              {permissions.canDelete && (
                <div className="space-y-2">
                  <p className="text-sm text-slate-700 dark:text-slate-200">
                    {CONSENT_MESSAGES.deleteHint}
                  </p>
                  <ConsentDeleteButton consentUlid={consent.ulid} />
                </div>
              )}
            </Card>
          )}
        </div>
      </PageFeedbackProvider>
    </>
  );
}
