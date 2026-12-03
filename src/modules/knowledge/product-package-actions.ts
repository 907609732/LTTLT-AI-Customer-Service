import type KnowledgeProductPackage from './components/KnowledgeProductPackage.vue'
import type { createKnowledgeClient } from './manager-service'

type PackageActions = Pick<
  InstanceType<typeof KnowledgeProductPackage>['$props'],
  | 'load'
  | 'history'
  | 'images'
  | 'save'
  | 'publish'
  | 'withdraw'
  | 'rollback'
  | 'estimate'
  | 'start'
  | 'reviewRead'
  | 'reviewSave'
  | 'reviewComplete'
  | 'reviewAutoFill'
  | 'reviewOrganize'
  | 'reviewOrganizeRead'
  | 'reviewOrganizeSave'
  | 'reviewOrganizeApprove'
  | 'reviewOrganizeWithdraw'
>

export function createProductPackageActions(
  service: Pick<
    ReturnType<typeof createKnowledgeClient>,
    'productPackage' | 'productPackageHistory' | 'productPackageImages' | 'pipeline'
  >,
  storeId: string,
  bindingId: string,
): Required<PackageActions> {
  return {
    load: () => service.productPackage({ action: 'read', storeId, bindingId }),
    history: () => service.productPackageHistory(storeId, bindingId),
    images: () => service.productPackageImages(storeId, bindingId),
    save: (input) => service.productPackage({ action: 'save', storeId, draft: input }),
    publish: (draftId, expectedRevision, manualReviewEdits) =>
      service.productPackage({
        action: 'publish',
        storeId,
        bindingId,
        draftId,
        expectedRevision,
        manualReviewEdits,
      }),
    withdraw: (expectedRevision) =>
      service.productPackage({
        action: 'withdraw',
        storeId,
        bindingId,
        expectedRevision,
      }),
    rollback: (versionId, expectedRevision) =>
      service.productPackage({
        action: 'rollback',
        storeId,
        bindingId,
        versionId,
        expectedRevision,
      }),
    estimate: (mode, force, options) =>
      service.pipeline({
        action: 'product-estimate',
        storeId,
        bindingId,
        mode,
        force,
        unlimitedCalls: options.unlimitedCalls,
        autoRetry: options.autoRetry,
        collectQuestions: options.collectQuestions,
      }),
    start: (estimateId) =>
      service.pipeline({
        action: 'product-start',
        storeId,
        bindingId,
        estimateId,
      }),
    reviewRead: (jobId) => service.pipeline({ action: 'product-review-read', storeId, jobId }),
    reviewSave: (jobId, input) =>
      service.pipeline({ action: 'product-review-save', storeId, jobId, ...input }),
    reviewComplete: (jobId, input) =>
      service.pipeline({ action: 'product-review-complete', storeId, jobId, ...input }),
    reviewAutoFill: (jobId, input) =>
      service.pipeline({ action: 'product-review-auto-fill', storeId, jobId, ...input }),
    reviewOrganize: (jobId, input) =>
      service.pipeline({ action: 'product-review-organize', storeId, jobId, ...input }),
    reviewOrganizeRead: (jobId) =>
      service.pipeline({ action: 'product-review-organize-read', storeId, jobId }),
    reviewOrganizeSave: (jobId, input) =>
      service.pipeline({ action: 'product-review-organize-save', storeId, jobId, ...input }),
    reviewOrganizeApprove: (jobId) =>
      service.pipeline({ action: 'product-review-organize-approve', storeId, jobId }),
    reviewOrganizeWithdraw: (jobId) =>
      service.pipeline({ action: 'product-review-organize-withdraw', storeId, jobId }),
  }
}
