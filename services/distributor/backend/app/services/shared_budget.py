"""(Same module as services/email-tracker/shared_budget.py.) Hook into the Niveshaay app's shared monthly AI budget (one ₹ cap across every section).

When this engine runs behind the Niveshaay app, MAIN_APP_URL and INTERNAL_SECRET are set: before
each Claude call it asks whether Claude may be used this month, and afterwards reports the real
token counts so the app can price them and count them against the shared cap. Run on its own
(neither set), both functions do nothing and the engine's own USD budgets apply instead.

If the app can't be reached, Claude is NOT used (the email is still sorted to Queries and flagged,
and tagging waits) — spend is never left unaccounted for.
"""
import json
import logging
import os
import urllib.request

log = logging.getLogger("shared_budget")


def is_shared():
    """True when running behind the Niveshaay app: then its one monthly ₹ limit (set by the admin on
    the AI budget page) is the only money limit — this engine's own USD budgets don't apply."""
    return _enabled()


def _enabled():
    return bool(os.environ.get("MAIN_APP_URL") and os.environ.get("INTERNAL_SECRET"))


def _request(method, path, body=None):
    req = urllib.request.Request(
        os.environ["MAIN_APP_URL"].rstrip("/") + path,
        method=method,
        data=json.dumps(body).encode("utf-8") if body is not None else None,
        headers={"Content-Type": "application/json", "X-Internal-Secret": os.environ["INTERNAL_SECRET"]},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read().decode("utf-8") or "{}")


def claude_allowed():
    """True if this month's shared AI budget still allows a Claude call."""
    if not _enabled():
        return True
    try:
        return bool(_request("GET", "/internal/ai-budget").get("claudeAllowed"))
    except Exception as exc:
        log.warning("Couldn't check the shared AI budget (%s); not using Claude for now", exc)
        return False


def report(feature, model, input_tokens, output_tokens):
    """Record one Claude call's real usage against the shared budget."""
    if not _enabled():
        return
    try:
        _request("POST", "/internal/ai-budget/usage", {
            "feature": feature, "model": model, "inputTokens": int(input_tokens), "outputTokens": int(output_tokens),
        })
    except Exception as exc:
        log.error("Couldn't report Claude usage to the shared AI budget: %s", exc)
