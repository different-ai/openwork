CREATE TABLE `cloud_coding_staged_change` (
	`approval_id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`payload` mediumblob NOT NULL,
	`expires_at` timestamp(3) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `cloud_coding_staged_change_approval_id` PRIMARY KEY(`approval_id`)
);
--> statement-breakpoint
ALTER TABLE `cloud_coding_push_approval` ADD `agent_id` varchar(64);--> statement-breakpoint
ALTER TABLE `cloud_coding_task` ADD `agent_id` varchar(64);--> statement-breakpoint
CREATE INDEX `cloud_coding_staged_change_expires` ON `cloud_coding_staged_change` (`expires_at`);--> statement-breakpoint
CREATE INDEX `cloud_coding_push_approval_agent` ON `cloud_coding_push_approval` (`organization_id`,`org_membership_id`,`agent_id`);