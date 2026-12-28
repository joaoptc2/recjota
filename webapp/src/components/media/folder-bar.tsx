'use client';

import { Folder, FolderPlus, Pencil } from 'lucide-react';
import NextLink from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState, useTransition } from 'react';
import { criarPasta, excluirPasta, renomearPasta } from '@/app/_actions/media';
import { callActionSafely } from '@/components/feedback/action-connection';
import { usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { ConfirmButton } from '@/components/ui/confirm-button';
import { DialogClose, DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert } from '@/components/ui/display';
import { focusAfterNavigation } from '@/components/ui/focus-after-navigation-attribute';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import type { ActionResult } from '@/server/lib/action-result';
import { MEDIA_ROUTES } from '@/shared/media-routes';
import { exceedsServerActionBodyLimit, FORM_TOO_LARGE_MESSAGE } from '@/shared/rules/form-size';
import { MEDIA_FOLDER_NAME_MAX, MEDIA_LIBRARY_CONNECTION_MESSAGES } from '@/shared/rules/media';

interface FolderLink {
  ulid: string;
  name: string;
}

type Filters = { busca: string; tipo: string };

/**
 * O item atual da trilha ("Todas as mídias" ou a pasta aberta): recebe o foco
 * quando o chip ou o link da trilha que levou até ele some com a navegação
 * (B-24; `FocusAfterNavigation`, ARQUITETURA §15). Focável pelo script, fora
 * da ordem do Tab.
 */
const CURRENT_FOLDER_ID = 'pasta-atual';
const CURRENT_FOLDER_CLASSES =
  'rounded outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';

/**
 * Formulário de nome de pasta num diálogo ("Nova pasta", "Renomear pasta"):
 * o erro aparece sob o campo; no sucesso o diálogo fecha e o retorno vai
 * para o alerta do topo da página. Sem conexão (ou com a resposta inesperada
 * do servidor), o diálogo continua aberto com o nome digitado, o aviso e o
 * foco no botão (`callActionSafely` no `submit`; antes a página inteira virava
 * o "Erro 500", ARQUITETURA §15).
 */
function FolderNameDialog({
  trigger,
  title,
  submitLabel,
  defaultName,
  submit,
}: {
  trigger: React.ReactNode;
  title: string;
  submitLabel: string;
  defaultName: string;
  submit: (formData: FormData) => Promise<ActionResult<unknown>>;
}) {
  const id = useId();
  const show = usePageFeedback();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ActionResult<unknown> | null>(null);
  const [pending, startTransition] = useTransition();
  const errors = state !== null && !state.ok ? state.errors.name : undefined;
  const general = state !== null && !state.ok && errors === undefined ? state.message : null;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (exceedsServerActionBodyLimit(formData.entries())) {
      // O Next recusaria o corpo antes da ação (e a tela iria para o "Erro 500").
      setState({ ok: false, message: FORM_TOO_LARGE_MESSAGE, errors: {}, status: 413 });
      return;
    }
    startTransition(async () => {
      const result = await submit(formData);
      if (result.ok) {
        setState(null);
        setOpen(false);
        show(result);
      } else {
        setState(result);
      }
    });
  }

  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        // Abrir nunca espera: o `pending` da criação anterior só termina quando
        // a tela redesenhada pelo refresh entra na página, e um clique em
        // "Nova pasta" nesse intervalo era ignorado. Fechar espera o envio.
        if (next || !pending) {
          setOpen(next);
          setState(null);
        }
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent title={title}>
        <form onSubmit={onSubmit} noValidate className="mt-4 space-y-4">
          {general !== null && <Alert type="error">{general}</Alert>}
          <Field id={id} label="Nome da pasta" errors={errors}>
            <Input
              {...fieldA11y(id, errors)}
              name="name"
              required
              maxLength={MEDIA_FOLDER_NAME_MAX}
              defaultValue={defaultName}
              autoComplete="off"
            />
          </Field>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button variant="secondary" disabled={pending}>
                Cancelar
              </Button>
            </DialogClose>
            <Button type="submit" pending={pending} pendingLabel="Salvando…">
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}

/**
 * Nome de pasta sem espaço (até 80 caracteres) não alarga a página no
 * celular: o chip encolhe e trunca (com o nome inteiro na dica) e a trilha
 * quebra o nome em qualquer ponto.
 *
 * Pastas da biblioteca (no Laravel só o modelo existia, sem tela, MIDIA-037):
 * caminho a partir de "Todas as mídias" (que mostra tudo, como a biblioteca
 * do Laravel), as subpastas da pasta aberta e, para quem tem `media.upload`
 * no cliente, "Nova pasta", "Renomear" e "Excluir pasta". Excluir pede
 * confirmação e as mídias continuam na biblioteca, fora de pastas.
 */
export function FolderBar({
  clientUlid,
  filters,
  breadcrumb,
  folders,
  current,
  canManage,
}: {
  clientUlid: string;
  filters: Filters;
  breadcrumb: FolderLink[];
  folders: FolderLink[];
  current: FolderLink | null;
  canManage: boolean;
}) {
  const router = useRouter();
  const show = usePageFeedback();
  const href = (folder: string | null) =>
    MEDIA_ROUTES.library({ cliente: clientUlid, pasta: folder, ...filters });
  const parent = breadcrumb.length > 1 ? (breadcrumb[breadcrumb.length - 2] ?? null) : null;
  // Abrir outra pasta limpa o retorno da ação anterior (o alerta é da página inteira).
  const clearFeedback = () => show({ ok: true });

  return (
    <div className="space-y-3">
      <nav aria-label="Pastas">
        <ol className="flex flex-wrap items-center gap-1 text-sm">
          <li className="min-w-0 max-w-full">
            {current === null ? (
              <span
                id={CURRENT_FOLDER_ID}
                tabIndex={-1}
                aria-current="page"
                className={`font-medium ${CURRENT_FOLDER_CLASSES}`}
              >
                Todas as mídias
              </span>
            ) : (
              <NextLink
                href={href(null)}
                onClick={clearFeedback}
                {...focusAfterNavigation(CURRENT_FOLDER_ID)}
                className="text-brand-700 hover:underline dark:text-brand-300"
              >
                Todas as mídias
              </NextLink>
            )}
          </li>
          {breadcrumb.map((item, index) => (
            <li key={item.ulid} className="flex min-w-0 max-w-full items-center gap-1">
              <span aria-hidden="true" className="text-slate-400">
                /
              </span>
              {index === breadcrumb.length - 1 ? (
                <span
                  id={CURRENT_FOLDER_ID}
                  tabIndex={-1}
                  aria-current="page"
                  className={`min-w-0 font-medium [overflow-wrap:anywhere] ${CURRENT_FOLDER_CLASSES}`}
                >
                  {item.name}
                </span>
              ) : (
                <NextLink
                  href={href(item.ulid)}
                  onClick={clearFeedback}
                  {...focusAfterNavigation(CURRENT_FOLDER_ID)}
                  className="min-w-0 text-brand-700 [overflow-wrap:anywhere] hover:underline dark:text-brand-300"
                >
                  {item.name}
                </NextLink>
              )}
            </li>
          ))}
        </ol>
      </nav>

      <div className="flex flex-wrap items-center gap-2">
        {folders.map((folder) => (
          <NextLink
            key={folder.ulid}
            href={href(folder.ulid)}
            onClick={clearFeedback}
            {...focusAfterNavigation(CURRENT_FOLDER_ID)}
            title={folder.name}
            className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm hover:border-brand-300 hover:bg-brand-50 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800"
          >
            <Folder
              aria-hidden="true"
              size={16}
              strokeWidth={1.7}
              className="shrink-0 text-amber-500"
            />
            <span className="min-w-0 truncate">{folder.name}</span>
          </NextLink>
        ))}
        {canManage && (
          <FolderNameDialog
            title={current === null ? 'Nova pasta' : `Nova pasta em "${current.name}"`}
            submitLabel="Criar pasta"
            defaultName=""
            submit={(formData) =>
              callActionSafely(
                () => criarPasta(clientUlid, current?.ulid ?? null, null, formData),
                MEDIA_LIBRARY_CONNECTION_MESSAGES.folder,
              )
            }
            trigger={
              <Button variant="secondary" className="gap-1.5 px-3 py-1.5 text-sm">
                <FolderPlus aria-hidden="true" size={16} strokeWidth={1.7} />
                Nova pasta
              </Button>
            }
          />
        )}
        {canManage && current !== null && (
          <>
            <FolderNameDialog
              title="Renomear pasta"
              submitLabel="Salvar nome"
              defaultName={current.name}
              submit={(formData) =>
                callActionSafely(
                  () => renomearPasta(current.ulid, null, formData),
                  MEDIA_LIBRARY_CONNECTION_MESSAGES.folder,
                )
              }
              trigger={
                <Button variant="ghost" className="gap-1.5 px-3 py-1.5 text-sm">
                  <Pencil aria-hidden="true" size={15} strokeWidth={1.7} />
                  Renomear
                </Button>
              }
            />
            <ConfirmButton
              title={`Excluir a pasta ${current.name}?`}
              description="As mídias dela e das subpastas continuam na biblioteca, fora de pastas. As subpastas também são excluídas."
              confirmLabel="Excluir pasta"
              cancelLabel="Voltar"
              pendingLabel="Excluindo…"
              variant="ghost"
              className="px-3 py-1.5 text-sm text-rose-700 dark:text-rose-300"
              onConfirm={async () => {
                const result = await callActionSafely(
                  () => excluirPasta(current.ulid),
                  MEDIA_LIBRARY_CONNECTION_MESSAGES.folderDelete,
                );
                if (result.ok) {
                  router.replace(href(parent?.ulid ?? null), { scroll: false });
                }
                // Depois de navegar: o alerta é da página e continua na pasta-mãe.
                show(result);
              }}
            >
              Excluir pasta
            </ConfirmButton>
          </>
        )}
      </div>
    </div>
  );
}
