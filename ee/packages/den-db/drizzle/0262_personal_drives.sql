CREATE TABLE IF NOT EXISTS `drive_approval` (
	`id` varchar(36) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`caller_hash` varchar(64) NOT NULL,
	`path` text NOT NULL,
	`action` varchar(16) NOT NULL,
	`replacing` boolean NOT NULL,
	`request_hash` varchar(64) NOT NULL,
	`size_bytes` bigint NOT NULL,
	`state` varchar(12) NOT NULL,
	`expires_at` timestamp(3) NOT NULL,
	CONSTRAINT `drive_approval_id` PRIMARY KEY(`id`),
	INDEX `drive_approval_owner` (`organization_id`,`member_id`,`expires_at`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `drive_connection` (
	`organization_id` varchar(64) NOT NULL,
	`revision` varchar(36) NOT NULL,
	`enabled` boolean NOT NULL,
	`endpoint` varchar(512) NOT NULL,
	`region` varchar(64) NOT NULL,
	`bucket` varchar(63) NOT NULL,
	`prefix` varchar(160) NOT NULL,
	`path_style` boolean NOT NULL,
	`direct_uploads` boolean NOT NULL,
	`quota_bytes` bigint NOT NULL,
	`access_key_id` text NOT NULL,
	`secret_access_key` text NOT NULL,
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `drive_connection_organization_id` PRIMARY KEY(`organization_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `drive_entry` (
	`id` varchar(36) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`path` text NOT NULL,
	`path_hash` varchar(64) NOT NULL,
	`kind` varchar(16) NOT NULL,
	`state` varchar(12) NOT NULL,
	`sync_token` varchar(36),
	`sync_at` timestamp(3),
	`object_key` text,
	`previous_id` varchar(36),
	`size_bytes` bigint NOT NULL,
	`sha256` varchar(64),
	`title` varchar(255),
	`preview` text,
	`resource_id` varchar(160),
	`expires_at` timestamp(3),
	`updated_at` timestamp(3) NOT NULL,
	CONSTRAINT `drive_entry_id` PRIMARY KEY(`id`),
	INDEX `drive_entry_owner` (`organization_id`,`member_id`,`state`,`path_hash`),
	INDEX `drive_entry_resource` (`organization_id`,`kind`,`resource_id`),
	INDEX `drive_entry_sync` (`sync_at`),
	INDEX `drive_entry_cleanup` (`state`,`expires_at`)
);