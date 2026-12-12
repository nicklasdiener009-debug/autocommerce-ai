/** SQL of the append-only guard on `store_registry_event` (also applied by the storage spec). */
export const EVENT_APPEND_ONLY_UP = [
  `create or replace function "store_registry_event_append_only"() returns trigger language plpgsql as $$ begin raise exception 'store_registry_event_append_only: % on % is not allowed', TG_OP, TG_TABLE_NAME; end $$;`,
  `drop trigger if exists "store_registry_event_append_only" on "store_registry_event";`,
  `create trigger "store_registry_event_append_only" before update or delete on "store_registry_event" for each row execute function "store_registry_event_append_only"();`,
]

export const EVENT_APPEND_ONLY_DOWN = [
  `drop trigger if exists "store_registry_event_append_only" on "store_registry_event";`,
  `drop function if exists "store_registry_event_append_only"();`,
]
