-- Signed builds per app (files in R2). The newest is offered for installation; old ones are pruned.
CREATE TABLE IF NOT EXISTS builds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    app_id TEXT NOT NULL REFERENCES apps(id),
    bundle_id TEXT NOT NULL,
    version TEXT NOT NULL,        -- e.g. 0.1.0
    build TEXT NOT NULL,          -- build number
    r2_key TEXT NOT NULL,
    size INTEGER,
    expires_at INTEGER,           -- end of the provisioning profile
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS builds_app ON builds(app_id, created_at);

-- The operator's iPhone (registered before invitations existed) also gets the AppHub admin app.
INSERT INTO registrations (app_id, udid, name, reason, product, version, device_type, status, decided_at, created_at)
SELECT 'apphub', udid, name, 'first', product, version, 'iphone', 'approved', decided_at, created_at
FROM registrations WHERE invite_id IS NULL AND app_id = 'streamwatch'
  AND NOT EXISTS (SELECT 1 FROM registrations WHERE app_id = 'apphub')
LIMIT 1;

-- Apple device quota, reported by the signing workflow (Apple counts per device family and membership year).
CREATE TABLE IF NOT EXISTS apple_quota (
    family TEXT PRIMARY KEY,      -- iphone | ipad | mac | watch | tv | vision
    used INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
