-- The link itself, encrypted (AES-GCM, key from the LINK_KEY secret), so the admin can copy it again
-- while it is open. Cleared once it is used and decided, expired or blocked.
ALTER TABLE invites ADD COLUMN token_enc TEXT;
