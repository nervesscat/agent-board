-- A ticket's timeline, send-backs, run reports and workflow changes carry the ticket's project. A repo moved with its
-- tickets left those rows in the project it left, where its delete cascaded to them: each goes to its ticket's project.
UPDATE `ticket_events` SET `project_id` = (SELECT `tickets`.`project_id` FROM `tickets` WHERE `tickets`.`id` = `ticket_events`.`ticket_id`) WHERE `ticket_id` IN (SELECT `id` FROM `tickets`);--> statement-breakpoint
UPDATE `ticket_send_backs` SET `project_id` = (SELECT `tickets`.`project_id` FROM `tickets` WHERE `tickets`.`id` = `ticket_send_backs`.`ticket_id`) WHERE `ticket_id` IN (SELECT `id` FROM `tickets`);--> statement-breakpoint
UPDATE `run_reports` SET `project_id` = (SELECT `tickets`.`project_id` FROM `tickets` WHERE `tickets`.`id` = `run_reports`.`ticket_id`) WHERE `ticket_id` IN (SELECT `id` FROM `tickets`);--> statement-breakpoint
UPDATE `workflow_changes` SET `project_id` = (SELECT `tickets`.`project_id` FROM `tickets` WHERE `tickets`.`id` = `workflow_changes`.`ticket_id`) WHERE `ticket_id` IN (SELECT `id` FROM `tickets`);
