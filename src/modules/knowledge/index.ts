export { default as ShopIntentPanel } from './components/ShopIntentPanel.vue'
export { default as ShopIntentLearnPanel } from './components/ShopIntentLearnPanel.vue'
export { default as ShopTrainingPanel } from './components/ShopTrainingPanel.vue'
export { default as TrainingCorrectModal } from './components/TrainingCorrectModal.vue'
export { default as ShopKbPanel } from './components/ShopKbPanel.vue'
export { default as IntentEditorModal } from './components/IntentEditorModal.vue'
export { default as ExampleDialog } from './components/ExampleDialog.vue'
export { default as ModelSwitchModal } from './components/ModelSwitchModal.vue'
export { platformLearningTransportKey } from './platform-learning'
export type {
  PlatformLearningTransport,
  PlatformLearningSnapshot,
  PlatformLearningStart,
  PlatformLearningTaskRequest,
  PlatformLearningReview,
  PlatformLearningOpenSource,
} from './platform-learning'

export { default as KnowledgeManagerView } from './components/KnowledgeManagerView.vue'
export { openKnowledgeManager, createKnowledgeClient } from './manager-service'
export { useKnowledgeOnboarding } from './onboarding'
export { collectionIssueLabel } from './collection-issue'

export { default as MediaLibrary } from './components/MediaLibrary.vue'

export { default as KnowledgeCatalogTable } from './components/KnowledgeCatalogTable.vue'
export { createSetupFaqDrafts, type SetupFaqFields } from './setup-faq-drafts'
export { default as SetupFaqFieldGroup } from './components/SetupFaqFields.vue'
export { default as SetupAnswerImages } from './components/SetupAnswerImages.vue'

export { default as LearningRateLimitWait } from './components/LearningRateLimitWait.vue'
export { default as KnowledgeThumbnail } from './components/KnowledgeThumbnail.vue'
