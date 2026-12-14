CREATE TABLE IF NOT EXISTS `cloud_coding_staged_change` (
	`approval_id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`payload` mediumblob NOT NULL,
	`expires_at` timestamp(3) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `cloud_coding_staged_change_approval_id` PRIMARY KEY(`approval_id`),
	INDEX `cloud_coding_staged_change_expires` (`expires_at`)
);
