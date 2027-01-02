CREATE TABLE IF NOT EXISTS `extension_workspace_notice` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`workspace_id` varchar(36) NOT NULL,
	`version` varchar(36) NOT NULL,
	`refresh_index` boolean NOT NULL DEFAULT false,
	`queued_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `extension_workspace_notice_pk` PRIMARY KEY(`organization_id`,`extension_id`,`workspace_id`),
	INDEX `extension_workspace_queued` (`queued_at`)
);