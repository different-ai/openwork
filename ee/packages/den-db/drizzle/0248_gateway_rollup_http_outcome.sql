ALTER TABLE `gateway_usage_rollups`
  ADD `http_status` smallint,
  ADD `upstream_error_count` bigint;
