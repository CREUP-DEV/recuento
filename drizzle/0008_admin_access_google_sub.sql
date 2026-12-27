ALTER TABLE "admin_access" ADD COLUMN "google_sub" text;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_admin_access_google_sub_unique" ON "admin_access" USING btree ("google_sub");