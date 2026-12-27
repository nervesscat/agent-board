-- A comment has no foreign key to its post or review result, so a delete of a ticket or project left its replies and review
-- comments behind (their text stayed readable, their files attached). They go now. Their attachments are not deleted with
-- them: the files are kept as uploads that nothing holds (comment_id cleared), so the hourly upload sweep deletes each file
-- and its row, as it does for any upload no one attached (src/server/unattached.ts).
UPDATE `attachments` SET `comment_id` = NULL WHERE `comment_id` IN (SELECT `id` FROM `comments` WHERE (`parent_type` = 'update' AND `parent_id` NOT IN (SELECT `id` FROM `updates`)) OR (`parent_type` = 'review' AND `parent_id` NOT IN (SELECT `id` FROM `review_results`)));
--> statement-breakpoint
DELETE FROM `comments` WHERE (`parent_type` = 'update' AND `parent_id` NOT IN (SELECT `id` FROM `updates`)) OR (`parent_type` = 'review' AND `parent_id` NOT IN (SELECT `id` FROM `review_results`));
