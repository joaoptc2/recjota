import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FirstOwnerForm,
  ForgotPasswordForm,
  InvitationForm,
  LoginForm,
  ResetPasswordForm,
} from '@/components/auth/auth-forms';
import { FormAlerts } from '@/components/auth/form-state';
import { ClientForm } from '@/components/clients/client-form';
import { ClientSettingsForm } from '@/components/clients/client-settings-form';
import { PostComposer } from '@/components/posts/post-composer';
import { BrandingForm } from '@/components/settings/branding-form';
import { InviteForm } from '@/components/users/invite-form';
import {
  estimateServerActionBodyBytes,
  exceedsServerActionBodyLimit,
  FORM_TOO_LARGE_MESSAGE,
  SERVER_ACTION_BODY_LIMIT_BYTES,
} from '@/shared/rules/form-size';
import { MEDIA_FOLDER_NAME_MAX, MEDIA_SEARCH_MAX } from '@/shared/rules/media';
import { EMAIL_MAX_LENGTH, NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH } from '@/shared/schemas/auth';
import { CLIENT_TEXT_MAX, DOCUMENT_MAX, GUIDELINES_MAX, NOTES_MAX } from '@/shared/schemas/clients';
import { POST_CAPTION_MAX, POST_FIRST_COMMENT_MAX } from '@/shared/schemas/posts';
import { AGENCY_NAME_MAX } from '@/shared/schemas/settings';

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useActionState: (_action: unknown, initial: unknown) => [initial, () => undefined, false],
  };
});

const noAction = async () => null;

/** `maxlength` do campo `name="..."` no HTML (ou `null` sem o atributo). */
function maxLengthOf(html: string, field: string): number | null {
  const tag = new RegExp(`<(?:input|textarea)\\b[^>]*\\bname="${field}"[^>]*>`).exec(html)?.[0];
  if (tag === undefined) {
    throw new Error(`Campo ${field} não encontrado`);
  }
  const match = /\bmaxLength="(\d+)"|\bmaxlength="(\d+)"/.exec(tag);
  return match === null ? null : Number(match[1] ?? match[2]);
}

describe('maxLength dos campos de texto = limite do schema (B1/B2)', () => {
  it('cadastro do cliente: nome, razão social, documento e observações (10.000)', () => {
    const html = renderToStaticMarkup(
      <ClientForm
        action={noAction}
        initial={{
          name: '',
          legalName: '',
          document: '',
          timezone: 'America/Sao_Paulo',
          contractStart: '',
          status: 'active',
          notes: '',
          primaryColor: '',
        }}
        brazilTimezones={['America/Sao_Paulo']}
        otherTimezones={[]}
        agencyColor="#4F46E5"
        submitLabel="Salvar"
        cancelHref="/painel/clientes"
      />,
    );
    expect(maxLengthOf(html, 'name')).toBe(CLIENT_TEXT_MAX);
    expect(maxLengthOf(html, 'legalName')).toBe(CLIENT_TEXT_MAX);
    expect(maxLengthOf(html, 'document')).toBe(DOCUMENT_MAX);
    expect(maxLengthOf(html, 'notes')).toBe(NOTES_MAX);
    expect(NOTES_MAX).toBe(10_000);
  });

  it('configuração do cliente: diretrizes da marca (10.000)', () => {
    const html = renderToStaticMarkup(
      <ClientSettingsForm
        action={noAction}
        initial={{
          approvalRequired: true,
          internalReviewRequired: false,
          approvalDeadlineHours: 48,
          autoPublishOnApproval: false,
          brandGuidelines: '',
        }}
      />,
    );
    expect(maxLengthOf(html, 'brandGuidelines')).toBe(GUIDELINES_MAX);
    expect(GUIDELINES_MAX).toBe(10_000);
  });

  it('branding da agência e convite: nome e e-mail', () => {
    const branding = renderToStaticMarkup(
      <BrandingForm
        action={noAction}
        initial={{ agencyName: 'A', supportEmail: '', primaryColor: '#4F46E5' }}
      />,
    );
    expect(maxLengthOf(branding, 'agencyName')).toBe(AGENCY_NAME_MAX);
    expect(maxLengthOf(branding, 'supportEmail')).toBe(EMAIL_MAX_LENGTH);

    const invite = renderToStaticMarkup(
      <InviteForm
        action={noAction}
        roles={[{ value: 'gestor', label: 'Gestor' }]}
        defaultRole={null}
      />,
    );
    expect(maxLengthOf(invite, 'name')).toBe(NAME_MAX_LENGTH);
    expect(maxLengthOf(invite, 'email')).toBe(EMAIL_MAX_LENGTH);
  });

  it('composer de post: legenda (5.000) e primeiro comentário (2.200), com o maior texto abaixo de 1 MB', () => {
    const html = renderToStaticMarkup(
      <PostComposer
        data={{
          client: {
            ulid: '01JCLIENTE0000000000000000',
            name: 'Acme',
            timeZone: 'America/Sao_Paulo',
          },
          post: null,
          initial: {
            type: 'feed_image',
            caption: '',
            firstComment: '',
            socialAccount: '',
            campaign: '',
            scheduledAt: '',
            media: [],
          },
          accounts: [],
          campaigns: [],
          hashtagSets: [],
          bestHours: {},
          permissions: { canSchedule: true, canRequestApproval: true, canUploadMedia: true },
          removedMediaCount: 0,
        }}
      />,
    );
    expect(maxLengthOf(html, 'caption')).toBe(POST_CAPTION_MAX);
    expect(maxLengthOf(html, 'firstComment')).toBe(POST_FIRST_COMMENT_MAX);
    expect([POST_CAPTION_MAX, POST_FIRST_COMMENT_MAX]).toEqual([5000, 2200]);
    const fields: Array<[string, string]> = [
      ['caption', '😀'.repeat(POST_CAPTION_MAX)],
      ['firstComment', '😀'.repeat(POST_FIRST_COMMENT_MAX)],
    ];
    expect(exceedsServerActionBodyLimit(fields, { ok: false, message: 'x', errors: {} })).toBe(
      false,
    );
  });

  it('telas de acesso: e-mail, nome e senha', () => {
    for (const html of [
      renderToStaticMarkup(<LoginForm action={noAction} />),
      renderToStaticMarkup(<ForgotPasswordForm action={noAction} />),
      renderToStaticMarkup(<ResetPasswordForm action={noAction} token="t" email="a@b.test" />),
      renderToStaticMarkup(<FirstOwnerForm action={noAction} accessKey="k" />),
    ]) {
      expect(maxLengthOf(html, 'email')).toBe(EMAIL_MAX_LENGTH);
    }
    const invitation = renderToStaticMarkup(
      <InvitationForm action={noAction} email="a@b.test" name={null} />,
    );
    expect(maxLengthOf(invitation, 'name')).toBe(NAME_MAX_LENGTH);
    expect(maxLengthOf(invitation, 'password')).toBe(PASSWORD_MAX_LENGTH);
    expect(maxLengthOf(invitation, 'passwordConfirmation')).toBe(PASSWORD_MAX_LENGTH);
    // Pasta e busca da biblioteca têm o limite desde o passo de mídia (e2e).
    expect([MEDIA_FOLDER_NAME_MAX, MEDIA_SEARCH_MAX]).toEqual([80, 100]);
  });
});

describe('corpo da Server Action acima do limite do Next: não sai do navegador', () => {
  it('o formulário com o maior texto permitido fica muito abaixo de 1 MB, mesmo com o estado anterior', () => {
    const fields: Array<[string, string]> = [
      ['name', 'ç'.repeat(CLIENT_TEXT_MAX)],
      ['notes', '😀'.repeat(NOTES_MAX / 2)],
    ];
    const previous = { ok: false, values: Object.fromEntries(fields) };
    expect(estimateServerActionBodyBytes(fields, previous)).toBeLessThan(100_000);
    expect(exceedsServerActionBodyLimit(fields, previous)).toBe(false);
  });

  it('texto de 1 MB (maxLength removido ou campo sem limite) é barrado com folga para o multipart', () => {
    expect(
      exceedsServerActionBodyLimit([['notes', 'a'.repeat(SERVER_ACTION_BODY_LIMIT_BYTES)]]),
    ).toBe(true);
    // Logo abaixo do limite, mas sem espaço para o resto do corpo: também barrado.
    expect(exceedsServerActionBodyLimit([['notes', 'a'.repeat(1_000_000)]])).toBe(true);
    // O estado anterior (valores devolvidos pelo servidor) vai junto no envio e conta.
    const half = 'a'.repeat(520_000);
    expect(exceedsServerActionBodyLimit([['notes', half]])).toBe(false);
    expect(exceedsServerActionBodyLimit([['notes', half]], { values: { notes: half } })).toBe(true);
  });

  it('a mensagem diz o que aconteceu e o que fazer, no alerta do formulário (e não o sucesso anterior)', () => {
    expect(FORM_TOO_LARGE_MESSAGE).toMatch(/grande demais.*Resuma o texto e tente de novo\./);
    const html = renderToStaticMarkup(
      <FormAlerts
        state={{ ok: true, message: 'Dados do cliente salvos.' }}
        fields={['notes']}
        localError={FORM_TOO_LARGE_MESSAGE}
      />,
    );
    expect(html).toContain('data-testid="form-error"');
    expect(html).toContain(FORM_TOO_LARGE_MESSAGE);
    expect(html).not.toContain('Dados do cliente salvos.');
  });
});
