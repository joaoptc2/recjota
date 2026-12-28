'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { GalleryFormState } from '@/app/_actions/galleries';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { GALLERY_ACTION_FIELDS as A, GALLERY_FORM_FIELDS as F } from '@/shared/schemas/galleries';
import { ActionForm } from './action-form';

/**
 * **Prorrogar prazo** (ESPEC-FASE-5, G5-D8): o novo prazo no fuso do cliente e "Avisar por e-mail
 * quem decide" (marcado). No sucesso, o aviso "Prazo prorrogado para … O link voltou a abrir." vai
 * para o topo e o diálogo fecha; na recusa (data no passado, depois de "Disponível até", escolha
 * já enviada, outra pessoa salvou), o erro fica junto do campo ou no topo do diálogo. Funciona sem
 * JavaScript (a Server Action é o `action` do formulário).
 *
 * A Server Action (`prorrogarPrazo` já ligada ao ULID da galeria) vem da página, como nos outros
 * formulários da galeria: o `ActionForm` a usa só pela borda de conexão (`useConnectedActionState`,
 * ARQUITETURA seção 15), sem chamada solta neste componente.
 *
 * Diferente do `ActionFormDialog`, a página é recarregada daqui (`router.refresh()`), depois que o
 * aviso já foi para o topo: com o prazo de volta, o cabeçalho deixa de mostrar este botão, e um
 * `refresh()` na própria Server Action desmontaria o formulário na mesma renderização que traz o
 * resultado — o aviso de sucesso nunca apareceria.
 */
export function ExtendDeadlineDialog({
  action,
  lockVersion,
  defaultDueLocal,
  timeZoneLabel,
}: {
  action: (state: GalleryFormState, formData: FormData) => Promise<GalleryFormState>;
  lockVersion: number;
  defaultDueLocal: string;
  timeZoneLabel: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="primary">Prorrogar prazo</Button>
      </DialogTrigger>
      <DialogContent
        title="Prorrogar prazo"
        description="O mesmo link volta a abrir até o novo prazo. Nada foi apagado."
      >
        <div className="mt-4">
          <ActionForm
            action={action}
            idPrefix="prorrogar"
            submitLabel="Prorrogar prazo"
            pendingLabel="Prorrogando…"
            testId="extend-deadline-form"
            hidden={{ [F.lockVersion]: String(lockVersion) }}
            fields={[
              {
                name: A.newDueLocal,
                label: 'Novo prazo para escolher',
                kind: 'datetime-local',
                required: true,
                defaultValue: defaultDueLocal,
                hint: `No fuso do cliente (${timeZoneLabel}). Precisa ser antes de "Disponível até".`,
              },
            ]}
            onSuccess={() => {
              setOpen(false);
              router.refresh();
            }}
          >
            <label
              htmlFor="prorrogar-avisar"
              className="flex min-h-11 items-center gap-2 text-sm text-slate-700 dark:text-slate-200"
            >
              <input
                id="prorrogar-avisar"
                type="checkbox"
                name={A.notifyByEmail}
                defaultChecked
                className="size-4 rounded border-slate-300 accent-slate-950"
              />
              Avisar por e-mail quem decide
            </label>
          </ActionForm>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}
