import { Module } from "@medusajs/framework/utils"
import StoreRegistryModuleService from "./service"

/** Registration key of the module (medusa-config, wiring commit). */
export const STORE_REGISTRY_MODULE = "store_registry"

export type { StoreRegistryModuleService }
export type {
  RegistryEntry,
  RegistryActor,
  LocalisationRecord,
  ActivationAllow,
} from "./service"

export default Module(STORE_REGISTRY_MODULE, {
  service: StoreRegistryModuleService,
})
