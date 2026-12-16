import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * O script do backup semanal (DEPLOY.md, 8.2) rodado de verdade, copiado byte a byte do guia: só o
 * destino e a pasta do compose apontam para uma pasta temporária. O `docker`, o `df` e o `date`
 * são substitutos que simulam o disco: cada arquivo do destino guarda, como texto, o tamanho em KB
 * que ele "ocupa", e o `df` desconta do disco o sistema, o volume `storage` e esses tamanhos. O
 * resto (`sh`, `ls`, `sort`, `xargs`, `rm`, `mv`, `chmod`, `awk`) é o do sistema. Nada de Docker
 * nem de rede.
 *
 * Confere o que o guia promete: com o disco recomendado (40 GB + 4× a mídia), o backup cabe toda
 * semana, mesmo com as duas cópias antigas no disco (a mais antiga sai **antes** de conferir o
 * espaço); ficam sempre as duas últimas cópias, por nome (nada depende da idade do arquivo); a
 * cópia pela metade de uma execução interrompida nunca passa por inteira; e, quando não cabe, a
 * mensagem manda para a seção 10.5, que diz como liberar o espaço — e seguindo-a, cabe.
 */

const root = fileURLToPath(new URL('../../../', import.meta.url));
const deploy = readFileSync(path.join(root, 'docs/DEPLOY.md'), 'utf8');
const GB = 1024 * 1024;

/** O script do 8.2 (o bloco ```bash que começa com #!/bin/sh). */
function weeklyScript(): string {
  const start = deploy.indexOf('### 8.2 ');
  const match = /```bash\n(#!\/bin\/sh\n[\s\S]*?)```/.exec(deploy.slice(start));
  if (match?.[1] === undefined) {
    throw new Error('DEPLOY.md: o script do backup semanal (8.2) não foi encontrado');
  }
  return match[1];
}

/** A seção 10.5 do guia (até o próximo título de mesmo nível). */
function section105(): string {
  const start = deploy.indexOf('### 10.5 ');
  const end = deploy.indexOf('\n### ', start + 1);
  return deploy.slice(start, end);
}

const DOCKER_STUB = `#!/bin/sh
# docker de mentira: só os comandos do script semanal; qualquer outro falha alto.
case "$*" in
  "run --rm -v recjota_storage:/dados:ro alpine:3 du -sk /dados")
    printf '%s\\t/dados\\n' "$FAKE_VOLUME_KB" ;;
  "compose exec -T backup backup.sh once")
    echo "[backup] Backup concluído" ;;
  "compose exec -T backup sh -c "*)
    echo "/backups/recjota-$FAKE_STAMP.sql.gz" ;;
  "compose cp backup:/backups/"*)
    file=$(basename "$3"); echo 1024 > "$4/$file" ;;
  "run --rm -v recjota_storage:/dados:ro -v "*" postgres:16 tar --numeric-owner --exclude=./manutencao -czf /destino/"*" -C /dados .")
    dest=$(echo "$6" | cut -d: -f1)
    out=$(basename "\${12}")
    if [ -n "\${FAKE_TAR_FAIL:-}" ]; then echo 123 > "$dest/$out"; echo "tar: falhou" >&2; exit 1; fi
    echo "$FAKE_VOLUME_KB" > "$dest/$out" ;;
  *)
    echo "docker de teste: comando inesperado: $*" >&2; exit 99 ;;
esac
`;

const DF_STUB = `#!/bin/sh
# df de mentira: disco - sistema - volume - o que os arquivos do destino "ocupam".
used=0
for file in "$FAKE_DEST"/*; do
  [ -f "$file" ] || continue
  size=$(cat "$file")
  used=$((used + size))
done
free=$((FAKE_DISK_KB - FAKE_SYSTEM_KB - FAKE_VOLUME_KB - used))
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda1 $FAKE_DISK_KB 0 $free 50% /"
`;

const DATE_STUB = `#!/bin/sh
# date de mentira só para o nome do arquivo; o resto vai para o date de verdade.
if [ "$*" = "-u +%Y%m%d-%H%M%S" ]; then echo "$FAKE_STAMP"; exit 0; fi
exec /bin/date "$@"
`;

let work: string;
let dest: string;
let script: string;

beforeEach(() => {
  work = mkdtempSync(path.join(tmpdir(), 'backup-semanal-'));
  dest = path.join(work, 'recjota-backups');
  const bin = path.join(work, 'bin');
  mkdirSync(dest);
  mkdirSync(bin);
  for (const [name, body] of [
    ['docker', DOCKER_STUB],
    ['df', DF_STUB],
    ['date', DATE_STUB],
  ] as const) {
    writeFileSync(path.join(bin, name), body);
    chmodSync(path.join(bin, name), 0o755);
  }
  const original = weeklyScript();
  expect(original).toContain('\ndestino=/srv/recjota-backups\n');
  expect(original).toContain('\ncd /srv/recjota/webapp\n');
  script = path.join(work, 'recjota-backup-semanal.sh');
  writeFileSync(
    script,
    original
      .replace('\ndestino=/srv/recjota-backups\n', `\ndestino=${dest}\n`)
      .replace('\ncd /srv/recjota/webapp\n', `\ncd ${work}\n`),
  );
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

interface Disk {
  diskGb: number;
  systemGb: number;
  volumeGb: number;
  stamp: string;
  tarFails?: boolean;
}

function run(disk: Disk) {
  const result = spawnSync('sh', [script], {
    encoding: 'utf8',
    env: {
      NODE_ENV: 'test',
      PATH: `${path.join(work, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      FAKE_DEST: dest,
      FAKE_DISK_KB: String(disk.diskGb * GB),
      FAKE_SYSTEM_KB: String(disk.systemGb * GB),
      FAKE_VOLUME_KB: String(disk.volumeGb * GB),
      FAKE_STAMP: disk.stamp,
      ...(disk.tarFails ? { FAKE_TAR_FAIL: '1' } : {}),
    },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/** Um arquivo no destino que "ocupa" `sizeKb`. */
function put(name: string, sizeKb: number) {
  writeFileSync(path.join(dest, name), `${sizeKb}\n`);
}

const listing = () => readdirSync(dest).sort();

describe('backup semanal do DEPLOY.md (8.2), rodado com o disco simulado', () => {
  it('disco recomendado (40 GB + 4× 30 GB de mídia, 15 GB de sistema) com as duas cópias antigas: apaga a mais antiga antes de conferir o espaço, faz a nova e fica com as duas últimas', () => {
    put('storage-20261128-041500.tar.gz', 30 * GB);
    put('storage-20261205-041500.tar.gz', 30 * GB);
    put('recjota-20261128-041500.sql.gz', 1024);
    put('recjota-20261205-041500.sql.gz', 1024);
    const disk = { diskGb: 40 + 4 * 30, systemGb: 15, volumeGb: 30 };

    const first = run({ ...disk, stamp: '20261212-041500' });
    expect(first.out).toContain('backup semanal concluído');
    expect(first.status, first.out).toBe(0);
    expect(listing()).toEqual([
      'recjota-20261205-041500.sql.gz',
      'recjota-20261212-041500.sql.gz',
      'storage-20261205-041500.tar.gz',
      'storage-20261212-041500.tar.gz',
    ]);

    // Semana a semana, sempre as duas últimas (por nome: a idade do arquivo não importa).
    const second = run({ ...disk, stamp: '20261219-041500' });
    expect(second.status, second.out).toBe(0);
    expect(listing()).toEqual([
      'recjota-20261212-041500.sql.gz',
      'recjota-20261219-041500.sql.gz',
      'storage-20261212-041500.tar.gz',
      'storage-20261219-041500.tar.gz',
    ]);
    // Só o root lê (o docker cp e o container não seguem o umask do script).
    expect(readdirSync(dest).every((name) => (statMode(name) & 0o077) === 0)).toBe(true);
  });

  it('a mídia cresceu além do disco: para sem encher o disco, deixa só a cópia mais recente e manda para a 10.5; seguindo a 10.5 (apagar a que sobrou, já levada para fora), o backup roda', () => {
    put('storage-20261128-041500.tar.gz', 50 * GB);
    put('storage-20261205-041500.tar.gz', 50 * GB);
    // Disco dimensionado para 30 GB de mídia; ela chegou a 50 GB.
    const disk = { diskGb: 40 + 4 * 30, systemGb: 15, volumeGb: 50 };

    const refused = run({ ...disk, stamp: '20261212-041500' });
    expect(refused.status).toBe(1);
    expect(refused.out).toContain('backup semanal NÃO feito: falta espaço em disco');
    expect(refused.out).toContain('DEPLOY.md, seção 10.5');
    expect(listing()).toEqual(['storage-20261205-041500.tar.gz']);

    // A 10.5 diz o que fazer com a cópia que sobrou, com o comando.
    const guide = section105();
    expect(guide).toContain('backup semanal NÃO feito');
    expect(guide).toContain('sudo rm /srv/recjota-backups/storage-<data>.tar.gz');
    expect(guide).toContain('sudo /usr/local/sbin/recjota-backup-semanal.sh');
    rmSync(path.join(dest, 'storage-20261205-041500.tar.gz'));

    const after = run({ ...disk, stamp: '20261212-050000' });
    expect(after.status, after.out).toBe(0);
    expect(listing()).toEqual(['recjota-20261212-050000.sql.gz', 'storage-20261212-050000.tar.gz']);
  });

  it('o tar falha no meio: a cópia pela metade fica como .part, não conta como cópia e sai na execução seguinte, que não apaga a última cópia boa no lugar dela', () => {
    put('storage-20261205-041500.tar.gz', 30 * GB);
    const disk = { diskGb: 40 + 4 * 30, systemGb: 15, volumeGb: 30 };

    const failed = run({ ...disk, stamp: '20261212-041500', tarFails: true });
    expect(failed.status).not.toBe(0);
    expect(listing()).toEqual([
      'recjota-20261212-041500.sql.gz',
      'storage-20261205-041500.tar.gz',
      'storage-20261212-041500.tar.gz.part',
    ]);

    const retry = run({ ...disk, stamp: '20261212-060000' });
    expect(retry.status, retry.out).toBe(0);
    expect(listing()).toEqual([
      'recjota-20261212-041500.sql.gz',
      'recjota-20261212-060000.sql.gz',
      'storage-20261205-041500.tar.gz',
      'storage-20261212-060000.tar.gz',
    ]);
  });

  it('a conta do disco do guia (seção 1) cobre o pico: o volume, as duas cópias semanais e a cifrada da 8.3', () => {
    // Os números vêm do guia e do script, não deste teste: a base e o múltiplo da mídia (seção 1),
    // a folga que o script exige e quantas cópias ficam depois de cada execução.
    const disk =
      /\| Disco \| \d+ GB SSD \| (\d+) GB \+ (\d+)× o tamanho da pasta `storage\/app` do Laravel \|/.exec(
        deploy,
      );
    const slackKb = /^precisa_kb=\$\(\(volume_kb \+ (\d+)\)\)$/m.exec(weeklyScript());
    const keep = /\| sort -r \| tail -n \+(\d+) \| xargs -r rm -f --$/m.exec(weeklyScript());
    expect(disk, 'linha do disco na seção 1').not.toBeNull();
    expect(slackKb, 'folga do script').not.toBeNull();
    expect(keep, 'retenção do script').not.toBeNull();
    const baseGb = Number(disk?.[1]);
    const multiple = Number(disk?.[2]);
    const slackGb = Number(slackKb?.[1]) / GB;
    // `tail -n +N` apaga a partir da N-ésima: ficam N-1 antes da nova, N depois dela.
    const copiesAfter = Number(keep?.[1]);
    const systemGb = 15; // o sistema, as imagens, os logs e 14 dias de backup do banco
    // Logo depois do backup, com a mídia no volume e as cópias semanais, cabe a cópia cifrada da
    // 8.3 (do tamanho de uma cópia) com a folga do script — para qualquer tamanho de mídia.
    for (const volumeGb of [5, 30, 200, 1000]) {
      const free = baseGb + multiple * volumeGb - systemGb - volumeGb - copiesAfter * volumeGb;
      expect(free - volumeGb, `${volumeGb} GB de mídia`).toBeGreaterThanOrEqual(slackGb);
    }
    expect([baseGb, multiple, slackGb, copiesAfter]).toEqual([40, 4, 2, 2]);
  });
});

function statMode(name: string): number {
  const result = spawnSync('stat', ['-c', '%a', path.join(dest, name)], { encoding: 'utf8' });
  return Number.parseInt(result.stdout.trim(), 8);
}
