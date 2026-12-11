import { Module } from "@medusajs/framework/utils"
import PrivacyRequestModuleService from "./service"

export const PRIVACY_REQUEST_MODULE = "privacy_request"

export { PrivacyRequestError } from "./rules"
export type { PrivacyRequestModuleService }

export default Module(PRIVACY_REQUEST_MODULE, {
  service: PrivacyRequestModuleService,
})
