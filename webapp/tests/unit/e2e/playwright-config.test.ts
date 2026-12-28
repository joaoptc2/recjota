import { describe, expect, it } from 'vitest';
import { parseEnv } from '@/server/lib/env';
import { zipDiskReserveBytes } from '@/server/modules/galleries/downloads';
import { GALLERY_LIMITS } from '@/shared/rules/galleries';
import config from '../../../playwright.config';
import { E2E_GALLERY_ZIP_DISK_RESERVE_BYTES } from '../../e2e/run-env';

/**
 * O servidor do app no e2e recebe a reserva pequena do .zip das galerias (achado FINAL-02). Sem a
 * `E2E_GALLERY_ZIP_DISK_RESERVE_BYTES` no `webServer.env` a reserva volta aos 5 GiB de produção e
 * os specs do .zip quebram em toda máquina com menos de ~5 GiB livres — o que nenhum teste fora do
 * e2e acusaria. Importa o `playwright.config.ts` de verdade (sem efeito colateral: só monta o
 * objeto) e confere a entrada do servidor do app.
 */

const MiB = 1024 ** 2;

type WebServer = { command: string; env?: Record<string, string> };

function appServer(): WebServer {
  const servers = ([] as WebServer[]).concat((config.webServer ?? []) as WebServer | WebServer[]);
  const app = servers.filter((server) => server.command.includes('scripts/e2e-server.mjs'));
  expect(app, 'o webServer que sobe o app (scripts/e2e-server.mjs)').toHaveLength(1);
  return app[0] as WebServer;
}

describe('playwright.config.ts: reserva do .zip no servidor do e2e', () => {
  it('o webServer do app passa E2E_GALLERY_ZIP_DISK_RESERVE_BYTES com os 64 MiB do run-env', () => {
    expect(E2E_GALLERY_ZIP_DISK_RESERVE_BYTES).toBe(64 * MiB);
    const env = appServer().env ?? {};
    expect(env.E2E_GALLERY_ZIP_DISK_RESERVE_BYTES).toBe(String(64 * MiB));
    expect(Number(env.E2E_GALLERY_ZIP_DISK_RESERVE_BYTES)).toBeLessThan(
      GALLERY_LIMITS.zipDiskReserveBytes,
    );
  });

  it('o env.ts aceita esse ambiente no build de produção (APP_URL de loopback) e a reserva vale', () => {
    const env = appServer().env ?? {};
    const parsed = parseEnv({ ...env, NODE_ENV: 'production' });
    expect(zipDiskReserveBytes(parsed)).toBe(64 * MiB);
  });
});
