"""Prospect classification: Claude (when configured) with a deterministic rules fallback.

The LLM is used only to classify and to point at evidence. It never supplies ARNs, phone numbers,
emails or registration details, and every product claim must quote text that actually appears in
the source pages — unverifiable claims are dropped.
"""

from datetime import datetime, timezone
from typing import Literal

import anthropic
from pydantic import BaseModel, Field
from rapidfuzz import fuzz
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import DistributorCategory, Product
from ..models import Organization, ProductSpecialization, SourceEvidence
from . import shared_budget, usage
from .org_batch import OrgBatch, load_evidence

CategoryLit = Literal[
    "AMFI-registered Mutual Fund Distributor", "Independent Financial Advisor", "Wealth Management Company",
    "PMS Distributor", "AIF Distributor", "Financial Product Distribution Firm", "Independent Wealth Advisor",
    "Multi-product Investment Distribution Firm", "Unclassified",
]
ProductLit = Literal["Mutual Funds", "PMS", "AIF", "Equity Advisory", "Broking", "Insurance", "Multi-product Wealth Distribution"]


class ProductClaim(BaseModel):
    product: ProductLit
    evidence_quote: str = Field(description="Verbatim quote (under 200 chars) from the source text supporting this product")


class Classification(BaseModel):
    categories: list[CategoryLit]
    products: list[ProductClaim]
    business_model: str = Field(description="One sentence (under 300 characters) on how the firm earns money / serves clients, from the text only")
    activity_status: Literal["active", "likely_active", "inactive", "unknown"]
    activity_evidence: str
    relevance: Literal["high", "medium", "low"]
    relevance_reason: str


SYSTEM_PROMPT = """You classify Indian financial-product distribution businesses for Niveshaay Investment \
Advisory, a SEBI-registered equity research and advisory firm looking for distribution partners who serve \
affluent and HNI investors with equity-oriented products (PMS, AIF, equity advisory, mutual funds).

Use only the supplied source text. Do not use outside knowledge about the firm and do not guess.
- categories: every category the text supports; "Unclassified" only if none is supported.
  "AMFI-registered Mutual Fund Distributor" requires the text to mention an ARN or AMFI registration.
- products: one entry per product the firm offers, each with a short verbatim quote from the text.
  Omit a product if you cannot quote supporting text.
- activity_status: "active" if the text shows current operations (recent dates, current offerings),
  "likely_active" if plausible but undated, "inactive" if it says the business closed, else "unknown".
- relevance for Niveshaay: "high" for PMS/AIF/wealth distributors serving HNI clients, "medium" for
  mutual fund distributors/IFAs with an equity client base, "low" for insurance-only, loans, or unrelated.
Never output contact details, registration numbers or any data not asked for."""


def _corpus(db: Session, org: Organization) -> tuple[str, str | None]:
    row = db.scalar(select(SourceEvidence).where(SourceEvidence.organization_id == org.id, SourceEvidence.field_name == "page_text")
                    .order_by(SourceEvidence.captured_at.desc()).limit(1))
    hints = db.scalars(select(SourceEvidence.field_value).where(
        SourceEvidence.organization_id == org.id, SourceEvidence.field_name.in_(["category_hint", "claimed_arn"]))).all()
    parts = [f"Business name: {org.name}"]
    if hints:
        parts.append("Directory/listing hints: " + "; ".join(sorted({h for h in hints if h}))[:1000])
    if row and row.field_value:
        parts.append(row.field_value)
    return "\n\n".join(parts), (row.source_url if row else org.website)


def _quote_supported(quote: str, corpus: str) -> bool:
    q = " ".join(quote.split()).lower()
    if len(q) < 4:
        return False
    c = " ".join(corpus.split()).lower()
    return q in c or fuzz.partial_ratio(q, c) >= 90


def classify_with_claude(db: Session, org: Organization, batch: OrgBatch | None = None) -> bool:
    s = get_settings()
    if not s.anthropic_api_key:
        return False
    # Behind the Niveshaay app its shared monthly ₹ limit is the only money limit; standalone, our own.
    if not shared_budget.is_shared() and not usage.within_budget(db, "anthropic", s.llm_daily_budget_usd):
        return False
    # Behind the Niveshaay app: also within its shared monthly AI budget (else: free rules fallback).
    if not shared_budget.claude_allowed():
        return False
    corpus, source_url = _corpus(db, org)
    if len(corpus) < 200:
        return False  # nothing substantive to classify; rules fallback handles name-only records
    client = anthropic.Anthropic(api_key=s.anthropic_api_key)
    response = client.messages.parse(
        model=s.llm_model,
        max_tokens=4000,
        system=SYSTEM_PROMPT,
        output_config={"effort": s.llm_effort},
        messages=[{"role": "user", "content": f"<source_text>\n{corpus[:20000]}\n</source_text>"}],
        output_format=Classification,
    )
    shared_budget.report("distributor-classify", s.llm_model, response.usage.input_tokens, response.usage.output_tokens)
    cost = (response.usage.input_tokens * s.llm_input_cost_per_mtok + response.usage.output_tokens * s.llm_output_cost_per_mtok) / 1_000_000
    usage.record(db, "anthropic", 1, cost)
    if response.stop_reason == "refusal" or response.parsed_output is None:
        return False
    result: Classification = response.parsed_output

    products = [p for p in result.products if _quote_supported(p.evidence_quote, corpus)]
    _apply(db, org, method="ai", categories=list(result.categories), source_url=source_url,
           products={p.product: p.evidence_quote for p in products}, business_model=result.business_model,
           activity=result.activity_status, relevance=result.relevance,
           relevance_reason=f"{result.relevance_reason} (activity: {result.activity_evidence})"[:2000], flush=batch is None)
    return True


def classify_with_rules(db: Session, org: Organization, batch: OrgBatch | None = None) -> None:
    evidence = batch.evidence(org.id) if batch is not None else load_evidence(db, org.id)
    products: dict[str, str] = {}
    source_url = org.website
    for e in evidence:
        if e.field_name.startswith("product:"):
            products.setdefault(e.field_name.split(":", 1)[1], e.excerpt or e.field_value or "")
            source_url = e.source_url or source_url
    hints = " ".join((e.field_value or "") for e in evidence if e.field_name == "category_hint").lower()
    has_arn = any(e.field_name == "claimed_arn" for e in evidence) or bool(org.registrations)
    name = org.name.lower()

    cats: list[str] = []
    if has_arn:
        cats.append(DistributorCategory.MFD)
    if Product.PMS in products:
        cats.append(DistributorCategory.PMS_DISTRIBUTOR)
    if Product.AIF in products:
        cats.append(DistributorCategory.AIF_DISTRIBUTOR)
    if "wealth" in name or "wealth management" in hints:
        cats.append(DistributorCategory.WEALTH_MGMT)
    if len([p for p in products if p != Product.MULTI_PRODUCT]) >= 3 or Product.MULTI_PRODUCT in products:
        cats.append(DistributorCategory.MULTI_PRODUCT)
    if not cats and (Product.MUTUAL_FUNDS in products or "financial" in hints or "advisor" in name or "adviser" in name):
        cats.append(DistributorCategory.IFA)
    if not cats:
        cats.append(DistributorCategory.UNCLASSIFIED)

    if {Product.PMS, Product.AIF, Product.EQUITY_ADVISORY} & set(products):
        relevance = "high"
    elif Product.MUTUAL_FUNDS in products or has_arn:
        relevance = "medium"
    else:
        relevance = "low"
    year = datetime.now().year
    copyright_years = [int(e.field_value) for e in evidence if e.field_name == "copyright_year" and (e.field_value or "").isdigit()]
    if copyright_years and max(copyright_years) >= year - 1:
        activity = "active"
    elif any(e.field_name == "website_reachable" for e in evidence) or any(
            (l.business_status or "").upper() == "OPERATIONAL" for l in org.locations):
        activity = "likely_active"
    else:
        activity = "unknown"
    _apply(db, org, method="rules", categories=cats, products=products, source_url=source_url,
           business_model=None, activity=activity, relevance=relevance,
           relevance_reason=f"Rules: products={sorted(products) or 'none'}, ARN claim={has_arn}", flush=batch is None)


def _apply(db: Session, org: Organization, method: str, categories: list[str], products: dict[str, str],
           source_url: str | None, business_model: str | None, activity: str, relevance: str, relevance_reason: str,
           flush: bool = True) -> None:
    # Keep categories already confirmed by official data (e.g. MFD from an AMFI import).
    keep = [c for c in (org.categories or []) if c == DistributorCategory.MFD and org.registrations]
    cats = list(dict.fromkeys([*keep, *categories]))
    if len(cats) > 1 and DistributorCategory.UNCLASSIFIED in cats:
        cats.remove(DistributorCategory.UNCLASSIFIED)
    org.categories = cats
    org.category = cats[0] if cats else DistributorCategory.UNCLASSIFIED
    org.business_model = (business_model or org.business_model or "")[:300] or None  # the column is String(300)
    org.activity_status = activity
    org.relevance = relevance
    org.relevance_reason = relevance_reason
    org.classification_method = method
    org.classified_at = datetime.now(timezone.utc)

    existing = {p.product: p for p in org.products}
    for product, quote in products.items():
        p = existing.get(product)
        if p is None:
            org.products.append(ProductSpecialization(product=product, confidence=0.8 if method == "ai" else 0.7,
                                                      evidence=quote[:1000], source_url=source_url, method=method))
        elif p.method != "manual":
            p.evidence, p.source_url, p.method = quote[:1000], source_url, method
    if flush:  # in a batch job the job's commit writes it
        db.flush()


def classify(db: Session, org: Organization, use_ai: bool = True, batch: OrgBatch | None = None) -> str:
    """With a batch (the batch jobs) the rules read the firm's evidence from it and nothing is flushed here."""
    if use_ai:
        try:
            if classify_with_claude(db, org, batch):
                return "ai"
        except anthropic.APIStatusError as e:
            if e.status_code < 500 and e.status_code != 429:
                raise
        except anthropic.APIConnectionError:
            pass
    classify_with_rules(db, org, batch)
    return "rules"
