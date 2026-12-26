-- The figures that stand, as JSON with the candidates sorted by id: the last correction, or else what was typed.
ALTER TABLE submissions ADD COLUMN standing TEXT;
-- Who entered them, when they are a correction. Someone else has to confirm those.
ALTER TABLE submissions ADD COLUMN corrected_by TEXT;
-- The votes cast by the figures that stand, or the nearest to it that the form shows.
ALTER TABLE submissions ADD COLUMN turnout INTEGER;
-- Photos are private until someone has looked at them and says that they show no face and no private detail.
ALTER TABLE submissions ADD COLUMN photos_public INTEGER NOT NULL DEFAULT 0;

UPDATE submissions SET standing = (
  SELECT json_object('votes', json((SELECT json_group_object(key, value) FROM (SELECT key, value FROM json_each(f.figures, '$.votes') ORDER BY key))),
    'valid', f.figures ->> 'valid', 'rejected', f.figures ->> 'rejected', 'cast', f.figures ->> 'cast')
  FROM (SELECT coalesce(counted, json_object('votes', json(votes), 'valid', valid, 'rejected', rejected, 'cast', cast_votes)) AS figures) f
) WHERE votes IS NOT NULL;
UPDATE submissions SET turnout = coalesce(standing ->> 'cast',
  coalesce(standing ->> 'valid', (SELECT sum(value) FROM json_each(standing, '$.votes'))) + coalesce(standing ->> 'rejected', 0)) WHERE standing IS NOT NULL;
UPDATE submissions SET corrected_by = (SELECT user_id FROM decisions WHERE submission_id = submissions.id AND action = 'correct' ORDER BY seq DESC LIMIT 1);
-- Until now a correction counted at once. These wait for someone else, like every correction from here on.
UPDATE submissions SET status = 'waiting', counted = NULL, verified_at = NULL, decisions = decisions + 1 WHERE status = 'verified' AND corrected_by IS NOT NULL;
DELETE FROM snapshots;

DROP TRIGGER submission_decided;
CREATE TRIGGER submission_decided AFTER UPDATE OF status, counted, photos_public ON submissions
BEGIN UPDATE tallies SET revision = revision + 1 WHERE id = new.tally_id; END;
