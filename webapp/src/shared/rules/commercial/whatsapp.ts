import { firstName } from '../approvals';
import { formatBrl } from '../money';

/**
 * Mensagens prontas de WhatsApp do comercial (ESPEC-FASES-2-4, A.10 e G.2.2 item 6). O texto leva
 * o link e nunca um segredo (o código por e-mail vai só no e-mail). O endereço `wa.me` é montado
 * por `whatsAppUrl` (`src/shared/rules/whatsapp.ts`). Código puro.
 */

function greeting(recipientName: string | null | undefined): string {
  const first = firstName(recipientName);
  return first === null ? 'Olá!' : `Olá, ${first}!`;
}

function dateBr(date: string): string {
  const [year, month, day] = date.split('-');
  return `${day}/${month}/${year}`;
}

/**
 * "Olá, Ana! Segue o orçamento 2026/113 da RecJota: Proposta de conteúdo mensal. Total
 * R$ 8.400,00, válido até 08/01/2027. Para ver e aceitar pelo celular: https://…/orcamento/…"
 */
export function whatsAppQuoteText(input: {
  recipientName: string | null;
  agencyName: string;
  number: string;
  title: string;
  totalOnceCents: number;
  totalMonthlyCents: number;
  /** Último dia da validade (`AAAA-MM-DD`, Recife). */
  validUntil: string;
  url: string;
}): string {
  const totals: string[] = [];
  if (input.totalOnceCents > 0 || input.totalMonthlyCents === 0) {
    totals.push(formatBrl(input.totalOnceCents));
  }
  if (input.totalMonthlyCents > 0) {
    totals.push(`${formatBrl(input.totalMonthlyCents)}/mês`);
  }
  return (
    `${greeting(input.recipientName)} Segue o orçamento ${input.number} da ${input.agencyName}: ` +
    `${input.title.trim()}. Total ${totals.join(' + ')}, válido até ${dateBr(input.validUntil)}. ` +
    `Para ver e aceitar pelo celular: ${input.url}`
  );
}

/**
 * "Olá, Ana! O contrato 2026/045 da RecJota está pronto para você assinar. Para ler e assinar
 * pelo celular: https://…/contrato/…"
 */
export function whatsAppContractText(input: {
  recipientName: string | null;
  agencyName: string;
  number: string;
  url: string;
}): string {
  return (
    `${greeting(input.recipientName)} O contrato ${input.number} da ${input.agencyName} está pronto ` +
    `para você assinar. Para ler e assinar pelo celular: ${input.url}`
  );
}
