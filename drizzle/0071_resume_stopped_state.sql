-- Adds the 'stopped' state to ticket_resumes: the session read when a decision card is posted, saved for the
-- answer. SQLite cannot change a CHECK, so the table is rebuilt with its rows copied; nothing refers to
-- ticket_resumes, so no foreign-key switch is needed.
CREATE TABLE `__new_ticket_resumes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ticket_id` integer NOT NULL,
	`post_id` integer,
	`trigger` text NOT NULL,
	`state` text NOT NULL,
	`pid` integer,
	`pid_identity` text,
	`command` text DEFAULT '' NOT NULL,
	`template` text DEFAULT '' NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`effort` text DEFAULT '' NOT NULL,
	`choice` text DEFAULT '' NOT NULL,
	`session` text DEFAULT '' NOT NULL,
	`exit_code` integer,
	`reason` text DEFAULT '' NOT NULL,
	`log_path` text DEFAULT '' NOT NULL,
	`createdAt` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`started_at` text,
	`ended_at` text,
	FOREIGN KEY (`ticket_id`) REFERENCES `tickets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`post_id`) REFERENCES `updates`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "ticket_resumes_state" CHECK("__new_ticket_resumes"."state" IN ('queued', 'running', 'succeeded', 'failed', 'skipped', 'stopped'))
);
--> statement-breakpoint
INSERT INTO `__new_ticket_resumes`("id", "ticket_id", "post_id", "trigger", "state", "pid", "pid_identity", "command", "template", "model", "effort", "choice", "session", "exit_code", "reason", "log_path", "createdAt", "started_at", "ended_at") SELECT "id", "ticket_id", "post_id", "trigger", "state", "pid", "pid_identity", "command", "template", "model", "effort", "choice", "session", "exit_code", "reason", "log_path", "createdAt", "started_at", "ended_at" FROM `ticket_resumes`;--> statement-breakpoint
DROP TABLE `ticket_resumes`;--> statement-breakpoint
ALTER TABLE `__new_ticket_resumes` RENAME TO `ticket_resumes`;--> statement-breakpoint
CREATE INDEX `ticket_resumes_ticket` ON `ticket_resumes` (`ticket_id`);