export type Parts = {
  /** @preserve */
  "session.webSetup.fileTask": {}
  "session.webSetup.continueOn": { label: string }
  /** @preserve */
  "session.webSetup.useOwn": {}
  /** @preserve */
  "session.webSetup.fileDesktop": {}
  /** @preserve */
  "session.webSetup.fileCloud": {}
  /** @preserve */
  "session.webSetup.fileRefresh": {}
  /** @preserve */
  "session.webSetup.fileSkip": {}
  /** @preserve */
  "session.webSetup.slack": {}
  /** @preserve */
  "session.webSetup.slackReview": {}
  /** @preserve */
  "session.webSetup.slackOpen": {}
  /** @preserve */
  "session.webSetup.slackCheck": {}
  /** @preserve */
  "session.webSetup.slackSkip": {}
  /** @preserve */
  "session.webSetup.slackShare": {}
  /** @preserve */
  "session.webSetup.slackPreview": {}
  /** @preserve */
  "session.webSetup.slackConfirm": {}
  /** @preserve */
  "session.webSetup.slackCancel": {}
  /** @preserve */
  "session.webSetup.host": {}
  /** @preserve */
  "session.webSetup.dialog": {}
  /** @preserve */
  "session.webSetup": { phone: boolean }
  "session.webSetup.texture": {}
  "session.webSetup.starters": {}
  /** @preserve */
  "session.webSetup.welcomeBack": {}
  /** @preserve */
  "session.webSetup.signIn": {}
  /** @preserve */
  "session.webSetup.signUp": {}
  /** @preserve */
  "session.webSetup.addDraft": {}
  /** @preserve */
  "session.webSetup.skipDraft": {}
  "session.webSetup.open": { label: string; invoke: () => void }
  "session.webSetup.hide": { label: string; invoke: () => void }
  "session.webSetup.heading": { label: string }
  "session.webSetup.progress": { completed: number; total: number }
  "session.webSetup.back": { label: string; invoke: () => void }
  "session.webSetup.step": { label: string; done: boolean; expanded: boolean }
  "session.webSetup.chat": { label: string; invoke: () => void }
  "session.webSetup.connect": { label: string; invoke: () => void }
  "session.webSetup.app": { label: string; disabled: boolean }
  "session.webSetup.catalog": { label: string; invoke: () => void }
  "session.webSetup.search": { placeholder: string }
  /** @preserve */
  "session.webSetup.connectReturn": {}
  /** @preserve */
  "session.webSetup.connectAdmin": {}
  /** @preserve */
  "session.webSetup.connectLibrary": {}
  /** @preserve */
  "session.webSetup.connectContinue": {}
  /** @preserve */
  "session.webSetup.connectCheck": {}
  /** @preserve */
  "session.webSetup.connectRetry": {}
  /** @preserve */
  "session.webSetup.connectSkip": {}
  /** @preserve */
  "session.webSetup.addresses": {}
  /** @preserve */
  "session.webSetup.members": {}
  /** @preserve */
  "session.webSetup.billing": {}
  /** @preserve */
  "session.webSetup.invite": {}
  /** @preserve */
  "session.webSetup.confirmInvite": {}
  /** @preserve */
  "session.webSetup.desktopLink": {}
  "session.webSetup.download": { label: string }
  "session.webSetup.copy": { label: string; invoke: () => void }
  "session.webSetup.email": { label: string }
  "session.webSetup.optional": { label: string }
  "session.webSetup.offer": { label: string }
  /** @preserve */
  "session.webSetup.startComputer": {}
  /** @preserve */
  "session.webSetup.start": {}
  /** @preserve */
  "session.webSetup.computerReturn": {}
  /** @preserve */
  "session.webSetup.checkPayment": {}
  /** @preserve */
  "session.webSetup.cancelPayment": {}
  /** @preserve */
  "session.webSetup.retryPayment": {}
  /** @preserve */
  "session.webSetup.dismissPayment": {}
  /** @preserve */
  "session.webSetup.paymentReturn": {}
  /** @preserve */
  "session.webSetup.ownComputer": {}
  /** @preserve */
  "session.webSetup.reviewPayment": {}
  /** @preserve */
  "session.webSetup.keepChatting": {}
  /** @preserve */
  "dashboard.billing.webCheckout": {}
  /** @preserve */
  "dashboard.billing.receiptWorkspace": {}
  /** @preserve */
  "dashboard.billing.receiptPending": {}
  /** @preserve */
  "composer.submitControl": {}
  "session.webSetup.starter": { label: string; invoke: () => void }
  "session.webSetup.draft": { label: string; invoke: () => void }
  "session.webSetup.greeting": { label: string }
  /** @preserve */
  "session.webSetup.account": {}
  /** @preserve */
  "session.webSetup.recovery": {}
  /** @preserve */
  "session.webSetup.invitation": {}
  /** @preserve */
  "session.webSetup.purchase": {}
  /** @preserve */
  "session.webSetup.authorization": {}
  /** @preserve */
  "session.webSetup.review": {}
}
