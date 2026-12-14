CREATE TABLE IF NOT EXISTS `listener_delivery` (
	`id` varchar(64) NOT NULL,
	`listener_id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`dedupe_key` char(64) NOT NULL,
	`event_name` varchar(160) NOT NULL,
	`payload` mediumtext,
	`status` varchar(16) NOT NULL DEFAULT 'pending',
	`attempts` int NOT NULL DEFAULT 0,
	`available_at` timestamp(3) NOT NULL DEFAULT (now()),
	`run_key` varchar(255) NOT NULL,
	`run_id` varchar(64),
	`error` varchar(255),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `listener_delivery_id` PRIMARY KEY(`id`),
	CONSTRAINT `listener_delivery_dedupe` UNIQUE(`listener_id`,`dedupe_key`),
	CONSTRAINT `listener_delivery_run_key` UNIQUE(`run_key`),
	KEY `listener_delivery_queue` (`status`,`available_at`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `listener` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`owner_member_id` varchar(64) NOT NULL,
	`name` varchar(64) NOT NULL,
	`provider` varchar(16) NOT NULL,
	`event_name` varchar(128) NOT NULL,
	`filter` json,
	`automation_id` varchar(64) NOT NULL,
	`secret` text,
	`last_event_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `listener_id` PRIMARY KEY(`id`),
	CONSTRAINT `listener_owner_name` UNIQUE(`organization_id`,`owner_member_id`,`name`),
	KEY `listener_automation` (`automation_id`)
);
