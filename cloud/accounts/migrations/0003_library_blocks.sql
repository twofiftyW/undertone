-- Account-scoped immutable pieces. Only the manifest at accounts.revision is visible.
CREATE TABLE library_blocks (
  account_id TEXT NOT NULL REFERENCES accounts(id),
  digest TEXT NOT NULL,
  body TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  staged_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, digest)
);
CREATE INDEX library_blocks_staging ON library_blocks(staged_at) WHERE staged_at > 0;
