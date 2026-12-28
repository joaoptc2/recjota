import { relations } from 'drizzle-orm';
import { approvalGuests, approvalLinks, approvals } from './approvals';
import { briefs } from './briefs';
import { calendarEvents } from './calendar';
import { campaigns } from './campaigns';
import { clientSettings, clients, clientUser } from './clients';
import { comments } from './comments';
import {
  commercialEvents,
  commercialLeads,
  commercialLinks,
  commercialOtpChallenges,
  commercialSettings,
  contractSigners,
  contracts,
  contractVersions,
  quoteAcceptances,
  quoteInstallments,
  quoteItems,
  quotes,
  quoteVersions,
  serviceCatalogItems,
} from './commercial';
import { clientComplianceProfiles, postComplianceChecks } from './compliance';
import { imageConsentMedia, imageConsentPostTakedowns, imageConsents } from './consents';
import { contentIdeas } from './content-plan';
import {
  financeAccounts,
  financeCategories,
  financeChargeLinks,
  financeClientProfiles,
  financeCollectionEvents,
  financeEntries,
  financeFiles,
  financeInvoices,
  financePayments,
  financeRecurrenceAmounts,
  financeRecurrences,
} from './finance';
import {
  galleries,
  galleryComments,
  galleryDownloads,
  galleryEvents,
  galleryItems,
  galleryReviewers,
  gallerySelectionItems,
  gallerySubmissions,
  gallerySuggestions,
} from './galleries';
import { materialRequestItems, materialRequests } from './material-requests';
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
  galleries: many(galleries),
  quotes: many(quotes),
  contracts: many(contracts),
  convertedLeads: many(commercialLeads),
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
  galleryItems: many(galleryItems, { relationName: 'galleryItemMedia' }),
  galleryFinals: many(galleryItems, { relationName: 'galleryItemFinal' }),
  materialRequestItem: one(materialRequestItems, {
    fields: [mediaAssets.materialRequestItemId],
    references: [materialRequestItems.id],
  }),
  consentLinks: many(imageConsentMedia),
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
  contentIdea: one(contentIdeas, {
    fields: [posts.contentIdeaId],
    references: [contentIdeas.id],
  }),
  complianceChecks: many(postComplianceChecks),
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
  mediaAsset: one(mediaAssets, { fields: [comments.mediaAssetId], references: [mediaAssets.id] }),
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

// ---------------------------------------------------------------------------
// Galerias (só do webapp; ESPEC-FASES-2-4, F.3)

export const galleriesRelations = relations(galleries, ({ one, many }) => ({
  client: one(clients, { fields: [galleries.clientId], references: [clients.id] }),
  mediaFolder: one(mediaFolders, {
    fields: [galleries.mediaFolderId],
    references: [mediaFolders.id],
  }),
  creator: one(users, { fields: [galleries.createdBy], references: [users.id] }),
  packageCatalogItem: one(serviceCatalogItems, {
    fields: [galleries.packageCatalogItemId],
    references: [serviceCatalogItems.id],
  }),
  packageContract: one(contracts, {
    fields: [galleries.packageContractId],
    references: [contracts.id],
  }),
  items: many(galleryItems),
  reviewers: many(galleryReviewers),
  selection: many(gallerySelectionItems),
  suggestions: many(gallerySuggestions),
  comments: many(galleryComments),
  submissions: many(gallerySubmissions),
  events: many(galleryEvents),
  downloads: many(galleryDownloads),
}));

export const galleryItemsRelations = relations(galleryItems, ({ one, many }) => ({
  gallery: one(galleries, { fields: [galleryItems.galleryId], references: [galleries.id] }),
  mediaAsset: one(mediaAssets, {
    fields: [galleryItems.mediaAssetId],
    references: [mediaAssets.id],
    relationName: 'galleryItemMedia',
  }),
  finalMediaAsset: one(mediaAssets, {
    fields: [galleryItems.finalMediaAssetId],
    references: [mediaAssets.id],
    relationName: 'galleryItemFinal',
  }),
  releaser: one(users, { fields: [galleryItems.releasedBy], references: [users.id] }),
  comments: many(galleryComments),
}));

export const galleryReviewersRelations = relations(galleryReviewers, ({ one, many }) => ({
  gallery: one(galleries, { fields: [galleryReviewers.galleryId], references: [galleries.id] }),
  user: one(users, { fields: [galleryReviewers.userId], references: [users.id] }),
  suggestions: many(gallerySuggestions),
}));

export const gallerySelectionItemsRelations = relations(gallerySelectionItems, ({ one }) => ({
  gallery: one(galleries, {
    fields: [gallerySelectionItems.galleryId],
    references: [galleries.id],
  }),
  item: one(galleryItems, {
    fields: [gallerySelectionItems.itemId],
    references: [galleryItems.id],
  }),
  addedByReviewer: one(galleryReviewers, {
    fields: [gallerySelectionItems.addedByReviewerId],
    references: [galleryReviewers.id],
  }),
}));

export const gallerySuggestionsRelations = relations(gallerySuggestions, ({ one }) => ({
  gallery: one(galleries, { fields: [gallerySuggestions.galleryId], references: [galleries.id] }),
  item: one(galleryItems, { fields: [gallerySuggestions.itemId], references: [galleryItems.id] }),
  reviewer: one(galleryReviewers, {
    fields: [gallerySuggestions.reviewerId],
    references: [galleryReviewers.id],
  }),
}));

export const galleryCommentsRelations = relations(galleryComments, ({ one }) => ({
  gallery: one(galleries, { fields: [galleryComments.galleryId], references: [galleries.id] }),
  item: one(galleryItems, { fields: [galleryComments.itemId], references: [galleryItems.id] }),
  reviewer: one(galleryReviewers, {
    fields: [galleryComments.reviewerId],
    references: [galleryReviewers.id],
  }),
}));

export const gallerySubmissionsRelations = relations(gallerySubmissions, ({ one }) => ({
  gallery: one(galleries, { fields: [gallerySubmissions.galleryId], references: [galleries.id] }),
  reviewer: one(galleryReviewers, {
    fields: [gallerySubmissions.reviewerId],
    references: [galleryReviewers.id],
  }),
}));

export const galleryEventsRelations = relations(galleryEvents, ({ one }) => ({
  gallery: one(galleries, { fields: [galleryEvents.galleryId], references: [galleries.id] }),
}));

export const galleryDownloadsRelations = relations(galleryDownloads, ({ one }) => ({
  gallery: one(galleries, { fields: [galleryDownloads.galleryId], references: [galleries.id] }),
}));

// ---------------------------------------------------------------------------
// Comercial (ESPEC-FASES-2-4, G.3). Só as relações sem ambiguidade: as referências que apontam
// para o desafio de código (`otp_challenge_id`) e para o link do aceite ficam sem relação (consulte
// pela coluna), porque o par signatário ↔ desafio tem chave nos dois sentidos.

export const commercialSettingsRelations = relations(commercialSettings, ({ one }) => ({
  signer: one(users, { fields: [commercialSettings.signerUserId], references: [users.id] }),
}));

export const serviceCatalogItemsRelations = relations(serviceCatalogItems, ({ one, many }) => ({
  creator: one(users, { fields: [serviceCatalogItems.createdBy], references: [users.id] }),
  quoteItems: many(quoteItems),
}));

export const commercialLeadsRelations = relations(commercialLeads, ({ one, many }) => ({
  owner: one(users, { fields: [commercialLeads.ownerUserId], references: [users.id] }),
  convertedClient: one(clients, {
    fields: [commercialLeads.convertedClientId],
    references: [clients.id],
  }),
  quotes: many(quotes),
  events: many(commercialEvents),
}));

export const quotesRelations = relations(quotes, ({ one, many }) => ({
  client: one(clients, { fields: [quotes.clientId], references: [clients.id] }),
  lead: one(commercialLeads, { fields: [quotes.leadId], references: [commercialLeads.id] }),
  owner: one(users, { fields: [quotes.ownerUserId], references: [users.id] }),
  versions: many(quoteVersions),
  links: many(commercialLinks),
  acceptance: one(quoteAcceptances),
  contracts: many(contracts),
  events: many(commercialEvents),
}));

export const quoteVersionsRelations = relations(quoteVersions, ({ one, many }) => ({
  quote: one(quotes, { fields: [quoteVersions.quoteId], references: [quotes.id] }),
  items: many(quoteItems),
  installments: many(quoteInstallments),
  links: many(commercialLinks),
  otpChallenges: many(commercialOtpChallenges),
}));

export const quoteItemsRelations = relations(quoteItems, ({ one }) => ({
  version: one(quoteVersions, {
    fields: [quoteItems.quoteVersionId],
    references: [quoteVersions.id],
  }),
  catalogItem: one(serviceCatalogItems, {
    fields: [quoteItems.catalogItemId],
    references: [serviceCatalogItems.id],
  }),
}));

export const quoteInstallmentsRelations = relations(quoteInstallments, ({ one }) => ({
  version: one(quoteVersions, {
    fields: [quoteInstallments.quoteVersionId],
    references: [quoteVersions.id],
  }),
}));

export const commercialLinksRelations = relations(commercialLinks, ({ one, many }) => ({
  quote: one(quotes, { fields: [commercialLinks.quoteId], references: [quotes.id] }),
  quoteVersion: one(quoteVersions, {
    fields: [commercialLinks.quoteVersionId],
    references: [quoteVersions.id],
  }),
  contractSigner: one(contractSigners, {
    fields: [commercialLinks.contractSignerId],
    references: [contractSigners.id],
  }),
  otpChallenges: many(commercialOtpChallenges),
}));

export const commercialOtpChallengesRelations = relations(commercialOtpChallenges, ({ one }) => ({
  link: one(commercialLinks, {
    fields: [commercialOtpChallenges.linkId],
    references: [commercialLinks.id],
  }),
  quoteVersion: one(quoteVersions, {
    fields: [commercialOtpChallenges.quoteVersionId],
    references: [quoteVersions.id],
  }),
}));

export const quoteAcceptancesRelations = relations(quoteAcceptances, ({ one }) => ({
  quote: one(quotes, { fields: [quoteAcceptances.quoteId], references: [quotes.id] }),
  version: one(quoteVersions, {
    fields: [quoteAcceptances.quoteVersionId],
    references: [quoteVersions.id],
  }),
}));

export const contractsRelations = relations(contracts, ({ one, many }) => ({
  client: one(clients, { fields: [contracts.clientId], references: [clients.id] }),
  quote: one(quotes, { fields: [contracts.quoteId], references: [quotes.id] }),
  acceptance: one(quoteAcceptances, {
    fields: [contracts.quoteAcceptanceId],
    references: [quoteAcceptances.id],
  }),
  versions: many(contractVersions),
  events: many(commercialEvents),
}));

export const contractVersionsRelations = relations(contractVersions, ({ one, many }) => ({
  contract: one(contracts, { fields: [contractVersions.contractId], references: [contracts.id] }),
  signers: many(contractSigners),
}));

export const contractSignersRelations = relations(contractSigners, ({ one, many }) => ({
  version: one(contractVersions, {
    fields: [contractSigners.contractVersionId],
    references: [contractVersions.id],
  }),
  user: one(users, { fields: [contractSigners.userId], references: [users.id] }),
  links: many(commercialLinks),
}));

export const commercialEventsRelations = relations(commercialEvents, ({ one }) => ({
  quote: one(quotes, { fields: [commercialEvents.quoteId], references: [quotes.id] }),
  contract: one(contracts, { fields: [commercialEvents.contractId], references: [contracts.id] }),
  lead: one(commercialLeads, {
    fields: [commercialEvents.leadId],
    references: [commercialLeads.id],
  }),
}));

// ---------------------------------------------------------------------------
// Financeiro (ESPEC-FASES-2-4, H.3). As relações com cliente, usuário e orçamento são só do lado
// do financeiro (sem `many` em `clients`/`quotes`: consulte pela coluna). `finance_events` não tem
// relação: não tem FK (guarda só ULIDs, para sobreviver à exclusão do cliente).

export const financeAccountsRelations = relations(financeAccounts, ({ one, many }) => ({
  creator: one(users, { fields: [financeAccounts.createdBy], references: [users.id] }),
  payments: many(financePayments),
}));

export const financeCategoriesRelations = relations(financeCategories, ({ many }) => ({
  entries: many(financeEntries),
  recurrences: many(financeRecurrences),
}));

export const financeClientProfilesRelations = relations(financeClientProfiles, ({ one }) => ({
  client: one(clients, { fields: [financeClientProfiles.clientId], references: [clients.id] }),
}));

export const financeRecurrencesRelations = relations(financeRecurrences, ({ one, many }) => ({
  client: one(clients, { fields: [financeRecurrences.clientId], references: [clients.id] }),
  category: one(financeCategories, {
    fields: [financeRecurrences.categoryId],
    references: [financeCategories.id],
  }),
  account: one(financeAccounts, {
    fields: [financeRecurrences.accountId],
    references: [financeAccounts.id],
  }),
  quote: one(quotes, { fields: [financeRecurrences.quoteId], references: [quotes.id] }),
  amounts: many(financeRecurrenceAmounts),
  entries: many(financeEntries),
}));

export const financeRecurrenceAmountsRelations = relations(financeRecurrenceAmounts, ({ one }) => ({
  recurrence: one(financeRecurrences, {
    fields: [financeRecurrenceAmounts.recurrenceId],
    references: [financeRecurrences.id],
  }),
}));

export const financeInvoicesRelations = relations(financeInvoices, ({ one, many }) => ({
  client: one(clients, { fields: [financeInvoices.clientId], references: [clients.id] }),
  entries: many(financeEntries),
  files: many(financeFiles),
}));

export const financeEntriesRelations = relations(financeEntries, ({ one, many }) => ({
  client: one(clients, { fields: [financeEntries.clientId], references: [clients.id] }),
  category: one(financeCategories, {
    fields: [financeEntries.categoryId],
    references: [financeCategories.id],
  }),
  account: one(financeAccounts, {
    fields: [financeEntries.accountId],
    references: [financeAccounts.id],
  }),
  recurrence: one(financeRecurrences, {
    fields: [financeEntries.recurrenceId],
    references: [financeRecurrences.id],
  }),
  quote: one(quotes, { fields: [financeEntries.quoteId], references: [quotes.id] }),
  quoteInstallment: one(quoteInstallments, {
    fields: [financeEntries.quoteInstallmentId],
    references: [quoteInstallments.id],
  }),
  invoice: one(financeInvoices, {
    fields: [financeEntries.invoiceId],
    references: [financeInvoices.id],
  }),
  payments: many(financePayments),
  files: many(financeFiles),
  chargeLinks: many(financeChargeLinks),
  collectionEvents: many(financeCollectionEvents),
  gallery: one(galleries, { fields: [financeEntries.galleryId], references: [galleries.id] }),
  gallerySubmission: one(gallerySubmissions, {
    fields: [financeEntries.gallerySubmissionId],
    references: [gallerySubmissions.id],
  }),
}));

export const financePaymentsRelations = relations(financePayments, ({ one, many }) => ({
  entry: one(financeEntries, {
    fields: [financePayments.entryId],
    references: [financeEntries.id],
  }),
  account: one(financeAccounts, {
    fields: [financePayments.accountId],
    references: [financeAccounts.id],
  }),
  files: many(financeFiles),
}));

export const financeFilesRelations = relations(financeFiles, ({ one }) => ({
  entry: one(financeEntries, { fields: [financeFiles.entryId], references: [financeEntries.id] }),
  invoice: one(financeInvoices, {
    fields: [financeFiles.invoiceId],
    references: [financeInvoices.id],
  }),
  payment: one(financePayments, {
    fields: [financeFiles.paymentId],
    references: [financePayments.id],
  }),
}));

export const financeChargeLinksRelations = relations(financeChargeLinks, ({ one, many }) => ({
  client: one(clients, { fields: [financeChargeLinks.clientId], references: [clients.id] }),
  entry: one(financeEntries, {
    fields: [financeChargeLinks.entryId],
    references: [financeEntries.id],
  }),
  collectionEvents: many(financeCollectionEvents),
}));

export const financeCollectionEventsRelations = relations(financeCollectionEvents, ({ one }) => ({
  entry: one(financeEntries, {
    fields: [financeCollectionEvents.entryId],
    references: [financeEntries.id],
  }),
  chargeLink: one(financeChargeLinks, {
    fields: [financeCollectionEvents.chargeLinkId],
    references: [financeChargeLinks.id],
  }),
}));

// ---------------------------------------------------------------------------
// Fase 5 (ESPEC-FASE-5, trilha F0): pessoas da aprovação, pauta, pedidos de material, conferência
// CFM e termos de imagem.

export const approvalGuestsRelations = relations(approvalGuests, ({ one }) => ({
  client: one(clients, { fields: [approvalGuests.clientId], references: [clients.id] }),
  creator: one(users, { fields: [approvalGuests.createdBy], references: [users.id] }),
  remover: one(users, { fields: [approvalGuests.removedBy], references: [users.id] }),
}));

export const contentIdeasRelations = relations(contentIdeas, ({ one, many }) => ({
  client: one(clients, { fields: [contentIdeas.clientId], references: [clients.id] }),
  campaign: one(campaigns, { fields: [contentIdeas.campaignId], references: [campaigns.id] }),
  brief: one(briefs, { fields: [contentIdeas.briefId], references: [briefs.id] }),
  sender: one(users, { fields: [contentIdeas.sentBy], references: [users.id] }),
  decider: one(users, { fields: [contentIdeas.decidedBy], references: [users.id] }),
  creator: one(users, { fields: [contentIdeas.createdBy], references: [users.id] }),
  posts: many(posts),
  materialRequests: many(materialRequests),
}));

export const materialRequestsRelations = relations(materialRequests, ({ one, many }) => ({
  client: one(clients, { fields: [materialRequests.clientId], references: [clients.id] }),
  contentIdea: one(contentIdeas, {
    fields: [materialRequests.contentIdeaId],
    references: [contentIdeas.id],
  }),
  folder: one(mediaFolders, {
    fields: [materialRequests.folderId],
    references: [mediaFolders.id],
  }),
  sender: one(users, { fields: [materialRequests.sentBy], references: [users.id] }),
  creator: one(users, { fields: [materialRequests.createdBy], references: [users.id] }),
  items: many(materialRequestItems),
}));

export const materialRequestItemsRelations = relations(materialRequestItems, ({ one, many }) => ({
  client: one(clients, { fields: [materialRequestItems.clientId], references: [clients.id] }),
  request: one(materialRequests, {
    fields: [materialRequestItems.requestId],
    references: [materialRequests.id],
  }),
  markedByUser: one(users, { fields: [materialRequestItems.markedBy], references: [users.id] }),
  reviewedByUser: one(users, {
    fields: [materialRequestItems.reviewedBy],
    references: [users.id],
  }),
  mediaAssets: many(mediaAssets),
}));

export const clientComplianceProfilesRelations = relations(clientComplianceProfiles, ({ one }) => ({
  client: one(clients, { fields: [clientComplianceProfiles.clientId], references: [clients.id] }),
  bioChecker: one(users, {
    fields: [clientComplianceProfiles.bioCheckedBy],
    references: [users.id],
  }),
  creator: one(users, { fields: [clientComplianceProfiles.createdBy], references: [users.id] }),
}));

export const postComplianceChecksRelations = relations(postComplianceChecks, ({ one }) => ({
  client: one(clients, { fields: [postComplianceChecks.clientId], references: [clients.id] }),
  post: one(posts, { fields: [postComplianceChecks.postId], references: [posts.id] }),
  confirmer: one(users, { fields: [postComplianceChecks.confirmedBy], references: [users.id] }),
  creator: one(users, { fields: [postComplianceChecks.createdBy], references: [users.id] }),
}));

export const imageConsentsRelations = relations(imageConsents, ({ one, many }) => ({
  client: one(clients, { fields: [imageConsents.clientId], references: [clients.id] }),
  revoker: one(users, { fields: [imageConsents.revokedBy], references: [users.id] }),
  creator: one(users, { fields: [imageConsents.createdBy], references: [users.id] }),
  mediaLinks: many(imageConsentMedia),
  takedowns: many(imageConsentPostTakedowns),
}));

export const imageConsentMediaRelations = relations(imageConsentMedia, ({ one }) => ({
  client: one(clients, { fields: [imageConsentMedia.clientId], references: [clients.id] }),
  consent: one(imageConsents, {
    fields: [imageConsentMedia.imageConsentId],
    references: [imageConsents.id],
  }),
  mediaAsset: one(mediaAssets, {
    fields: [imageConsentMedia.mediaAssetId],
    references: [mediaAssets.id],
  }),
  creator: one(users, { fields: [imageConsentMedia.createdBy], references: [users.id] }),
}));

export const imageConsentPostTakedownsRelations = relations(
  imageConsentPostTakedowns,
  ({ one }) => ({
    client: one(clients, {
      fields: [imageConsentPostTakedowns.clientId],
      references: [clients.id],
    }),
    consent: one(imageConsents, {
      fields: [imageConsentPostTakedowns.imageConsentId],
      references: [imageConsents.id],
    }),
    post: one(posts, { fields: [imageConsentPostTakedowns.postId], references: [posts.id] }),
    acknowledger: one(users, {
      fields: [imageConsentPostTakedowns.acknowledgedBy],
      references: [users.id],
    }),
  }),
);
