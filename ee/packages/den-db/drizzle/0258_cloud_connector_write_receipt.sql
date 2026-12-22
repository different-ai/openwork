CREATE TABLE IF NOT EXISTS `cloud_connector_write_receipt` (
	`organization_id` varchar(64) NOT NULL,
	`member_id` varchar(64) NOT NULL,
	`key_digest` char(64) NOT NULL,
	`approval_digest` char(64) NOT NULL,
	`action_digest` char(64) NOT NULL,
	`claim_id` char(36) NOT NULL,
	`outcome` mediumtext,
	CONSTRAINT `cloud_connector_write_receipt_pk` PRIMARY KEY(`organization_id`,`member_id`,`key_digest`),
	CONSTRAINT `cloud_connector_write_receipt_approval` UNIQUE(`organization_id`,`member_id`,`approval_digest`)
);
