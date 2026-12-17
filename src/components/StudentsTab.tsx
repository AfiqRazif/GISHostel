import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  BedDouble,
  Building2,
  CalendarCheck2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Filter,
  LogOut,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import {
  BATCH_PAST_PAYMENT_METHODS,
  calculateFirstMonthDefaults,
  calculateMonthInstallmentStatus,
  calculateStudentBilling,
  CHECK_OUT_REASONS,
  CheckOutReason,
  DepositDisposition,
  enumerateMonthsISO,
  FIELD_LIMITS,
  formatRM,
  formatTimestamp,
  getCheckOutReasonBadgeStyle,
  getCheckOutReasonShortLabel,
  getCurrentMonthISO,
  getDefaultUpfrontFees,
  getNormalizedStayHistory,
  getPaymentBankRef,
  getPaymentReceiptNo,
  getPhysicalReceiptStatus,
  getRentRefundWaivedAmount,
  getTodayISO,
  HOSTEL_LOCATIONS,
  isRentCreditType,
  isRoomDecommissioned,
  normalizeAssignableOccupancyMode,
  OCCUPANCY_MODES,
  OccupancyMode,
  OCCUPANT_TYPES,
  OccupantType,
  Payment,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PAYMENT_TYPES,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
  PhysicalReceiptStatus,
  PROGRAMS,
  ProgramType,
  REBATE_REASONS,
  ResidentHostelLocation,
  resolveBedsOccupiedCount,
  resolveCheckOutReason,
  resolveOccupantType,
  Room,
  StaffRole,
  StayHistorySegment,
  STUDENT_STATUSES,
  Student,
  StudentStatus,
  toLegacyResidentType,
  UpfrontFeeStatus,
} from '../types/hostel';
import {
  assignRoomToStudent,
  batchCreatePastPayments,
  createPayment,
  deletePayment,
  DepositRefundPolicyStatus,
  evaluateDepositRefundEligibility,
  formatMonthShortLabel,
  getStudentMonthlyLedger,
  getUnitAvailabilityForRoom,
  normalizeRoomIdKey,
  registerStudent,
  remapOrphanRoomId,
  saveStudentStayHistory,
  scanUnmatchedRoomReferences,
  transferStudentRoom,
  UnmatchedRoomReferenceSummary,
  updateCheckedOutDepositDisposition,
  updatePayment,
  updateStudentRecord,
  updateStudentUpfrontFees,
} from '../lib/hostelService';
import {
  buildResidenceRosterDataset,
  exportResidenceRosterCsv,
  exportResidenceRosterExcel,
  formatMoney2,
  RosterOrientation,
  RosterOutputFormat,
  RosterResidenceOption,
  RosterResidentScope,
} from '../lib/residenceRosterExport';
import { BulkImportModal } from './BulkImportModal';
import { StatusBadge } from './StatusBadge';

const TRANSFER_REASONS = [
  'Student Request',
  'Maintenance / Unit Upgrade',
  'Disciplinary / Admin Relocation',
  'Other',
] as const;

const FULL_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function formatMonthFullLabel(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec((ym || '').trim());
  if (!match) return ym;
  const year = match[1];
  const idx = Number(match[2]) - 1;
  const name = FULL_MONTH_NAMES[idx] || match[2];
  return `${name} ${year}`;
}

interface StudentsTabProps {
  students: Student[];
  rooms: Room[];
  payments: Payment[];
  staffName?: string;
  staffEmail: string;
  staffRole: StaffRole;
  loading: boolean;
  openDepositClearanceNonce?: number;
}

export function StudentsTab({
  students,
  rooms,
  payments,
  staffName,
  staffEmail,
  staffRole,
  loading,
  openDepositClearanceNonce,
}: StudentsTabProps) {
  const isMasterAdmin = staffRole === 'Master Admin';
  const isViewer = staffRole === 'Viewer';
  const [activeSubView, setActiveSubView] = useState<'all' | 'deposit-clearance'>('all');
  const [clearanceStatusFilter, setClearanceStatusFilter] = useState<
    'Pending' | 'Refunded' | 'Forfeited' | 'All'
  >('Pending');
  const [clearanceSearchQuery, setClearanceSearchQuery] = useState('');
  const [clearanceLocationFilter, setClearanceLocationFilter] = useState<
    'All' | ResidentHostelLocation
  >('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [locationFilter, setLocationFilter] = useState<'All' | ResidentHostelLocation>('All');
  const [occupantTypeFilter, setOccupantTypeFilter] = useState<'All' | OccupantType>('All');
  const [statusFilter, setStatusFilter] = useState<
    'All' | StudentStatus | 'Room Unassigned' | 'Pending Upfront Fees'
  >('All');
  const [checkOutReasonFilter, setCheckOutReasonFilter] = useState<
    'All' | CheckOutReason
  >('All');

  // Register modal state
  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importModalType, setImportModalType] = useState<'students' | 'tenancyHistory'>('students');

  // Residence Roster & Balances export / print modal state
  const [showRosterModal, setShowRosterModal] = useState(false);
  const [rosterResidence, setRosterResidence] =
    useState<RosterResidenceOption>('All Residences');
  const [rosterScope, setRosterScope] =
    useState<RosterResidentScope>('Active Only');
  const [rosterFormat, setRosterFormat] =
    useState<RosterOutputFormat>('xlsx');
  const [rosterOrientation, setRosterOrientation] =
    useState<RosterOrientation>('landscape');
  const [rosterExporting, setRosterExporting] = useState(false);
  const [rosterError, setRosterError] = useState<string | null>(null);
  const [regStudentId, setRegStudentId] = useState('');
  const [regFullName, setRegFullName] = useState('');
  const [regOccupantType, setRegOccupantType] = useState<OccupantType>('Student');
  const [regOccupancyMode, setRegOccupancyMode] = useState<OccupancyMode>('Single Bed');
  const [regBedsOccupied, setRegBedsOccupied] = useState('1');
  const [regStatus, setRegStatus] = useState<'Active' | 'Checked-Out'>('Active');
  const [regPhone, setRegPhone] = useState('');
  const [regEmergency, setRegEmergency] = useState('');
  const [regProgram, setRegProgram] = useState<ProgramType>('Diploma');
  const [regRoomId, setRegRoomId] = useState('');
  const [regCheckInDate, setRegCheckInDate] = useState(getTodayISO());
  const [regCheckOutDate, setRegCheckOutDate] = useState(getTodayISO());
  const [regCheckOutReason, setRegCheckOutReason] =
    useState<CheckOutReason>('Ended Studies');
  const [regCheckOutNotes, setRegCheckOutNotes] = useState('');
  const [regExpectedDeposit, setRegExpectedDeposit] = useState('300');
  const [regDepositPaid, setRegDepositPaid] = useState('0');
  const [regExpectedRegFee, setRegExpectedRegFee] = useState('50');
  const [regRegFeePaidNow, setRegRegFeePaidNow] = useState('0');
  const [regUpfrontFeeNotes, setRegUpfrontFeeNotes] = useState('');
  const [regExpectedUpfrontManual, setRegExpectedUpfrontManual] = useState(false);
  const [regStandardRate, setRegStandardRate] = useState('250');
  const [regMonthlyRebate, setRegMonthlyRebate] = useState('0');
  const [regRebateReason, setRegRebateReason] = useState('None');
  const [regFirstMonthCharge, setRegFirstMonthCharge] = useState('250');
  const [regFirstMonthNote, setRegFirstMonthNote] = useState('Standard Full Month');
  const [regFirstMonthManual, setRegFirstMonthManual] = useState(false);

  // Edit / Check-Out modal state
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editOccupantType, setEditOccupantType] = useState<OccupantType>('Student');
  const [editOccupancyMode, setEditOccupancyMode] = useState<OccupancyMode>('Single Bed');
  const [editBedsOccupied, setEditBedsOccupied] = useState('1');
  const [editPhone, setEditPhone] = useState('');
  const [editEmergency, setEditEmergency] = useState('');
  const [editProgram, setEditProgram] = useState<ProgramType>('Diploma');
  const [editStatus, setEditStatus] = useState<StudentStatus>('Active');
  const [editCheckInDate, setEditCheckInDate] = useState('');
  const [editCheckOutDate, setEditCheckOutDate] = useState('');
  const [editCheckOutReason, setEditCheckOutReason] = useState<
    CheckOutReason | ''
  >('');
  const [editCheckOutNotes, setEditCheckOutNotes] = useState('');
  const [editForfeitDepositForMia, setEditForfeitDepositForMia] =
    useState(false);
  const [editExpectedDeposit, setEditExpectedDeposit] = useState('300');
  const [editDepositPaid, setEditDepositPaid] = useState('0');
  const [editDepositDisposition, setEditDepositDisposition] =
    useState<DepositDisposition>('Held');
  const [editDepositDispositionDate, setEditDepositDispositionDate] = useState('');
  const [editDepositDispositionNotes, setEditDepositDispositionNotes] = useState('');
  const [editExpectedRegFee, setEditExpectedRegFee] = useState('50');
  const [editUpfrontFeeNotes, setEditUpfrontFeeNotes] = useState('');
  const [editStandardRate, setEditStandardRate] = useState('250');
  const [editMonthlyRebate, setEditMonthlyRebate] = useState('0');
  const [editRebateReason, setEditRebateReason] = useState('None');
  const [editFirstMonthCharge, setEditFirstMonthCharge] = useState('250');
  const [editFirstMonthNote, setEditFirstMonthNote] = useState('Standard Full Month');
  const [editFirstMonthManual, setEditFirstMonthManual] = useState(false);
  const [editNewRoomId, setEditNewRoomId] = useState('');

  // Transfer Room modal state
  const [transferStudent, setTransferStudent] = useState<Student | null>(null);
  const [transferDate, setTransferDate] = useState(getTodayISO());
  const [transferNewRoomId, setTransferNewRoomId] = useState('');
  const [transferOccupancyMode, setTransferOccupancyMode] =
    useState<OccupancyMode>('Single Bed');
  const [transferBedsOccupied, setTransferBedsOccupied] = useState('1');
  const [transferStdRate, setTransferStdRate] = useState('250');
  const [keepExistingRebate, setKeepExistingRebate] = useState(true);
  const [transferMonthlyRebate, setTransferMonthlyRebate] = useState('0');
  const [transferRebateReason, setTransferRebateReason] = useState('None');
  const [transferReason, setTransferReason] = useState<string>('Student Request');
  const [transferCustomReason, setTransferCustomReason] = useState('');

  // View Statement modal state
  const [statementStudent, setStatementStudent] = useState<Student | null>(null);
  const [editingStmtUpfront, setEditingStmtUpfront] = useState(false);
  const [stmtExpectedDeposit, setStmtExpectedDeposit] = useState('300');
  const [stmtExpectedRegFee, setStmtExpectedRegFee] = useState('50');
  const [stmtUpfrontNotes, setStmtUpfrontNotes] = useState('');
  const [stmtDepositDisposition, setStmtDepositDisposition] =
    useState<DepositDisposition>('Held');
  const [stmtDepositDispositionDate, setStmtDepositDispositionDate] = useState('');
  const [stmtDepositDispositionNotes, setStmtDepositDispositionNotes] = useState('');
  const [stmtLedgerTypeFilter, setStmtLedgerTypeFilter] = useState<'All' | PaymentType>('All');

  // Direct Assign Room modal state (for unassigned students)
  const [assigningStudent, setAssigningStudent] = useState<Student | null>(null);
  const [assignRoomId, setAssignRoomId] = useState('');
  const [assignPlacementDate, setAssignPlacementDate] = useState(getTodayISO());
  const [assignOccupancyMode, setAssignOccupancyMode] =
    useState<OccupancyMode>('Single Bed');
  const [assignBedsOccupied, setAssignBedsOccupied] = useState('1');
  const [assignStdRate, setAssignStdRate] = useState('250');
  const [assignRebate, setAssignRebate] = useState('0');
  const [assignRebateReason, setAssignRebateReason] = useState('None');

  // Statement: Add / Edit / Delete Stay History Segment state
  const [stayModalOpen, setStayModalOpen] = useState(false);
  const [editingStaySegment, setEditingStaySegment] =
    useState<StayHistorySegment | null>(null);
  const [stayRoomInputMode, setStayRoomInputMode] = useState<'select' | 'custom'>(
    'select'
  );
  const [stayRoomId, setStayRoomId] = useState('');
  const [stayLocation, setStayLocation] =
    useState<ResidentHostelLocation>('Apartment Desa Jati 2');
  const [stayOccupancyMode, setStayOccupancyMode] =
    useState<OccupancyMode>('Single Bed');
  const [stayBedsOccupied, setStayBedsOccupied] = useState('1');
  const [stayStartDate, setStayStartDate] = useState(getTodayISO());
  const [stayIsOngoing, setStayIsOngoing] = useState(false);
  const [stayEndDate, setStayEndDate] = useState(getTodayISO());
  const [stayStdRate, setStayStdRate] = useState('250');
  const [stayRebate, setStayRebate] = useState('0');
  const [stayFirstMonthCharge, setStayFirstMonthCharge] = useState('250');
  const [stayFirstMonthManual, setStayFirstMonthManual] = useState(false);
  const [stayReason, setStayReason] = useState('Historical Stay');
  const [deletingStaySegment, setDeletingStaySegment] =
    useState<StayHistorySegment | null>(null);

  // Statement: Record / Backdate / Edit / Delete Payment state
  const [stmtPaymentModalOpen, setStmtPaymentModalOpen] = useState(false);
  const [stmtEditingPayment, setStmtEditingPayment] = useState<Payment | null>(
    null
  );
  const [stmtDeletingPayment, setStmtDeletingPayment] = useState<Payment | null>(
    null
  );
  const [stmtBillingMonth, setStmtBillingMonth] = useState(getCurrentMonthISO());
  const [stmtPaymentType, setStmtPaymentType] =
    useState<PaymentType>('Monthly Rent');
  const [stmtAmount, setStmtAmount] = useState('250');
  const [stmtMethod, setStmtMethod] = useState<PaymentMethod>('Online Transfer');
  const [stmtBankRefNo, setStmtBankRefNo] = useState('');
  const [stmtPaymentDate, setStmtPaymentDate] = useState(getTodayISO());
  const [stmtStatus, setStmtStatus] = useState<PaymentStatus>('Paid');
  const [stmtPhysStatus, setStmtPhysStatus] =
    useState<PhysicalReceiptStatus>('Issued');
  const [stmtPhysNo, setStmtPhysNo] = useState('');
  const [stmtNotes, setStmtNotes] = useState('');
  const [stmtApplyLeniencyWaiver, setStmtApplyLeniencyWaiver] = useState(true);

  // Statement: Master-Admin Batch Add Past Payments & Settle Balance state
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const [batchSelectedMonths, setBatchSelectedMonths] = useState<
    Record<string, boolean>
  >({});
  const [batchAmounts, setBatchAmounts] = useState<Record<string, string>>({});
  const [batchPaymentMethod, setBatchPaymentMethod] = useState<PaymentMethod>(
    'Historical Migration'
  );
  const [batchBankRefNo, setBatchBankRefNo] = useState('HIST-MIGRATION');
  const [batchPhysStatus, setBatchPhysStatus] =
    useState<PhysicalReceiptStatus>('Issued');
  const [batchPhysNo, setBatchPhysNo] = useState('');
  const [batchNotes, setBatchNotes] = useState(
    'Historical monthly payment migration'
  );
  const [settleBalanceConfirmOpen, setSettleBalanceConfirmOpen] =
    useState(false);
  const [whatsAppCopied, setWhatsAppCopied] = useState(false);
  const [previewDemandNotice, setPreviewDemandNotice] = useState(false);
  const [showFullPaymentHistory, setShowFullPaymentHistory] = useState(false);

  // Checked-Out Deposit Clearance Decision Modal state
  const [clearanceDecisionModal, setClearanceDecisionModal] = useState<{
    mode: 'refund' | 'forfeit';
    student: Student;
    depositAmount: number;
    outstandingRent: number;
    policyStatus: DepositRefundPolicyStatus;
    stayDurationLabel: string;
    isAutoEligible: boolean;
  } | null>(null);
  const [clearanceDecisionDate, setClearanceDecisionDate] = useState(getTodayISO());
  const [clearanceRefNo, setClearanceRefNo] = useState('');
  const [clearanceNote, setClearanceNote] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);
  const [remapTargets, setRemapTargets] = useState<Record<string, string>>({});
  const [remappingRoomId, setRemappingRoomId] = useState<string | null>(null);
  const [remapError, setRemapError] = useState<string | null>(null);
  const [orphanStudentFilter, setOrphanStudentFilter] = useState<{
    roomId: string;
    studentIds: string[];
  } | null>(null);

  useEffect(() => {
    if (openDepositClearanceNonce && openDepositClearanceNonce > 0) {
      setActiveSubView('deposit-clearance');
      setClearanceStatusFilter('Pending');
    }
  }, [openDepositClearanceNonce]);

  const allRoomsSorted = useMemo(() => {
    return [...rooms].sort((a, b) => a.roomId.localeCompare(b.roomId));
  }, [rooms]);

  const vacantRooms = useMemo(() => {
    return allRoomsSorted.filter(
      (r) => r.status === 'Vacant' && !isRoomDecommissioned(r)
    );
  }, [allRoomsSorted]);

  const registerRoomChoices = useMemo(() => {
    return regStatus === 'Checked-Out'
      ? allRoomsSorted.filter((r) => !isRoomDecommissioned(r))
      : vacantRooms;
  }, [regStatus, allRoomsSorted, vacantRooms]);

  const selectedRegisterRoom = useMemo(() => {
    return registerRoomChoices.find((r) => r.roomId === regRoomId) || null;
  }, [registerRoomChoices, regRoomId]);

  const regUnitAvailability = useMemo(
    () => getUnitAvailabilityForRoom(selectedRegisterRoom, rooms),
    [selectedRegisterRoom, rooms]
  );

  const regSiblingVacantBeds = useMemo(() => {
    if (!selectedRegisterRoom || regStatus !== 'Active') {
      return [];
    }
    const allVacantSiblings = rooms
      .filter(
        (r) =>
          r.roomId !== selectedRegisterRoom.roomId &&
          r.location === selectedRegisterRoom.location &&
          r.block === selectedRegisterRoom.block &&
          r.unitNo === selectedRegisterRoom.unitNo &&
          r.status === 'Vacant' &&
          !isRoomDecommissioned(r)
      )
      .sort((a, b) => a.bedSlot.localeCompare(b.bedSlot, undefined, { numeric: true }));

    if (regOccupancyMode === 'Whole Unit Exclusive') {
      return allVacantSiblings;
    }
    if (regOccupancyMode === 'Custom Multi-Bed') {
      const requested = Math.max(1, Math.floor(Number(regBedsOccupied) || 2));
      return allVacantSiblings.slice(0, Math.max(0, requested - 1));
    }
    return [];
  }, [rooms, selectedRegisterRoom, regStatus, regOccupancyMode, regBedsOccupied]);

  const regEffectiveFee = useMemo(() => {
    const std = Number(regStandardRate) || 0;
    const reb = Number(regMonthlyRebate) || 0;
    return Math.max(0, Math.round((std - reb) * 100) / 100);
  }, [regStandardRate, regMonthlyRebate]);

  const editEffectiveFee = useMemo(() => {
    const std = Number(editStandardRate) || 0;
    const reb = Number(editMonthlyRebate) || 0;
    return Math.max(0, Math.round((std - reb) * 100) / 100);
  }, [editStandardRate, editMonthlyRebate]);

  const billingByStudentId = useMemo(() => {
    const map = new Map<string, ReturnType<typeof calculateStudentBilling>>();
    for (const s of students) {
      map.set(s.studentId, calculateStudentBilling(s, payments));
    }
    return map;
  }, [students, payments]);

  const rosterDataset = useMemo(() => {
    if (!showRosterModal) return null;
    return buildResidenceRosterDataset(
      students,
      payments,
      rosterResidence,
      rosterScope
    );
  }, [showRosterModal, students, payments, rosterResidence, rosterScope]);

  const handleOpenRosterModal = () => {
    const defaultResidence: RosterResidenceOption =
      locationFilter === 'Apartment Desa Jati 2' ||
      locationFilter === 'Nilai Square'
        ? locationFilter
        : 'All Residences';
    setRosterResidence(defaultResidence);
    setRosterScope('Active Only');
    setRosterFormat('xlsx');
    setRosterOrientation('landscape');
    setRosterError(null);
    setShowRosterModal(true);
  };

  const handleExecuteRosterExport = async () => {
    if (!rosterDataset) return;
    setRosterError(null);

    if (rosterFormat === 'print') {
      window.requestAnimationFrame(() => {
        window.print();
      });
      return;
    }

    if (rosterFormat === 'csv') {
      try {
        const filename = exportResidenceRosterCsv(rosterDataset);
        setFeedbackBanner(
          `Downloaded ${filename} (${rosterDataset.totals.count} resident${rosterDataset.totals.count === 1 ? '' : 's'}).`
        );
        setShowRosterModal(false);
      } catch (err) {
        setRosterError(
          err instanceof Error ? err.message : 'Failed to export CSV roster.'
        );
      }
      return;
    }

    setRosterExporting(true);
    try {
      const filename = await exportResidenceRosterExcel(
        rosterDataset,
        rosterOrientation
      );
      setFeedbackBanner(
        `Downloaded ${filename} (${rosterDataset.totals.count} resident${rosterDataset.totals.count === 1 ? '' : 's'}, A4 ${rosterOrientation === 'landscape' ? 'Landscape' : 'Portrait'} print setup).`
      );
      setShowRosterModal(false);
    } catch (err) {
      setRosterError(
        err instanceof Error ? err.message : 'Failed to export Excel roster.'
      );
    } finally {
      setRosterExporting(false);
    }
  };

  const liveStatementStudent = useMemo(() => {
    if (!statementStudent) return null;
    return (
      students.find((s) => s.studentId === statementStudent.studentId) ||
      statementStudent
    );
  }, [statementStudent, students]);

  const statementBilling = useMemo(() => {
    if (!liveStatementStudent) return null;
    return (
      billingByStudentId.get(liveStatementStudent.studentId) ||
      calculateStudentBilling(liveStatementStudent, payments)
    );
  }, [liveStatementStudent, billingByStudentId, payments]);

  const statementPayments = useMemo(() => {
    if (!liveStatementStudent) return [];
    return payments
      .filter((p) => p.studentId === liveStatementStudent.studentId)
      .sort((a, b) => {
        const dCmp = (b.paymentDate || '').localeCompare(a.paymentDate || '');
        if (dCmp !== 0) return dCmp;
        return (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0);
      });
  }, [liveStatementStudent, payments]);

  const filteredStatementPayments = useMemo(() => {
    if (stmtLedgerTypeFilter === 'All') return statementPayments;
    return statementPayments.filter(
      (p) => p.paymentType === stmtLedgerTypeFilter
    );
  }, [statementPayments, stmtLedgerTypeFilter]);

  const statementMonthlyLedger = useMemo(() => {
    if (!liveStatementStudent) return [];
    return getStudentMonthlyLedger(liveStatementStudent, payments);
  }, [liveStatementStudent, payments]);

  const statementUnpaidRows = useMemo(() => {
    return statementMonthlyLedger.filter((row) => row.balance > 0.009);
  }, [statementMonthlyLedger]);

  const handleCopyWhatsAppReminder = async () => {
    if (!liveStatementStudent || !statementBilling) {
      return;
    }
    const unitLabel = liveStatementStudent.assignedRoomId || 'Room Unassigned';
    const hostelLabel = liveStatementStudent.hostelLocation || 'Unassigned';
    const totalCombinedDue =
      Math.round(
        (statementBilling.outstandingBalance +
          statementBilling.depositPending +
          statementBilling.registrationFeePending) *
          100
      ) / 100;

    const lines: string[] = [
      '*GLOBAL INSTITUTE OF STUDIES (GIS) NILAI*',
      '*Hostel Payment Notice & Balance Summary*',
      '',
      `Resident: *${liveStatementStudent.fullName}* (${liveStatementStudent.studentId})`,
      `Unit: ${unitLabel} (${hostelLabel})`,
      `Status: ${liveStatementStudent.status}`,
    ];

    if (totalCombinedDue <= 0.009) {
      lines.push(
        '',
        'All Hostel Rental Payments Are Up to Date — RM 0.00 Outstanding.'
      );
      if (statementBilling.creditBalance > 0.009) {
        lines.push(
          `Advance Rent Credit Available: ${formatRM(statementBilling.creditBalance)}`
        );
      }
    } else {
      if (statementUnpaidRows.length > 0) {
        lines.push('', '*Unpaid / Incomplete Rental Months:*');
        for (const row of statementUnpaidRows) {
          const monthLabel = formatMonthFullLabel(row.month);
          const statusNote =
            row.paid <= 0.009
              ? 'Unpaid'
              : `Incomplete - Paid ${formatRM(row.paid)} of ${formatRM(row.expected)}`;
          lines.push(`• ${monthLabel}: ${formatRM(row.balance)} (${statusNote})`);
        }
        lines.push(
          `Total Rental Outstanding: ${formatRM(statementBilling.outstandingBalance)}`
        );
      } else {
        lines.push('', 'Monthly Hostel Rental: Up to Date (RM 0.00 Outstanding)');
      }

      if (
        statementBilling.depositPending > 0.009 ||
        statementBilling.registrationFeePending > 0.009
      ) {
        lines.push('', '*Other Pending Fees:*');
        if (statementBilling.depositPending > 0.009) {
          lines.push(
            `• Pending Hostel Deposit: ${formatRM(statementBilling.depositPending)}`
          );
        }
        if (statementBilling.registrationFeePending > 0.009) {
          lines.push(
            `• Pending Hostel Registration Fee: ${formatRM(statementBilling.registrationFeePending)}`
          );
        }
      }

      lines.push('', `*Total Amount Payable: ${formatRM(totalCombinedDue)}*`);
      lines.push(
        '',
        'Kindly arrange settlement via DuitNow QR or Bank Transfer and send your receipt slip with your Name & Student ID to GIS Nilai Hostel Administration.'
      );
    }

    lines.push(`Date: ${getTodayISO()}`);

    const text = lines.join('\n');
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }

    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }

    if (copied) {
      setWhatsAppCopied(true);
      window.setTimeout(() => setWhatsAppCopied(false), 2500);
    }
  };

  const transferVacantChoices = useMemo(() => {
    if (!transferStudent) return vacantRooms;
    return vacantRooms.filter((r) => r.roomId !== transferStudent.assignedRoomId);
  }, [vacantRooms, transferStudent]);

  const selectedTransferRoom = useMemo(() => {
    return (
      transferVacantChoices.find((r) => r.roomId === transferNewRoomId) || null
    );
  }, [transferVacantChoices, transferNewRoomId]);

  const transferUnitAvailability = useMemo(
    () =>
      getUnitAvailabilityForRoom(
        selectedTransferRoom,
        rooms,
        transferStudent?.studentId,
        transferStudent?.occupancyMode
      ),
    [selectedTransferRoom, rooms, transferStudent]
  );

  const transferExclusiveSiblings = useMemo(() => {
    if (!selectedTransferRoom) return [];
    const allVacantSiblings = rooms
      .filter(
        (r) =>
          r.roomId !== selectedTransferRoom.roomId &&
          r.location === selectedTransferRoom.location &&
          r.block === selectedTransferRoom.block &&
          r.unitNo === selectedTransferRoom.unitNo &&
          r.status === 'Vacant'
      )
      .sort((a, b) => a.bedSlot.localeCompare(b.bedSlot, undefined, { numeric: true }));

    if (transferOccupancyMode === 'Whole Unit Exclusive') {
      return allVacantSiblings;
    }
    if (transferOccupancyMode === 'Custom Multi-Bed') {
      const requested = Math.max(1, Math.floor(Number(transferBedsOccupied) || 2));
      return allVacantSiblings.slice(0, Math.max(0, requested - 1));
    }
    return [];
  }, [rooms, selectedTransferRoom, transferOccupancyMode, transferBedsOccupied]);

  const transferEffectiveFee = useMemo(() => {
    if (!transferStudent) return 0;
    const std = Number(transferStdRate) || 0;
    const currentBilling = billingByStudentId.get(transferStudent.studentId);
    const reb = keepExistingRebate
      ? currentBilling?.monthlyRebate ?? 0
      : Number(transferMonthlyRebate) || 0;
    return Math.max(0, Math.round((std - reb) * 100) / 100);
  }, [
    transferStudent,
    transferStdRate,
    keepExistingRebate,
    transferMonthlyRebate,
    billingByStudentId,
  ]);

  const unassignedActiveCount = useMemo(() => {
    return students.filter(
      (s) => s.status === 'Active' && !(s.assignedRoomId || '').trim()
    ).length;
  }, [students]);

  const pendingUpfrontFeesCount = useMemo(() => {
    return students.filter((s) => {
      const b = billingByStudentId.get(s.studentId);
      return Boolean(b?.hasPendingUpfrontFee);
    }).length;
  }, [students, billingByStudentId]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students
      .filter((s) =>
        locationFilter === 'All' ? true : s.hostelLocation === locationFilter
      )
      .filter((s) =>
        occupantTypeFilter === 'All'
          ? true
          : resolveOccupantType(s) === occupantTypeFilter
      )
      .filter((s) => {
        if (statusFilter === 'All') return true;
        if (statusFilter === 'Room Unassigned') {
          return s.status === 'Active' && !(s.assignedRoomId || '').trim();
        }
        if (statusFilter === 'Pending Upfront Fees') {
          const b = billingByStudentId.get(s.studentId);
          return Boolean(b?.hasPendingUpfrontFee);
        }
        if (
          statusFilter === 'Checked-Out' &&
          checkOutReasonFilter !== 'All'
        ) {
          return (
            s.status === 'Checked-Out' &&
            resolveCheckOutReason(s.checkOutReason) === checkOutReasonFilter
          );
        }
        return s.status === statusFilter;
      })
      .filter((s) =>
        orphanStudentFilter
          ? orphanStudentFilter.studentIds.includes(s.studentId)
          : true
      )
      .filter((s) => {
        if (!q) return true;
        return (
          s.fullName.toLowerCase().includes(q) ||
          s.studentId.toLowerCase().includes(q) ||
          s.assignedRoomId.toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }, [
    students,
    billingByStudentId,
    locationFilter,
    occupantTypeFilter,
    statusFilter,
    checkOutReasonFilter,
    orphanStudentFilter,
    searchQuery,
  ]);

  const totalFilteredArrears = useMemo(() => {
    return filteredStudents.reduce((sum, s) => {
      const b = billingByStudentId.get(s.studentId);
      return sum + (b?.outstandingBalance ?? 0);
    }, 0);
  }, [filteredStudents, billingByStudentId]);

  const validRoomIdSet = useMemo(
    () =>
      new Set(
        rooms.map((r) => normalizeRoomIdKey(r.roomId)).filter(Boolean)
      ),
    [rooms]
  );

  const legacyAndRegularRooms = useMemo(() => {
    const isLegacyBed = (r: Room) => {
      const upperId = normalizeRoomIdKey(r.roomId);
      const upperBlock = (r.block || '').trim().toUpperCase();
      const upperUnit = (r.unitNo || '').trim().toUpperCase();
      return (
        upperId.includes('LEGACY') ||
        upperId.includes('PAST') ||
        upperBlock.includes('LEGACY') ||
        upperUnit.includes('PAST')
      );
    };
    const legacyBeds = allRoomsSorted.filter(isLegacyBed);
    const activeBeds = allRoomsSorted.filter(
      (r) => !isLegacyBed(r) && !isRoomDecommissioned(r)
    );
    return { legacyBeds, activeBeds };
  }, [allRoomsSorted]);

  const unmatchedRoomEntries = useMemo<UnmatchedRoomReferenceSummary[]>(() => {
    if (loading) return [];
    return scanUnmatchedRoomReferences(rooms, students, payments);
  }, [loading, rooms, students, payments]);

  const handleFilterByOrphanRoom = (entry: UnmatchedRoomReferenceSummary) => {
    if (orphanStudentFilter?.roomId === entry.roomId) {
      setOrphanStudentFilter(null);
      return;
    }
    setActiveSubView('all');
    setSearchQuery('');
    setLocationFilter('All');
    setOccupantTypeFilter('All');
    setStatusFilter('All');
    setCheckOutReasonFilter('All');
    setOrphanStudentFilter({
      roomId: entry.roomId,
      studentIds: entry.affectedStudentIds,
    });
  };

  const handleRemapOrphanRoom = async (oldRoomId: string) => {
    if (isViewer) return;
    const targetRoomId = (remapTargets[oldRoomId] || '').trim();
    if (!targetRoomId) {
      setRemapError(`Please select a valid bed ID to remap "${oldRoomId}".`);
      return;
    }
    setRemappingRoomId(oldRoomId);
    setRemapError(null);
    try {
      const res = await remapOrphanRoomId(oldRoomId, targetRoomId, staffEmail);
      setRemapTargets((prev) => {
        const next = { ...prev };
        delete next[oldRoomId];
        return next;
      });
      if (
        orphanStudentFilter &&
        normalizeRoomIdKey(orphanStudentFilter.roomId) ===
          normalizeRoomIdKey(oldRoomId)
      ) {
        setOrphanStudentFilter(null);
      }
      setFeedbackBanner(
        `Deep cleaned "${res.oldRoomId}" → "${res.targetRoomId}": updated ${res.updatedStudentsCount} student record${
          res.updatedStudentsCount === 1 ? '' : 's'
        } (${res.updatedProfileCount} profile, ${res.updatedStayHistorySegmentsCount} stay history segment${
          res.updatedStayHistorySegmentsCount === 1 ? '' : 's'
        }) and ${res.updatedPaymentsCount} payment record${
          res.updatedPaymentsCount === 1 ? '' : 's'
        }${res.occupancyRefreshed ? ' (bed occupancy refreshed)' : ''}.`
      );
    } catch (err) {
      setRemapError(
        err instanceof Error ? err.message : `Failed to remap "${oldRoomId}".`
      );
    } finally {
      setRemappingRoomId(null);
    }
  };

  const depositClearanceRecords = useMemo(() => {
    return students
      .filter((s) => s.status === 'Checked-Out')
      .map((student) => {
        const billing =
          billingByStudentId.get(student.studentId) ||
          calculateStudentBilling(student, payments);
        const eligibility = evaluateDepositRefundEligibility(student);
        return { student, billing, eligibility };
      })
      .filter(({ billing }) => billing.depositPaid > 0.009)
      .sort((a, b) => {
        const dateA = a.student.checkOutDate || '';
        const dateB = b.student.checkOutDate || '';
        const cmp = dateB.localeCompare(dateA);
        if (cmp !== 0) return cmp;
        return a.student.fullName.localeCompare(b.student.fullName);
      });
  }, [students, billingByStudentId, payments]);

  const pendingClearanceRecords = useMemo(() => {
    return depositClearanceRecords.filter(
      ({ billing }) => billing.depositDisposition === 'Held'
    );
  }, [depositClearanceRecords]);

  const clearanceSummary = useMemo(() => {
    let pendingTotalRM = 0;
    let eligibleCount = 0;
    let eligibleTotalRM = 0;
    let reviewCount = 0;
    let reviewTotalRM = 0;

    for (const row of pendingClearanceRecords) {
      const amt = row.billing.depositPaid;
      pendingTotalRM += amt;
      if (row.eligibility.isAutoEligible) {
        eligibleCount += 1;
        eligibleTotalRM += amt;
      } else {
        reviewCount += 1;
        reviewTotalRM += amt;
      }
    }

    const refundedCount = depositClearanceRecords.filter(
      ({ billing }) => billing.depositDisposition === 'Refunded'
    ).length;
    const forfeitedCount = depositClearanceRecords.filter(
      ({ billing }) => billing.depositDisposition === 'Forfeited'
    ).length;

    return {
      pendingCount: pendingClearanceRecords.length,
      pendingTotalRM: Math.round(pendingTotalRM * 100) / 100,
      eligibleCount,
      eligibleTotalRM: Math.round(eligibleTotalRM * 100) / 100,
      reviewCount,
      reviewTotalRM: Math.round(reviewTotalRM * 100) / 100,
      refundedCount,
      forfeitedCount,
      totalHistoryCount: depositClearanceRecords.length,
    };
  }, [pendingClearanceRecords, depositClearanceRecords]);

  const filteredClearanceRecords = useMemo(() => {
    const q = clearanceSearchQuery.trim().toLowerCase();
    return depositClearanceRecords
      .filter(({ billing }) => {
        if (clearanceStatusFilter === 'Pending') {
          return billing.depositDisposition === 'Held';
        }
        if (clearanceStatusFilter === 'Refunded') {
          return billing.depositDisposition === 'Refunded';
        }
        if (clearanceStatusFilter === 'Forfeited') {
          return billing.depositDisposition === 'Forfeited';
        }
        return true;
      })
      .filter(({ student }) =>
        clearanceLocationFilter === 'All'
          ? true
          : student.hostelLocation === clearanceLocationFilter
      )
      .filter(({ student }) => {
        if (!q) return true;
        return (
          student.fullName.toLowerCase().includes(q) ||
          student.studentId.toLowerCase().includes(q) ||
          (student.assignedRoomId || '').toLowerCase().includes(q)
        );
      });
  }, [
    depositClearanceRecords,
    clearanceStatusFilter,
    clearanceLocationFilter,
    clearanceSearchQuery,
  ]);

  const topScrollRef = useRef<HTMLDivElement | null>(null);
  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const tableElRef = useRef<HTMLTableElement | null>(null);
  const syncingScrollRef = useRef<'top' | 'table' | null>(null);
  const [tableScrollWidth, setTableScrollWidth] = useState(0);
  const [hasHorizontalOverflow, setHasHorizontalOverflow] = useState(false);

  useEffect(() => {
    const scrollEl = tableScrollRef.current;
    const tableEl = tableElRef.current;
    if (!scrollEl || !tableEl) {
      setTableScrollWidth(0);
      setHasHorizontalOverflow(false);
      return;
    }

    const measure = () => {
      const sw = scrollEl.scrollWidth;
      const cw = scrollEl.clientWidth;
      setTableScrollWidth(sw);
      setHasHorizontalOverflow(sw > cw + 1);
      if (topScrollRef.current) {
        topScrollRef.current.scrollLeft = scrollEl.scrollLeft;
      }
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scrollEl);
    observer.observe(tableEl);
    return () => observer.disconnect();
  }, [filteredStudents.length, loading, activeSubView]);

  const handleTopScroll = () => {
    if (syncingScrollRef.current === 'table') {
      syncingScrollRef.current = null;
      return;
    }
    const topEl = topScrollRef.current;
    const tableEl = tableScrollRef.current;
    if (!topEl || !tableEl) return;
    syncingScrollRef.current = 'top';
    tableEl.scrollLeft = topEl.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'top') {
        syncingScrollRef.current = null;
      }
    });
  };

  const handleTableScroll = () => {
    if (syncingScrollRef.current === 'top') {
      syncingScrollRef.current = null;
      return;
    }
    const topEl = topScrollRef.current;
    const tableEl = tableScrollRef.current;
    if (!topEl || !tableEl) return;
    syncingScrollRef.current = 'table';
    topEl.scrollLeft = tableEl.scrollLeft;
    requestAnimationFrame(() => {
      if (syncingScrollRef.current === 'table') {
        syncingScrollRef.current = null;
      }
    });
  };

  const syncRegFirstMonth = (
    nextDate: string,
    nextStd: string,
    nextRebate: string,
    forceReset = false
  ) => {
    if (regFirstMonthManual && !forceReset) return;
    const eff = Math.max(
      0,
      Math.round(((Number(nextStd) || 0) - (Number(nextRebate) || 0)) * 100) / 100
    );
    const defaults = calculateFirstMonthDefaults(nextDate, eff);
    setRegFirstMonthCharge(String(defaults.firstMonthCharge));
    setRegFirstMonthNote(defaults.firstMonthNote);
    if (forceReset) setRegFirstMonthManual(false);
  };

  const syncEditFirstMonth = (
    nextDate: string,
    nextStd: string,
    nextRebate: string,
    forceReset = false
  ) => {
    if (editFirstMonthManual && !forceReset) return;
    const eff = Math.max(
      0,
      Math.round(((Number(nextDate ? nextStd : nextStd) || 0) - (Number(nextRebate) || 0)) * 100) / 100
    );
    const defaults = calculateFirstMonthDefaults(nextDate, eff);
    setEditFirstMonthCharge(String(defaults.firstMonthCharge));
    setEditFirstMonthNote(defaults.firstMonthNote);
    if (forceReset) setEditFirstMonthManual(false);
  };

  const handleOpenRegisterModal = () => {
    setFormError(null);
    setRegStudentId('');
    setRegFullName('');
    setRegOccupantType('Student');
    setRegOccupancyMode('Single Bed');
    setRegBedsOccupied('1');
    setRegStatus('Active');
    setRegPhone('');
    setRegEmergency('');
    setRegProgram('Diploma');
    const initialRoom = vacantRooms[0] || null;
    setRegRoomId(initialRoom ? initialRoom.roomId : '');
    const today = getTodayISO();
    setRegCheckInDate(today);
    setRegCheckOutDate(today);
    setRegCheckOutReason('Ended Studies');
    setRegCheckOutNotes('');
    const defaultUpfront = getDefaultUpfrontFees('Student');
    setRegExpectedDeposit(String(defaultUpfront.expectedDeposit));
    setRegDepositPaid('0');
    setRegExpectedRegFee(String(defaultUpfront.expectedRegistrationFee));
    setRegRegFeePaidNow('0');
    setRegUpfrontFeeNotes('');
    setRegExpectedUpfrontManual(false);
    if (initialRoom) {
      const initialRate = initialRoom.monthlyRate;
      const fmDefaults = calculateFirstMonthDefaults(today, initialRate);
      setRegStandardRate(String(initialRate));
      setRegMonthlyRebate('0');
      setRegRebateReason('None');
      setRegFirstMonthCharge(String(fmDefaults.firstMonthCharge));
      setRegFirstMonthNote(fmDefaults.firstMonthNote);
    } else {
      setRegStandardRate('0');
      setRegMonthlyRebate('0');
      setRegRebateReason('None');
      setRegFirstMonthCharge('0');
      setRegFirstMonthNote('Unassigned — No Room Rent');
    }
    setRegFirstMonthManual(false);
    setShowRegisterModal(true);
  };

  const handleRegOccupantTypeChange = (nextType: OccupantType) => {
    setRegOccupantType(nextType);
    if (!regExpectedUpfrontManual) {
      const defaults = getDefaultUpfrontFees(nextType);
      setRegExpectedDeposit(String(defaults.expectedDeposit));
      setRegExpectedRegFee(String(defaults.expectedRegistrationFee));
    }
    if (nextType === 'Lecturer / Staff') {
      setRegProgram('Other');
      if (regRebateReason === 'None') {
        setRegRebateReason('Staff Housing');
      }
    } else if (nextType === 'Event Guest') {
      setRegProgram('Other');
    }
  };

  const handleRegStatusChange = (nextStatus: 'Active' | 'Checked-Out') => {
    setRegStatus(nextStatus);
    if (!regRoomId) return;
    const choices =
      nextStatus === 'Checked-Out'
        ? allRoomsSorted.filter((r) => !isRoomDecommissioned(r))
        : vacantRooms;
    if (!choices.some((r) => r.roomId === regRoomId)) {
      const fallback = choices[0] || null;
      setRegRoomId(fallback ? fallback.roomId : '');
      if (fallback) {
        const bedsNum =
          regOccupancyMode === 'Whole Unit Exclusive'
            ? Math.max(1, getUnitAvailabilityForRoom(fallback, rooms).totalBeds)
            : regOccupancyMode === 'Custom Multi-Bed'
              ? Math.max(1, Math.floor(Number(regBedsOccupied) || 2))
              : 1;
        const nextStd = String(fallback.monthlyRate * bedsNum);
        setRegStandardRate(nextStd);
        syncRegFirstMonth(regCheckInDate, nextStd, regMonthlyRebate);
      } else {
        setRegStandardRate('0');
        setRegMonthlyRebate('0');
        setRegRebateReason('None');
        setRegFirstMonthCharge('0');
        setRegFirstMonthNote('Unassigned — No Room Rent');
        setRegFirstMonthManual(false);
      }
    }
  };

  const handleRoomSelectionChange = (roomId: string) => {
    const wasUnassigned = !regRoomId;
    setRegRoomId(roomId);
    if (!roomId) {
      setRegBedsOccupied('0');
      setRegStandardRate('0');
      setRegMonthlyRebate('0');
      setRegRebateReason('None');
      setRegFirstMonthCharge('0');
      setRegFirstMonthNote('Unassigned — No Room Rent');
      setRegFirstMonthManual(false);
      return;
    }
    const room = registerRoomChoices.find((r) => r.roomId === roomId);
    if (room) {
      const avail = getUnitAvailabilityForRoom(room, rooms);
      let nextMode = regOccupancyMode;
      if (nextMode === 'Whole Unit Exclusive' && !avail.isUnitEmptyForExclusive && regStatus === 'Active') {
        nextMode = 'Single Bed';
        setRegOccupancyMode('Single Bed');
      }
      const nextBeds =
        nextMode === 'Whole Unit Exclusive'
          ? Math.max(1, avail.totalBeds)
          : nextMode === 'Custom Multi-Bed'
            ? Math.min(Math.max(1, avail.availableForResident), Math.max(1, Number(regBedsOccupied) || 2))
            : 1;
      setRegBedsOccupied(String(nextBeds));
      const nextStd = String(room.monthlyRate * nextBeds);
      setRegStandardRate(nextStd);
      syncRegFirstMonth(regCheckInDate, nextStd, regMonthlyRebate, wasUnassigned);
    }
  };

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regRoomId && !selectedRegisterRoom) {
      setFormError(
        'Selected room is no longer available. Please choose another Vacant room or select "Unassigned (Assign Room Later)".'
      );
      return;
    }
    const resolvedBeds = selectedRegisterRoom
      ? regOccupancyMode === 'Whole Unit Exclusive'
        ? Math.max(1, regUnitAvailability.totalBeds)
        : regOccupancyMode === 'Custom Multi-Bed'
          ? Math.max(1, Math.floor(Number(regBedsOccupied) || 2))
          : 1
      : 0;
    setSubmitting(true);
    setFormError(null);
    try {
      const depositNow = Number(regDepositPaid) || 0;
      const regFeeNow = Number(regRegFeePaidNow) || 0;
      const result = await registerStudent(
        {
          studentId: regStudentId,
          fullName: regFullName,
          residentType: toLegacyResidentType(regOccupantType),
          occupantType: regOccupantType,
          occupancyMode: selectedRegisterRoom ? regOccupancyMode : 'Unassigned',
          bedsOccupied: resolvedBeds,
          phone: regPhone,
          emergencyContact: regEmergency,
          program: regProgram,
          assignedRoomId: selectedRegisterRoom ? selectedRegisterRoom.roomId : '',
          status: regStatus,
          checkInDate: regCheckInDate,
          checkOutDate: regStatus === 'Checked-Out' ? regCheckOutDate : null,
          checkOutReason: regStatus === 'Checked-Out' ? regCheckOutReason : undefined,
          checkOutNotes: regStatus === 'Checked-Out' ? regCheckOutNotes : '',
          expectedDeposit: Number(regExpectedDeposit) || 0,
          depositPaid: depositNow,
          depositPaidNow: depositNow,
          expectedRegistrationFee: Number(regExpectedRegFee) || 0,
          registrationFeePaidNow: regFeeNow,
          upfrontFeeNotes: regUpfrontFeeNotes,
          existingPayments: payments,
          standardRoomRate: selectedRegisterRoom ? Number(regStandardRate) : 0,
          monthlyRebate: selectedRegisterRoom ? Number(regMonthlyRebate) : 0,
          rebateReason: selectedRegisterRoom ? regRebateReason : 'None',
          firstMonthCharge: selectedRegisterRoom ? Number(regFirstMonthCharge) : 0,
          firstMonthNote: selectedRegisterRoom
            ? regFirstMonthNote
            : 'Unassigned — No Room Rent',
        },
        selectedRegisterRoom,
        rooms,
        staffEmail
      );
      setShowRegisterModal(false);
      const receiptSuffix =
        result.createdReceiptNumbers.length > 0
          ? ` Auto-logged upfront payment receipt(s): ${result.createdReceiptNumbers.join(', ')}.`
          : '';
      if (!selectedRegisterRoom) {
        setFeedbackBanner(
          (regStatus === 'Checked-Out'
            ? `Imported past resident ${regFullName.trim()} (Checked-Out, Room Unassigned).`
            : `Registered ${regFullName.trim()} as Room Unassigned (RM 0.00/mo until a room is assigned).`) +
            receiptSuffix
        );
      } else if (regStatus === 'Checked-Out') {
        setFeedbackBanner(
          `Imported past resident ${regFullName.trim()} (Checked-Out). Room ${selectedRegisterRoom.roomId} remains unchanged.` +
            receiptSuffix
        );
      } else if (result.blockedSiblings.length > 0) {
        setFeedbackBanner(
          `Registered ${regFullName.trim()} in ${selectedRegisterRoom.roomId} (${resolvedBeds} beds · ${regOccupancyMode}) and locked ${result.blockedSiblings.length} sibling bed(s): ${result.blockedSiblings.join(', ')}.` +
            receiptSuffix
        );
      } else {
        setFeedbackBanner(
          `Registered ${regFullName.trim()} and marked room ${selectedRegisterRoom.roomId} as Occupied.` +
            receiptSuffix
        );
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to register resident.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (student: Student, presetCheckOut = false) => {
    setFormError(null);
    const billing = calculateStudentBilling(student, payments);
    const autoDefaults = calculateFirstMonthDefaults(
      student.checkInDate,
      billing.effectiveMonthlyFee
    );
    setEditingStudent(student);
    setEditFullName(student.fullName);
    setEditOccupantType(billing.occupantType);
    const mode =
      billing.occupancyMode === 'Unassigned'
        ? 'Single Bed'
        : normalizeAssignableOccupancyMode(billing.occupancyMode);
    setEditOccupancyMode(mode);
    setEditBedsOccupied(
      String(
        billing.occupancyMode === 'Unassigned'
          ? 1
          : Math.max(1, billing.bedsOccupied || 1)
      )
    );
    setEditPhone(student.phone);
    setEditEmergency(student.emergencyContact);
    setEditProgram(student.program);
    setEditStatus(presetCheckOut ? 'Checked-Out' : student.status);
    setEditCheckInDate(student.checkInDate);
    setEditCheckOutDate(
      presetCheckOut ? getTodayISO() : student.checkOutDate || ''
    );
    setEditCheckOutReason(resolveCheckOutReason(student.checkOutReason) || '');
    setEditCheckOutNotes(student.checkOutNotes || '');
    setEditForfeitDepositForMia(false);
    setEditExpectedDeposit(String(billing.expectedDeposit));
    setEditDepositPaid(String(billing.depositPaid));
    setEditDepositDisposition(billing.depositDisposition);
    setEditDepositDispositionDate(billing.depositDispositionDate);
    setEditDepositDispositionNotes(billing.depositDispositionNotes);
    setEditExpectedRegFee(String(billing.expectedRegistrationFee));
    setEditUpfrontFeeNotes(billing.upfrontFeeNotes);
    setEditStandardRate(String(billing.standardRoomRate));
    setEditMonthlyRebate(String(billing.monthlyRebate));
    setEditRebateReason(billing.rebateReason || 'None');
    setEditFirstMonthCharge(String(billing.firstMonthCharge));
    setEditFirstMonthNote(billing.firstMonthNote);
    setEditFirstMonthManual(
      Math.abs(billing.firstMonthCharge - autoDefaults.firstMonthCharge) > 0.01
    );
    setEditNewRoomId('');
  };

  const handleEditStatusChange = (nextStatus: StudentStatus) => {
    setEditStatus(nextStatus);
    if (nextStatus === 'Checked-Out' && !editCheckOutDate) {
      setEditCheckOutDate(getTodayISO());
    }
    if (nextStatus !== 'Checked-Out') {
      setEditCheckOutDate('');
      setEditForfeitDepositForMia(false);
    }
    if (
      editingStudent?.status === 'Checked-Out' &&
      nextStatus === 'Active' &&
      !editNewRoomId &&
      vacantRooms.length > 0
    ) {
      const firstVacant = vacantRooms[0];
      const nextStd = String(firstVacant.monthlyRate);
      setEditNewRoomId(firstVacant.roomId);
      setEditStandardRate(nextStd);
      syncEditFirstMonth(editCheckInDate, nextStd, editMonthlyRebate);
    }
  };

  const editTargetRoom = useMemo(() => {
    if (!editingStudent) return null;
    const roomId = editNewRoomId || editingStudent.assignedRoomId;
    return rooms.find((r) => r.roomId === roomId) || null;
  }, [editingStudent, editNewRoomId, rooms]);

  const editUnitAvailability = useMemo(
    () =>
      getUnitAvailabilityForRoom(
        editTargetRoom,
        rooms,
        editingStudent?.studentId,
        editingStudent?.occupancyMode
      ),
    [editTargetRoom, rooms, editingStudent]
  );

  const editExclusiveSiblingCount = useMemo(() => {
    if (
      !editingStudent ||
      !editTargetRoom ||
      editStatus !== 'Active' ||
      (editOccupancyMode !== 'Whole Unit Exclusive' &&
        editOccupancyMode !== 'Custom Multi-Bed')
    ) {
      return 0;
    }
    const availableSiblings = Math.max(0, editUnitAvailability.availableForResident - 1);
    if (editOccupancyMode === 'Whole Unit Exclusive') {
      return availableSiblings;
    }
    const requested = Math.max(1, Math.floor(Number(editBedsOccupied) || 2));
    return Math.min(availableSiblings, Math.max(0, requested - 1));
  }, [
    editingStudent,
    editTargetRoom,
    editStatus,
    editOccupancyMode,
    editBedsOccupied,
    editUnitAvailability,
  ]);

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingStudent) return;
    setSubmitting(true);
    setFormError(null);

    const chosenNewRoom = editNewRoomId
      ? vacantRooms.find((r) => r.roomId === editNewRoomId) || null
      : null;
    const hasAssignedOrNewRoom = Boolean(
      chosenNewRoom || (editingStudent.assignedRoomId || '').trim()
    );
    const resolvedBeds = hasAssignedOrNewRoom
      ? editOccupancyMode === 'Whole Unit Exclusive'
        ? Math.max(1, editUnitAvailability.totalBeds || 1)
        : editOccupancyMode === 'Custom Multi-Bed'
          ? Math.max(1, Math.floor(Number(editBedsOccupied) || 2))
          : 1
      : 0;

    if (editStatus === 'Checked-Out' && !editCheckOutReason) {
      setSubmitting(false);
      setFormError('Please select a Check-Out Reason.');
      return;
    }

    try {
      await updateStudentRecord(
        editingStudent,
        {
          fullName: editFullName,
          residentType: toLegacyResidentType(editOccupantType),
          occupantType: editOccupantType,
          occupancyMode: editOccupancyMode,
          bedsOccupied: resolvedBeds,
          phone: editPhone,
          emergencyContact: editEmergency,
          program: editProgram,
          status: editStatus,
          checkInDate: editCheckInDate,
          checkOutDate: editStatus === 'Checked-Out' ? editCheckOutDate : null,
          checkOutReason:
            editStatus === 'Checked-Out'
              ? (editCheckOutReason as CheckOutReason)
              : undefined,
          checkOutNotes: editStatus === 'Checked-Out' ? editCheckOutNotes : '',
          forfeitDepositForMia:
            editStatus === 'Checked-Out' &&
            (editCheckOutReason === 'MIA' ||
              editCheckOutReason === 'Quit Studies') &&
            editForfeitDepositForMia,
          expectedDeposit: Number(editExpectedDeposit) || 0,
          depositPaid: Number(editDepositPaid) || 0,
          depositDisposition: editDepositDisposition,
          depositDispositionDate: editDepositDispositionDate,
          depositDispositionNotes: editDepositDispositionNotes,
          expectedRegistrationFee: Number(editExpectedRegFee) || 0,
          upfrontFeeNotes: editUpfrontFeeNotes,
          standardRoomRate: Number(editStandardRate),
          monthlyRebate: Number(editMonthlyRebate),
          rebateReason: editRebateReason,
          firstMonthCharge: Number(editFirstMonthCharge),
          firstMonthNote: editFirstMonthNote,
          newRoom: chosenNewRoom,
        },
        rooms,
        staffEmail
      );

      if (editingStudent.status !== 'Checked-Out' && editStatus === 'Checked-Out') {
        setFeedbackBanner(
          editingStudent.assignedRoomId
            ? `Checked out ${editingStudent.fullName} and released room ${editingStudent.assignedRoomId} (and any unit blocks) back to Vacant.`
            : `Checked out ${editingStudent.fullName}.`
        );
      } else if (!editingStudent.assignedRoomId && chosenNewRoom && editStatus === 'Active') {
        setFeedbackBanner(
          `Assigned ${editFullName.trim()} to room ${chosenNewRoom.roomId} and marked bed as Occupied.`
        );
      } else {
        setFeedbackBanner(`Updated resident record for ${editFullName.trim()}.`);
      }
      setEditingStudent(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to update resident.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openTransferModal = (student: Student) => {
    setFormError(null);
    const billing =
      billingByStudentId.get(student.studentId) ||
      calculateStudentBilling(student, payments);
    const firstVacant =
      vacantRooms.find((r) => r.roomId !== student.assignedRoomId) || null;
    setTransferStudent(student);
    setTransferDate(getTodayISO());
    setTransferNewRoomId(firstVacant ? firstVacant.roomId : '');
    const avail = getUnitAvailabilityForRoom(
      firstVacant,
      rooms,
      student.studentId,
      student.occupancyMode
    );
    let nextMode =
      billing.occupancyMode === 'Unassigned'
        ? 'Single Bed'
        : normalizeAssignableOccupancyMode(billing.occupancyMode);
    if (nextMode === 'Whole Unit Exclusive' && firstVacant && !avail.isUnitEmptyForExclusive) {
      nextMode = 'Single Bed';
    }
    const nextBeds =
      nextMode === 'Whole Unit Exclusive'
        ? Math.max(1, avail.totalBeds)
        : nextMode === 'Custom Multi-Bed'
          ? Math.min(Math.max(1, avail.availableForResident), Math.max(1, billing.bedsOccupied || 2))
          : 1;
    setTransferOccupancyMode(nextMode);
    setTransferBedsOccupied(String(nextBeds));
    setTransferStdRate(
      firstVacant
        ? String(firstVacant.monthlyRate * nextBeds)
        : String(billing.standardRoomRate)
    );
    setKeepExistingRebate(true);
    setTransferMonthlyRebate(String(billing.monthlyRebate));
    setTransferRebateReason(billing.rebateReason || 'None');
    setTransferReason('Student Request');
    setTransferCustomReason('');
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferStudent) return;
    if (!selectedTransferRoom) {
      setFormError('Please select an available Vacant bed to transfer into.');
      return;
    }

    const currentBilling =
      billingByStudentId.get(transferStudent.studentId) ||
      calculateStudentBilling(transferStudent, payments);

    const resolvedReason =
      transferReason === 'Other'
        ? transferCustomReason.trim() || 'Other'
        : transferReason;
    const resolvedBeds =
      transferOccupancyMode === 'Whole Unit Exclusive'
        ? Math.max(1, transferUnitAvailability.totalBeds)
        : transferOccupancyMode === 'Custom Multi-Bed'
          ? Math.max(1, Math.floor(Number(transferBedsOccupied) || 2))
          : 1;

    setSubmitting(true);
    setFormError(null);
    try {
      const result = await transferStudentRoom(
        transferStudent,
        {
          effectiveTransferDate: transferDate,
          newRoom: selectedTransferRoom,
          newOccupancyMode: transferOccupancyMode,
          newBedsOccupied: resolvedBeds,
          newStandardRate: Number(transferStdRate),
          keepExistingRebate,
          newMonthlyRebate: keepExistingRebate
            ? currentBilling.monthlyRebate
            : Number(transferMonthlyRebate),
          newRebateReason: keepExistingRebate
            ? currentBilling.rebateReason
            : transferRebateReason,
          transferReason: resolvedReason,
        },
        rooms,
        staffEmail
      );

      setTransferStudent(null);
      const releasedNote = result.releasedRoomId
        ? ` Released ${result.releasedRoomId} back to Vacant.`
        : '';
      const blockedNote =
        result.blockedSiblings.length > 0
          ? ` Locked ${result.blockedSiblings.length} sibling bed(s): ${result.blockedSiblings.join(', ')}.`
          : '';
      setFeedbackBanner(
        `Transferred ${transferStudent.fullName} to ${selectedTransferRoom.roomId} (${resolvedBeds} beds) effective ${transferDate} (${formatRM(transferEffectiveFee)}/mo).${releasedNote}${blockedNote}`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to transfer room.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const selectedAssignRoom = useMemo(() => {
    return vacantRooms.find((r) => r.roomId === assignRoomId) || null;
  }, [vacantRooms, assignRoomId]);

  const assignUnitAvailability = useMemo(
    () =>
      getUnitAvailabilityForRoom(
        selectedAssignRoom,
        rooms,
        assigningStudent?.studentId,
        assigningStudent?.occupancyMode
      ),
    [selectedAssignRoom, rooms, assigningStudent]
  );

  const assignSiblingBeds = useMemo(() => {
    if (!selectedAssignRoom) return [];
    const allVacantSiblings = rooms
      .filter(
        (r) =>
          r.roomId !== selectedAssignRoom.roomId &&
          r.location === selectedAssignRoom.location &&
          r.block === selectedAssignRoom.block &&
          r.unitNo === selectedAssignRoom.unitNo &&
          r.status === 'Vacant'
      )
      .sort((a, b) => a.bedSlot.localeCompare(b.bedSlot, undefined, { numeric: true }));

    if (assignOccupancyMode === 'Whole Unit Exclusive') {
      return allVacantSiblings;
    }
    if (assignOccupancyMode === 'Custom Multi-Bed') {
      const requested = Math.max(1, Math.floor(Number(assignBedsOccupied) || 2));
      return allVacantSiblings.slice(0, Math.max(0, requested - 1));
    }
    return [];
  }, [rooms, selectedAssignRoom, assignOccupancyMode, assignBedsOccupied]);

  const stmtInstallmentPreview = useMemo(() => {
    if (!liveStatementStudent || !isRentCreditType(stmtPaymentType)) return null;
    return calculateMonthInstallmentStatus(
      liveStatementStudent,
      payments,
      stmtBillingMonth,
      Number(stmtAmount) || 0,
      stmtEditingPayment?.paymentId
    );
  }, [
    liveStatementStudent,
    stmtPaymentType,
    payments,
    stmtBillingMonth,
    stmtAmount,
    stmtEditingPayment,
  ]);

  const openAssignRoomModal = (student: Student) => {
    setFormError(null);
    const firstVacant = vacantRooms[0] || null;
    setAssigningStudent(student);
    setAssignRoomId(firstVacant ? firstVacant.roomId : '');
    setAssignPlacementDate(student.checkInDate || getTodayISO());
    const avail = getUnitAvailabilityForRoom(firstVacant, rooms);
    let nextMode =
      student.occupancyMode && student.occupancyMode !== 'Unassigned'
        ? normalizeAssignableOccupancyMode(student.occupancyMode)
        : 'Single Bed';
    if (nextMode === 'Whole Unit Exclusive' && firstVacant && !avail.isUnitEmptyForExclusive) {
      nextMode = 'Single Bed';
    }
    const nextBeds =
      nextMode === 'Whole Unit Exclusive'
        ? Math.max(1, avail.totalBeds)
        : nextMode === 'Custom Multi-Bed'
          ? Math.min(Math.max(1, avail.availableForResident), Math.max(1, student.bedsOccupied || 2))
          : 1;
    setAssignOccupancyMode(nextMode);
    setAssignBedsOccupied(String(nextBeds));
    setAssignStdRate(
      firstVacant
        ? String(firstVacant.monthlyRate * nextBeds)
        : String(student.standardRoomRate ?? student.monthlyFee ?? 250)
    );
    setAssignRebate(String(student.monthlyRebate ?? 0));
    setAssignRebateReason(student.rebateReason || 'None');
  };

  const handleAssignRoomSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assigningStudent) return;
    if (!selectedAssignRoom) {
      setFormError('Please select an available Vacant room.');
      return;
    }
    const resolvedBeds =
      assignOccupancyMode === 'Whole Unit Exclusive'
        ? Math.max(1, assignUnitAvailability.totalBeds)
        : assignOccupancyMode === 'Custom Multi-Bed'
          ? Math.max(1, Math.floor(Number(assignBedsOccupied) || 2))
          : 1;
    setSubmitting(true);
    setFormError(null);
    try {
      const res = await assignRoomToStudent(
        assigningStudent,
        {
          room: selectedAssignRoom,
          occupancyMode: assignOccupancyMode,
          bedsOccupied: resolvedBeds,
          placementDate: assignPlacementDate,
          standardRoomRate: Number(assignStdRate),
          monthlyRebate: Number(assignRebate),
          rebateReason: assignRebateReason,
        },
        rooms,
        staffEmail
      );
      setAssigningStudent(null);
      setFeedbackBanner(
        res.blockedSiblings.length > 0
          ? `Assigned ${assigningStudent.fullName} to ${selectedAssignRoom.roomId} (${resolvedBeds} beds · ${assignOccupancyMode}) and locked ${res.blockedSiblings.join(', ')}.`
          : `Assigned ${assigningStudent.fullName} to room ${selectedAssignRoom.roomId} and marked bed as Occupied.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to assign room.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const syncStayFirstMonth = (
    nextDate: string,
    nextStd: string,
    nextReb: string,
    forceReset = false
  ) => {
    if (stayFirstMonthManual && !forceReset) return;
    const eff = Math.max(
      0,
      Math.round(((Number(nextStd) || 0) - (Number(nextReb) || 0)) * 100) / 100
    );
    const defaults = calculateFirstMonthDefaults(nextDate, eff);
    setStayFirstMonthCharge(String(defaults.firstMonthCharge));
    if (forceReset) setStayFirstMonthManual(false);
  };

  const openAddStaySegmentModal = () => {
    if (!isMasterAdmin || !liveStatementStudent) return;
    setFormError(null);
    setEditingStaySegment(null);
    const defaultStart = liveStatementStudent.checkInDate || getTodayISO();
    const defaultLocation: ResidentHostelLocation =
      liveStatementStudent.hostelLocation &&
      liveStatementStudent.hostelLocation !== 'Unassigned'
        ? liveStatementStudent.hostelLocation
        : 'Apartment Desa Jati 2';
    setStayRoomInputMode(allRoomsSorted.length > 0 ? 'select' : 'custom');
    setStayRoomId('');
    setStayLocation(defaultLocation);
    setStayOccupancyMode('Single Bed');
    setStayBedsOccupied('1');
    setStayStartDate(defaultStart);
    setStayIsOngoing(false);
    setStayEndDate(getTodayISO());
    // Snapshot isolation: never derive a historical segment's rate from the current rooms collection
    setStayStdRate('250');
    setStayRebate('0');
    setStayFirstMonthCharge(
      String(calculateFirstMonthDefaults(defaultStart, 250).firstMonthCharge)
    );
    setStayFirstMonthManual(false);
    setStayReason('Historical Stay');
    setStayModalOpen(true);
  };

  const openEditStaySegmentModal = (seg: StayHistorySegment) => {
    if (!isMasterAdmin) return;
    setFormError(null);
    setEditingStaySegment(seg);
    const existsInRooms = allRoomsSorted.some((r) => r.roomId === seg.roomId);
    setStayRoomInputMode(existsInRooms ? 'select' : 'custom');
    setStayRoomId(seg.roomId);
    setStayLocation(seg.hostelLocation || 'Apartment Desa Jati 2');
    const segMode = normalizeAssignableOccupancyMode(seg.occupancyMode);
    setStayOccupancyMode(segMode);
    setStayBedsOccupied(String(resolveBedsOccupiedCount(segMode, seg.bedsOccupied, true)));
    setStayStartDate(seg.startDate);
    setStayIsOngoing(!seg.endDate);
    setStayEndDate(seg.endDate || getTodayISO());
    setStayStdRate(String(seg.standardRoomRate));
    setStayRebate(String(seg.monthlyRebate));
    const autoFirst = calculateFirstMonthDefaults(
      seg.startDate,
      seg.effectiveMonthlyFee
    ).firstMonthCharge;
    const resolvedFirst =
      typeof seg.firstMonthCharge === 'number' ? seg.firstMonthCharge : autoFirst;
    setStayFirstMonthCharge(String(resolvedFirst));
    setStayFirstMonthManual(Math.abs(resolvedFirst - autoFirst) > 0.01);
    setStayReason(seg.reason || 'Stay Record');
    setStayModalOpen(true);
  };

  const handleSaveStaySegment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMasterAdmin || !liveStatementStudent) return;
    const trimmedRoom = stayRoomId.trim();
    if (!trimmedRoom) {
      setFormError('Please enter or select a Room / Bed ID.');
      return;
    }
    if (!stayIsOngoing && !stayEndDate) {
      setFormError('Please enter an End Date for past stays, or check "Currently Ongoing".');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const currentList = getNormalizedStayHistory(liveStatementStudent);
      const stdNum = Number(stayStdRate) || 0;
      const rebNum = Number(stayRebate) || 0;
      const effNum = Math.max(0, Math.round((stdNum - rebNum) * 100) / 100);
      const parsedFirst =
        stayFirstMonthCharge.trim() !== '' && !Number.isNaN(Number(stayFirstMonthCharge))
          ? Number(stayFirstMonthCharge)
          : calculateFirstMonthDefaults(stayStartDate, effNum).firstMonthCharge;
      const segMode = normalizeAssignableOccupancyMode(stayOccupancyMode);
      const matchedRoom = rooms.find((r) => r.roomId === trimmedRoom);
      const segBeds =
        segMode === 'Whole Unit Exclusive' && matchedRoom
          ? Math.max(1, getUnitAvailabilityForRoom(matchedRoom, rooms).totalBeds)
          : segMode === 'Custom Multi-Bed'
            ? Math.max(1, Math.floor(Number(stayBedsOccupied) || 2))
            : segMode === 'Whole Unit Exclusive'
              ? Math.max(1, Math.floor(Number(stayBedsOccupied) || 1))
              : 1;

      const updatedSeg: StayHistorySegment = {
        id:
          editingStaySegment?.id ||
          `SEG-${Date.now().toString(36).toUpperCase()}`,
        roomId: trimmedRoom,
        hostelLocation: stayLocation,
        occupancyMode: segMode,
        bedsOccupied: segBeds,
        startDate: stayStartDate,
        endDate: stayIsOngoing ? null : stayEndDate,
        standardRoomRate: stdNum,
        monthlyRebate: rebNum,
        effectiveMonthlyFee: effNum,
        firstMonthCharge: parsedFirst,
        reason: stayReason.trim() || 'Historical Stay',
        recordedBy: staffEmail,
        recordedAt: new Date().toISOString(),
      };

      const nextList = editingStaySegment
        ? currentList.map((s) => (s.id === editingStaySegment.id ? updatedSeg : s))
        : [...currentList, updatedSeg];

      await saveStudentStayHistory(
        liveStatementStudent,
        nextList,
        rooms,
        staffEmail
      );
      setStayModalOpen(false);
      setEditingStaySegment(null);
      setFeedbackBanner(
        updatedSeg.endDate !== null
          ? `${editingStaySegment ? 'Updated' : 'Added'} historical stay (${updatedSeg.roomId}) at ${formatRM(effNum)}/mo. Current active rate & room remain unchanged.`
          : `Updated active stay segment (${updatedSeg.roomId}) at ${formatRM(effNum)}/mo.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to save stay segment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeleteStaySegment = async () => {
    if (!isMasterAdmin || !liveStatementStudent || !deletingStaySegment) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const currentList = getNormalizedStayHistory(liveStatementStudent);
      const nextList = currentList.filter((s) => s.id !== deletingStaySegment.id);
      await saveStudentStayHistory(
        liveStatementStudent,
        nextList,
        rooms,
        staffEmail
      );
      setFeedbackBanner(
        `Removed stay segment (${deletingStaySegment.roomId || 'Unassigned'}) from ${liveStatementStudent.fullName}.`
      );
      setDeletingStaySegment(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to delete stay segment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openStmtRecordPaymentModal = (presetType: PaymentType = 'Monthly Rent') => {
    if (!liveStatementStudent || !statementBilling) return;
    setFormError(null);
    setStmtEditingPayment(null);
    const defaultMonth =
      presetType === 'Deposit' || presetType === 'Registration Fee'
        ? (liveStatementStudent.checkInDate || getTodayISO()).slice(0, 7)
        : (presetType === 'Rent Refund' || presetType === 'Deposit Refund') &&
            liveStatementStudent.checkOutDate
          ? liveStatementStudent.checkOutDate.slice(0, 7)
          : getCurrentMonthISO();
    setStmtBillingMonth(defaultMonth);
    setStmtPaymentType(presetType);
    setStmtApplyLeniencyWaiver(true);
    if (presetType === 'Deposit') {
      const amt =
        statementBilling.depositPending > 0
          ? statementBilling.depositPending
          : statementBilling.expectedDeposit;
      setStmtAmount(amt.toFixed(2));
      setStmtNotes('Hostel security deposit payment');
    } else if (presetType === 'Registration Fee') {
      const amt =
        statementBilling.registrationFeePending > 0
          ? statementBilling.registrationFeePending
          : statementBilling.expectedRegistrationFee;
      setStmtAmount(amt.toFixed(2));
      setStmtNotes('Hostel registration fee payment');
    } else if (presetType === 'Deposit Refund') {
      const amt =
        statementBilling.depositPaid > 0
          ? statementBilling.depositPaid
          : statementBilling.expectedDeposit;
      setStmtAmount(amt.toFixed(2));
      setStmtNotes('Security deposit refund to resident');
    } else if (presetType === 'Rent Refund') {
      const paidForDefaultMonth = payments
        .filter(
          (p) =>
            p.studentId === liveStatementStudent.studentId &&
            p.billingMonth === defaultMonth &&
            p.paymentType === 'Monthly Rent' &&
            p.status === 'Paid'
        )
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const suggestedRefund =
        paidForDefaultMonth > 0
          ? paidForDefaultMonth
          : statementBilling.effectiveMonthlyFee;
      setStmtAmount(suggestedRefund.toFixed(2));
      setStmtNotes('Management-approved monthly rent refund (early check-out / leniency)');
    } else {
      const monthStatus = calculateMonthInstallmentStatus(
        liveStatementStudent,
        payments,
        defaultMonth,
        0
      );
      const suggestedAmt =
        monthStatus.remainingBeforeEntry > 0
          ? monthStatus.remainingBeforeEntry
          : statementBilling.effectiveMonthlyFee;
      setStmtAmount(suggestedAmt.toFixed(2));
      setStmtNotes('');
    }
    setStmtMethod('Online Transfer');
    setStmtBankRefNo('');
    setStmtPaymentDate(getTodayISO());
    setStmtStatus('Paid');
    setStmtPhysStatus('Issued');
    setStmtPhysNo('');
    setStmtPaymentModalOpen(true);
  };

  const openStmtUpfrontFeeEditor = () => {
    if (!liveStatementStudent || !statementBilling) return;
    setStmtExpectedDeposit(String(statementBilling.expectedDeposit));
    setStmtExpectedRegFee(String(statementBilling.expectedRegistrationFee));
    setStmtUpfrontNotes(statementBilling.upfrontFeeNotes);
    setStmtDepositDisposition(statementBilling.depositDisposition);
    setStmtDepositDispositionDate(statementBilling.depositDispositionDate);
    setStmtDepositDispositionNotes(statementBilling.depositDispositionNotes);
    setEditingStmtUpfront(true);
  };

  const openStmtQuickDepositRefund = () => {
    if (!liveStatementStudent || !statementBilling) return;
    setStmtExpectedDeposit(String(statementBilling.expectedDeposit));
    setStmtExpectedRegFee(String(statementBilling.expectedRegistrationFee));
    setStmtUpfrontNotes(statementBilling.upfrontFeeNotes);
    setStmtDepositDisposition('Refunded');
    setStmtDepositDispositionDate(
      statementBilling.depositDispositionDate ||
        liveStatementStudent.checkOutDate ||
        getTodayISO()
    );
    setStmtDepositDispositionNotes(statementBilling.depositDispositionNotes);
    setEditingStmtUpfront(true);
  };

  const handleSaveStmtUpfrontFees = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveStatementStudent) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await updateStudentUpfrontFees(
        liveStatementStudent.studentId,
        {
          expectedDeposit: Number(stmtExpectedDeposit) || 0,
          expectedRegistrationFee: Number(stmtExpectedRegFee) || 0,
          upfrontFeeNotes: stmtUpfrontNotes,
          depositDisposition: stmtDepositDisposition,
          depositDispositionDate: stmtDepositDispositionDate,
          depositDispositionNotes: stmtDepositDispositionNotes,
        },
        staffEmail
      );
      setEditingStmtUpfront(false);
      setFeedbackBanner(
        `Updated Deposit / Registration Fee settings for ${liveStatementStudent.fullName}.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to update upfront fees.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openStmtEditPaymentModal = (p: Payment) => {
    setFormError(null);
    setStmtEditingPayment(p);
    setStmtBillingMonth(p.billingMonth);
    setStmtPaymentType(
      (PAYMENT_TYPES.includes(p.paymentType as PaymentType)
        ? p.paymentType
        : 'Monthly Rent') as PaymentType
    );
    setStmtAmount(String(p.amount));
    setStmtApplyLeniencyWaiver(
      p.paymentType === 'Rent Refund'
        ? typeof p.applyLeniencyWaiver === 'boolean'
          ? p.applyLeniencyWaiver
          : getRentRefundWaivedAmount(p) > 0
        : true
    );
    setStmtMethod(
      (PAYMENT_METHODS.includes(p.paymentMethod as PaymentMethod)
        ? p.paymentMethod
        : 'Online Transfer') as PaymentMethod
    );
    setStmtBankRefNo(getPaymentBankRef(p));
    setStmtPaymentDate(p.paymentDate);
    setStmtStatus(p.status);
    setStmtPhysStatus(getPhysicalReceiptStatus(p));
    setStmtPhysNo(p.physicalReceiptNo || '');
    setStmtNotes(p.notes || '');
    setStmtPaymentModalOpen(true);
  };

  const handleSaveStmtPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveStatementStudent) return;
    setSubmitting(true);
    setFormError(null);
    const numericAmt = Number(stmtAmount);
    const isRentRefund = stmtPaymentType === 'Rent Refund';
    try {
      if (stmtEditingPayment) {
        await updatePayment(
          stmtEditingPayment.paymentId,
          {
            billingMonth: stmtBillingMonth,
            paymentType: stmtPaymentType,
            amount: numericAmt,
            applyLeniencyWaiver: isRentRefund ? stmtApplyLeniencyWaiver : false,
            waivedAmount:
              isRentRefund && stmtApplyLeniencyWaiver ? numericAmt : 0,
            paymentMethod: stmtMethod,
            bankRefNo: stmtBankRefNo,
            paymentDate: stmtPaymentDate,
            status: stmtStatus,
            notes: stmtNotes,
            physicalReceiptStatus: stmtPhysStatus,
            physicalReceiptNo: stmtPhysNo,
          },
          staffEmail
        );
        setFeedbackBanner(
          `Updated ${isRentRefund ? 'rent refund' : 'payment'} ${getPaymentReceiptNo(stmtEditingPayment)} for ${liveStatementStudent.fullName}.`
        );
      } else {
        const res = await createPayment(
          {
            student: liveStatementStudent,
            billingMonth: stmtBillingMonth,
            paymentType: stmtPaymentType,
            amount: numericAmt,
            applyLeniencyWaiver: isRentRefund ? stmtApplyLeniencyWaiver : false,
            waivedAmount:
              isRentRefund && stmtApplyLeniencyWaiver ? numericAmt : 0,
            paymentMethod: stmtMethod,
            bankRefNo: stmtBankRefNo,
            paymentDate: stmtPaymentDate,
            status: stmtStatus,
            notes: stmtNotes,
            physicalReceiptStatus: stmtPhysStatus,
            physicalReceiptNo: stmtPhysNo,
          },
          payments,
          staffEmail
        );
        setFeedbackBanner(
          `Recorded ${res.receiptNo} (${isRentRefund ? 'Rent Refund ' : ''}${formatRM(numericAmt)} for ${stmtBillingMonth}) on ${liveStatementStudent.fullName}'s ledger.`
        );
      }
      setStmtPaymentModalOpen(false);
      setStmtEditingPayment(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to save payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeleteStmtPayment = async () => {
    if (!stmtDeletingPayment) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await deletePayment(stmtDeletingPayment.paymentId, staffEmail);
      setFeedbackBanner(
        `Deleted payment ${getPaymentReceiptNo(stmtDeletingPayment)} (${formatRM(stmtDeletingPayment.amount)}).`
      );
      setStmtDeletingPayment(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to delete payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const batchMonthRows = useMemo(() => {
    if (!liveStatementStudent || !statementBilling) return [];
    const segStarts = statementBilling.segments
      .map((sb) => sb.segment.startDate.slice(0, 7))
      .filter((ym) => /^\d{4}-\d{2}$/.test(ym));
    const checkInYM = liveStatementStudent.checkInDate.slice(0, 7);
    const startYM =
      segStarts.length > 0 && segStarts[0] < checkInYM
        ? segStarts[0]
        : checkInYM;

    const rawEnd =
      liveStatementStudent.status === 'Checked-Out' &&
      liveStatementStudent.checkOutDate
        ? liveStatementStudent.checkOutDate
        : getTodayISO();
    const endYM = rawEnd.slice(0, 7);
    const months = enumerateMonthsISO(startYM, endYM);

    return months.map((ym) => {
      const info = calculateMonthInstallmentStatus(
        liveStatementStudent,
        payments,
        ym,
        0
      );
      const ownerSeg =
        statementBilling.segments.find((sb) => sb.billedMonths.includes(ym))
          ?.segment ||
        [...statementBilling.segments]
          .reverse()
          .find((sb) => sb.segment.startDate.slice(0, 7) <= ym)?.segment;

      const expectedRate = info.monthTargetCharge;
      const alreadyPaid = info.alreadyCreditedForMonth;
      const remaining = info.remainingBeforeEntry;
      const monthStatus: 'Paid' | 'Partial' | 'Unpaid' =
        remaining <= 0.009 ? 'Paid' : alreadyPaid > 0 ? 'Partial' : 'Unpaid';

      return {
        billingMonth: ym,
        expectedRate,
        alreadyPaid,
        remaining,
        monthStatus,
        roomId: ownerSeg?.roomId || liveStatementStudent.assignedRoomId || '',
        hostelLocation:
          ownerSeg?.hostelLocation ||
          liveStatementStudent.hostelLocation ||
          'Unassigned',
      };
    });
  }, [liveStatementStudent, statementBilling, payments]);

  const batchSelectedTotals = useMemo(() => {
    let count = 0;
    let total = 0;
    for (const row of batchMonthRows) {
      if (!batchSelectedMonths[row.billingMonth]) continue;
      count += 1;
      const amt = Math.max(0, Number(batchAmounts[row.billingMonth]) || 0);
      total = Math.round((total + amt) * 100) / 100;
    }
    return { count, total };
  }, [batchMonthRows, batchSelectedMonths, batchAmounts]);

  const openBatchPastPaymentsModal = () => {
    if (!isMasterAdmin || !liveStatementStudent) return;
    setFormError(null);
    const initialSelected: Record<string, boolean> = {};
    const initialAmounts: Record<string, string> = {};
    for (const row of batchMonthRows) {
      const isUnpaidOrPartial = row.remaining > 0.009;
      initialSelected[row.billingMonth] = isUnpaidOrPartial;
      initialAmounts[row.billingMonth] = (
        isUnpaidOrPartial ? row.remaining : row.expectedRate
      ).toFixed(2);
    }
    setBatchSelectedMonths(initialSelected);
    setBatchAmounts(initialAmounts);
    setBatchPaymentMethod('Historical Migration');
    setBatchBankRefNo('HIST-MIGRATION');
    setBatchPhysStatus('Issued');
    setBatchPhysNo('');
    setBatchNotes('Historical monthly payment migration');
    setBatchModalOpen(true);
  };

  const handleSelectAllUnpaidMonths = () => {
    const nextSelected: Record<string, boolean> = {};
    const nextAmounts = { ...batchAmounts };
    for (const row of batchMonthRows) {
      if (row.remaining > 0.009) {
        nextSelected[row.billingMonth] = true;
        nextAmounts[row.billingMonth] = row.remaining.toFixed(2);
      } else {
        nextSelected[row.billingMonth] = false;
      }
    }
    setBatchSelectedMonths(nextSelected);
    setBatchAmounts(nextAmounts);
  };

  const handleSaveBatchPastPayments = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMasterAdmin || !liveStatementStudent) return;

    const entries = batchMonthRows
      .filter((row) => batchSelectedMonths[row.billingMonth])
      .map((row) => ({
        billingMonth: row.billingMonth,
        amount: Number(batchAmounts[row.billingMonth]) || 0,
        roomId: row.roomId,
        hostelLocation: row.hostelLocation,
      }));

    if (entries.length === 0) {
      setFormError('Please check at least one month to save.');
      return;
    }

    const invalidAmt = entries.find((entry) => entry.amount <= 0);
    if (invalidAmt) {
      setFormError(
        `Amount for ${invalidAmt.billingMonth} must be greater than RM 0.00.`
      );
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const res = await batchCreatePastPayments(
        liveStatementStudent,
        entries,
        {
          paymentMethod: batchPaymentMethod,
          bankRefNo: batchBankRefNo,
          physicalReceiptStatus: batchPhysStatus,
          physicalReceiptNo: batchPhysNo,
          notes: batchNotes,
          paymentType: 'Monthly Rent',
        },
        payments,
        staffEmail
      );
      setBatchModalOpen(false);
      setFeedbackBanner(
        `Batch saved ${res.createdCount} past payment${
          res.createdCount === 1 ? '' : 's'
        } (${formatRM(res.totalAmount)}) for ${liveStatementStudent.fullName}. Receipts: ${res.receiptNumbers[0]}${
          res.receiptNumbers.length > 1
            ? ` … ${res.receiptNumbers[res.receiptNumbers.length - 1]}`
            : ''
        }.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : 'Failed to save batch past payments.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSettleHistoricalBalance = async () => {
    if (
      !isMasterAdmin ||
      !liveStatementStudent ||
      !statementBilling ||
      liveStatementStudent.status !== 'Checked-Out' ||
      statementBilling.outstandingBalance <= 0.009
    ) {
      return;
    }

    setSubmitting(true);
    setFormError(null);
    try {
      const settleDate = liveStatementStudent.checkOutDate || getTodayISO();
      const settleMonth = settleDate.slice(0, 7);
      const exactBalance = statementBilling.outstandingBalance;
      const res = await createPayment(
        {
          student: liveStatementStudent,
          billingMonth: settleMonth,
          paymentType: 'Monthly Rent',
          amount: exactBalance,
          paymentMethod: 'Historical Migration',
          bankRefNo: 'HIST-MIGRATION',
          paymentDate: settleDate,
          status: 'Paid',
          physicalReceiptStatus: 'Issued',
          physicalReceiptNo: '',
          notes: 'Historical ledger balance settled during system migration',
        },
        payments,
        staffEmail
      );
      setSettleBalanceConfirmOpen(false);
      setFeedbackBanner(
        `Settled full historical balance (${formatRM(exactBalance)}) for ${liveStatementStudent.fullName} via receipt ${res.receiptNo}. Outstanding balance is now RM 0.00.`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : 'Failed to settle full historical balance.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openClearanceDecisionModal = (
    row: (typeof depositClearanceRecords)[number],
    mode: 'refund' | 'forfeit'
  ) => {
    setFormError(null);
    const reason = resolveCheckOutReason(row.student.checkOutReason);
    let defaultNote = '';
    if (mode === 'refund') {
      if (row.billing.depositDisposition === 'Refunded' && row.billing.depositDispositionNotes) {
        defaultNote = row.billing.depositDispositionNotes;
      } else if (row.eligibility.isAutoEligible) {
        defaultNote =
          row.eligibility.policyStatus === 'Eligible (12+ Months Stay)'
            ? `Policy-eligible refund (${row.eligibility.stayDurationLabel} stay)`
            : 'Policy-eligible refund (Ended Studies)';
      } else {
        defaultNote = '';
      }
    } else {
      if (row.billing.depositDisposition === 'Forfeited' && row.billing.depositDispositionNotes) {
        defaultNote = row.billing.depositDispositionNotes;
      } else if (reason === 'MIA') {
        defaultNote = 'MIA — Unofficial departure (forfeited to GIS Fund)';
      } else if (reason === 'Quit Studies') {
        defaultNote = 'Quit studies before 12 months (forfeited to GIS Fund)';
      } else if (row.eligibility.stayMonths < 12) {
        defaultNote = `Did not complete 12-month minimum stay (${row.eligibility.stayDurationLabel})`;
      } else {
        defaultNote = 'Forfeited to GIS Fund (management decision)';
      }
    }

    setClearanceDecisionDate(
      row.billing.depositDispositionDate ||
        row.student.checkOutDate ||
        getTodayISO()
    );
    setClearanceRefNo('');
    setClearanceNote(defaultNote);
    setClearanceDecisionModal({
      mode,
      student: row.student,
      depositAmount: row.billing.depositPaid,
      outstandingRent: row.billing.outstandingBalance,
      policyStatus: row.eligibility.policyStatus,
      stayDurationLabel: row.eligibility.stayDurationLabel,
      isAutoEligible: row.eligibility.isAutoEligible,
    });
  };

  const handleConfirmClearanceDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearanceDecisionModal || isViewer) return;

    const cleanDate = clearanceDecisionDate.trim();
    if (!cleanDate) {
      setFormError('Please select a decision date.');
      return;
    }

    const trimmedRef = clearanceRefNo.trim();
    const trimmedNote = clearanceNote.trim();
    if (
      clearanceDecisionModal.mode === 'refund' &&
      !clearanceDecisionModal.isAutoEligible &&
      !trimmedRef &&
      !trimmedNote
    ) {
      setFormError(
        'Top Management approver name or approval reference is required for Special Case / MIA refunds.'
      );
      return;
    }

    const combinedNotes =
      trimmedRef && trimmedNote
        ? `Ref: ${trimmedRef} — ${trimmedNote}`
        : trimmedRef
          ? `Ref: ${trimmedRef}`
          : trimmedNote;

    setSubmitting(true);
    setFormError(null);
    try {
      await updateCheckedOutDepositDisposition(
        clearanceDecisionModal.student.studentId,
        {
          depositDisposition:
            clearanceDecisionModal.mode === 'refund' ? 'Refunded' : 'Forfeited',
          depositDispositionDate: cleanDate,
          depositDispositionNotes: combinedNotes,
        },
        staffEmail
      );
      const targetName = clearanceDecisionModal.student.fullName;
      const targetAmount = formatRM(clearanceDecisionModal.depositAmount);
      const actionLabel =
        clearanceDecisionModal.mode === 'refund'
          ? 'approved for refund'
          : 'marked forfeited to GIS Fund';
      setClearanceDecisionModal(null);
      setFeedbackBanner(
        `Deposit of ${targetAmount} for ${targetName} ${actionLabel} (${cleanDate}).`
      );
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : 'Failed to update deposit disposition.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetClearanceToHeld = async (student: Student) => {
    if (isViewer) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await updateCheckedOutDepositDisposition(
        student.studentId,
        {
          depositDisposition: 'Held',
          depositDispositionDate: '',
          depositDispositionNotes: '',
        },
        staffEmail
      );
      setFeedbackBanner(
        `Returned deposit decision for ${student.fullName} to Pending Review (Held).`
      );
    } catch (err) {
      setFeedbackBanner(
        err instanceof Error
          ? err.message
          : 'Failed to reset deposit disposition.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div
        className={
          statementStudent || showRosterModal
            ? 'print:hidden space-y-5'
            : 'space-y-5'
        }
      >
      {feedbackBanner && (
        <div className="bg-blue-50 border border-blue-200 text-blue-900 rounded-lg px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-4">
          <span>{feedbackBanner}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="text-blue-900 hover:text-blue-700 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {!loading && !isViewer && unmatchedRoomEntries.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-950 space-y-2.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-amber-950">
                  Unmatched / Non-Inventory Room ID{unmatchedRoomEntries.length === 1 ? '' : 's'} Detected ({unmatchedRoomEntries.length})
                </p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  Detected across resident profiles, stay history segments, and payment records. Inspect affected students below or select a valid bed and click{' '}
                  <strong>Deep Clean &amp; Sync</strong> to remap all references in one click.
                </p>
              </div>
            </div>
          </div>

          {remapError && (
            <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg px-3 py-2 flex items-center justify-between gap-3">
              <span>{remapError}</span>
              <button
                type="button"
                onClick={() => setRemapError(null)}
                className="text-red-700 hover:text-red-900 cursor-pointer"
                aria-label="Dismiss remap error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="divide-y divide-amber-200/80 bg-white/90 border border-amber-200 rounded-lg">
            {unmatchedRoomEntries.map((entry) => {
              const selectedTarget = remapTargets[entry.roomId] || '';
              const isBusy = remappingRoomId === entry.roomId;
              const isFilteringThisRoom =
                orphanStudentFilter?.roomId === entry.roomId;

              return (
                <div key={entry.roomId} className="p-3 space-y-2.5">
                  <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-mono font-semibold text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-300">
                        {entry.roomId}
                      </span>
                      {entry.profileCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200 text-[11px] font-medium tabular-nums whitespace-nowrap">
                          Profile: {entry.profileCount}
                        </span>
                      )}
                      {entry.stayHistoryCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-[11px] font-medium tabular-nums whitespace-nowrap">
                          Stay History: {entry.stayHistoryCount}
                        </span>
                      )}
                      {entry.paymentCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium tabular-nums whitespace-nowrap">
                          Payments: {entry.paymentCount} ({formatRM(entry.totalPaymentsRM)})
                        </span>
                      )}
                      {entry.paymentCount === 0 && entry.totalMonthlyFeeRM > 0 && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200 text-[11px] font-medium tabular-nums whitespace-nowrap">
                          Billed Rate: {formatRM(entry.totalMonthlyFeeRM)}/mo
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {entry.affectedStudentIds.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleFilterByOrphanRoom(entry)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                            isFilteringThisRoom
                              ? 'bg-blue-900 text-white border-blue-900 hover:bg-blue-800'
                              : 'bg-white text-amber-950 border-amber-300 hover:bg-amber-100/70'
                          }`}
                        >
                          <Filter className="w-3.5 h-3.5" />
                          <span>
                            {isFilteringThisRoom
                              ? 'Showing Filtered Students (Clear)'
                              : 'Click to Filter These Students'}
                          </span>
                        </button>
                      )}
                      <select
                        value={selectedTarget}
                        disabled={remappingRoomId !== null}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRemapError(null);
                          setRemapTargets((prev) => ({
                            ...prev,
                            [entry.roomId]: val,
                          }));
                        }}
                        aria-label={`Remap All ${entry.roomId} to Valid Bed`}
                        className="px-2.5 py-1.5 text-xs bg-white border border-amber-300 rounded-lg text-slate-800 focus:outline-none focus:border-blue-900 min-w-[235px]"
                      >
                        <option value="">Remap All to Valid Bed...</option>
                        {legacyAndRegularRooms.legacyBeds.length > 0 && (
                          <optgroup label="Legacy / Consolidated Beds">
                            {legacyAndRegularRooms.legacyBeds.map((r) => (
                              <option key={r.roomId} value={r.roomId}>
                                {r.roomId} ({r.location === 'Apartment Desa Jati 2' ? 'DJ2' : 'NSQ'} ·{' '}
                                {isRoomDecommissioned(r) ? 'Blocked Off' : r.status}
                                {r.currentStudentName ? ` — ${r.currentStudentName}` : ''})
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="Room Inventory Beds">
                          {legacyAndRegularRooms.activeBeds.map((r) => (
                            <option key={r.roomId} value={r.roomId}>
                              {r.roomId} ({r.location === 'Apartment Desa Jati 2' ? 'DJ2' : 'NSQ'} · {r.status}
                              {r.currentStudentName ? ` — ${r.currentStudentName}` : ''})
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <button
                        type="button"
                        disabled={remappingRoomId !== null || !selectedTarget}
                        onClick={() => void handleRemapOrphanRoom(entry.roomId)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <span>{isBusy ? 'Syncing...' : 'Deep Clean & Sync'}</span>
                      </button>
                    </div>
                  </div>

                  {entry.students.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {entry.students.map((stu) => (
                        <div
                          key={stu.studentId}
                          className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-50 border border-slate-200 text-[11px] text-slate-800"
                        >
                          <span className="font-semibold text-slate-900">
                            {stu.fullName}
                          </span>
                          <span className="font-mono text-slate-500">
                            ({stu.studentId})
                          </span>
                          <span
                            className={`px-1.5 py-0.25 rounded text-[10px] font-semibold border ${
                              stu.status === 'Active'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : stu.status === 'Suspended'
                                  ? 'bg-red-50 text-red-700 border-red-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-200'
                            }`}
                          >
                            {stu.status}
                          </span>
                          {stu.hasProfileRef && (
                            <span className="px-1.5 py-0.25 rounded text-[10px] font-semibold bg-blue-50 text-blue-800 border border-blue-200">
                              Profile
                            </span>
                          )}
                          {stu.stayHistoryCount > 0 && (
                            <span className="px-1.5 py-0.25 rounded text-[10px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200 tabular-nums">
                              Stay History ({stu.stayHistoryCount})
                            </span>
                          )}
                          {stu.paymentCount > 0 && (
                            <span className="px-1.5 py-0.25 rounded text-[10px] font-semibold bg-amber-50 text-amber-900 border border-amber-200 tabular-nums">
                              Payments ({stu.paymentCount})
                            </span>
                          )}
                          <span className="font-mono font-semibold text-slate-700 tabular-nums">
                            {stu.paymentsTotalRM > 0
                              ? formatRM(stu.paymentsTotalRM)
                              : stu.monthlyFeeRM > 0
                                ? `${formatRM(stu.monthlyFeeRM)}/mo`
                                : 'RM 0.00'}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 italic">
                      No resident profile linked to these records.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Sub-View Switcher: All Residents vs Deposit Clearance Queue */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setActiveSubView('all')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubView === 'all'
                ? 'bg-blue-900 text-white'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <span>All Residents</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums ${
                activeSubView === 'all'
                  ? 'bg-blue-800 text-blue-100'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {students.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveSubView('deposit-clearance')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
              activeSubView === 'deposit-clearance'
                ? 'bg-blue-900 text-white'
                : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Deposit Clearance Queue</span>
            <span
              className={`px-1.5 py-0.5 rounded text-[11px] font-mono font-semibold tabular-nums ${
                clearanceSummary.pendingCount > 0
                  ? activeSubView === 'deposit-clearance'
                    ? 'bg-amber-400 text-amber-950'
                    : 'bg-amber-100 text-amber-900 border border-amber-200'
                  : activeSubView === 'deposit-clearance'
                    ? 'bg-blue-800 text-blue-100'
                    : 'bg-slate-100 text-slate-600'
              }`}
            >
              {clearanceSummary.pendingCount} Pending
            </span>
          </button>
        </div>

        {activeSubView === 'deposit-clearance' && (
          <p className="text-xs text-slate-500">
            Policy rule: deposits are auto-eligible for refund upon{' '}
            <strong className="text-slate-700">12+ months stay</strong> or{' '}
            <strong className="text-slate-700">Ended Studies</strong>.
          </p>
        )}
      </div>

      {activeSubView === 'all' ? (
        <>
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Name, Matrix/IC, Room..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-900"
            />
          </div>

          <select
            value={locationFilter}
            onChange={(e) =>
              setLocationFilter(e.target.value as 'All' | ResidentHostelLocation)
            }
            aria-label="Filter residents by hostel location"
            className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
          >
            <option value="All">All Locations</option>
            {HOSTEL_LOCATIONS.map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
            <option value="Unassigned">Unassigned</option>
          </select>

          <select
            value={occupantTypeFilter}
            onChange={(e) =>
              setOccupantTypeFilter(e.target.value as 'All' | OccupantType)
            }
            aria-label="Filter by occupant type"
            className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
          >
            <option value="All">All Occupant Types</option>
            {OCCUPANT_TYPES.map((rt) => (
              <option key={rt} value={rt}>
                {rt}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => {
              const next = e.target.value as
                | 'All'
                | StudentStatus
                | 'Room Unassigned'
                | 'Pending Upfront Fees';
              setStatusFilter(next);
              if (next !== 'Checked-Out') {
                setCheckOutReasonFilter('All');
              }
            }}
            aria-label="Filter residents by residency status"
            className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
          >
            <option value="All">All Statuses</option>
            <option value="Room Unassigned">Room Unassigned</option>
            <option value="Pending Upfront Fees">Pending Deposit / Reg. Fee</option>
            {STUDENT_STATUSES.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          {statusFilter === 'Checked-Out' && (
            <select
              value={checkOutReasonFilter}
              onChange={(e) =>
                setCheckOutReasonFilter(
                  e.target.value as 'All' | CheckOutReason
                )
              }
              aria-label="Filter Checked-Out residents by Check-Out Reason"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Check-Out Reasons</option>
              {CHECK_OUT_REASONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.shortLabel}
                </option>
              ))}
            </select>
          )}
        </div>

        {!isViewer && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0 self-start xl:self-auto">
            {isMasterAdmin && (
              <button
                type="button"
                onClick={() => {
                  setImportModalType('tenancyHistory');
                  setShowImportModal(true);
                }}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-blue-900" />
                <span>Bulk Tenancy History</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleOpenRosterModal}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-blue-900" />
              <span>Residence Roster &amp; Balances</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setImportModalType('students');
                setShowImportModal(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              <span>Import Excel / CSV</span>
            </button>
            <button
              type="button"
              onClick={handleOpenRegisterModal}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Register Resident</span>
            </button>
          </div>
        )}
      </div>

      {/* Summary Counts */}
      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 px-1 tabular-nums">
        <span>
          Showing <strong className="text-slate-900">{filteredStudents.length}</strong> residents
        </span>
        <span aria-hidden="true">·</span>
        <span>
          <strong className="text-emerald-700">{vacantRooms.length}</strong> vacant beds available
        </span>
        {unassignedActiveCount > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                setStatusFilter(
                  statusFilter === 'Room Unassigned' ? 'All' : 'Room Unassigned'
                )
              }
              className="inline-flex items-center gap-1.5 text-amber-800 hover:text-amber-950 font-semibold cursor-pointer"
            >
              <span>{unassignedActiveCount} room unassigned</span>
              <span className="underline font-normal">
                {statusFilter === 'Room Unassigned' ? '(Show all)' : '(Filter)'}
              </span>
            </button>
          </>
        )}
        {pendingUpfrontFeesCount > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() =>
                setStatusFilter(
                  statusFilter === 'Pending Upfront Fees'
                    ? 'All'
                    : 'Pending Upfront Fees'
                )
              }
              className="inline-flex items-center gap-1.5 text-amber-800 hover:text-amber-950 font-semibold cursor-pointer"
            >
              <span>{pendingUpfrontFeesCount} pending deposit / reg. fee</span>
              <span className="underline font-normal">
                {statusFilter === 'Pending Upfront Fees' ? '(Show all)' : '(Filter)'}
              </span>
            </button>
          </>
        )}
        <span aria-hidden="true">·</span>
        <span>
          Cumulative Rent Arrears:{' '}
          <strong className={totalFilteredArrears > 0 ? 'text-red-700' : 'text-slate-900'}>
            {formatRM(totalFilteredArrears)}
          </strong>
        </span>
        {orphanStudentFilter && (
          <>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-900 border border-blue-200 font-semibold">
              <span>
                Filtered to Room ID: <span className="font-mono">{orphanStudentFilter.roomId}</span>
              </span>
              <button
                type="button"
                onClick={() => setOrphanStudentFilter(null)}
                className="inline-flex items-center gap-0.5 underline hover:text-blue-700 cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </span>
          </>
        )}
      </div>

      {/* Residents Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">
            Loading resident records...
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">
              No resident records match your current search or filters.
            </p>
            <p className="text-xs text-slate-500">
              Use &ldquo;Register Resident&rdquo; to assign a student, staff, or guest, or import historical records.
            </p>
          </div>
        ) : (
          <>
            {/* Synchronized Top Horizontal Scrollbar */}
            <div
              ref={topScrollRef}
              onScroll={handleTopScroll}
              aria-label="Horizontal table scroll bar"
              className={`overflow-x-auto overflow-y-hidden border-b border-slate-200 bg-slate-50/80 ${
                hasHorizontalOverflow ? 'block' : 'hidden'
              }`}
            >
              <div className="h-3.5" style={{ width: `${tableScrollWidth}px` }} />
            </div>

            <div
              ref={tableScrollRef}
              onScroll={handleTableScroll}
              className="max-h-[72vh] overflow-auto"
            >
              <table ref={tableElRef} className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-20 bg-slate-50 shadow-[inset_0_-1px_0_0_rgb(226,232,240)]">
                  <tr className="bg-slate-50 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 sticky left-0 top-0 z-30 bg-slate-50 min-w-[220px] shadow-[4px_0_8px_-4px_rgba(15,23,42,0.08)] border-r border-slate-200">
                      Student Name &amp; ID
                    </th>
                    <th className="py-3 px-4 min-w-[150px] whitespace-nowrap">
                      Room / Hostel
                    </th>
                    <th className="py-3 px-4 min-w-[140px] whitespace-nowrap">
                      Tenancy Period
                    </th>
                    <th className="py-3 px-4 text-right min-w-[155px] whitespace-nowrap">
                      Effective Rate
                    </th>
                    <th className="py-3 px-4 text-right min-w-[155px] whitespace-nowrap">
                      Ledger Balance
                    </th>
                    <th className="py-3 px-4 min-w-[110px] whitespace-nowrap">
                      Status
                    </th>
                    <th className="py-3 px-4 min-w-[140px] whitespace-nowrap">
                      Updated By
                    </th>
                    <th className="py-3 px-4 text-right sticky right-0 top-0 z-30 bg-slate-50 shadow-[-4px_0_8px_-4px_rgba(15,23,42,0.08)] border-l border-slate-200 whitespace-nowrap">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredStudents.map((st) => {
                    const billing = billingByStudentId.get(st.studentId)!;
                    return (
                      <tr key={st.studentId} className="group hover:bg-slate-50">
                        <td className="py-3 px-4 sticky left-0 z-10 bg-white group-hover:bg-slate-50 min-w-[220px] shadow-[4px_0_8px_-4px_rgba(15,23,42,0.08)] border-r border-slate-100">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="font-medium text-slate-900">{st.fullName}</p>
                            {billing.occupantType === 'Lecturer / Staff' && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                                Lecturer
                              </span>
                            )}
                            {billing.occupantType === 'Event Guest' && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-purple-50 text-purple-800 border border-purple-200">
                                Event
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">
                            <span className="font-mono font-semibold text-blue-900">
                              {st.studentId}
                            </span>{' '}
                            · {billing.occupantType} · {billing.occupancyMode}
                            {billing.bedsOccupied > 1 ? ` (${billing.bedsOccupied} Beds)` : ''} ·{' '}
                            {st.program}
                          </p>
                          {(st.phone || st.emergencyContact) && (
                            <p className="text-xs text-slate-400">
                              {[
                                st.phone,
                                st.emergencyContact
                                  ? `ICE: ${st.emergencyContact}`
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          {(st.assignedRoomId || '').trim() ? (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <p className="font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                                {st.assignedRoomId}
                              </p>
                              {rooms.length > 0 &&
                                !validRoomIdSet.has(
                                  normalizeRoomIdKey(st.assignedRoomId)
                                ) && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-300 whitespace-nowrap">
                                    Not in Inventory
                                  </span>
                                )}
                              {billing.bedsOccupied > 1 && (
                                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-blue-50 text-blue-900 border border-blue-200 tabular-nums whitespace-nowrap">
                                  {billing.bedsOccupied} Beds
                                </span>
                              )}
                            </div>
                          ) : st.status === 'Active' ? (
                            <StatusBadge status="Room Unassigned" />
                          ) : (
                            <p className="font-mono text-xs text-slate-400 whitespace-nowrap">
                              No Room Assigned
                            </p>
                          )}
                          <p className="text-xs text-slate-500 whitespace-nowrap mt-0.5">
                            {st.hostelLocation || 'Unassigned'}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          <p>In: {st.checkInDate}</p>
                          {st.checkOutDate && (
                            <p className="text-slate-500">Out: {st.checkOutDate}</p>
                          )}
                          <p className="text-slate-400">
                            {billing.monthsBilled}{' '}
                            {billing.monthsBilled === 1 ? 'month' : 'months'} billed
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <p className="font-semibold text-slate-900">
                            {formatRM(billing.effectiveMonthlyFee)}/mo
                          </p>
                          {billing.monthlyRebate > 0 && (
                            <p className="text-emerald-700">
                              -{formatRM(billing.monthlyRebate)} ({billing.rebateReason})
                            </p>
                          )}
                          {(billing.firstMonthCharge !== billing.effectiveMonthlyFee ||
                            billing.firstMonthNote !== 'Standard Full Month') && (
                            <p className="text-blue-900">
                              1st mo: {formatRM(billing.firstMonthCharge)} (
                              {billing.firstMonthNote})
                            </p>
                          )}
                          <div className="mt-1.5 flex flex-col items-end gap-1 font-sans">
                            {(() => {
                              const pillColor = (st: UpfrontFeeStatus) =>
                                st === 'Paid'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : st === 'Partial'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : st === 'Pending'
                                      ? 'bg-red-50 text-red-700 border-red-200'
                                      : 'bg-slate-100 text-slate-600 border-slate-200';
                              const depLabel =
                                billing.depositStatus === 'Paid'
                                  ? 'Paid'
                                  : billing.depositStatus === 'Partial'
                                    ? `Partial: RM ${billing.depositPaid.toFixed(0)}/${billing.expectedDeposit.toFixed(0)}`
                                    : billing.depositStatus === 'Pending'
                                      ? `Pending: RM ${billing.depositPending.toFixed(0)}`
                                      : 'Waived';
                              const regLabel =
                                billing.registrationFeeStatus === 'Paid'
                                  ? 'Paid'
                                  : billing.registrationFeeStatus === 'Partial'
                                    ? `Partial: RM ${billing.registrationFeePaid.toFixed(0)}/${billing.expectedRegistrationFee.toFixed(0)}`
                                    : billing.registrationFeeStatus === 'Pending'
                                      ? `Pending: RM ${billing.registrationFeePending.toFixed(0)}`
                                      : 'Waived';
                              return (
                                <>
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${pillColor(
                                      billing.depositStatus
                                    )}`}
                                    title={`Deposit: ${formatRM(billing.depositPaid)} paid of ${formatRM(billing.expectedDeposit)}`}
                                  >
                                    Deposit: {depLabel}
                                  </span>
                                  {billing.depositPaid > 0.009 &&
                                    billing.depositDisposition === 'Forfeited' && (
                                      <span
                                        className="inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold bg-purple-50 text-purple-900 border-purple-200"
                                        title={
                                          billing.depositDispositionNotes ||
                                          'Deposit forfeited (usable by GIS)'
                                        }
                                      >
                                        Deposit Forfeited: RM{' '}
                                        {billing.depositPaid.toFixed(0)} (GIS Fund)
                                      </span>
                                    )}
                                  {billing.depositPaid > 0.009 &&
                                    billing.depositDisposition === 'Refunded' && (
                                      <span
                                        className="inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold bg-slate-100 text-slate-700 border-slate-300"
                                        title={
                                          billing.depositDispositionNotes ||
                                          'Deposit refunded to student'
                                        }
                                      >
                                        Deposit Refunded: RM{' '}
                                        {billing.depositPaid.toFixed(0)}
                                      </span>
                                    )}
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] font-semibold ${pillColor(
                                      billing.registrationFeeStatus
                                    )}`}
                                    title={`Registration Fee: ${formatRM(billing.registrationFeePaid)} paid of ${formatRM(billing.expectedRegistrationFee)}`}
                                  >
                                    Reg. Fee: {regLabel}
                                  </span>
                                  {billing.upfrontFeeNotes && (
                                    <span
                                      className="text-[10px] text-slate-500 max-w-[165px] truncate"
                                      title={billing.upfrontFeeNotes}
                                    >
                                      Note: {billing.upfrontFeeNotes}
                                    </span>
                                  )}
                                </>
                              );
                            })()}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <p
                            className={`font-semibold ${
                              billing.outstandingBalance > 0
                                ? 'text-red-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {billing.outstandingBalance > 0
                              ? `Rent Due ${formatRM(billing.outstandingBalance)}`
                              : 'Rent Settled'}
                          </p>
                          <p className="text-slate-500">
                            Paid {formatRM(billing.totalRentCredited)} /{' '}
                            {formatRM(billing.totalExpectedRent)}
                          </p>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge status={st.status} />
                            {st.status === 'Checked-Out' &&
                              resolveCheckOutReason(st.checkOutReason) && (
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 text-[10px] font-semibold border rounded-md whitespace-nowrap ${getCheckOutReasonBadgeStyle(
                                    st.checkOutReason
                                  )}`}
                                  title={
                                    st.checkOutNotes
                                      ? `${st.checkOutReason}: ${st.checkOutNotes}`
                                      : st.checkOutReason
                                  }
                                >
                                  {getCheckOutReasonShortLabel(st.checkOutReason)}
                                </span>
                              )}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <p className="text-xs text-slate-700 truncate max-w-[140px]">
                            {st.updatedBy}
                          </p>
                          <p className="text-xs text-slate-400 tabular-nums whitespace-nowrap">
                            {formatTimestamp(st.updatedAt)}
                          </p>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap sticky right-0 z-10 bg-white group-hover:bg-slate-50 shadow-[-4px_0_8px_-4px_rgba(15,23,42,0.08)] border-l border-slate-100">
                          <div className="inline-flex items-center gap-1.5">
                            {!isViewer && !(st.assignedRoomId || '').trim() && (
                              <button
                                type="button"
                                onClick={() => openAssignRoomModal(st)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-md cursor-pointer"
                                title="Assign a Vacant room directly to this resident"
                              >
                                <BedDouble className="w-3 h-3" />
                                <span>Assign Room</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStmtUpfront(false);
                                setStmtLedgerTypeFilter('All');
                                setWhatsAppCopied(false);
                                setPreviewDemandNotice(false);
                                setShowFullPaymentHistory(false);
                                setStatementStudent(st);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                              title={
                                isViewer
                                  ? 'View stay history, monthly ledger, and demand statement (Read-Only)'
                                  : 'View statement, month-by-month ledger, WhatsApp breakdown, and demand notice'
                              }
                            >
                              <FileText className="w-3 h-3" />
                              <span>Statement / Demand</span>
                            </button>
                            {!isViewer &&
                              st.status === 'Active' &&
                              Boolean((st.assignedRoomId || '').trim()) && (
                                <button
                                  type="button"
                                  onClick={() => openTransferModal(st)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md cursor-pointer"
                                  title="Transfer resident to another bed/room"
                                >
                                  <ArrowLeftRight className="w-3 h-3" />
                                  <span>Transfer Room</span>
                                </button>
                              )}
                            {!isViewer && (
                              <button
                                type="button"
                                onClick={() => openEditModal(st, false)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                                <span>Edit</span>
                              </button>
                            )}
                            {!isViewer && st.status !== 'Checked-Out' && (
                              <button
                                type="button"
                                onClick={() => openEditModal(st, true)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                              >
                                <LogOut className="w-3 h-3" />
                                <span>Check Out</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
        </>
      ) : (
        /* Checked-Out Deposit Clearance Queue */
        <div className="space-y-5">
          {/* 3 Summary Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Pending Deposit Decisions</span>
                <ShieldCheck className="w-4 h-4 text-amber-600" />
              </div>
              <p className="font-display text-2xl font-bold text-slate-900 mt-2 font-mono tabular-nums">
                {clearanceSummary.pendingCount}{' '}
                <span className="text-sm font-semibold text-slate-500 font-sans">
                  {clearanceSummary.pendingCount === 1 ? 'resident' : 'residents'}
                </span>
              </p>
              <p className="text-xs text-slate-600 mt-1 font-mono tabular-nums">
                {formatRM(clearanceSummary.pendingTotalRM)} held across checked-out stays
              </p>
            </div>

            <div className="bg-white border border-emerald-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs font-medium text-emerald-800">
                <span>Policy-Eligible for Refund</span>
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              </div>
              <p className="font-display text-2xl font-bold text-emerald-700 mt-2 font-mono tabular-nums">
                {formatRM(clearanceSummary.eligibleTotalRM)}
              </p>
              <p className="text-xs text-emerald-700/80 mt-1 tabular-nums">
                {clearanceSummary.eligibleCount}{' '}
                {clearanceSummary.eligibleCount === 1 ? 'resident' : 'residents'} · 12+ months stay or Ended Studies
              </p>
            </div>

            <div className="bg-white border border-amber-200 rounded-xl p-4">
              <div className="flex items-center justify-between text-xs font-medium text-amber-900">
                <span>Pending Top Management / Forfeiture Review</span>
                <AlertTriangle className="w-4 h-4 text-amber-600" />
              </div>
              <p className="font-display text-2xl font-bold text-amber-700 mt-2 font-mono tabular-nums">
                {formatRM(clearanceSummary.reviewTotalRM)}
              </p>
              <p className="text-xs text-amber-800/80 mt-1 tabular-nums">
                {clearanceSummary.reviewCount}{' '}
                {clearanceSummary.reviewCount === 1 ? 'resident' : 'residents'} · &lt; 12 months, Quit Studies, Moving Out, or MIA
              </p>
            </div>
          </div>

          {/* Queue Filter & History Toolbar */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  {
                    key: 'Pending',
                    label: `Pending (${clearanceSummary.pendingCount})`,
                  },
                  {
                    key: 'Refunded',
                    label: `Refunded (${clearanceSummary.refundedCount})`,
                  },
                  {
                    key: 'Forfeited',
                    label: `Forfeited (${clearanceSummary.forfeitedCount})`,
                  },
                  {
                    key: 'All',
                    label: `All History (${clearanceSummary.totalHistoryCount})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setClearanceStatusFilter(tab.key)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer whitespace-nowrap ${
                    clearanceStatusFilter === tab.key
                      ? 'bg-blue-900 text-white border-blue-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative w-full sm:w-56">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={clearanceSearchQuery}
                  onChange={(e) => setClearanceSearchQuery(e.target.value)}
                  placeholder="Search Name, ID, Unit..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-900"
                />
              </div>
              <select
                value={clearanceLocationFilter}
                onChange={(e) =>
                  setClearanceLocationFilter(
                    e.target.value as 'All' | ResidentHostelLocation
                  )
                }
                aria-label="Filter deposit clearance by hostel location"
                className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
              >
                <option value="All">All Locations</option>
                {HOSTEL_LOCATIONS.map((loc) => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
                <option value="Unassigned">Unassigned</option>
              </select>
            </div>
          </div>

          {/* Deposit Clearance Action Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-sm text-slate-500">
                Loading deposit clearance queue...
              </div>
            ) : filteredClearanceRecords.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-900">
                  {clearanceStatusFilter === 'Pending'
                    ? 'No checked-out residents have unresolved deposits pending review.'
                    : 'No checked-out deposit records match the selected filter.'}
                </p>
                <p className="text-xs text-slate-500">
                  {clearanceStatusFilter === 'Pending'
                    ? 'Switch to Refunded, Forfeited, or All History above to review past deposit clearance decisions.'
                    : 'Try clearing the search query or switching the status filter.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[72vh] overflow-y-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                    <tr className="text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4 min-w-[200px]">
                        Student Name &amp; ID
                      </th>
                      <th className="py-3 px-4 min-w-[150px] whitespace-nowrap">
                        Last Unit / Hostel
                      </th>
                      <th className="py-3 px-4 min-w-[185px] whitespace-nowrap">
                        Stay Period &amp; Duration
                      </th>
                      <th className="py-3 px-4 min-w-[150px] whitespace-nowrap">
                        Check-Out Reason
                      </th>
                      <th className="py-3 px-4 min-w-[195px] whitespace-nowrap">
                        Policy Eligibility
                      </th>
                      <th className="py-3 px-4 text-right min-w-[165px] whitespace-nowrap">
                        Deposit Held (RM)
                      </th>
                      <th className="py-3 px-4 text-right min-w-[250px] whitespace-nowrap">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredClearanceRecords.map((row) => {
                      const { student, billing, eligibility } = row;
                      const reason = resolveCheckOutReason(student.checkOutReason);
                      const policyBadge =
                        eligibility.policyStatus === 'Eligible (12+ Months Stay)'
                          ? {
                              label: 'Eligible: 12+ Months',
                              cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
                            }
                          : eligibility.policyStatus === 'Eligible (Ended Studies)'
                            ? {
                                label: 'Eligible: Ended Studies',
                                cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
                              }
                            : eligibility.policyStatus ===
                                'Ineligible (MIA / Early Departure)'
                              ? {
                                  label: 'MIA / Breach',
                                  cls: 'bg-red-50 text-red-800 border-red-200',
                                }
                              : {
                                  label: 'Special Case: Top Management Decision',
                                  cls: 'bg-amber-50 text-amber-900 border-amber-200',
                                };

                      return (
                        <tr
                          key={student.studentId}
                          className="hover:bg-slate-50/70 align-top"
                        >
                          <td className="py-3 px-4">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStmtUpfront(false);
                                setStmtLedgerTypeFilter('All');
                                setWhatsAppCopied(false);
                                setPreviewDemandNotice(false);
                                setShowFullPaymentHistory(false);
                                setStatementStudent(student);
                              }}
                              className="text-left group/name cursor-pointer"
                            >
                              <p className="font-semibold text-slate-900 group-hover/name:text-blue-900 group-hover/name:underline">
                                {student.fullName}
                              </p>
                              <p className="text-xs font-mono text-slate-500">
                                {student.studentId}
                              </p>
                            </button>
                          </td>
                          <td className="py-3 px-4">
                            <p className="font-mono text-xs font-semibold text-slate-800">
                              {student.assignedRoomId || 'Unassigned'}
                            </p>
                            <p className="text-xs text-slate-500">
                              {student.hostelLocation}
                            </p>
                          </td>
                          <td className="py-3 px-4 text-xs tabular-nums">
                            <p className="font-mono text-slate-800 whitespace-nowrap">
                              {student.checkInDate || '—'} &rarr;{' '}
                              {student.checkOutDate || '—'}
                            </p>
                            <p className="text-slate-500 font-medium mt-0.5">
                              {eligibility.stayDurationLabel}{' '}
                              <span className="text-slate-400">
                                ({eligibility.stayDays} days)
                              </span>
                            </p>
                          </td>
                          <td className="py-3 px-4">
                            {reason ? (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold border rounded-md whitespace-nowrap ${getCheckOutReasonBadgeStyle(
                                  reason
                                )}`}
                              >
                                {getCheckOutReasonShortLabel(reason)}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-400 italic">
                                Not specified
                              </span>
                            )}
                            {student.checkOutNotes && (
                              <p
                                className="text-[11px] text-slate-500 mt-1 max-w-[180px] truncate"
                                title={student.checkOutNotes}
                              >
                                {student.checkOutNotes}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold border rounded-md whitespace-nowrap ${policyBadge.cls}`}
                            >
                              {policyBadge.label}
                            </span>
                            {billing.depositDisposition !== 'Held' && (
                              <div className="mt-1.5 space-y-0.5">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 text-[10px] font-semibold border rounded ${
                                    billing.depositDisposition === 'Refunded'
                                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                      : 'bg-purple-50 text-purple-900 border-purple-200'
                                  }`}
                                >
                                  {billing.depositDisposition === 'Refunded'
                                    ? `Refunded (${billing.depositDispositionDate || '—'})`
                                    : `Forfeited to GIS (${billing.depositDispositionDate || '—'})`}
                                </span>
                                {billing.depositDispositionNotes && (
                                  <p
                                    className="text-[11px] text-slate-500 max-w-[210px] truncate"
                                    title={billing.depositDispositionNotes}
                                  >
                                    {billing.depositDispositionNotes}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <p className="font-mono font-bold text-slate-900 tabular-nums">
                              {formatRM(billing.depositPaid)}
                            </p>
                            {billing.outstandingBalance > 0.009 && (
                              <p
                                className="inline-flex items-center gap-1 mt-1 px-1.5 py-0.5 rounded bg-red-50 border border-red-200 text-[10px] font-semibold text-red-700 font-mono tabular-nums"
                                title="This resident still has unpaid monthly rent arrears"
                              >
                                Rent Due: {formatRM(billing.outstandingBalance)}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                              {!isViewer &&
                                billing.depositDisposition === 'Held' && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        openClearanceDecisionModal(row, 'refund')
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 rounded-md cursor-pointer"
                                    >
                                      <Check className="w-3 h-3" />
                                      <span>Approve &amp; Refund</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        openClearanceDecisionModal(row, 'forfeit')
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-purple-900 bg-purple-50 border border-purple-200 hover:bg-purple-100 disabled:opacity-50 rounded-md cursor-pointer"
                                    >
                                      <span>Mark Forfeited (GIS Fund)</span>
                                    </button>
                                  </>
                                )}
                              {!isViewer &&
                                billing.depositDisposition !== 'Held' && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        openClearanceDecisionModal(
                                          row,
                                          billing.depositDisposition === 'Refunded'
                                            ? 'refund'
                                            : 'forfeit'
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      <span>Update Note</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={submitting}
                                      onClick={() =>
                                        void handleResetClearanceToHeld(student)
                                      }
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                                      title="Return decision to Pending Review (Held)"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Reset</span>
                                    </button>
                                  </>
                                )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingStmtUpfront(false);
                                  setStmtLedgerTypeFilter('All');
                                  setWhatsAppCopied(false);
                                  setPreviewDemandNotice(false);
                                  setShowFullPaymentHistory(false);
                                  setStatementStudent(student);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                              >
                                <FileText className="w-3 h-3" />
                                <span>Statement</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Register New Resident Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Register Resident / Import Past Record
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Register an Active resident (locks bed/unit) or import a Checked-Out past resident for arrears tracking
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowRegisterModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleRegisterSubmit}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                {/* Status + Resident Type + Occupancy Mode */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Registration Mode
                    </label>
                    <select
                      value={regStatus}
                      onChange={(e) =>
                        handleRegStatusChange(e.target.value as 'Active' | 'Checked-Out')
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      <option value="Active">
                        Active ({vacantRooms.length === 0 ? 'Room Unassigned' : 'Occupy Bed or Leave Unassigned'})
                      </option>
                      <option value="Checked-Out">
                        Checked-Out (Past Record Import)
                      </option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Occupant Type
                    </label>
                    <select
                      value={regOccupantType}
                      onChange={(e) =>
                        handleRegOccupantTypeChange(e.target.value as OccupantType)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {OCCUPANT_TYPES.map((rt) => (
                        <option key={rt} value={rt}>
                          {rt}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={regRoomId && regOccupancyMode === 'Custom Multi-Bed' ? '' : 'sm:col-span-2'}>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Occupancy Mode
                    </label>
                    <select
                      value={!regRoomId ? '' : regOccupancyMode}
                      disabled={!regRoomId}
                      onChange={(e) => {
                        const mode = e.target.value as OccupancyMode;
                        setRegOccupancyMode(mode);
                        if (selectedRegisterRoom) {
                          const nextBeds =
                            mode === 'Whole Unit Exclusive'
                              ? Math.max(1, regUnitAvailability.totalBeds)
                              : mode === 'Custom Multi-Bed'
                                ? Math.min(
                                    Math.max(1, regUnitAvailability.availableForResident || 4),
                                    2
                                  )
                                : 1;
                          setRegBedsOccupied(String(nextBeds));
                          const nextStd = String(selectedRegisterRoom.monthlyRate * nextBeds);
                          setRegStandardRate(nextStd);
                          syncRegFirstMonth(regCheckInDate, nextStd, regMonthlyRebate);
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                    >
                      {!regRoomId && (
                        <option value="">Unassigned (Disabled until room assigned)</option>
                      )}
                      {OCCUPANCY_MODES.map((om) => (
                        <option
                          key={om}
                          value={om}
                          disabled={
                            om === 'Whole Unit Exclusive' &&
                            regStatus === 'Active' &&
                            Boolean(selectedRegisterRoom) &&
                            !regUnitAvailability.isUnitEmptyForExclusive
                          }
                        >
                          {om}
                          {om === 'Whole Unit Exclusive' &&
                          regStatus === 'Active' &&
                          Boolean(selectedRegisterRoom) &&
                          !regUnitAvailability.isUnitEmptyForExclusive
                            ? ' (Unit has other occupied/blocked beds)'
                            : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  {regRoomId && regOccupancyMode === 'Custom Multi-Bed' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Number of Beds Occupied
                        {regStatus === 'Active' && selectedRegisterRoom
                          ? ` (1–${Math.max(1, regUnitAvailability.availableForResident)} available)`
                          : ''}
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={
                          regStatus === 'Active' && selectedRegisterRoom
                            ? Math.max(1, regUnitAvailability.availableForResident)
                            : 12
                        }
                        value={regBedsOccupied}
                        onChange={(e) => {
                          const maxCap =
                            regStatus === 'Active' && selectedRegisterRoom
                              ? Math.max(1, regUnitAvailability.availableForResident)
                              : 12;
                          const n = Math.min(
                            maxCap,
                            Math.max(1, Math.floor(Number(e.target.value) || 1))
                          );
                          setRegBedsOccupied(String(n));
                          if (selectedRegisterRoom) {
                            const nextStd = String(selectedRegisterRoom.monthlyRate * n);
                            setRegStandardRate(nextStd);
                            syncRegFirstMonth(regCheckInDate, nextStd, regMonthlyRebate);
                          }
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Resident ID (Matrix / IC / Staff No.)
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      maxLength={64}
                      value={regStudentId}
                      onChange={(e) => setRegStudentId(e.target.value)}
                      placeholder="e.g. GIS250301 or STF-GIS-020"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Program / Category
                    </label>
                    <select
                      value={regProgram}
                      onChange={(e) => setRegProgram(e.target.value as ProgramType)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {PROGRAMS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name (as per IC / Passport)
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={120}
                    value={regFullName}
                    onChange={(e) => setRegFullName(e.target.value)}
                    placeholder="e.g. Aisyah binti Mohd Farid"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="text"
                      required
                      minLength={6}
                      maxLength={32}
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      placeholder="e.g. 012-345 6789"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Emergency Contact
                    </label>
                    <input
                      type="text"
                      required
                      minLength={6}
                      maxLength={120}
                      value={regEmergency}
                      onChange={(e) => setRegEmergency(e.target.value)}
                      placeholder="e.g. Farid (Father) 019-221 8810"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {regStatus === 'Checked-Out'
                      ? 'Historical Room / Bed Occupied (Optional)'
                      : 'Assign Vacant Room / Bed (Optional)'}
                  </label>
                  <select
                    value={regRoomId}
                    onChange={(e) => handleRoomSelectionChange(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  >
                    <option value="">Unassigned (Assign Room Later)</option>
                    {registerRoomChoices.map((r) => (
                      <option key={r.roomId} value={r.roomId}>
                        {r.roomId} — {r.location} (Blk {r.block}, Unit {r.unitNo}, {r.bedSlot}) · {formatRM(r.monthlyRate)}/mo
                        {regStatus === 'Checked-Out' ? ` [${r.status}]` : ''}
                      </option>
                    ))}
                  </select>
                  {!regRoomId && (
                    <p className="mt-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                      Student will be registered without a room. Monthly rent will remain RM 0 until a room is assigned via &apos;Assign Room&apos;.
                    </p>
                  )}
                  {regStatus === 'Checked-Out' && regRoomId && (
                    <p className="text-xs text-slate-600 mt-1">
                      Historical import: the selected room&apos;s current live status will <strong>not</strong> be changed.
                    </p>
                  )}
                  {regStatus === 'Active' &&
                    (regOccupancyMode === 'Whole Unit Exclusive' ||
                      regOccupancyMode === 'Custom Multi-Bed') &&
                    selectedRegisterRoom && (
                      <div className="mt-2 p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                        {regSiblingVacantBeds.length > 0 ? (
                          <p>
                            <strong>{regOccupancyMode}:</strong> Registering in{' '}
                            <span className="font-mono">{selectedRegisterRoom.roomId}</span> will also
                            lock{' '}
                            <strong className="font-mono">
                              {regSiblingVacantBeds.map((b) => b.roomId).join(', ')}
                            </strong>{' '}
                            as <strong>Reserved / Blocked</strong>.
                          </p>
                        ) : (
                          <p>
                            <strong>{regOccupancyMode}:</strong> Only primary bed{' '}
                            <span className="font-mono">{selectedRegisterRoom.roomId}</span> will be
                            occupied in Block {selectedRegisterRoom.block} Unit{' '}
                            {selectedRegisterRoom.unitNo}.
                          </p>
                        )}
                      </div>
                    )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Check-In Date
                    </label>
                    <input
                      type="date"
                      required
                      value={regCheckInDate}
                      onChange={(e) => {
                        setRegCheckInDate(e.target.value);
                        if (regRoomId) {
                          syncRegFirstMonth(
                            e.target.value,
                            regStandardRate,
                            regMonthlyRebate
                          );
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  {regStatus === 'Checked-Out' && (
                    <>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Check-Out Date
                        </label>
                        <input
                          type="date"
                          required
                          value={regCheckOutDate}
                          onChange={(e) => setRegCheckOutDate(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Check-Out Reason
                        </label>
                        <select
                          required
                          value={regCheckOutReason}
                          onChange={(e) =>
                            setRegCheckOutReason(e.target.value as CheckOutReason)
                          }
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        >
                          {CHECK_OUT_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Check-Out Remarks (Optional)
                        </label>
                        <input
                          type="text"
                          maxLength={240}
                          value={regCheckOutNotes}
                          onChange={(e) => setRegCheckOutNotes(e.target.value)}
                          placeholder="Optional departure notes"
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    </>
                  )}
                </div>

                {/* Upfront Fees: Hostel Deposit & Registration Fee (Isolated from Monthly Rent) */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-700">
                      Hostel Deposit &amp; Registration Fee (Tracked Separately from Rent)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Any paid now auto-issues receipt(s)
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Expected Deposit (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={regExpectedDeposit}
                        onChange={(e) => {
                          setRegExpectedDeposit(e.target.value);
                          setRegExpectedUpfrontManual(true);
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Deposit Paid Now (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={regDepositPaid}
                        onChange={(e) => setRegDepositPaid(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Expected Registration Fee (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={regExpectedRegFee}
                        onChange={(e) => {
                          setRegExpectedRegFee(e.target.value);
                          setRegExpectedUpfrontManual(true);
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Registration Fee Paid Now (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={regRegFeePaidNow}
                        onChange={(e) => setRegRegFeePaidNow(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Upfront Fee Notes (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={regUpfrontFeeNotes}
                        onChange={(e) => setRegUpfrontFeeNotes(e.target.value)}
                        placeholder="e.g. Waived by management, installment RM 150 next month, PTPTN sponsor..."
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  </div>
                </div>

                {/* Pricing, Monthly Rebates & First-Month Proration */}
                <div className={`border border-slate-200 rounded-lg p-3.5 space-y-3 ${!regRoomId ? 'bg-slate-100/80 opacity-80' : 'bg-slate-50'}`}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-700">
                      Monthly Rate, Concession &amp; First-Month Proration
                      {!regRoomId && (
                        <span className="ml-1.5 font-normal text-amber-800">
                          (RM 0.00 until room assigned)
                        </span>
                      )}
                    </span>
                    <span className="text-xs font-mono font-semibold text-blue-900 tabular-nums">
                      Effective Monthly Fee: {formatRM(!regRoomId ? 0 : regEffectiveFee)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Standard Room Rate (RM)
                      </label>
                      <input
                        type="number"
                        required={!regRoomId ? false : true}
                        disabled={!regRoomId}
                        min={0}
                        max={10000}
                        step="0.01"
                        value={!regRoomId ? '0' : regStandardRate}
                        onChange={(e) => {
                          setRegStandardRate(e.target.value);
                          syncRegFirstMonth(
                            regCheckInDate,
                            e.target.value,
                            regMonthlyRebate
                          );
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Monthly Rebate (RM)
                        </label>
                        {regRoomId && (
                          <button
                            type="button"
                            onClick={() => {
                              setRegMonthlyRebate(regStandardRate);
                              setRegRebateReason(
                                regOccupantType === 'Lecturer / Staff'
                                  ? 'Staff Housing'
                                  : 'Management Rebate'
                              );
                              setRegFirstMonthCharge('0');
                              setRegFirstMonthNote('100% Rebate (Complimentary)');
                              setRegFirstMonthManual(true);
                            }}
                            className="text-[11px] font-semibold text-blue-900 hover:underline cursor-pointer"
                          >
                            100% Rebate (RM 0)
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        required={!regRoomId ? false : true}
                        disabled={!regRoomId}
                        min={0}
                        max={10000}
                        step="0.01"
                        value={!regRoomId ? '0' : regMonthlyRebate}
                        onChange={(e) => {
                          setRegMonthlyRebate(e.target.value);
                          syncRegFirstMonth(
                            regCheckInDate,
                            regStandardRate,
                            e.target.value
                          );
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Rebate Reason
                      </label>
                      <select
                        value={!regRoomId ? 'None' : regRebateReason}
                        disabled={!regRoomId}
                        onChange={(e) => setRegRebateReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                      >
                        {REBATE_REASONS.map((rr) => (
                          <option key={rr} value={rr}>
                            {rr}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-slate-200 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-medium text-slate-700">
                        First Month Rule (Day &gt; 15 = 50% Half-Rate)
                      </span>
                      <button
                        type="button"
                        disabled={!regRoomId}
                        onClick={() =>
                          syncRegFirstMonth(
                            regCheckInDate,
                            regStandardRate,
                            regMonthlyRebate,
                            true
                          )
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-900 hover:text-blue-700 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Apply Auto-Rule</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          First Month Charge (RM)
                        </label>
                        <input
                          type="number"
                          required={!regRoomId ? false : true}
                          disabled={!regRoomId}
                          min={0}
                          max={10000}
                          step="0.01"
                          value={!regRoomId ? '0' : regFirstMonthCharge}
                          onChange={(e) => {
                            setRegFirstMonthCharge(e.target.value);
                            setRegFirstMonthManual(true);
                          }}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          First Month Proration Note
                        </label>
                        <input
                          type="text"
                          disabled={!regRoomId}
                          maxLength={64}
                          value={!regRoomId ? 'Unassigned — No Room Rent' : regFirstMonthNote}
                          onChange={(e) => {
                            setRegFirstMonthNote(e.target.value);
                            setRegFirstMonthManual(true);
                          }}
                          placeholder="e.g. After 15th Half-Rate"
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowRegisterModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting
                    ? 'Saving...'
                    : regStatus === 'Checked-Out'
                      ? 'Import Past Resident'
                      : !regRoomId
                        ? 'Register (Room Unassigned)'
                        : 'Register & Occupy Bed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit / Check-Out Resident Modal */}
      {editingStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Manage Resident · {editingStudent.studentId}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Room: {editingStudent.assignedRoomId || 'Room Unassigned'} ({editingStudent.hostelLocation || 'Unassigned'})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingStudent(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleEditSubmit}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Residency Status
                    </label>
                    <select
                      value={editStatus}
                      onChange={(e) =>
                        handleEditStatusChange(e.target.value as StudentStatus)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {STUDENT_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Occupant Type
                    </label>
                    <select
                      value={editOccupantType}
                      onChange={(e) =>
                        setEditOccupantType(e.target.value as OccupantType)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {OCCUPANT_TYPES.map((rt) => (
                        <option key={rt} value={rt}>
                          {rt}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    className={
                      ((editingStudent.assignedRoomId || '').trim() || editNewRoomId) &&
                      editOccupancyMode === 'Custom Multi-Bed'
                        ? ''
                        : 'sm:col-span-2'
                    }
                  >
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Occupancy Mode
                    </label>
                    <select
                      value={
                        !(editingStudent.assignedRoomId || '').trim() && !editNewRoomId
                          ? ''
                          : editOccupancyMode
                      }
                      disabled={
                        !(editingStudent.assignedRoomId || '').trim() && !editNewRoomId
                      }
                      onChange={(e) => {
                        const mode = e.target.value as OccupancyMode;
                        setEditOccupancyMode(mode);
                        if (editTargetRoom) {
                          const nextBeds =
                            mode === 'Whole Unit Exclusive'
                              ? Math.max(1, editUnitAvailability.totalBeds)
                              : mode === 'Custom Multi-Bed'
                                ? Math.min(
                                    Math.max(1, editUnitAvailability.availableForResident || 4),
                                    Math.max(1, Number(editBedsOccupied) || 2)
                                  )
                                : 1;
                          setEditBedsOccupied(String(nextBeds));
                          const nextStd = String(editTargetRoom.monthlyRate * nextBeds);
                          setEditStandardRate(nextStd);
                          syncEditFirstMonth(editCheckInDate, nextStd, editMonthlyRebate);
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                    >
                      {!(editingStudent.assignedRoomId || '').trim() && !editNewRoomId && (
                        <option value="">Unassigned (Select a Vacant Room below first)</option>
                      )}
                      {OCCUPANCY_MODES.map((om) => (
                        <option
                          key={om}
                          value={om}
                          disabled={
                            om === 'Whole Unit Exclusive' &&
                            editStatus === 'Active' &&
                            Boolean(editTargetRoom) &&
                            !editUnitAvailability.isUnitEmptyForExclusive
                          }
                        >
                          {om}
                          {om === 'Whole Unit Exclusive' &&
                          editStatus === 'Active' &&
                          Boolean(editTargetRoom) &&
                          !editUnitAvailability.isUnitEmptyForExclusive
                            ? ' (Unit has other occupied/blocked beds)'
                            : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {((editingStudent.assignedRoomId || '').trim() || editNewRoomId) &&
                    editOccupancyMode === 'Custom Multi-Bed' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Number of Beds Occupied
                          {editTargetRoom && editStatus === 'Active'
                            ? ` (1–${Math.max(1, editUnitAvailability.availableForResident)} available)`
                            : ''}
                        </label>
                        <input
                          type="number"
                          required
                          min={1}
                          max={
                            editTargetRoom && editStatus === 'Active'
                              ? Math.max(1, editUnitAvailability.availableForResident)
                              : 12
                          }
                          value={editBedsOccupied}
                          onChange={(e) => {
                            const maxCap =
                              editTargetRoom && editStatus === 'Active'
                                ? Math.max(1, editUnitAvailability.availableForResident)
                                : 12;
                            const n = Math.min(
                              maxCap,
                              Math.max(1, Math.floor(Number(e.target.value) || 1))
                            );
                            setEditBedsOccupied(String(n));
                            if (editTargetRoom) {
                              const nextStd = String(editTargetRoom.monthlyRate * n);
                              setEditStandardRate(nextStd);
                              syncEditFirstMonth(editCheckInDate, nextStd, editMonthlyRebate);
                            }
                          }}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    )}
                </div>

                {editingStudent.status !== 'Checked-Out' &&
                  editStatus === 'Checked-Out' && (
                    <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      {editingStudent.assignedRoomId ? (
                        <>
                          Saving with status <strong>Checked-Out</strong> will
                          automatically release room{' '}
                          <span className="font-mono font-semibold">
                            {editingStudent.assignedRoomId}
                          </span>{' '}
                          and any multi-bed / exclusive blocked beds back to <strong>Vacant</strong>.
                        </>
                      ) : (
                        <>
                          Saving with status <strong>Checked-Out</strong> will mark this
                          unassigned resident as checked out.
                        </>
                      )}
                    </div>
                  )}

                {editStatus === 'Active' &&
                  (editOccupancyMode === 'Whole Unit Exclusive' ||
                    editOccupancyMode === 'Custom Multi-Bed') &&
                  editTargetRoom && (
                    <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                      <strong>{editOccupancyMode}:</strong>{' '}
                      {editExclusiveSiblingCount > 0
                        ? `${editExclusiveSiblingCount} sibling bed(s) in the same unit will be held as Reserved / Blocked.`
                        : 'Only the primary bed will be occupied (no sibling beds locked).'}
                    </div>
                  )}

                {editStatus === 'Checked-Out' && (
                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Check-Out Date (YYYY-MM-DD)
                        </label>
                        <input
                          type="date"
                          required
                          value={editCheckOutDate}
                          onChange={(e) => setEditCheckOutDate(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Check-Out Reason
                        </label>
                        <select
                          required
                          value={editCheckOutReason}
                          onChange={(e) => {
                            const nextReason = e.target.value as CheckOutReason | '';
                            setEditCheckOutReason(nextReason);
                            if (
                              nextReason !== 'MIA' &&
                              nextReason !== 'Quit Studies'
                            ) {
                              setEditForfeitDepositForMia(false);
                            }
                          }}
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        >
                          <option value="">Select Check-Out Reason...</option>
                          {CHECK_OUT_REASONS.map((r) => (
                            <option key={r.value} value={r.value}>
                              {r.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Check-Out Remarks (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={editCheckOutNotes}
                        onChange={(e) => setEditCheckOutNotes(e.target.value)}
                        placeholder="Optional remarks — e.g. last seen date, key status, or moving details"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>

                    {(editCheckOutReason === 'MIA' ||
                      editCheckOutReason === 'Quit Studies') &&
                      (Number(editDepositPaid) > 0 || editingStudent.depositPaid > 0) &&
                      editDepositDisposition === 'Held' && (
                        <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={editForfeitDepositForMia}
                            onChange={(e) =>
                              setEditForfeitDepositForMia(e.target.checked)
                            }
                            className="mt-0.5 h-4 w-4 rounded border-red-300 text-red-700 focus:ring-red-600"
                          />
                          <span>
                            Mark paid deposit (
                            <strong>
                              {formatRM(
                                Number(editDepositPaid) || editingStudent.depositPaid
                              )}
                            </strong>
                            ) as <strong>Forfeited (Usable by GIS)</strong> due to
                            early departure / breach of minimum stay
                          </span>
                        </label>
                      )}
                  </div>
                )}

                {editStatus !== 'Checked-Out' && (
                  <div
                    className={
                      !(editingStudent.assignedRoomId || '').trim()
                        ? 'p-3.5 rounded-lg bg-amber-50/70 border border-amber-200'
                        : ''
                    }
                  >
                    <label className="block text-xs font-semibold text-slate-800 mb-1">
                      {editingStudent.status === 'Checked-Out'
                        ? 'Assign Vacant Room for Re-Check-In'
                        : !(editingStudent.assignedRoomId || '').trim()
                          ? 'Assign Vacant Room / Bed (Currently Unassigned)'
                          : 'Transfer Room (Optional — Vacant Beds Only)'}
                    </label>
                    <select
                      value={editNewRoomId}
                      onChange={(e) => {
                        const nextRoomId = e.target.value;
                        setEditNewRoomId(nextRoomId);
                        const rm = vacantRooms.find((r) => r.roomId === nextRoomId);
                        if (rm) {
                          const avail = getUnitAvailabilityForRoom(
                            rm,
                            rooms,
                            editingStudent.studentId,
                            editingStudent.occupancyMode
                          );
                          let mode = editOccupancyMode;
                          if (mode === 'Whole Unit Exclusive' && !avail.isUnitEmptyForExclusive) {
                            mode = 'Single Bed';
                            setEditOccupancyMode('Single Bed');
                          }
                          const beds =
                            mode === 'Whole Unit Exclusive'
                              ? Math.max(1, avail.totalBeds)
                              : mode === 'Custom Multi-Bed'
                                ? Math.min(Math.max(1, avail.availableForResident), Math.max(1, Number(editBedsOccupied) || 2))
                                : 1;
                          setEditBedsOccupied(String(beds));
                          const nextStd = String(rm.monthlyRate * beds);
                          setEditStandardRate(nextStd);
                          syncEditFirstMonth(editCheckInDate, nextStd, editMonthlyRebate);
                        }
                      }}
                      required={editingStudent.status === 'Checked-Out'}
                      className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {editingStudent.status !== 'Checked-Out' && (
                        <option value="">
                          {editingStudent.assignedRoomId
                            ? `Keep current room (${editingStudent.assignedRoomId})`
                            : 'Keep Unassigned (Select a Vacant Room to assign)'}
                        </option>
                      )}
                      {vacantRooms.map((r) => (
                        <option key={r.roomId} value={r.roomId}>
                          {r.roomId} — {r.location} ({formatRM(r.monthlyRate)}/mo)
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={120}
                      value={editFullName}
                      onChange={(e) => setEditFullName(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Program / Category
                    </label>
                    <select
                      value={editProgram}
                      onChange={(e) => setEditProgram(e.target.value as ProgramType)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {PROGRAMS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Phone Number
                    </label>
                    <input
                      type="text"
                      maxLength={32}
                      value={editPhone}
                      onChange={(e) => setEditPhone(e.target.value)}
                      placeholder="Optional — e.g. 012-345 6789"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Emergency Contact
                    </label>
                    <input
                      type="text"
                      maxLength={120}
                      value={editEmergency}
                      onChange={(e) => setEditEmergency(e.target.value)}
                      placeholder="Optional — e.g. Parent / Guardian contact"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Check-In Date
                    </label>
                    <input
                      type="date"
                      required
                      value={editCheckInDate}
                      onChange={(e) => {
                        setEditCheckInDate(e.target.value);
                        syncEditFirstMonth(
                          e.target.value,
                          editStandardRate,
                          editMonthlyRebate
                        );
                      }}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Deposit Paid Fallback (RM)
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      max={50000}
                      step="0.01"
                      value={editDepositPaid}
                      onChange={(e) => setEditDepositPaid(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                {/* Expected Deposit & Registration Fee Settings */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-700">
                      Expected Deposit, Registration Fee &amp; Upfront Notes
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Set to 0 if waived
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Expected Deposit (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={editExpectedDeposit}
                        onChange={(e) => setEditExpectedDeposit(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Expected Registration Fee (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={50000}
                        step="0.01"
                        value={editExpectedRegFee}
                        onChange={(e) => setEditExpectedRegFee(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Upfront Fee Notes (Waivers / Installments / Remarks)
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={editUpfrontFeeNotes}
                        onChange={(e) => setEditUpfrontFeeNotes(e.target.value)}
                        placeholder="Optional remarks for deposit or registration fee"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>

                    {(Number(editDepositPaid) > 0 || editingStudent.depositPaid > 0) && (
                      <div className="sm:col-span-2 pt-3 border-t border-slate-200 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <label className="text-xs font-semibold text-slate-800">
                            Security Deposit Disposition ({formatRM(Number(editDepositPaid) || editingStudent.depositPaid)} Paid)
                          </label>
                          {editDepositDisposition === 'Forfeited' && (
                            <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-purple-100 text-purple-900 border border-purple-200">
                              Usable by GIS (Non-Refundable)
                            </span>
                          )}
                          {editDepositDisposition === 'Refunded' && (
                            <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-800 border border-slate-300">
                              Returned to Student
                            </span>
                          )}
                        </div>
                        <select
                          value={editDepositDisposition}
                          onChange={(e) => {
                            const next = e.target.value as DepositDisposition;
                            setEditDepositDisposition(next);
                            if (next !== 'Held' && !editDepositDispositionDate) {
                              setEditDepositDispositionDate(
                                editCheckOutDate || getTodayISO()
                              );
                            }
                          }}
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        >
                          <option value="Held">Held (Refundable Liability)</option>
                          <option value="Forfeited">
                            Forfeited (Rejected Refund — Usable by GIS)
                          </option>
                          <option value="Refunded">Refunded to Student</option>
                        </select>

                        {editDepositDisposition !== 'Held' && (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-xs font-medium text-slate-700 mb-1">
                                {editDepositDisposition === 'Refunded'
                                  ? 'Refund Date'
                                  : 'Forfeiture Date'}
                              </label>
                              <input
                                type="date"
                                value={editDepositDispositionDate}
                                onChange={(e) =>
                                  setEditDepositDispositionDate(e.target.value)
                                }
                                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                              />
                            </div>
                            <div className="sm:col-span-2">
                              <label className="block text-xs font-medium text-slate-700 mb-1">
                                {editDepositDisposition === 'Forfeited'
                                  ? 'Forfeiture Reason / Notes'
                                  : 'Voucher / Bank Transfer Reference Note'}
                              </label>
                              <input
                                type="text"
                                maxLength={240}
                                value={editDepositDispositionNotes}
                                onChange={(e) =>
                                  setEditDepositDispositionNotes(e.target.value)
                                }
                                placeholder={
                                  editDepositDisposition === 'Forfeited'
                                    ? 'e.g. Unreturned key, room damage, or early termination clause'
                                    : 'e.g. PV-DEP-202611 / Maybank transfer ref'
                                }
                                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Pricing, Monthly Rebates & First-Month Proration */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-semibold text-slate-700">
                      Monthly Rate, Concession &amp; First-Month Proration
                    </span>
                    <span className="text-xs font-mono font-semibold text-blue-900 tabular-nums">
                      Effective Monthly Fee: {formatRM(editEffectiveFee)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Standard Room Rate (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={10000}
                        step="0.01"
                        value={editStandardRate}
                        onChange={(e) => {
                          setEditStandardRate(e.target.value);
                          syncEditFirstMonth(
                            editCheckInDate,
                            e.target.value,
                            editMonthlyRebate
                          );
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Monthly Rebate (RM)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setEditMonthlyRebate(editStandardRate);
                            setEditRebateReason(
                              editOccupantType === 'Lecturer / Staff'
                                ? 'Staff Housing'
                                : 'Management Rebate'
                            );
                            setEditFirstMonthCharge('0');
                            setEditFirstMonthNote('100% Rebate (Complimentary)');
                            setEditFirstMonthManual(true);
                          }}
                          className="text-[11px] font-semibold text-blue-900 hover:underline cursor-pointer"
                        >
                          100% Rebate (RM 0)
                        </button>
                      </div>
                      <input
                        type="number"
                        required
                        min={0}
                        max={10000}
                        step="0.01"
                        value={editMonthlyRebate}
                        onChange={(e) => {
                          setEditMonthlyRebate(e.target.value);
                          syncEditFirstMonth(
                            editCheckInDate,
                            editStandardRate,
                            e.target.value
                          );
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Rebate Reason
                      </label>
                      <select
                        value={editRebateReason}
                        onChange={(e) => setEditRebateReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {REBATE_REASONS.map((rr) => (
                          <option key={rr} value={rr}>
                            {rr}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="pt-2.5 border-t border-slate-200 space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-medium text-slate-700">
                        First Month Rule (Day &gt; 15 = 50% Half-Rate)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          syncEditFirstMonth(
                            editCheckInDate,
                            editStandardRate,
                            editMonthlyRebate,
                            true
                          )
                        }
                        className="inline-flex items-center gap-1 text-xs font-medium text-blue-900 hover:text-blue-700 cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Apply Auto-Rule</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          First Month Charge (RM)
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          max={10000}
                          step="0.01"
                          value={editFirstMonthCharge}
                          onChange={(e) => {
                            setEditFirstMonthCharge(e.target.value);
                            setEditFirstMonthManual(true);
                          }}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          First Month Proration Note
                        </label>
                        <input
                          type="text"
                          maxLength={64}
                          value={editFirstMonthNote}
                          onChange={(e) => {
                            setEditFirstMonthNote(e.target.value);
                            setEditFirstMonthManual(true);
                          }}
                          placeholder="e.g. After 15th Half-Rate"
                          className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingStudent(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting
                    ? 'Saving...'
                    : editStatus === 'Checked-Out' &&
                        editingStudent.status !== 'Checked-Out'
                      ? 'Confirm Check-Out & Vacate Bed'
                      : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <BulkImportModal
        isOpen={showImportModal}
        importType={importModalType}
        staffRole={staffRole}
        rooms={rooms}
        students={students}
        payments={payments}
        staffEmail={staffEmail}
        onClose={() => setShowImportModal(false)}
        onImportComplete={(msg) => setFeedbackBanner(msg)}
      />
      </div>

      {/* Transfer Room Modal */}
      {transferStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Transfer Room · {transferStudent.fullName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {transferStudent.studentId} · Check-In: {transferStudent.checkInDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTransferStudent(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close transfer room modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {transferVacantChoices.length === 0 ? (
              <>
                <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                  {(() => {
                    const curr =
                      billingByStudentId.get(transferStudent.studentId) ||
                      calculateStudentBilling(transferStudent, payments);
                    return (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                        <div>
                          <p className="text-slate-500 font-medium">Current Room &amp; Mode</p>
                          <p className="font-mono font-semibold text-slate-900 mt-0.5">
                            {transferStudent.assignedRoomId || 'Room Unassigned'} ·{' '}
                            {transferStudent.hostelLocation || 'Unassigned'}
                          </p>
                          <p className="text-slate-600 mt-0.5">{curr.occupancyMode}</p>
                        </div>
                        <div className="sm:text-right font-mono tabular-nums">
                          <p className="font-sans text-slate-500 font-medium">Current Rate</p>
                          <p className="text-sm font-bold text-slate-900 mt-0.5">
                            {formatRM(curr.effectiveMonthlyFee)}/mo
                          </p>
                          {curr.monthlyRebate > 0 && (
                            <p className="text-emerald-700">
                              Std {formatRM(curr.standardRoomRate)} - Rebate{' '}
                              {formatRM(curr.monthlyRebate)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  {formError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {formError}
                    </div>
                  )}
                  <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                    <p className="font-semibold">No Vacant Beds Available</p>
                    <p>
                      There are currently no other Vacant beds in Room Inventory to
                      transfer this resident into.
                    </p>
                  </div>
                </div>
                <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setTransferStudent(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={handleTransferSubmit}
                className="flex flex-col flex-1 min-h-0 overflow-hidden"
              >
                {/* Scrollable Body */}
                <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                  {(() => {
                    const curr =
                      billingByStudentId.get(transferStudent.studentId) ||
                      calculateStudentBilling(transferStudent, payments);
                    return (
                      <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                        <div>
                          <p className="text-slate-500 font-medium">Current Room &amp; Mode</p>
                          <p className="font-mono font-semibold text-slate-900 mt-0.5">
                            {transferStudent.assignedRoomId || 'Room Unassigned'} ·{' '}
                            {transferStudent.hostelLocation || 'Unassigned'}
                          </p>
                          <p className="text-slate-600 mt-0.5">{curr.occupancyMode}</p>
                        </div>
                        <div className="sm:text-right font-mono tabular-nums">
                          <p className="font-sans text-slate-500 font-medium">Current Rate</p>
                          <p className="text-sm font-bold text-slate-900 mt-0.5">
                            {formatRM(curr.effectiveMonthlyFee)}/mo
                          </p>
                          {curr.monthlyRebate > 0 && (
                            <p className="text-emerald-700">
                              Std {formatRM(curr.standardRoomRate)} - Rebate{' '}
                              {formatRM(curr.monthlyRebate)}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  {formError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {formError}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Effective Transfer Date
                      </label>
                      <input
                        type="date"
                        required
                        min={transferStudent.checkInDate}
                        value={transferDate}
                        onChange={(e) => setTransferDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        New Occupancy Mode
                      </label>
                      <select
                        value={transferOccupancyMode}
                        onChange={(e) => {
                          const mode = e.target.value as OccupancyMode;
                          setTransferOccupancyMode(mode);
                          if (selectedTransferRoom) {
                            const nextBeds =
                              mode === 'Whole Unit Exclusive'
                                ? Math.max(1, transferUnitAvailability.totalBeds)
                                : mode === 'Custom Multi-Bed'
                                  ? Math.min(
                                      Math.max(1, transferUnitAvailability.availableForResident),
                                      2
                                    )
                                  : 1;
                            setTransferBedsOccupied(String(nextBeds));
                            setTransferStdRate(
                              String(selectedTransferRoom.monthlyRate * nextBeds)
                            );
                          }
                        }}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {OCCUPANCY_MODES.map((om) => (
                          <option
                            key={om}
                            value={om}
                            disabled={
                              om === 'Whole Unit Exclusive' &&
                              Boolean(selectedTransferRoom) &&
                              !transferUnitAvailability.isUnitEmptyForExclusive
                            }
                          >
                            {om}
                            {om === 'Whole Unit Exclusive' &&
                            Boolean(selectedTransferRoom) &&
                            !transferUnitAvailability.isUnitEmptyForExclusive
                              ? ' (Unit has other occupied/blocked beds)'
                              : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {transferOccupancyMode === 'Custom Multi-Bed' && selectedTransferRoom && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Number of Beds Occupied (1–{Math.max(1, transferUnitAvailability.availableForResident)} available in unit)
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={Math.max(1, transferUnitAvailability.availableForResident)}
                        value={transferBedsOccupied}
                        onChange={(e) => {
                          const n = Math.min(
                            Math.max(1, transferUnitAvailability.availableForResident),
                            Math.max(1, Math.floor(Number(e.target.value) || 1))
                          );
                          setTransferBedsOccupied(String(n));
                          setTransferStdRate(String(selectedTransferRoom.monthlyRate * n));
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Select Destination Vacant Bed
                    </label>
                    <select
                      required
                      value={transferNewRoomId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setTransferNewRoomId(nextId);
                        const rm = transferVacantChoices.find(
                          (r) => r.roomId === nextId
                        );
                        if (rm) {
                          const avail = getUnitAvailabilityForRoom(
                            rm,
                            rooms,
                            transferStudent.studentId,
                            transferStudent.occupancyMode
                          );
                          let mode = transferOccupancyMode;
                          if (mode === 'Whole Unit Exclusive' && !avail.isUnitEmptyForExclusive) {
                            mode = 'Single Bed';
                            setTransferOccupancyMode('Single Bed');
                          }
                          const beds =
                            mode === 'Whole Unit Exclusive'
                              ? Math.max(1, avail.totalBeds)
                              : mode === 'Custom Multi-Bed'
                                ? Math.min(
                                    Math.max(1, avail.availableForResident),
                                    Math.max(1, Number(transferBedsOccupied) || 2)
                                  )
                                : 1;
                          setTransferBedsOccupied(String(beds));
                          setTransferStdRate(String(rm.monthlyRate * beds));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {transferVacantChoices.map((r) => (
                        <option key={r.roomId} value={r.roomId}>
                          {r.roomId} — {r.location} (Blk {r.block}, Unit {r.unitNo},{' '}
                          {r.bedSlot}) · {formatRM(r.monthlyRate)}/mo
                        </option>
                      ))}
                    </select>
                  </div>

                  {(transferOccupancyMode === 'Whole Unit Exclusive' ||
                    transferOccupancyMode === 'Custom Multi-Bed') &&
                    selectedTransferRoom && (
                      <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                        {transferExclusiveSiblings.length > 0 ? (
                          <p>
                            <strong>{transferOccupancyMode}:</strong> Transferring into{' '}
                            <span className="font-mono">{selectedTransferRoom.roomId}</span>{' '}
                            will automatically lock{' '}
                            <strong className="font-mono">
                              {transferExclusiveSiblings.map((b) => b.roomId).join(', ')}
                            </strong>{' '}
                            as <strong>Reserved / Blocked</strong>.
                          </p>
                        ) : (
                          <p>
                            <strong>{transferOccupancyMode}:</strong> Only primary bed{' '}
                            <span className="font-mono">{selectedTransferRoom.roomId}</span> will
                            be occupied in Block {selectedTransferRoom.block} Unit{' '}
                            {selectedTransferRoom.unitNo}.
                          </p>
                        )}
                      </div>
                    )}

                  <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-semibold text-slate-700">
                        New Segment Pricing &amp; Rebate
                      </span>
                      <span className="text-xs font-mono font-bold text-blue-900 tabular-nums">
                        New Effective Rate: {formatRM(transferEffectiveFee)}/mo
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          New Standard Room Rate (RM)
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          max={10000}
                          step="0.01"
                          value={transferStdRate}
                          onChange={(e) => setTransferStdRate(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <label className="flex items-center gap-2 py-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={keepExistingRebate}
                          onChange={(e) => setKeepExistingRebate(e.target.checked)}
                          className="w-4 h-4 rounded border-slate-300 text-blue-900 focus:ring-blue-900"
                        />
                        <span>
                          Keep existing rebate (
                          <span className="font-mono">
                            {formatRM(
                              billingByStudentId.get(transferStudent.studentId)
                                ?.monthlyRebate ?? 0
                            )}
                          </span>
                          )
                        </span>
                      </label>
                    </div>

                    {!keepExistingRebate && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Adjusted Monthly Rebate (RM)
                          </label>
                          <input
                            type="number"
                            required
                            min={0}
                            max={10000}
                            step="0.01"
                            value={transferMonthlyRebate}
                            onChange={(e) => setTransferMonthlyRebate(e.target.value)}
                            className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">
                            Rebate Reason
                          </label>
                          <select
                            value={transferRebateReason}
                            onChange={(e) => setTransferRebateReason(e.target.value)}
                            className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          >
                            {REBATE_REASONS.map((rr) => (
                              <option key={rr} value={rr}>
                                {rr}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className={transferReason === 'Other' ? '' : 'sm:col-span-2'}>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Transfer Reason
                      </label>
                      <select
                        value={transferReason}
                        onChange={(e) => setTransferReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {TRANSFER_REASONS.map((reason) => (
                          <option key={reason} value={reason}>
                            {reason}
                          </option>
                        ))}
                      </select>
                    </div>
                    {transferReason === 'Other' && (
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Specify Reason
                        </label>
                        <input
                          type="text"
                          maxLength={120}
                          value={transferCustomReason}
                          onChange={(e) => setTransferCustomReason(e.target.value)}
                          placeholder="Describe reason for relocation..."
                          className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    )}
                  </div>

                  <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                    {transferStudent.assignedRoomId ? (
                      <>
                        Saving will close the current stay segment in{' '}
                        <span className="font-mono font-semibold">
                          {transferStudent.assignedRoomId}
                        </span>{' '}
                        (releasing it to <strong>Vacant</strong>) and lock{' '}
                        <span className="font-mono font-semibold">
                          {selectedTransferRoom?.roomId}
                        </span>{' '}
                        as <strong>Occupied</strong> starting{' '}
                        <span className="font-mono">{transferDate}</span>.
                      </>
                    ) : (
                      <>
                        Saving will assign{' '}
                        <span className="font-mono font-semibold">
                          {selectedTransferRoom?.roomId}
                        </span>{' '}
                        as the initial stay segment and mark the bed as{' '}
                        <strong>Occupied</strong>.
                      </>
                    )}
                  </div>
                </div>

                {/* Pinned Footer */}
                <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setTransferStudent(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {submitting ? 'Transferring...' : 'Confirm Room Transfer'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Direct Assign Room Modal (for Room Unassigned students) */}
      {assigningStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Assign Room · {assigningStudent.fullName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {assigningStudent.studentId} · Check-In: {assigningStudent.checkInDate}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAssigningStudent(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close assign room modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {vacantRooms.length === 0 ? (
              <>
                <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                  {formError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {formError}
                    </div>
                  )}
                  <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1.5">
                    <p className="font-semibold">No Vacant Beds Available</p>
                    <p>
                      There are currently no Vacant beds in Room Inventory. Add or free a bed
                      first.
                    </p>
                  </div>
                </div>
                <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setAssigningStudent(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={handleAssignRoomSubmit}
                className="flex flex-col flex-1 min-h-0 overflow-hidden"
              >
                {/* Scrollable Body */}
                <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                  {formError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {formError}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Select Vacant Room / Bed
                    </label>
                    <select
                      required
                      value={assignRoomId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setAssignRoomId(nextId);
                        const rm = vacantRooms.find((r) => r.roomId === nextId);
                        if (rm) {
                          const avail = getUnitAvailabilityForRoom(rm, rooms);
                          let mode = assignOccupancyMode;
                          if (mode === 'Whole Unit Exclusive' && !avail.isUnitEmptyForExclusive) {
                            mode = 'Single Bed';
                            setAssignOccupancyMode('Single Bed');
                          }
                          const beds =
                            mode === 'Whole Unit Exclusive'
                              ? Math.max(1, avail.totalBeds)
                              : mode === 'Custom Multi-Bed'
                                ? Math.min(
                                    Math.max(1, avail.availableForResident),
                                    Math.max(1, Number(assignBedsOccupied) || 2)
                                  )
                                : 1;
                          setAssignBedsOccupied(String(beds));
                          setAssignStdRate(String(rm.monthlyRate * beds));
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {vacantRooms.map((r) => (
                        <option key={r.roomId} value={r.roomId}>
                          {r.roomId} — {r.location} (Blk {r.block}, Unit {r.unitNo},{' '}
                          {r.bedSlot}) · {formatRM(r.monthlyRate)}/mo
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Placement / Start Date
                      </label>
                      <input
                        type="date"
                        required
                        value={assignPlacementDate}
                        onChange={(e) => setAssignPlacementDate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Occupancy Mode
                      </label>
                      <select
                        value={assignOccupancyMode}
                        onChange={(e) => {
                          const mode = e.target.value as OccupancyMode;
                          setAssignOccupancyMode(mode);
                          if (selectedAssignRoom) {
                            const beds =
                              mode === 'Whole Unit Exclusive'
                                ? Math.max(1, assignUnitAvailability.totalBeds)
                                : mode === 'Custom Multi-Bed'
                                  ? Math.min(
                                      Math.max(1, assignUnitAvailability.availableForResident),
                                      2
                                    )
                                  : 1;
                            setAssignBedsOccupied(String(beds));
                            setAssignStdRate(String(selectedAssignRoom.monthlyRate * beds));
                          }
                        }}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {OCCUPANCY_MODES.map((om) => (
                          <option
                            key={om}
                            value={om}
                            disabled={
                              om === 'Whole Unit Exclusive' &&
                              Boolean(selectedAssignRoom) &&
                              !assignUnitAvailability.isUnitEmptyForExclusive
                            }
                          >
                            {om}
                            {om === 'Whole Unit Exclusive' &&
                            Boolean(selectedAssignRoom) &&
                            !assignUnitAvailability.isUnitEmptyForExclusive
                              ? ' (Unit has other occupied/blocked beds)'
                              : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {assignOccupancyMode === 'Custom Multi-Bed' && selectedAssignRoom && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Number of Beds Occupied (1–{Math.max(1, assignUnitAvailability.availableForResident)} available in unit)
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={Math.max(1, assignUnitAvailability.availableForResident)}
                        value={assignBedsOccupied}
                        onChange={(e) => {
                          const n = Math.min(
                            Math.max(1, assignUnitAvailability.availableForResident),
                            Math.max(1, Math.floor(Number(e.target.value) || 1))
                          );
                          setAssignBedsOccupied(String(n));
                          setAssignStdRate(String(selectedAssignRoom.monthlyRate * n));
                        }}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  )}

                  {(assignOccupancyMode === 'Whole Unit Exclusive' ||
                    assignOccupancyMode === 'Custom Multi-Bed') &&
                    selectedAssignRoom && (
                      <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
                        {assignSiblingBeds.length > 0 ? (
                          <p>
                            <strong>{assignOccupancyMode}:</strong> Will also lock{' '}
                            <strong className="font-mono">
                              {assignSiblingBeds.map((b) => b.roomId).join(', ')}
                            </strong>{' '}
                            as <strong>Reserved / Blocked</strong>.
                          </p>
                        ) : (
                          <p>
                            <strong>{assignOccupancyMode}:</strong> Only primary bed{' '}
                            <span className="font-mono">{selectedAssignRoom.roomId}</span> will be
                            occupied in Block {selectedAssignRoom.block} Unit{' '}
                            {selectedAssignRoom.unitNo}.
                          </p>
                        )}
                      </div>
                    )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Standard Rate (RM)
                      </label>
                      <input
                        type="number"
                        required
                        min={0}
                        max={10000}
                        step="0.01"
                        value={assignStdRate}
                        onChange={(e) => setAssignStdRate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Monthly Rebate (RM)
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setAssignRebate(assignStdRate);
                            setAssignRebateReason(
                              resolveOccupantType(assigningStudent) === 'Lecturer / Staff'
                                ? 'Staff Housing'
                                : 'Management Rebate'
                            );
                          }}
                          className="text-[11px] font-semibold text-blue-900 hover:underline cursor-pointer"
                        >
                          100% Rebate (RM 0)
                        </button>
                      </div>
                      <input
                        type="number"
                        required
                        min={0}
                        max={10000}
                        step="0.01"
                        value={assignRebate}
                        onChange={(e) => setAssignRebate(e.target.value)}
                        className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Rebate Reason
                      </label>
                      <select
                        value={assignRebateReason}
                        onChange={(e) => setAssignRebateReason(e.target.value)}
                        className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {REBATE_REASONS.map((rr) => (
                          <option key={rr} value={rr}>
                            {rr}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Pinned Footer */}
                <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setAssigningStudent(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {submitting ? 'Assigning...' : 'Assign Room & Occupy Bed'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* View Statement / Profile Modal (Editable Room & Tenancy History + Inline Payment Ledger) */}
      {liveStatementStudent && statementBilling && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:static print:bg-white print:p-0 print:block">
          <style media="print">{`@page { size: A4 portrait; margin: 12mm; }`}</style>
          <div className="w-[95vw] max-w-4xl lg:max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200 print:w-full print:max-h-none print:overflow-visible print:shadow-none print:border-0 print:rounded-none print:max-w-none">
            {/* Sticky Header (hidden on print — formal Demand Notice header prints cleanly instead) */}
            <div className="shrink-0 px-3 sm:px-5 lg:px-6 py-3 sm:py-4 border-b border-slate-200 bg-white flex items-center justify-between gap-3 print:hidden">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
                  <Building2 className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="font-display text-base sm:text-lg lg:text-xl font-bold text-slate-900 truncate">
                    Global Institute of Studies (GIS) Nilai · Resident Statement
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-600 truncate mt-0.5">
                    <span className="font-semibold text-slate-900">
                      {liveStatementStudent.fullName}
                    </span>{' '}
                    · <span className="font-mono">{liveStatementStudent.studentId}</span>{' '}
                    · {liveStatementStudent.assignedRoomId || 'Room Unassigned'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setStatementStudent(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Close statement modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto min-h-0 p-3 sm:p-5 lg:p-6 space-y-4 sm:space-y-5 print:overflow-visible print:p-0">
              {/* Interactive Modal Content (hidden when printing or previewing Demand Letter) */}
              <div className={previewDemandNotice ? 'hidden print:hidden' : 'space-y-4 sm:space-y-5 print:hidden'}>
              {feedbackBanner && (
                <div className="bg-blue-50 border border-blue-200 text-blue-900 rounded-lg px-3.5 py-2 text-xs sm:text-sm font-medium flex items-center justify-between gap-3 print:hidden">
                  <span>{feedbackBanner}</span>
                  <button
                    type="button"
                    onClick={() => setFeedbackBanner(null)}
                    className="text-blue-900 hover:text-blue-700 cursor-pointer shrink-0"
                    aria-label="Dismiss message"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Responsive 12-Col Summary Grid + Simplified Unpaid & Incomplete Months Table */}
              {(() => {
                const hasPendingDeposit = statementBilling.depositPending > 0.009;
                const hasPendingRegFee =
                  statementBilling.registrationFeePending > 0.009;
                const hasOtherPendingFees = hasPendingDeposit || hasPendingRegFee;
                const totalCombinedDue =
                  Math.round(
                    (statementBilling.outstandingBalance +
                      statementBilling.depositPending +
                      statementBilling.registrationFeePending) *
                      100
                  ) / 100;
                const isAllSettled =
                  totalCombinedDue <= 0.009 && statementUnpaidRows.length === 0;

                return (
                  <div className="space-y-4 sm:space-y-5">
                    {/* Top 12-Column Responsive Grid: Resident Details (Left) & Total Amount Payable (Right) */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-stretch">
                      {/* Left (7 cols): Resident Details */}
                      <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-3 sm:p-4 lg:p-5 flex flex-col justify-between gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                              Resident Details
                            </p>
                            <h3 className="font-display text-base sm:text-lg font-bold text-slate-900 mt-0.5 truncate">
                              {liveStatementStudent.fullName}
                            </h3>
                            <p className="text-xs sm:text-sm text-slate-600 font-mono mt-0.5">
                              {liveStatementStudent.studentId}
                              {liveStatementStudent.icNumber
                                ? ` · IC: ${liveStatementStudent.icNumber}`
                                : ''}
                            </p>
                          </div>
                          <StatusBadge status={liveStatementStudent.status} />
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 pt-2.5 border-t border-slate-100 text-xs sm:text-sm">
                          <div>
                            <p className="text-[11px] text-slate-500">Contact Phone</p>
                            <p className="font-mono font-medium text-slate-900">
                              {liveStatementStudent.phone || '—'}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500">Unit / Room</p>
                            <p className="font-mono font-semibold text-slate-900">
                              {liveStatementStudent.assignedRoomId || 'Room Unassigned'}
                              <span className="font-sans font-normal text-slate-500 text-xs ml-1.5">
                                ({liveStatementStudent.hostelLocation || 'Unassigned'})
                              </span>
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500">Monthly Rate</p>
                            <p className="font-mono font-semibold text-slate-900 tabular-nums">
                              {formatRM(statementBilling.effectiveMonthlyFee)}/mo
                              {statementBilling.monthlyRebate > 0 && (
                                <span className="font-sans text-xs font-normal text-emerald-700 ml-1.5">
                                  (Rebate -{formatRM(statementBilling.monthlyRebate)})
                                </span>
                              )}
                            </p>
                          </div>
                          <div>
                            <p className="text-[11px] text-slate-500">Tenancy Period</p>
                            <p className="font-mono text-slate-800 tabular-nums">
                              In: {liveStatementStudent.checkInDate}
                              {liveStatementStudent.checkOutDate
                                ? ` · Out: ${liveStatementStudent.checkOutDate}`
                                : ''}
                            </p>
                          </div>
                          <div className="sm:col-span-2 pt-1.5 border-t border-slate-100 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                            <span className="text-slate-600">
                              Deposit:{' '}
                              <strong className="font-mono text-slate-900">
                                {statementBilling.depositStatus}
                              </strong>{' '}
                              <span className="font-mono text-slate-500 tabular-nums">
                                ({formatRM(statementBilling.depositPaid)} /{' '}
                                {formatRM(statementBilling.expectedDeposit)})
                              </span>
                            </span>
                            <span className="text-slate-300" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-600">
                              Reg. Fee:{' '}
                              <strong className="font-mono text-slate-900">
                                {statementBilling.registrationFeeStatus}
                              </strong>{' '}
                              <span className="font-mono text-slate-500 tabular-nums">
                                ({formatRM(statementBilling.registrationFeePaid)} /{' '}
                                {formatRM(statementBilling.expectedRegistrationFee)})
                              </span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right (5 cols): Total Amount Payable & Summary Card */}
                      {isAllSettled ? (
                        <div className="lg:col-span-5 rounded-xl border border-emerald-200 bg-emerald-50 p-3 sm:p-4 lg:p-5 flex flex-col justify-between gap-3">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-xs font-bold uppercase tracking-wider text-emerald-900">
                                Account Summary
                              </p>
                              <p className="font-mono text-xl sm:text-2xl font-bold text-emerald-800 tabular-nums mt-1">
                                RM 0.00
                              </p>
                              <p className="text-xs sm:text-sm font-semibold text-emerald-900 mt-1">
                                All Hostel Rental Payments Are Up to Date
                              </p>
                            </div>
                            <CheckCircle2 className="w-6 h-6 text-emerald-700 shrink-0" />
                          </div>

                          <div className="space-y-1.5 pt-2.5 border-t border-emerald-200/80 text-xs sm:text-sm text-emerald-800">
                            <div className="flex items-center justify-between gap-2">
                              <span>Total Rental Settled</span>
                              <span className="font-mono font-semibold tabular-nums">
                                {formatRM(statementBilling.totalRentCredited)}
                              </span>
                            </div>
                            {statementBilling.creditBalance > 0.009 && (
                              <div className="flex items-center justify-between gap-2 text-blue-900 font-semibold">
                                <span>Advance Rent Credit</span>
                                <span className="font-mono tabular-nums">
                                  {formatRM(statementBilling.creditBalance)}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="lg:col-span-5 rounded-xl border border-red-200 bg-red-50/70 p-3 sm:p-4 lg:p-5 flex flex-col justify-between gap-3">
                          <div>
                            <p className="text-xs font-bold uppercase tracking-wider text-red-900">
                              Total Amount Payable (RM)
                            </p>
                            <p className="font-mono text-xl sm:text-2xl font-bold text-red-700 tabular-nums mt-1">
                              {formatRM(totalCombinedDue)}
                            </p>
                            <p className="text-xs text-red-800/80 mt-0.5">
                              {hasOtherPendingFees
                                ? 'Combined rental outstanding and pending upfront fees'
                                : 'Total rental balance due for settlement'}
                            </p>
                          </div>

                          <div className="space-y-1.5 pt-2.5 border-t border-red-200/70 text-xs sm:text-sm">
                            <div className="flex items-center justify-between gap-2 text-slate-800">
                              <span>
                                Rental Outstanding ({statementUnpaidRows.length}{' '}
                                {statementUnpaidRows.length === 1 ? 'month' : 'months'})
                              </span>
                              <span className="font-mono font-semibold text-red-700 tabular-nums">
                                {formatRM(statementBilling.outstandingBalance)}
                              </span>
                            </div>
                            {hasPendingDeposit && (
                              <div className="flex items-center justify-between gap-2 text-slate-800">
                                <span>Pending Hostel Deposit</span>
                                <span className="font-mono font-semibold tabular-nums">
                                  {formatRM(statementBilling.depositPending)}
                                </span>
                              </div>
                            )}
                            {hasPendingRegFee && (
                              <div className="flex items-center justify-between gap-2 text-slate-800">
                                <span>Pending Hostel Reg. Fee</span>
                                <span className="font-mono font-semibold tabular-nums">
                                  {formatRM(statementBilling.registrationFeePending)}
                                </span>
                              </div>
                            )}
                            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 pt-1 border-t border-red-200/50">
                              <span>Total Rent Credited to Date</span>
                              <span className="font-mono tabular-nums">
                                {formatRM(statementBilling.totalRentCredited)}
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Unpaid & Incomplete Months 3-Column Table or All-Clear Banner */}
                    {isAllSettled ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-900">
                        <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                        <span className="font-semibold">
                          All Hostel Rental Payments Are Up to Date — RM 0.00 Outstanding
                        </span>
                      </div>
                    ) : (
                      <>
                        {statementUnpaidRows.length === 0 ? (
                          <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-4 py-3 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-900">
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                            <span className="font-semibold">
                              Monthly Hostel Rental Payments Are Up to Date — RM 0.00 Rental Outstanding
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <h3 className="font-display text-sm sm:text-base font-semibold text-slate-900">
                                Unpaid &amp; Incomplete Rental Months
                              </h3>
                              <span className="text-xs font-mono text-slate-500 tabular-nums">
                                {statementUnpaidRows.length}{' '}
                                {statementUnpaidRows.length === 1 ? 'month' : 'months'} due
                              </span>
                            </div>
                            <div className="border border-slate-200 rounded-xl overflow-x-auto">
                              <table className="w-full text-left border-collapse text-xs sm:text-sm">
                                <thead>
                                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                                    <th className="py-2.5 sm:py-3 px-3 sm:px-4">
                                      Unpaid Month
                                    </th>
                                    <th className="py-2.5 sm:py-3 px-3 sm:px-4">
                                      Payment Status
                                    </th>
                                    <th className="py-2.5 sm:py-3 px-3 sm:px-4 text-right">
                                      Amount Owed (RM)
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100 bg-white">
                                  {statementUnpaidRows.map((row) => {
                                    const isPartial = row.paid > 0.009;
                                    return (
                                      <tr key={row.month} className="hover:bg-slate-50/70">
                                        <td className="py-2.5 sm:py-3 px-3 sm:px-4">
                                          <p className="text-xs sm:text-sm font-semibold text-slate-900">
                                            {formatMonthFullLabel(row.month)}
                                          </p>
                                          <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                            Unit: {row.roomId || 'Room Unassigned'}
                                          </p>
                                        </td>
                                        <td className="py-2.5 sm:py-3 px-3 sm:px-4">
                                          <span
                                            className={`inline-flex items-center px-2.5 py-1 text-xs font-semibold rounded-md border ${
                                              isPartial
                                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                                : 'bg-red-50 text-red-700 border-red-200'
                                            }`}
                                          >
                                            {isPartial
                                              ? `Incomplete (Paid ${formatRM(row.paid)} of ${formatRM(row.expected)})`
                                              : 'Unpaid'}
                                          </span>
                                        </td>
                                        <td className="py-2.5 sm:py-3 px-3 sm:px-4 text-right font-mono text-xs sm:text-sm font-bold text-red-700 tabular-nums whitespace-nowrap">
                                          {formatRM(row.balance)}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                                <tfoot>
                                  <tr className="bg-slate-50 border-t border-slate-200 font-bold text-slate-900">
                                    <td
                                      colSpan={2}
                                      className="py-2.5 sm:py-3 px-3 sm:px-4 text-right text-xs uppercase tracking-wide"
                                    >
                                      Total Rental Outstanding (RM)
                                    </td>
                                    <td className="py-2.5 sm:py-3 px-3 sm:px-4 text-right font-mono text-xs sm:text-sm font-bold text-red-700 tabular-nums whitespace-nowrap">
                                      {formatRM(statementBilling.outstandingBalance)}
                                    </td>
                                  </tr>
                                </tfoot>
                              </table>
                            </div>
                          </div>
                        )}

                        {hasOtherPendingFees && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 sm:p-4 space-y-2">
                            <p className="text-xs font-bold uppercase tracking-wider text-amber-900">
                              Other Pending Fees
                            </p>
                            <div className="space-y-1.5 text-xs sm:text-sm">
                              {hasPendingDeposit && (
                                <div className="flex items-center justify-between gap-3">
                                  <span className="font-medium text-slate-800">
                                    Pending Hostel Deposit
                                  </span>
                                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                                    {formatRM(statementBilling.depositPending)}
                                  </span>
                                </div>
                              )}
                              {hasPendingRegFee && (
                                <div className="flex items-center justify-between gap-3">
                                  <span className="font-medium text-slate-800">
                                    Pending Hostel Registration Fee
                                  </span>
                                  <span className="font-mono font-bold text-slate-900 tabular-nums">
                                    {formatRM(statementBilling.registrationFeePending)}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              {/* Collapsible Full Payment History & Detailed Accounting Ledger Toggle */}
              <div className="pt-2 border-t border-slate-200 print:hidden">
                <button
                  type="button"
                  onClick={() => setShowFullPaymentHistory((prev) => !prev)}
                  className="inline-flex items-center gap-2 text-xs font-semibold text-blue-900 hover:text-blue-800 hover:underline cursor-pointer"
                >
                  {showFullPaymentHistory ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                  <span>
                    {showFullPaymentHistory
                      ? 'Hide Full Payment History'
                      : `View Full Payment History (${statementPayments.length} ${statementPayments.length === 1 ? 'receipt' : 'receipts'})`}
                  </span>
                </button>
              </div>

              {showFullPaymentHistory && (
              <div className="space-y-6 pt-2">
              {/* Separate Upfront Fees Card: Deposit & Registration Fee */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Deposit &amp; Hostel Registration Fee Tracking
                    </h3>
                    <p className="text-xs text-slate-500">
                      Tracked separately from monthly room rent &amp; rental arrears
                    </p>
                  </div>
                  {!isViewer && (
                    <div className="flex flex-wrap items-center gap-2 print:hidden">
                      {!editingStmtUpfront && (
                        <button
                          type="button"
                          onClick={openStmtUpfrontFeeEditor}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit Upfront Fees / Notes</span>
                        </button>
                      )}
                      {!editingStmtUpfront &&
                        statementBilling.depositPaid > 0.009 &&
                        statementBilling.depositDisposition === 'Held' && (
                          <button
                            type="button"
                            onClick={openStmtQuickDepositRefund}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-teal-900 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg cursor-pointer whitespace-nowrap"
                            title="Mark collected security deposit as Refunded to Student with refund date and voucher/bank transfer reference"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Refund Deposit</span>
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() =>
                          openStmtRecordPaymentModal(
                            statementBilling.depositPending > 0.009
                              ? 'Deposit'
                              : statementBilling.registrationFeePending > 0.009
                                ? 'Registration Fee'
                                : 'Deposit'
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Record Deposit / Reg. Fee</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-slate-500">
                        Security Deposit
                      </p>
                      <p className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        Paid {formatRM(statementBilling.depositPaid)} /{' '}
                        {formatRM(statementBilling.expectedDeposit)}
                      </p>
                      {statementBilling.depositPending > 0.009 && (
                        <p className="text-xs font-mono text-red-700 mt-0.5">
                          Pending: {formatRM(statementBilling.depositPending)}
                        </p>
                      )}
                      {statementBilling.depositPaid > 0.009 && (
                        <div className="mt-1.5 space-y-0.5">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded border text-[11px] font-semibold ${
                              statementBilling.depositDisposition === 'Forfeited'
                                ? 'bg-purple-50 text-purple-900 border-purple-200'
                                : statementBilling.depositDisposition === 'Refunded'
                                  ? 'bg-slate-100 text-slate-700 border-slate-300'
                                  : 'bg-blue-50 text-blue-900 border-blue-200'
                            }`}
                          >
                            {statementBilling.depositDisposition === 'Forfeited'
                              ? `Deposit Forfeited: ${formatRM(statementBilling.depositPaid)} (GIS Fund)`
                              : statementBilling.depositDisposition === 'Refunded'
                                ? `Deposit Refunded: ${formatRM(statementBilling.depositPaid)}`
                                : 'Held (Refundable Liability)'}
                          </span>
                          {(statementBilling.depositDispositionDate ||
                            statementBilling.depositDispositionNotes) && (
                            <p className="text-[11px] text-slate-500">
                              {statementBilling.depositDispositionDate
                                ? `${statementBilling.depositDispositionDate}`
                                : ''}
                              {statementBilling.depositDispositionDate &&
                              statementBilling.depositDispositionNotes
                                ? ' · '
                                : ''}
                              {statementBilling.depositDispositionNotes}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded border text-xs font-semibold ${
                          statementBilling.depositStatus === 'Paid'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : statementBilling.depositStatus === 'Partial'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : statementBilling.depositStatus === 'Pending'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {statementBilling.depositStatus}
                      </span>
                      {!isViewer && statementBilling.depositPending > 0.009 && (
                        <button
                          type="button"
                          onClick={() => openStmtRecordPaymentModal('Deposit')}
                          className="text-[11px] font-semibold text-blue-900 hover:underline cursor-pointer print:hidden"
                        >
                          Pay Deposit
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-lg p-3 flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium text-slate-500">
                        Hostel Registration Fee
                      </p>
                      <p className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        Paid {formatRM(statementBilling.registrationFeePaid)} /{' '}
                        {formatRM(statementBilling.expectedRegistrationFee)}
                      </p>
                      {statementBilling.registrationFeePending > 0.009 && (
                        <p className="text-xs font-mono text-red-700 mt-0.5">
                          Pending: {formatRM(statementBilling.registrationFeePending)}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded border text-xs font-semibold ${
                          statementBilling.registrationFeeStatus === 'Paid'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : statementBilling.registrationFeeStatus === 'Partial'
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : statementBilling.registrationFeeStatus === 'Pending'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                        }`}
                      >
                        {statementBilling.registrationFeeStatus}
                      </span>
                      {!isViewer &&
                        statementBilling.registrationFeePending > 0.009 && (
                          <button
                            type="button"
                            onClick={() =>
                              openStmtRecordPaymentModal('Registration Fee')
                            }
                            className="text-[11px] font-semibold text-blue-900 hover:underline cursor-pointer print:hidden"
                          >
                            Pay Reg. Fee
                          </button>
                        )}
                    </div>
                  </div>
                </div>

                {statementBilling.upfrontFeeNotes && !editingStmtUpfront && (
                  <p className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2">
                    <span className="font-semibold text-slate-800">Upfront Fee Notes:</span>{' '}
                    {statementBilling.upfrontFeeNotes}
                  </p>
                )}

                {!isViewer && editingStmtUpfront && (
                  <form
                    onSubmit={handleSaveStmtUpfrontFees}
                    className="bg-white border border-blue-200 rounded-lg p-3 space-y-3 print:hidden"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Expected Deposit (RM)
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          max={50000}
                          step="0.01"
                          value={stmtExpectedDeposit}
                          onChange={(e) => setStmtExpectedDeposit(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Expected Registration Fee (RM)
                        </label>
                        <input
                          type="number"
                          required
                          min={0}
                          max={50000}
                          step="0.01"
                          value={stmtExpectedRegFee}
                          onChange={(e) => setStmtExpectedRegFee(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Upfront Fee Notes
                        </label>
                        <input
                          type="text"
                          maxLength={240}
                          value={stmtUpfrontNotes}
                          onChange={(e) => setStmtUpfrontNotes(e.target.value)}
                          placeholder="e.g. Waived, installment agreement, or remarks"
                          className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>

                      {statementBilling.depositPaid > 0.009 && (
                        <div className="sm:col-span-2 pt-2.5 border-t border-slate-200 space-y-2">
                          <label className="block text-xs font-semibold text-slate-800">
                            Deposit Disposition ({formatRM(statementBilling.depositPaid)} Collected)
                          </label>
                          <select
                            value={stmtDepositDisposition}
                            onChange={(e) => {
                              const next = e.target.value as DepositDisposition;
                              setStmtDepositDisposition(next);
                              if (next !== 'Held' && !stmtDepositDispositionDate) {
                                setStmtDepositDispositionDate(
                                  liveStatementStudent.checkOutDate || getTodayISO()
                                );
                              }
                            }}
                            className="w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          >
                            <option value="Held">Held (Refundable Liability)</option>
                            <option value="Forfeited">
                              Forfeited (Rejected Refund — Usable by GIS)
                            </option>
                            <option value="Refunded">Refunded to Student</option>
                          </select>
                          {stmtDepositDisposition !== 'Held' && (
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <div>
                                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                  {stmtDepositDisposition === 'Refunded'
                                    ? 'Refund Date'
                                    : 'Forfeiture Date'}
                                </label>
                                <input
                                  type="date"
                                  value={stmtDepositDispositionDate}
                                  onChange={(e) =>
                                    setStmtDepositDispositionDate(e.target.value)
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                                  {stmtDepositDisposition === 'Forfeited'
                                    ? 'Forfeiture Reason / Notes'
                                    : 'Voucher / Bank Transfer Reference Note'}
                                </label>
                                <input
                                  type="text"
                                  maxLength={240}
                                  value={stmtDepositDispositionNotes}
                                  onChange={(e) =>
                                    setStmtDepositDispositionNotes(e.target.value)
                                  }
                                  placeholder={
                                    stmtDepositDisposition === 'Forfeited'
                                      ? 'Reason deposit refund was rejected / forfeited'
                                      : 'e.g. PV-DEP-202611 / Maybank transfer ref'
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingStmtUpfront(false)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
                      >
                        {submitting ? 'Saving...' : 'Save Upfront Fees'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Full Chronological Month-by-Month Ledger (Expanded History Only) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Full Chronological Monthly Ledger
                    </h3>
                    <p className="text-xs text-slate-500">
                      All billed months including settled periods ({statementMonthlyLedger.length}{' '}
                      {statementMonthlyLedger.length === 1 ? 'month' : 'months'})
                    </p>
                  </div>
                </div>

                {statementMonthlyLedger.length === 0 ? (
                  <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    No monthly rental billing periods generated yet.
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                          <th className="py-2.5 px-3">Month</th>
                          <th className="py-2.5 px-3">Unit</th>
                          <th className="py-2.5 px-3 text-right">Expected (RM)</th>
                          <th className="py-2.5 px-3 text-right">Paid (RM)</th>
                          <th className="py-2.5 px-3">Receipt Ref(s)</th>
                          <th className="py-2.5 px-3 text-right">Balance O/S (RM)</th>
                          <th className="py-2.5 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {statementMonthlyLedger.map((row) => (
                          <tr key={row.month} className="hover:bg-slate-50/70">
                            <td className="py-2 px-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {formatMonthShortLabel(row.month)}{' '}
                              <span className="text-slate-400 font-normal">
                                ({row.month})
                              </span>
                              {row.isAdvanceMonth && (
                                <span className="ml-1.5 font-sans text-[10px] font-semibold text-blue-900">
                                  (Advance Credit)
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-700 whitespace-nowrap">
                              {row.roomId || 'Unassigned'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {formatRM(row.expected)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700 font-medium whitespace-nowrap">
                              {formatRM(row.paid)}
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] text-slate-600">
                              {row.receiptRefs.length > 0
                                ? row.receiptRefs.join(', ')
                                : '—'}
                            </td>
                            <td
                              className={`py-2 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                                row.balance > 0.009
                                  ? 'text-red-700'
                                  : row.balance < -0.009
                                    ? 'text-blue-900'
                                    : 'text-slate-600'
                              }`}
                            >
                              {row.balance < -0.009
                                ? `+${formatRM(Math.abs(row.balance))} Cr`
                                : formatRM(row.balance)}
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 text-[11px] font-semibold rounded border ${
                                  row.status === 'Paid'
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : row.status === 'Partial'
                                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                                      : row.status === 'Credit'
                                        ? 'bg-blue-50 text-blue-900 border-blue-200'
                                        : 'bg-red-50 text-red-700 border-red-200'
                                }`}
                              >
                                {row.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-slate-50 border-t border-slate-200 font-semibold text-slate-900">
                          <td colSpan={2} className="py-2.5 px-3 text-right uppercase text-[11px]">
                            Ledger Totals
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                            {formatRM(statementBilling.totalExpectedRent)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                            {formatRM(statementBilling.totalRentCredited)}
                          </td>
                          <td className="py-2.5 px-3" />
                          <td
                            className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                              statementBilling.outstandingBalance > 0.009
                                ? 'text-red-700'
                                : 'text-emerald-700'
                            }`}
                          >
                            {formatRM(statementBilling.outstandingBalance)}
                          </td>
                          <td className="py-2.5 px-3" />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>

              {/* Editable Room & Tenancy History */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Room &amp; Tenancy History
                    </h3>
                    <p className="text-xs text-slate-500">
                      {isMasterAdmin
                        ? 'Chronological stay segments (Master Admin can add historical stays or edit rates without changing live bed occupancy)'
                        : isViewer
                          ? 'Chronological stay segments (read-only view)'
                          : 'Chronological stay segments (historical stay editing is restricted to Master Admin)'}
                    </p>
                  </div>
                  {isMasterAdmin && (
                    <button
                      type="button"
                      onClick={openAddStaySegmentModal}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap print:hidden"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Past Stay Record</span>
                    </button>
                  )}
                </div>

                {statementBilling.segments.length === 0 ? (
                  <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500 space-y-2">
                    <p>No room stay segments recorded yet.</p>
                    <p>
                      {isMasterAdmin
                        ? 'Click “Add Past Stay Record” above for historical stays or assign a live Vacant room from the resident’s row.'
                        : 'Assign a live Vacant room from the resident’s row, or ask a Master Admin to import historical stays.'}
                    </p>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-200 overflow-hidden">
                    {statementBilling.segments.map((sb, idx) => {
                      const seg = sb.segment;
                      const isClosedSegment = seg.endDate !== null;
                      const isCurrentOpen =
                        !isClosedSegment && liveStatementStudent.status === 'Active';
                      return (
                        <div
                          key={seg.id}
                          className={`p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs ${
                            isCurrentOpen ? 'bg-blue-50/40' : 'bg-white'
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-semibold text-slate-500">
                                #{idx + 1}
                              </span>
                              <span className="font-mono font-bold text-slate-900">
                                {seg.roomId || 'Room Unassigned'}
                              </span>
                              <span className="text-slate-500">
                                · {seg.hostelLocation || 'Unassigned'} · {seg.occupancyMode}
                                {(seg.bedsOccupied ?? 1) > 1
                                  ? ` (${seg.bedsOccupied} Beds)`
                                  : ''}
                              </span>
                              {isClosedSegment ? (
                                <StatusBadge status="Historical Rate (Locked to Period)" />
                              ) : isCurrentOpen ? (
                                <StatusBadge status="Active" />
                              ) : null}
                            </div>
                            <p className="text-slate-700 font-mono tabular-nums">
                              {seg.startDate} →{' '}
                              {seg.endDate ||
                                (liveStatementStudent.status === 'Checked-Out'
                                  ? liveStatementStudent.checkOutDate || 'Checked-Out'
                                  : 'Present')}
                              {sb.billedMonths.length > 0 && (
                                <span className="font-sans text-slate-500 ml-2">
                                  (Billed months: {sb.billedMonths.join(', ')})
                                </span>
                              )}
                            </p>
                            <p className="text-slate-500">
                              Reason:{' '}
                              <span className="text-slate-700 font-medium">{seg.reason}</span> ·
                              Recorded by <span className="font-mono">{seg.recordedBy}</span>
                              {seg.recordedAt
                                ? ` on ${new Date(seg.recordedAt).toLocaleDateString('en-MY')}`
                                : ''}
                            </p>
                          </div>

                          <div className="flex flex-col md:items-end gap-2 shrink-0">
                            <div className="md:text-right font-mono tabular-nums space-y-0.5">
                              <p className="font-semibold text-slate-900">
                                {formatRM(seg.effectiveMonthlyFee)}/mo
                                <span className="font-sans font-normal text-slate-500 ml-1.5">
                                  × {sb.monthsBilled} {sb.monthsBilled === 1 ? 'mo' : 'mos'}
                                </span>
                              </p>
                              {seg.monthlyRebate > 0 && (
                                <p className="text-emerald-700">
                                  Std {formatRM(seg.standardRoomRate)} · Rebate -
                                  {formatRM(seg.monthlyRebate)}
                                </p>
                              )}
                              {sb.billedMonths[0] === seg.startDate.slice(0, 7) &&
                                typeof seg.firstMonthCharge === 'number' &&
                                Math.abs(seg.firstMonthCharge - seg.effectiveMonthlyFee) >
                                  0.01 && (
                                  <p className="text-blue-900">
                                    1st month prorated: {formatRM(seg.firstMonthCharge)}
                                  </p>
                                )}
                              <p className="text-slate-800 font-bold">
                                Segment Subtotal: {formatRM(sb.expectedRent)}
                              </p>
                            </div>

                            {isMasterAdmin && (
                              <div className="inline-flex items-center gap-1.5 print:hidden">
                                <button
                                  type="button"
                                  onClick={() => openEditStaySegmentModal(seg)}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFormError(null);
                                    setDeletingStaySegment(seg);
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Payment Ledger with Inline Record / Backdate / Edit / Delete */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-slate-900">
                      Payment &amp; Fee Waiver Ledger
                    </h3>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {stmtLedgerTypeFilter === 'All'
                        ? `${statementPayments.length} ${statementPayments.length === 1 ? 'entry' : 'entries'} recorded`
                        : `${filteredStatementPayments.length} of ${statementPayments.length} ${statementPayments.length === 1 ? 'entry' : 'entries'} (${stmtLedgerTypeFilter})`}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 print:hidden">
                    <select
                      value={stmtLedgerTypeFilter}
                      onChange={(e) =>
                        setStmtLedgerTypeFilter(
                          e.target.value as 'All' | PaymentType
                        )
                      }
                      aria-label="Filter statement ledger by payment type"
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      <option value="All">All Entry Types</option>
                      {PAYMENT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t === 'Registration/Deposit'
                            ? 'Registration/Deposit (Legacy)'
                            : t}
                        </option>
                      ))}
                    </select>
                    {!isViewer && (
                      <>
                        {isMasterAdmin &&
                          liveStatementStudent.status === 'Checked-Out' &&
                          statementBilling.outstandingBalance > 0.009 && (
                            <button
                              type="button"
                              onClick={() => {
                                setFormError(null);
                                setSettleBalanceConfirmOpen(true);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg cursor-pointer whitespace-nowrap"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Settle Full Historical Balance</span>
                            </button>
                          )}
                        {isMasterAdmin && (
                          <button
                            type="button"
                            onClick={openBatchPastPaymentsModal}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap"
                          >
                            <CalendarCheck2 className="w-3.5 h-3.5" />
                            <span>Batch Add Past Payments</span>
                          </button>
                        )}
                        {(liveStatementStudent.status === 'Checked-Out' ||
                          statementBilling.totalRentPaid > 0.009) && (
                          <button
                            type="button"
                            onClick={() => openStmtRecordPaymentModal('Rent Refund')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-900 bg-rose-50 border border-rose-200 hover:bg-rose-100 rounded-lg cursor-pointer whitespace-nowrap"
                            title="Record a management-approved monthly rent refund with optional leniency waiver"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Issue Rent Refund</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openStmtRecordPaymentModal('Monthly Rent')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Record / Backdate Payment</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {filteredStatementPayments.length === 0 ? (
                  <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    {statementPayments.length === 0
                      ? 'No payment or fee waiver entries recorded for this resident yet.'
                      : `No "${stmtLedgerTypeFilter}" entries recorded for this resident.`}
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                          <th className="py-2.5 px-3">Receipt No.</th>
                          <th className="py-2.5 px-3">Month / Type</th>
                          <th className="py-2.5 px-3">Method &amp; Ref</th>
                          <th className="py-2.5 px-3">Date</th>
                          <th className="py-2.5 px-3 text-right">Amount</th>
                          <th className="py-2.5 px-3">Physical Receipt</th>
                          <th className="py-2.5 px-3">Status</th>
                          {!isViewer && (
                            <th className="py-2.5 px-3 text-right print:hidden">Actions</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredStatementPayments.map((p) => {
                          const physStatus = getPhysicalReceiptStatus(p);
                          const isRentRefund = p.paymentType === 'Rent Refund';
                          const isDepositRefund = p.paymentType === 'Deposit Refund';
                          const waivedAmt = isRentRefund
                            ? getRentRefundWaivedAmount(p)
                            : 0;
                          return (
                            <tr key={p.paymentId}>
                              <td className="py-2.5 px-3 font-mono font-semibold text-blue-900 whitespace-nowrap">
                                {getPaymentReceiptNo(p)}
                              </td>
                              <td className="py-2.5 px-3">
                                <p className="font-mono font-semibold text-slate-900">
                                  {p.billingMonth}
                                </p>
                                <p
                                  className={
                                    isRentRefund
                                      ? 'text-rose-700 font-medium'
                                      : isDepositRefund
                                        ? 'text-teal-800 font-medium'
                                        : 'text-slate-500'
                                  }
                                >
                                  {p.paymentType}
                                </p>
                                {isRentRefund && waivedAmt > 0.009 && (
                                  <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">
                                    Leniency Waiver: {formatRM(waivedAmt)}
                                  </span>
                                )}
                                {isDepositRefund && (
                                  <span className="inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-medium rounded bg-teal-50 text-teal-800 border border-teal-200">
                                    Non-Rent Deposit Return
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                <p className="text-slate-800">{p.paymentMethod}</p>
                                {getPaymentBankRef(p) && (
                                  <p className="font-mono text-slate-500">
                                    {getPaymentBankRef(p)}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-slate-700">
                                {p.paymentDate}
                              </td>
                              <td
                                className={`py-2.5 px-3 text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                                  isRentRefund
                                    ? 'text-rose-700'
                                    : isDepositRefund
                                      ? 'text-teal-800'
                                      : 'text-slate-900'
                                }`}
                              >
                                {isRentRefund || isDepositRefund
                                  ? `-${formatRM(p.amount)}`
                                  : formatRM(p.amount)}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <StatusBadge status={physStatus} />
                                {p.physicalReceiptNo && (
                                  <p className="font-mono text-slate-500 mt-0.5">
                                    #{p.physicalReceiptNo}
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap">
                                <StatusBadge status={p.status} />
                              </td>
                              {!isViewer && (
                                <td className="py-2.5 px-3 text-right whitespace-nowrap print:hidden">
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => openStmtEditPaymentModal(p)}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded cursor-pointer"
                                      title="Edit payment entry"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setFormError(null);
                                        setStmtDeletingPayment(p);
                                      }}
                                      className="p-1 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded cursor-pointer"
                                      title="Delete payment entry"
                                      aria-label={`Delete ${getPaymentReceiptNo(p)}`}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              </div>
              )}
              </div>

              {/* Formal A4 Portrait Demand Notice / Official Statement Sheet (Printed & Optional Preview) */}
              {(() => {
                const todayISO = getTodayISO();
                const hasPendingDeposit = statementBilling.depositPending > 0.009;
                const hasPendingRegFee =
                  statementBilling.registrationFeePending > 0.009;
                const hasOtherPendingFees = hasPendingDeposit || hasPendingRegFee;
                const totalCombinedDue =
                  Math.round(
                    (statementBilling.outstandingBalance +
                      statementBilling.depositPending +
                      statementBilling.registrationFeePending) *
                      100
                  ) / 100;

                return (
                  <div
                    className={`${
                      previewDemandNotice
                        ? 'block bg-white border border-slate-200 rounded-lg p-5'
                        : 'hidden print:block'
                    } text-slate-900 space-y-3.5 print:space-y-3 text-xs`}
                  >
                    {/* Official Letterhead */}
                    <div className="flex items-start justify-between gap-4 border-b-2 border-slate-900 pb-2.5">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
                          <Building2 className="w-5 h-5" />
                        </div>
                        <div>
                          <h2 className="font-display text-base font-bold tracking-tight text-slate-900 uppercase">
                            GLOBAL INSTITUTE OF STUDIES (GIS) NILAI
                          </h2>
                          <p className="text-[11px] text-slate-600">
                            Hostel Management &amp; Student Finance Office · Nilai, Negeri Sembilan
                          </p>
                          <p className="text-[11px] text-slate-500">
                            Properties: Apartment Desa Jati 2 · Nilai Square (NSQ)
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-blue-900">
                          Notice Ref: GIS-DEM-{liveStatementStudent.studentId}
                        </p>
                        <p className="font-mono text-[11px] text-slate-600 mt-0.5">
                          Date of Issue: {todayISO}
                        </p>
                      </div>
                    </div>

                    {/* Title */}
                    <div className="text-center border border-slate-300 bg-slate-50 py-1.5 px-3 rounded">
                      <h3 className="font-display text-sm font-bold tracking-wide uppercase text-slate-900">
                        NOTICE OF OUTSTANDING HOSTEL RENTAL &amp; STATEMENT OF ACCOUNT
                      </h3>
                    </div>

                    {/* Addressee Block */}
                    <div className="grid grid-cols-2 gap-4 border border-slate-200 rounded p-2.5">
                      <div className="space-y-0.5">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Addressed To Resident
                        </p>
                        <p className="text-sm font-bold text-slate-900">
                          {liveStatementStudent.fullName}
                        </p>
                        <p className="font-mono text-slate-700">
                          Student ID: {liveStatementStudent.studentId}
                          {liveStatementStudent.icNumber
                            ? ` · IC / Passport: ${liveStatementStudent.icNumber}`
                            : ''}
                        </p>
                        <p className="text-slate-700">
                          Contact Phone:{' '}
                          <span className="font-mono">
                            {liveStatementStudent.phone || '—'}
                          </span>
                        </p>
                      </div>
                      <div className="space-y-0.5 text-right">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                          Tenancy &amp; Unit Details
                        </p>
                        <p className="font-mono font-semibold text-slate-900">
                          Unit / Bed: {liveStatementStudent.assignedRoomId || 'Room Unassigned'}
                        </p>
                        <p className="text-slate-700">
                          Hostel: {liveStatementStudent.hostelLocation || 'Unassigned'}
                        </p>
                        <p className="text-slate-700 font-mono">
                          Status: {liveStatementStudent.status} · Check-In:{' '}
                          {liveStatementStudent.checkInDate}
                          {liveStatementStudent.checkOutDate
                            ? ` · Out: ${liveStatementStudent.checkOutDate}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    {totalCombinedDue <= 0.009 && statementUnpaidRows.length === 0 ? (
                      <div className="border border-emerald-300 bg-emerald-50 rounded p-4 text-emerald-900 space-y-1">
                        <p className="text-sm font-bold">
                          All Hostel Rental Payments Are Up to Date — RM 0.00 Outstanding
                        </p>
                        <p className="text-[11px] text-emerald-800">
                          All billed hostel rental, security deposit, and registration fees have been settled.
                        </p>
                      </div>
                    ) : (
                      <>
                        {/* Simplified 3-Column Unpaid & Incomplete Months Table */}
                        <div className="space-y-1">
                          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-700">
                            Unpaid &amp; Incomplete Rental Months
                          </p>
                          {statementUnpaidRows.length === 0 ? (
                            <div className="p-2.5 border border-emerald-300 bg-emerald-50 rounded text-emerald-900 font-semibold">
                              Monthly Hostel Rental Payments Are Up to Date — RM 0.00 Rental Outstanding
                            </div>
                          ) : (
                            <table className="w-full text-left border-collapse border border-slate-300 text-xs">
                              <thead>
                                <tr className="bg-slate-100 border-b border-slate-300 text-slate-700 font-semibold">
                                  <th className="py-1.5 px-2.5 border-r border-slate-200">
                                    Unpaid Month
                                  </th>
                                  <th className="py-1.5 px-2.5 border-r border-slate-200">
                                    Payment Status
                                  </th>
                                  <th className="py-1.5 px-2.5 text-right">
                                    Amount Owed (RM)
                                  </th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200">
                                {statementUnpaidRows.map((row) => {
                                  const isPartial = row.paid > 0.009;
                                  return (
                                    <tr key={row.month}>
                                      <td className="py-1.5 px-2.5 border-r border-slate-200">
                                        <p className="font-semibold text-slate-900 leading-tight">
                                          {formatMonthFullLabel(row.month)}
                                        </p>
                                        <p className="text-[10px] font-mono text-slate-500 leading-tight">
                                          Unit: {row.roomId || 'Room Unassigned'}
                                        </p>
                                      </td>
                                      <td className="py-1.5 px-2.5 border-r border-slate-200 font-medium text-slate-800">
                                        {isPartial
                                          ? `Incomplete (Paid ${formatRM(row.paid)} of ${formatRM(row.expected)})`
                                          : 'Unpaid'}
                                      </td>
                                      <td className="py-1.5 px-2.5 text-right font-mono font-bold tabular-nums text-slate-900 whitespace-nowrap">
                                        {formatRM(row.balance)}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                              <tfoot>
                                <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900">
                                  <td
                                    colSpan={2}
                                    className="py-1.5 px-2.5 text-right text-[11px] uppercase tracking-wide border-r border-slate-200"
                                  >
                                    Total Rental Outstanding (RM)
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right font-mono font-bold tabular-nums whitespace-nowrap">
                                    {formatRM(statementBilling.outstandingBalance)}
                                  </td>
                                </tr>
                              </tfoot>
                            </table>
                          )}
                        </div>

                        {/* Other Pending Fees (Deposit / Reg. Fee) */}
                        {hasOtherPendingFees && (
                          <div className="border border-slate-300 bg-slate-50 rounded p-2.5 space-y-1 text-[11px]">
                            <p className="font-bold uppercase tracking-wider text-slate-700">
                              Other Pending Fees
                            </p>
                            {hasPendingDeposit && (
                              <div className="flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800">
                                  Pending Hostel Deposit
                                </span>
                                <span className="font-mono font-bold tabular-nums">
                                  {formatRM(statementBilling.depositPending)}
                                </span>
                              </div>
                            )}
                            {hasPendingRegFee && (
                              <div className="flex items-center justify-between gap-3">
                                <span className="font-medium text-slate-800">
                                  Pending Hostel Registration Fee
                                </span>
                                <span className="font-mono font-bold tabular-nums">
                                  {formatRM(statementBilling.registrationFeePending)}
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Prominent Total Amount Payable Box */}
                        <div className="border-2 border-slate-900 bg-slate-100 rounded px-3.5 py-2.5 flex items-center justify-between gap-4">
                          <span className="font-display text-xs font-bold uppercase tracking-wide text-slate-900">
                            Total Amount Payable (RM)
                          </span>
                          <span className="font-mono text-base font-bold text-slate-900 tabular-nums">
                            {formatRM(totalCombinedDue)}
                          </span>
                        </div>

                        {/* Payment Instructions */}
                        <div className="border border-slate-200 rounded p-2.5 bg-slate-50/70 space-y-1 text-[11px] text-slate-700">
                          <p className="font-bold text-slate-900 uppercase tracking-wide">
                            Payment Instructions
                          </p>
                          <p>
                            1. Please settle the Total Amount Payable promptly via{' '}
                            <strong>DuitNow QR</strong> or{' '}
                            <strong>Online Bank Transfer</strong> to the{' '}
                            <strong>Global Institute of Studies (GIS) Nilai</strong>{' '}
                            Student Finance account.
                          </p>
                          <p>
                            2. Indicate your <strong>Full Name</strong> and{' '}
                            <strong>Student ID ({liveStatementStudent.studentId})</strong>{' '}
                            in the transaction reference, and submit your payment slip to the GIS Nilai Hostel Administration Office for Official Receipt issuance.
                          </p>
                        </div>

                        {/* Formal Warning Callout Box: Consequences of Non-Payment */}
                        <div className="border-l-4 border-red-700 bg-red-50/60 p-3 text-xs text-slate-900 rounded-r space-y-1 break-inside-avoid">
                          <p className="font-bold uppercase tracking-wide text-red-900">
                            IMPORTANT NOTICE — CONSEQUENCES OF NON-PAYMENT
                          </p>
                          <p className="text-[11px] leading-snug text-slate-800">
                            Please be advised that failure to settle the total outstanding amount stated above (or to arrange an approved repayment schedule with the Hostel Administration) on or before the due date may result in administrative action by Global Institute of Studies (GIS), including:
                          </p>
                          <ul className="list-disc pl-5 space-y-0.5 text-[11px] leading-snug text-slate-800">
                            <li>
                              <strong>Bar from sitting for examinations / final assessments</strong> and withholding of examination slips;
                            </li>
                            <li>
                              <strong>Withholding of academic results, transcripts, completion certificates, and official verification letters</strong> until full settlement is confirmed; and
                            </li>
                            <li>
                              <strong>Revocation of hostel accommodation privileges</strong> and forfeiture of security deposit in accordance with hostel regulations.
                            </li>
                          </ul>
                        </div>
                      </>
                    )}

                    {/* Closing & Hostel Administration Contact Block */}
                    <div className="pt-2 border-t border-slate-200 flex items-end justify-between gap-4 text-[11px] text-slate-700 break-inside-avoid">
                      <div className="space-y-0.5">
                        <p className="font-semibold text-slate-900">
                          GIS Nilai Hostel Administration &amp; Student Finance Office
                        </p>
                        <p className="text-slate-600">
                          Issued by: {staffName || staffEmail} ({staffRole}) ·{' '}
                          <span className="font-mono">Date: {todayISO}</span>
                        </p>
                      </div>
                      <p className="text-[10px] text-slate-500 text-right shrink-0">
                        Computer-generated official notice. Please retain for payment verification.
                      </p>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Sticky Footer */}
            <div className="shrink-0 px-3 sm:px-5 lg:px-6 py-3 sm:py-3.5 border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-between gap-2.5 text-xs print:hidden">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyWhatsAppReminder()}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                    whatsAppCopied
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {whatsAppCopied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      <span>Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy WhatsApp Reminder</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewDemandNotice((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border cursor-pointer whitespace-nowrap shrink-0 ${
                    previewDemandNotice
                      ? 'bg-blue-50 text-blue-900 border-blue-200'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>
                    {previewDemandNotice ? 'Interactive View' : 'Preview Demand Letter'}
                  </span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Demand Notice / Statement</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStatementStudent(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Stay Segment Sub-Modal (Master Admin Only) */}
      {isMasterAdmin && liveStatementStudent && stayModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  {editingStaySegment ? 'Edit Stay Segment' : 'Add Past Stay Record'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {liveStatementStudent.fullName} ({liveStatementStudent.studentId})
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStayModalOpen(false);
                  setEditingStaySegment(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close stay segment modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveStaySegment}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs font-medium text-slate-700">
                      Room / Bed ID
                    </label>
                    {allRoomsSorted.length > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setStayRoomInputMode(
                            stayRoomInputMode === 'select' ? 'custom' : 'select'
                          )
                        }
                        className="text-xs font-medium text-blue-900 hover:underline cursor-pointer"
                      >
                        {stayRoomInputMode === 'select'
                          ? 'Enter custom Room ID text'
                          : 'Pick from Room Inventory'}
                      </button>
                    )}
                  </div>

                  {stayRoomInputMode === 'select' && allRoomsSorted.length > 0 ? (
                    <select
                      value={stayRoomId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setStayRoomId(nextId);
                        const rm = allRoomsSorted.find((r) => r.roomId === nextId);
                        if (rm) {
                          setStayLocation(rm.location);
                        }
                      }}
                      required
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      <option value="">Select Room / Bed...</option>
                      {allRoomsSorted
                        .filter(
                          (r) =>
                            !isRoomDecommissioned(r) ||
                            normalizeRoomIdKey(r.roomId) ===
                              normalizeRoomIdKey(stayRoomId)
                        )
                        .map((r) => (
                          <option key={r.roomId} value={r.roomId}>
                            {r.roomId} — {r.location} [
                            {isRoomDecommissioned(r) ? 'Blocked Off' : r.status}]
                          </option>
                        ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      required
                      maxLength={64}
                      value={stayRoomId}
                      onChange={(e) => setStayRoomId(e.target.value)}
                      placeholder="e.g. DJ2-A-02-B1"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Hostel Location
                    </label>
                    <select
                      value={stayLocation}
                      onChange={(e) =>
                        setStayLocation(e.target.value as ResidentHostelLocation)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {HOSTEL_LOCATIONS.map((loc) => (
                        <option key={loc} value={loc}>
                          {loc}
                        </option>
                      ))}
                      <option value="Unassigned">Unassigned</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Occupancy Mode
                    </label>
                    <select
                      value={stayOccupancyMode}
                      onChange={(e) => {
                        const mode = e.target.value as OccupancyMode;
                        setStayOccupancyMode(mode);
                        if (mode === 'Single Bed') {
                          setStayBedsOccupied('1');
                        } else if (mode === 'Custom Multi-Bed') {
                          setStayBedsOccupied(
                            String(Math.max(2, Number(stayBedsOccupied) || 2))
                          );
                        } else if (mode === 'Whole Unit Exclusive') {
                          const matchedRm = rooms.find((r) => r.roomId === stayRoomId);
                          if (matchedRm) {
                            setStayBedsOccupied(
                              String(
                                Math.max(
                                  1,
                                  getUnitAvailabilityForRoom(matchedRm, rooms).totalBeds
                                )
                              )
                            );
                          }
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {OCCUPANCY_MODES.map((om) => (
                        <option key={om} value={om}>
                          {om}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {stayOccupancyMode === 'Custom Multi-Bed' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Number of Beds Occupied
                    </label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={12}
                      value={stayBedsOccupied}
                      onChange={(e) => setStayBedsOccupied(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Start Date
                    </label>
                    <input
                      type="date"
                      required
                      value={stayStartDate}
                      onChange={(e) => {
                        setStayStartDate(e.target.value);
                        syncStayFirstMonth(e.target.value, stayStdRate, stayRebate);
                      }}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-medium text-slate-700">
                        End Date
                      </label>
                      <label
                        className={`inline-flex items-center gap-1.5 text-xs ${
                          liveStatementStudent.status !== 'Active'
                            ? 'text-slate-400 cursor-not-allowed'
                            : 'text-slate-600 cursor-pointer'
                        }`}
                        title={
                          liveStatementStudent.status !== 'Active'
                            ? 'Checked-Out residents must specify a past End Date'
                            : undefined
                        }
                      >
                        <input
                          type="checkbox"
                          checked={stayIsOngoing}
                          disabled={liveStatementStudent.status !== 'Active'}
                          onChange={(e) => setStayIsOngoing(e.target.checked)}
                          className="w-3.5 h-3.5 rounded border-slate-300 text-blue-900"
                        />
                        <span>Present (Ongoing)</span>
                      </label>
                    </div>
                    <input
                      type="date"
                      required={!stayIsOngoing}
                      disabled={stayIsOngoing}
                      value={stayIsOngoing ? '' : stayEndDate}
                      onChange={(e) => setStayEndDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-400"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Standard Rate (RM)
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      max={10000}
                      step="0.01"
                      value={stayStdRate}
                      onChange={(e) => {
                        setStayStdRate(e.target.value);
                        syncStayFirstMonth(stayStartDate, e.target.value, stayRebate);
                      }}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Monthly Rebate (RM)
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      max={10000}
                      step="0.01"
                      value={stayRebate}
                      onChange={(e) => {
                        setStayRebate(e.target.value);
                        syncStayFirstMonth(stayStartDate, stayStdRate, e.target.value);
                      }}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <label className="text-xs font-medium text-slate-700">
                        1st Month Charge (RM)
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          syncStayFirstMonth(stayStartDate, stayStdRate, stayRebate, true)
                        }
                        className="text-[11px] font-medium text-blue-900 hover:underline cursor-pointer"
                      >
                        Auto
                      </button>
                    </div>
                    <input
                      type="number"
                      required
                      min={0}
                      max={10000}
                      step="0.01"
                      value={stayFirstMonthCharge}
                      onChange={(e) => {
                        setStayFirstMonthCharge(e.target.value);
                        setStayFirstMonthManual(true);
                      }}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Reason / Segment Note
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={stayReason}
                    onChange={(e) => setStayReason(e.target.value)}
                    placeholder="e.g. Historical Stay, Initial Check-In, Room Transfer"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>

                {!stayIsOngoing ? (
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                    <p className="font-semibold text-slate-900">
                      Historical Rate (Locked to Period)
                    </p>
                    <p>
                      This period stores its own independent rate snapshot and will{' '}
                      <strong>not</strong> overwrite the resident&apos;s current room, active
                      monthly fee, or live Room Inventory occupancy.
                    </p>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                    <strong>Active Open Segment:</strong> Because End Date is Present
                    (ongoing), saving will sync this resident&apos;s current room and active
                    monthly billing rate.
                  </div>
                )}
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setStayModalOpen(false);
                    setEditingStaySegment(null);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {submitting ? 'Saving...' : 'Save Stay Record'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Stay Segment Confirmation Sub-Modal (Master Admin Only) */}
      {isMasterAdmin && liveStatementStudent && deletingStaySegment && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Delete Stay Segment ({deletingStaySegment.roomId || 'Unassigned'})?
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {liveStatementStudent.fullName} ({liveStatementStudent.studentId})
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeletingStaySegment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close delete stay segment dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
              <p className="text-sm text-slate-600">
                This will remove the{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {deletingStaySegment.startDate} →{' '}
                  {deletingStaySegment.endDate || 'Present'}
                </span>{' '}
                segment at{' '}
                <span className="font-mono">
                  {formatRM(deletingStaySegment.effectiveMonthlyFee)}/mo
                </span>{' '}
                and automatically recalculate {liveStatementStudent.fullName}&apos;s expected
                rent and outstanding balance.
              </p>
              {deletingStaySegment.endDate !== null && (
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700">
                  <strong>Historical Rate (Locked to Period):</strong> Removing this past
                  stay leaves the resident&apos;s current assigned room and active monthly rate
                  untouched.
                </div>
              )}
              {formError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {formError}
                </div>
              )}
            </div>

            {/* Pinned Footer */}
            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeletingStaySegment(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteStaySegment}
                disabled={submitting}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
              >
                {submitting ? 'Deleting...' : 'Delete Stay Segment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Record / Backdate / Edit Payment Sub-Modal inside Statement */}
      {liveStatementStudent && stmtPaymentModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  {stmtEditingPayment
                    ? `Edit ${stmtPaymentType === 'Rent Refund' ? 'Rent Refund' : 'Payment'} · ${getPaymentReceiptNo(stmtEditingPayment)}`
                    : stmtPaymentType === 'Rent Refund'
                      ? 'Issue Management-Approved Rent Refund'
                      : 'Record / Backdate Payment'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {liveStatementStudent.fullName} (
                  <span className="font-mono">{liveStatementStudent.studentId}</span>)
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStmtPaymentModalOpen(false);
                  setStmtEditingPayment(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close payment modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveStmtPayment}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {stmtPaymentType === 'Rent Refund' ||
                      stmtPaymentType === 'Deposit Refund'
                        ? 'Refunded Month (YYYY-MM)'
                        : 'Billing Month'}
                    </label>
                    <input
                      type="month"
                      required
                      value={stmtBillingMonth}
                      onChange={(e) => {
                        const m = e.target.value;
                        setStmtBillingMonth(m);
                        if (!stmtEditingPayment && stmtPaymentType === 'Monthly Rent') {
                          const info = calculateMonthInstallmentStatus(
                            liveStatementStudent,
                            payments,
                            m,
                            0
                          );
                          setStmtAmount(
                            (info.remainingBeforeEntry > 0
                              ? info.remainingBeforeEntry
                              : info.monthTargetCharge
                            ).toFixed(2)
                          );
                        }
                      }}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Type
                    </label>
                    <select
                      value={stmtPaymentType}
                      onChange={(e) => {
                        const next = e.target.value as PaymentType;
                        setStmtPaymentType(next);
                        if (next === 'Rent Refund') {
                          setStmtApplyLeniencyWaiver(true);
                        }
                        if (next === 'Rebate / Fee Waiver') {
                          setStmtMethod('Internal Adjustment');
                          setStmtStatus('Waived');
                        } else if (stmtStatus === 'Waived') {
                          setStmtStatus('Paid');
                        }
                        if (!stmtEditingPayment && statementBilling) {
                          if (next === 'Deposit') {
                            const amt =
                              statementBilling.depositPending > 0
                                ? statementBilling.depositPending
                                : statementBilling.expectedDeposit;
                            setStmtAmount(amt.toFixed(2));
                          } else if (next === 'Registration Fee') {
                            const amt =
                              statementBilling.registrationFeePending > 0
                                ? statementBilling.registrationFeePending
                                : statementBilling.expectedRegistrationFee;
                            setStmtAmount(amt.toFixed(2));
                          } else if (next === 'Deposit Refund') {
                            const amt =
                              statementBilling.depositPaid > 0
                                ? statementBilling.depositPaid
                                : statementBilling.expectedDeposit;
                            setStmtAmount(amt.toFixed(2));
                            if (!stmtNotes.trim()) {
                              setStmtNotes('Security deposit refund to resident');
                            }
                          } else if (next === 'Rent Refund') {
                            const paidForMonth = payments
                              .filter(
                                (p) =>
                                  p.studentId === liveStatementStudent.studentId &&
                                  p.billingMonth === stmtBillingMonth &&
                                  p.paymentType === 'Monthly Rent' &&
                                  p.status === 'Paid'
                              )
                              .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
                            setStmtAmount(
                              (paidForMonth > 0
                                ? paidForMonth
                                : statementBilling.effectiveMonthlyFee
                              ).toFixed(2)
                            );
                          } else if (next === 'Monthly Rent') {
                            const info = calculateMonthInstallmentStatus(
                              liveStatementStudent,
                              payments,
                              stmtBillingMonth,
                              0
                            );
                            setStmtAmount(
                              (info.remainingBeforeEntry > 0
                                ? info.remainingBeforeEntry
                                : info.monthTargetCharge
                              ).toFixed(2)
                            );
                          }
                        }
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {PAYMENT_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t === 'Registration/Deposit'
                            ? 'Registration/Deposit (Legacy)'
                            : t}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {stmtPaymentType === 'Rent Refund' && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 space-y-2 text-xs text-rose-950">
                    <p className="font-semibold">
                      Management-Approved Rent Refund (Cash Outflow)
                    </p>
                    <p className="text-rose-900">
                      Deducts {formatRM(Number(stmtAmount) || 0)} from {stmtBillingMonth} actual rent collection and resident net paid total.
                    </p>
                    <label className="flex items-start gap-2 pt-1 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={stmtApplyLeniencyWaiver}
                        onChange={(e) =>
                          setStmtApplyLeniencyWaiver(e.target.checked)
                        }
                        className="mt-0.5 rounded border-rose-300 text-blue-900 focus:ring-blue-900"
                      />
                      <span className="font-medium text-slate-900">
                        Apply Leniency Waiver (Reduce student&apos;s expected rent by refunded amount so they are not flagged as overdue)
                      </span>
                    </label>
                  </div>
                )}

                {stmtPaymentType === 'Deposit Refund' && (
                  <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-950">
                    <p className="font-semibold">
                      Security Deposit Refund (Non-Rent Outflow)
                    </p>
                    <p className="text-teal-900 mt-0.5">
                      Deposit Refund records the return of security deposit and does not alter Monthly Rent Paid or Rent Outstanding Balance.
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {stmtPaymentType === 'Rent Refund' ||
                      stmtPaymentType === 'Deposit Refund'
                        ? 'Refund Amount (RM)'
                        : 'Amount (RM)'}
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      max={50000}
                      step="0.01"
                      value={stmtAmount}
                      onChange={(e) => setStmtAmount(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Status
                    </label>
                    <select
                      value={stmtStatus}
                      onChange={(e) => setStmtStatus(e.target.value as PaymentStatus)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {PAYMENT_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {stmtInstallmentPreview && (
                  <div
                    className={`p-3 rounded-lg border text-xs space-y-1 ${
                      stmtInstallmentPreview.isFullSettlement
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-semibold">
                      <span>
                        {stmtInstallmentPreview.remainingBeforeEntry <= 0.009
                          ? `${stmtBillingMonth} Already Settled`
                          : stmtInstallmentPreview.isFullSettlement
                            ? `Full Settlement for ${stmtBillingMonth}`
                            : `Partial Payment (${formatRM(stmtInstallmentPreview.remainingAfterEntry)} remaining)`}
                      </span>
                      <span className="font-mono tabular-nums">
                        Target: {formatRM(stmtInstallmentPreview.monthTargetCharge)}
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {stmtPaymentType === 'Rent Refund' ||
                      stmtPaymentType === 'Deposit Refund'
                        ? 'Refund Method'
                        : 'Payment Method'}
                    </label>
                    <select
                      value={stmtMethod}
                      onChange={(e) => setStmtMethod(e.target.value as PaymentMethod)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {stmtPaymentType === 'Rent Refund' ||
                      stmtPaymentType === 'Deposit Refund'
                        ? 'Refund Date'
                        : 'Transaction Date'}
                    </label>
                    <input
                      type="date"
                      required
                      value={stmtPaymentDate}
                      onChange={(e) => setStmtPaymentDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {stmtPaymentType === 'Rent Refund' ||
                    stmtPaymentType === 'Deposit Refund'
                      ? 'Voucher / Reference No.'
                      : 'Bank Reference No.'}
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={stmtBankRefNo}
                    onChange={(e) => setStmtBankRefNo(e.target.value)}
                    placeholder={
                      stmtPaymentType === 'Rent Refund'
                        ? 'e.g. PV-REFUND-2026-01'
                        : stmtPaymentType === 'Deposit Refund'
                          ? 'e.g. PV-DEP-2026-01'
                          : 'e.g. DUITNOW-20260915-01'
                    }
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Physical Receipt Status
                    </label>
                    <select
                      value={stmtPhysStatus}
                      onChange={(e) =>
                        setStmtPhysStatus(e.target.value as PhysicalReceiptStatus)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      <option value="Issued">Issued</option>
                      <option value="Pending Issuance">Pending Issuance</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Physical Receipt Book No.
                    </label>
                    <input
                      type="text"
                      maxLength={64}
                      value={stmtPhysNo}
                      onChange={(e) => setStmtPhysNo(e.target.value)}
                      placeholder="e.g. BK-DJ2-0042"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {stmtPaymentType === 'Rent Refund'
                      ? 'Management Approval Notes'
                      : stmtPaymentType === 'Deposit Refund'
                        ? 'Refund / Voucher Notes'
                        : 'Remarks / Notes'}
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={stmtNotes}
                    onChange={(e) => setStmtNotes(e.target.value)}
                    placeholder={
                      stmtPaymentType === 'Rent Refund'
                        ? 'e.g. Approved by Campus Director — early checkout mid-month refund'
                        : stmtPaymentType === 'Deposit Refund'
                          ? 'e.g. Security deposit refunded via bank transfer upon check-out'
                          : 'Optional backdated payment note'
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setStmtPaymentModalOpen(false);
                    setStmtEditingPayment(null);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-4 py-2 text-xs font-semibold text-white disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap ${
                    stmtPaymentType === 'Rent Refund'
                      ? 'bg-rose-700 hover:bg-rose-800'
                      : 'bg-blue-900 hover:bg-blue-800'
                  }`}
                >
                  {submitting
                    ? 'Saving...'
                    : stmtEditingPayment
                      ? 'Update Entry'
                      : stmtPaymentType === 'Rent Refund'
                        ? 'Confirm & Issue Rent Refund'
                        : 'Save Payment Entry'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Payment Confirmation Sub-Modal inside Statement */}
      {liveStatementStudent && stmtDeletingPayment && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Delete Payment {getPaymentReceiptNo(stmtDeletingPayment)}?
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {liveStatementStudent.fullName} ({liveStatementStudent.studentId})
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStmtDeletingPayment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close delete payment dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
              <p className="text-sm text-slate-600">
                This will permanently remove the{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {formatRM(stmtDeletingPayment.amount)}
                </span>{' '}
                ({stmtDeletingPayment.paymentType} · {stmtDeletingPayment.billingMonth})
                entry from {liveStatementStudent.fullName}&apos;s ledger.
              </p>
              {formError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {formError}
                </div>
              )}
            </div>

            {/* Pinned Footer */}
            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStmtDeletingPayment(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteStmtPayment}
                disabled={submitting}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
              >
                {submitting ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Month Batch Past Payments Modal (Master Admin Only) */}
      {isMasterAdmin && liveStatementStudent && batchModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Batch Add Past Payments · {liveStatementStudent.fullName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5 font-mono">
                  {liveStatementStudent.studentId} · Check-In: {liveStatementStudent.checkInDate}
                  {liveStatementStudent.checkOutDate
                    ? ` · Check-Out: ${liveStatementStudent.checkOutDate}`
                    : ' · Active'}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setBatchModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close batch past payments modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveBatchPastPayments}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                {/* Shared Payment Settings */}
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-3">
                  <p className="text-xs font-semibold text-slate-800">
                    Shared Payment Settings (Applied to All Checked Months)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Payment Method
                      </label>
                      <select
                        value={batchPaymentMethod}
                        onChange={(e) =>
                          setBatchPaymentMethod(e.target.value as PaymentMethod)
                        }
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {BATCH_PAST_PAYMENT_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Bank / Migration Ref No.
                      </label>
                      <input
                        type="text"
                        maxLength={64}
                        value={batchBankRefNo}
                        onChange={(e) => setBatchBankRefNo(e.target.value)}
                        placeholder="HIST-MIGRATION"
                        className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Physical Receipt Status
                      </label>
                      <select
                        value={batchPhysStatus}
                        onChange={(e) =>
                          setBatchPhysStatus(e.target.value as PhysicalReceiptStatus)
                        }
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        <option value="Issued">Issued</option>
                        <option value="Pending Issuance">Pending Issuance</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Physical Receipt Book No. (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={64}
                        value={batchPhysNo}
                        onChange={(e) => setBatchPhysNo(e.target.value)}
                        placeholder="e.g. BK-HIST-2026"
                        className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Notes / Remarks
                      </label>
                      <input
                        type="text"
                        maxLength={240}
                        value={batchNotes}
                        onChange={(e) => setBatchNotes(e.target.value)}
                        placeholder="Historical monthly payment migration"
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  </div>
                </div>

                {/* Monthly Checklist Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-600">
                    Showing <strong className="text-slate-900">{batchMonthRows.length}</strong>{' '}
                    calendar {batchMonthRows.length === 1 ? 'month' : 'months'} (rates sourced from stay history).
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSelectAllUnpaidMonths}
                      className="px-3 py-1.5 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Select All Unpaid Months
                    </button>
                    <button
                      type="button"
                      onClick={() => setBatchSelectedMonths({})}
                      className="px-3 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap"
                    >
                      Clear All
                    </button>
                  </div>
                </div>

                {/* Monthly Checklist Table */}
                {batchMonthRows.length === 0 ? (
                  <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    No calendar months fall between this resident&apos;s Check-In Date and end date.
                  </div>
                ) : (
                  <div className="max-h-72 overflow-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold z-10">
                        <tr>
                          <th className="py-2.5 px-3 w-10">Select</th>
                          <th className="py-2.5 px-3">Month &amp; Room</th>
                          <th className="py-2.5 px-3 text-right">Expected Rate</th>
                          <th className="py-2.5 px-3 text-right">Credited</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3 text-right">Payment Amount (RM)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {batchMonthRows.map((row) => {
                          const checked = !!batchSelectedMonths[row.billingMonth];
                          return (
                            <tr
                              key={row.billingMonth}
                              className={
                                checked
                                  ? 'bg-blue-50/50'
                                  : row.monthStatus === 'Paid'
                                    ? 'bg-emerald-50/30'
                                    : 'bg-white hover:bg-slate-50'
                              }
                            >
                              <td className="py-2 px-3">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  aria-label={`Select ${row.billingMonth}`}
                                  onChange={(e) => {
                                    const nextChecked = e.target.checked;
                                    setBatchSelectedMonths((prev) => ({
                                      ...prev,
                                      [row.billingMonth]: nextChecked,
                                    }));
                                    if (nextChecked && !batchAmounts[row.billingMonth]) {
                                      setBatchAmounts((prev) => ({
                                        ...prev,
                                        [row.billingMonth]: (
                                          row.remaining > 0.009
                                            ? row.remaining
                                            : row.expectedRate
                                        ).toFixed(2),
                                      }));
                                    }
                                  }}
                                  className="w-4 h-4 rounded border-slate-300 text-blue-900 cursor-pointer"
                                />
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <p className="font-mono font-semibold text-slate-900">
                                  {row.billingMonth}
                                </p>
                                <p className="font-mono text-slate-500">
                                  {row.roomId || 'Unassigned'}
                                </p>
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                                {formatRM(row.expectedRate)}
                              </td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                {formatRM(row.alreadyPaid)}
                              </td>
                              <td className="py-2 px-3 whitespace-nowrap">
                                <StatusBadge
                                  status={
                                    row.monthStatus === 'Paid'
                                      ? 'Paid'
                                      : row.monthStatus === 'Partial'
                                        ? 'Pending'
                                        : 'Overdue'
                                  }
                                />
                                {row.monthStatus === 'Partial' && (
                                  <p className="text-[11px] font-mono text-amber-800 mt-0.5">
                                    Rem {formatRM(row.remaining)}
                                  </p>
                                )}
                              </td>
                              <td className="py-2 px-3 text-right whitespace-nowrap">
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  max={50000}
                                  disabled={!checked}
                                  value={batchAmounts[row.billingMonth] ?? ''}
                                  aria-label={`Payment amount for ${row.billingMonth}`}
                                  onChange={(e) =>
                                    setBatchAmounts((prev) => ({
                                      ...prev,
                                      [row.billingMonth]: e.target.value,
                                    }))
                                  }
                                  className="w-28 px-2.5 py-1 text-right text-xs font-mono tabular-nums bg-white border border-slate-200 rounded focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-400"
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-slate-600 tabular-nums">
                  Selected:{' '}
                  <strong className="text-slate-900">
                    {batchSelectedTotals.count}{' '}
                    {batchSelectedTotals.count === 1 ? 'month' : 'months'}
                  </strong>{' '}
                  · Total:{' '}
                  <strong className="font-mono text-blue-900">
                    {formatRM(batchSelectedTotals.total)}
                  </strong>
                </p>
                <div className="flex items-center justify-end gap-3">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setBatchModalOpen(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || batchSelectedTotals.count === 0}
                    className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg cursor-pointer whitespace-nowrap"
                  >
                    {submitting
                      ? 'Saving Batch...'
                      : `Save Selected Payments (${batchSelectedTotals.count})`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Settle Full Historical Balance Confirmation Modal (Master Admin Only) */}
      {isMasterAdmin &&
        liveStatementStudent &&
        statementBilling &&
        settleBalanceConfirmOpen && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
            <div className="w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
              {/* Pinned Header */}
              <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    Settle Full Historical Balance?
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {liveStatementStudent.fullName} ({liveStatementStudent.studentId})
                  </p>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setSettleBalanceConfirmOpen(false)}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                  aria-label="Close settle balance modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Scrollable Body */}
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 space-y-1.5">
                  <p>
                    This will record a single{' '}
                    <strong>Monthly Rent</strong> ledger entry of{' '}
                    <strong className="font-mono">
                      {formatRM(statementBilling.outstandingBalance)}
                    </strong>{' '}
                    for this Checked-Out resident, bringing their outstanding balance to{' '}
                    <strong className="font-mono">RM 0.00</strong>.
                  </p>
                  <p className="text-emerald-800 font-mono">
                    Method: Historical Migration · Receipt: Issued · Ref: HIST-MIGRATION
                  </p>
                  <p className="text-emerald-800">
                    Notes: Historical ledger balance settled during system migration
                  </p>
                </div>

                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setSettleBalanceConfirmOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleConfirmSettleHistoricalBalance()}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {submitting
                    ? 'Settling Balance...'
                    : `Confirm Settlement (${formatRM(statementBilling.outstandingBalance)})`}
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Checked-Out Deposit Clearance Decision Modal */}
      {clearanceDecisionModal && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <form
            onSubmit={handleConfirmClearanceDecision}
            className="w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200"
          >
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  {clearanceDecisionModal.mode === 'refund'
                    ? 'Approve & Refund Security Deposit'
                    : 'Mark Deposit Forfeited (GIS Fund)'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {clearanceDecisionModal.student.fullName} (
                  {clearanceDecisionModal.student.studentId}) ·{' '}
                  {clearanceDecisionModal.stayDurationLabel}
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setClearanceDecisionModal(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close deposit decision modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">Deposit Held</span>
                  <span className="font-mono font-bold text-base text-slate-900">
                    {formatRM(clearanceDecisionModal.depositAmount)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Policy Evaluation</span>
                  <span className="font-semibold text-slate-900">
                    {clearanceDecisionModal.policyStatus}
                  </span>
                </div>
              </div>

              {clearanceDecisionModal.mode === 'refund' &&
                clearanceDecisionModal.outstandingRent > 0.009 && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <strong>Unpaid Rent Warning:</strong> This resident still
                      owes{' '}
                      <strong className="font-mono">
                        {formatRM(clearanceDecisionModal.outstandingRent)}
                      </strong>{' '}
                      in monthly rent arrears. Verify offset or settlement
                      before releasing the refund.
                    </div>
                  </div>
                )}

              {clearanceDecisionModal.mode === 'refund' &&
                !clearanceDecisionModal.isAutoEligible && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                    <div>
                      <strong>Top Management Approval Required:</strong> This
                      resident stayed under 12 months without an Ended Studies
                      status. Record the Top Management approver name or
                      approval reference below.
                    </div>
                  </div>
                )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {clearanceDecisionModal.mode === 'refund'
                    ? 'Refund Date'
                    : 'Forfeiture Date'}
                </label>
                <input
                  type="date"
                  required
                  value={clearanceDecisionDate}
                  onChange={(e) => setClearanceDecisionDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                />
              </div>

              {clearanceDecisionModal.mode === 'refund' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Voucher / Bank Transfer Ref No.
                  </label>
                  <input
                    type="text"
                    value={clearanceRefNo}
                    onChange={(e) => setClearanceRefNo(e.target.value)}
                    placeholder="e.g., PV-2026-014 or IBG-994210"
                    maxLength={64}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {clearanceDecisionModal.mode === 'refund'
                    ? clearanceDecisionModal.isAutoEligible
                      ? 'Approval Note (Optional)'
                      : 'Top Management Approver / Approval Note (Required)'
                    : 'Forfeiture Reason / GIS Fund Note'}
                </label>
                <textarea
                  rows={3}
                  required={
                    clearanceDecisionModal.mode === 'forfeit' ||
                    !clearanceDecisionModal.isAutoEligible
                  }
                  value={clearanceNote}
                  onChange={(e) => setClearanceNote(e.target.value)}
                  maxLength={FIELD_LIMITS.upfrontFeeNotes.max}
                  placeholder={
                    clearanceDecisionModal.mode === 'refund'
                      ? clearanceDecisionModal.isAutoEligible
                        ? 'e.g., Refunded to student bank account after room inspection'
                        : 'e.g., Approved by Management (Dato / Director) via memo dated...'
                      : 'e.g., Did not complete 12-month minimum stay'
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                />
              </div>

              {formError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {formError}
                </div>
              )}
            </div>

            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setClearanceDecisionModal(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                  clearanceDecisionModal.mode === 'refund'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-purple-800 hover:bg-purple-900'
                }`}
              >
                {submitting
                  ? 'Saving...'
                  : clearanceDecisionModal.mode === 'refund'
                    ? `Confirm Refund (${formatRM(clearanceDecisionModal.depositAmount)})`
                    : `Confirm Forfeiture (${formatRM(clearanceDecisionModal.depositAmount)})`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Residence Roster & Balances Export / A4 Print Modal */}
      {showRosterModal && rosterDataset && (
        <>
          <style media="print">{`
            @page {
              size: A4 ${rosterOrientation};
              margin: 10mm;
            }
            @media print {
              .gis-roster-print-table {
                width: 100%;
                table-layout: fixed;
                border-collapse: collapse;
              }
              .gis-roster-print-table thead {
                display: table-header-group;
              }
              .gis-roster-print-table tr {
                break-inside: avoid;
                page-break-inside: avoid;
              }
              .gis-roster-print-table th,
              .gis-roster-print-table td {
                padding: ${rosterOrientation === 'portrait' ? '3px 4px' : '3px 5px'};
                font-size: ${rosterOrientation === 'portrait' ? '9px' : '10px'};
                line-height: 1.25;
                overflow-wrap: anywhere;
                word-break: break-word;
                vertical-align: top;
              }
            }
          `}</style>

          {/* Modal Dialog (Screen Only) */}
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4 print:hidden">
            <div className="w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
              <div className="shrink-0 px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
                    <FileSpreadsheet className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-bold text-slate-900 truncate">
                      Residence Roster &amp; Outstanding Balances
                    </h3>
                    <p className="text-xs text-slate-500">
                      Download Excel / CSV or print A4 student list with May 2025+ balances
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRosterModal(false)}
                  className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 cursor-pointer shrink-0"
                  aria-label="Close residence roster modal"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
                {/* Residence Selector */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Residence
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        'Apartment Desa Jati 2',
                        'Nilai Square',
                        'All Residences',
                      ] as RosterResidenceOption[]
                    ).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        onClick={() => setRosterResidence(opt)}
                        className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors cursor-pointer ${
                          rosterResidence === opt
                            ? 'bg-blue-900 text-white border-blue-900'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Resident Scope */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Resident Scope
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRosterScope('Active Only')}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors cursor-pointer ${
                        rosterScope === 'Active Only'
                          ? 'bg-blue-50 text-blue-950 border-blue-800'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      Active Residents Only
                    </button>
                    <button
                      type="button"
                      onClick={() => setRosterScope('All Residents')}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors cursor-pointer ${
                        rosterScope === 'All Residents'
                          ? 'bg-blue-50 text-blue-950 border-blue-800'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      All Residents (Active + Checked-Out)
                    </button>
                  </div>
                </div>

                {/* Output Format */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    Output Format
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setRosterFormat('xlsx')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                        rosterFormat === 'xlsx'
                          ? 'bg-emerald-50 text-emerald-950 border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Excel (.xlsx)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRosterFormat('csv')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                        rosterFormat === 'csv'
                          ? 'bg-emerald-50 text-emerald-950 border-emerald-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>CSV (.csv)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRosterFormat('print')}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                        rosterFormat === 'print'
                          ? 'bg-blue-50 text-blue-950 border-blue-800'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Print / Save as PDF (A4)</span>
                    </button>
                  </div>
                </div>

                {/* A4 Page Orientation */}
                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-slate-700">
                    A4 Page Orientation{' '}
                    <span className="font-normal text-slate-500">
                      (for Print / PDF &amp; Excel print setup)
                    </span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setRosterOrientation('landscape')}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors cursor-pointer ${
                        rosterOrientation === 'landscape'
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div>A4 Landscape</div>
                      <div
                        className={`text-[11px] font-normal mt-0.5 ${
                          rosterOrientation === 'landscape'
                            ? 'text-slate-300'
                            : 'text-slate-500'
                        }`}
                      >
                        Recommended for 12-column roster
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRosterOrientation('portrait')}
                      className={`px-3 py-2 text-xs font-semibold rounded-lg border text-left transition-colors cursor-pointer ${
                        rosterOrientation === 'portrait'
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      <div>A4 Portrait</div>
                      <div
                        className={`text-[11px] font-normal mt-0.5 ${
                          rosterOrientation === 'portrait'
                            ? 'text-slate-300'
                            : 'text-slate-500'
                        }`}
                      >
                        Compact column layout, fit-to-width
                      </div>
                    </button>
                  </div>
                </div>

                {/* Live Selection Summary */}
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-700">
                      Export Preview Summary
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono">
                      Sorted by Unit/Bed ID → Full Name
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 pt-1 tabular-nums">
                    <div className="bg-white rounded-md border border-slate-200 px-2.5 py-2">
                      <div className="text-[11px] text-slate-500">Residents</div>
                      <div className="text-sm font-bold text-slate-900">
                        {rosterDataset.totals.count}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {rosterDataset.totals.activeCount} active
                        {rosterScope === 'All Residents'
                          ? ` · ${rosterDataset.totals.checkedOutCount} out`
                          : ''}
                      </div>
                    </div>
                    <div className="bg-white rounded-md border border-slate-200 px-2.5 py-2">
                      <div className="text-[11px] text-slate-500">With Arrears</div>
                      <div className="text-sm font-bold text-amber-800">
                        {rosterDataset.totals.defaulterCount}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {rosterDataset.totals.count - rosterDataset.totals.defaulterCount}{' '}
                        settled
                      </div>
                    </div>
                    <div className="bg-white rounded-md border border-slate-200 px-2.5 py-2">
                      <div className="text-[11px] text-slate-500">Total Outstanding</div>
                      <div className="text-sm font-bold text-red-700">
                        RM {formatMoney2(rosterDataset.totals.outstandingBalance)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        May 2025 onward
                      </div>
                    </div>
                  </div>
                  {rosterFormat !== 'print' && (
                    <p className="text-[11px] text-slate-500 font-mono truncate">
                      File: GIS_Hostel_Roster_{rosterDataset.residenceSlug}_
                      {rosterDataset.generatedDateISO}.
                      {rosterFormat === 'xlsx' ? 'xlsx' : 'csv'}
                    </p>
                  )}
                </div>

                {rosterError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {rosterError}
                  </div>
                )}
              </div>

              <div className="shrink-0 px-5 py-3.5 border-t border-slate-200 bg-slate-50/70 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={rosterExporting}
                  onClick={() => setShowRosterModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={rosterExporting || rosterDataset.rows.length === 0}
                  onClick={handleExecuteRosterExport}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  {rosterFormat === 'print' ? (
                    <>
                      <Printer className="w-3.5 h-3.5" />
                      <span>
                        Print / Save PDF (A4{' '}
                        {rosterOrientation === 'landscape'
                          ? 'Landscape'
                          : 'Portrait'}
                        )
                      </span>
                    </>
                  ) : rosterFormat === 'csv' ? (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      <span>Download CSV (.csv)</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {rosterExporting
                          ? 'Generating Excel...'
                          : 'Download Excel (.xlsx)'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Dedicated A4 Fit-to-Page Printable Roster Sheet (Print Only, Zero Signature Blocks) */}
          <div className="hidden print:block w-full bg-white text-slate-900">
            <div className="border-b-2 border-slate-900 pb-2 mb-2.5 flex items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-sm font-bold text-slate-900 uppercase tracking-tight">
                  Global Institute of Studies (GIS) Nilai — Student Residence Roster
                </h1>
                <p className="text-[10px] font-semibold text-slate-700 mt-0.5">
                  Residence: {rosterDataset.residenceLabel} · Scope:{' '}
                  {rosterDataset.scopeLabel} · Billing Period: May 2025 Onward
                </p>
              </div>
              <div className="text-right text-[10px] text-slate-700 tabular-nums shrink-0">
                <div>
                  <strong>Generated:</strong> {rosterDataset.generatedDateISO}
                </div>
                <div>
                  <strong>Residents:</strong> {rosterDataset.totals.count} (
                  {rosterDataset.totals.defaulterCount} owing) ·{' '}
                  <strong>Total Outstanding:</strong> RM{' '}
                  {formatMoney2(rosterDataset.totals.outstandingBalance)}
                </div>
              </div>
            </div>

            <table className="gis-roster-print-table border border-slate-400">
              <colgroup>
                {rosterOrientation === 'portrait' ? (
                  <>
                    <col className="w-[3%]" />
                    <col className="w-[14%]" />
                    <col className="w-[9%]" />
                    <col className="w-[10%]" />
                    <col className="w-[9%]" />
                    <col className="w-[8%]" />
                    <col className="w-[6%]" />
                    <col className="w-[7%]" />
                    <col className="w-[7%]" />
                    <col className="w-[7%]" />
                    <col className="w-[8%]" />
                    <col className="w-[12%]" />
                  </>
                ) : (
                  <>
                    <col className="w-[3%]" />
                    <col className="w-[15%]" />
                    <col className="w-[8%]" />
                    <col className="w-[9%]" />
                    <col className="w-[10%]" />
                    <col className="w-[8%]" />
                    <col className="w-[6%]" />
                    <col className="w-[7%]" />
                    <col className="w-[7%]" />
                    <col className="w-[8%]" />
                    <col className="w-[8%]" />
                    <col className="w-[11%]" />
                  </>
                )}
              </colgroup>
              <thead>
                <tr className="bg-slate-900 text-white">
                  <th className="border border-slate-500 text-center font-semibold">
                    No.
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    Full Name
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    Student ID
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    IC / Passport
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    Residence
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    Unit / Bed ID
                  </th>
                  <th className="border border-slate-500 text-center font-semibold">
                    Status
                  </th>
                  <th className="border border-slate-500 text-right font-semibold">
                    Monthly Rate (RM)
                  </th>
                  <th className="border border-slate-500 text-right font-semibold">
                    Total Billed (RM)
                  </th>
                  <th className="border border-slate-500 text-right font-semibold">
                    Total Paid &amp; Waived (RM)
                  </th>
                  <th className="border border-slate-500 text-right font-semibold">
                    Outstanding Balance (RM)
                  </th>
                  <th className="border border-slate-500 text-left font-semibold">
                    Unpaid Months
                  </th>
                </tr>
              </thead>
              <tbody>
                {rosterDataset.rows.map((row, idx) => (
                  <tr
                    key={`${row.studentId}-${row.no}`}
                    className={idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}
                  >
                    <td className="border border-slate-300 text-center tabular-nums">
                      {row.no}
                    </td>
                    <td className="border border-slate-300 font-medium text-slate-900">
                      {row.fullName}
                    </td>
                    <td className="border border-slate-300 font-mono">
                      {row.studentId}
                    </td>
                    <td className="border border-slate-300 font-mono">
                      {row.icOrPassport}
                    </td>
                    <td className="border border-slate-300">{row.residence}</td>
                    <td className="border border-slate-300 font-mono">
                      {row.unitBedId}
                    </td>
                    <td className="border border-slate-300 text-center">
                      {row.status}
                    </td>
                    <td className="border border-slate-300 text-right tabular-nums">
                      {formatMoney2(row.monthlyRate)}
                    </td>
                    <td className="border border-slate-300 text-right tabular-nums">
                      {formatMoney2(row.totalBilled)}
                    </td>
                    <td className="border border-slate-300 text-right tabular-nums">
                      {formatMoney2(row.totalPaidAndWaived)}
                    </td>
                    <td
                      className={`border border-slate-300 text-right tabular-nums font-semibold ${
                        row.outstandingBalance > 0.009
                          ? 'text-red-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {formatMoney2(row.outstandingBalance)}
                    </td>
                    <td
                      className={`border border-slate-300 ${
                        row.unpaidMonths === 'None (Settled)'
                          ? 'text-emerald-700'
                          : 'text-slate-800'
                      }`}
                    >
                      {row.unpaidMonths}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-200 font-bold text-slate-900">
                  <td
                    colSpan={7}
                    className="border border-slate-400 text-right uppercase"
                  >
                    Total ({rosterDataset.totals.count} Resident
                    {rosterDataset.totals.count === 1 ? '' : 's'})
                  </td>
                  <td className="border border-slate-400 text-right tabular-nums">
                    {formatMoney2(rosterDataset.totals.monthlyRate)}
                  </td>
                  <td className="border border-slate-400 text-right tabular-nums">
                    {formatMoney2(rosterDataset.totals.totalBilled)}
                  </td>
                  <td className="border border-slate-400 text-right tabular-nums">
                    {formatMoney2(rosterDataset.totals.totalPaidAndWaived)}
                  </td>
                  <td
                    className={`border border-slate-400 text-right tabular-nums ${
                      rosterDataset.totals.outstandingBalance > 0.009
                        ? 'text-red-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatMoney2(rosterDataset.totals.outstandingBalance)}
                  </td>
                  <td className="border border-slate-400 text-left">
                    {rosterDataset.totals.defaulterCount} Owing /{' '}
                    {rosterDataset.totals.count -
                      rosterDataset.totals.defaulterCount}{' '}
                    Settled
                  </td>
                </tr>
              </tfoot>
            </table>

            <p className="mt-2 text-[9px] text-slate-500">
              GIS Nilai Hostel Management System · Operational Residence Roster
              (Sorted by Unit / Bed ID, then Full Name · Figures in RM, May 2025
              onward).
            </p>
          </div>
        </>
      )}
    </div>
  );
}
