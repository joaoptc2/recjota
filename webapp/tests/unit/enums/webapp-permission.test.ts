import { describe, expect, it } from 'vitest';
import { rolesHavePermission } from '@/server/authz/permissions';
import { Permission, RoleName, WebappPermission } from '@/shared/enums';

/** As 4 permissões da Fase 5 (ESPEC-FASE-5, A.3), em bloco próprio no fim. */
const PHASE5 = ['galleries.purge', 'compliance.check', 'consents.view', 'consents.manage'];

/** As permissões das Fases 2 e 3 (sem as do financeiro nem as da Fase 5, que têm blocos próprios). */
const withoutFinance = (list: readonly string[]) =>
  list.filter((p) => !p.startsWith('finance.') && !PHASE5.includes(p));

/**
 * Catálogo de permissões que só o webapp tem (ESPEC-FASES-2-4, A.1). O `permission.test.ts`
 * continua comparando o catálogo do Laravel item a item; este fixa a matriz nova.
 */
describe('WebappPermission', () => {
  it('as Fases 2 e 3 têm as permissões das galerias e do comercial, com rótulo em pt-BR', () => {
    expect(withoutFinance(WebappPermission.values)).toEqual([
      'galleries.view',
      'galleries.manage',
      'galleries.share',
      'galleries.deliver',
      'commercial.view',
      'commercial.manage',
      'commercial.configure',
      'contracts.sign_for_agency',
      'commercial.portal',
    ]);
    for (const value of WebappPermission.values) {
      expect(WebappPermission.label(value).length).toBeGreaterThan(3);
    }
  });

  it('nenhum valor coincide com uma permissão do Laravel', () => {
    for (const value of WebappPermission.values) {
      expect(Permission.is(value), value).toBe(false);
    }
    for (const value of Permission.values) {
      expect(WebappPermission.is(value), value).toBe(false);
    }
  });

  it('matriz das Fases 2 e 3 por papel (A.1, G.4 e E.1 I8)', () => {
    const galleries = [
      WebappPermission.GalleriesView,
      WebappPermission.GalleriesManage,
      WebappPermission.GalleriesShare,
      WebappPermission.GalleriesDeliver,
    ];
    const agencyFull = [
      ...galleries,
      WebappPermission.CommercialView,
      WebappPermission.CommercialManage,
      WebappPermission.CommercialConfigure,
      WebappPermission.ContractsSignForAgency,
    ];
    expect(withoutFinance(WebappPermission.forRole(RoleName.Owner))).toEqual(agencyFull);
    expect(withoutFinance(WebappPermission.forRole(RoleName.Admin))).toEqual(agencyFull);
    // Gestor vê e faz orçamentos/contratos, mas não configura nem assina pela agência (E.1 I8).
    expect(withoutFinance(WebappPermission.forRole(RoleName.Gestor))).toEqual([
      ...galleries,
      WebappPermission.CommercialView,
      WebappPermission.CommercialManage,
    ]);
    expect(withoutFinance(WebappPermission.forRole(RoleName.Criador))).toEqual([
      WebappPermission.GalleriesView,
      WebappPermission.GalleriesManage,
    ]);
    expect(withoutFinance(WebappPermission.forRole(RoleName.ClientAdmin))).toEqual([
      WebappPermission.GalleriesView,
      WebappPermission.CommercialPortal,
    ]);
    expect(withoutFinance(WebappPermission.forRole(RoleName.ClientViewer))).toEqual([
      WebappPermission.GalleriesView,
    ]);
    expect(WebappPermission.roleHas(RoleName.Criador, WebappPermission.GalleriesShare)).toBe(false);
    expect(WebappPermission.roleHas(RoleName.Gestor, WebappPermission.GalleriesDeliver)).toBe(true);
  });

  it('comercial: só a agência vê; só o client_admin usa o portal; ninguém do cliente gerencia', () => {
    for (const role of [RoleName.Criador, RoleName.ClientAdmin, RoleName.ClientViewer]) {
      expect(WebappPermission.roleHas(role, WebappPermission.CommercialView), role).toBe(false);
      expect(WebappPermission.roleHas(role, WebappPermission.CommercialManage), role).toBe(false);
    }
    for (const role of [RoleName.Owner, RoleName.Admin, RoleName.Gestor, RoleName.Criador]) {
      expect(WebappPermission.roleHas(role, WebappPermission.CommercialPortal), role).toBe(false);
    }
    expect(WebappPermission.roleHas(RoleName.ClientViewer, WebappPermission.CommercialPortal)).toBe(
      false,
    );
    expect(rolesHavePermission([RoleName.Gestor], WebappPermission.ContractsSignForAgency)).toBe(
      false,
    );
    expect(rolesHavePermission([RoleName.Gestor], WebappPermission.CommercialConfigure)).toBe(
      false,
    );
    expect(rolesHavePermission([RoleName.Admin], WebappPermission.ContractsSignForAgency)).toBe(
      true,
    );
    // Converter contato em cliente usa clients.create do Laravel: o gestor não tem.
    expect(rolesHavePermission([RoleName.Gestor], Permission.ClientsCreate)).toBe(false);
    expect(rolesHavePermission([RoleName.Admin], Permission.ClientsCreate)).toBe(true);
  });

  it('rolesHavePermission decide pela origem: Laravel pela matriz do Laravel, webapp pela nova', () => {
    expect(rolesHavePermission([RoleName.Criador], WebappPermission.GalleriesManage)).toBe(true);
    expect(rolesHavePermission([RoleName.Criador], WebappPermission.GalleriesDeliver)).toBe(false);
    expect(rolesHavePermission([RoleName.ClientViewer], WebappPermission.GalleriesView)).toBe(true);
    expect(rolesHavePermission([RoleName.ClientViewer], Permission.ApprovalsDecide)).toBe(false);
    expect(rolesHavePermission([RoleName.ClientAdmin], Permission.ApprovalsDecide)).toBe(true);
    // Vários papéis: basta um ter.
    expect(
      rolesHavePermission(
        [RoleName.ClientViewer, RoleName.Gestor],
        WebappPermission.GalleriesShare,
      ),
    ).toBe(true);
    expect(rolesHavePermission([], WebappPermission.GalleriesView)).toBe(false);
  });
});

/**
 * Financeiro (Fase 4; ESPEC-FASES-2-4, A.1, H.4 e E.1 I8), em bloco próprio: owner e admin veem e
 * fazem tudo; o gestor só vê e cobra o a receber (os vinculados, pela policy); o criador não vê;
 * só o client_admin vê os pagamentos no portal.
 */
describe('WebappPermission — financeiro (Fase 4)', () => {
  const finance = (role: RoleName) =>
    WebappPermission.forRole(role).filter((p) => p.startsWith('finance.'));

  it('as quatro permissões do financeiro, com rótulo em pt-BR, vêm depois das anteriores', () => {
    const values = [...WebappPermission.values];
    expect(values.filter((p) => p.startsWith('finance.'))).toEqual([
      'finance.view',
      'finance.manage',
      'finance.receivables',
      'finance.portal',
    ]);
    for (const value of values.filter((p) => p.startsWith('finance.'))) {
      expect(WebappPermission.label(value).length).toBeGreaterThan(10);
      expect(Permission.is(value), value).toBe(false);
    }
    // Acrescentadas no fim de cada papel (antes das da Fase 5): a ordem das anteriores não muda.
    const owner = WebappPermission.forRole(RoleName.Owner).filter((p) => !PHASE5.includes(p));
    expect(owner.slice(-3)).toEqual([
      WebappPermission.FinanceView,
      WebappPermission.FinanceManage,
      WebappPermission.FinanceReceivables,
    ]);
  });

  it('matriz da H.4: gestor só cobra o a receber; criador e client_viewer não veem', () => {
    const agency = [
      WebappPermission.FinanceView,
      WebappPermission.FinanceManage,
      WebappPermission.FinanceReceivables,
    ];
    expect(finance(RoleName.Owner)).toEqual(agency);
    expect(finance(RoleName.Admin)).toEqual(agency);
    expect(finance(RoleName.Gestor)).toEqual([WebappPermission.FinanceReceivables]);
    expect(finance(RoleName.Criador)).toEqual([]);
    expect(finance(RoleName.ClientAdmin)).toEqual([WebappPermission.FinancePortal]);
    expect(finance(RoleName.ClientViewer)).toEqual([]);
  });

  it('rolesHavePermission: sem caixa nem margem para o gestor; chave Pix é billing.manage (owner)', () => {
    expect(rolesHavePermission([RoleName.Gestor], WebappPermission.FinanceReceivables)).toBe(true);
    expect(rolesHavePermission([RoleName.Gestor], WebappPermission.FinanceView)).toBe(false);
    expect(rolesHavePermission([RoleName.Gestor], WebappPermission.FinanceManage)).toBe(false);
    expect(rolesHavePermission([RoleName.Criador], WebappPermission.FinanceReceivables)).toBe(
      false,
    );
    expect(rolesHavePermission([RoleName.ClientAdmin], WebappPermission.FinancePortal)).toBe(true);
    expect(rolesHavePermission([RoleName.ClientViewer], WebappPermission.FinancePortal)).toBe(
      false,
    );
    expect(rolesHavePermission([RoleName.Owner], WebappPermission.FinancePortal)).toBe(false);
    // Chave Pix, alíquota e régua: `billing.manage` do Laravel, só do owner.
    expect(rolesHavePermission([RoleName.Owner], Permission.BillingManage)).toBe(true);
    expect(rolesHavePermission([RoleName.Admin], Permission.BillingManage)).toBe(false);
    expect(WebappPermission.roleHas(RoleName.Admin, WebappPermission.FinanceManage)).toBe(true);
  });
});

/**
 * Fase 5 (ESPEC-FASE-5, A.3; trilha P1), em bloco próprio no fim: apagar fotos é só de owner e
 * admin; conferência CFM e autorizações de imagem são de owner, admin e gestor; o criador e os
 * papéis do cliente nunca. As matrizes anteriores só mudam por estas quatro.
 */
describe('WebappPermission — Fase 5', () => {
  const phase5 = (role: RoleName) =>
    WebappPermission.forRole(role).filter((p) => PHASE5.includes(p));

  it('as quatro permissões novas vêm no fim do catálogo, com os rótulos da A.3', () => {
    expect(WebappPermission.values.slice(-4)).toEqual(PHASE5);
    expect(WebappPermission.label(WebappPermission.GalleriesPurge)).toBe(
      'Apagar do servidor as fotos de galerias encerradas e decidir o que guardar',
    );
    expect(WebappPermission.label(WebappPermission.ComplianceCheck)).toBe(
      'Confirmar a conferência de publicidade médica (CFM) antes do envio',
    );
    expect(WebappPermission.label(WebappPermission.ConsentsView)).toBe(
      'Ver autorizações de imagem e baixar o termo (dado de saúde)',
    );
    expect(WebappPermission.label(WebappPermission.ConsentsManage)).toBe(
      'Cadastrar, ligar, revogar e excluir autorizações de imagem',
    );
  });

  it('rótulo novo de galleries.deliver: sem "marcar extras como pagas" (G5-D24)', () => {
    expect(WebappPermission.label(WebappPermission.GalleriesDeliver)).toBe(
      'Liberar downloads e lançar no financeiro a cobrança das extras',
    );
  });

  it('matriz da A.3 por papel; acrescentadas no fim de cada papel', () => {
    expect(phase5(RoleName.Owner)).toEqual(PHASE5);
    expect(phase5(RoleName.Admin)).toEqual(PHASE5);
    expect(phase5(RoleName.Gestor)).toEqual([
      'compliance.check',
      'consents.view',
      'consents.manage',
    ]);
    for (const role of [RoleName.Criador, RoleName.ClientAdmin, RoleName.ClientViewer]) {
      expect(phase5(role), role).toEqual([]);
    }
    for (const role of RoleName.values) {
      const all = WebappPermission.forRole(role);
      expect(all.slice(all.length - phase5(role).length), role).toEqual(phase5(role));
    }
  });
});
