import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { extractErrorMessage } from '../../api/client';
import { applicationsApi, employerApi, jobsApi, shiftsApi, workerApi } from '../../api/services';
import type { Application, JobListItem, ShiftBooking, WorkHistoryItem } from '../../types';
import { MOBILE_QUERY_KEYS } from '../sync/queryKeys';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function looksLikeUuid(value?: string | null): boolean {
  if (!value) return false;
  return UUID_REGEX.test(value.trim());
}

export interface EnrichedShiftDisplay {
  jobTitle?: string;
  employerName?: string;
  workerName?: string;
  city?: string;
  state?: string;
}

/**
 * Resolves human-readable job titles, employer organization names, and worker names
 * for ShiftBooking items using existing authorized API responses and targeted single-item fallbacks.
 */
export function useShiftDisplayEnrichment(
  bookings: ShiftBooking[],
  workHistoryItems: WorkHistoryItem[],
  role: 'WORKER' | 'EMPLOYER'
): Record<string, EnrichedShiftDisplay> {
  const { data: applications = [] } = useQuery<Application[]>({
    queryKey:
      role === 'WORKER'
        ? MOBILE_QUERY_KEYS.workerApplications
        : ['mobile', 'employer', 'applications-all'],
    queryFn: applicationsApi.list,
    staleTime: 60_000,
  });

  const { data: employerJobs = [] } = useQuery<JobListItem[]>({
    queryKey: MOBILE_QUERY_KEYS.employerJobs,
    queryFn: jobsApi.myJobs,
    enabled: role === 'EMPLOYER',
    staleTime: 60_000,
  });

  const { data: savedWorkers = [] } = useQuery<any[]>({
    queryKey: MOBILE_QUERY_KEYS.savedWorkers,
    queryFn: employerApi.getSavedWorkers,
    enabled: role === 'EMPLOYER',
    staleTime: 60_000,
  });

  const { data: savedJobs = [] } = useQuery<any[]>({
    queryKey: MOBILE_QUERY_KEYS.savedJobs,
    queryFn: workerApi.getSavedJobs,
    enabled: role === 'WORKER',
    staleTime: 60_000,
  });

  const { data: jobsFeed } = useQuery({
    queryKey: MOBILE_QUERY_KEYS.jobsList({ per_page: 40 }),
    queryFn: () => jobsApi.list({ per_page: 40 }),
    enabled: role === 'WORKER',
    staleTime: 120_000,
  });

  const baseMaps = useMemo(() => {
    const jobsById = new Map<string, { title?: string; employerName?: string; employerId?: string; city?: string; state?: string }>();
    const employersById = new Map<string, string>();
    const workersById = new Map<string, string>();

    const registerJob = (job: any) => {
      if (!job?.id) return;
      const empName = job.employer?.organization_name || job.employer?.full_name;
      if (job.employer_id && empName) {
        employersById.set(job.employer_id, empName);
      }
      if (job.employer?.id && empName) {
        employersById.set(job.employer.id, empName);
      }
      jobsById.set(job.id, {
        title: job.title,
        employerName: empName,
        employerId: job.employer_id || job.employer?.id,
        city: job.city,
        state: job.state,
      });
    };

    if (Array.isArray(employerJobs)) employerJobs.forEach(registerJob);
    if (Array.isArray(savedJobs)) {
      savedJobs.forEach((sj: any) => registerJob(sj?.job || sj));
    }
    if (Array.isArray(jobsFeed?.items)) {
      jobsFeed.items.forEach(registerJob);
    }

    if (Array.isArray(savedWorkers)) {
      savedWorkers.forEach((item: any) => {
        const w = item?.worker || item;
        if (w?.id && w?.full_name) {
          workersById.set(w.id, w.full_name);
        }
      });
    }

    if (Array.isArray(applications)) {
      applications.forEach((app: any) => {
        if (app?.job) registerJob(app.job);
        if (app?.worker?.id && app?.worker?.full_name) {
          workersById.set(app.worker.id, app.worker.full_name);
        }
      });
    }

    if (Array.isArray(workHistoryItems)) {
      workHistoryItems.forEach((item) => {
        const sb = item?.shift_booking;
        if (item?.counterpart_id && item?.counterpart_name && !looksLikeUuid(item.counterpart_name)) {
          if (role === 'WORKER') {
            employersById.set(item.counterpart_id, item.counterpart_name);
          } else {
            workersById.set(item.counterpart_id, item.counterpart_name);
          }
        }
        if (sb?.job_id && item?.job_title) {
          const prev = jobsById.get(sb.job_id) || {};
          jobsById.set(sb.job_id, {
            ...prev,
            title: prev.title || item.job_title,
          });
        }
      });
    }

    if (Array.isArray(bookings)) {
      bookings.forEach((b) => {
        if (b.job) registerJob(b.job);
        if (b.employer_id && (b.employer?.organization_name || b.employer?.full_name)) {
          employersById.set(b.employer_id, b.employer.organization_name || b.employer.full_name!);
        }
        if (b.worker_id && b.worker?.full_name && !looksLikeUuid(b.worker.full_name)) {
          workersById.set(b.worker_id, b.worker.full_name);
        }
      });
    }

    return { jobsById, employersById, workersById };
  }, [applications, employerJobs, savedWorkers, savedJobs, jobsFeed, workHistoryItems, bookings, role]);

  const missingJobIds = useMemo(() => {
    const ids = new Set<string>();
    bookings.forEach((b) => {
      if (b.job_id && !baseMaps.jobsById.get(b.job_id)?.title) {
        ids.add(b.job_id);
      }
    });
    return Array.from(ids).slice(0, 12);
  }, [bookings, baseMaps]);

  const missingWorkerIds = useMemo(() => {
    if (role !== 'EMPLOYER') return [];
    const ids = new Set<string>();
    bookings.forEach((b) => {
      if (b.worker_id && !baseMaps.workersById.has(b.worker_id)) {
        ids.add(b.worker_id);
      }
    });
    return Array.from(ids).slice(0, 12);
  }, [bookings, baseMaps, role]);

  const missingEmployerIds = useMemo(() => {
    if (role !== 'WORKER') return [];
    const ids = new Set<string>();
    bookings.forEach((b) => {
      const jobEmpName = b.job_id ? baseMaps.jobsById.get(b.job_id)?.employerName : undefined;
      if (b.employer_id && !baseMaps.employersById.has(b.employer_id) && !jobEmpName) {
        ids.add(b.employer_id);
      }
    });
    return Array.from(ids).slice(0, 12);
  }, [bookings, baseMaps, role]);

  const jobQueries = useQueries({
    queries: missingJobIds.map((id) => ({
      queryKey: ['mobile', 'lookup', 'job', id],
      queryFn: () => jobsApi.get(id),
      staleTime: 300_000,
      retry: false,
    })),
  });

  const workerQueries = useQueries({
    queries: missingWorkerIds.map((id) => ({
      queryKey: ['mobile', 'lookup', 'worker', id],
      queryFn: () => workerApi.getById(id),
      staleTime: 300_000,
      retry: false,
    })),
  });

  const employerQueries = useQueries({
    queries: missingEmployerIds.map((id) => ({
      queryKey: ['mobile', 'lookup', 'employer', id],
      queryFn: () => employerApi.getById(id),
      staleTime: 300_000,
      retry: false,
    })),
  });

  // Also trigger fetches silently via shiftApi history page 1 when parent hasn't loaded page 1
  useQuery({
    queryKey: MOBILE_QUERY_KEYS.workHistory(1, 20),
    queryFn: () => shiftsApi.getMyWorkHistory(1, 20),
    enabled: bookings.length > 0,
    staleTime: 60_000,
  });

  const jobsLookupKey = jobQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.id || ''}`).join('|');
  const workersLookupKey = workerQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.id || ''}:${q.data?.full_name || ''}`).join('|');
  const employersLookupKey = employerQueries.map((q) => `${q.dataUpdatedAt}:${q.data?.id || ''}`).join('|');

  return useMemo(() => {
    const jobsById = new Map(baseMaps.jobsById);
    const workersById = new Map(baseMaps.workersById);
    const employersById = new Map(baseMaps.employersById);

    jobQueries.forEach((q, idx) => {
      const j = q.data;
      if (!j) return;
      const id = missingJobIds[idx];
      const empName = j.employer?.organization_name || j.employer?.full_name;
      if (empName && j.employer?.id) {
        employersById.set(j.employer.id, empName);
      }
      jobsById.set(id, {
        title: j.title,
        employerName: empName,
        employerId: j.employer?.id,
        city: j.city,
        state: j.state,
      });
    });

    workerQueries.forEach((q, idx) => {
      const w = q.data;
      if (w?.full_name && !looksLikeUuid(w.full_name)) {
        workersById.set(missingWorkerIds[idx], w.full_name);
      }
    });

    employerQueries.forEach((q, idx) => {
      const e = q.data;
      const empName = e?.organization_name || e?.full_name;
      if (empName && !looksLikeUuid(empName)) {
        employersById.set(missingEmployerIds[idx], empName);
      }
    });

    const result: Record<string, EnrichedShiftDisplay> = {};
    bookings.forEach((b) => {
      const jobMeta = b.job_id ? jobsById.get(b.job_id) : undefined;
      const resolvedWorkerName =
        (b.worker?.full_name && !looksLikeUuid(b.worker.full_name) ? b.worker.full_name : undefined) ||
        workersById.get(b.worker_id);
      const resolvedEmployerName =
        b.employer?.organization_name ||
        b.employer?.full_name ||
        jobMeta?.employerName ||
        employersById.get(b.employer_id);

      result[b.id] = {
        jobTitle: b.job?.title || jobMeta?.title,
        employerName: resolvedEmployerName,
        workerName: resolvedWorkerName,
        city: b.job?.city || jobMeta?.city,
        state: b.job?.state || jobMeta?.state,
      };
    });

    return result;
  }, [bookings, baseMaps, jobsLookupKey, workersLookupKey, employersLookupKey, missingJobIds, missingWorkerIds, missingEmployerIds]);
}

export function calculateElapsedHoursValue(startIsoOrLocal: string, endIsoOrLocal: string): string | null {
  if (!startIsoOrLocal || !endIsoOrLocal) return null;
  const startMs = new Date(startIsoOrLocal).getTime();
  const endMs = new Date(endIsoOrLocal).getTime();
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) return null;
  const elapsed = (endMs - startMs) / (1000 * 3600);
  const clamped = Math.min(24, Math.max(0.25, elapsed));
  return String(Number(clamped.toFixed(2)));
}

export function localizeShiftPaymentError(err: unknown, t: TFunction<any, any>, fallback: string): string {
  const raw = extractErrorMessage(err) || '';
  const low = raw.toLowerCase();

  if (low.includes('actual_end_time') && low.includes('after')) {
    return t('payments.errors.endAfterStart', 'Actual end time must be after actual start time');
  }
  if (low.includes('actual_start_time') && low.includes('future')) {
    return t('payments.errors.startFuture', 'Actual start time cannot be in the future');
  }
  if (low.includes('actual_end_time') && low.includes('future')) {
    return t('payments.errors.endFuture', 'Actual end time cannot be in the future');
  }
  if (low.includes('exceeds elapsed') || (low.includes('hours') && low.includes('buffer'))) {
    return t('payments.errors.hoursExceedDuration', 'Hours worked exceeds elapsed duration (+ 15 min buffer)');
  }
  if (low.includes('hours_worked') || low.includes('between 0 and 24')) {
    return t('payments.errors.hoursRange', 'Hours worked must be between 0 and 24');
  }
  if (low.includes('agreed_amount')) {
    return t('payments.errors.invalidAgreed', 'Agreed amount must be zero or positive');
  }
  if (low.includes('amount_paid')) {
    return t('payments.errors.invalidPaid', 'Amount paid must be zero or positive');
  }
  if (low.includes('installment_amount')) {
    return t('payments.errors.installmentMustBePositive', 'Installment amount must be greater than zero');
  }
  if (low.includes('dispute_reason') || (low.includes('dispute') && low.includes('5'))) {
    return t('payments.errors.disputeReasonMin', 'Dispute reason must be at least 5 characters long');
  }
  if (low.includes('correction_note') || low.includes('resolution note')) {
    return t('payments.errors.correctionNoteRequired', 'A resolution note explaining the correction is required');
  }
  if (low.includes('payment_date')) {
    return t('payments.errors.invalidPaymentDate', 'Please provide a valid payment date');
  }
  return raw || fallback;
}
