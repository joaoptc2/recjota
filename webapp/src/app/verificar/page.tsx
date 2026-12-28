import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { PublicShell } from '@/components/public/public-shell';
import { Alert, Button, Field, Input } from '@/components/ui';
import { publicPageMetadata } from '@/server/lib/public-page';
import { getShellBranding } from '@/server/modules/shell/queries';
import { COMMERCIAL_ROUTES, normalizeVerificationCode } from '@/shared/commercial-view';
import { VERIFY_MESSAGES as V } from '@/shared/rules/commercial/contract-screens';

type Query = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const agencyName = (await getShellBranding()).name;
  return publicPageMetadata({ title: V.pageTitle(agencyName) });
}

/**
 * `/verificar` (ESPEC-FASES-2-4, G.2.8; passo C11b): quem tem o PDF digita o código de
 * verificação impresso nele. Formulário GET sem JavaScript: código bem formado vai para
 * `/verificar/<código>`; malformado fica aqui com o erro junto do campo (sem dizer se existe).
 */
export default async function VerifyPage({ searchParams }: { searchParams: Query }) {
  const query = await searchParams;
  const raw = Array.isArray(query.codigo) ? query.codigo[0] : query.codigo;
  // Com `noValidate` (TELAS-427), quem responde é o servidor: enviado vazio ou malformado, o
  // erro aparece junto do campo; só a primeira visita (sem `?codigo=`) vem sem erro.
  let invalid = false;
  if (raw !== undefined) {
    const code = raw.trim() === '' ? null : normalizeVerificationCode(raw);
    if (code !== null) {
      redirect(COMMERCIAL_ROUTES.verifyCode(code));
    }
    invalid = true;
  }
  const agencyName = (await getShellBranding()).name;
  return (
    <PublicShell agencyName={agencyName} hideContact>
      <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{V.title}</h1>
      <p className="mt-2 text-sm text-slate-700 dark:text-slate-200">{V.intro}</p>
      <form
        method="get"
        action={COMMERCIAL_ROUTES.verify}
        noValidate
        className="card mt-6 space-y-4 p-5"
        data-testid="verify-form"
      >
        {invalid && (
          <Alert type="error" live={false} role="alert">
            {V.invalid}
          </Alert>
        )}
        <Field
          id="verificar-codigo"
          label={V.codeLabel}
          hint={V.codeHint}
          errors={invalid ? [V.invalid] : undefined}
        >
          <Input
            id="verificar-codigo"
            name="codigo"
            defaultValue={raw ?? ''}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={40}
            required
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? 'verificar-codigo-erro' : undefined}
          />
        </Field>
        <Button type="submit" className="min-h-11">
          {V.submit}
        </Button>
      </form>
    </PublicShell>
  );
}
