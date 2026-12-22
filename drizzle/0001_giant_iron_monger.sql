ALTER TABLE "orders" ADD COLUMN "address_detail" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "lat" double precision;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "lng" double precision;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "place_id" text;