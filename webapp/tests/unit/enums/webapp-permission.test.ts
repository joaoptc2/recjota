import { describe, expect, it } from 'vitest';
import { rolesHavePermission } from '@/server/authz/permissions';
import { Permission, RoleName, WebappPermission } from '@/shared/enums';

/**
 * Catálogo de permissões que só o webapp tem (ESPEC-FASES-2-4, A.1). O `permission.test.ts`
 * continua comparando o catálogo do Laravel item a item; este fixa a matriz nova.
 */
describe('WebappPermission', () => {
  it('as Fases 2 e 3 têm as permissões das galerias e do comercial, com rótulo em pt-BR', () => {
    expect([...WebappPermission.values]).toEqual([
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
    expect(WebappPermission.forRole(RoleName.Owner)).toEqual(agencyFull);
    expect(WebappPermission.forRole(RoleName.Admin)).toEqual(agencyFull);
    // Gestor vê e faz orçamentos/contratos, mas não configura nem assina pela agência (E.1 I8).
    expect(WebappPermission.forRole(RoleName.Gestor)).toEqual([
      ...galleries,
      WebappPermission.CommercialView,
      WebappPermission.CommercialManage,
    ]);
    expect(WebappPermission.forRole(RoleName.Criador)).toEqual([
      WebappPermission.GalleriesView,
      WebappPermission.GalleriesManage,
    ]);
    expect(WebappPermission.forRole(RoleName.ClientAdmin)).toEqual([
      WebappPermission.GalleriesView,
      WebappPermission.CommercialPortal,
    ]);
    expect(WebappPermission.forRole(RoleName.ClientViewer)).toEqual([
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
