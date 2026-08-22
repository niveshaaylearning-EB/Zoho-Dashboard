import type { PortfolioCode } from "@crm/shared";

/**
 * One stable, dedicated Zoho list per basket — created once (2026-08-21) via addlistandleads
 * with signupform: "private" (confirmed safe: private lists subscribe new leads immediately,
 * no double opt-in confirmation email — verified directly against the real account before
 * these were created). Every future "Update Clients" run pushes into these same lists, instead
 * of the account's previous pattern of a fresh dated list per rebalance.
 */
export const CANONICAL_ZOHO_LISTS: Record<PortfolioCode, string> = {
  GREEN_ENERGY: "3z396e59b3a569a87db6c9b4d959e17c59ebe7213839faa99ac0659c77bbc886f8",
  TECHSTACK_THEME: "3z396e59b3a569a87db6c9b4d959e17c59d7708db3d1784b6461b453d9f0d105fb",
  TRENDS_TRILOGY: "3z16db9f45f7ae06b0a826d301bf2b7b6d03edafd938413e936404db3a369b9ad1",
  IPO_PORTFOLIO: "3z16db9f45f7ae06b0a826d301bf2b7b6d2babf4b21bf0e52481e65d1fe012f797",
  CONSUMER_PORTFOLIO: "3z396e59b3a569a87db6c9b4d959e17c59e50306c738afda72c3a9165c501cc816",
  MAKE_IN_INDIA: "3z396e59b3a569a87db6c9b4d959e17c59a0150bbb2f66cb988a9e99d685b44472",
  MID_SMALL_CAP: "3z16db9f45f7ae06b0a826d301bf2b7b6d5735e1a0abcb96b4f5d6be9c579e33bb",
};

/**
 * Dedicated list holding only the editable "test recipients" (see the test_recipients table) —
 * a real send scoped to just these people, used to sanity-check a communication before it goes
 * out to a basket's actual clients.
 */
export const TEST_RECIPIENTS_ZOHO_LIST_KEY = "3z21cc9caa8f3b1186104b5383093abd7f32a99fd11d33f7c136d681ab0a09744f";
