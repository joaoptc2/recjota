import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ERROR_CONTENT } from '@/components/errors/error-content';

/**
 * Página 503 do Caddy (TELAS-194, ARQUITETURA §12 e §15): com o web fora do ar (recriado
 * no deploy, reiniciando ou parado), o `handle_errors` do `docker/Caddyfile` responde a
 * página de manutenção em pt-BR, no molde das outras páginas de erro, em vez do 502 sem
 * corpo. O Caddy não lê o catálogo do app: este teste confere que o Caddyfile repete os
 * textos de `ERROR_CONTENT[503]`. Com o Caddy de verdade, `scripts/check-caddy-logs.sh`
 * (CI, job docker) confere o status, o HTML e o log.
 */

const caddyfile = readFileSync(join(__dirname, '..', '..', '..', 'docker', 'Caddyfile'), 'utf8');

/** O bloco `handle_errors` (do cabeçalho até a chave que o fecha, com tab no início). */
function errorBlock(): string {
  const start = caddyfile.indexOf('\thandle_errors ');
  const end = caddyfile.indexOf('\n\t}\n', start);
  expect(start, 'handle_errors no Caddyfile').toBeGreaterThan(-1);
  return caddyfile.slice(start, end);
}

/** O HTML do heredoc do `respond` (sem o recuo, que o Caddy tira). */
function page(): string {
  const block = errorBlock();
  const html = /respond <<HTML\n([\s\S]*?)\n\t+HTML 503$/.exec(block.trimEnd())?.[1] ?? '';
  return html.replace(/^\t+/gm, '');
}

describe('página de manutenção do Caddy', () => {
  it('o web fora do ar (502, 503 ou 504 do próprio Caddy) vira a página 503 em pt-BR com os textos do catálogo, sem cache, com o motivo no log de acesso (TELAS-194)', () => {
    const block = errorBlock();
    expect(block.split('\n')[0]).toBe('\thandle_errors 502 503 504 {');
    expect(block).toContain('header Content-Type "text/html; charset=utf-8"');
    expect(block).toContain('header Cache-Control no-store');
    expect(block).toContain('log_append upstream_error {http.error.message}');

    const html = page();
    const content = ERROR_CONTENT[503];
    expect(html.startsWith('<!doctype html>\n<html lang="pt-BR">')).toBe(true);
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain(`<title>${content.title}</title>`);
    // O molde das páginas de erro (ErrorPanel): código, título, o que aconteceu,
    // "O que fazer", o texto e a ação, nessa ordem, num cartão role="alert".
    const parts = [
      '<div role="alert"',
      `>Erro ${content.code}</p>`,
      `>${content.title}</h1>`,
      `>${content.happened}</p>`,
      '>O que fazer</h2>',
      `>${content.whatToDo}</p>`,
      // href vazio: abre de novo o mesmo endereço ("a própria URL" do Laravel).
      `<a href="" style="color:LinkText">${content.actionLabel}</a>`,
    ];
    const positions = parts.map((part) => html.indexOf(part));
    expect(positions).not.toContain(-1);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).toContain('max-width:720px');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
  });

  it('o HTML não tem chave (o Caddy a leria como marcador) nem cerquilha (o leitor de diretivas dos testes da documentação a cortaria como comentário)', () => {
    const html = page();
    expect(html.length).toBeGreaterThan(500);
    expect(html).not.toMatch(/[{}#]/);
  });
});
