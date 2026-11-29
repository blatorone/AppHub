-- Acceptance of the terms in the apps (StreamWatch iOS): one row per app and installation
-- (identifierForVendor). The device is matched by its model when only one approved device has it.
CREATE TABLE IF NOT EXISTS consents (
    app_id TEXT NOT NULL,
    vendor TEXT NOT NULL,
    terms INTEGER NOT NULL,
    accepted_at INTEGER NOT NULL,
    received_at INTEGER NOT NULL,
    version TEXT,
    build TEXT,
    model TEXT,
    system TEXT,
    language TEXT,
    udid TEXT,
    PRIMARY KEY (app_id, vendor)
);
CREATE INDEX IF NOT EXISTS consents_udid ON consents (udid);
