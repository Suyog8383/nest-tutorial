ALTER TABLE "dishes" ADD COLUMN "quantity" integer;--> statement-breakpoint
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_quantity_not_negative" CHECK ("quantity" >= 0);