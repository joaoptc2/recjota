import NextLink from 'next/link';
import { cn } from '@/components/ui/cn';
import { Badge } from '@/components/ui/display';
import {
  agencyDateBr,
  COMMERCIAL_ROUTES,
  COMMERCIAL_TAB_LABELS,
  CONTRACT_STATUS_BADGES,
  type CommercialTab,
  LEAD_STATUS_BADGES,
  QUOTE_STATUS_BADGES,
  quoteTotalLines,
} from '@/shared/commercial-view';
import { BillingKind } from '@/shared/enums/billing-kind';
import { ContractStatus } from '@/shared/enums/contract-status';
import { LeadStatus } from '@/shared/enums/lead-status';
import { QuoteStatus } from '@/shared/enums/quote-status';
import { COMMERCIAL_SCREEN_MESSAGES } from '@/shared/rules/commercial/screens';

/**
 * Peças do hub Comercial (ESPEC-FASES-2-4, G.6): as abas (links com `?aba=`, chips roláveis no
 * celular, a atual com `aria-current`), os cartões de contagem que levam ao filtro e as linhas de
 * cada lista. Sem estado: renderizam no servidor. Os valores saem do servidor já calculados;
 * aqui só a forma (Real, data de Recife).
 */

const CHIP =
  'inline-flex min-h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';
const CHIP_ON =
  'border-slate-950 bg-slate-950 text-slate-50 dark:border-slate-50 dark:bg-slate-50 dark:text-slate-950';
const CHIP_OFF =
  'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800';

export function CommercialTabs({
  tabs,
  current,
}: {
  tabs: readonly CommercialTab[];
  current: CommercialTab;
}) {
  return (
    <nav aria-label="Seções do Comercial" className="-mx-4 min-w-0 sm:mx-0">
      <ul className="flex gap-2 overflow-x-auto px-4 pb-1 sm:flex-wrap sm:overflow-visible sm:px-0">
        {tabs.map((tab) => (
          <li key={tab} className="shrink-0">
            <NextLink
              href={COMMERCIAL_ROUTES.hub({ aba: tab })}
              prefetch={false}
              aria-current={tab === current ? 'page' : undefined}
              className={cn(CHIP, tab === current ? CHIP_ON : CHIP_OFF)}
            >
              {COMMERCIAL_TAB_LABELS[tab]}
            </NextLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Cartão de contagem ("3 · Aguardando aceite") que abre a lista filtrada. */
export function CountCard({
  count,
  label,
  href,
  active,
}: {
  count: number;
  label: string;
  href: string;
  active: boolean;
}) {
  return (
    <NextLink
      href={href}
      prefetch={false}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'flex min-h-11 min-w-0 flex-col rounded-lg border px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600',
        active
          ? 'border-slate-950 dark:border-slate-50'
          : 'border-slate-200 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800',
      )}
    >
      <span className="font-mono text-xl font-semibold tabular-nums text-slate-950 dark:text-slate-50">
        {count}
      </span>
      <span className="text-xs text-slate-600 dark:text-slate-300">{label}</span>
    </NextLink>
  );
}

const ROW =
  'flex min-w-0 flex-col gap-1 rounded-lg border border-slate-200 bg-white px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:hover:bg-slate-800';

export interface QuoteRowData {
  ulid: string;
  numberLabel: string;
  version: number;
  title: string;
  status: QuoteStatus;
  partyName: string;
  isLead: boolean;
  totalOnceCents: number;
  totalMonthlyCents: number;
  expiresAt: Date | null;
}

export function QuoteRow({ quote }: { quote: QuoteRowData }) {
  const totals = quoteTotalLines(quote);
  return (
    <NextLink href={COMMERCIAL_ROUTES.quote(quote.ulid)} prefetch={false} className={ROW}>
      <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-sm font-medium text-slate-950 dark:text-slate-50">
          {quote.numberLabel} · v{quote.version}
        </span>
        <Badge classes={QUOTE_STATUS_BADGES[quote.status]}>{QuoteStatus.label(quote.status)}</Badge>
      </span>
      <span className="min-w-0 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
        {quote.partyName}
        {quote.isLead ? ' (contato)' : ''} · {totals.total}
        {totals.monthly !== null ? ` ${totals.monthly}` : ''}
      </span>
      {(quote.title !== '' || quote.expiresAt !== null) && (
        <span className="min-w-0 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
          {quote.title}
          {quote.title !== '' && quote.expiresAt !== null ? ' · ' : ''}
          {quote.expiresAt !== null ? `vale até ${agencyDateBr(quote.expiresAt)}` : ''}
        </span>
      )}
    </NextLink>
  );
}

export interface ContractRowData {
  ulid: string;
  numberLabel: string;
  title: string;
  status: ContractStatus;
  clientName: string;
  signedAt: Date | null;
  mineToSign: boolean;
}

export function ContractRow({ contract }: { contract: ContractRowData }) {
  return (
    <NextLink href={COMMERCIAL_ROUTES.contract(contract.ulid)} prefetch={false} className={ROW}>
      <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-sm font-medium text-slate-950 dark:text-slate-50">
          {contract.numberLabel}
        </span>
        <Badge classes={CONTRACT_STATUS_BADGES[contract.status]}>
          {ContractStatus.label(contract.status)}
        </Badge>
      </span>
      <span className="min-w-0 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
        {contract.clientName}
        {contract.title !== '' ? ` · ${contract.title}` : ''}
      </span>
      {(contract.mineToSign || contract.signedAt !== null) && (
        <span className="text-xs text-slate-500 dark:text-slate-400">
          {contract.mineToSign
            ? 'Falta a sua assinatura'
            : `Assinado em ${agencyDateBr(contract.signedAt as Date)}`}
        </span>
      )}
    </NextLink>
  );
}

export interface LeadRowData {
  ulid: string;
  label: string;
  status: LeadStatus;
  email: string | null;
  phone: string | null;
  ownerName: string | null;
  convertedClientName: string | null;
  quotesCount: number;
}

export function LeadRow({ lead }: { lead: LeadRowData }) {
  const contact = [lead.email, lead.phone].filter((value) => value !== null && value !== '');
  return (
    <NextLink href={COMMERCIAL_ROUTES.lead(lead.ulid)} prefetch={false} className={ROW}>
      <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-medium text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
          {lead.label}
        </span>
        <Badge classes={LEAD_STATUS_BADGES[lead.status]}>{LeadStatus.label(lead.status)}</Badge>
      </span>
      {contact.length > 0 && (
        <span className="min-w-0 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
          {contact.join(' · ')}
        </span>
      )}
      <span className="min-w-0 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
        {lead.ownerName ?? COMMERCIAL_SCREEN_MESSAGES.leads.noOwner}
        {' · '}
        {lead.quotesCount === 1 ? '1 orçamento' : `${lead.quotesCount} orçamentos`}
        {lead.convertedClientName !== null ? ` · cliente ${lead.convertedClientName}` : ''}
      </span>
    </NextLink>
  );
}

export interface CatalogRowData {
  ulid: string;
  name: string;
  description: string | null;
  unitLabel: string;
  priceLabel: string;
  priceIsZero: boolean;
  billing: BillingKind;
  details: string | null;
  archived: boolean;
}

export function CatalogRow({ item }: { item: CatalogRowData }) {
  return (
    <NextLink href={COMMERCIAL_ROUTES.catalogItem(item.ulid)} prefetch={false} className={ROW}>
      <span className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 text-sm font-medium text-slate-950 [overflow-wrap:anywhere] dark:text-slate-50">
          {item.name}
        </span>
        {item.archived && <Badge>{COMMERCIAL_SCREEN_MESSAGES.catalog.archivedBadge}</Badge>}
      </span>
      <span className="min-w-0 text-sm text-slate-700 [overflow-wrap:anywhere] dark:text-slate-200">
        {item.priceIsZero
          ? `${COMMERCIAL_SCREEN_MESSAGES.catalog.zeroPrice} · ${item.billing === BillingKind.Monthly ? 'todo mês' : item.unitLabel.toLocaleLowerCase('pt-BR')}`
          : item.priceLabel}
      </span>
      {item.details !== null && (
        <span className="min-w-0 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">
          {item.details}
        </span>
      )}
    </NextLink>
  );
}
