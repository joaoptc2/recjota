'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  type ApprovalPeopleFormState,
  mudarPapelNaAprovacao,
  removerPessoaSemConta,
  salvarPessoaSemConta,
} from '@/app/_actions/approvals';
import { FormAlerts, fieldErrors, fieldValue } from '@/components/auth/form-state';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { ActionButton, usePageFeedback } from '@/components/feedback/page-feedback';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogRoot, DialogTrigger } from '@/components/ui/dialog';
import { Alert, Badge, EmptyState, NEUTRAL_BADGE } from '@/components/ui/display';
import { Checkbox, Field, fieldA11y, Input, Select } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ApprovalPeopleSectionView, ApprovalPersonRowView } from '@/shared/approvals-view';
import { ApprovalRole } from '@/shared/enums/approval-role';
import { APPROVAL_ROLE_MESSAGES as M } from '@/shared/rules/approval-roles';
import { FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { APPROVAL_GUEST_NAME_MAX, APPROVAL_PEOPLE_FIELDS as P } from '@/shared/schemas/approvals';

type State = ApprovalPeopleFormState;

/**
 * Seção "Pessoas da aprovação" da página do cliente (ESPEC-FASE-5, FA.5; trilha A1): quem decide,
 * revisa ou acompanha os pedidos deste cliente, com e sem conta. A faixa diz a regra ("Qualquer
 * decisor aprova…"); cada linha diz "Com conta"/"Sem conta", o papel e "Recebe e-mail"; a pessoa
 * com conta sem o módulo Aprovações traz o motivo. "Mudar papel" abre um diálogo (o formulário só
 * existe aberto: os rótulos não se confundem com os da seção "Pessoas com acesso"); "Remover" é só
 * da pessoa sem conta, com confirmação. O e-mail da pessoa com conta não aparece aqui (está em
 * "Pessoas com acesso"). Retornos no alerta do topo da página.
 */
export function ApprovalPeopleSection({ section }: { section: ApprovalPeopleSectionView }) {
  return (
    <section
      className="card min-w-0 lg:col-span-3"
      aria-labelledby="pessoas-aprovacao"
      data-testid="approval-people"
    >
      <header className="flex flex-col gap-2 border-b border-slate-200 px-4 py-3 sm:flex-row sm:items-start sm:justify-between dark:border-slate-800">
        <div className="min-w-0">
          <h2 id="pessoas-aprovacao" className="text-sm font-semibold">
            {M.sectionTitle}
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">{M.anyDeciderApproves}</p>
        </div>
        {section.canManage && <GuestDialog clientUlid={section.clientUlid} guest={null} />}
      </header>
      {section.people.length === 0 ? (
        <EmptyState title="Ninguém nas pessoas da aprovação">{M.empty}</EmptyState>
      ) : (
        <>
          {!section.hasDecider && (
            <div className="px-4 pt-3">
              <Alert type="info">{M.noDecider}</Alert>
            </div>
          )}
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {section.people.map((person) => (
              <PersonRow
                key={`${person.kind}-${person.ulid}`}
                person={person}
                clientUlid={section.clientUlid}
                canManage={section.canManage}
              />
            ))}
          </ul>
        </>
      )}
      {section.shadowed.length > 0 && (
        <ul
          className="divide-y divide-slate-100 border-t border-slate-100 dark:divide-slate-800 dark:border-slate-800"
          aria-label="Cadastros sem conta repetidos"
        >
          {section.shadowed.map((person) => (
            <li
              key={`shadowed-${person.ulid}`}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium [overflow-wrap:anywhere]">{person.name}</p>
                <p className="text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
                  {person.email} · {M.shadowedGuest}
                </p>
              </div>
              {section.canManage && <RemoveGuestButton person={person} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function PersonRow({
  person,
  clientUlid,
  canManage,
}: {
  person: ApprovalPersonRowView;
  clientUlid: string;
  canManage: boolean;
}) {
  return (
    <li
      className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid="approval-person"
    >
      <div className="min-w-0">
        <p className="text-sm font-medium [overflow-wrap:anywhere]">{person.name}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
          <Badge classes={NEUTRAL_BADGE}>
            {person.kind === 'member' ? M.withAccount : M.withoutAccount}
          </Badge>
          <span>{person.roleLabel}</span>
          <span aria-hidden="true">·</span>
          <span>{M.receivesEmail(person.receivesEmail)}</span>
        </p>
        {person.email !== null && (
          <p className="mt-0.5 text-xs text-slate-600 [overflow-wrap:anywhere] dark:text-slate-300">
            {person.email}
            {person.phone !== null ? ` · WhatsApp ${person.phone}` : ''}
          </p>
        )}
        {person.note !== null && (
          <p className="mt-1 text-xs text-amber-800 dark:text-amber-300">{person.note}</p>
        )}
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-2">
          {person.kind === 'member' ? (
            <MemberRoleDialog clientUlid={clientUlid} person={person} />
          ) : (
            <>
              <GuestDialog clientUlid={clientUlid} guest={person} />
              <RemoveGuestButton person={person} />
            </>
          )}
        </div>
      )}
    </li>
  );
}

function RemoveGuestButton({ person }: { person: ApprovalPersonRowView }) {
  return (
    <ActionButton
      action={removerPessoaSemConta.bind(null, person.ulid)}
      confirm={M.guestRemoveConfirm(person.name)}
      confirmLabel="Remover"
      pendingLabel="Removendo…"
    >
      Remover<span className="sr-only"> {person.name}</span>
    </ActionButton>
  );
}

/** Fecha o diálogo e leva o retorno ao alerta do topo quando a ação deu certo. */
function useCloseOnSuccess(state: State, onDone: () => void) {
  const show = usePageFeedback();
  const handled = useRef<State>(null);
  useEffect(() => {
    if (state === null || state === handled.current) {
      return;
    }
    handled.current = state;
    if (state.ok) {
      show(state);
      onDone();
    }
  }, [state, show, onDone]);
}

function MemberRoleDialog({
  clientUlid,
  person,
}: {
  clientUlid: string;
  person: ApprovalPersonRowView;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="px-3 py-1.5 text-xs">
          Mudar papel<span className="sr-only"> de {person.name} na aprovação</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Papel de ${person.name} na aprovação`}
        description="Decide aprova ou pede ajustes; Revisa comenta; Acompanha só vê. Ao tirar o Decide, os links que a pessoa tem deixam de valer."
      >
        <div className="mt-4">
          <MemberRoleForm clientUlid={clientUlid} person={person} onDone={() => setOpen(false)} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

const MemberRoleForm = withActionConnection(function MemberRoleForm({
  clientUlid,
  person,
  onDone,
  connection,
}: {
  clientUlid: string;
  person: ApprovalPersonRowView;
  onDone: () => void;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(
    connection,
    mudarPapelNaAprovacao.bind(null, clientUlid, person.ulid),
    null,
    { messages: FORM_CONNECTION_MESSAGES },
  );
  const { state, formAction, draft } = connected;
  useCloseOnSuccess(state, onDone);
  const prefix = useId();
  const roleId = `${prefix}-role`;
  const emailsId = `${prefix}-emails`;
  const roleErrors = fieldErrors(state, P.role);
  const emailErrors = fieldErrors(state, P.receivesEmail);
  const currentRole = person.chosenRole ?? 'default';
  const currentEmails =
    person.chosenReceivesEmail === null ? 'default' : person.chosenReceivesEmail ? 'yes' : 'no';
  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      className="flex min-w-0 flex-col gap-4"
      noValidate
    >
      <FormAlerts
        state={state !== null && !state.ok ? state : null}
        fields={[P.role, P.receivesEmail]}
        className=""
      />
      <Field id={roleId} label="Papel na aprovação" errors={roleErrors}>
        <Select
          name={P.role}
          defaultValue={draft?.[P.role] ?? fieldValue(state, P.role) ?? currentRole}
          {...fieldA11y(roleId, roleErrors)}
        >
          <option value="default">Padrão da conta</option>
          {/* O visualizador do portal não decide (A-D3): a opção sai da lista; o servidor recusa. */}
          {ApprovalRole.values
            .filter((role) => person.canDecide || role !== ApprovalRole.Decider)
            .map((role) => (
              <option key={role} value={role}>
                {ApprovalRole.label(role)}
              </option>
            ))}
        </Select>
      </Field>
      {!person.canDecide && (
        <p className="-mt-2 text-xs text-slate-600 dark:text-slate-300">{M.viewerCannotDecide}</p>
      )}
      <Field id={emailsId} label="Recebe os e-mails da aprovação" errors={emailErrors}>
        <Select
          name={P.receivesEmail}
          defaultValue={
            draft?.[P.receivesEmail] ?? fieldValue(state, P.receivesEmail) ?? currentEmails
          }
          {...fieldA11y(emailsId, emailErrors)}
        >
          <option value="default">Padrão da conta</option>
          <option value="yes">Sim</option>
          <option value="no">Não</option>
        </Select>
      </Field>
      {connected.lostAlert}
      <SubmitButton pendingLabel="Salvando…">Salvar papel</SubmitButton>
    </form>
  );
});

function GuestDialog({
  clientUlid,
  guest,
}: {
  clientUlid: string;
  guest: ApprovalPersonRowView | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DialogRoot open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {guest === null ? (
          <Button variant="secondary" className="shrink-0 px-3 py-1.5 text-xs">
            Adicionar pessoa sem conta
          </Button>
        ) : (
          <Button variant="secondary" className="px-3 py-1.5 text-xs">
            Mudar papel<span className="sr-only"> de {guest.name} na aprovação</span>
          </Button>
        )}
      </DialogTrigger>
      <DialogContent
        title={guest === null ? 'Adicionar pessoa sem conta' : `Dados de ${guest.name}`}
        description="Para quem aprova pelo link, sem entrar no portal. Os pedidos chegam pelo e-mail informado."
      >
        <div className="mt-4">
          <GuestForm clientUlid={clientUlid} guest={guest} onDone={() => setOpen(false)} />
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

const GuestForm = withActionConnection(function GuestForm({
  clientUlid,
  guest,
  onDone,
  connection,
}: {
  clientUlid: string;
  guest: ApprovalPersonRowView | null;
  onDone: () => void;
} & ConnectionProp) {
  const connected = useConnectedActionState<State>(
    connection,
    salvarPessoaSemConta.bind(null, clientUlid, guest?.ulid ?? null),
    null,
    { messages: FORM_CONNECTION_MESSAGES },
  );
  const { state, formAction, draft } = connected;
  useCloseOnSuccess(state, onDone);
  const prefix = useId();
  const ids = {
    name: `${prefix}-name`,
    email: `${prefix}-email`,
    phone: `${prefix}-phone`,
    role: `${prefix}-role`,
    receives: `${prefix}-receives`,
  };
  const errors = {
    name: fieldErrors(state, P.name),
    email: fieldErrors(state, P.email),
    phone: fieldErrors(state, P.phone),
    role: fieldErrors(state, P.role),
  };
  const value = (field: string, fallback: string) =>
    draft?.[field] ?? fieldValue(state, field) ?? fallback;
  const receivesDefault =
    draft !== null
      ? draft[P.receivesEmail] !== undefined
      : state !== null && !state.ok
        ? fieldValue(state, P.receivesEmail) === '1'
        : (guest?.receivesEmail ?? true);
  return (
    <form
      action={formAction}
      onSubmit={connected.onSubmit}
      className="flex min-w-0 flex-col gap-4"
      noValidate
    >
      <FormAlerts
        state={state !== null && !state.ok ? state : null}
        fields={[P.name, P.email, P.phone, P.role, P.receivesEmail]}
        className=""
      />
      <Field id={ids.name} label="Nome" errors={errors.name}>
        <Input
          name={P.name}
          defaultValue={value(P.name, guest?.name ?? '')}
          maxLength={APPROVAL_GUEST_NAME_MAX}
          autoComplete="off"
          required
          {...fieldA11y(ids.name, errors.name)}
        />
      </Field>
      <Field id={ids.email} label="E-mail" errors={errors.email}>
        <Input
          name={P.email}
          type="email"
          inputMode="email"
          defaultValue={value(P.email, guest?.email ?? '')}
          maxLength={255}
          autoComplete="off"
          required
          {...fieldA11y(ids.email, errors.email)}
        />
      </Field>
      <Field
        id={ids.phone}
        label="WhatsApp (opcional)"
        errors={errors.phone}
        hint="Com DDD, só para você mandar o link pelo WhatsApp."
      >
        <Input
          name={P.phone}
          type="tel"
          inputMode="tel"
          defaultValue={value(P.phone, guest?.phone ?? '')}
          maxLength={20}
          autoComplete="off"
          {...fieldA11y(ids.phone, errors.phone)}
        />
      </Field>
      <Field id={ids.role} label="Papel na aprovação" errors={errors.role}>
        <Select
          name={P.role}
          defaultValue={value(P.role, guest?.role ?? ApprovalRole.Decider)}
          {...fieldA11y(ids.role, errors.role)}
        >
          {ApprovalRole.values.map((role) => (
            <option key={role} value={role}>
              {ApprovalRole.label(role)}
            </option>
          ))}
        </Select>
      </Field>
      <Checkbox
        id={ids.receives}
        name={P.receivesEmail}
        value="1"
        defaultChecked={receivesDefault}
        label="Recebe os e-mails da aprovação"
      />
      {connected.lostAlert}
      <SubmitButton pendingLabel="Salvando…">
        {guest === null ? 'Adicionar pessoa' : 'Salvar dados'}
      </SubmitButton>
    </form>
  );
});
