ALTER TABLE `member` ADD `sponsor_member_id` varchar(64);--> statement-breakpoint
ALTER TABLE `personal_agent` ADD `member_id` varchar(64);--> statement-breakpoint
ALTER TABLE `personal_agent` ADD CONSTRAINT `personal_agent_member_id` UNIQUE(`member_id`);--> statement-breakpoint
CREATE INDEX `member_sponsor_member_id` ON `member` (`sponsor_member_id`);