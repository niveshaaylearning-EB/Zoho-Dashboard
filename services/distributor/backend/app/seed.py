"""Reference data: data-source catalogue (with compliance notes), default cities, bootstrap admin."""

import logging
import secrets

from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import get_settings
from .enums import Role, SourceKey
from .models import DataSource, User
from .security import hash_password
from .services.cities import seed_default_cities
from .services.communications import seed_tracks

log = logging.getLogger(__name__)

DATA_SOURCES = [
    (SourceKey.AMFI_IMPORT, "AMFI Locate Distributor (administrator-assisted import)", "official_registry",
     "https://www.amfiindia.com/terms-of-use", False,
     "An administrator searches amfiindia.com/locate-distributor in a normal browser and uploads the file the site's own "
     "download button produces. The application never calls AMFI's internal endpoints or automates the site. Residence "
     "phone numbers are not imported. An ARN confirms registration for mutual-fund distribution only."),
    (SourceKey.ARN_FEED, "Licensed ARN data feed", "official_registry", None, True,
     "Optional. Use only under a written data licence. Configure ARN_FEED_URL and ARN_FEED_TOKEN."),
    (SourceKey.GOOGLE_PLACES, "Google Places API (New)", "business_listing", "https://cloud.google.com/maps-platform/terms", True,
     "Place IDs stored indefinitely; other Places content is cached for PLACES_CACHE_DAYS and then purged unless corroborated "
     "by another source. Display Google attribution where Places content is shown."),
    (SourceKey.SEARCH_API, "Licensed web search API (Brave / Google CSE)", "search", "https://search.brave.com/help/api-terms", True,
     "API access only, no SERP scraping. Directory/aggregator results are logged but never crawled."),
    (SourceKey.WEBSITE, "Public company websites", "website", None, False,
     "Honest User-Agent with contact address, robots.txt obeyed, >=5s between requests per host, max 6 pages per site. "
     "Only contact details the firm publishes are extracted; emails are never guessed."),
    (SourceKey.LINKEDIN_IMPORT, "LinkedIn (manual research import)", "professional_network", "https://www.linkedin.com/legal/user-agreement", False,
     "No automated LinkedIn access. Team members may record publicly visible business information they reviewed "
     "themselves, with the profile/company page URL as source_url, via the CSV import."),
    (SourceKey.MANUAL, "Manual entry", "manual", None, False, "Requires a source URL for provenance."),
    (SourceKey.CSV_IMPORT, "CSV/Excel import", "manual", None, False, "Each row must carry a source_url."),
    (SourceKey.AMC_DISCLOSURE, "Public AMC / PMS-manager distributor disclosure lists", "official_disclosure", None, False,
     "Empanelled-distributor lists that fund houses publish as regulatory disclosures (APRN, address, contact). Downloaded "
     "once per publication with an honest User-Agent; sites that refuse automated access are skipped. An APRN listed by a "
     "fund house is evidence of PMS distribution, not a verification of AMFI ARN status."),
]


def seed(db: Session) -> None:
    existing = {d.key for d in db.scalars(select(DataSource))}
    for key, name, kind, terms, creds, notes in DATA_SOURCES:
        if key not in existing:
            db.add(DataSource(key=key, name=name, kind=kind, terms_url=terms, requires_credentials=creds, compliance_notes=notes))
    seed_default_cities(db)
    seed_tracks(db)

    if db.scalar(select(User.id).limit(1)) is None:
        s = get_settings()
        # Sign-in is by one-time code (email / verified WhatsApp) only; the stored password is random and unusable.
        db.add(User(email=s.bootstrap_admin_email.lower(), full_name="Administrator", role=Role.ADMIN,
                    password_hash=hash_password(secrets.token_urlsafe(32))))
    db.commit()
