"""Google Places API (New) Text Search connector.

Terms note (Google Maps Platform Service Specific Terms): place IDs may be stored indefinitely;
other Places content (name, address, phone, website) may only be cached temporarily. We therefore
tag Places-derived values with an expiry (PLACES_CACHE_DAYS) and the purge job removes or refreshes
them unless the same value was corroborated by a non-Google source such as the firm's own website.
Have counsel confirm the cache window against your Google agreement before scaling.
"""

from dataclasses import dataclass

import httpx

from ..config import get_settings
from ..enums import SourceKey
from ..services.ingest import RawProspect

SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
DETAILS_URL = "https://places.googleapis.com/v1/places/{place_id}"
FIELD_MASK = ",".join([
    "places.id", "places.displayName", "places.formattedAddress", "places.addressComponents", "places.websiteUri",
    "places.nationalPhoneNumber", "places.internationalPhoneNumber", "places.googleMapsUri", "places.types",
    "places.primaryTypeDisplayName", "places.businessStatus", "nextPageToken",
])

DEFAULT_KEYWORDS = [
    "Mutual Fund Distributor", "Mutual Fund Advisor", "Independent Financial Advisor", "Wealth Management Services",
    "Investment Distribution Company", "PMS Distributor", "AIF Distributor", "Wealth Advisory Firm",
    "Financial Planning Firm", "Investment Consultant",
]


class PlacesError(Exception):
    pass


@dataclass
class PlacesPage:
    prospects: list[RawProspect]
    next_page_token: str | None
    raw_count: int


class GooglePlacesConnector:
    source_key = SourceKey.GOOGLE_PLACES

    def __init__(self, api_key: str | None = None, client: httpx.Client | None = None):
        s = get_settings()
        self.api_key = api_key or s.google_places_api_key
        if not self.api_key:
            raise PlacesError("GOOGLE_PLACES_API_KEY is not configured")
        self.ttl_days = s.places_cache_days
        self.client = client or httpx.Client(timeout=30)

    def search(self, query: str, page_token: str | None = None) -> PlacesPage:
        body: dict = {"textQuery": query, "pageSize": 20, "regionCode": "IN", "languageCode": "en"}
        if page_token:
            body["pageToken"] = page_token
        resp = self.client.post(SEARCH_URL, json=body, headers={
            "X-Goog-Api-Key": self.api_key, "X-Goog-FieldMask": FIELD_MASK, "Content-Type": "application/json",
        })
        if resp.status_code != 200:
            raise PlacesError(f"Places API {resp.status_code}: {resp.text[:300]}")
        data = resp.json()
        places = data.get("places", [])
        return PlacesPage([self._to_prospect(p, query) for p in places], data.get("nextPageToken"), len(places))

    def _to_prospect(self, p: dict, query: str) -> RawProspect:
        comps = {t: c.get("longText") for c in p.get("addressComponents", []) for t in c.get("types", [])}
        phone = p.get("internationalPhoneNumber") or p.get("nationalPhoneNumber")
        return RawProspect(
            name=(p.get("displayName") or {}).get("text") or "Unknown",
            source_key=self.source_key,
            source_url=p.get("googleMapsUri"),
            website=p.get("websiteUri"),
            phones=[phone] if phone else [],
            address=p.get("formattedAddress"),
            city=comps.get("locality") or comps.get("administrative_area_level_3"),
            state=comps.get("administrative_area_level_1"),
            pincode=comps.get("postal_code"),
            google_place_id=p.get("id"),
            maps_url=p.get("googleMapsUri"),
            business_status=p.get("businessStatus"),
            category_hint=(p.get("primaryTypeDisplayName") or {}).get("text") or ",".join(p.get("types", [])[:3]),
            excerpt=f"Google Places text search: '{query}'",
            content_ttl_days=self.ttl_days,
        )
