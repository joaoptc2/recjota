import 'server-only';
import { formatDateTime } from '@/server/lib/dates';
import { firstName } from '@/shared/rules/approvals';
import { formatFileSize } from '@/shared/rules/galleries';
import type { AgencyBranding } from '../branding';
import type { MailTemplateData } from './definitions';
import {
  galleryDeadlineExtendedSentence,
  galleryExpiringSentence,
  galleryPurgeScheduledSubject,
  galleryPurgeScheduledTail,
  galleryReminderHeading,
  galleryReminderSentence,
  submissionCountText,
} from './gallery-definitions';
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
 * E-mails das galerias (ESPEC-FASES-2-4, F.9) em JSX, com a moldura da agência. O link é pessoal
 * (job sensível: sai do Redis ao terminar); o PIN nunca vai no e-mail.
 */

/** "Suas fotos estão prontas para escolher" (`gallery-invite`). */
export function GalleryInviteMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-invite'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const delivery = data.mode === 'delivery';
  const title = delivery ? 'Suas fotos estão liberadas' : 'Suas fotos estão prontas';
  return (
    <MailLayout branding={branding} preview={`${title} · ${branding.name}`}>
      <MailHeading>{title}</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        {delivery ? (
          <>
            As fotos de <strong>{data.galleryTitle}</strong> estão liberadas para baixar.
          </>
        ) : (
          <>
            As fotos de <strong>{data.galleryTitle}</strong> estão prontas para você escolher. Você
            não precisa criar conta.
          </>
        )}
      </MailText>
      {data.packageText !== null && <MailText>{data.packageText}</MailText>}
      {data.dueAt !== null && (
        <MailText>
          Escolha até <strong>{formatDateTime(data.dueAt, data.timezone)}</strong>.
        </MailText>
      )}
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        {delivery ? 'Ver e baixar as fotos' : 'Ver as fotos'}
      </MailButton>
      {data.hasPin && (
        <MailText>A galeria pede um PIN de 6 números. Ele vai numa mensagem separada.</MailText>
      )}
      {data.expiresAt !== null && (
        <MailText muted>
          A galeria fica disponível até {formatDateTime(data.expiresAt, data.timezone)}.
        </MailText>
      )}
      <MailText muted>
        Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.
      </MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** "Escolha recebida — {cliente}: N fotos" para a equipe (`gallery-submitted`). */
export function GallerySubmittedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-submitted'>;
  branding: AgencyBranding;
}) {
  const when = formatDateTime(data.submittedAt, data.timezone);
  return (
    <MailLayout branding={branding} preview={`Escolha recebida · ${data.clientName}`}>
      <MailHeading>Escolha recebida</MailHeading>
      <MailText>
        {data.channel === 'agency' ? (
          <>
            A escolha de <strong>{data.galleryTitle}</strong> foi registrada pela agência em {when}.
          </>
        ) : (
          <>
            {data.submittedByName} enviou a escolha de <strong>{data.galleryTitle}</strong> em{' '}
            {when}.
          </>
        )}
      </MailText>
      <MailPanel>
        <MailText>Cliente: {data.clientName}</MailText>
        <MailText>{submissionCountText(data)}</MailText>
      </MailPanel>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Abrir a escolha
      </MailButton>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** "Recebemos sua escolha" para quem enviou (`gallery-receipt`, sensível). */
export function GalleryReceiptMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-receipt'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const when = formatDateTime(data.submittedAt, data.timezone);
  const agency = data.channel === 'agency';
  const title = agency ? 'Sua escolha foi registrada' : 'Recebemos sua escolha';
  return (
    <MailLayout branding={branding} preview={`${title} · ${branding.name}`}>
      <MailHeading>{title}</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        {agency ? (
          <>
            A {branding.name} registrou a escolha de <strong>{data.galleryTitle}</strong> em {when}.
          </>
        ) : (
          <>
            Recebemos sua escolha de <strong>{data.galleryTitle}</strong> em {when}.
          </>
        )}
      </MailText>
      <MailPanel>
        <MailText>{submissionCountText(data)}</MailText>
        {data.reason !== null && <MailUserText>{`Motivo: ${data.reason}`}</MailUserText>}
        <MailText muted>Código do comprovante: {data.receiptCode}</MailText>
      </MailPanel>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Ver a galeria
      </MailButton>
      <MailText muted>
        A {branding.name} avisa você quando as fotos editadas forem liberadas. Para mudar a escolha,
        fale com a {branding.name}.
      </MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** "Sua seleção foi reaberta" (`gallery-reopened`, sensível). */
export function GalleryReopenedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-reopened'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  return (
    <MailLayout branding={branding} preview={`Sua seleção foi reaberta · ${branding.name}`}>
      <MailHeading>Sua seleção foi reaberta</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        A {branding.name} reabriu a seleção de <strong>{data.galleryTitle}</strong>. Você pode mudar
        a escolha e enviar de novo.
      </MailText>
      <MailPanel>
        <MailUserText>{`Motivo: ${data.reason}`}</MailUserText>
      </MailPanel>
      {data.dueAt !== null && (
        <MailText>
          Escolha até <strong>{formatDateTime(data.dueAt, data.timezone)}</strong>.
        </MailText>
      )}
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Ver as fotos
      </MailButton>
      <MailText muted>Este link é pessoal: não encaminhe.</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** "Suas fotos estão liberadas para baixar" (`gallery-released`, sensível). */
export function GalleryReleasedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-released'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const count = data.count === 1 ? '1 foto' : `${data.count} fotos`;
  return (
    <MailLayout branding={branding} preview={`Suas fotos estão liberadas · ${branding.name}`}>
      <MailHeading>Suas fotos estão liberadas</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        {count} de <strong>{data.galleryTitle}</strong>{' '}
        {data.count === 1 ? 'está liberada' : 'estão liberadas'} para baixar.
      </MailText>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Baixar as fotos
      </MailButton>
      <MailText muted>
        No celular, baixe foto por foto. O .zip funciona melhor no computador.
      </MailText>
      {data.expiresAt !== null && (
        <MailText muted>
          A galeria fica disponível até {formatDateTime(data.expiresAt, data.timezone)}.
        </MailText>
      )}
      <MailText muted>Este link é pessoal: não encaminhe.</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** "Seu arquivo .zip está pronto" (`gallery-zip-ready`, sensível): leva à galeria, não ao arquivo. */
export function GalleryZipReadyMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-zip-ready'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  return (
    <MailLayout branding={branding} preview={`Seu arquivo .zip está pronto · ${branding.name}`}>
      <MailHeading>Seu arquivo .zip está pronto</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>
        O arquivo com as fotos de <strong>{data.galleryTitle}</strong> (
        {formatFileSize(data.sizeBytes)}) está pronto. Abra a galeria e toque em &quot;Baixar
        todas&quot;.
      </MailText>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Abrir a galeria
      </MailButton>
      <MailText muted>
        O arquivo fica guardado até {formatDateTime(data.expiresAt, data.timezone)}.
      </MailText>
      <MailText muted>Este link é pessoal: não encaminhe.</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** Lembrete do prazo de escolha (`gallery-reminder`, sensível: leva o link pessoal). */
export function GalleryReminderMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-reminder'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const title = galleryReminderHeading(data.stage);
  // G5-D7 (G.5): depois do prazo o link expirou; o e-mail não leva botão nem link.
  const expired = data.stage === 'after';
  return (
    <MailLayout branding={branding} preview={`${title} · ${branding.name}`}>
      <MailHeading>{title}</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>{galleryReminderSentence(data, branding.name)}</MailText>
      {!expired && (
        <MailButton href={data.galleryUrl} color={branding.primaryColor}>
          Ver as fotos
        </MailButton>
      )}
      <MailText muted>
        {expired
          ? 'Qualquer dúvida, responda este e-mail.'
          : 'Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.'}
      </MailText>
      <MailText>{branding.name}</MailText>
      {!expired && <MailFallbackLink href={data.galleryUrl} />}
    </MailLayout>
  );
}

/** Prazo prorrogado (`gallery-deadline-extended`, sensível: leva o link pessoal). */
export function GalleryDeadlineExtendedMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-deadline-extended'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  const title = 'Novo prazo para escolher suas fotos';
  return (
    <MailLayout branding={branding} preview={`${title} · ${branding.name}`}>
      <MailHeading>{title}</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>{galleryDeadlineExtendedSentence(data, branding.name)}</MailText>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        Escolher as fotos
      </MailButton>
      <MailText muted>
        Este link é pessoal: não encaminhe. Qualquer dúvida, responda este e-mail.
      </MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** Aviso de validade, 7 dias e 1 dia antes (`gallery-expiring`, sensível). */
export function GalleryExpiringMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-expiring'>;
  branding: AgencyBranding;
}) {
  const greeting = firstName(data.recipientName);
  return (
    <MailLayout branding={branding} preview={`Sua galeria vai sair do ar · ${branding.name}`}>
      <MailHeading>Sua galeria vai sair do ar</MailHeading>
      {greeting !== null && <MailText>Olá, {greeting}.</MailText>}
      <MailText>{galleryExpiringSentence(data)}</MailText>
      <MailButton href={data.galleryUrl} color={branding.primaryColor}>
        {data.hasDownloads ? 'Baixar as fotos' : 'Ver a galeria'}
      </MailButton>
      <MailText muted>Para mais tempo, fale com a {branding.name}.</MailText>
      <MailText muted>Este link é pessoal: não encaminhe.</MailText>
      <MailText>{branding.name}</MailText>
      <MailFallbackLink href={data.galleryUrl} />
    </MailLayout>
  );
}

/** Fotos que saem do servidor pelo tempo de guarda (`gallery-purge-scheduled`, ESPEC-FASE-5 G.4). */
export function GalleryPurgeScheduledMail({
  data,
  branding,
}: {
  data: MailTemplateData<'gallery-purge-scheduled'>;
  branding: AgencyBranding;
}) {
  const first = firstName(data.recipientName);
  return (
    <MailLayout branding={branding} preview={galleryPurgeScheduledSubject(data)}>
      <MailHeading>Fotos de galerias vão sair do servidor</MailHeading>
      {first === null ? null : <MailText>Olá, {first}.</MailText>}
      <MailText>
        As fotos destas galerias de {data.clientName} saem do servidor pelo tempo de guarda:
      </MailText>
      <MailPanel>
        {data.galleries.map((gallery) => (
          <MailText key={`${gallery.title}-${gallery.purgeDate}`}>
            <strong>{gallery.title}</strong>: {gallery.purgeDate}
          </MailText>
        ))}
      </MailPanel>
      <MailText>A escolha e o comprovante continuam guardados; só as fotos saem.</MailText>
      <MailText>{galleryPurgeScheduledTail(data.canHold)}</MailText>
      <MailButton href={data.panelUrl} color={branding.primaryColor}>
        Abrir no painel
      </MailButton>
      <MailText>{branding.name}</MailText>
    </MailLayout>
  );
}
