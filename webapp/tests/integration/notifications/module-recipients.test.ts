import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '@/server/db/client';
import { quoteTeam } from '@/server/modules/commercial/notify';
import { leadOwnerCandidates } from '@/server/modules/commercial/queries/leads';
import { signerCandidates } from '@/server/modules/commercial/queries/settings';
import { payerNoticeRecipients } from '@/server/modules/finance/charge-public';
import { financeManagers } from '@/server/modules/finance/recurrence-alerts';
import {
  publishingManagers,
  publishingManagersAndAuthor,
  reportRecipients,
} from '@/server/modules/notifications/recipients';
import { AppModule, RoleName } from '@/shared/enums';
import { resetDb } from '../../helpers/db';
import { createClient, createUser, type UserRow } from '../../helpers/factories';

/**
 * Destinatários e candidatos por módulo (ESPEC-FASE-5, P-D14; trilha P2): avisos, listas de
 * responsáveis e de quem assina só levam quem tem o módulo da área. O proprietário nunca é cortado
 * (a lista dele é sempre nula, CHECK `users_modules_owner_check`); gestor vinculado sem o módulo
 * conta como "sem gestor" e o aviso vai para a reserva (owner/admin com o módulo).
 */

const C = AppModule;

/** Todos os módulos da agência menos os dados. */
function agencyWithout(...missing: AppModule[]): AppModule[] {
  return AppModule.values.filter((module) => !missing.includes(module));
}

const ids = (people: ReadonlyArray<{ id: number }>) => people.map((person) => person.id).sort();
const sorted = (...users: UserRow[]) => users.map((user) => user.id).sort();

describe('destinatários por módulo (P-D14)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('relatório mensal: só aprovadores e gestores do cliente com Relatórios', async () => {
    const client = await createClient();
    const gestorWith = await createUser({ role: RoleName.Gestor, clients: [client] });
    await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: agencyWithout(C.Relatorios, C.Configuracoes),
    });
    const approverWith = await createUser({ role: RoleName.ClientAdmin, clients: [client] });
    await createUser({
      role: RoleName.ClientAdmin,
      clients: [client],
      modules: [C.Conteudo, C.Aprovacoes],
    });

    expect(ids(await reportRecipients(getDb(), client.id))).toEqual(
      sorted(gestorWith, approverWith),
    );
  });

  it('avisos de publicação (Calendário e posts): gestor sem o módulo vira "sem gestor" e o aviso vai ao owner e ao admin que têm o módulo', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const adminWith = await createUser({ role: RoleName.Admin });
    await createUser({
      role: RoleName.Admin,
      modules: agencyWithout(C.Conteudo, C.Aprovacoes, C.Campanhas),
    });
    await createUser({ role: RoleName.Gestor, clients: [client], modules: [C.Clientes] });

    expect(ids(await publishingManagers(getDb(), client.id, C.Conteudo))).toEqual(
      sorted(owner, adminWith),
    );

    const gestorWith = await createUser({
      role: RoleName.Gestor,
      clients: [client],
      modules: [C.Clientes, C.Conteudo],
    });
    expect(ids(await publishingManagers(getDb(), client.id, C.Conteudo))).toEqual(
      sorted(gestorWith),
    );
  });

  it('autor do post sem Calendário e posts não recebe o aviso de publicado/falha; com o módulo, recebe', async () => {
    const client = await createClient();
    const gestor = await createUser({ role: RoleName.Gestor, clients: [client] });
    const authorWithout = await createUser({
      role: RoleName.Criador,
      clients: [client],
      modules: [C.Clientes],
    });
    const authorWith = await createUser({ role: RoleName.Criador, clients: [client] });

    expect(
      ids(await publishingManagersAndAuthor(getDb(), client.id, authorWithout.id, C.Conteudo)),
    ).toEqual(sorted(gestor));
    expect(
      ids(await publishingManagersAndAuthor(getDb(), client.id, authorWith.id, C.Conteudo)),
    ).toEqual(sorted(gestor, authorWith));
  });

  it('avisos de integração (Integrações): admin sem o módulo fica de fora; o owner nunca é cortado', async () => {
    const owner = await createUser({ role: RoleName.Owner });
    await createUser({ role: RoleName.Admin, modules: agencyWithout(C.Integracoes) });
    expect(ids(await publishingManagers(getDb(), null, C.Integracoes))).toEqual(sorted(owner));
  });

  it('financeiro: avisos de recorrência só para quem tem Financeiro; "Já paguei" também corta o gestor sem Financeiro', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner });
    const adminWith = await createUser({ role: RoleName.Admin });
    await createUser({ role: RoleName.Admin, modules: agencyWithout(C.Financeiro) });
    const gestorWith = await createUser({ role: RoleName.Gestor, clients: [client] });
    await createUser({ role: RoleName.Gestor, clients: [client], modules: [C.Clientes] });

    expect(ids(await financeManagers(getDb()))).toEqual(sorted(owner, adminWith));
    expect(ids(await payerNoticeRecipients(getDb(), client.id))).toEqual(
      sorted(owner, adminWith, gestorWith),
    );
  });

  it('comercial: a equipe do orçamento, os responsáveis por contato e quem assina pela agência só com Comercial', async () => {
    const client = await createClient();
    const owner = await createUser({ role: RoleName.Owner, name: 'Ana Dona' });
    const adminWithout = await createUser({
      role: RoleName.Admin,
      name: 'Beto Admin',
      modules: agencyWithout(C.Comercial),
    });
    const gestorWithout = await createUser({
      role: RoleName.Gestor,
      name: 'Caio Gestor',
      clients: [client],
      modules: [C.Clientes],
    });
    const gestorWith = await createUser({
      role: RoleName.Gestor,
      name: 'Duda Gestora',
      clients: [client],
    });

    const team = await quoteTeam(
      getDb(),
      { clientId: client.id, ownerUserId: gestorWithout.id, createdBy: adminWithout.id },
      { client: null, lead: null },
    );
    expect(ids(team)).toEqual(sorted(gestorWith));

    const candidates = (await leadOwnerCandidates()).map((person) => person.ulid);
    expect(candidates).toContain(owner.ulid);
    expect(candidates).toContain(gestorWith.ulid);
    expect(candidates).not.toContain(gestorWithout.ulid);
    expect(candidates).not.toContain(adminWithout.ulid);

    const signers = (await signerCandidates()).map((person) => person.ulid);
    expect(signers).toEqual([owner.ulid]);
  });
});
