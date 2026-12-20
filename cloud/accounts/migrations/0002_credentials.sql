CREATE TABLE credentials (
  username TEXT PRIMARY KEY,
  account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id),
  salt TEXT NOT NULL,
  verifier TEXT NOT NULL
);
