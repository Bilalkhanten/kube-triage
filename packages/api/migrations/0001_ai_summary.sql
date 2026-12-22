-- Optional AI summary of an incident. Null when the feature was off or produced nothing usable.
alter table incidents add column ai_summary jsonb;
