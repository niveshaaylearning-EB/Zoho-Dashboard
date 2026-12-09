"""What the per-firm steps of the batch jobs read from the database, loaded once for a batch of firms.

scoring.compute, review.refresh_review_reasons, arn_verification.verify_org / sync_org_status and the rules
classifier each ran their own queries for every firm: about 15 round trips per firm, which over a remote
database (~20 ms each) made the daily ARN re-check of 80,000 firms take hours. Given an OrgBatch they read
from it instead. Each kind of data (evidence, registrations, lead scores, duplicate candidates) is loaded for
the whole batch with one query, the first time any firm in it needs that kind. Called without a batch (the
API endpoints, one firm at a time) they query the database as before.

A batch is a snapshot taken when each kind is first read. Code that changes those rows while a batch is in
use keeps it current through: link_registration() / add_registration() for registrations, reload_evidence()
after adding a firm's evidence (and flushing), and set_current_score() for a new current lead score (done
by scoring.compute itself). Nothing else the batched steps read is changed by the jobs.
"""

from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session, selectinload

from ..models import DistributorRegistration, DuplicateCandidate, LeadScore, Organization, SourceEvidence

BATCH_SIZE = 200
# The collections the batched steps use, loaded with the firms (one query each per batch).
ORG_LOADS = (selectinload(Organization.products), selectinload(Organization.locations),
             selectinload(Organization.contacts), selectinload(Organization.registrations))


@dataclass(frozen=True)
class Evidence:
    """One evidence row of a firm. Page text (the only large values) is left out: field_value and excerpt are
    None for page_text rows, which nothing here reads."""
    source_key: str
    field_name: str
    field_value: str | None
    excerpt: str | None
    source_url: str | None
    captured_at: datetime


def _evidence_select():
    page_text = SourceEvidence.field_name == "page_text"
    return select(SourceEvidence.organization_id, SourceEvidence.source_key, SourceEvidence.field_name,
                  case((page_text, None), else_=SourceEvidence.field_value),
                  case((page_text, None), else_=SourceEvidence.excerpt),
                  SourceEvidence.source_url, SourceEvidence.captured_at).order_by(SourceEvidence.id)


def load_evidence(db: Session, org_id: int) -> list[Evidence]:
    """A single firm's evidence (flushed rows only, as with any query here: the session doesn't autoflush)."""
    return [Evidence(*r[1:]) for r in db.execute(_evidence_select().where(SourceEvidence.organization_id == org_id))]


def load_orgs(db: Session, ids: Sequence[int], loads=ORG_LOADS) -> list[Organization]:
    """The firms with these ids, in id order, with their collections, in one query per collection."""
    if not ids:
        return []
    return list(db.scalars(select(Organization).where(Organization.id.in_(list(ids))).order_by(Organization.id).options(*loads)))


def batches(db: Session, ids: Sequence[int], size: int = BATCH_SIZE, loads=ORG_LOADS) -> Iterator[tuple[list[Organization], "OrgBatch"]]:
    """(firms, their OrgBatch) for the given ids, `size` firms at a time."""
    ids = list(ids)
    for i in range(0, len(ids), size):
        orgs = load_orgs(db, ids[i:i + size], loads)
        yield orgs, OrgBatch(db, orgs)


class OrgBatch:
    def __init__(self, db: Session, orgs: Sequence[Organization]):
        self.db = db
        self.ids = [o.id for o in orgs]
        self._members = set(self.ids)
        self._evidence: dict[int, list[Evidence]] | None = None
        self._regs: dict[int, list[DistributorRegistration]] | None = None
        self._by_arn: dict[str, DistributorRegistration | None] | None = None
        self._scores: dict[int, list[LeadScore]] | None = None
        self._overrides: dict[int, LeadScore] | None = None
        self._dups: set[int] | None = None

    def _check(self, org_id: int) -> None:
        if org_id not in self._members:
            raise KeyError(f"organization {org_id} is not in this batch")

    # ------------------------------------------------------------ evidence
    def evidence(self, org_id: int) -> list[Evidence]:
        self._check(org_id)
        if self._evidence is None:
            self._evidence = defaultdict(list)
            for r in self.db.execute(_evidence_select().where(SourceEvidence.organization_id.in_(self.ids))):
                self._evidence[r[0]].append(Evidence(*r[1:]))
        return self._evidence.get(org_id, [])

    def reload_evidence(self, org_id: int) -> None:
        """After adding evidence for a firm (and flushing it): read that firm's evidence again."""
        self._check(org_id)
        if self._evidence is not None:
            self._evidence[org_id] = load_evidence(self.db, org_id)

    def claimed_arns(self, org_id: int) -> list[str]:
        return sorted({e.field_value for e in self.evidence(org_id) if e.field_name == "claimed_arn" and e.field_value})

    # ------------------------------------------------------------ registrations
    def regs(self, org_id: int) -> list[DistributorRegistration]:
        """The registrations linked to the firm, in id order."""
        self._check(org_id)
        if self._regs is None:
            self._regs = defaultdict(list)
            for r in self.db.scalars(select(DistributorRegistration).where(DistributorRegistration.organization_id.in_(self.ids))
                                     .order_by(DistributorRegistration.id)):
                self._regs[r.organization_id].append(r)
        return self._regs.get(org_id, [])

    def link_registration(self, org_id: int, reg: DistributorRegistration) -> None:
        """reg.organization_id was just set to this firm."""
        lst = self.regs(org_id)
        if reg not in lst:
            self._regs[org_id] = sorted([*lst, reg], key=lambda r: r.id or 0)

    def registration(self, arn: str) -> DistributorRegistration | None:
        """The registration with this ARN, or None. Loaded for every ARN the batch's firms claim, at once."""
        if self._by_arn is None:
            claimed = {a for oid in self.ids for a in self.claimed_arns(oid)}
            self._by_arn = dict.fromkeys(claimed)
            if claimed:
                for r in self.db.scalars(select(DistributorRegistration).where(DistributorRegistration.arn.in_(claimed))):
                    self._by_arn[r.arn] = r
        if arn not in self._by_arn:  # not claimed by a firm in this batch: look it up on its own
            self._by_arn[arn] = self.db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
        return self._by_arn[arn]

    def add_registration(self, reg: DistributorRegistration) -> None:
        """A registration created while the batch is in use (e.g. by the licensed feed)."""
        if self._by_arn is not None:
            self._by_arn[reg.arn] = reg

    # ------------------------------------------------------------ lead scores
    def _load_scores(self) -> None:
        latest_override = (select(func.max(LeadScore.id)).where(LeadScore.organization_id.in_(self.ids),
                                                                LeadScore.override_score.is_not(None))
                           .group_by(LeadScore.organization_id))
        self._scores, self._overrides = defaultdict(list), {}
        for s in self.db.scalars(select(LeadScore).where(LeadScore.organization_id.in_(self.ids),
                                                         or_(LeadScore.is_current.is_(True), LeadScore.id.in_(latest_override)))
                                 .order_by(LeadScore.id)):
            if s.is_current:
                self._scores[s.organization_id].append(s)
            if s.override_score is not None:
                self._overrides[s.organization_id] = s  # ascending ids: the last one is the latest

    def current_scores(self, org_id: int) -> list[LeadScore]:
        """The firm's current lead score rows, oldest first (normally one)."""
        self._check(org_id)
        if self._scores is None:
            self._load_scores()
        return self._scores.get(org_id, [])

    def latest_override(self, org_id: int) -> LeadScore | None:
        """The firm's most recent lead score row carrying an override, current or not."""
        self._check(org_id)
        if self._scores is None:
            self._load_scores()
        return self._overrides.get(org_id)

    def set_current_score(self, org_id: int, score: LeadScore) -> None:
        self.current_scores(org_id)
        self._scores[org_id] = [score]

    # ------------------------------------------------------------ duplicate candidates
    def has_pending_duplicate(self, org_id: int) -> bool:
        self._check(org_id)
        if self._dups is None:
            self._dups = set()
            for a, b in self.db.execute(select(DuplicateCandidate.org_a_id, DuplicateCandidate.org_b_id).where(
                    DuplicateCandidate.status == "pending",
                    or_(DuplicateCandidate.org_a_id.in_(self.ids), DuplicateCandidate.org_b_id.in_(self.ids)))):
                self._dups.update((a, b))
        return org_id in self._dups
