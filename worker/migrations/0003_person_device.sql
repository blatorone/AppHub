-- One invitation link belongs to one person: the name of the first registration is bound to it.
-- Users choose the device type (iPhone or iPad); the real model comes from the device itself.
ALTER TABLE invites ADD COLUMN person TEXT;
ALTER TABLE udid_requests ADD COLUMN device_type TEXT;
ALTER TABLE registrations ADD COLUMN device_type TEXT;
