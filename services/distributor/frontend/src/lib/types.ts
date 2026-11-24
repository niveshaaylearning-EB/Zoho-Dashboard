export type ProspectRow = {
  id: number;
  prospect_code: string | null;
  name: string;
  arn: string | null;
  arn_status: string;
  category: string | null;
  categories: string[];
  products: string[];
  contact_person: string | null;
  designation: string | null;
  business_mobile: string | null;
  business_email: string | null;
  website: string | null;
  city: string | null;
  state: string | null;
  address: string | null;
  source_name: string | null;
  source_url: string | null;
  last_verified_at: string | null;
  contact_status: string;
  identity_status: string;
  lead_score: number | null;
  lead_priority: string | null;
  assigned_rm_id: number | null;
  assigned_rm: string | null;
  pipeline_status: string;
  last_contacted_at: string | null;
  next_follow_up_at: string | null;
  remarks: string | null;
  review_status: string;
  do_not_contact: boolean;
  review_reasons?: string[];
  overdue?: boolean;
};

export type Page<T> = { items: T[]; total: number; page: number; page_size: number };

export type Meta = {
  categories: string[];
  products: string[];
  arn_statuses: string[];
  contact_statuses: string[];
  pipeline_statuses: string[];
  review_statuses: string[];
  priorities: string[];
  sources: string[];
  roles: string[];
};

export type City = { id: number; name: string; state: string; target_leads: number; aliases: string[]; is_active: boolean; sort_order: number; prospect_count?: number };

export type Job = {
  id: number;
  job_type: string;
  status: string;
  params: Record<string, unknown>;
  total_units: number;
  completed_units: number;
  records_found: number;
  records_created: number;
  records_updated: number;
  duplicates_found: number;
  errors_count: number;
  api_calls: number;
  estimated_cost_usd: number;
  checkpoint: Record<string, unknown>;
  message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
};

export type UserRow = { id: number; email: string; full_name: string; role: string; is_active: boolean; last_login_at: string | null; whatsapp_phone?: string | null; whatsapp_verified_at?: string | null };

export type CommStep = {
  id: number;
  position: number;
  channel: "email" | "whatsapp";
  delay_days: number;
  subject: string | null;
  body: string;
  wa_template_name: string | null;
  wa_language: string;
  wa_params: string[];
  attachment_name: string | null;
  is_active: boolean;
  wa_problem: string | null;
};

export type WaTemplate = {
  name: string;
  language: string;
  category: string | null;
  header: string | null;
  variables: number;
  text: string;
};

export type CommTrack = {
  id: number;
  key: string;
  name: string;
  description: string | null;
  kind: "sequence" | "recurring";
  recurrence: "daily" | "weekly" | "monthly" | null;
  recurrence_day: number | null;
  send_hour: number;
  send_on_enroll: boolean;
  is_active: boolean;
  steps: CommStep[];
  enrollments: { active: number; completed: number; stopped: number };
  messages: { sent: number; failed: number; skipped: number };
};

export type CommStatus = {
  email: boolean;
  whatsapp: boolean;
  whatsapp_from: string | null;
  email_via: "smtp" | "zoho" | null;
  email_from: string | null;
  email_daily_limit: number;
  whatsapp_daily_limit: number;
  unsubscribe_links: boolean;
  sent_today: { email: number; whatsapp: number };
  waiting: number;
};

export type CommEnrollmentRow = {
  id: number;
  organization_id: number;
  prospect_code: string | null;
  name: string;
  city: string | null;
  email: string | null;
  mobile: string | null;
  whatsapp_opt_in: boolean;
  status: "active" | "completed" | "stopped";
  step_index: number;
  next_due_at: string | null;
  waiting_reason: string | null;
  stopped_reason: string | null;
  enrolled_at: string;
  last_sent_at: string | null;
};

export type CommMessageRow = {
  id: number;
  organization_id: number;
  name: string;
  prospect_code: string | null;
  track: string | null;
  channel: "email" | "whatsapp";
  recipient: string | null;
  subject: string | null;
  status: "sent" | "failed" | "skipped";
  detail: string | null;
  created_at: string;
};

export type CommPreview = {
  track: string;
  kind: string;
  recipients: { email: string | null; mobile: string | null; whatsapp_opt_in: boolean };
  review_status: string;
  whatsapp_opt_in_source: string | null;
  steps: (CommStep & { outcome: string })[];
  last_received: CommLastReceived | null;
};

export type CommLastReceived = { at: string; channel: "email" | "whatsapp"; subject: string | null; recipient: string | null };
