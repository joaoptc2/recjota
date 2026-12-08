import 'server-only';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgencyBranding } from './branding';
import { ApprovalDeadlineMail } from './templates/approval-deadline';
import { ApprovalDecidedMail } from './templates/approval-decided';
import { ApprovalRequestedMail } from './templates/approval-requested';
import {
  type MailTemplateData,
  type MailTemplateName,
  mailTemplates,
} from './templates/definitions';
import { PasswordResetMail } from './templates/password-reset';
import { UserInvitedMail } from './templates/user-invited';

/**
 * Monta assunto, HTML e texto de um e-mail. Usa `react-dom/server`, que não
 * roda na camada de Server Components do Next: este arquivo só é carregado
 * pelo worker (processador da fila `mail`) e pelos testes — nunca importe-o
 * de página, Server Action ou Route Handler (use `sendMail`).
 */

type Components = {
  [N in MailTemplateName]: (props: {
    data: MailTemplateData<N>;
    branding: AgencyBranding;
  }) => ReactElement;
};

const components: Components = {
  'password-reset': PasswordResetMail,
  'user-invited': UserInvitedMail,
  'approval-requested': ApprovalRequestedMail,
  'approval-deadline': ApprovalDeadlineMail,
  'approval-decided': ApprovalDecidedMail,
};

export interface RenderedMail {
  subject: string;
  html: string;
  text: string;
}

export function renderMail<N extends MailTemplateName>(
  template: N,
  input: unknown,
  branding: AgencyBranding,
): RenderedMail {
  const definition = mailTemplates[template];
  const data = definition.schema.parse(input) as MailTemplateData<N>;
  const Component = components[template] as (props: {
    data: MailTemplateData<N>;
    branding: AgencyBranding;
  }) => ReactElement;
  const html = `<!DOCTYPE html>${renderToStaticMarkup(<Component data={data} branding={branding} />)}`;
  return {
    subject: (definition.subject as (d: MailTemplateData<N>, b: AgencyBranding) => string)(
      data,
      branding,
    ),
    html,
    text: (definition.text as (d: MailTemplateData<N>, b: AgencyBranding) => string)(
      data,
      branding,
    ),
  };
}
