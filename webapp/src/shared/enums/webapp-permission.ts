import { defineEnum, frozenList } from './define';
import { RoleName } from './role-name';

/**
 * Permissões que só o webapp tem (ESPEC-FASES-2-4, A.1). O catálogo do Laravel
 * (`./permission.ts`) continua idêntico ao PHP — o `permission.test.ts` compara item a item —,
 * então as áreas novas (galerias na Fase 2; comercial e financeiro depois) ganham um catálogo
 * próprio, com matriz por papel no mesmo formato. Os valores nunca coincidem com os do
 * `Permission` (o teste confere), e o tipo `AnyPermission` de `src/server/authz/permissions.ts`
 * junta os dois para as policies.
 *
 * As Fases 3 e 4 só acrescentam entradas (e as linhas da matriz).
 */
const base = defineEnum(
  'WebappPermission',
  {
    GalleriesView: 'galleries.view',
    GalleriesManage: 'galleries.manage',
    GalleriesShare: 'galleries.share',
    GalleriesDeliver: 'galleries.deliver',
  },
  {
    'galleries.view': 'Ver galerias',
    'galleries.manage': "Montar galerias (fotos, marca d'água, editadas)",
    'galleries.share': 'Publicar galerias e cuidar de links, pessoas e PIN',
    'galleries.deliver': 'Liberar downloads e marcar extras como pagas',
  },
);
export type WebappPermission = (typeof base.values)[number];

const W = base;

/** Matriz final da Fase 2 (A.1): quem sugere/decide no portal usa as permissões do Laravel. */
const MATRIX: Readonly<Record<RoleName, readonly WebappPermission[]>> = Object.freeze({
  [RoleName.Owner]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
  ),
  [RoleName.Admin]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
  ),
  [RoleName.Gestor]: frozenList<WebappPermission>(
    W.GalleriesView,
    W.GalleriesManage,
    W.GalleriesShare,
    W.GalleriesDeliver,
  ),
  // Criador monta o rascunho e sobe as editadas; não publica, não libera (F.2.2).
  [RoleName.Criador]: frozenList<WebappPermission>(W.GalleriesView, W.GalleriesManage),
  [RoleName.ClientAdmin]: frozenList<WebappPermission>(W.GalleriesView),
  [RoleName.ClientViewer]: frozenList<WebappPermission>(W.GalleriesView),
});

export const WebappPermission = Object.freeze({
  ...base,

  /** Permissões do webapp que o papel tem, na ordem do catálogo. */
  forRole(role: RoleName): readonly WebappPermission[] {
    return MATRIX[role];
  },

  /** `true` se o papel tem a permissão do webapp. */
  roleHas(role: RoleName, permission: WebappPermission): boolean {
    return MATRIX[role].includes(permission);
  },
});
