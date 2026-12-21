CREATE TABLE IF NOT EXISTS `automation_owner_calendar` (
	`owner_member_id` varchar(64) NOT NULL,
	`organization_id` varchar(64) NOT NULL,
	`events` mediumtext,
	`checked_at` timestamp(3),
	`read_failed` boolean NOT NULL DEFAULT false,
	`reading_until` timestamp(3),
	CONSTRAINT `automation_owner_calendar_owner_member_id` PRIMARY KEY(`owner_member_id`),
	INDEX `automation_owner_calendar_org` (`organization_id`)
);