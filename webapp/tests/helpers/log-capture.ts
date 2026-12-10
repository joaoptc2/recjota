import { Writable } from 'node:stream';
import { buildLogger, type Logger } from '@/server/lib/logger';

/**
 * Logger de teste que guarda cada linha (JSON do pino, já com o mascaramento da aplicação)
 * numa lista: para conferir o que foi registrado e que nenhum segredo chegou ao log.
 */
export interface CapturedLog {
  logger: Logger;
  lines: Array<Record<string, unknown>>;
  /** Tudo o que foi registrado, como texto (para procurar segredos). */
  text(): string;
  /** Linhas com esta mensagem. */
  withMessage(message: string): Array<Record<string, unknown>>;
}

export function captureLogger(): CapturedLog {
  const lines: Array<Record<string, unknown>> = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split('\n')) {
        if (line.trim() !== '') {
          lines.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
      callback();
    },
  });
  const logger = buildLogger({ level: 'trace' }, stream);
  return {
    logger,
    lines,
    text: () => JSON.stringify(lines),
    withMessage: (message) => lines.filter((line) => line.msg === message),
  };
}
