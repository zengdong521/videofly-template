-- Additive upgrade for existing databases. Never run the initial schema over a live store.
BEGIN;
CREATE TABLE IF NOT EXISTS generation_wallets (
  user_id text PRIMARY KEY,
  customer_id text NOT NULL UNIQUE,
  account_id text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS generation_charges (
  video_uuid text PRIMARY KEY,
  account_id text NOT NULL,
  moderation_id text NOT NULL UNIQUE,
  debit_id text UNIQUE,
  reversal_id text UNIQUE,
  state text NOT NULL,
  updated_at timestamp NOT NULL DEFAULT now()
);
COMMIT;
