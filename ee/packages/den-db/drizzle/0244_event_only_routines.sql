ALTER TABLE `automation_revision`
  MODIFY COLUMN `schedule_kind` enum('once','daily','weekly','interval','calendar','event') NOT NULL,
  MODIFY COLUMN `timezone` varchar(120) NULL;
