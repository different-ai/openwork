CREATE TABLE IF NOT EXISTS `gateway_aws_role_locks` (
	`role_key` varchar(64) NOT NULL,
	CONSTRAINT `gateway_aws_role_locks_role_key` PRIMARY KEY(`role_key`)
);
--> statement-breakpoint
ALTER TABLE `gateway_provider_credentials` ADD `aws_role_key` varchar(64);--> statement-breakpoint
CREATE INDEX `gateway_provider_credentials_kind_aws_role` ON `gateway_provider_credentials` (`kind`,`aws_role_key`);