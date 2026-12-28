CREATE TABLE IF NOT EXISTS `organization_extensions` (
	`organization_id` varchar(64) NOT NULL,
	`revision` int unsigned NOT NULL,
	`extensions` json NOT NULL,
	`updated_by` varchar(64) NOT NULL,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `organization_extensions_organization_id` PRIMARY KEY(`organization_id`)
);
