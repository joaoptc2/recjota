/**
 * Os 22 enums de `../app/Support/Enums`, com rótulos em pt-BR e a mesma
 * lógica do PHP. Código puro: pode ser importado por servidor, cliente e
 * schema do banco.
 */
export { AcceptanceChannel } from './acceptance-channel';
export { AccountType } from './account-type';
// Só do webapp (ESPEC-FASE-5, A.7; trilha P1): módulos por usuário e papel na aprovação. O
// `parity.test.ts` só percorre os 22 do Laravel.
export { AppModule } from './app-module';
// Só do webapp (ESPEC-FASE-5, A.7; trilha F0): os enums das frentes A, C, G e D. O `parity.test.ts`
// só percorre os 22 do Laravel.
export { ApprovalLinkAccess } from './approval-link-access';
export { ApprovalLinkScope } from './approval-link-scope';
export { ApprovalRole } from './approval-role';
export { ApprovalStatus } from './approval-status';
export { BillingKind } from './billing-kind';
export { BillingReleasedReason } from './billing-released-reason';
export { BrDocumentKind } from './br-document-kind';
export { BriefStatus } from './brief-status';
export { CalendarEventType } from './calendar-event-type';
export { ClientStatus } from './client-status';
export { CloudProvider } from './cloud-provider';
// Só do webapp (ESPEC-FASES-2-4, G.3.1): os enums do comercial (Fase 3) e o escopo da numeração
// anual compartilhado (A.8). O `parity.test.ts` só percorre os 22 do Laravel.
export { CommercialActorKind } from './commercial-actor-kind';
export { CommercialEventType } from './commercial-event-type';
export { CommercialLinkPurpose } from './commercial-link-purpose';
export { CommercialLinkRevokedReason } from './commercial-link-revoked-reason';
export { CommercialOtpPurpose } from './commercial-otp-purpose';
export { CommercialPdfStatus } from './commercial-pdf-status';
export { ComplianceArea } from './compliance-area';
export { ComplianceCheckStatus } from './compliance-check-status';
export { ComplianceIdentityKind } from './compliance-identity-kind';
export { ConnectionStatus, type TrafficLight } from './connection-status';
export { ConsentChannel } from './consent-channel';
export { ContainerStatusCode } from './container-status-code';
export { ContentIdeaStatus } from './content-idea-status';
export { ContractStatus } from './contract-status';
export { ContractVersionStatus } from './contract-version-status';
export { DecisionChannel } from './decision-channel';
export { type DefinedEnum, defineEnum, type EnumHelpers, type EnumValues } from './define';
export { DocumentSequenceScope } from './document-sequence-scope';
// Só do webapp (ESPEC-FASES-2-4, H.3.1 e H.3.2): os enums do financeiro (Fase 4), em bloco
// próprio. O `parity.test.ts` só percorre os 22 do Laravel.
export { FinanceAccountKind } from './finance-account-kind';
export { FinanceAdjustmentIndex } from './finance-adjustment-index';
export { FinanceCategoryKind } from './finance-category-kind';
export { FinanceChargeChannel } from './finance-charge-channel';
export { FinanceChargeLinkRevokedReason } from './finance-charge-link-revoked-reason';
export { FinanceCollectionKind } from './finance-collection-kind';
export { FinanceCollectionOutcome } from './finance-collection-outcome';
export { FinanceDirection } from './finance-direction';
export { FinanceEntryStatus } from './finance-entry-status';
export { FinanceEventEntity } from './finance-event-entity';
export { FinanceEventSource } from './finance-event-source';
export { FinanceEventType } from './finance-event-type';
export { FinanceFileKind } from './finance-file-kind';
export { FinanceInvoiceStatus } from './finance-invoice-status';
export { FinancePaymentMethod } from './finance-payment-method';
export { FinancePixKeyType } from './finance-pix-key-type';
export { FinanceRecurrenceStatus } from './finance-recurrence-status';
export { FinanceTaxRegime } from './finance-tax-regime';
// Só do webapp (fora dos 22 do Laravel; ESPEC-FASES-2-4, A.1 e F.3.1): o catálogo de permissões
// das áreas novas e os enums das galerias. O `parity.test.ts` só percorre os 22 do Laravel.
export { GalleryClosedReason } from './gallery-closed-reason';
export { GalleryCommentShortcut } from './gallery-comment-shortcut';
export { GalleryDeadlineRule } from './gallery-deadline-rule';
export { GalleryDownloadStatus } from './gallery-download-status';
export { GalleryEventKind } from './gallery-event-kind';
export { GalleryItemKind } from './gallery-item-kind';
export { GalleryMode } from './gallery-mode';
export { GalleryPackageSource } from './gallery-package-source';
export { GalleryProofStatus } from './gallery-proof-status';
export { GalleryReviewerRole } from './gallery-reviewer-role';
export { GalleryStatus } from './gallery-status';
export { GallerySubmissionChannel } from './gallery-submission-channel';
export { IdentificationPlacement } from './identification-placement';
export { ImageSubjectKind } from './image-subject-kind';
export { InstallmentDueKind } from './installment-due-kind';
export { InstallmentKind } from './installment-kind';
export { LeadStatus } from './lead-status';
export { MaterialItemKind } from './material-item-kind';
export { MaterialItemStatus } from './material-item-status';
export { MaterialRequestStatus } from './material-request-status';
export { MediaContainerType } from './media-container-type';
// Só do webapp (não é um dos 22 do Laravel): situação dos derivados da mídia.
export { MediaProcessingStatus } from './media-processing-status';
export { MediaSource } from './media-source';
export { PatientPresence } from './patient-presence';
export { PaymentMethodHint } from './payment-method-hint';
export { Permission } from './permission';
export { PostStatus } from './post-status';
export { PostType } from './post-type';
export { PublishStage } from './publish-stage';
export { QuoteDiscountKind } from './quote-discount-kind';
export { QuoteStatus } from './quote-status';
export { QuoteVersionStatus } from './quote-version-status';
export { ReportedAcceptanceChannel } from './reported-acceptance-channel';
export { RoleName } from './role-name';
export { ServiceUnit } from './service-unit';
export { SignerParty } from './signer-party';
export { SignerStatus } from './signer-status';
export { SocialPlatform } from './social-platform';
export { TaskPriority } from './task-priority';
export { TaskStatus } from './task-status';
export { TokenRefreshOutcome } from './token-refresh-outcome';
export { UserType } from './user-type';
export { WebappPermission } from './webapp-permission';
