import { MedusaService } from "@medusajs/framework/utils"
import AdminAudit from "./models/admin-audit"

/** Create and list only; the table refuses UPDATE and DELETE (migration trigger). */
class AdminAuditModuleService extends MedusaService({ AdminAudit }) {}

export default AdminAuditModuleService
