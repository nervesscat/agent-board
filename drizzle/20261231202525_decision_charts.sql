CREATE TABLE `project_maps` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`body` text NOT NULL,
	`updated_by` text NOT NULL,
	`updatedAt` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ticket_chart_changes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ticket_id` integer NOT NULL,
	`version` integer NOT NULL,
	`kind` text NOT NULL,
	`by` text NOT NULL,
	`agent` integer NOT NULL,
	`before` text NOT NULL,
	`after` text NOT NULL,
	`undone_at` text,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ticket_chart_changes_version` ON `ticket_chart_changes` (`ticket_id`,`version`);--> statement-breakpoint
CREATE TABLE `ticket_charts` (
	`ticket_id` integer PRIMARY KEY NOT NULL,
	`boxes` text DEFAULT '[]' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`marks` text DEFAULT '{"boxes":{},"removed":[]}' NOT NULL,
	`seen_at` text,
	`screen` integer DEFAULT true NOT NULL,
	`draft_state` text DEFAULT 'none' NOT NULL,
	`draft_reason` text DEFAULT '' NOT NULL,
	`draft_page` text DEFAULT '' NOT NULL,
	`draft_by` text DEFAULT '' NOT NULL,
	`draft_at` text,
	`draft_version` integer DEFAULT 0 NOT NULL,
	`approved_at` text,
	`approved_by` text DEFAULT '' NOT NULL,
	`approved_boxes` text,
	`withdrawn_at` text,
	`asked_for` text DEFAULT '' NOT NULL,
	`asked_by` text DEFAULT '' NOT NULL,
	`asked_at` text,
	`ask_error` text DEFAULT '' NOT NULL,
	`createdAt` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL,
	`updatedAt` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON UPDATE no action ON DELETE cascade
);
