ALTER TABLE `mcp_native_subscription` ADD `connection_id` varchar(64);--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `upstream_name` varchar(256);--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `upstream_id` varchar(64);--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `upstream_secret` text;--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `upstream_remote_id` varchar(512);--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `upstream_expires_at` timestamp(3);--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD `scopes` json;--> statement-breakpoint
ALTER TABLE `mcp_native_subscription` ADD CONSTRAINT `mcp_native_subscription_upstream` UNIQUE(`upstream_id`);