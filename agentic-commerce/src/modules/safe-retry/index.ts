import { Module } from "@medusajs/framework/utils"
import SafeRetryService from "./service"

export const SAFE_RETRY_MODULE = "safeRetry"

export default Module(SAFE_RETRY_MODULE, { service: SafeRetryService })
