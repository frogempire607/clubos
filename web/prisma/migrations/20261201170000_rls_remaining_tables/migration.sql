-- Enable RLS + tenant isolation on the 21 tables flagged by the Supabase advisor (2026-12-01).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'action_item_snoozes','billing_audit_logs','client_errors','email_opt_out_audits',
    'email_sends','email_templates','event_bundle_purchases','event_comp_assignments',
    'event_document_links','guardian_consent_requests','import_batches','import_rows',
    'invoice_splits','marketing_audiences','member_historical_records',
    'member_invitation_deliveries','member_subscription_events','membership_reactivations',
    'membership_transfers','parental_consents','saved_member_views'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t AND policyname='tenant_isolation') THEN
      EXECUTE format('CREATE POLICY tenant_isolation ON public.%I FOR ALL USING ("clubId" = app.current_club_id())', t);
    END IF;
  END LOOP;
END $$;
