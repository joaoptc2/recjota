import type { TestProject } from 'vitest/node';
import { setupTemplateDatabase, teardownTestDatabases } from '../helpers/db';

/**
 * Setup global do projeto "integration": confere Postgres e Redis, cria o
 * banco-modelo com as migrations e repassa os dados aos processos de teste.
 * No fim da execução apaga o modelo, os clones e as chaves de Redis.
 */
export default async function setup(project: TestProject) {
  const info = await setupTemplateDatabase();
  project.provide('testServices', info);
  return async () => {
    await teardownTestDatabases(info);
  };
}
