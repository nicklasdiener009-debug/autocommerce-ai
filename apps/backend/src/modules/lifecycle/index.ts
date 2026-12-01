import { Module } from "@medusajs/framework/utils"
import LifecycleModuleService from "./service"

export const LIFECYCLE_MODULE = "lifecycle"

export { LifecycleError } from "./errors"
export {
  LIFECYCLE_STATES,
  type Actor,
  type LifecycleState,
} from "./rules"
export type { LifecycleModuleService }

export default Module(LIFECYCLE_MODULE, {
  service: LifecycleModuleService,
})
