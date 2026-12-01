import { Module } from "@medusajs/framework/utils"
import ProductResearchModuleService from "./service"

export const PRODUCT_RESEARCH_MODULE = "product_research"

export default Module(PRODUCT_RESEARCH_MODULE, {
  service: ProductResearchModuleService,
})
