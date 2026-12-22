CREATE TABLE `personal_agent_slack_channel` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`agent_id` varchar(64) NOT NULL,
	`slack_team_id` varchar(64) NOT NULL,
	`slack_channel_id` varchar(64) NOT NULL,
	`created_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `personal_agent_slack_channel_id` PRIMARY KEY(`id`),
	CONSTRAINT `personal_agent_slack_channel_channel` UNIQUE(`slack_team_id`,`slack_channel_id`)
);
--> statement-breakpoint
CREATE INDEX `personal_agent_slack_channel_agent` ON `personal_agent_slack_channel` (`organization_id`,`agent_id`);