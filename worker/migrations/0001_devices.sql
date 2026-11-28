-- Device registration (Profile Service). A challenge is created when the profile is downloaded and
-- used once when the device answers; devices hold the minimum needed for ad-hoc signing.
CREATE TABLE IF NOT EXISTS udid_requests (
    challenge TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    udid TEXT
);

CREATE TABLE IF NOT EXISTS devices (
    udid TEXT PRIMARY KEY,
    product TEXT,
    version TEXT,
    name TEXT,
    registered_at INTEGER NOT NULL,
    apple_registered INTEGER NOT NULL DEFAULT 0
);
