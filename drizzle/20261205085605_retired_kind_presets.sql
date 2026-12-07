-- The nine default workflows of the kinds without git are retired: they are levels no longer. A project or ticket
-- that named one follows Standard, which for a project is its principal kind's own Standard (the level id is the same).
UPDATE `projects` SET `workflow_preset` = 'standard' WHERE `workflow_preset` IN ('writing', 'music', 'art', 'video', 'research', 'lawyer', 'accountant', 'cybersecurity', 'life');--> statement-breakpoint
UPDATE `tickets` SET `workflow_preset` = 'standard' WHERE `workflow_preset` IN ('writing', 'music', 'art', 'video', 'research', 'lawyer', 'accountant', 'cybersecurity', 'life');
