import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Calendar, Clock, CheckCircle2, XCircle, AlertCircle,
  PlusCircle, ShieldAlert, Star, ChevronLeft, ChevronRight, X, Briefcase
} from 'lucide-react';
import toast from 'react-hot-toast';
import { shiftsApi } from '../../../api/services';
import { extractErrorMessage } from '../../../api/client';
import { useAuth } from '../../../contexts/AuthContext';
import { PaymentHistoryCard } from '../../../components/shifts/PaymentHistoryCard';
import { MobileStatusBadge } from '../../components/ui/MobileStatusBadge';
import { MobileRateModal } from '../../components/ui/MobileRateModal';
import { MOBILE_QUERY_KEYS, invalidateShiftSync } from '../../sync/queryKeys';
import { useAdaptivePollInterval } from '../../sync/useMobileSync';
import {
  useShiftDisplayEnrichment,
  calculateElapsedHoursValue,
  localizeShiftPaymentError,
  looksLikeUuid,
} from '../../utils/shiftEnrichment';
import type {
  ShiftBooking, WorkHistoryItem, PaymentRecord, PaymentMethod
} from '../../../types';

const PAYMENT_METHODS: PaymentMethod[] = ['UPI', 'CASH', 'BANK_TRANSFER', 'OTHER'];

export const MobileEmployerShiftBookingsPage: React.FC = () => {
  const { t } = useTranslation(['translation', 'mobile']);
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialTab = searchParams.get('tab') === 'completed' ? 'completed' : 'active';
  const [activeTab, setActiveTab] = useState<'active' | 'completed'>(initialTab);
  const [page, setPage] = useState(1);

  // Modal targets
  const [completeTarget, setCompleteTarget] = useState<ShiftBooking | null>(null);
  const [installmentTarget, setInstallmentTarget] = useState<{ booking: ShiftBooking; payment: PaymentRecord } | null>(null);
  const [disputeTarget, setDisputeTarget] = useState<{ booking: ShiftBooking; payment: PaymentRecord } | null>(null);
  const [rateTarget, setRateTarget] = useState<{ applicationId: string; userName: string } | null>(null);

  // Complete Shift form state
  const [actualStart, setActualStart] = useState('');
  const [actualEnd, setActualEnd] = useState('');
  const [hoursWorked, setHoursWorked] = useState('8');
  const [completionNotes, setCompletionNotes] = useState('');
  const [agreedAmount, setAgreedAmount] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('UPI');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 16));
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNotes, setPaymentNotes] = useState('');

  // Installment / Resolve Dispute form state
  const [installmentAmount, setInstallmentAmount] = useState('');
  const [correctedAmountPaid, setCorrectedAmountPaid] = useState('');
  const [correctionNote, setCorrectionNote] = useState('');

  // Localized modal form validation errors
  const [completeError, setCompleteError] = useState('');
  const [installmentError, setInstallmentError] = useState('');
  const [disputeError, setDisputeError] = useState('');

  useEffect(() => {
    const q = searchParams.get('tab');
    if (q === 'completed' || q === 'active') setActiveTab(q);
  }, [searchParams]);

  const handleTabChange = (tab: 'active' | 'completed') => {
    setActiveTab(tab);
    setSearchParams({ tab }, { replace: true });
  };

  const bookingsPoll = useAdaptivePollInterval(18000);
  const historyPoll = useAdaptivePollInterval(22000);

  const { data: bookings = [], isLoading: isLoadingBookings } = useQuery<ShiftBooking[]>({
    queryKey: MOBILE_QUERY_KEYS.employerBookings,
    queryFn: shiftsApi.getMyBookings,
    refetchInterval: bookingsPoll,
  });

  const { data: workHistoryData, isLoading: isLoadingHistory } = useQuery({
    queryKey: MOBILE_QUERY_KEYS.workHistory(page, 10),
    queryFn: () => shiftsApi.getMyWorkHistory(page, 10),
    refetchInterval: historyPoll,
  });

  const refreshAll = async () => {
    await invalidateShiftSync(queryClient);
  };

  const cancelMutation = useMutation({
    mutationFn: (id: string) => shiftsApi.cancelShift(id),
    onSuccess: () => {
      toast.success(t('employer.shiftCancelled', 'Shift booking cancelled'));
      void refreshAll();
    },
    onError: (err) => toast.error(extractErrorMessage(err) || 'Failed to cancel shift'),
  });

  const completeMutation = useMutation({
    mutationFn: (payload: {
      bookingId: string;
      actualStartIso: string;
      actualEndIso: string;
      hoursWorkedNum: number;
      agreedAmountNum?: number;
      amountPaidNum: number;
      paymentDateIso: string;
    }) =>
      shiftsApi.completeShift(payload.bookingId, {
        actual_start_time: payload.actualStartIso,
        actual_end_time: payload.actualEndIso,
        hours_worked: payload.hoursWorkedNum,
        completion_notes: completionNotes.trim() || undefined,
        agreed_amount: payload.agreedAmountNum,
        amount_paid: payload.amountPaidNum,
        payment_method: paymentMethod,
        payment_date: payload.paymentDateIso,
        payment_reference: paymentReference.trim() || undefined,
        payment_notes: paymentNotes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success(t('payments.shiftCompletedSuccess', 'Shift completed & payment recorded!'));
      setCompleteError('');
      setCompleteTarget(null);
      void refreshAll();
    },
    onError: (err) => {
      const msg = localizeShiftPaymentError(err, t, 'Failed to record completion');
      setCompleteError(msg);
      toast.error(msg);
    },
  });

  const installmentMutation = useMutation({
    mutationFn: (bookingId: string) =>
      shiftsApi.updatePayment(bookingId, {
        installment_amount: Number(installmentAmount),
        payment_method: paymentMethod,
        payment_date: new Date(paymentDate).toISOString(),
        payment_reference: paymentReference.trim() || undefined,
        notes: paymentNotes.trim() || undefined,
      }),
    onSuccess: () => {
      toast.success(t('payments.installmentAdded', 'Installment recorded!'));
      setInstallmentError('');
      setInstallmentTarget(null);
      void refreshAll();
    },
    onError: (err) => {
      const msg = localizeShiftPaymentError(err, t, 'Failed to record installment');
      setInstallmentError(msg);
      toast.error(msg);
    },
  });

  const resolveDisputeMutation = useMutation({
    mutationFn: (bookingId: string) =>
      shiftsApi.updatePayment(bookingId, {
        amount_paid: Number(correctedAmountPaid),
        payment_method: paymentMethod,
        payment_date: new Date(paymentDate).toISOString(),
        payment_reference: paymentReference.trim() || undefined,
        correction_note: correctionNote.trim(),
      }),
    onSuccess: () => {
      toast.success(t('payments.disputeResolved', 'Dispute adjusted & updated!'));
      setDisputeError('');
      setDisputeTarget(null);
      void refreshAll();
    },
    onError: (err) => {
      const msg = localizeShiftPaymentError(err, t, 'Failed to resolve dispute');
      setDisputeError(msg);
      toast.error(msg);
    },
  });

  const toLocalInput = (isoOrDate?: string | Date) => {
    const d = isoOrDate ? new Date(isoOrDate) : new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleActualStartChange = (val: string) => {
    setActualStart(val);
    setCompleteError('');
    const calc = calculateElapsedHoursValue(val, actualEnd);
    if (calc !== null) setHoursWorked(calc);
  };

  const handleActualEndChange = (val: string) => {
    setActualEnd(val);
    setCompleteError('');
    const calc = calculateElapsedHoursValue(actualStart, val);
    if (calc !== null) setHoursWorked(calc);
  };

  const openCompleteModal = (b: ShiftBooking) => {
    const currentMs = Date.now();
    const rawStartMs = new Date(b.start_time).getTime();
    const rawEndMs = new Date(b.end_time).getTime();
    const cappedStartMs = Number.isNaN(rawStartMs) ? currentMs - 3600000 : Math.min(rawStartMs, currentMs);
    const cappedEndMs = Number.isNaN(rawEndMs) ? currentMs : Math.min(rawEndMs, currentMs);
    const effectiveEndMs = cappedEndMs > cappedStartMs ? cappedEndMs : currentMs;
    const localStart = toLocalInput(new Date(cappedStartMs));
    const localEnd = toLocalInput(new Date(effectiveEndMs));

    setCompleteTarget(b);
    setCompleteError('');
    setActualStart(localStart);
    setActualEnd(localEnd);
    setHoursWorked(calculateElapsedHoursValue(localStart, localEnd) || '1');
    setCompletionNotes('');
    const rateStr = b.proposed_rate != null ? String(b.proposed_rate) : '';
    setAgreedAmount(rateStr);
    setAmountPaid(rateStr);
    setPaymentMethod('UPI');
    setPaymentDate(toLocalInput());
    setPaymentReference('');
    setPaymentNotes('');
  };

  const handleCompleteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTarget || completeMutation.isPending) return;
    setCompleteError('');

    const start = new Date(actualStart);
    const end = new Date(actualEnd);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      setCompleteError(t('payments.errors.invalidDates', 'Please specify valid start and end dates'));
      return;
    }
    if (end <= start) {
      setCompleteError(t('payments.errors.endAfterStart', 'Actual end time must be after actual start time'));
      return;
    }
    const submitNow = new Date();
    if (start > submitNow) {
      setCompleteError(t('payments.errors.startFuture', 'Actual start time cannot be in the future'));
      return;
    }
    if (end > submitNow) {
      setCompleteError(t('payments.errors.endFuture', 'Actual end time cannot be in the future'));
      return;
    }

    const elapsedHours = (end.getTime() - start.getTime()) / (1000 * 3600);
    const numHours = parseFloat(hoursWorked);
    if (Number.isNaN(numHours) || numHours <= 0 || numHours > 24) {
      setCompleteError(t('payments.errors.hoursRange', 'Hours worked must be between 0 and 24'));
      return;
    }
    if (numHours > elapsedHours + 0.25) {
      setCompleteError(
        t('payments.errors.hoursExceedDuration', {
          hours: numHours,
          elapsed: elapsedHours.toFixed(2),
          defaultValue: `Hours worked exceeds elapsed duration (+ 15 min buffer)`,
        })
      );
      return;
    }

    const numAgreed = agreedAmount.trim() !== '' ? parseFloat(agreedAmount) : undefined;
    if (numAgreed !== undefined && (Number.isNaN(numAgreed) || numAgreed < 0)) {
      setCompleteError(t('payments.errors.invalidAgreed', 'Agreed amount must be zero or positive'));
      return;
    }

    const numPaid = parseFloat(amountPaid);
    if (Number.isNaN(numPaid) || numPaid < 0) {
      setCompleteError(t('payments.errors.invalidPaid', 'Amount paid must be zero or positive'));
      return;
    }

    const payDateObj = new Date(paymentDate);
    if (Number.isNaN(payDateObj.getTime())) {
      setCompleteError(t('payments.errors.invalidPaymentDate', 'Please provide a valid payment date'));
      return;
    }

    completeMutation.mutate({
      bookingId: completeTarget.id,
      actualStartIso: start.toISOString(),
      actualEndIso: end.toISOString(),
      hoursWorkedNum: numHours,
      agreedAmountNum: numAgreed,
      amountPaidNum: numPaid,
      paymentDateIso: payDateObj.toISOString(),
    });
  };

  const openInstallmentModal = (booking: ShiftBooking, payment: PaymentRecord) => {
    setInstallmentTarget({ booking, payment });
    setInstallmentError('');
    setInstallmentAmount(String(payment.outstanding_balance || ''));
    setPaymentMethod('UPI');
    setPaymentDate(toLocalInput());
    setPaymentReference('');
    setPaymentNotes('');
  };

  const openResolveModal = (booking: ShiftBooking, payment: PaymentRecord) => {
    setDisputeTarget({ booking, payment });
    setDisputeError('');
    setCorrectedAmountPaid(String(payment.amount_paid || ''));
    setCorrectionNote('');
    setPaymentMethod(payment.payment_method || 'UPI');
    setPaymentDate(toLocalInput());
    setPaymentReference(payment.payment_reference || '');
  };

  const activeBookings = (Array.isArray(bookings) ? bookings : []).filter(
    (b) => b.status === 'PENDING' || b.status === 'CONFIRMED'
  );
  const historyList: WorkHistoryItem[] = workHistoryData?.items || [];
  const totalPages = workHistoryData?.total_pages || 1;
  const shiftEnrichment = useShiftDisplayEnrichment(bookings, historyList, 'EMPLOYER');
  const nowMs = Date.now();

  return (
    <div className="flex flex-col">
      <header className="mobile-header-safe">
        <div className="px-4 py-3">
          <h1 className="text-lg font-extrabold text-slate-900 break-words leading-tight">
            {t('mobile:shifts.employerTitle', 'Shifts & Settlement')}
          </h1>
          <p className="text-xs text-slate-500 mt-0.5 break-words">
            {t('mobile:shifts.offlineDisclaimer', 'Offline settlement record (Cash / UPI / Bank Transfer).')}
          </p>
        </div>
      </header>

      <div className="p-4 space-y-4">

      {/* Tabs */}
      <div className="flex rounded-2xl bg-slate-100 p-1">
        <button
          type="button"
          onClick={() => handleTabChange('active')}
          className={`flex-1 rounded-xl py-2.5 text-xs font-bold ${
            activeTab === 'active' ? 'bg-white text-indigo-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          {t('mobile:shifts.activeTab', 'Active')} ({activeBookings.length})
        </button>
        <button
          type="button"
          onClick={() => handleTabChange('completed')}
          className={`flex-1 rounded-xl py-2.5 text-xs font-bold ${
            activeTab === 'completed' ? 'bg-white text-indigo-900 shadow-sm' : 'text-slate-600'
          }`}
        >
          {t('mobile:shifts.completedTab', 'Completed & Paid')} ({workHistoryData?.total || 0})
        </button>
      </div>

      {/* TAB 1: ACTIVE */}
      {activeTab === 'active' ? (
        isLoadingBookings ? (
          <div className="space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-36 rounded-2xl mobile-skeleton" />
            ))}
          </div>
        ) : activeBookings.length > 0 ? (
          <div className="space-y-3">
            {activeBookings.map((booking) => {
              const isStartInFuture = new Date(booking.start_time).getTime() > nowMs;
              const enriched = shiftEnrichment[booking.id];
              const jobTitle =
                enriched?.jobTitle ||
                booking.job?.title ||
                t('shifts.shiftBooking', 'Shift Booking');
              const workerName =
                enriched?.workerName ||
                (booking.worker?.full_name && !looksLikeUuid(booking.worker.full_name)
                  ? booking.worker.full_name
                  : undefined) ||
                t('common.worker', 'Worker');
              return (
                <div key={booking.id} className="mobile-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-bold text-sm text-slate-900 break-words leading-snug">
                        {jobTitle}
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5 break-words">
                        {t('payments.worker', 'Worker')}: <span className="font-semibold text-slate-800">{workerName}</span>
                      </p>
                    </div>
                    <MobileStatusBadge status={booking.status} />
                  </div>

                  <div className="rounded-xl bg-slate-50 p-3 flex items-center justify-between text-xs">
                    <div className="space-y-0.5">
                      <div className="font-semibold text-slate-800 flex items-center gap-1">
                        <Calendar className="h-3.5 w-3.5 text-indigo-700" />
                        <span>{new Date(booking.start_time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 pl-4.5">
                        → {new Date(booking.end_time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </div>
                    {booking.proposed_rate && (
                      <span className="font-extrabold text-indigo-900">₹{booking.proposed_rate}</span>
                    )}
                  </div>

                  <div className="space-y-2 pt-1">
                    {booking.status === 'CONFIRMED' && (
                      <>
                        <button
                          type="button"
                          disabled={isStartInFuture}
                          onClick={() => openCompleteModal(booking)}
                          className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-50"
                        >
                          <CheckCircle2 className="h-4 w-4" />
                          <span>{t('mobile:shifts.completeAndPay', 'Complete & Record Payment')}</span>
                        </button>
                        {isStartInFuture && (
                          <p className="text-[10px] text-amber-700 text-center">
                            {t('mobile:shifts.futureShiftNotice', 'Completion opens after scheduled start time')}
                          </p>
                        )}
                      </>
                    )}

                    <button
                      type="button"
                      disabled={cancelMutation.isPending}
                      onClick={() => {
                        if (window.confirm(t('mobile:shifts.cancelConfirm', 'Cancel this shift booking?'))) {
                          cancelMutation.mutate(booking.id);
                        }
                      }}
                      className="w-full flex items-center justify-center gap-1 rounded-xl border border-red-200 bg-red-50 py-2 text-xs font-bold text-red-700 disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>{t('mobile:shifts.cancel', 'Cancel Booking')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="mobile-card p-8 text-center space-y-2">
            <Calendar className="h-10 w-10 text-slate-300 mx-auto" />
            <h3 className="font-bold text-sm text-slate-900">
              {t('mobile:shifts.noActiveEmployer', 'No active shift bookings')}
            </h3>
            <p className="text-xs text-slate-500">
              {t('mobile:shifts.noActiveEmployerDesc', 'Confirm candidate shifts from Candidates or Saved Workers.')}
            </p>
          </div>
        )
      ) : (
        /* TAB 2: COMPLETED */
        isLoadingHistory ? (
          <div className="space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-44 rounded-2xl mobile-skeleton" />
            ))}
          </div>
        ) : historyList.length > 0 ? (
          <div className="space-y-4">
            {historyList.map((item) => {
              const b = item.shift_booking;
              const wc = item.work_completion;
              const pr = item.payment_record;
              const isDisputed = pr?.payment_status === 'DISPUTED';
              const isConfirmed = pr?.payment_status === 'CONFIRMED';
              const balance = Number(pr?.outstanding_balance) || 0;
              const canAddInstallment = pr && !isConfirmed && balance > 0;

              return (
                <div key={b.id} className="mobile-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-bold text-sm text-slate-900 break-words leading-snug">
                        {item.job_title || t('employer.completedShiftTitle', 'Completed Shift')}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5 break-words">
                        {t('payments.worker', 'Worker')}: {(!looksLikeUuid(item.counterpart_name) ? item.counterpart_name : undefined) || t('common.worker', 'Worker')}
                        {wc && ` · ${Number(wc.hours_worked).toFixed(1)}h`}
                      </p>
                    </div>
                    <MobileStatusBadge status={b.status} />
                  </div>

                  <PaymentHistoryCard paymentRecord={pr} defaultExpanded={isDisputed} />

                  <div className="flex flex-wrap gap-2">
                    {isDisputed && pr && (
                      <button
                        type="button"
                        onClick={() => openResolveModal(b, pr)}
                        className="flex-1 flex items-center justify-center gap-1 rounded-xl bg-rose-600 py-2.5 px-3 text-xs font-bold text-white"
                      >
                        <ShieldAlert className="h-4 w-4" />
                        <span>{t('mobile:shifts.resolveDispute', 'Resolve Dispute')}</span>
                      </button>
                    )}

                    {canAddInstallment && pr && (
                      <button
                        type="button"
                        onClick={() => openInstallmentModal(b, pr)}
                        className="flex-1 flex items-center justify-center gap-1 rounded-xl bg-indigo-900 py-2.5 px-3 text-xs font-bold text-white"
                      >
                        <PlusCircle className="h-4 w-4" />
                        <span>{t('mobile:shifts.addInstallment', 'Add Installment')}</span>
                      </button>
                    )}

                    {item.can_rate && item.application_id && (
                      <button
                        type="button"
                        onClick={() =>
                          setRateTarget({
                            applicationId: item.application_id!,
                            userName: item.counterpart_name || 'Worker',
                          })
                        }
                        className="flex items-center justify-center gap-1 rounded-xl bg-amber-50 border border-amber-200 py-2.5 px-3 text-xs font-bold text-amber-800"
                      >
                        <Star className="h-4 w-4 fill-amber-500 text-amber-500" />
                        <span>{t('mobile:shifts.rateWorker', 'Rate Worker')}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="flex items-center gap-1 rounded-xl bg-white border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-40"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {t('mobile:common.prev', 'Prev')}
                </button>
                <span className="text-xs font-semibold text-slate-600">
                  {page} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="flex items-center gap-1 rounded-xl bg-white border border-slate-200 px-3 py-2 text-xs font-bold text-slate-700 disabled:opacity-40"
                >
                  {t('mobile:common.next', 'Next')}
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mobile-card p-8 text-center space-y-2">
            <Briefcase className="h-10 w-10 text-slate-300 mx-auto" />
            <h3 className="font-bold text-sm text-slate-900">
              {t('mobile:shifts.noHistory', 'No completed work history yet')}
            </h3>
            <p className="text-xs text-slate-500">
              {t('mobile:shifts.noHistoryDesc', 'Completed shifts and offline payment records appear here.')}
            </p>
          </div>
        )
      )}

      {/* Complete Shift & Record Payment Modal */}
      {completeTarget && (
        <div className="mobile-modal-overlay" role="dialog" aria-modal="true">
          <div className="mobile-modal-sheet">
            <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-3 border-b border-slate-100 flex-shrink-0">
              <h3 className="text-base font-extrabold text-slate-900 break-words leading-snug">
                {t('mobile:shifts.completeAndPay', 'Complete & Record Payment')}
              </h3>
              <button
                type="button"
                onClick={() => setCompleteTarget(null)}
                className="mobile-touch-target -mr-2 rounded-full text-slate-500 hover:bg-slate-100 flex-shrink-0"
                aria-label={t('common.close', 'Close')}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleCompleteSubmit} className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5 text-xs">
                {completeError && (
                  <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800">
                    <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0 mt-0.5" />
                    <span className="break-words">{completeError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 break-words">
                      {t('mobile:shifts.actualStart', 'Actual Start')} *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={actualStart}
                      onChange={(e) => handleActualStartChange(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-2.5 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 break-words">
                      {t('mobile:shifts.actualEnd', 'Actual End')} *
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={actualEnd}
                      onChange={(e) => handleActualEndChange(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-2.5 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.hoursWorked', 'Hours Worked')} *
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    min="0.25"
                    max="24"
                    required
                    value={hoursWorked}
                    onChange={(e) => {
                      setHoursWorked(e.target.value);
                      setCompleteError('');
                    }}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    {t('payments.hoursHelp', '15 min buffer permitted over duration')}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5 items-end">
                  <div className="flex flex-col justify-end h-full">
                    <label className="block font-bold text-slate-700 mb-1 break-words leading-snug">
                      {t('mobile:shifts.agreedAmount', 'Agreed Wage (₹)')}
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={agreedAmount}
                      onChange={(e) => {
                        setAgreedAmount(e.target.value);
                        setCompleteError('');
                      }}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col justify-end h-full">
                    <label className="block font-bold text-slate-700 mb-1 break-words leading-snug">
                      {t('mobile:shifts.amountPaid', 'Amount Paid Now (₹)')} *
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={amountPaid}
                      onChange={(e) => {
                        setAmountPaid(e.target.value);
                        setCompleteError('');
                      }}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2.5 items-end">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {t('mobile:shifts.paymentMethod', 'Payment Mode')}
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-2.5 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    >
                      {PAYMENT_METHODS.map((pm) => (
                        <option key={pm} value={pm}>{pm}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {t('mobile:shifts.paymentDate', 'Payment Date')}
                    </label>
                    <input
                      type="datetime-local"
                      required
                      value={paymentDate}
                      onChange={(e) => {
                        setPaymentDate(e.target.value);
                        setCompleteError('');
                      }}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 px-2.5 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.paymentRef', 'UPI / Reference ID')}
                  </label>
                  <input
                    type="text"
                    value={paymentReference}
                    onChange={(e) => setPaymentReference(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.completionNotes', 'Notes')}
                  </label>
                  <input
                    type="text"
                    value={completionNotes}
                    onChange={(e) => setCompletionNotes(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 px-3 py-2 bg-white focus:border-indigo-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="mobile-sticky-footer">
                <button
                  type="submit"
                  disabled={completeMutation.isPending}
                  className="w-full mobile-touch-target rounded-xl bg-emerald-600 py-3 font-bold text-white text-sm shadow-sm active:scale-[0.99] disabled:opacity-60"
                >
                  {completeMutation.isPending ? t('mobile:common.saving', 'Saving...') : t('mobile:shifts.completeAndPay', 'Complete & Record Payment')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Installment Modal */}
      {installmentTarget && (
        <div className="mobile-modal-overlay" role="dialog" aria-modal="true">
          <div className="mobile-modal-sheet">
            <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-3 border-b border-slate-100 flex-shrink-0">
              <h3 className="text-base font-extrabold text-slate-900">
                {t('mobile:shifts.addInstallment', 'Add Installment')}
              </h3>
              <button
                type="button"
                onClick={() => setInstallmentTarget(null)}
                className="mobile-touch-target -mr-2 rounded-full text-slate-500 hover:bg-slate-100"
                aria-label={t('common.close', 'Close')}
              >
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const amt = parseFloat(installmentAmount);
                if (Number.isNaN(amt) || amt <= 0) {
                  setInstallmentError(t('payments.errors.installmentMustBePositive', 'Installment amount must be greater than zero'));
                  return;
                }
                setInstallmentError('');
                installmentMutation.mutate(installmentTarget.booking.id);
              }}
              className="flex-1 flex flex-col min-h-0"
            >
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 text-xs">
                {installmentError && (
                  <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800">
                    <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0 mt-0.5" />
                    <span className="break-words">{installmentError}</span>
                  </div>
                )}
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.installmentAmount', 'Installment Amount (₹)')} *
                  </label>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    required
                    value={installmentAmount}
                    onChange={(e) => {
                      setInstallmentAmount(e.target.value);
                      setInstallmentError('');
                    }}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 p-2.5 bg-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {t('mobile:shifts.paymentMethod', 'Payment Mode')}
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 p-2.5 bg-white"
                    >
                      {PAYMENT_METHODS.map((pm) => (
                        <option key={pm} value={pm}>{pm}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {t('mobile:shifts.paymentRef', 'UPI / Ref ID')}
                    </label>
                    <input
                      type="text"
                      value={paymentReference}
                      onChange={(e) => setPaymentReference(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-200 p-2.5 bg-white"
                    />
                  </div>
                </div>
              </div>
              <div className="mobile-sticky-footer">
                <button
                  type="submit"
                  disabled={installmentMutation.isPending}
                  className="w-full mobile-touch-target rounded-xl bg-indigo-900 py-3 font-bold text-white"
                >
                  {installmentMutation.isPending ? t('mobile:common.saving', 'Saving...') : t('mobile:shifts.addInstallment', 'Add Installment')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Resolve Dispute Modal */}
      {disputeTarget && (
        <div className="mobile-modal-overlay" role="dialog" aria-modal="true">
          <div className="mobile-modal-sheet">
            <div className="flex items-center justify-between gap-2 px-5 pt-4 pb-3 border-b border-slate-100 flex-shrink-0">
              <h3 className="text-base font-extrabold text-slate-900">
                {t('mobile:shifts.resolveDispute', 'Correct & Resolve Dispute')}
              </h3>
              <button
                type="button"
                onClick={() => setDisputeTarget(null)}
                className="mobile-touch-target -mr-2 rounded-full text-slate-500 hover:bg-slate-100"
                aria-label={t('common.close', 'Close')}
              >
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const amt = parseFloat(correctedAmountPaid);
                if (Number.isNaN(amt) || amt < 0) {
                  setDisputeError(t('payments.errors.invalidPaid', 'Amount paid must be zero or positive'));
                  return;
                }
                if (!correctionNote.trim()) {
                  setDisputeError(t('payments.errors.correctionNoteRequired', 'A resolution note explaining the correction is required'));
                  return;
                }
                setDisputeError('');
                resolveDisputeMutation.mutate(disputeTarget.booking.id);
              }}
              className="flex-1 flex flex-col min-h-0"
            >
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3 text-xs">
                {disputeTarget.payment.dispute_reason && (
                  <div className="rounded-xl bg-red-50 p-3 text-xs text-red-700 border border-red-200">
                    <AlertCircle className="h-4 w-4 inline mr-1" />
                    {disputeTarget.payment.dispute_reason}
                  </div>
                )}
                {disputeError && (
                  <div className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800">
                    <AlertCircle className="h-4 w-4 text-red-600 flex-shrink-0 mt-0.5" />
                    <span className="break-words">{disputeError}</span>
                  </div>
                )}
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.amountPaid', 'Amount Paid Now (₹)')} *
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={correctedAmountPaid}
                    onChange={(e) => {
                      setCorrectedAmountPaid(e.target.value);
                      setDisputeError('');
                    }}
                    className="w-full min-h-[42px] rounded-xl border border-slate-200 p-2.5 bg-white"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    {t('mobile:shifts.correctionNote', 'Correction Note')} *
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={correctionNote}
                    onChange={(e) => {
                      setCorrectionNote(e.target.value);
                      setDisputeError('');
                    }}
                    placeholder={t('mobile:shifts.correctionPlaceholder', 'Describe adjustment made...')}
                    className="w-full rounded-xl border border-slate-200 p-2.5 bg-white"
                  />
                </div>
              </div>
              <div className="mobile-sticky-footer">
                <button
                  type="submit"
                  disabled={resolveDisputeMutation.isPending}
                  className="w-full mobile-touch-target rounded-xl bg-rose-600 py-3 font-bold text-white"
                >
                  {resolveDisputeMutation.isPending ? t('mobile:common.saving', 'Saving...') : t('mobile:shifts.resolveDispute', 'Correct & Resolve Dispute')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {rateTarget && (
        <MobileRateModal
          isOpen={!!rateTarget}
          onClose={() => setRateTarget(null)}
          applicationId={rateTarget.applicationId}
          userName={rateTarget.userName}
          onSuccess={() => void refreshAll()}
        />
      )}
      </div>
    </div>
  );
};

export default MobileEmployerShiftBookingsPage;
