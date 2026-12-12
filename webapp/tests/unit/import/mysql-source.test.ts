import { describe, expect, it } from 'vitest';
import {
  isConnectionLost,
  LaravelSourceError,
  parseLaravelDatabaseUrl,
} from '@/server/modules/import/mysql-source';

/** A URL do MySQL do Laravel e a classificação das falhas de conexão (ARQUITETURA §31). */

describe('LARAVEL_DATABASE_URL', () => {
  it('separa host, porta, usuário, senha e banco, decodificando os caracteres codificados', () => {
    expect(parseLaravelDatabaseUrl('mysql://root:S%40nha%25@laravel-mysql:3307/laravel')).toEqual({
      host: 'laravel-mysql',
      port: 3307,
      user: 'root',
      password: 'S@nha%',
      database: 'laravel',
    });
    expect(parseLaravelDatabaseUrl('mariadb://u:p@h/db').port).toBe(3306);
  });

  it('"%" sem dois dígitos hex na senha: erro com a dica de codificar, sem a URL nem a senha (não um URIError)', () => {
    const url = 'mysql://u:PwLeak%Canary@127.0.0.1:3306/laravel';
    try {
      parseLaravelDatabaseUrl(url);
      throw new Error('deveria recusar');
    } catch (error) {
      expect(error).toBeInstanceOf(LaravelSourceError);
      const message = (error as Error).message;
      expect(message).toContain('codifique os caracteres especiais');
      expect(message).toContain('% vira %25');
      expect(message).not.toContain('PwLeak');
      expect(message).not.toContain('Canary');
    }
  });

  it('URL inválida, protocolo errado ou sem banco: erro que diz o formato, sem ecoar o valor', () => {
    for (const [value, expected] of [
      ['não é url', /use mysql:\/\/usuario:senha@host:porta\/banco/],
      ['postgres://u:SenhaX@h/db', /precisa começar com mysql:\/\//],
      ['mysql://u:SenhaX@h', /sem host ou sem o nome do banco/],
    ] as const) {
      try {
        parseLaravelDatabaseUrl(value);
        throw new Error('deveria recusar');
      } catch (error) {
        expect(error).toBeInstanceOf(LaravelSourceError);
        expect((error as Error).message).toMatch(expected);
        expect((error as Error).message).not.toContain('SenhaX');
      }
    }
  });
});

describe('queda da conexão', () => {
  it('reconhece a conexão perdida, morta (KILL) ou fechada; erro de consulta não é queda', () => {
    const coded = (code: string, extra: Record<string, unknown> = {}) =>
      Object.assign(new Error('x'), { code, ...extra });
    expect(isConnectionLost(coded('PROTOCOL_CONNECTION_LOST'))).toBe(true);
    expect(isConnectionLost(coded('ER_CONNECTION_KILLED', { errno: 1927 }))).toBe(true);
    expect(isConnectionLost(coded('ECONNRESET'))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error('qualquer'), { fatal: true }))).toBe(true);
    expect(
      isConnectionLost(new Error("Can't add new command when connection is in closed state")),
    ).toBe(true);
    expect(isConnectionLost(coded('ER_NO_SUCH_TABLE', { errno: 1146, sqlState: '42S02' }))).toBe(
      false,
    );
    expect(isConnectionLost('texto')).toBe(false);
  });
});
