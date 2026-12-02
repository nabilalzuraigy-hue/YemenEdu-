import React, { useState, useEffect, useRef } from 'react';
import {
  FileText,
  PlusCircle,
  Award,
  Camera,
  CheckCircle,
  Clock,
  Download,
  Send,
  Trash2,
  Bell,
  Sparkles,
  ZoomIn,
  CheckCircle2,
  BookOpen,
  Archive,
  Calendar,
  ChevronDown,
  History,
  RefreshCw,
  AlertCircle,
  ArrowRight,
  ArrowLeft,
  MoveHorizontal,
  X,
  Plus,
  Loader2,
  Edit3,
  Image as ImageIcon,
  RotateCcw,
  Folder,
  FolderOpen,
  Lock,
  Unlock,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { collection, query, where, onSnapshot, addDoc, doc, serverTimestamp, setDoc, getDoc, updateDoc } from 'firebase/firestore';
import { db, auth } from '../firebase/config';
import { UserSession, authService, cleanFirestorePayload, normalizeArabicForMatch } from '../services/authService';
import {
  convertFilesToLessonPages,
  MAX_LESSON_PAGES,
  PreparedLessonPage,
  wipeLessonPagesFromMemory,
} from '../utils/lessonFileConverter';
import {
  shuffleAndBalanceQuestions,
  type LessonQuestionKind,
} from '../utils/questionShuffle';
import {
  appDataService,
  ACADEMIC_YEAR_FULL_AR,
  Question,
  Announcement,
  GradeRecord,
  HomeworkSubmission,
  isObjectiveQuestion,
  formatArabicDateTime,
  getQuestionTimestamp,
  doesAnnouncementMatchGrade,
  formatAnnouncementTargetGradesAr,
  getGradeLabelAr,
  isCircularReadByUser,
  normalizeGradeCode,
  ACADEMIC_MONTHS,
  getCurrentAcademicMonth,
  MonthlyGradebookRecord,
  MonthlyGradebookStudent,
  MonthlySubjectGradesDoc,
  MonthlySubjectStudentManualScores,
  ClassSchedule,
} from '../services/appData';
import { playGentleNotificationSound } from '../services/soundUtils';
import { GradeSheetPdfModal, GradeSheetRosterItem } from '../components/GradeSheetPdfModal';
import { UnifiedSidebar } from '../components/UnifiedSidebar';
import { ScheduleGridView, doesSlotMatchTeacher } from '../components/ScheduleGridView';
import { TeacherRecommendationModal } from '../components/TeacherRecommendationModal';
import { ComputerMonthFoldersGrid } from '../components/ComputerMonthFoldersGrid';
import { getAcademicMonthFromTimestamp } from '../components/StudentSubjectGradeTables';
import {
  formatArabicSchoolName,
  getSchoolPrincipalName,
  isGenericPrincipalSender,
  isSimulationAnnouncement,
  cleanPersonName,
  getGradeOrdinalAr,
} from '../utils/schoolDisplay';
import {
  MAX_BEHAVIOR_SCORE,
  MAX_HOMEWORK_SCORE,
  MAX_ORAL_SCORE,
  MAX_WRITTEN_SCORE,
  TERM_DEFINITIONS,
  TermDefinition,
  buildSubjectGradeDocId,
  calculateTermOutcome,
  canonicalSubjectForGrading,
  computeStudentSubjectMonthSummary,
  formatScoreNumber,
  getRatingForMonthScore,
  resolveTermDefinitionForMonth,
  roundToOneDecimal,
  validateMonthlyComponentScore,
} from '../utils/gradingEngine';

interface TeacherDashboardProps {
  session: UserSession;
}

export const TeacherDashboard: React.FC<TeacherDashboardProps> = ({ session }) => {
  const currentUser = session;
  const [activeTab, setActiveTab] = useState<'create_question' | 'gradebook' | 'announcements' | 'schedule'>('create_question');
  const [approvedSchoolSchedules, setApprovedSchoolSchedules] = useState<ClassSchedule[]>(() =>
    session.schoolId ? appDataService.getClassSchedules(session.schoolId).filter((s) => s.isApproved) : []
  );
  
  const teacherGrade = String(normalizeGradeCode(session.grade) || session.grade || '8');
  const teacherClass = session.class || session.grade || '8';
  const teacherSchoolId = session.schoolId || '';
  const teacherSubject = session.subject || 'العلوم';

  // Real-time Firestore synchronized Data (Strictly isolated to teacherSchoolId)
  const [questions, setQuestions] = useState<Question[]>(() =>
    appDataService.getQuestions(teacherGrade, teacherSubject, teacherSchoolId)
  );
  const [registeredGrades, setRegisteredGrades] = useState<GradeRecord[]>(() =>
    appDataService.getGrades(undefined, teacherSubject, teacherSchoolId, teacherGrade)
  );
  
  const [gradeSheetData, setGradeSheetData] = useState(() =>
    appDataService.getStudentGradeSheet(
      teacherGrade,
      teacherSchoolId,
      teacherSubject,
      authService
        .getRegisteredCodes()
        .filter(
          (c) =>
            c.role === 'student' &&
            (c.schoolId || '').trim().toLowerCase() === teacherSchoolId.trim().toLowerCase()
        )
    )
  );

  // Circulars with unread tracking & sound (Read-Only for Teacher, strictly real principal circulars matching grade)
  const [teacherCirculars, setTeacherCirculars] = useState<Array<Announcement & { isRead?: boolean }>>(() => {
    if (!session.schoolId) return [];
    return appDataService
      .getAnnouncements('teacher', session.schoolId, teacherGrade)
      .map((a) => ({ ...a, isRead: false }));
  });
  const playedCircularIdsRef = useRef<Set<string>>(new Set());

  // Monthly Gradebook State & Rollover
  const [activeMonth, setActiveMonth] = useState<string>(() => getCurrentAcademicMonth());
  const [rolloverTimestamp, setRolloverTimestamp] = useState<number>(0);
  const [selectedMonthView, setSelectedMonthView] = useState<string>('active'); // 'active' or archived record ID
  const [archivedGradebooks, setArchivedGradebooks] = useState<MonthlyGradebookRecord[]>([]);
  const [subjectGradeDocs, setSubjectGradeDocs] = useState<MonthlySubjectGradesDoc[]>([]);
  const [rawClassGrades, setRawClassGrades] = useState<GradeRecord[]>(() =>
    appDataService.getGrades(undefined, teacherSubject, teacherSchoolId, teacherGrade)
  );
  const [rawClassSubmissions, setRawClassSubmissions] = useState<HomeworkSubmission[]>(() =>
    appDataService.getSubmissions(undefined, teacherGrade, teacherSubject, teacherSchoolId)
  );
  const [gradebookViewMode, setGradebookViewMode] = useState<'monthly_4tabs' | 'term_3months'>('monthly_4tabs');
  const [selectedComponentTab, setSelectedComponentTab] = useState<'all' | 'homework' | 'oral' | 'written' | 'behavior'>('all');
  const [selectedTermId, setSelectedTermId] = useState<TermDefinition['id']>(() =>
    resolveTermDefinitionForMonth(getCurrentAcademicMonth()).id
  );
  const [manualScoresDraft, setManualScoresDraft] = useState<Record<string, { oral: string; written: string; behavior: string }>>({});
  const [draftMonthKey, setDraftMonthKey] = useState<string>('');
  const [gradeInputError, setGradeInputError] = useState<string | null>(null);
  const [isSavingManualGrades, setIsSavingManualGrades] = useState<boolean>(false);
  const [isArchiving, setIsArchiving] = useState<boolean>(false);
  const [showArchiveConfirm, setShowArchiveConfirm] = useState<boolean>(false);
  const [showPdfModal, setShowPdfModal] = useState<boolean>(false);

  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isRecommendationsModalOpen, setIsRecommendationsModalOpen] = useState<boolean>(false);
  const [activeSidebarView, setActiveSidebarView] = useState<string>('dashboard');
  const [isQuestionsArchiveView, setIsQuestionsArchiveView] = useState<boolean>(false);
  const [openedQuestionsArchiveMonth, setOpenedQuestionsArchiveMonth] = useState<string | null>(null);
  const [expandedArchiveDayKeys, setExpandedArchiveDayKeys] = useState<Record<string, boolean>>({});
  const [isGradesArchiveFolderView, setIsGradesArchiveFolderView] = useState<boolean>(false);
  const [openedGradesArchiveMonth, setOpenedGradesArchiveMonth] = useState<string | null>(null);
  const [isCircularsArchiveFolderView, setIsCircularsArchiveFolderView] = useState<boolean>(false);
  const [openedCircularsArchiveMonth, setOpenedCircularsArchiveMonth] = useState<string | null>(null);
  const [expandedCircularDayKeys, setExpandedCircularDayKeys] = useState<Record<string, boolean>>({});
  const [markingCircularId, setMarkingCircularId] = useState<string | null>(null);
  const [answeredQuestionIdsFromGrades, setAnsweredQuestionIdsFromGrades] = useState<Set<string>>(() => new Set());
  const [answeredQuestionIdsFromSubs, setAnsweredQuestionIdsFromSubs] = useState<Set<string>>(() => new Set());
  const [locallyArchivedQuestionIds, setLocallyArchivedQuestionIds] = useState<Record<string, number>>(() => {
    try {
      const sKey = (session.schoolId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
      const tKey = (session.code || 'teacher').replace(/[^a-zA-Z0-9_-]/g, '_');
      const raw = localStorage.getItem(`teacher_archived_q_map_${sKey}_${tKey}`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const [archiveAlertOpen, setArchiveAlertOpen] = useState<boolean>(false);
  const [pendingAckBatchKeys, setPendingAckBatchKeys] = useState<string[]>([]);
  const gradebookTableScrollRef = useRef<HTMLDivElement>(null);

  const scrollGradebookTable = (direction: 'left' | 'right') => {
    if (!gradebookTableScrollRef.current) return;
    const offset = direction === 'left' ? -180 : 180;
    gradebookTableScrollRef.current.scrollBy({ left: offset, behavior: 'smooth' });
  };

  const rolloverTimestampRef = useRef<number>(0);
  rolloverTimestampRef.current = rolloverTimestamp;

  // Listen for toggle-sidebar events from Header
  useEffect(() => {
    const handleToggle = () => setIsSidebarOpen((prev) => !prev);
    window.addEventListener('toggle-sidebar', handleToggle);
    return () => window.removeEventListener('toggle-sidebar', handleToggle);
  }, []);

  const handleSelectSidebarView = (view: 'dashboard' | 'schedule' | 'archive_questions' | 'archive_grades' | 'archive_circulars') => {
    setActiveSidebarView(view);
    if (view === 'dashboard') {
      setActiveTab('create_question');
      setIsQuestionsArchiveView(false);
      setOpenedQuestionsArchiveMonth(null);
      setIsGradesArchiveFolderView(false);
      setOpenedGradesArchiveMonth(null);
      setIsCircularsArchiveFolderView(false);
      setOpenedCircularsArchiveMonth(null);
      setSelectedMonthView('active');
    } else if (view === 'schedule') {
      setActiveTab('schedule');
      setIsQuestionsArchiveView(false);
      setIsGradesArchiveFolderView(false);
      setIsCircularsArchiveFolderView(false);
    } else if (view === 'archive_questions') {
      setActiveTab('create_question');
      setIsQuestionsArchiveView(true);
      setOpenedQuestionsArchiveMonth(null);
      setExpandedArchiveDayKeys({});
      setIsGradesArchiveFolderView(false);
      setIsCircularsArchiveFolderView(false);
    } else if (view === 'archive_grades') {
      setActiveTab('gradebook');
      setIsQuestionsArchiveView(false);
      setIsGradesArchiveFolderView(true);
      setOpenedGradesArchiveMonth(null);
      setIsCircularsArchiveFolderView(false);
      setSelectedMonthView('active');
    } else if (view === 'archive_circulars') {
      setActiveTab('announcements');
      setIsQuestionsArchiveView(false);
      setIsGradesArchiveFolderView(false);
      setIsCircularsArchiveFolderView(true);
      setOpenedCircularsArchiveMonth(null);
      setExpandedCircularDayKeys({});
    }
  };

  useEffect(() => {
    if (!currentUser?.schoolId) return;

    const refreshData = () => {
      const normalizedSchool = teacherSchoolId.trim().toLowerCase();
      const allStudentCodes = authService
        .getRegisteredCodes()
        .filter(
          (c) =>
            c.role === 'student' &&
            (c.schoolId || '').trim().toLowerCase() === normalizedSchool
        );
      setQuestions(appDataService.getQuestions(teacherGrade, teacherSubject, teacherSchoolId));
      setRegisteredGrades(appDataService.getGrades(undefined, teacherSubject, teacherSchoolId, teacherGrade));
      setGradeSheetData(
        appDataService.getStudentGradeSheet(teacherGrade, teacherSchoolId, teacherSubject, allStudentCodes, rolloverTimestamp)
      );
      setApprovedSchoolSchedules(
        appDataService.getClassSchedules(teacherSchoolId).filter((s) => s.isApproved)
      );
    };

    const unsubData = appDataService.subscribe(refreshData);
    const unsubAuth = authService.subscribe(refreshData);

    // 1. Direct Firestore Circulars query: where('schoolId','==',currentUser.schoolId), where('target','in',['teachers','all'])
    let unsubCirc = () => {};
    try {
      if (!currentUser?.schoolId) return;
      const qCirc = query(
        collection(db, 'circulars'),
        where('schoolId', '==', currentUser.schoolId),
        where('target', 'in', ['teachers', 'all'])
      );
      unsubCirc = onSnapshot(
        qCirc,
        (snap) => {
          const list = snap.empty
            ? []
            : snap.docs
                .map((d) => {
                  const data = d.data();
                  const resolvedSender =
                    data.senderName && !isGenericPrincipalSender(data.senderName)
                      ? data.senderName
                      : getSchoolPrincipalName(data.schoolId || session.schoolId, session.schoolName);
                  return {
                    id: d.id,
                    title: data.title || '',
                    content: data.content || '',
                    target: data.target || 'teachers',
                    targetGrades: Array.isArray(data.targetGrades) ? data.targetGrades : undefined,
                    priority: data.priority || 'عادي',
                    senderName: resolvedSender,
                    senderRoleAr: data.senderRoleAr || 'مدير المدرسة',
                    schoolId: data.schoolId || session.schoolId,
                    createdAt: data.createdAtFormatted || 'الآن',
                    timestamp: typeof data.timestamp === 'number' ? data.timestamp : undefined,
                    readCount: Number(data.readCount || 0),
                    readByCodes: Array.isArray(data.readByCodes) ? data.readByCodes : [],
                    readReceipts: Array.isArray(data.readReceipts) ? data.readReceipts : [],
                    firstReadAt: typeof data.firstReadAt === 'number' ? data.firstReadAt : undefined,
                    lastReadAt: typeof data.lastReadAt === 'number' ? data.lastReadAt : undefined,
                    isArchivedByRead: Boolean(data.isArchivedByRead),
                    archivedAt: typeof data.archivedAt === 'number' ? data.archivedAt : undefined,
                    isRead: false,
                  };
                })
                .filter(
                  (c) => !isSimulationAnnouncement(c) && doesAnnouncementMatchGrade(c, teacherGrade)
                );

          if (list.length > 0) {
            // Trigger gentle audio chime alert if a new unread circular arrived
            let hasNewCircular = false;
            list.forEach((c) => {
              if (!isCircularReadByUser(c, session.code) && !playedCircularIdsRef.current.has(c.id)) {
                playedCircularIdsRef.current.add(c.id);
                hasNewCircular = true;
              }
            });
            if (hasNewCircular && playedCircularIdsRef.current.size > 0) {
              playGentleNotificationSound();
            }

            setTeacherCirculars((prev) => {
              return list.map((l) => {
                const match = prev.find((p) => p.id === l.id);
                const readInFirestore = isCircularReadByUser(l, session.code);
                return { ...l, isRead: readInFirestore || Boolean(match?.isRead) };
              });
            });
          } else {
            setTeacherCirculars([]);
          }
        },
        () => {}
      );
    } catch (_) {}

    // 2. Direct Firestore Monthly Gradebooks & Rollover Meta query
    let unsubGradebooks = () => {};
    try {
      if (!currentUser?.schoolId) return;
      const qGb = query(
        collection(db, 'monthlyGradebooks'),
        where('schoolId', '==', currentUser.schoolId)
      );
      unsubGradebooks = onSnapshot(
        qGb,
        (snap) => {
          if (!snap.empty) {
            const allDocs: any[] = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
            const metaDoc = allDocs.find(
              (d: any) =>
                d.id === `meta_${currentUser.schoolId}_${teacherGrade}_${encodeURIComponent(teacherSubject)}` ||
                d.id === `meta_${currentUser.schoolId}_${teacherGrade}`
            );
            if (metaDoc) {
              if (metaDoc.activeMonth) setActiveMonth(metaDoc.activeMonth);
              if (typeof metaDoc.rolloverTimestamp === 'number') {
                setRolloverTimestamp(metaDoc.rolloverTimestamp);
                rolloverTimestampRef.current = metaDoc.rolloverTimestamp;
              }
            }

            const sgDocs = allDocs
              .filter(
                (d: any) =>
                  (String(d.id || '').startsWith('sg_') || d.recordType === 'monthly_subject_grades') &&
                  (!d.grade || normalizeGradeCode(d.grade) === normalizeGradeCode(teacherGrade) || d.grade === teacherGrade) &&
                  (!d.subject || canonicalSubjectForGrading(d.subject) === canonicalSubjectForGrading(teacherSubject))
              )
              .map((d: any) => d as MonthlySubjectGradesDoc);
            setSubjectGradeDocs(sgDocs);

            const archives = allDocs
              .filter(
                (d: any) =>
                  !String(d.id || '').startsWith('meta_') &&
                  !String(d.id || '').startsWith('sg_') &&
                  d.recordType !== 'monthly_subject_grades' &&
                  (!d.grade || d.grade === teacherGrade) &&
                  (!d.subject || canonicalSubjectForGrading(d.subject) === canonicalSubjectForGrading(teacherSubject))
              )
              .map((d: any) => d as MonthlyGradebookRecord)
              .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

            setArchivedGradebooks(archives);
          }
        },
        (err) => console.warn('monthlyGradebooks listener notice:', err)
      );
    } catch (_) {}

    // 3. Direct Firestore Grades query: where('schoolId','==',currentUser.schoolId)
    let unsubGrades = () => {};
    try {
      if (!currentUser?.schoolId) return;
      const qGrades = query(
        collection(db, 'grades'),
        where('schoolId', '==', currentUser.schoolId)
      );
      unsubGrades = onSnapshot(
        qGrades,
        (snap) => {
          const list = snap.docs.map((d) => ({ ...d.data(), id: d.id } as GradeRecord));
          const cutoff = rolloverTimestampRef.current || 0;
          const normalizedSchool = (currentUser.schoolId || '').trim().toLowerCase();
          const allClassSubjectGrades = list.filter((g) => {
            if ((g.schoolId || '').trim().toLowerCase() !== normalizedSchool) return false;
            const matchesClass = !g.class && !g.grade ? true : (g.class === teacherClass || g.grade === teacherGrade || normalizeGradeCode(g.grade || g.class) === normalizeGradeCode(teacherGrade));
            if (!matchesClass) return false;
            const matchesSubject =
              !g.subject ||
              canonicalSubjectForGrading(g.subjectName || g.subject) === canonicalSubjectForGrading(teacherSubject) ||
              g.subject === teacherSubject ||
              g.subjectName === teacherSubject;
            return matchesSubject;
          });
          setRawClassGrades(allClassSubjectGrades);

          const filteredForClass = allClassSubjectGrades.filter((g) => {
            if (cutoff > 0) {
              const ts = (g as any).timestamp || getQuestionTimestamp(g) || 0;
              return ts >= cutoff;
            }
            return true;
          });
          setRegisteredGrades(filteredForClass);
          setAnsweredQuestionIdsFromGrades(
            new Set(
              filteredForClass
                .map((g) => g.questionId)
                .filter((id): id is string => Boolean(id && String(id).trim()))
            )
          );

          // Requirement 4: Query grades, groupBy studentCode, real totalObtained & totalMax, strictly this school
          const allStudentCodes = authService.getRegisteredCodes().filter(
            (c) =>
              c.role === 'student' &&
              (c.schoolId || '').trim().toLowerCase() === normalizedSchool &&
              (!c.grade || c.grade === teacherGrade || (c as any).class === teacherClass)
          );

          const studentGradesGrouped: Record<string, { totalObtained: number; totalMax: number; count: number; name: string; schoolId?: string; phone?: string }> = {};

          allStudentCodes.forEach((st) => {
            studentGradesGrouped[st.code] = {
              totalObtained: 0,
              totalMax: 0,
              count: 0,
              name: st.assignedToName || 'طالب مدرسي',
              schoolId: st.schoolId || session.schoolId,
              phone: st.phone || '—',
            };
          });

          filteredForClass.forEach((g) => {
            const sc = g.studentCode;
            if (!sc) return;
            if (!studentGradesGrouped[sc]) {
              studentGradesGrouped[sc] = {
                totalObtained: 0,
                totalMax: 0,
                count: 0,
                name: g.studentName || sc,
                schoolId: g.schoolId || session.schoolId,
                phone: '—',
              };
            }
            const obtained = Number(g.obtained !== undefined ? g.obtained : (g.score || 0));
            const total = Number(g.total !== undefined ? g.total : (g.maxScore || 5));
            studentGradesGrouped[sc].totalObtained += obtained;
            studentGradesGrouped[sc].totalMax += total;
            studentGradesGrouped[sc].count += 1;
            if (g.studentName) studentGradesGrouped[sc].name = g.studentName;
          });

          const calculatedRoster = Object.entries(studentGradesGrouped).map(([code, data]) => {
            const totalObtained = data.totalObtained;
            const totalMax = data.totalMax;
            const percentage = totalMax > 0 ? Math.round((totalObtained / totalMax) * 100) : 0;

            let rating = 'ممتاز (أ)';
            let ratingBadgeColor = 'bg-emerald-100 text-emerald-800 border-emerald-300';
            if (data.count === 0) {
              rating = 'لم يُرصد';
              ratingBadgeColor = 'bg-gray-100 text-gray-700 border-gray-200';
            } else if (percentage < 50) {
              rating = 'ضعيف (هـ)';
              ratingBadgeColor = 'bg-rose-100 text-rose-800 border-rose-300';
            } else if (percentage < 65) {
              rating = 'مقبول (د)';
              ratingBadgeColor = 'bg-orange-100 text-orange-800 border-orange-300';
            } else if (percentage < 80) {
              rating = 'جيد (ج)';
              ratingBadgeColor = 'bg-amber-100 text-amber-800 border-amber-300';
            } else if (percentage < 90) {
              rating = 'جيد جداً (ب)';
              ratingBadgeColor = 'bg-blue-100 text-blue-800 border-blue-300';
            }

            return {
              code,
              name: data.name,
              phone: data.phone || '—',
              schoolId: data.schoolId || session.schoolId,
              grade: teacherGrade,
              submissionsCount: data.count,
              gradedCount: data.count,
              totalEarned: totalObtained,
              totalPossible: totalMax > 0 ? totalMax : 5,
              percentage,
              rating,
              ratingBadgeColor,
              latestGradeRecord: undefined as any,
            };
          });

          setGradeSheetData(calculatedRoster);
        },
        () => {}
      );
    } catch (_) {}

    // 4. Direct Firestore Submissions query for accurate submissions count
    let unsubSubs = () => {};
    try {
      if (!currentUser?.schoolId) return;
      const qSubs = query(
        collection(db, 'submissions'),
        where('schoolId', '==', currentUser.schoolId)
      );
      unsubSubs = onSnapshot(
        qSubs,
        (snap) => {
          const cutoff = rolloverTimestampRef.current || 0;
          const normalizedSchool = (currentUser.schoolId || '').trim().toLowerCase();
          const allClassSubs = snap.docs
            .map((d) => ({ ...d.data(), id: d.id } as HomeworkSubmission))
            .filter((sub: any) => (sub.schoolId || '').trim().toLowerCase() === normalizedSchool)
            .filter((sub: any) => {
              const matchesClass = !sub.class && !sub.grade ? true : (sub.class === teacherClass || sub.grade === teacherGrade || normalizeGradeCode(sub.grade || sub.class) === normalizeGradeCode(teacherGrade));
              if (!matchesClass) return false;
              return (
                !sub.subject ||
                canonicalSubjectForGrading(sub.subject) === canonicalSubjectForGrading(teacherSubject) ||
                sub.subject === teacherSubject
              );
            });
          setRawClassSubmissions(allClassSubs);

          const subsList = allClassSubs.filter((sub: any) => {
            if (cutoff > 0) {
              const ts = (sub as any).timestamp || getQuestionTimestamp(sub) || 0;
              return ts >= cutoff;
            }
            return true;
          });
          setAnsweredQuestionIdsFromSubs(
            new Set(
              subsList
                .filter((sub: any) => {
                  const matchesClass = !sub.class && !sub.grade ? true : (sub.class === teacherClass || sub.grade === teacherGrade);
                  if (!matchesClass) return false;
                  const matchesSubject =
                    !sub.subject ||
                    sub.subject === teacherSubject ||
                    String(sub.subject).includes(teacherSubject) ||
                    teacherSubject.includes(String(sub.subject));
                  return matchesSubject;
                })
                .map((sub: any) => sub.questionId)
                .filter((id): id is string => Boolean(id && String(id).trim()))
            )
          );
          setGradeSheetData((prev) =>
            prev.map((s) => {
              const matchingCount = subsList.filter(
                (sub) => sub.studentCode === s.code
              ).length;
              return {
                ...s,
                submissionsCount: Math.max(s.submissionsCount, matchingCount, s.gradedCount),
              };
            })
          );
        },
        () => {}
      );
    } catch (_) {}

    // 5. Direct Firestore Questions query: Strictly scoped to schoolId + class + subject (unlimited)
    let unsubQuestions = () => {};
    try {
      if (!currentUser?.schoolId) return;
      const normalizedSchool = currentUser.schoolId.trim().toLowerCase();
      const qQuestions = query(
        collection(db, 'questions'),
        where('schoolId', '==', currentUser.schoolId),
        where('class', '==', teacherClass)
      );
      unsubQuestions = onSnapshot(
        qQuestions,
        (snap) => {
          const raw = snap.empty
            ? []
            : snap.docs
                .map((d) => ({ ...d.data(), id: d.id } as Question))
                .filter(
                  (q) =>
                    (q.schoolId || '').trim().toLowerCase() === normalizedSchool &&
                    (!q.subject || q.subject === teacherSubject)
                );
          const seen = new Set<string>();
          const distinct: Question[] = [];
          for (const q of raw) {
            const textKey = (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase();
            const dedupKey = `${q.schoolId || ''}_${q.grade || q.class || ''}_${q.subject || ''}_${textKey}`;
            if (!seen.has(dedupKey)) {
              seen.add(dedupKey);
              distinct.push(q);
            }
          }
          // Sort newest first (الأحدث فالأحدث)
          distinct.sort((a, b) => getQuestionTimestamp(b) - getQuestionTimestamp(a));
          setQuestions(distinct);
        },
        () => {}
      );
    } catch (_) {}

    // 6. Direct Firestore query: Approved Fixed Term 1 Weekly Class Schedules (single-field query, no composite index needed)
    let unsubSchedules = () => {};
    try {
      if (currentUser?.schoolId) {
        const normalizedSchool = currentUser.schoolId.trim().toLowerCase();
        const qSched = query(
          collection(db, 'class_schedules'),
          where('schoolId', '==', currentUser.schoolId)
        );
        unsubSchedules = onSnapshot(
          qSched,
          (snap) => {
            const list = snap.docs
              .map((d) => ({ ...d.data(), id: d.id } as ClassSchedule))
              .filter((s) => (s.schoolId || '').trim().toLowerCase() === normalizedSchool && s.isApproved === true)
              .sort((a, b) => Number(a.grade) - Number(b.grade));
            setApprovedSchoolSchedules(list);
          },
          () => {}
        );
      }
    } catch (_) {}

    return () => {
      unsubData();
      unsubAuth();
      unsubCirc();
      unsubGradebooks();
      unsubGrades();
      unsubSubs();
      unsubQuestions();
      unsubSchedules();
    };
  }, [session.subject, session.schoolId, teacherClass, teacherGrade, teacherSchoolId, teacherSubject]);

  // Strict Teacher Isolation: Teacher ONLY sees Term 1 schedules of classes/grades they actually teach
  const teacherTaughtSchedules = approvedSchoolSchedules.filter((sch) => {
    const entries = sch.entries || [];
    if (entries.length === 0 && sch.scheduleImageUrl) {
      return !teacherGrade || String(sch.grade).trim() === String(teacherGrade).trim();
    }
    const matchesByTeacherName = entries.some((slot) =>
      slot.teacherName?.trim() ? doesSlotMatchTeacher(slot, session.name) : false
    );
    if (matchesByTeacherName) return true;

    // Fallback when supervisor did not type teacher names in the teacher's assigned grade
    if (String(sch.grade).trim() === String(teacherGrade).trim()) {
      const normTeacherSubj = normalizeArabicForMatch(teacherSubject);
      return entries.some((slot) => {
        if (slot.teacherName?.trim()) return false;
        const normSlotSubj = normalizeArabicForMatch(slot.subject || '');
        return Boolean(
          normTeacherSubj &&
            normSlotSubj &&
            (normSlotSubj.includes(normTeacherSubj) || normTeacherSubj.includes(normSlotSubj))
        );
      });
    }
    return false;
  });

  const unreadCircularsCount = teacherCirculars.filter(
    (c) => !isCircularReadByUser(c, session.code) && !c.isRead
  ).length;

  const handleMarkTeacherCircularRead = async (anc: Announcement) => {
    if (!anc?.id || markingCircularId === anc.id) return;
    setMarkingCircularId(anc.id);
    const nowMs = Date.now();
    setTeacherCirculars((prev) =>
      prev.map((c) =>
        c.id === anc.id
          ? {
              ...c,
              isRead: true,
              readByCodes: Array.from(new Set([...(c.readByCodes || []), session.code])),
              isArchivedByRead: true,
              lastReadAt: nowMs,
              archivedAt: c.archivedAt || nowMs,
            }
          : c
      )
    );
    try {
      await appDataService.markCircularAsRead(anc.id, {
        code: session.code,
        name: session.name,
        role: 'teacher',
        grade: teacherGrade,
      });
      setToastMsg('✅ تمت قراءة التعميم ونقله تلقائياً إلى أرشيف التعاميم');
      setTimeout(() => setToastMsg(null), 3500);
    } finally {
      setMarkingCircularId(null);
    }
  };

  // Question Creation Form State & Pagination
  const [visibleQuestionsCount, setVisibleQuestionsCount] = useState<number>(50);
  const [qText, setQText] = useState('');
  const [options, setOptions] = useState<string[]>(['', '', '', '']);
  const [correctOptionIndex, setCorrectOptionIndex] = useState<number>(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [isPublishingManual, setIsPublishingManual] = useState<boolean>(false);
  const [manualPublishSuccess, setManualPublishSuccess] = useState<boolean>(false);
  const [manualButtonPulse, setManualButtonPulse] = useState<boolean>(false);

  // Quick Lesson Questions Upload & Daily Quota (5 questions/day limit, zero technical jargon)
  interface DraftLessonQuestion {
    id: string;
    questionKind: LessonQuestionKind;
    questionText: string;
    options: string[];
    correctIndex: number;
    points: number;
  }

  const QUESTION_KIND_LABELS: Record<LessonQuestionKind, string> = {
    mcq: 'اختيار من متعدد',
    true_false: 'صح أو خطأ',
    fill_blank: 'أكمل العبارة',
  };

  const getLocalDateKey = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const [todayDateKey, setTodayDateKey] = useState<string>(() => getLocalDateKey());
  const safeSchoolKey = (teacherSchoolId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeTeacherKey = (session.code || 'teacher').replace(/[^a-zA-Z0-9_-]/g, '_');
  const quotaDocId = `${safeSchoolKey}_${safeTeacherKey}_${todayDateKey}`;
  const draftStorageKey = `lesson_draft_${quotaDocId}`;
  const localQuotaStorageKey = `lesson_quota_used_${quotaDocId}`;

  const [dailyQuotaUsed, setDailyQuotaUsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(`lesson_quota_used_${safeSchoolKey}_${safeTeacherKey}_${getLocalDateKey()}`) === '1';
    } catch {
      return false;
    }
  });
  const [dailyQuotaLoading, setDailyQuotaLoading] = useState<boolean>(true);
  const defaultQuestionDistribution = { mcq: 2, trueFalse: 1, fillBlank: 0 };
  const [queuedLessonPages, setQueuedLessonPages] = useState<PreparedLessonPage[]>([]);
  const [isConvertingPages, setIsConvertingPages] = useState<boolean>(false);
  const [isPreparingQuestions, setIsPreparingQuestions] = useState<boolean>(false);
  const isPreparingQuestionsRef = useRef<boolean>(false);
  const [lessonFlowError, setLessonFlowError] = useState<string | null>(null);
  const [lessonLimitNotice, setLessonLimitNotice] = useState<string | null>(null);
  const [preparedQuestions, setPreparedQuestions] = useState<DraftLessonQuestion[]>(() => {
    try {
      const saved = localStorage.getItem(`lesson_draft_${safeSchoolKey}_${safeTeacherKey}_${getLocalDateKey()}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed.map((q: any) => ({
            ...q,
            questionKind: q?.questionKind || (Array.isArray(q?.options) && q.options.length === 2 ? 'true_false' : 'mcq'),
          }));
        }
      }
    } catch {
      // ignore storage read error
    }
    return [];
  });
  const [isSendingPrepared, setIsSendingPrepared] = useState<boolean>(false);

  const lessonCameraInputRef = useRef<HTMLInputElement>(null);
  const lessonAddMoreInputRef = useRef<HTMLInputElement>(null);
  const lessonRegenerateUploadInputRef = useRef<HTMLInputElement>(null);

  const formatDayKeyFromTimestamp = (ts: number): string => {
    const d = new Date(ts || Date.now());
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const formatArabicDayLabel = (dayKey: string): string => {
    const parts = dayKey.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return dayKey;
    const targetDate = new Date(parts[0], parts[1] - 1, parts[2]);
    const now = new Date();
    const todayKey = formatDayKeyFromTimestamp(now.getTime());
    const yesterdayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = formatDayKeyFromTimestamp(yesterdayDate.getTime());

    let formattedDate = dayKey;
    try {
      formattedDate = new Intl.DateTimeFormat('ar-YE', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(targetDate);
    } catch {
      formattedDate = dayKey;
    }

    if (dayKey === todayKey) return `اليوم — ${formattedDate}`;
    if (dayKey === yesterdayKey) return `أمس — ${formattedDate}`;
    return formattedDate;
  };

  const answeredQuestionIds = React.useMemo(() => {
    const merged = new Set<string>();
    answeredQuestionIdsFromGrades.forEach((id) => merged.add(id));
    answeredQuestionIdsFromSubs.forEach((id) => merged.add(id));
    registeredGrades.forEach((g) => {
      if (g.questionId) merged.add(g.questionId);
    });
    const localSubs = appDataService.getSubmissions(undefined, teacherSubject, teacherGrade, teacherSchoolId);
    localSubs.forEach((s) => {
      if (s.questionId) merged.add(s.questionId);
    });
    return merged;
  }, [answeredQuestionIdsFromGrades, answeredQuestionIdsFromSubs, registeredGrades, teacherSubject, teacherGrade, teacherSchoolId]);

  const isQuestionArchivedForTeacher = (q: Question): boolean => {
    return Boolean(
      (q as any).archivedByTeacherAt ||
        locallyArchivedQuestionIds[q.id] ||
        (q.id && answeredQuestionIds.has(q.id))
    );
  };

  const archivedAlertAckStorageKey = `teacher_archive_alert_ack_${safeSchoolKey}_${safeTeacherKey}`;
  const archivedMapStorageKey = `teacher_archived_q_map_${safeSchoolKey}_${safeTeacherKey}`;

  // Automatic archival of day's questions once students start answering them + alert notification
  useEffect(() => {
    if (questions.length === 0 || answeredQuestionIds.size === 0) return;

    const currentMonthQuestions = questions.filter((q) => {
      if (rolloverTimestamp > 0) {
        const ts = (q as any).timestamp || getQuestionTimestamp(q) || 0;
        return ts >= rolloverTimestamp;
      }
      return true;
    });

    const unarchivedQuestions = currentMonthQuestions.filter(
      (q) => !(q as any).archivedByTeacherAt && !locallyArchivedQuestionIds[q.id]
    );
    if (unarchivedQuestions.length === 0) return;

    const byDay = new Map<string, Question[]>();
    for (const q of unarchivedQuestions) {
      const ts = (q as any).timestamp || getQuestionTimestamp(q) || Date.now();
      const dayKey = formatDayKeyFromTimestamp(ts);
      const list = byDay.get(dayKey) || [];
      list.push(q);
      byDay.set(dayKey, list);
    }

    const newlyArchivedIds: Record<string, number> = {};
    const newBatchAckKeys: string[] = [];
    const nowTs = Date.now();

    let ackSet = new Set<string>();
    try {
      const savedAck = localStorage.getItem(archivedAlertAckStorageKey);
      if (savedAck) ackSet = new Set(JSON.parse(savedAck));
    } catch {
      // ignore
    }

    byDay.forEach((dayQuestions, dayKey) => {
      const hasAnyStudentAnswer = dayQuestions.some((q) => q.id && answeredQuestionIds.has(q.id));
      if (!hasAnyStudentAnswer) return;

      const sortedIds = dayQuestions.map((q) => q.id).filter(Boolean).sort();
      const batchKey = `${dayKey}_${sortedIds[0] || 'batch'}`;
      if (!ackSet.has(batchKey)) {
        newBatchAckKeys.push(batchKey);
      }

      dayQuestions.forEach((q) => {
        if (!q.id) return;
        newlyArchivedIds[q.id] = nowTs;
        updateDoc(doc(db, 'questions', q.id), { archivedByTeacherAt: nowTs }).catch(() => {});
      });
    });

    if (Object.keys(newlyArchivedIds).length > 0) {
      setLocallyArchivedQuestionIds((prev) => {
        const merged = { ...prev, ...newlyArchivedIds };
        try {
          localStorage.setItem(archivedMapStorageKey, JSON.stringify(merged));
        } catch {
          // ignore
        }
        return merged;
      });
    }

    if (newBatchAckKeys.length > 0) {
      setPendingAckBatchKeys((prev) => Array.from(new Set([...prev, ...newBatchAckKeys])));
      setArchiveAlertOpen(true);
    }
  }, [questions, answeredQuestionIds, rolloverTimestamp, locallyArchivedQuestionIds, archivedAlertAckStorageKey, archivedMapStorageKey]);

  const handleConfirmArchiveAlert = () => {
    try {
      const savedAck = localStorage.getItem(archivedAlertAckStorageKey);
      const ackSet = new Set<string>(savedAck ? JSON.parse(savedAck) : []);
      pendingAckBatchKeys.forEach((k) => ackSet.add(k));
      localStorage.setItem(archivedAlertAckStorageKey, JSON.stringify(Array.from(ackSet)));
    } catch {
      // ignore
    }
    setPendingAckBatchKeys([]);
    setArchiveAlertOpen(false);
  };

  // Automatic midnight rollover check
  useEffect(() => {
    const interval = setInterval(() => {
      const currentKey = getLocalDateKey();
      if (currentKey !== todayDateKey) {
        setTodayDateKey(currentKey);
        setQueuedLessonPages((prev) => {
          wipeLessonPagesFromMemory(prev);
          return [];
        });
        setPreparedQuestions([]);
        setLessonFlowError(null);
        setLessonLimitNotice(null);
      }
    }, 30000);
    return () => clearInterval(interval);
  }, [todayDateKey]);

  // Real-time Firestore listener for teacher's daily 5-question quota
  useEffect(() => {
    setDailyQuotaLoading(true);
    const quotaRef = doc(db, 'teacher_daily_quotas', quotaDocId);
    const unsubQuota = onSnapshot(
      quotaRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          setDailyQuotaUsed(Boolean(data?.used));
        } else {
          setDailyQuotaUsed(false);
        }
        setDailyQuotaLoading(false);
      },
      () => {
        setDailyQuotaLoading(false);
      }
    );
    return () => unsubQuota();
  }, [quotaDocId]);

  // Sync unsent draft questions locally until submitted
  useEffect(() => {
    try {
      if (preparedQuestions.length > 0) {
        localStorage.setItem(draftStorageKey, JSON.stringify(preparedQuestions));
      } else {
        localStorage.removeItem(draftStorageKey);
      }
    } catch {
      // ignore quota/storage errors
    }
  }, [preparedQuestions, draftStorageKey]);

  const QUOTA_EXHAUSTED_MESSAGE =
    'تم تجهيز أسئلة اليوم، عدد الأسئلة لليوم الواحد لا يتجاوز 3 أسئلة، يمكنك تجهيز أسئلة جديدة غداً';

  const raceWithTimeout = <T,>(promise: Promise<T>, ms = 2500): Promise<T> => {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  };

  const verifyQuotaAvailable = async (): Promise<boolean> => {
    let localUsed = false;
    try {
      localUsed = localStorage.getItem(localQuotaStorageKey) === '1';
    } catch {
      // ignore storage errors
    }
    if (dailyQuotaUsed || localUsed) {
      setDailyQuotaUsed(true);
      setLessonFlowError(QUOTA_EXHAUSTED_MESSAGE);
      return false;
    }
    try {
      const snap = await raceWithTimeout(
        getDoc(doc(db, 'teacher_daily_quotas', quotaDocId)),
        2500
      );
      if (snap.exists() && Boolean(snap.data()?.used)) {
        setDailyQuotaUsed(true);
        try {
          localStorage.setItem(localQuotaStorageKey, '1');
        } catch {
          // ignore
        }
        setLessonFlowError(QUOTA_EXHAUSTED_MESSAGE);
        return false;
      }
    } catch {
      // fallback to reactive/local state if Firestore WebChannel is slow or offline
    }
    return true;
  };

  const prepareQuestionsFromPages = async (
    pagesToProcess: PreparedLessonPage[],
    options?: { isRegenerate?: boolean; previousQuestionTexts?: string[]; skipQuotaCheck?: boolean }
  ) => {
    if (pagesToProcess.length === 0 || isPreparingQuestionsRef.current) return;

    // Show waiting screen synchronously before any async operation
    isPreparingQuestionsRef.current = true;
    setLessonFlowError(null);
    setIsPreparingQuestions(true);

    const isRegenerate = Boolean(options?.isRegenerate);
    try {
      if (!isRegenerate && !options?.skipQuotaCheck) {
        const allowed = await verifyQuotaAvailable();
        if (!allowed) {
          setQueuedLessonPages([]);
          setLessonLimitNotice(null);
          return;
        }
      }

      const selectedPages = pagesToProcess.slice(0, MAX_LESSON_PAGES);
      const combinedLessonText = selectedPages
        .map((p, idx) =>
          p.extractedText && p.extractedText.trim().length > 0
            ? `[${p.sourceLabel || `صفحة ${idx + 1}`}]\n${p.extractedText.trim()}`
            : ''
        )
        .filter(Boolean)
        .join('\n\n')
        .slice(0, 18000);

      const imagesToSend = selectedPages
        .filter((p) => !p.extractedText || p.extractedText.trim().length < 40)
        .map((p) => ({
          base64: p.base64,
          mimeType: p.mimeType,
        }));

      const payloadBody = JSON.stringify({
        images: imagesToSend,
        lessonText: combinedLessonText,
        grade: teacherGrade,
        subject: teacherSubject,
        distribution: defaultQuestionDistribution,
        previousQuestions: options?.previousQuestionTexts || [],
      });

      const sendRequest = async () => {
        const controller = new AbortController();
        const fetchTimer = setTimeout(() => controller.abort(), 95000);
        try {
          return await fetch('/api/lesson/prepare-questions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: payloadBody,
          });
        } finally {
          clearTimeout(fetchTimer);
        }
      };

      let res = await sendRequest();
      if (res.status === 503) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        res = await sendRequest();
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || 'تعذر تجهيز الأسئلة حالياً، يرجى المحاولة مرة أخرى.');
      }

      const incoming = Array.isArray(data?.questions) ? data.questions.slice(0, 3) : [];
      if (incoming.length === 0) {
        throw new Error('تعذر تجهيز الأسئلة بوضوح، يرجى المحاولة بصور أوضح.');
      }

      // Apply anti-cheat option shuffling & balanced A/B/C/D distribution
      const balanced = shuffleAndBalanceQuestions(
        incoming.map((q: any) => ({
          questionKind: (q?.questionKind || (Array.isArray(q?.options) && q.options.length === 2 ? 'true_false' : 'mcq')) as LessonQuestionKind,
          questionText: String(q?.questionText || '').trim(),
          options: Array.isArray(q?.options) ? q.options.map((o: unknown) => String(o || '').trim()) : [],
          correctIndex: typeof q?.correctIndex === 'number' ? q.correctIndex : 0,
          points: 5,
        }))
      );

      const formattedDrafts: DraftLessonQuestion[] = balanced.map((q, idx) => ({
        id: `draft-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        questionKind: q.questionKind || 'mcq',
        questionText: q.questionText,
        options: q.options,
        correctIndex: q.correctIndex,
        points: 5,
      }));

      // Lock daily quota locally + in Firestore (bounded by timeout so UI never hangs)
      setDailyQuotaUsed(true);
      try {
        localStorage.setItem(localQuotaStorageKey, '1');
      } catch {
        // ignore
      }
      await raceWithTimeout(
        setDoc(
          doc(db, 'teacher_daily_quotas', quotaDocId),
          cleanFirestorePayload({
            id: quotaDocId,
            schoolId: teacherSchoolId,
            teacherCode: session.code,
            teacherName: session.name,
            date: todayDateKey,
            used: true,
            questionsCount: formattedDrafts.length,
            updatedAt: Date.now(),
          }),
          { merge: true }
        ),
        3500
      ).catch(() => {});

      // Wipe all lesson page images immediately from memory after questions are prepared (never stored in Firestore)
      wipeLessonPagesFromMemory(selectedPages);
      wipeLessonPagesFromMemory(pagesToProcess);
      setPreparedQuestions(formattedDrafts);
      setQueuedLessonPages([]);
      setLessonLimitNotice(null);
    } catch (err: any) {
      const rawMsg = err instanceof Error ? err.message : String(err || '');
      const lowerMsg = rawMsg.toLowerCase();
      if (err?.name === 'AbortError') {
        setLessonFlowError('استغرق تجهيز الأسئلة وقتاً أطول من المعتاد، يرجى الضغط على "جهّز الأسئلة الآن" للمحاولة مرة أخرى.');
      } else if (
        lowerMsg.includes('failed to fetch') ||
        lowerMsg.includes('networkerror') ||
        lowerMsg.includes('load failed') ||
        lowerMsg.includes('network request failed')
      ) {
        setLessonFlowError('انقطع الاتصال بالإنترنت مؤقتاً أثناء الإرسال، تحقق من الشبكة ثم اضغط على "جهّز الأسئلة الآن" للمحاولة مرة أخرى.');
      } else {
        setLessonFlowError(
          rawMsg || 'تعذر تجهيز الأسئلة حالياً، يرجى المحاولة مرة أخرى.'
        );
      }
    } finally {
      isPreparingQuestionsRef.current = false;
      setIsPreparingQuestions(false);
    }
  };

  const handleRegenerateQuestions = async () => {
    if (isPreparingQuestions || isConvertingPages || preparedQuestions.length === 0) return;
    setLessonFlowError(null);
    // Images are wiped from memory immediately after generation; open camera to capture pages again for regeneration
    lessonRegenerateUploadInputRef.current?.click();
  };

  const handleRegenerateFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';
    setLessonFlowError(null);
    setIsConvertingPages(true);
    try {
      const result = await convertFilesToLessonPages(files, 0);
      if (result.pages.length === 0) {
        setLessonFlowError('لم يتم العثور على صور صالحة، يرجى تصوير صفحات الدرس مرة أخرى.');
        return;
      }
      setIsConvertingPages(false);
      await prepareQuestionsFromPages(result.pages.slice(0, MAX_LESSON_PAGES), {
        isRegenerate: true,
        previousQuestionTexts: preparedQuestions.map((q) => q.questionText),
      });
    } catch (err) {
      setLessonFlowError(
        err instanceof Error ? err.message : 'تعذر قراءة الصورة الملتقطة، يرجى إعادة التصوير بوضوح.'
      );
    } finally {
      setIsConvertingPages(false);
    }
  };

  const handleTriggerLessonUpload = async (inputRef: React.RefObject<HTMLInputElement | null>) => {
    setLessonFlowError(null);
    if (isPreparingQuestionsRef.current || isPreparingQuestions || isConvertingPages) return;
    if (queuedLessonPages.length >= MAX_LESSON_PAGES) {
      setLessonLimitNotice('وصلت للحد الأقصى، سيتم تجهيز الأسئلة الآن');
      await prepareQuestionsFromPages(queuedLessonPages.slice(0, MAX_LESSON_PAGES));
      return;
    }
    // Check fast state/local quota synchronously so Android camera picker opens directly inside user gesture
    let localUsed = false;
    try {
      localUsed = localStorage.getItem(localQuotaStorageKey) === '1';
    } catch {
      // ignore
    }
    if (dailyQuotaUsed || localUsed) {
      setDailyQuotaUsed(true);
      setLessonFlowError(QUOTA_EXHAUSTED_MESSAGE);
      return;
    }
    inputRef.current?.click();
  };

  const handleLessonFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';

    setLessonFlowError(null);
    setLessonLimitNotice(null);

    const allowed = await verifyQuotaAvailable();
    if (!allowed) return;

    setIsConvertingPages(true);
    try {
      const result = await convertFilesToLessonPages(files, queuedLessonPages.length);
      const mergedPages = [...queuedLessonPages, ...result.pages].slice(0, MAX_LESSON_PAGES);

      if (mergedPages.length === 0) {
        setLessonFlowError('لم يتم العثور على صور صالحة، يرجى تصوير صفحات الدرس مرة أخرى.');
        return;
      }

      setQueuedLessonPages(mergedPages);

      if (mergedPages.length >= MAX_LESSON_PAGES || result.hitLimit) {
        setLessonLimitNotice('وصلت للحد الأقصى، سيتم تجهيز الأسئلة الآن');
        setIsConvertingPages(false);
        await prepareQuestionsFromPages(mergedPages, { skipQuotaCheck: true });
        return;
      }
    } catch (err) {
      setLessonFlowError(
        err instanceof Error ? err.message : 'تعذر قراءة الصورة الملتقطة، يرجى إعادة التصوير بوضوح.'
      );
    } finally {
      setIsConvertingPages(false);
    }
  };

  const handleRemoveQueuedPage = (pageId: string) => {
    setQueuedLessonPages((prev) => {
      const removed = prev.filter((p) => p.id === pageId);
      wipeLessonPagesFromMemory(removed);
      return prev.filter((p) => p.id !== pageId);
    });
    setLessonLimitNotice(null);
  };

  const handleUpdateDraftQuestion = (
    draftId: string,
    updater: (prev: DraftLessonQuestion) => DraftLessonQuestion
  ) => {
    setPreparedQuestions((prev) => prev.map((q) => (q.id === draftId ? updater(q) : q)));
  };

  const handleDeleteDraftQuestion = (draftId: string) => {
    setPreparedQuestions((prev) => prev.filter((q) => q.id !== draftId));
  };

  const saveBatchQuestionsToFirestore = async (
    batch: Array<{
      questionKind?: LessonQuestionKind;
      questionText: string;
      options: string[];
      correctIndex: number;
      points: number;
    }>
  ): Promise<number> => {
    const studentClass = session.class || teacherGrade;
    const baseNow = Date.now();
    let savedCount = 0;

    for (let i = 0; i < batch.length; i++) {
      const draft = batch[i];
      const cleanQText = draft.questionText.trim();
      const cleanOptions = draft.options.map((o) => o.trim());
      const now = new Date(baseNow + i);
      const nowFormatted = formatArabicDateTime(now);

      const newQuestionData = {
        schoolId: session.schoolId,
        class: studentClass,
        classId: studentClass,
        grade: (session.grade as '7' | '8' | '9') || '8',
        subject: session.subject || 'العلوم',
        type: 'سؤال موضوعي',
        questionKind: draft.questionKind || (cleanOptions.length === 2 ? 'true_false' : 'mcq'),
        text: cleanQText,
        questionText: cleanQText,
        options: cleanOptions,
        correctIndex: draft.correctIndex,
        correctOption: draft.correctIndex,
        points: 5,
        teacherName: session.name,
        teacherId: auth.currentUser?.uid || session.code,
        isPublished: true,
        createdAtFormatted: nowFormatted,
        timestamp: baseNow + i,
        month: activeMonth,
      };

      try {
        const docRef = await addDoc(
          collection(db, 'questions'),
          cleanFirestorePayload({
            ...newQuestionData,
            createdAt: serverTimestamp(),
          })
        );
        await appDataService.addQuestion({
          ...newQuestionData,
          id: docRef.id,
          createdAt: now.toISOString(),
        } as any);
      } catch {
        await appDataService.addQuestion({
          ...newQuestionData,
          createdAt: now.toISOString(),
        });
      }
      savedCount += 1;
    }

    return savedCount;
  };

  const handleSendPreparedQuestions = async () => {
    if (preparedQuestions.length === 0 || isSendingPrepared) return;

    for (let i = 0; i < preparedQuestions.length; i++) {
      const q = preparedQuestions[i];
      if (!q.questionText.trim()) {
        setLessonFlowError(`يرجى كتابة نص السؤال رقم (${i + 1}) قبل الإرسال.`);
        return;
      }
      if (q.options.length < 2 || q.options.some((opt) => !opt.trim())) {
        setLessonFlowError(`يرجى تعبئة جميع الخيارات للسؤال رقم (${i + 1}).`);
        return;
      }
    }

    setLessonFlowError(null);
    setIsSendingPrepared(true);

    try {
      const savedCount = await saveBatchQuestionsToFirestore(preparedQuestions);

      setPreparedQuestions([]);
      setQueuedLessonPages((prev) => {
        wipeLessonPagesFromMemory(prev);
        return [];
      });
      try {
        localStorage.removeItem(draftStorageKey);
      } catch {
        // ignore
      }
      setToastMsg(`✅ تم إرسال (${savedCount}) أسئلة بنجاح إلى بنك الأسئلة!`);
      setTimeout(() => setToastMsg(null), 4000);
    } catch {
      setLessonFlowError('تعذر حفظ الأسئلة حالياً، يرجى المحاولة مرة أخرى.');
    } finally {
      setIsSendingPrepared(false);
    }
  };

  const todayManualQuestionsCount = questions.filter((q) => {
    const ts = (q as any).timestamp || getQuestionTimestamp(q) || 0;
    const isToday = formatDayKeyFromTimestamp(ts) === todayDateKey;
    if (!isToday) return false;
    return (q as any).creationMode === 'manual' || !q.questionKind;
  }).length;

  // 1. Submit New Manual MCQ Question (Multiple Choice, Fixed 5 points, Variable Daily Question Count)
  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPublishingManual) return;

    if (!qText.trim()) {
      setToastMsg('يرجى كتابة نص السؤال.');
      setTimeout(() => setToastMsg(null), 3500);
      return;
    }

    const emptyOpt = options.some((opt) => !opt.trim());
    if (emptyOpt) {
      setToastMsg('يرجى تعبئة جميع الخيارات الأربعة للسؤال.');
      setTimeout(() => setToastMsg(null), 3500);
      return;
    }

    const studentClass = session.class || teacherGrade;
    const cleanQText = qText.trim();
    const n = cleanQText.replace(/\s+/g, ' ').toLowerCase();

    // 1- منع التكرار (نفس النص فقط):
    if (questions.some((q) => (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase() === n)) {
      setToastMsg('نفس السؤال موجود مسبقاً في بنك الأسئلة.');
      setTimeout(() => setToastMsg(null), 3500);
      return;
    }

    setManualButtonPulse(true);
    setIsPublishingManual(true);
    setManualPublishSuccess(false);

    const now = new Date();
    const nowFormatted = formatArabicDateTime(now);
    const nowTimestamp = now.getTime();

    const newQuestionData = {
      schoolId: session.schoolId,
      class: studentClass,
      classId: studentClass,
      grade: (session.grade as '7' | '8' | '9') || '8',
      subject: session.subject || 'العلوم',
      type: 'سؤال موضوعي',
      creationMode: 'manual',
      text: cleanQText,
      questionText: cleanQText,
      options,
      correctIndex: correctOptionIndex,
      correctOption: correctOptionIndex,
      points: 5,
      teacherName: session.name,
      teacherId: auth.currentUser?.uid || session.code,
      isPublished: true,
      createdAtFormatted: nowFormatted,
      timestamp: nowTimestamp,
      month: activeMonth,
    };

    try {
      try {
        const docRef = await addDoc(collection(db, 'questions'), cleanFirestorePayload({
          ...newQuestionData,
          createdAt: serverTimestamp(),
        }));
        await appDataService.addQuestion({
          ...newQuestionData,
          id: docRef.id,
          createdAt: now.toISOString(),
        } as any);
      } catch {
        await appDataService.addQuestion({
          ...newQuestionData,
          createdAt: now.toISOString(),
        });
      }

      setQText('');
      setOptions(['', '', '', '']);
      setManualPublishSuccess(true);
      setToastMsg('✅ تم النشر بنجاح وإضافة السؤال إلى بنك الأسئلة!');
      setTimeout(() => setToastMsg(null), 3000);
      setTimeout(() => setManualPublishSuccess(false), 2600);
    } finally {
      setIsPublishingManual(false);
      setTimeout(() => setManualButtonPulse(false), 750);
    }
  };

  // Monthly Archive and Rollover Handler
  const handleArchiveAndRollover = async () => {
    if (isArchiving) return;
    setIsArchiving(true);
    try {
      const now = Date.now();
      const nowFormatted = new Date().toLocaleDateString('ar-YE', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

      // Find next academic month
      const currentMonthIndex = ACADEMIC_MONTHS.indexOf(activeMonth as any);
      const nextMonth =
        currentMonthIndex >= 0 && currentMonthIndex < ACADEMIC_MONTHS.length - 1
          ? ACADEMIC_MONTHS[currentMonthIndex + 1]
          : ACADEMIC_MONTHS[0];

      const recordId = `gb_${session.schoolId}_${teacherGrade}_${encodeURIComponent(teacherSubject)}_${encodeURIComponent(activeMonth)}_${new Date().getFullYear()}`;
      const currentYearVal = new Date().getFullYear();

      // Questions of current month to archive
      const currentMonthQuestions = questions.filter((q) => {
        if (rolloverTimestamp > 0) {
          const ts = (q as any).timestamp || getQuestionTimestamp(q) || 0;
          return ts >= rolloverTimestamp;
        }
        return true;
      });

      const sgDocId = buildSubjectGradeDocId(session.schoolId, teacherGrade, teacherSubject, activeMonth, currentYearVal);
      const sgExisting = subjectGradeDocs.find((d) => d.id === sgDocId);
      const sgStudentsPayload: Record<string, MonthlySubjectStudentManualScores> = {};

      const archivedRoster: MonthlyGradebookStudent[] = gradeSheetData.map((s) => {
        const sum = computeStudentSubjectMonthSummary({
          studentCode: s.code,
          schoolId: session.schoolId,
          grade: teacherGrade,
          subject: teacherSubject,
          month: activeMonth,
          allQuestions: questions,
          allGrades: rawClassGrades,
          allSubmissions: rawClassSubmissions,
          archivedGradebooks,
          subjectGradeDocs,
        });
        const ratingInfo = getRatingForMonthScore(
          sum.monthTotal,
          sum.isComplete || sum.homeworkGivenCount > 0
        );
        sgStudentsPayload[s.code] = {
          studentCode: s.code,
          studentName: s.name,
          oralScore: sum.oralScore,
          writtenScore: sum.writtenScore,
          behaviorScore: sum.behaviorScore,
          updatedAt: now,
          updatedBy: session.name,
        };
        return {
          code: s.code,
          name: s.name,
          phone: s.phone,
          submissionsCount: sum.deliveryDaysCount,
          totalEarned: sum.monthTotal,
          totalPossible: 100,
          percentage: Math.round(sum.monthTotal),
          rating: ratingInfo.rating,
          ratingBadgeColor: ratingInfo.badgeColor,
          homeworkCorrectCount: sum.homeworkCorrectCount,
          homeworkGivenCount: sum.homeworkGivenCount,
          homeworkScore: sum.homeworkScore,
          deliveryDaysCount: sum.deliveryDaysCount,
          oralScore: sum.oralScore,
          writtenScore: sum.writtenScore,
          behaviorScore: sum.behaviorScore,
          monthTotal: sum.monthTotal,
          isComplete: sum.isComplete,
        };
      });

      const record: MonthlyGradebookRecord = {
        id: recordId,
        schoolId: session.schoolId,
        teacherId: session.code,
        teacherName: session.name,
        grade: teacherGrade,
        subject: teacherSubject,
        month: activeMonth,
        year: currentYearVal,
        archivedAt: nowFormatted,
        timestamp: now,
        isClosed: true,
        principalUnlockedEdit: Boolean(sgExisting?.principalUnlockedEdit),
        roster: archivedRoster,
        questions: currentMonthQuestions.map((q) => ({
          ...q,
          month: activeMonth,
        })),
        totalStudents: archivedRoster.length,
        averagePercentage:
          archivedRoster.length > 0
            ? Math.round(archivedRoster.reduce((acc, curr) => acc + (curr.monthTotal ?? curr.percentage), 0) / archivedRoster.length)
            : 0,
      };

      // 1. Save archive record in Firestore (preserving old monthly records)
      await appDataService.archiveMonthlyGradebook(record);

      // 2. Lock sg_* monthly subject grade doc so teacher cannot edit closed month without Principal permission
      await setDoc(
        doc(db, 'monthlyGradebooks', sgDocId),
        cleanFirestorePayload({
          id: sgDocId,
          recordType: 'monthly_subject_grades',
          schoolId: session.schoolId,
          grade: teacherGrade,
          subject: canonicalSubjectForGrading(teacherSubject),
          month: activeMonth,
          year: currentYearVal,
          teacherId: session.code,
          teacherName: session.name,
          students: { ...(sgExisting?.students || {}), ...sgStudentsPayload },
          isClosed: true,
          principalUnlockedEdit: false,
          updatedAt: now,
        }),
        { merge: true }
      );

      // 3. Save rollover metadata in Firestore
      const metaDocId = `meta_${session.schoolId}_${teacherGrade}_${encodeURIComponent(teacherSubject)}`;
      await setDoc(doc(db, 'monthlyGradebooks', metaDocId), cleanFirestorePayload({
        id: metaDocId,
        schoolId: session.schoolId,
        grade: teacherGrade,
        subject: teacherSubject,
        activeMonth: nextMonth,
        rolloverTimestamp: now,
        lastArchivedMonth: activeMonth,
        updatedAt: now,
      }));

      // 4. Update local states
      setActiveMonth(nextMonth);
      setRolloverTimestamp(now);
      rolloverTimestampRef.current = now;
      setSelectedMonthView('active');
      setShowArchiveConfirm(false);
      setToastMsg(`تم بنجاح ترحيل وإغلاق كشف درجات شهر (${activeMonth})، وبدء كشف درجات جديد لشهر (${nextMonth})!`);
      setTimeout(() => setToastMsg(null), 4000);
    } catch (err) {
      console.error('Error during archive & rollover:', err);
      setToastMsg('حدث خطأ أثناء أرشفة وترحيل الكشف. يرجى المحاولة مرة أخرى.');
      setTimeout(() => setToastMsg(null), 4000);
    } finally {
      setIsArchiving(false);
    }
  };

  // Export Grade Sheet (4 Components + Month Total /100 + Term Outcome /20)
  const handleExportCSV = (customRoster?: GradeSheetRosterItem[], customMonthLabel?: string) => {
    const isViewingArchive = selectedMonthView !== 'active';
    const selectedArchive = isViewingArchive
      ? archivedGradebooks.find((a) => a.id === selectedMonthView)
      : null;
    const rosterToExport: GradeSheetRosterItem[] =
      customRoster || (selectedArchive ? selectedArchive.roster : gradeSheetData);
    const monthLabel = customMonthLabel || (isViewingArchive ? (selectedArchive?.month || 'مؤرشف') : activeMonth);

    const headers = 'كود الطالب,اسم الطالب,الشهر,الواجب (صح/معطى),درجة الواجب (/20),أيام التسليم (معلومة فقط),الشفهي (/20),التحريري (/40),السلوك (/20),مجموع الشهر (/100),المحصلة (/20),التقدير\n';
    const rows = rosterToExport
      .map(
        (s) =>
          `${s.code},${s.name},${monthLabel},${s.homeworkCorrectCount ?? 0}/${s.homeworkGivenCount ?? 0},${s.homeworkScore ?? 0},${s.deliveryDaysCount ?? s.submissionsCount},${s.oralScore ?? 'لم يرصد'},${s.writtenScore ?? 'لم يرصد'},${s.behaviorScore ?? 'لم يرصد'},${s.monthTotal ?? s.totalEarned},${s.termOutcomeText || 'بانتظار اكتمال 3 شهور'},${s.rating}`
      )
      .join('\n');

    const blob = new Blob(['\uFEFF' + headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `كشف_درجات_${formatArabicSchoolName(session.schoolName, session.schoolId)}_${teacherGrade}_${session.subject || 'العلوم'}_${monthLabel}.csv`;
    link.click();
  };

  if (!currentUser) {
    return (
      <div className="min-h-dvh bg-[#EDF0F5] flex items-center justify-center font-bold text-slate-700 font-['Cairo'] text-sm">
        جاري التحميل...
      </div>
    );
  }

  if (!currentUser.schoolId && currentUser.role !== 'super_admin') {
    return (
      <div className="min-h-dvh bg-[#EDF0F5] flex items-center justify-center font-bold text-slate-700 font-['Cairo'] text-sm">
        جاري تحميل بيانات المدرسة...
      </div>
    );
  }

  const isViewingArchive = selectedMonthView !== 'active';
  const selectedArchive = isViewingArchive
    ? archivedGradebooks.find((a) => a.id === selectedMonthView)
    : null;
  const displayedRoster = selectedArchive ? selectedArchive.roster : gradeSheetData;
  const teacherGradeLabel = getGradeLabelAr(teacherGrade);

  return (
    <div className="min-h-dvh bg-[#EDF0F5]">
    <div className="max-w-7xl mx-auto px-3 sm:px-6 py-5 pb-[max(7.5rem,calc(6.5rem+env(safe-area-inset-bottom)))] space-y-6 text-right font-['Cairo','Tajawal']">
      {/* Soft Pastel Sky-Blue Hero Card matching reference screenshot */}
      <div className="relative overflow-hidden rounded-[28px] bg-gradient-to-l from-[#B3CDE8] to-[#CBE0F4] border border-[#9BBEDF] shadow-[0_6px_20px_rgba(26,58,95,0.08)] p-5 sm:p-6 text-[#1A3A5F]">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2.5">
              <span className="p-2.5 rounded-2xl bg-white text-[#1F5AAA] border border-[#DCE7F3] shadow-xs shrink-0">
                <FileText className="w-6 h-6" />
              </span>
              <h1 className="text-xl sm:text-2xl font-black font-['Cairo'] text-[#1A3A5F] tracking-tight">
                لوحة تحكم المعلم
              </h1>
            </div>
            <div className="space-y-0.5 pr-1">
              <p className="text-sm sm:text-base font-black text-[#1A3A5F]">
                أهلاً بك أ. {cleanPersonName(session.name, teacherSubject)}
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm font-bold text-[#28486B]">
                <span>المادة: <strong className="text-[#1A3A5F] font-black">{teacherSubject}</strong></span>
                <span>الصف: <strong className="text-[#1A3A5F] font-black">{getGradeOrdinalAr(teacherGrade)}</strong></span>
                <span className="text-[#1F5AAA] font-extrabold">{formatArabicSchoolName(session.schoolName, session.schoolId)}</span>
                <span className="px-2 py-0.5 rounded-lg bg-white/80 text-[#1A3A5F] border border-[#DCE7F3] text-[11px] font-black">{ACADEMIC_YEAR_FULL_AR}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            {/* جدول الحصص الأسبوعي الثابت للترم الأول (للصفوف التي يدرسها المعلم فقط) */}
            <button
              type="button"
              onClick={() => setActiveTab((prev) => (prev === 'schedule' ? 'create_question' : 'schedule'))}
              className={`px-3.5 py-2.5 rounded-2xl border shadow-sm transition cursor-pointer flex items-center gap-2 text-xs font-black whitespace-nowrap shrink-0 ${
                activeTab === 'schedule'
                  ? 'bg-[#1A3A5F] text-white border-[#1A3A5F]'
                  : 'bg-white hover:bg-[#EEF5FC] text-[#1F5AAA] border-[#DCE7F3]'
              }`}
              title="جدول الحصص الأسبوعي (الترم الأول)"
            >
              <Calendar className="w-4 h-4 shrink-0" />
              <span>جدول الحصص</span>
              {teacherTaughtSchedules.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] text-[10px] font-black">
                  {teacherTaughtSchedules.length}
                </span>
              )}
            </button>

            {/* جرس التعاميم والتوجيهات */}
            <button
              type="button"
              onClick={() => {
                setActiveTab('announcements');
                setIsCircularsArchiveFolderView(false);
                setOpenedCircularsArchiveMonth(null);
              }}
              className="relative p-2.5 rounded-2xl bg-[#1F5AAA] hover:bg-[#194B91] text-white border border-[#194B91] shadow-sm transition cursor-pointer flex items-center gap-2"
              title="تعاميم وتوجيهات الإدارة المدرسية"
            >
              <div className="relative">
                <Bell className="w-5 h-5 text-white" />
                {unreadCircularsCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center border border-white animate-ping" />
                )}
                {unreadCircularsCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center border border-white shadow">
                    {unreadCircularsCount}
                  </span>
                )}
              </div>
              <span className="text-xs font-black hidden sm:inline">التعاميم</span>
            </button>

            <div className="flex items-center gap-2 bg-white px-3.5 py-2 rounded-2xl border border-[#DCE7F3] shadow-2xs">
              <Clock className="w-4 h-4 text-[#1F5AAA]" />
              <span className="text-xs font-bold text-[#1A3A5F]">
                صلاحية الحساب: <strong className="text-[#1F5AAA] font-mono">{session.daysRemaining} يوم</strong>
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Toast Notification */}
      {toastMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border-2 border-emerald-400 text-emerald-950 text-xs sm:text-sm font-bold flex items-center justify-between shadow-sm animate-in fade-in">
          <span>{toastMsg}</span>
          <button onClick={() => setToastMsg(null)} className="text-emerald-800 font-black">✕</button>
        </div>
      )}

      {/* TAB 1: ADD QUESTION / QUESTIONS ARCHIVE (Computer Folders + Collapsible Date Accordions) */}
      {activeTab === 'create_question' && isQuestionsArchiveView && (
        <div className="space-y-5">
          {(() => {
            const dailyArchivedQuestions = questions.filter((q) => isQuestionArchivedForTeacher(q));
            const monthlyArchivedQuestions = archivedGradebooks.flatMap((arc) =>
              (arc.questions || []).map((q) => ({ ...q, month: q.month || arc.month }))
            );
            const combinedArchived = [...dailyArchivedQuestions, ...monthlyArchivedQuestions].filter(
              (q, index, self) =>
                index ===
                self.findIndex(
                  (t) =>
                    (t.id && t.id === q.id) ||
                    ((t.questionText || t.text || '').trim().replace(/\s+/g, ' ').toLowerCase() ===
                      (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase() &&
                      t.subject === q.subject &&
                      (t.grade === q.grade || t.class === q.class))
                )
            );
            combinedArchived.sort((a, b) => getQuestionTimestamp(b) - getQuestionTimestamp(a));

            const resolveQuestionMonth = (q: Question): string => {
              if (q.month && (ACADEMIC_MONTHS as readonly string[]).includes(q.month)) {
                return q.month;
              }
              const ts = (q as any).timestamp || getQuestionTimestamp(q) || Date.now();
              return getAcademicMonthFromTimestamp(ts);
            };

            const monthQuestions = openedQuestionsArchiveMonth
              ? combinedArchived.filter((q) => resolveQuestionMonth(q) === openedQuestionsArchiveMonth)
              : [];

            const dayGroupMap = new Map<string, Question[]>();
            for (const q of monthQuestions) {
              const ts = (q as any).timestamp || getQuestionTimestamp(q) || Date.now();
              const dKey = formatDayKeyFromTimestamp(ts);
              const arr = dayGroupMap.get(dKey) || [];
              arr.push(q);
              dayGroupMap.set(dKey, arr);
            }
            const dayGroups = Array.from(dayGroupMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
            const staggerDelays = [
              'delay-[0ms]',
              'delay-[45ms]',
              'delay-[90ms]',
              'delay-[135ms]',
              'delay-[180ms]',
              'delay-[225ms]',
            ];

            return (
              <>
                <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-sm flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 bg-[#EEF5FC] text-[#1F5AAA] rounded-xl border border-[#C6DCF2]">
                      <Archive className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-black text-base text-[#1A3A5F]">
                        أرشيف الأسئلة ({combinedArchived.length})
                      </h3>
                      <p className="text-xs text-slate-600 font-semibold mt-0.5">
                        الأسئلة المؤرشفة منظمة في مجلدات الشهور ومطوية حسب تاريخ الإنشاء • {getGradeLabelAr(teacherGrade)} • {ACADEMIC_YEAR_FULL_AR}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {openedQuestionsArchiveMonth && (
                      <button
                        type="button"
                        onClick={() => {
                          setOpenedQuestionsArchiveMonth(null);
                          setExpandedArchiveDayKeys({});
                        }}
                        className="px-3.5 py-2 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1.5 transition cursor-pointer"
                      >
                        <ArrowRight className="w-4 h-4" />
                        <span>العودة لمجلدات الشهور</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setIsQuestionsArchiveView(false);
                        setOpenedQuestionsArchiveMonth(null);
                        setExpandedArchiveDayKeys({});
                        setActiveSidebarView('dashboard');
                        setSelectedMonthView('active');
                      }}
                      className="px-4 py-2 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black flex items-center gap-1.5 transition shadow-sm cursor-pointer border border-[#194B91]"
                    >
                      <ArrowRight className="w-4 h-4" />
                      <span>العودة إلى إضافة سؤال</span>
                    </button>
                  </div>
                </div>

                {!openedQuestionsArchiveMonth ? (
                  <ComputerMonthFoldersGrid
                    currentMonth={activeMonth}
                    getCountForMonth={(m) =>
                      combinedArchived.filter((q) => resolveQuestionMonth(q) === m).length
                    }
                    unitLabel="سؤال"
                    headerTitle="مجلدات أرشيف الأسئلة الشهرية — اضغط لفتح المجلد:"
                    onSelectMonth={(monthName) => {
                      setOpenedQuestionsArchiveMonth(monthName);
                      setExpandedArchiveDayKeys({});
                    }}
                  />
                ) : (
                  <div className="space-y-4">
                    <div className="bg-[#F4F8FC] border border-[#DCE7F3] rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FolderOpen className="w-5 h-5 text-amber-600 shrink-0" />
                        <span className="text-xs sm:text-sm font-black text-[#1A3A5F]">
                          مجلد شهر ({openedQuestionsArchiveMonth})
                        </span>
                      </div>
                      <span className="text-xs font-bold text-[#1F5AAA] tabular-nums">
                        {monthQuestions.length} سؤال في هذا الشهر
                      </span>
                    </div>

                    {dayGroups.length === 0 ? (
                      <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center shadow-sm">
                        <Folder className="w-12 h-12 text-[#9BBEDF] mx-auto mb-3" />
                        <h4 className="font-black text-base text-[#1A3A5F]">
                          مجلد شهر ({openedQuestionsArchiveMonth}) فارغ حالياً
                        </h4>
                        <p className="text-xs text-slate-600 font-medium mt-1">
                          تنتقل أسئلة اليوم تلقائياً إلى هنا عند بدء الطلاب بالإجابة عليها.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {dayGroups.map(([dayKey, dayQuestions]) => {
                          const isExpanded = Boolean(expandedArchiveDayKeys[dayKey]);
                          return (
                            <div
                              key={dayKey}
                              className="bg-white rounded-2xl border border-[#DCE7F3] shadow-2xs overflow-hidden transition-colors"
                            >
                              {/* Collapsible Date Trigger Header (Collapsed by default) */}
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                onClick={() =>
                                  setExpandedArchiveDayKeys((prev) => ({
                                    ...prev,
                                    [dayKey]: !prev[dayKey],
                                  }))
                                }
                                className={`w-full px-4 py-3.5 flex items-center justify-between gap-3 text-right transition-colors cursor-pointer ${
                                  isExpanded
                                    ? 'bg-[#EEF5FC] border-b border-[#C6DCF2]'
                                    : 'bg-white hover:bg-[#F4F8FC]'
                                }`}
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  {isExpanded ? (
                                    <FolderOpen className="w-5 h-5 text-amber-600 shrink-0" />
                                  ) : (
                                    <Folder className="w-5 h-5 text-amber-500 fill-amber-200/60 shrink-0" />
                                  )}
                                  <span className="text-xs sm:text-sm font-black text-[#1A3A5F] truncate">
                                    {formatArabicDayLabel(dayKey)}
                                  </span>
                                </div>

                                <div className="flex items-center gap-2.5 shrink-0">
                                  <span className="text-xs font-black text-[#1F5AAA] tabular-nums">
                                    {dayQuestions.length} أسئلة
                                  </span>
                                  <ChevronDown
                                    className={`w-4 h-4 text-[#1F5AAA] transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                                      isExpanded ? 'rotate-180' : ''
                                    }`}
                                  />
                                </div>
                              </button>

                              {/* Smooth Staggered Accordion Body */}
                              <div
                                className={`grid transition-[grid-template-rows,opacity] duration-350 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
                                  isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                                }`}
                              >
                                <div className="overflow-hidden">
                                  <div className="p-3 sm:p-4 bg-[#F8FAFD] grid grid-cols-1 md:grid-cols-2 gap-3.5">
                                    {dayQuestions.map((q, qIdx) => {
                                      const delayClass = isExpanded
                                        ? staggerDelays[Math.min(qIdx, staggerDelays.length - 1)]
                                        : 'delay-[0ms]';
                                      return (
                                        <div
                                          key={q.id ? `arch-q-${q.id}-${qIdx}` : `arch-q-idx-${dayKey}-${qIdx}`}
                                          className={`bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-2xs flex flex-col justify-between transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${delayClass} ${
                                            isExpanded
                                              ? 'opacity-100 translate-y-0'
                                              : 'opacity-0 translate-y-2'
                                          }`}
                                        >
                                          <div>
                                            <div className="flex items-center justify-between gap-2 mb-2 text-[11px] font-bold text-[#5C7085]">
                                              <span>
                                                {getGradeLabelAr(q.grade || teacherGrade)} • {q.subject}
                                              </span>
                                              <span className="text-[#1A3A5F] font-black tabular-nums">
                                                {q.questionKind ? QUESTION_KIND_LABELS[q.questionKind] : 'سؤال موضوعي'} • {q.points || 5} درجات
                                              </span>
                                            </div>

                                            <h4 className="font-bold text-[#1A3A5F] text-xs sm:text-sm mb-2">
                                              {q.questionText || q.text}
                                            </h4>

                                            {q.options && (
                                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-800 my-2">
                                                {q.options.map((opt, i) => (
                                                  <div
                                                    key={`arch-opt-${q.id || qIdx}-${i}`}
                                                    className={`p-1.5 rounded-lg border text-[11px] ${
                                                      q.correctIndex === i || q.correctOption === i
                                                        ? 'bg-emerald-50 border-emerald-300 font-bold text-emerald-900'
                                                        : 'bg-[#F8FAFD] border-slate-200'
                                                    }`}
                                                  >
                                                    <span>{i === 0 ? 'أ' : i === 1 ? 'ب' : i === 2 ? 'ج' : 'د'}: </span>
                                                    {opt}
                                                  </div>
                                                ))}
                                              </div>
                                            )}
                                          </div>

                                          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="font-bold text-[#1A3A5F]">
                                                المعلم: {q.teacherName || session.name}
                                              </span>
                                              <span className="flex items-center gap-1 text-[#1F5AAA] font-bold">
                                                <Clock className="w-3.5 h-3.5 text-[#1F5AAA]" />
                                                <span>
                                                  {q.createdAtFormatted || formatArabicDateTime(q.createdAt || q.timestamp)}
                                                </span>
                                              </span>
                                            </div>
                                            {questions.some((activeQ) => activeQ.id === q.id) && (
                                              <button
                                                type="button"
                                                onClick={async () => {
                                                  await appDataService.deleteQuestion(q.id);
                                                }}
                                                className="text-rose-700 hover:text-rose-900 font-bold cursor-pointer"
                                              >
                                                حذف السؤال
                                              </button>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      {activeTab === 'create_question' && !isQuestionsArchiveView && (
        <div className="space-y-6">
          {/* Month Selector for Questions */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-[#DCE7F3] shadow-sm">
            <div className="flex items-center gap-2.5">
              <div className="p-2 bg-[#F0F4F8] text-[#1F5AAA] rounded-xl border border-[#DCE7F3]">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-xs sm:text-sm font-black text-[#1A3A5F]">عرض وإدارة أسئلة بنك المنهج الشهري</h4>
                <p className="text-[11px] text-slate-600 font-semibold">ترحيل وأرشفة الأسئلة شهرياً مع كشف الدرجات وبدء شهر جديد نظيف</p>
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto min-w-0">
              <span className="text-xs font-bold text-[#1A3A5F] hidden sm:inline shrink-0">الشهر:</span>
              <select
                value={selectedMonthView}
                onChange={(e) => setSelectedMonthView(e.target.value)}
                className="w-full sm:w-auto max-w-full min-w-0 bg-[#F4F8FC] px-3 py-1.5 rounded-xl border border-[#DCE7F3] text-xs font-bold text-[#1A3A5F] focus:outline-[#1F5AAA] cursor-pointer truncate"
              >
                <option value="active">أسئلة الشهر الحالي: {activeMonth} (نشط / إضافة جديدة)</option>
                {archivedGradebooks.length > 0 && (
                  <optgroup label="أرشيف أسئلة الشهور السابقة">
                    {archivedGradebooks.map((arc) => (
                      <option key={arc.id} value={arc.id}>
                        شهر {arc.month} ({arc.questions?.length || 0} سؤال - {arc.archivedAt})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
          </div>

          {/* Archived Month Notice Banner */}
          {isViewingArchive && selectedArchive && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shadow-sm">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-amber-700" />
                <span>
                  أنت تستعرض <strong>أرشيف أسئلة شهر ({selectedArchive.month})</strong> — معتمدة ومؤرشفة بتاريخ <strong>{selectedArchive.archivedAt}</strong> ({selectedArchive.questions?.length || 0} سؤال مؤرشف)
                </span>
              </div>
              <button
                onClick={() => setSelectedMonthView('active')}
                className="px-3 py-1 bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 rounded-lg text-xs font-bold transition cursor-pointer"
              >
                العودة لأسئلة الشهر الحالي ({activeMonth})
              </button>
            </div>
          )}

          {/* Quick Lesson Upload & 5 Ready Questions Section (Only in Active Month View) */}
          {!isViewingArchive && (
            <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-[#DCE7F3] space-y-4">
              {/* Top Daily Lesson Banner */}
              <div
                className={`rounded-xl px-4 py-3 border flex items-center justify-between gap-3 ${
                  dailyQuotaUsed
                    ? 'bg-amber-50 border-amber-300 text-amber-950'
                    : 'bg-[#EEF5FC] border-[#C6DCF2] text-[#1A3A5F]'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  {dailyQuotaUsed ? (
                    <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-[#1F5AAA] shrink-0" />
                  )}
                  <span className="text-xs sm:text-sm font-black leading-relaxed">
                    {dailyQuotaLoading
                      ? 'جاري التحقق من رصيد الأسئلة اليومي...'
                      : dailyQuotaUsed
                      ? QUOTA_EXHAUSTED_MESSAGE
                      : 'لديك 3 أسئلة في الدرس'}
                  </span>
                </div>
              </div>

              {/* Hidden camera-only inputs */}
              <input
                ref={lessonCameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handleLessonFilesSelected}
              />
              <input
                ref={lessonAddMoreInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handleLessonFilesSelected}
              />
              <input
                ref={lessonRegenerateUploadInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={handleRegenerateFilesSelected}
              />

              {/* Primary Action Button: تصوير درس بالكاميرا فقط */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <h3 className="font-black text-base text-[#1A3A5F] flex items-center gap-2">
                    <BookOpen className="w-5 h-5 text-[#1F5AAA]" />
                    تجهيز أسئلة الدرس مباشرة
                  </h3>
                  <p className="text-xs text-slate-600 font-semibold mt-0.5">
                    صوّر صفحات الدرس بالكاميرا مباشرة بحد أقصى 5 صفحات — ولأسرع معالجة يُفضّل 1 إلى 3 صفحات واضحة
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    aria-disabled={dailyQuotaUsed}
                    onClick={() => handleTriggerLessonUpload(lessonCameraInputRef)}
                    disabled={isConvertingPages || isPreparingQuestions || queuedLessonPages.length >= MAX_LESSON_PAGES}
                    className={`px-4 py-2.5 rounded-xl text-xs font-black flex items-center gap-2 transition shadow-sm border ${
                      dailyQuotaUsed || isConvertingPages || isPreparingQuestions || queuedLessonPages.length >= MAX_LESSON_PAGES
                        ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                        : 'bg-[#1F5AAA] hover:bg-[#194B91] text-white border-[#194B91] cursor-pointer'
                    }`}
                  >
                    <Camera className="w-4 h-4" />
                    <span>تصوير درس</span>
                  </button>
                </div>
              </div>

              {/* Error / Limit Notice */}
              {lessonFlowError && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 text-xs font-bold flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>{lessonFlowError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLessonFlowError(null)}
                    className="text-rose-600 hover:text-rose-800 p-1 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {lessonLimitNotice && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-black flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>{lessonLimitNotice}</span>
                </div>
              )}

              {/* Waiting Screen: ONLY "جاري تجهيز الأسئلة..." with spinning circle (zero technical words) */}
              {(isConvertingPages || isPreparingQuestions) && (
                <div className="p-8 rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] flex flex-col items-center justify-center gap-3 text-[#1A3A5F]">
                  <Loader2 className="w-8 h-8 animate-spin text-[#1F5AAA]" />
                  <span className="text-sm font-black">جاري تجهيز الأسئلة...</span>
                </div>
              )}

              {/* Multi-Page Confirmation Prompt & Retryable Queue (kept visible at 5 pages too if not yet prepared) */}
              {!isConvertingPages && !isPreparingQuestions && queuedLessonPages.length > 0 && (
                <div className="p-4 sm:p-5 rounded-2xl bg-[#F4F8FC] border-2 border-[#C6DCF2] space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-[#1A3A5F] flex items-center gap-2">
                      <ImageIcon className="w-4 h-4 text-[#1F5AAA]" />
                      صفحات الدرس المضافة ({queuedLessonPages.length} من {MAX_LESSON_PAGES})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setQueuedLessonPages((prev) => {
                          wipeLessonPagesFromMemory(prev);
                          return [];
                        });
                        setLessonLimitNotice(null);
                      }}
                      className="text-[11px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer"
                    >
                      إلغاء الكل
                    </button>
                  </div>

                  {/* Thumbnails preview */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    {queuedLessonPages.map((page, idx) => (
                      <div
                        key={page.id}
                        className="relative group bg-white rounded-xl border border-[#DCE7F3] overflow-hidden p-1.5"
                      >
                        <img
                          src={page.dataUrl}
                          alt={`صفحة ${idx + 1}`}
                          className="w-full h-24 object-cover rounded-lg border border-slate-100"
                        />
                        <div className="mt-1 flex items-center justify-between px-1">
                          <span className="text-[10px] font-black text-[#1A3A5F]">
                            صفحة {idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveQueuedPage(page.id)}
                            className="text-rose-600 hover:bg-rose-50 rounded p-0.5 cursor-pointer"
                            title="إزالة هذه الصفحة"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Required Confirmation Prompt & Action Buttons */}
                  <div className="bg-white rounded-xl p-4 border border-[#DCE7F3] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p className="text-sm font-black text-[#1A3A5F]">
                      {queuedLessonPages.length < MAX_LESSON_PAGES
                        ? 'هل لديك صورة أخرى لنفس الدرس؟'
                        : 'تم إرفاق 5 صفحات (الحد الأقصى للدرس)، يمكنك التجهيز الآن:'}
                    </p>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {queuedLessonPages.length < MAX_LESSON_PAGES && (
                        <button
                          type="button"
                          onClick={() => handleTriggerLessonUpload(lessonAddMoreInputRef)}
                          className="px-4 py-2.5 rounded-xl text-xs font-black bg-[#EEF5FC] hover:bg-[#dcebfa] text-[#1F5AAA] border border-[#9BBEDF] flex items-center gap-1.5 transition cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                          <span>+ أضف صورة أخرى</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => prepareQuestionsFromPages(queuedLessonPages, { skipQuotaCheck: true })}
                        className="px-5 py-2.5 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-700 flex items-center gap-1.5 transition shadow-sm cursor-pointer"
                      >
                        <CheckCircle className="w-4 h-4" />
                        <span>
                          {queuedLessonPages.length < MAX_LESSON_PAGES
                            ? 'لا، جهّز الأسئلة الآن'
                            : 'جهّز الأسئلة الآن'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Ready Questions Review, Edit, Delete, Regenerate ("إعادة"), and Send Panel */}
              {!isConvertingPages && !isPreparingQuestions && preparedQuestions.length > 0 && (
                <div className="p-4 sm:p-5 rounded-2xl bg-[#F4F8FC] border-2 border-[#9BBEDF] space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#DCE7F3] pb-3">
                    <div>
                      <h4 className="text-sm font-black text-[#1A3A5F] flex items-center gap-2">
                        <Edit3 className="w-4 h-4 text-[#1F5AAA]" />
                        مراجعة الأسئلة الجاهزة ({preparedQuestions.length} أسئلة)
                      </h4>
                      <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                        يمكنك تعديل صيغة أي سؤال أو خياراته أو الإجابة الصحيحة أو حذف أي سؤال أو الضغط على إعادة قبل الإرسال
                      </p>
                    </div>
                    <div className="flex items-center gap-2 self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={handleRegenerateQuestions}
                        disabled={isPreparingQuestions || isConvertingPages}
                        className="px-3.5 py-1.5 rounded-xl bg-white hover:bg-amber-50 text-[#1A3A5F] border border-[#9BBEDF] text-xs font-black flex items-center gap-1.5 cursor-pointer transition shadow-2xs"
                        title="تجهيز 3 أسئلة جديدة بنفس حصة اليوم"
                      >
                        <RotateCcw className="w-3.5 h-3.5 text-[#1F5AAA]" />
                        <span>إعادة</span>
                      </button>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-black">
                        جاهز للمراجعة والإرسال
                      </span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {preparedQuestions.map((draft, qIdx) => (
                      <div
                        key={draft.id}
                        className="bg-white rounded-xl p-4 border border-[#DCE7F3] shadow-xs space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            <span className="px-2.5 py-1 rounded-lg bg-[#EEF5FC] text-[#1F5AAA] text-xs font-black border border-[#C6DCF2]">
                              السؤال {qIdx + 1}
                            </span>
                            <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-[#1A3A5F] text-[11px] font-bold border border-slate-200">
                              {QUESTION_KIND_LABELS[draft.questionKind] || 'اختيار من متعدد'}
                            </span>
                          </div>
                          <div className="flex items-center gap-3">
                            <span className="px-2.5 py-1 rounded-lg bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] text-[11px] font-black">
                              5 درجات (صح = 5 / خطأ = 0)
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteDraftQuestion(draft.id)}
                              className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold flex items-center gap-1 cursor-pointer transition"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>حذف</span>
                            </button>
                          </div>
                        </div>

                        <textarea
                          rows={2}
                          value={draft.questionText}
                          onChange={(e) =>
                            handleUpdateDraftQuestion(draft.id, (prev) => ({
                              ...prev,
                              questionText: e.target.value,
                            }))
                          }
                          placeholder="نص السؤال..."
                          className="w-full p-2.5 text-xs rounded-xl border border-[#DCE7F3] focus:outline-[#1F5AAA] bg-white text-[#1A3A5F] font-bold"
                        />

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {draft.options.map((optVal, optIdx) => (
                            <div
                              key={`${draft.id}-opt-${optIdx}`}
                              className={`flex items-center gap-2 p-2 rounded-xl border transition ${
                                draft.correctIndex === optIdx
                                  ? 'bg-[#EEF5FC] border-[#9BBEDF]'
                                  : 'bg-slate-50 border-[#DCE7F3]'
                              }`}
                            >
                              <input
                                type="radio"
                                name={`draft-correct-${draft.id}`}
                                checked={draft.correctIndex === optIdx}
                                onChange={() =>
                                  handleUpdateDraftQuestion(draft.id, (prev) => ({
                                    ...prev,
                                    correctIndex: optIdx,
                                  }))
                                }
                                className="w-4 h-4 accent-[#1F5AAA] cursor-pointer"
                              />
                              <span className="text-xs font-bold text-slate-600 w-5">
                                {optIdx === 0 ? 'أ' : optIdx === 1 ? 'ب' : optIdx === 2 ? 'ج' : 'د'}:
                              </span>
                              <input
                                type="text"
                                value={optVal}
                                readOnly={draft.questionKind === 'true_false'}
                                onChange={(e) =>
                                  handleUpdateDraftQuestion(draft.id, (prev) => {
                                    const nextOpts = [...prev.options];
                                    nextOpts[optIdx] = e.target.value;
                                    return { ...prev, options: nextOpts };
                                  })
                                }
                                className="w-full text-xs bg-transparent focus:outline-none text-[#1A3A5F] font-semibold"
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <button
                      type="button"
                      onClick={handleRegenerateQuestions}
                      disabled={isPreparingQuestions || isConvertingPages || isSendingPrepared}
                      className="px-4 py-2.5 rounded-xl bg-white hover:bg-amber-50 disabled:opacity-50 text-[#1A3A5F] text-xs font-black flex items-center gap-2 border border-[#9BBEDF] cursor-pointer transition"
                    >
                      <RotateCcw className="w-4 h-4 text-[#1F5AAA]" />
                      <span>إعادة</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleSendPreparedQuestions}
                      disabled={isSendingPrepared || preparedQuestions.length === 0}
                      className="px-6 py-2.5 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] disabled:opacity-50 text-white text-xs font-black flex items-center gap-2 shadow-sm border border-[#194B91] cursor-pointer transition"
                    >
                      {isSendingPrepared ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>إرسال</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Manual Question Creation Form (Only in Active Month View) */}
          {!isViewingArchive && (
            <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-[#DCE7F3]">
              <div className="border-b border-slate-200 pb-3 mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-black text-base text-[#1A3A5F] flex items-center gap-2">
                    <PlusCircle className="w-5 h-5 text-[#1F5AAA]" />
                    إضافة سؤال يدوي جديد لشهر ({activeMonth})
                  </h3>
                  <p className="text-xs text-slate-600 font-semibold mt-0.5">
                    سؤال تفاعلي باختيار من متعدد • الدرجة: 5 للصح / 0 للخطأ فقط • عدد الأسئلة اليومي متغير (أسئلة اليوم: {todayManualQuestionsCount})
                  </p>
                </div>
                <span className="text-xs font-bold text-[#1F5AAA] tabular-nums">
                  {todayManualQuestionsCount} سؤال اليوم
                </span>
              </div>

              <form onSubmit={handleCreateQuestion} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-[#1A3A5F] mb-1">نص السؤال:</label>
                    <textarea
                      rows={3}
                      value={qText}
                      onChange={(e) => setQText(e.target.value)}
                      placeholder="اكتب صيغة السؤال بوضوح..."
                      className="w-full p-3 text-xs rounded-xl border border-[#DCE7F3] focus:outline-[#1F5AAA] bg-white text-[#1A3A5F]"
                      required
                    ></textarea>
                  </div>

                  <div className="bg-[#F4F8FC] p-4 rounded-xl border border-[#DCE7F3] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-black text-[#1A3A5F]">
                        الخيارات الأربعة (حدد الدائرة للإجابة الصحيحة):
                      </span>
                      <span className="text-[11px] text-[#1F5AAA] font-bold">
                        الخيار رقم ({correctOptionIndex + 1}) هو الصحيح
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {options.map((opt, idx) => (
                        <div
                          key={`option-${idx}`}
                          className={`flex items-center gap-2 p-2 rounded-xl border transition ${
                            correctOptionIndex === idx
                              ? 'bg-[#EEF5FC] border-[#9BBEDF]'
                              : 'bg-white border-[#DCE7F3]'
                          }`}
                        >
                          <input
                            type="radio"
                            name="correctOption"
                            checked={correctOptionIndex === idx}
                            onChange={() => setCorrectOptionIndex(idx)}
                            className="w-4 h-4 text-[#1F5AAA] accent-[#1F5AAA] cursor-pointer"
                          />
                          <span className="text-xs font-bold text-slate-600 w-5">
                            {idx === 0 ? 'أ' : idx === 1 ? 'ب' : idx === 2 ? 'ج' : 'د'}:
                          </span>
                          <input
                            type="text"
                            value={opt}
                            onChange={(e) => {
                              const updated = [...options];
                              updated[idx] = e.target.value;
                              setOptions(updated);
                            }}
                            placeholder={`نص الخيار (${idx + 1})`}
                            className="w-full text-xs bg-transparent focus:outline-none text-[#1A3A5F] font-semibold"
                            required
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-2">
                    <span className="text-xs font-bold text-slate-600">
                      درجة السؤال: <strong className="text-[#1F5AAA]">5 درجات</strong>
                    </span>
                    <button
                      type="submit"
                      disabled={isPublishingManual}
                      className={`py-2.5 px-6 text-white text-xs font-black rounded-xl transition-all duration-200 shadow-sm flex items-center gap-2 cursor-pointer border whitespace-nowrap shrink-0 ${
                        manualPublishSuccess
                          ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-700 animate-pulse scale-[1.03]'
                          : isPublishingManual || manualButtonPulse
                          ? 'bg-[#194B91] border-[#194B91] animate-pulse scale-[1.03]'
                          : 'bg-[#1F5AAA] hover:bg-[#194B91] border-[#194B91]'
                      }`}
                    >
                      {isPublishingManual ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : manualPublishSuccess ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Send className="w-4 h-4" />
                      )}
                      <span>
                        {manualPublishSuccess
                          ? 'تم النشر بنجاح'
                          : isPublishingManual
                          ? 'جاري النشر...'
                          : 'نشر السؤال'}
                      </span>
                    </button>
                  </div>
                </form>
            </div>
          )}

          {/* Questions List (Active Month or Archived Month) */}
          <div className="space-y-3">
            {(() => {
              const sourceList = isViewingArchive
                ? (selectedArchive?.questions || [])
                : questions.filter((q) => {
                    if (isQuestionArchivedForTeacher(q)) return false;
                    if (rolloverTimestamp > 0) {
                      const ts = (q as any).timestamp || getQuestionTimestamp(q) || 0;
                      return ts >= rolloverTimestamp;
                    }
                    return true;
                  });

              const distinctQuestions = sourceList.filter(
                (q, index, self) =>
                  index ===
                  self.findIndex(
                    (t) =>
                      (t.id && t.id === q.id) ||
                      (((t.questionText || t.text || '').trim().replace(/\s+/g, ' ').toLowerCase() === (q.questionText || q.text || '').trim().replace(/\s+/g, ' ').toLowerCase()) &&
                        t.subject === q.subject &&
                        (t.grade === q.grade || t.class === q.class))
                  )
              );

              const displayedQuestions = distinctQuestions.slice(0, visibleQuestionsCount);

              return (
                <>
                  <div className="flex items-center justify-between">
                    <h3 className="font-black text-[#1A3A5F] text-sm">
                      {isViewingArchive
                        ? `أرشيف أسئلة شهر (${selectedArchive?.month}) (${distinctQuestions.length})`
                        : `أسئلة شهر (${activeMonth}) النشطة (${distinctQuestions.length})`}
                    </h3>
                    {distinctQuestions.length > 50 && (
                      <span className="text-xs text-slate-600 font-semibold">
                        عرض {displayedQuestions.length} من {distinctQuestions.length} سؤال
                      </span>
                    )}
                  </div>

                  {distinctQuestions.length === 0 ? (
                    <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center shadow-sm">
                      <BookOpen className="w-12 h-12 text-[#9BBEDF] mx-auto mb-3" />
                      <h4 className="font-black text-base text-[#1A3A5F]">
                        {isViewingArchive
                          ? `لا توجد أسئلة مؤرشفة في شهر (${selectedArchive?.month})`
                          : `لا توجد أسئلة مضافة لشهر (${activeMonth}) بعد (0 سؤال)`}
                      </h4>
                      <p className="text-xs text-slate-600 font-medium mt-1">
                        {isViewingArchive
                          ? 'لم تسجل أسئلة قبل أرشفة هذا الشهر.'
                          : `يبدأ بنك الأسئلة نظيفاً وجديداً لشهر (${activeMonth}). ابدأ بإضافة أول سؤال لمادتك وصفك من النموذج أعلاه.`}
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {displayedQuestions.map((q, qIdx) => (
                          <div
                            key={q.id ? `question-${q.id}-${qIdx}` : `question-idx-${qIdx}`}
                            className="bg-white rounded-2xl p-5 border border-[#DCE7F3] shadow-sm flex flex-col justify-between"
                          >
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2]">
                            {getGradeLabelAr(q.grade || teacherGrade)} • {q.subject}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full border bg-purple-50 text-purple-800 border-purple-200">
                              [{q.questionKind ? QUESTION_KIND_LABELS[q.questionKind] : 'سؤال موضوعي'}]
                            </span>
                            <span className="text-xs font-bold text-[#1A3A5F] bg-[#F4F8FC] px-2 py-0.5 rounded-md border border-[#DCE7F3]">
                              {q.points || 5} درجات
                            </span>
                          </div>
                        </div>

                        <h4 className="font-bold text-[#1A3A5F] text-xs sm:text-sm mb-2">{q.questionText || q.text}</h4>

                        {q.options && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs text-slate-800 my-2">
                            {q.options.map((opt, i) => (
                              <div
                                key={`opt-${q.id || qIdx}-${i}`}
                                className={`p-1.5 rounded-lg border text-[11px] ${
                                  q.correctIndex === i || q.correctOption === i
                                    ? 'bg-emerald-50 border-emerald-300 font-bold text-emerald-900'
                                    : 'bg-[#F8FAFD] border-slate-200'
                                }`}
                              >
                                <span>{i === 0 ? 'أ' : i === 1 ? 'ب' : i === 2 ? 'ج' : 'د'}: </span>
                                {opt}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-bold text-[#1A3A5F]">المعلم: {q.teacherName || session.name}</span>
                          <span className="flex items-center gap-1 text-[#1F5AAA] font-bold bg-[#EEF5FC] px-2 py-0.5 rounded-md border border-[#C6DCF2]">
                            <Clock className="w-3.5 h-3.5 text-[#1F5AAA]" />
                            <span>تاريخ الإضافة: {q.createdAtFormatted || formatArabicDateTime(q.createdAt || q.timestamp)}</span>
                          </span>
                        </div>
                        <button
                          onClick={async () => {
                            await appDataService.deleteQuestion(q.id);
                          }}
                          className="text-rose-700 hover:text-rose-900 font-bold cursor-pointer"
                        >
                          حذف السؤال
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {distinctQuestions.length > visibleQuestionsCount && (
                  <div className="flex justify-center pt-3">
                    <button
                      type="button"
                      onClick={() => setVisibleQuestionsCount((prev) => prev + 50)}
                      className="px-6 py-2.5 bg-[#1F5AAA] hover:bg-[#194B91] text-white rounded-xl text-xs font-black transition shadow-sm cursor-pointer flex items-center gap-2 border border-[#194B91]"
                    >
                      <span>تحميل المزيد من الأسئلة ({distinctQuestions.length - visibleQuestionsCount} متبقية)</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </>
        );
      })()}
          </div>
        </div>
      )}

      {/* TAB 2: MY STUDENTS' GRADEBOOK */}
      {activeTab === 'gradebook' && isGradesArchiveFolderView && !openedGradesArchiveMonth && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-[#EEF5FC] text-[#1F5AAA] rounded-xl border border-[#C6DCF2]">
                <Archive className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-black text-base text-[#1A3A5F]">أرشيف كشوفات الدرجات</h3>
                <p className="text-xs text-slate-600 font-semibold mt-0.5">
                  اختر مجلد الشهر لاستعراض كشف الدرجات المؤرشف وتنزيله بصيغة PDF • {getGradeLabelAr(teacherGrade)} • {ACADEMIC_YEAR_FULL_AR}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsGradesArchiveFolderView(false);
                setOpenedGradesArchiveMonth(null);
                setSelectedMonthView('active');
                setActiveSidebarView('dashboard');
              }}
              className="px-4 py-2 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black flex items-center gap-1.5 transition shadow-sm cursor-pointer border border-[#194B91]"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة للكشف النشط</span>
            </button>
          </div>

          <ComputerMonthFoldersGrid
            currentMonth={activeMonth}
            getCountForMonth={(m) => archivedGradebooks.filter((a) => a.month === m).length}
            unitLabel="كشف"
            headerTitle="مجلدات أرشيف الدرجات الشهرية — اضغط لفتح المجلد:"
            onSelectMonth={(monthName) => {
              setOpenedGradesArchiveMonth(monthName);
              const match = archivedGradebooks.find((a) => a.month === monthName);
              if (match) setSelectedMonthView(match.id);
            }}
          />
        </div>
      )}

      {activeTab === 'gradebook' && isGradesArchiveFolderView && openedGradesArchiveMonth && !archivedGradebooks.some((a) => a.month === openedGradesArchiveMonth) && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FolderOpen className="w-5 h-5 text-amber-600" />
              <h3 className="font-black text-base text-[#1A3A5F]">
                مجلد درجات شهر ({openedGradesArchiveMonth})
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setOpenedGradesArchiveMonth(null)}
              className="px-3.5 py-2 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1.5 transition cursor-pointer"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة لمجلدات الدرجات</span>
            </button>
          </div>
          <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center shadow-sm">
            <Folder className="w-12 h-12 text-[#9BBEDF] mx-auto mb-3" />
            <h4 className="font-black text-base text-[#1A3A5F]">
              مجلد شهر ({openedGradesArchiveMonth}) فارغ حالياً
            </h4>
            <p className="text-xs text-slate-600 font-medium mt-1">
              لم يتم ترحيل أو أرشفة كشف درجات لهذا الشهر بعد.
            </p>
          </div>
        </div>
      )}

      {activeTab === 'gradebook' && (!isGradesArchiveFolderView || (openedGradesArchiveMonth && archivedGradebooks.some((a) => a.month === openedGradesArchiveMonth))) && (() => {
        const focusedMonthName =
          isViewingArchive && selectedArchive ? selectedArchive.month : activeMonth;
        const focusedYearVal =
          isViewingArchive && selectedArchive?.year ? selectedArchive.year : new Date().getFullYear();
        const sgDocId = buildSubjectGradeDocId(
          teacherSchoolId,
          teacherGrade,
          teacherSubject,
          focusedMonthName,
          focusedYearVal
        );
        const sgDoc = subjectGradeDocs.find((d) => d.id === sgDocId);
        const monthGbArchive =
          selectedArchive || archivedGradebooks.find((a) => a.month === focusedMonthName) || null;
        const isMonthClosed = Boolean(sgDoc?.isClosed || monthGbArchive || isViewingArchive);
        const hasPrincipalUnlock = Boolean(sgDoc?.principalUnlockedEdit);
        const canEditMonth = !isMonthClosed || hasPrincipalUnlock;
        const activeTermDef =
          TERM_DEFINITIONS.find((t) => t.id === selectedTermId) ||
          resolveTermDefinitionForMonth(focusedMonthName);

        // Build complete student list for this school & grade
        const rosterMap = new Map<string, { code: string; name: string; phone?: string }>();
        authService
          .getRegisteredCodes()
          .filter(
            (c) =>
              c.role === 'student' &&
              (c.schoolId || '').trim().toLowerCase() === teacherSchoolId.trim().toLowerCase() &&
              (!c.grade || normalizeGradeCode(c.grade) === normalizeGradeCode(teacherGrade) || c.grade === teacherGrade || (c as any).class === teacherClass)
          )
          .forEach((st) => {
            rosterMap.set(st.code, {
              code: st.code,
              name: st.assignedToName || (st as any).name || st.code,
              phone: st.phone,
            });
          });
        displayedRoster.forEach((st) => {
          if (!rosterMap.has(st.code)) {
            rosterMap.set(st.code, { code: st.code, name: st.name, phone: st.phone });
          }
        });

        const baseStudents = Array.from(rosterMap.values());

        // Compute summary & 3-month term outcome for every student
        const enrichedRoster = baseStudents.map((st) => {
          const summary = computeStudentSubjectMonthSummary({
            studentCode: st.code,
            schoolId: teacherSchoolId,
            grade: teacherGrade,
            subject: teacherSubject,
            month: focusedMonthName,
            allQuestions: questions,
            allGrades: rawClassGrades,
            allSubmissions: rawClassSubmissions,
            archivedGradebooks,
            subjectGradeDocs,
          });

          const termMonths = activeTermDef.months.map((mName) =>
            computeStudentSubjectMonthSummary({
              studentCode: st.code,
              schoolId: teacherSchoolId,
              grade: teacherGrade,
              subject: teacherSubject,
              month: mName,
              allQuestions: questions,
              allGrades: rawClassGrades,
              allSubmissions: rawClassSubmissions,
              archivedGradebooks,
              subjectGradeDocs,
            })
          );
          const termOutcome = calculateTermOutcome(termMonths);

          // Live preview when teacher types valid manual scores
          const draft = draftMonthKey === `${sgDocId}` ? manualScoresDraft[st.code] : undefined;
          const oralCheck = draft ? validateMonthlyComponentScore('oral', draft.oral) : null;
          const writtenCheck = draft ? validateMonthlyComponentScore('written', draft.written) : null;
          const behCheck = draft ? validateMonthlyComponentScore('behavior', draft.behavior) : null;

          const effectiveOral = draft
            ? (oralCheck?.valid ? oralCheck.value : summary.oralScore)
            : summary.oralScore;
          const effectiveWritten = draft
            ? (writtenCheck?.valid ? writtenCheck.value : summary.writtenScore)
            : summary.writtenScore;
          const effectiveBehavior = draft
            ? (behCheck?.valid ? behCheck.value : summary.behaviorScore)
            : summary.behaviorScore;

          const effectiveTotal = Math.min(
            100,
            roundToOneDecimal(
              summary.homeworkScore +
                (effectiveOral ?? 0) +
                (effectiveWritten ?? 0) +
                (effectiveBehavior ?? 0)
            )
          );
          const hasAnyData =
            summary.homeworkGivenCount > 0 ||
            effectiveOral !== null ||
            effectiveWritten !== null ||
            effectiveBehavior !== null;
          const ratingInfo = getRatingForMonthScore(effectiveTotal, hasAnyData);

          const pdfItem: GradeSheetRosterItem = {
            code: st.code,
            name: st.name,
            phone: st.phone,
            submissionsCount: summary.deliveryDaysCount,
            totalEarned: effectiveTotal,
            totalPossible: 100,
            percentage: Math.round(effectiveTotal),
            rating: ratingInfo.rating,
            ratingBadgeColor: ratingInfo.badgeColor,
            homeworkCorrectCount: summary.homeworkCorrectCount,
            homeworkGivenCount: summary.homeworkGivenCount,
            homeworkScore: summary.homeworkScore,
            deliveryDaysCount: summary.deliveryDaysCount,
            oralScore: effectiveOral,
            writtenScore: effectiveWritten,
            behaviorScore: effectiveBehavior,
            monthTotal: effectiveTotal,
            termOutcomeText: termOutcome.displayText,
          };

          return {
            st,
            summary,
            termMonths,
            termOutcome,
            effectiveOral,
            effectiveWritten,
            effectiveBehavior,
            effectiveTotal,
            ratingInfo,
            pdfItem,
          };
        });

        const getDraftField = (studentCode: string, field: 'oral' | 'written' | 'behavior', savedVal: number | null) => {
          if (draftMonthKey === sgDocId && manualScoresDraft[studentCode]?.[field] !== undefined) {
            return manualScoresDraft[studentCode][field];
          }
          return savedVal !== null && savedVal !== undefined ? String(savedVal) : '';
        };

        const handleDraftFieldChange = (
          studentCode: string,
          field: 'oral' | 'written' | 'behavior',
          val: string
        ) => {
          if (!canEditMonth) {
            setGradeInputError('الشهر مغلق ومؤرشف — التعديل مسموح فقط بصلاحية مدير المدرسة.');
            return;
          }
          const check = validateMonthlyComponentScore(field, val);
          if (!check.valid && check.error) {
            setGradeInputError(check.error);
          } else {
            setGradeInputError(null);
          }
          setDraftMonthKey(sgDocId);
          setManualScoresDraft((prev) => {
            const targetRow = enrichedRoster.find((r) => r.st.code === studentCode);
            const cur = prev[studentCode] || {
              oral: targetRow?.summary.oralScore !== null && targetRow?.summary.oralScore !== undefined ? String(targetRow.summary.oralScore) : '',
              written: targetRow?.summary.writtenScore !== null && targetRow?.summary.writtenScore !== undefined ? String(targetRow.summary.writtenScore) : '',
              behavior: targetRow?.summary.behaviorScore !== null && targetRow?.summary.behaviorScore !== undefined ? String(targetRow.summary.behaviorScore) : '',
            };
            return {
              ...prev,
              [studentCode]: {
                ...cur,
                [field]: val,
              },
            };
          });
        };

        const handleSaveManualScores = async () => {
          if (!canEditMonth) {
            setGradeInputError('الشهر مغلق ومؤرشف — لا يمكن الحفظ إلا بصلاحية مدير المدرسة.');
            return;
          }
          setGradeInputError(null);

          const studentsPayload: Record<string, MonthlySubjectStudentManualScores> = {};
          for (const row of enrichedRoster) {
            const oralRaw = getDraftField(row.st.code, 'oral', row.summary.oralScore);
            const writtenRaw = getDraftField(row.st.code, 'written', row.summary.writtenScore);
            const behRaw = getDraftField(row.st.code, 'behavior', row.summary.behaviorScore);

            const oralChk = validateMonthlyComponentScore('oral', oralRaw);
            if (!oralChk.valid) {
              setGradeInputError(`${row.st.name}: ${oralChk.error}`);
              return;
            }
            const writtenChk = validateMonthlyComponentScore('written', writtenRaw);
            if (!writtenChk.valid) {
              setGradeInputError(`${row.st.name}: ${writtenChk.error}`);
              return;
            }
            const behChk = validateMonthlyComponentScore('behavior', behRaw);
            if (!behChk.valid) {
              setGradeInputError(`${row.st.name}: ${behChk.error}`);
              return;
            }

            studentsPayload[row.st.code] = {
              studentCode: row.st.code,
              studentName: row.st.name,
              oralScore: oralChk.value,
              writtenScore: writtenChk.value,
              behaviorScore: behChk.value,
              updatedAt: Date.now(),
              updatedBy: session.name,
            };
          }

          setIsSavingManualGrades(true);
          try {
            let archiveRecordToSync: MonthlyGradebookRecord | null = null;
            if (monthGbArchive) {
              archiveRecordToSync = {
                ...monthGbArchive,
                roster: enrichedRoster.map((r) => {
                  const p = studentsPayload[r.st.code];
                  const tot = Math.min(
                    100,
                    roundToOneDecimal(
                      r.summary.homeworkScore +
                        (p?.oralScore ?? 0) +
                        (p?.writtenScore ?? 0) +
                        (p?.behaviorScore ?? 0)
                    )
                  );
                  const rInfo = getRatingForMonthScore(
                    tot,
                    r.summary.homeworkGivenCount > 0 || p?.oralScore !== null || p?.writtenScore !== null || p?.behaviorScore !== null
                  );
                  return {
                    code: r.st.code,
                    name: r.st.name,
                    phone: r.st.phone,
                    submissionsCount: r.summary.deliveryDaysCount,
                    totalEarned: tot,
                    totalPossible: 100,
                    percentage: Math.round(tot),
                    rating: rInfo.rating,
                    ratingBadgeColor: rInfo.badgeColor,
                    homeworkCorrectCount: r.summary.homeworkCorrectCount,
                    homeworkGivenCount: r.summary.homeworkGivenCount,
                    homeworkScore: r.summary.homeworkScore,
                    deliveryDaysCount: r.summary.deliveryDaysCount,
                    oralScore: p?.oralScore ?? null,
                    writtenScore: p?.writtenScore ?? null,
                    behaviorScore: p?.behaviorScore ?? null,
                    monthTotal: tot,
                    isComplete: p?.oralScore !== null && p?.writtenScore !== null && p?.behaviorScore !== null,
                  };
                }),
              };
            }

            await appDataService.saveMonthlySubjectManualGrades({
              docId: sgDocId,
              schoolId: teacherSchoolId,
              grade: teacherGrade,
              subject: canonicalSubjectForGrading(teacherSubject),
              month: focusedMonthName,
              year: focusedYearVal,
              teacherId: session.code,
              teacherName: session.name,
              students: studentsPayload,
              isClosed: isMonthClosed,
              principalUnlockedEdit: hasPrincipalUnlock,
              archiveRecordToSync,
            });
            setToastMsg(`✅ تم حفظ درجات شهر (${focusedMonthName}) بنجاح!`);
            setTimeout(() => setToastMsg(null), 3500);
          } catch (err: any) {
            setGradeInputError(err?.message || 'تعذر حفظ الدرجات، تأكد من صلاحية التعديل والحدود.');
          } finally {
            setIsSavingManualGrades(false);
          }
        };

        const showHwCol = selectedComponentTab === 'all' || selectedComponentTab === 'homework';
        const showOralCol = selectedComponentTab === 'all' || selectedComponentTab === 'oral';
        const showWrittenCol = selectedComponentTab === 'all' || selectedComponentTab === 'written';
        const showBehaviorCol = selectedComponentTab === 'all' || selectedComponentTab === 'behavior';

        return (
        <div className="bg-white rounded-2xl p-6 shadow-sm border border-[#DCE7F3] space-y-4">
          {isGradesArchiveFolderView && openedGradesArchiveMonth && (
            <div className="bg-[#F4F8FC] border border-[#DCE7F3] rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-amber-600" />
                <span className="text-xs font-black text-[#1A3A5F]">
                  أرشيف مجلد شهر ({openedGradesArchiveMonth})
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpenedGradesArchiveMonth(null);
                  setSelectedMonthView('active');
                }}
                className="px-3 py-1 rounded-lg bg-white hover:bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1 cursor-pointer"
              >
                <ArrowRight className="w-3.5 h-3.5" />
                <span>العودة لمجلدات الدرجات</span>
              </button>
            </div>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <h3 className="font-black text-base text-[#1A3A5F] flex items-center gap-2">
                <Award className="w-5 h-5 text-[#1F5AAA]" />
                كشف درجات طلابي ({formatArabicSchoolName(session.schoolName, session.schoolId)} - {getGradeLabelAr(teacherGrade)})
              </h3>
              <p className="text-xs text-slate-600 font-semibold mt-0.5">
                مادة {canonicalSubjectForGrading(teacherSubject)} • 4 تبويبات فقط: واجب (20) + شفهي (20) + تحريري (40) + سلوك (20) = 100 • {ACADEMIC_YEAR_FULL_AR}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Month Selector */}
              <div className="flex items-center gap-1.5 bg-[#F4F8FC] px-2.5 py-1.5 rounded-xl border border-[#DCE7F3]">
                <Calendar className="w-4 h-4 text-[#1F5AAA]" />
                <span className="text-xs font-bold text-[#1A3A5F]">الشهر:</span>
                <select
                  value={selectedMonthView}
                  onChange={(e) => {
                    setSelectedMonthView(e.target.value);
                    setGradeInputError(null);
                  }}
                  className="bg-white px-2.5 py-1 rounded-lg border border-[#DCE7F3] text-xs font-bold text-[#1A3A5F] focus:outline-[#1F5AAA] cursor-pointer"
                >
                  <option value="active">الشهر الحالي: {activeMonth} (نشط / حي)</option>
                  {archivedGradebooks.length > 0 && (
                    <optgroup label="الأشهر المؤرشفة السابقة">
                      {archivedGradebooks.map((arc) => (
                        <option key={arc.id} value={arc.id}>
                          شهر {arc.month} (مؤرشف - {arc.archivedAt})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>

              {/* Archive and Rollover Button (Only in Active view) */}
              {!isViewingArchive && (
                <button
                  type="button"
                  onClick={() => setShowArchiveConfirm(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black transition shadow-sm cursor-pointer border border-[#194B91]"
                  title="إغلاق وأرشفة درجات الشهر الحالي وترحيلها لبدء شهر جديد"
                >
                  <Archive className="w-3.5 h-3.5" />
                  <span>أرشفة وإغلاق شهر ({activeMonth})</span>
                </button>
              )}
            </div>
          </div>

          {/* View Mode Switcher: Monthly 4-Tab Entry vs 3-Month Term Table */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#F4F8FC] p-2.5 rounded-xl border border-[#DCE7F3]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setGradebookViewMode('monthly_4tabs')}
                className={`px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                  gradebookViewMode === 'monthly_4tabs'
                    ? 'bg-[#1F5AAA] text-white shadow-xs'
                    : 'bg-white text-[#1A3A5F] border border-[#DCE7F3] hover:bg-[#EEF5FC]'
                }`}
              >
                رصد درجات الشهر ({focusedMonthName})
              </button>
              <button
                type="button"
                onClick={() => setGradebookViewMode('term_3months')}
                className={`px-3.5 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                  gradebookViewMode === 'term_3months'
                    ? 'bg-[#1F5AAA] text-white shadow-xs'
                    : 'bg-white text-[#1A3A5F] border border-[#DCE7F3] hover:bg-[#EEF5FC]'
                }`}
              >
                كشف المادة (جدول الـ 3 شهور والمحصلة)
              </button>
            </div>

            {gradebookViewMode === 'monthly_4tabs' ? (
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'all', label: 'الكل (100)' },
                    { id: 'homework', label: '1. واجب (20)' },
                    { id: 'oral', label: '2. شفهي (20)' },
                    { id: 'written', label: '3. تحريري (40)' },
                    { id: 'behavior', label: '4. سلوك (20)' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSelectedComponentTab(tab.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-black transition cursor-pointer border ${
                      selectedComponentTab === tab.id
                        ? 'bg-[#1A3A5F] text-white border-[#1A3A5F]'
                        : 'bg-white text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-1">
                {TERM_DEFINITIONS.map((term) => (
                  <button
                    key={term.id}
                    type="button"
                    onClick={() => setSelectedTermId(term.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-black transition cursor-pointer border ${
                      activeTermDef.id === term.id
                        ? 'bg-[#1A3A5F] text-white border-[#1A3A5F]'
                        : 'bg-white text-[#1A3A5F] border-[#DCE7F3] hover:bg-[#EEF5FC]'
                    }`}
                  >
                    {term.outcomeLabel} ({term.months.join(' - ')})
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Closed-Month Lock / Principal Unlock Status Banner */}
          {isMonthClosed && !hasPrincipalUnlock && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 shadow-2xs">
              <div className="flex items-center gap-2">
                <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  شهر <strong>({focusedMonthName})</strong> مغلق ومؤرشف — <strong>لا يُسمح بتعديل درجات الشهر المغلق إلا بصلاحية مدير المدرسة</strong>.
                </span>
              </div>
              {isViewingArchive && (
                <button
                  onClick={() => {
                    setIsGradesArchiveFolderView(false);
                    setOpenedGradesArchiveMonth(null);
                    setSelectedMonthView('active');
                  }}
                  className="px-3 py-1 bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 rounded-lg text-xs font-bold transition cursor-pointer"
                >
                  العودة للشهر النشط ({activeMonth})
                </button>
              )}
            </div>
          )}

          {isMonthClosed && hasPrincipalUnlock && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950 shadow-2xs">
              <div className="flex items-center gap-2">
                <Unlock className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>
                  تم فتح التعديل لشهر <strong>({focusedMonthName})</strong> بصلاحية مدير المدرسة ({sgDoc?.unlockedBy || 'المدير'}) — يمكنك تعديل الدرجات اليدوية ثم حفظها.
                </span>
              </div>
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
            </div>
          )}

          {/* Validation Error Banner */}
          {gradeInputError && (
            <div className="bg-rose-50 border border-rose-300 rounded-xl p-3 flex items-center gap-2 text-xs font-black text-rose-900">
              <AlertCircle className="w-4 h-4 text-rose-700 shrink-0" />
              <span>{gradeInputError}</span>
            </div>
          )}

          {/* PDF Export, CSV Export, Save Manual Grades & Scroll Controls */}
          <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="text-sm sm:text-base font-black text-[#1A3A5F]">
                {gradebookViewMode === 'monthly_4tabs'
                  ? `جدول درجات شهر (${focusedMonthName})`
                  : `كشف ${canonicalSubjectForGrading(teacherSubject)} — ${activeTermDef.label}`}
              </h4>
              <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2]">
                {enrichedRoster.length} طلاب
              </span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {gradebookViewMode === 'monthly_4tabs' && (
                <button
                  type="button"
                  onClick={handleSaveManualScores}
                  disabled={!canEditMonth || isSavingManualGrades}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-black transition shadow-sm cursor-pointer border border-emerald-700"
                >
                  {isSavingManualGrades ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{isSavingManualGrades ? 'جارٍ الحفظ...' : 'حفظ الدرجات الشهرية'}</span>
                </button>
              )}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => scrollGradebookTable('right')}
                  aria-label="تمرير لليمين"
                  className="w-8 h-8 rounded-xl bg-[#F4F8FC] hover:bg-[#EEF5FC] border border-[#C6DCF2] text-[#1F5AAA] flex items-center justify-center shadow-2xs cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollGradebookTable('left')}
                  aria-label="تمرير لليسار"
                  className="w-8 h-8 rounded-xl bg-[#F4F8FC] hover:bg-[#EEF5FC] border border-[#C6DCF2] text-[#1F5AAA] flex items-center justify-center shadow-2xs cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleExportCSV(enrichedRoster.map((r) => r.pdfItem), focusedMonthName)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#F4F8FC] hover:bg-[#EEF5FC] text-[#1A3A5F] text-xs font-black transition cursor-pointer border border-[#DCE7F3]"
              >
                <FileText className="w-3.5 h-3.5 text-[#1F5AAA]" />
                <span>تصدير CSV</span>
              </button>
              <button
                type="button"
                onClick={() => setShowPdfModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black transition shadow-sm cursor-pointer shrink-0 border border-[#194B91]"
                title="تصدير كشف درجات ملون ومنسق A4 كملف PDF"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تحميل كشف PDF</span>
              </button>
            </div>
          </div>

          {/* VIEW 1: MONTHLY 4-COMPONENT ENTRY & SUMMARY TABLE */}
          {gradebookViewMode === 'monthly_4tabs' && (
            <div className="rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] p-1.5 sm:p-2">
              <div
                ref={gradebookTableScrollRef}
                className="overflow-x-auto rounded-xl bg-white border border-[#DCE7F3] min-h-[340px]"
              >
                <table dir="rtl" className="w-full min-w-[780px] text-right text-xs sm:text-sm border-collapse">
                  <thead>
                    <tr className="bg-[#1F5AAA] text-white font-black border-b border-[#194B91]">
                      <th className="sticky right-0 z-20 bg-[#1F5AAA] px-3.5 py-3.5 min-w-[150px] border-l border-[#3771BD] whitespace-nowrap">
                        اسم الطالب
                      </th>
                      {showHwCol && (
                        <th className="px-3 py-3.5 text-center whitespace-nowrap">
                          1. الواجب (/20)
                          <span className="block text-[10px] font-semibold text-[#DBEAFE]">يومي • (الصح/المعطى)×20</span>
                        </th>
                      )}
                      {showOralCol && (
                        <th className="px-3 py-3.5 text-center whitespace-nowrap">
                          2. الشفهي (/20)
                          <span className="block text-[10px] font-semibold text-[#DBEAFE]">شهري يدوي • حد أقصى 20</span>
                        </th>
                      )}
                      {showWrittenCol && (
                        <th className="px-3 py-3.5 text-center whitespace-nowrap">
                          3. التحريري (/40)
                          <span className="block text-[10px] font-semibold text-[#DBEAFE]">امتحان شهري واحد • حد 40</span>
                        </th>
                      )}
                      {showBehaviorCol && (
                        <th className="px-3 py-3.5 text-center whitespace-nowrap">
                          4. السلوك (/20)
                          <span className="block text-[10px] font-semibold text-[#DBEAFE]">شهري يدوي • حد أقصى 20</span>
                        </th>
                      )}
                      <th className="px-3 py-3.5 text-center whitespace-nowrap bg-[#184B93]">
                        مجموع الشهر (/100)
                      </th>
                      <th className="px-3 py-3.5 text-center whitespace-nowrap">
                        {activeTermDef.outcomeLabel} (/20)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-slate-800">
                    {enrichedRoster.map((row, sIdx) => {
                      const oralStr = getDraftField(row.st.code, 'oral', row.summary.oralScore);
                      const writtenStr = getDraftField(row.st.code, 'written', row.summary.writtenScore);
                      const behStr = getDraftField(row.st.code, 'behavior', row.summary.behaviorScore);

                      const oralInvalid = oralStr !== '' && !validateMonthlyComponentScore('oral', oralStr).valid;
                      const writtenInvalid = writtenStr !== '' && !validateMonthlyComponentScore('written', writtenStr).valid;
                      const behInvalid = behStr !== '' && !validateMonthlyComponentScore('behavior', behStr).valid;

                      return (
                        <tr key={row.st.code ? `student-grade-${row.st.code}-${sIdx}` : `student-grade-idx-${sIdx}`} className="hover:bg-[#F8FAFD] transition">
                          <td className="sticky right-0 z-10 bg-white px-3.5 py-3 font-bold text-[#1A3A5F] border-l border-slate-200 whitespace-nowrap">
                            <div>{row.st.name}</div>
                            <span className="text-[10px] font-semibold text-[#5C7085]">
                              أيام التسليم: {row.summary.deliveryDaysCount} يوم (معلومة فقط)
                            </span>
                          </td>

                          {showHwCol && (
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              <div className="font-mono font-black text-xs text-[#1A3A5F]">
                                [ {row.summary.homeworkCorrectCount} / {row.summary.homeworkGivenCount} ]
                              </div>
                              <div className="mt-1 inline-block px-2.5 py-0.5 rounded-lg bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] font-black text-xs tabular-nums">
                                درجة الواجب = {formatScoreNumber(row.summary.homeworkScore)} / {MAX_HOMEWORK_SCORE}
                              </div>
                            </td>
                          )}

                          {showOralCol && (
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0}
                                  max={MAX_ORAL_SCORE}
                                  disabled={!canEditMonth}
                                  value={oralStr}
                                  onChange={(e) => handleDraftFieldChange(row.st.code, 'oral', e.target.value)}
                                  placeholder="0..20"
                                  className={`w-16 px-2 py-1.5 rounded-lg border text-center text-xs font-black tabular-nums focus:outline-none ${
                                    oralInvalid
                                      ? 'border-rose-500 bg-rose-50 text-rose-800'
                                      : !canEditMonth
                                      ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                      : 'border-[#C6DCF2] bg-white text-[#1A3A5F] focus:border-[#1F5AAA]'
                                  }`}
                                />
                                <span className="text-[11px] font-bold text-slate-500">/ 20</span>
                              </div>
                            </td>
                          )}

                          {showWrittenCol && (
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0}
                                  max={MAX_WRITTEN_SCORE}
                                  disabled={!canEditMonth}
                                  value={writtenStr}
                                  onChange={(e) => handleDraftFieldChange(row.st.code, 'written', e.target.value)}
                                  placeholder="0..40"
                                  className={`w-16 px-2 py-1.5 rounded-lg border text-center text-xs font-black tabular-nums focus:outline-none ${
                                    writtenInvalid
                                      ? 'border-rose-500 bg-rose-50 text-rose-800'
                                      : !canEditMonth
                                      ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                      : 'border-[#C6DCF2] bg-white text-[#1A3A5F] focus:border-[#1F5AAA]'
                                  }`}
                                />
                                <span className="text-[11px] font-bold text-slate-500">/ 40</span>
                              </div>
                            </td>
                          )}

                          {showBehaviorCol && (
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <input
                                  type="number"
                                  step="0.5"
                                  min={0}
                                  max={MAX_BEHAVIOR_SCORE}
                                  disabled={!canEditMonth}
                                  value={behStr}
                                  onChange={(e) => handleDraftFieldChange(row.st.code, 'behavior', e.target.value)}
                                  placeholder="0..20"
                                  className={`w-16 px-2 py-1.5 rounded-lg border text-center text-xs font-black tabular-nums focus:outline-none ${
                                    behInvalid
                                      ? 'border-rose-500 bg-rose-50 text-rose-800'
                                      : !canEditMonth
                                      ? 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                                      : 'border-[#C6DCF2] bg-white text-[#1A3A5F] focus:border-[#1F5AAA]'
                                  }`}
                                />
                                <span className="text-[11px] font-bold text-slate-500">/ 20</span>
                              </div>
                            </td>
                          )}

                          <td className="px-3 py-3 text-center whitespace-nowrap bg-[#F8FBFF]">
                            <span className="font-mono font-black text-sm text-[#1F5AAA]">
                              {formatScoreNumber(row.effectiveTotal)} / 100
                            </span>
                            <div className="mt-0.5">
                              <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border ${row.ratingInfo.badgeColor}`}>
                                {row.ratingInfo.rating}
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            {row.termOutcome.isComplete ? (
                              <span className="px-2.5 py-1 rounded-xl bg-emerald-600 text-white text-xs font-black tabular-nums">
                                {formatScoreNumber(row.termOutcome.outcomeOutOf20)} / 20
                              </span>
                            ) : (
                              <span className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-900 border border-amber-200 text-[11px] font-bold">
                                بانتظار اكتمال 3 شهور ({row.termOutcome.completedMonthsCount}/3)
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* VIEW 2: 3-MONTH TERM COMPARISON SHEET FOR THE SUBJECT */}
          {gradebookViewMode === 'term_3months' && (
            <div className="rounded-2xl bg-[#F4F8FC] border border-[#DCE7F3] p-1.5 sm:p-2">
              <div
                ref={gradebookTableScrollRef}
                className="overflow-x-auto rounded-xl bg-white border border-[#DCE7F3] min-h-[340px]"
              >
                <table dir="rtl" className="w-full min-w-[880px] text-right text-xs border-collapse">
                  <thead>
                    <tr className="bg-[#1F5AAA] text-white font-black border-b border-[#194B91]">
                      <th className="sticky right-0 z-20 bg-[#1F5AAA] px-3.5 py-3.5 min-w-[150px] border-l border-[#3771BD]">
                        اسم الطالب
                      </th>
                      {activeTermDef.months.map((mName, idx) => (
                        <th key={mName} className="px-3 py-3.5 text-center border-l border-[#3771BD] min-w-[200px]">
                          الشهر {idx + 1}: {mName}
                          <span className="block text-[10px] font-semibold text-[#DBEAFE]">
                            واجب(20) • شفهي(20) • تحريري(40) • سلوك(20) | المجموع(100)
                          </span>
                        </th>
                      ))}
                      <th className="px-3.5 py-3.5 text-center bg-[#164484] whitespace-nowrap">
                        {activeTermDef.outcomeLabel} (من 20)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {enrichedRoster.map((row, rIdx) => (
                      <tr key={`term-row-${row.st.code}-${rIdx}`} className="hover:bg-[#F8FAFD]">
                        <td className="sticky right-0 z-10 bg-white px-3.5 py-3 font-bold text-[#1A3A5F] border-l border-slate-200 whitespace-nowrap">
                          {row.st.name}
                        </td>
                        {row.termMonths.map((ms) => (
                          <td key={`${row.st.code}-${ms.month}`} className="px-2.5 py-2.5 text-center border-l border-slate-200 space-y-1">
                            <div className="grid grid-cols-4 gap-1 text-[10px] font-bold">
                              <span className="bg-[#EEF5FC] text-[#1F5AAA] rounded px-1 py-0.5" title="الواجب من 20">
                                و: {formatScoreNumber(ms.homeworkScore)}
                              </span>
                              <span className="bg-slate-100 text-[#1A3A5F] rounded px-1 py-0.5" title="الشفهي من 20">
                                ش: {ms.oralScore !== null ? formatScoreNumber(ms.oralScore) : '—'}
                              </span>
                              <span className="bg-slate-100 text-[#1A3A5F] rounded px-1 py-0.5" title="التحريري من 40">
                                ت: {ms.writtenScore !== null ? formatScoreNumber(ms.writtenScore) : '—'}
                              </span>
                              <span className="bg-slate-100 text-[#1A3A5F] rounded px-1 py-0.5" title="السلوك من 20">
                                س: {ms.behaviorScore !== null ? formatScoreNumber(ms.behaviorScore) : '—'}
                              </span>
                            </div>
                            <div className="font-mono font-black text-xs text-[#1A3A5F]">
                              مجموع الشهر: {formatScoreNumber(ms.monthTotal)} / 100
                            </div>
                          </td>
                        ))}
                        <td className="px-3.5 py-3 text-center bg-[#F8FBFF] font-black">
                          {row.termOutcome.isComplete ? (
                            <span className="px-3 py-1 rounded-xl bg-emerald-600 text-white text-xs font-black tabular-nums">
                              {formatScoreNumber(row.termOutcome.outcomeOutOf20)} / 20
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-xl bg-amber-50 text-amber-900 border border-amber-200 text-[11px] font-bold">
                              بانتظار اكتمال 3 شهور
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-1.5 text-[11px] text-slate-600 font-semibold">
            <MoveHorizontal className="w-3.5 h-3.5 text-slate-600" />
            <span>اسحب أفقياً لعرض المزيد</span>
          </div>

          {/* Modal: Confirm Month Archive & Rollover */}
          {showArchiveConfirm && (
            <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
              <div className="bg-white rounded-2xl max-w-md w-full max-h-[90dvh] overflow-y-auto my-auto p-5 sm:p-6 shadow-xl border border-[#DCE7F3] animate-in fade-in zoom-in-95 text-right font-['Cairo']">
                <div className="w-12 h-12 rounded-2xl bg-[#EEF5FC] text-[#1F5AAA] flex items-center justify-center mx-auto mb-4 border border-[#C6DCF2]">
                  <Archive className="w-6 h-6" />
                </div>
                <h3 className="text-base font-black text-center text-[#1A3A5F] mb-2">
                  أرشفة وإغلاق درجات شهر ({activeMonth})
                </h3>
                <p className="text-xs text-slate-700 text-center leading-relaxed mb-6">
                  هل أنت متأكد من أرشفة وإغلاق كشف درجات شهر <strong className="text-[#1F5AAA]">({activeMonth})</strong>؟
                  <br />
                  سيتم حفظ سجل هذا الشهر بالكامل (الـ 4 تبويبات من 100) وإغلاقه بحيث لا يُسمح بتعديله لاحقاً إلا بصلاحية مدير المدرسة، وبدء شهر جديد بعده.
                </p>

                <div className="flex items-center flex-wrap gap-2.5">
                  <button
                    type="button"
                    onClick={handleArchiveAndRollover}
                    disabled={isArchiving}
                    className="flex-1 py-2.5 px-4 bg-[#1F5AAA] hover:bg-[#194B91] text-white rounded-xl text-xs font-black transition flex items-center justify-center gap-2 cursor-pointer shadow-sm border border-[#194B91]"
                  >
                    {isArchiving ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>جاري الأرشفة والترحيل...</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="w-4 h-4" />
                        <span>تأكيد الإغلاق والأرشفة</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowArchiveConfirm(false)}
                    disabled={isArchiving}
                    className="py-2.5 px-4 bg-[#F4F8FC] hover:bg-[#E8F1FB] text-[#1A3A5F] border border-[#DCE7F3] rounded-xl text-xs font-bold transition cursor-pointer"
                  >
                    إلغاء
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Modal: PDF A4 Grade Sheet Export & Print */}
          <GradeSheetPdfModal
            isOpen={showPdfModal}
            onClose={() => setShowPdfModal(false)}
            roster={enrichedRoster.map((r) => r.pdfItem)}
            schoolName={formatArabicSchoolName(session.schoolName, session.schoolId)}
            teacherName={session.name}
            subject={canonicalSubjectForGrading(teacherSubject)}
            gradeLabel={teacherGradeLabel}
            monthLabel={focusedMonthName}
            isArchive={isViewingArchive}
            archiveDate={selectedArchive?.archivedAt}
          />
        </div>
        );
      })()}


      {/* TAB 4: CIRCULARS (Active Unread) / CIRCULARS ARCHIVE FOLDERS (Read & Collapsed by Day/Date) */}
      {activeTab === 'announcements' && isCircularsArchiveFolderView && !openedCircularsArchiveMonth && (() => {
        const archivedTeacherCirculars = teacherCirculars.filter(
          (c) => isCircularReadByUser(c, session.code) || Boolean(c.isRead)
        );
        return (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-sm flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-[#EEF5FC] text-[#1F5AAA] rounded-xl border border-[#C6DCF2]">
                  <Archive className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-[#1A3A5F]">أرشيف التعاميم الإدارية ({archivedTeacherCirculars.length})</h3>
                  <p className="text-xs text-slate-600 font-semibold mt-0.5">
                    التعاميم المقروءة والمؤرشفة مصنفة بالشهر والتاريخ واليوم ومطوية • {getGradeLabelAr(teacherGrade)} • {ACADEMIC_YEAR_FULL_AR}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsCircularsArchiveFolderView(false);
                  setOpenedCircularsArchiveMonth(null);
                  setExpandedCircularDayKeys({});
                  setActiveSidebarView('dashboard');
                }}
                className="px-4 py-2 rounded-xl bg-[#1F5AAA] hover:bg-[#194B91] text-white text-xs font-black flex items-center gap-1.5 transition shadow-sm cursor-pointer border border-[#194B91]"
              >
                <ArrowRight className="w-4 h-4" />
                <span>العودة للتعاميم النشطة</span>
              </button>
            </div>

            <ComputerMonthFoldersGrid
              currentMonth={activeMonth}
              getCountForMonth={(m) =>
                archivedTeacherCirculars.filter((anc) => {
                  const mVal = (anc as any).month;
                  const resolved =
                    mVal && (ACADEMIC_MONTHS as readonly string[]).includes(mVal)
                      ? mVal
                      : getAcademicMonthFromTimestamp(anc.archivedAt || anc.lastReadAt || getQuestionTimestamp(anc) || Date.now());
                  return resolved === m;
                }).length
              }
              unitLabel="تعميم"
              headerTitle="مجلدات أرشيف التعاميم الشهرية — اضغط لفتح المجلد:"
              onSelectMonth={(monthName) => {
                setOpenedCircularsArchiveMonth(monthName);
                setExpandedCircularDayKeys({});
              }}
            />
          </div>
        );
      })()}

      {activeTab === 'announcements' && (!isCircularsArchiveFolderView || openedCircularsArchiveMonth) && (() => {
        const activeUnreadCirculars = teacherCirculars.filter(
          (c) => !isCircularReadByUser(c, session.code) && !c.isRead
        );
        const archivedTeacherCirculars = teacherCirculars.filter(
          (c) => isCircularReadByUser(c, session.code) || Boolean(c.isRead)
        );
        const displayedCirculars =
          isCircularsArchiveFolderView && openedCircularsArchiveMonth
            ? archivedTeacherCirculars.filter((anc) => {
                const mVal = (anc as any).month;
                const resolved =
                  mVal && (ACADEMIC_MONTHS as readonly string[]).includes(mVal)
                    ? mVal
                    : getAcademicMonthFromTimestamp(anc.archivedAt || anc.lastReadAt || getQuestionTimestamp(anc) || Date.now());
                return resolved === openedCircularsArchiveMonth;
              })
            : activeUnreadCirculars;

        const dayMap = new Map<string, typeof displayedCirculars>();
        if (isCircularsArchiveFolderView && openedCircularsArchiveMonth) {
          displayedCirculars.forEach((anc) => {
            const ts = anc.archivedAt || anc.lastReadAt || getQuestionTimestamp(anc) || Date.now();
            const dKey = formatDayKeyFromTimestamp(ts);
            const arr = dayMap.get(dKey) || [];
            arr.push(anc);
            dayMap.set(dKey, arr);
          });
        }
        const circularDayGroups = Array.from(dayMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));

        const renderTeacherCircularCard = (anc: Announcement & { isRead?: boolean }, ancIdx: number) => {
          const displaySender =
            anc.senderName && !isGenericPrincipalSender(anc.senderName)
              ? anc.senderName
              : getSchoolPrincipalName(anc.schoolId || session.schoolId, session.schoolName);
          const alreadyRead = isCircularReadByUser(anc, session.code) || Boolean(anc.isRead);
          return (
            <div
              key={anc.id ? `anc-${anc.id}-${ancIdx}` : `anc-idx-${ancIdx}`}
              className={`rounded-2xl p-5 border shadow-sm flex flex-col justify-between transition ${
                alreadyRead
                  ? 'bg-white border-[#DCE7F3]'
                  : 'bg-[#F4F8FD] border-2 border-[#9BBEDF]'
              }`}
            >
              <div>
                <div className="flex items-center justify-between flex-wrap gap-1.5 mb-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!alreadyRead && (
                      <span className="w-2.5 h-2.5 rounded-full bg-[#1F5AAA] animate-pulse" title="تعميم جديد بانتظار القراءة" />
                    )}
                    <span
                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-md ${
                        anc.priority === 'عاجل'
                          ? 'bg-rose-50 text-rose-800 border border-rose-200'
                          : 'bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2]'
                      }`}
                    >
                      {anc.priority}
                    </span>
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-md bg-[#F4F8FC] text-[#1A3A5F] border border-[#DCE7F3]">
                      {formatAnnouncementTargetGradesAr(anc.targetGrades)}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-600 font-semibold">{anc.createdAt}</span>
                </div>

                <h4 className="font-black text-sm mb-1 text-[#1A3A5F]">
                  {anc.title}
                </h4>
                <p className="text-xs text-slate-600 leading-relaxed mb-3 font-medium whitespace-pre-wrap">{anc.content}</p>
              </div>

              <div className="pt-3 border-t border-slate-200 text-[11px] text-slate-600 flex items-center justify-between flex-wrap gap-2 font-semibold">
                <span>صادر عن: {displaySender}</span>
                {!alreadyRead ? (
                  <button
                    type="button"
                    disabled={markingCircularId === anc.id}
                    onClick={() => handleMarkTeacherCircularRead(anc)}
                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black flex items-center gap-1.5 transition shadow-xs cursor-pointer disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{markingCircularId === anc.id ? 'جاري الأرشفة...' : 'تمت القراءة (نقل للأرشيف)'}</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-black">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>مقروء ومؤرشف</span>
                  </span>
                )}
              </div>
            </div>
          );
        };

        return (
          <div className="space-y-4">
            <div className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border border-[#DCE7F3] flex flex-wrap items-center justify-between gap-2.5">
              <div className="min-w-0 flex-1">
                <h3 className="font-black text-sm sm:text-base text-[#1A3A5F] flex items-center gap-2">
                  {isCircularsArchiveFolderView ? (
                    <FolderOpen className="w-5 h-5 text-amber-600 shrink-0" />
                  ) : (
                    <FileText className="w-5 h-5 text-[#1F5AAA] shrink-0" />
                  )}
                  <span>
                    {isCircularsArchiveFolderView
                      ? `مجلد تعاميم شهر (${openedCircularsArchiveMonth}) — ${getGradeLabelAr(teacherGrade)}`
                      : 'التعاميم والملاحظات الموجهة للمعلمين'}
                  </span>
                </h3>
                <p className="text-xs text-slate-600 font-semibold mt-0.5">
                  {isCircularsArchiveFolderView
                    ? `التعاميم المقروءة والمؤرشفة بالتاريخ واليوم ومطوية (${ACADEMIC_YEAR_FULL_AR})`
                    : 'اقرأ التعميم واضغط على "تمت القراءة (نقل للأرشيف)" لأرشفته بالتاريخ واليوم'}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {isCircularsArchiveFolderView ? (
                  <button
                    type="button"
                    onClick={() => {
                      setOpenedCircularsArchiveMonth(null);
                      setExpandedCircularDayKeys({});
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                    <span>مجلدات التعاميم</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setIsCircularsArchiveFolderView(true);
                      setOpenedCircularsArchiveMonth(null);
                      setExpandedCircularDayKeys({});
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1.5 cursor-pointer"
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>أرشيف التعاميم ({archivedTeacherCirculars.length})</span>
                  </button>
                )}
                <span className="px-3 py-1.5 rounded-xl bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-bold tabular-nums">
                  {displayedCirculars.length} {isCircularsArchiveFolderView ? 'تعميم مؤرشف' : 'بانتظار القراءة'}
                </span>
              </div>
            </div>

            {isCircularsArchiveFolderView && openedCircularsArchiveMonth ? (
              circularDayGroups.length === 0 ? (
                <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center text-slate-600 font-bold text-xs sm:text-sm">
                  لا توجد تعاميم مؤرشفة في مجلد شهر ({openedCircularsArchiveMonth})
                </div>
              ) : (
                <div className="space-y-3">
                  {circularDayGroups.map(([dayKey, dayItems]) => {
                    const isExpanded = Boolean(expandedCircularDayKeys[dayKey]);
                    const sortedDayItems = [...dayItems].sort(
                      (a, b) =>
                        (b.archivedAt || b.lastReadAt || getQuestionTimestamp(b) || 0) -
                        (a.archivedAt || a.lastReadAt || getQuestionTimestamp(a) || 0)
                    );
                    return (
                      <div
                        key={`t-cir-day-${dayKey}`}
                        className="bg-white rounded-2xl border border-[#DCE7F3] shadow-2xs overflow-hidden transition-colors"
                      >
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedCircularDayKeys((prev) => ({
                              ...prev,
                              [dayKey]: !prev[dayKey],
                            }))
                          }
                          className={`w-full px-4 py-3.5 flex items-center justify-between gap-3 text-right transition-colors cursor-pointer ${
                            isExpanded
                              ? 'bg-[#EEF5FC] border-b border-[#C6DCF2]'
                              : 'bg-white hover:bg-[#F4F8FC]'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            {isExpanded ? (
                              <FolderOpen className="w-5 h-5 text-amber-600 shrink-0" />
                            ) : (
                              <Folder className="w-5 h-5 text-amber-500 fill-amber-200/60 shrink-0" />
                            )}
                            <span className="text-xs sm:text-sm font-black text-[#1A3A5F] truncate">
                              {formatArabicDayLabel(dayKey)}
                            </span>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="text-xs font-black text-[#1F5AAA] tabular-nums">
                              {sortedDayItems.length} تعميم
                            </span>
                            <ChevronDown
                              className={`w-4 h-4 text-[#1F5AAA] transition-transform duration-300 ${
                                isExpanded ? 'rotate-180' : ''
                              }`}
                            />
                          </div>
                        </button>
                        <div
                          className={`grid transition-[grid-template-rows,opacity] duration-300 ${
                            isExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                          }`}
                        >
                          <div className="overflow-hidden">
                            <div className="p-3 sm:p-4 bg-[#F8FAFD] grid grid-cols-1 md:grid-cols-2 gap-3.5">
                              {sortedDayItems.map((anc, ancIdx) => renderTeacherCircularCard(anc, ancIdx))}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {displayedCirculars.length === 0 ? (
                  <div className="col-span-full bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center text-slate-600 font-bold text-xs sm:text-sm space-y-2">
                    <p>لا توجد تعاميم غير مقروءة موجهة لك حالياً</p>
                    {archivedTeacherCirculars.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsCircularsArchiveFolderView(true);
                          setOpenedCircularsArchiveMonth(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black cursor-pointer"
                      >
                        عرض أرشيف التعاميم المقروءة ({archivedTeacherCirculars.length})
                      </button>
                    )}
                  </div>
                ) : (
                  displayedCirculars.map((anc, ancIdx) => renderTeacherCircularCard(anc, ancIdx))
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB: FIXED TERM 1 WEEKLY SCHEDULE (Strictly classes taught by this teacher) */}
      {activeTab === 'schedule' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl p-4 sm:p-5 shadow-sm border border-[#DCE7F3] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-black text-base text-[#1A3A5F] flex items-center gap-2">
                <Calendar className="w-5 h-5 text-[#1F5AAA] shrink-0" />
                <span>جدول الحصص الأسبوعي — الترم الأول (للصفوف التي تدرسها فقط)</span>
              </h3>
              <p className="text-xs text-[#5C7085] font-semibold mt-0.5">
                جداول ثابتة ومعتمدة من مدير المدرسة (حصة أولى – سادسة | السبت – الأربعاء) • يتم تمييز حصصك تلقائياً
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('create_question')}
              className="px-3.5 py-2 rounded-xl bg-[#EEF5FC] hover:bg-[#DCEAF9] text-[#1F5AAA] border border-[#C6DCF2] text-xs font-black flex items-center gap-1.5 cursor-pointer transition"
            >
              <ArrowRight className="w-4 h-4" />
              <span>العودة لبنك الأسئلة</span>
            </button>
          </div>

          {teacherTaughtSchedules.length === 0 ? (
            <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center space-y-2 shadow-sm">
              <Calendar className="w-10 h-10 text-[#9BBEDF] mx-auto" />
              <h4 className="font-black text-sm text-[#1A3A5F]">
                لا يوجد جدول حصص معتمد للصفوف التي تدرسها حالياً
              </h4>
              <p className="text-xs text-[#5C7085] font-semibold max-w-md mx-auto leading-relaxed">
                يرفع المشرف جدول الحصص الأسبوعي للترم الأول ويتم اعتماده من مدير المدرسة، وسيظهر هنا تلقائياً فور اعتماده (مع عزل جداول بقية الصفوف).
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {teacherTaughtSchedules.map((sch) => (
                <div
                  key={sch.id}
                  className="bg-white rounded-2xl p-4 sm:p-5 border border-[#DCE7F3] shadow-sm"
                >
                  <ScheduleGridView
                    entries={sch.entries}
                    scheduleImageUrl={sch.scheduleImageUrl}
                    title={`${sch.gradeLabel} — فصل ${sch.classNumber}`}
                    subtitle={`الترم ${sch.term} • رفعه المشرف: ${sch.uploadedBy} • اعتمده: ${sch.approvedBy || 'مدير المدرسة'}`}
                    highlightTeacherName={session.name}
                    highlightSubject={teacherSubject}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* FLOATING BOTTOM NAVIGATION BAR (Pure White & Calm Azure Active State matching reference) */}
      <nav
        aria-label="التنقل السفلي"
        className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] inset-x-2 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-xl z-40"
      >
        <div className="rounded-[24px] sm:rounded-[28px] bg-white/95 backdrop-blur-md border border-[#DCE7F3] shadow-[0_-4px_20px_rgba(26,58,95,0.08)] p-1 sm:p-1.5 grid grid-cols-4 gap-1 items-center text-center">
          {/* Tab 1: إضافة سؤال */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('create_question');
              setIsQuestionsArchiveView(false);
              setActiveSidebarView('dashboard');
            }}
            className={`min-h-[48px] py-1.5 px-1 rounded-2xl sm:rounded-full flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 transition-all cursor-pointer ${
              activeTab === 'create_question' && !isRecommendationsModalOpen
                ? 'bg-[#EEF5FC] text-[#1F5AAA] font-black shadow-2xs border border-[#C6DCF2]'
                : 'text-[#5C7085] hover:bg-[#F3F7FB] hover:text-[#1A3A5F] font-bold'
            }`}
          >
            <PlusCircle className="w-4 h-4 shrink-0" />
            <span className="text-[11px] sm:text-xs leading-tight text-center whitespace-normal sm:whitespace-nowrap">إضافة سؤال</span>
          </button>

          {/* Tab 2: كشف درجات طلابي */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('gradebook');
              setIsGradesArchiveFolderView(false);
              setOpenedGradesArchiveMonth(null);
            }}
            className={`min-h-[48px] py-1.5 px-1 rounded-2xl sm:rounded-full flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 transition-all cursor-pointer ${
              activeTab === 'gradebook' && !isRecommendationsModalOpen
                ? 'bg-[#EEF5FC] text-[#1F5AAA] font-black shadow-2xs border border-[#C6DCF2]'
                : 'text-[#5C7085] hover:bg-[#F3F7FB] hover:text-[#1A3A5F] font-bold'
            }`}
          >
            <Award className="w-4 h-4 shrink-0" />
            <span className="text-[11px] sm:text-xs leading-tight text-center whitespace-normal sm:whitespace-nowrap">كشف درجات طلابي</span>
          </button>

          {/* Tab 3: التعاميم */}
          <button
            type="button"
            onClick={() => {
              setActiveTab('announcements');
              setIsCircularsArchiveFolderView(false);
              setOpenedCircularsArchiveMonth(null);
            }}
            className={`min-h-[48px] py-1.5 px-1 rounded-2xl sm:rounded-full flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 relative transition-all cursor-pointer ${
              activeTab === 'announcements' && !isRecommendationsModalOpen
                ? 'bg-[#EEF5FC] text-[#1F5AAA] font-black shadow-2xs border border-[#C6DCF2]'
                : 'text-[#5C7085] hover:bg-[#F3F7FB] hover:text-[#1A3A5F] font-bold'
            }`}
          >
            <div className="relative flex items-center">
              <FileText className="w-4 h-4 shrink-0" />
              {unreadCircularsCount > 0 && (
                <span className="absolute -top-2 -right-2 w-4 h-4 rounded-full bg-rose-600 text-white text-[9px] font-black flex items-center justify-center border border-white">
                  {unreadCircularsCount}
                </span>
              )}
            </div>
            <span className="text-[11px] sm:text-xs leading-tight text-center whitespace-normal sm:whitespace-nowrap">التعاميم</span>
          </button>

          {/* Tab 4: توصياتي */}
          <button
            type="button"
            onClick={() => setIsRecommendationsModalOpen(true)}
            className={`min-h-[48px] py-1.5 px-1 rounded-2xl sm:rounded-full flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 transition-all cursor-pointer ${
              isRecommendationsModalOpen
                ? 'bg-[#EEF5FC] text-[#1F5AAA] font-black shadow-2xs border border-[#C6DCF2]'
                : 'text-[#5C7085] hover:bg-[#F3F7FB] hover:text-[#1A3A5F] font-bold'
            }`}
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span className="text-[11px] sm:text-xs leading-tight text-center whitespace-normal sm:whitespace-nowrap">توصياتي</span>
          </button>
        </div>
      </nav>

      {/* Unified Right RTL Sidebar Drawer */}
      <UnifiedSidebar
        isOpen={isSidebarOpen}
        onClose={() => setIsSidebarOpen(false)}
        session={session}
        activeView={activeSidebarView}
        onSelectView={handleSelectSidebarView}
        onOpenRecommendations={() => setIsRecommendationsModalOpen(true)}
      />

      {/* Teacher Recommendation Luxury Frosted Glass Modal */}
      <TeacherRecommendationModal
        isOpen={isRecommendationsModalOpen}
        onClose={() => setIsRecommendationsModalOpen(false)}
        session={session}
      />

      {/* Auto-Archive Notification Modal */}
      {archiveAlertOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl border border-[#DCE7F3] text-center font-['Cairo'] animate-in fade-in zoom-in-95 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] flex items-center justify-center mx-auto">
              <Archive className="w-6 h-6" />
            </div>
            <h3 className="text-base font-black text-[#1A3A5F]">
              تم ترحيل الأسئلة الى الارشيف
            </h3>
            <p className="text-xs text-slate-600 font-semibold leading-relaxed">
              تم نقل أسئلة اليوم تلقائياً إلى قسم أرشيف الأسئلة في القائمة الجانبية بعد بدء الطلاب بالإجابة عليها.
            </p>
            <button
              type="button"
              onClick={handleConfirmArchiveAlert}
              className="w-full py-2.5 px-5 bg-[#1F5AAA] hover:bg-[#194B91] text-white rounded-xl text-xs font-black transition shadow-sm border border-[#194B91] cursor-pointer"
            >
              حسنا
            </button>
          </div>
        </div>
      )}
    </div>
    </div>
  );
};
