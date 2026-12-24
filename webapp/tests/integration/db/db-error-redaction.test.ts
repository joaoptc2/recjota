import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { users } from '@/server/db/schema';
import { scrubDatabaseErrors } from '@/server/lib/db-errors';
import { redactDeep } from '@/server/lib/logger';
import { RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createUser } from '../../helpers/factories';

/**
 * O erro de verdade que o drizzle e o pg devolvem (não uma imitação): a
 * redação do logger e a limpeza no objeto reconhecem os dois e tiram os
 * valores da consulta (parâmetros e `detail` da chave duplicada).
 */
describe('erro real do banco no log', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('chave duplicada: o log mostra a constraint e o código, nunca o valor', async () => {
    const existing = await createUser({
      role: RoleName.Gestor,
      email: 'segredo-unico@agencia.test',
    });
    let caught: unknown;
    try {
      await getDb().insert(users).values({
        ulid: '01JZZZZZZZZZZZZZZZZZZZZZZZ',
        name: 'Outra pessoa',
        email: existing.email,
        password: 'HASH-SECRETO-DA-SENHA',
        type: 'agency',
        role: RoleName.Gestor,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    // O problema: o texto do erro traz os parâmetros.
    expect(String((caught as Error).message)).toContain('HASH-SECRETO-DA-SENHA');

    const logged = JSON.stringify(redactDeep({ err: caught }));
    expect(logged).not.toContain('HASH-SECRETO-DA-SENHA');
    expect(logged).not.toContain('segredo-unico');
    expect(logged).toContain('23505');
    expect(logged).toContain('users_email');

    scrubDatabaseErrors(caught);
    const scrubbed = caught as Error & { params: unknown[]; cause: { detail?: string } };
    expect(`${scrubbed.message}${scrubbed.stack}`).not.toContain('HASH-SECRETO-DA-SENHA');
    expect(scrubbed.params).toEqual([]);
    expect(scrubbed.cause.detail).toBeUndefined();
  });

  it('valor do parâmetro no meio da mensagem do Postgres (cast para regclass, inteiro fora do intervalo): não sai', async () => {
    const SECRET = 'S3CR3T-TOKEN-zzz-redacao';
    const failures: unknown[] = [];
    for (const query of [
      sql`select ${SECRET}::regclass`,
      sql`select ${'999999999999'}::int`,
      sql`select now() at time zone ${SECRET}`,
    ]) {
      try {
        await getDb().execute(query);
      } catch (error) {
        failures.push(error);
      }
    }
    expect(failures).toHaveLength(3);
    // O problema: a mensagem do pg traz o valor no meio do texto.
    const causes = failures.map((error) => String(((error as Error).cause as Error).message));
    expect(causes.join('\n').toLowerCase()).toContain(SECRET.toLowerCase());
    expect(causes.join('\n')).toContain('999999999999');

    for (const error of failures) {
      const logged = JSON.stringify(redactDeep({ err: error })).toLowerCase();
      expect(logged).not.toContain(SECRET.toLowerCase());
      expect(logged).not.toContain('999999999999');
      scrubDatabaseErrors(error);
      const cause = (error as Error).cause as Error;
      const text = `${(error as Error).message}${(error as Error).stack}${cause.message}${cause.stack}`;
      expect(text.toLowerCase()).not.toContain(SECRET.toLowerCase());
      expect(text).not.toContain('999999999999');
    }
  });
});
