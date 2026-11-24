// Shapes returned by /api/expo (see apps/api/src/routes/expo.ts).

export interface ProductScore {
  score: number;
  breakdown: { key: string; weight: number; score: number; evidence: string; explicit: boolean }[];
  rationale: string;
}

export interface ExpoScores {
  equity: ProductScore;
  aif: ProductScore;
  distribution: ProductScore;
  overall: number;
  confidence: number;
  priority: string;
  audience: { segment: string; basis: "explicit" | "inferred"; evidence: string }[];
  audienceUnknowns: string[];
}

export interface ExpoRecommendation {
  products: string[];
  participation: string[];
  verdict: string;
  nextAction: string;
  risks: string[];
  researchGaps: string[];
  costConsiderations: string;
  needsResearch: boolean;
}

export interface ExpoReport {
  executive_verdict: string;
  summary: string;
  verified_facts: { fact: string; source_url: string }[];
  audience: string;
  equity_basket: string;
  aif: string;
  distribution: string;
  participation: string;
  known_costs: string[];
  estimated_costs: string[];
  scenarios: { conservative: string; moderate: string; aggressive: string };
  risks_and_gaps: string[];
  reasons_to_attend: string[];
  reasons_to_skip: string[];
  action_plan: string[];
  generatedAt?: string;
}

export interface ExpoEvent {
  id: string;
  seriesId: string | null;
  name: string;
  description: string | null;
  categories: string[];
  startDate: string | null;
  endDate: string | null;
  dateTextOriginal: string | null;
  city: string | null;
  state: string | null;
  venue: string | null;
  organizer: string | null;
  officialUrl: string | null;
  registrationUrl: string | null;
  exhibitorUrl: string | null;
  sponsorshipUrl: string | null;
  speakingUrl: string | null;
  audienceSegments: string[];
  expectedAttendance: number | null;
  ticketPrice: number | null;
  exhibitionPrice: number | null;
  sponsorshipPrice: number | null;
  currency: string | null;
  registrationDeadline: string | null;
  eventStatus: string;
  verificationStatus: string;
  confidence: Record<string, number>;
  fieldEvidence: Record<string, string[]>;
  missingFields: string[];
  conflicts: string[];
  scores: ExpoScores | null;
  overallScore: number | null;
  priority: string | null;
  recommendation: ExpoRecommendation | null;
  report: ExpoReport | null;
  pipelineStatus: string;
  ownerId: string | null;
  nextAction: string | null;
  nextActionDue: string | null;
  rejectionReason: string | null;
  costs: Record<string, number | string | null>;
  roiAssumptions: Record<string, number | null>;
  outcome: Record<string, number | string | boolean | null> | null;
  possibleDuplicateOf: string | null;
  firstDiscoveredAt: string;
  lastSeenAt: string;
  lastVerifiedAt: string | null;
  lastScoredAt: string | null;
}

export interface ExpoRun {
  id: string;
  runType: string;
  status: string;
  queryCount: number;
  resultsCount: number;
  candidatesCount: number;
  extractedCount: number;
  newEventsCount: number;
  updatedCount: number;
  duplicatesCount: number;
  errors: string[];
  searchCostInr: number;
  aiCostInr: number;
  log: string[];
  startedAt: string;
  endedAt: string | null;
}

export interface ExpoSource {
  id: string;
  name: string;
  url: string;
  sourceType: string;
  method: string;
  priority: number;
  cadenceDays: number;
  status: string;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  notes: string | null;
}

export interface ExpoNotification {
  id: string;
  eventId: string | null;
  type: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
}
