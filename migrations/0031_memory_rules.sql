-- A rule exists only for the lifetime of the explicitly confirmed family memory.
CREATE TABLE IF NOT EXISTS memory_rules (
 memory_id TEXT PRIMARY KEY REFERENCES long_term_memories(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('pause','purpose')),
 target TEXT NOT NULL,
 starts TEXT NOT NULL,
 ends TEXT NOT NULL CHECK(ends>=starts),
 label TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_rules_scope ON memory_rules(kind,target,starts,ends);
