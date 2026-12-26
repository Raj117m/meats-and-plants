import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useLocation } from '../../context/LocationContext';
import { api } from '../../api';
import { DayState } from '../../types';
import { StaffMapCard } from './StaffMapCard';
import { PunchFixModal } from './PunchFixModal';
import { RulesModal } from '../common/RulesModal';
import { formatTime12, formatCountdown, formatDuration } from '../../utils/time';
import { cafeDate, cafeDayLabel, isAfterMidnightShift } from '../../utils/cafeDay';
import { pushSupported, pushEnabled, enablePush } from '../../push';
import { formatDistance, checkAtCafe } from '../../utils/geo';
import { breakLabel, hhmmTo12, shiftLengthMinutes } from '../../utils/staffSchedule';
import {
  Coffee,
  LogOut,
  Clock,
  Play,
  RotateCcw,
  Info,
  AlertCircle,
  MapPin,
  RefreshCw,
  CheckCircle2
} from 'lucide-react';
import { useSyncRefresh } from '../../utils/useSyncRefresh';

interface TodayTabProps {
  onRefreshNeeded?: () => void;
}

export const TodayTab: React.FC<TodayTabProps> = ({ onRefreshNeeded }) => {
  const { currentStaff, switchStaff } = useAuth();
  const {
    isInsideGeofence,
    userLocation,
    distanceM,
    storeCoords,
    isLocating,
    locatingAccuracy,
    refreshLocation,
    setShowHelpModal
  } = useLocation();

  const [loading, setLoading] = useState(false);
  const [dayState, setDayState] = useState<DayState | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fixModalOpen, setFixModalOpen] = useState(false);
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [remindOn, setRemindOn] = useState<boolean | null>(null);
  const [remindMsg, setRemindMsg] = useState('');
  useEffect(() => {
    if (pushSupported()) pushEnabled().then(setRemindOn).catch(() => setRemindOn(false));
  }, []);
  const turnOnReminder = async () => {
    try {
      await enablePush(currentStaff!.id);
      setRemindOn(true);
      setRemindMsg('');
    } catch (e: any) {
      setRemindMsg(e.message || 'Could not turn on the reminder.');
    }
  };

  // Dynamic seconds for live rendering
  const [liveWorkedSeconds, setLiveWorkedSeconds] = useState(0);
  const [liveBreakSecondsLeft, setLiveBreakSecondsLeft] = useState(0);

  // Fetch authoritative state from backend
  const fetchState = async () => {
    if (!currentStaff?.id) return;
    try {
      const state = await api.getTodayState(currentStaff.id);
      setDayState(state);
      setLiveWorkedSeconds(state.workedSeconds || 0);
      setLiveBreakSecondsLeft(state.breakRemainingSeconds || 0);
    } catch (err) {
      console.error('Failed to fetch today state:', err);
    }
  };
  useSyncRefresh(() => fetchState());

  useEffect(() => {
    fetchState();
    const interval = setInterval(fetchState, 10000); // Polling every 10s as background sync
    return () => clearInterval(interval);
  }, [currentStaff?.id]);

  // Section 1: Timer dial driven strictly by shiftStart from server
  // worked = now - shiftStart - breakDuration
  useEffect(() => {
    if (!dayState?.shiftStart || (dayState.status !== 'ON_SHIFT' && dayState.status !== 'ON_BREAK')) {
      return;
    }

    const startMs = new Date(dayState.shiftStart).getTime();
    const bStartMs = dayState.breakStart ? new Date(dayState.breakStart).getTime() : null;
    const bEndMs = dayState.breakEnd ? new Date(dayState.breakEnd).getTime() : null;
    const maxBreakSec = (dayState.breakMinutes ?? 180) * 60; // this person's own break length

    const timer = setInterval(() => {
      const nowMs = Date.now();

      if (dayState.status === 'ON_BREAK' && bStartMs) {
        const elapsedBreak = Math.floor((nowMs - bStartMs) / 1000);
        const remaining = Math.max(0, maxBreakSec - elapsedBreak);
        setLiveBreakSecondsLeft(remaining);

        // Worked time frozen at break start
        setLiveWorkedSeconds(Math.max(0, Math.floor((bStartMs - startMs) / 1000)));

        // If 3 hours elapsed, trigger auto refresh
        if (remaining <= 0) {
          fetchState();
        }
      } else if (dayState.status === 'ON_SHIFT') {
        let breakDurationMs = 0;
        if (bStartMs) {
          const actualEnd = bEndMs || Math.min(nowMs, bStartMs + maxBreakSec * 1000);
          breakDurationMs = Math.max(0, actualEnd - bStartMs);
        }
        const worked = Math.max(0, Math.floor((nowMs - startMs - breakDurationMs) / 1000));
        setLiveWorkedSeconds(worked);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [dayState?.shiftStart, dayState?.breakStart, dayState?.breakEnd, dayState?.status]);

  // A new GPS reading at the moment of the tap, never a saved one. Throws unless the phone is at the café.
  const readLocationAtCafe = async (what: string) => {
    // The owner can switch the location lock off for one person. Their time is still recorded as usual,
    // with their real position if the phone has one and the café's spot if not.
    if (currentStaff?.skip_geo_lock) {
      const best = (await refreshLocation(4000).catch(() => null)) || userLocation;
      return best || { lat: storeCoords.lat, lng: storeCoords.lng, accuracy: 20 };
    }
    const pos = await refreshLocation(20000);
    if (!pos) {
      setShowHelpModal(true);
      throw new Error('Could not read your location. Allow location, step near a window and try again.');
    }
    const check = checkAtCafe(pos, storeCoords);
    if (check.weak) {
      throw new Error(`Still finding your exact spot (±${Math.round(pos.accuracy)}m). Wait a few seconds, then tap again.`);
    }
    if (!check.ok) {
      throw new Error(
        `📍 You are ${formatDistance(check.distance)} from Meats & Plants Thane. Must be inside the café zone (${storeCoords.radius}m) to ${what}.`
      );
    }
    return pos;
  };

  const handleStartShift = async () => {
    setLoading(true);
    setErrorMessage(null);

    try {
      const pos = await readLocationAtCafe('start shift');

      const res = await api.submitPunch({
        employeeId: currentStaff!.id,
        action: 'startShift',
        source: 'app',
        lat: pos.lat,
        lng: pos.lng,
        accuracy: pos.accuracy
      });

      // Update state solely from server response
      setDayState(res);
      setLiveWorkedSeconds(res.workedSeconds || 0);
      setLiveBreakSecondsLeft(res.breakRemainingSeconds || 0);

      if (onRefreshNeeded) onRefreshNeeded();
    } catch (err: any) {
      setErrorMessage(err.message || 'Failed to start shift');
    } finally {
      setLoading(false);
    }
  };

  const handleStartBreak = async () => {
    setLoading(true);
    setErrorMessage(null);

    try {
      const pos = await readLocationAtCafe('start break');

      const res = await api.submitPunch({
        employeeId: currentStaff!.id,
        action: 'startBreak',
        source: 'app',
        lat: pos.lat,
        lng: pos.lng,
        accuracy: pos.accuracy
      });

      setDayState(res);
      setLiveBreakSecondsLeft(res.breakRemainingSeconds || (res.breakMinutes ?? 180) * 60);

      if (onRefreshNeeded) onRefreshNeeded();
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not start break');
    } finally {
      setLoading(false);
    }
  };

  const handleEndBreak = async () => {
    setLoading(true);
    setErrorMessage(null);

    try {
      const res = await api.submitPunch({
        employeeId: currentStaff!.id,
        action: 'endBreak',
        source: 'app',
        lat: userLocation?.lat,
        lng: userLocation?.lng,
        accuracy: userLocation?.accuracy
      });

      setDayState(res);
      setLiveBreakSecondsLeft(0);

      if (onRefreshNeeded) onRefreshNeeded();
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not end break');
    } finally {
      setLoading(false);
    }
  };

  const handleEndShift = async () => {
    const confirmEnd = window.confirm('Are you sure you want to end your shift for today?');
    if (!confirmEnd) return;

    setLoading(true);
    setErrorMessage(null);

    try {
      const pos = userLocation || { lat: storeCoords.lat, lng: storeCoords.lng, accuracy: 20 };

      const res = await api.submitPunch({
        employeeId: currentStaff!.id,
        action: 'endShift',
        source: 'app',
        lat: pos.lat,
        lng: pos.lng,
        accuracy: pos.accuracy
      });

      setDayState(res);
      if (onRefreshNeeded) onRefreshNeeded();
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not end shift');
    } finally {
      setLoading(false);
    }
  };

  const currentStatus = dayState?.status || 'NOT_STARTED';

  // Circular timer dial calculations
  const myBreakMinutes = dayState?.breakMinutes ?? 180;
  const breakAllowed = dayState?.breakAllowed !== false;
  const myBreakText = breakLabel(myBreakMinutes || 180);
  const totalShiftSeconds = dayState?.scheduledStart && dayState?.scheduledEnd
    ? shiftLengthMinutes(dayState.scheduledStart, dayState.scheduledEnd) * 60
    : 12 * 3600;
  const progressRatio = currentStatus === 'ON_BREAK'
    ? Math.max(0, Math.min(1, liveBreakSecondsLeft / Math.max(60, myBreakMinutes * 60)))
    : Math.max(0, Math.min(1, liveWorkedSeconds / totalShiftSeconds));

  const dialRadius = 88;
  const circumference = 2 * Math.PI * dialRadius;
  const strokeDashoffset = circumference * (1 - progressRatio);

  return (
    <div className="space-y-4 max-w-[430px] mx-auto pb-10">
      {remindOn === false && (
        <div className="p-3 rounded-xl bg-white border border-[#E6E6E2] text-xs flex items-center justify-between gap-3">
          <span className="text-[#6E6E6A]">{remindMsg || 'Get a daily reminder to punch in.'}</span>
          <button
            onClick={turnOnReminder}
            className="shrink-0 px-3 min-h-[36px] rounded-lg border border-[#0A0A0A] text-[#0A0A0A] font-semibold cursor-pointer"
          >
            Remind me
          </button>
        </div>
      )}
      {/* Top Header Card */}
      <div className="p-4 rounded-xl bg-white border border-[#E6E6E2] shadow-2xs flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-xs font-semibold shrink-0"
            style={{ backgroundColor: currentStaff?.avatar_color || '#0A0A0A' }}
          >
            {currentStaff?.name[0]}
          </div>
          <div>
            <div className="text-sm font-semibold tracking-tight text-[#0A0A0A]">
              {currentStaff?.name}
            </div>
            <div className="text-xs text-[#6E6E6A]">
              <span className="font-semibold text-[#0A0A0A]">{cafeDayLabel(cafeDate())}</span>
              {isAfterMidnightShift() && <span title="The café day changes at 5 am"> (after midnight, new day at 5 am)</span>}
              {' · '}
              {currentStaff?.role}
              {dayState?.scheduledStart && dayState?.scheduledEnd && (
                <> · Shift {hhmmTo12(dayState.scheduledStart)} – {hhmmTo12(dayState.scheduledEnd)}</>
              )}
              {dayState?.scheduledBreakStart && <> · Break {hhmmTo12(dayState.scheduledBreakStart)}</>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Rules info icon */}
          <button
            onClick={() => setRulesModalOpen(true)}
            className="p-2 rounded-lg text-[#6E6E6A] hover:text-[#0A0A0A] hover:bg-[#F2F2EF] transition-colors cursor-pointer"
            title="Café Rules & Guidelines"
          >
            <Info size={16} />
          </button>

          {/* Switch Staff button */}
          <button
            onClick={switchStaff}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E6E6E2] bg-white text-xs font-medium text-[#0A0A0A] hover:bg-[#F2F2EF] transition-colors cursor-pointer"
            title="Switch staff member"
          >
            <RotateCcw size={13} />
            <span>Switch</span>
          </button>
        </div>
      </div>

      {/* Error Toast Banner */}
      {errorMessage && (
        <div className="p-3.5 rounded-xl bg-white border border-[#B42318] text-xs text-[#B42318] flex items-start gap-2.5 shadow-2xs animate-fade-in">
          <AlertCircle size={16} className="shrink-0 mt-0.5" />
          <div className="flex-1 leading-relaxed">{errorMessage}</div>
          <button onClick={() => setErrorMessage(null)} className="text-[#6E6E6A] hover:text-[#0A0A0A] text-xs font-semibold">✕</button>
        </div>
      )}

      {/* Section 1 & 9: Circular Timer Dial / Morphing Glass Start Button */}
      <div className="p-6 rounded-2xl bg-white border border-[#E6E6E2] text-center shadow-2xs">
        <div className="relative w-56 h-56 mx-auto flex items-center justify-center">
          <svg className="w-full h-full -rotate-90 transform" viewBox="0 0 200 200">
            {/* Background hairline track */}
            <circle
              cx="100"
              cy="100"
              r={dialRadius}
              fill="transparent"
              stroke="#E6E6E2"
              strokeWidth="5"
            />
            {/* Violet-red progress arc */}
            {(currentStatus === 'ON_SHIFT' || currentStatus === 'ON_BREAK') && (
              <circle
                cx="100"
                cy="100"
                r={dialRadius}
                fill="transparent"
                stroke={currentStatus === 'ON_BREAK' ? '#B7791F' : '#B0235F'}
                strokeWidth="5"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                strokeLinecap="round"
                style={{ transition: 'stroke-dashoffset 0.8s ease' }}
              />
            )}
          </svg>

          {/* Central area: Morphing Large Circular Glass Start Button OR Live Timer */}
          <div className="absolute inset-0 flex flex-col items-center justify-center p-3">
            {currentStatus === 'NOT_STARTED' ? (
              <button
                onClick={handleStartShift}
                disabled={loading}
                className="w-40 h-40 rounded-full glass-btn-primary animate-breathing-glow flex flex-col items-center justify-center p-3 transition-all duration-300 cursor-pointer disabled:opacity-60 group shadow-md"
                title="Tap to punch in and start shift"
              >
                <div className="w-10 h-10 rounded-full bg-white/10 flex items-center justify-center mb-1.5 group-hover:scale-110 transition-transform">
                  {loading ? (
                    <RefreshCw size={20} className="animate-spin text-white" />
                  ) : (
                    <Play size={20} fill="currentColor" className="text-white ml-0.5" />
                  )}
                </div>
                <span className="text-sm font-bold tracking-tight text-white">
                  {loading ? 'Finding you…' : 'Start Shift'}
                </span>
                <span className="text-[10px] text-white/70 mt-0.5">
                  {loading ? 'Checking GPS ±150m' : 'Tap to Punch In'}
                </span>
              </button>
            ) : (
              <div className="flex flex-col items-center justify-center animate-scale-in">
                <span className="section-label mb-1">
                  {currentStatus === 'ON_SHIFT' && 'WORKED TODAY'}
                  {currentStatus === 'ON_BREAK' && 'BREAK REMAINING'}
                  {currentStatus === 'ENDED' && 'SHIFT COMPLETED'}
                </span>

                <div className="font-semibold text-3xl tracking-tight text-[#0A0A0A] tabular-nums">
                  {currentStatus === 'ON_BREAK'
                    ? formatCountdown(liveBreakSecondsLeft)
                    : formatDuration(liveWorkedSeconds)}
                </div>

                <div className="mt-1 text-xs text-[#6E6E6A] flex items-center gap-1.5">
                  {currentStatus === 'ON_SHIFT' && (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full status-dot-present" />
                      <span>On floor · Shift running</span>
                    </>
                  )}
                  {currentStatus === 'ON_BREAK' && (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full status-dot-break animate-pulse" />
                      <span>On {myBreakText} break</span>
                    </>
                  )}
                  {currentStatus === 'ENDED' && (
                    <>
                      <span className="w-1.5 h-1.5 rounded-full status-dot-present" />
                      <span>Total {formatDuration(liveWorkedSeconds)}</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Action Controls */}
        <div className="mt-6 pt-5 border-t border-[#E6E6E2] space-y-2.5">
          {currentStatus === 'NOT_STARTED' && (
            <p className="text-xs text-[#6E6E6A]">
              Tap the circular black glass button above to punch in within 150m of Meats &amp; Plants Thane
            </p>
          )}

          {currentStatus === 'ON_SHIFT' && (
            <div className="space-y-2">
              {!breakAllowed ? (
                <div className="text-[11px] text-[#6E6E6A] py-1">
                  No break in your shift
                </div>
              ) : !dayState?.breakUsed ? (
                <button
                  onClick={handleStartBreak}
                  disabled={loading}
                  className="w-full py-3 px-4 rounded-xl glass-btn text-[#0A0A0A] font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 min-h-[44px]"
                >
                  <Coffee size={15} className="text-[#B7791F]" />
                  <span>{loading ? 'Checking location…' : `Start ${myBreakText} Break`}</span>
                </button>
              ) : (
                <div className="text-[11px] text-[#6E6E6A] py-1">
                  1 of 1 break taken today
                </div>
              )}

              <button
                onClick={handleEndShift}
                disabled={loading}
                className="w-full py-3 px-4 rounded-xl glass-btn text-[#B42318] hover:bg-[#F2F2EF] font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 min-h-[44px]"
              >
                <LogOut size={15} />
                <span>End Shift</span>
              </button>
            </div>
          )}

          {currentStatus === 'ON_BREAK' && (
            <div className="space-y-2">
              <button
                onClick={handleEndBreak}
                disabled={loading}
                className="w-full py-3 px-4 rounded-xl glass-btn-primary font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 min-h-[44px]"
              >
                <CheckCircle2 size={16} />
                <span>{loading ? 'Ending break…' : 'End Break & Back to Floor'}</span>
              </button>

              <button
                onClick={handleEndShift}
                disabled={loading}
                className="w-full py-3 px-4 rounded-xl glass-btn text-[#B42318] hover:bg-[#F2F2EF] font-semibold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 min-h-[44px]"
              >
                <LogOut size={15} />
                <span>End shift now (closes break)</span>
              </button>
            </div>
          )}

          {currentStatus === 'ENDED' && (
            <div className="p-3 rounded-lg bg-[#FAFAF8] border border-[#E6E6E2] text-xs text-[#6E6E6A]">
              Shift ended for today at {dayState?.shiftEnd ? formatTime12(dayState.shiftEnd) : 'earlier'}.
            </div>
          )}

          {/* Punch fix request */}
          <div className="pt-2 flex items-center justify-between text-[11px] text-[#6E6E6A]">
            <button
              onClick={() => setFixModalOpen(true)}
              className="hover:underline text-[#0A0A0A] font-medium cursor-pointer"
            >
              Forgot to punch? Request fix
            </button>
          </div>
        </div>
      </div>

      {/* Section 3: Staff GPS Map Card */}
      <StaffMapCard
        userLocation={userLocation}
        storeCoords={storeCoords}
        distanceM={distanceM}
        isInsideGeofence={isInsideGeofence}
        isLocating={isLocating}
        locatingAccuracy={locatingAccuracy}
        onRefreshLocation={refreshLocation}
        cafeName="Meats & Plants"
      />

      {/* Punch Fix Modal */}
      {fixModalOpen && currentStaff && (
        <PunchFixModal
          employeeId={currentStaff.id}
          onClose={() => setFixModalOpen(false)}
        />
      )}

      {/* Rules Info Modal */}
      <RulesModal
        isOpen={rulesModalOpen}
        onClose={() => setRulesModalOpen(false)}
      />
    </div>
  );
};
