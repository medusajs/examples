import { EventEmitter } from "events"
import { safeRetry } from "../safe-retry"

type Row = { fingerprint: string; claim: string; status: number | null; content_type: string | null; body: string | null }

/** The service without its database: same answers, kept in a Map. */
const fakeRecords = () => {
  const rows = new Map<string, Row>()
  let n = 0
  return {
    rows,
    async claim({ id, fingerprint }: { id: string; fingerprint: string }) {
      const row = rows.get(id)
      if (!row) {
        const claim = `claim_${++n}`
        rows.set(id, { fingerprint, claim, status: null, content_type: null, body: null })
        return { state: "mine", claim }
      }
      if (row.fingerprint !== fingerprint) {
        return { state: "different_body" }
      }
      return row.status === null ? { state: "running" } : { state: "done", ...row }
    },
    async finish(id: string, _claim: string, answer: Partial<Row>) {
      Object.assign(rows.get(id)!, answer)
    },
    async release(id: string) {
      rows.delete(id)
    },
  }
}

const setup = (options?: Parameters<typeof safeRetry>[0]) => {
  const records = fakeRecords()
  const middleware = safeRetry(options)
  let runs = 0

  /** Sends one request; `handler` answers it unless the middleware does. */
  const call = async (
    body: unknown,
    headers: Record<string, string> = {},
    handler: (res: any) => void = (res) => res.json({ run: runs }),
    { method = "POST", url = "/checkout_sessions" } = {}
  ) => {
    const sent: { status?: number; body?: any; headers: Record<string, string> } = { headers: {} }
    const res: any = new EventEmitter()
    res.statusCode = 200
    res.set = (k: string, v: string) => ((sent.headers[k.toLowerCase()] = v), res)
    res.get = (k: string) => sent.headers[k.toLowerCase()]
    res.status = (s: number) => ((res.statusCode = s), res)
    res.send = (b: string) => {
      sent.status = res.statusCode
      sent.body = JSON.parse(b)
      res.emit("finish")
      return res
    }
    res.json = (o: unknown) => res.send(JSON.stringify(o))
    const req: any = {
      method, body, originalUrl: url,
      get: (k: string) => headers[k.toLowerCase()],
      scope: { resolve: (name: string) => (name === "safeRetry" ? records : { error: () => undefined }) },
    }
    await middleware(req, res, () => {
      runs++
      handler(res)
    })
    await new Promise(setImmediate)
    return sent
  }
  return { call, records, runs: () => runs }
}

describe("safeRetry", () => {
  const key = { "idempotency-key": "idp_123" }

  it("runs a repeated request once and returns the first answer", async () => {
    const { call, runs } = setup()
    const first = await call({ a: 1, b: [1, 2] }, key)
    const second = await call({ b: [1, 2], a: 1 }, key)

    expect(runs()).toBe(1)
    expect(second.body).toEqual(first.body)
    expect(first.headers["idempotent-replayed"]).toBeUndefined()
    expect(second.headers["idempotent-replayed"]).toBe("true")
  })

  it.each([
    ["another value", { a: 2 }],
    ["null instead of a missing field", { a: 1, b: null }],
  ])("refuses the same key with %s", async (_, other) => {
    const { call, runs } = setup()
    await call({ a: 1 }, key)
    const second = await call(other, key)

    expect(second.status).toBe(422)
    expect(second.body).toMatchObject({ type: "invalid_request", code: "idempotency_conflict" })
    expect(runs()).toBe(1)
  })

  it("asks the caller to wait while the first request is running", async () => {
    const { call, runs } = setup()
    await call({ a: 1 }, key, () => undefined)
    const second = await call({ a: 1 }, key)

    expect(second.status).toBe(409)
    expect(second.body.code).toBe("idempotency_in_flight")
    expect(second.headers["retry-after"]).toBe("1")
    expect(runs()).toBe(1)
  })

  it.each([500, 503, 409, 429])("lets the key run again after a %i", async (status) => {
    const { call, runs } = setup()
    await call({ a: 1 }, key, (res) => res.status(status).json({}))
    const second = await call({ a: 1 }, key)

    expect(second.status).toBe(200)
    expect(runs()).toBe(2)
  })

  it("repeats a refusal with its status", async () => {
    const { call, runs } = setup()
    await call({ a: 1 }, key, (res) => res.status(400).json({ message: "no such variant" }))
    const second = await call({ a: 1 }, key)

    expect(second).toMatchObject({ status: 400, body: { message: "no such variant" } })
    expect(runs()).toBe(1)
  })

  it("requires a key only when told to", async () => {
    const strict = setup({ required: true })
    const loose = setup()

    expect((await strict.call({ a: 1 })).body.code).toBe("idempotency_key_required")
    expect(strict.runs()).toBe(0)
    await loose.call({ a: 1 })
    await loose.call({ a: 1 })
    expect(loose.runs()).toBe(2)
  })

  it("keeps callers and endpoints apart", async () => {
    const { call, runs } = setup()
    await call({ a: 1 }, { ...key, authorization: "Bearer one" })
    await call({ a: 1 }, { ...key, authorization: "Bearer two" })
    await call({ a: 1 }, { ...key, authorization: "Bearer one" }, undefined, { url: "/checkout_sessions/cart_1" })

    expect(runs()).toBe(3)
  })

  it("leaves other methods alone", async () => {
    const { call, records, runs } = setup({ required: true })
    await call({}, {}, undefined, { method: "GET" })

    expect(runs()).toBe(1)
    expect(records.rows.size).toBe(0)
  })
})
