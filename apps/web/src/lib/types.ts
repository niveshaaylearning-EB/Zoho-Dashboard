import type { Channel, ClientSelection, JobStatus, StockCard, ValidationResult } from "@crm/shared";

export type { StockCard };

export interface CommunicationJob {
  id: string;
  jobCode: string;
  communicationType: string;
  portfolioCode: string;
  communicationDate: string;
  sendDate: string;
  sendTime: string;
  timezone: string;
  sendNow: boolean;
  channels: Channel[];
  emailTemplateCode: string | null;
  whatsappTemplateCode: string | null;
  // Per-send template variables beyond the standard set (first_name, portfolio_name, etc.) — e.g.
  // portfolio_report_url for a Day 2 Rebalance job. The reserved "stock_cards" / "removal_cards"
  // keys hold the structured "New Additions" / "Removals" card lists instead (filled in via a form,
  // not raw HTML) — the server renders them to stock_cards_html / removal_cards_html at
  // send/preview time.
  extraContent: Record<string, string | StockCard[]>;
  clientSelection: ClientSelection;
  status: JobStatus;
  renderedEmailSubject: string | null;
  renderedEmailHtml: string | null;
  renderedWhatsappContent: string | null;
  validationResult: { deterministic?: ValidationResult; ai?: ValidationResult | null } | null;
  createdBy: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CommunicationTemplate {
  id: string;
  templateCode: string;
  channel: Channel;
  portfolioCode: string | null;
  folderId: string | null;
  subject: string | null;
  content: string;
  variables: string[];
  isActive: boolean;
  whatsappJourneyKey: string | null;
  whatsappTriggerKey: string | null;
}

export interface TemplateFolder {
  id: string;
  name: string;
  channel: Channel;
  templateCount: number;
}

export interface CommunicationRecipient {
  id: string;
  jobId: string;
  clientId: string;
  snapshot: { clientCode?: string; firstName?: string; lastName?: string; email?: string; phone?: string };
  emailStatus: string | null;
  whatsappStatus: string | null;
}

export interface AnalyticsReport {
  totals: { jobs: number; recipients: number; sentJobs: number; failedJobs: number };
  byStatus: Record<string, number>;
  byChannel: Record<string, number>;
  byPortfolio: Array<{ portfolioCode: string; jobCount: number; recipientCount: number }>;
  volumeByMonth: Array<{ month: string; count: number }>;
  recipientDelivery: { email: Record<string, number>; whatsapp: Record<string, number> };
  emailEngagement: Record<string, number>;
  whatsapp: {
    totalBatches: number;
    byStatus: Record<string, number>;
    triggered: number;
    alreadyTriggered: number;
    ignored: number;
  };
  recentFailures: Array<{
    id: string;
    jobCode: string;
    communicationType: string;
    portfolioCode: string;
    status: string;
    updatedAt: string;
  }>;
}

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: string;
  // From GET /api/auth/me — null until the user has added and verified a WhatsApp number.
  whatsappPhone?: string | null;
  // False when the number was typed in by the admin and the person hasn't confirmed it yet.
  phoneVerified?: boolean;
  // The one admin (ADMIN_EMAIL) who approves access requests.
  isAdmin?: boolean;
  // Home-page sections this user may open (SECTION_KEYS). Display only — the server checks every
  // section's API itself, so editing this in the browser grants nothing.
  sections?: string[];
  // The Jobs card — true only for the one person Jobs belongs to. Display only: /jobs-app answers
  // 404 to everyone else whatever this says.
  jobs?: boolean;
  // The newer (animated) version: a preview for that same one person only (display only).
  newVersion?: boolean;
  // The WhatsApp card — true only for the two people it belongs to. Display only: /api/whatsapp
  // answers 404 to everyone else whatever this says.
  whatsapp?: boolean;
  // The Email card — the same two people (config/emailAccess.ts). Display only: /api/email answers
  // 404 to everyone else whatever this says.
  emailInbox?: boolean;
}
