'use client';

import NextLink from 'next/link';
import {
  type ConnectionProp,
  useConnectedActionState,
  withActionConnection,
} from '@/components/feedback/action-connection';
import { LinkButton } from '@/components/ui/button';
import { Field, fieldA11y, Input } from '@/components/ui/form';
import { SubmitButton } from '@/components/ui/submit-button';
import type { ActionResult } from '@/server/lib/action-result';
import { ROUTES } from '@/shared/routes';
import { AUTH_CONNECTION_MESSAGES, FORM_CONNECTION_MESSAGES } from '@/shared/rules/connection';
import { EMAIL_MAX_LENGTH, NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH } from '@/shared/schemas/auth';
import { FormAlerts, fieldErrors, fieldValue } from './form-state';

/**
 * Formulários das telas de acesso (textos e campos do Laravel,
 * `resources/views/auth/*.blade.php`). Funcionam também sem JavaScript: a
 * Server Action é o `action` do formulário. A senha nunca volta preenchida.
 *
 * Sem conexão (ou com a resposta inesperada do servidor, como o 502 do proxy
 * no deploy), o formulário volta com o que estava nos campos (menos a senha)
 * e o aviso junto do botão, com o foco, em vez de a tela virar o "Erro 500"
 * (ARQUITETURA §15).
 */

type State = ActionResult | null;
type FormAction = (state: State, formData: FormData) => Promise<State>;

/** O que estava no campo no envio sem resposta (o `fieldValue` do erro vem antes). */
function typedValue(
  state: State,
  draft: Readonly<Record<string, string>> | null,
  field: string,
): string | undefined {
  return fieldValue(state, field) ?? draft?.[field];
}

export const LoginForm = withActionConnection(function LoginForm({
  action,
  returnTo,
  connection,
}: { action: FormAction; returnTo?: string | null } & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: AUTH_CONNECTION_MESSAGES },
  );
  const email = fieldErrors(state, 'email');
  const password = fieldErrors(state, 'password');
  const typedEmail = typedValue(state, draft, 'email');
  return (
    <>
      <FormAlerts state={state} fields={['email', 'password']} />
      <form action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
        {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}
        <Field id="email" label="E-mail" errors={email}>
          <Input
            {...fieldA11y('email', email)}
            name="email"
            type="email"
            maxLength={EMAIL_MAX_LENGTH}
            inputMode="email"
            autoComplete="username"
            required
            autoFocus
            defaultValue={typedEmail}
            key={`email-${typedEmail ?? ''}`}
          />
        </Field>
        <Field id="password" label="Senha" errors={password}>
          <Input
            {...fieldA11y('password', password)}
            name="password"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="current-password"
            required
          />
        </Field>
        <div className="flex items-center justify-end">
          <NextLink
            href={ROUTES.forgotPassword}
            className="text-sm font-medium text-brand-600 hover:underline dark:text-brand-400"
          >
            Esqueci a senha
          </NextLink>
        </div>
        {lostAlert}
        <SubmitButton block pendingLabel="Entrando…">
          Entrar
        </SubmitButton>
      </form>
    </>
  );
});

export const ForgotPasswordForm = withActionConnection(function ForgotPasswordForm({
  action,
  connection,
}: { action: FormAction } & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: FORM_CONNECTION_MESSAGES },
  );
  const email = fieldErrors(state, 'email');
  const typedEmail = typedValue(state, draft, 'email');
  return (
    <>
      <FormAlerts state={state} fields={['email']} />
      <form action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field id="email" label="E-mail" errors={email}>
          <Input
            {...fieldA11y('email', email)}
            name="email"
            type="email"
            maxLength={EMAIL_MAX_LENGTH}
            inputMode="email"
            autoComplete="username"
            required
            autoFocus
            defaultValue={typedEmail}
            key={`email-${typedEmail ?? ''}`}
          />
        </Field>
        {lostAlert}
        <SubmitButton block>Enviar link</SubmitButton>
        <LinkButton href={ROUTES.login} variant="secondary" block>
          Voltar ao login
        </LinkButton>
      </form>
    </>
  );
});

export const ResetPasswordForm = withActionConnection(function ResetPasswordForm({
  action,
  token,
  email,
  connection,
}: {
  action: FormAction;
  token: string;
  email: string;
} & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: AUTH_CONNECTION_MESSAGES },
  );
  const emailErrors = fieldErrors(state, 'email');
  const password = fieldErrors(state, 'password');
  const typedEmail = typedValue(state, draft, 'email') ?? email;
  return (
    <>
      <FormAlerts state={state} fields={['email', 'password', 'passwordConfirmation', 'token']} />
      <form action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
        <input type="hidden" name="token" value={token} />
        <Field id="email" label="E-mail" errors={emailErrors ?? fieldErrors(state, 'token')}>
          <Input
            {...fieldA11y('email', emailErrors)}
            name="email"
            type="email"
            maxLength={EMAIL_MAX_LENGTH}
            inputMode="email"
            autoComplete="username"
            required
            defaultValue={typedEmail}
            key={`email-${typedEmail}`}
          />
        </Field>
        <Field id="password" label="Nova senha" errors={password}>
          <Input
            {...fieldA11y('password', password)}
            name="password"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
            autoFocus
          />
        </Field>
        <Field id="passwordConfirmation" label="Confirme a nova senha">
          <Input
            id="passwordConfirmation"
            name="passwordConfirmation"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
          />
        </Field>
        {lostAlert}
        <SubmitButton block>Redefinir senha</SubmitButton>
      </form>
    </>
  );
});

export const InvitationForm = withActionConnection(function InvitationForm({
  action,
  email,
  name,
  connection,
}: {
  action: FormAction;
  email: string;
  name: string | null;
} & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: AUTH_CONNECTION_MESSAGES },
  );
  const nameErrors = fieldErrors(state, 'name');
  const password = fieldErrors(state, 'password');
  const typedName = typedValue(state, draft, 'name') ?? name ?? '';
  return (
    <>
      <FormAlerts state={state} fields={['name', 'password', 'passwordConfirmation']} />
      <form action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field id="invitation-email" label="E-mail">
          <Input id="invitation-email" type="email" value={email} disabled readOnly />
        </Field>
        <Field id="name" label="Seu nome" errors={nameErrors}>
          <Input
            {...fieldA11y('name', nameErrors)}
            name="name"
            type="text"
            maxLength={NAME_MAX_LENGTH}
            autoComplete="name"
            required
            autoFocus
            defaultValue={typedName}
            key={`name-${typedName}`}
          />
        </Field>
        <Field id="password" label="Senha" errors={password}>
          <Input
            {...fieldA11y('password', password)}
            name="password"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
          />
        </Field>
        <Field id="passwordConfirmation" label="Confirme a senha">
          <Input
            id="passwordConfirmation"
            name="passwordConfirmation"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
          />
        </Field>
        {lostAlert}
        <SubmitButton block>Ativar meu acesso</SubmitButton>
      </form>
    </>
  );
});

/** `accessKey`: chave de instalação do link (`?chave=`), reenviada à Server Action. */
export const FirstOwnerForm = withActionConnection(function FirstOwnerForm({
  action,
  accessKey,
  connection,
}: { action: FormAction; accessKey: string } & ConnectionProp) {
  const { state, formAction, onSubmit, draft, lostAlert } = useConnectedActionState<State>(
    connection,
    action,
    null,
    { messages: AUTH_CONNECTION_MESSAGES },
  );
  const nameErrors = fieldErrors(state, 'name');
  const emailErrors = fieldErrors(state, 'email');
  const password = fieldErrors(state, 'password');
  const typedName = typedValue(state, draft, 'name') ?? '';
  const typedEmail = typedValue(state, draft, 'email') ?? '';
  return (
    <>
      <FormAlerts state={state} fields={['name', 'email', 'password', 'passwordConfirmation']} />
      <form action={formAction} onSubmit={onSubmit} className="space-y-4" noValidate>
        <input type="hidden" name="chave" value={accessKey} />
        <Field id="name" label="Seu nome" errors={nameErrors}>
          <Input
            {...fieldA11y('name', nameErrors)}
            name="name"
            type="text"
            maxLength={NAME_MAX_LENGTH}
            autoComplete="name"
            required
            autoFocus
            defaultValue={typedName}
            key={`name-${typedName}`}
          />
        </Field>
        <Field id="email" label="Seu e-mail" errors={emailErrors}>
          <Input
            {...fieldA11y('email', emailErrors)}
            name="email"
            type="email"
            maxLength={EMAIL_MAX_LENGTH}
            inputMode="email"
            autoComplete="username"
            required
            defaultValue={typedEmail}
            key={`email-${typedEmail}`}
          />
        </Field>
        <Field id="password" label="Senha" errors={password} hint="No mínimo 10 caracteres.">
          <Input
            {...fieldA11y('password', password)}
            name="password"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
          />
        </Field>
        <Field id="passwordConfirmation" label="Confirme a senha">
          <Input
            id="passwordConfirmation"
            name="passwordConfirmation"
            type="password"
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
          />
        </Field>
        {lostAlert}
        <SubmitButton block>Concluir instalação</SubmitButton>
      </form>
    </>
  );
});
