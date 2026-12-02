import {
  GradeRecord,
  HomeworkSubmission,
  MonthlyGradebookRecord,
  MonthlySubjectGradesDoc,
  MonthlySubjectStudentManualScores,
  Question,
  getQuestionTimestamp,
} from '../services/appData';
import { resolveSubjectItem } from '../services/authService';

// Strict Yemeni Subject Grading Constants (4 Components ONLY, Total = 100)
export const MAX_HOMEWORK_SCORE = 20;
export const MAX_ORAL_SCORE = 20;
export const MAX_WRITTEN_SCORE = 40;
export const MAX_BEHAVIOR_SCORE = 20;
export const MAX_MONTH_TOTAL = 100;
export const MAX_TERM_RESULT = 20;
export const HOMEWORK_QUESTION_POINTS = 5;

export type GradeComponentKey = 'homework' | 'oral' | 'written' | 'behavior';

export const COMPONENT_MAX_MAP: Record<GradeComponentKey, number> = {
  homework: MAX_HOMEWORK_SCORE,
  oral: MAX_ORAL_SCORE,
  written: MAX_WRITTEN_SCORE,
  behavior: MAX_BEHAVIOR_SCORE,
};

export const COMPONENT_LABELS_AR: Record<GradeComponentKey, string> = {
  homework: 'الواجب',
  oral: 'الشفهي',
  written: 'التحريري',
  behavior: 'السلوك',
};

export interface TermDefinition {
  id: 'term1' | 'term2';
  label: string;
  outcomeLabel: string;
  months: [string, string, string];
}

export const TERM_DEFINITIONS: TermDefinition[] = [
  {
    id: 'term1',
    label: 'الفترة الأولى (3 شهور)',
    outcomeLabel: 'المحصلة الأولى',
    months: ['يوليو', 'أغسطس', 'سبتمبر'],
  },
  {
    id: 'term2',
    label: 'الفترة الثانية (3 شهور)',
    outcomeLabel: 'المحصلة الثانية',
    months: ['أكتوبر', 'نوفمبر', 'ديسمبر'],
  },
];

export function normalizeAcademicMonthName(monthName?: string): string {
  const clean = (monthName || '').trim();
  if (clean === 'اغسطس') return 'أغسطس';
  if (clean === 'اكتوبر') return 'أكتوبر';
  if (clean === 'ابريل') return 'أبريل';
  return clean;
}

export function resolveTermDefinitionForMonth(monthName?: string): TermDefinition {
  const clean = normalizeAcademicMonthName(monthName);
  const found = TERM_DEFINITIONS.find((t) => t.months.includes(clean));
  if (found) return found;
  return TERM_DEFINITIONS[0];
}

export function canonicalSubjectForGrading(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '';
  return resolveSubjectItem(clean)?.nameAr || clean;
}

export function roundToOneDecimal(num: number): number {
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 10) / 10;
}

export function formatScoreNumber(num: number | null | undefined): string {
  if (num === null || num === undefined || !Number.isFinite(num)) return '—';
  const rounded = roundToOneDecimal(num);
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Strictly validates a single homework question score: ONLY 5 (correct) or 0 (wrong).
 * Rejects half-points, fractions, negative numbers, or any number other than 0 or 5.
 */
export function validateSingleHomeworkQuestionScore(score: unknown): {
  valid: boolean;
  value: number;
  error?: string;
} {
  const num = Number(score);
  if (typeof score === 'boolean' || score === '' || score === null || score === undefined || !Number.isFinite(num)) {
    return {
      valid: false,
      value: 0,
      error: 'درجة السؤال الواحد يجب أن تكون إما 5 (صح) أو 0 (خطأ) فقط.',
    };
  }
  if (num !== 0 && num !== HOMEWORK_QUESTION_POINTS) {
    return {
      valid: false,
      value: 0,
      error: 'ممنوع إدخال نصف درجة أو كسر أو أي رقم غير 0 أو 5 للسؤال الواحد في الواجب.',
    };
  }
  return { valid: true, value: num };
}

/**
 * Strictly validates a monthly component score against its max limit (20 / 20 / 40 / 20)
 * and ensures obtained <= max and obtained >= 0.
 */
export function validateMonthlyComponentScore(
  component: GradeComponentKey,
  rawValue: unknown
): {
  valid: boolean;
  value: number | null;
  error?: string;
} {
  if (rawValue === '' || rawValue === null || rawValue === undefined) {
    return { valid: true, value: null };
  }
  const num = Number(rawValue);
  const max = COMPONENT_MAX_MAP[component];
  const label = COMPONENT_LABELS_AR[component];
  if (!Number.isFinite(num)) {
    return {
      valid: false,
      value: null,
      error: `يرجى إدخال رقم صحيح في خانة (${label}).`,
    };
  }
  if (num < 0) {
    return {
      valid: false,
      value: null,
      error: `خطأ إدخال: درجة (${label}) لا يمكن أن تكون أقل من 0.`,
    };
  }
  if (num > max) {
    return {
      valid: false,
      value: null,
      error: `خطأ إدخال: درجة (${label}) المدخلة (${num}) أكبر من النهاية العظمى (${max}). يُمنع الحفظ.`,
    };
  }
  return { valid: true, value: roundToOneDecimal(num) };
}

/**
 * Single Monthly Homework Formula (NO daily formula):
 * homeworkMonthlyScore (out of 20) = (totalCorrectInMonth / totalGivenInMonth) * 20
 * Guard against 0/0: returns 0 without error.
 * Guard against obtained > total: blocks/clamps and marks error.
 */
export function calculateMonthlyHomeworkGrade(
  correctCount: number,
  givenCount: number
): {
  correctCount: number;
  givenCount: number;
  obtainedPoints: number;
  totalPoints: number;
  scoreOutOf20: number;
  hasInvariantError: boolean;
  error?: string;
} {
  const safeGiven = Math.max(0, Math.floor(Number(givenCount) || 0));
  const safeCorrect = Math.max(0, Math.floor(Number(correctCount) || 0));

  if (safeGiven === 0) {
    return {
      correctCount: 0,
      givenCount: 0,
      obtainedPoints: 0,
      totalPoints: 0,
      scoreOutOf20: 0,
      hasInvariantError: safeCorrect > 0,
      error: safeCorrect > 0 ? 'خطأ: عدد الإجابات الصحيحة أكبر من عدد الأسئلة المعطاة.' : undefined,
    };
  }

  if (safeCorrect > safeGiven) {
    return {
      correctCount: safeGiven,
      givenCount: safeGiven,
      obtainedPoints: safeGiven * HOMEWORK_QUESTION_POINTS,
      totalPoints: safeGiven * HOMEWORK_QUESTION_POINTS,
      scoreOutOf20: MAX_HOMEWORK_SCORE,
      hasInvariantError: true,
      error: 'خطأ: عدد الأسئلة الصحيحة أكبر من مجموع الأسئلة المعطاة.',
    };
  }

  const rawScore = (safeCorrect / safeGiven) * MAX_HOMEWORK_SCORE;
  const scoreOutOf20 = Math.min(MAX_HOMEWORK_SCORE, Math.max(0, roundToOneDecimal(rawScore)));
  return {
    correctCount: safeCorrect,
    givenCount: safeGiven,
    obtainedPoints: safeCorrect * HOMEWORK_QUESTION_POINTS,
    totalPoints: safeGiven * HOMEWORK_QUESTION_POINTS,
    scoreOutOf20,
    hasInvariantError: false,
  };
}

export interface DailyMotivationalHomeworkResult {
  correctCount: number;
  givenCount: number;
  answeredCount: number;
  scoreOutOf20: number;
  message: string;
  tier: 'hero' | 'excellent' | 'encourage';
}

/**
 * Daily Motivational Homework Score (STRICTLY FOR DISPLAY & MOTIVATION ONLY):
 * Never averaged or used in monthly calculation.
 * Formula: (correctInDay / givenInDay) * 20
 * Guard against 0/0: returns 0 without error.
 */
export function calculateDailyMotivationalHomeworkScore(
  correctInDay: number,
  givenInDay: number,
  answeredInDay?: number
): DailyMotivationalHomeworkResult {
  const safeGiven = Math.max(0, Math.floor(Number(givenInDay) || 0));
  const safeCorrect = Math.min(safeGiven, Math.max(0, Math.floor(Number(correctInDay) || 0)));
  const safeAnswered = Math.min(
    safeGiven,
    Math.max(safeCorrect, Math.floor(Number(answeredInDay ?? safeCorrect) || 0))
  );

  const scoreOutOf20 =
    safeGiven === 0
      ? 0
      : Math.min(MAX_HOMEWORK_SCORE, Math.max(0, roundToOneDecimal((safeCorrect / safeGiven) * MAX_HOMEWORK_SCORE)));

  let message = 'حاول مرة ثانية، تقدر 💪';
  let tier: 'hero' | 'excellent' | 'encourage' = 'encourage';
  if (scoreOutOf20 >= 20) {
    message = 'بطل! 20 من 20 🎉';
    tier = 'hero';
  } else if (scoreOutOf20 >= 15) {
    message = 'ممتاز! ⭐';
    tier = 'excellent';
  }

  return {
    correctCount: safeCorrect,
    givenCount: safeGiven,
    answeredCount: safeAnswered,
    scoreOutOf20,
    message,
    tier,
  };
}

export interface StudentMonthComponentSummary {
  month: string;
  homeworkCorrectCount: number;
  homeworkGivenCount: number;
  homeworkScore: number; // out of 20
  deliveryDaysCount: number; // Informational ONLY, never a score
  oralScore: number | null; // out of 20
  writtenScore: number | null; // out of 40
  behaviorScore: number | null; // out of 20
  monthTotal: number; // out of 100
  isComplete: boolean; // true when all manual components (oral, written, behavior) are entered (or month closed with scores)
  isClosed: boolean;
  principalUnlockedEdit: boolean;
  unlockedBy?: string;
}

export interface TermOutcomeResult {
  isComplete: boolean;
  completedMonthsCount: number;
  sumOfThreeMonths: number | null;
  averageOutOf100: number | null;
  outcomeOutOf20: number | null;
  displayText: string;
}

/**
 * Calculates Term Outcome (المحصلة من 20):
 * Formula: ((Month1 + Month2 + Month3) / 3) / 5
 * ONLY computed when all 3 months are complete; otherwise returns "بانتظار اكتمال 3 شهور".
 */
export function calculateTermOutcome(
  months: Array<{ isComplete: boolean; monthTotal: number }>
): TermOutcomeResult {
  const completed = months.filter((m) => m.isComplete);
  if (months.length < 3 || completed.length < 3) {
    return {
      isComplete: false,
      completedMonthsCount: completed.length,
      sumOfThreeMonths: null,
      averageOutOf100: null,
      outcomeOutOf20: null,
      displayText: 'بانتظار اكتمال 3 شهور',
    };
  }

  const firstThree = months.slice(0, 3);
  const sum = roundToOneDecimal(
    firstThree.reduce((acc, m) => acc + Math.min(MAX_MONTH_TOTAL, Math.max(0, m.monthTotal)), 0)
  );
  const avg = sum / 3;
  const outcome = Math.min(MAX_TERM_RESULT, Math.max(0, roundToOneDecimal(avg / 5)));

  return {
    isComplete: true,
    completedMonthsCount: 3,
    sumOfThreeMonths: sum,
    averageOutOf100: roundToOneDecimal(avg),
    outcomeOutOf20: outcome,
    displayText: `${formatScoreNumber(outcome)} / 20`,
  };
}

export function getRatingForMonthScore(scoreOutOf100: number, hasData: boolean): {
  rating: string;
  badgeColor: string;
} {
  if (!hasData) {
    return { rating: 'لم يُرصد', badgeColor: 'bg-slate-100 text-slate-700 border-slate-200' };
  }
  if (scoreOutOf100 >= 90) {
    return { rating: 'ممتاز (أ)', badgeColor: 'bg-emerald-50 text-emerald-900 border-emerald-200' };
  }
  if (scoreOutOf100 >= 80) {
    return { rating: 'جيد جداً (ب)', badgeColor: 'bg-[#EEF5FC] text-[#1F5AAA] border-[#C6DCF2]' };
  }
  if (scoreOutOf100 >= 65) {
    return { rating: 'جيد (ج)', badgeColor: 'bg-amber-50 text-amber-900 border-amber-200' };
  }
  if (scoreOutOf100 >= 50) {
    return { rating: 'مقبول (د)', badgeColor: 'bg-orange-50 text-orange-900 border-orange-200' };
  }
  return { rating: 'ضعيف (هـ)', badgeColor: 'bg-rose-50 text-rose-800 border-rose-200' };
}

function hashShortAscii(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function buildSubjectGradeDocId(
  schoolId: string,
  grade: string,
  subject: string,
  month: string,
  year: number = 2026
): string {
  const cleanSchool = (schoolId || 'sch')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24) || 'sch';
  const cleanGrade = String(grade || 'all').replace(/[^a-zA-Z0-9]/g, '').slice(0, 6) || 'all';
  const subjHash = hashShortAscii(canonicalSubjectForGrading(subject));
  const monthHash = hashShortAscii((month || '').trim());
  return `sg_${cleanSchool}_${cleanGrade}_${subjHash}_${monthHash}_${year}`;
}

export function resolveItemAcademicMonth(item: any): string {
  if (item?.month && typeof item.month === 'string' && item.month.trim()) {
    return normalizeAcademicMonthName(item.month);
  }
  const ts = getQuestionTimestamp(item) || (item?.date ? Date.parse(item.date) : 0) || 0;
  if (!ts) return 'نوفمبر';
  const m = new Date(ts).getMonth();
  const map: Record<number, string> = {
    6: 'يوليو',
    7: 'أغسطس',
    8: 'سبتمبر',
    9: 'أكتوبر',
    10: 'نوفمبر',
    11: 'ديسمبر',
    0: 'يناير',
    1: 'فبراير',
    2: 'مارس',
    3: 'أبريل',
    4: 'مايو',
    5: 'يونيو',
  };
  return map[m] || 'نوفمبر';
}

function getLocalDayKey(ts: number): string {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSameGrade(a?: string, b?: string): boolean {
  const ga = String(a || '').trim();
  const gb = String(b || '').trim();
  if (!ga || !gb) return true;
  return ga === gb;
}

/**
 * Computes a complete student summary for a specific (grade, subject, month)
 * combining:
 * 1) Class-wide homework given count + student correct count (0 or 5 points per question)
 * 2) Delivery days count (info only)
 * 3) Manual monthly scores (oral/20, written/40, behavior/20) from MonthlySubjectGradesDoc or Archived Gradebook
 * 4) Month closed & Principal unlock state
 */
export function computeStudentSubjectMonthSummary(params: {
  studentCode: string;
  schoolId: string;
  grade: string;
  subject: string;
  month: string;
  allQuestions: Question[];
  allGrades: GradeRecord[];
  allSubmissions: HomeworkSubmission[];
  archivedGradebooks: MonthlyGradebookRecord[];
  subjectGradeDocs: MonthlySubjectGradesDoc[];
}): StudentMonthComponentSummary {
  const {
    studentCode,
    schoolId,
    grade,
    subject,
    month,
    allQuestions,
    allGrades,
    allSubmissions,
    archivedGradebooks,
    subjectGradeDocs,
  } = params;

  const normSchool = (schoolId || '').trim().toLowerCase();
  const normCode = (studentCode || '').trim().toLowerCase();
  const targetSubj = canonicalSubjectForGrading(subject);
  const targetMonth = (month || '').trim();

  // 1. Find manual scores doc (`sg_*`) and archived gradebook (`gb_*`) for this (grade, subject, month)
  const sgDoc = subjectGradeDocs.find(
    (d) =>
      (!d.schoolId || d.schoolId.trim().toLowerCase() === normSchool) &&
      isSameGrade(d.grade, grade) &&
      canonicalSubjectForGrading(d.subject) === targetSubj &&
      (d.month || '').trim() === targetMonth
  );

  const gbDoc = archivedGradebooks.find(
    (a) =>
      (!a.schoolId || a.schoolId.trim().toLowerCase() === normSchool) &&
      isSameGrade(a.grade, grade) &&
      canonicalSubjectForGrading(a.subject) === targetSubj &&
      (a.month || '').trim() === targetMonth
  );

  const gbStudentRow = gbDoc?.roster?.find(
    (r) => (r.code || '').trim().toLowerCase() === normCode
  );

  const sgStudentEntry: MonthlySubjectStudentManualScores | undefined = sgDoc?.students
    ? Object.values(sgDoc.students).find(
        (st) => (st.studentCode || '').trim().toLowerCase() === normCode
      ) || sgDoc.students[studentCode]
    : undefined;

  const isClosed = Boolean(sgDoc?.isClosed || gbDoc);
  const principalUnlockedEdit = Boolean(sgDoc?.principalUnlockedEdit);

  // 2. Build class-wide set of unique homework questions given in this (grade, subject, month)
  const classQuestionKeys = new Set<string>();
  const addClassQuestionKey = (q: { id?: string; questionText?: string; text?: string }) => {
    const cleanText = (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const key = q.id ? `id:${q.id}` : cleanText ? `txt:${cleanText}` : '';
    if (key) classQuestionKeys.add(key);
  };

  allQuestions.forEach((q) => {
    if ((q.schoolId || '').trim().toLowerCase() !== normSchool) return;
    if (!isSameGrade(q.grade || q.class, grade)) return;
    if (canonicalSubjectForGrading(q.subject) !== targetSubj) return;
    if (resolveItemAcademicMonth(q) !== targetMonth) return;
    addClassQuestionKey(q);
  });

  if (gbDoc?.questions && Array.isArray(gbDoc.questions)) {
    gbDoc.questions.forEach((q) => {
      if (canonicalSubjectForGrading(q.subject || targetSubj) !== targetSubj) return;
      addClassQuestionKey(q);
    });
  }

  // Also include any homework questionIds from class-wide grades/submissions in this month
  // so deleted questions that students answered are still counted in totalGivenInMonth
  const isClassSubjectMonthRecord = (r: {
    schoolId?: string;
    grade?: string;
    class?: string;
    subject?: string;
    subjectName?: string;
    month?: string;
    createdAt?: any;
    timestamp?: number;
    date?: string;
  }) => {
    if (r.schoolId && r.schoolId.trim().toLowerCase() !== normSchool) return false;
    if (!isSameGrade(r.grade || r.class, grade)) return false;
    if (canonicalSubjectForGrading(r.subjectName || r.subject) !== targetSubj) return false;
    return resolveItemAcademicMonth(r) === targetMonth;
  };

  const monthGradesAllStudents = allGrades.filter(isClassSubjectMonthRecord);
  const monthSubsAllStudents = allSubmissions.filter(isClassSubjectMonthRecord);

  monthGradesAllStudents.forEach((g) => {
    if (g.questionId) {
      classQuestionKeys.add(`id:${g.questionId}`);
    }
  });
  monthSubsAllStudents.forEach((s) => {
    if (s.questionId) {
      classQuestionKeys.add(`id:${s.questionId}`);
    }
  });

  // 3. Evaluate this specific student's correct questions and delivery days in this month
  const studentQuestionScores = new Map<string, number>();
  const studentDeliveryDays = new Set<string>();

  monthGradesAllStudents.forEach((g, idx) => {
    if ((g.studentCode || '').trim().toLowerCase() !== normCode) return;
    const key = g.questionId ? `id:${g.questionId}` : `grade:${g.id || idx}`;
    if (!g.questionId) {
      classQuestionKeys.add(key);
    }
    const rawScore = Number(g.obtained !== undefined ? g.obtained : (g.score ?? 0));
    const isCorrect = rawScore >= HOMEWORK_QUESTION_POINTS || rawScore > 0 && Number(g.total ?? g.maxScore ?? 5) > 0 && rawScore >= Number(g.total ?? g.maxScore ?? 5);
    const prev = studentQuestionScores.get(key) ?? 0;
    studentQuestionScores.set(key, Math.max(prev, isCorrect ? HOMEWORK_QUESTION_POINTS : 0));

    const ts = getQuestionTimestamp(g) || (g.date ? Date.parse(g.date) : 0);
    if (ts > 0) studentDeliveryDays.add(getLocalDayKey(ts));
  });

  monthSubsAllStudents.forEach((s, idx) => {
    if ((s.studentCode || '').trim().toLowerCase() !== normCode) return;
    const ts = getQuestionTimestamp(s);
    if (ts > 0) studentDeliveryDays.add(getLocalDayKey(ts));

    if (s.status === 'graded' || s.status === 'تم التصحيح' || typeof s.score === 'number') {
      const key = s.questionId ? `id:${s.questionId}` : `sub:${s.id || idx}`;
      if (!s.questionId) {
        classQuestionKeys.add(key);
      }
      const rawScore = Number(s.score ?? 0);
      const isCorrect = s.isCorrect === true || rawScore >= HOMEWORK_QUESTION_POINTS;
      const prev = studentQuestionScores.get(key) ?? 0;
      studentQuestionScores.set(key, Math.max(prev, isCorrect ? HOMEWORK_QUESTION_POINTS : 0));
    }
  });

  let liveCorrectCount = 0;
  studentQuestionScores.forEach((val) => {
    if (val >= HOMEWORK_QUESTION_POINTS) liveCorrectCount += 1;
  });

  const liveGivenCount = classQuestionKeys.size;

  // Prefer live/merged calculation when questions/records exist, or fallback to archived snapshot
  const useArchivedHwSnapshot =
    liveGivenCount === 0 &&
    gbStudentRow &&
    typeof gbStudentRow.homeworkGivenCount === 'number' &&
    gbStudentRow.homeworkGivenCount > 0;

  const finalGiven = useArchivedHwSnapshot
    ? Number(gbStudentRow?.homeworkGivenCount || 0)
    : liveGivenCount;
  const finalCorrect = useArchivedHwSnapshot
    ? Math.min(Number(gbStudentRow?.homeworkCorrectCount || 0), finalGiven)
    : Math.min(liveCorrectCount, finalGiven);

  const hwCalc = calculateMonthlyHomeworkGrade(finalCorrect, finalGiven);

  const deliveryDaysCount =
    studentDeliveryDays.size > 0
      ? studentDeliveryDays.size
      : Number(gbStudentRow?.deliveryDaysCount || 0);

  // Manual component scores (from sgDoc first, fallback to archived gbDoc student row)
  const oralRaw =
    sgStudentEntry?.oralScore !== undefined
      ? sgStudentEntry.oralScore
      : gbStudentRow?.oralScore !== undefined
      ? gbStudentRow.oralScore
      : null;
  const writtenRaw =
    sgStudentEntry?.writtenScore !== undefined
      ? sgStudentEntry.writtenScore
      : gbStudentRow?.writtenScore !== undefined
      ? gbStudentRow.writtenScore
      : null;
  const behaviorRaw =
    sgStudentEntry?.behaviorScore !== undefined
      ? sgStudentEntry.behaviorScore
      : gbStudentRow?.behaviorScore !== undefined
      ? gbStudentRow.behaviorScore
      : null;

  const oralScore =
    oralRaw !== null && Number.isFinite(Number(oralRaw))
      ? Math.min(MAX_ORAL_SCORE, Math.max(0, roundToOneDecimal(Number(oralRaw))))
      : null;
  const writtenScore =
    writtenRaw !== null && Number.isFinite(Number(writtenRaw))
      ? Math.min(MAX_WRITTEN_SCORE, Math.max(0, roundToOneDecimal(Number(writtenRaw))))
      : null;
  const behaviorScore =
    behaviorRaw !== null && Number.isFinite(Number(behaviorRaw))
      ? Math.min(MAX_BEHAVIOR_SCORE, Math.max(0, roundToOneDecimal(Number(behaviorRaw))))
      : null;

  const isComplete = oralScore !== null && writtenScore !== null && behaviorScore !== null;
  const monthTotal = Math.min(
    MAX_MONTH_TOTAL,
    roundToOneDecimal(
      hwCalc.scoreOutOf20 + (oralScore ?? 0) + (writtenScore ?? 0) + (behaviorScore ?? 0)
    )
  );

  return {
    month: targetMonth,
    homeworkCorrectCount: hwCalc.correctCount,
    homeworkGivenCount: hwCalc.givenCount,
    homeworkScore: hwCalc.scoreOutOf20,
    deliveryDaysCount,
    oralScore,
    writtenScore,
    behaviorScore,
    monthTotal,
    isComplete,
    isClosed,
    principalUnlockedEdit,
    unlockedBy: sgDoc?.unlockedBy,
  };
}

/**
 * Computes today's motivational homework score for a specific (student, subject, dayKey).
 * Strictly for daily display & student motivation card — never used in monthly grade formula.
 */
export function computeStudentSubjectDailyHomeworkStats(params: {
  studentCode: string;
  schoolId: string;
  grade: string;
  subject: string;
  dayKey?: string;
  allQuestions: Question[];
  allGrades: GradeRecord[];
  allSubmissions: HomeworkSubmission[];
  localAnswers?: Record<string, { isCorrect: boolean; timestamp?: number }>;
}): DailyMotivationalHomeworkResult {
  const {
    studentCode,
    schoolId,
    grade,
    subject,
    dayKey = getLocalDayKey(Date.now()),
    allQuestions,
    allGrades,
    allSubmissions,
    localAnswers = {},
  } = params;

  const normSchool = (schoolId || '').trim().toLowerCase();
  const normCode = (studentCode || '').trim().toLowerCase();
  const targetSubj = canonicalSubjectForGrading(subject);

  const dayQuestionKeys = new Set<string>();
  const questionIdToKey = new Map<string, string>();

  allQuestions.forEach((q) => {
    if ((q.schoolId || '').trim().toLowerCase() !== normSchool) return;
    if (!isSameGrade(q.grade || q.class, grade)) return;
    if (canonicalSubjectForGrading(q.subject) !== targetSubj) return;
    const ts = getQuestionTimestamp(q);
    if (!ts || getLocalDayKey(ts) !== dayKey) return;
    const cleanText = (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const key = q.id ? `id:${q.id}` : cleanText ? `txt:${cleanText}` : '';
    if (key) {
      dayQuestionKeys.add(key);
      if (q.id) questionIdToKey.set(q.id, key);
    }
  });

  const answeredKeys = new Set<string>();
  const correctKeys = new Set<string>();

  const matchesDayGradeOrSub = (r: {
    schoolId?: string;
    grade?: string;
    class?: string;
    subject?: string;
    subjectName?: string;
    createdAt?: any;
    timestamp?: number;
    date?: string;
  }) => {
    if (r.schoolId && r.schoolId.trim().toLowerCase() !== normSchool) return false;
    if (!isSameGrade(r.grade || r.class, grade)) return false;
    if (canonicalSubjectForGrading(r.subjectName || r.subject) !== targetSubj) return false;
    const ts = getQuestionTimestamp(r) || (r.date ? Date.parse(r.date) : 0);
    if (!ts) return false;
    return getLocalDayKey(ts) === dayKey;
  };

  allGrades.filter(matchesDayGradeOrSub).forEach((g, idx) => {
    if ((g.studentCode || '').trim().toLowerCase() !== normCode) return;
    const key = g.questionId ? questionIdToKey.get(g.questionId) || `id:${g.questionId}` : `grade:${g.id || idx}`;
    if (g.questionId) dayQuestionKeys.add(key);
    answeredKeys.add(key);
    const rawScore = Number(g.obtained !== undefined ? g.obtained : (g.score ?? 0));
    const isCorrect =
      rawScore >= HOMEWORK_QUESTION_POINTS ||
      (rawScore > 0 && Number(g.total ?? g.maxScore ?? 5) > 0 && rawScore >= Number(g.total ?? g.maxScore ?? 5));
    if (isCorrect) correctKeys.add(key);
  });

  allSubmissions.filter(matchesDayGradeOrSub).forEach((s, idx) => {
    if ((s.studentCode || '').trim().toLowerCase() !== normCode) return;
    if (s.status === 'graded' || s.status === 'تم التصحيح' || typeof s.score === 'number') {
      const key = s.questionId ? questionIdToKey.get(s.questionId) || `id:${s.questionId}` : `sub:${s.id || idx}`;
      if (s.questionId) dayQuestionKeys.add(key);
      answeredKeys.add(key);
      const rawScore = Number(s.score ?? 0);
      const isCorrect = s.isCorrect === true || rawScore >= HOMEWORK_QUESTION_POINTS;
      if (isCorrect) correctKeys.add(key);
    }
  });

  Object.entries(localAnswers).forEach(([qId, entry]) => {
    if (!entry) return;
    const key = questionIdToKey.get(qId) || `id:${qId}`;
    const qMatchesSubject = allQuestions.some(
      (q) => q.id === qId && canonicalSubjectForGrading(q.subject) === targetSubj
    );
    if (!qMatchesSubject && !dayQuestionKeys.has(key)) return;
    const ts = entry.timestamp || Date.now();
    if (getLocalDayKey(ts) !== dayKey && !dayQuestionKeys.has(key)) return;
    dayQuestionKeys.add(key);
    answeredKeys.add(key);
    if (entry.isCorrect) correctKeys.add(key);
  });

  return calculateDailyMotivationalHomeworkScore(
    correctKeys.size,
    dayQuestionKeys.size,
    answeredKeys.size
  );
}
