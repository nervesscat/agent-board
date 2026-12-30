-- Light and Standard now give a high ticket one review round (two and three before). A saved workflow holds only what
-- differs from its preset, so a lower preset number would change it without anyone asking: the number it had is written
-- into each one. That is every workflow of a project's own copied from Light or Standard (its settings and the ones Reset
-- returns to), and Light and Standard themselves where a person changed another of their rounds. The snapshots of the
-- workflow history get the same, so an orchestrator's change can still be reverted, to the numbers it had.
UPDATE `projects` SET `workflow_tweaks` = json_set(`workflow_tweaks`, '$.light.rounds.high', 2)
WHERE json_valid(`workflow_tweaks`)
  AND json_type(`workflow_tweaks`, '$.light.rounds') = 'object'
  AND json_type(`workflow_tweaks`, '$.light.rounds.high') IS NULL
  AND json_extract(`workflow_tweaks`, '$.light.rounds') <> '{}';--> statement-breakpoint
UPDATE `projects` SET `workflow_tweaks` = json_set(`workflow_tweaks`, '$.standard.rounds.high', 3)
WHERE json_valid(`workflow_tweaks`)
  AND json_type(`workflow_tweaks`, '$.standard.rounds') = 'object'
  AND json_type(`workflow_tweaks`, '$.standard.rounds.high') IS NULL
  AND json_extract(`workflow_tweaks`, '$.standard.rounds') <> '{}';--> statement-breakpoint
UPDATE `projects` SET `workflow_custom` = (
	SELECT json_group_array(json(
		CASE
			WHEN `c`.`type` <> 'object' THEN json_quote(`c`.`value`)
			WHEN coalesce(json_extract(`c`.`value`, '$.base'), 'standard') IN ('thorough', 'maximum', 'content') THEN `c`.`value`
			ELSE json_patch(
				json_patch(
					`c`.`value`,
					CASE WHEN json_type(`c`.`value`, '$.tweak') = 'object' AND json_type(`c`.`value`, '$.tweak.rounds.high') IS NULL
						THEN json_object('tweak', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
				),
				CASE WHEN json_type(`c`.`value`, '$.seed') = 'object' AND json_type(`c`.`value`, '$.seed.rounds.high') IS NULL
						THEN json_object('seed', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
			)
		END
	))
	FROM (SELECT `value`, `type` FROM json_each(`projects`.`workflow_custom`, '$') ORDER BY `key`) AS `c`
)
WHERE json_valid(`workflow_custom`) AND json_type(`workflow_custom`, '$') = 'array';--> statement-breakpoint
UPDATE `workflow_changes` SET `old_value` = json_set(`old_value`, '$.workflowTweaks.light.rounds.high', 2)
WHERE json_valid(`old_value`)
  AND json_type(`old_value`, '$.workflowTweaks.light.rounds') = 'object'
  AND json_type(`old_value`, '$.workflowTweaks.light.rounds.high') IS NULL
  AND json_extract(`old_value`, '$.workflowTweaks.light.rounds') <> '{}';--> statement-breakpoint
UPDATE `workflow_changes` SET `old_value` = json_set(`old_value`, '$.workflowTweaks.standard.rounds.high', 3)
WHERE json_valid(`old_value`)
  AND json_type(`old_value`, '$.workflowTweaks.standard.rounds') = 'object'
  AND json_type(`old_value`, '$.workflowTweaks.standard.rounds.high') IS NULL
  AND json_extract(`old_value`, '$.workflowTweaks.standard.rounds') <> '{}';--> statement-breakpoint
UPDATE `workflow_changes` SET `old_value` = json_set(`old_value`, '$.workflowCustom', json((
	SELECT json_group_array(json(
		CASE
			WHEN `c`.`type` <> 'object' THEN json_quote(`c`.`value`)
			WHEN coalesce(json_extract(`c`.`value`, '$.base'), 'standard') IN ('thorough', 'maximum', 'content') THEN `c`.`value`
			ELSE json_patch(
				json_patch(
					`c`.`value`,
					CASE WHEN json_type(`c`.`value`, '$.tweak') = 'object' AND json_type(`c`.`value`, '$.tweak.rounds.high') IS NULL
						THEN json_object('tweak', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
				),
				CASE WHEN json_type(`c`.`value`, '$.seed') = 'object' AND json_type(`c`.`value`, '$.seed.rounds.high') IS NULL
						THEN json_object('seed', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
			)
		END
	))
	FROM (SELECT `value`, `type` FROM json_each(`workflow_changes`.`old_value`, '$.workflowCustom') ORDER BY `key`) AS `c`
)))
WHERE json_valid(`old_value`) AND json_type(`old_value`, '$.workflowCustom') = 'array';--> statement-breakpoint
UPDATE `workflow_changes` SET `new_value` = json_set(`new_value`, '$.workflowTweaks.light.rounds.high', 2)
WHERE json_valid(`new_value`)
  AND json_type(`new_value`, '$.workflowTweaks.light.rounds') = 'object'
  AND json_type(`new_value`, '$.workflowTweaks.light.rounds.high') IS NULL
  AND json_extract(`new_value`, '$.workflowTweaks.light.rounds') <> '{}';--> statement-breakpoint
UPDATE `workflow_changes` SET `new_value` = json_set(`new_value`, '$.workflowTweaks.standard.rounds.high', 3)
WHERE json_valid(`new_value`)
  AND json_type(`new_value`, '$.workflowTweaks.standard.rounds') = 'object'
  AND json_type(`new_value`, '$.workflowTweaks.standard.rounds.high') IS NULL
  AND json_extract(`new_value`, '$.workflowTweaks.standard.rounds') <> '{}';--> statement-breakpoint
UPDATE `workflow_changes` SET `new_value` = json_set(`new_value`, '$.workflowCustom', json((
	SELECT json_group_array(json(
		CASE
			WHEN `c`.`type` <> 'object' THEN json_quote(`c`.`value`)
			WHEN coalesce(json_extract(`c`.`value`, '$.base'), 'standard') IN ('thorough', 'maximum', 'content') THEN `c`.`value`
			ELSE json_patch(
				json_patch(
					`c`.`value`,
					CASE WHEN json_type(`c`.`value`, '$.tweak') = 'object' AND json_type(`c`.`value`, '$.tweak.rounds.high') IS NULL
						THEN json_object('tweak', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
				),
				CASE WHEN json_type(`c`.`value`, '$.seed') = 'object' AND json_type(`c`.`value`, '$.seed.rounds.high') IS NULL
						THEN json_object('seed', json_object('rounds', json_object('high', CASE json_extract(`c`.`value`, '$.base') WHEN 'light' THEN 2 ELSE 3 END)))
						ELSE '{}' END
			)
		END
	))
	FROM (SELECT `value`, `type` FROM json_each(`workflow_changes`.`new_value`, '$.workflowCustom') ORDER BY `key`) AS `c`
)))
WHERE json_valid(`new_value`) AND json_type(`new_value`, '$.workflowCustom') = 'array';
