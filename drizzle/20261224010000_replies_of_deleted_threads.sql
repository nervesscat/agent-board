-- A comment has no foreign key to its post or review result, so a delete of a ticket or project left its replies and review
-- comments behind (their text stayed readable, their files attached). They go now, with their attachments.
DELETE FROM `comments` WHERE (`parent_type` = 'update' AND `parent_id` NOT IN (SELECT `id` FROM `updates`)) OR (`parent_type` = 'review' AND `parent_id` NOT IN (SELECT `id` FROM `review_results`));
