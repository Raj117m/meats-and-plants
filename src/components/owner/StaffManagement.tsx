import React, { useState, useEffect } from 'react';
import { api, getTodayDateStr, getCurrentMonthStr } from '../../api';
import { Employee, LeaveRequest } from '../../types';
import { formatINR } from '../../utils/currency';
import { formatTime12, formatDuration } from '../../utils/time';
import { cafeDate, cafeDayLabel } from '../../utils/cafeDay';
import { shiftFor, breakFor, breakLabel, hhmmTo12 } from '../../utils/staffSchedule';
import { DEFAULT_SETTINGS } from '../../data/defaultStaff';
import { deviceList, resetDevice, resetAllDevices, isShared } from '../../sync';
import { Settings } from '../../types';
import {
  Users,
  Plus,
  Edit2,
  Check,
  X,
  Phone,
  Search,
  Sparkles,
  MessageCircle,
  Coffee,
  CheckCircle2,
  RotateCcw,
  Calendar,
  Download,
  Clock,
  MapPin,
  Trash2
} from 'lucide-react';

interface StaffManagementProps {
  employees: Employee[];
  onStaffChanged: () => void;
  highlightEmployeeId?: number | null;
}

export const StaffManagement: React.FC<StaffManagementProps> = ({
  employees,
  onStaffChanged,
  highlightEmployeeId
}) => {
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const [editPayType, setEditPayType] = useState<'monthly' | 'daily'>('monthly');
  const [editDailyWage, setEditDailyWage] = useState<number>(600);
  const [editMonthlySalary, setEditMonthlySalary] = useState<number>(18000);
  const [editRole, setEditRole] = useState<string>('');
  const [editName, setEditName] = useState<string>('');
  const [editPhone, setEditPhone] = useState<string>('');
  const [editPin, setEditPin] = useState<string>('1234');
  const [editActive, setEditActive] = useState<number>(1);
  const [editShiftStart, setEditShiftStart] = useState('12:00');
  const [editShiftEnd, setEditShiftEnd] = useState('00:00');
  const [editHasBreak, setEditHasBreak] = useState(true);
  const [editSkipGeo, setEditSkipGeo] = useState(false);
  const [editBreakMinutes, setEditBreakMinutes] = useState(180);
  const [editBreakStart, setEditBreakStart] = useState('');
  const [shopSettings, setShopSettings] = useState<Settings>(DEFAULT_SETTINGS);

  // Add staff modal
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newRole, setNewRole] = useState('Server');
  const [newPayType, setNewPayType] = useState<'monthly' | 'daily'>('monthly');
  const [newDailyWage, setNewDailyWage] = useState(600);
  const [newMonthlySalary, setNewMonthlySalary] = useState(18000);
  const [newShiftStart, setNewShiftStart] = useState('12:00');
  const [newShiftEnd, setNewShiftEnd] = useState('00:00');
  const [newHasBreak, setNewHasBreak] = useState(true);
  const [newBreakMinutes, setNewBreakMinutes] = useState(180);
  const [newBreakStart, setNewBreakStart] = useState('');

  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [todayRosterMap, setTodayRosterMap] = useState<Record<number, any>>({});
  const [exportingCsv, setExportingCsv] = useState(false);

  // Undo toast state
  const [undoToast, setUndoToast] = useState<{
    visible: boolean;
    message: string;
    employeeId: number;
    redemptionId: number;
  } | null>(null);

  // Drawer for reviewing leave request from Staff page
  const [activeLeaveDrawer, setActiveLeaveDrawer] = useState<{
    employee: Employee;
    request: LeaveRequest;
  } | null>(null);

  const loadTodayRoster = async () => {
    try {
      const res = await api.getTodayRoster(getTodayDateStr());
      const map: Record<number, any> = {};
      for (const r of res.roster) {
        map[r.id] = r;
      }
      setTodayRosterMap(map);
    } catch (err) {
      console.error('Failed to load roster on staff page:', err);
    }
  };

  useEffect(() => {
    api.getSettings().then(setShopSettings).catch(() => {});
  }, []);

  const openAddModal = () => {
    setNewShiftStart(shopSettings.shift_start || '12:00');
    setNewShiftEnd(shopSettings.shift_end || '00:00');
    setNewHasBreak(true);
    setNewBreakMinutes(shopSettings.break_length_minutes || 180);
    setNewBreakStart('');
    setAddModalOpen(true);
  };

  // Which staff have a phone set up (one phone per person).
  const [phones, setPhones] = useState(deviceList());
  useEffect(() => {
    const onSync = () => setPhones(deviceList());
    window.addEventListener('mp-sync', onSync);
    return () => window.removeEventListener('mp-sync', onSync);
  }, []);

  const handleResetPhone = async (emp: Employee) => {
    const ok = window.confirm(
      `Reset ${emp.name}'s phone?\n\nTheir old phone stops working for them, and the next phone they open the app on becomes theirs. Their shifts and records are kept.`
    );
    if (!ok) return;
    try {
      await resetDevice(emp.id);
      setPhones(deviceList());
    } catch (err: any) {
      alert(err?.message || 'Could not reset the phone. Check the connection and try again.');
    }
  };

  const [linkCopied, setLinkCopied] = useState(false);
  const staffLink = typeof window !== 'undefined' ? `${window.location.origin}/` : '';
  const copyStaffLink = async () => {
    try {
      await navigator.clipboard.writeText(staffLink);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2500);
    } catch {
      window.prompt('Copy this staff link:', staffLink);
    }
  };
  const handleResetAll = async () => {
    const ok = window.confirm(
      'Sign everyone out of their phone?\n\nEvery staff member will have to tap their own name once on their own phone to set it up again. Attendance and pay records are kept.'
    );
    if (!ok) return;
    try {
      await resetAllDevices();
      setPhones(deviceList());
    } catch (err: any) {
      alert(err?.message || 'Could not reset. Check the connection and try again.');
    }
  };

  const handleDelete = async () => {
    if (!editingEmp) return;
    const ok = window.confirm(
      `Remove ${editingEmp.name} from staff?\n\nThey won't be able to punch in any more. Their past attendance and pay records are kept.`
    );
    if (!ok) return;
    try {
      setSaving(true);
      await api.deleteEmployee(editingEmp.id);
      setEditingEmp(null);
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Failed to remove staff member');
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    loadTodayRoster();
    const interval = setInterval(loadTodayRoster, 8000);
    return () => clearInterval(interval);
  }, []);

  const handleExportCsv = async (period: 'today' | 'month') => {
    try {
      setExportingCsv(true);
      if (period === 'today') {
        api.downloadAttendanceCsv(getTodayDateStr());
      } else {
        api.downloadAttendanceCsv(undefined, getCurrentMonthStr());
      }
    } catch (err: any) {
      alert(`Failed to export CSV: ${err.message}`);
    } finally {
      setTimeout(() => setExportingCsv(false), 1000);
    }
  };

  useEffect(() => {
    if (highlightEmployeeId) {
      const el = document.getElementById(`staff-card-${highlightEmployeeId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [highlightEmployeeId]);

  const startEdit = (emp: Employee) => {
    setEditingEmp(emp);
    setEditName(emp.name);
    setEditPhone(emp.phone);
    setEditRole(emp.role);
    setEditPin(emp.pin);
    setEditPayType(emp.pay_type || 'monthly');
    setEditDailyWage(emp.daily_wage || Math.round(emp.monthly_salary / 30));
    setEditMonthlySalary(emp.monthly_salary || 0);
    setEditActive(emp.is_active);
    const sh = shiftFor(emp, shopSettings);
    const br = breakFor(emp, shopSettings);
    setEditShiftStart(sh.start);
    setEditShiftEnd(sh.end);
    setEditHasBreak(br.allowed);
    setEditSkipGeo(!!emp.skip_geo_lock);
    setEditBreakMinutes(br.allowed ? br.minutes : shopSettings.break_length_minutes || 180);
    setEditBreakStart(emp.break_start || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmp) return;
    try {
      setSaving(true);
      await api.updateEmployee(editingEmp.id, {
        name: editName,
        phone: editPhone,
        role: editRole,
        pin: editPin,
        pay_type: editPayType,
        daily_wage: Number(editDailyWage),
        monthly_salary: editPayType === 'daily' ? Number(editDailyWage) * 30 : Number(editMonthlySalary),
        is_active: editActive,
        shift_start: editShiftStart,
        shift_end: editShiftEnd,
        has_break: editHasBreak ? 1 : 0,
        skip_geo_lock: editSkipGeo ? 1 : 0,
        break_minutes: Number(editBreakMinutes) || 0,
        break_start: editBreakStart
      });
      setEditingEmp(null);
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Failed to update employee');
    } finally {
      setSaving(false);
    }
  };

  const handleAddEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      await api.createEmployee({
        name: newName,
        phone: newPhone,
        pin: '1234',
        role: newRole,
        pay_type: newPayType,
        daily_wage: Number(newDailyWage),
        monthly_salary: newPayType === 'daily' ? Number(newDailyWage) * 30 : Number(newMonthlySalary),
        joining_date: getTodayDateStr(),
        bonus_preference: 'pay',
        avatar_color: '#2F7D4F',
        shift_start: newShiftStart,
        shift_end: newShiftEnd,
        has_break: newHasBreak ? 1 : 0,
        break_minutes: Number(newBreakMinutes) || 0,
        break_start: newBreakStart
      });
      setAddModalOpen(false);
      setNewName('');
      setNewPhone('');
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Failed to create employee');
    } finally {
      setSaving(false);
    }
  };

  // Redeem break bonus: +1 Day Pay or +1 Paid Leave
  const handleRedeemBreak = async (emp: Employee, type: 'pay' | 'leave') => {
    try {
      const res = await api.redeemBreak(emp.id, type);
      setUndoToast({
        visible: true,
        message: res.message,
        employeeId: emp.id,
        redemptionId: res.redemptionId
      });
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Failed to redeem break bonus');
    }
  };

  const handleUndoRedemption = async () => {
    if (!undoToast) return;
    try {
      await api.undoBreakRedemption(undoToast.employeeId, undoToast.redemptionId);
      setUndoToast(null);
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Failed to undo redemption');
    }
  };

  // Review leave request from Staff page drawer
  const handleReviewLeave = async (status: 'approved' | 'denied') => {
    if (!activeLeaveDrawer) return;
    try {
      await api.reviewLeaveRequest(activeLeaveDrawer.request.id, status);
      setActiveLeaveDrawer(null);
      onStaffChanged();
    } catch (err: any) {
      alert(err.message || 'Action failed');
    }
  };

  const filtered = employees.filter((e) =>
    e.name.toLowerCase().includes(search.toLowerCase()) ||
    e.role.toLowerCase().includes(search.toLowerCase())
  );

  // Shift time and break, set by the owner for each person.
  const renderScheduleFields = (
    start: string,
    setStart: (v: string) => void,
    end: string,
    setEnd: (v: string) => void,
    hasBreak: boolean,
    setHasBreak: (v: boolean) => void,
    breakMinutes: number,
    setBreakMinutes: (v: number) => void,
    breakStart: string,
    setBreakStart: (v: string) => void
  ) => (
    <div className="p-3.5 rounded-2xl bg-[#F6F2EA] space-y-3 border border-[#ECE7DF]">
      <div className="flex items-center gap-1.5 font-bold text-[#22201C]">
        <Clock size={13} />
        <span>Shift timing</span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Starts at</label>
          <input
            type="time"
            value={start}
            onChange={(e) => setStart(e.target.value)}
            required
            className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Ends at</label>
          <input
            type="time"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            required
            className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
          />
        </div>
      </div>
      <p className="text-[10px] text-[#7A746A]">
        Late is counted from this person's own start time, after the {shopSettings.grace_minutes || 15}-minute grace.
      </p>

      <label className="pt-2 border-t border-[#ECE7DF] flex items-center gap-3 min-h-[44px] cursor-pointer">
        <input
          type="checkbox"
          checked={hasBreak}
          onChange={(e) => setHasBreak(e.target.checked)}
          className="w-5 h-5 accent-[#2F7D4F] cursor-pointer"
        />
        <span className="flex items-center gap-1.5 font-bold text-[#22201C]">
          <Coffee size={13} />
          <span>This person gets a break</span>
        </span>
      </label>
      {hasBreak && (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Break starts at</label>
            <input
              type="time"
              value={breakStart}
              onChange={(e) => setBreakStart(e.target.value)}
              className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Break length</label>
            <select
              value={breakMinutes}
              onChange={(e) => setBreakMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 min-h-[44px] rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
            >
              {Array.from(new Set([15, 30, 45, 60, 90, 120, 150, 180, 240, breakMinutes]))
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {breakLabel(m)}
                  </option>
                ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-8">
      {/* Undo Toast */}
      {undoToast && undoToast.visible && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#22201C] text-white px-4 py-3 rounded-2xl shadow-xl flex items-center gap-3 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 size={16} className="text-[#2F7D4F]" />
          <span className="text-xs font-semibold">{undoToast.message}</span>
          <button
            onClick={handleUndoRedemption}
            className="flex items-center gap-1 text-xs font-bold text-[#E8B44A] hover:underline cursor-pointer ml-2"
          >
            <RotateCcw size={12} />
            <span>Undo</span>
          </button>
          <button
            onClick={() => setUndoToast(null)}
            className="p-1 hover:bg-[#33302A] rounded-full text-[#A8A298]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Title & Add Staff */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight text-[#22201C]">
            Staff &amp; Wages
          </h2>
          <p className="text-xs text-[#7A746A] mt-0.5">
            {employees.length} team members · Real-time break bank redemptions &amp; wage contracts
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:flex-wrap sm:items-center sm:justify-end sm:w-auto">
          <div className="relative col-span-2 sm:col-span-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#7A746A]" />
            <input
              type="text"
              placeholder="Search staff..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full sm:w-48 pl-8 pr-3 py-2 min-h-[44px] rounded-xl bg-white border border-[#ECE7DF] text-xs focus:outline-none focus:border-[#2F7D4F]"
            />
          </div>

          {/* Export Attendance CSV */}
          <button
            onClick={() => handleExportCsv('today')}
            disabled={exportingCsv}
            className="flex items-center justify-center gap-1.5 px-3 py-2 min-h-[44px] whitespace-nowrap rounded-xl bg-white border border-[#ECE7DF] text-xs font-bold text-[#22201C] hover:bg-[#F6F2EA] shadow-2xs cursor-pointer active:scale-95 transition-all"
            title="Download complete attendance and timings CSV for today (all staff)"
          >
            <Download size={14} className="text-[#2F7D4F]" />
            <span>{exportingCsv ? 'Exporting...' : 'Today CSV'}</span>
          </button>

          <button
            onClick={() => handleExportCsv('month')}
            disabled={exportingCsv}
            className="flex items-center justify-center gap-1.5 px-3 py-2 min-h-[44px] whitespace-nowrap rounded-xl bg-white border border-[#ECE7DF] text-xs font-semibold text-[#7A746A] hover:text-[#22201C] hover:bg-[#F6F2EA] shadow-2xs cursor-pointer active:scale-95 transition-all"
            title="Download full month attendance and payroll CSV for this month"
          >
            <Calendar size={13} />
            <span>Month CSV</span>
          </button>

          <button
            onClick={openAddModal}
            className="col-span-2 sm:col-span-1 flex items-center justify-center gap-1.5 px-3.5 py-2 min-h-[44px] whitespace-nowrap rounded-xl bg-[#2F7D4F] text-white text-xs font-bold hover:bg-[#276842] shadow-xs cursor-pointer active:scale-95 transition-all"
          >
            <Plus size={15} />
            <span>Add Staff Member</span>
          </button>
        </div>
      </div>

      {/* Staff phones: one link for everyone, one phone per person */}
      {isShared() && (
        <div className="p-4 rounded-2xl bg-white border border-[#ECE7DF] space-y-3" id="staff-phones-panel">
          <div>
            <p className="text-sm font-bold text-[#22201C]">Staff link &amp; phones</p>
            <p className="text-xs text-[#7A746A] mt-0.5">
              Send this one link to everyone. Each person opens it, taps their own name and that phone is tied to them.
              The list of names always shows your current staff. To move someone to a new phone, tap
              &ldquo;Allow new phone&rdquo; on their card below.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              readOnly
              value={staffLink}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 px-3 py-2 min-h-[44px] rounded-xl bg-[#F6F2EA] border border-[#ECE7DF] text-xs text-[#22201C]"
            />
            <button
              onClick={copyStaffLink}
              className="px-3.5 py-2 min-h-[44px] rounded-xl bg-[#2F7D4F] text-white text-xs font-bold cursor-pointer active:scale-95 transition-all"
            >
              {linkCopied ? 'Copied' : 'Copy link'}
            </button>
            <a
              href={`https://wa.me/?text=${encodeURIComponent(`Meats & Plants staff attendance. Open this in Chrome or Safari, tap your name and continue:\n${staffLink}`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3.5 py-2 min-h-[44px] flex items-center justify-center rounded-xl bg-white border border-[#ECE7DF] text-xs font-bold text-[#22201C] cursor-pointer"
            >
              Send on WhatsApp
            </a>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-[11px] text-[#7A746A]">
              {employees.filter((e) => phones.some((d) => Number(d.employee_id) === e.id)).length} of {employees.length} staff have a phone set up
            </p>
            <button onClick={handleResetAll} className="text-[11px] text-[#B0235F] font-semibold hover:underline cursor-pointer">
              Sign everyone out of their phone
            </button>
          </div>
        </div>
      )}

      {/* Staff Card Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((emp) => {
          const daily = emp.daily_wage || Math.round(emp.monthly_salary / 30);
          const monthly = emp.pay_type === 'daily' ? daily * 30 : emp.monthly_salary;
          const availableBreaks = emp.breakBank?.available ?? 0;
          const neededBreaks = emp.breakBank?.needed ?? 4;
          const canRedeem = availableBreaks >= neededBreaks;
          const pendingLeaves = emp.pendingLeaves || [];
          const isHighlighted = highlightEmployeeId === emp.id;

          const todayItem = todayRosterMap[emp.id];
          const checkInPunch = todayItem?.punches?.find((p: any) => p.type === 'check_in');
          const checkOutPunch = todayItem?.punches?.find((p: any) => p.type === 'check_out');
          const breakStartPunch = todayItem?.punches ? [...todayItem.punches].reverse().find((p: any) => p.type === 'start_break') : null;
          const breakEndPunch = todayItem?.punches ? [...todayItem.punches].reverse().find((p: any) => p.type === 'end_break') : null;

          return (
            <div
              key={emp.id}
              id={`staff-card-${emp.id}`}
              className={`p-5 rounded-2xl bg-white border transition-all ${
                isHighlighted
                  ? 'border-[#2F7D4F] ring-2 ring-[#2F7D4F]/20 shadow-md'
                  : 'border-[#ECE7DF] warm-card-interactive'
              } flex flex-col justify-between gap-3.5`}
            >
              {/* Top Row: Avatar + Name + Status + Edit */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div
                    className="w-11 h-11 rounded-2xl flex items-center justify-center text-white font-bold text-sm shrink-0 shadow-xs"
                    style={{ backgroundColor: emp.avatar_color || '#2F7D4F' }}
                  >
                    {emp.name[0]}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-[#22201C]">
                        {emp.name}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          emp.is_active === 1
                            ? 'bg-[#EAF5EE] text-[#23633E] border border-[#C6E7D1]'
                            : 'bg-[#FDF0ED] text-[#A8382B] border border-[#F8D0C8]'
                        }`}
                      >
                        {emp.is_active === 1 ? 'Active' : 'Inactive'}
                      </span>

                      {/* Pending Leave Requests Butter Chip */}
                      {pendingLeaves.length > 0 && (
                        <button
                          onClick={() => setActiveLeaveDrawer({ employee: emp, request: pendingLeaves[0] })}
                          className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#FEF7E6] text-[#9A6A12] border border-[#FDE3A7] hover:bg-[#FDEBBF] flex items-center gap-1 cursor-pointer transition-colors"
                          title="Click to view leave request details"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-[#E8B44A]" />
                          <span>
                            {pendingLeaves.length} pending · {pendingLeaves[0].start_date.substring(5)} ({pendingLeaves[0].is_paid ? 'paid' : 'unpaid'})
                          </span>
                        </button>
                      )}
                    </div>

                    <p className="text-xs text-[#7A746A]">{emp.role}</p>
                    {(() => {
                      const sh = shiftFor(emp, shopSettings);
                      const br = breakFor(emp, shopSettings);
                      return (
                        <p className="text-[11px] text-[#7A746A] flex items-center gap-1">
                          <Clock size={11} />
                          <span>
                            {hhmmTo12(sh.start)} – {hhmmTo12(sh.end)} · {br.allowed ? `${breakLabel(br.minutes)} break${br.start ? ` from ${hhmmTo12(br.start)}` : ''}` : 'No break'}
                          </span>
                        </p>
                      );
                    })()}
                    {isShared() && (() => {
                      const phone = phones.find((d) => Number(d.employee_id) === emp.id);
                      return (
                        <div className="mt-1.5 w-full max-w-full flex flex-col gap-2 rounded-xl border border-[#ECE7DF] bg-[#FBF9F5] px-3 py-2.5 min-[480px]:flex-row min-[480px]:items-center min-[480px]:justify-between">
                          <div className="min-w-0 max-w-full">
                            <p className="text-[11px] font-semibold text-[#22201C]">
                              {phone ? 'Phone locked' : 'No phone set up yet'}
                            </p>
                            <p className="text-[11px] text-[#7A746A] break-words">
                              {phone
                                ? `${phone.label || 'Phone'} · since ${new Date(phone.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`
                                : `${emp.name} taps their name on the staff link to lock a phone`}
                            </p>
                          </div>
                          <button
                            onClick={() => handleResetPhone(emp)}
                            disabled={!phone}
                            className={`w-full min-[480px]:w-auto shrink-0 px-3 py-2 min-h-[40px] rounded-lg text-[11px] font-bold border transition-all ${
                              phone
                                ? 'bg-white border-[#B0235F] text-[#B0235F] cursor-pointer active:scale-95'
                                : 'bg-[#F2F2EF] border-[#E6E6E2] text-[#A8A298] cursor-not-allowed'
                            }`}
                          >
                            Allow new phone
                          </button>
                        </div>
                      );
                    })()}

                    {/* Dual Wage Display ("₹600/day · ≈ ₹18,000/month") */}
                    <div className="pt-0.5 flex items-center gap-1.5 text-xs flex-wrap">
                      <span className="font-bold text-[#22201C] tabular-nums">
                        ₹{daily}/day
                      </span>
                      <span className="text-[#7A746A]">·</span>
                      <span className="text-[#7A746A] text-[11px] tabular-nums">
                        ≈ {formatINR(monthly)}/month
                      </span>
                      <span className="px-1.5 py-0.5 rounded-md bg-[#F6F2EA] text-[#7A746A] text-[9px] uppercase font-semibold">
                        {emp.pay_type === 'daily' ? 'Daily Wage' : 'Monthly'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Edit button */}
                <button
                  onClick={() => startEdit(emp)}
                  className="p-2 rounded-xl text-[#7A746A] hover:text-[#22201C] hover:bg-[#F6F2EA] transition-colors cursor-pointer"
                  title="Edit staff details"
                >
                  <Edit2 size={15} />
                </button>
              </div>

              {/* Today's Shift Attendance Log Strip */}
              <div className="pt-2 border-t border-[#ECE7DF] flex flex-col gap-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-[#7A746A] uppercase tracking-wider flex items-center gap-1">
                    <Clock size={11} className="text-[#0A0A0A]" />
                    <span>Today's Shift Log ({cafeDayLabel(cafeDate())})</span>
                  </span>
                  {todayItem ? (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1 ${
                        todayItem.status === 'on_floor'
                          ? 'bg-[#EAF5EE] text-[#23633E] border border-[#C6E7D1]'
                          : todayItem.status === 'on_break'
                          ? 'bg-[#FEF7E6] text-[#9A6A12] border border-[#FDE3A7]'
                          : todayItem.status === 'checked_out'
                          ? 'bg-[#EDF4FC] text-[#2A5A8F] border border-[#CDE0F7]'
                          : todayItem.status === 'on_leave'
                          ? 'bg-[#EDF4FC] text-[#2A5A8F] border border-[#CDE0F7]'
                          : 'bg-[#F6F2EA] text-[#7A746A] border border-[#ECE7DF]'
                      }`}
                    >
                      {todayItem.status === 'on_floor' && <span className="w-1.5 h-1.5 rounded-full bg-[#2F7D4F] pulse-dot-green" />}
                      {todayItem.status === 'on_break' && <Coffee size={10} className="text-[#E8B44A]" />}
                      {todayItem.status === 'checked_out' && <CheckCircle2 size={10} className="text-[#3E6FA8]" />}
                      <span>
                        {todayItem.status === 'on_floor'
                          ? 'On Floor'
                          : todayItem.status === 'on_break'
                          ? 'On Break'
                          : todayItem.status === 'checked_out'
                          ? 'Shift Completed'
                          : todayItem.status === 'on_leave'
                          ? 'On Leave'
                          : 'Not In Yet'}
                      </span>
                    </span>
                  ) : (
                    <span className="text-[10px] text-[#7A746A]">No log</span>
                  )}
                </div>

                <div className="flex items-center justify-between text-[11px] text-[#22201C] bg-[#FAF9F5] px-2.5 py-1.5 rounded-xl border border-[#ECE7DF]">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <div>
                      <span className="text-[#7A746A]">In: </span>
                      <strong className="font-semibold tabular-nums">
                        {todayItem?.checkInTime ? formatTime12(todayItem.checkInTime) : '—'}
                      </strong>
                      {checkInPunch?.distance_m != null && (
                        <span className="text-[10px] text-[#7A746A] ml-1">
                          (📍 {Math.round(checkInPunch.distance_m)}m)
                        </span>
                      )}
                    </div>

                    {breakStartPunch && (
                      <div>
                        <span className="text-[#7A746A]">Break: </span>
                        <strong className="font-semibold tabular-nums">
                          {formatTime12(breakStartPunch.timestamp)}
                          {breakEndPunch ? ` → ${formatTime12(breakEndPunch.timestamp)}` : ' (active)'}
                        </strong>
                      </div>
                    )}

                    <div>
                      <span className="text-[#7A746A]">Out: </span>
                      <strong className="font-semibold tabular-nums">
                        {todayItem?.checkOutTime ? formatTime12(todayItem.checkOutTime) : '—'}
                      </strong>
                      {checkOutPunch?.distance_m != null && (
                        <span className="text-[10px] text-[#7A746A] ml-1">
                          (📍 {Math.round(checkOutPunch.distance_m)}m)
                        </span>
                      )}
                    </div>
                  </div>

                  {todayItem?.checkInTime && (
                    <div className="font-bold text-[#2F7D4F] tabular-nums shrink-0 ml-1.5 text-[11px]">
                      {todayItem.status === 'checked_out' ? 'Total: ' : 'Live: '}
                      {formatDuration(todayItem.workedSeconds)}
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Row: Break Bank Pill & Immediate Redemption */}
              <div className="pt-2 border-t border-[#ECE7DF] flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <div
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold border transition-all ${
                      canRedeem
                        ? 'bg-[#EAF5EE] text-[#23633E] border-[#C6E7D1]'
                        : 'bg-[#F6F2EA] text-[#7A746A] border-[#ECE7DF]'
                    }`}
                  >
                    {/* 4 dots progress visual: ●●●○ */}
                    <span className="font-mono text-xs tracking-tight">
                      {'●'.repeat(Math.min(4, availableBreaks))}
                      {'○'.repeat(Math.max(0, 4 - availableBreaks))}
                    </span>
                    <span className="text-[11px]">
                      {availableBreaks} of {neededBreaks} banked
                    </span>
                  </div>

                  {availableBreaks > 4 && (
                    <span className="text-[10px] text-[#7A746A]">
                      ({availableBreaks - 4} will carry over)
                    </span>
                  )}
                </div>

                {/* Inline redemption buttons when 4 banked */}
                {canRedeem && (
                  <div className="flex items-center gap-1.5 animate-in fade-in zoom-in-95 duration-150">
                    <button
                      onClick={() => handleRedeemBreak(emp, 'pay')}
                      className="px-2.5 py-1 rounded-lg bg-[#2F7D4F] hover:bg-[#276842] text-white text-[11px] font-bold transition-all cursor-pointer shadow-xs active:scale-95"
                      title="Apply +1 Day Pay bonus to this month's payroll"
                    >
                      +1 Day Pay
                    </button>
                    <button
                      onClick={() => handleRedeemBreak(emp, 'leave')}
                      className="px-2.5 py-1 rounded-lg bg-[#4A7BB7] hover:bg-[#3E6FA8] text-white text-[11px] font-bold transition-all cursor-pointer shadow-xs active:scale-95"
                      title="Award +1 extra paid leave"
                    >
                      +1 Paid Leave
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Leave Approval Side Drawer (Staff Page) - Mobile Bottom Sheet / Desktop Drawer */}
      {activeLeaveDrawer && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center md:justify-end bg-black/40 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white w-full max-w-lg md:max-w-sm max-h-[90vh] md:h-full p-6 shadow-2xl flex flex-col justify-between border-t md:border-t-0 md:border-l border-[#E6E6E2] rounded-t-3xl md:rounded-none animate-in slide-in-from-bottom md:slide-in-from-right duration-200">
            {/* Mobile Drag Handle */}
            <div className="md:hidden w-12 h-1.5 bg-[#D4D4D0] rounded-full mx-auto mb-3" />
            <div className="space-y-5 overflow-y-auto">
              <div className="flex items-start justify-between pb-3 border-b border-[#ECE7DF]">
                <div>
                  <h3 className="text-lg font-bold text-[#22201C]">
                    Leave Request
                  </h3>
                  <p className="text-xs text-[#7A746A]">
                    {activeLeaveDrawer.employee.name} · {activeLeaveDrawer.employee.role}
                  </p>
                </div>
                <button
                  onClick={() => setActiveLeaveDrawer(null)}
                  className="p-1 rounded-full text-[#7A746A] hover:bg-[#F6F2EA] cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>

              {/* Request Info Card */}
              <div className="p-4 rounded-2xl bg-[#F6F2EA] space-y-3 border border-[#ECE7DF] text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[#7A746A]">Requested Dates:</span>
                  <span className="font-bold text-[#22201C] flex items-center gap-1">
                    <Calendar size={13} className="text-[#2F7D4F]" />
                    {activeLeaveDrawer.request.start_date}
                    {activeLeaveDrawer.request.end_date !== activeLeaveDrawer.request.start_date && (
                      ` → ${activeLeaveDrawer.request.end_date}`
                    )}
                    {' '}({activeLeaveDrawer.request.days_count} {activeLeaveDrawer.request.days_count === 1 ? 'day' : 'days'})
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[#7A746A]">Leave Type:</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      activeLeaveDrawer.request.is_paid
                        ? 'bg-[#EDF4FC] text-[#2A5A8F] border border-[#CDE0F7]'
                        : 'bg-[#FDF0ED] text-[#A8382B] border border-[#F8D0C8]'
                    }`}
                  >
                    {activeLeaveDrawer.request.is_paid ? 'Paid Leave' : 'Unpaid Leave'}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[#7A746A]">Paid Leaves Left:</span>
                  <span className="font-bold text-[#22201C]">
                    2 of 3 remaining
                  </span>
                </div>

                <div className="pt-2 border-t border-[#ECE7DF]">
                  <span className="text-[#7A746A] block mb-1">Reason:</span>
                  <p className="text-[#22201C] italic bg-white p-2.5 rounded-xl border border-[#ECE7DF]">
                    "{activeLeaveDrawer.request.reason || 'No reason provided'}"
                  </p>
                </div>
              </div>
            </div>

            {/* Actions: Approve / Deny + WhatsApp Message Button */}
            <div className="space-y-2.5 pt-4 border-t border-[#ECE7DF]">
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => handleReviewLeave('approved')}
                  className="glass-btn-primary min-h-[44px] py-2.5 rounded-xl text-white text-xs font-bold transition-all cursor-pointer shadow-xs active:scale-95"
                >
                  Approve Leave
                </button>
                <button
                  onClick={() => handleReviewLeave('denied')}
                  className="glass-btn min-h-[44px] py-2.5 rounded-xl text-[#A8382B] border border-[#F8D0C8] text-xs font-bold transition-all cursor-pointer"
                >
                  Deny
                </button>
              </div>

              {/* WhatsApp message link */}
              <a
                href={`https://wa.me/91${activeLeaveDrawer.employee.phone}?text=${encodeURIComponent(
                  `Hi ${activeLeaveDrawer.employee.name.split(' ')[0]}, about your leave request for ${activeLeaveDrawer.request.start_date}...`
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[44px] py-2.5 rounded-xl bg-[#25D366]/10 hover:bg-[#25D366]/20 text-[#128C7E] border border-[#25D366]/30 text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer"
              >
                <MessageCircle size={15} />
                <span>Message on WhatsApp</span>
              </a>
            </div>
          </div>
        </div>
      )}

      {/* Edit Staff Modal / Bottom Sheet */}
      {editingEmp && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center p-0 md:p-4 bg-black/40 backdrop-blur-xs">
          <div className="bg-white rounded-t-3xl md:rounded-2xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto warm-card animate-in slide-in-from-bottom md:zoom-in-95 duration-150">
            {/* Mobile Drag Handle */}
            <div className="md:hidden w-12 h-1.5 bg-[#D4D4D0] rounded-full mx-auto mb-3" />
            <div className="flex items-center justify-between pb-3 border-b border-[#ECE7DF]">
              <div>
                <h3 className="text-lg font-bold text-[#22201C]">
                  Edit Staff Member
                </h3>
                <p className="text-xs text-[#7A746A]">{editingEmp.name}</p>
              </div>
              <button onClick={() => setEditingEmp(null)} className="p-2 text-[#7A746A] cursor-pointer">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="mt-4 space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-[#7A746A] mb-1">Full Name</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF] text-[#22201C]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#7A746A] mb-1">Role / Station</label>
                  <input
                    type="text"
                    value={editRole}
                    onChange={(e) => setEditRole(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF] text-[#22201C]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#7A746A] mb-1">Phone Number</label>
                  <input
                    type="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF] text-[#22201C]"
                  />
                </div>
              </div>

              {/* Pay Type Toggle: Daily wage | Monthly salary */}
              <div className="p-3.5 rounded-2xl bg-[#F6F2EA] space-y-2 border border-[#ECE7DF]">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#22201C]">Pay Contract Type</span>
                  <div className="flex bg-white p-0.5 rounded-xl border border-[#ECE7DF]">
                    <button
                      type="button"
                      onClick={() => setEditPayType('daily')}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                        editPayType === 'daily'
                          ? 'bg-[#2F7D4F] text-white shadow-xs'
                          : 'text-[#7A746A] hover:text-[#22201C]'
                      }`}
                    >
                      Daily Wage
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditPayType('monthly')}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                        editPayType === 'monthly'
                          ? 'bg-[#2F7D4F] text-white shadow-xs'
                          : 'text-[#7A746A] hover:text-[#22201C]'
                      }`}
                    >
                      Monthly Salary
                    </button>
                  </div>
                </div>

                {editPayType === 'daily' ? (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">
                      Daily Wage (₹ / day)
                    </label>
                    <input
                      type="number"
                      value={editDailyWage}
                      onChange={(e) => setEditDailyWage(Number(e.target.value))}
                      step="25"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
                    />
                    <p className="text-[10px] text-[#7A746A] mt-1">
                      Equivalent ≈ {formatINR(editDailyWage * 30)}/month (30-day calculation)
                    </p>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">
                      Monthly Base Salary (₹ / month)
                    </label>
                    <input
                      type="number"
                      value={editMonthlySalary}
                      onChange={(e) => setEditMonthlySalary(Number(e.target.value))}
                      step="500"
                      className="w-full px-3 py-2 rounded-xl bg-white border border-[#ECE7DF] font-bold text-sm"
                    />
                    <p className="text-[10px] text-[#7A746A] mt-1">
                      Daily rate ≈ ₹{Math.round(editMonthlySalary / 30)}/day
                    </p>
                  </div>
                )}
              </div>

              {renderScheduleFields(
                editShiftStart,
                setEditShiftStart,
                editShiftEnd,
                setEditShiftEnd,
                editHasBreak,
                setEditHasBreak,
                editBreakMinutes,
                setEditBreakMinutes,
                editBreakStart,
                setEditBreakStart
              )}

              <label className="flex items-center gap-3 min-h-[44px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={editSkipGeo}
                  onChange={(e) => setEditSkipGeo(e.target.checked)}
                  className="w-5 h-5 accent-[#2F7D4F] cursor-pointer"
                />
                <span className="font-bold text-[#22201C]">
                  No location lock for this person
                  <span className="block text-[10px] font-normal text-[#7A746A]">
                    They can start shift and break from anywhere. Their time is still recorded.
                  </span>
                </span>
              </label>

              {/* Active Status */}
              <div>
                <label className="block font-semibold text-[#7A746A] mb-1">Status</label>
                <select
                  value={editActive}
                  onChange={(e) => setEditActive(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF] text-[#22201C]"
                >
                  <option value={1}>Active Staff</option>
                  <option value={0}>Inactive / Left</option>
                </select>
              </div>

              <div className="pt-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={saving}
                  className="min-h-[44px] px-3 py-2 rounded-xl text-[#B42318] hover:bg-[#FDF0ED] font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 size={14} />
                  <span>Remove</span>
                </button>
                <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingEmp(null)}
                  className="glass-btn min-h-[44px] px-4 py-2 text-[#7A746A] hover:text-[#0A0A0A] cursor-pointer rounded-xl font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="glass-btn-primary min-h-[44px] px-5 py-2 rounded-xl text-white font-bold cursor-pointer shadow-xs active:scale-95"
                >
                  {saving ? 'Saving...' : 'Save Changes'}
                </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Staff Modal / Bottom Sheet */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center p-0 md:p-4 bg-black/40 backdrop-blur-xs">
          <div className="bg-white rounded-t-3xl md:rounded-2xl p-6 w-full max-w-md max-h-[90vh] overflow-y-auto warm-card animate-in slide-in-from-bottom md:zoom-in-95 duration-150">
            {/* Mobile Drag Handle */}
            <div className="md:hidden w-12 h-1.5 bg-[#D4D4D0] rounded-full mx-auto mb-3" />
            <div className="flex items-center justify-between pb-3 border-b border-[#ECE7DF]">
              <h3 className="text-lg font-bold text-[#22201C]">
                Add New Staff Member
              </h3>
              <button onClick={() => setAddModalOpen(false)} className="p-2 text-[#7A746A] cursor-pointer">
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddEmployee} className="mt-4 space-y-3.5 text-xs">
              <div>
                <label className="block font-semibold text-[#7A746A] mb-1">Name</label>
                <input
                  type="text"
                  placeholder="e.g. Sana Sheikh"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-[#7A746A] mb-1">Role</label>
                  <input
                    type="text"
                    value={newRole}
                    onChange={(e) => setNewRole(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#7A746A] mb-1">Phone</label>
                  <input
                    type="tel"
                    placeholder="Optional"
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-[#F6F2EA] border border-[#ECE7DF]"
                  />
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-[#F6F2EA] border border-[#ECE7DF] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold">Contract</span>
                  <div className="flex bg-white p-0.5 rounded-lg border border-[#ECE7DF]">
                    <button
                      type="button"
                      onClick={() => setNewPayType('daily')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                        newPayType === 'daily' ? 'bg-[#0A0A0A] text-white' : 'text-[#7A746A]'
                      }`}
                    >
                      Daily
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewPayType('monthly')}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                        newPayType === 'monthly' ? 'bg-[#0A0A0A] text-white' : 'text-[#7A746A]'
                      }`}
                    >
                      Monthly
                    </button>
                  </div>
                </div>

                {newPayType === 'daily' ? (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Daily Wage (₹/day)</label>
                    <input
                      type="number"
                      value={newDailyWage}
                      onChange={(e) => setNewDailyWage(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-xl bg-white border border-[#ECE7DF]"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#7A746A] mb-1">Monthly Salary (₹/month)</label>
                    <input
                      type="number"
                      value={newMonthlySalary}
                      onChange={(e) => setNewMonthlySalary(Number(e.target.value))}
                      className="w-full px-3 py-1.5 rounded-xl bg-white border border-[#ECE7DF]"
                    />
                  </div>
                )}
              </div>

              {renderScheduleFields(
                newShiftStart,
                setNewShiftStart,
                newShiftEnd,
                setNewShiftEnd,
                newHasBreak,
                setNewHasBreak,
                newBreakMinutes,
                setNewBreakMinutes,
                newBreakStart,
                setNewBreakStart
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="glass-btn min-h-[44px] px-4 py-2 text-[#7A746A] hover:text-[#0A0A0A] cursor-pointer rounded-xl font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="glass-btn-primary min-h-[44px] px-5 py-2 rounded-xl text-white font-bold cursor-pointer shadow-xs active:scale-95"
                >
                  {saving ? 'Adding...' : 'Add Employee'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
