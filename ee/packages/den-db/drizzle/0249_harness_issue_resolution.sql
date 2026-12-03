ALTER TABLE `harness_feedback_group` ADD `resolved_at` timestamp(3);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `resolved_effective_at` timestamp(3);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `resolved_pull_request` int;--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `resolved_commit` varchar(40);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `came_back_at` timestamp(3);--> statement-breakpoint
ALTER TABLE `harness_feedback_group` ADD `came_back_count` int DEFAULT 0 NOT NULL;