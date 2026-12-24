-- An uploaded star is private to its job and cannot create a catalog record.
ALTER TABLE jobs ADD COLUMN archive_id INTEGER REFERENCES targets(id);
UPDATE jobs SET archive_id = target_id;
ALTER TABLE jobs DROP COLUMN target_id;
ALTER TABLE jobs RENAME COLUMN archive_id TO target_id;
