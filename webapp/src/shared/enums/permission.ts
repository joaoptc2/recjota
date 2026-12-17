import { defineEnum, frozenList } from './define';
import { RoleName } from './role-name';

/**
 * Catálogo de permissões e matriz papel → permissões
 * (`../app/Support/Enums/Permission.php`, Seção 4.2). A matriz é idêntica à
 * do Laravel, inclusive na ordem; o teste unitário compara item a item com o
 * PHP. As policies perguntam pelo papel GLOBAL do usuário (`users.role`).
 */
const base = defineEnum('Permission', {
  ClientsView: 'clients.view',
  ClientsCreate: 'clients.create',
  ClientsUpdate: 'clients.update',
  ClientsDelete: 'clients.delete',
  ClientsManageTeam: 'clients.manage_team',

  PostsView: 'posts.view',
  PostsCreate: 'posts.create',
  PostsUpdate: 'posts.update',
  PostsDelete: 'posts.delete',
  PostsSchedule: 'posts.schedule',
  PostsPublish: 'posts.publish',
  PostsReviewInternal: 'posts.review_internal',

  ApprovalsDecide: 'approvals.decide',
  ApprovalsRequest: 'approvals.request',

  MediaView: 'media.view',
  MediaUpload: 'media.upload',
  MediaDelete: 'media.delete',

  CampaignsManage: 'campaigns.manage',

  TasksView: 'tasks.view',
  TasksManage: 'tasks.manage',

  CalendarManage: 'calendar.manage',

  BriefsView: 'briefs.view',
  BriefsCreate: 'briefs.create',
  BriefsManage: 'briefs.manage',

  CommentsCreate: 'comments.create',
  CommentsInternal: 'comments.internal',

  ReportsView: 'reports.view',

  IntegrationsManage: 'integrations.manage',
  SettingsManage: 'settings.manage',
  BillingManage: 'billing.manage',

  UsersInvite: 'users.invite',
  UsersManage: 'users.manage',
});
export type Permission = (typeof base.values)[number];

const P = base;

const MATRIX: Readonly<Record<RoleName, readonly Permission[]>> = Object.freeze({
  [RoleName.Owner]: frozenList<Permission>(...P.values),

  [RoleName.Admin]: frozenList<Permission>(
    ...P.values.filter((p) => p !== P.ClientsDelete && p !== P.BillingManage),
  ),

  [RoleName.Gestor]: frozenList<Permission>(
    P.ClientsView,
    P.ClientsUpdate,
    P.ClientsManageTeam,
    P.PostsView,
    P.PostsCreate,
    P.PostsUpdate,
    P.PostsDelete,
    P.PostsSchedule,
    P.PostsPublish,
    P.PostsReviewInternal,
    P.ApprovalsRequest,
    P.MediaView,
    P.MediaUpload,
    P.MediaDelete,
    P.CampaignsManage,
    P.TasksView,
    P.TasksManage,
    P.CalendarManage,
    P.BriefsView,
    P.BriefsCreate,
    P.BriefsManage,
    P.CommentsCreate,
    P.CommentsInternal,
    P.ReportsView,
    P.IntegrationsManage,
    P.UsersInvite,
  ),

  // Criador produz rascunho; não publica e não aprova.
  [RoleName.Criador]: frozenList<Permission>(
    P.ClientsView,
    P.PostsView,
    P.PostsCreate,
    P.PostsUpdate,
    P.MediaView,
    P.MediaUpload,
    P.TasksView,
    P.TasksManage,
    P.BriefsView,
    P.CommentsCreate,
    P.CommentsInternal,
    P.ReportsView,
  ),

  [RoleName.ClientAdmin]: frozenList<Permission>(
    P.ClientsView,
    P.PostsView,
    P.ApprovalsDecide,
    P.MediaView,
    P.MediaUpload,
    P.BriefsView,
    P.BriefsCreate,
    P.CommentsCreate,
    P.ReportsView,
    P.UsersInvite,
    P.UsersManage,
  ),

  [RoleName.ClientViewer]: frozenList<Permission>(
    P.ClientsView,
    P.PostsView,
    P.MediaView,
    P.BriefsView,
    P.CommentsCreate,
    P.ReportsView,
  ),
});

export const Permission = Object.freeze({
  ...base,

  /** Permissões do papel, na mesma ordem de `Permission::forRole()`. */
  forRole(role: RoleName): readonly Permission[] {
    return MATRIX[role];
  },

  /** `true` se o papel tem a permissão (atalho para as policies). */
  roleHas(role: RoleName, permission: Permission): boolean {
    return MATRIX[role].includes(permission);
  },
});
