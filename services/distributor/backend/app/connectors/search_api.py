"""Licensed web search APIs (no SERP scraping).

Providers:
- brave: Brave Search API (https://api.search.brave.com) — header X-Subscription-Token
- google_cse: Google Custom Search JSON API. Google has closed it to new customers; existing
  customers can use it until Google's announced shutdown date, so Brave is the default.

Search results are leads to *websites*, not prospects. A result only becomes a prospect after the
website enrichment step finds distributor evidence on the firm's own pages.
"""

from dataclasses import dataclass

import httpx

from ..config import get_settings
from ..services.normalization import NON_IDENTITY_DOMAINS, registered_domain

# Aggregators and directories whose terms generally prohibit automated extraction. We record the hit
# for manual review but never crawl these.
DIRECTORY_DOMAINS = NON_IDENTITY_DOMAINS | {
    "tradeindia.com", "exportersindia.com", "zaubacorp.com", "tofler.in", "glassdoor.co.in", "ambitionbox.com",
    "naukri.com", "quora.com", "reddit.com", "wikipedia.org", "economictimes.indiatimes.com", "moneycontrol.com",
    "valueresearchonline.com", "groww.in", "zerodha.com", "policybazaar.com", "paisabazaar.com",
}

DEFAULT_QUERY_TEMPLATES = [
    '"Mutual Fund Distributor" {city}', '"ARN registered" distributor {city}', '"PMS distributor" {city}',
    '"AIF distributor" {city}', '"Independent financial advisor" {city}', '"Wealth management" firm {city}',
    '"AMFI registered" mutual fund distributor {city}',
]


class SearchError(Exception):
    pass


@dataclass
class SearchHit:
    title: str
    url: str
    snippet: str
    domain: str | None
    is_directory: bool


class SearchProvider:
    name = "base"
    cost_per_request = 0.0

    def search(self, query: str, offset: int = 0) -> list[SearchHit]:
        raise NotImplementedError

    @staticmethod
    def _hit(title: str, url: str, snippet: str) -> SearchHit:
        d = registered_domain(url)
        return SearchHit(title=title or "", url=url, snippet=snippet or "", domain=d, is_directory=(d in DIRECTORY_DOMAINS) if d else True)


class BraveSearch(SearchProvider):
    name = "brave"

    def __init__(self, api_key: str, client: httpx.Client | None = None):
        self.api_key = api_key
        self.client = client or httpx.Client(timeout=30)
        self.cost_per_request = get_settings().search_cost_per_request_usd

    def search(self, query: str, offset: int = 0) -> list[SearchHit]:
        resp = self.client.get(
            "https://api.search.brave.com/res/v1/web/search",
            params={"q": query, "count": 20, "offset": offset, "country": "IN", "search_lang": "en"},
            headers={"X-Subscription-Token": self.api_key, "Accept": "application/json"},
        )
        if resp.status_code != 200:
            raise SearchError(f"Brave API {resp.status_code}: {resp.text[:300]}")
        results = (resp.json().get("web") or {}).get("results", [])
        return [self._hit(r.get("title"), r.get("url"), r.get("description")) for r in results if r.get("url")]


class GoogleCSE(SearchProvider):
    name = "google_cse"

    def __init__(self, api_key: str, cx: str, client: httpx.Client | None = None):
        self.api_key, self.cx = api_key, cx
        self.client = client or httpx.Client(timeout=30)
        self.cost_per_request = get_settings().search_cost_per_request_usd

    def search(self, query: str, offset: int = 0) -> list[SearchHit]:
        resp = self.client.get("https://www.googleapis.com/customsearch/v1",
                               params={"key": self.api_key, "cx": self.cx, "q": query, "start": offset + 1, "num": 10, "gl": "in"})
        if resp.status_code != 200:
            raise SearchError(f"Google CSE {resp.status_code}: {resp.text[:300]}")
        return [self._hit(i.get("title"), i.get("link"), i.get("snippet")) for i in resp.json().get("items", [])]


def get_provider() -> SearchProvider:
    s = get_settings()
    if s.search_provider == "google_cse":
        if not (s.google_cse_api_key and s.google_cse_cx):
            raise SearchError("GOOGLE_CSE_API_KEY and GOOGLE_CSE_CX are required for search_provider=google_cse")
        return GoogleCSE(s.google_cse_api_key, s.google_cse_cx)
    if not s.brave_search_api_key:
        raise SearchError("BRAVE_SEARCH_API_KEY is not configured")
    return BraveSearch(s.brave_search_api_key)


def provider_configured() -> bool:
    try:
        get_provider()
        return True
    except SearchError:
        return False
