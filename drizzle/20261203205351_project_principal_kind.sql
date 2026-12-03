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
-- A project with no software kind whose workflow is still the untouched default gets its principal's preset. A preset
-- the human chose is kept (the same id as the default is kept too: it cannot be told from the default).
UPDATE `projects` SET `workflow_preset` = CASE `principal_kind`
	WHEN 'writing' THEN 'content'
	ELSE `principal_kind`
END WHERE `workflow_preset` = 'standard' AND `principal_kind` <> 'software';
