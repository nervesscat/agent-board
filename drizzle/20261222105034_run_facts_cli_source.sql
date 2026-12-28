ALTER TABLE `run_reports` ADD `cli` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `run_reports` ADD `model_source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `run_reports` ADD `effort_source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `run_reports` ADD `cli_source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `cli` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `model_source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `effort_source` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_events` ADD `cli_source` text DEFAULT '' NOT NULL;