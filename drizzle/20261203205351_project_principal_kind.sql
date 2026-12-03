ALTER TABLE `projects` ADD `principal_kind` text DEFAULT 'software' NOT NULL;--> statement-breakpoint
-- Backfill: the principal is software where software is listed, else the first listed kind in KINDS order.
UPDATE `projects` SET `principal_kind` = CASE
	WHEN `kinds` LIKE '%"software"%' THEN 'software'
	WHEN `kinds` LIKE '%"music"%' THEN 'music'
	WHEN `kinds` LIKE '%"art"%' THEN 'art'
	WHEN `kinds` LIKE '%"writing"%' THEN 'writing'
	WHEN `kinds` LIKE '%"video"%' THEN 'video'
	WHEN `kinds` LIKE '%"research"%' THEN 'research'
	WHEN `kinds` LIKE '%"lawyer"%' THEN 'lawyer'
	WHEN `kinds` LIKE '%"accountant"%' THEN 'accountant'
	WHEN `kinds` LIKE '%"cybersecurity"%' THEN 'cybersecurity'
	WHEN `kinds` LIKE '%"life"%' THEN 'life'
	ELSE 'software'
END;--> statement-breakpoint
-- A project with no software kind whose workflow is still the default Standard gets its principal's preset (a kind's
-- default has the kind's id). A Standard the human chose cannot be told from the untouched one, so it moves too.
UPDATE `projects` SET `workflow_preset` = `principal_kind` WHERE `workflow_preset` = 'standard' AND `principal_kind` <> 'software';
