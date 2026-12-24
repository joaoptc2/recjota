import { BriefStatus } from '../enums/brief-status';
import { limitText } from './text';

/**
 * Briefings — código puro (servidor e navegador). O Laravel tem a tabela, o
 * model, o enum e a policy, mas nenhuma tela nem caso de uso (POSTS-117): a
 * tela do painel é do webapp (docs/ARQUITETURA.md, seção 20). O portal
 * ("Solicitações") continua "em breve" até o bloco do portal.
 *
 * Fluxo no painel: quem tem `briefs.create` registra o briefing do cliente
 * (nasce "Enviado", com quem registrou e quando); quem tem `briefs.manage`
 * muda a situação entre Enviado, Em produção, Atendido e Arquivado. O
 * "Rascunho" é do cliente que ainda escreve no portal: a agência não o vê nem
 * o escolhe.
 */

export const BRIEF_TITLE_MAX = 255;
export const BRIEF_BODY_MAX = 10_000;

/** Situações que a agência escolhe (sem "Rascunho"). */
export const AGENCY_BRIEF_STATUSES: readonly BriefStatus[] = Object.freeze([
  BriefStatus.Submitted,
  BriefStatus.InProgress,
  BriefStatus.Done,
  BriefStatus.Archived,
]);

/** Filtro da lista (`?situacao=`): abertos (padrão), atendidos, arquivados ou todos. */
export const BRIEF_FILTERS = ['abertos', 'atendidos', 'arquivados', 'todos'] as const;
export type BriefFilter = (typeof BRIEF_FILTERS)[number];
export const DEFAULT_BRIEF_FILTER: BriefFilter = 'abertos';

export const BRIEF_FILTER_LABELS: Readonly<Record<BriefFilter, string>> = Object.freeze({
  abertos: 'Abertos',
  atendidos: 'Atendidos',
  arquivados: 'Arquivados',
  todos: 'Todos',
});

/**
 * Situações de cada filtro: "Abertos" = Enviado e Em produção (os
 * `openBriefs` do painel do portal no Laravel, POSTS-117).
 */
export const BRIEF_FILTER_STATUSES: Readonly<Record<BriefFilter, readonly BriefStatus[]>> =
  Object.freeze({
    abertos: [BriefStatus.Submitted, BriefStatus.InProgress],
    atendidos: [BriefStatus.Done],
    arquivados: [BriefStatus.Archived],
    todos: AGENCY_BRIEF_STATUSES,
  });

export function parseBriefFilter(value: unknown): BriefFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && (BRIEF_FILTERS as readonly string[]).includes(raw)
    ? (raw as BriefFilter)
    : DEFAULT_BRIEF_FILTER;
}

/** Cores do selo de cada situação (no padrão dos selos do Laravel). */
export const BRIEF_STATUS_CLASSES: Readonly<Record<BriefStatus, string>> = Object.freeze({
  draft:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
  submitted:
    'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-400/30',
  in_progress:
    'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-400/30',
  done: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-400/30',
  archived:
    'bg-slate-100 text-slate-600 ring-slate-500/20 dark:bg-slate-500/10 dark:text-slate-300 dark:ring-slate-400/30',
});

export const BRIEF_MESSAGES = Object.freeze({
  titleRequired: 'Informe o título do briefing.',
  titleTooLong: `O título pode ter no máximo ${BRIEF_TITLE_MAX} caracteres. Abrevie e tente de novo.`,
  bodyTooLong: `O briefing pode ter no máximo ${BRIEF_BODY_MAX.toLocaleString('pt-BR')} caracteres. Resuma o texto e tente de novo.`,
  client: 'Escolha o cliente do briefing na lista e tente de novo.',
  status: 'Escolha uma situação da lista: Enviado, Em produção, Atendido ou Arquivado.',
  briefNotFound:
    'Este briefing não existe mais (pode ter sido excluído). Atualize a página para ver a lista como está agora.',
  clientArchived:
    'O cliente deste briefing foi arquivado, e os briefings dele não mudam mais. Atualize a página para ver a lista como está agora.',
  draftOfClient:
    'Este briefing ainda é um rascunho do cliente: a agência só vê e muda o briefing depois que o cliente o envia. Atualize a página para ver a lista como está agora.',
  created: 'Briefing registrado como "Enviado". Mude a situação quando a produção começar.',
});

/** Retorno de mudar a situação: "“{título, 40}” agora está Em produção." */
export function briefStatusMessage(title: string, status: BriefStatus): string {
  return `“${limitText(title, 40)}” agora está ${BriefStatus.label(status)}.`;
}

/** Retorno quando a situação escolhida é a que já estava. */
export function briefUnchangedMessage(title: string, status: BriefStatus): string {
  return `“${limitText(title, 40)}” já estava ${BriefStatus.label(status)}.`;
}
