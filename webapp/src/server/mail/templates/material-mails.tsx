import 'server-only';
import type { AgencyBranding } from '../branding';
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
import {
  materialReadySentences,
  materialReminderSentences,
  materialRequestedSentences,
} from './material-definitions';

/**
 * Componentes JSX dos e-mails de `material-definitions.ts` (grupo da trilha A2). `render.tsx` junta
 * `...materialMailComponents` e o tipo de lá exige um componente para cada template do grupo.
 * Rótulos dos itens e o recado da agência são texto digitado: saem literais (`MailUserText`).
 */

function ItemList({ title, items }: { title: string; items: readonly string[] }) {
  return (
    <MailPanel>
      <p style={{ margin: '0 0 6px', fontWeight: 600 }}>{title}</p>
      {items.map((item, index) => (
        // A ordem é a do checklist e os rótulos podem se repetir.
        // biome-ignore lint/suspicious/noArrayIndexKey: lista fixa do e-mail, sem reordenação
        <MailUserText key={index}>{`• ${item}`}</MailUserText>
      ))}
    </MailPanel>
  );
}

function MaterialRequestedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'material-requested'>;
  branding: AgencyBranding;
}) {
  const s = materialRequestedSentences(data, branding.name);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      {s.due !== null && <MailText>{s.due}</MailText>}
      {data.message !== null && (
        <MailPanel>
          <MailUserText>{data.message}</MailUserText>
        </MailPanel>
      )}
      <ItemList title={s.itemsTitle} items={data.items} />
      <MailButton href={data.portalUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText muted>{s.footer}</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.portalUrl} />
    </MailLayout>
  );
}

function MaterialReminderMail({
  data,
  branding,
}: {
  data: MailTemplateData<'material-reminder'>;
  branding: AgencyBranding;
}) {
  const s = materialReminderSentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <ItemList title={s.itemsTitle} items={data.items} />
      <MailButton href={data.portalUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText muted>{s.footer}</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.portalUrl} />
    </MailLayout>
  );
}

function MaterialReadyMail({
  data,
  branding,
}: {
  data: MailTemplateData<'material-ready'>;
  branding: AgencyBranding;
}) {
  const s = materialReadySentences(data);
  return (
    <MailLayout branding={branding} preview={`${s.subject} · ${branding.name}`}>
      <MailHeading>{s.subject}</MailHeading>
      {s.greeting !== null && <MailText>Olá, {s.greeting}.</MailText>}
      <MailText>{s.lead}</MailText>
      <ItemList title={s.itemsTitle} items={data.items} />
      <MailButton href={data.requestUrl} color={branding.primaryColor}>
        {s.button}
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.requestUrl} />
    </MailLayout>
  );
}

export const materialMailComponents = {
  'material-requested': MaterialRequestedMail,
  'material-reminder': MaterialReminderMail,
  'material-ready': MaterialReadyMail,
} as const;
