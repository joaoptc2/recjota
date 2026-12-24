import 'server-only';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { resolveStoragePath } from '@/server/storage';
import { DocumentSequenceScope } from '@/shared/enums/document-sequence-scope';
import {
  isMembershipKey,
  isPostUlid,
  isRoleChangeKey,
  mergeRevokedAccess,
  NO_REVOKED_ACCESS,
  RESTORE_LIST_MAX_AGE_HOURS,
  type RestorePoint,
  type RevokedAccess,
} from '@/shared/rules/restore-guard';

/**
 * A lista do `posts:before-restore` no volume `storage` (ARQUITETURA §32): só o arquivo, sem banco —
 * o despachante e o importador a leem sem abrir conexão. A restauração do banco, o `dropdb` e a
 * reimportação não a apagam, e o backup e a restauração do volume (DEPLOY 8.2 e 8.5) deixam a
 * pasta `manutencao` de fora (`--exclude=./manutencao`): uma cópia antiga não troca a lista.
 */
export const RESTORE_LIST_PATH = 'manutencao/lista-restauracao.json';

const ulidList = z.array(z.string().refine(isPostUlid)).max(100_000);
const revokedSchema = z
  .object({
    approvalLinks: ulidList.default([]),
    invitations: ulidList.default([]),
    acceptedInvitations: ulidList.default([]),
    instagramAccounts: ulidList.default([]),
    cloudConnections: ulidList.default([]),
    people: ulidList.default([]),
    memberships: z.array(z.string().refine(isMembershipKey)).max(100_000).default([]),
    /** A lista guardada antes dos papéis entrarem nela não tem o campo: nenhum. */
    roleChanges: z.array(z.string().refine(isRoleChangeKey)).max(100_000).default([]),
    /** As galerias (Fase 2): a lista guardada antes delas não tem os campos — nenhuma. */
    galleryLinks: ulidList.default([]),
    closedGalleries: ulidList.default([]),
    /** Os links de cobrança (Fase 4): opcional, a lista antiga não tem o campo — nenhum. */
    financeChargeLinks: ulidList.optional(),
  })
  .default({
    approvalLinks: [],
    invitations: [],
    acceptedInvitations: [],
    instagramAccounts: [],
    cloudConnections: [],
    people: [],
    memberships: [],
    roleChanges: [],
    galleryLinks: [],
    closedGalleries: [],
  });

/**
 * A numeração usada no banco que esteve no ar (Fase 3, seção compartilhada com a Fase 4; ESPEC
 * A.15): o after-restore sobe cada sequência ao que já tinha saído (`setSequenceFloor`). A lista
 * guardada antes dela não tem o campo: nenhuma.
 */
const sequencesSchema = z
  .array(
    z.object({
      scope: z.enum(DocumentSequenceScope.values),
      year: z.number().int().min(2000).max(2999),
      last: z.number().int().min(0),
    }),
  )
  .max(10_000)
  .optional();

/** Orçamentos aceitos e contratos assinados depois do ponto (Fase 3): marcados para conferência. */
const commercialSchema = z
  .object({
    acceptedQuotes: ulidList.default([]),
    signedContracts: ulidList.default([]),
  })
  .optional();

/**
 * O financeiro depois do ponto (Fase 4, ESPEC A.15 e H.9), só ULIDs: títulos recebidos (`settled`:
 * o after-restore adia os lembretes deles e lista para registrar de novo), títulos criados
 * (`created`: listados para lançar de novo) e recebimentos estornados (`voided`: listados para
 * estornar de novo). A lista guardada antes dela não tem o campo: nada.
 */
const financeSchema = z
  .object({
    settled: ulidList.default([]),
    created: ulidList.default([]),
    voided: ulidList.default([]),
  })
  .optional();

const storedListSchema = z.object({
  format: z.literal(1),
  point: z.string().max(64),
  pointLabel: z.string().max(120),
  /** O `--desde` como foi digitado (o after-restore pede o mesmo; a mensagem o repete). */
  desde: z.string().max(120).optional(),
  createdAt: z.iso.datetime(),
  published: ulidList,
  changed: ulidList,
  /** Clientes excluídos de vez (LGPD) depois do ponto: o `posts:after-restore` refaz a exclusão. */
  erasedClients: ulidList.default([]),
  /** Acessos retirados depois do ponto: o `posts:after-restore` os retira de novo. */
  revoked: revokedSchema,
  sequences: sequencesSchema,
  commercial: commercialSchema,
  finance: financeSchema,
  appliedAt: z.iso.datetime().nullable(),
});
export type StoredRestoreList = z.infer<typeof storedListSchema>;
type SequenceList = NonNullable<StoredRestoreList['sequences']>;

export async function writeRestoreList(list: StoredRestoreList): Promise<void> {
  const file = resolveStoragePath(RESTORE_LIST_PATH);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const partial = `${file}.part`;
  await writeFile(partial, `${JSON.stringify(list, null, 2)}\n`, { mode: 0o600 });
  await rename(partial, file);
}

type RawList = { kind: 'missing' } | { kind: 'invalid' } | { kind: 'ok'; list: StoredRestoreList };

/**
 * A lista no disco: `missing` só quando o arquivo não existe. O arquivo que existe e não se lê
 * (fora do schema, JSON quebrado, sem permissão, erro de disco) é `invalid`: não dá para saber o
 * que ele protege, e quem o lê fecha (o motor não publica, o `posts:due` recusa).
 */
async function readRaw(): Promise<RawList> {
  let raw: string;
  try {
    raw = await readFile(resolveStoragePath(RESTORE_LIST_PATH), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
      ? { kind: 'missing' }
      : { kind: 'invalid' };
  }
  try {
    const result = storedListSchema.safeParse(JSON.parse(raw));
    return result.success ? { kind: 'ok', list: result.data } : { kind: 'invalid' };
  } catch {
    return { kind: 'invalid' };
  }
}

export type RestoreListState =
  | { kind: 'none' }
  | { kind: 'pending'; list: StoredRestoreList }
  | { kind: 'invalid' };

/**
 * O que a lista impõe agora: `pending` (guardada e ainda não aplicada, de qualquer ponto e idade),
 * `invalid` (existe e não se lê) ou `none` (não há, ou já foi aplicada). Com `pending` ou
 * `invalid` o despachante e a rede de segurança do motor não publicam nada (o banco pode ter
 * voltado sem o `posts:after-restore`), o `posts:due` não libera o worker, a Saúde do sistema
 * mostra o aviso vermelho e o importador manda resolver antes do 6.11. Nunca lança: um erro
 * inesperado também fecha (`invalid`).
 */
export async function restoreListState(): Promise<RestoreListState> {
  try {
    const read = await readRaw();
    if (read.kind === 'invalid') {
      return { kind: 'invalid' };
    }
    return read.kind === 'ok' && read.list.appliedAt === null
      ? { kind: 'pending', list: read.list }
      : { kind: 'none' };
  } catch {
    return { kind: 'invalid' };
  }
}

/** O `--desde` que reproduz o ponto da lista (o digitado, ou o derivado da chave). */
export function restoreListArg(list: StoredRestoreList): string {
  if (list.desde !== undefined && list.desde !== '') {
    return list.desde;
  }
  if (list.point === 'importacao') {
    return 'importacao';
  }
  return `${list.point.slice(0, 10)} ${list.point.slice(11, 16)}`;
}

const union = (...lists: ReadonlyArray<readonly string[]>) => [...new Set(lists.flat())];

export interface RestoreListContent {
  published: readonly string[];
  changed: readonly string[];
  erasedClients: readonly string[];
  revoked: RevokedAccess;
  /** A numeração do banco atual (Fase 3; a Fase 4 usa a mesma seção). */
  sequences?: SequenceList;
  /** O comercial depois do ponto (Fase 3). */
  commercial?: { acceptedQuotes: readonly string[]; signedContracts: readonly string[] };
  /** O financeiro depois do ponto (Fase 4). */
  finance?: {
    settled: readonly string[];
    created: readonly string[];
    voided: readonly string[];
  };
}

/** A maior numeração de cada (escopo, ano) entre as duas listas (somar nunca desce). */
function mergeSequences(...lists: ReadonlyArray<SequenceList>): SequenceList {
  const byKey = new Map<string, SequenceList[number]>();
  for (const row of lists.flat()) {
    const key = `${row.scope}:${row.year}`;
    const current = byKey.get(key);
    if (current === undefined || row.last > current.last) {
      byKey.set(key, { scope: row.scope, year: row.year, last: row.last });
    }
  }
  return [...byKey.values()].sort((a, b) =>
    a.scope === b.scope ? a.year - b.year : a.scope.localeCompare(b.scope),
  );
}

export interface SavedRestoreList {
  list: StoredRestoreList;
  /**
   * A lista ainda não aplicada que esta somou — do mesmo ponto (o banco que voltou duas vezes) ou
   * de outro (o backup danificado trocado pelo anterior; o banco já restaurado).
   */
  mergedWith: StoredRestoreList | null;
}

/**
 * Guarda a lista: só ULIDs, sem nome de cliente nem legenda. Se já há uma lista **ainda não
 * aplicada**, de qualquer ponto e idade, soma os ULIDs dela aos de agora em vez de substituí-la: é o
 * banco que voltou antes do `posts:after-restore` (recomeçar a importação de novo, com o fuso
 * corrigido; restaurar outra vez o mesmo backup; restaurar o backup anterior porque o escolhido
 * estava danificado), e o banco recém-restaurado — ou reimportado — já não mostra o que foi
 * publicado ou retirado no primeiro. Somar é seguro: o publicado depois de um ponto também foi
 * publicado depois de qualquer ponto anterior, cancelar o que já está no Instagram nunca publica e
 * retirar de novo um acesso já retirado não muda nada. O publicado vence o alterado. A lista
 * aplicada (o banco atual já tem a proteção) é substituída. O ponto e o `--desde` são os de agora.
 */
export async function saveRestoreList(
  point: RestorePoint,
  desde: string,
  content: RestoreListContent,
  now: Date,
): Promise<SavedRestoreList> {
  const previous = await readRaw();
  const mergedWith =
    previous.kind === 'ok' && previous.list.appliedAt === null ? previous.list : null;
  const published = union(mergedWith?.published ?? [], content.published);
  const list: StoredRestoreList = {
    format: 1,
    point: point.key,
    pointLabel: point.label,
    desde,
    createdAt: now.toISOString(),
    published,
    changed: union(mergedWith?.changed ?? [], content.changed).filter(
      (ulid) => !published.includes(ulid),
    ),
    erasedClients: union(mergedWith?.erasedClients ?? [], content.erasedClients),
    revoked: mergeRevokedAccess(
      mergedWith?.revoked ?? NO_REVOKED_ACCESS,
      content.revoked,
    ) as StoredRestoreList['revoked'],
    sequences: mergeSequences(mergedWith?.sequences ?? [], content.sequences ?? []),
    commercial: {
      acceptedQuotes: union(
        mergedWith?.commercial?.acceptedQuotes ?? [],
        content.commercial?.acceptedQuotes ?? [],
      ),
      signedContracts: union(
        mergedWith?.commercial?.signedContracts ?? [],
        content.commercial?.signedContracts ?? [],
      ),
    },
    finance: {
      settled: union(mergedWith?.finance?.settled ?? [], content.finance?.settled ?? []),
      created: union(mergedWith?.finance?.created ?? [], content.finance?.created ?? []),
      voided: union(mergedWith?.finance?.voided ?? [], content.finance?.voided ?? []),
    },
    appliedAt: null,
  };
  await writeRestoreList(list);
  return { list, mergedWith };
}

export type ReadListResult =
  | { kind: 'ok'; list: StoredRestoreList }
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'other_point'; list: StoredRestoreList }
  | { kind: 'expired'; list: StoredRestoreList };

/**
 * A lista para o `posts:after-restore`. A pendente vale de qualquer idade (o banco voltou e ela não
 * foi aplicada; o `posts:before-restore` também a soma de qualquer idade): do mesmo ponto, `ok`; de
 * outro, `other_point` (aplique-a com o ponto dela). A já aplicada só se confirma de novo do mesmo
 * ponto e até 24 h depois de feita (`expired` depois): de outro ponto ela não cobre esta restauração
 * (`missing`).
 */
export async function readRestoreList(point: RestorePoint, now: Date): Promise<ReadListResult> {
  const read = await readRaw();
  if (read.kind !== 'ok') {
    return read;
  }
  const { list } = read;
  if (list.appliedAt === null) {
    return list.point === point.key ? { kind: 'ok', list } : { kind: 'other_point', list };
  }
  if (list.point !== point.key) {
    return { kind: 'missing' };
  }
  const age = now.getTime() - new Date(list.createdAt).getTime();
  if (age > RESTORE_LIST_MAX_AGE_HOURS * 3_600_000 || age < -60_000) {
    return { kind: 'expired', list };
  }
  return { kind: 'ok', list };
}

/**
 * Apaga a lista que suspende a publicação (`posts:before-restore --descartar`): a não aplicada (a
 * pessoa desistiu de restaurar e o banco atual é o que estava no ar) ou a ilegível (o banco não
 * voltou, ou a conferência sem lista já foi feita). Devolve o que apagou, ou `none` se não havia
 * nada (a aplicada fica: o after-restore a confirma de novo).
 */
export async function discardRestoreList(): Promise<RestoreListState> {
  const state = await restoreListState();
  if (state.kind !== 'none') {
    await rm(resolveStoragePath(RESTORE_LIST_PATH), { force: true });
  }
  return state;
}

/** O comando completo da CLI no shell da VPS (o worker parado: `run`, não `exec`). */
export const CLI_RUN = 'docker compose run --rm --no-deps worker node /app/worker/dist/cli.js';

/** O valor como o shell o recebe inteiro (`"2026-12-05 08:30"` leva aspas). */
export function shellArg(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

/**
 * A lista ilegível explicada: o que aconteceu, o que o sistema faz (não publica) e os dois
 * caminhos — descartar (o banco não voltou) ou seguir sem a lista, como na última caixa da trava da
 * 8.4, e só então descartar. Nunca manda rodar o `posts:before-restore` (no banco já restaurado, a
 * lista sairia sem o que mudou depois do ponto). O mesmo texto em todo lugar que a lê.
 */
export function restoreInvalidMessage(): string {
  return `A lista do posts:before-restore guardada no volume storage (${RESTORE_LIST_PATH}) está ilegível (arquivo danificado ou editado à mão): não dá para saber o que ela protege, e o worker não publica nada enquanto ela estiver lá. Se o banco não voltou (você não restaurou nem recomeçou a importação), descarte-a: ${CLI_RUN} posts:before-restore --descartar. Se voltou, não há lista: siga como na última caixa da trava da 8.4 do DEPLOY.md — ${CLI_RUN} posts:due --sem-lista, confira no Instagram cada post que ele mostra e cancele o que já está lá com posts:cancel --ja-publicado <ULID>, exclua de novo os clientes excluídos, encerre todas as sessões com ${CLI_RUN} sessions:end-all (as do banco restaurado são as da hora do backup) e refaça pela tela os acessos retirados (também os papéis rebaixados; os convites aceitos depois do backup voltam pendentes, com o link do e-mail valendo: revogue-os em "Convites pendentes") — e só então a descarte.`;
}

/**
 * A lista pendente explicada: o que aconteceu (o banco voltou e o `posts:after-restore` não rodou),
 * o que o sistema faz (não publica) e os dois caminhos — aplicar ou, se a pessoa desistiu de
 * restaurar, descartar. O mesmo texto no `posts:due`, no despachante e no importador.
 */
export function restorePendingMessage(list: StoredRestoreList): string {
  return `Há uma lista do posts:before-restore (${list.pointLabel}) ainda não aplicada: o banco voltou (restauração ou recomeçar do zero) e o posts:after-restore não rodou. Enquanto ela não for aplicada, o worker não publica nada. Com o worker parado, rode ${CLI_RUN} posts:after-restore --desde=${shellArg(restoreListArg(list))} e depois o posts:due. Só se você desistiu de restaurar (o banco é o mesmo que estava no ar), descarte-a: ${CLI_RUN} posts:before-restore --descartar.`;
}
