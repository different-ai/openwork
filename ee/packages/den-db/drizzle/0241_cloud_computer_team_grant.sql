CREATE TABLE `cloud_computer_team_grant` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`worker_id` varchar(64) NOT NULL,
	`team_id` varchar(64) NOT NULL,
	`created_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `cloud_computer_team_grant_id` PRIMARY KEY(`id`),
	CONSTRAINT `cloud_computer_team_grant_worker_team` UNIQUE(`worker_id`,`team_id`)
);
--> statement-breakpoint
CREATE INDEX `cloud_computer_team_grant_organization_team` ON `cloud_computer_team_grant` (`organization_id`,`team_id`);