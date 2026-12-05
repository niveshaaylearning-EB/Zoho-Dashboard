"""LinkedIn company pages and people through Apify (HarvestAPI actors; no LinkedIn login is used).

Paid per run and per result, so every call here is bounded:
- each run carries Apify's own hard cap (maxTotalChargeUsd), sized to the most the run can cost;
- before a run, this month's spend as Apify reports it, plus that most-possible cost, must stay
  within APIFY_MONTHLY_BUDGET_USD (and within the account's own monthly limit);
- runs are serialised (one at a time in this process), so two can't both pass the check and overspend.

Used by services/linkedin_people.py. Only names, titles, profile links and city come back into the
app (short profiles, no email search, no photos are kept).
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field

import httpx

from ..config import get_settings

API = "https://api.apify.com/v2"
APIFY_MIN_RUN_CAP_USD = 0.05  # Apify refuses a smaller per-run cap

# Free-plan prices (USD) of the events these actors charge, used only to size each run's cap and
# the pre-run budget check; what was actually spent is read back from the run itself.
COMPANY_SEARCH_START, COMPANY_SEARCH_PER_RESULT = 0.002, 0.002
EMPLOYEES_START, EMPLOYEES_PER_PROFILE = 0.02, 0.003

_run_lock = threading.Lock()


class ApifyError(Exception):
    def __init__(self, message: str, cost_usd: float = 0.0):
        super().__init__(message)
        self.cost_usd = cost_usd


class BudgetExceeded(ApifyError):
    pass


@dataclass
class RunResult:
    items: list[dict] = field(default_factory=list)
    cost_usd: float = 0.0
    run_id: str | None = None


def _events_cost(run: dict) -> float:
    """The run's charged events at the actor's event prices (the highest tier, if prices are tiered)."""
    events = ((run.get("pricingInfo") or {}).get("pricingPerEvent") or {}).get("actorChargeEvents") or {}
    total = 0.0
    for name, count in (run.get("chargedEventCounts") or {}).items():
        ev = events.get(name) or {}
        tiers = [t.get("tieredEventPriceUsd") or 0 for t in (ev.get("eventTieredPricingUsd") or {}).values()]
        total += (count or 0) * max([ev.get("eventPriceUsd") or 0, *tiers])
    return total


def company_search_max_cost(max_items: int) -> float:
    return COMPANY_SEARCH_START + COMPANY_SEARCH_PER_RESULT * max_items


def employees_max_cost(max_items: int) -> float:
    return EMPLOYEES_START + EMPLOYEES_PER_PROFILE * max_items


class ApifyLinkedIn:
    def __init__(self, token: str, client: httpx.Client | None = None):
        if not token:
            raise ApifyError("APIFY_API_TOKEN is not configured")
        self.client = client or httpx.Client(timeout=60, headers={"Authorization": f"Bearer {token}"})
        self.s = get_settings()

    # ------------------------------------------------------------------ spend
    def month_usage(self) -> tuple[float, float | None]:
        """(USD spent this billing month, the account's own monthly limit) as Apify reports them."""
        r = self.client.get(f"{API}/users/me/limits")
        if r.status_code != 200:
            raise ApifyError(f"Apify account check failed ({r.status_code}): {r.text[:200]}")
        d = r.json()["data"]
        return float(d.get("current", {}).get("monthlyUsageUsd") or 0.0), d.get("limits", {}).get("maxMonthlyUsageUsd")

    def budget(self) -> dict:
        used, account_limit = self.month_usage()
        cap = self.s.apify_monthly_budget_usd
        if account_limit is not None:
            cap = min(cap, float(account_limit))
        return {"month_used_usd": round(used, 4), "month_cap_usd": round(cap, 2), "remaining_usd": round(max(0.0, cap - used), 4),
                "app_budget_usd": self.s.apify_monthly_budget_usd, "account_limit_usd": account_limit}

    # ------------------------------------------------------------------ runs
    def _run(self, actor: str, actor_input: dict, max_cost: float) -> RunResult:
        with _run_lock:
            b = self.budget()
            if b["remaining_usd"] < max_cost:
                raise BudgetExceeded(
                    f"This month's Apify budget doesn't cover it: ${b['month_used_usd']:.2f} of ${b['month_cap_usd']:.2f} used, "
                    f"this step can cost up to ${max_cost:.3f}.")
            cap = max(APIFY_MIN_RUN_CAP_USD, round(max_cost + 0.005, 3))
            r = self.client.post(f"{API}/acts/{actor}/runs", params={"waitForFinish": 240, "maxTotalChargeUsd": cap},
                                 json=actor_input, timeout=270)
            if r.status_code not in (200, 201):
                raise ApifyError(f"Apify refused the run ({r.status_code}): {r.text[:300]}")
            run = r.json()["data"]
            deadline = time.monotonic() + 300
            while run.get("status") in ("READY", "RUNNING") and time.monotonic() < deadline:
                rr = self.client.get(f"{API}/actor-runs/{run['id']}", params={"waitForFinish": 60}, timeout=90)
                run = rr.json()["data"]
            if run.get("status") in ("READY", "RUNNING"):
                self.client.post(f"{API}/actor-runs/{run['id']}/abort")
                raise ApifyError("The Apify run took too long and was stopped", self._final_cost(run))
            cost = self._final_cost(run)
            if run.get("status") != "SUCCEEDED":
                raise ApifyError(f"Apify run {run.get('status', '').lower()}: {run.get('statusMessage') or ''}".strip(), cost)
            items = self.client.get(f"{API}/datasets/{run['defaultDatasetId']}/items", params={"clean": 1, "format": "json"})
            if items.status_code != 200:
                raise ApifyError(f"Couldn't read the Apify results ({items.status_code})", cost)
            return RunResult(items=items.json(), cost_usd=cost, run_id=run.get("id"))

    def _final_cost(self, run: dict) -> float:
        """What a finished run cost. Apify settles its usage figure gradually after the run ends (the
        start fee first), so that figure can briefly read low: on 2026-12-05 a company search read
        $0.001 at the end and settled at $0.007. The events a run charged are final once it has
        ended, and priced at the actor's event prices they matched the settled charge exactly. So the
        cost is the larger of the two, read from the run as it stands now."""
        for attempt in range(4):
            try:
                run = self.client.get(f"{API}/actor-runs/{run['id']}").json()["data"]
            except Exception:  # noqa: BLE001 — use the run object we already have
                pass
            usd = max(float(run.get("usageTotalUsd") or 0.0), _events_cost(run))
            if usd > 0:
                return round(usd, 4)
            if attempt < 3:
                time.sleep(2)  # nothing recorded yet (every run has at least a start fee)
        return 0.0

    # ------------------------------------------------------------------ actors
    def search_companies(self, query: str, max_items: int = 5) -> RunResult:
        return self._run(self.s.apify_company_search_actor,
                         {"scraperMode": "short", "searchQuery": query, "locations": ["India"], "maxItems": max_items},
                         company_search_max_cost(max_items))

    def company_employees(self, company_url: str, job_titles: list[str], max_items: int) -> RunResult:
        return self._run(self.s.apify_employees_actor,
                         {"profileScraperMode": "Short ($4 per 1k)", "companies": [company_url], "jobTitles": job_titles,
                          "locations": ["India"], "maxItems": max_items},
                         employees_max_cost(max_items))


def get_client() -> ApifyLinkedIn:
    return ApifyLinkedIn(get_settings().apify_api_token or "")


def configured() -> bool:
    return bool(get_settings().apify_api_token)
