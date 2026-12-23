CREATE TABLE `linear_issue_routing` (
	`id` varchar(24) NOT NULL,
	`team_id` varchar(64) NOT NULL,
	`updated_by` varchar(64) NOT NULL,
	`updated_at` timestamp(3) NOT NULL DEFAULT (now()),
	CONSTRAINT `linear_issue_routing_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `theme` varchar(24);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `linear_issue_id` varchar(64);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `linear_issue_identifier` varchar(32);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `linear_issue_url` varchar(512);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `linear_report_count` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `linear_pending_report_count` int;--> statement-breakpoint
ALTER TABLE `support_triage_thread` ADD `linear_issue_id` varchar(64);--> statement-breakpoint
ALTER TABLE `support_triage_thread` ADD `linear_issue_url` varchar(512);