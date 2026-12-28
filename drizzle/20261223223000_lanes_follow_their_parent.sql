-- A lane is of its parent's project. A repo moved with a lane but not its parent (or with a parent but not its lanes)
-- left the link: such a lane is top-level in the project it is in, as a lane whose parent is deleted is.
UPDATE `tickets` SET `parent_id` = NULL, `rank` = NULL WHERE `parent_id` IS NOT NULL AND `project_id` <> (SELECT `p`.`project_id` FROM `tickets` AS `p` WHERE `p`.`id` = `tickets`.`parent_id`);
