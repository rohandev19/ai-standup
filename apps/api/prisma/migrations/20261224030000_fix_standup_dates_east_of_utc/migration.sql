-- Older versions saved standups one day early in every time zone east of UTC:
-- a Monday in Jakarta was stored as Sunday. The code now saves the right day, and
-- this moves the rows that were written before.
--
-- A standup only moves when its date is exactly one day before the local day on which
-- it was sent. Correct rows never move, and running this again changes nothing.
DO $$
DECLARE
  d DATE;
BEGIN
  -- Blocks writes, not reads, until all dates agree again.
  LOCK TABLE "StandupEntry", "AiSummary", "WeeklyDigest" IN SHARE ROW EXCLUSIVE MODE;

  CREATE TEMP TABLE early ON COMMIT DROP AS
  SELECT s.id, s."workspaceId", s."userId", s.status, s."standupDate" AS day, z.name AS tz
  FROM "StandupEntry" s
  JOIN "Workspace" w ON w.id = s."workspaceId"
  JOIN pg_timezone_names z ON lower(z.name) = lower(w.timezone)
  CROSS JOIN LATERAL (
    SELECT s."submittedAt" AT TIME ZONE 'UTC' AT TIME ZONE z.name AS local_time
  ) sent
  WHERE s."standupDate" = sent.local_time::date - 1
    -- The new scheduler closes windows ending after 23:55 at midnight, for the day before.
    AND NOT (s.status = 'MISSED' AND sent.local_time::time < '00:05');
  CREATE INDEX ON early (day);

  CREATE TEMP TABLE early_day ON COMMIT DROP AS
  SELECT DISTINCT day, "workspaceId", tz FROM early;

  -- Newest day first, so the day a row moves to has already been cleared.
  -- A row stays where it is when that day is still taken.
  FOR d IN SELECT DISTINCT day FROM early_day ORDER BY day DESC LOOP
    -- Two rows for one member and one day: the automatic MISSED row, which has no text, goes.
    DELETE FROM "StandupEntry" x
    USING early e, "StandupEntry" o
    WHERE e.day = d
      AND o."workspaceId" = e."workspaceId" AND o."userId" = e."userId" AND o."standupDate" = d + 1
      AND x.id = CASE WHEN o.status = 'MISSED' THEN o.id WHEN e.status = 'MISSED' THEN e.id END;

    UPDATE "StandupEntry" s
    SET "standupDate" = d + 1
    FROM early e
    WHERE e.day = d
      AND s.id = e.id
      AND NOT EXISTS (
        SELECT 1 FROM "StandupEntry" o
        WHERE o."workspaceId" = s."workspaceId" AND o."userId" = s."userId" AND o."standupDate" = d + 1
      );

    -- A summary moves with the standups it was made from.
    UPDATE "AiSummary" a
    SET "summaryDate" = d + 1
    FROM early_day e
    WHERE e.day = d
      AND a."workspaceId" = e."workspaceId" AND a."summaryDate" = d
      AND NOT EXISTS (
        SELECT 1 FROM "AiSummary" o
        WHERE o."workspaceId" = a."workspaceId" AND o."summaryDate" = d + 1
      );

    -- Digests asked for by hand already ended on the right day, so check when they were made.
    UPDATE "WeeklyDigest" g
    SET "weekStartDate" = g."weekStartDate" + 1, "weekEndDate" = d + 1
    FROM early_day e
    WHERE e.day = d
      AND g."workspaceId" = e."workspaceId" AND g."weekEndDate" = d
      AND (g."generatedAt" AT TIME ZONE 'UTC' AT TIME ZONE e.tz)::date = d + 1
      AND NOT EXISTS (
        SELECT 1 FROM "WeeklyDigest" o
        WHERE o."workspaceId" = g."workspaceId" AND o."weekStartDate" = g."weekStartDate" + 1
      );
  END LOOP;

  -- The scheduler's "this day is done" marker had the same mistake.
  UPDATE "Workspace" w
  SET "lastProcessedDate" = w."lastProcessedDate" + 1
  FROM early_day e
  WHERE e."workspaceId" = w.id AND e.day = w."lastProcessedDate";
END $$;
