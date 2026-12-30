CREATE TABLE IF NOT EXISTS `extension_workspace_team` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`workspace_id` varchar(36) NOT NULL,
	`team_id` varchar(64) NOT NULL,
	`rules` json NOT NULL,
	CONSTRAINT `extension_workspace_team_pk` PRIMARY KEY(`organization_id`,`extension_id`,`workspace_id`,`team_id`),
	INDEX `extension_workspace_by_team` (`organization_id`,`extension_id`,`team_id`)
);
--> statement-breakpoint
ALTER TABLE `extension_workspace_guest` ADD `application` json;--> statement-breakpoint
ALTER TABLE `extension_workspace_member` ADD `rules` json;