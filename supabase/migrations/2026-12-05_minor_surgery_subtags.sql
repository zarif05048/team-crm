-- Specific minor-surgery subtype tags (owner, 2026-12-05):
--   1. Sunat           -> minor-surgery:sunat
--   2. Chalazion       -> minor-surgery:chalazion
--   3. Lump and Bumps  -> minor-surgery:lump-and-bumps
--   4. Others          -> minor-surgery:others
--
-- Safe to run more than once, and safe before OR after deploying the app code.
-- Keeps `minor-surgery` as the board-membership tag (and keeps Sunat enquiries
-- off the board unless booked via book_minor_surgery / TCA list / staff tag).
BEGIN;

INSERT INTO public.tags (name, color) VALUES
  ('minor-surgery', '#0d9488'),
  ('minor-surgery:sunat', '#0d9488'),
  ('minor-surgery:chalazion', '#7c3aed'),
  ('minor-surgery:lump-and-bumps', '#ea580c'),
  ('minor-surgery:others', '#4f46e5')
ON CONFLICT (name) DO UPDATE SET color = excluded.color;

-- Keep in sync with classifyMinorSurgery() in src/lib/minor-surgery.ts.
CREATE OR REPLACE FUNCTION public.classify_minor_surgery(body text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN coalesce(body, '') ~* '\msunat|khatan|circumcis|smart\s*klamp|\mklamp|\mclamp\M|sunathon'
      THEN 'minor-surgery:sunat'
    WHEN coalesce(body, '') ~* 'chalazion|ketumbit|bintit|\mstye\M'
      THEN 'minor-surgery:chalazion'
    WHEN coalesce(body, '') ~* 'lipoma|\mcyst|\msista|ketumbuhan|benjol|ketulan|ganglion|\mlump|\mbump|ketuat|kutil|\mwart|tahi\s*lalat|\mmole\M|skin\s*tag|sebaceous|nodul|\mbiji\s+(di|kat|dekat|pada|bawah|belakang|leher|tangan|kaki|kepala|badan|muka)\M'
      THEN 'minor-surgery:lump-and-bumps'
    ELSE 'minor-surgery:others'
  END;
$$;

CREATE OR REPLACE FUNCTION public.trg_message_tag_minor_surgery()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ms_tag uuid;
  sub_tag uuid;
  sub_name text;
  added integer;
  patient_id uuid;
  removed_at timestamptz;
BEGIN
  IF new.direction <> 'inbound' OR NOT public.is_minor_surgery_enquiry(new.body) THEN
    RETURN new;
  END IF;

  -- A tagging error must never stop a patient's message being stored.
  BEGIN
    SELECT k.id, k.surgery_removed_at INTO patient_id, removed_at
    FROM public.contacts k JOIN public.conversations c ON c.contact_id = k.id
    WHERE c.id = new.conversation_id
    FOR UPDATE OF k;
    IF patient_id IS NULL THEN RETURN new; END IF;

    IF EXISTS (
      SELECT 1 FROM public.conversations c
      JOIN public.conversation_tags ct ON ct.conversation_id = c.id
      JOIN public.tags t ON t.id = ct.tag_id
      WHERE c.contact_id = patient_id AND lower(trim(t.name)) = 'staff'
    ) THEN
      RETURN new;
    END IF;

    IF removed_at IS NOT NULL THEN
      IF new.created_at <= removed_at THEN RETURN new; END IF;
      UPDATE public.contacts SET surgery_removed_at = NULL WHERE id = patient_id;
    END IF;

    SELECT id INTO ms_tag FROM public.tags WHERE name = 'minor-surgery';
    IF ms_tag IS NULL THEN
      INSERT INTO public.tags (name, color) VALUES ('minor-surgery', '#0d9488')
      ON CONFLICT (name) DO UPDATE SET name = excluded.name
      RETURNING id INTO ms_tag;
    END IF;

    INSERT INTO public.conversation_tags (conversation_id, tag_id)
    VALUES (new.conversation_id, ms_tag) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS added = ROW_COUNT;

    -- Attach specific subtype tag (and upgrade `others` if a later message is more specific).
    sub_name := public.classify_minor_surgery(new.body);
    SELECT id INTO sub_tag FROM public.tags WHERE name = sub_name;
    IF sub_tag IS NOT NULL THEN
      IF sub_name <> 'minor-surgery:others' THEN
        DELETE FROM public.conversation_tags ct
        USING public.tags t
        WHERE ct.conversation_id = new.conversation_id
          AND ct.tag_id = t.id
          AND t.name = 'minor-surgery:others';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.conversation_tags ct
        JOIN public.tags t ON t.id = ct.tag_id
        WHERE ct.conversation_id = new.conversation_id
          AND t.name IN ('minor-surgery:sunat', 'minor-surgery:chalazion', 'minor-surgery:lump-and-bumps', 'minor-surgery:others')
      ) THEN
        INSERT INTO public.conversation_tags (conversation_id, tag_id)
        VALUES (new.conversation_id, sub_tag) ON CONFLICT DO NOTHING;
      END IF;
    END IF;

    IF added > 0 AND NOT EXISTS (
      SELECT 1 FROM public.conversation_tags ct JOIN public.tags t ON t.id = ct.tag_id
      WHERE ct.conversation_id = new.conversation_id AND lower(trim(t.name)) IN ('weight-loss', 'weight loss')
    ) THEN
      UPDATE public.conversations SET stage = 'new' WHERE id = new.conversation_id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'minor-surgery tagging failed for message %: %', new.id, sqlerrm;
  END;
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS messages_tag_minor_surgery ON public.messages;
CREATE TRIGGER messages_tag_minor_surgery
  AFTER INSERT ON public.messages
  FOR EACH ROW
  WHEN (new.direction = 'inbound')
  EXECUTE FUNCTION public.trg_message_tag_minor_surgery();

-- Backfill existing `minor-surgery` threads that do not have a specific subtype yet,
-- reading both inbound messages and internal booking notes (e.g. Sunat requests).
WITH untagged AS (
  SELECT DISTINCT ct.conversation_id
  FROM public.conversation_tags ct
  JOIN public.tags t ON t.id = ct.tag_id
  WHERE t.name = 'minor-surgery'
    AND NOT EXISTS (
      SELECT 1 FROM public.conversation_tags ct2
      JOIN public.tags t2 ON t2.id = ct2.tag_id
      WHERE ct2.conversation_id = ct.conversation_id
        AND t2.name IN ('minor-surgery:sunat', 'minor-surgery:chalazion', 'minor-surgery:lump-and-bumps', 'minor-surgery:others')
    )
),
corpus AS (
  SELECT
    u.conversation_id,
    coalesce((
      SELECT string_agg(m.body, E'\n')
      FROM public.messages m
      WHERE m.conversation_id = u.conversation_id AND m.direction = 'inbound'
    ), '') || E'\n' || coalesce((
      SELECT string_agg(n.body, E'\n')
      FROM public.notes n
      WHERE n.conversation_id = u.conversation_id
    ), '') AS all_text
  FROM untagged u
)
INSERT INTO public.conversation_tags (conversation_id, tag_id)
SELECT c.conversation_id, t.id
FROM corpus c
JOIN public.tags t ON t.name = public.classify_minor_surgery(c.all_text)
ON CONFLICT DO NOTHING;

COMMIT;
