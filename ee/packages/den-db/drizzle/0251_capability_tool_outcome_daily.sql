CREATE TABLE `capability_tool_outcome_daily` (
	`id` varchar(64) NOT NULL,
	`bucket_start` timestamp(3) NOT NULL,
	`dimension_key` varchar(64) NOT NULL,
	`kind` varchar(32) NOT NULL,
	`tool_name` varchar(128) NOT NULL,
	`failure_reason` varchar(32),
	`call_count` int NOT NULL DEFAULT 0,
	`error_count` int NOT NULL DEFAULT 0,
	`created_at` timestamp(3) NOT NULL DEFAULT (now()),
	`updated_at` timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
	CONSTRAINT `capability_tool_outcome_daily_id` PRIMARY KEY(`id`),
	CONSTRAINT `capability_tool_outcome_daily_bucket_dimension` UNIQUE(`bucket_start`,`dimension_key`)
);
--> statement-breakpoint
CREATE INDEX `capability_tool_outcome_daily_tool` ON `capability_tool_outcome_daily` (`tool_name`,`bucket_start`);--> statement-breakpoint
CREATE INDEX `capability_tool_outcome_daily_bucket` ON `capability_tool_outcome_daily` (`bucket_start`);