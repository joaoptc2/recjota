/**
 * Tamanho do corpo de uma Server Action (código puro, servidor e navegador).
 *
 * O Next recusa o corpo de Server Action acima de `serverActions.bodySizeLimit`
 * (padrão 1 MB, o que vale aqui: next.config.ts) **antes** do caso de uso; com
 * JavaScript, a recusa chega ao navegador como erro e a pessoa via a página
 * genérica "Erro 500". Os campos têm `maxLength` igual ao limite do schema, o
 * que já mantém o formulário muito abaixo disso; esta conferência é a rede de
 * segurança no navegador (campo sem limite, `maxLength` removido): o envio
 * não sai e o formulário diz o que aconteceu e o que fazer.
 */

/** `serverActions.bodySizeLimit` do Next (padrão, não alterado em next.config.ts). */
export const SERVER_ACTION_BODY_LIMIT_BYTES = 1024 * 1024;

/**
 * Folga para o que o React acrescenta ao corpo: cabeçalhos de cada parte do
 * multipart, o id da ação e o estado anterior do `useActionState`, que vai
 * junto no envio.
 */
const MULTIPART_PART_OVERHEAD_BYTES = 200;
const SAFETY_MARGIN_BYTES = 64 * 1024;

export const FORM_TOO_LARGE_MESSAGE =
  'O formulário ficou grande demais para enviar (o limite é de 1 MB): algum campo tem texto demais. Resuma o texto e tente de novo.';

const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

/** Bytes estimados do envio: os campos do formulário e o estado anterior (serializado). */
export function estimateServerActionBodyBytes(
  entries: Iterable<[string, FormDataEntryValue]>,
  previousState: unknown = null,
): number {
  let total = previousState === null ? 0 : byteLength(JSON.stringify(previousState) ?? '');
  for (const [name, value] of entries) {
    total += MULTIPART_PART_OVERHEAD_BYTES + byteLength(name);
    total += typeof value === 'string' ? byteLength(value) : value.size;
  }
  return total;
}

/** O envio passaria do limite do Next (com folga)? */
export function exceedsServerActionBodyLimit(
  entries: Iterable<[string, FormDataEntryValue]>,
  previousState: unknown = null,
): boolean {
  return (
    estimateServerActionBodyBytes(entries, previousState) >
    SERVER_ACTION_BODY_LIMIT_BYTES - SAFETY_MARGIN_BYTES
  );
}
