/**
 * The promises a request is built against, and a person's agreement to them.
 * Nothing is built without that agreement.
 *
 * The shape and how it is shown live in `@bsf/shared`, which the dashboard
 * imports too. Whether a reply agrees is decided once: the conversation's
 * model reads it and calls `record_agreement`, and code records it only after
 * its checks pass (`talk-agree.ts`). The dashboard's Agree button posts
 * `/agree`, which goes through the same checks without a model call.
 */
export { SUMMARY_MARK, SUMMARY_MARK_START, agreeCommand, summaryChanges, summaryComment, summaryOf, summaryText, summaryAgreed, SUMMARY_ON_WORK_ITEM, type Summary } from "@bsf/shared";
