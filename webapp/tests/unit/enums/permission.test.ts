import { describe, expect, it } from 'vitest';
import { Permission, RoleName, UserType } from '@/shared/enums';
import { laravelEnums } from './laravel-enums';

const phpMatrix = laravelEnums.Permission?.forRole ?? {};

describe('Permission.forRole() — matriz idêntica a Permission::forRole() do PHP', () => {
  it('a referência cobre os seis papéis', () => {
    expect(Object.keys(phpMatrix)).toEqual([...RoleName.values]);
  });

  it.each(RoleName.values)('%s: mesmas permissões, na mesma ordem', (role) => {
    expect(Permission.forRole(role)).toEqual(phpMatrix[role]);
  });

  it.each(RoleName.values)('%s: cada permissão do catálogo confere item a item', (role) => {
    const granted = new Set(phpMatrix[role]);
    for (const permission of Permission.values) {
      expect(Permission.roleHas(role, permission), `${role} → ${permission}`).toBe(
        granted.has(permission),
      );
    }
  });

  it('o catálogo tem as 32 permissões do PHP', () => {
    expect(Permission.values).toHaveLength(32);
    expect(Permission.values).toEqual(laravelEnums.Permission?.static.values);
  });

  it('owner tem tudo; admin tudo menos excluir cliente e cobrança', () => {
    expect(Permission.forRole(RoleName.Owner)).toEqual(Permission.values);
    expect(Permission.forRole(RoleName.Admin)).not.toContain(Permission.ClientsDelete);
    expect(Permission.forRole(RoleName.Admin)).not.toContain(Permission.BillingManage);
    expect(Permission.forRole(RoleName.Admin)).toHaveLength(30);
  });

  it('criador não publica nem aprova; cliente nunca vê comentário interno', () => {
    expect(Permission.roleHas(RoleName.Criador, Permission.PostsPublish)).toBe(false);
    expect(Permission.roleHas(RoleName.Criador, Permission.ApprovalsDecide)).toBe(false);
    for (const role of RoleName.clientRoles()) {
      expect(Permission.roleHas(role, Permission.CommentsInternal)).toBe(false);
      expect(RoleName.userType(role)).toBe(UserType.Client);
    }
  });

  it('a matriz não pode ser alterada em tempo de execução', () => {
    const list = Permission.forRole(RoleName.ClientViewer) as Permission[];
    expect(() => list.push(Permission.BillingManage)).toThrow(TypeError);
    expect(Permission.roleHas(RoleName.ClientViewer, Permission.BillingManage)).toBe(false);
  });
});
