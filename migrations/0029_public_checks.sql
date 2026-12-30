CREATE TABLE IF NOT EXISTS public_checks (
  family TEXT NOT NULL,
  source TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(json_valid(state)),
  PRIMARY KEY (family,source)
);
