import { model } from "@medusajs/framework/utils"

const RetryRecord = model.define("retry_record", {
  id: model.text().primaryKey(), // hash of who is asking, the endpoint and the key
  fingerprint: model.text(), // hash of the request body
  claim: model.text(), // which attempt owns the row
  claimed_at: model.dateTime(),
  expires_at: model.dateTime().index(),
  status: model.number().nullable(), // null while the first attempt is still running
  content_type: model.text().nullable(),
  body: model.text().nullable(),
})

export default RetryRecord
