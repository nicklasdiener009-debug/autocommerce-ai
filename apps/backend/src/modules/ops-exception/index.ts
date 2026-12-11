import { Module } from "@medusajs/framework/utils"
import { EXCEPTION_PORT_KEY } from "../../lib/ops/exception-port"
import OpsExceptionModuleService from "./service"

/** Module key = EXCEPTION_PORT_KEY ("ops_exception", commerce-operations.md 4.6). */
export const OPS_EXCEPTION_MODULE = EXCEPTION_PORT_KEY

export { OpsExceptionError, NOTE_CODES } from "./rules"
export type { OpsExceptionModuleService }

export default Module(OPS_EXCEPTION_MODULE, {
  service: OpsExceptionModuleService,
})
