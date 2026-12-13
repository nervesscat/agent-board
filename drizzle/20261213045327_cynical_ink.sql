PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_report_settings` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`prompt` text DEFAULT '' NOT NULL,
	`template` text DEFAULT '' NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`cadence` text DEFAULT 'daily' NOT NULL,
	`weekday` integer DEFAULT 5 NOT NULL,
	`shift_start` text DEFAULT '09:00' NOT NULL,
	`shift_end` text DEFAULT '17:00' NOT NULL,
	`workdays` text DEFAULT '[1,2,3,4,5]' NOT NULL,
	`alert_minutes` integer DEFAULT 30 NOT NULL,
	`format` text DEFAULT 'text' NOT NULL,
	`since` text DEFAULT '' NOT NULL,
	`updated_by` text DEFAULT '' NOT NULL,
	`updatedAt` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_report_settings`("project_id", "prompt", "template", "cadence", "weekday", "shift_start", "shift_end", "workdays", "alert_minutes", "format", "since", "updated_by", "updatedAt") SELECT "project_id", "prompt", "template", "cadence", "weekday", "shift_start", "shift_end", "workdays", "alert_minutes", "format", "since", "updated_by", "updatedAt" FROM `report_settings`;--> statement-breakpoint
DROP TABLE `report_settings`;--> statement-breakpoint
ALTER TABLE `__new_report_settings` RENAME TO `report_settings`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
-- Backfill: on/off moves out of the cadence. A row with a schedule is on; a row stored as off stays off,
-- with a daily schedule (the schedule it had before it was turned off was not kept).
UPDATE report_settings SET enabled = 1 WHERE cadence <> 'off';--> statement-breakpoint
UPDATE report_settings SET cadence = 'daily' WHERE cadence = 'off';
