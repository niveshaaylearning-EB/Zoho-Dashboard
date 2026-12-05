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
     "Team members may record publicly visible business information they reviewed themselves, with the profile/company "
     "page URL as source_url, via the CSV import. (Automated look-ups go through the separate 'LinkedIn via Apify' source.)"),
    (SourceKey.LINKEDIN_APIFY, "LinkedIn via Apify (HarvestAPI actors, no LinkedIn login)", "professional_network",
     "https://www.linkedin.com/legal/user-agreement", True,
     "Enabled by Niveshaay's decision of 2026-12-05. Through a third-party Apify actor that reads public LinkedIn data "
     "without logging in to any LinkedIn account. Per firm: its company page, then only people whose CURRENT title there is "
     "in the chosen role groups (owners/decision makers, sales & partnership heads, investment & product heads, wealth & "
     "relationship managers), at most APIFY_PEOPLE_PER_FIRM people. Stored: name, title, profile link, city; no emails, "
     "phones or photos. Claude sees job titles, tenure and city only, never names. Every Apify run has a hard per-run "
     "spend cap and runs only within APIFY_MONTHLY_BUDGET_USD. Delete a person on request; disable this source to stop."),
    (SourceKey.MANUAL, "Manual entry", "manual", None, False, "Requires a source URL for provenance."),
    (SourceKey.CSV_IMPORT, "CSV/Excel import", "manual", None, False, "Each row must carry a source_url."),
    (SourceKey.AMC_DISCLOSURE, "Public AMC / PMS-manager distributor disclosure lists", "official_disclosure", None, False,
     "Empanelled-distributor lists that fund houses publish as regulatory disclosures (APRN, address, contact). Downloaded "
     "once per publication with an honest User-Agent; sites that refuse automated access are skipped. An APRN listed by a "
     "fund house is evidence of PMS distribution, not a verification of AMFI ARN status."),
]


def seed(db: Session) -> None:
    existing = {d.key: d for d in db.scalars(select(DataSource))}
    for key, name, kind, terms, creds, notes in DATA_SOURCES:
        if key not in existing:
            db.add(DataSource(key=key, name=name, kind=kind, terms_url=terms, requires_credentials=creds, compliance_notes=notes))
        else:
            # The description and compliance notes are set only here (never in the app), so keep them current;
            # whether a source is switched on is left as the admin set it.
            d = existing[key]
            d.name, d.compliance_notes = name, notes
    seed_default_cities(db)
    seed_tracks(db)

    if db.scalar(select(User.id).limit(1)) is None:
        s = get_settings()
        # Sign-in is by one-time code (email / verified WhatsApp) only; the stored password is random and unusable.
        db.add(User(email=s.bootstrap_admin_email.lower(), full_name="Administrator", role=Role.ADMIN,
                    password_hash=hash_password(secrets.token_urlsafe(32))))
    db.commit()
