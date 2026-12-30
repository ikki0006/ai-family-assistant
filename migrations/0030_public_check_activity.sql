CREATE TABLE IF NOT EXISTS public_check_activity (
 family TEXT NOT NULL,
 source TEXT NOT NULL,
 sample TEXT NOT NULL,
 at INTEGER NOT NULL,
 outcome TEXT NOT NULL,
 PRIMARY KEY(family, source, sample)
);
CREATE INDEX IF NOT EXISTS public_check_time ON public_check_activity(family,at);
