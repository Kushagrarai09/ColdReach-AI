CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS contacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','unsubscribed','bounced','invalid')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS job_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
  company TEXT NOT NULL,
  job_title TEXT NOT NULL,
  recruiter_name TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  job_url TEXT NOT NULL DEFAULT '',
  application_date DATE NOT NULL DEFAULT CURRENT_DATE,
  email_type TEXT NOT NULL CHECK (email_type IN ('application','recruiter_introduction')),
  subject_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ready','sending','sent','replied','interview','rejected')),
  sent_at TIMESTAMPTZ,
  provider_message_id TEXT,
  last_error TEXT,
  resume_storage_key TEXT,
  resume_original_name TEXT,
  followup_due_at TIMESTAMPTZ,
  followup_subject_template TEXT,
  followup_body_template TEXT,
  followup_status TEXT NOT NULL DEFAULT 'none' CHECK (followup_status IN ('none','scheduled','sending','sent','cancelled','failed')),
  followup_queue_job_id TEXT,
  followup_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS resume_storage_key TEXT;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS resume_original_name TEXT;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_due_at TIMESTAMPTZ;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_subject_template TEXT;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_body_template TEXT;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_queue_job_id TEXT;
ALTER TABLE job_applications ADD COLUMN IF NOT EXISTS followup_sent_at TIMESTAMPTZ;

DO $$
BEGIN
  ALTER TABLE job_applications ADD CONSTRAINT job_applications_followup_status_check
    CHECK (followup_status IN ('none','scheduled','sending','sent','cancelled','failed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','running','paused','completed','cancelled')),
  scheduled_at TIMESTAMPTZ,
  send_delay_ms INTEGER NOT NULL DEFAULT 5000,
  followup_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  followup_delay_hours INTEGER NOT NULL DEFAULT 72,
  followup_subject TEXT NOT NULL DEFAULT '',
  followup_body TEXT NOT NULL DEFAULT '',
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','replied','suppressed','bounced')),
  provider_message_id TEXT,
  sent_at TIMESTAMPTZ,
  replied_at TIMESTAMPTZ,
  followup_sent_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(campaign_id, contact_id)
);

CREATE TABLE IF NOT EXISTS email_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
  contact_id UUID REFERENCES contacts(id) ON DELETE SET NULL,
  recipient_id UUID REFERENCES campaign_recipients(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id UUID NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  campaign_id UUID REFERENCES campaigns(id) ON DELETE SET NULL,
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source TEXT NOT NULL DEFAULT 'manual'
);

CREATE TABLE IF NOT EXISTS suppression_list (
  email TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT 'unsubscribe',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_campaign_recipients_campaign ON campaign_recipients(campaign_id);
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_status ON campaign_recipients(status);
CREATE INDEX IF NOT EXISTS idx_events_created ON email_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_status ON contacts(status);
CREATE INDEX IF NOT EXISTS idx_job_applications_status ON job_applications(status);
CREATE INDEX IF NOT EXISTS idx_job_applications_date ON job_applications(application_date DESC);
CREATE INDEX IF NOT EXISTS idx_job_applications_followup_due ON job_applications(followup_due_at) WHERE followup_status='scheduled';
