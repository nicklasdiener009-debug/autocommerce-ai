import { Module } from "@medusajs/framework/utils"
import OrderOpsModuleService from "./service"

export const ORDER_OPS_MODULE = "order_ops"

export type { OrderOpsModuleService }

export default Module(ORDER_OPS_MODULE, {
  service: OrderOpsModuleService,
})
