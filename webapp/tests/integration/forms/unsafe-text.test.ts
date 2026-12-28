import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { clientSettings, clients, invitations, users } from '@/server/db/schema';
import { ValidationError } from '@/server/lib/errors';
import { createClient as createClientAction } from '@/server/modules/clients/actions/create-client';
import { saveClientSettings } from '@/server/modules/clients/actions/save-client-settings';
import { updateClient } from '@/server/modules/clients/actions/update-client';
import { saveAgencyBranding } from '@/server/modules/settings/actions/save-agency-branding';
import { getAgencyBranding } from '@/server/modules/settings/agency';
import { acceptInvitation } from '@/server/modules/users/actions/accept-invitation';
import { createFirstOwner } from '@/server/modules/users/actions/create-first-owner';
import { inviteUser } from '@/server/modules/users/actions/invite-user';
import { RoleName } from '@/shared/enums';
import { contextFor, TEST_META } from '../../helpers/auth';
import { resetDb, resetRedis } from '../../helpers/db';
import { createClient, createInvitation, createUser } from '../../helpers/factories';
import { useInlineMail } from '../../helpers/mail';

/**
 * Texto livre com o byte NUL (que o Postgres recusa em `text`: era erro 500)
 * e com controles de direção (U+202E inverte o resto do texto na tela):
 * grava limpo ou volta a mensagem de validação, nunca erro inesperado.
 */
const NUL = String.fromCharCode(0);
const BELL = String.fromCharCode(7);
const RLO = String.fromCharCode(0x202e);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('Esperava uma recusa');
    },
    (error: unknown) => error,
  );
}

async function fieldErrors(promise: Promise<unknown>): Promise<Record<string, string[]>> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(ValidationError);
  return (error as ValidationError).fieldErrors;
}

const BASE_CLIENT = { timezone: 'America/Sao_Paulo', status: 'active' } as const;

describe('texto livre com NUL e controles de direção não dá erro 500', () => {
  useInlineMail();

  beforeEach(async () => {
    await resetDb();
    await resetRedis();
  });

  it('cliente: nome, razão social e documento limpos numa linha; observações mantêm as quebras de linha', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const created = await createClientAction(ctx, {
      ...BASE_CLIENT,
      name: `Padaria${NUL} Central${RLO}`,
      legalName: `Padaria\nCentral${NUL} LTDA`,
      document: `12.345${NUL}.678/0001-95`,
      notes: `Linha 1\r\nLinha${NUL} 2\tfim${BELL}`,
    });
    expect(created).toMatchObject({
      name: 'Padaria Central',
      legalName: 'Padaria Central LTDA',
      // CNPJ conferido e gravado normalizado (ESPEC-FASE-5, D-D3).
      document: '12345678000195',
      notes: 'Linha 1\nLinha 2\tfim',
    });

    // Só controle: fica vazio e cai na mensagem do campo obrigatório.
    expect(await fieldErrors(createClientAction(ctx, { ...BASE_CLIENT, name: NUL }))).toEqual({
      name: ['Informe o nome do cliente.'],
    });

    const { client } = await updateClient(ctx, created.ulid, {
      ...BASE_CLIENT,
      name: `Padaria${NUL} Nova`,
      notes: `${NUL}${RLO}`,
    });
    expect(client.name).toBe('Padaria Nova');
    expect(client.notes).toBeNull();
    const [row] = await getDb().select().from(clients).where(eq(clients.id, created.id));
    expect(row?.name).toBe('Padaria Nova');
  });

  it('configuração do cliente: diretrizes da marca limpas, com as quebras de linha', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    const client = await createClient();
    await saveClientSettings(ctx, client.ulid, {
      approvalDeadlineHours: '48',
      brandGuidelines: `Use azul${NUL}\nSem${BELL} vermelho${RLO}`,
    });
    const [settings] = await getDb()
      .select()
      .from(clientSettings)
      .where(eq(clientSettings.clientId, client.id));
    expect(settings?.brandGuidelines).toBe('Use azul\nSem vermelho');
  });

  it('branding da agência: nome limpo; e-mail com NUL volta a mensagem do campo', async () => {
    const ctx = await contextFor(await createUser({ role: RoleName.Owner }));
    await saveAgencyBranding(ctx, {
      agencyName: `Agência${NUL} Demo${RLO}`,
      supportEmail: 'contato@agencia.test',
      primaryColor: '#112233',
    });
    expect((await getAgencyBranding()).name).toBe('Agência Demo');
    expect(
      await fieldErrors(
        saveAgencyBranding(ctx, {
          agencyName: 'Agência',
          supportEmail: `contato${NUL}@agencia.test`,
          primaryColor: '#112233',
        }),
      ),
    ).toEqual({ supportEmail: ['O e-mail de suporte não parece válido.'] });
  });

  it('convite: nome limpo; cliente com NUL no ULID volta a mensagem do campo; aceite e primeiro acesso gravam o nome limpo', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    const ctx = await contextFor(owner);
    const client = await createClient();
    await inviteUser(ctx, {
      name: `Nova${NUL} Pessoa${RLO}`,
      email: 'nova@agencia.test',
      role: RoleName.Gestor,
    });
    const [invitation] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.email, 'nova@agencia.test'));
    expect(invitation?.name).toBe('Nova Pessoa');

    const errors = await fieldErrors(
      inviteUser(ctx, {
        email: 'aprovador@cliente.test',
        role: RoleName.ClientAdmin,
        clientUlid: `${client.ulid}${NUL}`,
      }),
    );
    expect(Object.keys(errors)).toEqual(['clientUlid']);

    const { token } = await createInvitation();
    const accepted = await acceptInvitation(
      token,
      {
        name: `Ana${NUL}\tSouza${RLO}`,
        password: 'senha-do-convite-1',
        passwordConfirmation: 'senha-do-convite-1',
      },
      TEST_META,
    );
    const [user] = await getDb().select().from(users).where(eq(users.id, accepted.user.id));
    expect(user?.name).toBe('Ana Souza');

    await resetDb();
    const first = await createFirstOwner({
      name: `Dona${NUL} Maria${RLO}`,
      email: 'dona@agencia.test',
      password: 'senha-da-dona-1',
      passwordConfirmation: 'senha-da-dona-1',
    });
    expect(first.user.name).toBe('Dona Maria');
  });
});
