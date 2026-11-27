import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import AcEmailNotificationProviderService from "./service"

export default ModuleProvider(Modules.NOTIFICATION, {
  services: [AcEmailNotificationProviderService],
})
