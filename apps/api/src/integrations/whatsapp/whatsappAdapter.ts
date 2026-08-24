import { env } from "../../config/env.js";
import { triggerJourney } from "../zoho/journeysClient.js";

/**
 * WhatsApp Adapter (spec Section 10 / Phase 2 in Section 17).
 *
 * CONFIRMED working mechanism: Zoho has no direct WhatsApp-send API for this
 * account (its WhatsApp templates/sending, like the Library email templates,
 * only exist behind an internal browser-session-only SPA API — see
 * [[zoho-marketing-automation-integration]] memory). But triggering a
 * published Zoho **Journey** (Open Trigger -> Send WhatsApp action) via the
 * public Journey API reliably causes Zoho's own engine to send the WhatsApp
 * message — confirmed live with a real delivered message.
 *
 * Each approved WhatsApp template needs its own Journey built once in Zoho's
 * UI; that Journey's key/trigger key are stored on the corresponding
 * `communication_templates` row (whatsappJourneyKey/whatsappTriggerKey).
 * Templates without those set can't be sent yet — build the Journey first.
 */
export interface WhatsAppSendParams {
  journeyKey: string;
  triggerKey: string;
  listKey: string;
  leadEmails: string[];
}

export interface WhatsAppSendResult {
  triggeredLeads: string[];
  alreadyTriggered: string[];
  ignoredLeads: string[];
}

export interface WhatsAppAdapter {
  send(params: WhatsAppSendParams): Promise<WhatsAppSendResult>;
}

class ZohoJourneyWhatsAppAdapter implements WhatsAppAdapter {
  async send(params: WhatsAppSendParams): Promise<WhatsAppSendResult> {
    const result = await triggerJourney(params);
    return {
      triggeredLeads: result.triggeredLeads,
      alreadyTriggered: result.alreadyTriggered,
      ignoredLeads: result.ignoredLeads,
    };
  }
}

class MockWhatsAppAdapter implements WhatsAppAdapter {
  async send(params: WhatsAppSendParams): Promise<WhatsAppSendResult> {
    return { triggeredLeads: params.leadEmails, alreadyTriggered: [], ignoredLeads: [] };
  }
}

export const whatsappAdapter: WhatsAppAdapter = env.ZOHO_MOCK
  ? new MockWhatsAppAdapter()
  : new ZohoJourneyWhatsAppAdapter();
