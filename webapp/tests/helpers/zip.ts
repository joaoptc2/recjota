import { inflateRawSync } from 'node:zlib';

/**
 * Leitor mínimo de .zip para os testes da exportação LGPD (sem dependência nova): lê o diretório
 * central, confere que cada entrada é "stored" ou "deflate" e devolve o conteúdo por nome. Recusa
 * nome com `..`, absoluto ou com barra invertida (zip-slip), para o teste falhar se aparecer.
 */
export interface ZipContents {
  names: string[];
  read(name: string): Buffer;
  text(name: string): string;
  json<T = unknown>(name: string): T;
  has(name: string): boolean;
  /** Todo o conteúdo descomprimido junto (para procurar segredos em qualquer entrada). */
  allText(): string;
}

export function readZip(buffer: Buffer): ZipContents {
  const eocdSignature = 0x06054b50;
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === eocdSignature) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('Não é um .zip (fim do diretório central não encontrado).');
  }
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  const names: string[] = [];
  for (let i = 0; i < total; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Diretório central corrompido.');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    if (name.includes('..') || name.startsWith('/') || name.includes('\\')) {
      throw new Error(`Entrada com nome perigoso no zip: ${name}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(data);
    } else if (method === 8) {
      content = inflateRawSync(data);
    } else {
      throw new Error(`Método de compressão inesperado (${method}) em ${name}.`);
    }
    if (!name.endsWith('/')) {
      entries.set(name, content);
      names.push(name);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const read = (name: string) => {
    const content = entries.get(name);
    if (content === undefined) {
      throw new Error(`Entrada ausente no zip: ${name}`);
    }
    return content;
  };
  return {
    names,
    read,
    text: (name) => read(name).toString('utf8'),
    json: <T>(name: string) => JSON.parse(read(name).toString('utf8')) as T,
    has: (name) => entries.has(name),
    allText: () => [...entries.values()].map((content) => content.toString('latin1')).join('\n'),
  };
}
