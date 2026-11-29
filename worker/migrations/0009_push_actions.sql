-- Key of each admin-app device for the buttons in a notification (approve/reject without the portal).
ALTER TABLE push_tokens ADD COLUMN key_hash TEXT;
