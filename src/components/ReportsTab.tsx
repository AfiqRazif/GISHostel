import { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  Building2,
  Calendar,
  Download,
  FileSpreadsheet,
  FileText,
  Printer,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import {
  calculateFirstMonthDefaults,
  calculateResidentBilling,
  CHECK_OUT_REASONS,
  CheckOutReason,
  clampReportMonthIndices,
  DATE_REGEX,
  DepositDisposition,
  enumerateMonthsISO,
  formatRM,
  getCheckOutReasonBadgeStyle,
  getCheckOutReasonShortLabel,
  getLocationPrefix,
  getRentRefundWaivedAmount,
  getRoomCommissionMonth,
  resolveCheckOutReason,
  resolveOccupantType,
  getTodayISO,
  HOSTEL_LOCATIONS,
  HOSTEL_OPERATION_START_MONTH,
  HostelLocation,
  isCashPaymentType,
  isRoomDecommissioned,
  isSettledPaymentStatus,
  MONTH_REGEX,
  MonthlyLedgerRow,
  Payment,
  ResidentHostelLocation,
  Room,
  sanitizeIdSegment,
  StaffRole,
  Student,
  StudentStatus,
  UpfrontFeeStatus,
} from '../types/hostel';
import {
  computeUnitCapacities,
  getStudentMonthlyLedger,
  normalizeRoomIdKey,
  summarizeUnpaidMonths,
} from '../lib/hostelService';

interface ReportsTabProps {
  rooms: Room[];
  students: Student[];
  payments: Payment[];
  staffRole: StaffRole;
  staffName: string;
  staffEmail: string;
  loading: boolean;
}

type ReportSubView = 'collection' | 'defaulters' | 'upfrontFees';
type ManagementSummaryScope = 'cumulative' | 'yearly';
type MonthRangeKey = 'FULL' | 'H1' | 'H2';
type DefaulterStatusFilter = 'All' | 'Active' | 'Checked-Out';
type UpfrontFeeFilterMode =
  | 'all'
  | 'pending'
  | 'settled'
  | 'forfeited'
  | 'refunded';
type SeverityTier = 'Critical' | 'High' | 'Moderate';

const SHORT_TITLE_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const MONTH_LABELS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

interface MonthCellData {
  tenantCount: number;
  expected: number;
  actual: number;
  optimal: number;
  availableBeds: number;
}

interface UnitSummaryRow {
  unitKey: string;
  unitCode: string;
  location: HostelLocation;
  block: string;
  unitNo: string;
  bedLabels: string[];
  totalBeds: number;
  hasConfiguredBeds: boolean;
  hasVaryingRates: boolean;
  standardMonthlyRate: number;
  optimalMonthlyRent: number;
  months: MonthCellData[]; // length 12
  periodOptimalPotential: number;
  periodExpected: number;
  periodActual: number;
  periodOutstanding: number;
  isArchived?: boolean;
  isConsolidatedLegacy?: boolean;
  isUnitBlockedOff?: boolean;
  blockedOffBeds?: number;
  legacySourceCount?: number;
}

interface SectionTotals {
  totalBeds: number;
  activeMonthCount: number;
  avgOccupancyPct: number;
  optimalMonthlyRent: number;
  optimalPeriodPotential: number;
  monthlyOptimal: number[];
  monthlyAvailableBeds: number[];
  monthlyExpected: number[];
  monthlyActual: number[];
  monthlyTenants: number[];
  totalExpected: number;
  totalActual: number;
  totalOutstanding: number;
}

interface DefaulterRow {
  rank: number;
  student: Student;
  severity: SeverityTier;
  monthsOverdue: number;
  currentOrLastUnit: string;
  hostelLocation: ResidentHostelLocation;
  monthlyRate: number;
  totalExpected: number;
  totalPaid: number;
  lastPaymentDate: string | null;
  unpaidMonthsSpan: string;
  unpaidMonthsBreakdown: string;
  outstandingBalance: number;
  monthlyLedger: MonthlyLedgerRow[];
}

function roundMoney(val: number): number {
  return Math.round((val || 0) * 100) / 100;
}

function formatMonthShortYear(ym: string): string {
  if (!MONTH_REGEX.test(ym)) return ym;
  const year = ym.slice(0, 4);
  const mIdx = Number.parseInt(ym.slice(5, 7), 10) - 1;
  const mLabel = SHORT_TITLE_MONTHS[mIdx] || ym.slice(5, 7);
  return `${mLabel} ${year}`;
}

function formatCompactMoney(val: number): string {
  const num = typeof val === 'number' && !Number.isNaN(val) ? val : 0;
  return num.toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function computeSectionTotals(
  rows: UnitSummaryRow[],
  monthIndices: number[]
): SectionTotals {
  const slotCount = rows.reduce(
    (max, r) => Math.max(max, r.months.length),
    12
  );
  const monthlyExpected = Array.from({ length: slotCount }, () => 0);
  const monthlyActual = Array.from({ length: slotCount }, () => 0);
  const monthlyTenants = Array.from({ length: slotCount }, () => 0);
  const monthlyOptimal = Array.from({ length: slotCount }, () => 0);
  const monthlyAvailableBeds = Array.from({ length: slotCount }, () => 0);

  let totalBeds = 0;
  let optimalMonthlyRent = 0;
  let optimalPeriodPotential = 0;
  let totalExpected = 0;
  let totalActual = 0;
  let totalOccupiedBedMonths = 0;
  let totalAvailableBedMonths = 0;

  for (const row of rows) {
    totalBeds += row.totalBeds;
    optimalMonthlyRent += row.optimalMonthlyRent;
    optimalPeriodPotential += row.periodOptimalPotential;
    totalExpected += row.periodExpected;
    totalActual += row.periodActual;
    for (const idx of monthIndices) {
      monthlyExpected[idx] += row.months[idx].expected;
      monthlyActual[idx] += row.months[idx].actual;
      monthlyTenants[idx] += row.months[idx].tenantCount;
      monthlyOptimal[idx] += row.months[idx].optimal;
      monthlyAvailableBeds[idx] += row.months[idx].availableBeds;
      totalOccupiedBedMonths += row.months[idx].tenantCount;
      totalAvailableBedMonths += row.months[idx].availableBeds;
    }
  }

  const avgOccupancyPct =
    totalAvailableBedMonths > 0
      ? Math.round((totalOccupiedBedMonths / totalAvailableBedMonths) * 1000) / 10
      : 0;

  return {
    totalBeds,
    activeMonthCount: monthIndices.length,
    avgOccupancyPct,
    optimalMonthlyRent: roundMoney(optimalMonthlyRent),
    optimalPeriodPotential: roundMoney(optimalPeriodPotential),
    monthlyOptimal: monthlyOptimal.map(roundMoney),
    monthlyAvailableBeds,
    monthlyExpected: monthlyExpected.map(roundMoney),
    monthlyActual: monthlyActual.map(roundMoney),
    monthlyTenants,
    totalExpected: roundMoney(totalExpected),
    totalActual: roundMoney(totalActual),
    totalOutstanding: roundMoney(totalExpected - totalActual),
  };
}

const JATI_PAST_REGEX = /^jati\s*\(past\)/i;
const JATI_PAST_UNIT_KEY = 'Apartment Desa Jati 2::__JATI_PAST__';

function isJatiPastIdentifier(value: string | null | undefined): boolean {
  return JATI_PAST_REGEX.test((value || '').trim());
}

function isJatiPastRoom(room: Room): boolean {
  return (
    isJatiPastIdentifier(room.roomId) ||
    isJatiPastIdentifier(room.unitNo) ||
    isJatiPastIdentifier(room.block)
  );
}

function parseUnitPrefixFromRoomId(roomId: string): {
  location: HostelLocation;
  block: string;
  unitNo: string;
  unitCode: string;
} | null {
  const clean = roomId.trim().toUpperCase();
  if (!clean) return null;
  const parts = clean.split('-');
  if (parts.length < 3) return null;
  if (parts[0] === 'DJ2') {
    return {
      location: 'Apartment Desa Jati 2',
      block: parts[1],
      unitNo: parts[2],
      unitCode: `DJ2-${parts[1]}-${parts[2]}`,
    };
  }
  if (parts[0] === 'NSQ') {
    return {
      location: 'Nilai Square',
      block: parts[1],
      unitNo: parts[2],
      unitCode: `NSQ-${parts[1]}-${parts[2]}`,
    };
  }
  return null;
}

interface BuildHostelCollectionParams {
  rooms: Room[];
  students: Student[];
  payments: Payment[];
  targetMonths: string[];
  activeMonthIndices: number[];
  effectiveOperationStartMonth: string;
  effectiveAsOfDate: string;
  disallowFutureYear?: boolean;
}

function buildHostelCollectionMetrics({
  rooms,
  students,
  payments,
  targetMonths,
  activeMonthIndices,
  effectiveOperationStartMonth,
  effectiveAsOfDate,
  disallowFutureYear = false,
}: BuildHostelCollectionParams): {
  allUnitRows: UnitSummaryRow[];
  unallocatedActualTotal: number;
} {
  const monthCount = targetMonths.length;
  const targetMonthIndexMap = new Map<string, number>(
    targetMonths.map((ym, idx) => [ym, idx])
  );
  const activeMonthIndexSet = new Set(activeMonthIndices);

  interface UnitAccumulator {
    unitKey: string;
    unitCode: string;
    location: HostelLocation;
    block: string;
    unitNo: string;
    bedLabels: string[];
    totalBeds: number;
    configuredBedsCount: number;
    optimalMonthlyRent: number;
    standardMonthlyRate: number;
    observedRates: Set<number>;
    legacySourceUnits: Set<string>;
    tenantBedsByMonth: Array<Map<string, number>>;
    expectedByMonth: number[];
    actualByMonth: number[];
    optimalByMonth: number[];
    availableBedsByMonth: number[];
    stayRecordCount: number;
    paymentRecordCount: number;
    isArchived: boolean;
    isConsolidatedLegacy: boolean;
    isUnitBlockedOff: boolean;
    blockedOffBeds: number;
  }

  const unitsByKey = new Map<string, UnitAccumulator>();
  const roomIdToUnitKey = new Map<string, string>();
  const unitCodeToUnitKey = new Map<string, string>();

  const makeUnitKey = (
    location: HostelLocation,
    block: string,
    unitNo: string
  ) =>
    `${location}::${sanitizeIdSegment(block) || 'X'}::${sanitizeIdSegment(unitNo) || '00'}`;

  const applyRoomCapacityToAccumulator = (
    acc: UnitAccumulator,
    room: Pick<Room, 'monthlyRate' | 'availableFrom' | 'createdAt'>,
    countBed = true
  ) => {
    const commMonth = getRoomCommissionMonth(
      room,
      effectiveOperationStartMonth
    );
    for (let mIdx = 0; mIdx < monthCount; mIdx += 1) {
      const ym = targetMonths[mIdx];
      if (ym >= effectiveOperationStartMonth && ym >= commMonth) {
        acc.optimalByMonth[mIdx] += room.monthlyRate || 0;
        if (countBed) {
          acc.availableBedsByMonth[mIdx] += 1;
        }
      }
    }
  };

  const ensureJatiPastAccumulator = (): UnitAccumulator => {
    let existing = unitsByKey.get(JATI_PAST_UNIT_KEY);
    if (!existing) {
      existing = {
        unitKey: JATI_PAST_UNIT_KEY,
        unitCode: 'Jati (Past)',
        location: 'Apartment Desa Jati 2',
        block: 'Legacy',
        unitNo: 'Jati (Past)',
        bedLabels: [],
        totalBeds: 0,
        configuredBedsCount: 0,
        optimalMonthlyRent: 0,
        standardMonthlyRate: 0,
        observedRates: new Set<number>(),
        legacySourceUnits: new Set<string>(),
        tenantBedsByMonth: Array.from(
          { length: monthCount },
          () => new Map<string, number>()
        ),
        expectedByMonth: Array.from({ length: monthCount }, () => 0),
        actualByMonth: Array.from({ length: monthCount }, () => 0),
        optimalByMonth: Array.from({ length: monthCount }, () => 0),
        availableBedsByMonth: Array.from({ length: monthCount }, () => 0),
        stayRecordCount: 0,
        paymentRecordCount: 0,
        isArchived: true,
        isConsolidatedLegacy: true,
        isUnitBlockedOff: false,
        blockedOffBeds: 0,
      };
      unitsByKey.set(JATI_PAST_UNIT_KEY, existing);
    }
    return existing;
  };

  const roomsByUnit = new Map<string, Room[]>();
  for (const r of rooms) {
    if (isJatiPastRoom(r)) {
      const legacyAcc = ensureJatiPastAccumulator();
      if (isRoomDecommissioned(r)) {
        legacyAcc.blockedOffBeds += 1;
      } else {
        legacyAcc.configuredBedsCount += 1;
        legacyAcc.totalBeds += 1;
        legacyAcc.optimalMonthlyRent = roundMoney(
          legacyAcc.optimalMonthlyRent + (r.monthlyRate || 0)
        );
        applyRoomCapacityToAccumulator(legacyAcc, r, true);
      }
      if (typeof r.monthlyRate === 'number' && r.monthlyRate >= 0) {
        legacyAcc.observedRates.add(roundMoney(r.monthlyRate));
      }
      legacyAcc.bedLabels.push(r.bedSlot);
      legacyAcc.legacySourceUnits.add(r.roomId || r.unitNo || 'Jati (Past)');
      const normJatiRoomId = normalizeRoomIdKey(r.roomId);
      if (normJatiRoomId) {
        roomIdToUnitKey.set(normJatiRoomId, JATI_PAST_UNIT_KEY);
      }
      continue;
    }
    const uKey = makeUnitKey(r.location, r.block, r.unitNo);
    const list = roomsByUnit.get(uKey) || [];
    list.push(r);
    roomsByUnit.set(uKey, list);
  }

  for (const [uKey, unitRooms] of roomsByUnit.entries()) {
    const sortedBeds = [...unitRooms].sort((a, b) =>
      a.bedSlot.localeCompare(b.bedSlot, undefined, { numeric: true })
    );
    const activeCapacityBeds = sortedBeds.filter(
      (b) => !isRoomDecommissioned(b)
    );
    const blockedOffBedsCount = sortedBeds.length - activeCapacityBeds.length;
    const isUnitBlockedOff =
      sortedBeds.length > 0 && activeCapacityBeds.length === 0;
    const sample = sortedBeds[0];
    const prefix = getLocationPrefix(sample.location);
    const blk = sanitizeIdSegment(sample.block) || 'X';
    const uNo = sanitizeIdSegment(sample.unitNo) || '00';
    const defaultUnitCode = `${prefix}-${blk}-${uNo}`;
    const unitCode =
      sortedBeds.length === 1 &&
      !sortedBeds[0].roomId.toUpperCase().startsWith(`${defaultUnitCode}-`)
        ? sortedBeds[0].roomId
        : defaultUnitCode;
    const totalBeds = activeCapacityBeds.length;
    const optimalMonthlyRent = roundMoney(
      activeCapacityBeds.reduce((sum, bed) => sum + (bed.monthlyRate || 0), 0)
    );
    const standardMonthlyRate =
      activeCapacityBeds.length > 0
        ? roundMoney(optimalMonthlyRent / activeCapacityBeds.length)
        : sortedBeds.length > 0
          ? roundMoney(
              sortedBeds.reduce((sum, bed) => sum + (bed.monthlyRate || 0), 0) /
                sortedBeds.length
            )
          : 0;
    const rateSourceBeds =
      activeCapacityBeds.length > 0 ? activeCapacityBeds : sortedBeds;
    const observedRates = new Set<number>(
      rateSourceBeds.map((b) => roundMoney(b.monthlyRate || 0))
    );

    const unitAcc: UnitAccumulator = {
      unitKey: uKey,
      unitCode,
      location: sample.location,
      block: sample.block,
      unitNo: sample.unitNo,
      bedLabels: sortedBeds.map((b) => b.bedSlot),
      totalBeds,
      configuredBedsCount: activeCapacityBeds.length,
      optimalMonthlyRent,
      standardMonthlyRate,
      observedRates,
      legacySourceUnits: new Set<string>(),
      tenantBedsByMonth: Array.from(
        { length: monthCount },
        () => new Map<string, number>()
      ),
      expectedByMonth: Array.from({ length: monthCount }, () => 0),
      actualByMonth: Array.from({ length: monthCount }, () => 0),
      optimalByMonth: Array.from({ length: monthCount }, () => 0),
      availableBedsByMonth: Array.from({ length: monthCount }, () => 0),
      stayRecordCount: 0,
      paymentRecordCount: 0,
      isArchived: false,
      isConsolidatedLegacy: false,
      isUnitBlockedOff,
      blockedOffBeds: blockedOffBedsCount,
    };
    for (const bed of activeCapacityBeds) {
      applyRoomCapacityToAccumulator(unitAcc, bed, true);
    }

    unitsByKey.set(uKey, unitAcc);
    unitCodeToUnitKey.set(defaultUnitCode.toUpperCase(), uKey);
    unitCodeToUnitKey.set(unitCode.toUpperCase(), uKey);
    for (const bed of sortedBeds) {
      const normBedId = normalizeRoomIdKey(bed.roomId);
      if (normBedId) {
        roomIdToUnitKey.set(normBedId, uKey);
      }
    }
  }

  const resolveOrCreateUnitKey = (
    rawRoomId: string,
    fallbackLocation?: ResidentHostelLocation,
    fallbackRate?: number
  ): string | null => {
    const cleanRoomId = (rawRoomId || '').trim();
    const normalizedRoomId = normalizeRoomIdKey(cleanRoomId);
    if (!normalizedRoomId) return null;

    if (isJatiPastIdentifier(normalizedRoomId)) {
      const legacyAcc = ensureJatiPastAccumulator();
      legacyAcc.legacySourceUnits.add(cleanRoomId);
      if (typeof fallbackRate === 'number' && fallbackRate > 0) {
        legacyAcc.observedRates.add(roundMoney(fallbackRate));
      }
      roomIdToUnitKey.set(normalizedRoomId, JATI_PAST_UNIT_KEY);
      return JATI_PAST_UNIT_KEY;
    }

    const exact = roomIdToUnitKey.get(normalizedRoomId);
    if (exact) return exact;

    const parsed = parseUnitPrefixFromRoomId(normalizedRoomId);
    if (parsed) {
      const matchedCode = unitCodeToUnitKey.get(parsed.unitCode.toUpperCase());
      if (matchedCode) {
        roomIdToUnitKey.set(normalizedRoomId, matchedCode);
        return matchedCode;
      }
      const newKey = makeUnitKey(parsed.location, parsed.block, parsed.unitNo);
      if (!unitsByKey.has(newKey)) {
        const rate = roundMoney(fallbackRate || 0);
        const acc: UnitAccumulator = {
          unitKey: newKey,
          unitCode: parsed.unitCode,
          location: parsed.location,
          block: parsed.block,
          unitNo: parsed.unitNo,
          bedLabels: [cleanRoomId],
          totalBeds: 1,
          configuredBedsCount: 1,
          optimalMonthlyRent: rate,
          standardMonthlyRate: rate,
          observedRates: new Set<number>([rate]),
          legacySourceUnits: new Set<string>(),
          tenantBedsByMonth: Array.from(
            { length: monthCount },
            () => new Map<string, number>()
          ),
          expectedByMonth: Array.from({ length: monthCount }, () => 0),
          actualByMonth: Array.from({ length: monthCount }, () => 0),
          optimalByMonth: Array.from({ length: monthCount }, () => 0),
          availableBedsByMonth: Array.from({ length: monthCount }, () => 0),
          stayRecordCount: 0,
          paymentRecordCount: 0,
          isArchived: true,
          isConsolidatedLegacy: false,
          isUnitBlockedOff: false,
          blockedOffBeds: 0,
        };
        applyRoomCapacityToAccumulator(acc, { monthlyRate: rate }, true);
        unitsByKey.set(newKey, acc);
        unitCodeToUnitKey.set(parsed.unitCode.toUpperCase(), newKey);
      }
      roomIdToUnitKey.set(normalizedRoomId, newKey);
      return newKey;
    }

    if (fallbackLocation && fallbackLocation !== 'Unassigned') {
      const newKey = `${fallbackLocation}::ARCHIVED::${normalizedRoomId}`;
      if (!unitsByKey.has(newKey)) {
        const rate = roundMoney(fallbackRate || 0);
        const acc: UnitAccumulator = {
          unitKey: newKey,
          unitCode: cleanRoomId,
          location: fallbackLocation,
          block: '-',
          unitNo: cleanRoomId,
          bedLabels: [cleanRoomId],
          totalBeds: 1,
          configuredBedsCount: 1,
          optimalMonthlyRent: rate,
          standardMonthlyRate: rate,
          observedRates: new Set<number>([rate]),
          legacySourceUnits: new Set<string>(),
          tenantBedsByMonth: Array.from(
            { length: monthCount },
            () => new Map<string, number>()
          ),
          expectedByMonth: Array.from({ length: monthCount }, () => 0),
          actualByMonth: Array.from({ length: monthCount }, () => 0),
          optimalByMonth: Array.from({ length: monthCount }, () => 0),
          availableBedsByMonth: Array.from({ length: monthCount }, () => 0),
          stayRecordCount: 0,
          paymentRecordCount: 0,
          isArchived: true,
          isConsolidatedLegacy: false,
          isUnitBlockedOff: false,
          blockedOffBeds: 0,
        };
        applyRoomCapacityToAccumulator(acc, { monthlyRate: rate }, true);
        unitsByKey.set(newKey, acc);
      }
      roomIdToUnitKey.set(normalizedRoomId, newKey);
      return newKey;
    }

    return null;
  };

  const studentMonthUnitMap = new Map<string, string>();
  const studentById = new Map(students.map((s) => [s.studentId, s]));

  // 1. Allocate expected rent and tenant counts from stayHistory segments (clamped >= operation start)
  for (const student of students) {
    const billing = calculateResidentBilling(
      student,
      payments,
      effectiveAsOfDate
    );

    for (const sb of billing.segments) {
      const seg = sb.segment;
      if (
        !DATE_REGEX.test(seg.startDate) ||
        seg.startDate > effectiveAsOfDate ||
        disallowFutureYear
      ) {
        continue;
      }

      const activePeriodMonths = sb.billedMonths.filter(
        (ym) =>
          targetMonthIndexMap.has(ym) && ym >= effectiveOperationStartMonth
      );
      if (activePeriodMonths.length === 0) {
        continue;
      }

      const targetUnitKey = resolveOrCreateUnitKey(
        seg.roomId || student.assignedRoomId,
        seg.hostelLocation !== 'Unassigned'
          ? seg.hostelLocation
          : student.hostelLocation,
        seg.standardRoomRate
      );
      if (!targetUnitKey) continue;
      const unitAcc = unitsByKey.get(targetUnitKey);
      if (!unitAcc) continue;

      const segStartYM = seg.startDate.slice(0, 7);
      const segFirstCharge =
        typeof seg.firstMonthCharge === 'number'
          ? roundMoney(Math.max(0, seg.firstMonthCharge))
          : calculateFirstMonthDefaults(seg.startDate, seg.effectiveMonthlyFee)
              .firstMonthCharge;

      for (const ym of activePeriodMonths) {
        const mIdx = targetMonthIndexMap.get(ym);
        if (mIdx === undefined) continue;

        const monthExpected =
          ym === segStartYM ? segFirstCharge : seg.effectiveMonthlyFee;
        const segBeds =
          seg.occupancyMode === 'Unassigned'
            ? 0
            : Math.max(1, Math.floor(Number(seg.bedsOccupied) || 1));
        const prevBeds =
          unitAcc.tenantBedsByMonth[mIdx].get(student.studentId) ?? 0;
        unitAcc.tenantBedsByMonth[mIdx].set(
          student.studentId,
          Math.max(prevBeds, segBeds)
        );
        unitAcc.expectedByMonth[mIdx] += monthExpected;
        if (activeMonthIndexSet.has(mIdx)) {
          unitAcc.stayRecordCount += 1;
        }
        studentMonthUnitMap.set(`${student.studentId}::${ym}`, targetUnitKey);
      }
    }
  }

  // 2. Allocate actual Monthly Rent payments and Rent Refunds (+ Leniency Waivers) in targetMonths (>= operation start)
  let unallocatedActualTotal = 0;
  for (const p of payments) {
    const isRentPayment =
      p.status === 'Paid' && p.paymentType === 'Monthly Rent';
    const isRentRefund =
      isSettledPaymentStatus(p.status) && p.paymentType === 'Rent Refund';

    if (
      (!isRentPayment && !isRentRefund) ||
      !p.billingMonth ||
      !targetMonthIndexMap.has(p.billingMonth) ||
      p.billingMonth < effectiveOperationStartMonth
    ) {
      continue;
    }
    const mIdx = targetMonthIndexMap.get(p.billingMonth);
    if (mIdx === undefined) continue;

    const student = studentById.get(p.studentId);
    let unitKey: string | null =
      studentMonthUnitMap.get(`${p.studentId}::${p.billingMonth}`) || null;

    if (!unitKey) {
      unitKey = resolveOrCreateUnitKey(
        p.roomId || student?.assignedRoomId || '',
        p.hostelLocation !== 'Unassigned'
          ? p.hostelLocation
          : student?.hostelLocation
      );
    }

    if (isRentPayment) {
      const payAmt = p.amount || 0;
      if (unitKey && unitsByKey.has(unitKey)) {
        const targetUnit = unitsByKey.get(unitKey)!;
        targetUnit.actualByMonth[mIdx] += payAmt;
        if (activeMonthIndexSet.has(mIdx) && Math.abs(payAmt) > 0.0001) {
          targetUnit.paymentRecordCount += 1;
        }
      } else {
        unallocatedActualTotal += payAmt;
      }
    } else if (isRentRefund) {
      const refundAmt = p.amount || 0;
      const waivedAmt = getRentRefundWaivedAmount(p);
      if (unitKey && unitsByKey.has(unitKey)) {
        const targetUnit = unitsByKey.get(unitKey)!;
        targetUnit.actualByMonth[mIdx] -= refundAmt;
        if (waivedAmt > 0) {
          targetUnit.expectedByMonth[mIdx] -= waivedAmt;
        }
        if (
          activeMonthIndexSet.has(mIdx) &&
          (Math.abs(refundAmt) > 0.0001 || waivedAmt > 0.0001)
        ) {
          targetUnit.paymentRecordCount += 1;
        }
      } else {
        unallocatedActualTotal -= refundAmt;
      }
    }
  }

  // 3. Convert accumulators into sorted UnitSummaryRow objects
  const allUnitRows: UnitSummaryRow[] = Array.from(unitsByKey.values())
    .filter((acc) => {
      if (
        !acc.isArchived &&
        !acc.isConsolidatedLegacy &&
        !acc.isUnitBlockedOff
      ) {
        return true;
      }
      const periodTenants = activeMonthIndices.reduce(
        (sum, idx) =>
          sum +
          Array.from(acc.tenantBedsByMonth[idx]?.values() || []).reduce(
            (s, beds) => s + beds,
            0
          ),
        0
      );
      const periodExpectedAbs = activeMonthIndices.reduce(
        (sum, idx) =>
          sum + Math.max(0, roundMoney(acc.expectedByMonth[idx] || 0)),
        0
      );
      const periodActualAbs = activeMonthIndices.reduce(
        (sum, idx) =>
          sum + Math.max(0, roundMoney(acc.actualByMonth[idx] || 0)),
        0
      );
      return (
        periodTenants > 0 ||
        acc.stayRecordCount > 0 ||
        acc.paymentRecordCount > 0 ||
        periodExpectedAbs > 0.009 ||
        periodActualAbs > 0.009
      );
    })
    .map((acc) => {
      const months: MonthCellData[] = Array.from(
        { length: monthCount },
        (_, idx) => ({
          tenantCount: Array.from(acc.tenantBedsByMonth[idx].values()).reduce(
            (sum, beds) => sum + beds,
            0
          ),
          expected: Math.max(0, roundMoney(acc.expectedByMonth[idx])),
          actual: Math.max(0, roundMoney(acc.actualByMonth[idx])),
          optimal: Math.max(0, roundMoney(acc.optimalByMonth[idx])),
          availableBeds: Math.max(0, acc.availableBedsByMonth[idx]),
        })
      );
      const periodOptimalPotential = roundMoney(
        activeMonthIndices.reduce(
          (sum, idx) => sum + (months[idx]?.optimal || 0),
          0
        )
      );
      const periodExpected = roundMoney(
        activeMonthIndices.reduce(
          (sum, idx) => sum + (months[idx]?.expected || 0),
          0
        )
      );
      const periodActual = roundMoney(
        activeMonthIndices.reduce(
          (sum, idx) => sum + (months[idx]?.actual || 0),
          0
        )
      );

      const hasConfiguredBeds =
        !acc.isConsolidatedLegacy || acc.configuredBedsCount > 0;
      const rateList = Array.from(acc.observedRates).filter((r) => r >= 0);
      const hasVaryingRates =
        acc.isConsolidatedLegacy && rateList.length > 1;
      const resolvedStandardRate =
        acc.configuredBedsCount > 0
          ? roundMoney(acc.optimalMonthlyRent / acc.configuredBedsCount)
          : rateList.length > 0
            ? roundMoney(
                rateList.reduce((sum, r) => sum + r, 0) / rateList.length
              )
            : acc.standardMonthlyRate;

      return {
        unitKey: acc.unitKey,
        unitCode: acc.unitCode,
        location: acc.location,
        block: acc.block,
        unitNo: acc.unitNo,
        bedLabels: acc.bedLabels,
        totalBeds: acc.totalBeds,
        hasConfiguredBeds,
        hasVaryingRates,
        standardMonthlyRate: resolvedStandardRate,
        optimalMonthlyRent: acc.optimalMonthlyRent,
        months,
        periodOptimalPotential,
        periodExpected,
        periodActual,
        periodOutstanding: roundMoney(periodExpected - periodActual),
        isArchived: acc.isArchived,
        isConsolidatedLegacy: acc.isConsolidatedLegacy,
        isUnitBlockedOff: acc.isUnitBlockedOff,
        blockedOffBeds: acc.blockedOffBeds,
        legacySourceCount: acc.legacySourceUnits.size,
      };
    })
    .sort((a, b) => {
      if (a.location !== b.location) {
        return a.location.localeCompare(b.location);
      }
      if (Boolean(a.isConsolidatedLegacy) !== Boolean(b.isConsolidatedLegacy)) {
        return a.isConsolidatedLegacy ? 1 : -1;
      }
      const blkCmp = a.block.localeCompare(b.block, undefined, { numeric: true });
      if (blkCmp !== 0) return blkCmp;
      const unitCmp = a.unitNo.localeCompare(b.unitNo, undefined, {
        numeric: true,
      });
      if (unitCmp !== 0) return unitCmp;
      return a.unitCode.localeCompare(b.unitCode, undefined, { numeric: true });
    });

  return {
    allUnitRows,
    unallocatedActualTotal: roundMoney(unallocatedActualTotal),
  };
}

export function ReportsTab({
  rooms,
  students,
  payments,
  staffRole,
  staffName,
  staffEmail,
  loading,
}: ReportsTabProps) {
  const todayISO = getTodayISO();
  const currentYear = Number.parseInt(todayISO.slice(0, 4), 10) || 2026;

  const [subView, setSubView] = useState<ReportSubView>('collection');
  const [managementSummaryScope, setManagementSummaryScope] =
    useState<ManagementSummaryScope>('cumulative');
  const [printMode, setPrintMode] = useState<'standard' | 'managementBrief'>(
    'standard'
  );

  useEffect(() => {
    const handleAfterPrint = () => {
      setPrintMode('standard');
    };
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, []);

  // Sub-View 1 filters
  const [selectedYear, setSelectedYear] = useState<number>(currentYear);
  const [collectionLocation, setCollectionLocation] = useState<
    'All' | HostelLocation
  >('All');
  const [monthRange, setMonthRange] = useState<MonthRangeKey>('FULL');
  const [operationStartMonth, setOperationStartMonth] = useState<string>(
    HOSTEL_OPERATION_START_MONTH
  );

  // Sub-View 2 filters
  const [defaulterLocation, setDefaulterLocation] = useState<
    'All' | HostelLocation
  >('All');
  const [defaulterStatus, setDefaulterStatus] =
    useState<DefaulterStatusFilter>('All');
  const [defaulterCheckOutReason, setDefaulterCheckOutReason] = useState<
    'All' | CheckOutReason
  >('All');
  const [defaulterSeverity, setDefaulterSeverity] = useState<
    'All' | SeverityTier
  >('All');

  // Sub-View 3 filters (Deposit & Registration Fee Summary)
  const [upfrontLocation, setUpfrontLocation] = useState<
    'All' | ResidentHostelLocation
  >('All');
  const [upfrontStatus, setUpfrontStatus] = useState<'All' | StudentStatus>(
    'All'
  );
  const [upfrontFeeFilter, setUpfrontFeeFilter] =
    useState<UpfrontFeeFilterMode>('all');

  const effectiveOperationStartMonth = MONTH_REGEX.test(operationStartMonth)
    ? operationStartMonth
    : HOSTEL_OPERATION_START_MONTH;
  const operationStartYear =
    Number.parseInt(effectiveOperationStartMonth.slice(0, 4), 10) || 2025;

  const availableYears = useMemo(() => {
    const yearSet = new Set<number>([
      Math.max(operationStartYear, currentYear - 1),
      Math.max(operationStartYear, currentYear),
      Math.max(operationStartYear, currentYear + 1),
      operationStartYear,
    ]);
    const extractYear = (d: string | null | undefined) => {
      if (!d || d.length < 4) return;
      const y = Number.parseInt(d.slice(0, 4), 10);
      if (!Number.isNaN(y) && y >= operationStartYear && y <= 2035) {
        yearSet.add(y);
      }
    };
    for (const s of students) {
      extractYear(s.checkInDate);
      extractYear(s.checkOutDate);
      if (Array.isArray(s.stayHistory)) {
        for (const seg of s.stayHistory) {
          extractYear(seg.startDate);
          extractYear(seg.endDate);
        }
      }
    }
    for (const p of payments) {
      extractYear(p.billingMonth);
      extractYear(p.paymentDate);
    }
    return Array.from(yearSet)
      .filter((y) => y >= operationStartYear)
      .sort((a, b) => b - a);
  }, [students, payments, currentYear, operationStartYear]);

  const effectiveSelectedYear = Math.max(selectedYear, operationStartYear);

  const rawMonthIndices = useMemo(() => {
    if (monthRange === 'H1') return [0, 1, 2, 3, 4, 5];
    if (monthRange === 'H2') return [6, 7, 8, 9, 10, 11];
    return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  }, [monthRange]);

  const visibleMonthIndices = useMemo(
    () =>
      clampReportMonthIndices(
        effectiveSelectedYear,
        rawMonthIndices,
        effectiveOperationStartMonth
      ),
    [effectiveSelectedYear, rawMonthIndices, effectiveOperationStartMonth]
  );

  const operatingPeriodInfo = useMemo(() => {
    const shortTitleMonths = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const excludedPreOperationCount =
      rawMonthIndices.length - visibleMonthIndices.length;

    if (visibleMonthIndices.length === 0) {
      return {
        excludedPreOperationCount,
        shortRangeLabel: 'PRE-OP',
        operatingPeriodText: `Pre-Operation Period (${effectiveSelectedYear} · 0 Months; Starts ${effectiveOperationStartMonth})`,
      };
    }

    const firstIdx = visibleMonthIndices[0];
    const lastIdx = visibleMonthIndices[visibleMonthIndices.length - 1];
    const firstTitle = `${shortTitleMonths[firstIdx]} ${effectiveSelectedYear}`;
    const lastTitle = `${shortTitleMonths[lastIdx]} ${effectiveSelectedYear}`;
    const shortRangeLabel =
      firstIdx === lastIdx
        ? MONTH_LABELS[firstIdx]
        : `${MONTH_LABELS[firstIdx]}–${MONTH_LABELS[lastIdx]}`;

    return {
      excludedPreOperationCount,
      shortRangeLabel,
      operatingPeriodText: `Operating Period: ${firstTitle} – ${lastTitle} (${visibleMonthIndices.length} Month${visibleMonthIndices.length === 1 ? '' : 's'})`,
    };
  }, [
    effectiveSelectedYear,
    rawMonthIndices.length,
    visibleMonthIndices,
    effectiveOperationStartMonth,
  ]);

  const collectionReport = useMemo(() => {
    const effectiveAsOfDate =
      effectiveSelectedYear < currentYear
        ? `${effectiveSelectedYear}-12-31`
        : effectiveSelectedYear === currentYear
          ? todayISO
          : `${effectiveSelectedYear}-01-01`;

    const yearMonths = Array.from(
      { length: 12 },
      (_, mIdx) => `${effectiveSelectedYear}-${String(mIdx + 1).padStart(2, '0')}`
    );

    const { allUnitRows, unallocatedActualTotal } =
      buildHostelCollectionMetrics({
        rooms,
        students,
        payments,
        targetMonths: yearMonths,
        activeMonthIndices: visibleMonthIndices,
        effectiveOperationStartMonth,
        effectiveAsOfDate,
        disallowFutureYear: effectiveSelectedYear > currentYear,
      });

    const jatiRows =
      collectionLocation === 'All' ||
      collectionLocation === 'Apartment Desa Jati 2'
        ? allUnitRows.filter((u) => u.location === 'Apartment Desa Jati 2')
        : [];
    const nsqRows =
      collectionLocation === 'All' || collectionLocation === 'Nilai Square'
        ? allUnitRows.filter((u) => u.location === 'Nilai Square')
        : [];

    const visibleRows = [...jatiRows, ...nsqRows];
    const jatiTotals = computeSectionTotals(jatiRows, visibleMonthIndices);
    const nsqTotals = computeSectionTotals(nsqRows, visibleMonthIndices);
    const grandTotals = computeSectionTotals(visibleRows, visibleMonthIndices);

    const collectionRatePct =
      grandTotals.totalExpected > 0
        ? Math.round(
            (grandTotals.totalActual / grandTotals.totalExpected) * 1000
          ) / 10
        : 0;

    return {
      allUnitRows,
      jatiRows,
      nsqRows,
      jatiTotals,
      nsqTotals,
      grandTotals,
      collectionRatePct,
      unallocatedActualTotal,
    };
  }, [
    rooms,
    students,
    payments,
    effectiveSelectedYear,
    currentYear,
    todayISO,
    collectionLocation,
    visibleMonthIndices,
    effectiveOperationStartMonth,
  ]);

  // Sub-View 2: Student Outstanding Defaulters
  const allDefaulters = useMemo(() => {
    const list: Omit<DefaulterRow, 'rank'>[] = [];

    for (const student of students) {
      const billing = calculateResidentBilling(student, payments);
      if (billing.outstandingBalance <= 0.009) continue;

      const settledPayments = payments
        .filter(
          (p) =>
            p.studentId === student.studentId &&
            isSettledPaymentStatus(p.status) &&
            isCashPaymentType(p.paymentType)
        )
        .sort((a, b) => (b.paymentDate || '').localeCompare(a.paymentDate || ''));

      const lastPaymentDate = settledPayments[0]?.paymentDate || null;

      const lastSeg =
        billing.segments.length > 0
          ? billing.segments[billing.segments.length - 1].segment
          : null;
      const currentOrLastUnit =
        (student.assignedRoomId || '').trim() ||
        (lastSeg?.roomId || '').trim() ||
        'Room Unassigned';

      const monthlyRate = billing.effectiveMonthlyFee;
      const monthsOverdue =
        monthlyRate > 0
          ? Math.round((billing.outstandingBalance / monthlyRate) * 10) / 10
          : Math.max(1, billing.monthsBilled);

      let severity: SeverityTier = 'Moderate';
      if (billing.outstandingBalance >= 1000 || monthsOverdue >= 4) {
        severity = 'Critical';
      } else if (billing.outstandingBalance >= 500 || monthsOverdue >= 2) {
        severity = 'High';
      }

      const monthlyLedger = getStudentMonthlyLedger(student, payments);
      const unpaidSummary = summarizeUnpaidMonths(
        monthlyLedger,
        billing.outstandingBalance
      );

      list.push({
        student,
        severity,
        monthsOverdue,
        currentOrLastUnit,
        hostelLocation: student.hostelLocation || 'Unassigned',
        monthlyRate,
        totalExpected: billing.totalExpectedRent,
        totalPaid: billing.totalRentCredited,
        lastPaymentDate,
        unpaidMonthsSpan: unpaidSummary.spanLabel,
        unpaidMonthsBreakdown: unpaidSummary.compactBreakdown,
        outstandingBalance: billing.outstandingBalance,
        monthlyLedger,
      });
    }

    return list.sort((a, b) => {
      const balDiff = b.outstandingBalance - a.outstandingBalance;
      if (Math.abs(balDiff) > 0.005) return balDiff;
      return a.student.fullName.localeCompare(b.student.fullName);
    });
  }, [students, payments]);

  const filteredDefaulters = useMemo(() => {
    return allDefaulters
      .filter((row) =>
        defaulterLocation === 'All'
          ? true
          : row.hostelLocation === defaulterLocation
      )
      .filter((row) => {
        if (defaulterStatus === 'All') return true;
        return row.student.status === defaulterStatus;
      })
      .filter((row) => {
        if (
          defaulterStatus !== 'Active' &&
          defaulterCheckOutReason !== 'All'
        ) {
          return (
            row.student.status === 'Checked-Out' &&
            (resolveCheckOutReason(row.student.checkOutReason) || 'Other') ===
              defaulterCheckOutReason
          );
        }
        return true;
      })
      .filter((row) =>
        defaulterSeverity === 'All' ? true : row.severity === defaulterSeverity
      )
      .map((row, idx) => ({
        ...row,
        rank: idx + 1,
      }));
  }, [
    allDefaulters,
    defaulterLocation,
    defaulterStatus,
    defaulterCheckOutReason,
    defaulterSeverity,
  ]);

  const defaulterFilterSummaryText = useMemo(() => {
    const locLabel =
      defaulterLocation === 'All'
        ? 'All Locations'
        : defaulterLocation === 'Nilai Square'
          ? 'Nilai Square (NSQ)'
          : defaulterLocation;
    const statusLabel =
      defaulterStatus === 'All'
        ? 'All Defaulters'
        : defaulterStatus === 'Active'
          ? 'Active Residents Only'
          : 'Checked-Out Only';
    const parts = [locLabel, statusLabel];
    if (defaulterStatus !== 'Active') {
      const reasonMeta = CHECK_OUT_REASONS.find(
        (r) => r.value === defaulterCheckOutReason
      );
      parts.push(
        defaulterCheckOutReason === 'All'
          ? 'Check-Out Reason: All Reasons'
          : `Check-Out Reason: ${reasonMeta?.shortLabel || defaulterCheckOutReason}`
      );
    }
    if (defaulterSeverity !== 'All') {
      parts.push(`Severity: ${defaulterSeverity}`);
    }
    return parts.join(' · ');
  }, [
    defaulterLocation,
    defaulterStatus,
    defaulterCheckOutReason,
    defaulterSeverity,
  ]);

  const defaulterStats = useMemo(() => {
    let criticalCount = 0;
    let highCount = 0;
    let moderateCount = 0;
    let totalRecoverableArrears = 0;

    for (const row of filteredDefaulters) {
      if (row.severity === 'Critical') criticalCount += 1;
      else if (row.severity === 'High') highCount += 1;
      else moderateCount += 1;
      totalRecoverableArrears += row.outstandingBalance;
    }

    return {
      totalCount: filteredDefaulters.length,
      criticalCount,
      highCount,
      moderateCount,
      totalRecoverableArrears: roundMoney(totalRecoverableArrears),
    };
  }, [filteredDefaulters]);

  const defaulterBreakdown = useMemo(() => {
    const calcSharePct = (amount: number, total: number): number =>
      total > 0.009 ? Math.round((amount / total) * 1000) / 10 : 0;

    let activeCount = 0;
    let activeArrears = 0;
    let miaCount = 0;
    let miaArrears = 0;
    let quitCount = 0;
    let quitArrears = 0;
    let endedCount = 0;
    let endedArrears = 0;
    let movingOutCount = 0;
    let movingOutArrears = 0;
    let otherCount = 0;
    let otherArrears = 0;
    let suspendedCount = 0;
    let suspendedArrears = 0;

    for (const row of filteredDefaulters) {
      const bal = row.outstandingBalance;
      if (row.student.status === 'Active') {
        activeCount += 1;
        activeArrears += bal;
      } else if (row.student.status === 'Checked-Out') {
        const reason = resolveCheckOutReason(row.student.checkOutReason);
        if (reason === 'MIA') {
          miaCount += 1;
          miaArrears += bal;
        } else if (reason === 'Quit Studies') {
          quitCount += 1;
          quitArrears += bal;
        } else if (reason === 'Ended Studies') {
          endedCount += 1;
          endedArrears += bal;
        } else if (reason === 'Active - Moving Out') {
          movingOutCount += 1;
          movingOutArrears += bal;
        } else {
          otherCount += 1;
          otherArrears += bal;
        }
      } else {
        suspendedCount += 1;
        suspendedArrears += bal;
      }
    }

    const grandTotal = roundMoney(defaulterStats.totalRecoverableArrears);
    const checkedOutCount =
      miaCount + quitCount + endedCount + movingOutCount + otherCount;
    const checkedOutArrears = roundMoney(
      miaArrears + quitArrears + endedArrears + movingOutArrears + otherArrears
    );

    const makeBucket = (
      key: string,
      label: string,
      count: number,
      rawArrears: number,
      tone: 'emerald' | 'red' | 'orange' | 'slate' | 'blue' | 'amber'
    ) => {
      const arrears = roundMoney(rawArrears);
      return {
        key,
        label,
        count,
        arrears,
        sharePct: calcSharePct(arrears, grandTotal),
        tone,
      };
    };

    const activeRow = makeBucket(
      'active',
      'Active Residents (In Hostel)',
      activeCount,
      activeArrears,
      'emerald'
    );

    const checkedOutRows = [
      makeBucket(
        'co-mia',
        'MIA (Missing in Action)',
        miaCount,
        miaArrears,
        'red'
      ),
      makeBucket(
        'co-quit',
        'Quit Studies',
        quitCount,
        quitArrears,
        'orange'
      ),
      makeBucket(
        'co-ended',
        'Ended Studies',
        endedCount,
        endedArrears,
        'slate'
      ),
      makeBucket(
        'co-moving',
        'Active — Moving Out',
        movingOutCount,
        movingOutArrears,
        'blue'
      ),
      makeBucket(
        'co-other',
        'Other / Unspecified',
        otherCount,
        otherArrears,
        'amber'
      ),
    ];

    const checkedOutSubtotal = makeBucket(
      'co-subtotal',
      'Checked-Out Residents (Subtotal)',
      checkedOutCount,
      checkedOutArrears,
      'slate'
    );

    const suspendedRow = makeBucket(
      'suspended',
      'Suspended Residents',
      suspendedCount,
      suspendedArrears,
      'red'
    );

    return {
      activeRow,
      checkedOutRows,
      checkedOutSubtotal,
      suspendedRow,
      grandTotalCount: defaulterStats.totalCount,
      grandTotalArrears: grandTotal,
      grandTotalSharePct: grandTotal > 0.009 ? 100 : 0,
    };
  }, [filteredDefaulters, defaulterStats.totalCount, defaulterStats.totalRecoverableArrears]);

  // Sub-View 3: Deposit & Hostel Registration Fee Summary
  const upfrontFeeReport = useMemo(() => {
    const allRows = students.map((student) => {
      const billing = calculateResidentBilling(student, payments);
      const lastSeg =
        billing.segments.length > 0
          ? billing.segments[billing.segments.length - 1].segment
          : null;
      const unitCode =
        (student.assignedRoomId || '').trim() ||
        (lastSeg?.roomId || '').trim() ||
        'Unassigned';
      const hostelLocation: ResidentHostelLocation =
        student.hostelLocation || 'Unassigned';
      const occupantType = resolveOccupantType(student);
      const totalUpfrontPending = roundMoney(
        billing.depositPending + billing.registrationFeePending
      );

      return {
        student,
        unitCode,
        hostelLocation,
        occupantType,
        expectedDeposit: billing.expectedDeposit,
        depositPaid: billing.depositPaid,
        depositPending: billing.depositPending,
        depositStatus: billing.depositStatus,
        depositDisposition: billing.depositDisposition as DepositDisposition,
        depositDispositionDate: billing.depositDispositionDate,
        depositDispositionNotes: billing.depositDispositionNotes,
        expectedRegFee: billing.expectedRegistrationFee,
        regFeePaid: billing.registrationFeePaid,
        regFeePending: billing.registrationFeePending,
        regFeeStatus: billing.registrationFeeStatus,
        totalUpfrontPending,
        hasPending: billing.hasPendingUpfrontFee,
        upfrontFeeNotes: billing.upfrontFeeNotes,
      };
    });

    const allPendingCount = allRows.filter((r) => r.hasPending).length;

    const filteredRows = allRows
      .filter((r) =>
        upfrontLocation === 'All' ? true : r.hostelLocation === upfrontLocation
      )
      .filter((r) =>
        upfrontStatus === 'All' ? true : r.student.status === upfrontStatus
      )
      .filter((r) => {
        if (upfrontFeeFilter === 'pending') return r.hasPending;
        if (upfrontFeeFilter === 'settled') return !r.hasPending;
        if (upfrontFeeFilter === 'forfeited') {
          return r.depositDisposition === 'Forfeited';
        }
        if (upfrontFeeFilter === 'refunded') {
          return r.depositDisposition === 'Refunded';
        }
        return true;
      })
      .sort((a, b) => {
        const pendingDiff = b.totalUpfrontPending - a.totalUpfrontPending;
        if (Math.abs(pendingDiff) > 0.005) return pendingDiff;
        return a.student.fullName.localeCompare(b.student.fullName);
      });

    let totalExpectedDeposit = 0;
    let totalDepositPaid = 0;
    let totalDepositPending = 0;
    let totalDepositHeld = 0;
    let totalDepositForfeited = 0;
    let totalDepositRefunded = 0;
    let totalExpectedRegFee = 0;
    let totalRegFeePaid = 0;
    let totalRegFeePending = 0;
    let pendingResidentsCount = 0;

    for (const r of filteredRows) {
      totalExpectedDeposit += r.expectedDeposit;
      totalDepositPaid += r.depositPaid;
      totalDepositPending += r.depositPending;
      if (r.depositDisposition === 'Forfeited') {
        totalDepositForfeited += r.depositPaid;
      } else if (r.depositDisposition === 'Refunded') {
        totalDepositRefunded += r.depositPaid;
      } else {
        totalDepositHeld += r.depositPaid;
      }
      totalExpectedRegFee += r.expectedRegFee;
      totalRegFeePaid += r.regFeePaid;
      totalRegFeePending += r.regFeePending;
      if (r.hasPending) pendingResidentsCount += 1;
    }

    const cleanRegFeePaid = roundMoney(totalRegFeePaid);
    const cleanDepositForfeited = roundMoney(totalDepositForfeited);
    const forfeitedDepositRows = filteredRows.filter(
      (r) => r.depositDisposition === 'Forfeited' && r.depositPaid > 0.009
    );
    const refundedDepositRows = filteredRows.filter(
      (r) => r.depositDisposition === 'Refunded' && r.depositPaid > 0.009
    );
    const pendingClearanceAndBalanceRows = filteredRows
      .filter(
        (r) =>
          (r.student.status === 'Checked-Out' &&
            r.depositPaid > 0.009 &&
            r.depositDisposition === 'Held') ||
          r.hasPending
      )
      .sort((a, b) => {
        const aHeldReview =
          a.student.status === 'Checked-Out' &&
          a.depositPaid > 0.009 &&
          a.depositDisposition === 'Held'
            ? 1
            : 0;
        const bHeldReview =
          b.student.status === 'Checked-Out' &&
          b.depositPaid > 0.009 &&
          b.depositDisposition === 'Held'
            ? 1
            : 0;
        if (aHeldReview !== bHeldReview) return bHeldReview - aHeldReview;
        const balDiff = b.totalUpfrontPending - a.totalUpfrontPending;
        if (Math.abs(balDiff) > 0.005) return balDiff;
        return a.student.fullName.localeCompare(b.student.fullName);
      });

    const checkedOutHeldClearanceCount = pendingClearanceAndBalanceRows.filter(
      (r) =>
        r.student.status === 'Checked-Out' &&
        r.depositPaid > 0.009 &&
        r.depositDisposition === 'Held'
    ).length;
    const checkedOutHeldClearanceRM = roundMoney(
      pendingClearanceAndBalanceRows
        .filter(
          (r) =>
            r.student.status === 'Checked-Out' &&
            r.depositPaid > 0.009 &&
            r.depositDisposition === 'Held'
        )
        .reduce((sum, r) => sum + r.depositPaid, 0)
    );

    return {
      allPendingCount,
      rows: filteredRows,
      forfeitedDepositRows,
      refundedDepositRows,
      pendingClearanceAndBalanceRows,
      totals: {
        residentCount: filteredRows.length,
        pendingResidentsCount,
        checkedOutHeldClearanceCount,
        checkedOutHeldClearanceRM,
        totalExpectedDeposit: roundMoney(totalExpectedDeposit),
        totalDepositPaid: roundMoney(totalDepositPaid),
        totalDepositPending: roundMoney(totalDepositPending),
        totalDepositHeld: roundMoney(totalDepositHeld),
        totalDepositForfeited: cleanDepositForfeited,
        totalDepositRefunded: roundMoney(totalDepositRefunded),
        totalExpectedRegFee: roundMoney(totalExpectedRegFee),
        totalRegFeePaid: cleanRegFeePaid,
        totalRegFeePending: roundMoney(totalRegFeePending),
        totalCombinedPending: roundMoney(
          totalDepositPending + totalRegFeePending
        ),
        totalNonRefundableGisFunds: roundMoney(
          cleanRegFeePaid + cleanDepositForfeited
        ),
      },
    };
  }, [students, payments, upfrontLocation, upfrontStatus, upfrontFeeFilter]);

  const activeManagementLocation: 'All' | ResidentHostelLocation =
    subView === 'collection'
      ? collectionLocation
      : subView === 'defaulters'
        ? defaulterLocation
        : upfrontLocation;

  const managementSummary = useMemo(() => {
    const locationLabel =
      activeManagementLocation === 'All'
        ? 'All Locations (Desa Jati 2 & Nilai Square)'
        : activeManagementLocation === 'Nilai Square'
          ? 'Nilai Square (NSQ)'
          : activeManagementLocation;
    const locationSlug =
      activeManagementLocation === 'All'
        ? 'All_Locations'
        : activeManagementLocation === 'Apartment Desa Jati 2'
          ? 'Desa_Jati_2'
          : activeManagementLocation === 'Nilai Square'
            ? 'Nilai_Square'
            : 'Unassigned';

    const isCumulative = managementSummaryScope === 'cumulative';
    const currentYM = todayISO.slice(0, 7);

    const scopeMonths = isCumulative
      ? enumerateMonthsISO(effectiveOperationStartMonth, currentYM)
      : clampReportMonthIndices(
          effectiveSelectedYear,
          [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
          effectiveOperationStartMonth
        ).map(
          (mIdx) => `${effectiveSelectedYear}-${String(mIdx + 1).padStart(2, '0')}`
        );

    const startMonthShortLabel = formatMonthShortYear(
      effectiveOperationStartMonth
    );

    let activeOperatingMonthsText = '';
    let reportingScopeText = '';

    if (isCumulative) {
      if (scopeMonths.length === 0) {
        activeOperatingMonthsText = `0 Months (Starts ${startMonthShortLabel})`;
        reportingScopeText = `Overall Cumulative (Pre-Operation; Starts ${startMonthShortLabel})`;
      } else {
        const firstLabel = formatMonthShortYear(scopeMonths[0]);
        const lastLabel = formatMonthShortYear(
          scopeMonths[scopeMonths.length - 1]
        );
        activeOperatingMonthsText = `${scopeMonths.length} Month${scopeMonths.length === 1 ? '' : 's'} (${firstLabel} – ${lastLabel})`;
        reportingScopeText = `Overall Cumulative (${firstLabel} – ${lastLabel})`;
      }
    } else if (scopeMonths.length === 0) {
      activeOperatingMonthsText = `0 Months (${effectiveSelectedYear} Pre-Operation)`;
      reportingScopeText = `Calendar Year ${effectiveSelectedYear} (Pre-Operation, 0 Months)`;
    } else {
      const firstIdx = Number.parseInt(scopeMonths[0].slice(5, 7), 10) - 1;
      const lastIdx =
        Number.parseInt(scopeMonths[scopeMonths.length - 1].slice(5, 7), 10) -
        1;
      const firstM = SHORT_TITLE_MONTHS[firstIdx] || '';
      const lastM = SHORT_TITLE_MONTHS[lastIdx] || '';
      activeOperatingMonthsText =
        scopeMonths.length === 1
          ? `1 Month (${firstM} ${effectiveSelectedYear})`
          : `${scopeMonths.length} Months (${firstM} – ${lastM} ${effectiveSelectedYear})`;
      reportingScopeText =
        scopeMonths.length === 1
          ? `Calendar Year ${effectiveSelectedYear} (${firstM} ${effectiveSelectedYear}, 1 Month)`
          : `Calendar Year ${effectiveSelectedYear} (${firstM} – ${lastM} ${effectiveSelectedYear}, ${scopeMonths.length} Months)`;
    }

    const scopeSlug = isCumulative
      ? 'Cumulative'
      : `Year_${effectiveSelectedYear}`;

    const scopedRooms =
      activeManagementLocation === 'All'
        ? rooms
        : activeManagementLocation === 'Unassigned'
          ? []
          : rooms.filter((r) => r.location === activeManagementLocation);
    const scopedStudents = students.filter((s) =>
      activeManagementLocation === 'All'
        ? true
        : (s.hostelLocation || 'Unassigned') === activeManagementLocation
    );

    const activeScopedRooms = scopedRooms.filter(
      (r) => !isRoomDecommissioned(r)
    );
    const unitCaps = Array.from(
      computeUnitCapacities(activeScopedRooms, scopedStudents).values()
    );
    const totalBeds = activeScopedRooms.length;
    const activeOccupiedBeds = activeScopedRooms.filter(
      (r) => r.status === 'Occupied'
    ).length;
    const blockedBeds = activeScopedRooms.filter(
      (r) => r.status === 'Reserved / Blocked'
    ).length;
    const occupiedBedsFromUnits = unitCaps.reduce(
      (sum, u) => sum + u.occupiedBeds,
      0
    );
    const occupiedBeds = Math.min(
      totalBeds,
      Math.max(occupiedBedsFromUnits, activeOccupiedBeds + blockedBeds)
    );
    const occupancyPct =
      totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 1000) / 10 : 0;

    // Section 1: Hostel Rental Collection & Occupancy Summary
    const scopeAsOfDate = isCumulative
      ? todayISO
      : effectiveSelectedYear < currentYear
        ? `${effectiveSelectedYear}-12-31`
        : effectiveSelectedYear === currentYear
          ? todayISO
          : `${effectiveSelectedYear}-01-01`;

    const scopeIndices = scopeMonths.map((_, idx) => idx);
    const { allUnitRows: scopeAllUnitRows } = buildHostelCollectionMetrics({
      rooms,
      students,
      payments,
      targetMonths: scopeMonths,
      activeMonthIndices: scopeIndices,
      effectiveOperationStartMonth,
      effectiveAsOfDate: scopeAsOfDate,
      disallowFutureYear: !isCumulative && effectiveSelectedYear > currentYear,
    });

    const scopedUnitRows =
      activeManagementLocation === 'All'
        ? scopeAllUnitRows
        : activeManagementLocation === 'Unassigned'
          ? []
          : scopeAllUnitRows.filter(
              (u) => u.location === activeManagementLocation
            );
    const scopedCollectionTotals = computeSectionTotals(
      scopedUnitRows,
      scopeIndices
    );

    const scopeMonthSet = new Set(scopeMonths);
    const studentLocationById = new Map(
      students.map((s) => [s.studentId, s.hostelLocation || 'Unassigned'])
    );
    const feeWaiversPeriod = roundMoney(
      payments
        .filter((p) => {
          if (
            p.paymentType !== 'Rebate / Fee Waiver' ||
            !isSettledPaymentStatus(p.status)
          ) {
            return false;
          }
          if (!scopeMonthSet.has(p.billingMonth)) {
            return false;
          }
          if (activeManagementLocation === 'All') {
            return true;
          }
          const loc =
            p.hostelLocation ||
            studentLocationById.get(p.studentId) ||
            'Unassigned';
          return loc === activeManagementLocation;
        })
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
    );

    const collectionEfficiencyPct =
      scopedCollectionTotals.totalExpected > 0
        ? Math.round(
            (scopedCollectionTotals.totalActual /
              scopedCollectionTotals.totalExpected) *
              1000
          ) / 10
        : 0;

    // Section 2: Arrears Summary (by Resident Status & Check-Out Reason)
    const calcSharePct = (amount: number, total: number): number =>
      total > 0.009 ? Math.round((amount / total) * 1000) / 10 : 0;

    let activeCount = 0;
    let activeArrears = 0;
    let miaCount = 0;
    let miaArrears = 0;
    let quitCount = 0;
    let quitArrears = 0;
    let endedCount = 0;
    let endedArrears = 0;
    let movingOutCount = 0;
    let movingOutArrears = 0;
    let otherCount = 0;
    let otherArrears = 0;
    let suspendedCount = 0;
    let suspendedArrears = 0;
    let scopedDefaulterCount = 0;

    for (const row of allDefaulters) {
      if (
        activeManagementLocation !== 'All' &&
        row.hostelLocation !== activeManagementLocation
      ) {
        continue;
      }

      const bal = roundMoney(
        row.monthlyLedger
          .filter(
            (m) =>
              !m.isAdvanceMonth &&
              m.month >= effectiveOperationStartMonth &&
              (isCumulative
                ? scopeMonths.length > 0 && m.month <= currentYM
                : scopeMonthSet.has(m.month))
          )
          .reduce((sum, m) => sum + (m.balance || 0), 0)
      );

      if (bal <= 0.009) continue;

      scopedDefaulterCount += 1;
      if (row.student.status === 'Active') {
        activeCount += 1;
        activeArrears += bal;
      } else if (row.student.status === 'Checked-Out') {
        const reason = resolveCheckOutReason(row.student.checkOutReason);
        if (reason === 'MIA') {
          miaCount += 1;
          miaArrears += bal;
        } else if (reason === 'Quit Studies') {
          quitCount += 1;
          quitArrears += bal;
        } else if (reason === 'Ended Studies') {
          endedCount += 1;
          endedArrears += bal;
        } else if (reason === 'Active - Moving Out') {
          movingOutCount += 1;
          movingOutArrears += bal;
        } else {
          otherCount += 1;
          otherArrears += bal;
        }
      } else {
        suspendedCount += 1;
        suspendedArrears += bal;
      }
    }

    const grandTotalArrears = roundMoney(
      activeArrears +
        miaArrears +
        quitArrears +
        endedArrears +
        movingOutArrears +
        otherArrears +
        suspendedArrears
    );
    const checkedOutCount =
      miaCount + quitCount + endedCount + movingOutCount + otherCount;
    const checkedOutArrears = roundMoney(
      miaArrears + quitArrears + endedArrears + movingOutArrears + otherArrears
    );

    const makeDefBucket = (
      key: string,
      label: string,
      count: number,
      raw: number
    ) => {
      const arrears = roundMoney(raw);
      return {
        key,
        label,
        count,
        arrears,
        sharePct: calcSharePct(arrears, grandTotalArrears),
      };
    };

    const defActiveRow = makeDefBucket(
      'active',
      'Active Residents (In Hostel)',
      activeCount,
      activeArrears
    );
    const defCheckedOutRows = [
      makeDefBucket('co-mia', 'MIA (Missing in Action)', miaCount, miaArrears),
      makeDefBucket('co-quit', 'Quit Studies', quitCount, quitArrears),
      makeDefBucket('co-ended', 'Ended Studies', endedCount, endedArrears),
      makeDefBucket(
        'co-moving',
        'Active — Moving Out',
        movingOutCount,
        movingOutArrears
      ),
      makeDefBucket('co-other', 'Other / Unspecified', otherCount, otherArrears),
    ];
    const defCheckedOutSubtotal = makeDefBucket(
      'co-subtotal',
      'Checked-Out Residents (Subtotal)',
      checkedOutCount,
      checkedOutArrears
    );
    const defSuspendedRow = makeDefBucket(
      'suspended',
      'Suspended Residents',
      suspendedCount,
      suspendedArrears
    );

    // Section 3: Security Deposits & Hostel Registration Fees Summary
    let totalDepositHeld = 0;
    let heldTotalCount = 0;
    let activeHeldCount = 0;
    let checkedOutHeldCount = 0;
    let suspendedHeldCount = 0;

    let totalDepositForfeited = 0;
    let forfeitedCount = 0;
    let totalDepositRefunded = 0;
    let refundedCount = 0;
    let totalDepositPending = 0;
    let pendingDepositCount = 0;

    let totalRegFeePaid = 0;
    let regFeePaidCount = 0;
    let totalRegFeePending = 0;
    let pendingRegFeeCount = 0;

    const getPaymentYM = (p: Payment): string => {
      if (DATE_REGEX.test(p.paymentDate)) return p.paymentDate.slice(0, 7);
      if (MONTH_REGEX.test(p.billingMonth)) return p.billingMonth;
      return '';
    };
    const isYMInSelectedYear = (ym: string): boolean =>
      MONTH_REGEX.test(ym) &&
      ym.startsWith(`${effectiveSelectedYear}-`) &&
      ym >= effectiveOperationStartMonth;

    for (const student of scopedStudents) {
      const billing = calculateResidentBilling(student, payments);
      const disp = billing.depositDisposition as DepositDisposition;

      if (isCumulative) {
        if (billing.depositPaid > 0.009) {
          if (disp === 'Forfeited') {
            totalDepositForfeited += billing.depositPaid;
            forfeitedCount += 1;
          } else if (disp === 'Refunded') {
            totalDepositRefunded += billing.depositPaid;
            refundedCount += 1;
          } else {
            totalDepositHeld += billing.depositPaid;
            heldTotalCount += 1;
            if (student.status === 'Checked-Out') {
              checkedOutHeldCount += 1;
            } else if (student.status === 'Active') {
              activeHeldCount += 1;
            } else {
              suspendedHeldCount += 1;
            }
          }
        }

        if (billing.depositPending > 0.009) {
          totalDepositPending += billing.depositPending;
          pendingDepositCount += 1;
        }

        if (billing.registrationFeePaid > 0.009) {
          totalRegFeePaid += billing.registrationFeePaid;
          regFeePaidCount += 1;
        }

        if (billing.registrationFeePending > 0.009) {
          totalRegFeePending += billing.registrationFeePending;
          pendingRegFeeCount += 1;
        }
      } else {
        const checkInYM = DATE_REGEX.test(student.checkInDate)
          ? student.checkInDate.slice(0, 7)
          : '';
        const studentDepositPayments = payments.filter(
          (p) => p.studentId === student.studentId && p.paymentType === 'Deposit'
        );
        const paidDepositPayments = studentDepositPayments.filter(
          (p) => p.status === 'Paid'
        );
        const depositPaidInYear =
          studentDepositPayments.length > 0
            ? roundMoney(
                paidDepositPayments
                  .filter((p) => isYMInSelectedYear(getPaymentYM(p)))
                  .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
              )
            : billing.depositPaid > 0.009 && isYMInSelectedYear(checkInYM)
              ? billing.depositPaid
              : 0;

        const latestDepositPayYM =
          paidDepositPayments.map(getPaymentYM).filter(Boolean).sort().pop() ||
          '';
        const dispYM = DATE_REGEX.test(billing.depositDispositionDate)
          ? billing.depositDispositionDate.slice(0, 7)
          : DATE_REGEX.test(student.checkOutDate || '')
            ? (student.checkOutDate || '').slice(0, 7)
            : latestDepositPayYM || checkInYM;

        if (
          disp === 'Forfeited' &&
          billing.depositPaid > 0.009 &&
          isYMInSelectedYear(dispYM)
        ) {
          totalDepositForfeited += billing.depositPaid;
          forfeitedCount += 1;
        } else if (
          disp === 'Refunded' &&
          billing.depositPaid > 0.009 &&
          isYMInSelectedYear(dispYM)
        ) {
          totalDepositRefunded += billing.depositPaid;
          refundedCount += 1;
        }

        const wasDisposedByYearEnd =
          (disp === 'Forfeited' || disp === 'Refunded') &&
          MONTH_REGEX.test(dispYM) &&
          dispYM <= `${effectiveSelectedYear}-12`;

        if (depositPaidInYear > 0.009 && !wasDisposedByYearEnd) {
          totalDepositHeld += depositPaidInYear;
          heldTotalCount += 1;
          if (student.status === 'Checked-Out') {
            checkedOutHeldCount += 1;
          } else if (student.status === 'Active') {
            activeHeldCount += 1;
          } else {
            suspendedHeldCount += 1;
          }
        }

        if (billing.depositPending > 0.009 && isYMInSelectedYear(checkInYM)) {
          totalDepositPending += billing.depositPending;
          pendingDepositCount += 1;
        }

        const studentRegPayments = payments.filter(
          (p) =>
            p.studentId === student.studentId &&
            p.paymentType === 'Registration Fee'
        );
        const regFeePaidInYear =
          studentRegPayments.length > 0
            ? roundMoney(
                studentRegPayments
                  .filter(
                    (p) =>
                      p.status === 'Paid' && isYMInSelectedYear(getPaymentYM(p))
                  )
                  .reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
              )
            : billing.registrationFeePaid > 0.009 &&
                isYMInSelectedYear(checkInYM)
              ? billing.registrationFeePaid
              : 0;

        if (regFeePaidInYear > 0.009) {
          totalRegFeePaid += regFeePaidInYear;
          regFeePaidCount += 1;
        }

        if (
          billing.registrationFeePending > 0.009 &&
          isYMInSelectedYear(checkInYM)
        ) {
          totalRegFeePending += billing.registrationFeePending;
          pendingRegFeeCount += 1;
        }
      }
    }

    const cleanDepositHeld = roundMoney(totalDepositHeld);
    const cleanDepositForfeited = roundMoney(totalDepositForfeited);
    const cleanDepositRefunded = roundMoney(totalDepositRefunded);
    const cleanDepositPending = roundMoney(totalDepositPending);
    const cleanRegFeePaid = roundMoney(totalRegFeePaid);
    const cleanRegFeePending = roundMoney(totalRegFeePending);
    const totalNonRefundableGisFunds = roundMoney(
      cleanDepositForfeited + cleanRegFeePaid
    );

    const heldDetailParts: string[] = [];
    heldDetailParts.push(
      `${activeHeldCount} active contract${activeHeldCount === 1 ? '' : 's'}`
    );
    heldDetailParts.push(
      `${checkedOutHeldCount} checked-out awaiting clearance`
    );
    if (suspendedHeldCount > 0) {
      heldDetailParts.push(`${suspendedHeldCount} suspended`);
    }

    const scopeShortTag = isCumulative
      ? 'Overall Cumulative'
      : `Year ${effectiveSelectedYear}`;

    return {
      scope: managementSummaryScope,
      isCumulative,
      scopeShortTag,
      scopeSlug,
      reportingScopeText,
      startMonthShortLabel,
      locationLabel,
      locationSlug,
      scopedResidentCount: scopedStudents.length,
      section1OperatingBasis: isCumulative
        ? `Cumulative operations (${effectiveOperationStartMonth} – ${currentYM})`
        : `Calendar year ${effectiveSelectedYear} (starts ${effectiveOperationStartMonth})`,
      section2Title: isCumulative
        ? 'Section 2: Cumulative Arrears Summary (by Resident Status & Check-Out Reason)'
        : `Section 2: ${effectiveSelectedYear} Arrears Summary (by Resident Status & Check-Out Reason)`,
      collection: {
        activeOperatingMonthsText,
        activeMonthCount: scopeMonths.length,
        occupiedBeds,
        totalBeds,
        occupancyPct,
        occupancyText: `${occupiedBeds} / ${totalBeds} Beds (${occupancyPct.toFixed(1)}%)`,
        optimalPotentialRent: scopedCollectionTotals.optimalPeriodPotential,
        expectedBilledRent: scopedCollectionTotals.totalExpected,
        actualRentCollected: scopedCollectionTotals.totalActual,
        feeWaiversGranted: feeWaiversPeriod,
        collectionEfficiencyPct,
      },
      arrears: {
        activeRow: defActiveRow,
        checkedOutRows: defCheckedOutRows,
        checkedOutSubtotal: defCheckedOutSubtotal,
        suspendedRow: defSuspendedRow,
        grandTotalCount: scopedDefaulterCount,
        grandTotalArrears,
        grandTotalSharePct: grandTotalArrears > 0.009 ? 100 : 0,
      },
      deposits: {
        totalDepositHeld: cleanDepositHeld,
        heldTotalCount,
        activeHeldCount,
        checkedOutHeldCount,
        heldBreakdownText: isCumulative
          ? `${heldTotalCount} held (${heldDetailParts.join(', ')})`
          : `${heldTotalCount} held from ${effectiveSelectedYear} (${heldDetailParts.join(', ')})`,
        totalDepositForfeited: cleanDepositForfeited,
        forfeitedCount,
        totalDepositRefunded: cleanDepositRefunded,
        refundedCount,
        totalDepositPending: cleanDepositPending,
        pendingDepositCount,
        totalRegFeePaid: cleanRegFeePaid,
        regFeePaidCount,
        totalRegFeePending: cleanRegFeePending,
        pendingRegFeeCount,
        totalNonRefundableGisFunds,
      },
    };
  }, [
    allDefaulters,
    rooms,
    students,
    payments,
    activeManagementLocation,
    managementSummaryScope,
    effectiveSelectedYear,
    effectiveOperationStartMonth,
    currentYear,
    todayISO,
  ]);

  const handleExportCollectionExcel = () => {
    const wb = XLSX.utils.book_new();

    // Sheet 1: Grand Totals Summary
    const summaryRows: Array<Record<string, string | number>> = [
      {
        Section: `GLOBAL INSTITUTE OF STUDIES (GIS) NILAI — ${effectiveSelectedYear} (${operatingPeriodInfo.shortRangeLabel})`,
        'Active Operating Months': visibleMonthIndices.length,
        'Total Beds (Optimal)': '',
        'Optimal Monthly Baseline (RM)': '',
        'Total Optimal Potential (RM)': '',
        'Total Expected Collection (RM)': '',
        'Total Actual Collection (RM)': '',
        'Total Outstanding / Variance (RM)': '',
        'Collection Rate (%)': '',
        'Avg. Occupancy (%)': '',
      },
      {
        Section: operatingPeriodInfo.operatingPeriodText,
        'Active Operating Months': visibleMonthIndices.length,
        'Total Beds (Optimal)': '',
        'Optimal Monthly Baseline (RM)': '',
        'Total Optimal Potential (RM)': '',
        'Total Expected Collection (RM)': '',
        'Total Actual Collection (RM)': '',
        'Total Outstanding / Variance (RM)': '',
        'Collection Rate (%)': '',
        'Avg. Occupancy (%)': '',
      },
    ];

    if (
      collectionLocation === 'All' ||
      collectionLocation === 'Apartment Desa Jati 2'
    ) {
      const jt = collectionReport.jatiTotals;
      const jtRate =
        jt.totalExpected > 0
          ? Math.round((jt.totalActual / jt.totalExpected) * 1000) / 10
          : 0;
      summaryRows.push({
        Section: 'HOSTEL JATI (Apartment Desa Jati 2)',
        'Active Operating Months': jt.activeMonthCount,
        'Total Beds (Optimal)': jt.totalBeds,
        'Optimal Monthly Baseline (RM)': jt.optimalMonthlyRent,
        'Total Optimal Potential (RM)': jt.optimalPeriodPotential,
        'Total Expected Collection (RM)': jt.totalExpected,
        'Total Actual Collection (RM)': jt.totalActual,
        'Total Outstanding / Variance (RM)': jt.totalOutstanding,
        'Collection Rate (%)': jtRate,
        'Avg. Occupancy (%)': jt.avgOccupancyPct,
      });
    }
    if (
      collectionLocation === 'All' ||
      collectionLocation === 'Nilai Square'
    ) {
      const nt = collectionReport.nsqTotals;
      const ntRate =
        nt.totalExpected > 0
          ? Math.round((nt.totalActual / nt.totalExpected) * 1000) / 10
          : 0;
      summaryRows.push({
        Section: 'HOSTEL NSQ (Nilai Square)',
        'Active Operating Months': nt.activeMonthCount,
        'Total Beds (Optimal)': nt.totalBeds,
        'Optimal Monthly Baseline (RM)': nt.optimalMonthlyRent,
        'Total Optimal Potential (RM)': nt.optimalPeriodPotential,
        'Total Expected Collection (RM)': nt.totalExpected,
        'Total Actual Collection (RM)': nt.totalActual,
        'Total Outstanding / Variance (RM)': nt.totalOutstanding,
        'Collection Rate (%)': ntRate,
        'Avg. Occupancy (%)': nt.avgOccupancyPct,
      });
    }

    const gt = collectionReport.grandTotals;
    summaryRows.push({
      Section: 'GRAND TOTALS SUMMARY',
      'Active Operating Months': gt.activeMonthCount,
      'Total Beds (Optimal)': gt.totalBeds,
      'Optimal Monthly Baseline (RM)': gt.optimalMonthlyRent,
      'Total Optimal Potential (RM)': gt.optimalPeriodPotential,
      'Total Expected Collection (RM)': gt.totalExpected,
      'Total Actual Collection (RM)': gt.totalActual,
      'Total Outstanding / Variance (RM)': gt.totalOutstanding,
      'Collection Rate (%)': collectionReport.collectionRatePct,
      'Avg. Occupancy (%)': gt.avgOccupancyPct,
    });

    const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
    summaryWs['!cols'] = [
      { wch: 48 },
      { wch: 22 },
      { wch: 20 },
      { wch: 26 },
      { wch: 26 },
      { wch: 28 },
      { wch: 26 },
      { wch: 28 },
      { wch: 18 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, summaryWs, 'Grand Totals Summary');

    const buildMatrixSheet = (
      rows: UnitSummaryRow[],
      totals: SectionTotals,
      sheetName: string
    ) => {
      const headers: string[] = [
        'Unit',
        'Beds (Optimal)',
        'Monthly Rent / Person (RM)',
        'Optimal Monthly Rent / Unit (RM)',
      ];
      for (const mIdx of visibleMonthIndices) {
        const lbl = MONTH_LABELS[mIdx];
        headers.push(`${lbl} Tenants`, `${lbl} Expected (RM)`, `${lbl} Actual (RM)`);
      }
      headers.push(
        'Optimal Potential (RM)',
        'Total Expected (RM)',
        'Total Actual (RM)',
        'Unit Outstanding (RM)'
      );

      const aoa: Array<Array<string | number>> = [headers];

      for (const r of rows) {
        const line: Array<string | number> = [
          r.unitCode,
          r.hasConfiguredBeds ? r.totalBeds : 'N/A (Legacy)',
          r.hasVaryingRates ? 'Varies' : r.standardMonthlyRate,
          r.optimalMonthlyRent,
        ];
        for (const mIdx of visibleMonthIndices) {
          line.push(
            r.months[mIdx].tenantCount,
            r.months[mIdx].expected,
            r.months[mIdx].actual
          );
        }
        line.push(
          r.periodOptimalPotential,
          r.periodExpected,
          r.periodActual,
          r.periodOutstanding
        );
        aoa.push(line);
      }

      // Footer sum row
      const footerLine: Array<string | number> = [
        'TOTAL MONTHLY COLLECTION',
        totals.totalBeds,
        '',
        totals.optimalMonthlyRent,
      ];
      for (const mIdx of visibleMonthIndices) {
        footerLine.push(
          totals.monthlyTenants[mIdx],
          totals.monthlyExpected[mIdx],
          totals.monthlyActual[mIdx]
        );
      }
      footerLine.push(
        totals.optimalPeriodPotential,
        totals.totalExpected,
        totals.totalActual,
        totals.totalOutstanding
      );
      aoa.push(footerLine);

      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [
        { wch: 18 },
        { wch: 14 },
        { wch: 22 },
        { wch: 26 },
        ...visibleMonthIndices.flatMap(() => [
          { wch: 12 },
          { wch: 15 },
          { wch: 15 },
        ]),
        { wch: 22 },
        { wch: 18 },
        { wch: 18 },
        { wch: 20 },
      ];
      XLSX.utils.book_append_sheet(wb, ws, sheetName);
    };

    if (collectionReport.jatiRows.length > 0) {
      buildMatrixSheet(
        collectionReport.jatiRows,
        collectionReport.jatiTotals,
        'Hostel Jati Summary'
      );
    }
    if (collectionReport.nsqRows.length > 0) {
      buildMatrixSheet(
        collectionReport.nsqRows,
        collectionReport.nsqTotals,
        'Hostel NSQ Summary'
      );
    }

    const locSlug =
      collectionLocation === 'All'
        ? 'all'
        : collectionLocation === 'Apartment Desa Jati 2'
          ? 'jati'
          : 'nsq';
    XLSX.writeFile(
      wb,
      `gis-hostel-collection-summary-${effectiveSelectedYear}-${monthRange.toLowerCase()}-${locSlug}.xlsx`
    );
  };

  const handleExportDefaultersExcel = () => {
    const wb = XLSX.utils.book_new();
    const rows = filteredDefaulters.map((r) => ({
      'Rank (#)': r.rank,
      Severity: r.severity.toUpperCase(),
      'Est. Months Overdue': r.monthsOverdue,
      'Student ID': r.student.studentId,
      'Full Name': r.student.fullName,
      'Phone / Contact': r.student.phone || '-',
      'Emergency Contact': r.student.emergencyContact || '-',
      Status: r.student.status,
      'Check-Out Reason':
        r.student.status === 'Checked-Out'
          ? resolveCheckOutReason(r.student.checkOutReason) || '-'
          : '-',
      'Check-Out Notes':
        r.student.status === 'Checked-Out'
          ? r.student.checkOutNotes || '-'
          : '-',
      'Current / Last Unit': r.currentOrLastUnit,
      'Hostel Location': r.hostelLocation,
      'Unpaid / Partial Months': r.unpaidMonthsBreakdown,
      'Monthly Rate (RM)': r.monthlyRate,
      'Total Expected (RM)': r.totalExpected,
      'Total Paid (RM)': r.totalPaid,
      'Last Payment Date': r.lastPaymentDate || 'Never Paid',
      'Outstanding Balance (RM)': r.outstandingBalance,
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const totalExpectedSum = roundMoney(
      filteredDefaulters.reduce((sum, r) => sum + r.totalExpected, 0)
    );
    const totalPaidSum = roundMoney(
      filteredDefaulters.reduce((sum, r) => sum + r.totalPaid, 0)
    );
    XLSX.utils.sheet_add_aoa(
      ws,
      [
        [
          `GRAND TOTAL OUTSTANDING (${defaulterStats.totalCount} resident${defaulterStats.totalCount === 1 ? '' : 's'})`,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          totalExpectedSum,
          totalPaidSum,
          '',
          defaulterStats.totalRecoverableArrears,
        ],
      ],
      { origin: -1 }
    );
    ws['!cols'] = [
      { wch: 10 },
      { wch: 12 },
      { wch: 18 },
      { wch: 16 },
      { wch: 30 },
      { wch: 18 },
      { wch: 28 },
      { wch: 14 },
      { wch: 22 },
      { wch: 28 },
      { wch: 18 },
      { wch: 24 },
      { wch: 38 },
      { wch: 16 },
      { wch: 18 },
      { wch: 16 },
      { wch: 16 },
      { wch: 22 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Outstanding Defaulters');

    const statusFilterLabel =
      defaulterStatus === 'All'
        ? 'All Defaulters'
        : defaulterStatus === 'Active'
          ? 'Active Residents Only'
          : 'Checked-Out Only';
    const checkOutReasonLabel =
      defaulterStatus === 'Active'
        ? 'N/A (Active Residents Only)'
        : defaulterCheckOutReason === 'All'
          ? 'All Reasons'
          : defaulterCheckOutReason;

    const summaryWs = XLSX.utils.json_to_sheet([
      { Metric: 'Generated Date', Value: todayISO },
      { Metric: 'Location Filter', Value: defaulterLocation },
      { Metric: 'Resident Status Filter', Value: statusFilterLabel },
      { Metric: 'Check-Out Reason Filter', Value: checkOutReasonLabel },
      { Metric: 'Severity Filter', Value: defaulterSeverity },
      { Metric: 'Total Defaulters Count', Value: defaulterStats.totalCount },
      { Metric: 'Critical Severity Count', Value: defaulterStats.criticalCount },
      { Metric: 'High Severity Count', Value: defaulterStats.highCount },
      { Metric: 'Moderate Severity Count', Value: defaulterStats.moderateCount },
      {
        Metric: 'Active Residents Arrears (RM)',
        Value: defaulterBreakdown.activeRow.arrears,
      },
      {
        Metric: 'Checked-Out Residents Defaulters Count',
        Value: defaulterBreakdown.checkedOutSubtotal.count,
      },
      {
        Metric: 'Checked-Out Residents Arrears (RM)',
        Value: defaulterBreakdown.checkedOutSubtotal.arrears,
      },
      {
        Metric: 'Grand Total Outstanding (RM)',
        Value: defaulterStats.totalRecoverableArrears,
      },
    ]);
    summaryWs['!cols'] = [{ wch: 36 }, { wch: 28 }];
    XLSX.utils.book_append_sheet(wb, summaryWs, 'Defaulters Summary');

    // Sheet 3: Arrears Summary by Resident Status & Check-Out Reason
    const breakdownAoa: Array<Array<string | number>> = [
      [
        'Category (Resident Status & Check-Out Reason)',
        'Defaulter Count',
        'Total Arrears (RM)',
        '% Share',
      ],
      [
        defaulterBreakdown.activeRow.label,
        defaulterBreakdown.activeRow.count,
        defaulterBreakdown.activeRow.arrears,
        `${defaulterBreakdown.activeRow.sharePct.toFixed(1)}%`,
      ],
      [
        defaulterBreakdown.checkedOutSubtotal.label,
        defaulterBreakdown.checkedOutSubtotal.count,
        defaulterBreakdown.checkedOutSubtotal.arrears,
        `${defaulterBreakdown.checkedOutSubtotal.sharePct.toFixed(1)}%`,
      ],
      ...defaulterBreakdown.checkedOutRows.map((row) => [
        `    ↳ ${row.label}`,
        row.count,
        row.arrears,
        `${row.sharePct.toFixed(1)}%`,
      ]),
      ...(defaulterBreakdown.suspendedRow.count > 0
        ? [
            [
              defaulterBreakdown.suspendedRow.label,
              defaulterBreakdown.suspendedRow.count,
              defaulterBreakdown.suspendedRow.arrears,
              `${defaulterBreakdown.suspendedRow.sharePct.toFixed(1)}%`,
            ],
          ]
        : []),
      [
        'GRAND TOTAL OUTSTANDING ARREARS (RM)',
        defaulterBreakdown.grandTotalCount,
        defaulterBreakdown.grandTotalArrears,
        `${defaulterBreakdown.grandTotalSharePct.toFixed(1)}%`,
      ],
    ];
    const breakdownWs = XLSX.utils.aoa_to_sheet(breakdownAoa);
    breakdownWs['!cols'] = [
      { wch: 44 },
      { wch: 18 },
      { wch: 22 },
      { wch: 14 },
    ];
    XLSX.utils.book_append_sheet(
      wb,
      breakdownWs,
      'Arrears by Status & Reason'
    );

    XLSX.writeFile(wb, `gis-hostel-defaulters-report-${todayISO}.xlsx`);
  };

  const handleExportUpfrontFeesExcel = () => {
    const wb = XLSX.utils.book_new();
    const t = upfrontFeeReport.totals;

    // Sheet 1: Upfront Fee Summary (KPIs)
    const summaryWs = XLSX.utils.json_to_sheet([
      { Metric: 'Generated Date', Value: todayISO },
      { Metric: 'Location Filter', Value: upfrontLocation },
      { Metric: 'Resident Status Filter', Value: upfrontStatus },
      { Metric: 'Fee Filter', Value: upfrontFeeFilter },
      { Metric: 'Residents Listed', Value: t.residentCount },
      {
        Metric: 'Refundable Deposits Held — Liability (RM)',
        Value: t.totalDepositHeld,
      },
      {
        Metric: 'Forfeited Deposits — GIS Revenue (RM)',
        Value: t.totalDepositForfeited,
      },
      {
        Metric: 'Refunded Deposits — Returned (RM)',
        Value: t.totalDepositRefunded,
      },
      {
        Metric: 'Hostel Registration Fees Collected — GIS Revenue (RM)',
        Value: t.totalRegFeePaid,
      },
      {
        Metric: 'Total Usable Non-Refundable GIS Funds (RM)',
        Value: t.totalNonRefundableGisFunds,
      },
      { Metric: 'Total Expected Deposits (RM)', Value: t.totalExpectedDeposit },
      { Metric: 'Total Deposits Paid (RM)', Value: t.totalDepositPaid },
      { Metric: 'Total Deposits Pending (RM)', Value: t.totalDepositPending },
      { Metric: 'Total Expected Reg. Fees (RM)', Value: t.totalExpectedRegFee },
      { Metric: 'Total Reg. Fees Pending (RM)', Value: t.totalRegFeePending },
      {
        Metric: 'Checked-Out Deposits Awaiting Clearance (Count)',
        Value: t.checkedOutHeldClearanceCount,
      },
      {
        Metric: 'Checked-Out Deposits Awaiting Clearance (RM)',
        Value: t.checkedOutHeldClearanceRM,
      },
      { Metric: 'Combined Unpaid Upfront Balances (RM)', Value: t.totalCombinedPending },
    ]);
    summaryWs['!cols'] = [{ wch: 48 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, summaryWs, 'Upfront Fee Summary');

    // Sheet 2: Table A — Forfeited Deposits (Usable by GIS)
    const forfeitedAoa: Array<Array<string | number>> = [
      [
        'Student Name & ID',
        'Unit',
        'Check-Out Reason',
        'Forfeited Amount (RM)',
        'Date Forfeited',
        'Forfeiture Notes',
      ],
      ...upfrontFeeReport.forfeitedDepositRows.map((r) => [
        `${r.student.fullName} (${r.student.studentId})`,
        `${r.unitCode} · ${r.hostelLocation}`,
        resolveCheckOutReason(r.student.checkOutReason) || r.student.status,
        r.depositPaid,
        r.depositDispositionDate || '-',
        r.depositDispositionNotes || '-',
      ]),
      [
        `TOTAL FORFEITED DEPOSITS — USABLE BY GIS (${upfrontFeeReport.forfeitedDepositRows.length} resident${upfrontFeeReport.forfeitedDepositRows.length === 1 ? '' : 's'})`,
        '',
        '',
        t.totalDepositForfeited,
        '',
        '',
      ],
    ];
    const forfeitedWs = XLSX.utils.aoa_to_sheet(forfeitedAoa);
    forfeitedWs['!cols'] = [
      { wch: 34 },
      { wch: 30 },
      { wch: 22 },
      { wch: 22 },
      { wch: 16 },
      { wch: 40 },
    ];
    XLSX.utils.book_append_sheet(wb, forfeitedWs, 'Forfeited Deposits');

    // Sheet 3: Table B — Refunded Deposits (Returned to Students)
    const refundedAoa: Array<Array<string | number>> = [
      [
        'Student Name & ID',
        'Unit',
        'Check-Out Reason',
        'Refunded Amount (RM)',
        'Refund Date',
        'Refund Voucher / Approval Notes',
      ],
      ...upfrontFeeReport.refundedDepositRows.map((r) => [
        `${r.student.fullName} (${r.student.studentId})`,
        `${r.unitCode} · ${r.hostelLocation}`,
        resolveCheckOutReason(r.student.checkOutReason) || r.student.status,
        r.depositPaid,
        r.depositDispositionDate || '-',
        r.depositDispositionNotes || '-',
      ]),
      [
        `TOTAL REFUNDED DEPOSITS (${upfrontFeeReport.refundedDepositRows.length} resident${upfrontFeeReport.refundedDepositRows.length === 1 ? '' : 's'})`,
        '',
        '',
        t.totalDepositRefunded,
        '',
        '',
      ],
    ];
    const refundedWs = XLSX.utils.aoa_to_sheet(refundedAoa);
    refundedWs['!cols'] = [
      { wch: 34 },
      { wch: 30 },
      { wch: 22 },
      { wch: 22 },
      { wch: 16 },
      { wch: 40 },
    ];
    XLSX.utils.book_append_sheet(wb, refundedWs, 'Refunded Deposits');

    // Sheet 4: Table C — Pending Deposit Clearance & Unpaid Upfront Balances
    const pendingAoa: Array<Array<string | number>> = [
      [
        'Student Name & ID',
        'Status / Check-Out Reason',
        'Unit',
        'Clearance / Balance Flag',
        'Held Deposit Awaiting Clearance (RM)',
        'Pending Deposit (RM)',
        'Pending Reg. Fee (RM)',
        'Total Unpaid Upfront (RM)',
        'Notes',
      ],
      ...upfrontFeeReport.pendingClearanceAndBalanceRows.map((r) => {
        const isCheckedOutHeld =
          r.student.status === 'Checked-Out' &&
          r.depositPaid > 0.009 &&
          r.depositDisposition === 'Held';
        const flags: string[] = [];
        if (isCheckedOutHeld) flags.push('Deposit Clearance Pending (Held)');
        if (r.hasPending) flags.push('Unpaid Deposit / Reg. Fee');
        const reason =
          r.student.status === 'Checked-Out'
            ? resolveCheckOutReason(r.student.checkOutReason) || 'Checked-Out'
            : r.student.status;
        return [
          `${r.student.fullName} (${r.student.studentId})`,
          reason,
          `${r.unitCode} · ${r.hostelLocation}`,
          flags.join(' + '),
          isCheckedOutHeld ? r.depositPaid : 0,
          r.depositPending,
          r.regFeePending,
          r.totalUpfrontPending,
          r.upfrontFeeNotes || r.student.checkOutNotes || '-',
        ];
      }),
      [
        `TOTAL PENDING CLEARANCE & UNPAID BALANCES (${upfrontFeeReport.pendingClearanceAndBalanceRows.length} resident${upfrontFeeReport.pendingClearanceAndBalanceRows.length === 1 ? '' : 's'})`,
        '',
        '',
        '',
        t.checkedOutHeldClearanceRM,
        t.totalDepositPending,
        t.totalRegFeePending,
        t.totalCombinedPending,
        '',
      ],
    ];
    const pendingWs = XLSX.utils.aoa_to_sheet(pendingAoa);
    pendingWs['!cols'] = [
      { wch: 32 },
      { wch: 22 },
      { wch: 28 },
      { wch: 32 },
      { wch: 28 },
      { wch: 18 },
      { wch: 18 },
      { wch: 22 },
      { wch: 34 },
    ];
    XLSX.utils.book_append_sheet(wb, pendingWs, 'Pending Clearance & Bal');

    // Sheet 5: Complete Resident Deposit & Reg Fee Schedule
    const detailRows = upfrontFeeReport.rows.map((r) => ({
      'Student / Resident ID': r.student.studentId,
      'Full Name': r.student.fullName,
      'Occupant Type': r.occupantType,
      Status: r.student.status,
      'Check-Out Reason':
        r.student.status === 'Checked-Out'
          ? resolveCheckOutReason(r.student.checkOutReason) || '-'
          : '-',
      'Unit / Bed': r.unitCode,
      'Hostel Location': r.hostelLocation,
      'Expected Deposit (RM)': r.expectedDeposit,
      'Deposit Paid (RM)': r.depositPaid,
      'Deposit Pending (RM)': r.depositPending,
      'Deposit Status': r.depositStatus,
      'Deposit Disposition':
        r.depositDisposition === 'Forfeited'
          ? 'Forfeited (Usable by GIS)'
          : r.depositDisposition === 'Refunded'
            ? 'Refunded to Student'
            : 'Held (Refundable Liability)',
      'Disposition Date': r.depositDispositionDate || '-',
      'Disposition Notes': r.depositDispositionNotes || '-',
      'Expected Reg. Fee (RM)': r.expectedRegFee,
      'Reg. Fee Paid (RM)': r.regFeePaid,
      'Reg. Fee Pending (RM)': r.regFeePending,
      'Reg. Fee Status': r.regFeeStatus,
      'Total Upfront Pending (RM)': r.totalUpfrontPending,
      'Upfront Fee Notes': r.upfrontFeeNotes || '-',
    }));

    const ws = XLSX.utils.json_to_sheet(detailRows);
    ws['!cols'] = [
      { wch: 18 },
      { wch: 28 },
      { wch: 16 },
      { wch: 14 },
      { wch: 20 },
      { wch: 18 },
      { wch: 24 },
      { wch: 18 },
      { wch: 16 },
      { wch: 18 },
      { wch: 14 },
      { wch: 26 },
      { wch: 16 },
      { wch: 30 },
      { wch: 18 },
      { wch: 16 },
      { wch: 18 },
      { wch: 14 },
      { wch: 20 },
      { wch: 34 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Full Upfront Schedule');

    XLSX.writeFile(wb, `gis-deposit-regfee-summary-${todayISO}.xlsx`);
  };

  const handlePrintStandard = () => {
    setPrintMode('standard');
    window.setTimeout(() => {
      window.print();
    }, 30);
  };

  const handlePrintManagementBrief = () => {
    setPrintMode('managementBrief');
    window.setTimeout(() => {
      window.print();
    }, 60);
  };

  const handleExportManagementSummaryExcel = () => {
    const wb = XLSX.utils.book_new();
    const {
      collection,
      arrears,
      deposits,
      locationLabel,
      locationSlug,
      reportingScopeText,
      scopeSlug,
      scopeShortTag,
      section1OperatingBasis,
      section2Title,
    } = managementSummary;

    const section1ExcelTitle = `SECTION 1: RENTAL COLLECTION & OCCUPANCY SUMMARY (${scopeShortTag.toUpperCase()})`;
    const section2ExcelTitle = section2Title.toUpperCase();
    const section3ExcelTitle = `SECTION 3: SECURITY DEPOSITS & HOSTEL REGISTRATION FEES SUMMARY (${scopeShortTag.toUpperCase()})`;

    const aoa: Array<Array<string | number>> = [
      [
        'Global Institute of Studies (GIS) Nilai — Hostel Financial & Arrears Management Summary',
        '',
        '',
        '',
      ],
      [
        'Location Scope',
        locationLabel,
        'Reporting Scope',
        reportingScopeText,
      ],
      ['Generated Date', todayISO, 'Generated By', staffName || staffEmail],
      [],
      [
        section1ExcelTitle,
        '',
        '',
        '',
      ],
      ['Collection / Occupancy Metric', 'Basis / Notes', 'Classification', 'Value'],
      [
        'Active Operating Months',
        section1OperatingBasis,
        'Period Scope',
        collection.activeOperatingMonthsText,
      ],
      [
        'Total Bed Capacity & Current Occupancy',
        'Active occupied + reserved beds vs total beds',
        'Occupancy',
        collection.occupancyText,
      ],
      [
        'Optimal Potential Rent (RM)',
        `Full bed capacity × ${collection.activeMonthCount} active month(s)`,
        'Maximum Potential',
        collection.optimalPotentialRent,
      ],
      [
        'Expected Billed Rent (RM)',
        'Net expected rent after monthly rebates & proration',
        'Billed Revenue',
        collection.expectedBilledRent,
      ],
      [
        'Actual Rent Collected — Cash / Bank (RM)',
        'Settled Monthly Rent collections (net of refunds)',
        'Cash / Bank Collected',
        collection.actualRentCollected,
      ],
      [
        'Fee Waivers / Rebates Granted (RM)',
        'Non-cash Rebate / Fee Waiver adjustments in period',
        'Non-Cash Waiver',
        collection.feeWaiversGranted,
      ],
      [
        'Collection Efficiency (%)',
        'Actual Rent Collected / Expected Billed Rent × 100',
        'Efficiency',
        `${collection.collectionEfficiencyPct.toFixed(1)}%`,
      ],
      [],
      [
        section2ExcelTitle,
        '',
        '',
        '',
      ],
      [
        'Resident Status / Check-Out Reason',
        'Headcount',
        'Total Outstanding (RM)',
        '% Share',
      ],
      [
        arrears.activeRow.label,
        arrears.activeRow.count,
        arrears.activeRow.arrears,
        `${arrears.activeRow.sharePct.toFixed(1)}%`,
      ],
      [
        arrears.checkedOutSubtotal.label,
        arrears.checkedOutSubtotal.count,
        arrears.checkedOutSubtotal.arrears,
        `${arrears.checkedOutSubtotal.sharePct.toFixed(1)}%`,
      ],
      ...arrears.checkedOutRows.map((row) => [
        `    ↳ ${row.label}`,
        row.count,
        row.arrears,
        `${row.sharePct.toFixed(1)}%`,
      ]),
      ...(arrears.suspendedRow.count > 0
        ? [
            [
              arrears.suspendedRow.label,
              arrears.suspendedRow.count,
              arrears.suspendedRow.arrears,
              `${arrears.suspendedRow.sharePct.toFixed(1)}%`,
            ],
          ]
        : []),
      [
        'Grand Total Outstanding Arrears (RM)',
        arrears.grandTotalCount,
        arrears.grandTotalArrears,
        `${arrears.grandTotalSharePct.toFixed(1)}%`,
      ],
      [],
      [
        section3ExcelTitle,
        '',
        '',
        '',
      ],
      [
        'Fee / Fund Category',
        'Accounts / Breakdown',
        'Classification',
        'Amount (RM)',
      ],
      [
        'Refundable Deposits Held (Liability)',
        deposits.heldBreakdownText,
        'Liability',
        deposits.totalDepositHeld,
      ],
      [
        'Forfeited Deposits (Usable GIS Revenue)',
        `${deposits.forfeitedCount} forfeited account${deposits.forfeitedCount === 1 ? '' : 's'}`,
        'GIS Revenue',
        deposits.totalDepositForfeited,
      ],
      [
        'Refunded Deposits (Returned)',
        `${deposits.refundedCount} refunded account${deposits.refundedCount === 1 ? '' : 's'}`,
        'Returned',
        deposits.totalDepositRefunded,
      ],
      [
        'Pending Unpaid Deposits',
        `${deposits.pendingDepositCount} resident${deposits.pendingDepositCount === 1 ? '' : 's'} owing`,
        'Receivable',
        deposits.totalDepositPending,
      ],
      [
        'Hostel Registration Fees Collected',
        `${deposits.regFeePaidCount} paid account${deposits.regFeePaidCount === 1 ? '' : 's'}`,
        'GIS Revenue',
        deposits.totalRegFeePaid,
      ],
      [
        'Pending Unpaid Registration Fees',
        `${deposits.pendingRegFeeCount} resident${deposits.pendingRegFeeCount === 1 ? '' : 's'} owing`,
        'Receivable',
        deposits.totalRegFeePending,
      ],
      [
        'Total Usable Non-Refundable GIS Funds (RM)',
        'Forfeited Deposits + Registration Fees Collected',
        'Net GIS Usable',
        deposits.totalNonRefundableGisFunds,
      ],
    ];

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const sec1HeaderRowIdx = aoa.findIndex((r) => r[0] === section1ExcelTitle);
    const sec2HeaderRowIdx = aoa.findIndex((r) => r[0] === section2ExcelTitle);
    const sec3HeaderRowIdx = aoa.findIndex((r) => r[0] === section3ExcelTitle);

    ws['!merges'] = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 3 } },
      ...(sec1HeaderRowIdx >= 0
        ? [{ s: { r: sec1HeaderRowIdx, c: 0 }, e: { r: sec1HeaderRowIdx, c: 3 } }]
        : []),
      ...(sec2HeaderRowIdx >= 0
        ? [{ s: { r: sec2HeaderRowIdx, c: 0 }, e: { r: sec2HeaderRowIdx, c: 3 } }]
        : []),
      ...(sec3HeaderRowIdx >= 0
        ? [{ s: { r: sec3HeaderRowIdx, c: 0 }, e: { r: sec3HeaderRowIdx, c: 3 } }]
        : []),
    ];

    ws['!cols'] = [
      { wch: 52 },
      { wch: 46 },
      { wch: 24 },
      { wch: 34 },
    ];

    // Format numeric RM currency cells cleanly across all 3 sections
    for (let rIdx = 0; rIdx < aoa.length; rIdx += 1) {
      if (
        sec1HeaderRowIdx >= 0 &&
        sec2HeaderRowIdx >= 0 &&
        rIdx >= sec1HeaderRowIdx + 2 &&
        rIdx < sec2HeaderRowIdx
      ) {
        const ref = XLSX.utils.encode_cell({ r: rIdx, c: 3 });
        if (ws[ref] && typeof ws[ref].v === 'number') {
          ws[ref].z = '"RM "#,##0.00';
        }
      } else if (
        sec2HeaderRowIdx >= 0 &&
        sec3HeaderRowIdx >= 0 &&
        rIdx >= sec2HeaderRowIdx + 2 &&
        rIdx < sec3HeaderRowIdx
      ) {
        const ref = XLSX.utils.encode_cell({ r: rIdx, c: 2 });
        if (ws[ref] && typeof ws[ref].v === 'number') {
          ws[ref].z = '"RM "#,##0.00';
        }
      } else if (sec3HeaderRowIdx >= 0 && rIdx >= sec3HeaderRowIdx + 2) {
        const ref = XLSX.utils.encode_cell({ r: rIdx, c: 3 });
        if (ws[ref] && typeof ws[ref].v === 'number') {
          ws[ref].z = '"RM "#,##0.00';
        }
      }
    }

    XLSX.utils.book_append_sheet(wb, ws, 'Management Summary');
    XLSX.writeFile(
      wb,
      `GIS_Nilai_Hostel_Management_Summary_${locationSlug}_${scopeSlug}_${todayISO}.xlsx`
    );
  };

  const renderCollectionSection = (
    title: string,
    subtitle: string,
    rows: UnitSummaryRow[],
    totals: SectionTotals
  ) => (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none">
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100">
        <div>
          <h3 className="font-display text-sm font-bold text-slate-900 tracking-wide uppercase print:text-xs">
            {title}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5 print:text-[10px]">
            {subtitle} · {rows.length} unit(s) · {totals.totalBeds} optimal bed(s)
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs font-mono tabular-nums print:text-[10px]">
          <span className="text-slate-600">
            Expected:{' '}
            <strong className="text-slate-900">
              {formatRM(totals.totalExpected)}
            </strong>
          </span>
          <span className="text-slate-600">
            Actual:{' '}
            <strong className="text-emerald-700">
              {formatRM(totals.totalActual)}
            </strong>
          </span>
          <span className="text-slate-600">
            Variance:{' '}
            <strong
              className={
                totals.totalOutstanding > 0 ? 'text-red-700' : 'text-slate-900'
              }
            >
              {formatRM(totals.totalOutstanding)}
            </strong>
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">
          No rooms or units configured for this hostel location yet.
        </div>
      ) : (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full text-left border-collapse text-xs print:text-[8px]">
            <thead>
              <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 uppercase">
                <th className="sticky left-0 z-20 bg-slate-100 px-3 py-2.5 font-semibold border-r border-slate-200 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:px-1 print:py-1">
                  Unit
                </th>
                <th className="px-2.5 py-2.5 font-semibold text-right border-r border-slate-200 whitespace-nowrap print:px-1 print:py-1">
                  No. of Tenant
                  <span className="block font-normal text-[10px] normal-case text-slate-500 print:text-[7px]">
                    (Optimal)
                  </span>
                </th>
                <th className="px-2.5 py-2.5 font-semibold text-right border-r border-slate-200 whitespace-nowrap print:px-1 print:py-1">
                  Monthly Rent
                  <span className="block font-normal text-[10px] normal-case text-slate-500 print:text-[7px]">
                    Per Person (RM)
                  </span>
                </th>
                <th className="px-2.5 py-2.5 font-semibold text-right border-r border-slate-300 whitespace-nowrap print:px-1 print:py-1">
                  Total Optimal
                  <span className="block font-normal text-[10px] normal-case text-slate-500 print:text-[7px]">
                    Monthly / Unit (RM)
                  </span>
                </th>
                {visibleMonthIndices.map((mIdx) => (
                  <th
                    key={MONTH_LABELS[mIdx]}
                    className="px-2 py-2.5 font-semibold text-center border-r border-slate-200 whitespace-nowrap min-w-[92px] print:min-w-0 print:px-1 print:py-1"
                  >
                    {MONTH_LABELS[mIdx]} {selectedYear}
                    <span className="block font-normal text-[10px] normal-case text-slate-500 print:text-[7px]">
                      Ten · Exp · Act
                    </span>
                  </th>
                ))}
                <th className="sticky right-0 z-20 bg-slate-100 px-3 py-2.5 font-semibold text-right border-l border-slate-300 whitespace-nowrap min-w-[120px] shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:min-w-0 print:px-1 print:py-1">
                  TOTALS
                  <span className="block font-normal text-[10px] normal-case text-slate-500 print:text-[7px]">
                    Exp · Act · Out
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {rows.map((row) => (
                <tr
                  key={row.unitKey}
                  className={`group transition-colors print:break-inside-avoid ${
                    row.isConsolidatedLegacy
                      ? 'bg-amber-50/35 hover:bg-amber-50/70'
                      : row.isUnitBlockedOff
                        ? 'bg-slate-50/70 hover:bg-slate-100/70'
                        : 'hover:bg-slate-50/90'
                  }`}
                >
                  <td
                    className={`sticky left-0 z-10 px-3 py-2 border-r border-slate-200 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:px-1 print:py-1 ${
                      row.isConsolidatedLegacy
                        ? 'bg-amber-50/60 group-hover:bg-amber-50'
                        : row.isUnitBlockedOff
                          ? 'bg-slate-50 group-hover:bg-slate-100'
                          : 'bg-white group-hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-mono font-semibold text-slate-900">
                      {row.unitCode}
                    </div>
                    <div className="text-[11px] text-slate-500 print:text-[7px]">
                      {row.isConsolidatedLegacy
                        ? `Consolidated Legacy (${row.legacySourceCount || 1} unit${
                            (row.legacySourceCount || 1) === 1 ? '' : 's'
                          })`
                        : `Blk ${row.block} · Unit ${row.unitNo}${
                            row.isUnitBlockedOff
                              ? ' · Blocked Off'
                              : row.blockedOffBeds && row.blockedOffBeds > 0
                                ? ` · ${row.blockedOffBeds} Blocked`
                                : row.isArchived
                                  ? ' · Archived'
                                  : ''
                          }`}
                    </div>
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-800 border-r border-slate-200 print:px-1 print:py-1">
                    {row.hasConfiguredBeds ? (
                      row.totalBeds
                    ) : (
                      <span className="text-xs text-slate-500 font-sans">
                        N/A (Legacy)
                      </span>
                    )}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-700 border-r border-slate-200 print:px-1 print:py-1">
                    {row.hasVaryingRates ? (
                      <div>
                        <span className="font-sans font-medium text-slate-700">
                          Varies
                        </span>
                        {row.standardMonthlyRate > 0 && (
                          <span className="block text-[10px] text-slate-500 print:text-[7px]">
                            Avg {formatCompactMoney(row.standardMonthlyRate)}
                          </span>
                        )}
                      </div>
                    ) : (
                      formatCompactMoney(row.standardMonthlyRate)
                    )}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono tabular-nums font-medium text-slate-900 border-r border-slate-300 print:px-1 print:py-1">
                    {formatCompactMoney(row.optimalMonthlyRent)}
                  </td>

                  {visibleMonthIndices.map((mIdx) => {
                    const cell = row.months[mIdx];
                    const hasActivity =
                      cell.tenantCount > 0 || cell.expected > 0 || cell.actual > 0;
                    const monthVar = roundMoney(cell.expected - cell.actual);
                    return (
                      <td
                        key={`${row.unitKey}-${mIdx}`}
                        className={`px-2 py-1.5 border-r border-slate-200 align-top font-mono tabular-nums text-[11px] leading-tight print:px-1 print:py-1 print:text-[7.5px] ${
                          hasActivity ? 'bg-white' : 'bg-slate-50/40 text-slate-400'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500">T:</span>
                          <span className="font-semibold text-slate-800">
                            {cell.tenantCount}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500">E:</span>
                          <span className="text-slate-700">
                            {formatCompactMoney(cell.expected)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500">A:</span>
                          <span
                            className={`font-semibold ${
                              cell.actual > 0
                                ? monthVar <= 0.01
                                  ? 'text-emerald-700'
                                  : 'text-blue-900'
                                : cell.expected > 0
                                  ? 'text-red-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {formatCompactMoney(cell.actual)}
                          </span>
                        </div>
                      </td>
                    );
                  })}

                  <td
                    className={`sticky right-0 z-10 px-3 py-1.5 border-l border-slate-300 font-mono tabular-nums text-[11px] leading-tight shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:px-1 print:py-1 print:text-[7.5px] ${
                      row.isConsolidatedLegacy
                        ? 'bg-amber-50/60 group-hover:bg-amber-50'
                        : 'bg-white group-hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Exp:</span>
                      <span className="font-semibold text-slate-900">
                        {formatCompactMoney(row.periodExpected)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Act:</span>
                      <span className="font-semibold text-emerald-700">
                        {formatCompactMoney(row.periodActual)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-slate-100 mt-0.5 pt-0.5">
                      <span className="text-slate-500">Out:</span>
                      <span
                        className={`font-bold ${
                          row.periodOutstanding > 0.01
                            ? 'text-red-700'
                            : 'text-slate-700'
                        }`}
                      >
                        {formatCompactMoney(row.periodOutstanding)}
                      </span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bg-slate-100 border-t-2 border-slate-300 font-semibold text-slate-900 print:bg-slate-200">
                <td className="sticky left-0 z-20 bg-slate-100 px-3 py-2.5 border-r border-slate-200 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:px-1 print:py-1 print:bg-slate-200">
                  Total Monthly Collection
                </td>
                <td className="px-2.5 py-2.5 text-right font-mono tabular-nums border-r border-slate-200 print:px-1 print:py-1">
                  {totals.totalBeds}
                </td>
                <td className="px-2.5 py-2.5 text-right font-mono tabular-nums text-slate-500 border-r border-slate-200 print:px-1 print:py-1">
                  —
                </td>
                <td className="px-2.5 py-2.5 text-right font-mono tabular-nums border-r border-slate-300 print:px-1 print:py-1">
                  {formatCompactMoney(totals.optimalMonthlyRent)}
                </td>
                {visibleMonthIndices.map((mIdx) => (
                  <td
                    key={`foot-${title}-${mIdx}`}
                    className="px-2 py-2 border-r border-slate-200 font-mono tabular-nums text-[11px] leading-tight print:px-1 print:py-1 print:text-[7.5px]"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-500 font-normal">T:</span>
                      <span>{totals.monthlyTenants[mIdx]}</span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-slate-500 font-normal">E:</span>
                      <span>{formatCompactMoney(totals.monthlyExpected[mIdx])}</span>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-emerald-800">
                      <span className="text-slate-500 font-normal">A:</span>
                      <span>{formatCompactMoney(totals.monthlyActual[mIdx])}</span>
                    </div>
                  </td>
                ))}
                <td className="sticky right-0 z-20 bg-slate-100 px-3 py-2 border-l border-slate-300 font-mono tabular-nums text-[11px] leading-tight shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.06)] print:static print:shadow-none print:px-1 print:py-1 print:text-[7.5px] print:bg-slate-200">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-600 font-normal">Exp:</span>
                    <span>{formatCompactMoney(totals.totalExpected)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-emerald-800">
                    <span className="text-slate-600 font-normal">Act:</span>
                    <span>{formatCompactMoney(totals.totalActual)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-slate-300 mt-0.5 pt-0.5">
                    <span className="text-slate-600 font-normal">Out:</span>
                    <span
                      className={
                        totals.totalOutstanding > 0.01
                          ? 'text-red-700'
                          : 'text-slate-900'
                      }
                    >
                      {formatCompactMoney(totals.totalOutstanding)}
                    </span>
                  </div>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
        Loading hostel inventory, residency segments, and payment records for reporting...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Dynamic @page print orientation across standard vs 1-page management brief */}
      <style>{`
        @media print {
          @page {
            size: ${printMode === 'managementBrief' ? 'A4 portrait' : 'A4 landscape'};
            margin: 10mm;
          }
        }
      `}</style>

      {/* Top Report Mode Switcher & Header Bar (screen-only) */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4 print:hidden">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-slate-900">
              Official GIS Nilai Hostel Reports
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Annual rent collection matrix, severity-ranked arrears, and Deposit &amp; Registration Fee tracking
              {staffRole === 'Viewer' ? ' · Read-Only Access' : ''}
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Report sub-views"
            className="inline-flex flex-wrap items-center p-1 bg-slate-100 rounded-lg border border-slate-200 self-start xl:self-auto gap-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'collection'}
              onClick={() => setSubView('collection')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subView === 'collection'
                  ? 'bg-blue-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Annual Collection Summary</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'defaulters'}
              onClick={() => setSubView('defaulters')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subView === 'defaulters'
                  ? 'bg-blue-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Outstanding Defaulters ({allDefaulters.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === 'upfrontFees'}
              onClick={() => setSubView('upfrontFees')}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                subView === 'upfrontFees'
                  ? 'bg-blue-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Wallet className="w-3.5 h-3.5" />
              <span>
                Deposit &amp; Reg. Fees ({upfrontFeeReport.allPendingCount} pending)
              </span>
            </button>
          </div>
        </div>

        {/* Consolidated 1-Page Management Summary Action Bar */}
        <div className="pt-3 border-t border-slate-100 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-600 flex-wrap">
            <FileText className="w-4 h-4 text-blue-900 shrink-0" />
            <span className="font-semibold text-slate-800">
              Consolidated Management Summary:
            </span>
            <span>
              {managementSummary.locationLabel} ·{' '}
              <strong className="text-slate-800 font-semibold">
                {managementSummary.reportingScopeText}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div
              role="group"
              aria-label="Management summary reporting scope"
              className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg"
            >
              <button
                type="button"
                onClick={() => setManagementSummaryScope('cumulative')}
                aria-pressed={managementSummaryScope === 'cumulative'}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  managementSummaryScope === 'cumulative'
                    ? 'bg-blue-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Overall / Cumulative ({managementSummary.startMonthShortLabel} – Present)
              </button>
              <button
                type="button"
                onClick={() => setManagementSummaryScope('yearly')}
                aria-pressed={managementSummaryScope === 'yearly'}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  managementSummaryScope === 'yearly'
                    ? 'bg-blue-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Yearly ({effectiveSelectedYear})
              </button>
            </div>

            {managementSummaryScope === 'yearly' && subView !== 'collection' && (
              <select
                aria-label="Management summary year"
                value={effectiveSelectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="px-2.5 py-1.5 text-xs font-mono font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
              >
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={handleExportManagementSummaryExcel}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              <span>Download Management Summary (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={handlePrintManagementBrief}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save 1-Page Management Brief (PDF)</span>
            </button>
          </div>
        </div>

        {/* Sub-View Controls */}
        {subView === 'collection' ? (
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1 max-w-4xl">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Collection Year
                  </label>
                  <div className="relative">
                    <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      value={effectiveSelectedYear}
                      onChange={(e) => setSelectedYear(Number(e.target.value))}
                      className="w-full pl-8 pr-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      {availableYears.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hostel Location
                  </label>
                  <select
                    value={collectionLocation}
                    onChange={(e) =>
                      setCollectionLocation(
                        e.target.value as 'All' | HostelLocation
                      )
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  >
                    <option value="All">All Locations (Jati + NSQ)</option>
                    {HOSTEL_LOCATIONS.map((loc) => (
                      <option key={loc} value={loc}>
                        {loc === 'Nilai Square' ? 'Nilai Square (NSQ)' : loc}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Month Range
                  </label>
                  <select
                    value={monthRange}
                    onChange={(e) =>
                      setMonthRange(e.target.value as MonthRangeKey)
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  >
                    <option value="FULL">
                      {effectiveSelectedYear === operationStartYear &&
                      effectiveOperationStartMonth.slice(5, 7) !== '01'
                        ? `Full Operating Year (${operatingPeriodInfo.shortRangeLabel})`
                        : 'Full Year (JAN–DEC)'}
                    </option>
                    <option value="H1">H1 (JAN–JUN)</option>
                    <option value="H2">H2 (JUL–DEC)</option>
                  </select>
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label
                      htmlFor="reports-op-start-month"
                      className="block text-xs font-medium text-slate-700"
                    >
                      Operation Start Month
                    </label>
                    {operationStartMonth !== HOSTEL_OPERATION_START_MONTH && (
                      <button
                        type="button"
                        onClick={() =>
                          setOperationStartMonth(HOSTEL_OPERATION_START_MONTH)
                        }
                        className="text-[11px] font-medium text-blue-900 hover:underline cursor-pointer"
                      >
                        Reset ({HOSTEL_OPERATION_START_MONTH})
                      </button>
                    )}
                  </div>
                  <input
                    id="reports-op-start-month"
                    type="month"
                    value={operationStartMonth}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) {
                        setOperationStartMonth(val);
                      }
                    }}
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2.5 flex-wrap">
                <button
                  type="button"
                  onClick={handleExportCollectionExcel}
                  disabled={visibleMonthIndices.length === 0}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Export Excel (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={handlePrintStandard}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print / Save PDF Report</span>
                </button>
              </div>
            </div>

            {operatingPeriodInfo.excludedPreOperationCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-blue-50/70 border border-blue-200 text-xs text-blue-950">
                <span className="font-medium">
                  {operatingPeriodInfo.operatingPeriodText}
                </span>
                <span className="text-blue-800">
                  {operatingPeriodInfo.excludedPreOperationCount} pre-operation month(s) before{' '}
                  <span className="font-mono font-semibold">
                    {effectiveOperationStartMonth}
                  </span>{' '}
                  excluded from Optimal Potential, Expected Rent, and Occupancy %.
                </span>
              </div>
            )}
          </div>
        ) : subView === 'defaulters' ? (
          <div className="pt-3 border-t border-slate-100 flex flex-col xl:flex-row xl:items-end justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1 max-w-4xl">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hostel Location
                </label>
                <select
                  value={defaulterLocation}
                  onChange={(e) =>
                    setDefaulterLocation(
                      e.target.value as 'All' | HostelLocation
                    )
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="All">All Locations</option>
                  {HOSTEL_LOCATIONS.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc === 'Nilai Square' ? 'Nilai Square (NSQ)' : loc}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Resident Status
                </label>
                <select
                  value={defaulterStatus}
                  onChange={(e) => {
                    const nextStatus = e.target.value as DefaulterStatusFilter;
                    setDefaulterStatus(nextStatus);
                    if (nextStatus === 'Active') {
                      setDefaulterCheckOutReason('All');
                    }
                  }}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="All">All Defaulters</option>
                  <option value="Active">Active Residents Only</option>
                  <option value="Checked-Out">Checked-Out Only</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Check-Out Reason
                </label>
                <select
                  value={
                    defaulterStatus === 'Active'
                      ? 'All'
                      : defaulterCheckOutReason
                  }
                  disabled={defaulterStatus === 'Active'}
                  onChange={(e) =>
                    setDefaulterCheckOutReason(
                      e.target.value as 'All' | CheckOutReason
                    )
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900 disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                >
                  <option value="All">All Reasons</option>
                  <option value="MIA">MIA</option>
                  <option value="Quit Studies">Quit Studies</option>
                  <option value="Ended Studies">Ended Studies</option>
                  <option value="Active - Moving Out">Active - Moving Out</option>
                  <option value="Other">Other</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Severity Tier
                </label>
                <select
                  value={defaulterSeverity}
                  onChange={(e) =>
                    setDefaulterSeverity(e.target.value as 'All' | SeverityTier)
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="All">All Severities</option>
                  <option value="Critical">Critical (≥ RM 1,000 or ≥ 4 mos)</option>
                  <option value="High">High (RM 500–999 or 2–3 mos)</option>
                  <option value="Moderate">Moderate (&lt; RM 500 / 1 mo)</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={handleExportDefaultersExcel}
                disabled={filteredDefaulters.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5 text-emerald-700" />
                <span>Download Defaulters (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={handlePrintStandard}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Defaulters List</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="pt-3 border-t border-slate-100 flex flex-col xl:flex-row xl:items-end justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1 max-w-3xl">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hostel Location
                </label>
                <select
                  value={upfrontLocation}
                  onChange={(e) =>
                    setUpfrontLocation(
                      e.target.value as 'All' | ResidentHostelLocation
                    )
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="All">All Locations</option>
                  {HOSTEL_LOCATIONS.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc === 'Nilai Square' ? 'Nilai Square (NSQ)' : loc}
                    </option>
                  ))}
                  <option value="Unassigned">Unassigned</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Resident Status
                </label>
                <select
                  value={upfrontStatus}
                  onChange={(e) =>
                    setUpfrontStatus(e.target.value as 'All' | StudentStatus)
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="All">All Statuses</option>
                  <option value="Active">Active Only</option>
                  <option value="Checked-Out">Checked-Out Only</option>
                  <option value="Suspended">Suspended Only</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Upfront Fee Filter
                </label>
                <select
                  value={upfrontFeeFilter}
                  onChange={(e) =>
                    setUpfrontFeeFilter(e.target.value as UpfrontFeeFilterMode)
                  }
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                >
                  <option value="all">All Residents</option>
                  <option value="pending">Pending Deposit / Reg. Fee Only</option>
                  <option value="settled">Settled / Waived Only</option>
                  <option value="forfeited">Forfeited Deposits Only (GIS Fund)</option>
                  <option value="refunded">Refunded Deposits Only</option>
                </select>
              </div>
            </div>

            <div className="flex items-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={handleExportUpfrontFeesExcel}
                disabled={upfrontFeeReport.rows.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                <span>Export Upfront Fees (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={handlePrintStandard}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Fee Summary</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Dedicated 1-Page A4 Portrait Management Brief (visible ONLY when printMode === 'managementBrief' during print) */}
      {printMode === 'managementBrief' && (
        <div className="hidden print:block text-slate-900 space-y-2.5">
          {/* Official 1-Page Management Brief Header */}
          <div className="border-b-2 border-slate-900 pb-1.5">
            <h1 className="font-display text-[14px] font-bold text-slate-900 uppercase tracking-wide">
              Global Institute of Studies (GIS) Nilai — Hostel Financial &amp; Arrears Management Summary
            </h1>
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[9.5px] text-slate-700">
              <span>
                <strong>Location Scope:</strong> {managementSummary.locationLabel}
              </span>
              <span>
                <strong>Reporting Scope:</strong>{' '}
                {managementSummary.reportingScopeText}
              </span>
              <span className="font-mono tabular-nums">
                <strong>Generated Date:</strong> {todayISO}
              </span>
            </div>
          </div>

          {/* Section 1: Hostel Rental Collection & Occupancy Summary */}
          <section className="border border-slate-400 break-inside-avoid">
            <div className="bg-slate-100 border-b border-slate-400 px-2.5 py-1 flex items-center justify-between">
              <h2 className="font-display text-[10.5px] font-bold uppercase tracking-wide text-slate-900">
                Section 1: Rental Collection &amp; Occupancy Summary ({managementSummary.scopeShortTag})
              </h2>
              <span className="text-[9.5px] font-mono font-bold tabular-nums text-blue-950">
                Efficiency:{' '}
                {managementSummary.collection.collectionEfficiencyPct.toFixed(1)}% ·{' '}
                {managementSummary.collection.occupancyText}
              </span>
            </div>
            <table className="w-full text-left border-collapse text-[9.5px] leading-tight">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-300 text-slate-700 uppercase">
                  <th className="px-2 py-1 font-semibold">
                    Collection / Occupancy Metric
                  </th>
                  <th className="px-2 py-1 font-semibold">Basis / Period Scope</th>
                  <th className="px-2 py-1 font-semibold text-right whitespace-nowrap">
                    Value / Amount
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Active Operating Months
                  </td>
                  <td className="px-2 py-1 text-slate-600">
                    {managementSummary.section1OperatingBasis}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {managementSummary.collection.activeOperatingMonthsText}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Total Bed Capacity &amp; Current Occupancy
                  </td>
                  <td className="px-2 py-1 text-slate-600">
                    Occupied &amp; reserved beds over total room inventory
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {managementSummary.collection.occupancyText}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Optimal Potential Rent (RM)
                  </td>
                  <td className="px-2 py-1 text-slate-600">
                    Full bed capacity × {managementSummary.collection.activeMonthCount}{' '}
                    active operating month(s)
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.collection.optimalPotentialRent)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Expected Billed Rent (RM)
                  </td>
                  <td className="px-2 py-1 text-slate-600">
                    Net expected rent from residents (after monthly rebates)
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.collection.expectedBilledRent)}
                  </td>
                </tr>
                <tr className="bg-emerald-50/50">
                  <td className="px-2 py-1 font-semibold text-emerald-950">
                    Actual Rent Collected — Cash / Bank (RM)
                  </td>
                  <td className="px-2 py-1 text-emerald-900/80">
                    Total settled cash/bank rent collections for period
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-bold text-emerald-900">
                    {formatRM(managementSummary.collection.actualRentCollected)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Fee Waivers / Rebates Granted (RM)
                  </td>
                  <td className="px-2 py-1 text-slate-600">
                    Non-cash Rebate / Fee Waiver credits granted in period
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.collection.feeWaiversGranted)}
                  </td>
                </tr>
                <tr className="bg-blue-50/60 font-bold text-blue-950 border-t border-slate-300">
                  <td className="px-2 py-1">Collection Efficiency (%)</td>
                  <td className="px-2 py-1 font-normal text-blue-900/80">
                    (Actual Rent Collected ÷ Expected Billed Rent) × 100
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.collection.collectionEfficiencyPct.toFixed(1)}%
                  </td>
                </tr>
              </tbody>
            </table>
          </section>

          {/* Section 2: Arrears Summary (by Resident Status & Check-Out Reason) */}
          <section className="border border-slate-400 break-inside-avoid">
            <div className="bg-slate-100 border-b border-slate-400 px-2.5 py-1 flex items-center justify-between">
              <h2 className="font-display text-[10.5px] font-bold uppercase tracking-wide text-slate-900">
                {managementSummary.section2Title}
              </h2>
              <span className="text-[9.5px] font-mono font-bold tabular-nums text-slate-800">
                {managementSummary.arrears.grandTotalCount} Resident(s) ·{' '}
                {formatRM(managementSummary.arrears.grandTotalArrears)}
              </span>
            </div>
            <table className="w-full text-left border-collapse text-[9.5px] leading-tight">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-300 text-slate-700 uppercase">
                  <th className="px-2 py-1 font-semibold">
                    Resident Status / Check-Out Reason
                  </th>
                  <th className="px-2 py-1 font-semibold text-right whitespace-nowrap">
                    Headcount
                  </th>
                  <th className="px-2 py-1 font-semibold text-right whitespace-nowrap">
                    Total Outstanding (RM)
                  </th>
                  <th className="px-2 py-1 font-semibold text-right whitespace-nowrap">
                    % Share
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr className="bg-slate-100 font-semibold text-slate-900 border-b border-slate-300">
                  <td className="px-2 py-1">
                    {managementSummary.arrears.activeRow.label}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.activeRow.count}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {formatRM(managementSummary.arrears.activeRow.arrears)}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.activeRow.sharePct.toFixed(1)}%
                  </td>
                </tr>
                <tr className="bg-slate-100 font-semibold text-slate-900 border-b border-slate-300">
                  <td className="px-2 py-1">
                    {managementSummary.arrears.checkedOutSubtotal.label}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.checkedOutSubtotal.count}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {formatRM(managementSummary.arrears.checkedOutSubtotal.arrears)}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.checkedOutSubtotal.sharePct.toFixed(1)}%
                  </td>
                </tr>
                {managementSummary.arrears.checkedOutRows.map((row) => (
                  <tr key={row.key} className="bg-white">
                    <td className="pl-6 pr-2 py-0.5 text-[9px] text-slate-600">
                      <span
                        className="text-slate-400 font-mono mr-1.5 select-none"
                        aria-hidden="true"
                      >
                        ↳
                      </span>
                      <span>{row.label}</span>
                    </td>
                    <td className="px-2 py-0.5 text-right font-mono tabular-nums text-[9px] text-slate-600">
                      {row.count}
                    </td>
                    <td className="px-2 py-0.5 text-right font-mono tabular-nums text-[9px] text-slate-700">
                      {formatRM(row.arrears)}
                    </td>
                    <td className="px-2 py-0.5 text-right font-mono tabular-nums text-[9px] text-slate-600">
                      {row.sharePct.toFixed(1)}%
                    </td>
                  </tr>
                ))}
                {managementSummary.arrears.suspendedRow.count > 0 && (
                  <tr className="bg-slate-100 font-semibold text-slate-900 border-t border-slate-300">
                    <td className="px-2 py-1">
                      {managementSummary.arrears.suspendedRow.label}
                    </td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">
                      {managementSummary.arrears.suspendedRow.count}
                    </td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">
                      {formatRM(managementSummary.arrears.suspendedRow.arrears)}
                    </td>
                    <td className="px-2 py-1 text-right font-mono tabular-nums">
                      {managementSummary.arrears.suspendedRow.sharePct.toFixed(1)}%
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-200 border-t-2 border-slate-500 font-bold text-slate-900">
                  <td className="px-2 py-1 uppercase">
                    Grand Total Outstanding Arrears (RM)
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.grandTotalCount}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums text-red-800">
                    {formatRM(managementSummary.arrears.grandTotalArrears)}
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums">
                    {managementSummary.arrears.grandTotalSharePct.toFixed(1)}%
                  </td>
                </tr>
              </tfoot>
            </table>
          </section>

          {/* Section 3: Security Deposits & Hostel Registration Fees Summary */}
          <section className="border border-slate-400 break-inside-avoid">
            <div className="bg-slate-100 border-b border-slate-400 px-2.5 py-1 flex items-center justify-between">
              <h2 className="font-display text-[10.5px] font-bold uppercase tracking-wide text-slate-900">
                Section 3: Security Deposits &amp; Hostel Registration Fees ({managementSummary.scopeShortTag})
              </h2>
              <span className="text-[9.5px] font-mono font-bold tabular-nums text-emerald-900">
                Usable GIS Funds:{' '}
                {formatRM(managementSummary.deposits.totalNonRefundableGisFunds)}
              </span>
            </div>
            <table className="w-full text-left border-collapse text-[9.5px] leading-tight">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-300 text-slate-700 uppercase">
                  <th className="px-2 py-1 font-semibold">
                    Fee / Fund Category
                  </th>
                  <th className="px-2 py-1 font-semibold">
                    Accounts / Breakdown
                  </th>
                  <th className="px-2 py-1 font-semibold whitespace-nowrap">
                    Classification
                  </th>
                  <th className="px-2 py-1 font-semibold text-right whitespace-nowrap">
                    Amount (RM)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Refundable Deposits Held (Liability)
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.heldBreakdownText}
                  </td>
                  <td className="px-2 py-1 font-medium text-blue-900">
                    Liability
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalDepositHeld)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Forfeited Deposits (Usable GIS Revenue)
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.forfeitedCount} forfeited account
                    {managementSummary.deposits.forfeitedCount === 1 ? '' : 's'}
                  </td>
                  <td className="px-2 py-1 font-medium text-amber-900">
                    GIS Revenue
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalDepositForfeited)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Refunded Deposits (Returned)
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.refundedCount} refunded account
                    {managementSummary.deposits.refundedCount === 1 ? '' : 's'}
                  </td>
                  <td className="px-2 py-1 font-medium text-slate-700">
                    Returned
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalDepositRefunded)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Pending Unpaid Deposits
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.pendingDepositCount} resident
                    {managementSummary.deposits.pendingDepositCount === 1 ? '' : 's'}{' '}
                    owing
                  </td>
                  <td className="px-2 py-1 font-medium text-red-800">
                    Receivable
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalDepositPending)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Hostel Registration Fees Collected
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.regFeePaidCount} paid account
                    {managementSummary.deposits.regFeePaidCount === 1 ? '' : 's'}
                  </td>
                  <td className="px-2 py-1 font-medium text-teal-900">
                    GIS Revenue
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalRegFeePaid)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2 py-1 font-medium text-slate-900">
                    Pending Unpaid Registration Fees
                  </td>
                  <td className="px-2 py-1 text-slate-700">
                    {managementSummary.deposits.pendingRegFeeCount} resident
                    {managementSummary.deposits.pendingRegFeeCount === 1 ? '' : 's'}{' '}
                    owing
                  </td>
                  <td className="px-2 py-1 font-medium text-red-800">
                    Receivable
                  </td>
                  <td className="px-2 py-1 text-right font-mono tabular-nums font-semibold">
                    {formatRM(managementSummary.deposits.totalRegFeePending)}
                  </td>
                </tr>
              </tbody>
              <tfoot>
                <tr className="bg-emerald-50 border-t-2 border-slate-500 font-bold text-emerald-950">
                  <td colSpan={2} className="px-2 py-1.5">
                    Total Usable Non-Refundable GIS Funds (RM)
                  </td>
                  <td className="px-2 py-1.5 uppercase">Net GIS Usable</td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-[10px]">
                    {formatRM(managementSummary.deposits.totalNonRefundableGisFunds)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </section>
        </div>
      )}

      {/* Standard Report Print Wrapper (hidden during print when printMode === 'managementBrief') */}
      <div className={printMode === 'managementBrief' ? 'print:hidden space-y-6' : 'space-y-6'}>
        {/* Official Print Letterhead (shown only on print for standard report) */}
        <div className="hidden print:block border-b-2 border-slate-900 pb-2.5 mb-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="font-display text-sm font-bold text-slate-900 uppercase tracking-wide">
                GLOBAL INSTITUTE OF STUDIES (GIS) NILAI
              </p>
              <p className="text-[11px] text-slate-700 font-medium mt-0.5">
                Student Affairs &amp; Hostel Administration Department · Apartment Desa Jati 2 &amp; Nilai Square
              </p>
            </div>
            <div className="text-right text-[10px] text-slate-700 font-mono tabular-nums shrink-0">
              <p className="font-semibold text-slate-900">
                {subView === 'collection'
                  ? `HOSTEL COLLECTION SUMMARY (${effectiveSelectedYear} · ${operatingPeriodInfo.shortRangeLabel})`
                  : subView === 'defaulters'
                    ? 'STUDENT OUTSTANDING DEFAULTERS REPORT'
                    : 'DEPOSIT & HOSTEL REGISTRATION FEE SUMMARY'}
              </p>
              {subView === 'collection' && (
                <p className="font-sans font-medium text-slate-700">
                  {operatingPeriodInfo.operatingPeriodText}
                </p>
              )}
              {subView === 'defaulters' && (
                <p className="font-sans font-medium text-slate-700">
                  Filter Scope: {defaulterFilterSummaryText}
                </p>
              )}
              {subView === 'upfrontFees' && (
                <p className="font-sans font-medium text-slate-700">
                  Scope: {upfrontLocation} · {upfrontStatus} ·{' '}
                  {upfrontFeeFilter === 'all'
                    ? 'All Residents'
                    : upfrontFeeFilter === 'pending'
                      ? 'Pending Upfront Fees'
                      : upfrontFeeFilter === 'settled'
                        ? 'Settled / Waived'
                        : upfrontFeeFilter === 'forfeited'
                          ? 'Forfeited Deposits'
                          : 'Refunded Deposits'}
                </p>
              )}
              <p>Printed: {todayISO}</p>
              <p>Generated by: {staffName || staffEmail}</p>
            </div>
          </div>
        </div>

      {/* SUB-VIEW 1: ANNUAL HOSTEL COLLECTION SUMMARY MATRIX */}
      {subView === 'collection' && (
        <div className="space-y-6 print:space-y-4">
          {visibleMonthIndices.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
              <Calendar className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-900">
                No Active Operating Months in Selected Range
              </p>
              <p className="text-xs text-slate-500">
                {operatingPeriodInfo.operatingPeriodText}. Select Full Operating Year or H2 to view active months.
              </p>
            </div>
          ) : (
            <>
              {(collectionLocation === 'All' ||
                collectionLocation === 'Apartment Desa Jati 2') &&
                renderCollectionSection(
                  'HOSTEL JATI COLLECTION SUMMARY',
                  'Apartment Desa Jati 2',
                  collectionReport.jatiRows,
                  collectionReport.jatiTotals
                )}

              {(collectionLocation === 'All' ||
                collectionLocation === 'Nilai Square') &&
                renderCollectionSection(
                  'HOSTEL NSQ COLLECTION SUMMARY',
                  'Nilai Square (NSQ)',
                  collectionReport.nsqRows,
                  collectionReport.nsqTotals
                )}

              {collectionReport.unallocatedActualTotal > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5 text-xs text-amber-900">
                  Note: {formatRM(collectionReport.unallocatedActualTotal)} in Monthly
                  Rent payments for {effectiveSelectedYear} could not be linked to a specific
                  unit (e.g., paid before room placement).
                </div>
              )}

              {/* GRAND TOTALS SUMMARY BOX */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 print:border-slate-400 print:rounded-none print:p-3 print:break-inside-avoid">
                <div className="flex items-center justify-between gap-2 pb-3 mb-4 border-b border-slate-200 print:mb-2 print:pb-2 flex-wrap">
                  <div>
                    <h3 className="font-display text-sm font-bold text-slate-900 uppercase tracking-wide">
                      GRAND TOTALS SUMMARY · {effectiveSelectedYear} (
                      {operatingPeriodInfo.shortRangeLabel})
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5 print:text-[10px]">
                      {operatingPeriodInfo.operatingPeriodText} · Consolidated across{' '}
                      {collectionLocation === 'All'
                        ? 'Apartment Desa Jati 2 & Nilai Square'
                        : collectionLocation}{' '}
                      ({collectionReport.grandTotals.totalBeds} optimal bed capacity)
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-500 tabular-nums print:text-[10px]">
                    Legend: T = Tenants · E = Expected · A = Actual Rent Collected
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 print:grid-cols-5 print:gap-2">
                  <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/70 print:p-2">
                    <p className="text-xs font-medium text-slate-500">
                      Total Optimal Potential
                    </p>
                    <p className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1 print:text-sm">
                      {formatRM(collectionReport.grandTotals.optimalPeriodPotential)}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5 print:text-[9px]">
                      {formatRM(collectionReport.grandTotals.optimalMonthlyRent)}/mo ×{' '}
                      {visibleMonthIndices.length} mos · Occ:{' '}
                      {collectionReport.grandTotals.avgOccupancyPct.toFixed(1)}%
                    </p>
                  </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/70 print:p-2">
                <p className="text-xs font-medium text-slate-500">
                  Total Expected Collection
                </p>
                <p className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-1 print:text-sm">
                  {formatRM(collectionReport.grandTotals.totalExpected)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  After rebates &amp; proration
                </p>
              </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-emerald-50/50 print:p-2">
                <p className="text-xs font-medium text-emerald-800">
                  Total Actual Collection
                </p>
                <p className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-1 print:text-sm">
                  {formatRM(collectionReport.grandTotals.totalActual)}
                </p>
                <p className="text-[11px] text-emerald-700/80 mt-0.5 print:text-[9px]">
                  Settled Monthly Rent (net of refunds)
                </p>
              </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-red-50/40 print:p-2">
                <p className="text-xs font-medium text-red-800">
                  Total Outstanding / Variance
                </p>
                <p
                  className={`text-lg font-bold font-mono tabular-nums mt-1 print:text-sm ${
                    collectionReport.grandTotals.totalOutstanding > 0.01
                      ? 'text-red-700'
                      : 'text-slate-900'
                  }`}
                >
                  {formatRM(collectionReport.grandTotals.totalOutstanding)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  Expected minus Actual
                </p>
              </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-blue-50/50 print:p-2">
                <p className="text-xs font-medium text-blue-900">
                  Overall Collection Rate
                </p>
                <p className="text-lg font-bold font-mono tabular-nums text-blue-900 mt-1 print:text-sm">
                  {collectionReport.collectionRatePct.toFixed(1)}%
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  Actual / Expected
                </p>
              </div>
            </div>
          </section>
            </>
          )}
        </div>
      )}

      {/* SUB-VIEW 2: STUDENT OUTSTANDING DEFAULTERS REPORT */}
      {subView === 'defaulters' && (
        <div className="space-y-5 print:space-y-3">
          {/* Summary Header */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 print:border-slate-400 print:rounded-none print:p-2.5 print:break-inside-avoid">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 print:grid-cols-5 print:gap-2">
              <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/60 print:p-2">
                <p className="text-xs font-medium text-slate-500 print:text-[10px]">
                  Total Defaulters
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-slate-900 mt-1 print:text-sm">
                  {defaulterStats.totalCount}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  Sorted highest arrears first
                </p>
              </div>

              <div className="border border-red-200 rounded-lg p-3 bg-red-50/50 print:p-2">
                <p className="text-xs font-semibold text-red-800 print:text-[10px]">
                  CRITICAL
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-red-700 mt-1 print:text-sm">
                  {defaulterStats.criticalCount}
                </p>
                <p className="text-[11px] text-red-700/80 mt-0.5 print:text-[9px]">
                  ≥ RM 1,000 or ≥ 4 mos
                </p>
              </div>

              <div className="border border-orange-200 rounded-lg p-3 bg-orange-50/50 print:p-2">
                <p className="text-xs font-semibold text-orange-800 print:text-[10px]">
                  HIGH
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-orange-700 mt-1 print:text-sm">
                  {defaulterStats.highCount}
                </p>
                <p className="text-[11px] text-orange-700/80 mt-0.5 print:text-[9px]">
                  RM 500–999 or 2–3 mos
                </p>
              </div>

              <div className="border border-amber-200 rounded-lg p-3 bg-amber-50/50 print:p-2">
                <p className="text-xs font-semibold text-amber-800 print:text-[10px]">
                  MODERATE
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-amber-700 mt-1 print:text-sm">
                  {defaulterStats.moderateCount}
                </p>
                <p className="text-[11px] text-amber-700/80 mt-0.5 print:text-[9px]">
                  &gt; RM 0 and &lt; RM 500
                </p>
              </div>

              <div className="border border-slate-200 rounded-lg p-3 bg-red-50/40 print:p-2">
                <p className="text-xs font-medium text-red-800 print:text-[10px]">
                  Total Recoverable Arrears
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-red-700 mt-1 print:text-sm">
                  {formatRM(defaulterStats.totalRecoverableArrears)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  Filtered scope total
                </p>
              </div>
            </div>
          </section>

          {/* Arrears Summary by Resident Status & Check-Out Reason */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:break-inside-avoid">
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900 tracking-wide uppercase print:text-xs">
                  Arrears Summary by Resident Status &amp; Check-Out Reason
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 print:text-[9px]">
                  Breakdown of outstanding arrears across active residents vs. checked-out departure categories · {defaulterFilterSummaryText}
                </p>
              </div>
              <span className="text-xs font-mono font-semibold tabular-nums text-slate-700 print:text-[10px]">
                Total: {formatRM(defaulterBreakdown.grandTotalArrears)}
              </span>
            </div>

            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full text-left border-collapse text-xs print:text-[9.5px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                    <th className="px-4 py-2 font-semibold print:px-2 print:py-1">
                      Resident Status / Check-Out Category
                    </th>
                    <th className="px-4 py-2 font-semibold text-right whitespace-nowrap print:px-2 print:py-1">
                      Defaulter Count
                    </th>
                    <th className="px-4 py-2 font-semibold text-right whitespace-nowrap print:px-2 print:py-1">
                      Total Arrears (RM)
                    </th>
                    <th className="px-4 py-2 font-semibold text-right whitespace-nowrap print:px-2 print:py-1">
                      % Share
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(() => {
                    const dotColorMap: Record<
                      'emerald' | 'red' | 'orange' | 'slate' | 'blue' | 'amber',
                      string
                    > = {
                      emerald: 'bg-emerald-600',
                      red: 'bg-red-600',
                      orange: 'bg-orange-500',
                      slate: 'bg-slate-500',
                      blue: 'bg-blue-700',
                      amber: 'bg-amber-500',
                    };
                    const renderPrimaryRow = (
                      item: typeof defaulterBreakdown.activeRow
                    ) => (
                      <tr
                        key={item.key}
                        className="bg-slate-100 font-semibold text-slate-900 border-b border-slate-200 print:bg-slate-100"
                      >
                        <td className="px-4 py-2 print:px-2 print:py-1">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${dotColorMap[item.tone]}`}
                              aria-hidden="true"
                            />
                            <span>{item.label}</span>
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums print:px-2 print:py-1">
                          {item.count}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap print:px-2 print:py-1">
                          {formatRM(item.arrears)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap print:px-2 print:py-1">
                          {item.sharePct.toFixed(1)}%
                        </td>
                      </tr>
                    );

                    const renderBreakdownSubRow = (
                      item: typeof defaulterBreakdown.activeRow
                    ) => (
                      <tr
                        key={item.key}
                        className="bg-white hover:bg-slate-50/70 transition-colors"
                      >
                        <td className="pl-8 pr-4 py-1.5 text-xs text-slate-600 print:pl-5 print:pr-2 print:py-1 print:text-[9px]">
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="text-slate-400 font-mono select-none"
                              aria-hidden="true"
                            >
                              ↳
                            </span>
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotColorMap[item.tone]}`}
                              aria-hidden="true"
                            />
                            <span>{item.label}</span>
                          </span>
                        </td>
                        <td className="px-4 py-1.5 text-right font-mono tabular-nums text-xs text-slate-600 print:px-2 print:py-1 print:text-[9px]">
                          {item.count}
                        </td>
                        <td
                          className={`px-4 py-1.5 text-right font-mono tabular-nums text-xs whitespace-nowrap print:px-2 print:py-1 print:text-[9px] ${
                            item.arrears > 0.009
                              ? 'text-slate-700 font-medium'
                              : 'text-slate-400'
                          }`}
                        >
                          {formatRM(item.arrears)}
                        </td>
                        <td className="px-4 py-1.5 text-right font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap print:px-2 print:py-1 print:text-[9px]">
                          {item.sharePct.toFixed(1)}%
                        </td>
                      </tr>
                    );

                    return (
                      <>
                        {renderPrimaryRow(defaulterBreakdown.activeRow)}
                        {renderPrimaryRow(defaulterBreakdown.checkedOutSubtotal)}
                        {defaulterBreakdown.checkedOutRows.map(
                          renderBreakdownSubRow
                        )}
                        {defaulterBreakdown.suspendedRow.count > 0 &&
                          renderPrimaryRow(defaulterBreakdown.suspendedRow)}
                      </>
                    );
                  })()}
                </tbody>
                <tfoot>
                  <tr className="bg-red-50/70 border-t-2 border-slate-300 font-bold text-red-800 print:bg-slate-200 print:border-slate-500 print:text-slate-900">
                    <td className="px-4 py-2.5 uppercase text-xs print:px-2 print:py-1.5 print:text-[9.5px]">
                      Grand Total Outstanding Arrears (RM)
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums print:px-2 print:py-1.5">
                      {defaulterBreakdown.grandTotalCount}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-2 print:py-1.5">
                      {formatRM(defaulterBreakdown.grandTotalArrears)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-2 print:py-1.5">
                      {defaulterBreakdown.grandTotalSharePct.toFixed(1)}%
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>

          {/* Defaulters Table */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:overflow-visible">
            {filteredDefaulters.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <AlertTriangle className="w-7 h-7 text-emerald-600 mx-auto" />
                <p className="text-sm font-semibold text-slate-900">
                  No Outstanding Defaulters Match Current Filters
                </p>
                <p className="text-xs text-slate-500">
                  Adjust the Hostel Location, Resident Status, Check-Out Reason, or Severity Tier filters above to inspect other accounts.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs print:text-[10px] print:leading-tight">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Rank (#)
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Severity
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1 print:whitespace-normal">
                        Student Name &amp; ID / IC
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Phone
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Status
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Unit
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1 print:whitespace-normal">
                        Unpaid / Partial Months
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Monthly Rate
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Expected
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Paid / Last Date
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Outstanding Balance
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredDefaulters.map((row) => {
                      const severityClass =
                        row.severity === 'Critical'
                          ? 'bg-red-100 text-red-800 border-red-300'
                          : row.severity === 'High'
                            ? 'bg-orange-100 text-orange-800 border-orange-300'
                            : 'bg-amber-100 text-amber-800 border-amber-300';

                      return (
                        <tr
                          key={row.student.studentId}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="px-3 py-2.5 font-mono font-bold tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1">
                            #{row.rank}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            <span
                              className={`inline-block px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide rounded border print:text-[9px] print:px-1 ${severityClass}`}
                            >
                              {row.severity}
                            </span>
                            <span className="block text-[10px] font-mono tabular-nums text-slate-500 mt-0.5 print:text-[9px]">
                              ~{row.monthsOverdue} mo(s)
                            </span>
                          </td>
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1 print:whitespace-normal print:max-w-[180px]">
                            <div className="font-semibold text-slate-900 print:whitespace-normal print:break-words">
                              {row.student.fullName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 print:text-[9px] print:whitespace-normal print:break-words">
                              {row.student.studentId}
                              {row.student.icNumber
                                ? ` · ${row.student.icNumber}`
                                : ''}{' '}
                              · {row.student.program}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1 print:max-w-[135px]">
                            <div className="font-mono text-slate-800 whitespace-nowrap">
                              {row.student.phone || '—'}
                            </div>
                            {row.student.emergencyContact && (
                              <div className="text-[11px] text-slate-500 truncate max-w-[180px] print:max-w-[130px] print:whitespace-normal print:text-[9px]">
                                {row.student.emergencyContact}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1 print:whitespace-normal">
                            <span
                              className={`inline-block px-2 py-0.5 text-[10px] font-semibold rounded border print:text-[9px] print:px-1 ${
                                row.student.status === 'Active'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : row.student.status === 'Checked-Out'
                                    ? 'bg-slate-100 text-slate-700 border-slate-300'
                                    : 'bg-red-50 text-red-800 border-red-200'
                              }`}
                            >
                              {row.student.status}
                            </span>
                            {row.student.status === 'Checked-Out' &&
                              resolveCheckOutReason(row.student.checkOutReason) && (
                                <span
                                  className={`mt-1 block w-fit px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[9px] print:px-1 ${getCheckOutReasonBadgeStyle(
                                    row.student.checkOutReason
                                  )}`}
                                  title={
                                    row.student.checkOutNotes
                                      ? `${row.student.checkOutReason}: ${row.student.checkOutNotes}`
                                      : row.student.checkOutReason
                                  }
                                >
                                  {getCheckOutReasonShortLabel(
                                    row.student.checkOutReason
                                  )}
                                </span>
                              )}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1 print:whitespace-normal">
                            <div className="font-mono font-medium text-slate-900">
                              {row.currentOrLastUnit}
                            </div>
                            <div className="text-[11px] text-slate-500 print:text-[9px]">
                              {row.hostelLocation === 'Nilai Square'
                                ? 'Nilai Square (NSQ)'
                                : row.hostelLocation}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 max-w-[240px] print:px-1.5 print:py-1 print:max-w-[160px] print:whitespace-normal">
                            <div className="text-[11px] font-medium text-slate-800 print:text-[9px] print:leading-tight">
                              {row.unpaidMonthsBreakdown}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {formatRM(row.monthlyRate)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {formatRM(row.totalExpected)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1">
                            <div className="text-emerald-700 font-medium">
                              {formatRM(row.totalPaid)}
                            </div>
                            <div
                              className={`text-[11px] print:text-[9px] mt-0.5 ${
                                row.lastPaymentDate
                                  ? 'text-slate-500'
                                  : 'text-red-700 font-medium'
                              }`}
                            >
                              {row.lastPaymentDate
                                ? row.lastPaymentDate
                                : 'Never Paid'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-red-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {formatRM(row.outstandingBalance)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 border-t-2 border-slate-300 font-semibold text-slate-900 print:bg-slate-100">
                      <td
                        colSpan={8}
                        className="px-3 py-2.5 text-right uppercase text-xs print:text-[10px] print:px-1.5 print:py-1"
                      >
                        Grand Total Outstanding ({defaulterStats.totalCount} resident
                        {defaulterStats.totalCount === 1 ? '' : 's'})
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1">
                        {formatRM(
                          filteredDefaulters.reduce(
                            (sum, r) => sum + r.totalExpected,
                            0
                          )
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap print:px-1.5 print:py-1">
                        {formatRM(
                          filteredDefaulters.reduce(
                            (sum, r) => sum + r.totalPaid,
                            0
                          )
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-red-700 whitespace-nowrap print:px-1.5 print:py-1">
                        {formatRM(defaulterStats.totalRecoverableArrears)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-VIEW 3: DEPOSIT & HOSTEL REGISTRATION FEE SUMMARY */}
      {subView === 'upfrontFees' && (
        <div className="space-y-5 print:space-y-3">
          {/* Summary KPI Strip */}
          <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3.5 print:border-slate-400 print:rounded-none print:p-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5 print:grid-cols-5 print:gap-2">
              <div className="border border-blue-200 rounded-lg p-3.5 bg-white print:p-2">
                <p className="text-xs font-medium text-blue-900">
                  Refundable Deposits Held (Liability — RM)
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-blue-900 mt-1 print:text-sm">
                  {formatRM(upfrontFeeReport.totals.totalDepositHeld)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  {upfrontFeeReport.totals.checkedOutHeldClearanceCount > 0
                    ? `${upfrontFeeReport.totals.checkedOutHeldClearanceCount} checked-out (${formatRM(upfrontFeeReport.totals.checkedOutHeldClearanceRM)}) pending clearance`
                    : 'Refundable upon resident checkout'}
                </p>
              </div>

              <div className="border border-amber-200 rounded-lg p-3.5 bg-amber-50/50 print:p-2">
                <p className="text-xs font-medium text-amber-900">
                  Forfeited Deposits (GIS Revenue — RM)
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-amber-800 mt-1 print:text-sm">
                  {formatRM(upfrontFeeReport.totals.totalDepositForfeited)}
                </p>
                <p className="text-[11px] text-amber-800/80 mt-0.5 print:text-[9px]">
                  {upfrontFeeReport.forfeitedDepositRows.length} forfeited deposit(s) retained by GIS
                </p>
              </div>

              <div className="border border-slate-200 rounded-lg p-3.5 bg-slate-50/60 print:p-2">
                <p className="text-xs font-medium text-slate-700">
                  Refunded Deposits (Returned — RM)
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-slate-800 mt-1 print:text-sm">
                  {formatRM(upfrontFeeReport.totals.totalDepositRefunded)}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5 print:text-[9px]">
                  {upfrontFeeReport.refundedDepositRows.length} deposit(s) returned to residents
                </p>
              </div>

              <div className="border border-teal-200 rounded-lg p-3.5 bg-teal-50/40 print:p-2">
                <p className="text-xs font-medium text-teal-900">
                  Hostel Registration Fees Collected (GIS Revenue — RM)
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-teal-800 mt-1 print:text-sm">
                  {formatRM(upfrontFeeReport.totals.totalRegFeePaid)}
                </p>
                <p className="text-[11px] text-slate-600 font-mono tabular-nums mt-0.5 print:text-[9px]">
                  of {formatRM(upfrontFeeReport.totals.totalExpectedRegFee)} · Pending:{' '}
                  <span className="font-semibold text-red-700">
                    {formatRM(upfrontFeeReport.totals.totalRegFeePending)}
                  </span>
                </p>
              </div>

              <div className="border-2 border-emerald-500 rounded-lg p-3.5 bg-emerald-50/80 shadow-xs print:p-2">
                <p className="text-xs font-bold text-emerald-950">
                  Total Usable Non-Refundable GIS Funds (RM)
                </p>
                <p className="text-xl font-bold font-mono tabular-nums text-emerald-800 mt-1 print:text-sm">
                  {formatRM(upfrontFeeReport.totals.totalNonRefundableGisFunds)}
                </p>
                <p className="text-[11px] text-emerald-800 font-medium mt-0.5 print:text-[9px]">
                  Forfeited Deposits + Reg. Fees Collected
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs text-slate-600 tabular-nums print:text-[9px]">
              <span>
                Residents Listed:{' '}
                <strong className="text-slate-900">
                  {upfrontFeeReport.totals.residentCount}
                </strong>
              </span>
              <span>
                Deposits Collected / Expected:{' '}
                <strong className="font-mono text-blue-900">
                  {formatRM(upfrontFeeReport.totals.totalDepositPaid)}
                </strong>{' '}
                / {formatRM(upfrontFeeReport.totals.totalExpectedDeposit)}
              </span>
              <span>
                Pending Deposit / Reg. Fee Balances:{' '}
                <strong
                  className={`font-mono ${
                    upfrontFeeReport.totals.totalCombinedPending > 0.009
                      ? 'text-red-700'
                      : 'text-emerald-700'
                  }`}
                >
                  {formatRM(upfrontFeeReport.totals.totalCombinedPending)}
                </strong>{' '}
                ({upfrontFeeReport.totals.pendingResidentsCount} resident(s))
              </span>
            </div>
          </section>

          {/* Table A: Forfeited Deposits (Usable by GIS) */}
          <section className="bg-white border border-amber-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:overflow-visible">
            <div className="px-4 sm:px-5 py-3.5 border-b border-amber-200 bg-amber-50/60 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100 print:border-slate-300">
              <div>
                <h3 className="font-display text-sm font-bold text-amber-950 tracking-wide uppercase print:text-xs print:text-slate-900">
                  Table A — Forfeited Deposits (Usable by GIS)
                </h3>
                <p className="text-xs text-amber-900/80 mt-0.5 print:text-[10px] print:text-slate-600">
                  Forfeited security deposits retained as non-refundable GIS funds ·{' '}
                  {upfrontFeeReport.forfeitedDepositRows.length} resident(s)
                </p>
              </div>
              <span className="text-xs font-mono font-bold tabular-nums text-amber-900 print:text-[10px] print:text-slate-900">
                Total: {formatRM(upfrontFeeReport.totals.totalDepositForfeited)}
              </span>
            </div>

            {upfrontFeeReport.forfeitedDepositRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 print:p-3">
                No forfeited deposits match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs print:text-[9px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Student Name &amp; ID
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Unit
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Check-Out Reason
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Forfeited Amount (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Date Forfeited
                      </th>
                      <th className="px-3 py-2.5 font-semibold min-w-[220px] print:px-1.5 print:py-1">
                        Forfeiture Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {upfrontFeeReport.forfeitedDepositRows.map((row) => {
                      const reason = resolveCheckOutReason(
                        row.student.checkOutReason
                      );
                      return (
                        <tr
                          key={row.student.studentId}
                          className="hover:bg-amber-50/30 transition-colors"
                        >
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1">
                            <div className="font-semibold text-slate-900">
                              {row.student.fullName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 print:text-[8px]">
                              {row.student.studentId} · {row.student.status}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            <div className="font-mono font-medium text-slate-900">
                              {row.unitCode}
                            </div>
                            <div className="text-[11px] text-slate-500 print:text-[8px]">
                              {row.hostelLocation === 'Nilai Square'
                                ? 'Nilai Square (NSQ)'
                                : row.hostelLocation}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            {reason ? (
                              <span
                                className={`inline-block px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[8px] ${getCheckOutReasonBadgeStyle(
                                  reason
                                )}`}
                              >
                                {getCheckOutReasonShortLabel(reason)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-amber-900 whitespace-nowrap print:px-1.5 print:py-1">
                            {formatRM(row.depositPaid)}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {row.depositDispositionDate || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 print:px-1.5 print:py-1">
                            {row.depositDispositionNotes || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-amber-50/70 border-t-2 border-amber-300 font-bold text-amber-950 print:bg-slate-100 print:border-slate-400 print:text-slate-900">
                      <td
                        colSpan={3}
                        className="px-3 py-2.5 text-right uppercase text-xs print:px-1.5 print:py-1.5 print:text-[9px]"
                      >
                        Total Forfeited Deposits — Usable by GIS (RM)
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalDepositForfeited)}
                      </td>
                      <td colSpan={2} className="px-3 py-2.5 print:px-1.5 print:py-1.5" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

          {/* Table B: Refunded Deposits (Returned to Students) */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:overflow-visible">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900 tracking-wide uppercase print:text-xs">
                  Table B — Refunded Deposits (Returned to Students)
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 print:text-[10px]">
                  Itemized schedule of security deposits returned to checked-out or departing residents ·{' '}
                  {upfrontFeeReport.refundedDepositRows.length} resident(s)
                </p>
              </div>
              <span className="text-xs font-mono font-bold tabular-nums text-slate-800 print:text-[10px]">
                Total: {formatRM(upfrontFeeReport.totals.totalDepositRefunded)}
              </span>
            </div>

            {upfrontFeeReport.refundedDepositRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 print:p-3">
                No refunded deposits match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs print:text-[9px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Student Name &amp; ID
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Unit
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Check-Out Reason
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Refunded Amount (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Refund Date
                      </th>
                      <th className="px-3 py-2.5 font-semibold min-w-[220px] print:px-1.5 print:py-1">
                        Refund Voucher / Approval Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {upfrontFeeReport.refundedDepositRows.map((row) => {
                      const reason = resolveCheckOutReason(
                        row.student.checkOutReason
                      );
                      return (
                        <tr
                          key={row.student.studentId}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1">
                            <div className="font-semibold text-slate-900">
                              {row.student.fullName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 print:text-[8px]">
                              {row.student.studentId} · {row.student.status}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            <div className="font-mono font-medium text-slate-900">
                              {row.unitCode}
                            </div>
                            <div className="text-[11px] text-slate-500 print:text-[8px]">
                              {row.hostelLocation === 'Nilai Square'
                                ? 'Nilai Square (NSQ)'
                                : row.hostelLocation}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            {reason ? (
                              <span
                                className={`inline-block px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[8px] ${getCheckOutReasonBadgeStyle(
                                  reason
                                )}`}
                              >
                                {getCheckOutReasonShortLabel(reason)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-semibold tabular-nums text-slate-900 whitespace-nowrap print:px-1.5 print:py-1">
                            {formatRM(row.depositPaid)}
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {row.depositDispositionDate || '—'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-700 print:px-1.5 print:py-1">
                            {row.depositDispositionNotes || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900 print:bg-slate-100 print:border-slate-400">
                      <td
                        colSpan={3}
                        className="px-3 py-2.5 text-right uppercase text-xs print:px-1.5 print:py-1.5 print:text-[9px]"
                      >
                        Total Refunded Deposits (RM)
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalDepositRefunded)}
                      </td>
                      <td colSpan={2} className="px-3 py-2.5 print:px-1.5 print:py-1.5" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

          {/* Table C: Pending Deposit Clearance & Unpaid Upfront Balances */}
          <section className="bg-white border border-red-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:overflow-visible">
            <div className="px-4 sm:px-5 py-3.5 border-b border-red-200 bg-red-50/40 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100 print:border-slate-300">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900 tracking-wide uppercase print:text-xs">
                  Table C — Pending Deposit Clearance &amp; Unpaid Upfront Balances
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 print:text-[10px]">
                  Checked-out students with held deposits awaiting refund/forfeiture clearance plus residents owing deposit or registration fees ·{' '}
                  {upfrontFeeReport.pendingClearanceAndBalanceRows.length} resident(s)
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-mono font-bold tabular-nums print:text-[10px]">
                <span className="text-amber-900">
                  Awaiting Clearance:{' '}
                  {formatRM(upfrontFeeReport.totals.checkedOutHeldClearanceRM)}
                </span>
                <span className="text-red-700">
                  Unpaid Upfront:{' '}
                  {formatRM(upfrontFeeReport.totals.totalCombinedPending)}
                </span>
              </div>
            </div>

            {upfrontFeeReport.pendingClearanceAndBalanceRows.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 print:p-3">
                No checked-out deposits awaiting clearance and no unpaid deposit or registration fee balances match the current filters.
              </div>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs print:text-[8.5px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Student Name &amp; ID
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Unit
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Status / Reason
                      </th>
                      <th className="px-3 py-2.5 font-semibold whitespace-nowrap print:px-1.5 print:py-1">
                        Clearance / Balance Flag
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Held Deposit (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Pending Deposit (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Pending Reg. Fee (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1">
                        Total Unpaid (RM)
                      </th>
                      <th className="px-3 py-2.5 font-semibold min-w-[160px] print:px-1.5 print:py-1">
                        Notes
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {upfrontFeeReport.pendingClearanceAndBalanceRows.map((row) => {
                      const isCheckedOutHeld =
                        row.student.status === 'Checked-Out' &&
                        row.depositPaid > 0.009 &&
                        row.depositDisposition === 'Held';
                      const reason = resolveCheckOutReason(
                        row.student.checkOutReason
                      );
                      return (
                        <tr
                          key={row.student.studentId}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1">
                            <div className="font-semibold text-slate-900">
                              {row.student.fullName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 print:text-[8px]">
                              {row.student.studentId} · {row.occupantType}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            <div className="font-mono font-medium text-slate-900">
                              {row.unitCode}
                            </div>
                            <div className="text-[11px] text-slate-500 print:text-[8px]">
                              {row.hostelLocation === 'Nilai Square'
                                ? 'Nilai Square (NSQ)'
                                : row.hostelLocation}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1">
                            <span
                              className={`font-medium ${
                                row.student.status === 'Active'
                                  ? 'text-emerald-700'
                                  : row.student.status === 'Checked-Out'
                                    ? 'text-slate-700'
                                    : 'text-red-700'
                              }`}
                            >
                              {row.student.status}
                            </span>
                            {row.student.status === 'Checked-Out' && reason && (
                              <span
                                className={`mt-1 block w-fit px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[7.5px] ${getCheckOutReasonBadgeStyle(
                                  reason
                                )}`}
                              >
                                {getCheckOutReasonShortLabel(reason)}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1">
                            <div className="flex flex-col items-start gap-1">
                              {isCheckedOutHeld && (
                                <span className="inline-block px-1.5 py-0.5 text-[10px] font-semibold rounded border bg-amber-50 text-amber-900 border-amber-200 print:text-[7.5px]">
                                  Deposit Clearance Pending (Held)
                                </span>
                              )}
                              {row.hasPending && (
                                <span className="inline-block px-1.5 py-0.5 text-[10px] font-semibold rounded border bg-red-50 text-red-800 border-red-200 print:text-[7.5px]">
                                  Unpaid Deposit / Reg. Fee
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1">
                            {isCheckedOutHeld ? (
                              <span className="font-semibold text-amber-900">
                                {formatRM(row.depositPaid)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1">
                            {row.depositPending > 0.009 ? (
                              <span className="font-semibold text-red-700">
                                {formatRM(row.depositPending)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1">
                            {row.regFeePending > 0.009 ? (
                              <span className="font-semibold text-red-700">
                                {formatRM(row.regFeePending)}
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-bold tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1">
                            {row.totalUpfrontPending > 0.009
                              ? formatRM(row.totalUpfrontPending)
                              : 'RM 0.00'}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 print:px-1.5 print:py-1">
                            {row.upfrontFeeNotes ||
                              row.student.checkOutNotes ||
                              '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold text-slate-900 print:bg-slate-100 print:border-slate-400">
                      <td
                        colSpan={4}
                        className="px-3 py-2.5 text-right uppercase text-xs print:px-1.5 print:py-1.5 print:text-[9px]"
                      >
                        Totals ({upfrontFeeReport.pendingClearanceAndBalanceRows.length}{' '}
                        resident
                        {upfrontFeeReport.pendingClearanceAndBalanceRows.length === 1
                          ? ''
                          : 's'}
                        )
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-amber-900 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.checkedOutHeldClearanceRM)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalDepositPending)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalRegFeePending)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalCombinedPending)}
                      </td>
                      <td className="px-3 py-2.5 print:px-1.5 print:py-1.5" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

          {/* Table D: Complete Resident Deposit & Registration Fee Schedule */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden print:border-slate-400 print:rounded-none print:overflow-visible">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4 flex-wrap print:px-2 print:py-1.5 print:bg-slate-100">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900 tracking-wide uppercase print:text-xs">
                  Table D — Complete Resident Deposit &amp; Registration Fee Schedule
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 print:text-[10px]">
                  {upfrontFeeReport.totals.residentCount} resident(s) ·{' '}
                  {upfrontFeeReport.totals.pendingResidentsCount} with pending upfront fees
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-mono tabular-nums print:text-[10px]">
                <span className="text-slate-600">
                  Pending:{' '}
                  <strong className="text-red-700">
                    {formatRM(upfrontFeeReport.totals.totalCombinedPending)}
                  </strong>
                </span>
                <span className="text-slate-600">
                  GIS Usable:{' '}
                  <strong className="text-emerald-700">
                    {formatRM(upfrontFeeReport.totals.totalNonRefundableGisFunds)}
                  </strong>
                </span>
              </div>
            </div>
            {upfrontFeeReport.rows.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Wallet className="w-7 h-7 text-slate-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-900">
                  No Residents Match Current Upfront Fee Filters
                </p>
                <p className="text-xs text-slate-500">
                  Adjust Hostel Location, Resident Status, or Upfront Fee Filter above.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full text-left border-collapse text-xs print:text-[8.5px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase print:bg-slate-100">
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1.5">
                        Resident Name &amp; ID
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1.5">
                        Unit / Hostel
                      </th>
                      <th className="px-3 py-3 font-semibold whitespace-nowrap print:px-1.5 print:py-1.5">
                        Status
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Exp. Deposit
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Deposit Paid / Disp.
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Deposit Bal / Status
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Exp. Reg. Fee
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Reg. Fee Paid
                      </th>
                      <th className="px-3 py-3 font-semibold text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                        Reg. Bal / Status
                      </th>
                      <th className="px-3 py-3 font-semibold min-w-[180px] print:px-1.5 print:py-1.5">
                        Notes &amp; Disposition Remarks
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {upfrontFeeReport.rows.map((row) => {
                      const renderStatusBadge = (
                        feeStatus: UpfrontFeeStatus,
                        pending: number
                      ) => {
                        const badgeClass =
                          feeStatus === 'Paid'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : feeStatus === 'Waived'
                              ? 'bg-slate-100 text-slate-600 border-slate-200'
                              : feeStatus === 'Partial'
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : 'bg-red-50 text-red-800 border-red-200';
                        return (
                          <div className="flex flex-col items-end gap-0.5">
                            {pending > 0.009 && (
                              <span className="font-mono font-semibold text-red-700 tabular-nums">
                                {formatRM(pending)}
                              </span>
                            )}
                            <span
                              className={`inline-block px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[7.5px] print:px-1 ${badgeClass}`}
                            >
                              {feeStatus}
                            </span>
                          </div>
                        );
                      };

                      const dispositionBadgeClass =
                        row.depositDisposition === 'Forfeited'
                          ? 'bg-amber-50 text-amber-900 border-amber-200'
                          : row.depositDisposition === 'Refunded'
                            ? 'bg-slate-100 text-slate-700 border-slate-200'
                            : 'bg-blue-50 text-blue-800 border-blue-200';
                      const dispositionLabel =
                        row.depositDisposition === 'Forfeited'
                          ? 'Forfeited (GIS Fund)'
                          : row.depositDisposition === 'Refunded'
                            ? 'Refunded'
                            : 'Held';

                      return (
                        <tr
                          key={row.student.studentId}
                          className="hover:bg-slate-50/80 transition-colors"
                        >
                          <td className="px-3 py-2.5 print:px-1.5 print:py-1.5">
                            <div className="font-semibold text-slate-900">
                              {row.student.fullName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 print:text-[7.5px]">
                              {row.student.studentId} · {row.occupantType}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1.5">
                            <div className="font-mono font-medium text-slate-900">
                              {row.unitCode}
                            </div>
                            <div className="text-[11px] text-slate-500 print:text-[7.5px]">
                              {row.hostelLocation === 'Nilai Square'
                                ? 'Nilai Square (NSQ)'
                                : row.hostelLocation}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap print:px-1.5 print:py-1.5">
                            <span
                              className={`font-medium ${
                                row.student.status === 'Active'
                                  ? 'text-emerald-700'
                                  : row.student.status === 'Checked-Out'
                                    ? 'text-slate-600'
                                    : 'text-red-700'
                              }`}
                            >
                              {row.student.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                            {formatRM(row.expectedDeposit)}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                            <div className="font-mono tabular-nums text-blue-900 font-medium">
                              {formatRM(row.depositPaid)}
                            </div>
                            {(row.depositPaid > 0 ||
                              row.depositDisposition !== 'Held') && (
                              <span
                                className={`inline-block mt-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded border print:text-[7.5px] print:px-1 ${dispositionBadgeClass}`}
                              >
                                {dispositionLabel}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                            {renderStatusBadge(
                              row.depositStatus,
                              row.depositPending
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                            {formatRM(row.expectedRegFee)}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800 font-medium whitespace-nowrap print:px-1.5 print:py-1.5">
                            {formatRM(row.regFeePaid)}
                          </td>
                          <td className="px-3 py-2.5 text-right whitespace-nowrap print:px-1.5 print:py-1.5">
                            {renderStatusBadge(
                              row.regFeeStatus,
                              row.regFeePending
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 print:px-1.5 print:py-1.5">
                            <div className="space-y-0.5">
                              {row.upfrontFeeNotes && (
                                <p className="text-xs text-slate-700 print:text-[8px]">
                                  {row.upfrontFeeNotes}
                                </p>
                              )}
                              {(row.depositDisposition !== 'Held' ||
                                row.depositDispositionDate ||
                                row.depositDispositionNotes) && (
                                <p className="text-[11px] text-amber-900 print:text-[7.5px]">
                                  {row.depositDisposition}
                                  {row.depositDispositionDate
                                    ? ` (${row.depositDispositionDate})`
                                    : ''}
                                  {row.depositDispositionNotes
                                    ? `: ${row.depositDispositionNotes}`
                                    : ''}
                                </p>
                              )}
                              {!row.upfrontFeeNotes &&
                                row.depositDisposition === 'Held' &&
                                !row.depositDispositionDate &&
                                !row.depositDispositionNotes && (
                                  <span className="text-slate-400">—</span>
                                )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50 border-t-2 border-slate-300 font-semibold text-slate-900 print:bg-slate-100">
                      <td
                        colSpan={3}
                        className="px-3 py-2.5 text-right uppercase text-xs print:px-1.5 print:py-1.5"
                      >
                        Totals ({upfrontFeeReport.totals.residentCount} resident
                        {upfrontFeeReport.totals.residentCount === 1 ? '' : 's'})
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalExpectedDeposit)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-blue-900 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalDepositPaid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalDepositPending)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalExpectedRegFee)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-teal-800 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalRegFeePaid)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-red-700 whitespace-nowrap print:px-1.5 print:py-1.5">
                        {formatRM(upfrontFeeReport.totals.totalRegFeePending)}
                      </td>
                      <td className="px-3 py-2.5 text-xs font-mono text-slate-600 print:px-1.5 print:py-1.5">
                        <div>
                          Pending:{' '}
                          <span className="font-bold text-red-700">
                            {formatRM(upfrontFeeReport.totals.totalCombinedPending)}
                          </span>
                        </div>
                        <div>
                          GIS Usable:{' '}
                          <span className="font-bold text-emerald-700">
                            {formatRM(
                              upfrontFeeReport.totals.totalNonRefundableGisFunds
                            )}
                          </span>
                        </div>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
      </div>
    </div>
  );
}
