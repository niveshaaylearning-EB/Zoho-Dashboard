import { z } from "zod";
import { CHANNELS, RECIPIENT_SELECTION_MODES } from "./enums.js";

export const clientFilterSchema = z.object({
  portfolioCode: z.string().optional(),
  subscriptionStatus: z.string().optional(),
  planType: z.string().optional(),
  riskProfile: z.string().optional(),
  state: z.string().optional(),
  startDateFrom: z.string().optional(),
  startDateTo: z.string().optional(),
  cycle: z.string().optional(),
});
export type ClientFilter = z.infer<typeof clientFilterSchema>;

export const clientSelectionSchema = z.object({
  mode: z.enum(RECIPIENT_SELECTION_MODES),
  filter: clientFilterSchema.optional(),
  segmentId: z.string().optional(),
  clientIds: z.array(z.string()).optional(),
});
export type ClientSelection = z.infer<typeof clientSelectionSchema>;

// One "New Additions" card in a Day 2 Rebalance email — filled in by hand via a structured form
// (not raw HTML) so anyone operating the live app can do this without writing markup. badge/title
// must never name the actual company (SEBI) — describe the sector/positioning instead.
export const stockCardSchema = z.object({
  badge: z.string(),
  title: z.string(),
  description: z.string(),
});
export type StockCard = z.infer<typeof stockCardSchema>;

export const createCommunicationJobSchema = z.object({
  communicationType: z.string().min(1),
  portfolioCode: z.string().min(1),
  communicationDate: z.string().min(1),
  sendDate: z.string().min(1),
  sendTime: z.string().min(1),
  timezone: z.string().default("Asia/Kolkata"),
  sendNow: z.boolean().optional().default(false),
  channels: z.array(z.enum(CHANNELS)).min(1),
  emailTemplateCode: z.string().optional(),
  whatsappTemplateCode: z.string().optional(),
  // Per-send template variables beyond the standard set (first_name, portfolio_name, etc.) — e.g.
  // portfolio_report_url for a Day 2 Rebalance job. Plain string values render straight into the
  // template; the reserved "stock_cards" / "removal_cards" keys hold the structured card lists
  // instead (rendered to stock_cards_html / removal_cards_html server-side — see buildVariables in routes/communications.ts) so nobody has
  // to hand-author HTML. See extraContent on communication_jobs in packages/db/src/schema.ts.
  extraContent: z.record(z.union([z.string(), z.array(stockCardSchema)])).optional(),
  clientSelection: clientSelectionSchema,
});
export type CreateCommunicationJobInput = z.infer<typeof createCommunicationJobSchema>;

export const updateCommunicationJobSchema = createCommunicationJobSchema.partial();
export type UpdateCommunicationJobInput = z.infer<typeof updateCommunicationJobSchema>;

export const resolveRecipientsSchema = z.object({
  clientSelection: clientSelectionSchema.optional(),
});

export const validationIssueSchema = z.object({
  code: z.string(),
  message: z.string(),
  recipientId: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof validationIssueSchema>;

export const validationResultSchema = z.object({
  passed: z.boolean(),
  errors: z.array(validationIssueSchema),
  warnings: z.array(validationIssueSchema),
});
export type ValidationResult = z.infer<typeof validationResultSchema>;

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, "New password must be at least 8 characters"),
});

export const approveJobSchema = z.object({
  note: z.string().optional(),
});

export const scheduleJobSchema = z.object({
  channels: z.array(z.enum(CHANNELS)).optional(),
});

export const testSendSchema = z.object({
  toEmail: z.string().email().optional(),
  toPhone: z.string().optional(),
});

export const createTemplateFolderSchema = z.object({
  name: z.string().min(1),
  channel: z.enum(CHANNELS),
});

export const renameTemplateFolderSchema = z.object({
  name: z.string().min(1),
});

export const createTemplateSchema = z.object({
  templateCode: z.string().min(1),
  channel: z.enum(CHANNELS),
  portfolioCode: z.string().optional(),
  folderId: z.string().uuid().optional(),
  subject: z.string().optional(),
  content: z.string().min(1),
  variables: z.array(z.string()).optional(),
  whatsappJourneyKey: z.string().optional(),
  whatsappTriggerKey: z.string().optional(),
});
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

export const updateTemplateSchema = z.object({
  portfolioCode: z.string().optional(),
  folderId: z.string().uuid().nullable().optional(),
  subject: z.string().optional(),
  content: z.string().min(1).optional(),
  variables: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
  whatsappJourneyKey: z.string().optional(),
  whatsappTriggerKey: z.string().optional(),
});
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;
