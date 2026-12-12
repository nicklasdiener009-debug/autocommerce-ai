-- Synthetic rows for the restore drill (AG-015-03a). SIMULATION DATA ONLY:
-- fixed ids, fixed timestamps, no personal data. Loaded into a throwaway
-- ac_restore_* database after the backend migrations and seed:demo, so that
-- the PROMPT-009..011 tables (ledger, reconciliation, exceptions, pauses) are not empty and
-- their append-only triggers can be probed after the restore.
begin;

insert into financial_entry (id, store_id, order_id, kind, amount_minor, raw_amount_minor, currency,
  status, source, source_ref, idempotency_key, occurred_at, recorded_at, recorded_by,
  created_at, updated_at)
select 'fe_sim_' || lpad(g::text, 4, '0'), 'sc_sim_store_' || (g % 2), 'order_sim_' || g,
  (array['customer_capture_ref', 'payment_fee', 'supplier_cost', 'supplier_shipping'])[1 + g % 4],
  (1000 + g * 37), jsonb_build_object('value', (1000 + g * 37)::text, 'precision', 20),
  'EUR', 'confirmed', 'simulation', 'sim_ref_' || g, 'sim:fe:' || g,
  timestamptz '2026-12-01 10:00:00+00' + g * interval '1 minute',
  timestamptz '2026-12-01 10:00:05+00' + g * interval '1 minute', 'system:restore-drill',
  timestamptz '2026-12-01 10:00:05+00', timestamptz '2026-12-01 10:00:05+00'
from generate_series(1, 200) g;

insert into ops_exception (id, kind, severity, store_id, order_id, subject_type, subject_id,
  dedupe_key, status, reason_code, evidence, responsible_role, recommended_action,
  retry_eligible, approval_required, created_at, updated_at)
select 'exc_sim_' || g,
  (array['payment_uncertain', 'supplier_submission_uncertain', 'price_changed', 'governance_denied'])[1 + g % 4],
  (array['low', 'medium', 'high', 'critical'])[1 + g % 4], 'sc_sim_store_' || (g % 2), 'order_sim_' || g,
  'order', 'order_sim_' || g, 'sim:exc:' || g, 'open', 'simulation', '{"simulation": true}'::jsonb,
  'operator', 'review', false, false,
  timestamptz '2026-12-01 11:00:00+00', timestamptz '2026-12-01 11:00:00+00'
from generate_series(1, 20) g;

insert into ops_exception_event (id, exception_id, at, actor_type, actor_id, action, created_at, updated_at)
select 'exce_sim_' || g, 'exc_sim_' || g, timestamptz '2026-12-01 11:00:00+00', 'system',
  'restore-drill', 'opened', timestamptz '2026-12-01 11:00:00+00', timestamptz '2026-12-01 11:00:00+00'
from generate_series(1, 20) g;

insert into pause_switch_event (id, scope_key, scope, target, active, reason, set_by_type, set_by, set_at,
  created_at, updated_at)
values
  ('pse_sim_1', '["global",null]', 'global', null, true, 'simulation drill', 'admin', 'user_sim_admin',
   timestamptz '2026-12-01 12:00:00+00', timestamptz '2026-12-01 12:00:00+00', timestamptz '2026-12-01 12:00:00+00'),
  ('pse_sim_2', '["global",null]', 'global', null, false, 'simulation drill lifted', 'admin', 'user_sim_admin',
   timestamptz '2026-12-01 12:05:00+00', timestamptz '2026-12-01 12:05:00+00', timestamptz '2026-12-01 12:05:00+00'),
  ('pse_sim_3', '["supplier_orders",null]', 'supplier_orders', null, true, 'simulation drill', 'system', 'restore-drill',
   timestamptz '2026-12-01 12:10:00+00', timestamptz '2026-12-01 12:10:00+00', timestamptz '2026-12-01 12:10:00+00');

insert into reconciliation_run (id, store_id, period_from, period_to, started_at, finished_at, rule_version,
  summary, created_by, created_at, updated_at)
values ('recrun_sim_1', 'sc_sim_store_0', timestamptz '2026-12-01 00:00:00+00', timestamptz '2026-12-02 00:00:00+00',
  timestamptz '2026-12-02 01:00:00+00', timestamptz '2026-12-02 01:00:01+00', 'recon-v1',
  '{"simulation": true, "discrepancies": 1}'::jsonb, 'system:restore-drill',
  timestamptz '2026-12-02 01:00:01+00', timestamptz '2026-12-02 01:00:01+00');

insert into reconciliation_discrepancy (id, run_id, store_id, order_id, code, ref, expected_minor, actual_minor,
  currency, details, dedupe_key, raw_expected_minor, raw_actual_minor, created_at, updated_at)
values ('recdis_sim_1', 'recrun_sim_1', 'sc_sim_store_0', 'order_sim_2', 'capture_ref_mismatch', 'sim_ref_2',
  1074, 1000, 'EUR', '{"simulation": true}'::jsonb, 'sim:recdis:1',
  '{"value": "1074", "precision": 20}'::jsonb, '{"value": "1000", "precision": 20}'::jsonb,
  timestamptz '2026-12-02 01:00:01+00', timestamptz '2026-12-02 01:00:01+00');

commit;
