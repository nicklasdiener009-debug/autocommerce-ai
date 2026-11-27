import { Module } from "@medusajs/framework/utils"
import AcNotificationsModuleService from "./service"

export const AC_NOTIFICATIONS_MODULE = "ac_notifications"

export default Module(AC_NOTIFICATIONS_MODULE, {
  service: AcNotificationsModuleService,
})
