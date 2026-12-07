-- Safe metadata only: business values and actual composite/natural keys are never copied.
CREATE TABLE operation_source_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_name varchar(100) NOT NULL,
  record_key_hash char(64) NOT NULL, entity_id uuid, generation integer NOT NULL DEFAULT 1,
  created_login_mode varchar(16) NOT NULL CHECK (created_login_mode IN ('test','formal','unknown')),
  created_auth_method varchar(40), created_actor_user_id uuid, created_request_id uuid, created_at timestamptz(6),
  first_seen_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_mode varchar(16) NOT NULL CHECK (last_login_mode IN ('test','formal','unknown')),
  last_auth_method varchar(40), last_actor_user_id uuid, last_request_id uuid,
  last_changed_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, deleted_at timestamptz(6),
  has_test_mutation boolean NOT NULL DEFAULT false, test_mutation_count integer NOT NULL DEFAULT 0,
  CONSTRAINT operation_source_records_table_name_record_key_hash_key UNIQUE(table_name,record_key_hash)
);
CREATE INDEX operation_source_records_created_login_mode_last_changed_at_idx ON operation_source_records(created_login_mode,last_changed_at DESC);
CREATE INDEX operation_source_records_last_login_mode_last_changed_at_idx ON operation_source_records(last_login_mode,last_changed_at DESC);
CREATE TABLE operation_source_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_record_id uuid NOT NULL REFERENCES operation_source_records(id) ON DELETE RESTRICT,
  generation integer NOT NULL, operation varchar(10) NOT NULL CHECK (operation IN ('insert','update','delete')),
  login_mode varchar(16) NOT NULL CHECK (login_mode IN ('test','formal','unknown')), auth_method varchar(40),
  actor_user_id uuid, request_id uuid, occurred_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX operation_source_events_source_record_id_occurred_at_idx ON operation_source_events(source_record_id,occurred_at DESC);
CREATE INDEX operation_source_events_login_mode_occurred_at_idx ON operation_source_events(login_mode,occurred_at DESC);

CREATE FUNCTION protect_operation_source_metadata() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR (TG_TABLE_NAME='operation_source_events' AND TG_OP='UPDATE') OR pg_trigger_depth()<2 THEN
    RAISE EXCEPTION 'Operation source metadata is maintained by business row triggers only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER operation_source_records_protected BEFORE INSERT OR UPDATE OR DELETE ON operation_source_records
FOR EACH ROW EXECUTE FUNCTION protect_operation_source_metadata();
CREATE TRIGGER operation_source_events_protected BEFORE INSERT OR UPDATE OR DELETE ON operation_source_events
FOR EACH ROW EXECUTE FUNCTION protect_operation_source_metadata();
CREATE FUNCTION prevent_operation_source_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE bypasses row provenance; use explicitly authorized individual row operations';
END $$;
CREATE TRIGGER operation_source_no_truncate BEFORE TRUNCATE ON operation_source_records
FOR EACH STATEMENT EXECUTE FUNCTION prevent_operation_source_truncate();
CREATE TRIGGER operation_source_no_truncate BEFORE TRUNCATE ON operation_source_events
FOR EACH STATEMENT EXECUTE FUNCTION prevent_operation_source_truncate();

CREATE FUNCTION capture_operation_source() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  key_data jsonb; old_key_data jsonb; key_name text; key_hash text; key_expression text := '';
  source jsonb := '{}'; raw_source text; mode text := 'unknown'; method text; actor uuid; request uuid; entity uuid;
  record_id uuid; record_generation integer; changed_at timestamptz := clock_timestamp(); test_mutation integer;
  uuid_pattern text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
BEGIN
  FOREACH key_name IN ARRAY TG_ARGV LOOP
    key_expression:=concat_ws(',',nullif(key_expression,''),format('%L,($1).%I',key_name,key_name));
  END LOOP;
  -- Extract only key columns: encrypted documents and other business payloads are never serialized.
  IF TG_OP='DELETE' THEN EXECUTE 'SELECT jsonb_build_object('||key_expression||')' INTO key_data USING OLD;
  ELSE EXECUTE 'SELECT jsonb_build_object('||key_expression||')' INTO key_data USING NEW; END IF;
  IF TG_OP='UPDATE' THEN EXECUTE 'SELECT jsonb_build_object('||key_expression||')' INTO old_key_data USING OLD; END IF;
  key_hash:=encode(public.digest(key_data::text,'sha256'),'hex');
  IF TG_NARGS=1 AND key_data->>TG_ARGV[0] ~ uuid_pattern THEN entity:=(key_data->>TG_ARGV[0])::uuid; END IF;
  raw_source:=nullif(current_setting('app.operation_source',true),'');
  BEGIN source:=coalesce(raw_source::jsonb,'{}'::jsonb); EXCEPTION WHEN invalid_text_representation THEN source:='{}'; END;
  IF source->>'actorUserId' ~ uuid_pattern THEN actor:=(source->>'actorUserId')::uuid; END IF;
  IF source->>'requestId' ~ uuid_pattern THEN request:=(source->>'requestId')::uuid; END IF;
  IF source->>'authMethod' IN ('test_password','password','dingtalk','service','preview') THEN method:=source->>'authMethod'; END IF;
  IF actor IS NOT NULL AND request IS NOT NULL AND (
    source->>'loginMode'='test' AND method IN ('test_password','preview') OR
    source->>'loginMode'='formal' AND method IN ('password','dingtalk','service')
  ) THEN mode:=source->>'loginMode'; END IF;
  test_mutation:=CASE WHEN mode='test' AND TG_OP<>'INSERT' THEN 1 ELSE 0 END;

  -- Preserve creation evidence when a primary key itself changes. A reused historical destination fails atomically.
  IF TG_OP='UPDATE' AND old_key_data IS DISTINCT FROM key_data THEN
    UPDATE public.operation_source_records SET record_key_hash=key_hash,entity_id=entity
    WHERE table_name=TG_TABLE_NAME AND record_key_hash=encode(public.digest(old_key_data::text,'sha256'),'hex');
  END IF;
  INSERT INTO public.operation_source_records AS r (
    table_name,record_key_hash,entity_id,generation,created_login_mode,created_auth_method,created_actor_user_id,created_request_id,created_at,
    last_login_mode,last_auth_method,last_actor_user_id,last_request_id,last_changed_at,deleted_at,has_test_mutation,test_mutation_count
  ) VALUES (
    TG_TABLE_NAME,key_hash,entity,1,CASE WHEN TG_OP='INSERT' THEN mode ELSE 'unknown' END,
    CASE WHEN TG_OP='INSERT' THEN method END,CASE WHEN TG_OP='INSERT' THEN actor END,CASE WHEN TG_OP='INSERT' THEN request END,
    CASE WHEN TG_OP='INSERT' THEN changed_at END,mode,method,actor,request,changed_at,
    CASE WHEN TG_OP='DELETE' THEN changed_at END,test_mutation=1,test_mutation
  ) ON CONFLICT (table_name,record_key_hash) DO UPDATE SET
    entity_id=EXCLUDED.entity_id,
    generation=CASE WHEN TG_OP='INSERT' THEN r.generation+1 ELSE r.generation END,
    created_login_mode=CASE WHEN TG_OP='INSERT' THEN EXCLUDED.created_login_mode ELSE r.created_login_mode END,
    created_auth_method=CASE WHEN TG_OP='INSERT' THEN EXCLUDED.created_auth_method ELSE r.created_auth_method END,
    created_actor_user_id=CASE WHEN TG_OP='INSERT' THEN EXCLUDED.created_actor_user_id ELSE r.created_actor_user_id END,
    created_request_id=CASE WHEN TG_OP='INSERT' THEN EXCLUDED.created_request_id ELSE r.created_request_id END,
    created_at=CASE WHEN TG_OP='INSERT' THEN EXCLUDED.created_at ELSE r.created_at END,
    last_login_mode=mode,last_auth_method=method,last_actor_user_id=actor,last_request_id=request,last_changed_at=changed_at,
    deleted_at=CASE WHEN TG_OP='DELETE' THEN changed_at END,
    has_test_mutation=CASE WHEN TG_OP='INSERT' THEN false ELSE r.has_test_mutation OR test_mutation=1 END,
    test_mutation_count=CASE WHEN TG_OP='INSERT' THEN 0 ELSE r.test_mutation_count+test_mutation END
  RETURNING id,generation INTO record_id,record_generation;
  INSERT INTO public.operation_source_events(source_record_id,generation,operation,login_mode,auth_method,actor_user_id,request_id,occurred_at)
  VALUES(record_id,record_generation,lower(TG_OP),mode,method,actor,request,changed_at);
  RETURN NULL;
END $$;

-- Future migrations adding business tables must call this installer again; the coverage query reports omissions.
CREATE FUNCTION install_operation_source_triggers() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE entry record; key_columns text[]; arguments text;
BEGIN
  FOR entry IN SELECT c.oid,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND c.relname NOT IN ('_prisma_migrations','operation_source_records','operation_source_events')
  LOOP
    SELECT array_agg(a.attname::text ORDER BY keys.ordinality) INTO key_columns
    FROM pg_index i CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY keys(attnum,ordinality)
    JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=keys.attnum WHERE i.indrelid=entry.oid AND i.indisprimary;
    IF key_columns IS NULL THEN RAISE EXCEPTION 'Business table % has no stable primary key for operation sources',entry.relname; END IF;
    SELECT string_agg(quote_literal(key),',') INTO arguments FROM unnest(key_columns) key;
    EXECUTE format('DROP TRIGGER IF EXISTS operation_source_capture ON public.%I',entry.relname);
    EXECUTE format('CREATE TRIGGER operation_source_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.capture_operation_source(%s)',entry.relname,arguments);
  END LOOP;
END $$;
SELECT install_operation_source_triggers();
REVOKE ALL ON FUNCTION install_operation_source_triggers() FROM PUBLIC;
REVOKE ALL ON FUNCTION capture_operation_source() FROM PUBLIC;
REVOKE ALL ON FUNCTION protect_operation_source_metadata() FROM PUBLIC;
REVOKE ALL ON FUNCTION prevent_operation_source_truncate() FROM PUBLIC;
