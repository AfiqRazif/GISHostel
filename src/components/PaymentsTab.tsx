import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Check,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import {
  calculateMonthInstallmentStatus,
  calculateResidentBilling,
  formatRM,
  formatTimestamp,
  generateReceiptNumber,
  getCurrentMonthISO,
  getPaymentBankRef,
  getPaymentReceiptNo,
  getPaymentRecordedBy,
  getPhysicalReceiptStatus,
  getRentRefundWaivedAmount,
  getTodayISO,
  HOSTEL_LOCATIONS,
  HostelLocation,
  isCashPaymentType,
  isPdfReceipt,
  isRentCreditType,
  Payment,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PAYMENT_TYPES,
  PaymentMethod,
  PaymentStatus,
  PaymentType,
  PhysicalReceiptStatus,
  RECORD_PAYMENT_MODES,
  RecordPaymentMode,
  StaffRole,
  Student,
} from '../types/hostel';
import {
  computeBulkArrearsAllocation,
  createBulkArrearsPayment,
  createFirstRegistrationPackagePayment,
  createPayment,
  deletePayment,
  formatMonthShortLabel,
  markPhysicalReceiptIssued,
  updatePayment,
} from '../lib/hostelService';
import {
  dataUrlToBlob,
  extractPdfTextLayer,
  formatFileSize,
  parseBankPdfReceiptText,
  readFileAsDataUrl,
  renderPdfFirstPageToJpegDataUrl,
} from '../lib/pdfReceiptParser';
import { BulkImportModal } from './BulkImportModal';
import { StatusBadge } from './StatusBadge';

const MAX_RECEIPT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_FIRESTORE_PROOF_DATA_URL_CHARS = 920_000; // Fits safely within 1 MiB Firestore document cap

interface ScannedReceiptResult {
  amount: number;
  transactionDate: string;
  billingMonth: string;
  paymentMethod: 'DuitNow QR' | 'Online Transfer' | 'Cash';
  bankRefNo: string;
  payerName: string;
}

function compressReceiptImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.onload = () => {
      const img = new window.Image();
      img.onerror = () => reject(new Error('Invalid or corrupted image file.'));
      img.onload = () => {
        const maxWidth = 900;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const targetWidth = Math.max(1, Math.round(img.width * scale));
        const targetHeight = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for image compression.'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
        resolve(canvas.toDataURL('image/jpeg', 0.7));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export interface PaymentPrefillRequest {
  studentId: string;
  amount: number;
  nonce: number;
}

interface PaymentsTabProps {
  payments: Payment[];
  students: Student[];
  staffEmail: string;
  staffRole: StaffRole;
  loading: boolean;
  prefillRequest?: PaymentPrefillRequest | null;
}

export function PaymentsTab({
  payments,
  students,
  staffEmail,
  staffRole,
  loading,
  prefillRequest,
}: PaymentsTabProps) {
  const isMasterAdmin = staffRole === 'Master Admin';
  const isViewer = staffRole === 'Viewer';
  const [searchQuery, setSearchQuery] = useState('');
  const [locationFilter, setLocationFilter] = useState<'All' | HostelLocation>('All');
  const [statusFilter, setStatusFilter] = useState<'All' | PaymentStatus>('All');
  const [monthFilter, setMonthFilter] = useState<string>('All');
  const [typeFilter, setTypeFilter] = useState<'All' | PaymentType>('All');
  const [receiptFilter, setReceiptFilter] = useState<'All' | PhysicalReceiptStatus>('All');

  // Record Payment modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [selectedStudentId, setSelectedStudentId] = useState('');
  const [residentSearchQuery, setResidentSearchQuery] = useState('');
  const [residentDropdownOpen, setResidentDropdownOpen] = useState(false);
  const residentSearchInputRef = useRef<HTMLInputElement | null>(null);
  const residentComboboxRef = useRef<HTMLDivElement | null>(null);
  const [billingMonth, setBillingMonth] = useState(getCurrentMonthISO());
  const [recordMode, setRecordMode] = useState<RecordPaymentMode>('Monthly Rent');
  const [paymentType, setPaymentType] = useState<PaymentType>('Monthly Rent');
  const [amount, setAmount] = useState('');
  const [pkgDepositAmount, setPkgDepositAmount] = useState('0');
  const [pkgRegFeeAmount, setPkgRegFeeAmount] = useState('0');
  const [pkgFirstMonthRentAmount, setPkgFirstMonthRentAmount] = useState('0');
  const [bulkLumpSumAmount, setBulkLumpSumAmount] = useState('');
  const [bulkStartingMonth, setBulkStartingMonth] = useState(getCurrentMonthISO());
  const [bulkReceiptNo, setBulkReceiptNo] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('DuitNow QR');
  const [bankRefNo, setBankRefNo] = useState('');
  const [paymentDate, setPaymentDate] = useState(getTodayISO());
  const [status, setStatus] = useState<PaymentStatus>('Paid');
  const [notes, setNotes] = useState('');
  const [applyLeniencyWaiver, setApplyLeniencyWaiver] = useState(true);
  const [proofImageData, setProofImageData] = useState<string | null>(null);
  const [receiptMimeType, setReceiptMimeType] = useState<string | null>(null);
  const [receiptFileName, setReceiptFileName] = useState<string | null>(null);
  const [receiptFileSize, setReceiptFileSize] = useState<number | null>(null);
  const [livePdfBlobUrl, setLivePdfBlobUrl] = useState<string | null>(null);
  const [modalPdfPreviewOpen, setModalPdfPreviewOpen] = useState(false);
  const [scanningProof, setScanningProof] = useState(false);
  const [receiptParsedAmount, setReceiptParsedAmount] = useState<number | null>(null);
  const [aiScanInfo, setAiScanInfo] = useState<{
    status: 'verified' | 'warning';
    source?: 'pdf' | 'ai';
    payerName?: string;
    message: string;
  } | null>(null);
  const manualFieldEditsRef = useRef<{
    amount: boolean;
    paymentDate: boolean;
    bankRefNo: boolean;
  }>({ amount: false, paymentDate: false, bankRefNo: false });

  // Edit Payment modal
  const [editingPayment, setEditingPayment] = useState<Payment | null>(null);
  const [editPhysStatus, setEditPhysStatus] =
    useState<PhysicalReceiptStatus>('Pending Issuance');
  const [editPhysNo, setEditPhysNo] = useState('');

  // Delete Payment modal
  const [deletingPayment, setDeletingPayment] = useState<Payment | null>(null);

  // View Proof lightbox modal
  const [viewingProofPayment, setViewingProofPayment] = useState<Payment | null>(null);

  // Mark Physical Receipt Issued modal
  const [issuingReceiptPayment, setIssuingReceiptPayment] = useState<Payment | null>(null);
  const [physicalReceiptNoInput, setPhysicalReceiptNoInput] = useState('');

  // Printable Official Receipt modal
  const [printingPayment, setPrintingPayment] = useState<Payment | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (livePdfBlobUrl) {
        URL.revokeObjectURL(livePdfBlobUrl);
      }
    };
  }, [livePdfBlobUrl]);

  const modalAttachedIsPdf = useMemo(
    () =>
      Boolean(livePdfBlobUrl) ||
      isPdfReceipt({
        proofImageData,
        receiptMimeType,
        receiptFileName,
      }),
    [livePdfBlobUrl, proofImageData, receiptMimeType, receiptFileName]
  );

  const modalPdfBlobUrl = useMemo(() => {
    if (livePdfBlobUrl) return livePdfBlobUrl;
    if (!proofImageData || !isPdfReceipt({ proofImageData, receiptMimeType, receiptFileName })) {
      return null;
    }
    const blob = dataUrlToBlob(proofImageData);
    return blob ? URL.createObjectURL(blob) : null;
  }, [livePdfBlobUrl, proofImageData, receiptMimeType, receiptFileName]);

  useEffect(() => {
    if (!modalPdfBlobUrl || modalPdfBlobUrl === livePdfBlobUrl) return;
    return () => {
      URL.revokeObjectURL(modalPdfBlobUrl);
    };
  }, [modalPdfBlobUrl, livePdfBlobUrl]);

  const viewingProofIsPdf = useMemo(
    () => isPdfReceipt(viewingProofPayment),
    [viewingProofPayment]
  );

  const viewingProofPdfBlobUrl = useMemo(() => {
    if (!viewingProofPayment?.proofImageData || !viewingProofIsPdf) return null;
    if (!viewingProofPayment.proofImageData.startsWith('data:')) {
      return viewingProofPayment.proofImageData;
    }
    const blob = dataUrlToBlob(viewingProofPayment.proofImageData);
    return blob ? URL.createObjectURL(blob) : null;
  }, [viewingProofPayment, viewingProofIsPdf]);

  useEffect(() => {
    if (
      !viewingProofPdfBlobUrl ||
      !viewingProofPayment?.proofImageData?.startsWith('data:')
    ) {
      return;
    }
    return () => {
      URL.revokeObjectURL(viewingProofPdfBlobUrl);
    };
  }, [viewingProofPdfBlobUrl, viewingProofPayment]);

  const sortedStudents = useMemo(() => {
    return [...students].sort((a, b) => {
      if (a.status === 'Active' && b.status !== 'Active') return -1;
      if (a.status !== 'Active' && b.status === 'Active') return 1;
      return a.fullName.localeCompare(b.fullName);
    });
  }, [students]);

  const studentBillingMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof calculateResidentBilling>>();
    for (const s of sortedStudents) {
      map.set(s.studentId, calculateResidentBilling(s, payments));
    }
    return map;
  }, [sortedStudents, payments]);

  const filteredResidentsForModal = useMemo(() => {
    const q = residentSearchQuery.trim().toLowerCase();
    if (!q) return sortedStudents;
    return sortedStudents.filter((s) => {
      const name = s.fullName.toLowerCase();
      const id = s.studentId.toLowerCase();
      const ic = (s.icNumber || '').toLowerCase();
      const room = (s.assignedRoomId || 'unassigned').toLowerCase();
      return (
        name.includes(q) ||
        id.includes(q) ||
        ic.includes(q) ||
        room.includes(q)
      );
    });
  }, [sortedStudents, residentSearchQuery]);

  useEffect(() => {
    if (!showAddModal || selectedStudentId) return;
    const timer = window.setTimeout(() => {
      residentSearchInputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [showAddModal, selectedStudentId]);

  useEffect(() => {
    if (!residentDropdownOpen) return;
    const handleMouseDownOutside = (e: MouseEvent) => {
      if (
        residentComboboxRef.current &&
        !residentComboboxRef.current.contains(e.target as Node)
      ) {
        setResidentDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDownOutside);
    return () => document.removeEventListener('mousedown', handleMouseDownOutside);
  }, [residentDropdownOpen]);

  useEffect(() => {
    if (!prefillRequest) return;
    setFormError(null);
    setEditingPayment(null);
    setPrintingPayment(null);
    setSelectedStudentId(prefillRequest.studentId);
    setResidentSearchQuery('');
    setResidentDropdownOpen(false);
    setBillingMonth(getCurrentMonthISO());
    setRecordMode('Monthly Rent');
    setPaymentType('Monthly Rent');
    setAmount('');
    setBulkLumpSumAmount('');
    setPaymentMethod('DuitNow QR');
    setBankRefNo('');
    setPaymentDate(getTodayISO());
    setStatus('Paid');
    setNotes('Arrears settlement');
    setApplyLeniencyWaiver(true);
    setProofImageData(null);
    setReceiptMimeType(null);
    setReceiptFileName(null);
    setReceiptFileSize(null);
    setLivePdfBlobUrl(null);
    setModalPdfPreviewOpen(false);
    setReceiptParsedAmount(null);
    setAiScanInfo(null);
    manualFieldEditsRef.current = { amount: false, paymentDate: false, bankRefNo: false };
    setShowAddModal(true);
  }, [prefillRequest]);

  const availableMonths = useMemo(() => {
    const set = new Set<string>([getCurrentMonthISO()]);
    payments.forEach((p) => set.add(p.billingMonth));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [payments]);

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments
      .filter((p) =>
        locationFilter === 'All' ? true : p.hostelLocation === locationFilter
      )
      .filter((p) => (statusFilter === 'All' ? true : p.status === statusFilter))
      .filter((p) => (monthFilter === 'All' ? true : p.billingMonth === monthFilter))
      .filter((p) => (typeFilter === 'All' ? true : p.paymentType === typeFilter))
      .filter((p) =>
        receiptFilter === 'All' ? true : getPhysicalReceiptStatus(p) === receiptFilter
      )
      .filter((p) => {
        if (!q) return true;
        const receipt = getPaymentReceiptNo(p).toLowerCase();
        const bankRef = getPaymentBankRef(p).toLowerCase();
        const physNo = (p.physicalReceiptNo || '').toLowerCase();
        return (
          p.studentName.toLowerCase().includes(q) ||
          p.studentId.toLowerCase().includes(q) ||
          p.roomId.toLowerCase().includes(q) ||
          receipt.includes(q) ||
          bankRef.includes(q) ||
          physNo.includes(q) ||
          p.paymentId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const tA = a.updatedAt?.toMillis?.() ?? 0;
        const tB = b.updatedAt?.toMillis?.() ?? 0;
        return tB - tA;
      });
  }, [
    payments,
    locationFilter,
    statusFilter,
    monthFilter,
    typeFilter,
    receiptFilter,
    searchQuery,
  ]);

  const activeModalStudent = useMemo(() => {
    const id = editingPayment ? editingPayment.studentId : selectedStudentId;
    return students.find((s) => s.studentId === id) || null;
  }, [editingPayment, selectedStudentId, students]);

  const installmentPreview = useMemo(() => {
    const activeType = editingPayment ? paymentType : recordMode;
    if (
      !activeModalStudent ||
      !isRentCreditType(activeType as PaymentType)
    ) {
      return null;
    }
    return calculateMonthInstallmentStatus(
      activeModalStudent,
      payments,
      billingMonth,
      Number(amount) || 0,
      editingPayment?.paymentId
    );
  }, [
    activeModalStudent,
    editingPayment,
    paymentType,
    recordMode,
    payments,
    billingMonth,
    amount,
  ]);

  const pkgCombinedTotal = useMemo(() => {
    const dep = Math.max(0, Number(pkgDepositAmount) || 0);
    const reg = Math.max(0, Number(pkgRegFeeAmount) || 0);
    const rent = Math.max(0, Number(pkgFirstMonthRentAmount) || 0);
    return Math.round((dep + reg + rent) * 100) / 100;
  }, [pkgDepositAmount, pkgRegFeeAmount, pkgFirstMonthRentAmount]);

  const bulkAllocationPreview = useMemo(() => {
    if (
      !showAddModal ||
      recordMode !== 'Bulk Arrears / Multi-Month Rent' ||
      !activeModalStudent
    ) {
      return null;
    }
    return computeBulkArrearsAllocation(
      activeModalStudent,
      payments,
      Number(bulkLumpSumAmount) || 0,
      bulkStartingMonth
    );
  }, [
    showAddModal,
    recordMode,
    activeModalStudent,
    payments,
    bulkLumpSumAmount,
    bulkStartingMonth,
  ]);

  const modalAmountMeta = useMemo(() => {
    const round2 = (n: number) => Math.round((n || 0) * 100) / 100;
    const activeBilling = activeModalStudent
      ? studentBillingMap.get(activeModalStudent.studentId) ||
        calculateResidentBilling(activeModalStudent, payments)
      : null;

    let currentOutstanding = 0;
    if (activeBilling) {
      if (recordMode === 'Deposit') {
        currentOutstanding = Math.max(
          0,
          round2(activeBilling.expectedDeposit - activeBilling.depositPaid)
        );
      } else if (recordMode === 'Registration Fee') {
        currentOutstanding = Math.max(
          0,
          round2(
            activeBilling.expectedRegistrationFee - activeBilling.registrationFeePaid
          )
        );
      } else if (recordMode === 'Deposit Refund') {
        currentOutstanding = Math.max(0, activeBilling.depositPaid);
      } else if (recordMode === 'Rent Refund') {
        currentOutstanding = Math.max(0, activeBilling.totalRentPaid);
      } else if (recordMode === 'First Registration Package') {
        const depOS = Math.max(
          0,
          round2(activeBilling.expectedDeposit - activeBilling.depositPaid)
        );
        const regOS = Math.max(
          0,
          round2(
            activeBilling.expectedRegistrationFee - activeBilling.registrationFeePaid
          )
        );
        currentOutstanding = Math.max(
          0,
          round2(activeBilling.outstandingBalance + depOS + regOS)
        );
      } else {
        currentOutstanding = Math.max(0, activeBilling.outstandingBalance);
      }
    }

    const enteredAmount =
      recordMode === 'Bulk Arrears / Multi-Month Rent'
        ? Math.max(0, round2(Number(bulkLumpSumAmount) || 0))
        : recordMode === 'First Registration Package'
          ? pkgCombinedTotal
          : Math.max(0, round2(Number(amount) || 0));

    const hasEnteredValue =
      recordMode === 'Bulk Arrears / Multi-Month Rent'
        ? bulkLumpSumAmount.trim().length > 0
        : recordMode === 'First Registration Package'
          ? pkgCombinedTotal > 0
          : amount.trim().length > 0;

    const remainingOutstandingAfterPayment = Math.max(
      0,
      round2(currentOutstanding - enteredAmount)
    );

    const isReceiptMismatch =
      receiptParsedAmount !== null &&
      receiptParsedAmount > 0 &&
      (!hasEnteredValue || Math.abs(enteredAmount - receiptParsedAmount) > 0.009);

    return {
      activeBilling,
      currentOutstanding,
      enteredAmount,
      hasEnteredValue,
      remainingOutstandingAfterPayment,
      isReceiptMismatch,
    };
  }, [
    activeModalStudent,
    studentBillingMap,
    payments,
    recordMode,
    bulkLumpSumAmount,
    pkgCombinedTotal,
    amount,
    receiptParsedAmount,
  ]);

  const printingReceiptRows = useMemo(() => {
    if (!printingPayment) return [];
    if (!printingPayment.batchReceiptGroupId) return [printingPayment];
    const siblings = payments.filter(
      (p) => p.batchReceiptGroupId === printingPayment.batchReceiptGroupId
    );
    if (siblings.length <= 1) return [printingPayment];
    const typeOrder = (t: string) =>
      t === 'Deposit'
        ? 0
        : t === 'Registration Fee'
          ? 1
          : t === 'Monthly Rent'
            ? 2
            : 3;
    return [...siblings].sort((a, b) => {
      const tCmp = typeOrder(a.paymentType) - typeOrder(b.paymentType);
      if (tCmp !== 0) return tCmp;
      return (a.billingMonth || '').localeCompare(b.billingMonth || '');
    });
  }, [printingPayment, payments]);

  const totals = useMemo(() => {
    const round2 = (n: number) => Math.round((n || 0) * 100) / 100;
    const grossRentCollected = round2(
      filteredPayments
        .filter((p) => p.status === 'Paid' && p.paymentType === 'Monthly Rent')
        .reduce((sum, p) => sum + p.amount, 0)
    );
    const rentRefundsTotal = round2(
      filteredPayments
        .filter((p) => p.status === 'Paid' && p.paymentType === 'Rent Refund')
        .reduce((sum, p) => sum + p.amount, 0)
    );
    const monthlyRentCollected = Math.max(
      0,
      round2(grossRentCollected - rentRefundsTotal)
    );

    const q = searchQuery.trim().toLowerCase();
    const scopedStudents = students
      .filter((s) =>
        locationFilter === 'All' ? true : s.hostelLocation === locationFilter
      )
      .filter((s) => {
        if (!q) return true;
        return (
          s.fullName.toLowerCase().includes(q) ||
          s.studentId.toLowerCase().includes(q) ||
          (s.assignedRoomId || '').toLowerCase().includes(q)
        );
      });

    let refundableDepositsHeld = 0;
    let forfeitedDeposits = 0;
    let refundedDeposits = 0;

    for (const s of scopedStudents) {
      const billing =
        studentBillingMap.get(s.studentId) ||
        calculateResidentBilling(s, payments);
      if (billing.depositDisposition === 'Forfeited') {
        forfeitedDeposits += billing.depositPaid;
      } else if (billing.depositDisposition === 'Refunded') {
        refundedDeposits += billing.depositPaid;
      } else {
        refundableDepositsHeld += billing.depositPaid;
      }
    }

    refundableDepositsHeld = round2(refundableDepositsHeld);
    forfeitedDeposits = round2(forfeitedDeposits);
    refundedDeposits = round2(refundedDeposits);

    const registrationFeesCollected = round2(
      filteredPayments
        .filter((p) => p.status === 'Paid' && p.paymentType === 'Registration Fee')
        .reduce((sum, p) => sum + p.amount, 0)
    );
    const waiversGranted = round2(
      filteredPayments
        .filter(
          (p) =>
            p.paymentType === 'Rebate / Fee Waiver' &&
            (p.status === 'Paid' || p.status === 'Waived')
        )
        .reduce((sum, p) => sum + p.amount, 0)
    );
    const pendingOrOverdue = round2(
      filteredPayments
        .filter((p) => p.status === 'Pending' || p.status === 'Overdue')
        .reduce((sum, p) => sum + p.amount, 0)
    );
    const nonRefundableGisFunds = round2(
      registrationFeesCollected + forfeitedDeposits
    );

    return {
      grossRentCollected,
      rentRefundsTotal,
      monthlyRentCollected,
      refundableDepositsHeld,
      forfeitedDeposits,
      refundedDeposits,
      registrationFeesCollected,
      nonRefundableGisFunds,
      waiversGranted,
      pendingOrOverdue,
    };
  }, [
    filteredPayments,
    students,
    studentBillingMap,
    payments,
    locationFilter,
    searchQuery,
  ]);

  const clearAttachedProof = () => {
    setProofImageData(null);
    setReceiptMimeType(null);
    setReceiptFileName(null);
    setReceiptFileSize(null);
    setLivePdfBlobUrl(null);
    setModalPdfPreviewOpen(false);
    setReceiptParsedAmount(null);
    setAiScanInfo(null);
  };

  const handleOpenAddModal = () => {
    const curMonth = getCurrentMonthISO();
    setFormError(null);
    setSelectedStudentId('');
    setResidentSearchQuery('');
    setResidentDropdownOpen(true);
    setBillingMonth(curMonth);
    setRecordMode('Monthly Rent');
    setPaymentType('Monthly Rent');
    setAmount('');
    setPkgDepositAmount('0');
    setPkgRegFeeAmount('0');
    setPkgFirstMonthRentAmount('0');
    setBulkLumpSumAmount('');
    setBulkStartingMonth(curMonth);
    setBulkReceiptNo(generateReceiptNumber(curMonth, payments));
    setPaymentMethod('DuitNow QR');
    setBankRefNo('');
    setPaymentDate(getTodayISO());
    setStatus('Paid');
    setNotes('');
    setApplyLeniencyWaiver(true);
    clearAttachedProof();
    manualFieldEditsRef.current = { amount: false, paymentDate: false, bankRefNo: false };
    setShowAddModal(true);
  };

  const handleProofFileSelected = async (
    e: React.ChangeEvent<HTMLInputElement>,
    autoScan: boolean
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setFormError(null);
    setAiScanInfo(null);
    setReceiptParsedAmount(null);

    if (file.size > MAX_RECEIPT_FILE_BYTES) {
      setFormError(
        `Receipt file "${file.name}" is ${formatFileSize(file.size)}, which exceeds the 5 MB upload limit. Please select a smaller PDF or image file.`
      );
      return;
    }

    const lowerName = file.name.toLowerCase();
    const isPdf = file.type === 'application/pdf' || lowerName.endsWith('.pdf');
    const isImage =
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(lowerName);

    if (!isPdf && !isImage) {
      setFormError(
        `Unsupported file format for "${file.name}". Please upload a PDF (.pdf) or image (JPG, PNG, WEBP).`
      );
      return;
    }

    setScanningProof(true);

    try {
      if (isPdf) {
        const arrayBuffer = await file.arrayBuffer();
        const fullPdfDataUrl = await readFileAsDataUrl(file);
        const blobUrl = URL.createObjectURL(file);
        setLivePdfBlobUrl(blobUrl);
        setReceiptFileName(file.name);
        setReceiptFileSize(file.size);

        let oversizedForDoc = false;
        if (fullPdfDataUrl.length <= MAX_FIRESTORE_PROOF_DATA_URL_CHARS) {
          setProofImageData(fullPdfDataUrl);
          setReceiptMimeType('application/pdf');
        } else {
          oversizedForDoc = true;
          const snapshotJpeg = await renderPdfFirstPageToJpegDataUrl(arrayBuffer);
          setProofImageData(snapshotJpeg);
          setReceiptMimeType('image/jpeg');
        }

        if (!autoScan) {
          setScanningProof(false);
          return;
        }

        let pdfText = '';
        let parsedAmount = 0;
        let parsedDate = '';
        let parsedMonth = '';
        let parsedMethod: 'DuitNow QR' | 'Online Transfer' | 'Cash' = 'Online Transfer';
        let parsedRef = '';
        let parsedPayer = '';

        try {
          pdfText = await extractPdfTextLayer(arrayBuffer);
          if (pdfText) {
            const localParsed = parseBankPdfReceiptText(pdfText);
            parsedAmount = localParsed.amount;
            parsedDate = localParsed.transactionDate;
            parsedMonth = localParsed.billingMonth;
            parsedMethod = localParsed.paymentMethod;
            parsedRef = localParsed.bankRefNo;
            parsedPayer = localParsed.payerName;
          }
        } catch {
          // Fall through to Gemini endpoint if local PDF text extraction encounters an encrypted/unusual stream
        }

        // Fallback or enrich with /api/scan-receipt if key fields are missing (e.g. image-only scanned PDF)
        if (!parsedAmount || !parsedRef || !parsedDate) {
          try {
            const resp = await fetch('/api/scan-receipt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ imageDataUrl: fullPdfDataUrl, pdfText }),
            });
            if (resp.ok) {
              const aiData = (await resp.json()) as ScannedReceiptResult;
              if (!parsedAmount && aiData.amount > 0) parsedAmount = aiData.amount;
              if (!parsedDate && aiData.transactionDate) parsedDate = aiData.transactionDate;
              if (!parsedMonth && aiData.billingMonth) parsedMonth = aiData.billingMonth;
              if (!parsedRef && aiData.bankRefNo) parsedRef = aiData.bankRefNo;
              if (!parsedPayer && aiData.payerName) parsedPayer = aiData.payerName;
              if (
                aiData.paymentMethod === 'DuitNow QR' ||
                aiData.paymentMethod === 'Online Transfer' ||
                aiData.paymentMethod === 'Cash'
              ) {
                parsedMethod = aiData.paymentMethod;
              }
            }
          } catch {
            // Keep locally parsed fields if server AI scan is unavailable
          }
        }

        const filledLabels: string[] = [];
        const currentAmountValue =
          recordMode === 'Bulk Arrears / Multi-Month Rent'
            ? bulkLumpSumAmount
            : amount;

        if (parsedAmount > 0) {
          const lockedAmt = Math.round(parsedAmount * 100) / 100;
          setReceiptParsedAmount(lockedAmt);
          if (!currentAmountValue.trim() || !manualFieldEditsRef.current.amount) {
            if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
              setBulkLumpSumAmount(lockedAmt.toFixed(2));
            } else {
              setAmount(lockedAmt.toFixed(2));
            }
            filledLabels.push(`Amount (${formatRM(lockedAmt)})`);
          }
        }

        if (
          parsedRef &&
          (!bankRefNo.trim() || !manualFieldEditsRef.current.bankRefNo)
        ) {
          setBankRefNo(parsedRef);
          filledLabels.push(`Ref (${parsedRef})`);
        }

        if (
          parsedDate &&
          (!paymentDate.trim() || !manualFieldEditsRef.current.paymentDate)
        ) {
          setPaymentDate(parsedDate);
          filledLabels.push(`Date (${parsedDate})`);
          const derivedMonth = parsedMonth || parsedDate.slice(0, 7);
          if (derivedMonth) {
            setBillingMonth(derivedMonth);
            if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
              setBulkStartingMonth(derivedMonth);
            }
          }
        }

        if (
          parsedMethod === 'DuitNow QR' ||
          parsedMethod === 'Online Transfer' ||
          parsedMethod === 'Cash'
        ) {
          setPaymentMethod(parsedMethod);
        }

        if (filledLabels.length > 0) {
          setAiScanInfo({
            status: 'verified',
            source: 'pdf',
            payerName: parsedPayer,
            message: [
              `Auto-filled: ${filledLabels.join(' · ')}`,
              parsedPayer ? `Payer: ${parsedPayer}` : '',
              oversizedForDoc
                ? 'PDF > 680 KB: a compressed page-1 preview will be saved to the ledger.'
                : '',
            ]
              .filter(Boolean)
              .join(' — '),
          });
        } else {
          setAiScanInfo({
            status: 'warning',
            source: 'pdf',
            message: oversizedForDoc
              ? 'PDF attached (compressed page-1 snapshot will be archived), but no amount/ref/date text layer could be matched. Please enter details manually.'
              : 'PDF attached, but no readable bank transfer fields were detected automatically. Please verify or enter details manually.',
          });
        }
        return;
      }

      // Standard image upload flow
      const compressedDataUrl = await compressReceiptImage(file);
      setLivePdfBlobUrl(null);
      setProofImageData(compressedDataUrl);
      setReceiptMimeType('image/jpeg');
      setReceiptFileName(file.name);
      setReceiptFileSize(file.size);

      if (!autoScan) {
        setScanningProof(false);
        return;
      }

      const resp = await fetch('/api/scan-receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: compressedDataUrl }),
      });

      if (!resp.ok) {
        const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'AI receipt scan failed.');
      }

      const extracted = (await resp.json()) as ScannedReceiptResult;
      const curAmtVal =
        recordMode === 'Bulk Arrears / Multi-Month Rent'
          ? bulkLumpSumAmount
          : amount;
      if (extracted.amount > 0) {
        const lockedAmt = Math.round(extracted.amount * 100) / 100;
        setReceiptParsedAmount(lockedAmt);
        if (!curAmtVal.trim() || !manualFieldEditsRef.current.amount) {
          if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
            setBulkLumpSumAmount(lockedAmt.toFixed(2));
          } else {
            setAmount(lockedAmt.toFixed(2));
          }
        }
      }
      if (
        extracted.transactionDate &&
        (!paymentDate.trim() || !manualFieldEditsRef.current.paymentDate)
      ) {
        setPaymentDate(extracted.transactionDate);
        if (extracted.billingMonth) {
          setBillingMonth(extracted.billingMonth);
          if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
            setBulkStartingMonth(extracted.billingMonth);
          }
        }
      }
      if (
        extracted.paymentMethod === 'DuitNow QR' ||
        extracted.paymentMethod === 'Online Transfer' ||
        extracted.paymentMethod === 'Cash'
      ) {
        setPaymentMethod(extracted.paymentMethod);
      }
      if (
        extracted.bankRefNo &&
        (!bankRefNo.trim() || !manualFieldEditsRef.current.bankRefNo)
      ) {
        setBankRefNo(extracted.bankRefNo);
      }

      setAiScanInfo({
        status: 'verified',
        source: 'ai',
        payerName: extracted.payerName,
        message: extracted.payerName
          ? `AI Extracted — Please Verify (Payer: ${extracted.payerName})`
          : 'AI Extracted — Please Verify all auto-filled fields before saving.',
      });
    } catch (err) {
      setAiScanInfo({
        status: 'warning',
        message:
          err instanceof Error
            ? `Proof attached, but auto-scan could not extract fields: ${err.message}`
            : 'Proof attached, but auto-scan was unavailable. Please enter details manually.',
      });
    } finally {
      setScanningProof(false);
    }
  };


  const populatePackageDefaults = (st: Student, targetMonth: string) => {
    const billing =
      studentBillingMap.get(st.studentId) || calculateResidentBilling(st, payments);
    const depRem = Math.max(
      0,
      Math.round((billing.expectedDeposit - billing.depositPaid) * 100) / 100
    );
    const regRem = Math.max(
      0,
      Math.round(
        (billing.expectedRegistrationFee - billing.registrationFeePaid) * 100
      ) / 100
    );
    const monthInfo = calculateMonthInstallmentStatus(st, payments, targetMonth, 0);
    const firstMonthDefault =
      monthInfo.remainingBeforeEntry > 0.009
        ? monthInfo.remainingBeforeEntry
        : billing.firstMonthCharge > 0.009 &&
            targetMonth === (st.checkInDate || '').slice(0, 7)
          ? billing.firstMonthCharge
          : billing.effectiveMonthlyFee;
    setPkgDepositAmount(depRem.toFixed(2));
    setPkgRegFeeAmount(regRem.toFixed(2));
    setPkgFirstMonthRentAmount(
      Math.max(0, Math.round(firstMonthDefault * 100) / 100).toFixed(2)
    );
  };

  const ensureBulkReceiptNo = () => {
    if (!bulkReceiptNo.trim()) {
      setBulkReceiptNo(
        generateReceiptNumber(bulkStartingMonth || getCurrentMonthISO(), payments)
      );
    }
  };

  const handleUseReceiptAmount = () => {
    if (receiptParsedAmount === null || receiptParsedAmount <= 0) return;
    const formatted = receiptParsedAmount.toFixed(2);
    manualFieldEditsRef.current.amount = false;
    if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
      setBulkLumpSumAmount(formatted);
    } else {
      setAmount(formatted);
    }
  };

  const handleFillFullOutstanding = () => {
    if (modalAmountMeta.currentOutstanding <= 0.009) return;
    const formatted = modalAmountMeta.currentOutstanding.toFixed(2);
    manualFieldEditsRef.current.amount = true;
    if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
      setBulkLumpSumAmount(formatted);
    } else {
      setAmount(formatted);
    }
  };

  const handleSelectResident = (st: Student) => {
    setSelectedStudentId(st.studentId);
    setResidentSearchQuery('');
    setResidentDropdownOpen(false);
    setFormError(null);
    if (recordMode === 'First Registration Package') {
      const checkInYM = (st.checkInDate || '').slice(0, 7);
      const targetMonth = /^\d{4}-\d{2}$/.test(checkInYM)
        ? checkInYM
        : billingMonth;
      setBillingMonth(targetMonth);
      if (receiptParsedAmount === null) {
        populatePackageDefaults(st, targetMonth);
      }
    } else if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
      ensureBulkReceiptNo();
    }
    // Never overwrite `amount` or `bulkLumpSumAmount` with student outstanding balance on selection.
  };

  const handleClearSelectedResident = () => {
    setSelectedStudentId('');
    setResidentSearchQuery('');
    setResidentDropdownOpen(true);
    window.requestAnimationFrame(() => {
      residentSearchInputRef.current?.focus();
    });
  };

  const handleRecordModeChange = (nextMode: RecordPaymentMode) => {
    setRecordMode(nextMode);
    if (nextMode === 'Rent Refund') {
      setApplyLeniencyWaiver(true);
    }
    if (nextMode === 'Rebate / Fee Waiver') {
      setPaymentMethod('Internal Adjustment');
      setStatus('Waived');
      return;
    }

    if (paymentMethod === 'Internal Adjustment') {
      setPaymentMethod('DuitNow QR');
    }
    if (status === 'Waived') {
      setStatus('Paid');
    }

    const st = students.find((s) => s.studentId === selectedStudentId);
    if (nextMode === 'First Registration Package') {
      if (st) {
        const checkInYM = (st.checkInDate || '').slice(0, 7);
        const targetMonth = /^\d{4}-\d{2}$/.test(checkInYM)
          ? checkInYM
          : billingMonth;
        setBillingMonth(targetMonth);
        if (receiptParsedAmount === null) {
          populatePackageDefaults(st, targetMonth);
        }
      }
      return;
    }

    if (nextMode === 'Bulk Arrears / Multi-Month Rent') {
      ensureBulkReceiptNo();
      if (receiptParsedAmount !== null && receiptParsedAmount > 0 && !bulkLumpSumAmount.trim()) {
        setBulkLumpSumAmount(receiptParsedAmount.toFixed(2));
      }
      return;
    }

    setPaymentType(nextMode as PaymentType);
    if (receiptParsedAmount !== null && receiptParsedAmount > 0 && !amount.trim()) {
      setAmount(receiptParsedAmount.toFixed(2));
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const st = students.find((s) => s.studentId === selectedStudentId);
    if (!st) {
      setFormError('Please search and select a registered resident first.');
      setResidentDropdownOpen(true);
      residentSearchInputRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      if (recordMode === 'First Registration Package') {
        const result = await createFirstRegistrationPackagePayment(
          {
            student: st,
            billingMonth,
            depositAmount: Number(pkgDepositAmount) || 0,
            registrationFeeAmount: Number(pkgRegFeeAmount) || 0,
            firstMonthRentAmount: Number(pkgFirstMonthRentAmount) || 0,
            paymentMethod,
            bankRefNo,
            paymentDate,
            status,
            notes,
            proofImageData,
            receiptMimeType,
            receiptFileName,
            receiptFileSize,
          },
          payments,
          staffEmail
        );
        setShowAddModal(false);
        setFeedbackBanner(
          `Recorded combined First Registration Package ${result.receiptNo} · ${formatRM(result.totalAmount)} (${result.createdCount} line items) for ${st.fullName}.`
        );
      } else if (recordMode === 'Bulk Arrears / Multi-Month Rent') {
        const parsedLumpSum = Number(bulkLumpSumAmount) || 0;
        const result = await createBulkArrearsPayment(
          {
            student: st,
            lumpSumAmount: parsedLumpSum,
            startingMonth: bulkStartingMonth,
            customReceiptNo: bulkReceiptNo,
            paymentMethod,
            bankRefNo,
            paymentDate,
            status,
            notes,
            proofImageData,
            receiptMimeType,
            receiptFileName,
            receiptFileSize,
          },
          payments,
          staffEmail
        );
        setShowAddModal(false);
        setFeedbackBanner(
          `Recorded Bulk Rent Receipt ${result.receiptNo} · ${formatRM(result.totalAmount)} across ${result.items.length} month(s) for ${st.fullName}.`
        );
      } else {
        const singleType = recordMode as PaymentType;
        const parsedAmount = Number(amount);
        const result = await createPayment(
          {
            student: st,
            billingMonth,
            paymentType: singleType,
            amount: parsedAmount,
            waivedAmount:
              singleType === 'Rent Refund' && applyLeniencyWaiver ? parsedAmount : 0,
            applyLeniencyWaiver:
              singleType === 'Rent Refund' ? applyLeniencyWaiver : false,
            paymentMethod,
            bankRefNo,
            paymentDate,
            status,
            notes,
            proofImageData,
            receiptMimeType,
            receiptFileName,
            receiptFileSize,
          },
          payments,
          staffEmail
        );
        setShowAddModal(false);
        setFeedbackBanner(
          `Recorded ${result.receiptNo} · ${formatRM(parsedAmount)} (${singleType}) for ${st.fullName}.`
        );
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to record payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEdit = (p: Payment) => {
    setFormError(null);
    setAiScanInfo(null);
    setLivePdfBlobUrl(null);
    setModalPdfPreviewOpen(false);
    setEditingPayment(p);
    setBillingMonth(p.billingMonth);
    setPaymentType(
      (PAYMENT_TYPES.includes(p.paymentType as PaymentType)
        ? p.paymentType
        : 'Monthly Rent') as PaymentType
    );
    setAmount(String(p.amount));
    setPaymentMethod(
      (PAYMENT_METHODS.includes(p.paymentMethod as PaymentMethod)
        ? p.paymentMethod
        : 'Online Transfer') as PaymentMethod
    );
    setBankRefNo(getPaymentBankRef(p));
    setPaymentDate(p.paymentDate);
    setStatus(p.status);
    setNotes(p.notes);
    setApplyLeniencyWaiver(
      typeof p.applyLeniencyWaiver === 'boolean'
        ? p.applyLeniencyWaiver
        : getRentRefundWaivedAmount(p) > 0
    );
    setProofImageData(p.proofImageData ?? null);
    setReceiptMimeType(
      p.receiptMimeType ??
        (isPdfReceipt(p) ? 'application/pdf' : p.proofImageData ? 'image/jpeg' : null)
    );
    setReceiptFileName(p.receiptFileName ?? null);
    setReceiptFileSize(p.receiptFileSize ?? null);
    setEditPhysStatus(getPhysicalReceiptStatus(p));
    setEditPhysNo(p.physicalReceiptNo || '');
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPayment) return;
    setSubmitting(true);
    setFormError(null);
    try {
      const parsedAmount = Number(amount);
      await updatePayment(
        editingPayment.paymentId,
        {
          billingMonth,
          paymentType,
          amount: parsedAmount,
          waivedAmount:
            paymentType === 'Rent Refund' && applyLeniencyWaiver ? parsedAmount : 0,
          applyLeniencyWaiver:
            paymentType === 'Rent Refund' ? applyLeniencyWaiver : false,
          paymentMethod,
          bankRefNo,
          paymentDate,
          status,
          notes,
          proofImageData,
          receiptMimeType,
          receiptFileName,
          receiptFileSize,
          physicalReceiptStatus: editPhysStatus,
          physicalReceiptNo: editPhysNo,
        },
        staffEmail
      );
      setFeedbackBanner(
        `Updated ledger entry ${getPaymentReceiptNo(editingPayment)}.`
      );
      setEditingPayment(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to update payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDeletePayment = async () => {
    if (!deletingPayment) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await deletePayment(deletingPayment.paymentId, staffEmail);
      setFeedbackBanner(
        `Deleted payment ${getPaymentReceiptNo(deletingPayment)} (${deletingPayment.studentName} · ${formatRM(deletingPayment.amount)}).`
      );
      setDeletingPayment(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to delete payment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmPhysicalReceiptIssued = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!issuingReceiptPayment) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await markPhysicalReceiptIssued(
        issuingReceiptPayment.paymentId,
        physicalReceiptNoInput,
        staffEmail
      );
      setFeedbackBanner(
        `Marked physical receipt as Issued for ${getPaymentReceiptNo(issuingReceiptPayment)}${
          physicalReceiptNoInput.trim() ? ` (Book No: ${physicalReceiptNoInput.trim()})` : ''
        }.`
      );
      setIssuingReceiptPayment(null);
      setPhysicalReceiptNoInput('');
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Failed to update physical receipt status.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickMarkPaid = async (p: Payment) => {
    try {
      await updatePayment(
        p.paymentId,
        {
          billingMonth: p.billingMonth,
          paymentType: (PAYMENT_TYPES.includes(p.paymentType as PaymentType)
            ? p.paymentType
            : 'Monthly Rent') as PaymentType,
          amount: p.amount,
          waivedAmount:
            p.paymentType === 'Rent Refund' ? getRentRefundWaivedAmount(p) : 0,
          applyLeniencyWaiver:
            p.paymentType === 'Rent Refund'
              ? typeof p.applyLeniencyWaiver === 'boolean'
                ? p.applyLeniencyWaiver
                : getRentRefundWaivedAmount(p) > 0
              : false,
          paymentMethod: (PAYMENT_METHODS.includes(p.paymentMethod as PaymentMethod)
            ? p.paymentMethod
            : 'Online Transfer') as PaymentMethod,
          bankRefNo: getPaymentBankRef(p),
          paymentDate: getTodayISO(),
          status: 'Paid',
          notes: p.notes,
        },
        staffEmail
      );
      setFeedbackBanner(
        `Marked ${getPaymentReceiptNo(p)} (${p.studentName} · ${formatRM(p.amount)}) as Paid.`
      );
    } catch (err) {
      setFeedbackBanner(
        err instanceof Error ? err.message : 'Failed to mark payment as Paid.'
      );
    }
  };

  return (
    <div className="space-y-5">
      <div className={printingPayment ? 'print:hidden space-y-5' : 'space-y-5'}>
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

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">
              Monthly Rent Collected (Net)
            </p>
            <p className="font-display text-xl font-bold text-emerald-700 mt-1 font-mono tabular-nums">
              {formatRM(totals.monthlyRentCollected)}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {totals.rentRefundsTotal > 0
                ? `Gross ${formatRM(totals.grossRentCollected)} − ${formatRM(totals.rentRefundsTotal)} refunded`
                : 'Settled rent receipts'}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">
              Registration Fees Collected
            </p>
            <p className="font-display text-xl font-bold text-teal-700 mt-1 font-mono tabular-nums">
              {formatRM(totals.registrationFeesCollected)}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Non-refundable reg. receipts
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">
              Fee Waivers / Rebates
            </p>
            <p className="font-display text-xl font-bold text-indigo-900 mt-1 font-mono tabular-nums">
              {formatRM(totals.waiversGranted)}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Internal rent adjustments
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">
              Pending &amp; Overdue Entries
            </p>
            <p className="font-display text-xl font-bold text-red-700 mt-1 font-mono tabular-nums">
              {formatRM(totals.pendingOrOverdue)}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Awaiting settlement
            </p>
          </div>

          <div className="bg-white border border-blue-200 rounded-xl p-4">
            <p className="text-xs font-medium text-blue-900">
              Refundable Deposits Held (Liability)
            </p>
            <p className="font-display text-xl font-bold text-blue-900 mt-1 font-mono tabular-nums">
              {formatRM(totals.refundableDepositsHeld)}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Refundable upon resident checkout
            </p>
          </div>
          <div className="bg-amber-50/50 border border-amber-200 rounded-xl p-4">
            <p className="text-xs font-medium text-amber-900">
              Forfeited Deposits (Usable by GIS)
            </p>
            <p className="font-display text-xl font-bold text-amber-800 mt-1 font-mono tabular-nums">
              {formatRM(totals.forfeitedDeposits)}
            </p>
            <p className="text-[11px] text-amber-800/80 mt-0.5">
              Rejected refunds retained as GIS fund
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs font-medium text-slate-500">
              Refunded Deposits (Returned)
            </p>
            <p className="font-display text-xl font-bold text-slate-700 mt-1 font-mono tabular-nums">
              {formatRM(totals.refundedDeposits)}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Returned to checked-out residents
            </p>
          </div>
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4">
            <p className="text-xs font-semibold text-emerald-900">
              Total Non-Refundable Funds (GIS Usable)
            </p>
            <p className="font-display text-xl font-bold text-emerald-800 mt-1 font-mono tabular-nums">
              {formatRM(totals.nonRefundableGisFunds)}
            </p>
            <p className="text-[11px] text-emerald-800/80 mt-0.5">
              Reg. Fees + Forfeited Deposits
            </p>
          </div>
        </div>

        {/* Toolbar */}
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Receipt No., Name, Bank Ref..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-blue-900"
              />
            </div>

            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter by billing month"
              className="px-3 py-2 text-sm font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Months</option>
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <select
              value={locationFilter}
              onChange={(e) =>
                setLocationFilter(e.target.value as 'All' | HostelLocation)
              }
              aria-label="Filter payments by location"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Locations</option>
              {HOSTEL_LOCATIONS.map((loc) => (
                <option key={loc} value={loc}>
                  {loc}
                </option>
              ))}
            </select>

            <select
              value={typeFilter}
              onChange={(e) =>
                setTypeFilter(e.target.value as 'All' | PaymentType)
              }
              aria-label="Filter payments by type"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Types</option>
              {PAYMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t === 'Registration/Deposit'
                    ? 'Registration/Deposit (Legacy)'
                    : t}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as 'All' | PaymentStatus)
              }
              aria-label="Filter payments by status"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Statuses</option>
              {PAYMENT_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <select
              value={receiptFilter}
              onChange={(e) =>
                setReceiptFilter(e.target.value as 'All' | PhysicalReceiptStatus)
              }
              aria-label="Filter by physical receipt issuance"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
            >
              <option value="All">All Physical Receipts</option>
              <option value="Pending Issuance">Receipt Pending</option>
              <option value="Issued">Receipt Issued</option>
            </select>
          </div>

          {!isViewer && (
            <div className="flex flex-wrap items-center gap-2.5 shrink-0 self-start xl:self-auto">
              {isMasterAdmin && (
                <button
                  type="button"
                  onClick={() => setShowImportModal(true)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Import Excel / CSV</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleOpenAddModal}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Record Payment</span>
              </button>
            </div>
          )}
        </div>

        {/* Ledger Table */}
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-500">
            Loading hostel payment ledger...
          </div>
        ) : filteredPayments.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">
              No payment records match the current filter.
            </p>
            <p className="text-xs text-slate-500">
              Use &ldquo;Record Payment&rdquo; to log rent, deposit, or fee waiver entries.
            </p>
          </div>
        ) : (
          <div className="max-h-[72vh] overflow-auto border border-slate-200 rounded-lg bg-white">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-20 bg-slate-50 shadow-[inset_0_-1px_0_0_rgb(226,232,240)]">
                <tr className="bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4 sticky left-0 top-0 z-30 bg-slate-50 whitespace-nowrap shadow-[4px_0_8px_-4px_rgba(15,23,42,0.08)] border-r border-slate-200">
                    Receipt No.
                  </th>
                  <th className="py-3 px-4 min-w-[170px] whitespace-nowrap">
                    Resident
                  </th>
                  <th className="py-3 px-4 min-w-[140px] whitespace-nowrap">
                    Room / Hostel
                  </th>
                  <th className="py-3 px-4 min-w-[140px] whitespace-nowrap">
                    Month &amp; Type
                  </th>
                  <th className="py-3 px-4 min-w-[170px] whitespace-nowrap">
                    Method &amp; Bank Ref
                  </th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">
                    Amount (RM)
                  </th>
                  <th className="py-3 px-4 min-w-[190px] whitespace-nowrap">
                    Ledger &amp; Physical Receipt
                  </th>
                  <th className="py-3 px-4 min-w-[140px] whitespace-nowrap">
                    Recorded By
                  </th>
                  <th className="py-3 px-4 text-right sticky right-0 top-0 z-30 bg-slate-50 whitespace-nowrap shadow-[-4px_0_8px_-4px_rgba(15,23,42,0.08)] border-l border-slate-200">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredPayments.map((p) => {
                  const receiptNo = getPaymentReceiptNo(p);
                  const bankRef = getPaymentBankRef(p);
                  const recordedBy = getPaymentRecordedBy(p);
                  const isWaiver = p.paymentType === 'Rebate / Fee Waiver';
                  const isRentRefund = p.paymentType === 'Rent Refund';
                  const isDepositRefund = p.paymentType === 'Deposit Refund';
                  const rentRefundWaived = isRentRefund
                    ? getRentRefundWaivedAmount(p)
                    : 0;
                  const physStatus = getPhysicalReceiptStatus(p);
                  return (
                    <tr key={p.paymentId} className="group hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-blue-900 whitespace-nowrap sticky left-0 z-10 bg-white group-hover:bg-slate-50 shadow-[4px_0_8px_-4px_rgba(15,23,42,0.08)] border-r border-slate-100">
                        <div>{receiptNo}</div>
                        {p.batchReceiptGroupId && (
                          <span className="font-sans text-[10px] font-medium text-slate-500">
                            Combined Receipt
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-medium text-slate-900 whitespace-nowrap">
                          {p.studentName}
                        </p>
                        <p className="text-xs font-mono text-slate-500 whitespace-nowrap">
                          {p.studentId}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                          {p.roomId || 'Room Unassigned'}
                        </p>
                        <p className="text-xs text-slate-500 whitespace-nowrap">
                          {p.hostelLocation || 'Unassigned'}
                        </p>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {p.billingMonth}
                        </p>
                        <p
                          className={`text-xs whitespace-nowrap ${
                            isRentRefund
                              ? 'text-rose-700 font-semibold'
                              : isDepositRefund
                                ? 'text-teal-800 font-semibold'
                                : isWaiver
                                  ? 'text-indigo-800 font-medium'
                                  : p.paymentType === 'Deposit'
                                    ? 'text-blue-800 font-medium'
                                    : p.paymentType === 'Registration Fee'
                                      ? 'text-teal-800 font-medium'
                                      : 'text-slate-500'
                          }`}
                        >
                          {p.paymentType}
                        </p>
                        {isRentRefund && rentRefundWaived > 0 && (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-rose-50 border border-rose-200 text-[10px] font-medium text-rose-800 whitespace-nowrap">
                            Leniency Waiver: {formatRM(rentRefundWaived)}
                          </span>
                        )}
                        {isDepositRefund && (
                          <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-[10px] font-medium text-teal-800 whitespace-nowrap">
                            Non-Rent
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        <p className="text-xs text-slate-800 whitespace-nowrap">
                          {p.paymentMethod}
                        </p>
                        <p className="text-xs font-mono text-slate-500 whitespace-nowrap">
                          {bankRef || 'No bank ref'} · {p.paymentDate}
                        </p>
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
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
                      <td className="py-3 px-4">
                        <div className="flex flex-col items-start gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge status={p.status} />
                            <StatusBadge
                              status={
                                physStatus === 'Issued'
                                  ? 'Receipt Issued'
                                  : 'Receipt Pending'
                              }
                            />
                          </div>
                          {p.physicalReceiptNo && (
                            <span className="text-xs font-mono text-slate-500 whitespace-nowrap">
                              Book: {p.physicalReceiptNo}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <p className="text-xs text-slate-700 truncate max-w-[140px]">
                          {recordedBy}
                        </p>
                        <p className="text-xs text-slate-400 tabular-nums whitespace-nowrap">
                          {formatTimestamp(p.recordedAt || p.updatedAt)}
                        </p>
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap sticky right-0 z-10 bg-white group-hover:bg-slate-50 shadow-[-4px_0_8px_-4px_rgba(15,23,42,0.08)] border-l border-slate-100">
                        <div className="inline-flex items-center gap-1.5">
                          {p.proofImageData && (
                            <button
                              type="button"
                              onClick={() => setViewingProofPayment(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                              title={
                                isPdfReceipt(p)
                                  ? 'Preview uploaded PDF receipt'
                                  : 'View uploaded payment proof image'
                              }
                            >
                              {isPdfReceipt(p) ? (
                                <FileText className="w-3 h-3 text-rose-700" />
                              ) : (
                                <ImageIcon className="w-3 h-3" />
                              )}
                              <span>{isPdfReceipt(p) ? 'View PDF' : 'View Proof'}</span>
                            </button>
                          )}
                          {!isViewer && physStatus === 'Pending Issuance' && (
                            <button
                              type="button"
                              onClick={() => {
                                setFormError(null);
                                setIssuingReceiptPayment(p);
                                setPhysicalReceiptNoInput(p.physicalReceiptNo || '');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-md cursor-pointer"
                            >
                              <FileCheck2 className="w-3 h-3" />
                              <span>Mark Receipt Issued</span>
                            </button>
                          )}
                          {!isViewer && (p.status === 'Pending' || p.status === 'Overdue') && (
                            <button
                              type="button"
                              onClick={() => handleQuickMarkPaid(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-md cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>Mark Paid</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPrintingPayment(p)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md cursor-pointer"
                            title="Open printable Official Receipt"
                          >
                            <Printer className="w-3 h-3" />
                            <span>Print Receipt</span>
                          </button>
                          {!isViewer && (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(p)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </button>
                          )}
                          {!isViewer && (
                            <button
                              type="button"
                              onClick={() => {
                                setFormError(null);
                                setDeletingPayment(p);
                              }}
                              className="p-1.5 text-slate-400 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                              title="Delete payment entry"
                              aria-label={`Delete ${receiptNo}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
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
        )}
      </div>

      {/* Record Payment Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-[95vw] max-w-4xl lg:max-w-5xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-3 sm:px-5 lg:px-6 py-3 sm:py-4 border-b border-slate-100 flex items-center justify-between gap-4 bg-white">
              <h2 className="font-display text-base sm:text-lg lg:text-xl font-semibold text-slate-900">
                Record Hostel Transaction
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {students.length === 0 ? (
              <>
                <div className="flex-1 overflow-y-auto min-h-0 p-3 sm:p-5 lg:p-6">
                  <div className="p-3 sm:p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs sm:text-sm text-amber-900">
                    Register at least one resident in the Students tab before recording payments.
                  </div>
                </div>
                <div className="shrink-0 px-3 sm:px-5 lg:px-6 py-3 sm:py-3.5 border-t border-slate-200 bg-slate-50/80 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={handleRecordPayment}
                className="flex flex-col flex-1 min-h-0 overflow-hidden"
              >
                {/* Scrollable Body */}
                <div className="flex-1 overflow-y-auto min-h-0 p-3 sm:p-5 lg:p-6 space-y-4 sm:space-y-5">
                  {formError && (
                    <div className="p-3 sm:p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700">
                      {formError}
                    </div>
                  )}

                  {/* Top Grid: Resident Selection (7 cols) & AI Proof Upload (5 cols) */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 sm:gap-4 items-start">
                    <div className="lg:col-span-7">
                      <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                        Resident <span className="text-red-600">*</span>
                      </label>

                      {activeModalStudent ? (
                        (() => {
                          const selBilling =
                            studentBillingMap.get(activeModalStudent.studentId) ||
                            calculateResidentBilling(activeModalStudent, payments);
                          const depRemaining = Math.max(
                            0,
                            Math.round(
                              (selBilling.expectedDeposit - selBilling.depositPaid) *
                                100
                            ) / 100
                          );
                          const regRemaining = Math.max(
                            0,
                            Math.round(
                              (selBilling.expectedRegistrationFee -
                                selBilling.registrationFeePaid) *
                                100
                            ) / 100
                          );

                          return (
                            <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 sm:p-4 space-y-2.5 sm:space-y-3">
                              <div className="flex items-start justify-between gap-3">
                                <div className="flex items-start gap-2.5 min-w-0">
                                  <div className="w-8 h-8 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0 mt-0.5">
                                    <UserCheck className="w-4 h-4" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="text-sm sm:text-base font-semibold text-slate-900 truncate">
                                        {activeModalStudent.fullName}
                                      </p>
                                      <span
                                        className={`px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                                          activeModalStudent.status === 'Active'
                                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                            : activeModalStudent.status === 'Checked-Out'
                                              ? 'bg-slate-100 text-slate-700 border-slate-200'
                                              : 'bg-red-50 text-red-700 border-red-200'
                                        }`}
                                      >
                                        {activeModalStudent.status}
                                      </span>
                                    </div>
                                    <p className="text-xs sm:text-sm text-slate-600 font-mono mt-0.5">
                                      {activeModalStudent.studentId}
                                      {activeModalStudent.icNumber
                                        ? ` · IC: ${activeModalStudent.icNumber}`
                                        : ''}{' '}
                                      ·{' '}
                                      <span className="font-semibold text-blue-900">
                                        {activeModalStudent.assignedRoomId || 'Unassigned'}
                                      </span>
                                    </p>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={handleClearSelectedResident}
                                  className="px-2.5 py-1 text-xs sm:text-sm font-semibold text-blue-900 bg-white border border-blue-200 hover:bg-blue-50 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  Change
                                </button>
                              </div>

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-2.5 pt-2.5 border-t border-blue-200/70 text-xs sm:text-sm">
                                <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-blue-100">
                                  <p className="text-[10px] font-medium text-slate-500 uppercase">
                                    Monthly Rate
                                  </p>
                                  <p className="font-mono font-semibold text-slate-900 tabular-nums mt-0.5">
                                    {formatRM(selBilling.effectiveMonthlyFee)}
                                  </p>
                                </div>
                                <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-blue-100">
                                  <p className="text-[10px] font-medium text-slate-500 uppercase">
                                    Rent O/S
                                  </p>
                                  <p
                                    className={`font-mono font-semibold tabular-nums mt-0.5 ${
                                      selBilling.outstandingBalance > 0.009
                                        ? 'text-red-700'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {formatRM(selBilling.outstandingBalance)}
                                  </p>
                                </div>
                                <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-blue-100">
                                  <p className="text-[10px] font-medium text-slate-500 uppercase">
                                    Deposit O/S
                                  </p>
                                  <p
                                    className={`font-mono font-semibold tabular-nums mt-0.5 ${
                                      depRemaining > 0.009
                                        ? 'text-amber-800'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {formatRM(depRemaining)}
                                  </p>
                                </div>
                                <div className="bg-white/80 rounded-lg px-2.5 py-1.5 border border-blue-100">
                                  <p className="text-[10px] font-medium text-slate-500 uppercase">
                                    Reg. Fee O/S
                                  </p>
                                  <p
                                    className={`font-mono font-semibold tabular-nums mt-0.5 ${
                                      regRemaining > 0.009
                                        ? 'text-amber-800'
                                        : 'text-emerald-700'
                                    }`}
                                  >
                                    {formatRM(regRemaining)}
                                  </p>
                                </div>
                              </div>
                              {selBilling.creditBalance > 0.009 && (
                                <div className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs sm:text-sm text-emerald-900">
                                  <span className="font-medium">
                                    Advance Rent Credit Available
                                  </span>
                                  <span className="font-mono font-bold tabular-nums">
                                    {formatRM(selBilling.creditBalance)}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        <div ref={residentComboboxRef} className="relative z-30">
                          <div className="relative">
                            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              ref={residentSearchInputRef}
                              type="text"
                              value={residentSearchQuery}
                              onFocus={() => setResidentDropdownOpen(true)}
                              onChange={(e) => {
                                setResidentSearchQuery(e.target.value);
                                setResidentDropdownOpen(true);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  setResidentDropdownOpen(false);
                                } else if (e.key === 'Enter') {
                                  e.preventDefault();
                                  if (filteredResidentsForModal.length > 0) {
                                    handleSelectResident(filteredResidentsForModal[0]);
                                  }
                                }
                              }}
                              placeholder="Search resident by name, Student ID, IC, or room (e.g. 5A-2-17)..."
                              aria-label="Search resident by name, Student ID, IC, or room"
                              aria-expanded={residentDropdownOpen}
                              autoComplete="off"
                              className="w-full pl-9 pr-9 py-2.5 text-xs sm:text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-900 focus:ring-2 focus:ring-blue-900/10"
                            />
                            {residentSearchQuery && (
                              <button
                                type="button"
                                onClick={() => {
                                  setResidentSearchQuery('');
                                  setResidentDropdownOpen(true);
                                  residentSearchInputRef.current?.focus();
                                }}
                                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                                aria-label="Clear resident search"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          {residentDropdownOpen && (
                            <div className="absolute left-0 right-0 top-full mt-1 z-50 max-h-80 sm:max-h-96 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-xl divide-y divide-slate-100">
                              {filteredResidentsForModal.length === 0 ? (
                                <div className="px-4 py-5 text-center text-xs sm:text-sm text-slate-500">
                                  No matching residents found for &ldquo;{residentSearchQuery}&rdquo;.
                                </div>
                              ) : (
                                filteredResidentsForModal.map((s) => {
                                  const b =
                                    studentBillingMap.get(s.studentId) ||
                                    calculateResidentBilling(s, payments);
                                  const depOS = Math.max(
                                    0,
                                    Math.round((b.expectedDeposit - b.depositPaid) * 100) /
                                      100
                                  );
                                  const regOS = Math.max(
                                    0,
                                    Math.round(
                                      (b.expectedRegistrationFee - b.registrationFeePaid) *
                                        100
                                    ) / 100
                                  );

                                  return (
                                    <button
                                      key={s.studentId}
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => handleSelectResident(s)}
                                      className="w-full text-left px-3.5 py-2.5 hover:bg-blue-50/70 transition-colors flex items-center justify-between gap-3 cursor-pointer"
                                    >
                                      <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          <span className="text-xs sm:text-sm font-semibold text-slate-900 truncate">
                                            {s.fullName}
                                          </span>
                                          <span className="text-xs font-mono text-slate-500">
                                            {s.studentId}
                                          </span>
                                          {s.icNumber && (
                                            <span className="text-[11px] font-mono text-slate-400">
                                              · {s.icNumber}
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                          <span className="inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded bg-slate-100 text-slate-700 border border-slate-200">
                                            {s.assignedRoomId || 'Unassigned'}
                                          </span>
                                          <span
                                            className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold rounded border ${
                                              s.status === 'Active'
                                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                                : s.status === 'Checked-Out'
                                                  ? 'bg-slate-100 text-slate-600 border-slate-200'
                                                  : 'bg-red-50 text-red-700 border-red-200'
                                            }`}
                                          >
                                            {s.status}
                                          </span>
                                        </div>
                                      </div>

                                      <div className="text-right shrink-0 font-mono text-[11px] sm:text-xs tabular-nums space-y-0.5">
                                        <div
                                          className={
                                            b.outstandingBalance > 0.009
                                              ? 'font-semibold text-red-700'
                                              : b.creditBalance > 0.009
                                                ? 'font-semibold text-emerald-700'
                                                : 'text-slate-500'
                                          }
                                        >
                                          {b.creditBalance > 0.009 &&
                                          b.outstandingBalance <= 0.009
                                            ? `Adv. Credit: ${formatRM(b.creditBalance)}`
                                            : `Rent O/S: ${formatRM(b.outstandingBalance)}`}
                                        </div>
                                        <div className="text-[10px] flex items-center justify-end gap-2">
                                          <span
                                            className={
                                              depOS > 0.009
                                                ? 'font-semibold text-amber-800'
                                                : 'text-slate-400'
                                            }
                                          >
                                            Dep. O/S: {formatRM(depOS)}
                                          </span>
                                          <span
                                            className={
                                              regOS > 0.009
                                                ? 'font-semibold text-amber-800'
                                                : 'text-slate-400'
                                            }
                                          >
                                            Reg. O/S: {formatRM(regOS)}
                                          </span>
                                        </div>
                                      </div>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* AI / PDF Proof of Payment Upload & Scanner */}
                    <div className="lg:col-span-5">
                      <span className="block text-xs sm:text-sm font-medium text-slate-700 mb-1.5">
                        Proof of Payment (Image or PDF)
                      </span>
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 sm:p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-slate-800">
                            <Sparkles className="w-3.5 h-3.5 text-blue-900 shrink-0" />
                            <span>Smart Receipt Auto-Fill</span>
                          </span>
                          <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-900 bg-white border border-blue-200 hover:bg-blue-50 rounded-md cursor-pointer whitespace-nowrap shrink-0">
                            <Upload className="w-3.5 h-3.5" />
                            <span>
                              {proofImageData || livePdfBlobUrl
                                ? 'Replace File'
                                : 'Upload Image / PDF'}
                            </span>
                            <input
                              type="file"
                              accept="image/*,application/pdf,.pdf"
                              className="sr-only"
                              disabled={scanningProof}
                              onChange={(e) => void handleProofFileSelected(e, true)}
                            />
                          </label>
                        </div>

                        {!scanningProof && !aiScanInfo && !proofImageData && !livePdfBlobUrl && (
                          <p className="text-[11px] sm:text-xs text-slate-500">
                            Upload a JPG, PNG, WEBP, or PDF bank receipt (Maybank2u, CIMB, DuitNow, Bank Islam · max 5 MB) to auto-fill amount, date, and reference no.
                          </p>
                        )}

                        {scanningProof && (
                          <div className="flex items-center gap-2 text-xs text-blue-900 font-medium py-1">
                            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                            <span>Reading receipt &amp; extracting transaction details...</span>
                          </div>
                        )}

                        {aiScanInfo && (
                          <div
                            className={`p-2.5 rounded-md border text-xs space-y-1 ${
                              aiScanInfo.status === 'verified'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                : 'bg-amber-50 border-amber-200 text-amber-900'
                            }`}
                          >
                            {aiScanInfo.status === 'verified' &&
                              aiScanInfo.source === 'pdf' && (
                                <p className="font-semibold text-emerald-950">
                                  Auto-filled from PDF receipt — please verify
                                </p>
                              )}
                            <p>{aiScanInfo.message}</p>
                          </div>
                        )}

                        {(proofImageData || livePdfBlobUrl) &&
                          (modalAttachedIsPdf ? (
                            <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-2.5">
                              <div className="flex items-start justify-between gap-2.5">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <div className="w-10 h-10 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                                    <FileText className="w-5 h-5" />
                                  </div>
                                  <div className="min-w-0 text-xs">
                                    <p className="font-semibold text-slate-900 truncate">
                                      {receiptFileName || 'Payment_Receipt.pdf'}
                                    </p>
                                    <p className="text-slate-500 tabular-nums">
                                      PDF Receipt
                                      {receiptFileSize
                                        ? ` · ${formatFileSize(receiptFileSize)}`
                                        : ''}
                                    </p>
                                  </div>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                                {modalPdfBlobUrl && (
                                  <button
                                    type="button"
                                    onClick={() => setModalPdfPreviewOpen(true)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md cursor-pointer whitespace-nowrap"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                    <span>Preview PDF</span>
                                  </button>
                                )}
                                <label className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap">
                                  <span>Replace</span>
                                  <input
                                    type="file"
                                    accept="image/*,application/pdf,.pdf"
                                    className="sr-only"
                                    disabled={scanningProof}
                                    onChange={(e) => void handleProofFileSelected(e, true)}
                                  />
                                </label>
                                <button
                                  type="button"
                                  onClick={clearAttachedProof}
                                  className="ml-auto text-xs font-medium text-red-700 hover:text-red-800 cursor-pointer whitespace-nowrap"
                                >
                                  Remove
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-3 pt-1">
                              <div className="flex items-center gap-2.5 min-w-0">
                                {proofImageData && (
                                  <img
                                    src={proofImageData}
                                    alt="Uploaded payment proof preview"
                                    className="w-12 h-12 object-cover rounded border border-slate-200 bg-white shrink-0"
                                  />
                                )}
                                <div className="text-xs text-slate-600 min-w-0">
                                  <p className="font-medium text-slate-800 truncate">
                                    {receiptFileName || 'Compressed JPEG attached'}
                                  </p>
                                  <p className="truncate text-slate-500">
                                    {receiptFileSize
                                      ? `${formatFileSize(receiptFileSize)} · Saved with ledger`
                                      : 'Saved securely with ledger record'}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={clearAttachedProof}
                                className="text-xs font-medium text-red-700 hover:text-red-800 cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>
                  </div>

                  {/* Billing Month & Payment Type */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                    {recordMode === 'Bulk Arrears / Multi-Month Rent' ? (
                      <div>
                        <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                          Starting / Carry-Forward Month (YYYY-MM)
                        </label>
                        <input
                          type="month"
                          required
                          value={bulkStartingMonth}
                          onChange={(e) => setBulkStartingMonth(e.target.value)}
                          className="w-full px-3 py-2 text-xs sm:text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    ) : (
                      <div>
                        <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                          {recordMode === 'Rent Refund' ||
                          recordMode === 'Deposit Refund'
                            ? 'Refunded Month (YYYY-MM)'
                            : recordMode === 'First Registration Package'
                              ? 'First Month Rent Billing Month'
                              : 'Billing Month'}
                        </label>
                        <input
                          type="month"
                          required
                          value={billingMonth}
                          onChange={(e) => {
                            const nextYM = e.target.value;
                            setBillingMonth(nextYM);
                            if (
                              recordMode === 'First Registration Package' &&
                              activeModalStudent
                            ) {
                              populatePackageDefaults(activeModalStudent, nextYM);
                            }
                          }}
                          className="w-full px-3 py-2 text-xs sm:text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                        Payment Type
                      </label>
                      <select
                        value={recordMode}
                        onChange={(e) =>
                          handleRecordModeChange(e.target.value as RecordPaymentMode)
                        }
                        className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {RECORD_PAYMENT_MODES.map((m) => (
                          <option key={m.value} value={m.value}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {recordMode === 'Rebate / Fee Waiver' && (
                    <div className="p-3 sm:p-3.5 rounded-lg bg-indigo-50 border border-indigo-200 text-xs sm:text-sm text-indigo-900">
                      One-time waiver credits the resident&apos;s rent balance without adding to Cash/Bank collected totals.
                    </div>
                  )}

                  {recordMode === 'Rent Refund' && (
                    <div className="p-3 sm:p-4 rounded-lg bg-rose-50 border border-rose-200 space-y-2 text-xs sm:text-sm text-rose-900">
                      <p className="font-medium">
                        Management-approved Monthly Rent Refund deducts the refunded amount from collected rent totals and monthly reports.
                      </p>
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={applyLeniencyWaiver}
                          onChange={(e) => setApplyLeniencyWaiver(e.target.checked)}
                          className="mt-0.5 rounded border-rose-300 text-blue-900 focus:ring-blue-900"
                        />
                        <span>
                          <strong>Apply Leniency Waiver</strong> (Reduce student&apos;s expected rent by refunded amount so they are not flagged as overdue)
                        </span>
                      </label>
                    </div>
                  )}

                  {(recordMode === 'Deposit' ||
                    recordMode === 'Registration Fee') && (
                    <div className="p-3 sm:p-3.5 rounded-lg bg-blue-50 border border-blue-200 text-xs sm:text-sm text-blue-900">
                      Settled <strong>{recordMode}</strong> receipts automatically update the resident&apos;s upfront fee balance without counting toward Monthly Rent arrears.
                    </div>
                  )}

                  {recordMode === 'Deposit Refund' && (
                    <div className="p-3 sm:p-3.5 rounded-lg bg-teal-50 border border-teal-200 text-xs sm:text-sm text-teal-900">
                      Deposit Refund records the return of security deposit and does not alter Monthly Rent Paid or Rent Outstanding Balance.
                    </div>
                  )}

                  {recordMode === 'First Registration Package' ? (
                    <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3 sm:p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div>
                          <p className="text-xs sm:text-sm font-semibold text-slate-900">
                            Combined First Registration Breakdown
                          </p>
                          <p className="text-[11px] sm:text-xs text-slate-500">
                            Saves non-zero portions as linked Deposit, Registration Fee, and Monthly Rent entries under one official receipt.
                          </p>
                        </div>
                        <span className="font-mono text-xs sm:text-sm font-bold text-blue-900 tabular-nums">
                          Total: {formatRM(pkgCombinedTotal)}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Deposit Portion (RM)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={50000}
                            step="0.01"
                            value={pkgDepositAmount}
                            onChange={(e) => setPkgDepositAmount(e.target.value)}
                            className="w-full px-3 py-2 text-xs sm:text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          />
                        </div>
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Registration Fee Portion (RM)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={50000}
                            step="0.01"
                            value={pkgRegFeeAmount}
                            onChange={(e) => setPkgRegFeeAmount(e.target.value)}
                            className="w-full px-3 py-2 text-xs sm:text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          />
                        </div>
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            First Month Rent Portion (RM)
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={50000}
                            step="0.01"
                            value={pkgFirstMonthRentAmount}
                            onChange={(e) =>
                              setPkgFirstMonthRentAmount(e.target.value)
                            }
                            className="w-full px-3 py-2 text-xs sm:text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 items-end pt-1">
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Payment Status
                          </label>
                          <select
                            value={status}
                            onChange={(e) => setStatus(e.target.value as PaymentStatus)}
                            className="w-full px-3 py-2 text-xs sm:text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          >
                            {PAYMENT_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="bg-white border border-blue-200 rounded-lg px-3.5 py-2 flex items-center justify-between gap-2">
                          <span className="text-xs sm:text-sm font-semibold text-slate-700">
                            Total Combined Receipt Amount
                          </span>
                          <span className="font-mono text-sm sm:text-base font-bold text-blue-900 tabular-nums">
                            {formatRM(pkgCombinedTotal)}
                          </span>
                        </div>
                      </div>

                      {receiptParsedAmount !== null && receiptParsedAmount > 0 && (
                        <div
                          className={`rounded-lg border p-2.5 text-xs space-y-1.5 ${
                            modalAmountMeta.isReceiptMismatch
                              ? 'bg-red-50 border-red-300 text-red-900'
                              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-semibold">
                              Receipt Amount: {formatRM(receiptParsedAmount)}
                            </span>
                            <span className="font-mono font-semibold tabular-nums">
                              Combined Package: {formatRM(pkgCombinedTotal)}
                            </span>
                          </div>
                          {modalAmountMeta.isReceiptMismatch && (
                            <p className="flex items-center gap-1.5 font-medium text-red-800">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              <span>
                                Warning: Combined package total ({formatRM(pkgCombinedTotal)}) differs from the parsed receipt amount ({formatRM(receiptParsedAmount)}). Verify portions before saving.
                              </span>
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  ) : recordMode === 'Bulk Arrears / Multi-Month Rent' ? (
                    <div className="space-y-3 sm:space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="block text-xs sm:text-sm font-medium text-slate-700">
                              Lump-Sum Amount (RM) <span className="text-red-600">*</span>
                            </label>
                            {receiptParsedAmount === null &&
                              modalAmountMeta.currentOutstanding > 0.009 && (
                                <button
                                  type="button"
                                  onClick={handleFillFullOutstanding}
                                  className="text-[11px] font-semibold text-blue-900 hover:text-blue-700 underline underline-offset-2 cursor-pointer whitespace-nowrap"
                                >
                                  Fill Full Outstanding ({formatRM(modalAmountMeta.currentOutstanding)})
                                </button>
                              )}
                          </div>
                          <input
                            type="number"
                            required
                            min={0.01}
                            max={50000}
                            step="0.01"
                            value={bulkLumpSumAmount}
                            onChange={(e) => {
                              manualFieldEditsRef.current.amount = true;
                              setBulkLumpSumAmount(e.target.value);
                            }}
                            placeholder="Enter exact RM paid"
                            className={`w-full px-3 py-2 text-xs sm:text-sm font-mono tabular-nums border rounded-lg focus:outline-none ${
                              modalAmountMeta.isReceiptMismatch
                                ? 'border-red-400 bg-red-50/40 focus:border-red-600'
                                : 'border-slate-200 focus:border-blue-900'
                            }`}
                          />
                        </div>
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Official Receipt No.
                          </label>
                          <input
                            type="text"
                            maxLength={32}
                            value={bulkReceiptNo}
                            onChange={(e) => setBulkReceiptNo(e.target.value)}
                            placeholder="Auto-generated if blank"
                            className="w-full px-3 py-2 text-xs sm:text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          />
                        </div>
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Payment Status
                          </label>
                          <select
                            value={status}
                            onChange={(e) => setStatus(e.target.value as PaymentStatus)}
                            className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          >
                            {PAYMENT_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {(receiptParsedAmount !== null || activeModalStudent) && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                              {receiptParsedAmount !== null && receiptParsedAmount > 0 && (
                                <span className="inline-flex items-center gap-2 font-semibold text-slate-900 font-mono tabular-nums">
                                  <span>Receipt Amount: {formatRM(receiptParsedAmount)}</span>
                                  {modalAmountMeta.isReceiptMismatch && (
                                    <button
                                      type="button"
                                      onClick={handleUseReceiptAmount}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-sans font-semibold text-blue-900 bg-white border border-blue-300 hover:bg-blue-50 rounded cursor-pointer"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Use Receipt Amount</span>
                                    </button>
                                  )}
                                </span>
                              )}
                              {activeModalStudent && (
                                <span className="font-medium text-slate-700 tabular-nums">
                                  Remaining Outstanding After This Payment:{' '}
                                  <strong className="font-mono text-slate-900">
                                    {formatRM(modalAmountMeta.remainingOutstandingAfterPayment)}
                                  </strong>
                                </span>
                              )}
                            </div>
                          </div>

                          {modalAmountMeta.isReceiptMismatch && receiptParsedAmount !== null && (
                            <div className="flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                              <div className="flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                                <div>
                                  <p className="font-bold text-red-900">
                                    Amount Mismatch Warning
                                  </p>
                                  <p>
                                    Entered amount ({formatRM(modalAmountMeta.enteredAmount)}) differs from the uploaded receipt amount ({formatRM(receiptParsedAmount)}). Confirm or reset before saving so the student&apos;s balance is not overstated or wiped out.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={handleUseReceiptAmount}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-900 bg-white border border-red-300 hover:bg-red-100 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Use Receipt Amount</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {bulkAllocationPreview ? (
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 sm:p-4 space-y-2.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div>
                              <p className="text-xs sm:text-sm font-semibold text-slate-900">
                                Receipt Allocation Preview (Oldest-First FIFO)
                              </p>
                              <p className="text-[11px] sm:text-xs text-slate-500 tabular-nums">
                                Open Arrears: {formatRM(bulkAllocationPreview.totalOpenArrearsBefore)} · Cleared: {formatRM(bulkAllocationPreview.arrearsClearedTotal)}
                                {bulkAllocationPreview.carryForwardTotal > 0.009
                                  ? ` · Carry-Forward Credit: ${formatRM(bulkAllocationPreview.carryForwardTotal)}`
                                  : ''}
                              </p>
                            </div>
                            <span className="font-mono text-xs sm:text-sm font-bold text-blue-900 tabular-nums">
                              Total: {formatRM(bulkAllocationPreview.totalAllocated)}
                            </span>
                          </div>

                          {bulkAllocationPreview.items.length === 0 ? (
                            <p className="text-xs sm:text-sm text-slate-500">
                              Enter a Lump-Sum Amount above RM 0.00 to preview month-by-month FIFO allocation.
                            </p>
                          ) : (
                            <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-48 overflow-y-auto">
                              {bulkAllocationPreview.items.map((item) => (
                                <div
                                  key={item.month}
                                  className="px-3 sm:px-4 py-2 flex items-center justify-between gap-3 text-xs sm:text-sm"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="font-mono font-semibold text-slate-900">
                                      {item.month}
                                    </span>
                                    <span className="text-slate-500">
                                      ({formatMonthShortLabel(item.month)})
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2.5 shrink-0">
                                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                      {formatRM(item.amount)}
                                    </span>
                                    <span
                                      className={`inline-flex items-center px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                        item.tag === 'Cleared'
                                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                          : item.tag === 'Partial'
                                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                                            : 'bg-blue-50 text-blue-900 border-blue-200'
                                      }`}
                                    >
                                      {item.tag}
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="p-3 sm:p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-600">
                          Select a resident above to preview oldest-first FIFO arrears allocation and next-month carry-forward.
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                        <div>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="block text-xs sm:text-sm font-medium text-slate-700">
                              {recordMode === 'Rent Refund' ||
                              recordMode === 'Deposit Refund'
                                ? 'Refund Amount (RM)'
                                : 'Amount (RM)'}{' '}
                              <span className="text-red-600">*</span>
                            </label>
                            {receiptParsedAmount === null &&
                              modalAmountMeta.currentOutstanding > 0.009 && (
                                <button
                                  type="button"
                                  onClick={handleFillFullOutstanding}
                                  className="text-[11px] font-semibold text-blue-900 hover:text-blue-700 underline underline-offset-2 cursor-pointer whitespace-nowrap"
                                >
                                  Fill Full Outstanding ({formatRM(modalAmountMeta.currentOutstanding)})
                                </button>
                              )}
                          </div>
                          <input
                            type="number"
                            required
                            min={0.01}
                            max={50000}
                            step="0.01"
                            value={amount}
                            onChange={(e) => {
                              manualFieldEditsRef.current.amount = true;
                              setAmount(e.target.value);
                            }}
                            placeholder="Enter exact RM paid"
                            className={`w-full px-3 py-2 text-xs sm:text-sm font-mono tabular-nums border rounded-lg focus:outline-none ${
                              modalAmountMeta.isReceiptMismatch
                                ? 'border-red-400 bg-red-50/40 focus:border-red-600'
                                : 'border-slate-200 focus:border-blue-900'
                            }`}
                          />
                        </div>
                        <div>
                          <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                            Payment Status
                          </label>
                          <select
                            value={status}
                            onChange={(e) => setStatus(e.target.value as PaymentStatus)}
                            className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                          >
                            {PAYMENT_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {st}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {(receiptParsedAmount !== null || activeModalStudent) && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                              {receiptParsedAmount !== null && receiptParsedAmount > 0 && (
                                <span className="inline-flex items-center gap-2 font-semibold text-slate-900 font-mono tabular-nums">
                                  <span>Receipt Amount: {formatRM(receiptParsedAmount)}</span>
                                  {modalAmountMeta.isReceiptMismatch && (
                                    <button
                                      type="button"
                                      onClick={handleUseReceiptAmount}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-sans font-semibold text-blue-900 bg-white border border-blue-300 hover:bg-blue-50 rounded cursor-pointer"
                                    >
                                      <RotateCcw className="w-3 h-3" />
                                      <span>Use Receipt Amount</span>
                                    </button>
                                  )}
                                </span>
                              )}
                              {activeModalStudent && recordMode !== 'Rent Refund' && (
                                <span className="font-medium text-slate-700 tabular-nums">
                                  Remaining Outstanding After This Payment:{' '}
                                  <strong className="font-mono text-slate-900">
                                    {formatRM(modalAmountMeta.remainingOutstandingAfterPayment)}
                                  </strong>
                                </span>
                              )}
                            </div>
                          </div>

                          {modalAmountMeta.isReceiptMismatch && receiptParsedAmount !== null && (
                            <div className="flex items-start justify-between gap-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2.5 text-xs text-red-800">
                              <div className="flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                                <div>
                                  <p className="font-bold text-red-900">
                                    Amount Mismatch Warning
                                  </p>
                                  <p>
                                    Entered amount ({formatRM(modalAmountMeta.enteredAmount)}) differs from the uploaded receipt amount ({formatRM(receiptParsedAmount)}). Confirm or reset before saving so the student&apos;s balance is not overstated or wiped out.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={handleUseReceiptAmount}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-900 bg-white border border-red-300 hover:bg-red-100 rounded-md cursor-pointer whitespace-nowrap shrink-0"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Use Receipt Amount</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {installmentPreview && (
                        <div
                          className={`p-3 sm:p-3.5 rounded-lg border text-xs sm:text-sm space-y-1 ${
                            installmentPreview.isFullSettlement
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              : 'bg-amber-50 border-amber-200 text-amber-900'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap font-semibold">
                            <span>
                              {installmentPreview.remainingBeforeEntry <= 0.009
                                ? `${billingMonth} Already Settled`
                                : installmentPreview.isFullSettlement
                                  ? `Full Settlement for ${billingMonth}`
                                  : `Partial / Installment Payment (${formatRM(installmentPreview.remainingAfterEntry)} remaining)`}
                            </span>
                            <span className="font-mono tabular-nums">
                              Target: {formatRM(installmentPreview.monthTargetCharge)}
                            </span>
                          </div>
                          <p className="text-xs opacity-90 tabular-nums">
                            Prior credited for {billingMonth}:{' '}
                            <strong className="font-mono">
                              {formatRM(installmentPreview.alreadyCreditedForMonth)}
                            </strong>{' '}
                            ({installmentPreview.existingInstallmentsCount} prior{' '}
                            {installmentPreview.existingInstallmentsCount === 1
                              ? 'entry'
                              : 'entries'}
                            )
                          </p>
                        </div>
                      )}
                    </>
                  )}

                  {/* Payment Method, Date & Reference No. */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                        Payment Method
                      </label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                        className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                        {recordMode === 'Rent Refund' ||
                        recordMode === 'Deposit Refund'
                          ? 'Refund Date'
                          : 'Transaction Date'}
                      </label>
                      <input
                        type="date"
                        required
                        value={paymentDate}
                        onChange={(e) => {
                          manualFieldEditsRef.current.paymentDate = true;
                          setPaymentDate(e.target.value);
                        }}
                        className="w-full px-3 py-2 text-xs sm:text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                    <div className="sm:col-span-2 lg:col-span-1">
                      <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                        {recordMode === 'Rent Refund' ||
                        recordMode === 'Deposit Refund'
                          ? 'Voucher / Reference No.'
                          : 'Bank Reference No.'}
                      </label>
                      <input
                        type="text"
                        maxLength={64}
                        value={bankRefNo}
                        onChange={(e) => {
                          manualFieldEditsRef.current.bankRefNo = true;
                          setBankRefNo(e.target.value);
                        }}
                        placeholder={
                          recordMode === 'Rent Refund'
                            ? 'e.g. PV-REFUND-202611'
                            : recordMode === 'Deposit Refund'
                              ? 'e.g. PV-DEP-202611'
                              : 'e.g. DUITNOW-20261118-01'
                        }
                        className="w-full px-3 py-2 text-xs sm:text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs sm:text-sm font-medium text-slate-700 mb-1">
                      {recordMode === 'Rent Refund'
                        ? 'Management Approval Notes'
                        : recordMode === 'Deposit Refund'
                          ? 'Refund / Voucher Notes'
                          : 'Remarks / Notes'}
                    </label>
                    <input
                      type="text"
                      maxLength={240}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder={
                        recordMode === 'Rent Refund'
                          ? 'e.g. Early checkout pro-rata refund approved by Management'
                          : recordMode === 'Deposit Refund'
                            ? 'e.g. Security deposit refunded via bank transfer upon check-out'
                            : recordMode === 'Bulk Arrears / Multi-Month Rent'
                              ? 'e.g. Bulk settlement of arrears + advance credit'
                              : recordMode === 'First Registration Package'
                                ? 'e.g. Check-in registration package settlement'
                                : 'Optional receipt notes or waiver justification'
                      }
                      className="w-full px-3 py-2 text-xs sm:text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                {/* Pinned Footer */}
                <div className="shrink-0 px-3 sm:px-5 lg:px-6 py-3 sm:py-3.5 border-t border-slate-200 bg-slate-50/80 flex flex-wrap items-center justify-end gap-2.5 sm:gap-3">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="px-4 py-2 text-xs sm:text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs sm:text-sm font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {submitting
                      ? 'Recording...'
                      : recordMode === 'Rent Refund'
                        ? 'Record Rent Refund'
                        : recordMode === 'Deposit Refund'
                          ? 'Record Deposit Refund'
                          : recordMode === 'First Registration Package'
                            ? `Issue Combined Receipt (${formatRM(pkgCombinedTotal)})`
                            : recordMode === 'Bulk Arrears / Multi-Month Rent'
                              ? 'Split & Issue Bulk Receipt'
                              : 'Issue Receipt & Save'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Edit Payment Modal */}
      {editingPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            {/* Pinned Header */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900">
                  Edit Transaction · {getPaymentReceiptNo(editingPayment)}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingPayment.studentName} ({editingPayment.roomId})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingPayment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleSaveEdit}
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
                      {paymentType === 'Rent Refund' ||
                      paymentType === 'Deposit Refund'
                        ? 'Refunded Month (YYYY-MM)'
                        : 'Billing Month'}
                    </label>
                    <input
                      type="month"
                      required
                      value={billingMonth}
                      onChange={(e) => setBillingMonth(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Type
                    </label>
                    <select
                      value={paymentType}
                      onChange={(e) => {
                        const next = e.target.value as PaymentType;
                        setPaymentType(next);
                        if (next === 'Rent Refund') {
                          setApplyLeniencyWaiver(true);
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

                {paymentType === 'Rent Refund' && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 space-y-2 text-xs text-rose-900">
                    <p className="font-medium">
                      Management-approved Monthly Rent Refund deducts the refunded amount from collected rent totals and monthly reports.
                    </p>
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={applyLeniencyWaiver}
                        onChange={(e) => setApplyLeniencyWaiver(e.target.checked)}
                        className="mt-0.5 rounded border-rose-300 text-blue-900 focus:ring-blue-900"
                      />
                      <span>
                        <strong>Apply Leniency Waiver</strong> (Reduce student&apos;s expected rent by refunded amount so they are not flagged as overdue)
                      </span>
                    </label>
                  </div>
                )}

                {paymentType === 'Deposit Refund' && (
                  <div className="p-2.5 rounded-lg bg-teal-50 border border-teal-200 text-xs text-teal-900">
                    Deposit Refund records the return of security deposit and does not alter Monthly Rent Paid or Rent Outstanding Balance.
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      {paymentType === 'Rent Refund' ||
                      paymentType === 'Deposit Refund'
                        ? 'Refund Amount (RM)'
                        : 'Amount (RM)'}
                    </label>
                    <input
                      type="number"
                      required
                      min={0}
                      max={50000}
                      step="0.01"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Status
                    </label>
                    <select
                      value={status}
                      onChange={(e) => setStatus(e.target.value as PaymentStatus)}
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

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Method
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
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
                      {paymentType === 'Rent Refund' ||
                      paymentType === 'Deposit Refund'
                        ? 'Refund Date'
                        : 'Transaction Date'}
                    </label>
                    <input
                      type="date"
                      required
                      value={paymentDate}
                      onChange={(e) => setPaymentDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {paymentType === 'Rent Refund' ||
                    paymentType === 'Deposit Refund'
                      ? 'Voucher / Reference No.'
                      : 'Bank Reference No.'}
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={bankRefNo}
                    onChange={(e) => setBankRefNo(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {paymentType === 'Rent Refund'
                      ? 'Management Approval Notes'
                      : paymentType === 'Deposit Refund'
                        ? 'Refund / Voucher Notes'
                        : 'Notes'}
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Physical Receipt Status
                    </label>
                    <select
                      value={editPhysStatus}
                      onChange={(e) =>
                        setEditPhysStatus(e.target.value as PhysicalReceiptStatus)
                      }
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    >
                      <option value="Pending Issuance">Pending Issuance</option>
                      <option value="Issued">Issued</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Physical Receipt Book No.
                    </label>
                    <input
                      type="text"
                      maxLength={64}
                      value={editPhysNo}
                      onChange={(e) => setEditPhysNo(e.target.value)}
                      placeholder="e.g. BK-DJ2-0148"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                    />
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0">
                      {modalAttachedIsPdf ? (
                        <FileText className="w-4 h-4 text-rose-700 shrink-0" />
                      ) : (
                        <ImageIcon className="w-4 h-4 text-slate-500 shrink-0" />
                      )}
                      <span className="text-xs text-slate-700 truncate">
                        {proofImageData || livePdfBlobUrl
                          ? modalAttachedIsPdf
                            ? `${receiptFileName || 'Payment_Receipt.pdf'}${receiptFileSize ? ` (${formatFileSize(receiptFileSize)})` : ''}`
                            : receiptFileName || 'Payment proof image attached'
                          : 'No payment proof attached'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {modalAttachedIsPdf && modalPdfBlobUrl && (
                        <button
                          type="button"
                          onClick={() => setModalPdfPreviewOpen(true)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md cursor-pointer whitespace-nowrap"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Preview PDF</span>
                        </button>
                      )}
                      {(proofImageData || livePdfBlobUrl) && (
                        <button
                          type="button"
                          onClick={clearAttachedProof}
                          className="text-xs font-medium text-red-700 hover:text-red-800 cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                      <label className="px-2.5 py-1 text-xs font-semibold text-blue-900 bg-white border border-blue-200 hover:bg-blue-50 rounded-md cursor-pointer whitespace-nowrap">
                        <span>
                          {proofImageData || livePdfBlobUrl ? 'Replace File' : 'Attach Image / PDF'}
                        </span>
                        <input
                          type="file"
                          accept="image/*,application/pdf,.pdf"
                          className="sr-only"
                          disabled={scanningProof}
                          onChange={(e) => void handleProofFileSelected(e, false)}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>

              {/* Pinned Footer */}
              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingPayment(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Update Payment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Payment Confirmation Modal */}
      {deletingPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Delete Payment {getPaymentReceiptNo(deletingPayment)}?
              </h2>
              <button
                type="button"
                onClick={() => setDeletingPayment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
              <p className="text-sm text-slate-600">
                This will permanently remove the{' '}
                <span className="font-mono font-semibold text-slate-900">
                  {formatRM(deletingPayment.amount)}
                </span>{' '}
                ({deletingPayment.paymentType} · {deletingPayment.billingMonth}) entry for{' '}
                <strong>{deletingPayment.studentName}</strong> and recalculate their ledger
                balance.
              </p>
              {formError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {formError}
                </div>
              )}
            </div>

            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setDeletingPayment(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeletePayment}
                disabled={submitting}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {submitting ? 'Deleting...' : 'Delete Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* View Proof Lightbox Modal */}
      {viewingProofPayment && viewingProofPayment.proofImageData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-[95vw] max-w-4xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-base font-semibold text-slate-900 flex items-center gap-2">
                  {viewingProofIsPdf ? (
                    <FileText className="w-4 h-4 text-rose-700 shrink-0" />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-slate-600 shrink-0" />
                  )}
                  <span className="truncate">
                    {viewingProofIsPdf ? 'PDF Receipt' : 'Payment Proof'} ·{' '}
                    {getPaymentReceiptNo(viewingProofPayment)}
                  </span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {viewingProofPayment.studentName} ({viewingProofPayment.roomId}) ·{' '}
                  {formatRM(viewingProofPayment.amount)} ·{' '}
                  {getPaymentBankRef(viewingProofPayment) || viewingProofPayment.paymentMethod}
                  {viewingProofPayment.receiptFileName
                    ? ` · ${viewingProofPayment.receiptFileName}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingProofPayment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close proof preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6">
              {viewingProofIsPdf && viewingProofPdfBlobUrl ? (
                <div className="bg-slate-100 rounded-lg p-2 border border-slate-200">
                  <iframe
                    src={viewingProofPdfBlobUrl}
                    title={`PDF receipt for ${getPaymentReceiptNo(viewingProofPayment)}`}
                    className="w-full h-[65vh] rounded bg-white"
                  />
                </div>
              ) : (
                <div className="bg-slate-100 rounded-lg p-3 flex items-center justify-center">
                  <img
                    src={viewingProofPayment.proofImageData}
                    alt={`Payment proof for ${getPaymentReceiptNo(viewingProofPayment)}`}
                    className="max-w-full max-h-[65vh] object-contain rounded"
                  />
                </div>
              )}
            </div>

            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-end gap-2.5">
              {viewingProofIsPdf && viewingProofPdfBlobUrl && (
                <>
                  <a
                    href={viewingProofPdfBlobUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open PDF in New Tab</span>
                  </a>
                  <a
                    href={viewingProofPdfBlobUrl}
                    download={
                      viewingProofPayment.receiptFileName ||
                      `${getPaymentReceiptNo(viewingProofPayment)}.pdf`
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Open / Download PDF</span>
                  </a>
                </>
              )}
              <button
                type="button"
                onClick={() => setViewingProofPayment(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline PDF Preview Modal for Record / Edit Payment */}
      {modalPdfPreviewOpen && modalPdfBlobUrl && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-2 sm:p-4 print:hidden">
          <div className="w-[95vw] max-w-4xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-2xl border border-slate-200">
            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-b border-slate-100 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-rose-700 shrink-0" />
                <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900 truncate">
                  {receiptFileName || 'PDF Receipt Preview'}
                </h2>
                {receiptFileSize && (
                  <span className="text-xs text-slate-500 tabular-nums shrink-0">
                    ({formatFileSize(receiptFileSize)})
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setModalPdfPreviewOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer shrink-0"
                aria-label="Close PDF preview"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 min-h-0 p-3 sm:p-5 bg-slate-100">
              <iframe
                src={modalPdfBlobUrl}
                title={receiptFileName || 'Uploaded PDF Receipt'}
                className="w-full h-[68vh] rounded-lg border border-slate-200 bg-white"
              />
            </div>

            <div className="shrink-0 px-4 sm:px-6 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2.5">
              <a
                href={modalPdfBlobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in New Tab</span>
              </a>
              <a
                href={modalPdfBlobUrl}
                download={receiptFileName || 'payment-receipt.pdf'}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download PDF</span>
              </a>
              <button
                type="button"
                onClick={() => setModalPdfPreviewOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mark Physical Receipt Issued Modal */}
      {issuingReceiptPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:hidden">
          <div className="w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200">
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900">
                  Mark Physical Receipt Issued
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {getPaymentReceiptNo(issuingReceiptPayment)} · {issuingReceiptPayment.studentName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIssuingReceiptPayment(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form
              onSubmit={handleConfirmPhysicalReceiptIssued}
              className="flex flex-col flex-1 min-h-0 overflow-hidden"
            >
              <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 space-y-4">
                {formError && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {formError}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Physical Receipt Book No. (Optional)
                  </label>
                  <input
                    type="text"
                    maxLength={64}
                    value={physicalReceiptNoInput}
                    onChange={(e) => setPhysicalReceiptNoInput(e.target.value)}
                    placeholder="e.g. BK-DJ2-0148"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-900"
                  />
                  <p className="text-xs text-slate-500 mt-1">
                    Confirm that the hardcopy GIS official receipt has been written and handed to the resident.
                  </p>
                </div>
              </div>

              <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setIssuingReceiptPayment(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Confirm Receipt Issued'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable Official Receipt Modal */}
      {printingPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 print:static print:bg-white print:p-0 print:block">
          <div className="w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden rounded-xl bg-white shadow-xl border border-slate-200 print:max-h-none print:overflow-visible print:shadow-none print:border-0 print:rounded-none print:max-w-none">
            {/* Pinned Header (hidden when printing) */}
            <div className="shrink-0 px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 print:hidden">
              <span className="text-xs font-semibold text-slate-600 uppercase tracking-wider">
                Official Receipt Preview
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg cursor-pointer whitespace-nowrap"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrintingPayment(null)}
                  className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Close receipt preview"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Institutional Receipt Sheet */}
            <div className="flex-1 overflow-y-auto min-h-0 p-4 sm:p-6 print:overflow-visible print:p-4">
              <div className="space-y-6 text-slate-900">
                <div className="flex items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-blue-900 text-white flex items-center justify-center shrink-0">
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="font-display text-lg font-bold tracking-tight text-slate-900">
                        GLOBAL INSTITUTE OF STUDIES (GIS) NILAI
                      </h2>
                      <p className="text-xs text-slate-600">
                        Hostel Management &amp; Student Finance Office · Nilai, Negeri Sembilan
                      </p>
                      <p className="text-xs text-slate-500">
                        Properties: Apartment Desa Jati 2 · Nilai Square
                      </p>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-bold uppercase tracking-wider text-blue-900">
                      {printingPayment.paymentType === 'Rebate / Fee Waiver'
                        ? 'Official Waiver Credit Note'
                        : printingPayment.paymentType === 'Rent Refund'
                          ? 'Official Rent Refund Voucher'
                          : printingPayment.paymentType === 'Deposit Refund'
                            ? 'Official Deposit Refund Voucher'
                            : 'Official Payment Receipt'}
                    </p>
                    <p className="font-mono text-sm font-bold text-slate-900 mt-1">
                      {getPaymentReceiptNo(printingPayment)}
                    </p>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">
                      Date: {printingPayment.paymentDate}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 text-xs">
                  <div className="space-y-1.5">
                    <p className="font-semibold uppercase tracking-wider text-slate-500">
                      Received From / Resident
                    </p>
                    <p className="text-sm font-semibold text-slate-900">
                      {printingPayment.studentName}
                    </p>
                    <p className="font-mono text-slate-700">
                      ID: {printingPayment.studentId}
                    </p>
                    <p className="text-slate-700">
                      Hostel: {printingPayment.hostelLocation}
                    </p>
                    <p className="font-mono text-slate-700">
                      Room / Bed: {printingPayment.roomId}
                    </p>
                  </div>
                  <div className="space-y-1.5 sm:text-right">
                    <p className="font-semibold uppercase tracking-wider text-slate-500">
                      Transaction Metadata
                    </p>
                    <p className="text-slate-700">
                      Billing Period:{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        {Array.from(
                          new Set(printingReceiptRows.map((r) => r.billingMonth))
                        ).join(', ')}
                      </span>
                    </p>
                    <p className="text-slate-700">
                      Method:{' '}
                      <span className="font-medium text-slate-900">
                        {printingPayment.paymentMethod}
                      </span>
                    </p>
                    <p className="text-slate-700">
                      Bank Ref:{' '}
                      <span className="font-mono text-slate-900">
                        {getPaymentBankRef(printingPayment) || '—'}
                      </span>
                    </p>
                    <p className="text-slate-700">
                      Ledger Status:{' '}
                      <span className="font-semibold text-slate-900">
                        {printingPayment.status}
                      </span>
                    </p>
                    <p className="text-slate-700">
                      Physical Receipt:{' '}
                      <span className="font-mono text-slate-900">
                        {getPhysicalReceiptStatus(printingPayment)}
                        {printingPayment.physicalReceiptNo
                          ? ` (${printingPayment.physicalReceiptNo})`
                          : ''}
                      </span>
                    </p>
                  </div>
                </div>

                <table className="w-full text-left border border-slate-200 rounded-lg overflow-hidden text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <th className="py-2.5 px-4">Item Description</th>
                      <th className="py-2.5 px-4">Billing Period</th>
                      <th className="py-2.5 px-4 text-right">Amount (RM)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {printingReceiptRows.map((row) => (
                      <tr key={row.paymentId} className="border-b border-slate-100">
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">
                            {row.paymentType}
                          </p>
                          {row.notes && (
                            <p className="text-slate-600 mt-0.5">{row.notes}</p>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700">
                          {row.billingMonth}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {formatRM(row.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                {(() => {
                  const totalCashReceipt = printingReceiptRows
                    .filter(
                      (r) =>
                        isCashPaymentType(r.paymentType) && r.status === 'Paid'
                    )
                    .reduce((s, r) => s + r.amount, 0);

                  return (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4">
                      <div className="text-xs text-slate-600">
                        {printingReceiptRows.length > 1 ? (
                          <span>
                            Combined Official Receipt ({printingReceiptRows.length}{' '}
                            linked ledger items · {printingPayment.paymentMethod})
                          </span>
                        ) : printingPayment.paymentType === 'Rent Refund' ? (
                          <span>
                            Management-approved rent refund disbursed ({printingPayment.paymentMethod})
                            {getRentRefundWaivedAmount(printingPayment) > 0
                              ? ` · Leniency Waiver of ${formatRM(getRentRefundWaivedAmount(printingPayment))} applied`
                              : ''}
                          </span>
                        ) : printingPayment.paymentType === 'Deposit Refund' ? (
                          <span>
                            Security deposit refund disbursed ({printingPayment.paymentMethod}) · Non-rent deposit return
                          </span>
                        ) : isCashPaymentType(printingPayment.paymentType) ? (
                          <span>
                            Cash / Bank Settlement Amount ({printingPayment.paymentMethod})
                          </span>
                        ) : (
                          <span>
                            Non-cash internal rebate / fee waiver applied to rent balance (excluded from cash collection totals).
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-xs uppercase tracking-wider text-slate-500 font-semibold">
                          {printingPayment.paymentType === 'Rent Refund'
                            ? 'Total Cash Refunded'
                            : printingPayment.paymentType === 'Deposit Refund'
                              ? 'Total Deposit Refunded'
                              : 'Total Cash Received'}
                        </p>
                        <p
                          className={`font-mono text-xl font-bold tabular-nums ${
                            printingPayment.paymentType === 'Rent Refund'
                              ? 'text-rose-700'
                              : printingPayment.paymentType === 'Deposit Refund'
                                ? 'text-teal-800'
                                : 'text-slate-900'
                          }`}
                        >
                          {printingReceiptRows.length > 1
                            ? formatRM(totalCashReceipt)
                            : printingPayment.paymentType === 'Rent Refund' ||
                                printingPayment.paymentType === 'Deposit Refund'
                              ? printingPayment.status === 'Paid'
                                ? `-${formatRM(printingPayment.amount)}`
                                : formatRM(0)
                              : isCashPaymentType(printingPayment.paymentType) &&
                                  printingPayment.status === 'Paid'
                                ? formatRM(printingPayment.amount)
                                : formatRM(0)}
                        </p>
                      </div>
                    </div>
                  );
                })()}

                <div className="pt-4 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500">
                  <div>
                    <p>
                      Recorded By:{' '}
                      <span className="font-medium text-slate-700">
                        {getPaymentRecordedBy(printingPayment)}
                      </span>
                    </p>
                    <p className="tabular-nums">
                      Timestamp:{' '}
                      {formatTimestamp(
                        printingPayment.recordedAt || printingPayment.updatedAt
                      )}
                    </p>
                  </div>
                  <p className="italic text-slate-400">
                    Computer-generated official receipt · GIS Nilai Hostel System
                  </p>
                </div>
              </div>
            </div>

            {/* Pinned Footer (hidden when printing) */}
            <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-end gap-3 print:hidden">
              <button
                type="button"
                onClick={() => setPrintingPayment(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Print Receipt</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <BulkImportModal
        isOpen={showImportModal}
        importType="payments"
        staffRole={staffRole}
        rooms={[]}
        students={students}
        payments={payments}
        staffEmail={staffEmail}
        onClose={() => setShowImportModal(false)}
        onImportComplete={(msg) => setFeedbackBanner(msg)}
      />
    </div>
  );
}
