import type { FinancePixKeyType } from '../enums/finance-pix-key-type';
import { assertCents } from './money';

/**
 * Pix copia e cola: BR Code **estático** no padrão EMV-MPM do Banco Central (ESPEC-FASES-2-4,
 * H.6 e F-D8). Código puro (servidor e navegador). O QR é montado no servidor a partir deste
 * texto (`src/server/modules/finance/pix-qr.ts`, F4-6); aqui ficam só o texto, o CRC e a chave.
 *
 * Campos, nesta ordem: `00` = `01`; `26` = (`00` `br.gov.bcb.pix`, `01` chave); `52` = `0000`;
 * `53` = `986`; `54` = valor com ponto e duas casas; `58` = `BR`; `59` nome; `60` cidade;
 * `62` = (`05` txid); `63` = CRC16-CCITT-FALSE. **Sem** o campo `01` (é estático) e **sem** o
 * `26-02` (descrição): nada além do necessário sai no app do banco do cliente.
 *
 * O valor é sempre o **saldo** do título na hora em que a página abre (`amount − paid`); título
 * pago ou cancelado não mostra Pix. Nunca vai para log (o logger redige `brcode` e `pixKey`).
 */

export const PIX_LIMITS = Object.freeze({
  /** Nome do recebedor (campo 59): até 25 caracteres. */
  merchantNameMax: 25,
  /** Cidade do recebedor (campo 60): até 15 caracteres. */
  merchantCityMax: 15,
  /** txid (campo 62-05): até 25 caracteres `[A-Za-z0-9]`. */
  txidMax: 25,
  /** E-mail como chave: até 77 caracteres. */
  emailKeyMax: 77,
  /** Maior conteúdo de um campo EMV (o tamanho tem 2 dígitos). */
  fieldMax: 99,
});

/** Padrões da RecJota (H.2.1): o nome normalizado da razão social e a cidade. */
export const PIX_DEFAULTS = Object.freeze({
  merchantName: 'RECJOTA COMUNICACAO LTDA',
  merchantCity: 'RECIFE',
});

export const PIX_MESSAGES = Object.freeze({
  keyEmpty: 'Informe a chave Pix que vai nas cobranças.',
  keyInvalid:
    'Esta chave não parece um CNPJ, CPF, e-mail, celular (+55…) ou chave aleatória válida. Confira os caracteres e tente de novo.',
  cnpjInvalid:
    'O CNPJ informado não confere (dígito verificador). Copie a chave direto do app do banco.',
  cpfInvalid:
    'O CPF informado não confere (dígito verificador). Se a chave for um celular, digite com +55 e o DDD, como em +5581999990000.',
  emailTooLong: `A chave de e-mail pode ter até ${PIX_LIMITS.emailKeyMax} caracteres. Confira no app do banco e tente de novo.`,
  merchantNameEmpty:
    'Informe o nome do recebedor, como aparece no app do banco (até 25 letras, sem acento).',
  merchantCityEmpty: 'Informe a cidade do recebedor, como em RECIFE (até 15 letras, sem acento).',
});

export type PixKeyResult =
  | { ok: true; type: FinancePixKeyType; key: string }
  | { ok: false; message: string };

// ---------------------------------------------------------------------------
// CRC16-CCITT-FALSE (polinômio 0x1021, início 0xFFFF, sem reflexão, sem XOR final)

/**
 * CRC16-CCITT-FALSE do texto (bytes UTF-8), em hexadecimal maiúsculo com 4 dígitos. O BR Code
 * calcula sobre o texto inteiro **incluindo** o "6304" do próprio campo do CRC. Vetores:
 * `123456789` → `29B1`; o exemplo do manual do BR Code → `1D3D`.
 */
export function crc16ccitt(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

// ---------------------------------------------------------------------------
// Textos do BR Code

/**
 * Nome ou cidade do recebedor para o BR Code: sem acento (NFD sem as marcas), em maiúsculas, só
 * `[A-Z0-9 ]` (qualquer outro caractere vira espaço), espaços simples, cortado em `max` e sem
 * espaço nas pontas. "RecJota Comunicação Ltda." → "RECJOTA COMUNICACAO LTDA".
 */
export function normalizePixText(text: string, max: number): string {
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
  return plain.slice(0, max).trim();
}

/**
 * txid do Pix a partir do código do título: "2026/0123" → "RJ20260123" (só `[A-Za-z0-9]`, até 25).
 * O mesmo texto serve para casar o extrato do banco com o título (conciliação, depois).
 */
export function pixTxid(code: string): string {
  return `RJ${code.replace(/[^A-Za-z0-9]/g, '')}`.slice(0, PIX_LIMITS.txidMax);
}

const TXID = /^(?:[A-Za-z0-9]{1,25}|\*\*\*)$/;

function emvField(id: string, value: string): string {
  if (value.length > PIX_LIMITS.fieldMax) {
    throw new RangeError(`O campo ${id} do BR Code passou de ${PIX_LIMITS.fieldMax} caracteres.`);
  }
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

/** Centavos → valor do campo 54: ponto decimal e duas casas ("1500.00", "0.05"). */
export function pixAmountText(cents: number): string {
  assertCents(cents);
  const reais = Math.trunc(cents / 100);
  return `${reais}.${String(cents - reais * 100).padStart(2, '0')}`;
}

export interface PixBrCodeInput {
  /** Chave já validada e normalizada (`validatePixKey`). */
  key: string;
  merchantName: string;
  merchantCity: string;
  /** O saldo do título, em centavos (> 0). */
  amountCents: number;
  /** `pixTxid(código)`; "***" quando não há identificador. */
  txid: string;
}

/**
 * O BR Code estático, com o CRC no fim. Nome e cidade passam por `normalizePixText` (25 e 15
 * caracteres). Recusa (`RangeError`) valor zerado, nome ou cidade vazios, txid fora do formato e
 * o campo 26 (chave) acima de 99 caracteres — tudo isso é erro de quem chamou: a tela valida
 * antes, com mensagem.
 */
export function buildPixBrCode(input: PixBrCodeInput): string {
  assertCents(input.amountCents);
  if (input.amountCents === 0) {
    throw new RangeError('O Pix precisa de valor maior que zero.');
  }
  const name = normalizePixText(input.merchantName, PIX_LIMITS.merchantNameMax);
  const city = normalizePixText(input.merchantCity, PIX_LIMITS.merchantCityMax);
  if (name === '' || city === '') {
    throw new RangeError('O BR Code precisa do nome e da cidade do recebedor.');
  }
  if (!TXID.test(input.txid)) {
    throw new RangeError(`txid "${input.txid}" fora do formato do Pix.`);
  }
  if (input.key.trim() === '' || input.key !== input.key.trim()) {
    throw new RangeError('A chave Pix precisa vir validada (sem espaço nas pontas).');
  }
  const merchantAccount = emvField('00', 'br.gov.bcb.pix') + emvField('01', input.key);
  const payload =
    emvField('00', '01') +
    emvField('26', merchantAccount) +
    emvField('52', '0000') +
    emvField('53', '986') +
    emvField('54', pixAmountText(input.amountCents)) +
    emvField('58', 'BR') +
    emvField('59', name) +
    emvField('60', city) +
    emvField('62', emvField('05', input.txid)) +
    '6304';
  return `${payload}${crc16ccitt(payload)}`;
}

// ---------------------------------------------------------------------------
// Chave Pix (H.2.1 e H.6)

/*
 * Dígito verificador de CPF e CNPJ (módulo 11; o CNPJ aceita as letras da IN RFB 2.229/2024, com
 * valor = código ASCII − 48). É a mesma conta de `br-document.ts` (passo C0, em paralelo nesta
 * fase): na junção, estas três funções privadas dão lugar a `isValidCpf`/`isValidCnpj` de lá
 * (nota em `docs/_notas/f41.md`).
 */
function mod11Digit(body: string, weights: readonly number[]): number {
  let sum = 0;
  for (let index = 0; index < weights.length; index++) {
    sum += ((body.charCodeAt(index) || 48) - 48) * (weights[index] ?? 0);
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

function cpfDigitsOk(cpf: string): boolean {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) {
    return false;
  }
  const d1 = mod11Digit(cpf, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = mod11Digit(`${cpf.slice(0, 9)}${d1}`, [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
  return cpf.slice(9) === `${d1}${d2}`;
}

function cnpjDigitsOk(cnpj: string): boolean {
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj) || /^(.)\1{13}$/.test(cnpj)) {
    return false;
  }
  const d1 = mod11Digit(cnpj, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = mod11Digit(`${cnpj.slice(0, 12)}${d1}`, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return cnpj.slice(12) === `${d1}${d2}`;
}

const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const PHONE = /^\+55\d{10,11}$/;
const EVP = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Confere e normaliza a chave Pix digitada ou colada (H.6):
 * - **e-mail** (tem "@"): minúsculas, até 77 caracteres;
 * - **celular** (começa com "+"): `+55` + DDD + número (10 ou 11 dígitos), sem espaço, parêntese
 *   ou hífen;
 * - **chave aleatória**: UUID com hífens, em minúsculas (36 caracteres);
 * - **CPF** (11 dígitos) e **CNPJ** (14 posições, com as letras do CNPJ alfanumérico) com o dígito
 *   verificador, sem pontuação.
 * Celular sem o "+55" (11 dígitos) é lido como CPF e, sem o dígito certo, a mensagem lembra o
 * "+55".
 */
export function validatePixKey(raw: string | null | undefined): PixKeyResult {
  const text = (raw ?? '').trim();
  if (text === '') {
    return { ok: false, message: PIX_MESSAGES.keyEmpty };
  }
  if (text.includes('@')) {
    const email = text.toLowerCase();
    if (email.length > PIX_LIMITS.emailKeyMax) {
      return { ok: false, message: PIX_MESSAGES.emailTooLong };
    }
    return EMAIL.test(email)
      ? { ok: true, type: 'email', key: email }
      : { ok: false, message: PIX_MESSAGES.keyInvalid };
  }
  if (text.startsWith('+')) {
    const phone = text.replace(/[\s().-]/g, '');
    return PHONE.test(phone)
      ? { ok: true, type: 'phone', key: phone }
      : { ok: false, message: PIX_MESSAGES.keyInvalid };
  }
  const lower = text.toLowerCase();
  if (EVP.test(lower)) {
    return { ok: true, type: 'evp', key: lower };
  }
  const compact = text.replace(/[\s./\-\u00a0]/g, '').toUpperCase();
  if (/^\d{11}$/.test(compact)) {
    return cpfDigitsOk(compact)
      ? { ok: true, type: 'cpf', key: compact }
      : { ok: false, message: PIX_MESSAGES.cpfInvalid };
  }
  if (/^[0-9A-Z]{12}\d{2}$/.test(compact)) {
    return cnpjDigitsOk(compact)
      ? { ok: true, type: 'cnpj', key: compact }
      : { ok: false, message: PIX_MESSAGES.cnpjInvalid };
  }
  return { ok: false, message: PIX_MESSAGES.keyInvalid };
}

/**
 * A chave mascarada para o histórico e o aviso por e-mail (H.5): só os 4 últimos caracteres
 * ("••••0195"). A chave inteira nunca vai para evento, e-mail ou log.
 */
export function maskPixKey(key: string): string {
  return `••••${key.slice(-4)}`;
}

/**
 * A chave para ler na tela da agência (admin vê, só o owner troca): CNPJ "41.882.106/0001-47",
 * CPF "123.456.789-09", celular "+55 81 99412-3340"; e-mail e chave aleatória como estão.
 */
export function formatPixKey(type: FinancePixKeyType, key: string): string {
  switch (type) {
    case 'cnpj':
      return `${key.slice(0, 2)}.${key.slice(2, 5)}.${key.slice(5, 8)}/${key.slice(8, 12)}-${key.slice(12, 14)}`;
    case 'cpf':
      return `${key.slice(0, 3)}.${key.slice(3, 6)}.${key.slice(6, 9)}-${key.slice(9, 11)}`;
    case 'phone': {
      const digits = key.slice(3);
      const number = digits.slice(2);
      return `+55 ${digits.slice(0, 2)} ${number.slice(0, -4)}-${number.slice(-4)}`;
    }
    default:
      return key;
  }
}
