CREATE TABLE IF NOT EXISTS `managed_opencode_config_assignment` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`config_id` varchar(64) NOT NULL,
	`scope_key` varchar(64) NOT NULL,
	`team_id` varchar(64),
	`member_id` varchar(64),
	`created_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `managed_opencode_config_assignment_id` PRIMARY KEY(`id`),
	CONSTRAINT `managed_opencode_config_assignment_scope` UNIQUE(`organization_id`,`scope_key`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `managed_opencode_config_delivery` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`config_id` varchar(64) NOT NULL,
	`delivered_hash` char(64) NOT NULL,
	`delivered_version` int NOT NULL,
	`delivered_at` timestamp(3) NOT NULL,
	`applied_hash` char(64),
	`applied_at` timestamp(3),
	CONSTRAINT `managed_opencode_config_delivery_id` PRIMARY KEY(`id`),
	CONSTRAINT `managed_opencode_config_delivery_member` UNIQUE(`organization_id`,`member_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `managed_opencode_config` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`name` varchar(64) NOT NULL,
	`content` json NOT NULL,
	`content_hash` char(64) NOT NULL,
	`size_bytes` int NOT NULL,
	`version` int NOT NULL,
	`created_by_member_id` varchar(64) NOT NULL,
	`updated_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `managed_opencode_config_id` PRIMARY KEY(`id`),
	CONSTRAINT `managed_opencode_config_organization_name` UNIQUE(`organization_id`,`name`)
);
--> statement-breakpoint
CREATE INDEX `managed_opencode_config_assignment_config` ON `managed_opencode_config_assignment` (`config_id`);--> statement-breakpoint
CREATE INDEX `managed_opencode_config_delivery_config` ON `managed_opencode_config_delivery` (`config_id`);