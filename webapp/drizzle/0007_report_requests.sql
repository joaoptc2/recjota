CREATE TABLE "report_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "report_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"client_id" bigint NOT NULL,
	"period_start" date NOT NULL,
	"requested_by" bigint,
	"send" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_message" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_requests_status_check" CHECK ("report_requests"."status" in ('pending', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "report_requests" ADD CONSTRAINT "report_requests_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_requests" ADD CONSTRAINT "report_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_requests_client_id_period_start_index" ON "report_requests" USING btree ("client_id","period_start");--> statement-breakpoint
CREATE UNIQUE INDEX "report_requests_pending_client_period_unique" ON "report_requests" USING btree ("client_id","period_start") WHERE status = 'pending';--> statement-breakpoint
CREATE INDEX "report_requests_requested_by_index" ON "report_requests" USING btree ("requested_by");