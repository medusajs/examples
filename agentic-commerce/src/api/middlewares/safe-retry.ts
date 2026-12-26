import { createHash } from "crypto"
import { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SAFE_RETRY_MODULE } from "../../modules/safe-retry"
import type SafeRetryService from "../../modules/safe-retry/service"

type Options = {
  /** Refuse a POST that has no key, as ACP asks. Off: a request without a key runs as before. */
  required?: boolean
  /** How long an answer can be asked for again. ACP asks for at least 24 hours. */
  keepSeconds?: number
  /** After this long without an answer the first attempt counts as dead, and the same key runs again. */
  leaseSeconds?: number
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex")

// Key order doesn't matter, array order does, and null is not the same as a missing field.
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`
  }
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

// Answers that mean "try again": keeping them would hand the same failure back for a day.
const temporary = (status: number) => status >= 500 || [408, 409, 425, 429].includes(status)

/** The same POST with the same Idempotency-Key runs once. Every repeat gets the first answer back. */
export function safeRetry({ required = false, keepSeconds = 86_400, leaseSeconds = 300 }: Options = {}) {
  return async (req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) => {
    if (req.method !== "POST") {
      return next()
    }
    const refuse = (status: number, code: string, message: string) =>
      res.status(status).json({ type: "invalid_request", code, message })

    const key = req.get("idempotency-key")
    if (!key) {
      return required
        ? refuse(400, "idempotency_key_required", "Idempotency-Key header is required on all POST requests")
        : next()
    }
    res.set("Idempotency-Key", key)
    if (key.length > 255) {
      return refuse(400, "invalid_idempotency_key", "Idempotency-Key can have at most 255 characters")
    }

    const [path, query = ""] = req.originalUrl.split("?")
    const who = [
      req.get("authorization") ?? "",
      req.get("x-publishable-api-key") ?? "",
      (req as any).auth_context?.actor_id ?? "",
    ]
    const id = hash(JSON.stringify([who, path.replace(/\/+$/, ""), key]))
    const fingerprint = hash(`${query}\n${canonical(req.body ?? {})}`)
    const records = req.scope.resolve<SafeRetryService>(SAFE_RETRY_MODULE)
    const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER)

    let result: Awaited<ReturnType<SafeRetryService["claim"]>>
    try {
      result = await records.claim({ id, fingerprint, leaseSeconds, keepSeconds })
    } catch (error) {
      return next(error)
    }

    if (result.state === "different_body") {
      return refuse(422, "idempotency_conflict", "Idempotency-Key has already been used with a different request body")
    }
    if (result.state === "running") {
      res.set("Retry-After", "1")
      return refuse(409, "idempotency_in_flight", "A request with this Idempotency-Key is currently being processed")
    }
    if (result.state === "done") {
      res.set("Idempotent-Replayed", "true")
      res.set("Content-Type", result.content_type ?? "application/json; charset=utf-8")
      return res.status(result.status).send(result.body)
    }

    // This attempt runs the request. Its answer is saved before it is sent, so it survives a caller that hung up.
    const { claim } = result
    let settled = false
    const send = res.send.bind(res)
    res.send = ((body: unknown) => {
      if (settled || typeof body !== "string") {
        return send(body) // res.send(object) comes back here as a string
      }
      settled = true
      const status = res.statusCode
      const saved = temporary(status)
        ? records.release(id, claim)
        : records.finish(id, claim, { status, content_type: res.get("Content-Type") ?? null, body })
      saved
        .catch((error) => logger.error(`safe-retry could not save the answer: ${(error as Error).message}`))
        .finally(() => send(body))
      return res
    }) as typeof res.send
    res.on("finish", () => {
      if (!settled) {
        settled = true // a stream or an empty answer: nothing to replay
        records.release(id, claim).catch(() => undefined)
      }
    })
    next()
  }
}
