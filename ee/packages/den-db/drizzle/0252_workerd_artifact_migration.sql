ALTER TABLE `mcp_app_storage` ADD `migration_state` enum('pending','copying','releasing','activating','failed','migrated') DEFAULT 'pending' NOT NULL,
	ADD `migration_attempts` int DEFAULT 0 NOT NULL,
	ADD `migration_next_at` timestamp(3),
	ADD `migration_digest` varchar(64),
	ADD `migration_error` varchar(64),
	ADD `migrated_at` timestamp(3);--> statement-breakpoint
CREATE INDEX `mcp_storage_migration_queue` ON `mcp_app_storage` (`migration_state`,`migration_next_at`);