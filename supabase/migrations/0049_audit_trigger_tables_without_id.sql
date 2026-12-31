-- 0049 — fix a regression 0046 introduced: the audit trigger assumed every table has an `id`.
--
-- 0046 added the audit trigger to 14 tables. audit_trigger_fn() reads `new.id` / `old.id`.
-- Two of those tables have no `id` column:
--     banks     keyed on `code`
--     uc_plans  keyed on `uc_id`
-- so from 0046 until now every INSERT/UPDATE/DELETE on banks and uc_plans failed with
--     42703: record "new" has no field "id"
-- (verified on the live database: `update banks set name = name` raised exactly that).
-- The Staff page only reads banks, so no screen broke visibly, but the tables were unwritable.
--
-- Fix: read the key out of the row's JSON instead of touching `new.id` directly, so a table
-- without `id` is still journalled (with an empty record_id) instead of failing the write.
-- The behaviour for the other 35 audited tables is unchanged: they all have a uuid `id`.
--
-- Applied to Supabase project zeqbepueevdnhlvoykvz on 2026-12-31.

create or replace function public.audit_trigger_fn()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  actor uuid;
  rec_id uuid;
begin
  actor := auth.uid();
  if tg_op = 'DELETE' then
    rec_id := (to_jsonb(old) ->> 'id')::uuid;
    insert into audit_log(user_id, action, table_name, record_id, old_value, new_value)
    values (actor, 'delete', tg_table_name, rec_id, to_jsonb(old), null);
    return old;
  else
    rec_id := (to_jsonb(new) ->> 'id')::uuid;
    insert into audit_log(user_id, action, table_name, record_id, old_value, new_value)
    values (actor, case when tg_op = 'INSERT' then 'insert' else 'update' end,
            tg_table_name, rec_id,
            case when tg_op = 'UPDATE' then to_jsonb(old) end, to_jsonb(new));
    return new;
  end if;
end;
$$;

-- Verification after applying (both must succeed now):
--   update banks set name = name where code = (select code from banks limit 1);
--   update uc_plans set total_aics = total_aics;
-- And for a normal table the record_id must still be filled in:
--   insert into campaigns (...) returning id;  -> audit_log.record_id = that id
