'use client';

import { ExternalLink } from 'lucide-react';
import { publicarDeNovo } from '@/app/_actions/publishing';
import { ActionButton } from '@/components/feedback/page-feedback';
import { Alert } from '@/components/ui/display';
import type { PostPublicationView } from '@/shared/posts-view';
import { RETRY_MESSAGES } from '@/shared/rules/publishing';

/**
 * Com a publicação automática desligada (`automatic: false`, Fase 1; ARQUITETURA §34) a seção se
 * chama "Publicação" e não mostra nada do motor: nem erro do Instagram, nem tentativas, nem
 * "Publicar de novo" — o post publicado diz "Publicado em <data> · Ver no Instagram", o post que
 * falhou antes do desligamento diz como voltar a "Agendado", e o "Marcar como publicado" fica na
 * seção dele (`PostMarkPublished`).
 *
 * Seção "Publicação no Instagram" da página do post (Fase C, passo C2; ARQUITETURA, seção 25):
 * o resultado do motor para a agência — publicando, publicado com "Ver no Instagram", falhou
 * (o motivo, a tentativa, a próxima tentativa automática e "Publicar de novo", ou, quando ele
 * duplicaria o post — já publicado, ou um `media_publish` ficou sem resposta e a falha foi
 * definitiva: 6ª tentativa, conta desconectada ou reconsulta que falhou de vez —, o que
 * conferir) ou reagendado por cota. Texto de terceiros (o motivo, que pode trazer o
 * `error_user_msg` da Meta) quebra em qualquer ponto sem alargar a tela (lição 2 da Fase B).
 */
export function PostPublicationSection({
  postUlid,
  publication,
}: {
  postUlid: string;
  publication: PostPublicationView;
}) {
  return (
    <section
      className="card min-w-0 p-4"
      aria-labelledby="publicacao"
      data-testid="post-publication"
    >
      <h2 id="publicacao" className="text-sm font-semibold">
        {publication.automatic ? 'Publicação no Instagram' : 'Publicação'}
      </h2>
      <div className="mt-3 space-y-3 text-sm">
        {publication.kind === 'publishing' && (
          <p className="text-slate-600 dark:text-slate-300">
            {publication.automatic
              ? 'O Instagram está processando a mídia deste post. O resultado aparece aqui quando ele terminar: atualize a página em alguns minutos.'
              : 'Este post estava sendo publicado pelo sistema quando a publicação automática foi desligada. Confira no perfil do Instagram se ele saiu; para mudar a situação dele, fale com quem cuida do sistema.'}
          </p>
        )}

        {publication.kind === 'published' && (
          <>
            {/* "Publicado em <data> · Ver no Instagram" (Fase 1, ARQUITETURA §34). */}
            <p className="text-slate-600 dark:text-slate-300" data-testid="published-line">
              {publication.publishedAtLabel === null
                ? 'Publicado'
                : `Publicado em ${publication.publishedAtLabel}`}
              {publication.permalink !== null && (
                <>
                  <span aria-hidden="true"> · </span>
                  <a
                    href={publication.permalink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-medium text-brand-700 underline underline-offset-2 dark:text-brand-300"
                  >
                    Ver no Instagram
                    <ExternalLink aria-hidden="true" size={14} />
                    <span className="sr-only">(abre em outra aba)</span>
                  </a>
                </>
              )}
            </p>
            {publication.linkMissingNote && (
              <p className="text-slate-600 dark:text-slate-300">
                Link do Instagram indisponível: o post saiu no perfil, mas o Instagram não devolveu
                o endereço. Confira direto no perfil da conta.
              </p>
            )}
          </>
        )}

        {publication.kind === 'failed' && !publication.automatic && (
          <p
            className="min-w-0 text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300"
            data-testid="publication-failed-off"
          >
            {publication.canReschedule
              ? 'A publicação automática não conseguiu publicar este post antes de ser desligada. Reagende-o pelo calendário: ele volta para "Agendado" e pode ser marcado como publicado quando for ao ar.'
              : 'A publicação automática não conseguiu publicar este post antes de ser desligada. Peça a quem pode agendar posts deste cliente para reagendá-lo pelo calendário; depois ele pode ser marcado como publicado.'}
          </p>
        )}

        {publication.kind === 'failed' && publication.automatic && (
          <>
            <Alert type="error" live={false} data-testid="publication-error">
              <p>{publication.lastError ?? 'O Instagram não publicou este post.'}</p>
              <p className="mt-1">
                {publication.nextAttemptLabel !== null
                  ? `O sistema tenta de novo sozinho em ${publication.nextAttemptLabel}.`
                  : 'O sistema não vai tentar de novo sozinho.'}
                {publication.attemptsLabel !== null && ` (${publication.attemptsLabel}.)`}
              </p>
            </Alert>
            {publication.canRetry ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <ActionButton
                  action={publicarDeNovo.bind(null, postUlid)}
                  pendingLabel="Enviando…"
                  variant="primary"
                  className="px-3 py-2 text-sm"
                  connectionLostMessage={RETRY_MESSAGES.connectionLost}
                >
                  Publicar de novo
                </ActionButton>
                <p className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                  Corrija o que o motivo pede antes. O post volta para a fila e sai em até um
                  minuto.
                </p>
              </div>
            ) : publication.alreadyPublished ? (
              <p className="min-w-0 text-xs text-slate-600 dark:text-slate-300">
                {publication.canReschedule
                  ? RETRY_MESSAGES.alreadyPublished
                  : RETRY_MESSAGES.alreadyPublishedAskScheduler}
              </p>
            ) : publication.unconfirmedPublish ? (
              // Um `media_publish` ficou sem resposta e a falha foi definitiva (6ª tentativa,
              // conta desconectada ou reconsulta que falhou de vez): o post pode estar no
              // perfil, e "Publicar de novo" o duplicaria (M10, ARQUITETURA seção 25). O que
              // conferir e o caminho: reagendar, ou, para quem não pode (o criador), pedir a
              // quem pode.
              <p
                className="min-w-0 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300"
                data-testid="publication-unconfirmed"
              >
                {publication.canReschedule
                  ? RETRY_MESSAGES.unconfirmedPublish
                  : RETRY_MESSAGES.unconfirmedPublishAskScheduler}
              </p>
            ) : (
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Para publicar de novo, peça a quem pode agendar posts deste cliente.
              </p>
            )}
          </>
        )}

        {publication.kind === 'rescheduled' && (
          <Alert type="info" live={false}>
            {publication.lastError}
          </Alert>
        )}
      </div>
    </section>
  );
}
