import { Module } from "@medusajs/framework/utils"
import AdminAuditModuleService from "./service"

export const ADMIN_AUDIT_MODULE = "admin_audit"

export type { AdminAuditModuleService }

export default Module(ADMIN_AUDIT_MODULE, { service: AdminAuditModuleService })
