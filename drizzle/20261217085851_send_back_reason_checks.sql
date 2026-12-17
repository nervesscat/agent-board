ALTER TABLE `ticket_send_backs` ADD `relayed_by` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `relayed_text` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `intent_check` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `intent_ref` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `review_check` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `review_ref` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `checks_by` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `ticket_send_backs` ADD `checks_at` text;
--> statement-breakpoint
UPDATE `ticket_send_backs` SET `reason` = 'misread' WHERE `reason` = 'changed-mind';
