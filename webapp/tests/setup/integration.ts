import { afterAll, beforeAll, inject } from 'vitest';
import { createWorkerDatabase, dropWorkerDatabase, prepareWorkerEnv } from '../helpers/db';

// Cada arquivo de teste de integração roda num processo próprio com banco
// clonado do modelo e prefixo de Redis exclusivos (ver tests/helpers/db.ts).
const worker = prepareWorkerEnv(inject('testServices'));

beforeAll(async () => {
  await createWorkerDatabase(worker);
});

afterAll(async () => {
  await dropWorkerDatabase(worker);
});
