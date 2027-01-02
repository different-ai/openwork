CREATE TABLE IF NOT EXISTS `member_chat_model` (
	`member_id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`provider_id` varchar(128) NOT NULL,
	`model_id` varchar(255) NOT NULL,
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `member_chat_model_member_id` PRIMARY KEY(`member_id`),
	INDEX `member_chat_model_org` (`organization_id`)
);
--> statement-breakpoint
ALTER TABLE `org_default_model` ADD `locked` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `gateway_provider_credentials` ADD `secret_revision` varchar(36),
	ADD `health_problem` enum('key_rejected','out_of_credit','sign_in_required'),
	ADD `health_observed_at` timestamp(3);
