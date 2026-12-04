import "server-only";

import { pool } from "@/db/client";
import { createStandardRevisionService } from "./standard-revision-store.mjs";

export type {
  CandidateRow,
  DistrictCode,
  EditionIdentity,
  EditionState,
  PublicRevisionEvidence,
  Revision,
  RevisionAction,
  RevisionDiff,
  RevisionEvidence,
  RevisionMember,
  RevisionRow,
  RevisionScope,
  StandardRevision,
  StandardEditionTerms,
  StandardRevisionSummary,
  StageRevisionInput,
} from "./standard-revision-store.mjs";

export { RevisionError, compareStandardRows, isOfficialRevisionEvidence } from "./standard-revision-store.mjs";

export const {
  listStandardEditions,
  getRevisionState,
  findStandardEdition,
  listStandardRevisions,
  getStandardRevision,
  stageStandardRevision,
  publishStandardRevision,
  holdStandardEdition,
  withdrawStandardRevision,
  rollbackStandardRevision,
} = createStandardRevisionService(pool);
