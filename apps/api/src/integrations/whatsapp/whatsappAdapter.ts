import { env } from "../../config/env.js";
import { triggerJourney } from "../zoho/journeysClient.js";
import { subscribeLeadToList } from "../zoho/subscribeClient.js";

/**
 * Green Energy's WhatsApp journey ("green rebalance 09082026" and its clone) is built as
 * "Added to List" rather than an Open Trigger like every other basket's journey — confirmed
 * live in Zoho's Journey Builder. There's no public trigger-by-key API for that journey type;
 * it only fires when a contact is actually added to its bound Zoho list. A template row using
 * this sentinel as its whatsappJourneyKey signals the adapter to add leads to a list (stored in
 * the row's whatsappTriggerKey field) instead of calling the Journey trigger API.
 */
export const LIST_TRIGGER_JOURNEY_SENTINEL = "LIST_TRIGGER";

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
    if (params.journeyKey === LIST_TRIGGER_JOURNEY_SENTINEL) {
      const triggeredLeads: string[] = [];
      for (const email of params.leadEmails) {
        await subscribeLeadToList(params.triggerKey, { email });
        triggeredLeads.push(email);
      }
      return { triggeredLeads, alreadyTriggered: [], ignoredLeads: [] };
    }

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
