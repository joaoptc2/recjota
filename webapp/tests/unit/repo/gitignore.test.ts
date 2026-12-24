import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Nenhum arquivo das pastas de código pode cair numa regra do .gitignore.
 *
 * Uma regra genérica (ex.: `storage/` sem âncora, pensada para a pasta de
 * dados) escondia `src/server/storage/index.ts`: o arquivo existia na máquina
 * de quem escreveu, o tsc e os testes passavam ali, mas ele nunca entrava no
 * commit, e o CI e o build da imagem quebravam com "Cannot find module
 * '@/server/storage'". Arquivo gerado de propósito fica fora destas pastas
 * (.next/, dist/, .tmp/, storage/ na raiz do webapp...).
 *
 * Confere também os arquivos já versionados (`--cached`): depois que o
 * arquivo escondido entra no commit, ele deixa de aparecer como "ignorado
 * não rastreado", mas a regra continua lá e esconderia o próximo arquivo
 * criado na mesma pasta.
 */
const webappRoot = fileURLToPath(new URL('../../../', import.meta.url));

const SOURCE_DIRS = ['src', 'tests', 'scripts', 'docker', 'drizzle', 'public', 'docs'];

function git(args: string[]): string {
  return execFileSync('git', args, { cwd: webappRoot, encoding: 'utf8' });
}

function insideGitWorkTree(): boolean {
  try {
    return git(['rev-parse', '--is-inside-work-tree']).trim() === 'true';
  } catch {
    return false;
  }
}

describe.skipIf(!insideGitWorkTree())('.gitignore x pastas de código', () => {
  it('nenhum arquivo de src/, tests/, scripts/, docker/, drizzle/, public/ ou docs/ é ignorado pelo git', () => {
    const ignored = git([
      'ls-files',
      '--cached',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '--',
      ...SOURCE_DIRS,
    ])
      .split('\n')
      .filter((line) => line.trim() !== '');

    expect(
      ignored,
      'ancore a regra do .gitignore (ex.: "/storage/") para não esconder código',
    ).toEqual([]);
  });

  it('a pasta de mídia de desenvolvimento (STORAGE_PATH=storage) continua ignorada', () => {
    // check-ignore sai com 0 quando o caminho é ignorado (e com 1 quando não é).
    const result = git(['check-ignore', '--no-index', '-v', 'storage/clients/1/arquivo.jpg']);
    expect(result).toContain('.gitignore');
  });
});
