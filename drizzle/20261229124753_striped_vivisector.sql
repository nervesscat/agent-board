ALTER TABLE `agents` ADD `character` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Every agent there already gets its own: the first of its project the first character, the next the second.
UPDATE `agents` SET `character` = CASE (SELECT count(*) FROM `agents` AS `earlier` WHERE `earlier`.`project_id` = `agents`.`project_id` AND `earlier`.`id` < `agents`.`id`) % 20
  WHEN 0 THEN 'die'
  WHEN 1 THEN 'ball'
  WHEN 2 THEN 'pawn'
  WHEN 3 THEN 'star'
  WHEN 4 THEN 'tree'
  WHEN 5 THEN 'rocket'
  WHEN 6 THEN 'ring'
  WHEN 7 THEN 'cat'
  WHEN 8 THEN 'cloud'
  WHEN 9 THEN 'cone'
  WHEN 10 THEN 'puzzle'
  WHEN 11 THEN 'heart'
  WHEN 12 THEN 'house'
  WHEN 13 THEN 'mushroom'
  WHEN 14 THEN 'car'
  WHEN 15 THEN 'mug'
  WHEN 16 THEN 'fish'
  WHEN 17 THEN 'flower'
  WHEN 18 THEN 'top'
  WHEN 19 THEN 'rook'
END;
