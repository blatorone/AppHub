-- Last installation over a link (the IPA was downloaded): shown with the device in the admin.
ALTER TABLE invites ADD COLUMN last_install_at INTEGER;
ALTER TABLE invites ADD COLUMN last_install_build TEXT;
