ALTER TABLE `managed_opencode_config_assignment` ADD `locked` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `managed_opencode_config_delivery` ADD `restored_at` timestamp(3), ADD `restored_count` int DEFAULT 0 NOT NULL;
