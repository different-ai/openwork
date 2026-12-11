CREATE TABLE IF NOT EXISTS `workbot_differently_connection` (
	`organization_id` varchar(64) NOT NULL,
	`url` varchar(512) NOT NULL,
	`project_id` varchar(128) NOT NULL,
	`template` varchar(128) NOT NULL,
	`port_mode` varchar(16) NOT NULL DEFAULT 'native',
	`contract_commit` varchar(40),
	`encrypted_api_key` text NOT NULL,
	`updated_by_org_member_id` varchar(64),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `workbot_differently_connection_organization_id` PRIMARY KEY(`organization_id`)
);
