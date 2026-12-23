import { describe, expect, it } from 'vitest';
import { rolesHavePermission } from '@/server/authz/permissions';
import { Permission, RoleName, WebappPermission } from '@/shared/enums';

/**
 * Catálogo de permissões que só o webapp tem (ESPEC-FASES-2-4, A.1). O `permission.test.ts`
 * continua comparando o catálogo do Laravel item a item; este fixa a matriz nova.
 */
describe('WebappPermission', () => {
  it('a Fase 2 tem as quatro permissões das galerias, com rótulo em pt-BR', () => {
    expect([...WebappPermission.values]).toEqual([
      'galleries.view',
      'galleries.manage',
      'galleries.share',
      'galleries.deliver',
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

  it('matriz da Fase 2 por papel (A.1)', () => {
    const all = [
      WebappPermission.GalleriesView,
      WebappPermission.GalleriesManage,
      WebappPermission.GalleriesShare,
      WebappPermission.GalleriesDeliver,
    ];
    expect(WebappPermission.forRole(RoleName.Owner)).toEqual(all);
    expect(WebappPermission.forRole(RoleName.Admin)).toEqual(all);
    expect(WebappPermission.forRole(RoleName.Gestor)).toEqual(all);
    expect(WebappPermission.forRole(RoleName.Criador)).toEqual([
      WebappPermission.GalleriesView,
      WebappPermission.GalleriesManage,
    ]);
    expect(WebappPermission.forRole(RoleName.ClientAdmin)).toEqual([
      WebappPermission.GalleriesView,
    ]);
    expect(WebappPermission.forRole(RoleName.ClientViewer)).toEqual([
      WebappPermission.GalleriesView,
    ]);
    expect(WebappPermission.roleHas(RoleName.Criador, WebappPermission.GalleriesShare)).toBe(false);
    expect(WebappPermission.roleHas(RoleName.Gestor, WebappPermission.GalleriesDeliver)).toBe(true);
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
