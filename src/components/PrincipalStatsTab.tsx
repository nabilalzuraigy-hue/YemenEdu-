import React, { useState, useEffect } from 'react';
import {
  CheckSquare,
  Clock,
  BookOpen,
  Star,
  GraduationCap,
  FileText,
  Users,
  BarChart3,
  CalendarDays,
  Archive,
  Info,
  Check,
  ChevronDown,
  ChevronLeft,
  Activity,
  AlertTriangle,
  Megaphone,
  CheckCircle2,
  Eye,
  Lock,
  Unlock,
  ShieldCheck,
} from 'lucide-react';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import {
  ACADEMIC_YEAR_FULL_AR,
  Announcement,
  HomeworkSubmission,
  Question,
  STANDARD_GRADE_OPTIONS,
  appDataService,
  DailyStatsArchiveRecord,
  MonthlyReportRecord,
  MonthlyGradebookRecord,
  MonthlySubjectGradesDoc,
  MonthlySubjectStudentManualScores,
  doesAnnouncementMatchGrade,
  formatAnnouncementTargetGradesAr,
  formatArabicDateTime,
  getGradeLabelAr,
  getQuestionTimestamp,
  getCurrentAcademicMonth,
  formatDayKeyFromTimestamp,
  normalizeGradeCode,
} from '../services/appData';
import { authService, ActivationCodeRecord } from '../services/authService';
import {
  buildSubjectGradeDocId,
  canonicalSubjectForGrading,
  computeStudentSubjectMonthSummary,
} from '../utils/gradingEngine';
import {
  formatArabicSchoolName,
  formatRelativeTimeAr,
  getSchoolPrincipalName,
  isGenericPrincipalSender,
  isSimulationAnnouncement,
  cleanPersonName,
} from '../utils/schoolDisplay';

interface PrincipalStatsTabProps {
  submissions: HomeworkSubmission[];
  announcements?: Announcement[];
  schoolId?: string;
  schoolName?: string;
  principalName?: string;
  onOpenStatsArchive?: () => void;
}

const ACADEMIC_MONTHS = [
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
] as const;

const CUMULATIVE_CHART_MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'أغسطس',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
] as const;

const MONTH_NAME_TO_JS_INDEX: Record<string, number> = {
  'يناير': 0,
  'فبراير': 1,
  'مارس': 2,
  'أبريل': 3,
  'مايو': 4,
  'يونيو': 5,
  'يوليو': 6,
  'أغسطس': 7,
  'سبتمبر': 8,
  'أكتوبر': 9,
  'نوفمبر': 10,
  'ديسمبر': 11,
};

const GLASS_CARD_CLASS =
  'rounded-2xl bg-white border border-[#DCE7F3] shadow-[0_4px_14px_rgba(26,58,95,0.05)]';

export const PrincipalStatsTab: React.FC<PrincipalStatsTabProps> = ({
  submissions: initialSubmissions,
  announcements = [],
  schoolId,
  schoolName = '',
  principalName = '',
  onOpenStatsArchive,
}) => {
  const displaySchoolName = formatArabicSchoolName(schoolName, schoolId);
  const [reportMode, setReportMode] = useState<'weekly' | 'monthly' | 'cumulative'>('weekly');
  const [hoveredPoint, setHoveredPoint] = useState<number | null>(null);
  const [selectedGradeCode, setSelectedGradeCode] = useState<string>('7');
  const [circularScopeFilter, setCircularScopeFilter] = useState<'all' | 'grade'>('all');
  const [selectedCircularStatId, setSelectedCircularStatId] = useState<string>('latest');
  const [expandedCircularDetails, setExpandedCircularDetails] = useState<boolean>(false);
  const [liveSubmissions, setLiveSubmissions] = useState<HomeworkSubmission[]>(initialSubmissions);
  const [liveQuestions, setLiveQuestions] = useState<Question[]>([]);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [showAllActivities, setShowAllActivities] = useState(false);

  // Monthly Reports & Daily Auto-Archive State
  const currentYear = Math.max(2026, new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getCurrentAcademicMonth());
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [archivedReports, setArchivedReports] = useState<MonthlyReportRecord[]>([]);
  const [dailyArchivedStats, setDailyArchivedStats] = useState<DailyStatsArchiveRecord[]>([]);
  const [subjectGradeDocs, setSubjectGradeDocs] = useState<MonthlySubjectGradesDoc[]>([]);
  const [gbArchives, setGbArchives] = useState<MonthlyGradebookRecord[]>([]);
  const [togglingLockId, setTogglingLockId] = useState<string | null>(null);
  const [closedMonthsScope, setClosedMonthsScope] = useState<'grade' | 'all'>('grade');
  const [latestRolloverTs, setLatestRolloverTs] = useState<number>(0);
  const [registeredSchoolStudents, setRegisteredSchoolStudents] = useState<ActivationCodeRecord[]>(() =>
    schoolId
      ? authService
          .getRegisteredCodes()
          .filter(
            (c) =>
              c.role === 'student' &&
              (c.schoolId || '').trim().toLowerCase() === schoolId.trim().toLowerCase()
          )
      : []
  );
  const [registeredSchoolTeachers, setRegisteredSchoolTeachers] = useState<ActivationCodeRecord[]>(() =>
    schoolId
      ? authService
          .getRegisteredCodes()
          .filter(
            (c) =>
              c.role === 'teacher' &&
              (c.schoolId || '').trim().toLowerCase() === schoolId.trim().toLowerCase()
          )
      : []
  );
  const [isArchiving, setIsArchiving] = useState(false);
  const [archiveSuccessMsg, setArchiveSuccessMsg] = useState<string | null>(null);

  // Sync registered student and teacher codes reactively
  useEffect(() => {
    if (!schoolId) {
      setRegisteredSchoolStudents([]);
      setRegisteredSchoolTeachers([]);
      return;
    }
    const normSchool = schoolId.trim().toLowerCase();
    const syncCodes = () => {
      const codes = authService
        .getRegisteredCodes()
        .filter((c) => (c.schoolId || '').trim().toLowerCase() === normSchool);
      setRegisteredSchoolStudents(codes.filter((c) => c.role === 'student'));
      setRegisteredSchoolTeachers(codes.filter((c) => c.role === 'teacher'));
    };
    syncCodes();
    return authService.subscribe(syncCodes);
  }, [schoolId]);

  // Real-time Firestore sync for submissions strictly filtered by schoolId
  useEffect(() => {
    if (!schoolId) {
      setLiveSubmissions([]);
      return;
    }

    const normalizedSchool = schoolId.trim().toLowerCase();
    try {
      const q = query(collection(db, 'submissions'), where('schoolId', '==', schoolId));
      const unsub = onSnapshot(
        q,
        (snap) => {
          if (snap.empty) {
            setLiveSubmissions([]);
          } else {
            const list = snap.docs
              .map((docSnap) => ({
                id: docSnap.id,
                ...docSnap.data(),
              } as HomeworkSubmission))
              .filter((s) => (s.schoolId || '').trim().toLowerCase() === normalizedSchool);
            setLiveSubmissions(list);
          }
        },
        () => {
          setLiveSubmissions(
            initialSubmissions.filter(
              (s) => (s.schoolId || '').trim().toLowerCase() === normalizedSchool
            )
          );
        }
      );

      return () => unsub();
    } catch {
      setLiveSubmissions(
        initialSubmissions.filter(
          (s) => (s.schoolId || '').trim().toLowerCase() === normalizedSchool
        )
      );
    }
  }, [schoolId, initialSubmissions]);

  // Real-time listener for archived monthlyReports & daily_stats_archive in Firestore
  useEffect(() => {
    if (!schoolId) return;
    try {
      const qRep = query(collection(db, 'monthlyReports'), where('schoolId', '==', schoolId));
      const unsub = onSnapshot(
        qRep,
        (snap) => {
          const allDocs = snap.docs.map((d) => d.data() as any);
          setArchivedReports(
            allDocs.filter(
              (r) =>
                r.recordType !== 'daily_stats_archive' &&
                r.recordType !== 'teacher_activities_archive' &&
                r.recordType !== 'monthly_homework_archive' &&
                r.recordType !== 'school_activities_archive'
            ) as MonthlyReportRecord[]
          );
          setDailyArchivedStats(
            (allDocs.filter((r) => r.recordType === 'daily_stats_archive') as DailyStatsArchiveRecord[]).sort(
              (a, b) => (b.dayKey || '').localeCompare(a.dayKey || '')
            )
          );
        },
        () => {}
      );
      return () => unsub();
    } catch {}
  }, [schoolId]);

  // Listen to teacher rollover metadata, sg_* 4-component subject grades, and gb_* archived gradebooks
  useEffect(() => {
    if (!schoolId) {
      setSubjectGradeDocs([]);
      setGbArchives([]);
      return;
    }
    const normSchool = schoolId.trim().toLowerCase();
    try {
      const qGb = query(collection(db, 'monthlyGradebooks'), where('schoolId', '==', schoolId));
      const unsub = onSnapshot(
        qGb,
        (snap) => {
          let maxTs = 0;
          const sgList: MonthlySubjectGradesDoc[] = [];
          const gbList: MonthlyGradebookRecord[] = [];
          snap.docs.forEach((d) => {
            const data = d.data() as any;
            if (data.schoolId && String(data.schoolId).trim().toLowerCase() !== normSchool) return;
            if (d.id.startsWith('meta_')) {
              if (typeof data?.rolloverTimestamp === 'number' && data.rolloverTimestamp > maxTs) {
                maxTs = data.rolloverTimestamp;
              }
            } else if (d.id.startsWith('sg_') || data?.recordType === 'monthly_subject_grades') {
              sgList.push({ ...data, id: d.id } as MonthlySubjectGradesDoc);
            } else if (d.id.startsWith('gb_') || data?.roster) {
              gbList.push({ ...data, id: d.id } as MonthlyGradebookRecord);
            }
          });
          setLatestRolloverTs(maxTs);
          setSubjectGradeDocs(sgList);
          setGbArchives(gbList.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)));
        },
        () => {}
      );
      return () => unsub();
    } catch {}
  }, [schoolId]);

  // Auto-archive daily statistics whenever submissions rollover completes (previous day or rolloverTimestamp)
  useEffect(() => {
    if (!schoolId || liveSubmissions.length === 0) return;
    appDataService
      .syncDailyStatsArchive(
        schoolId,
        liveSubmissions,
        registeredSchoolStudents.map((c) => ({
          code: c.code,
          assignedToName: c.assignedToName,
          name: (c as any).name,
          grade: c.grade,
          class: (c as any).class,
        })),
        nowTick,
        latestRolloverTs
      )
      .then((updated) => {
        if (updated.length > 0) setDailyArchivedStats(updated);
      })
      .catch(() => {});
  }, [schoolId, liveSubmissions, registeredSchoolStudents, nowTick, latestRolloverTs]);

  // Real-time Firestore listener for published questions (for Daily Activities, >24h Overdue Alert & Thursday auto-archive)
  useEffect(() => {
    if (!schoolId) {
      setLiveQuestions([]);
      return;
    }
    const normalizedSchool = schoolId.trim().toLowerCase();
    try {
      const qQuestions = query(collection(db, 'questions'), where('schoolId', '==', schoolId));
      const unsub = onSnapshot(
        qQuestions,
        (snap) => {
          const list = snap.empty
            ? []
            : snap.docs
                .map((d) => ({ ...d.data(), id: d.id } as Question))
                .filter((q) => (q.schoolId || '').trim().toLowerCase() === normalizedSchool);
          setLiveQuestions(list);
          appDataService.syncThursdayTeacherActivitiesArchive(schoolId, list).catch(() => {});
        },
        () => {
          setLiveQuestions(appDataService.getQuestions(undefined, undefined, schoolId));
        }
      );
      return () => unsub();
    } catch {
      setLiveQuestions(appDataService.getQuestions(undefined, undefined, schoolId));
    }
  }, [schoolId]);

  // Live relative time ticker (updates every 60 seconds)
  useEffect(() => {
    const timer = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Strict Grade Matching Helper: keeps grades 3..12 completely isolated
  const matchesGrade = (gradeVal?: string, codeVal?: string): boolean => {
    const tNorm = normalizeGradeCode(selectedGradeCode) || selectedGradeCode;
    const gNorm = normalizeGradeCode(gradeVal);
    if (gNorm && gNorm !== 'all') {
      return gNorm === tNorm;
    }
    const c = String(codeVal || '').trim().toUpperCase();
    const m = c.match(/^(?:STU|T)-(\d{1,2})-/);
    if (m) return m[1] === tNorm;
    return c.includes(`-${tNorm}-`);
  };

  // Filtered submissions by selected grade
  const filteredSubmissions = liveSubmissions.filter((sub) =>
    matchesGrade(sub.grade || sub.class, sub.studentCode)
  );

  const totalCount = filteredSubmissions.length;
  const dailyAverage = totalCount > 0 ? Math.max(1, Math.round(totalCount / 7)) : 0;

  // Weekly Day Breakdown
  const dayNamesInOrder = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'] as const;
  const countsPerDay: Record<string, number> = {
    السبت: 0,
    الأحد: 0,
    الاثنين: 0,
    الثلاثاء: 0,
    الأربعاء: 0,
    الخميس: 0,
    الجمعة: 0,
  };

  const jsDayToAr: Record<number, typeof dayNamesInOrder[number]> = {
    0: 'الأحد',
    1: 'الاثنين',
    2: 'الثلاثاء',
    3: 'الأربعاء',
    4: 'الخميس',
    5: 'الجمعة',
    6: 'السبت',
  };

  filteredSubmissions.forEach((sub) => {
    let d: Date | null = null;
    if (sub.createdAt) {
      if (typeof (sub.createdAt as unknown as { toDate?: () => Date }).toDate === 'function') {
        d = (sub.createdAt as unknown as { toDate: () => Date }).toDate();
      } else if (typeof sub.createdAt === 'string') {
        const parsed = new Date(sub.createdAt);
        if (!isNaN(parsed.getTime())) d = parsed;
      }
    } else if (sub.submittedAt) {
      const parsed = new Date(sub.submittedAt);
      if (!isNaN(parsed.getTime())) d = parsed;
    }

    if (d) {
      const arDay = jsDayToAr[d.getDay()];
      if (arDay && countsPerDay[arDay] !== undefined) {
        countsPerDay[arDay] += 1;
      }
    } else {
      countsPerDay['الأحد'] += 1;
    }
  });

  // Order RTL right-to-left visually: Friday on left -> Saturday on right (matching reference curve)
  const weeklyData = dayNamesInOrder.map((day) => ({
    day,
    count: countsPerDay[day] || 0,
  }));

  const bestDayEntry = weeklyData.reduce(
    (best, cur) => (cur.count > best.count ? cur : best),
    { day: '—', count: 0 }
  );
  const bestDayName = totalCount > 0 && bestDayEntry.count > 0 ? bestDayEntry.day : '—';

  // Weekly SVG Curve Coordinates (fits cleanly on 390px and desktop without clipping)
  const weeklySvgW = 640;
  const weeklySvgH = 195;
  const wPadX = 36;
  const wPadTop = 26;
  const wPadBottom = 38;
  const wInnerW = weeklySvgW - wPadX * 2;
  const wInnerH = weeklySvgH - wPadTop - wPadBottom;
  const maxWeeklyCount = Math.max(...weeklyData.map((d) => d.count), 4);

  // In RTL viewBox (left=Friday, right=Saturday to match image 2):
  const weeklyPlotOrder = [...weeklyData].reverse();
  const weeklyPoints = weeklyPlotOrder.map((d, index) => {
    const x = wPadX + (index / (weeklyPlotOrder.length - 1)) * wInnerW;
    const y = wPadTop + wInnerH - (d.count / maxWeeklyCount) * wInnerH;
    return { x, y, day: d.day, count: d.count };
  });

  const createSmoothPath = (pts: Array<{ x: number; y: number }>) => {
    if (pts.length === 0) return '';
    if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
    let path = `M ${pts[0].x} ${pts[0].y}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i === 0 ? i : i - 1];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] || p2;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      path += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
    }
    return path;
  };

  const weeklySmoothLine = createSmoothPath(weeklyPoints);

  // Subject Breakdown
  const countBySubject: Record<string, number> = {};
  filteredSubmissions.forEach((sub) => {
    const sName = (sub.subject || 'العلوم').trim();
    countBySubject[sName] = (countBySubject[sName] || 0) + 1;
  });

  const sortedSubjects = Object.entries(countBySubject)
    .map(([name, count]) => {
      const percent = totalCount > 0 ? Math.round((count / totalCount) * 100) : 0;
      return { name, count, percent };
    })
    .sort((a, b) => b.count - a.count);

  // Student Aggregates - Strictly filtered by School and Grade (NO student codes shown in UI tables)
  const allCodes = authService
    .getRegisteredCodes()
    .filter(
      (c) =>
        c.role === 'student' &&
        Boolean(schoolId) &&
        (c.schoolId || '').trim().toLowerCase() === (schoolId || '').trim().toLowerCase()
    )
    .filter((c) => matchesGrade(c.grade || (c as any).class, c.code));

  const studentMap: Record<
    string,
    { code: string; name: string; grade?: string; count: number; totalScore: number; maxScore: number }
  > = {};

  allCodes.forEach((c) => {
    let studentGrade = normalizeGradeCode(c.grade) || c.grade;
    if (!studentGrade) {
      const m = c.code.toUpperCase().match(/^(?:STU|T)-(\d{1,2})-/);
      if (m) studentGrade = m[1];
    }

    studentMap[c.code] = {
      code: c.code,
      name: c.assignedToName || (c as any).name || 'طالب',
      grade: studentGrade || selectedGradeCode,
      count: 0,
      totalScore: 0,
      maxScore: 0,
    };
  });

  filteredSubmissions.forEach((s) => {
    const sc = s.studentCode || '';
    if (!matchesGrade(s.grade || s.class, sc)) return;

    if (!studentMap[sc]) {
      let g = normalizeGradeCode(s.grade || s.class) || s.grade || s.class;
      if (!g) {
        const m = sc.toUpperCase().match(/^(?:STU|T)-(\d{1,2})-/);
        if (m) g = m[1];
      }
      studentMap[sc] = {
        code: sc,
        name: s.studentName || 'طالب',
        grade: g || selectedGradeCode,
        count: 0,
        totalScore: 0,
        maxScore: 0,
      };
    }
    studentMap[sc].count += 1;
    studentMap[sc].totalScore += Number(s.score ?? 5);
    studentMap[sc].maxScore += Number(s.maxScore ?? 5);
  });

  // Map 4-component student month totals (/100) from sg_* and gb_* records for the selected grade
  const fourComponentTotalsByStudent: Record<string, number[]> = {};
  const targetGradeNorm = normalizeGradeCode(selectedGradeCode) || selectedGradeCode;

  // Prefer official archived rosters first if present for selectedMonth/Year or any archived month in this grade
  const relevantGbArchives = gbArchives.filter(
    (gb) => (normalizeGradeCode(gb.grade) || gb.grade) === targetGradeNorm
  );
  const relevantSgDocs = subjectGradeDocs.filter(
    (sg) => (normalizeGradeCode(sg.grade) || sg.grade) === targetGradeNorm
  );

  const seenStudentMonthSubject = new Set<string>();
  relevantGbArchives.forEach((gb) => {
    const subjCanon = canonicalSubjectForGrading(gb.subject);
    (gb.roster || []).forEach((r) => {
      const codeKey = String(r.code || '').trim().toUpperCase();
      if (!codeKey) return;
      const dedupeKey = `${codeKey}_${subjCanon}_${gb.month}_${gb.year}`;
      if (seenStudentMonthSubject.has(dedupeKey)) return;
      seenStudentMonthSubject.add(dedupeKey);
      const val =
        typeof r.monthTotal === 'number'
          ? r.monthTotal
          : typeof r.percentage === 'number'
          ? r.percentage
          : 0;
      if (!fourComponentTotalsByStudent[codeKey]) fourComponentTotalsByStudent[codeKey] = [];
      fourComponentTotalsByStudent[codeKey].push(val);
    });
  });

  relevantSgDocs.forEach((sg) => {
    const subjCanon = canonicalSubjectForGrading(sg.subject);
    Object.values(sg.students || {}).forEach((stEntry) => {
      const codeKey = String(stEntry.studentCode || '').trim().toUpperCase();
      if (!codeKey) return;
      const dedupeKey = `${codeKey}_${subjCanon}_${sg.month}_${sg.year}`;
      if (seenStudentMonthSubject.has(dedupeKey)) return;
      seenStudentMonthSubject.add(dedupeKey);
      const summary = computeStudentSubjectMonthSummary({
        studentCode: stEntry.studentCode,
        schoolId: schoolId || sg.schoolId || '',
        subject: sg.subject,
        grade: sg.grade,
        month: sg.month,
        allQuestions: liveQuestions,
        allGrades: [],
        allSubmissions: liveSubmissions,
        archivedGradebooks: gbArchives,
        subjectGradeDocs,
      });
      if (!fourComponentTotalsByStudent[codeKey]) fourComponentTotalsByStudent[codeKey] = [];
      fourComponentTotalsByStudent[codeKey].push(summary.monthTotal);
    });
  });

  const studentPerformanceList = Object.values(studentMap)
    .map((st) => {
      const codeKey = String(st.code || '').trim().toUpperCase();
      const fourCompList = fourComponentTotalsByStudent[codeKey] || [];
      const gpa =
        fourCompList.length > 0
          ? Math.round(fourCompList.reduce((acc, v) => acc + v, 0) / fourCompList.length)
          : st.maxScore > 0
          ? Math.round((st.totalScore / st.maxScore) * 100)
          : 0;
      let status: 'ناجح' | 'راسب' | 'متميز' = 'ناجح';
      if (gpa >= 90) status = 'متميز';
      else if (gpa < 50) status = 'راسب';
      return {
        studentCode: st.code,
        studentName: st.name,
        grade: st.grade,
        submissionsCount: st.count,
        gpa,
        status,
      };
    })
    .sort((a, b) => b.gpa - a.gpa);

  const averageStudentPerformance =
    studentPerformanceList.length > 0
      ? Math.round(
          studentPerformanceList.reduce((acc, cur) => acc + cur.gpa, 0) /
            studentPerformanceList.length
        )
      : 0;

  // Selected Monthly Report (from Archive or live)
  const currentArchiveKey = `${schoolId || 'school'}_${selectedYear}_${selectedMonth}`;
  const existingArchivedReport = archivedReports.find(
    (r) => r.id === currentArchiveKey || (r.monthName === selectedMonth && r.year === selectedYear)
  );

  const monthlyAvgDisplay = existingArchivedReport
    ? existingArchivedReport.averageScore
    : averageStudentPerformance;
  const monthlySubmissionsDisplay = existingArchivedReport
    ? existingArchivedReport.totalSubmissions
    : totalCount;

  // Cumulative Annual Curve Series across months (driven by real averageStudentPerformance & totalCount)
  const cumulativeSvgW = 640;
  const cumulativeSvgH = 170;
  const cPadLeft = 42;
  const cPadRight = 20;
  const cPadTop = 24;
  const cPadBottom = 30;
  const cInnerW = cumulativeSvgW - cPadLeft - cPadRight;
  const cInnerH = cumulativeSvgH - cPadTop - cPadBottom;

  // RTL cumulative progression from right (يناير) to left (ديسمبر) or left-to-right matching image 3
  // In Image 3: يناير is on the left rising smoothly to ديسمبر 100% on the right.
  const cumulativeSeries = CUMULATIVE_CHART_MONTHS.map((label, idx) => {
    if (totalCount === 0 && averageStudentPerformance === 0) {
      return { label, value: 0 };
    }
    const progressRatio = (idx + 1) / CUMULATIVE_CHART_MONTHS.length;
    const curveFactor = Math.pow(progressRatio, 0.55);
    const val = Math.min(100, Math.round(averageStudentPerformance * curveFactor));
    return { label, value: val };
  });

  const cumulativePoints = cumulativeSeries.map((item, idx) => {
    const x = cPadLeft + (idx / (cumulativeSeries.length - 1)) * cInnerW;
    const y = cPadTop + cInnerH - (item.value / 100) * cInnerH;
    return { x, y, label: item.label, value: item.value };
  });

  const cumulativeLinePath = createSmoothPath(cumulativePoints);
  const cumulativeBottomY = cPadTop + cInnerH;
  const cumulativeAreaPath =
    cumulativePoints.length > 0
      ? `${cumulativeLinePath} L ${cumulativePoints[cumulativePoints.length - 1].x} ${cumulativeBottomY} L ${cumulativePoints[0].x} ${cumulativeBottomY} Z`
      : '';

  const gradeArabicLabel = (g?: string): string => {
    const raw = String(g || '').trim();
    if (!raw) return getGradeLabelAr(selectedGradeCode);
    return getGradeLabelAr(raw);
  };

  const normalizeGradeNum = (gradeVal?: string, codeVal?: string): string => {
    const n = normalizeGradeCode(gradeVal);
    if (n && n !== 'all') return n;
    const c = String(codeVal || '').trim().toUpperCase();
    const m = c.match(/^(?:STU|T)-(\d{1,2})-/);
    return m ? m[1] : '';
  };

  const isSameLocalDay = (ts: number, refMs: number): boolean => {
    if (!ts || ts <= 0) return false;
    const d = new Date(ts);
    const r = new Date(refMs);
    return (
      d.getFullYear() === r.getFullYear() &&
      d.getMonth() === r.getMonth() &&
      d.getDate() === r.getDate()
    );
  };

  // Daily Activities: strictly TEACHERS ONLY & TODAY ONLY (no student submissions, no weekly/previous days)
  const dailyActivities = liveQuestions
    .filter((q) => {
      const ts = getQuestionTimestamp(q);
      return matchesGrade(q.grade || q.class) && isSameLocalDay(ts, nowTick);
    })
    .map((q) => {
      const ts = getQuestionTimestamp(q);
      const teacherLabel = (q.teacherName || 'المعلم').trim();
      const subjLabel = (q.subject || 'المادة').trim();
      const gradeLabel = gradeArabicLabel(q.grade || q.class);
      return {
        id: `q_${q.id}`,
        kind: 'teacher' as const,
        text: `${teacherLabel} معلم ${subjLabel} نشر الواجب المنزلي _ ${gradeLabel}`,
        timestamp: ts,
        timeText: formatRelativeTimeAr(ts, nowTick),
      };
    })
    .sort((a, b) => b.timestamp - a.timestamp);

  // Weekly/Monthly Teacher Activities (archived into Monthly Report, NOT shown in daily Principal overview)
  const selectedMonthIdx = MONTH_NAME_TO_JS_INDEX[selectedMonth];
  const liveMonthlyTeacherActivities = liveQuestions
    .filter((q) => {
      if (!matchesGrade(q.grade || q.class)) return false;
      const ts = getQuestionTimestamp(q);
      if (!ts || ts <= 0) return false;
      const d = new Date(ts);
      if (selectedMonthIdx !== undefined) {
        return d.getMonth() === selectedMonthIdx && d.getFullYear() === selectedYear;
      }
      return d.getFullYear() === selectedYear;
    })
    .map((q) => {
      const ts = getQuestionTimestamp(q);
      const teacherLabel = (q.teacherName || 'المعلم').trim();
      const subjLabel = (q.subject || 'المادة').trim();
      const gradeLabel = gradeArabicLabel(q.grade || q.class);
      return {
        id: `q_${q.id}`,
        text: `${teacherLabel} معلم ${subjLabel} نشر الواجب المنزلي _ ${gradeLabel}`,
        teacherName: teacherLabel,
        subject: subjLabel,
        grade: gradeLabel,
        timestamp: ts,
        dateLabel: new Date(ts).toLocaleDateString('ar-YE', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        }),
      };
    })
    .sort((a, b) => b.timestamp - a.timestamp);

  const archivedActivitiesMap = new Map<
    string,
    NonNullable<MonthlyReportRecord['teacherActivities']>[number]
  >();
  (existingArchivedReport?.teacherActivities || []).forEach((act) => {
    archivedActivitiesMap.set(act.id, act);
  });
  liveMonthlyTeacherActivities.forEach((act) => {
    if (!archivedActivitiesMap.has(act.id)) {
      archivedActivitiesMap.set(act.id, act);
    }
  });
  const displayedMonthlyTeacherActivities = Array.from(archivedActivitiesMap.values())
    .filter((act) => !act.grade || matchesGrade(act.grade))
    .sort((a, b) => b.timestamp - a.timestamp);

  // Handler to archive the selected month into Firestore (includes weekly/monthly teacher activities)
  const handleArchiveMonth = async () => {
    if (!schoolId) return;
    setIsArchiving(true);
    try {
      const reportPayload: MonthlyReportRecord = {
        id: currentArchiveKey,
        schoolId,
        monthName: selectedMonth,
        year: selectedYear,
        totalSubmissions: totalCount,
        averageScore: averageStudentPerformance,
        studentAverages: studentPerformanceList.slice(0, 50),
        subjectBreakdown: sortedSubjects.map((s) => ({
          name: s.name,
          count: s.count,
          percent: s.percent,
        })),
        teacherActivities: displayedMonthlyTeacherActivities,
        archivedAt: new Date().toLocaleDateString('ar-YE', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        }),
      };

      await appDataService.archiveMonthlyReport(reportPayload);
      setArchiveSuccessMsg(`تم حفظ وأرشفة تقرير شهر (${selectedMonth} ${selectedYear}) بنجاح.`);
      setTimeout(() => setArchiveSuccessMsg(null), 4000);
    } catch (err: unknown) {
      console.warn('Archive error:', err);
    } finally {
      setIsArchiving(false);
    }
  };

  // Unified list of closed/archived subject-months for Principal Edit Unlock ("صلاحية المدير")
  interface ClosedMonthManageItem {
    sgDocId: string;
    gbArchiveId?: string;
    grade: string;
    subject: string;
    month: string;
    year: number;
    teacherName: string;
    principalUnlockedEdit: boolean;
    unlockedBy?: string;
    unlockedAtFormatted?: string;
    archivedAt?: string;
    existingStudents?: Record<string, MonthlySubjectStudentManualScores>;
    updatedAt: number;
  }

  const closedMonthItemsMap = new Map<string, ClosedMonthManageItem>();
  subjectGradeDocs.forEach((sg) => {
    if (!sg.isClosed) return;
    const key = buildSubjectGradeDocId(
      schoolId || sg.schoolId,
      normalizeGradeCode(sg.grade) || sg.grade,
      sg.subject,
      sg.month,
      sg.year
    );
    closedMonthItemsMap.set(key, {
      sgDocId: sg.id || key,
      grade: normalizeGradeCode(sg.grade) || sg.grade,
      subject: canonicalSubjectForGrading(sg.subject),
      month: sg.month,
      year: sg.year,
      teacherName: sg.teacherName || 'المعلم',
      principalUnlockedEdit: Boolean(sg.principalUnlockedEdit),
      unlockedBy: sg.unlockedBy,
      unlockedAtFormatted: sg.unlockedAtFormatted,
      archivedAt: sg.closedAtFormatted,
      existingStudents: sg.students,
      updatedAt: sg.updatedAt || sg.closedAt || 0,
    });
  });

  gbArchives.forEach((gb) => {
    if (gb.isClosed === false) return;
    const normG = normalizeGradeCode(gb.grade) || gb.grade;
    const key = buildSubjectGradeDocId(schoolId || gb.schoolId, normG, gb.subject, gb.month, gb.year);
    const existing = closedMonthItemsMap.get(key);
    if (existing) {
      closedMonthItemsMap.set(key, {
        ...existing,
        gbArchiveId: gb.id,
        archivedAt: existing.archivedAt || gb.archivedAt,
        teacherName: existing.teacherName !== 'المعلم' ? existing.teacherName : gb.teacherName || 'المعلم',
        principalUnlockedEdit:
          existing.principalUnlockedEdit || Boolean(gb.principalUnlockedEdit),
        updatedAt: Math.max(existing.updatedAt, gb.timestamp || 0),
      });
    } else {
      closedMonthItemsMap.set(key, {
        sgDocId: key,
        gbArchiveId: gb.id,
        grade: normG,
        subject: canonicalSubjectForGrading(gb.subject),
        month: gb.month,
        year: gb.year,
        teacherName: gb.teacherName || 'المعلم',
        principalUnlockedEdit: Boolean(gb.principalUnlockedEdit),
        unlockedBy: gb.unlockedBy,
        archivedAt: gb.archivedAt,
        updatedAt: gb.timestamp || 0,
      });
    }
  });

  const allClosedMonthsList = Array.from(closedMonthItemsMap.values()).sort(
    (a, b) => b.updatedAt - a.updatedAt
  );
  const displayedClosedMonths =
    closedMonthsScope === 'grade'
      ? allClosedMonthsList.filter((item) => item.grade === targetGradeNorm)
      : allClosedMonthsList;

  const handleToggleClosedMonthEdit = async (item: ClosedMonthManageItem) => {
    if (!schoolId) return;
    setTogglingLockId(item.sgDocId);
    try {
      const nextAllow = !item.principalUnlockedEdit;
      const mgrName =
        (principalName && !isGenericPrincipalSender(principalName) ? principalName.trim() : '') ||
        getSchoolPrincipalName(schoolId, schoolName);
      await appDataService.setClosedMonthEditPermission({
        docId: item.sgDocId,
        schoolId,
        grade: item.grade,
        subject: item.subject,
        month: item.month,
        year: item.year,
        allowEdit: nextAllow,
        principalName: mgrName || 'مدير المدرسة',
        existingStudents: item.existingStudents,
        archiveRecordId: item.gbArchiveId,
      });
      setArchiveSuccessMsg(
        nextAllow
          ? `تم فتح الشهر المغلق (${item.month} ${item.year} — ${item.subject} / ${getGradeLabelAr(item.grade)}) للتعديل بصلاحية المدير.`
          : `تم إعادة إغلاق شهر (${item.month} ${item.year} — ${item.subject} / ${getGradeLabelAr(item.grade)}) بنجاح.`
      );
      setTimeout(() => setArchiveSuccessMsg(null), 4500);
    } catch (err) {
      console.warn('Error toggling closed month permission:', err);
    } finally {
      setTogglingLockId(null);
    }
  };

  const getSubtitle = () => {
    if (reportMode === 'weekly') return `${displaySchoolName} • تقرير يومي (${ACADEMIC_YEAR_FULL_AR})`;
    if (reportMode === 'monthly') return `${displaySchoolName} — تقرير شهري وأرشيف (${ACADEMIC_YEAR_FULL_AR})`;
    return `${displaySchoolName} — تقرير تراكمي سنوي (${ACADEMIC_YEAR_FULL_AR})`;
  };

  // Overdue Students (> 24 hours since question was published without submission, strictly grade-isolated)
  const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
  const overdueQuestions = liveQuestions.filter((q) => {
    const ts = getQuestionTimestamp(q);
    return ts > 0 && nowTick - ts >= TWENTY_FOUR_HOURS_MS && matchesGrade(q.grade || q.class);
  });

  const overdueStudents = allCodes
    .map((c) => {
      const stGrade = normalizeGradeNum(c.grade || (c as any).class, c.code);
      const gradeOverdueQs = overdueQuestions.filter((q) => {
        const qGrade = normalizeGradeNum(q.grade || q.class);
        return !qGrade || !stGrade || qGrade === stGrade;
      });

      const missedQs = gradeOverdueQs.filter((q) => {
        const qTextClean = (q.questionText || q.text || '').trim();
        return !liveSubmissions.some(
          (sub) =>
            sub.studentCode === c.code &&
            (sub.questionId === q.id ||
              (sub.subject === q.subject && (sub.title || '').trim() === qTextClean))
        );
      });

      if (missedQs.length === 0) return null;

      const oldestTs = Math.min(...missedQs.map((mq) => getQuestionTimestamp(mq)));
      const subjects = Array.from(new Set(missedQs.map((mq) => mq.subject).filter(Boolean)));

      return {
        code: c.code,
        studentName: c.assignedToName || (c as any).name || 'طالب',
        gradeLabel: gradeArabicLabel(stGrade),
        missedCount: missedQs.length,
        subjectsText: subjects.join('، ') || 'المواد الدراسية',
        overdueSince: formatRelativeTimeAr(oldestTs, nowTick),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const displayManagerName =
    (principalName && !isGenericPrincipalSender(principalName) ? principalName.trim() : '') ||
    getSchoolPrincipalName(schoolId, schoolName);

  const gradeDailyArchivedCount = dailyArchivedStats.filter(
    (d) => (normalizeGradeCode(d.grade) || d.grade) === selectedGradeCode
  ).length;
  const todayDayKey = formatDayKeyFromTimestamp(nowTick);
  const todaySubmissionsCount = filteredSubmissions.filter((sub) => {
    const ts = getQuestionTimestamp(sub);
    if (!ts) return false;
    return formatDayKeyFromTimestamp(ts) === todayDayKey && (!latestRolloverTs || ts >= latestRolloverTs);
  }).length;

  // Circular Read & Remaining Counter Statistics
  const sortedCirculars = [...announcements]
    .filter((a) => !isSimulationAnnouncement(a))
    .sort(
      (a, b) =>
        (b.timestamp || getQuestionTimestamp(b) || 0) -
        (a.timestamp || getQuestionTimestamp(a) || 0)
    );

  const gradeFilteredCirculars = sortedCirculars.filter((a) =>
    doesAnnouncementMatchGrade(a, selectedGradeCode)
  );

  const displayedCircularStatsList =
    circularScopeFilter === 'grade' ? gradeFilteredCirculars : sortedCirculars;

  const computeCircularStats = (anc: Announcement) => {
    const pool =
      anc.target === 'teachers'
        ? registeredSchoolTeachers
        : anc.target === 'students'
        ? registeredSchoolStudents
        : [...registeredSchoolTeachers, ...registeredSchoolStudents];

    const eligible = pool.filter((c) => {
      const userGrade =
        normalizeGradeCode(c.grade || (c as any).class, c.code) || c.grade || (c as any).class;
      return doesAnnouncementMatchGrade(anc, userGrade);
    });

    const receiptByCode = new Map<
      string,
      { code: string; name: string; role: string; grade?: string; readAt?: number }
    >();
    if (Array.isArray(anc.readReceipts)) {
      anc.readReceipts.forEach((r) => {
        const key = String(r?.code || '').trim().toLowerCase();
        if (!key) return;
        receiptByCode.set(key, {
          code: r.code,
          name: (r.name || r.code).trim(),
          role: r.role,
          grade: r.grade,
          readAt: r.readAt,
        });
      });
    }

    const readCodeSet = new Set<string>(receiptByCode.keys());
    if (Array.isArray(anc.readByCodes)) {
      anc.readByCodes.forEach((code) => {
        const key = String(code || '').trim().toLowerCase();
        if (key) readCodeSet.add(key);
      });
    }

    const readRecipients: Array<{
      code: string;
      name: string;
      roleAr: string;
      gradeLabel: string;
      readAt?: number;
    }> = [];
    const remainingRecipients: Array<{
      code: string;
      name: string;
      roleAr: string;
      gradeLabel: string;
    }> = [];

    const seenEligibleCodes = new Set<string>();
    eligible.forEach((c) => {
      const key = String(c.code || '').trim().toLowerCase();
      if (!key || seenEligibleCodes.has(key)) return;
      seenEligibleCodes.add(key);

      const uGrade = normalizeGradeCode(c.grade || (c as any).class, c.code) || c.grade || '';
      const roleAr = c.role === 'teacher' ? 'معلم' : 'طالب';
      const personName = cleanPersonName(c.assignedToName || (c as any).name || c.code);
      const gradeLbl = uGrade ? getGradeLabelAr(uGrade) : 'الكل';

      if (readCodeSet.has(key)) {
        readRecipients.push({
          code: c.code,
          name: personName,
          roleAr,
          gradeLabel: gradeLbl,
          readAt: receiptByCode.get(key)?.readAt,
        });
      } else {
        remainingRecipients.push({
          code: c.code,
          name: personName,
          roleAr,
          gradeLabel: gradeLbl,
        });
      }
    });

    // Include any readers whose code was outside the cached local registry
    readCodeSet.forEach((key) => {
      if (!seenEligibleCodes.has(key)) {
        const rec = receiptByCode.get(key);
        const roleAr = rec?.role === 'teacher' ? 'معلم' : rec?.role === 'student' ? 'طالب' : 'مستفيد';
        const gradeLbl = rec?.grade ? getGradeLabelAr(rec.grade) : '—';
        readRecipients.push({
          code: rec?.code || key,
          name: cleanPersonName(rec?.name || rec?.code || key),
          roleAr,
          gradeLabel: gradeLbl,
          readAt: rec?.readAt,
        });
      }
    });

    const readCount = readRecipients.length;
    const totalTargets = Math.max(eligible.length, readCount);
    const remainingCount = Math.max(0, totalTargets - readCount);
    const readPercent = totalTargets > 0 ? Math.min(100, Math.round((readCount / totalTargets) * 100)) : 0;

    return {
      totalTargets,
      readCount,
      remainingCount,
      readPercent,
      readRecipients,
      remainingRecipients,
    };
  };

  const selectedCircularObj =
    displayedCircularStatsList.length === 0
      ? null
      : selectedCircularStatId === 'latest'
      ? displayedCircularStatsList[0]
      : displayedCircularStatsList.find((c) => c.id === selectedCircularStatId) ||
        displayedCircularStatsList[0];

  const selectedCircularStats = selectedCircularObj
    ? computeCircularStats(selectedCircularObj)
    : null;

  const renderSubjectsProgressSection = (
    subjectsList: Array<{ name: string; count: number; percent: number }>
  ) => (
    <section className="space-y-3 bg-white rounded-2xl border border-[#DCE7F3] p-4 sm:p-5 shadow-sm">
      <h2 className="text-base sm:text-lg font-black text-[#1A3A5F]">
        نسب إنجاز المواد
      </h2>

      {subjectsList.length === 0 ? (
        <p className="text-xs text-slate-600 font-bold py-4 text-center">
          لا توجد تسليمات مرصودة للمواد بعد
        </p>
      ) : (
        <div className="space-y-3.5">
          {subjectsList.map((subj) => (
            <div key={subj.name} className="space-y-1.5">
              <div className="text-xs sm:text-sm font-bold text-[#1A3A5F]">
                {subj.name}
              </div>
              <div className="flex items-center gap-3">
                <div className="flex-1 h-4 sm:h-5 rounded-full bg-[#EDF2F8] overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${subj.percent}%`,
                      background: 'linear-gradient(to left, #64A5E6, #1F5AAA)',
                    }}
                  />
                </div>
                <span className="text-sm sm:text-base font-black text-[#1F5AAA] tabular-nums w-12 text-left shrink-0">
                  {subj.percent}%
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div dir="rtl" className="space-y-5 text-right font-['Cairo','Tajawal']">
      {/* Shared SVG Gradient Definition for Calm Azure Outline Icons */}
      <svg width="0" height="0" className="absolute pointer-events-none" aria-hidden="true">
        <defs>
          <linearGradient id="azalIconGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#64A5E6" />
            <stop offset="55%" stopColor="#1F5AAA" />
            <stop offset="100%" stopColor="#1A3A5F" />
          </linearGradient>
        </defs>
      </svg>

      {/* Page Title, Dynamic Greeting & School Subtitle inside Soft Pastel Sky-Blue Hero Card */}
      <div className="relative overflow-hidden rounded-[28px] bg-gradient-to-l from-[#B3CDE8] to-[#CBE0F4] border border-[#9BBEDF] shadow-[0_6px_20px_rgba(26,58,95,0.08)] px-4 py-5 sm:px-6 sm:py-6 text-center space-y-1.5 text-[#1A3A5F]">
        <div className="relative z-10 space-y-1.5">
          <div className="flex items-center justify-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-white border border-[#DCE7F3] flex items-center justify-center shadow-xs shrink-0">
              <GraduationCap className="w-5 h-5 text-[#1F5AAA]" />
            </div>
            <h1 className="text-xl sm:text-3xl font-black text-[#1A3A5F] tracking-tight">
              لوحة مدير المدرسة
            </h1>
          </div>
          <p className="text-sm sm:text-base font-black text-[#1A3A5F]">
            أهلاً بك أ. {cleanPersonName(displayManagerName)}
          </p>
          <p className="text-xs sm:text-sm font-bold text-[#1F5AAA]">
            {getSubtitle()}
          </p>
        </div>
      </div>

      {/* Report Mode Switcher & Grade Isolation Selector */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-3 gap-1 sm:gap-1.5 p-1.5 bg-[#E6EEF7] rounded-2xl border border-[#C6DCF2] shadow-xs">
          <button
            type="button"
            onClick={() => setReportMode('weekly')}
            className={`py-2 px-1 sm:px-2 rounded-xl text-[11px] sm:text-xs font-bold leading-tight text-center transition cursor-pointer whitespace-normal sm:whitespace-nowrap min-w-0 ${
              reportMode === 'weekly'
                ? 'bg-white text-[#1F5AAA] shadow-xs font-black'
                : 'text-[#475569] hover:text-[#1A3A5F]'
            }`}
          >
            التقرير اليومي
          </button>
          <button
            type="button"
            onClick={() => setReportMode('monthly')}
            className={`py-2 px-1 sm:px-2 rounded-xl text-[11px] sm:text-xs font-bold leading-tight text-center transition cursor-pointer whitespace-normal sm:whitespace-nowrap min-w-0 ${
              reportMode === 'monthly'
                ? 'bg-white text-[#1F5AAA] shadow-xs font-black'
                : 'text-[#475569] hover:text-[#1A3A5F]'
            }`}
          >
            التقرير الشهري
          </button>
          <button
            type="button"
            onClick={() => setReportMode('cumulative')}
            className={`py-2 px-1 sm:px-2 rounded-xl text-[11px] sm:text-xs font-bold leading-tight text-center transition cursor-pointer whitespace-normal sm:whitespace-nowrap min-w-0 ${
              reportMode === 'cumulative'
                ? 'bg-white text-[#1F5AAA] shadow-xs font-black'
                : 'text-[#475569] hover:text-[#1A3A5F]'
            }`}
          >
            التراكمي السنوي
          </button>
        </div>

        {/* Grade Isolation Bar (Third Basic .. Third Secondary independent) */}
        <div className="bg-white rounded-2xl border border-[#DCE7F3] px-3.5 py-2.5 shadow-xs space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-black text-[#1A3A5F]">الصف الدراسي:</span>
            <span className="text-[11px] font-bold text-[#1F5AAA]">{getGradeLabelAr(selectedGradeCode)}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {STANDARD_GRADE_OPTIONS.map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setSelectedGradeCode(g.id)}
                className={`px-3 py-1 rounded-xl text-[11px] font-black transition cursor-pointer whitespace-nowrap shrink-0 ${
                  selectedGradeCode === g.id
                    ? 'bg-[#1F5AAA] text-white shadow-xs border border-[#194B91]'
                    : 'bg-[#F0F4F8] text-[#1A3A5F] border border-[#DCE7F3] hover:bg-[#E4EEF8]'
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {archiveSuccessMsg && (
        <div className="p-3 rounded-2xl bg-emerald-50 border-2 border-emerald-400 text-emerald-950 text-xs font-bold flex items-center justify-between">
          <span>{archiveSuccessMsg}</span>
          <button
            type="button"
            onClick={() => setArchiveSuccessMsg(null)}
            className="text-emerald-800 font-black cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* ===================================================================== */}
      {/* 1. التقرير اليومي (Daily Statistics + Automatic Rollover Archiving)   */}
      {/* ===================================================================== */}
      {reportMode === 'weekly' && (
        <div className="space-y-6">
          {/* Daily Auto-Archive Notice Banner (when submissions rollover has archived past days) */}
          <div className="rounded-2xl bg-[#EEF5FC] border border-[#C6DCF2] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-[#1A3A5F] font-bold">
              <Archive className="w-4 h-4 text-[#1F5AAA] shrink-0" />
              <span>
                {gradeDailyArchivedCount > 0
                  ? `تمت أرشفة إحصائيات ${gradeDailyArchivedCount} يوم تلقائياً عند اكتمال ترحيل التسليمات (تسليمات اليوم النشطة: ${todaySubmissionsCount})`
                  : `تُؤرشف الإحصائيات يومياً تلقائياً في أرشيف الإحصائيات عند اكتمال ترحيل التسليمات (تسليمات اليوم: ${todaySubmissionsCount})`}
              </span>
            </div>
            {onOpenStatsArchive && (
              <button
                type="button"
                onClick={onOpenStatsArchive}
                className="px-3 py-1.5 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black inline-flex items-center gap-1 shadow-2xs cursor-pointer transition shrink-0"
              >
                <span>فتح أرشيف الإحصائيات</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* 4 Glassmorphic Cards — strictly 2 per row */}
          <div className="grid grid-cols-2 gap-3">
            {/* Card 1: إجمالي التسليمات */}
            <div className={`${GLASS_CARD_CLASS} p-3.5 sm:p-4 flex flex-col justify-between min-h-[112px]`}>
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] sm:text-xs font-bold text-[#334E68] leading-snug">
                  تسليمات اليوم / الإجمالي
                </span>
                <CheckSquare className="w-7 h-7 shrink-0" stroke="url(#azalIconGrad)" />
              </div>
              <div className="text-center pt-2">
                <span className="text-3xl sm:text-4xl font-black text-[#0F2D4A] tabular-nums">
                  {todaySubmissionsCount}
                </span>
                <span className="block text-[10px] font-bold text-[#5C7085] mt-0.5 tabular-nums">
                  الإجمالي التراكمي للأسبوع: {totalCount}
                </span>
              </div>
            </div>

            {/* Card 2: المعدل اليومي */}
            <div className={`${GLASS_CARD_CLASS} p-3.5 sm:p-4 flex flex-col justify-between min-h-[112px]`}>
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] sm:text-xs font-bold text-[#334E68] leading-snug">
                  المعدل اليومي
                </span>
                <Clock className="w-7 h-7 shrink-0" stroke="url(#azalIconGrad)" />
              </div>
              <div className="text-center pt-2">
                <span className="text-3xl sm:text-4xl font-black text-[#0F2D4A] tabular-nums">
                  {dailyAverage}
                </span>
              </div>
            </div>

            {/* Card 3: المواد النشطة */}
            <div className={`${GLASS_CARD_CLASS} p-3.5 sm:p-4 flex flex-col justify-between min-h-[112px]`}>
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] sm:text-xs font-bold text-[#334E68] leading-snug">
                  المواد النشطة
                </span>
                <BookOpen className="w-7 h-7 shrink-0" stroke="url(#azalIconGrad)" />
              </div>
              <div className="text-center pt-2">
                <span className="text-3xl sm:text-4xl font-black text-[#0F2D4A] tabular-nums">
                  {sortedSubjects.length}
                </span>
              </div>
            </div>

            {/* Card 4: أفضل يوم تفاعل */}
            <div className={`${GLASS_CARD_CLASS} p-3.5 sm:p-4 flex flex-col justify-between min-h-[112px]`}>
              <div className="flex items-start justify-between gap-2">
                <span className="text-[11px] sm:text-xs font-bold text-[#334E68] leading-snug">
                  أفضل يوم تفاعل
                </span>
                <Star className="w-7 h-7 shrink-0" stroke="url(#azalIconGrad)" />
              </div>
              <div className="text-center pt-2">
                <span className="text-2xl sm:text-3xl font-black text-[#0F2D4A]">
                  {bestDayName}
                </span>
              </div>
            </div>
          </div>

          {/* كرت عداد الذين قرؤوا التعميم أو الملاحظة والمتبقي */}
          <section className={`${GLASS_CARD_CLASS} p-4 sm:p-5 space-y-3.5`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] flex items-center justify-center shrink-0">
                  <Megaphone className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-black text-[#1A3A5F] truncate">
                    عداد قراءة التعاميم والملاحظات
                  </h2>
                  <p className="text-[11px] text-[#5C7085] font-semibold">
                    متابعة فورية لعدد الذين قرؤوا التعميم أو الملاحظة والمتبقي من المستهدفين
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setCircularScopeFilter('all');
                    setSelectedCircularStatId('latest');
                  }}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                    circularScopeFilter === 'all'
                      ? 'bg-[#1F5AAA] text-white border-[#194B91]'
                      : 'bg-[#F4F8FC] text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                  }`}
                >
                  كل التعاميم ({sortedCirculars.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCircularScopeFilter('grade');
                    setSelectedCircularStatId('latest');
                  }}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                    circularScopeFilter === 'grade'
                      ? 'bg-[#1F5AAA] text-white border-[#194B91]'
                      : 'bg-[#F4F8FC] text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                  }`}
                >
                  {getGradeLabelAr(selectedGradeCode)} ({gradeFilteredCirculars.length})
                </button>
              </div>
            </div>

            {!selectedCircularObj || !selectedCircularStats ? (
              <div className="rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] p-5 text-center space-y-2">
                <p className="text-xs font-bold text-[#5C7085]">
                  لا توجد تعاميم أو ملاحظات منشورة مطابقة حالياً.
                </p>
                <div className="grid grid-cols-3 gap-2 max-w-md mx-auto pt-1">
                  <div className="bg-white rounded-xl p-2 border border-[#DCE7F3]">
                    <span className="text-[10px] font-bold text-[#5C7085] block">المستهدفون</span>
                    <span className="text-lg font-black text-[#1A3A5F] tabular-nums">0</span>
                  </div>
                  <div className="bg-emerald-50 rounded-xl p-2 border border-emerald-200">
                    <span className="text-[10px] font-bold text-emerald-800 block">الذين قرؤوا</span>
                    <span className="text-lg font-black text-emerald-700 tabular-nums">0</span>
                  </div>
                  <div className="bg-amber-50 rounded-xl p-2 border border-amber-200">
                    <span className="text-[10px] font-bold text-amber-800 block">المتبقي</span>
                    <span className="text-lg font-black text-amber-700 tabular-nums">0</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Circular Picker + Metadata */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#F4F8FC] border border-[#DCE7F3] rounded-2xl p-3">
                  <div className="flex-1 min-w-0">
                    <label className="block text-[10px] font-black text-[#5C7085] mb-1">
                      اختر التعميم أو الملاحظة:
                    </label>
                    <select
                      value={selectedCircularStatId === 'latest' ? selectedCircularObj.id : selectedCircularStatId}
                      onChange={(e) => {
                        setSelectedCircularStatId(e.target.value);
                        setExpandedCircularDetails(false);
                      }}
                      className="w-full px-3 py-2 rounded-xl border border-[#C6DCF2] bg-white text-xs font-black text-[#1A3A5F] focus:outline-none focus:border-[#1F5AAA] cursor-pointer"
                    >
                      {displayedCircularStatsList.map((anc) => {
                        const targetLbl =
                          anc.target === 'teachers'
                            ? 'للمعلمين'
                            : anc.target === 'students'
                            ? 'للطلاب'
                            : 'للجميع';
                        return (
                          <option key={anc.id} value={anc.id}>
                            {anc.title} — ({targetLbl} · {formatAnnouncementTargetGradesAr(anc.targetGrades)})
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0 pt-1 sm:pt-4">
                    <span className="px-2.5 py-1 rounded-full bg-white border border-[#C6DCF2] text-[11px] font-black text-[#1F5AAA]">
                      {selectedCircularObj.target === 'teachers'
                        ? 'للمعلمين'
                        : selectedCircularObj.target === 'students'
                        ? 'للطلاب'
                        : 'للجميع'}
                    </span>
                    <span className="px-2.5 py-1 rounded-full bg-white border border-[#DCE7F3] text-[11px] font-bold text-[#1A3A5F]">
                      {formatAnnouncementTargetGradesAr(selectedCircularObj.targetGrades)}
                    </span>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[11px] font-black border ${
                        selectedCircularStats.readCount > 0
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border-amber-200'
                      }`}
                    >
                      {selectedCircularObj.createdAt}
                    </span>
                  </div>
                </div>

                {/* 3 Counter Boxes: Total Target | Read | Remaining */}
                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] p-3">
                    <span className="text-[11px] font-bold text-[#5C7085] block">
                      إجمالي المستهدفين
                    </span>
                    <span className="text-2xl sm:text-3xl font-black text-[#1A3A5F] tabular-nums mt-0.5 block">
                      {selectedCircularStats.totalTargets}
                    </span>
                  </div>

                  <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3">
                    <span className="text-[11px] font-bold text-emerald-800 block">
                      الذين قرؤوا
                    </span>
                    <span className="text-2xl sm:text-3xl font-black text-emerald-700 tabular-nums mt-0.5 block">
                      {selectedCircularStats.readCount}
                    </span>
                  </div>

                  <div
                    className={`rounded-2xl border p-3 ${
                      selectedCircularStats.remainingCount > 0
                        ? 'bg-amber-50 border-amber-200'
                        : 'bg-emerald-50/60 border-emerald-200'
                    }`}
                  >
                    <span
                      className={`text-[11px] font-bold block ${
                        selectedCircularStats.remainingCount > 0
                          ? 'text-amber-900'
                          : 'text-emerald-800'
                      }`}
                    >
                      المتبقي
                    </span>
                    <span
                      className={`text-2xl sm:text-3xl font-black tabular-nums mt-0.5 block ${
                        selectedCircularStats.remainingCount > 0
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {selectedCircularStats.remainingCount}
                    </span>
                  </div>
                </div>

                {/* Read Completion Progress Bar */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-bold">
                    <span className="text-[#1A3A5F]">نسبة إتمام القراءة</span>
                    <span className="text-[#1F5AAA] font-black tabular-nums">
                      {selectedCircularStats.readPercent}%
                    </span>
                  </div>
                  <div className="h-3 rounded-full bg-[#EDF2F8] overflow-hidden border border-[#DCE7F3]">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${selectedCircularStats.readPercent}%`,
                        background: 'linear-gradient(to left, #10B981, #1F5AAA)',
                      }}
                    />
                  </div>
                </div>

                {/* Expandable Detailed Names List (Who Read vs Remaining) */}
                <div className="pt-1 flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] font-semibold text-[#5C7085] line-clamp-1">
                    {selectedCircularObj.content}
                  </span>
                  <button
                    type="button"
                    onClick={() => setExpandedCircularDetails((prev) => !prev)}
                    className="px-3 py-1.5 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-[11px] font-black inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>
                      {expandedCircularDetails ? 'إخفاء الأسماء' : 'تفاصيل من قرأ والمتبقي'}
                    </span>
                  </button>
                </div>

                {expandedCircularDetails && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#DCE7F3]">
                    {/* Who Read List */}
                    <div className="rounded-2xl bg-emerald-50/50 border border-emerald-200 p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs font-black text-emerald-900">
                        <span className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                          <span>الذين قرؤوا التعميم</span>
                        </span>
                        <span className="tabular-nums">{selectedCircularStats.readCount}</span>
                      </div>
                      {selectedCircularStats.readRecipients.length === 0 ? (
                        <p className="text-[11px] text-emerald-800/80 font-semibold py-2 text-center">
                          لم يقم أحد بتأكيد القراءة بعد.
                        </p>
                      ) : (
                        <div className="max-h-48 overflow-y-auto space-y-1.5 pr-0.5">
                          {selectedCircularStats.readRecipients.map((r, idx) => (
                            <div
                              key={`cir-read-${r.code}-${idx}`}
                              className="bg-white rounded-xl px-2.5 py-2 border border-emerald-200/80 flex items-center justify-between gap-2 text-[11px]"
                            >
                              <div className="min-w-0">
                                <span className="font-black text-[#1A3A5F] block truncate">
                                  {r.name}
                                </span>
                                <span className="text-[10px] font-semibold text-[#5C7085]">
                                  {r.roleAr} · {r.gradeLabel}
                                </span>
                              </div>
                              <span className="text-[10px] font-bold text-emerald-700 whitespace-nowrap shrink-0">
                                {r.readAt ? formatArabicDateTime(r.readAt) : 'تمت القراءة'}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Remaining List */}
                    <div className="rounded-2xl bg-amber-50/50 border border-amber-200 p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs font-black text-amber-900">
                        <span className="flex items-center gap-1.5">
                          <Clock className="w-4 h-4 text-amber-600" />
                          <span>المتبقي (لم يقرؤوا بعد)</span>
                        </span>
                        <span className="tabular-nums">{selectedCircularStats.remainingCount}</span>
                      </div>
                      {selectedCircularStats.remainingRecipients.length === 0 ? (
                        <p className="text-[11px] text-emerald-700 font-bold py-2 text-center">
                          ✅ قرأ جميع المستهدفين هذا التعميم.
                        </p>
                      ) : (
                        <div className="max-h-48 overflow-y-auto space-y-1.5 pr-0.5">
                          {selectedCircularStats.remainingRecipients.map((r, idx) => (
                            <div
                              key={`cir-rem-${r.code}-${idx}`}
                              className="bg-white rounded-xl px-2.5 py-2 border border-amber-200/80 flex items-center justify-between gap-2 text-[11px]"
                            >
                              <div className="min-w-0">
                                <span className="font-black text-[#1A3A5F] block truncate">
                                  {r.name}
                                </span>
                                <span className="text-[10px] font-semibold text-[#5C7085]">
                                  {r.roleAr} · {r.gradeLabel}
                                </span>
                              </div>
                              <span className="text-[10px] font-bold text-amber-700 whitespace-nowrap shrink-0">
                                بانتظار القراءة
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* منحنى التفاعل (Pure White Card) */}
          <section className="space-y-2.5 bg-white rounded-2xl border border-[#DCE7F3] p-4 sm:p-5 shadow-sm">
            <h2 className="text-base sm:text-lg font-black text-[#1A3A5F]">
              منحنى التفاعل
            </h2>

            <div className="bg-white rounded-2xl border border-[#E6EEF7] p-3 sm:p-4">
              <svg viewBox={`0 0 ${weeklySvgW} ${weeklySvgH}`} className="w-full h-auto overflow-visible">
                <defs>
                  <linearGradient id="weeklyLineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#1A3A5F" />
                    <stop offset="50%" stopColor="#1F5AAA" />
                    <stop offset="100%" stopColor="#64A5E6" />
                  </linearGradient>
                </defs>

                {/* Baseline */}
                <line
                  x1={wPadX}
                  y1={wPadTop + wInnerH}
                  x2={wPadX + wInnerW}
                  y2={wPadTop + wInnerH}
                  stroke="#CBD5E1"
                  strokeWidth="1.5"
                />

                {/* Smooth Line */}
                {weeklySmoothLine && (
                  <path
                    d={weeklySmoothLine}
                    fill="none"
                    stroke="url(#weeklyLineGrad)"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {/* Points & Day Labels */}
                {weeklyPoints.map((pt, idx) => (
                  <g
                    key={pt.day}
                    onMouseEnter={() => setHoveredPoint(idx)}
                    onMouseLeave={() => setHoveredPoint(null)}
                    onClick={() => setHoveredPoint(hoveredPoint === idx ? null : idx)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={hoveredPoint === idx ? 6.5 : 4.5}
                      fill={idx > weeklyPoints.length / 2 ? '#64A5E6' : '#1F5AAA'}
                      stroke="#FFFFFF"
                      strokeWidth="1.8"
                    />
                    <text
                      x={pt.x}
                      y={wPadTop + wInnerH + 22}
                      textAnchor="middle"
                      fontSize="12"
                      fontWeight="700"
                      fill="#1A3A5F"
                      fontFamily="Cairo"
                    >
                      {pt.day}
                    </text>

                    {hoveredPoint === idx && (
                      <g>
                        <rect
                          x={pt.x - 28}
                          y={pt.y - 28}
                          width="56"
                          height="20"
                          rx="6"
                          fill="#1A3A5F"
                        />
                        <text
                          x={pt.x}
                          y={pt.y - 14}
                          textAnchor="middle"
                          fontSize="10"
                          fontWeight="700"
                          fill="#FFFFFF"
                          fontFamily="Cairo"
                        >
                          {pt.count} تسليم
                        </text>
                      </g>
                    )}
                  </g>
                ))}
              </svg>
            </div>
          </section>

          {/* نسب إنجاز المواد بأشرطة تقدم */}
          {renderSubjectsProgressSection(sortedSubjects)}

          {/* إشعار تنبيه بأسماء الطلاب المتأخرين عن إجابة الأسئلة لأكثر من 24 ساعة (يظهر في اليومي فقط) */}
          <section className="space-y-2.5 bg-white rounded-2xl border border-[#DCE7F3] p-4 sm:p-5 shadow-sm">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h2 className="text-base sm:text-lg font-black text-[#1A3A5F] flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                <span>تنبيه الطلاب المتأخرين (+24 ساعة)</span>
              </h2>
              {overdueStudents.length > 0 && (
                <span className="text-xs font-black text-rose-700 tabular-nums shrink-0">
                  {overdueStudents.length} طالب متأخر
                </span>
              )}
            </div>

            {overdueStudents.length === 0 ? (
              <div className="rounded-2xl bg-[#EEF5FC] border border-[#C6DCF2] p-3.5 text-xs font-bold text-[#1F5AAA] flex items-center gap-2">
                <Check className="w-4 h-4 text-[#1F5AAA] shrink-0" />
                <span>لا يوجد طلاب متأخرون عن إجابة الأسئلة لأكثر من 24 ساعة حالياً.</span>
              </div>
            ) : (
              <div className="rounded-2xl bg-rose-50 border border-rose-200 p-3.5 space-y-2">
                <p className="text-xs font-bold text-rose-900">
                  تنبيه: الطلاب التالية أسماؤهم لم يجيبوا على أسئلة منشورة منذ أكثر من 24 ساعة:
                </p>
                <div className="divide-y divide-rose-200 bg-white rounded-xl border border-rose-200 px-3">
                  {overdueStudents.map((st) => (
                    <div
                      key={st.code}
                      className="py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-black text-[#1A3A5F] block truncate">
                          {st.studentName}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-600">
                          {st.gradeLabel} · {st.subjectsText} ({st.missedCount}{' '}
                          {st.missedCount === 1 ? 'سؤال' : 'أسئلة'})
                        </span>
                      </div>
                      <span className="text-[11px] font-bold text-rose-700 whitespace-nowrap shrink-0">
                        متأخر {st.overdueSince}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* آخر الأنشطة اليومية (خاصة بالمعلمين فقط وتظهر في اليومي فقط) */}
          <section className="space-y-2.5 bg-white rounded-2xl border border-[#DCE7F3] p-4 sm:p-5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base sm:text-lg font-black text-[#1A3A5F] flex items-center gap-2">
                <Activity className="w-5 h-5 text-[#1F5AAA] shrink-0" />
                <span>آخر الأنشطة اليومية للمعلمين</span>
              </h2>
              {dailyActivities.length > 6 && (
                <button
                  type="button"
                  onClick={() => setShowAllActivities((prev) => !prev)}
                  className="text-xs font-black text-[#1F5AAA] hover:underline cursor-pointer"
                >
                  {showAllActivities ? 'عرض أقل' : `عرض الكل (${dailyActivities.length})`}
                </button>
              )}
            </div>

            <div className="rounded-2xl bg-white border border-[#E6EEF7] divide-y divide-slate-200 px-3.5">
              {dailyActivities.length === 0 ? (
                <p className="py-5 text-center text-xs font-bold text-slate-600">
                  لا توجد أنشطة معلمين مسجلة اليوم بعد
                </p>
              ) : (
                (showAllActivities ? dailyActivities : dailyActivities.slice(0, 6)).map((act) => (
                  <div
                    key={act.id}
                    className="py-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="font-bold text-[#1A3A5F] leading-relaxed min-w-0 flex-1">
                      {act.text}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-600 whitespace-nowrap shrink-0 tabular-nums">
                      {act.timeText}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* 2. التقرير الشهري والأرشيف (Monthly Report & Archive - Image 1)       */}
      {/* ===================================================================== */}
      {reportMode === 'monthly' && (
        <div className="space-y-5">
          {/* 3 Glassmorphic Cards — 2 in row 1, 1 centered in row 2 */}
          <div className="grid grid-cols-2 gap-3">
            {/* Card 1: متوسط أداء الطلاب */}
            <div className={`${GLASS_CARD_CLASS} p-4 text-center flex flex-col items-center justify-center gap-1.5 min-h-[122px]`}>
              <GraduationCap className="w-8 h-8" stroke="url(#azalIconGrad)" />
              <span className="text-xs font-bold text-[#334E68]">متوسط أداء الطلاب</span>
              <span className="text-2xl sm:text-3xl font-black text-[#0F2D4A] tabular-nums">
                {monthlyAvgDisplay}%
              </span>
            </div>

            {/* Card 2: تسليمات الشهر */}
            <div className={`${GLASS_CARD_CLASS} p-4 text-center flex flex-col items-center justify-center gap-1.5 min-h-[122px]`}>
              <FileText className="w-8 h-8" stroke="url(#azalIconGrad)" />
              <span className="text-xs font-bold text-[#334E68]">تسليمات الشهر</span>
              <span className="text-2xl sm:text-3xl font-black text-[#0F2D4A] tabular-nums">
                {monthlySubmissionsDisplay}
              </span>
            </div>

            {/* Card 3: الطلاب المسجلون (centered 50% width below) */}
            <div className="col-span-2 flex justify-center">
              <div className={`${GLASS_CARD_CLASS} w-[calc(50%-6px)] p-4 text-center flex flex-col items-center justify-center gap-1.5 min-h-[122px]`}>
                <Users className="w-8 h-8" stroke="url(#azalIconGrad)" />
                <span className="text-xs font-bold text-[#334E68]">الطلاب المسجلون</span>
                <span className="text-2xl sm:text-3xl font-black text-[#0F2D4A] tabular-nums">
                  {studentPerformanceList.length}
                </span>
              </div>
            </div>
          </div>

          {/* اختر الشهر والسنة + زر أرشفة تقرير + عداد تقارير محفوظة */}
          <div className="rounded-2xl bg-white border border-[#DCE7F3] p-4 space-y-3 shadow-sm">
            <h2 className="text-sm sm:text-base font-black text-[#1A3A5F]">
              اختر الشهر والسنة
            </h2>

            <div className="grid grid-cols-2 gap-2.5">
              {/* Month Select */}
              <div className="relative">
                <CalendarDays className="w-4 h-4 text-[#1F5AAA] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="w-full pr-9 pl-7 py-2.5 rounded-xl border border-[#DCE7F3] bg-[#F4F8FC] text-xs sm:text-sm font-bold text-[#1A3A5F] focus:outline-none focus:border-[#1F5AAA] appearance-none cursor-pointer"
                >
                  {ACADEMIC_MONTHS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-600 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>

              {/* Year Select */}
              <div className="relative">
                <CalendarDays className="w-4 h-4 text-[#1F5AAA] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(Number(e.target.value))}
                  className="w-full pr-9 pl-7 py-2.5 rounded-xl border border-[#DCE7F3] bg-[#F4F8FC] text-xs sm:text-sm font-bold text-[#1A3A5F] focus:outline-none focus:border-[#1F5AAA] appearance-none cursor-pointer tabular-nums"
                >
                  {[currentYear, currentYear - 1, currentYear + 1].map((yr) => (
                    <option key={yr} value={yr}>
                      {yr} / {yr + 1}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-4 h-4 text-slate-600 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
              <button
                type="button"
                onClick={handleArchiveMonth}
                disabled={isArchiving}
                className="px-4 py-2 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs sm:text-sm font-black flex items-center gap-2 shadow-sm cursor-pointer border border-[#194B91] transition"
              >
                <Archive className="w-4 h-4 shrink-0" />
                <span>{isArchiving ? 'جاري الأرشفة...' : 'أرشفة تقرير'}</span>
              </button>

              <div className="px-3 py-1.5 rounded-full bg-[#EEF5FC] border border-[#C6DCF2] text-[#1F5AAA] text-[11px] font-bold flex items-center gap-1.5 tabular-nums">
                <Info className="w-3.5 h-3.5 text-[#1F5AAA] shrink-0" />
                <span>تقارير محفوظة {archivedReports.length}</span>
              </div>
            </div>
          </div>

          {/* نسب إنجاز المواد بأشرطة تقدم كما تظهر في التقرير اليومي */}
          {renderSubjectsProgressSection(
            existingArchivedReport?.subjectBreakdown && existingArchivedReport.subjectBreakdown.length > 0
              ? existingArchivedReport.subjectBreakdown
              : sortedSubjects
          )}

          {/* إدارة صلاحية تعديل الشهور المغلقة (صلاحية المدير) */}
          <section className="space-y-3 bg-white rounded-2xl border border-[#DCE7F3] p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-10 h-10 rounded-2xl bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] flex items-center justify-center shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-black text-[#1A3A5F] truncate">
                    صلاحية تعديل الشهور المغلقة (صلاحية المدير)
                  </h2>
                  <p className="text-[11px] text-[#5C7085] font-semibold">
                    تظل السجلات الشهرية المؤرشفة مغلقة ضد التعديل إلا عند فتحها مؤقتاً بصلاحية مدير المدرسة
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setClosedMonthsScope('grade')}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                    closedMonthsScope === 'grade'
                      ? 'bg-[#1F5AAA] text-white border-[#194B91]'
                      : 'bg-[#F4F8FC] text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                  }`}
                >
                  {getGradeLabelAr(selectedGradeCode)} ({allClosedMonthsList.filter((i) => i.grade === targetGradeNorm).length})
                </button>
                <button
                  type="button"
                  onClick={() => setClosedMonthsScope('all')}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                    closedMonthsScope === 'all'
                      ? 'bg-[#1F5AAA] text-white border-[#194B91]'
                      : 'bg-[#F4F8FC] text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                  }`}
                >
                  جميع الصفوف ({allClosedMonthsList.length})
                </button>
              </div>
            </div>

            {displayedClosedMonths.length === 0 ? (
              <div className="rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] p-5 text-center text-xs font-bold text-[#5C7085]">
                لا توجد دفاتر درجات شهرية مغلقة ومؤرشفة حالياً في هذا النطاق.
              </div>
            ) : (
              <div className="space-y-2.5">
                {displayedClosedMonths.map((item) => {
                  const isBusy = togglingLockId === item.sgDocId;
                  return (
                    <div
                      key={item.sgDocId}
                      className={`rounded-2xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                        item.principalUnlockedEdit
                          ? 'bg-emerald-50/50 border-emerald-200'
                          : 'bg-[#F8FAFD] border-[#DCE7F3]'
                      }`}
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs sm:text-sm font-black text-[#1A3A5F]">
                            {item.subject} — {item.month} {item.year}
                          </span>
                          <span className="px-2 py-0.5 rounded-lg bg-white border border-[#DCE7F3] text-[10px] font-bold text-[#1F5AAA]">
                            {getGradeLabelAr(item.grade)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-black inline-flex items-center gap-1 border ${
                              item.principalUnlockedEdit
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                : 'bg-amber-100 text-amber-900 border-amber-300'
                            }`}
                          >
                            {item.principalUnlockedEdit ? (
                              <>
                                <Unlock className="w-3 h-3" />
                                <span>مفتوح للتعديل بصلاحية المدير</span>
                              </>
                            ) : (
                              <>
                                <Lock className="w-3 h-3" />
                                <span>شهر مغلق (محمي)</span>
                              </>
                            )}
                          </span>
                        </div>
                        <p className="text-[11px] font-semibold text-[#5C7085]">
                          المعلم: {item.teacherName}
                          {item.archivedAt ? ` · تاريخ الأرشفة: ${item.archivedAt}` : ''}
                          {item.principalUnlockedEdit && item.unlockedBy
                            ? ` · فُتح بواسطة: ${item.unlockedBy}`
                            : ''}
                        </p>
                      </div>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleToggleClosedMonthEdit(item)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-black inline-flex items-center justify-center gap-1.5 transition cursor-pointer shrink-0 border ${
                          item.principalUnlockedEdit
                            ? 'bg-amber-600 hover:bg-amber-700 text-white border-amber-700'
                            : 'bg-[#1F5AAA] hover:bg-[#194B91] text-white border-[#194B91]'
                        } ${isBusy ? 'opacity-60 cursor-wait' : ''}`}
                      >
                        {item.principalUnlockedEdit ? (
                          <>
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                            <span>{isBusy ? 'جاري التحديث...' : 'إعادة إغلاق الشهر'}</span>
                          </>
                        ) : (
                          <>
                            <Unlock className="w-3.5 h-3.5 shrink-0" />
                            <span>{isBusy ? 'جاري الفتح...' : 'منح صلاحية التعديل للمعلم'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* 3. التقرير التراكمي السنوي (Cumulative Annual Report - Image 3)         */}
      {/* ===================================================================== */}
      {reportMode === 'cumulative' && (
        <div className="space-y-5">
          {/* Top 2 Pure White Cards side by side */}
          <div className="grid grid-cols-2 gap-3">
            {/* Card 1: متوسط الأداء التراكمي */}
            <div className={`${GLASS_CARD_CLASS} p-4 text-center flex flex-col items-center justify-center gap-1.5 min-h-[126px]`}>
              <BarChart3 className="w-8 h-8" stroke="url(#azalIconGrad)" />
              <span className="text-[11px] sm:text-xs font-bold text-[#1A3A5F]">
                متوسط الأداء التراكمي
              </span>
              <span className="text-2xl sm:text-3xl font-black text-[#1F5AAA] tabular-nums">
                {averageStudentPerformance}%
              </span>
              <span className="text-[11px] font-semibold text-slate-600">
                {studentPerformanceList.length} طالب مسجل
              </span>
            </div>

            {/* Card 2: إجمالي التسليمات في السنة */}
            <div className={`${GLASS_CARD_CLASS} p-4 text-center flex flex-col items-center justify-center gap-1.5 min-h-[126px]`}>
              <FileText className="w-8 h-8" stroke="url(#azalIconGrad)" />
              <span className="text-[11px] sm:text-xs font-bold text-[#1A3A5F]">
                إجمالي التسليمات في السنة
              </span>
              <span className="text-2xl sm:text-3xl font-black text-[#1F5AAA] tabular-nums">
                {totalCount}
              </span>
              <span className="text-[11px] font-semibold text-slate-600">
                تسليمات
              </span>
            </div>
          </div>

          {/* 3rd Card: الطلاب + منحنى تراكمي */}
          <div className={`${GLASS_CARD_CLASS} p-4 space-y-3`}>
            <div className="flex items-center justify-center gap-4">
              <Users className="w-10 h-10 shrink-0" stroke="url(#azalIconGrad)" />
              <div className="text-center">
                <span className="text-xs font-bold text-[#1A3A5F] block">الطلاب</span>
                <div className="flex items-baseline justify-center gap-1.5">
                  <span className="text-2xl sm:text-3xl font-black text-[#1F5AAA] tabular-nums">
                    {studentPerformanceList.length}
                  </span>
                  <span className="text-[11px] font-semibold text-slate-600">طالب مسجل</span>
                </div>
              </div>
            </div>

            {/* Cumulative Area Chart */}
            <div className="w-full pt-1">
              <svg viewBox={`0 0 ${cumulativeSvgW} ${cumulativeSvgH}`} className="w-full h-auto overflow-visible">
                <defs>
                  <linearGradient id="cumLineGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#64A5E6" />
                    <stop offset="55%" stopColor="#1F5AAA" />
                    <stop offset="100%" stopColor="#1A3A5F" />
                  </linearGradient>
                  <linearGradient id="cumFillGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#B3CDE8" stopOpacity="0.45" />
                    <stop offset="55%" stopColor="#64A5E6" stopOpacity="0.25" />
                    <stop offset="100%" stopColor="#1F5AAA" stopOpacity="0.2" />
                  </linearGradient>
                </defs>

                {/* Y-Axis Ticks */}
                {[0, 20, 80, 100].map((val) => {
                  const y = cPadTop + cInnerH - (val / 100) * cInnerH;
                  return (
                    <g key={val}>
                      <line
                        x1={cPadLeft}
                        y1={y}
                        x2={cPadLeft + cInnerW}
                        y2={y}
                        stroke="#CBD5E1"
                        strokeWidth="1"
                      />
                      <text
                        x={cPadLeft - 6}
                        y={y + 3}
                        textAnchor="end"
                        fontSize="10"
                        fontWeight="700"
                        fill="#475569"
                        fontFamily="Cairo"
                      >
                        {val}%
                      </text>
                    </g>
                  );
                })}

                {cumulativeAreaPath && <path d={cumulativeAreaPath} fill="url(#cumFillGrad)" />}
                {cumulativeLinePath && (
                  <path
                    d={cumulativeLinePath}
                    fill="none"
                    stroke="url(#cumLineGrad)"
                    strokeWidth="3.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {/* Peak Percentage Label */}
                {cumulativePoints.length > 0 && (
                  <text
                    x={cumulativePoints[cumulativePoints.length - 1].x}
                    y={cumulativePoints[cumulativePoints.length - 1].y - 8}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="900"
                    fill="#1A3A5F"
                    fontFamily="Cairo"
                  >
                    {averageStudentPerformance}%
                  </text>
                )}

                {/* Month X-Axis Labels */}
                {cumulativePoints.map((pt) => (
                  <text
                    key={pt.label}
                    x={pt.x}
                    y={cPadTop + cInnerH + 18}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    fill="#1A3A5F"
                    fontFamily="Cairo"
                  >
                    {pt.label}
                  </text>
                ))}
              </svg>
            </div>
          </div>

          {/* نسب إنجاز المواد بأشرطة تقدم كما تظهر في التقرير اليومي */}
          {renderSubjectsProgressSection(sortedSubjects)}
        </div>
      )}
    </div>
  );
};

export const PrincipalReportsView = PrincipalStatsTab;
export default PrincipalStatsTab;
