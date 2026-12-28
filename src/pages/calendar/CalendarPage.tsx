import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/AuthProvider';
import { useClinic } from '../../clinic/ClinicProvider';
import { Alert, Button, Card, FullPageLoader } from '../../components/ui';
import { errorMessage, isExpiredSessionError } from '../../lib/errors';
import { getSupabase } from '../../lib/supabase';
import { canManageClinic } from '../../lib/permissions';
import {
  appointmentStatusLabel,
  dentistColor,
  formatLongDate,
  formatTime,
  formatTimeRange,
  localDateString,
  safeClinicTimeZone,
  startOfWeek,
  zonedDateTimeToIso,
  type Appointment,
  type AppointmentStatus,
  type BookablePatient,
  type CalendarDentist,
  type DentistColor,
} from '../../lib/appointments';
import AppointmentDialog from './AppointmentDialog';

const HOUR_HEIGHT = 84; // keep in sync with .time-grid-col half-hour background CSS

interface RawAppointment {
  id: string;
  clinic_id: string;
  patient_id: string;
  dentist_id: string;
  starts_at: string;
  ends_at: string;
  appointment_type: string;
  notes: string | null;
  status: AppointmentStatus;
  conflict_override: boolean;
  conflict_override_by: string | null;
  conflict_override_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_by: string | null;
  updated_at: string;
}

interface DialogState {
  mode: 'create' | 'edit';
  initial?: Appointment;
  initialDate?: string;
  initialTime?: string;
  initialDentistId?: string | null;
}

type CalendarView = 'day' | 'week' | 'month';

/* ----------------------------- date helpers ------------------------------ */

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function addDays(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function shiftMonth(dateStr: string, months: number, dayOfMonth?: number): string {
  const [y, m] = dateStr.split('-').map(Number);
  const targetDay = dayOfMonth ?? Number(dateStr.slice(8, 10));
  const firstOfTarget = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate();
  const clampedDay = Math.min(targetDay, lastDay);
  return `${firstOfTarget.getUTCFullYear()}-${pad2(firstOfTarget.getUTCMonth() + 1)}-${pad2(clampedDay)}`;
}

function buildMonthMatrix(dateStr: string): string[] {
  const [y, m] = dateStr.split('-').map(Number);
  const first = `${y}-${pad2(m)}-01`;
  const gridStart = startOfWeek(first, 1);
  return Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
}

function dateLabelParts(dateStr: string): { weekday: string; day: string; month: string; weekdayShort: string } {
  const date = new Date(`${dateStr}T12:00:00Z`);
  return {
    weekday: date.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
    weekdayShort: date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
    day: String(date.getUTCDate()),
    month: date.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }),
  };
}

function formatMonthLabel(dateStr: string): string {
  const date = new Date(`${dateStr}T12:00:00Z`);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function dayBoundsMs(dateStr: string, tz: string): { startMs: number; endMs: number } {
  return {
    startMs: new Date(zonedIso(dateStr, '00:00', tz)).getTime(),
    endMs: new Date(zonedIso(addDays(dateStr, 1), '00:00', tz)).getTime(),
  };
}

function hourLabel(hour: number): string {
  if (hour === 0) return '12 AM';
  if (hour === 12) return '12 PM';
  return hour < 12 ? `${hour} AM` : `${hour - 12} PM`;
}

function minutesToTime(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMinutes));
  return `${pad2(Math.floor(clamped / 60))}:${pad2(clamped % 60)}`;
}

/* --------------------------- appointment layout --------------------------- */

interface PositionedAppointment {
  appointment: Appointment;
  top: number;
  height: number;
  column: number;
  columns: number;
}

function layoutAppointments(appointments: Appointment[]): PositionedAppointment[] {
  const items = appointments
    .map((appointment) => ({
      appointment,
      startMs: new Date(appointment.starts_at).getTime(),
      endMs: new Date(appointment.ends_at).getTime(),
    }))
    .filter((item) => Number.isFinite(item.startMs) && Number.isFinite(item.endMs) && item.endMs > item.startMs)
    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs || a.appointment.id.localeCompare(b.appointment.id));

  const result: PositionedAppointment[] = [];
  const cluster: typeof items = [];
  let clusterEnd = 0;

  const flush = () => {
    if (cluster.length === 0) return;
    const colEnds: number[] = [];
    const assignments: Array<{ item: (typeof items)[number]; col: number }> = [];
    for (const item of cluster) {
      let col = colEnds.findIndex((end) => end <= item.startMs);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(item.endMs);
      } else {
        colEnds[col] = item.endMs;
      }
      assignments.push({ item, col });
    }
    const totalCols = Math.max(1, colEnds.length);
    for (const { item, col } of assignments) {
      result.push({
        appointment: item.appointment,
        top: item.startMs,
        height: item.endMs - item.startMs,
        column: col,
        columns: totalCols,
      });
    }
    cluster.length = 0;
    clusterEnd = 0;
  };

  for (const item of items) {
    if (cluster.length > 0 && item.startMs >= clusterEnd) flush();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMs);
  }
  flush();
  return result;
}

function appointmentIntersects(
  appointment: Appointment,
  startMs: number,
  endMs: number,
): boolean {
  return new Date(appointment.starts_at).getTime() < endMs && new Date(appointment.ends_at).getTime() > startMs;
}

function zonedIso(dateStr: string, timeStr: string, tz: string): string {
  return zonedDateTimeToIso(dateStr, timeStr, tz);
}

/* ------------------------------- subviews -------------------------------- */

interface TimeColumn {
  key: string;
  date: string;
  dentist?: CalendarDentist;
}

interface TimeGridProps {
  columns: TimeColumn[];
  appointments: Appointment[];
  timezone: string;
  startHour: number;
  endHour: number;
  variant: 'day' | 'week';
  dentists: CalendarDentist[];
  onSlotClick: (args: { date: string; time: string; dentistId: string | null }) => void;
  onAppointmentClick: (appointment: Appointment) => void;
}

function TimeGrid({
  columns,
  appointments,
  timezone,
  startHour,
  endHour,
  variant,
  dentists,
  onSlotClick,
  onAppointmentClick,
}: TimeGridProps) {
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const totalMinutes = (endHour - startHour) * 60;
  const totalHeight = hours.length * HOUR_HEIGHT;
  const minColumnWidth = variant === 'week' ? 160 : 190;
  const gridStyle = {
    gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))`,
    minWidth: `${columns.length * minColumnWidth}px`,
  };

  const renders = columns.map((column) => {
    const bounds = dayBoundsMs(column.date, timezone);
    const dayAppointments = appointments.filter(
      (appointment) =>
        (!column.dentist || appointment.dentist_id === column.dentist.id) &&
        appointmentIntersects(appointment, bounds.startMs, bounds.endMs),
    );
    const positioned = layoutAppointments(dayAppointments).map((item) => {
      const clampedStart = Math.max(item.top, bounds.startMs);
      const clampedEnd = Math.min(item.top + item.height, bounds.endMs);
      const startMinutes = (clampedStart - bounds.startMs) / 60000;
      const durationMinutes = Math.max(15, (clampedEnd - clampedStart) / 60000);
      const startOffset = startMinutes - startHour * 60;
      return {
        appointment: item.appointment,
        column: item.column,
        columns: item.columns,
        top: (startOffset / 60) * HOUR_HEIGHT,
        height: (durationMinutes / 60) * HOUR_HEIGHT,
      };
    });
    return { column, positioned };
  });

  return (
    <div className={`time-grid time-grid--${variant}`}>
      <div className="time-grid-head">
        <div className="time-grid-corner" aria-hidden="true" />
        <div className="time-grid-head-cols" style={gridStyle}>
          {columns.map((column) => {
            const parts = dateLabelParts(column.date);
            const color = column.dentist ? dentistColor(column.dentist.id, dentists) : null;
            return (
              <div className="time-grid-head-cell" key={column.key}>
                {column.dentist ? (
                  <>
                    <span className="dentist-dot" style={{ background: color?.solid }} aria-hidden="true" />
                    <div>
                      <div className="time-grid-head-title">{column.dentist.full_name}</div>
                      <div className="time-grid-head-sub">
                        {column.dentist.specialization || 'Dentist'}
                        {!column.dentist.active ? ' · inactive' : ''}
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="time-grid-head-title">{parts.weekdayShort}</div>
                    <div className="time-grid-head-sub">{parts.day} {parts.month}</div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="time-grid-body">
        <div className="time-axis" aria-hidden="true">
          {hours.map((hour) => (
            <div className="time-axis-slot" key={hour} style={{ height: HOUR_HEIGHT }}>
              <span>{hourLabel(hour)}</span>
            </div>
          ))}
        </div>
        <div
          className="time-grid-cols"
          style={gridStyle}
        >
          {renders.map(({ column, positioned }) => (
            <div
              className="time-grid-col"
              key={column.key}
              style={{ height: totalHeight }}
              role="presentation"
              title="Click an empty slot to book an appointment"
              onClick={(event) => {
                if (!column.dentist) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const offsetY = event.clientY - rect.top;
                const rawMinutes = startHour * 60 + (offsetY / rect.height) * totalMinutes;
                const snapped = Math.max(startHour * 60, Math.floor(rawMinutes / 30) * 30);
                onSlotClick({ date: column.date, time: minutesToTime(snapped), dentistId: column.dentist?.id ?? null });
              }}
            >
              {positioned.map((item) => {
                const appointment = item.appointment;
                const color: DentistColor = dentistColor(appointment.dentist_id, dentists);
                const widthPercent = 100 / item.columns;
                const eventHeight = Math.max(20, item.height - 2);
                const isCompact = eventHeight < 34;
                const isRoomy = eventHeight >= 56;
                return (
                  <button
                    type="button"
                    key={appointment.id}
                    className={`calendar-event calendar-event--${appointment.status}${isCompact ? ' calendar-event--compact' : ''}${isRoomy ? ' calendar-event--roomy' : ''}`}
                    style={{
                      top: item.top + 1,
                      height: eventHeight,
                      left: `calc(${item.column * widthPercent}% + 3px)`,
                      width: `calc(${widthPercent}% - 6px)`,
                      background: color.bg,
                      borderLeft: `3px solid ${color.solid}`,
                      color: color.fg,
                    }}
                    title={`${appointment.patient_name} · ${appointment.dentist_name} · ${formatTimeRange(appointment.starts_at, appointment.ends_at, timezone)} · ${appointmentStatusLabel(appointment.status)}${appointment.conflict_override ? ' · Conflict override' : ''}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onAppointmentClick(appointment);
                    }}
                  >
                    <span className="calendar-event-title">{appointment.patient_name}</span>
                    <span className="calendar-event-time">
                      {formatTime(appointment.starts_at, timezone)}
                      {item.height >= 40 ? ` – ${formatTime(appointment.ends_at, timezone)}` : ''}
                    </span>
                    {appointment.conflict_override ? (
                      <span className="calendar-event-flag" aria-label="Conflict override">override</span>
                    ) : null}
                    {appointment.status !== 'scheduled' ? (
                      <span className="calendar-event-status">{appointmentStatusLabel(appointment.status)}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

interface MonthGridProps {
  anchorDate: string;
  days: string[];
  appointments: Appointment[];
  timezone: string;
  dentists: CalendarDentist[];
  onOpenDay: (date: string) => void;
  onAppointmentClick: (appointment: Appointment) => void;
}

function MonthGrid({
  anchorDate,
  days,
  appointments,
  timezone,
  dentists,
  onOpenDay,
  onAppointmentClick,
}: MonthGridProps) {
  const anchorMonth = anchorDate.slice(0, 7);
  const weekdayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  return (
    <div className="month-grid">
      {weekdayLabels.map((label) => (
        <div className="month-grid-weekday" key={label}>{label}</div>
      ))}
      {days.map((day) => {
        const bounds = dayBoundsMs(day, timezone);
        const parts = dateLabelParts(day);
        const dayAppointments = appointments
          .filter((appointment) => appointmentIntersects(appointment, bounds.startMs, bounds.endMs))
          .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
        const shown = dayAppointments.slice(0, 3);
        const hiddenCount = dayAppointments.length - shown.length;
        const outside = day.slice(0, 7) !== anchorMonth;
        return (
          <div
            className={`month-cell${outside ? ' month-cell--outside' : ''}`}
            key={day}
            role="presentation"
            onClick={() => onOpenDay(day)}
            title="Click to open the day view"
          >
            <div className="month-cell-head">
              <span className="month-cell-daynum">{parts.day}</span>
              {dayAppointments.length > 0 ? (
                <span className="month-cell-count">{dayAppointments.length} appt{dayAppointments.length === 1 ? '' : 's'}</span>
              ) : null}
            </div>
            <div className="month-cell-events">
              {shown.map((appointment) => {
                const color = dentistColor(appointment.dentist_id, dentists);
                return (
                  <button
                    type="button"
                    key={appointment.id}
                    className={`month-event month-event--${appointment.status}`}
                    style={{ background: color.bg, borderLeft: `3px solid ${color.solid}`, color: color.fg }}
                    title={`${appointment.patient_name} · ${appointment.dentist_name} · ${formatTimeRange(appointment.starts_at, appointment.ends_at, timezone)} · ${appointmentStatusLabel(appointment.status)}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onAppointmentClick(appointment);
                    }}
                  >
                    <span className="month-event-time">{formatTime(appointment.starts_at, timezone)}</span>
                    <span className="month-event-title">{appointment.patient_name}</span>
                  </button>
                );
              })}
              {hiddenCount > 0 ? (
                <button
                  type="button"
                  className="month-more"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenDay(day);
                  }}
                >
                  +{hiddenCount} more
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------ main page -------------------------------- */

export function CalendarPage() {
  const { clinic, role } = useClinic();
  const clinicId = clinic?.id ?? null;
  const { expireSession } = useAuth();
  const timezone = safeClinicTimeZone(clinic?.timezone);
  const [view, setView] = useState<CalendarView>('week');
  const [anchorDate, setAnchorDate] = useState<string>(() => localDateString(new Date().toISOString(), timezone));

  const [dentists, setDentists] = useState<CalendarDentist[]>([]);
  const [patients, setPatients] = useState<BookablePatient[]>([]);
  const [referenceLoading, setReferenceLoading] = useState(true);
  const [referenceError, setReferenceError] = useState<string | null>(null);

  const [rawAppointments, setRawAppointments] = useState<RawAppointment[]>([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);
  const [appointmentsError, setAppointmentsError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const [focusDentistId, setFocusDentistId] = useState<string | null>(null);
  const [combinedIds, setCombinedIds] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);

  const fetchSeq = useRef(0);

  // Load dentists and patients for the active clinic.
  useEffect(() => {
    if (!clinicId) return;
    let cancelled = false;
    setReferenceLoading(true);
    setReferenceError(null);
    (async () => {
      try {
        const supabase = getSupabase();
        const [dentistResult, patientResult] = await Promise.all([
          supabase
            .from('dentists')
            .select('id, full_name, specialization, archived_at')
            .eq('clinic_id', clinicId)
            .order('full_name', { ascending: true }),
          supabase
            .from('patients')
            .select('id, patient_code, full_name, phone, archived_at')
            .eq('clinic_id', clinicId)
            .order('full_name', { ascending: true }),
        ]);
        if (cancelled) return;
        if (dentistResult.error) {
          if (isExpiredSessionError(dentistResult.error)) {
            await expireSession();
            return;
          }
          setReferenceError(errorMessage(dentistResult.error));
          return;
        }
        if (patientResult.error) {
          if (isExpiredSessionError(patientResult.error)) {
            await expireSession();
            return;
          }
          setReferenceError(errorMessage(patientResult.error));
          return;
        }
        const dentistRows = (dentistResult.data ?? []) as Array<{
          id: string;
          full_name: string;
          specialization: string | null;
          archived_at: string | null;
        }>;
        setDentists(
          dentistRows.map((dentist) => ({
            id: dentist.id,
            full_name: dentist.full_name,
            specialization: dentist.specialization,
            active: dentist.archived_at === null,
          })),
        );
        setPatients((patientResult.data ?? []) as BookablePatient[]);
      } catch (err) {
        if (!cancelled) setReferenceError(errorMessage(err));
      } finally {
        if (!cancelled) setReferenceLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clinicId, expireSession]);

  const visibleDates = useMemo<string[]>(() => {
    if (view === 'day') return [anchorDate];
    if (view === 'week') {
      const start = startOfWeek(anchorDate, 1);
      return Array.from({ length: 7 }, (_, i) => addDays(start, i));
    }
    return buildMonthMatrix(anchorDate);
  }, [view, anchorDate]);

  const rangeStartMs = useMemo(
    () => new Date(zonedIso(visibleDates[0], '00:00', timezone)).getTime(),
    [visibleDates, timezone],
  );
  const rangeEndMs = useMemo(
    () => new Date(zonedIso(addDays(visibleDates[visibleDates.length - 1], 1), '00:00', timezone)).getTime(),
    [visibleDates, timezone],
  );
  const rangeStartIso = useMemo(() => new Date(rangeStartMs).toISOString(), [rangeStartMs]);
  const rangeEndIso = useMemo(() => new Date(rangeEndMs).toISOString(), [rangeEndMs]);

  // Load appointments for the visible range.
  useEffect(() => {
    if (!clinicId) return;
    let cancelled = false;
    const seq = ++fetchSeq.current;
    setAppointmentsLoading(true);
    setAppointmentsError(null);
    (async () => {
      try {
        const supabase = getSupabase();
        const { data, error } = await supabase
          .from('appointments')
          .select(
            'id, clinic_id, patient_id, dentist_id, starts_at, ends_at, appointment_type, notes, status, conflict_override, conflict_override_by, conflict_override_at, created_by, created_at, updated_by, updated_at',
          )
          .eq('clinic_id', clinicId)
          .lt('starts_at', rangeEndIso)
          .gt('ends_at', rangeStartIso)
          .order('starts_at', { ascending: true });
        if (cancelled || seq !== fetchSeq.current) return;
        if (error) {
          if (isExpiredSessionError(error)) {
            await expireSession();
            return;
          }
          setAppointmentsError(errorMessage(error));
          setRawAppointments([]);
          return;
        }
        setRawAppointments((data ?? []) as RawAppointment[]);
      } catch (err) {
        if (!cancelled) setAppointmentsError(errorMessage(err));
      } finally {
        if (!cancelled) setAppointmentsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clinicId, rangeStartIso, rangeEndIso, refreshKey, expireSession]);

  const dentistById = useMemo(() => new Map(dentists.map((d) => [d.id, d])), [dentists]);
  const patientById = useMemo(() => new Map(patients.map((p) => [p.id, p])), [patients]);

  const appointments = useMemo<Appointment[]>(
    () =>
      rawAppointments.map((row) => {
        const patient = patientById.get(row.patient_id);
        const dentist = dentistById.get(row.dentist_id);
        return {
          ...row,
          patient_name: patient?.full_name ?? 'Unknown patient',
          patient_code: patient?.patient_code ?? '—',
          patient_phone: patient?.phone ?? null,
          dentist_name: dentist?.full_name ?? 'Dentist',
          conflict_override_by_name: null,
        };
      }),
    [rawAppointments, patientById, dentistById],
  );

  // Ensure a focused dentist still exists (e.g. clinic switched or list reloaded).
  useEffect(() => {
    if (focusDentistId && !referenceLoading && dentists.length > 0 && !dentistById.has(focusDentistId)) {
      setFocusDentistId(null);
    }
  }, [focusDentistId, dentists, dentistById, referenceLoading]);

  const activeDentistIds = useMemo(() => dentists.filter((d) => d.active).map((d) => d.id), [dentists]);

  const effectiveCombinedIds = useMemo(() => {
    if (combinedIds === null) return activeDentistIds;
    const existing = combinedIds.filter((id) => dentistById.has(id));
    return existing.length > 0 || dentists.length === 0 ? existing : activeDentistIds;
  }, [combinedIds, activeDentistIds, dentistById, dentists.length]);

  const selectedDentistIds = useMemo(
    () => (focusDentistId ? [focusDentistId] : effectiveCombinedIds),
    [focusDentistId, effectiveCombinedIds],
  );
  const selectedSet = useMemo(() => new Set(selectedDentistIds), [selectedDentistIds]);

  const visibleAppointments = useMemo(
    () => appointments.filter((appointment) => selectedSet.has(appointment.dentist_id)),
    [appointments, selectedSet],
  );

  const visibleDentistColumns = useMemo(
    () => (focusDentistId ? dentists.filter((d) => d.id === focusDentistId) : selectedDentistIds.map((id) => dentistById.get(id)).filter((d): d is CalendarDentist => Boolean(d))),
    [focusDentistId, dentists, selectedDentistIds, dentistById],
  );

  const gridDates = view === 'week' ? visibleDates : view === 'day' ? [anchorDate] : [];

  const hourBounds = useMemo(() => {
    // Keep a full working-day grid even when a week has few or no appointments,
    // and only expand it when an appointment falls outside 8 AM–8 PM.
    let startHour = 8;
    let endHour = 20;
    for (const date of gridDates) {
      const bounds = dayBoundsMs(date, timezone);
      for (const appointment of visibleAppointments) {
        const start = new Date(appointment.starts_at).getTime();
        const end = new Date(appointment.ends_at).getTime();
        if (!(end > bounds.startMs && start < bounds.endMs)) continue;
        const startMin = (Math.max(start, bounds.startMs) - bounds.startMs) / 60000;
        const endMin = (Math.min(end, bounds.endMs) - bounds.startMs) / 60000;
        startHour = Math.min(startHour, Math.floor(startMin / 60));
        endHour = Math.max(endHour, Math.ceil(endMin / 60));
      }
    }
    const clampedStartHour = Math.max(0, Math.min(23, startHour));
    const clampedEndHour = Math.min(24, Math.max(clampedStartHour + 1, endHour));
    return { startHour: clampedStartHour, endHour: clampedEndHour };
  }, [gridDates, visibleAppointments, timezone]);

  const timeColumns = useMemo<TimeColumn[]>(() => {
    if (view === 'day') {
      return visibleDentistColumns.map((dentist) => ({
        key: `day-${anchorDate}-${dentist.id}`,
        date: anchorDate,
        dentist,
      }));
    }
    if (view === 'week') {
      return visibleDates.map((date) => ({
        key: `week-${date}`,
        date,
      }));
    }
    return [];
  }, [view, anchorDate, visibleDentistColumns, visibleDates]);

  const goStep = useCallback(
    (direction: number) => {
      setAnchorDate((current) => {
        if (view === 'day') return addDays(current, direction);
        if (view === 'week') return addDays(current, direction * 7);
        return shiftMonth(current, direction, direction > 0 ? 1 : undefined);
      });
    },
    [view],
  );

  const goToday = useCallback(() => {
    setAnchorDate(localDateString(new Date().toISOString(), timezone));
  }, [timezone]);

  const title = useMemo(() => {
    if (view === 'day') return formatLongDate(anchorDate);
    if (view === 'week') {
      const start = startOfWeek(anchorDate, 1);
      return `${formatLongDate(start)} – ${formatLongDate(addDays(start, 6))}`;
    }
    return formatMonthLabel(anchorDate);
  }, [view, anchorDate]);

  const selectedLegend = useMemo(
    () =>
      selectedDentistIds
        .map((id) => dentistById.get(id))
        .filter((d): d is CalendarDentist => Boolean(d)),
    [selectedDentistIds, dentistById],
  );

  const toggleCombinedDentist = (dentistId: string) => {
    setCombinedIds((prev) => {
      const base = prev === null ? activeDentistIds : prev;
      if (base.includes(dentistId)) {
        const next = base.filter((id) => id !== dentistId);
        return next.length === 0 ? [] : next;
      }
      return [...base, dentistId];
    });
  };

  const selectAllActive = () => setCombinedIds([...activeDentistIds]);

  const openCreate = () => {
    if (activeDentistIds.length === 0) return;
    setDialog({
      mode: 'create',
      initialDate: anchorDate,
      initialTime: '09:00',
      initialDentistId: focusDentistId ?? (effectiveCombinedIds.length === 1 ? effectiveCombinedIds[0] : null),
      initial: undefined,
    });
  };

  const openEdit = (appointment: Appointment) => {
    setDialog({ mode: 'edit', initial: appointment });
  };

  const defaultCreateDentistId = focusDentistId ?? (effectiveCombinedIds.length === 1 ? effectiveCombinedIds[0] : null);

  if (!clinicId) {
    return (
      <Card>
        <div className="empty-state">
          <h2>No clinic selected</h2>
          <p>Select a clinic from the top bar to view its calendar.</p>
        </div>
      </Card>
    );
  }

  const hasDentists = dentists.length > 0;
  const hasActiveDentists = activeDentistIds.length > 0;

  return (
    <div className="calendar-page">
      <div className="page-header">
        <div>
          <h1>Calendar</h1>
          <p>Scheduling and appointments for your clinic · Times shown in {timezone}</p>
        </div>
        <div className="page-header-actions">
          <Button
            onClick={openCreate}
            disabled={!hasActiveDentists}
            title={!hasActiveDentists ? 'Add or activate a dentist in Settings before booking' : undefined}
          >
            + New appointment
          </Button>
        </div>
      </div>

      {referenceError ? (
        <Alert tone="error" onDismiss={() => setReferenceError(null)}>
          {referenceError}
        </Alert>
      ) : null}

      {referenceLoading ? (
        <Card>
          <div className="card-body">
            <FullPageLoader label="Loading dentists…" />
          </div>
        </Card>
      ) : !hasDentists ? (
        <Card>
          <div className="empty-state">
            <h2>No dentists in this clinic yet</h2>
            <p>
              Dentists are assigned to the clinic in Settings. Add a dentist before booking appointments.
            </p>
            {role && canManageClinic(role) ? (
              <Link className="btn btn-primary" to="/settings">Open Settings → Dentists</Link>
            ) : (
              <p className="muted small">Ask a clinic administrator to add and activate dentists in Settings.</p>
            )}
          </div>
        </Card>
      ) : (
        <Card>
          <div className="calendar-toolbar">
            <div className="calendar-nav">
              <Button variant="secondary" size="sm" onClick={() => goStep(-1)} aria-label="Previous period">‹</Button>
              <Button variant="secondary" size="sm" onClick={goToday}>Today</Button>
              <Button variant="secondary" size="sm" onClick={() => goStep(1)} aria-label="Next period">›</Button>
              <input
                type="date"
                className="input calendar-date-input"
                aria-label="Jump to date"
                value={anchorDate}
                onChange={(event) => {
                  if (event.target.value) setAnchorDate(event.target.value);
                }}
              />
            </div>
            <div className="calendar-title" aria-live="polite">{title}</div>
            <div className="calendar-view-switch" role="group" aria-label="Calendar view">
              {(['day', 'week', 'month'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  className={`seg-btn${view === option ? ' active' : ''}`}
                  aria-pressed={view === option}
                  onClick={() => {
                    if (option === 'month') {
                      setAnchorDate((current) => shiftMonth(current, 0, 1));
                    }
                    setView(option);
                  }}
                >
                  {option[0].toUpperCase() + option.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="calendar-filters">
            <div className="calendar-focus">
              <label htmlFor="calendar-dentist-focus" className="field-label">Dentist</label>
              <select
                id="calendar-dentist-focus"
                className="select calendar-focus-select"
                value={focusDentistId ?? '__combined__'}
                onChange={(event) => {
                  const value = event.target.value;
                  setFocusDentistId(value === '__combined__' ? null : value);
                }}
              >
                <option value="__combined__">Combined view (selected dentists)</option>
                {dentists.map((dentist) => (
                  <option key={dentist.id} value={dentist.id}>
                    {dentist.full_name}{dentist.specialization ? ` — ${dentist.specialization}` : ''}{!dentist.active ? ' (inactive)' : ''}
                  </option>
                ))}
              </select>
            </div>

            {focusDentistId === null ? (
              <div className="dentist-chips" role="group" aria-label="Dentists included in combined view">
                {dentists.map((dentist) => {
                  const selected = selectedSet.has(dentist.id);
                  const color = dentistColor(dentist.id, dentists);
                  return (
                    <button
                      key={dentist.id}
                      type="button"
                      className={`dentist-chip${selected ? ' selected' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleCombinedDentist(dentist.id)}
                      style={selected ? { borderColor: color.solid, background: color.bg, color: color.fg } : undefined}
                    >
                      <span className="dentist-dot" style={{ background: color.solid }} aria-hidden="true" />
                      {dentist.full_name}{!dentist.active ? ' (inactive)' : ''}
                    </button>
                  );
                })}
                {activeDentistIds.length > 0 ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllActive}>All active</button>
                ) : null}
              </div>
            ) : null}
          </div>

          {focusDentistId === null && selectedLegend.length > 0 && view !== 'month' ? (
            <div className="calendar-legend" aria-label="Dentist colour legend">
              {selectedLegend.map((dentist) => {
                const color = dentistColor(dentist.id, dentists);
                return (
                  <span className="calendar-legend-item" key={dentist.id}>
                    <span className="dentist-dot" style={{ background: color.solid }} aria-hidden="true" />
                    {dentist.full_name}{!dentist.active ? ' (inactive)' : ''}
                  </span>
                );
              })}
            </div>
          ) : null}

          {!hasActiveDentists ? (
            <div className="calendar-notice">
              <Alert tone="warning">
                All dentists are currently inactive. Activate a dentist in Settings to book new appointments.
              </Alert>
            </div>
          ) : null}

          {appointmentsError ? (
            <div className="calendar-notice">
              <Alert tone="error" onDismiss={() => setAppointmentsError(null)}>
                {appointmentsError}
              </Alert>
            </div>
          ) : null}

          <div className="card-body calendar-body">
            {appointmentsLoading ? (
              <FullPageLoader label="Loading appointments…" />
            ) : view === 'month' ? (
              <MonthGrid
                anchorDate={anchorDate}
                days={visibleDates}
                appointments={visibleAppointments}
                timezone={timezone}
                dentists={dentists}
                onOpenDay={(date) => {
                  setAnchorDate(date);
                  setView('day');
                }}
                onAppointmentClick={openEdit}
              />
            ) : timeColumns.length === 0 ? (
              <div className="empty-state calendar-empty">
                <h2>No dentists selected</h2>
                <p>Select one or more dentists above to display their calendars.</p>
              </div>
            ) : (
              <TimeGrid
                columns={timeColumns}
                appointments={visibleAppointments}
                timezone={timezone}
                startHour={hourBounds.startHour}
                endHour={hourBounds.endHour}
                variant={view}
                dentists={dentists}
                onSlotClick={({ date, time, dentistId }) => {
                  if (activeDentistIds.length === 0) return;
                  setDialog({
                    mode: 'create',
                    initialDate: date,
                    initialTime: time,
                    initialDentistId: dentistId && dentistById.get(dentistId)?.active ? dentistId : defaultCreateDentistId,
                    initial: undefined,
                  });
                }}
                onAppointmentClick={openEdit}
              />
            )}
          </div>
        </Card>
      )}

      {dialog ? (
        <AppointmentDialog
          mode={dialog.mode}
          initial={dialog.initial}
          initialDate={dialog.initialDate}
          initialTime={dialog.initialTime}
          initialDentistId={dialog.initialDentistId}
          dentists={dentists}
          patients={patients}
          timezone={timezone}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setRefreshKey((key) => key + 1);
          }}
        />
      ) : null}
    </div>
  );
}

export default CalendarPage;
