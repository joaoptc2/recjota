import Link from 'next/link';
import { gerarPdfsComerciaisDeNovo, tentarDeNovo } from '@/app/_actions/system';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Stat } from '@/components/ui/display';
import type { SystemHealthPanel } from '@/server/modules/system/queries';
import { COMMERCIAL_HEALTH_TEXT } from '@/shared/rules/commercial/routines';
import { FINANCE_HEALTH_TEXT } from '@/shared/rules/finance-health';
import { INSTAGRAM_MODE_TEXT } from '@/shared/rules/instagram-mode';
import {
  DISK_WARN_PERCENT,
  GALLERY_HEALTH_TEXT,
  SYSTEM_HEALTH_TEXT,
} from '@/shared/rules/system-health';

/**
 * "Saúde do sistema" de Configurações (a seção do Blade do `AgencySettings`, adaptada ao worker
 * e ao compose; ARQUITETURA §29): a publicação suspensa pela lista do `posts:before-restore` (aviso
 * vermelho com o comando, §32), o batimento, os jobs falhados com "Tentar de novo", os tokens
 * que vencem em 7 dias, o tamanho da fila e os backups do banco. Componente de servidor: só o
 * botão "Tentar de novo" é cliente (`ActionButton`, retorno no alerta do topo e foco resgatado).
 * Todo texto que vem do usuário, da API ou do disco (nome de job, erro, @, cliente, arquivo)
 * quebra em qualquer ponto (`min-w-0` + `overflow-wrap: anywhere`): a 390 px nada alarga a tela.
 */
export function SystemHealthSection({ panel }: { panel: SystemHealthPanel }) {
  const {
    publishing,
    automaticPublishing,
    heartbeat,
    queue,
    tokens,
    galleries,
    commercial,
    finance,
    disk,
    backups,
  } = panel;
  const diskFilling = disk.percent !== null && disk.percent >= DISK_WARN_PERCENT;
  return (
    <section className="card" aria-labelledby="saude-do-sistema" data-testid="system-health">
      <header className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <h2 id="saude-do-sistema" className="text-sm font-semibold">
          {SYSTEM_HEALTH_TEXT.title}
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400">{SYSTEM_HEALTH_TEXT.subtitle}</p>
      </header>

      {publishing.state !== 'ok' && (
        <div
          className="mx-4 mt-4 min-w-0 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-rose-900 dark:bg-rose-950/60"
          data-testid="publishing-suspended"
        >
          <p className="font-semibold text-rose-900 dark:text-rose-200">
            {SYSTEM_HEALTH_TEXT.publishingSuspendedTitle}
          </p>
          <p className="mt-0.5 text-rose-800 dark:text-rose-300">{publishing.text}</p>
          <code className="mt-2 block min-w-0 rounded bg-white/70 px-2 py-1 font-mono text-xs text-rose-950 [overflow-wrap:anywhere] dark:bg-black/30 dark:text-rose-100">
            {publishing.command}
          </code>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 p-4 sm:gap-4 lg:grid-cols-4">
        <Stat
          className="min-w-0 [overflow-wrap:anywhere]"
          testId="heartbeat-stat"
          label={SYSTEM_HEALTH_TEXT.heartbeatLabel}
          value={heartbeat.value}
          tone={heartbeat.state === 'ok' ? 'good' : heartbeat.state === 'never' ? 'warn' : 'alert'}
          hint={heartbeat.hint}
        />
        <Stat
          className="min-w-0 [overflow-wrap:anywhere]"
          testId="failed-stat"
          label={SYSTEM_HEALTH_TEXT.failedLabel}
          value={queue.failedTotal}
          tone={queue.failedTotal === 0 ? 'good' : 'alert'}
          hint={
            queue.available
              ? SYSTEM_HEALTH_TEXT.failedHint
              : SYSTEM_HEALTH_TEXT.queueUnavailableHint
          }
        />
        {automaticPublishing.enabled ? (
          <Stat
            className="min-w-0 [overflow-wrap:anywhere]"
            label={SYSTEM_HEALTH_TEXT.tokensLabel}
            value={tokens.count}
            tone={tokens.count === 0 ? 'good' : 'warn'}
            hint={SYSTEM_HEALTH_TEXT.tokensHint}
          />
        ) : (
          // Sem a publicação automática ninguém renova os tokens do Instagram: contar os que vencem
          // seria um alarme falso (ARQUITETURA §34).
          <Stat
            className="min-w-0 [overflow-wrap:anywhere]"
            testId="tokens-stat-off"
            label={SYSTEM_HEALTH_TEXT.tokensLabel}
            value={INSTAGRAM_MODE_TEXT.statOff}
            hint={INSTAGRAM_MODE_TEXT.statOffHint}
          />
        )}
        <Stat
          className="min-w-0 [overflow-wrap:anywhere]"
          testId="queue-stat"
          label={SYSTEM_HEALTH_TEXT.queueLabel}
          value={queue.waiting}
          hint={
            queue.available ? SYSTEM_HEALTH_TEXT.queueHint : SYSTEM_HEALTH_TEXT.queueUnavailableHint
          }
        />
      </div>

      <div className="grid grid-cols-1 gap-3 px-4 pb-4 sm:grid-cols-2 sm:gap-4">
        <Stat
          className="min-w-0 [overflow-wrap:anywhere]"
          testId="disk-stat"
          label={GALLERY_HEALTH_TEXT.diskLabel}
          value={disk.value}
          tone={disk.tone}
          hint={disk.hint}
        />
        <div className="card min-w-0 p-4 [overflow-wrap:anywhere]" data-testid="galleries-health">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {GALLERY_HEALTH_TEXT.galleriesTitle}
          </p>
          {galleries.available ? (
            <ul className="mt-1 space-y-1 text-sm">
              <li
                className={
                  galleries.stuckProofs > 0
                    ? 'font-medium text-amber-700 dark:text-amber-300'
                    : 'text-slate-700 dark:text-slate-200'
                }
                data-testid={galleries.stuckProofs > 0 ? 'stuck-proofs-warn' : 'stuck-proofs'}
              >
                {galleries.stuckText}
              </li>
              <li className="text-slate-700 dark:text-slate-200" data-testid="stored-zips">
                {galleries.zipsText}
              </li>
              {galleries.stuckProofs > 0 && (
                <li className="text-xs text-slate-500 dark:text-slate-400">
                  {GALLERY_HEALTH_TEXT.stuckProofsAdvice}
                </li>
              )}
            </ul>
          ) : (
            <p
              className="mt-1 text-sm text-slate-600 dark:text-slate-300"
              data-testid="galleries-unavailable"
            >
              {galleries.message}
            </p>
          )}
        </div>
        <CommercialHealthCard commercial={commercial} canRetry={panel.canRetry} />
        <FinanceHealthCard finance={finance} />
      </div>

      {diskFilling && disk.percent !== null && (
        <div
          className={
            disk.tone === 'alert'
              ? 'mx-4 mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-rose-900 dark:bg-rose-950/60'
              : 'mx-4 mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-amber-900 dark:bg-amber-950/60'
          }
          data-testid={disk.tone === 'alert' ? 'disk-full' : 'disk-filling'}
        >
          <p
            className={
              disk.tone === 'alert'
                ? 'font-semibold text-rose-900 dark:text-rose-200'
                : 'font-semibold text-amber-900 dark:text-amber-200'
            }
          >
            {GALLERY_HEALTH_TEXT.diskFullTitle(disk.percent)}
          </p>
          <p
            className={
              disk.tone === 'alert'
                ? 'mt-0.5 text-rose-800 dark:text-rose-300'
                : 'mt-0.5 text-amber-800 dark:text-amber-300'
            }
          >
            {GALLERY_HEALTH_TEXT.diskFullText}
          </p>
        </div>
      )}

      {heartbeat.state === 'never' && (
        <div
          className="mx-4 mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-amber-900 dark:bg-amber-950/60"
          data-testid="worker-never"
        >
          <p className="font-semibold text-amber-900 dark:text-amber-200">
            {SYSTEM_HEALTH_TEXT.workerNeverTitle}
          </p>
          <p className="mt-0.5 text-amber-800 dark:text-amber-300">
            {SYSTEM_HEALTH_TEXT.workerNeverText}
          </p>
        </div>
      )}

      {heartbeat.state === 'stopped' && (
        <div
          className="mx-4 mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-rose-900 dark:bg-rose-950/60"
          data-testid="worker-stopped"
        >
          <p className="font-semibold text-rose-900 dark:text-rose-200">
            {SYSTEM_HEALTH_TEXT.workerStoppedTitle}
          </p>
          <p className="mt-0.5 text-rose-800 dark:text-rose-300">
            {SYSTEM_HEALTH_TEXT.workerStoppedText}
          </p>
        </div>
      )}

      {!automaticPublishing.enabled && (
        <div
          className="border-t border-slate-100 px-4 py-3 dark:border-slate-800"
          data-testid="instagram-routines-off"
        >
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {INSTAGRAM_MODE_TEXT.routinesTitle}
          </h3>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
            {INSTAGRAM_MODE_TEXT.routinesIntro}
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {automaticPublishing.routines.map((routine) => (
              <li
                key={routine.id}
                className="flex flex-wrap items-baseline justify-between gap-x-2"
                data-testid="instagram-routine-off"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">{routine.label}</span>
                <span className="text-xs text-slate-600 dark:text-slate-300">{routine.status}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {automaticPublishing.enabled && tokens.accounts.length > 0 && (
        <div className="border-t border-slate-100 px-4 py-3 dark:border-slate-800">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {SYSTEM_HEALTH_TEXT.tokensTitle}
          </h3>
          <ul className="mt-2 space-y-1 text-sm">
            {tokens.accounts.map((account) => (
              <li
                key={account.ulid}
                className="flex flex-wrap items-center justify-between gap-x-2"
                data-testid="expiring-token"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {account.handle}{' '}
                  <span className="text-slate-500 dark:text-slate-400">
                    · {account.clientName ?? ''}
                  </span>
                </span>
                <span className="shrink-0 text-xs text-amber-700 dark:text-amber-300">
                  {account.due}
                </span>
              </li>
            ))}
          </ul>
          <Link
            href="/painel/integracoes"
            className="mt-2 inline-block text-xs text-brand-700 underline-offset-2 hover:underline dark:text-brand-300"
          >
            {SYSTEM_HEALTH_TEXT.tokensLink}
          </Link>
        </div>
      )}

      <div className="border-t border-slate-100 px-4 py-3 dark:border-slate-800">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
          {SYSTEM_HEALTH_TEXT.failedTitle}
        </h3>
        {!queue.available ? (
          <p
            className="mt-2 text-sm text-slate-600 dark:text-slate-300"
            data-testid="queue-unavailable"
          >
            {SYSTEM_HEALTH_TEXT.failedUnavailable}
          </p>
        ) : queue.failed.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            {SYSTEM_HEALTH_TEXT.failedEmpty}
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {queue.failed.map((job) => (
              <li
                key={job.ref}
                className="flex flex-col gap-2 rounded-lg border border-slate-200 p-3 text-xs sm:flex-row sm:items-center dark:border-slate-800"
                data-testid="failed-job"
              >
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <p className="font-medium text-slate-900 dark:text-slate-100">{job.name}</p>
                  <p className="text-rose-700 dark:text-rose-300">{job.error}</p>
                  <p className="text-slate-500 dark:text-slate-400">{job.meta}</p>
                </div>
                {panel.canRetry && (
                  <div className="shrink-0">
                    <ActionButton
                      action={tentarDeNovo.bind(null, job.ref)}
                      pendingLabel="Reenfileirando…"
                    >
                      {SYSTEM_HEALTH_TEXT.retry}
                      <span className="sr-only">: {job.name}</span>
                    </ActionButton>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {backups !== null && (
        <div className="border-t border-slate-100 px-4 py-3 dark:border-slate-800">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {SYSTEM_HEALTH_TEXT.backupsTitle}
          </h3>
          {backups.status !== 'ok' ? (
            <p
              className="mt-2 text-sm text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300"
              data-testid="backups-unavailable"
            >
              {backups.message}
            </p>
          ) : backups.files.length === 0 ? (
            <p
              className="mt-2 text-sm text-slate-600 dark:text-slate-300"
              data-testid="backups-empty"
            >
              {SYSTEM_HEALTH_TEXT.backupsEmpty}
            </p>
          ) : (
            <>
              {backups.last !== null && (
                <p
                  className={
                    backups.last.stale
                      ? 'mt-1 text-xs font-medium text-rose-700 dark:text-rose-300'
                      : 'mt-1 text-xs text-slate-500 dark:text-slate-400'
                  }
                  data-testid={backups.last.stale ? 'backup-stale' : 'backup-last'}
                >
                  {backups.last.text}
                </p>
              )}
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {backups.count} {SYSTEM_HEALTH_TEXT.backupsAdvice}
              </p>
              <ul className="mt-2 divide-y divide-slate-100 text-sm dark:divide-slate-800">
                {backups.files.map((file) => (
                  <li
                    key={file.name}
                    className="flex items-center justify-between gap-3 py-2"
                    data-testid="backup-file"
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {file.name}{' '}
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        · {file.size}
                      </span>
                    </span>
                    <a
                      href={file.href}
                      download={file.name}
                      className="btn-secondary shrink-0 px-3 py-1 text-xs"
                      aria-label={`${SYSTEM_HEALTH_TEXT.backupDownload} ${file.name}`}
                    >
                      {SYSTEM_HEALTH_TEXT.backupDownload}
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * "Documentos comerciais" (Fase 3, ESPEC A.17; passo C8): PDFs com falha e presos (amarelo acima de
 * 0, com "Gerar PDF de novo" para quem pode tentar de novo) e a última execução das rotinas do
 * comercial. Os números e as datas quebram em qualquer ponto: a 390 px nada alarga a tela.
 */
function CommercialHealthCard({
  commercial,
  canRetry,
}: {
  commercial: SystemHealthPanel['commercial'];
  canRetry: boolean;
}) {
  const attention = commercial.available && commercial.failedPdfs + commercial.stuckPdfs > 0;
  return (
    <div
      className="card min-w-0 p-4 [overflow-wrap:anywhere] sm:col-span-2"
      data-testid="commercial-health"
    >
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {COMMERCIAL_HEALTH_TEXT.title}
      </p>
      {commercial.available ? (
        <>
          <ul className="mt-1 space-y-1 text-sm">
            <li
              className={
                commercial.failedPdfs > 0
                  ? 'font-medium text-amber-700 dark:text-amber-300'
                  : 'text-slate-700 dark:text-slate-200'
              }
              data-testid={
                commercial.failedPdfs > 0 ? 'commercial-failed-warn' : 'commercial-failed'
              }
            >
              {commercial.failedText}
            </li>
            <li
              className={
                commercial.stuckPdfs > 0
                  ? 'font-medium text-amber-700 dark:text-amber-300'
                  : 'text-slate-700 dark:text-slate-200'
              }
              data-testid={commercial.stuckPdfs > 0 ? 'commercial-stuck-warn' : 'commercial-stuck'}
            >
              {commercial.stuckText}
            </li>
            {commercial.routines.map((routine) => (
              <li
                key={routine.id}
                className="text-slate-700 dark:text-slate-200"
                data-testid={`commercial-routine-${routine.id}`}
              >
                <span className="font-medium">{routine.label}:</span> {routine.value}
                {routine.never && (
                  <span className="block text-xs text-slate-500 dark:text-slate-400">
                    {routine.hint}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {attention && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
              <p className="min-w-0 flex-1 text-xs text-slate-500 dark:text-slate-400">
                {COMMERCIAL_HEALTH_TEXT.advice}
              </p>
              {canRetry && (
                <div className="shrink-0">
                  <ActionButton
                    action={gerarPdfsComerciaisDeNovo}
                    pendingLabel={COMMERCIAL_HEALTH_TEXT.retryPending}
                  >
                    {COMMERCIAL_HEALTH_TEXT.retry}
                  </ActionButton>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <p
          className="mt-1 text-sm text-slate-600 dark:text-slate-300"
          data-testid="commercial-unavailable"
        >
          {commercial.message}
        </p>
      )}
    </div>
  );
}

/**
 * "Rotina do financeiro" (Fase 4, ESPEC A.17 e H.8; passo F4-9): a última execução da rotina
 * `financeiro-diario` com o resumo (só contagens), o aviso de atenção com mais de 26 h sem rodar e
 * "Conferência do financeiro" quando a última conferência achou divergência. Antes da primeira
 * execução, só diz quando ela roda (sem alarme). Tudo quebra em qualquer ponto: a 390 px nada
 * alarga a tela.
 */
function FinanceHealthCard({ finance }: { finance: SystemHealthPanel['finance'] }) {
  return (
    <div
      className="card min-w-0 p-4 [overflow-wrap:anywhere] sm:col-span-2"
      data-testid="finance-health"
    >
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {FINANCE_HEALTH_TEXT.title}
      </p>
      {finance.available ? (
        <>
          <p
            className={
              finance.state === 'stale'
                ? 'mt-1 text-sm font-medium text-amber-700 dark:text-amber-300'
                : 'mt-1 text-sm text-slate-700 dark:text-slate-200'
            }
            data-testid={`finance-routine-${finance.state}`}
          >
            {finance.value}
          </p>
          {finance.hint !== '' && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{finance.hint}</p>
          )}
          {finance.warning !== null && (
            <div
              className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-100"
              data-testid="finance-stale"
            >
              {finance.warning}
            </div>
          )}
          {finance.divergence !== null && (
            <div
              className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm dark:border-rose-900 dark:bg-rose-950/60"
              data-testid="finance-divergence"
            >
              <p className="font-semibold text-rose-900 dark:text-rose-200">
                {FINANCE_HEALTH_TEXT.checkTitle}
              </p>
              <p className="mt-0.5 text-rose-800 dark:text-rose-300">{finance.divergence}</p>
            </div>
          )}
        </>
      ) : (
        <p
          className="mt-1 text-sm text-slate-600 dark:text-slate-300"
          data-testid="finance-unavailable"
        >
          {finance.message}
        </p>
      )}
    </div>
  );
}
