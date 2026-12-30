CREATE TABLE IF NOT EXISTS `extension_installations` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`revision` int unsigned NOT NULL,
	`digest` varchar(64),
	`audience` json,
	`audience_revision` int unsigned NOT NULL DEFAULT 1,
	`manifest` json,
	`client` json,
	`updated_by` varchar(64) NOT NULL,
	`updated_at` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `extension_installations_organization_id_extension_id_pk` PRIMARY KEY(`organization_id`,`extension_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `extension_write_reservations` (
	`organization_id` varchar(64) NOT NULL,
	`extension_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`request_hash` varchar(64) NOT NULL,
	`revision` int unsigned NOT NULL,
	`digest` varchar(64) NOT NULL,
	`action` varchar(112) NOT NULL,
	`reserved_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `extension_write_request_pk` PRIMARY KEY(`organization_id`,`extension_id`,`member_id`,`request_hash`)
);
