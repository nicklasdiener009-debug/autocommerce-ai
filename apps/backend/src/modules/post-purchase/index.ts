import { Module } from "@medusajs/framework/utils"
import PostPurchaseModuleService from "./service"

/** Risk assessments, returns and refund requests (commerce-operations.md 4.8). */
export const POST_PURCHASE_MODULE = "post_purchase"

export type { PostPurchaseModuleService }
export type {
  Actor,
  PaymentFacts,
  RefundRow,
  ReturnRow,
  RiskRow,
  TransitionRow,
  OutcomeRecord,
} from "./service"

export default Module(POST_PURCHASE_MODULE, {
  service: PostPurchaseModuleService,
})
