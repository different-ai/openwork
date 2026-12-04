CREATE TABLE `member_notification` (
	`id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`title` text NOT NULL,
	`message` text NOT NULL,
	`link` text,
	`level` varchar(16) NOT NULL,
	`source` varchar(16) NOT NULL,
	`dedupe_key` char(64) NOT NULL,
	`deliveries` json NOT NULL,
	`desktop_claimed_at` timestamp(3),
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `member_notification_id` PRIMARY KEY(`id`),
	CONSTRAINT `member_notification_dedupe` UNIQUE(`organization_id`,`member_id`,`dedupe_key`)
);
--> statement-breakpoint
CREATE INDEX `member_notification_inbox` ON `member_notification` (`organization_id`,`member_id`,`created_at`);