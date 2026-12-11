import { Module } from "@medusajs/framework/utils"
import StoreLaunchModuleService from "./service"
import { STORE_LAUNCH_MODULE } from "./setup"

export { STORE_LAUNCH_MODULE, StoreSetup, storeSetup } from "./setup"
export { StoreLaunchError } from "./errors"
export { evaluateStoreSetup, SETUP_PROBLEMS, type SetupProblem } from "./rules"
export type { StoreLaunchModuleService }

export default Module(STORE_LAUNCH_MODULE, {
  service: StoreLaunchModuleService,
})
