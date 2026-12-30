CREATE TABLE IF NOT EXISTS `extension_workspace_guest` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`workspace_id` varchar(36) NOT NULL,
	`id` varchar(36) NOT NULL,
	`email` varchar(255) NOT NULL,
	`user_id` varchar(64),
	`collection` varchar(48) NOT NULL,
	`release_revision` int unsigned NOT NULL,
	`expires_at` timestamp NOT NULL,
	CONSTRAINT `extension_workspace_guest_id` PRIMARY KEY(`id`),
	INDEX `extension_workspace_guests` (`organization_id`,`extension_id`,`workspace_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `extension_workspace_member` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`workspace_id` varchar(36) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`role` varchar(16) NOT NULL,
	`seen_at` timestamp,
	CONSTRAINT `extension_workspace_member_pk` PRIMARY KEY(`organization_id`,`extension_id`,`workspace_id`,`member_id`),
	INDEX `extension_workspace_by_member` (`organization_id`,`extension_id`,`member_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `extension_workspace` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`workspace_id` varchar(36) NOT NULL,
	`name` varchar(100) NOT NULL,
	`revision` int unsigned NOT NULL,
	`state` json NOT NULL,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `extension_workspace_pk` PRIMARY KEY(`organization_id`,`extension_id`,`workspace_id`)
);