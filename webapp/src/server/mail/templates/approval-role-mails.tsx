import 'server-only';
import type { AgencyBranding } from '../branding';
import { approvalFollowUpSentences, approvalReviewSentences } from './approval-role-definitions';
import type { MailTemplateData } from './definitions';
import {
  MailButton,
  MailFallbackLink,
  MailHeading,
  MailLayout,
  MailPanel,
  MailText,
  MailUserText,
} from './layout';

/**
 * Componentes JSX dos e-mails de `approval-role-definitions.ts` (grupo da trilha A1; criado vazio pela
 * F0). `render.tsx` junta `...approvalRoleMailComponents` e o tipo de lá exige um componente para cada
 * template do grupo, com os dados do schema dele. A legenda sai literal (`MailUserText`).
 */

function PostPanel({
  typeLabel,
  caption,
  scheduled,
}: {
  typeLabel: string;
  caption: string;
  scheduled: string | null;
}) {
  return (
    <MailPanel>
      <p style={{ margin: '0 0 8px', fontWeight: 700 }}>{typeLabel}</p>
      <MailUserText>{caption}</MailUserText>
      {scheduled !== null && <p style={{ margin: '8px 0 0' }}>{scheduled}</p>}
    </MailPanel>
  );
}

function ApprovalReviewRequestedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'approval-review-requested'>;
  branding: AgencyBranding;
}) {
  const s = approvalReviewSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.heading}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <PostPanel
        typeLabel={data.postTypeLabel}
        caption={data.captionExcerpt}
        scheduled={s.scheduled}
      />
      <MailButton href={data.linkUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{s.noPassword}</MailText>
      {s.due !== null && <MailText>{s.due}</MailText>}
      <MailText>
        Obrigado,
        <br />
        {branding.name}
      </MailText>
      <MailText muted>{s.footer}</MailText>
      <MailFallbackLink href={data.linkUrl} />
    </MailLayout>
  );
}

function ApprovalFollowUpMail({
  data,
  branding,
}: {
  data: MailTemplateData<'approval-follow-up'>;
  branding: AgencyBranding;
}) {
  const s = approvalFollowUpSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.heading}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <PostPanel
        typeLabel={data.postTypeLabel}
        caption={data.captionExcerpt}
        scheduled={s.scheduled}
      />
      <MailButton href={data.linkUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{s.noPassword}</MailText>
      <MailText>{branding.name}</MailText>
      <MailText muted>{s.footer}</MailText>
      <MailFallbackLink href={data.linkUrl} />
    </MailLayout>
  );
}

export const approvalRoleMailComponents = {
  'approval-review-requested': ApprovalReviewRequestedMail,
  'approval-follow-up': ApprovalFollowUpMail,
} as const;
