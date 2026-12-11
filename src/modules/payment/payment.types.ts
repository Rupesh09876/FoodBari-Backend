import type {
  PaymentVerificationStatus,
  PaymentMethod,
  TransactionType,
  AdjustmentDirection,
} from "../../generated/prisma/enums.js";

export interface RecordReceiptDto {
  amount: string;
  payment_method: PaymentMethod;
  transaction_reference: string;
  notes?: string | null;
}

export interface RecordReversalDto {
  target_transaction_id: string;
  amount: string;
  reversal_reference: string;
  reason: string;
}

export interface PaymentTransactionResponse {
  id: string;
  paymentId: string;
  type: TransactionType;
  amount: number;
  paymentMethod: PaymentMethod;
  transactionReference: string;
  targetTransactionId?: string | null;
  refundRequestId?: string | null;
  notes: string | null;
  performedBy: string;
  createdAt: Date;
}

export interface PaymentAdjustmentResponse {
  id: string;
  paymentId: string;
  direction: AdjustmentDirection;
  amount: number;
  reason: string;
  appliedBy: string;
  createdAt: Date;
}

export interface PaymentSummaryResponse {
  id: string;
  parentOrderId: string;
  baseExpectedAmount: number;
  totalActualReceipts: number;
  totalReceiptReversals: number;
  totalCompletedRefunds: number;
  actualNetCashReceived: number;
  pendingRefundCommitments: number;
  availableRefundableFunds: number;
  expectedPayableAmount: number;
  outstandingAmount: number;
  overpaymentAmount: number;
  verificationStatus: PaymentVerificationStatus;
  verifiedBy: string | null;
  verifiedAt: Date | null;
  adminNotes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaymentDetailResponse extends PaymentSummaryResponse {
  parentOrder?: {
    id: string;
    customerId: string;
    parentOrderStatus: string;
    totalAmount: number;
  };
  transactions: PaymentTransactionResponse[];
  adjustments: PaymentAdjustmentResponse[];
}

