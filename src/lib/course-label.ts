import { type Course } from "@/lib/domain";

export const COURSE_LABELS: Record<Course, string> = {
  SCM: "短水路 (25m)",
  LCM: "長水路 (50m)",
  ANY: "水路区分なし",
};

export const COURSE_ANY_DESCRIPTION =
  "「水路区分なし」の標準記録については、対象となる水路を公式要項でご確認ください。";

export function formatCourseStandardRecordLabel(course: Course): string {
  return `${COURSE_LABELS[course]}の標準記録`;
}
