CREATE TABLE IF NOT EXISTS `org_product_checkout` (
	`organization_id` varchar(64) NOT NULL,
	`product` enum('web','inference') NOT NULL,
	`member_id` varchar(64),
	`stripe_customer_id` varchar(255),
	`stripe_session_id` varchar(255),
	`quantity` int,
	`expires_at` timestamp(3),
	`claimed_at` timestamp(3),
	`adjustment_revision` int unsigned NOT NULL DEFAULT 0,
	`lease_owner` varchar(36),
	`lease_until` timestamp(3),
	CONSTRAINT `org_product_checkout_organization_id_product_pk` PRIMARY KEY(`organization_id`,`product`)
);
