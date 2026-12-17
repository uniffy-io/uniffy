-- Initialize PostgreSQL extensions for UNIFFY
-- Enable uuid-ossp for UUID generation functions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
COMMENT ON EXTENSION "uuid-ossp" IS 'UUID generation functions';
-- Per query timing, read through the pg_stat_statements view. Needs the
-- library in shared_preload_libraries, which the compose command sets.
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
