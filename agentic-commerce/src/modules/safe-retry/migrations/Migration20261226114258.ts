import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261226114258 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table if not exists "retry_record" ("id" text not null, "fingerprint" text not null, "claim" text not null, "claimed_at" timestamptz not null, "expires_at" timestamptz not null, "status" integer null, "content_type" text null, "body" text null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "retry_record_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_retry_record_expires_at" ON "retry_record" ("expires_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_retry_record_deleted_at" ON "retry_record" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "retry_record" cascade;`);
  }

}
