import type { Pool } from "pg";
import type { Course, Gender, StandardLevel } from "./domain";
import type { OfficialClass } from "./official-class-schema.mjs";

export type DistrictCode = "hokkaido" | "tohoku" | "kanto" | "hokuriku" | "shinetsu" |
  "tokai" | "kinki" | "chugoku" | "shikoku" | "kyushu";

export type RevisionScope = {
  course: Course;
  region: string | null;
  gender: Gender;
  ageMin: number;
  ageMax: number;
  gradeMin: number | null;
  gradeMax: number | null;
  eventCode: string;
};

export type RevisionRow = RevisionScope & {
  id: string;
  meetId: string;
  timeMs: number;
  sourceId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CandidateRow = Omit<RevisionScope, "region" | "gradeMin" | "gradeMax"> &
  Partial<Pick<RevisionScope, "region" | "gradeMin" | "gradeMax">> & {
    id?: string;
    timeMs: number;
    sourceId?: string | null;
  };

export type PublicRevisionEvidence = {
  title: string;
  url: string | null;
  observedAt: string | null;
  sha256: string | null;
  pages: number[] | null;
  recordedAt?: string | null;
  confirmedOn?: string | null;
  verifiedAt?: string | null;
  kind?: "monitor_original" | "manual_original" | "manual_reference" | "legacy_reference" | "manual_transcription";
};

export type RevisionEvidence = PublicRevisionEvidence & {
  id: string;
  bodyBase64?: string;
  mediaType?: string;
  verification?: Record<string, unknown>;
  inherited?: boolean;
};

export type EvidenceInput = Pick<RevisionEvidence, "title"> &
  Partial<Omit<RevisionEvidence, "kind" | "confirmedOn" | "verifiedAt" | "inherited">> &
  { kind?: Exclude<PublicRevisionEvidence["kind"], "legacy_reference"> };

export type EditionIdentity = {
  level: StandardLevel;
  season: number;
  name: string;
  venue?: string | null;
  district?: DistrictCode | null;
  round?: string | null;
};

export type EditionState = Required<EditionIdentity> & {
  id: string;
  identityKey: string;
  version: number;
  activeRevisionId: string | null;
  displayRevisionId: string | null;
  held: boolean;
  holdReason: string | null;
  holdScopes: RevisionScope[] | null;
  updatedAt: string;
  courses: Course[];
};

export type RevisionMember = {
  id: string;
  course: Course;
  meetDate?: string | null;
  meetEndDate?: string | null;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};

export type StandardEditionTerms = {
  kind?: "open" | "selection" | "development";
  requiresEligibilityCheck?: true;
  bothCourses?: true;
  eligibilityPeriod?: { start: string; end: string };
  round?: string;
  tie?: "allowed" | "not_allowed" | "unknown";
  eligibility?: string;
  selection?: string;
  qualificationYear?: number;
  sourceUrl?: string;
};

export type RevisionDiff = {
  added: RevisionRow[];
  removed: RevisionRow[];
  changed: Array<{ before: RevisionRow; after: RevisionRow }>;
  termsChanged: Array<{
    course: Course;
    before: StandardEditionTerms | null;
    after: StandardEditionTerms | null;
    officialClasses?: { before: OfficialClass[]; after: OfficialClass[] };
  }>;
};

export type StandardRevision = {
  id: string;
  editionId: string;
  baseVersion: number;
  baseRevisionId: string | null;
  status: "candidate" | "published" | "withdrawn";
  origin: "legacy" | "manual" | "monitor" | "bootstrap";
  actor: string;
  reason: string;
  createdAt: string;
  effectiveOn: string | null;
  evidence: RevisionEvidence[];
  rows: RevisionRow[];
  members: RevisionMember[];
  diff: RevisionDiff;
  contentHash: string | null;
  sourceHashes: string[];
};

export type Revision = StandardRevision;

export type StandardRevisionSummary = Omit<StandardRevision, "evidence" | "rows" | "members" | "diff" | "contentHash" | "sourceHashes"> & {
  evidence: PublicRevisionEvidence[];
  counts: { added: number; removed: number; changed: number; termsChanged: number };
};

export type RevisionErrorCode = "invalid" | "not_found" | "conflict" | "not_effective" |
  "unverified" | "withdrawn" | "already_seen" | "ambiguous";

export class RevisionError extends Error {
  readonly code: RevisionErrorCode;
  constructor(code: RevisionErrorCode, message: string);
}

type ExpectedChange = {
  editionId: string;
  expectedVersion: number;
  actor: string;
  reason: string;
};

export type RevisionAction = ExpectedChange & { revisionId: string };

export type StageRevisionInput = (ExpectedChange | (Omit<ExpectedChange, "editionId"> & { edition: EditionIdentity })) & {
  origin: "manual" | "monitor";
  rows: CandidateRow[];
  members?: Array<Pick<RevisionMember, "course"> & Partial<RevisionMember>>;
  evidence: EvidenceInput[];
  effectiveOn?: string | null;
};

export function createStandardRevisionService(pool: Pool): {
  listStandardEditions(): Promise<EditionState[]>;
  getRevisionState(editionId: string): Promise<EditionState | null>;
  findStandardEdition(input: EditionIdentity & { course?: Course; courses?: Course[] }): Promise<EditionState | null>;
  listStandardRevisions(editionId: string): Promise<StandardRevisionSummary[]>;
  getStandardRevision(editionId: string, revisionId: string): Promise<StandardRevision | null>;
  stageStandardRevision(input: StageRevisionInput): Promise<StandardRevision>;
  publishStandardRevision(input: RevisionAction & {
    mode?: "automatic" | "manual"; attested?: boolean;
  }): Promise<EditionState>;
  holdStandardEdition(input: ExpectedChange & { held: boolean; holdScopes?: RevisionScope[] | null }): Promise<EditionState>;
  withdrawStandardRevision(input: RevisionAction): Promise<EditionState>;
  rollbackStandardRevision(input: RevisionAction): Promise<EditionState>;
};

export function compareStandardRows(
  before: RevisionRow[], after: RevisionRow[],
  beforeMembers?: RevisionMember[], afterMembers?: RevisionMember[],
): RevisionDiff;
export function isOfficialRevisionEvidence(source: RevisionEvidence): boolean;
