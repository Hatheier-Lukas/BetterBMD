CREATE OR REPLACE FUNCTION reject_posted_entry_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_posted_data_delete', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Gebuchte Buchungsdaten sind unveränderlich; Korrekturen müssen als Storno erfasst werden.';
END;
$$;
