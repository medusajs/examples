import { MedusaContainer } from "@medusajs/framework/types"
import { SAFE_RETRY_MODULE } from "../modules/safe-retry"
import type SafeRetryService from "../modules/safe-retry/service"

export default async function forgetOldRetries(container: MedusaContainer) {
  await container.resolve<SafeRetryService>(SAFE_RETRY_MODULE).forgetExpired()
}

export const config = { name: "forget-old-retries", schedule: "17 * * * *" }
