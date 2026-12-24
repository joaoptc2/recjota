import { brDocumentKindOf, formatCnpj, formatCpf, normalizeBrDocument } from './br-document';

/**
 * Evidência (ESPEC-FASES-2-4, A.6): o texto canônico de um registro e o SHA-256 dele. Código puro
 * (servidor e navegador, sem `node:crypto`): o comprovante da escolha da galeria guarda
 * `snapshot_sha256 = sha256Hex(canonicalJson(retrato))`, e a marca d'água usa o mesmo par para o
 * `watermark_hash`. A Fase 3 (C0) acrescentou a cadeia de hash da trilha comercial
 * (`chainHash`, `verifyChain`) e as máscaras de e-mail e documento das telas.
 */

/** Erro de valor que não tem forma canônica (NaN, função, Map...): é bug de quem chamou. */
export class CanonicalJsonError extends TypeError {
  constructor(what: string) {
    super(`Valor sem forma canônica em JSON: ${what}.`);
    this.name = 'CanonicalJsonError';
  }
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function canonical(value: unknown, path: string, seen: Set<object>): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value.normalize('NFC'));
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new CanonicalJsonError(`número não finito em ${path}`);
      }
      return JSON.stringify(value);
    case 'object':
      break;
    default:
      throw new CanonicalJsonError(`${typeof value} em ${path}`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new CanonicalJsonError(`data inválida em ${path}`);
    }
    return JSON.stringify(value.toISOString());
  }
  if (seen.has(value)) {
    throw new CanonicalJsonError(`referência circular em ${path}`);
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      // Como o JSON.stringify: buraco ou `undefined` no array vira `null` (a posição importa).
      const items = Array.from(value, (item, index) =>
        item === undefined ? 'null' : canonical(item, `${path}[${index}]`, seen),
      );
      return `[${items.join(',')}]`;
    }
    if (!isPlainObject(value)) {
      throw new CanonicalJsonError(
        `objeto ${value.constructor?.name ?? 'sem protótipo'} em ${path}`,
      );
    }
    const entries: Array<[string, string]> = [];
    for (const [rawKey, item] of Object.entries(value)) {
      if (item === undefined) {
        continue; // como o JSON.stringify: chave com `undefined` não existe
      }
      const key = rawKey.normalize('NFC');
      entries.push([key, canonical(item, `${path}.${key}`, seen)]);
    }
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let index = 1; index < entries.length; index++) {
      if (entries[index]?.[0] === entries[index - 1]?.[0]) {
        throw new CanonicalJsonError(`chave repetida depois da normalização em ${path}`);
      }
    }
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${item}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}

/**
 * JSON canônico: chaves em ordem (por unidade de código), sem espaços, texto em Unicode NFC,
 * datas em ISO 8601 UTC. O mesmo valor dá sempre o mesmo texto, qualquer que seja a ordem em que
 * as chaves foram montadas. Recusa (`CanonicalJsonError`) o que não tem forma estável: número
 * não finito, `bigint`, função, `Map`/`Set`/classe, referência circular e duas chaves que viram a
 * mesma depois da normalização.
 */
export function canonicalJson(value: unknown): string {
  return canonical(value, '$', new Set());
}

// ---------------------------------------------------------------------------
// SHA-256 (FIPS 180-4) em JavaScript puro e síncrono: o mesmo resultado no servidor e no
// navegador. O teste unitário confere contra o `node:crypto`.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/** SHA-256 dos bytes UTF-8 do texto, em hex minúsculo (64 caracteres). */
export function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const buffer = new Uint8Array(paddedLength);
  buffer.set(bytes);
  buffer[bytes.length] = 0x80;
  const view = new DataView(buffer.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = hash[0];
    let b = hash[1];
    let c = hash[2];
    let d = hash[3];
    let e = hash[4];
    let f = hash[5];
    let g = hash[6];
    let h = hash[7];
    for (let i = 0; i < 64; i++) {
      const sum1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (h + sum1 + choice + K[i] + w[i]) >>> 0;
      const sum0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (sum0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }
  return Array.from(hash, (word) => word.toString(16).padStart(8, '0')).join('');
}

/** SHA-256 do JSON canônico do valor (o `snapshot_sha256` do comprovante). */
export function canonicalSha256(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

// ---------------------------------------------------------------------------
// Cadeia de hash (Fase 3, C0): a trilha `commercial_events` é só de inclusão e cada evento leva o
// hash do anterior. Mudar um byte de um evento, reordenar ou apagar um do meio quebra a cadeia;
// apagar o último só aparece com uma âncora (o `event_hash` gravado no aceite e no signatário).

/** O "anterior" do primeiro evento de cada documento (a coluna `prev_hash` fica nula). */
export const CHAIN_GENESIS = 'GENESIS';

/**
 * `sha256Hex(anterior + "\n" + payload)`: `prev` é o hash hex do evento anterior (ou
 * `CHAIN_GENESIS`) e `payloadJson` o `canonicalJson` do evento. Nenhum dos dois tem quebra de
 * linha, então a junção não é ambígua.
 */
export function chainHash(prev: string, payloadJson: string): string {
  return sha256Hex(`${prev}\n${payloadJson}`);
}

/** Um elo da cadeia como a trilha guarda: o `payload` é remontado das colunas do evento. */
export interface ChainEvent {
  seq: number;
  prevHash: string | null;
  hash: string;
  payload: unknown;
}

export type ChainBreak = 'sequence' | 'previous' | 'hash' | 'anchor';

export type ChainVerification =
  | { ok: true; length: number; lastHash: string | null }
  | {
      ok: false;
      reason: ChainBreak;
      /** Posição na lista do primeiro elo que não confere (ou -1 para a âncora ausente). */
      index: number;
      /** `seq` do elo que não confere (nulo quando é a âncora que falta). */
      seq: number | null;
    };

/** A cabeça gravada fora da cadeia: `seq` e `hash` do último elo (nulos = cadeia vazia). */
export interface ChainHead {
  seq: number | null;
  hash: string | null;
}

/**
 * Confere a cadeia na ordem dada (a da coluna `seq`): o primeiro elo tem `seq` 1 e `prevHash`
 * nulo; cada um tem o `seq` seguinte, o `prevHash` igual ao `hash` do anterior e o `hash`
 * recalculado do `payload`. `anchors` são hashes que precisam estar na cadeia (com o `seq`
 * esperado, quando informado): é como se descobre o último evento apagado. `head` (C16) é a
 * cabeça gravada no documento: o último elo tem de ser exatamente ela (nem a menos, nem a mais);
 * cabeça vazia exige cadeia vazia. Diferença na cabeça responde `anchor`.
 */
export function verifyChain(
  events: readonly ChainEvent[],
  options: {
    anchors?: ReadonlyArray<{ hash: string; seq?: number }>;
    head?: ChainHead;
  } = {},
): ChainVerification {
  let previous: ChainEvent | null = null;
  for (let index = 0; index < events.length; index++) {
    const event = events[index] as ChainEvent;
    const expectedSeq = previous === null ? 1 : previous.seq + 1;
    if (event.seq !== expectedSeq) {
      return { ok: false, reason: 'sequence', index, seq: event.seq };
    }
    const expectedPrev = previous === null ? null : previous.hash;
    if (event.prevHash !== expectedPrev) {
      return { ok: false, reason: 'previous', index, seq: event.seq };
    }
    let recomputed: string;
    try {
      recomputed = chainHash(event.prevHash ?? CHAIN_GENESIS, canonicalJson(event.payload));
    } catch {
      return { ok: false, reason: 'hash', index, seq: event.seq };
    }
    if (recomputed !== event.hash) {
      return { ok: false, reason: 'hash', index, seq: event.seq };
    }
    previous = event;
  }
  for (const anchor of options.anchors ?? []) {
    const found = events.find(
      (event) =>
        event.hash === anchor.hash && (anchor.seq === undefined || event.seq === anchor.seq),
    );
    if (found === undefined) {
      return { ok: false, reason: 'anchor', index: -1, seq: null };
    }
  }
  if (options.head !== undefined) {
    const last = previous as ChainEvent | null;
    const headMatches =
      last === null
        ? options.head.seq === null && options.head.hash === null
        : options.head.seq === last.seq && options.head.hash === last.hash;
    if (!headMatches) {
      return { ok: false, reason: 'anchor', index: -1, seq: null };
    }
  }
  return { ok: true, length: events.length, lastHash: previous?.hash ?? null };
}

// ---------------------------------------------------------------------------
// Máscaras (Fase 3, C0): o que aparece em lista, tela pública e trilha, no lugar do dado inteiro.

const MASK = '\u2022\u2022\u2022';

/**
 * "ana@clinica.com.br" → "a•••@clinica.com.br" (a primeira letra e o domínio). Texto sem "@" ou
 * sem nome antes dele vira só "•••".
 */
export function maskEmail(email: string | null | undefined): string {
  const value = (email ?? '').trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) {
    return MASK;
  }
  const first = [...value.slice(0, at)][0] as string;
  return `${first}${MASK}@${value.slice(at + 1)}`;
}

/**
 * CPF "123.456.789-09" → "***.456.789-**"; CNPJ "12.345.678/0001-95" → "**.***.678/0001-**" (o
 * alfanumérico também: "**.***.345/01DE-**"). Outro tamanho vira "***".
 */
export function maskDocument(document: string | null | undefined): string {
  const value = normalizeBrDocument(document);
  const kind = brDocumentKindOf(value);
  if (kind === 'cpf') {
    const formatted = formatCpf(value);
    return `***${formatted.slice(3, 11)}-**`;
  }
  if (kind === 'cnpj') {
    const formatted = formatCnpj(value);
    return `**.***${formatted.slice(6, 15)}-**`;
  }
  return '***';
}
