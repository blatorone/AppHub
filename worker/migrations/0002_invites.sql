-- Apps, invitations and registration requests (approval by the admin, never automatic).

CREATE TABLE IF NOT EXISTS apps (
    id TEXT PRIMARY KEY,          -- e.g. "streamwatch"
    name TEXT NOT NULL,           -- shown to users
    platforms TEXT NOT NULL       -- "ios,android"
);
INSERT OR IGNORE INTO apps (id, name, platforms) VALUES ('streamwatch', 'StreamWatch', 'ios,android');
INSERT OR IGNORE INTO apps (id, name, platforms) VALUES ('apphub', 'AppHub', 'ios');

-- Only the SHA-256 of the invite token is stored; the link is shown once when it is created.
CREATE TABLE IF NOT EXISTS invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    app_id TEXT NOT NULL REFERENCES apps(id),
    note TEXT,                    -- admin's note, e.g. who got the link
    max_devices INTEGER,          -- null = unlimited
    expires_at INTEGER,           -- null = no expiry
    revoked INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);

-- Every registration is a request with the name and reason the user entered.
CREATE TABLE IF NOT EXISTS registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invite_id INTEGER REFERENCES invites(id),
    app_id TEXT NOT NULL REFERENCES apps(id),
    udid TEXT NOT NULL,
    name TEXT NOT NULL,
    reason TEXT NOT NULL,         -- first | change | additional | again | other
    reason_text TEXT,
    product TEXT,
    version TEXT,
    status TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
    decided_at INTEGER,
    decision_note TEXT,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS registrations_status ON registrations(status, created_at);

-- The profile download carries name, reason and invite until the device answers.
ALTER TABLE udid_requests ADD COLUMN invite_id INTEGER;
ALTER TABLE udid_requests ADD COLUMN name TEXT;
ALTER TABLE udid_requests ADD COLUMN reason TEXT;
ALTER TABLE udid_requests ADD COLUMN reason_text TEXT;

-- Admin login: failed attempts per client, for a short lockout.
CREATE TABLE IF NOT EXISTS login_attempts (
    client TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    last_at INTEGER NOT NULL
);

-- The operator's own iPhone registered on 28.11.2026 before invitations existed.
INSERT INTO registrations (app_id, udid, name, reason, product, version, status, decided_at, created_at)
SELECT 'streamwatch', udid, 'Betreiber', 'first', product, version, 'approved', registered_at, registered_at
FROM devices WHERE NOT EXISTS (SELECT 1 FROM registrations);
UPDATE devices SET name = 'Betreiber' WHERE name IS NULL;
