import { ReviewerWhatsAppButton } from '@/components/galleries/admin/reviewer-link-actions';
import { Card, EmptyState } from '@/components/ui/display';
import { Pagination } from '@/components/ui/pagination';
import type {
  GalleryActivityEntry,
  GalleryAdmin,
  GalleryReviewerSummary,
} from '@/server/modules/galleries/queries';
import { GALLERY_ACTIVITY_PAGE_SIZE } from '@/server/modules/galleries/queries';
import { GalleryReviewerRole } from '@/shared/enums';
import { GALLERY_ROUTES } from '@/shared/galleries-view';
import { formatIn } from '@/shared/rules/datetime';
import { GALLERY_MESSAGES } from '@/shared/rules/galleries';

function personLine(person: GalleryReviewerSummary, timeZone: string): string {
  const role = person.role === GalleryReviewerRole.Decider ? 'decide' : 'sugere';
  const opened =
    person.lastOpenedAt === null
      ? GALLERY_MESSAGES.neverOpened.toLocaleLowerCase('pt-BR')
      : `abriu em ${formatIn(person.lastOpenedAt, "dd/MM 'às' HH:mm", timeZone)}`;
  const parts = [`${person.name} · ${role} · ${opened}`];
  if (person.suggestions > 0) {
    parts.push(person.suggestions === 1 ? '1 sugestão' : `${person.suggestions} sugestões`);
  }
  if (person.comments > 0) {
    parts.push(
      person.comments === 1 ? '1 pedido de ajuste' : `${person.comments} pedidos de ajuste`,
    );
  }
  return parts.join(' · ');
}

/**
 * Aba **Atividade** (F.2.1-F): cada pessoa ("Dra. Ana · decide · abriu em 20/12 às 09:12 · 3
 * pedidos de ajuste"; "Júlia · sugere · ainda não abriu") com **Lembrar pelo WhatsApp** para quem
 * tem link ativo, e o histórico da galeria, do mais novo para o mais antigo, 50 por página. Nada
 * de IP nem de navegador: só quem fez o quê e quando.
 */
export function ActivityTab({
  admin,
  activity,
}: {
  admin: GalleryAdmin;
  activity: {
    entries: GalleryActivityEntry[];
    people: GalleryReviewerSummary[];
    page: number;
    totalPages: number;
  };
}) {
  const { gallery, client } = admin;
  const linkOf = new Map(admin.reviewers.map((reviewer) => [reviewer.ulid, reviewer.linkState]));
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex min-w-0 flex-col gap-2 p-4">
        <h2 className="text-base font-semibold">Pessoas</h2>
        {activity.people.length === 0 ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Ninguém nesta galeria ainda. Adicione quem escolhe na aba Pessoas.
          </p>
        ) : (
          <ul
            className="flex flex-col divide-y divide-slate-200 dark:divide-slate-800"
            data-testid="activity-people"
          >
            {activity.people.map((person) => (
              <li
                key={person.ulid}
                className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="text-sm [overflow-wrap:anywhere]">
                  {personLine(person, client.timeZone)}
                </p>
                {admin.can.share && linkOf.get(person.ulid) === 'active' && (
                  <div className="shrink-0">
                    <ReviewerWhatsAppButton reviewerUlid={person.ulid} name={person.name} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex min-w-0 flex-col gap-2 p-4">
        <h2 className="text-base font-semibold">Histórico</h2>
        {activity.entries.length === 0 ? (
          <EmptyState title="Nada aconteceu ainda">
            Quando alguém abrir o link, escolher, pedir ajuste ou baixar fotos, aparece aqui.
          </EmptyState>
        ) : (
          <>
            <ol
              className="flex flex-col divide-y divide-slate-200 dark:divide-slate-800"
              data-testid="activity-entries"
            >
              {activity.entries.map((entry, index) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: eventos não têm chave pública; a ordem é estável na página.
                  key={`${entry.at.toISOString()}-${index}`}
                  className="flex min-w-0 flex-col gap-0.5 py-2.5 text-sm sm:flex-row sm:gap-3"
                >
                  <span className="shrink-0 font-mono text-xs text-slate-600 tabular-nums sm:w-28 dark:text-slate-300">
                    {formatIn(entry.at, 'dd/MM HH:mm', client.timeZone)}
                  </span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {entry.reviewerName ?? entry.userName ?? 'Sistema'}: {entry.label}
                  </span>
                </li>
              ))}
            </ol>
            <Pagination
              page={activity.page}
              totalPages={activity.totalPages}
              basePath={GALLERY_ROUTES.show(gallery.ulid)}
              searchParams={{ aba: 'atividade' }}
              perPage={GALLERY_ACTIVITY_PAGE_SIZE}
              className="mt-2"
            />
          </>
        )}
      </Card>
    </div>
  );
}
