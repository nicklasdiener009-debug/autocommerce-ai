import { Module } from "@medusajs/framework/utils"
import { GOVERNANCE_PORT_KEY } from "../../lib/ops/governance-port"
import GovernanceModuleService from "./service"

/**
 * Module key "governance" (= GOVERNANCE_PORT_KEY): the main service
 * implements GovernancePort, so `resolveGovernance(container)` in the app
 * container finds it once the module is registered in medusa-config.ts.
 */
export const GOVERNANCE_MODULE = GOVERNANCE_PORT_KEY

export { GovernanceError } from "../../lib/governance/errors"
export type { GovernanceModuleService }
export type { GovernanceModuleOptions } from "./service"

export default Module(GOVERNANCE_MODULE, {
  service: GovernanceModuleService,
})
