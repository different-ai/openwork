CREATE TABLE `org_secret_grant` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`secret_id` varchar(64) NOT NULL,
	`org_wide` boolean NOT NULL DEFAULT false,
	`team_id` varchar(64),
	`member_id` varchar(64),
	`source_key` varchar(32) NOT NULL DEFAULT 'direct',
	`created_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `org_secret_grant_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `org_secret_rule` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`secret_id` varchar(64) NOT NULL,
	`subject_kind` enum('organization','team','member','agent') NOT NULL,
	`subject_id` varchar(64) NOT NULL,
	`rule` enum('allow','ask','block') NOT NULL,
	`updated_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `org_secret_rule_id` PRIMARY KEY(`id`),
	CONSTRAINT `org_secret_rule_unique` UNIQUE(`organization_id`,`secret_id`,`subject_kind`,`subject_id`)
);
--> statement-breakpoint
CREATE TABLE `org_secret` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`name` varchar(64) NOT NULL,
	`description` varchar(280),
	`secret_type` enum('mcp_header','http_header','ssh_key','cli_env') NOT NULL,
	`execution_boundary` enum('cloud_only','desktop_allowed') NOT NULL,
	`target_connection_id` varchar(64),
	`target_host` varchar(255),
	`target_command` varchar(128),
	`header_name` varchar(128),
	`header_prefix` varchar(64),
	`env_name` varchar(64),
	`ssh_public_key` varchar(1024),
	`ssh_fingerprint` varchar(128),
	`key_provider` varchar(32) NOT NULL,
	`wrapped_dek` text NOT NULL,
	`iv` varchar(64) NOT NULL,
	`auth_tag` varchar(64) NOT NULL,
	`ciphertext` text NOT NULL,
	`secret_version` int NOT NULL DEFAULT 1,
	`created_by_member_id` varchar(64) NOT NULL,
	`updated_by_member_id` varchar(64) NOT NULL,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `org_secret_id` PRIMARY KEY(`id`),
	CONSTRAINT `org_secret_organization_name` UNIQUE(`organization_id`,`name`)
);
--> statement-breakpoint
CREATE INDEX `org_secret_grant_secret` ON `org_secret_grant` (`organization_id`,`secret_id`);--> statement-breakpoint
CREATE INDEX `org_secret_grant_team` ON `org_secret_grant` (`organization_id`,`team_id`);--> statement-breakpoint
CREATE INDEX `org_secret_grant_member` ON `org_secret_grant` (`organization_id`,`member_id`);--> statement-breakpoint
CREATE INDEX `org_secret_rule_subject` ON `org_secret_rule` (`organization_id`,`subject_kind`,`subject_id`);--> statement-breakpoint
CREATE INDEX `org_secret_organization_connection` ON `org_secret` (`organization_id`,`target_connection_id`);--> statement-breakpoint
CREATE INDEX `org_secret_organization_host` ON `org_secret` (`organization_id`,`target_host`);