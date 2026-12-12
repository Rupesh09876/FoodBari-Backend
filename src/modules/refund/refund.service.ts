import { prisma } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  RefundRequestStatus,
  PaymentMethod,
  PaymentVerificationStatus,
  TransactionType,
  ParentOrderStatus,
} from "../../generated/prisma/enums.js";
import {
  NotFoundError,
  ConflictError,
  ValidationError,
  HttpError,
} from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import { isTransientTransactionConflict } from "../order/order.service.js";
import { deriveParentOrderStatus } from "../order/order.state.js";
import { calculatePaymentFinancials } from "../payment/payment.service.js";
import type {
  CompleteRefundDto,
  FailRefundDto,
  CancelRefundDto,
  ListRefundsQuery,
  RefundRequestResponse,
  RefundRequestDetailResponse,
} from "./refund.types.js";

/**
 * Test fault injector for verifying ACID atomicity and rollback behavior during refund operations.
 */
export class RefundTestFaultInjector {
  private static faultPoint: string | null = null;

  static setFault(point: string | null): void {
    RefundTestFaultInjector.faultPoint = point;
  }

  static checkFault(point: string): void {
    if (RefundTestFaultInjector.faultPoint === point) {
      throw new Error(`[TEST_FAULT_INJECTION] Simulated failure at ${point}`);
    }
  }
}

export class RefundService {
  /**
   * Retrieves single refund request details with associated payment, parent order, and transaction.
   */
  async getRefundById(refundRequestId: string): Promise<RefundRequestDetailResponse> {
    const refund = await prisma.refundRequest.findUnique({
      where: { id: refundRequestId },
      include: {
        payment: {
          include: {
            transactions: { orderBy: { createdAt: "asc" } },
            adjustments: { orderBy: { createdAt: "asc" } },
            refundRequests: { orderBy: { createdAt: "asc" } },
          },
        },
        parentOrder: {
          select: {
            id: true,
            customerId: true,
            parentOrderStatus: true,
            totalAmount: true,
          },
        },
        transactions: {
          orderBy: { createdAt: "desc" },
          take: 1,
        },
      },
    });

    if (!refund) {
      throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
    }

    let paymentSummary: RefundRequestDetailResponse["payment"];
    if (refund.payment) {
      const calc = calculatePaymentFinancials(
        refund.payment.baseExpectedAmount,
        refund.payment.transactions,
        refund.payment.adjustments,
        refund.payment.refundRequests
      );
      paymentSummary = {
        id: refund.payment.id,
        verificationStatus: refund.payment.verificationStatus,
        baseExpectedAmount: refund.payment.baseExpectedAmount.toNumber(),
        actualNetCashReceived: calc.actualNetCashReceived.toNumber(),
        pendingRefundCommitments: calc.pendingRefundCommitments.toNumber(),
        availableRefundableFunds: calc.availableRefundableFunds.toNumber(),
      };
    }

    const completedTx = refund.transactions[0];

    return {
      id: refund.id,
      paymentId: refund.paymentId,
      parentOrderId: refund.parentOrderId,
      subOrderId: refund.subOrderId,
      amount: refund.amount.toNumber(),
      reason: refund.reason,
      status: refund.status,
      requestedBy: refund.requestedBy,
      processedBy: refund.processedBy,
      refundMethod: refund.refundMethod,
      refundReference: refund.refundReference,
      failureReason: refund.failureReason,
      createdAt: refund.createdAt,
      updatedAt: refund.updatedAt,
      payment: paymentSummary,
      parentOrder: refund.parentOrder
        ? {
            id: refund.parentOrder.id,
            customerId: refund.parentOrder.customerId,
            parentOrderStatus: refund.parentOrder.parentOrderStatus,
            totalAmount: refund.parentOrder.totalAmount.toNumber(),
          }
        : undefined,
      transaction: completedTx
        ? {
            id: completedTx.id,
            type: completedTx.type,
            amount: completedTx.amount.toNumber(),
            paymentMethod: completedTx.paymentMethod,
            transactionReference: completedTx.transactionReference,
            notes: completedTx.notes,
            performedBy: completedTx.performedBy,
            createdAt: completedTx.createdAt,
          }
        : null,
    };
  }

  /**
   * Lists refund requests with optional filters and pagination.
   */
  async listRefundRequests(
    query: ListRefundsQuery
  ): Promise<{ refunds: RefundRequestResponse[]; total: number; totalPages: number }> {
    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? Math.min(query.limit, 50) : 10;
    const skip = (page - 1) * limit;

    const whereClause: Prisma.RefundRequestWhereInput = {};
    if (query.status) {
      whereClause.status = query.status;
    }
    if (query.payment_id) {
      whereClause.paymentId = query.payment_id;
    }
    if (query.parent_order_id) {
      whereClause.parentOrderId = query.parent_order_id;
    }

    const [total, rows] = await Promise.all([
      prisma.refundRequest.count({ where: whereClause }),
      prisma.refundRequest.findMany({
        where: whereClause,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return {
      refunds: rows.map((r) => ({
        id: r.id,
        paymentId: r.paymentId,
        parentOrderId: r.parentOrderId,
        subOrderId: r.subOrderId,
        amount: r.amount.toNumber(),
        reason: r.reason,
        status: r.status,
        requestedBy: r.requestedBy,
        processedBy: r.processedBy,
        refundMethod: r.refundMethod,
        refundReference: r.refundReference,
        failureReason: r.failureReason,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      })),
      total,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Transitions a refund request from PENDING to PROCESSING.
   * Assigns authenticated admin as processor and validates refundable funds.
   */
  async processRefund(
    adminId: string,
    refundRequestId: string,
    ipAddress?: string
  ): Promise<RefundRequestDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch initial refund record to identify the parent payment
            const targetRefund = await tx.refundRequest.findUnique({
              where: { id: refundRequestId },
              select: { id: true, paymentId: true },
            });

            if (!targetRefund) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            // 2. Lock Payment row first (Deterministic Lock Order across the platform)
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${targetRefund.paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Associated payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 3. Lock RefundRequest row second
            const lockedRefunds: any = await tx.$queryRaw`
              SELECT id, payment_id, parent_order_id, sub_order_id, amount, reason, status,
                     requested_by, processed_by, refund_method, refund_reference, failure_reason,
                     created_at, updated_at
              FROM refund_requests
              WHERE id = ${refundRequestId}::uuid
              FOR UPDATE
            `;

            if (!lockedRefunds || lockedRefunds.length === 0) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            const refundReq = lockedRefunds[0];

            // 4. Validate status transition (PENDING -> PROCESSING)
            if (refundReq.status === RefundRequestStatus.PROCESSING) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                "Refund request is already in PROCESSING status"
              );
            }
            if (refundReq.status === RefundRequestStatus.COMPLETED) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_COMPLETED",
                "Cannot process an already completed refund request"
              );
            }
            if (refundReq.status === RefundRequestStatus.FAILED) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                "Failed refund request must be retried before processing"
              );
            }
            if (refundReq.status !== RefundRequestStatus.PENDING) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                `Cannot process refund request with status ${refundReq.status}`
              );
            }

            // 5. Financial verification: verify retained net cash covers this commitment
            const [allTransactions, allAdjustments, allRefundRequests] = await Promise.all([
              tx.paymentTransaction.findMany({ where: { paymentId: currentPayment.id } }),
              tx.paymentAdjustment.findMany({ where: { paymentId: currentPayment.id } }),
              tx.refundRequest.findMany({ where: { paymentId: currentPayment.id } }),
            ]);

            const baseExpected = new Prisma.Decimal(currentPayment.base_expected_amount);
            const financials = calculatePaymentFinancials(
              baseExpected,
              allTransactions,
              allAdjustments,
              allRefundRequests
            );

            const refundAmount = new Prisma.Decimal(refundReq.amount);
            const otherPendingCommitments = allRefundRequests
              .filter(
                (r) =>
                  r.id !== refundRequestId &&
                  (r.status === RefundRequestStatus.PENDING ||
                    r.status === RefundRequestStatus.PROCESSING)
              )
              .reduce((sum, r) => sum.add(new Prisma.Decimal(r.amount)), new Prisma.Decimal("0.00"));

            const availableForThisRefund = financials.actualNetCashReceived.sub(
              otherPendingCommitments
            );

            if (
              refundAmount.gt(availableForThisRefund) ||
              refundAmount.gt(financials.actualNetCashReceived)
            ) {
              throw new HttpError(
                422,
                "INSUFFICIENT_REFUNDABLE_FUNDS",
                `Available refundable funds (${availableForThisRefund.toFixed(2)}) are insufficient to process refund of ${refundAmount.toFixed(2)}`
              );
            }

            RefundTestFaultInjector.checkFault("before_process_update");

            // 6. Update status to PROCESSING and assign processor
            const updatedRefund = await tx.refundRequest.update({
              where: { id: refundRequestId },
              data: {
                status: RefundRequestStatus.PROCESSING,
                processedBy: adminId,
              },
            });

            RefundTestFaultInjector.checkFault("during_process_audit");

            // 7. Atomic Audit Log
            await createAuditLog({
              userId: adminId,
              action: "REFUND_PROCESSING_STARTED",
              entityName: "RefundRequest",
              entityId: refundReq.id,
              oldValues: { status: refundReq.status },
              newValues: {
                status: RefundRequestStatus.PROCESSING,
                processedBy: adminId,
              },
              ipAddress,
              tx,
            });

            return {
              id: updatedRefund.id,
              paymentId: updatedRefund.paymentId,
              parentOrderId: updatedRefund.parentOrderId,
              subOrderId: updatedRefund.subOrderId,
              amount: updatedRefund.amount.toNumber(),
              reason: updatedRefund.reason,
              status: updatedRefund.status,
              requestedBy: updatedRefund.requestedBy,
              processedBy: updatedRefund.processedBy,
              refundMethod: updatedRefund.refundMethod,
              refundReference: updatedRefund.refundReference,
              failureReason: updatedRefund.failureReason,
              createdAt: updatedRefund.createdAt,
              updatedAt: updatedRefund.updatedAt,
              payment: {
                id: currentPayment.id,
                verificationStatus: currentPayment.verification_status,
                baseExpectedAmount: baseExpected.toNumber(),
                actualNetCashReceived: financials.actualNetCashReceived.toNumber(),
                pendingRefundCommitments: financials.pendingRefundCommitments.toNumber(),
                availableRefundableFunds: financials.availableRefundableFunds.toNumber(),
              },
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000,
          }
        );
      } catch (error) {
        lastError = error;

        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }

  /**
   * Atomically completes a refund request:
   * Transitions PROCESSING -> COMPLETED, inserts append-only REFUND transaction,
   * recalculates payment verification status, synchronizes parent order state, and writes audit logs.
   */
  async completeRefund(
    adminId: string,
    refundRequestId: string,
    dto: CompleteRefundDto,
    ipAddress?: string
  ): Promise<RefundRequestDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch initial refund record to identify the parent payment
            const targetRefund = await tx.refundRequest.findUnique({
              where: { id: refundRequestId },
              select: { id: true, paymentId: true },
            });

            if (!targetRefund) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            // 2. Lock Payment row first (Deterministic Lock Order across the platform)
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${targetRefund.paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Associated payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 3. Lock RefundRequest row second
            const lockedRefunds: any = await tx.$queryRaw`
              SELECT id, payment_id, parent_order_id, sub_order_id, amount, reason, status,
                     requested_by, processed_by, refund_method, refund_reference, failure_reason,
                     created_at, updated_at
              FROM refund_requests
              WHERE id = ${refundRequestId}::uuid
              FOR UPDATE
            `;

            if (!lockedRefunds || lockedRefunds.length === 0) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            const refundReq = lockedRefunds[0];

            // 4. Validate status transition (Must be PROCESSING)
            if (refundReq.status === RefundRequestStatus.COMPLETED) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_COMPLETED",
                "Refund request has already been completed"
              );
            }
            if (refundReq.status !== RefundRequestStatus.PROCESSING) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                `Cannot complete refund request in status ${refundReq.status}. Must be in PROCESSING status.`
              );
            }

            // 5. Query all existing transactions, adjustments, and refund requests for this payment
            const [allTransactions, allAdjustments, allRefundRequests] = await Promise.all([
              tx.paymentTransaction.findMany({
                where: { paymentId: currentPayment.id },
                orderBy: { createdAt: "asc" },
              }),
              tx.paymentAdjustment.findMany({
                where: { paymentId: currentPayment.id },
                orderBy: { createdAt: "asc" },
              }),
              tx.refundRequest.findMany({
                where: { paymentId: currentPayment.id },
                orderBy: { createdAt: "asc" },
              }),
            ]);

            const baseExpected = new Prisma.Decimal(currentPayment.base_expected_amount);
            const currentFinancials = calculatePaymentFinancials(
              baseExpected,
              allTransactions,
              allAdjustments,
              allRefundRequests
            );

            const refundAmount = new Prisma.Decimal(refundReq.amount);

            // Compute other pending commitments excluding this request
            const otherPendingCommitments = allRefundRequests
              .filter(
                (r) =>
                  r.id !== refundRequestId &&
                  (r.status === RefundRequestStatus.PENDING ||
                    r.status === RefundRequestStatus.PROCESSING)
              )
              .reduce((sum, r) => sum.add(new Prisma.Decimal(r.amount)), new Prisma.Decimal("0.00"));

            const availableForThisRefund = currentFinancials.actualNetCashReceived.sub(
              otherPendingCommitments
            );

            if (
              refundAmount.gt(availableForThisRefund) ||
              refundAmount.gt(currentFinancials.actualNetCashReceived)
            ) {
              throw new HttpError(
                422,
                "INSUFFICIENT_REFUNDABLE_FUNDS",
                `Available refundable funds (${availableForThisRefund.toFixed(2)}) are insufficient to complete refund of ${refundAmount.toFixed(2)}`
              );
            }

            // 6. Check duplicate transaction reference across platform refunds
            const duplicate = await tx.paymentTransaction.findFirst({
              where: {
                transactionReference: dto.refund_reference.trim(),
                type: TransactionType.REFUND,
              },
            });

            if (duplicate) {
              throw new ConflictError(
                "A refund transaction with this transaction reference has already been recorded",
                "DUPLICATE_TRANSACTION_REFERENCE"
              );
            }

            RefundTestFaultInjector.checkFault("before_refund_complete");

            // 7. Update refund request to COMPLETED before inserting REFUND transaction
            // (Satisfies trg_validate_payment_refund_transaction trigger check on refund status)
            const updatedRefund = await tx.refundRequest.update({
              where: { id: refundRequestId },
              data: {
                status: RefundRequestStatus.COMPLETED,
                refundMethod: dto.refund_method,
                refundReference: dto.refund_reference.trim(),
                processedBy: adminId,
              },
            });

            // 8. Create append-only REFUND payment transaction (triggers validate_payment_refund_transaction & protect_payment_transactions)
            const newTransaction = await tx.paymentTransaction.create({
              data: {
                paymentId: currentPayment.id,
                type: TransactionType.REFUND,
                amount: refundAmount,
                paymentMethod: dto.refund_method,
                transactionReference: dto.refund_reference.trim(),
                refundRequestId: refundReq.id,
                notes: dto.notes ? dto.notes.trim() : null,
                performedBy: adminId,
              },
            });

            // 9. Recalculate payment financials with updated transaction ledger
            const updatedTransactions = [...allTransactions, newTransaction];
            const updatedRefundRequests = allRefundRequests.map((r) =>
              r.id === refundRequestId ? { ...r, status: RefundRequestStatus.COMPLETED } : r
            );

            const newFinancials = calculatePaymentFinancials(
              baseExpected,
              updatedTransactions,
              allAdjustments,
              updatedRefundRequests
            );

            // 10. Update payment verification status
            await tx.payment.update({
              where: { id: currentPayment.id },
              data: {
                verificationStatus: newFinancials.verificationStatus,
                adminNotes: dto.notes ? dto.notes.trim() : undefined,
              },
            });

            // 11. Synchronize Parent Order status
            const parentOrder = await tx.parentOrder.findUnique({
              where: { id: currentPayment.parent_order_id },
              include: {
                subOrders: { select: { subOrderStatus: true } },
              },
            });

            let finalParentOrderStatus = parentOrder?.parentOrderStatus;

            if (parentOrder) {
              const subStatuses = parentOrder.subOrders.map((s) => s.subOrderStatus);
              const hasActiveRefunds = updatedRefundRequests.some(
                (r) =>
                  r.status === RefundRequestStatus.PENDING ||
                  r.status === RefundRequestStatus.PROCESSING
              );

              const derivedStatus = deriveParentOrderStatus(
                subStatuses,
                newFinancials.verificationStatus,
                hasActiveRefunds,
                parentOrder.parentOrderStatus
              );

              if (derivedStatus !== parentOrder.parentOrderStatus) {
                await tx.parentOrder.update({
                  where: { id: parentOrder.id },
                  data: { parentOrderStatus: derivedStatus },
                });
                finalParentOrderStatus = derivedStatus;

                await createAuditLog({
                  userId: adminId,
                  action: "PARENT_ORDER_STATUS_UPDATED",
                  entityName: "ParentOrder",
                  entityId: parentOrder.id,
                  oldValues: { parentOrderStatus: parentOrder.parentOrderStatus },
                  newValues: { parentOrderStatus: derivedStatus },
                  ipAddress,
                  tx,
                });
              }
            }

            RefundTestFaultInjector.checkFault("during_refund_audit");

            // 12. Atomic Audit Logging
            await createAuditLog({
              userId: adminId,
              action: "REFUND_COMPLETED",
              entityName: "RefundRequest",
              entityId: refundReq.id,
              oldValues: { status: refundReq.status },
              newValues: {
                status: RefundRequestStatus.COMPLETED,
                refundMethod: dto.refund_method,
                refundReference: dto.refund_reference.trim(),
                amount: refundAmount.toNumber(),
                processedBy: adminId,
              },
              ipAddress,
              tx,
            });

            await createAuditLog({
              userId: adminId,
              action: "PAYMENT_REFUND_RECORDED",
              entityName: "PaymentTransaction",
              entityId: newTransaction.id,
              newValues: {
                paymentId: currentPayment.id,
                refundRequestId: refundReq.id,
                amount: newTransaction.amount.toNumber(),
                paymentMethod: newTransaction.paymentMethod,
                transactionReference: newTransaction.transactionReference,
              },
              ipAddress,
              tx,
            });

            if (newFinancials.verificationStatus !== currentPayment.verification_status) {
              await createAuditLog({
                userId: adminId,
                action: "PAYMENT_STATUS_UPDATED",
                entityName: "Payment",
                entityId: currentPayment.id,
                oldValues: { verificationStatus: currentPayment.verification_status },
                newValues: { verificationStatus: newFinancials.verificationStatus },
                ipAddress,
                tx,
              });
            }

            return {
              id: updatedRefund.id,
              paymentId: updatedRefund.paymentId,
              parentOrderId: updatedRefund.parentOrderId,
              subOrderId: updatedRefund.subOrderId,
              amount: updatedRefund.amount.toNumber(),
              reason: updatedRefund.reason,
              status: updatedRefund.status,
              requestedBy: updatedRefund.requestedBy,
              processedBy: updatedRefund.processedBy,
              refundMethod: updatedRefund.refundMethod,
              refundReference: updatedRefund.refundReference,
              failureReason: updatedRefund.failureReason,
              createdAt: updatedRefund.createdAt,
              updatedAt: updatedRefund.updatedAt,
              payment: {
                id: currentPayment.id,
                verificationStatus: newFinancials.verificationStatus,
                baseExpectedAmount: baseExpected.toNumber(),
                actualNetCashReceived: newFinancials.actualNetCashReceived.toNumber(),
                pendingRefundCommitments: newFinancials.pendingRefundCommitments.toNumber(),
                availableRefundableFunds: newFinancials.availableRefundableFunds.toNumber(),
              },
              parentOrder: parentOrder
                ? {
                    id: parentOrder.id,
                    customerId: parentOrder.customerId,
                    parentOrderStatus: finalParentOrderStatus ?? parentOrder.parentOrderStatus,
                    totalAmount: parentOrder.totalAmount.toNumber(),
                  }
                : undefined,
              transaction: {
                id: newTransaction.id,
                type: newTransaction.type,
                amount: newTransaction.amount.toNumber(),
                paymentMethod: newTransaction.paymentMethod,
                transactionReference: newTransaction.transactionReference,
                notes: newTransaction.notes,
                performedBy: newTransaction.performedBy,
                createdAt: newTransaction.createdAt,
              },
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000,
          }
        );
      } catch (error) {
        lastError = error;

        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }

  /**
   * Transitions a refund request from PROCESSING to FAILED.
   * Releases the pending refund commitment without mutating payment transactions.
   */
  async failRefund(
    adminId: string,
    refundRequestId: string,
    dto: FailRefundDto,
    ipAddress?: string
  ): Promise<RefundRequestDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch initial refund record to identify the parent payment
            const targetRefund = await tx.refundRequest.findUnique({
              where: { id: refundRequestId },
              select: { id: true, paymentId: true },
            });

            if (!targetRefund) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            // 2. Lock Payment row first (Deterministic Lock Order across the platform)
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${targetRefund.paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Associated payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 3. Lock RefundRequest row second
            const lockedRefunds: any = await tx.$queryRaw`
              SELECT id, payment_id, parent_order_id, sub_order_id, amount, reason, status,
                     requested_by, processed_by, refund_method, refund_reference, failure_reason,
                     created_at, updated_at
              FROM refund_requests
              WHERE id = ${refundRequestId}::uuid
              FOR UPDATE
            `;

            if (!lockedRefunds || lockedRefunds.length === 0) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            const refundReq = lockedRefunds[0];

            // 4. Validate status transition (Must be PROCESSING)
            if (refundReq.status === RefundRequestStatus.COMPLETED) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_COMPLETED",
                "Cannot fail an already completed refund request"
              );
            }
            if (refundReq.status !== RefundRequestStatus.PROCESSING) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                `Cannot fail refund request in status ${refundReq.status}. Must be in PROCESSING status.`
              );
            }

            RefundTestFaultInjector.checkFault("before_fail_update");

            // 5. Update refund request to FAILED with failure reason
            const updatedRefund = await tx.refundRequest.update({
              where: { id: refundRequestId },
              data: {
                status: RefundRequestStatus.FAILED,
                failureReason: dto.failure_reason.trim(),
                processedBy: adminId,
              },
            });

            // 6. Query updated refund commitments to re-derive parent order status if needed
            const allRefundRequests = await tx.refundRequest.findMany({
              where: { paymentId: currentPayment.id },
            });

            const parentOrder = await tx.parentOrder.findUnique({
              where: { id: currentPayment.parent_order_id },
              include: { subOrders: { select: { subOrderStatus: true } } },
            });

            if (parentOrder) {
              const subStatuses = parentOrder.subOrders.map((s) => s.subOrderStatus);
              const hasActiveRefunds = allRefundRequests.some(
                (r) =>
                  r.status === RefundRequestStatus.PENDING ||
                  r.status === RefundRequestStatus.PROCESSING
              );

              const derivedStatus = deriveParentOrderStatus(
                subStatuses,
                currentPayment.verification_status,
                hasActiveRefunds,
                parentOrder.parentOrderStatus
              );

              if (derivedStatus !== parentOrder.parentOrderStatus) {
                await tx.parentOrder.update({
                  where: { id: parentOrder.id },
                  data: { parentOrderStatus: derivedStatus },
                });

                await createAuditLog({
                  userId: adminId,
                  action: "PARENT_ORDER_STATUS_UPDATED",
                  entityName: "ParentOrder",
                  entityId: parentOrder.id,
                  oldValues: { parentOrderStatus: parentOrder.parentOrderStatus },
                  newValues: { parentOrderStatus: derivedStatus },
                  ipAddress,
                  tx,
                });
              }
            }

            RefundTestFaultInjector.checkFault("during_fail_audit");

            // 7. Atomic Audit Log
            await createAuditLog({
              userId: adminId,
              action: "REFUND_FAILED",
              entityName: "RefundRequest",
              entityId: refundReq.id,
              oldValues: { status: refundReq.status },
              newValues: {
                status: RefundRequestStatus.FAILED,
                failureReason: dto.failure_reason.trim(),
                processedBy: adminId,
              },
              ipAddress,
              tx,
            });

            return {
              id: updatedRefund.id,
              paymentId: updatedRefund.paymentId,
              parentOrderId: updatedRefund.parentOrderId,
              subOrderId: updatedRefund.subOrderId,
              amount: updatedRefund.amount.toNumber(),
              reason: updatedRefund.reason,
              status: updatedRefund.status,
              requestedBy: updatedRefund.requestedBy,
              processedBy: updatedRefund.processedBy,
              refundMethod: updatedRefund.refundMethod,
              refundReference: updatedRefund.refundReference,
              failureReason: updatedRefund.failureReason,
              createdAt: updatedRefund.createdAt,
              updatedAt: updatedRefund.updatedAt,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000,
          }
        );
      } catch (error) {
        lastError = error;

        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }

  /**
   * Retries a previously FAILED refund request:
   * Transitions FAILED -> PROCESSING, re-reserves available refundable funds,
   * reassigns processor, and clears failure reason.
   */
  async retryRefund(
    adminId: string,
    refundRequestId: string,
    ipAddress?: string
  ): Promise<RefundRequestDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch initial refund record to identify the parent payment
            const targetRefund = await tx.refundRequest.findUnique({
              where: { id: refundRequestId },
              select: { id: true, paymentId: true },
            });

            if (!targetRefund) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            // 2. Lock Payment row first (Deterministic Lock Order across the platform)
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${targetRefund.paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Associated payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 3. Lock RefundRequest row second
            const lockedRefunds: any = await tx.$queryRaw`
              SELECT id, payment_id, parent_order_id, sub_order_id, amount, reason, status,
                     requested_by, processed_by, refund_method, refund_reference, failure_reason,
                     created_at, updated_at
              FROM refund_requests
              WHERE id = ${refundRequestId}::uuid
              FOR UPDATE
            `;

            if (!lockedRefunds || lockedRefunds.length === 0) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            const refundReq = lockedRefunds[0];

            // 4. Validate status transition (Must be FAILED)
            if (refundReq.status === RefundRequestStatus.COMPLETED) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_COMPLETED",
                "Cannot retry an already completed refund request"
              );
            }
            if (refundReq.status !== RefundRequestStatus.FAILED) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                `Cannot retry refund request in status ${refundReq.status}. Must be in FAILED status.`
              );
            }

            // Check if request was cancelled (archival record)
            if (refundReq.failure_reason && refundReq.failure_reason.startsWith("CANCELLED:")) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_CANCELLED",
                "Cannot retry a cancelled refund request"
              );
            }

            // 5. Verify uncommitted available refundable funds are sufficient to reserve again
            const [allTransactions, allAdjustments, allRefundRequests] = await Promise.all([
              tx.paymentTransaction.findMany({ where: { paymentId: currentPayment.id } }),
              tx.paymentAdjustment.findMany({ where: { paymentId: currentPayment.id } }),
              tx.refundRequest.findMany({ where: { paymentId: currentPayment.id } }),
            ]);

            const baseExpected = new Prisma.Decimal(currentPayment.base_expected_amount);
            const financials = calculatePaymentFinancials(
              baseExpected,
              allTransactions,
              allAdjustments,
              allRefundRequests
            );

            const refundAmount = new Prisma.Decimal(refundReq.amount);
            const uncommittedAvailable = financials.actualNetCashReceived.sub(
              financials.pendingRefundCommitments
            );

            if (refundAmount.gt(uncommittedAvailable)) {
              throw new HttpError(
                422,
                "INSUFFICIENT_REFUNDABLE_FUNDS",
                `Available refundable funds (${uncommittedAvailable.toFixed(2)}) are insufficient to reserve for retry (${refundAmount.toFixed(2)})`
              );
            }

            RefundTestFaultInjector.checkFault("before_retry_update");

            // 6. Update status to PROCESSING, reassign processor, clear failure reason
            const updatedRefund = await tx.refundRequest.update({
              where: { id: refundRequestId },
              data: {
                status: RefundRequestStatus.PROCESSING,
                failureReason: null,
                processedBy: adminId,
              },
            });

            // 7. Synchronize Parent Order status if needed
            const updatedRefundRequests = allRefundRequests.map((r) =>
              r.id === refundRequestId ? { ...r, status: RefundRequestStatus.PROCESSING } : r
            );

            const parentOrder = await tx.parentOrder.findUnique({
              where: { id: currentPayment.parent_order_id },
              include: { subOrders: { select: { subOrderStatus: true } } },
            });

            if (parentOrder) {
              const subStatuses = parentOrder.subOrders.map((s) => s.subOrderStatus);
              const hasActiveRefunds = updatedRefundRequests.some(
                (r) =>
                  r.status === RefundRequestStatus.PENDING ||
                  r.status === RefundRequestStatus.PROCESSING
              );

              const derivedStatus = deriveParentOrderStatus(
                subStatuses,
                currentPayment.verification_status,
                hasActiveRefunds,
                parentOrder.parentOrderStatus
              );

              if (derivedStatus !== parentOrder.parentOrderStatus) {
                await tx.parentOrder.update({
                  where: { id: parentOrder.id },
                  data: { parentOrderStatus: derivedStatus },
                });

                await createAuditLog({
                  userId: adminId,
                  action: "PARENT_ORDER_STATUS_UPDATED",
                  entityName: "ParentOrder",
                  entityId: parentOrder.id,
                  oldValues: { parentOrderStatus: parentOrder.parentOrderStatus },
                  newValues: { parentOrderStatus: derivedStatus },
                  ipAddress,
                  tx,
                });
              }
            }

            RefundTestFaultInjector.checkFault("during_retry_audit");

            // 8. Atomic Audit Log
            await createAuditLog({
              userId: adminId,
              action: "REFUND_RETRIED",
              entityName: "RefundRequest",
              entityId: refundReq.id,
              oldValues: { status: refundReq.status },
              newValues: {
                status: RefundRequestStatus.PROCESSING,
                processedBy: adminId,
              },
              ipAddress,
              tx,
            });

            return {
              id: updatedRefund.id,
              paymentId: updatedRefund.paymentId,
              parentOrderId: updatedRefund.parentOrderId,
              subOrderId: updatedRefund.subOrderId,
              amount: updatedRefund.amount.toNumber(),
              reason: updatedRefund.reason,
              status: updatedRefund.status,
              requestedBy: updatedRefund.requestedBy,
              processedBy: updatedRefund.processedBy,
              refundMethod: updatedRefund.refundMethod,
              refundReference: updatedRefund.refundReference,
              failureReason: updatedRefund.failureReason,
              createdAt: updatedRefund.createdAt,
              updatedAt: updatedRefund.updatedAt,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000,
          }
        );
      } catch (error) {
        lastError = error;

        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }

  /**
   * Cancels a previously FAILED refund request:
   * Keeps database status FAILED (preserving enum integrity),
   * stores cancellation reason in failure_reason as an archival record,
   * and writes an audit log. Does not mutate payment transactions.
   */
  async cancelRefund(
    adminId: string,
    refundRequestId: string,
    dto: CancelRefundDto,
    ipAddress?: string
  ): Promise<RefundRequestDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch initial refund record to identify the parent payment
            const targetRefund = await tx.refundRequest.findUnique({
              where: { id: refundRequestId },
              select: { id: true, paymentId: true },
            });

            if (!targetRefund) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            // 2. Lock Payment row first (Deterministic Lock Order across the platform)
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${targetRefund.paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Associated payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 3. Lock RefundRequest row second
            const lockedRefunds: any = await tx.$queryRaw`
              SELECT id, payment_id, parent_order_id, sub_order_id, amount, reason, status,
                     requested_by, processed_by, refund_method, refund_reference, failure_reason,
                     created_at, updated_at
              FROM refund_requests
              WHERE id = ${refundRequestId}::uuid
              FOR UPDATE
            `;

            if (!lockedRefunds || lockedRefunds.length === 0) {
              throw new NotFoundError("Refund request not found", "REFUND_REQUEST_NOT_FOUND");
            }

            const refundReq = lockedRefunds[0];

            // 4. Validate status (Only FAILED requests can be cancelled)
            if (refundReq.status === RefundRequestStatus.COMPLETED) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_COMPLETED",
                "Cannot cancel an already completed refund request"
              );
            }
            if (refundReq.status !== RefundRequestStatus.FAILED) {
              throw new HttpError(
                422,
                "INVALID_STATUS_TRANSITION",
                `Only failed refund requests can be cancelled. Current status is ${refundReq.status}.`
              );
            }

            // Check if already cancelled
            if (refundReq.failure_reason && refundReq.failure_reason.startsWith("CANCELLED:")) {
              throw new HttpError(
                422,
                "REFUND_ALREADY_CANCELLED",
                "Refund request has already been cancelled"
              );
            }

            // 5. Store cancellation reason as archival record in failure_reason
            const archivedReason = refundReq.failure_reason
              ? `CANCELLED: ${dto.cancellation_reason.trim()} (Original failure: ${refundReq.failure_reason})`
              : `CANCELLED: ${dto.cancellation_reason.trim()}`;

            RefundTestFaultInjector.checkFault("before_cancel_update");

            const updatedRefund = await tx.refundRequest.update({
              where: { id: refundRequestId },
              data: {
                failureReason: archivedReason,
                processedBy: adminId,
              },
            });

            RefundTestFaultInjector.checkFault("during_cancel_audit");

            // 6. Atomic Audit Log
            await createAuditLog({
              userId: adminId,
              action: "REFUND_CANCELLED",
              entityName: "RefundRequest",
              entityId: refundReq.id,
              oldValues: { failureReason: refundReq.failure_reason },
              newValues: {
                status: RefundRequestStatus.FAILED,
                failureReason: archivedReason,
                processedBy: adminId,
              },
              ipAddress,
              tx,
            });

            return {
              id: updatedRefund.id,
              paymentId: updatedRefund.paymentId,
              parentOrderId: updatedRefund.parentOrderId,
              subOrderId: updatedRefund.subOrderId,
              amount: updatedRefund.amount.toNumber(),
              reason: updatedRefund.reason,
              status: updatedRefund.status,
              requestedBy: updatedRefund.requestedBy,
              processedBy: updatedRefund.processedBy,
              refundMethod: updatedRefund.refundMethod,
              refundReference: updatedRefund.refundReference,
              failureReason: updatedRefund.failureReason,
              createdAt: updatedRefund.createdAt,
              updatedAt: updatedRefund.updatedAt,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            timeout: 15000,
          }
        );
      } catch (error) {
        lastError = error;

        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50;
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }
}

export const refundService = new RefundService();

