import {
  calculateStudentBilling,
  getNormalizedStayHistory,
  getTodayISO,
  HOSTEL_OPERATION_START_MONTH,
  HostelLocation,
  Payment,
  Student,
} from '../types/hostel';
import { getStudentMonthlyLedger } from './hostelService';

export type RosterResidenceOption =
  | 'All Residences'
  | 'Apartment Desa Jati 2'
  | 'Nilai Square';

export type RosterResidentScope = 'Active Only' | 'All Residents';
export type RosterOutputFormat = 'xlsx' | 'csv' | 'print';
export type RosterOrientation = 'landscape' | 'portrait';

export interface ResidenceRosterRow {
  no: number;
  fullName: string;
  studentId: string;
  icOrPassport: string;
  residence: string;
  unitBedId: string;
  status: string;
  monthlyRate: number;
  totalBilled: number;
  totalPaidAndWaived: number;
  outstandingBalance: number;
  unpaidMonths: string;
  unpaidMonthCount: number;
}

export interface ResidenceRosterTotals {
  count: number;
  activeCount: number;
  checkedOutCount: number;
  defaulterCount: number;
  monthlyRate: number;
  totalBilled: number;
  totalPaidAndWaived: number;
  outstandingBalance: number;
}

export interface ResidenceRosterDataset {
  residenceOption: RosterResidenceOption;
  residenceLabel: string;
  residenceSlug: string;
  scopeOption: RosterResidentScope;
  scopeLabel: string;
  generatedDateISO: string;
  rows: ResidenceRosterRow[];
  totals: ResidenceRosterTotals;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function formatMoney2(n: number): string {
  return round2(n).toLocaleString('en-MY', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function resolveStudentResidenceForRoster(
  student: Student
): HostelLocation | 'Unassigned' {
  if (
    student.hostelLocation === 'Apartment Desa Jati 2' ||
    student.hostelLocation === 'Nilai Square'
  ) {
    return student.hostelLocation;
  }

  const roomKey = (student.assignedRoomId || '').trim().toUpperCase();
  if (roomKey.startsWith('DJ2')) return 'Apartment Desa Jati 2';
  if (roomKey.startsWith('NSQ')) return 'Nilai Square';

  const history = getNormalizedStayHistory(student);
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const seg = history[i];
    if (
      seg.hostelLocation === 'Apartment Desa Jati 2' ||
      seg.hostelLocation === 'Nilai Square'
    ) {
      return seg.hostelLocation;
    }
    const segRoom = (seg.roomId || '').trim().toUpperCase();
    if (segRoom.startsWith('DJ2')) return 'Apartment Desa Jati 2';
    if (segRoom.startsWith('NSQ')) return 'Nilai Square';
  }

  return 'Unassigned';
}

function resolveUnitBedIdForRoster(student: Student): string {
  const direct = (student.assignedRoomId || '').trim();
  if (direct) return direct;

  const history = getNormalizedStayHistory(student);
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const segRoom = (history[i].roomId || '').trim();
    if (segRoom) return segRoom;
  }

  return 'Unassigned';
}

export function getResidenceSlug(option: RosterResidenceOption): string {
  if (option === 'Apartment Desa Jati 2') return 'Apartment_Desa_Jati_2';
  if (option === 'Nilai Square') return 'Nilai_Square';
  return 'All_Residences';
}

export function buildResidenceRosterDataset(
  students: Student[],
  payments: Payment[],
  residenceOption: RosterResidenceOption,
  scopeOption: RosterResidentScope,
  asOfDate = getTodayISO()
): ResidenceRosterDataset {
  const matching = students
    .filter((s) => {
      if (scopeOption === 'Active Only' && s.status !== 'Active') {
        return false;
      }
      if (residenceOption === 'All Residences') return true;
      return resolveStudentResidenceForRoster(s) === residenceOption;
    })
    .map((student) => {
      const residence = resolveStudentResidenceForRoster(student);
      const unitBedId = resolveUnitBedIdForRoster(student);
      const sortRoomKey = (student.assignedRoomId || '').trim() || unitBedId;
      return { student, residence, unitBedId, sortRoomKey };
    })
    .sort((a, b) => {
      const aUnassigned = !a.sortRoomKey || a.sortRoomKey === 'Unassigned';
      const bUnassigned = !b.sortRoomKey || b.sortRoomKey === 'Unassigned';
      if (aUnassigned !== bUnassigned) return aUnassigned ? 1 : -1;
      const roomCmp = a.sortRoomKey.localeCompare(b.sortRoomKey, undefined, {
        numeric: true,
        sensitivity: 'base',
      });
      if (roomCmp !== 0) return roomCmp;
      return (a.student.fullName || '').localeCompare(
        b.student.fullName || '',
        undefined,
        { sensitivity: 'base' }
      );
    });

  let sumMonthlyRate = 0;
  let sumTotalBilled = 0;
  let sumTotalPaidAndWaived = 0;
  let sumOutstanding = 0;
  let activeCount = 0;
  let checkedOutCount = 0;
  let defaulterCount = 0;

  const rows: ResidenceRosterRow[] = matching.map((item, idx) => {
    const { student, residence, unitBedId } = item;
    const billing = calculateStudentBilling(student, payments, asOfDate);
    const ledger = getStudentMonthlyLedger(student, payments, asOfDate);

    const monthlyRate = round2(billing.effectiveMonthlyFee);
    const totalBilled = round2(billing.totalExpectedRent);
    const totalPaidAndWaived = round2(billing.totalRentCredited);
    const outstandingBalance =
      billing.outstandingBalance > 0.009
        ? round2(billing.outstandingBalance)
        : 0;

    const unpaidList = ledger
      .filter(
        (row) =>
          !row.isAdvanceMonth &&
          row.month >= HOSTEL_OPERATION_START_MONTH &&
          row.balance > 0.009
      )
      .map((row) => row.month);

    const unpaidMonths =
      outstandingBalance > 0.009 && unpaidList.length > 0
        ? unpaidList.join(', ')
        : 'None (Settled)';

    if (student.status === 'Active') {
      activeCount += 1;
    } else {
      checkedOutCount += 1;
    }
    if (outstandingBalance > 0.009) {
      defaulterCount += 1;
    }

    sumMonthlyRate = round2(sumMonthlyRate + monthlyRate);
    sumTotalBilled = round2(sumTotalBilled + totalBilled);
    sumTotalPaidAndWaived = round2(sumTotalPaidAndWaived + totalPaidAndWaived);
    sumOutstanding = round2(sumOutstanding + outstandingBalance);

    return {
      no: idx + 1,
      fullName: (student.fullName || '').trim() || '—',
      studentId: (student.studentId || '').trim() || '—',
      icOrPassport: (student.icNumber || '').trim() || '—',
      residence,
      unitBedId,
      status: student.status || 'Active',
      monthlyRate,
      totalBilled,
      totalPaidAndWaived,
      outstandingBalance,
      unpaidMonths,
      unpaidMonthCount: outstandingBalance > 0.009 ? unpaidList.length : 0,
    };
  });

  const scopeLabel =
    scopeOption === 'Active Only'
      ? 'Active Residents Only'
      : 'All Residents (Active + Checked-Out)';

  return {
    residenceOption,
    residenceLabel: residenceOption,
    residenceSlug: getResidenceSlug(residenceOption),
    scopeOption,
    scopeLabel,
    generatedDateISO: asOfDate,
    rows,
    totals: {
      count: rows.length,
      activeCount,
      checkedOutCount,
      defaulterCount,
      monthlyRate: sumMonthlyRate,
      totalBilled: sumTotalBilled,
      totalPaidAndWaived: sumTotalPaidAndWaived,
      outstandingBalance: sumOutstanding,
    },
  };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const ROSTER_HEADERS = [
  'No.',
  'Full Name',
  'Student ID',
  'IC / Passport',
  'Residence',
  'Unit / Bed ID',
  'Status',
  'Monthly Rate (RM)',
  'Total Billed (RM)',
  'Total Paid & Waived (RM)',
  'Outstanding Balance (RM)',
  'Unpaid Months',
] as const;

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportResidenceRosterCsv(
  dataset: ResidenceRosterDataset
): string {
  const lines: string[] = [];

  lines.push(ROSTER_HEADERS.map(escapeCsvCell).join(','));

  for (const row of dataset.rows) {
    lines.push(
      [
        row.no,
        row.fullName,
        row.studentId,
        row.icOrPassport,
        row.residence,
        row.unitBedId,
        row.status,
        row.monthlyRate.toFixed(2),
        row.totalBilled.toFixed(2),
        row.totalPaidAndWaived.toFixed(2),
        row.outstandingBalance.toFixed(2),
        row.unpaidMonths,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }

  lines.push(
    [
      '',
      'TOTAL',
      `${dataset.totals.count} Residents`,
      '',
      dataset.residenceLabel,
      '',
      '',
      dataset.totals.monthlyRate.toFixed(2),
      dataset.totals.totalBilled.toFixed(2),
      dataset.totals.totalPaidAndWaived.toFixed(2),
      dataset.totals.outstandingBalance.toFixed(2),
      `${dataset.totals.defaulterCount} Owing`,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const filename = `GIS_Hostel_Roster_${dataset.residenceSlug}_${dataset.generatedDateISO}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}

export async function exportResidenceRosterExcel(
  dataset: ResidenceRosterDataset,
  orientation: RosterOrientation
): Promise<string> {
  const excelMod = await import('exceljs');
  const ExcelJS = excelMod.default ?? excelMod;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'GIS Nilai Hostel Management System';
  workbook.created = new Date();

  const sheetTitle =
    dataset.residenceOption === 'Apartment Desa Jati 2'
      ? 'Desa Jati 2 Roster'
      : dataset.residenceOption === 'Nilai Square'
        ? 'Nilai Square Roster'
        : 'All Residences Roster';

  const ws = workbook.addWorksheet(sheetTitle, {
    pageSetup: {
      paperSize: 9, // A4
      orientation,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '1:4',
      horizontalCentered: true,
      margins: {
        left: 0.3,
        right: 0.3,
        top: 0.4,
        bottom: 0.4,
        header: 0.2,
        footer: 0.2,
      },
    },
    views: [{ state: 'frozen', ySplit: 4 }],
  });

  // Column widths tuned to fit cleanly across 1 A4 page wide
  ws.columns =
    orientation === 'portrait'
      ? [
          { key: 'no', width: 5 },
          { key: 'fullName', width: 22 },
          { key: 'studentId', width: 14 },
          { key: 'icOrPassport', width: 15 },
          { key: 'residence', width: 16 },
          { key: 'unitBedId', width: 13 },
          { key: 'status', width: 10 },
          { key: 'monthlyRate', width: 11 },
          { key: 'totalBilled', width: 12 },
          { key: 'totalPaidAndWaived', width: 13 },
          { key: 'outstandingBalance', width: 13 },
          { key: 'unpaidMonths', width: 24 },
        ]
      : [
          { key: 'no', width: 6 },
          { key: 'fullName', width: 28 },
          { key: 'studentId', width: 16 },
          { key: 'icOrPassport', width: 17 },
          { key: 'residence', width: 22 },
          { key: 'unitBedId', width: 15 },
          { key: 'status', width: 12 },
          { key: 'monthlyRate', width: 14 },
          { key: 'totalBilled', width: 15 },
          { key: 'totalPaidAndWaived', width: 16 },
          { key: 'outstandingBalance', width: 16 },
          { key: 'unpaidMonths', width: 30 },
        ];

  const thinBorder = {
    top: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
    left: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
    bottom: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
    right: { style: 'thin' as const, color: { argb: 'FFCBD5E1' } },
  };

  // Row 1: Main Banner
  ws.mergeCells('A1:L1');
  const titleCell = ws.getCell('A1');
  titleCell.value = `GIS Nilai — Student Residence Roster: ${dataset.residenceLabel}`;
  titleCell.font = {
    name: 'Calibri',
    size: 13,
    bold: true,
    color: { argb: 'FFFFFFFF' },
  };
  titleCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1E3A8A' },
  };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 26;

  // Row 2: Subtitle / Metadata Strip
  ws.mergeCells('A2:L2');
  const metaCell = ws.getCell('A2');
  metaCell.value = `Scope: ${dataset.scopeLabel}   |   Generated: ${dataset.generatedDateISO}   |   Total Residents: ${dataset.totals.count}   |   With Arrears: ${dataset.totals.defaulterCount}   |   Total Outstanding: RM ${formatMoney2(dataset.totals.outstandingBalance)}   |   Billing Ledger: May 2025 Onward`;
  metaCell.font = {
    name: 'Calibri',
    size: 9.5,
    bold: true,
    color: { argb: 'FF1E293B' },
  };
  metaCell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' },
  };
  metaCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;

  // Row 3: Compact Spacer
  ws.getRow(3).height = 6;

  // Row 4: Table Headers
  const headerRow = ws.getRow(4);
  headerRow.values = [...ROSTER_HEADERS];
  headerRow.height = 26;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = {
      name: 'Calibri',
      size: 9.5,
      bold: true,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal:
        colNumber === 1 || colNumber === 7
          ? 'center'
          : colNumber >= 8 && colNumber <= 11
            ? 'right'
            : 'left',
      wrapText: true,
    };
    cell.border = thinBorder;
  });

  // Data rows
  const firstDataRow = 5;
  dataset.rows.forEach((row, index) => {
    const excelRow = ws.getRow(firstDataRow + index);
    excelRow.values = [
      row.no,
      row.fullName,
      row.studentId,
      row.icOrPassport,
      row.residence,
      row.unitBedId,
      row.status,
      row.monthlyRate,
      row.totalBilled,
      row.totalPaidAndWaived,
      row.outstandingBalance,
      row.unpaidMonths,
    ];

    const isEven = index % 2 === 1;
    excelRow.eachCell((cell, colNumber) => {
      cell.font = {
        name: 'Calibri',
        size: 9.5,
        color: { argb: 'FF0F172A' },
      };
      if (isEven) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
      cell.border = thinBorder;

      if (colNumber === 1 || colNumber === 7) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (colNumber >= 8 && colNumber <= 11) {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
        cell.numFmt = '#,##0.00';
      } else {
        cell.alignment = {
          vertical: 'middle',
          horizontal: 'left',
          wrapText: colNumber === 2 || colNumber === 5 || colNumber === 12,
        };
      }

      if (colNumber === 11) {
        cell.font = {
          name: 'Calibri',
          size: 9.5,
          bold: row.outstandingBalance > 0.009,
          color: {
            argb: row.outstandingBalance > 0.009 ? 'FFB91C1C' : 'FF047857',
          },
        };
      } else if (colNumber === 12 && row.unpaidMonths === 'None (Settled)') {
        cell.font = {
          name: 'Calibri',
          size: 9,
          color: { argb: 'FF047857' },
        };
      }
    });
  });

  // Bottom Total Summary Row
  const lastDataRow = firstDataRow + dataset.rows.length - 1;
  const totalRowIdx = firstDataRow + dataset.rows.length;
  const totalRow = ws.getRow(totalRowIdx);
  totalRow.height = 23;

  const hasRows = dataset.rows.length > 0;
  totalRow.values = [
    '',
    'TOTAL',
    `${dataset.totals.count} Resident${dataset.totals.count === 1 ? '' : 's'}`,
    '',
    dataset.residenceLabel,
    '',
    '',
    hasRows
      ? {
          formula: `SUM(H${firstDataRow}:H${lastDataRow})`,
          result: dataset.totals.monthlyRate,
        }
      : 0,
    hasRows
      ? {
          formula: `SUM(I${firstDataRow}:I${lastDataRow})`,
          result: dataset.totals.totalBilled,
        }
      : 0,
    hasRows
      ? {
          formula: `SUM(J${firstDataRow}:J${lastDataRow})`,
          result: dataset.totals.totalPaidAndWaived,
        }
      : 0,
    hasRows
      ? {
          formula: `SUM(K${firstDataRow}:K${lastDataRow})`,
          result: dataset.totals.outstandingBalance,
        }
      : 0,
    `${dataset.totals.defaulterCount} Owing / ${dataset.totals.count - dataset.totals.defaulterCount} Settled`,
  ];

  totalRow.eachCell((cell, colNumber) => {
    cell.font = {
      name: 'Calibri',
      size: 10,
      bold: true,
      color: {
        argb:
          colNumber === 11 && dataset.totals.outstandingBalance > 0.009
            ? 'FFB91C1C'
            : 'FF0F172A',
      },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
    cell.border = {
      top: { style: 'medium', color: { argb: 'FF1E293B' } },
      bottom: { style: 'double', color: { argb: 'FF1E293B' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };
    if (colNumber >= 8 && colNumber <= 11) {
      cell.alignment = { vertical: 'middle', horizontal: 'right' };
      cell.numFmt = '#,##0.00';
    } else {
      cell.alignment = { vertical: 'middle', horizontal: 'left' };
    }
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const filename = `GIS_Hostel_Roster_${dataset.residenceSlug}_${dataset.generatedDateISO}.xlsx`;
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, filename);
  return filename;
}
