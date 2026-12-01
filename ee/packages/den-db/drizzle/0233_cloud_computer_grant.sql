CREATE TABLE `cloud_computer_grant` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`worker_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`created_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `cloud_computer_grant_id` PRIMARY KEY(`id`),
	CONSTRAINT `cloud_computer_grant_worker_member` UNIQUE(`worker_id`,`member_id`)
);
--> statement-breakpoint
ALTER TABLE `worker` ADD `shared_name` varchar(64);--> statement-breakpoint
ALTER TABLE `worker` ADD CONSTRAINT `worker_org_shared_name` UNIQUE(`org_id`,`shared_name`);--> statement-breakpoint
CREATE INDEX `cloud_computer_grant_organization_member` ON `cloud_computer_grant` (`organization_id`,`member_id`);