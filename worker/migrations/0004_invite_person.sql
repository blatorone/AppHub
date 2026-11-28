-- invites.person is now the admin's "for whom" name (required for new links); earlier notes move there.
UPDATE invites SET person = note WHERE person IS NULL AND note IS NOT NULL;
