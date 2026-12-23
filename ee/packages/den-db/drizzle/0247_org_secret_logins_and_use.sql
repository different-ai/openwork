CREATE TABLE `org_secret_use` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`secret_id` varchar(64) NOT NULL,
	`secret_name` varchar(64) NOT NULL,
	`secret_type` varchar(32) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`agent_id` varchar(64),
	`surface` enum('cli','desktop','cloud') NOT NULL,
	`target` varchar(255) NOT NULL,
	`outcome` enum('released','approval_required','blocked','not_allowed','wrong_target','wrong_boundary','failed') NOT NULL,
	`approval` varchar(16),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `org_secret_use_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `org_secret` MODIFY COLUMN `secret_type` enum('mcp_header','http_header','ssh_key','cli_env','web_login') NOT NULL;--> statement-breakpoint
ALTER TABLE `org_secret` ADD `login_username` varchar(255);--> statement-breakpoint
CREATE INDEX `org_secret_use_secret` ON `org_secret_use` (`organization_id`,`secret_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `org_secret_use_member` ON `org_secret_use` (`organization_id`,`member_id`,`created_at`);