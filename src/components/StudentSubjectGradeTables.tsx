import React, { useState, useEffect } from 'react';
import { Award, BookOpen, Calendar, CheckCircle2, Clock, Lock } from 'lucide-react';
import {
  GradeRecord,
  HomeworkSubmission,
  MonthlyGradebookRecord,
  MonthlySubjectGradesDoc,
  Question,
  getQuestionTimestamp,
} from '../services/appData';
import { resolveSubjectItem } from '../services/authService';
import {
  TERM_DEFINITIONS,
  TermDefinition,
  calculateTermOutcome,
  computeStudentSubjectMonthSummary,
  formatScoreNumber,
  getRatingForMonthScore,
  resolveTermDefinitionForMonth,
} from '../utils/gradingEngine';

export function canonicalSubjectName(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '';
  return resolveSubjectItem(clean)?.nameAr || clean;
}

export function getAcademicMonthFromTimestamp(ts: number): string {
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

export function resolveRecordTimestamp(item: {
  timestamp?: number;
  createdAt?: any;
  date?: string;
}): number {
  const ts = getQuestionTimestamp(item);
  if (ts > 0) return ts;
  if (item?.date) {
    const parsed = Date.parse(item.date);
    if (!isNaN(parsed)) return parsed;
  }
  return Date.now();
}

interface StudentSubjectGradeTablesProps {
  grades: GradeRecord[];
  submissions: HomeworkSubmission[];
  allQuestions?: Question[];
  subjectOptions: string[];
  selectedSubject: string;
  monthLabel: string;
  schoolId?: string;
  studentGrade?: string;
  showAllSubjects?: boolean;
  archivedGradebooks?: MonthlyGradebookRecord[];
  subjectGradeDocs?: MonthlySubjectGradesDoc[];
  studentCode?: string;
  emptyTitle?: string;
  emptySubtitle?: string;
}

export const StudentSubjectGradeTables: React.FC<StudentSubjectGradeTablesProps> = ({
  grades,
  submissions,
  allQuestions = [],
  subjectOptions,
  selectedSubject,
  monthLabel,
  schoolId = '',
  studentGrade = '',
  showAllSubjects = true,
  archivedGradebooks = [],
  subjectGradeDocs = [],
  studentCode = '',
  emptyTitle,
  emptySubtitle,
}) => {
  const [selectedTermId, setSelectedTermId] = useState<TermDefinition['id']>(
    () => resolveTermDefinitionForMonth(monthLabel).id
  );

  useEffect(() => {
    setSelectedTermId(resolveTermDefinitionForMonth(monthLabel).id);
  }, [monthLabel]);

  const activeTerm =
    TERM_DEFINITIONS.find((t) => t.id === selectedTermId) || TERM_DEFINITIONS[0];

  const canonicalOptions = Array.from(
    new Set<string>(subjectOptions.map((s) => canonicalSubjectName(s)).filter(Boolean))
  );
  const canonicalSelected =
    selectedSubject === 'الكل' ? 'الكل' : canonicalSubjectName(selectedSubject) || selectedSubject;

  const extraSubjectsFromData = Array.from(
    new Set<string>([
      ...grades.map((g) => canonicalSubjectName(g.subjectName || g.subject)).filter(Boolean),
      ...submissions.map((s) => canonicalSubjectName(s.subject)).filter(Boolean),
      ...archivedGradebooks.map((a) => canonicalSubjectName(a.subject)).filter(Boolean),
      ...subjectGradeDocs.map((d) => canonicalSubjectName(d.subject)).filter(Boolean),
    ])
  );

  const subjectsToRender: string[] =
    canonicalSelected !== 'الكل'
      ? [canonicalSelected]
      : showAllSubjects
      ? Array.from(new Set<string>([...canonicalOptions, ...extraSubjectsFromData]))
      : canonicalOptions;

  if (subjectsToRender.length === 0) {
    return (
      <div className="bg-white rounded-2xl p-8 border border-[#DCE7F3] text-center shadow-xs space-y-2">
        <div className="w-12 h-12 rounded-2xl bg-[#EEF5FC] border border-[#C6DCF2] text-[#1F5AAA] flex items-center justify-center mx-auto mb-2">
          <Award className="w-6 h-6 text-[#1F5AAA]" />
        </div>
        <h4 className="font-black text-base text-[#1A3A5F]">
          {emptyTitle || `كشف درجات (${monthLabel}) نظيف ونشط`}
        </h4>
        <p className="text-xs text-[#5C7085] font-medium max-w-md mx-auto leading-relaxed">
          {emptySubtitle ||
            'سيتم عرض جدول الـ 3 شهور والأربعة تبويبات والمحصلة لكل مادة دراسية فور توفر البيانات.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Term Selector Header (3-Month Term Period) */}
      <div className="bg-white rounded-2xl p-3.5 border border-[#DCE7F3] shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 text-xs font-black text-[#1A3A5F]">
          <Calendar className="w-4 h-4 text-[#1F5AAA] shrink-0" />
          <span>جدول الـ 3 شهور (المجموع من 100) والمحصلة النهائية من 20:</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {TERM_DEFINITIONS.map((term) => {
            const isActive = term.id === activeTerm.id;
            return (
              <button
                key={term.id}
                type="button"
                onClick={() => setSelectedTermId(term.id)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                  isActive
                    ? 'bg-[#1F5AAA] text-white border-[#194B91] shadow-2xs'
                    : 'bg-[#F4F8FC] hover:bg-[#EEF5FC] text-[#1A3A5F] border-[#DCE7F3]'
                }`}
              >
                {term.outcomeLabel} ({term.months.join(' - ')})
              </button>
            );
          })}
        </div>
      </div>

      {subjectsToRender.map((subjName, tIdx) => {
        const monthSummaries = activeTerm.months.map((mName) =>
          computeStudentSubjectMonthSummary({
            studentCode,
            schoolId,
            grade: studentGrade,
            subject: subjName,
            month: mName,
            allQuestions,
            allGrades: grades,
            allSubmissions: submissions,
            archivedGradebooks,
            subjectGradeDocs,
          })
        );

        const termOutcome = calculateTermOutcome(monthSummaries);
        const focusedMonthSummary =
          monthSummaries.find((m) => m.month === monthLabel) || monthSummaries[monthSummaries.length - 1];
        const focusedRating = getRatingForMonthScore(
          focusedMonthSummary.monthTotal,
          focusedMonthSummary.isComplete || focusedMonthSummary.homeworkGivenCount > 0
        );

        return (
          <section
            key={`subj-table-${subjName}-${tIdx}`}
            className="bg-white rounded-2xl border border-[#DCE7F3] shadow-[0_4px_14px_rgba(26,58,95,0.04)] overflow-hidden"
          >
            {/* Subject Header */}
            <div className="px-4 py-3 bg-[#EEF5FC] border-b border-[#C6DCF2] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-8 h-8 rounded-xl bg-[#1F5AAA] text-white flex items-center justify-center shrink-0 shadow-2xs">
                  <BookOpen className="w-4 h-4" />
                </span>
                <div className="min-w-0">
                  <h4 className="font-black text-xs sm:text-sm text-[#1A3A5F] truncate">
                    كشف مادة: {subjName}
                  </h4>
                  <p className="text-[10px] sm:text-[11px] font-bold text-[#5C7085]">
                    4 تبويبات فقط (واجب 20 + شفهي 20 + تحريري 40 + سلوك 20 = 100)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <span className={`px-2.5 py-1 rounded-full text-[11px] font-black border ${focusedRating.badgeColor}`}>
                  شهر {focusedMonthSummary.month}: {formatScoreNumber(focusedMonthSummary.monthTotal)} / 100
                </span>
                <span
                  className={`px-3 py-1 rounded-full text-[11px] font-black border ${
                    termOutcome.isComplete
                      ? 'bg-emerald-600 text-white border-emerald-700 shadow-2xs'
                      : 'bg-amber-50 text-amber-900 border-amber-300'
                  }`}
                >
                  {activeTerm.outcomeLabel}:{' '}
                  {termOutcome.isComplete ? `${formatScoreNumber(termOutcome.outcomeOutOf20)} / 20` : 'بانتظار اكتمال 3 شهور'}
                </span>
              </div>
            </div>

            {/* 3-Month Table (Month 1, Month 2, Month 3) with Strictly 4 Tabs + Month Total (/100) + Final Term Outcome (/20) */}
            <div className="overflow-x-auto">
              <table dir="rtl" className="w-full min-w-[680px] text-right text-xs sm:text-sm border-collapse">
                <thead>
                  <tr className="bg-[#1F5AAA] text-white font-black border-b border-[#194B91]">
                    <th className="px-3.5 py-3 text-right whitespace-nowrap min-w-[140px]">
                      التبويب / البند
                    </th>
                    {monthSummaries.map((ms, mIdx) => (
                      <th
                        key={`${subjName}-hdr-${ms.month}`}
                        className="px-3.5 py-3 text-center whitespace-nowrap border-r border-[#3771BD]"
                      >
                        <div className="flex items-center justify-center gap-1.5">
                          <span>الشهر {mIdx + 1}: {ms.month}</span>
                          {ms.isClosed && (
                            <span title="شهر مغلق" className="inline-flex items-center">
                              <Lock className="w-3.5 h-3.5 text-amber-200 shrink-0" />
                            </span>
                          )}
                        </div>
                      </th>
                    ))}
                    <th className="px-3.5 py-3 text-center whitespace-nowrap border-r border-[#3771BD] bg-[#164484]">
                      {activeTerm.outcomeLabel} (من 20)
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-200 text-[#1A3A5F]">
                  {/* Tab 1: الواجب (20) — معادلة شهرية موحدة + أيام التسليم كمعلومة فقط */}
                  <tr className="bg-[#F8FBFF]">
                    <td className="px-3.5 py-3 font-black whitespace-nowrap align-top">
                      <div>1. الواجب (يومي)</div>
                      <div className="text-[11px] font-bold text-[#1F5AAA]">النهاية: 20 درجة</div>
                    </td>
                    {monthSummaries.map((ms) => (
                      <td
                        key={`${subjName}-hw-${ms.month}`}
                        className="px-3.5 py-3 text-center border-r border-slate-200 align-top space-y-1"
                      >
                        <div className="font-mono font-black text-xs text-[#1A3A5F]">
                          [ {ms.homeworkCorrectCount} / {ms.homeworkGivenCount} ]
                        </div>
                        <div className="inline-block px-2.5 py-0.5 rounded-lg bg-[#EEF5FC] text-[#1F5AAA] border border-[#C6DCF2] font-black text-xs tabular-nums">
                          درجة الواجب = {formatScoreNumber(ms.homeworkScore)} / 20
                        </div>
                        <div className="text-[10px] font-semibold text-[#5C7085]">
                          أيام التسليم: {ms.deliveryDaysCount} يوم (معلومة فقط)
                        </div>
                      </td>
                    ))}
                    <td
                      rowSpan={5}
                      className="px-4 py-4 text-center border-r border-slate-200 bg-[#F4F8FC] align-middle"
                    >
                      {termOutcome.isComplete ? (
                        <div className="space-y-1.5">
                          <div className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-black text-base tabular-nums shadow-xs">
                            <span>{formatScoreNumber(termOutcome.outcomeOutOf20)} / 20</span>
                          </div>
                          <div className="text-[10px] font-bold text-[#5C7085] leading-relaxed">
                            المجموع: {formatScoreNumber(termOutcome.sumOfThreeMonths)} / 300
                            <br />
                            المعدل: {formatScoreNumber(termOutcome.averageOutOf100)} ÷ 5
                          </div>
                        </div>
                      ) : (
                        <div className="inline-flex flex-col items-center gap-1 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
                          <Clock className="w-4 h-4 text-amber-600" />
                          <span className="text-xs font-black">بانتظار اكتمال 3 شهور</span>
                          <span className="text-[10px] font-bold text-amber-700">
                            المكتمل: {termOutcome.completedMonthsCount} من 3
                          </span>
                        </div>
                      )}
                    </td>
                  </tr>

                  {/* Tab 2: الشفهي (20) */}
                  <tr>
                    <td className="px-3.5 py-3 font-black whitespace-nowrap">
                      <div>2. الشفهي (شهري)</div>
                      <div className="text-[11px] font-bold text-[#5C7085]">النهاية: 20 درجة</div>
                    </td>
                    {monthSummaries.map((ms) => (
                      <td
                        key={`${subjName}-oral-${ms.month}`}
                        className="px-3.5 py-3 text-center border-r border-slate-200 font-mono font-black"
                      >
                        {ms.oralScore !== null ? (
                          <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                            {formatScoreNumber(ms.oralScore)} / 20
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-slate-400">لم يُرصد</span>
                        )}
                      </td>
                    ))}
                  </tr>

                  {/* Tab 3: التحريري (40) */}
                  <tr className="bg-[#F8FAFD]">
                    <td className="px-3.5 py-3 font-black whitespace-nowrap">
                      <div>3. التحريري (امتحان شهري)</div>
                      <div className="text-[11px] font-bold text-[#5C7085]">النهاية: 40 درجة</div>
                    </td>
                    {monthSummaries.map((ms) => (
                      <td
                        key={`${subjName}-written-${ms.month}`}
                        className="px-3.5 py-3 text-center border-r border-slate-200 font-mono font-black"
                      >
                        {ms.writtenScore !== null ? (
                          <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                            {formatScoreNumber(ms.writtenScore)} / 40
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-slate-400">لم يُرصد</span>
                        )}
                      </td>
                    ))}
                  </tr>

                  {/* Tab 4: السلوك (20) */}
                  <tr>
                    <td className="px-3.5 py-3 font-black whitespace-nowrap">
                      <div>4. السلوك (شهري)</div>
                      <div className="text-[11px] font-bold text-[#5C7085]">النهاية: 20 درجة</div>
                    </td>
                    {monthSummaries.map((ms) => (
                      <td
                        key={`${subjName}-beh-${ms.month}`}
                        className="px-3.5 py-3 text-center border-r border-slate-200 font-mono font-black"
                      >
                        {ms.behaviorScore !== null ? (
                          <span className="px-2.5 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                            {formatScoreNumber(ms.behaviorScore)} / 20
                          </span>
                        ) : (
                          <span className="text-xs font-bold text-slate-400">لم يُرصد</span>
                        )}
                      </td>
                    ))}
                  </tr>

                  {/* Monthly Total (out of 100) */}
                  <tr className="bg-[#EEF5FC] border-t-2 border-[#9BBEDF] font-black">
                    <td className="px-3.5 py-3 whitespace-nowrap text-[#1A3A5F]">
                      مجموع الشهر من 100
                    </td>
                    {monthSummaries.map((ms) => (
                      <td
                        key={`${subjName}-tot-${ms.month}`}
                        className="px-3.5 py-3 text-center border-r border-[#C6DCF2]"
                      >
                        <div className="font-mono text-sm sm:text-base font-black text-[#1F5AAA]">
                          {formatScoreNumber(ms.monthTotal)} / 100
                        </div>
                        <div className="mt-0.5">
                          {ms.isComplete ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-black text-emerald-700">
                              <CheckCircle2 className="w-3 h-3" />
                              <span>مكتمل</span>
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-amber-800">
                              بانتظار إكمال الشهري
                            </span>
                          )}
                        </div>
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
};
