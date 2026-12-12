import type {
  RefundRequestStatus,
  PaymentMethod,
  PaymentVerificationStatus,
  TransactionType,
  ParentOrderStatus,
} from "../../generated/prisma/enums.js";

export interface CompleteRefundDto {
  refund_method: PaymentMethod;
  refund_reference: string;
  notes?: string | null;
}

export interface FailRefundDto {
  failure_reason: string;
}

export interface CancelRefundDto {
  cancellation_reason: string;
}

export interface ListRefundsQuery {
  status?: RefundRequestStatus;
  payment_id?: string;
  parent_order_id?: string;
  page?: number;
  limit?: number;
}

export interface RefundRequestResponse {
  id: string;
  paymentId: string;
  parentOrderId: string;
  subOrderId: string | null;
  amount: number;
  reason: string;
  status: RefundRequestStatus;
  requestedBy: string;
  processedBy: string | null;
  refundMethod: PaymentMethod;
  refundReference: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  processedAt?: Date | null;
}

export interface RefundRequestDetailResponse extends RefundRequestResponse {
  payment?: {
    id: string;
    verificationStatus: PaymentVerificationStatus;
    baseExpectedAmount: number;
    actualNetCashReceived: number;
    pendingRefundCommitments: number;
    availableRefundableFunds: number;
  };
  parentOrder?: {
    id: string;
    customerId: string;
    parentOrderStatus: ParentOrderStatus;
    totalAmount: number;
  };
  transaction?: {
    id: string;
    type: TransactionType;
    amount: number;
    paymentMethod: PaymentMethod;
    transactionReference: string;
    notes: string | null;
    performedBy: string;
    createdAt: Date;
  } | null;
}

