-- hitly-net/hitly#375: distinguish MCP OAuth connection anchors from user
-- ingest keys so delegated rows do not consume the api_keys plan allowance.
ALTER TABLE "project_api_keys" ADD COLUMN "kind" varchar(32) DEFAULT 'user' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_api_keys" ADD CONSTRAINT "project_api_keys_kind_check" CHECK ("kind" in ('user', 'mcp_delegated'));--> statement-breakpoint
CREATE INDEX "project_api_keys_workspace_kind_idx" ON "project_api_keys" USING btree ("workspace_id","kind");--> statement-breakpoint

-- Backfill anchors minted before the kind column (Cloud uses key_mcp_…).
UPDATE "project_api_keys" SET "kind" = 'mcp_delegated' WHERE "id" LIKE 'key_mcp_%';--> statement-breakpoint

-- Separate generous cap for MCP OAuth connections (seed mirrors @hitly/core).
INSERT INTO "tier_limits" ("plan", "limit_key", "value") VALUES
  ('self-hosted', 'mcp_delegated_connections', NULL),
  ('solo', 'mcp_delegated_connections', 50),
  ('pro', 'mcp_delegated_connections', 100),
  ('team', 'mcp_delegated_connections', NULL),
  ('enterprise', 'mcp_delegated_connections', NULL)
ON CONFLICT DO NOTHING;
