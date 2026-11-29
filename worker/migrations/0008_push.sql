-- Device tokens of the AppHub admin app for push notifications (new requests).
CREATE TABLE IF NOT EXISTS push_tokens (
    token TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
);
