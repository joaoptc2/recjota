import { relations } from 'drizzle-orm';
import { approvalLinks, approvals } from './approvals';
import { briefs } from './briefs';
import { calendarEvents } from './calendar';
import { campaigns } from './campaigns';
import { clientSettings, clients, clientUser } from './clients';
import { comments } from './comments';
import { cloudConnections, mediaAssets, mediaFolders } from './media';
import { metricsAccountDaily, metricsPost } from './metrics';
import { pushSubscriptions } from './notifications';
import { hashtagSets, postMedia, posts, postVersions } from './posts';
import { publishLogs } from './publishing';
import { reportRequests, reports } from './reports';
import { settings } from './settings';
import { publishingQuotas, socialAccounts } from './social';
import { tasks } from './tasks';
import { invitations, sessions, users } from './users';

/**
 * Relações para a API relacional do Drizzle (`db.query.posts.findFirst({ with })`),
 * espelhando as relações dos models do Laravel. As polimórficas
 * (`comments.commentable`, `activity_log.subject`, `notifications.notifiable`)
 * não têm relação aqui: consulte pelo par `*_type`/`*_id`.
 */

export const usersRelations = relations(users, ({ many }) => ({
  clientLinks: many(clientUser),
  sessions: many(sessions),
  pushSubscriptions: many(pushSubscriptions),
  assignedTasks: many(tasks, { relationName: 'taskAssignee' }),
}));

export const sessionsRelations = relations(sessions, ({ one, many }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
  pushSubscriptions: many(pushSubscriptions),
}));

export const invitationsRelations = relations(invitations, ({ one }) => ({
  client: one(clients, { fields: [invitations.clientId], references: [clients.id] }),
  inviter: one(users, { fields: [invitations.invitedBy], references: [users.id] }),
  acceptedUser: one(users, { fields: [invitations.acceptedUserId], references: [users.id] }),
}));

export const clientsRelations = relations(clients, ({ one, many }) => ({
  userLinks: many(clientUser),
  settings: one(clientSettings),
  socialAccounts: many(socialAccounts),
  cloudConnections: many(cloudConnections),
  reports: many(reports),
  posts: many(posts),
  campaigns: many(campaigns),
  mediaAssets: many(mediaAssets),
  tasks: many(tasks),
  briefs: many(briefs),
  calendarEvents: many(calendarEvents),
  creator: one(users, { fields: [clients.createdBy], references: [users.id] }),
}));

export const clientUserRelations = relations(clientUser, ({ one }) => ({
  client: one(clients, { fields: [clientUser.clientId], references: [clients.id] }),
  user: one(users, { fields: [clientUser.userId], references: [users.id] }),
}));

export const clientSettingsRelations = relations(clientSettings, ({ one }) => ({
  client: one(clients, { fields: [clientSettings.clientId], references: [clients.id] }),
}));

export const campaignsRelations = relations(campaigns, ({ one, many }) => ({
  client: one(clients, { fields: [campaigns.clientId], references: [clients.id] }),
  creator: one(users, { fields: [campaigns.createdBy], references: [users.id] }),
  posts: many(posts),
}));

export const socialAccountsRelations = relations(socialAccounts, ({ one, many }) => ({
  client: one(clients, { fields: [socialAccounts.clientId], references: [clients.id] }),
  consentGivenBy: one(users, { fields: [socialAccounts.consentGivenBy], references: [users.id] }),
  posts: many(posts),
  quotas: many(publishingQuotas),
  dailyMetrics: many(metricsAccountDaily),
}));

export const publishingQuotasRelations = relations(publishingQuotas, ({ one }) => ({
  socialAccount: one(socialAccounts, {
    fields: [publishingQuotas.socialAccountId],
    references: [socialAccounts.id],
  }),
}));

export const cloudConnectionsRelations = relations(cloudConnections, ({ one, many }) => ({
  client: one(clients, { fields: [cloudConnections.clientId], references: [clients.id] }),
  user: one(users, { fields: [cloudConnections.userId], references: [users.id] }),
  consentGivenBy: one(users, {
    fields: [cloudConnections.consentGivenBy],
    references: [users.id],
  }),
  mediaAssets: many(mediaAssets),
}));

export const mediaFoldersRelations = relations(mediaFolders, ({ one, many }) => ({
  client: one(clients, { fields: [mediaFolders.clientId], references: [clients.id] }),
  parent: one(mediaFolders, {
    fields: [mediaFolders.parentId],
    references: [mediaFolders.id],
    relationName: 'folderTree',
  }),
  children: many(mediaFolders, { relationName: 'folderTree' }),
  assets: many(mediaAssets),
}));

export const mediaAssetsRelations = relations(mediaAssets, ({ one, many }) => ({
  client: one(clients, { fields: [mediaAssets.clientId], references: [clients.id] }),
  uploader: one(users, { fields: [mediaAssets.uploadedBy], references: [users.id] }),
  folder: one(mediaFolders, { fields: [mediaAssets.folderId], references: [mediaFolders.id] }),
  cloudConnection: one(cloudConnections, {
    fields: [mediaAssets.externalAccountId],
    references: [cloudConnections.id],
  }),
  postMedia: many(postMedia),
}));

export const postsRelations = relations(posts, ({ one, many }) => ({
  client: one(clients, { fields: [posts.clientId], references: [clients.id] }),
  socialAccount: one(socialAccounts, {
    fields: [posts.socialAccountId],
    references: [socialAccounts.id],
  }),
  campaign: one(campaigns, { fields: [posts.campaignId], references: [campaigns.id] }),
  author: one(users, { fields: [posts.createdBy], references: [users.id] }),
  lockedByUser: one(users, { fields: [posts.lockedBy], references: [users.id] }),
  siblingGroup: one(posts, {
    fields: [posts.siblingGroupId],
    references: [posts.id],
    relationName: 'postSiblings',
  }),
  siblings: many(posts, { relationName: 'postSiblings' }),
  postMedia: many(postMedia),
  versions: many(postVersions),
  approvals: many(approvals),
  approvalLinks: many(approvalLinks),
  metrics: many(metricsPost),
  publishLogs: many(publishLogs),
}));

export const postMediaRelations = relations(postMedia, ({ one }) => ({
  post: one(posts, { fields: [postMedia.postId], references: [posts.id] }),
  mediaAsset: one(mediaAssets, { fields: [postMedia.mediaAssetId], references: [mediaAssets.id] }),
}));

export const postVersionsRelations = relations(postVersions, ({ one }) => ({
  post: one(posts, { fields: [postVersions.postId], references: [posts.id] }),
  author: one(users, { fields: [postVersions.createdBy], references: [users.id] }),
}));

export const hashtagSetsRelations = relations(hashtagSets, ({ one }) => ({
  client: one(clients, { fields: [hashtagSets.clientId], references: [clients.id] }),
  creator: one(users, { fields: [hashtagSets.createdBy], references: [users.id] }),
}));

export const publishLogsRelations = relations(publishLogs, ({ one }) => ({
  post: one(posts, { fields: [publishLogs.postId], references: [posts.id] }),
}));

export const approvalsRelations = relations(approvals, ({ one }) => ({
  client: one(clients, { fields: [approvals.clientId], references: [clients.id] }),
  post: one(posts, { fields: [approvals.postId], references: [posts.id] }),
  requester: one(users, { fields: [approvals.requestedBy], references: [users.id] }),
  decider: one(users, { fields: [approvals.decidedBy], references: [users.id] }),
}));

export const approvalLinksRelations = relations(approvalLinks, ({ one }) => ({
  client: one(clients, { fields: [approvalLinks.clientId], references: [clients.id] }),
  post: one(posts, { fields: [approvalLinks.postId], references: [posts.id] }),
  creator: one(users, { fields: [approvalLinks.createdBy], references: [users.id] }),
}));

export const commentsRelations = relations(comments, ({ one, many }) => ({
  client: one(clients, { fields: [comments.clientId], references: [clients.id] }),
  user: one(users, { fields: [comments.userId], references: [users.id] }),
  resolver: one(users, { fields: [comments.resolvedBy], references: [users.id] }),
  parent: one(comments, {
    fields: [comments.parentId],
    references: [comments.id],
    relationName: 'commentReplies',
  }),
  replies: many(comments, { relationName: 'commentReplies' }),
}));

export const tasksRelations = relations(tasks, ({ one }) => ({
  client: one(clients, { fields: [tasks.clientId], references: [clients.id] }),
  assignee: one(users, {
    fields: [tasks.assigneeId],
    references: [users.id],
    relationName: 'taskAssignee',
  }),
  creator: one(users, { fields: [tasks.createdBy], references: [users.id] }),
  relatedPost: one(posts, { fields: [tasks.relatedPostId], references: [posts.id] }),
  relatedCampaign: one(campaigns, {
    fields: [tasks.relatedCampaignId],
    references: [campaigns.id],
  }),
}));

export const calendarEventsRelations = relations(calendarEvents, ({ one }) => ({
  client: one(clients, { fields: [calendarEvents.clientId], references: [clients.id] }),
  creator: one(users, { fields: [calendarEvents.createdBy], references: [users.id] }),
}));

export const briefsRelations = relations(briefs, ({ one }) => ({
  client: one(clients, { fields: [briefs.clientId], references: [clients.id] }),
  submitter: one(users, { fields: [briefs.submittedBy], references: [users.id] }),
}));

export const metricsAccountDailyRelations = relations(metricsAccountDaily, ({ one }) => ({
  socialAccount: one(socialAccounts, {
    fields: [metricsAccountDaily.socialAccountId],
    references: [socialAccounts.id],
  }),
}));

export const metricsPostRelations = relations(metricsPost, ({ one }) => ({
  post: one(posts, { fields: [metricsPost.postId], references: [posts.id] }),
}));

export const reportRequestsRelations = relations(reportRequests, ({ one }) => ({
  client: one(clients, { fields: [reportRequests.clientId], references: [clients.id] }),
  requester: one(users, { fields: [reportRequests.requestedBy], references: [users.id] }),
}));

export const reportsRelations = relations(reports, ({ one }) => ({
  client: one(clients, { fields: [reports.clientId], references: [clients.id] }),
  generator: one(users, { fields: [reports.generatedBy], references: [users.id] }),
}));

export const settingsRelations = relations(settings, ({ one }) => ({
  client: one(clients, { fields: [settings.clientId], references: [clients.id] }),
}));

export const pushSubscriptionsRelations = relations(pushSubscriptions, ({ one }) => ({
  user: one(users, { fields: [pushSubscriptions.userId], references: [users.id] }),
  session: one(sessions, { fields: [pushSubscriptions.sessionId], references: [sessions.id] }),
}));
