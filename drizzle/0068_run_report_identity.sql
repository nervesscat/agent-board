ALTER TABLE `run_reports` ADD `run_ref` integer;--> statement-breakpoint
ALTER TABLE `run_reports` ADD `review_cycle` integer;--> statement-breakpoint
ALTER TABLE `run_reports` ADD `unverified` text;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `from_kind` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `to_kind` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `model` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `effort` text DEFAULT '' NOT NULL;