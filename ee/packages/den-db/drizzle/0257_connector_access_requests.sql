CREATE TABLE IF NOT EXISTS `connector_access_request` (
	`id` varchar(36) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`requester_member_id` varchar(64) NOT NULL,
	`requester_name` varchar(255) NOT NULL,
	`preset_id` varchar(128) NOT NULL,
	`name` varchar(160) NOT NULL,
	`request_key` varchar(64) NOT NULL,
	`status` enum('pending','approved','declined') NOT NULL DEFAULT 'pending',
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`decided_at` timestamp(3),
	`decided_by_member_id` varchar(64),
	CONSTRAINT `connector_access_request_id` PRIMARY KEY(`id`),
	CONSTRAINT `connector_access_request_member_key` UNIQUE(`organization_id`,`requester_member_id`,`request_key`),
	INDEX `connector_access_request_admin_queue` (`organization_id`,`status`,`created_at`)
);