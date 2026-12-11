import { prisma } from "../../config/database.js";
import { Prisma } from "../../generated/prisma/client.js";
import {
  PaymentVerificationStatus,
  TransactionType,
  AdjustmentDirection,
  ParentOrderStatus,
  RefundRequestStatus,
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
import type {
  RecordReceiptDto,
  RecordReversalDto,
  PaymentDetailResponse,
  PaymentSummaryResponse,
} from "./payment.types.js";

/**
 * Test fault injector for verifying ACID atomicity and rollback behavior.
 */
export class PaymentTestFaultInjector {
  private static faultPoint: string | null = null;

  static setFault(point: string | null): void {
    PaymentTestFaultInjector.faultPoint = point;
  }

  static checkFault(point: string): void {
    if (PaymentTestFaultInjector.faultPoint === point) {
      throw new Error(`[TEST_FAULT_INJECTION] Simulated failure at ${point}`);
    }
  }
}

/**
 * Computes authoritative financial metrics for a payment using Decimal arithmetic.
 */
export function calculatePaymentFinancials(
  baseExpectedAmount: Prisma.Decimal,
  transactions: Array<{ type: TransactionType; amount: Prisma.Decimal | number | string }>,
  adjustments: Array<{ direction: AdjustmentDirection; amount: Prisma.Decimal | number | string }>,
  refundRequests: Array<{ amount: Prisma.Decimal | number | string; status: RefundRequestStatus }> = []
): {
  totalActualReceipts: Prisma.Decimal;
  totalReceiptReversals: Prisma.Decimal;
  totalCompletedRefunds: Prisma.Decimal;
  actualNetCashReceived: Prisma.Decimal;
  pendingRefundCommitments: Prisma.Decimal;
  availableRefundableFunds: Prisma.Decimal;
  expectedPayableAmount: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  overpaymentAmount: Prisma.Decimal;
  verificationStatus: PaymentVerificationStatus;
} {
  const zero = new Prisma.Decimal("0.00");
  let totalActualReceipts = zero;
  let totalReceiptReversals = zero;
  let totalCompletedRefunds = zero;

  for (const t of transactions) {
    const amt = new Prisma.Decimal(t.amount);
    if (t.type === TransactionType.RECEIPT) {
      totalActualReceipts = totalActualReceipts.add(amt);
    } else if (t.type === TransactionType.REVERSAL) {
      totalReceiptReversals = totalReceiptReversals.add(amt);
    } else if (t.type === TransactionType.REFUND) {
      totalCompletedRefunds = totalCompletedRefunds.add(amt);
    }
  }

  let totalIncreases = zero;
  let totalDecreases = zero;

  for (const a of adjustments) {
    const amt = new Prisma.Decimal(a.amount);
    if (a.direction === AdjustmentDirection.INCREASE) {
      totalIncreases = totalIncreases.add(amt);
    } else if (a.direction === AdjustmentDirection.DECREASE) {
      totalDecreases = totalDecreases.add(amt);
    }
  }

  const expectedPayableAmount = baseExpectedAmount.add(totalIncreases).sub(totalDecreases);
  const netReceipts = totalActualReceipts.sub(totalReceiptReversals);
  const actualNetCashReceived = netReceipts.sub(totalCompletedRefunds);

  let pendingRefundCommitments = zero;
  for (const r of refundRequests) {
    if (
      r.status === RefundRequestStatus.PENDING ||
      r.status === RefundRequestStatus.PROCESSING
    ) {
      pendingRefundCommitments = pendingRefundCommitments.add(new Prisma.Decimal(r.amount));
    }
  }

  const availableDiff = actualNetCashReceived.sub(pendingRefundCommitments);
  const availableRefundableFunds = availableDiff.gt(zero) ? availableDiff : zero;

  const outstandingDiff = expectedPayableAmount.sub(netReceipts);
  const outstandingAmount = outstandingDiff.gt(zero) ? outstandingDiff : zero;

  const overpaymentDiff = netReceipts.sub(expectedPayableAmount);
  const overpaymentAmount = overpaymentDiff.gt(zero) ? overpaymentDiff : zero;

  let verificationStatus: PaymentVerificationStatus;

  if (totalCompletedRefunds.gt(zero)) {
    if (actualNetCashReceived.lte(zero)) {
      verificationStatus = PaymentVerificationStatus.REFUNDED;
    } else {
      verificationStatus = PaymentVerificationStatus.PARTIALLY_REFUNDED;
    }
  } else {
    if (netReceipts.isZero()) {
      verificationStatus = PaymentVerificationStatus.PENDING;
    } else if (netReceipts.lt(expectedPayableAmount)) {
      verificationStatus = PaymentVerificationStatus.PARTIALLY_PAID;
    } else if (netReceipts.equals(expectedPayableAmount)) {
      verificationStatus = PaymentVerificationStatus.VERIFIED;
    } else {
      verificationStatus = PaymentVerificationStatus.OVERPAID;
    }
  }

  return {
    totalActualReceipts,
    totalReceiptReversals,
    totalCompletedRefunds,
    actualNetCashReceived,
    pendingRefundCommitments,
    availableRefundableFunds,
    expectedPayableAmount,
    outstandingAmount,
    overpaymentAmount,
    verificationStatus,
  };
}

export class PaymentService {
  /**
   * Retrieves pending payments awaiting verification (PENDING or PARTIALLY_PAID).
   */
  async getPendingPayments(
    page = 1,
    limit = 10
  ): Promise<{ payments: PaymentSummaryResponse[]; total: number; totalPages: number }> {
    const skip = (page - 1) * limit;

    const whereClause: Prisma.PaymentWhereInput = {
      verificationStatus: {
        in: [PaymentVerificationStatus.PENDING, PaymentVerificationStatus.PARTIALLY_PAID],
      },
    };

    const [total, rows] = await Promise.all([
      prisma.payment.count({ where: whereClause }),
      prisma.payment.findMany({
        where: whereClause,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          transactions: true,
          adjustments: true,
          refundRequests: true,
        },
      }),
    ]);

    const payments = rows.map((p) => {
      const calc = calculatePaymentFinancials(
        p.baseExpectedAmount,
        p.transactions,
        p.adjustments,
        p.refundRequests
      );
      return {
        id: p.id,
        parentOrderId: p.parentOrderId,
        baseExpectedAmount: p.baseExpectedAmount.toNumber(),
        totalActualReceipts: calc.totalActualReceipts.toNumber(),
        totalReceiptReversals: calc.totalReceiptReversals.toNumber(),
        totalCompletedRefunds: calc.totalCompletedRefunds.toNumber(),
        actualNetCashReceived: calc.actualNetCashReceived.toNumber(),
        pendingRefundCommitments: calc.pendingRefundCommitments.toNumber(),
        availableRefundableFunds: calc.availableRefundableFunds.toNumber(),
        expectedPayableAmount: calc.expectedPayableAmount.toNumber(),
        outstandingAmount: calc.outstandingAmount.toNumber(),
        overpaymentAmount: calc.overpaymentAmount.toNumber(),
        verificationStatus: p.verificationStatus,
        verifiedBy: p.verifiedBy,
        verifiedAt: p.verifiedAt,
        adminNotes: p.adminNotes,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
    });

    return {
      payments,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Retrieves single payment details including immutable ledger transactions and parent order.
   */
  async getPaymentById(paymentId: string): Promise<PaymentDetailResponse> {
    const p = await prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        parentOrder: {
          select: {
            id: true,
            customerId: true,
            parentOrderStatus: true,
            totalAmount: true,
          },
        },
        transactions: {
          orderBy: { createdAt: "asc" },
        },
        adjustments: {
          orderBy: { createdAt: "asc" },
        },
        refundRequests: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (!p) {
      throw new NotFoundError("Payment record not found", "PAYMENT_NOT_FOUND");
    }

    const calc = calculatePaymentFinancials(
      p.baseExpectedAmount,
      p.transactions,
      p.adjustments,
      p.refundRequests
    );

    return {
      id: p.id,
      parentOrderId: p.parentOrderId,
      baseExpectedAmount: p.baseExpectedAmount.toNumber(),
      totalActualReceipts: calc.totalActualReceipts.toNumber(),
      totalReceiptReversals: calc.totalReceiptReversals.toNumber(),
      totalCompletedRefunds: calc.totalCompletedRefunds.toNumber(),
      actualNetCashReceived: calc.actualNetCashReceived.toNumber(),
      pendingRefundCommitments: calc.pendingRefundCommitments.toNumber(),
      availableRefundableFunds: calc.availableRefundableFunds.toNumber(),
      expectedPayableAmount: calc.expectedPayableAmount.toNumber(),
      outstandingAmount: calc.outstandingAmount.toNumber(),
      overpaymentAmount: calc.overpaymentAmount.toNumber(),
      verificationStatus: p.verificationStatus,
      verifiedBy: p.verifiedBy,
      verifiedAt: p.verifiedAt,
      adminNotes: p.adminNotes,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      parentOrder: p.parentOrder
        ? {
            id: p.parentOrder.id,
            customerId: p.parentOrder.customerId,
            parentOrderStatus: p.parentOrder.parentOrderStatus,
            totalAmount: p.parentOrder.totalAmount.toNumber(),
          }
        : undefined,
      transactions: p.transactions.map((t) => ({
        id: t.id,
        paymentId: t.paymentId,
        type: t.type,
        amount: t.amount.toNumber(),
        paymentMethod: t.paymentMethod,
        transactionReference: t.transactionReference,
        targetTransactionId: t.targetTransactionId,
        refundRequestId: t.refundRequestId,
        notes: t.notes,
        performedBy: t.performedBy,
        createdAt: t.createdAt,
      })),
      adjustments: p.adjustments.map((a) => ({
        id: a.id,
        paymentId: a.paymentId,
        direction: a.direction,
        amount: a.amount.toNumber(),
        reason: a.reason,
        appliedBy: a.appliedBy,
        createdAt: a.createdAt,
      })),
    };
  }

  /**
   * Records a manual payment receipt in the immutable cash ledger.
   * Atomically recalculates net balance and updates payment/order statuses.
   */
  async recordReceipt(
    adminId: string,
    paymentId: string,
    dto: RecordReceiptDto,
    ipAddress?: string
  ): Promise<PaymentDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Acquire row lock on payment
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status
              FROM payments
              WHERE id = ${paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            PaymentTestFaultInjector.checkFault("before_receipt_insert");

            // 2. Prevent duplicate transaction references across platform receipts
            const duplicate = await tx.paymentTransaction.findFirst({
              where: {
                transactionReference: dto.transaction_reference.trim(),
                paymentMethod: dto.payment_method,
                type: TransactionType.RECEIPT,
              },
            });

            if (duplicate) {
              throw new ConflictError(
                "A receipt with this transaction reference has already been recorded",
                "DUPLICATE_TRANSACTION_REFERENCE"
              );
            }

            // 3. Create append-only ledger transaction (satisfies chk_payment_transaction_shape)
            const receiptAmount = new Prisma.Decimal(dto.amount);
            const newTransaction = await tx.paymentTransaction.create({
              data: {
                paymentId,
                type: TransactionType.RECEIPT,
                amount: receiptAmount,
                paymentMethod: dto.payment_method,
                transactionReference: dto.transaction_reference.trim(),
                notes: dto.notes ? dto.notes.trim() : null,
                performedBy: adminId,
              },
            });

            // 4. Query all ledger transactions, adjustments, and refund requests for authoritative calculation
            const [allTransactions, allAdjustments, allRefundRequests] = await Promise.all([
              tx.paymentTransaction.findMany({
                where: { paymentId },
                orderBy: { createdAt: "asc" },
              }),
              tx.paymentAdjustment.findMany({
                where: { paymentId },
                orderBy: { createdAt: "asc" },
              }),
              tx.refundRequest.findMany({
                where: { paymentId },
                orderBy: { createdAt: "asc" },
              }),
            ]);

            const baseExpected = new Prisma.Decimal(currentPayment.base_expected_amount);
            const financials = calculatePaymentFinancials(
              baseExpected,
              allTransactions,
              allAdjustments,
              allRefundRequests
            );

            // 5. Update payment status and verification timestamp
            await tx.payment.update({
              where: { id: paymentId },
              data: {
                verificationStatus: financials.verificationStatus,
                verifiedBy: adminId,
                verifiedAt: new Date(),
                adminNotes: dto.notes ? dto.notes.trim() : undefined,
              },
            });

            // 6. Recalculate parent order status if verified or overpaid
            if (
              financials.verificationStatus === PaymentVerificationStatus.VERIFIED ||
              financials.verificationStatus === PaymentVerificationStatus.OVERPAID
            ) {
              const parentOrder = await tx.parentOrder.findUnique({
                where: { id: currentPayment.parent_order_id },
              });

              if (
                parentOrder &&
                (parentOrder.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING ||
                  parentOrder.parentOrderStatus === ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING)
              ) {
                await tx.parentOrder.update({
                  where: { id: parentOrder.id },
                  data: {
                    parentOrderStatus: ParentOrderStatus.PAYMENT_VERIFIED,
                  },
                });

                await createAuditLog({
                  userId: adminId,
                  action: "PARENT_ORDER_STATUS_UPDATED",
                  entityName: "ParentOrder",
                  entityId: parentOrder.id,
                  oldValues: { parentOrderStatus: parentOrder.parentOrderStatus },
                  newValues: { parentOrderStatus: ParentOrderStatus.PAYMENT_VERIFIED },
                  ipAddress,
                  tx,
                });
              }
            }

            PaymentTestFaultInjector.checkFault("during_audit_log");

            // 7. Atomic Audit Logging in the same interactive transaction
            await createAuditLog({
              userId: adminId,
              action: "PAYMENT_RECEIPT_RECORDED",
              entityName: "PaymentTransaction",
              entityId: newTransaction.id,
              newValues: {
                paymentId,
                amount: newTransaction.amount.toNumber(),
                paymentMethod: newTransaction.paymentMethod,
                transactionReference: newTransaction.transactionReference,
              },
              ipAddress,
              tx,
            });

            if (financials.verificationStatus !== currentPayment.verification_status) {
              await createAuditLog({
                userId: adminId,
                action: "PAYMENT_STATUS_UPDATED",
                entityName: "Payment",
                entityId: paymentId,
                oldValues: { verificationStatus: currentPayment.verification_status },
                newValues: { verificationStatus: financials.verificationStatus },
                ipAddress,
                tx,
              });
            }

            return {
              id: paymentId,
              parentOrderId: currentPayment.parent_order_id,
              baseExpectedAmount: baseExpected.toNumber(),
              totalActualReceipts: financials.totalActualReceipts.toNumber(),
              totalReceiptReversals: financials.totalReceiptReversals.toNumber(),
              totalCompletedRefunds: financials.totalCompletedRefunds.toNumber(),
              actualNetCashReceived: financials.actualNetCashReceived.toNumber(),
              pendingRefundCommitments: financials.pendingRefundCommitments.toNumber(),
              availableRefundableFunds: financials.availableRefundableFunds.toNumber(),
              expectedPayableAmount: financials.expectedPayableAmount.toNumber(),
              outstandingAmount: financials.outstandingAmount.toNumber(),
              overpaymentAmount: financials.overpaymentAmount.toNumber(),
              verificationStatus: financials.verificationStatus,
              verifiedBy: adminId,
              verifiedAt: new Date(),
              adminNotes: dto.notes ? dto.notes.trim() : null,
              createdAt: new Date(),
              updatedAt: new Date(),
              transactions: allTransactions.map((t) => ({
                id: t.id,
                paymentId: t.paymentId,
                type: t.type,
                amount: t.amount.toNumber(),
                paymentMethod: t.paymentMethod,
                transactionReference: t.transactionReference,
                targetTransactionId: t.targetTransactionId,
                refundRequestId: t.refundRequestId,
                notes: t.notes,
                performedBy: t.performedBy,
                createdAt: t.createdAt,
              })),
              adjustments: allAdjustments.map((a) => ({
                id: a.id,
                paymentId: a.paymentId,
                direction: a.direction,
                amount: a.amount.toNumber(),
                reason: a.reason,
                appliedBy: a.appliedBy,
                createdAt: a.createdAt,
              })),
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
   * Reverses a previously recorded payment receipt in the immutable cash ledger.
   * Atomically recalculates net balance and updates payment/order statuses.
   */
  async reverseReceipt(
    adminId: string,
    paymentId: string,
    dto: RecordReversalDto,
    ipAddress?: string
  ): Promise<PaymentDetailResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Acquire row lock on payment
            const lockedPayments: any = await tx.$queryRaw`
              SELECT id, parent_order_id, base_expected_amount, verification_status, verified_by, verified_at, created_at, admin_notes
              FROM payments
              WHERE id = ${paymentId}::uuid
              FOR UPDATE
            `;

            if (!lockedPayments || lockedPayments.length === 0) {
              throw new NotFoundError("Payment record not found", "PAYMENT_NOT_FOUND");
            }

            const currentPayment = lockedPayments[0];

            // 2. Acquire row lock on target receipt transaction
            const lockedTargets: any = await tx.$queryRaw`
              SELECT id, payment_id, type, amount, payment_method, transaction_reference
              FROM payment_transactions
              WHERE id = ${dto.target_transaction_id}::uuid
              FOR UPDATE
            `;

            if (!lockedTargets || lockedTargets.length === 0) {
              throw new NotFoundError("Target receipt transaction not found", "RECEIPT_NOT_FOUND");
            }

            const targetTx = lockedTargets[0];

            // 3. Validate target transaction
            if (targetTx.payment_id !== paymentId) {
              throw new HttpError(
                422,
                "PAYMENT_MISMATCH",
                "Target transaction does not belong to the specified payment"
              );
            }

            if (targetTx.type !== TransactionType.RECEIPT) {
              throw new HttpError(
                422,
                "INVALID_REVERSAL_TARGET",
                "Reversals can only target RECEIPT transactions"
              );
            }

            // 4. Validate reversal amount vs remaining unreversed balance of this receipt
            const cumResult: any = await tx.$queryRaw`
              SELECT COALESCE(SUM(amount), 0.00) AS cum_reversed
              FROM payment_transactions
              WHERE target_transaction_id = ${dto.target_transaction_id}::uuid
                AND type = 'REVERSAL'
            `;

            const alreadyReversed = new Prisma.Decimal(cumResult[0]?.cum_reversed || "0.00");
            const targetAmount = new Prisma.Decimal(targetTx.amount);
            const remainingReceipt = targetAmount.sub(alreadyReversed);
            const reversalAmount = new Prisma.Decimal(dto.amount);

            if (reversalAmount.gt(remainingReceipt)) {
              throw new HttpError(
                422,
                "REVERSAL_AMOUNT_EXCEEDS_RECEIPT",
                `Reversal amount (${reversalAmount.toFixed(2)}) exceeds remaining unreversed receipt balance (${remainingReceipt.toFixed(2)})`
              );
            }

            // 5. Query all existing transactions, adjustments, and refund requests
            const [allTransactions, allAdjustments, allRefundRequests] = await Promise.all([
              tx.paymentTransaction.findMany({
                where: { paymentId },
                orderBy: { createdAt: "asc" },
              }),
              tx.paymentAdjustment.findMany({
                where: { paymentId },
                orderBy: { createdAt: "asc" },
              }),
              tx.refundRequest.findMany({
                where: { paymentId },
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

            // 6. Retained cash check: reversal cannot exceed retained net cash after completed refunds
            if (reversalAmount.gt(currentFinancials.actualNetCashReceived)) {
              throw new HttpError(
                422,
                "REVERSAL_EXCEEDS_RETAINED_CASH",
                `Reversal amount (${reversalAmount.toFixed(2)}) exceeds retained net cash (${currentFinancials.actualNetCashReceived.toFixed(2)}) after completed refunds`
              );
            }

            // 7. Check duplicate reversal reference across platform reversals
            const duplicate = await tx.paymentTransaction.findFirst({
              where: {
                transactionReference: dto.reversal_reference.trim(),
                type: TransactionType.REVERSAL,
              },
            });

            if (duplicate) {
              throw new ConflictError(
                "A reversal with this transaction reference has already been recorded",
                "DUPLICATE_TRANSACTION_REFERENCE"
              );
            }

            PaymentTestFaultInjector.checkFault("before_reversal_insert");

            // 8. Create append-only REVERSAL transaction (triggers validate_payment_reversal & protect_payment_transactions)
            const newTransaction = await tx.paymentTransaction.create({
              data: {
                paymentId,
                type: TransactionType.REVERSAL,
                amount: reversalAmount,
                paymentMethod: targetTx.payment_method,
                transactionReference: dto.reversal_reference.trim(),
                targetTransactionId: targetTx.id,
                notes: dto.reason.trim(),
                performedBy: adminId,
              },
            });

            const updatedTransactions = [...allTransactions, newTransaction];
            const newFinancials = calculatePaymentFinancials(
              baseExpected,
              updatedTransactions,
              allAdjustments,
              allRefundRequests
            );

            // 9. Update payment verification status
            const newVerifiedBy =
              newFinancials.verificationStatus === PaymentVerificationStatus.PENDING
                ? null
                : (currentPayment.verified_by || adminId);
            const newVerifiedAt =
              newFinancials.verificationStatus === PaymentVerificationStatus.PENDING
                ? null
                : (currentPayment.verified_at || new Date());

            await tx.payment.update({
              where: { id: paymentId },
              data: {
                verificationStatus: newFinancials.verificationStatus,
                verifiedBy: newVerifiedBy,
                verifiedAt: newVerifiedAt,
                adminNotes: dto.reason.trim(),
              },
            });

            // 10. Recalculate parent order status if needed
            const parentOrder = await tx.parentOrder.findUnique({
              where: { id: currentPayment.parent_order_id },
              include: {
                subOrders: {
                  select: { subOrderStatus: true },
                },
              },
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
                newFinancials.verificationStatus,
                hasActiveRefunds,
                parentOrder.parentOrderStatus
              );

              if (derivedStatus !== parentOrder.parentOrderStatus) {
                await tx.parentOrder.update({
                  where: { id: parentOrder.id },
                  data: {
                    parentOrderStatus: derivedStatus,
                  },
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

            PaymentTestFaultInjector.checkFault("during_reversal_audit");

            // 11. Atomic Audit Logging in the same interactive transaction
            await createAuditLog({
              userId: adminId,
              action: "PAYMENT_REVERSAL_RECORDED",
              entityName: "PaymentTransaction",
              entityId: newTransaction.id,
              newValues: {
                paymentId,
                targetTransactionId: targetTx.id,
                amount: newTransaction.amount.toNumber(),
                paymentMethod: newTransaction.paymentMethod,
                transactionReference: newTransaction.transactionReference,
                reason: dto.reason.trim(),
              },
              ipAddress,
              tx,
            });

            if (newFinancials.verificationStatus !== currentPayment.verification_status) {
              await createAuditLog({
                userId: adminId,
                action: "PAYMENT_STATUS_UPDATED",
                entityName: "Payment",
                entityId: paymentId,
                oldValues: { verificationStatus: currentPayment.verification_status },
                newValues: { verificationStatus: newFinancials.verificationStatus },
                ipAddress,
                tx,
              });
            }

            return {
              id: paymentId,
              parentOrderId: currentPayment.parent_order_id,
              baseExpectedAmount: baseExpected.toNumber(),
              totalActualReceipts: newFinancials.totalActualReceipts.toNumber(),
              totalReceiptReversals: newFinancials.totalReceiptReversals.toNumber(),
              totalCompletedRefunds: newFinancials.totalCompletedRefunds.toNumber(),
              actualNetCashReceived: newFinancials.actualNetCashReceived.toNumber(),
              pendingRefundCommitments: newFinancials.pendingRefundCommitments.toNumber(),
              availableRefundableFunds: newFinancials.availableRefundableFunds.toNumber(),
              expectedPayableAmount: newFinancials.expectedPayableAmount.toNumber(),
              outstandingAmount: newFinancials.outstandingAmount.toNumber(),
              overpaymentAmount: newFinancials.overpaymentAmount.toNumber(),
              verificationStatus: newFinancials.verificationStatus,
              verifiedBy: newVerifiedBy,
              verifiedAt: newVerifiedAt,
              adminNotes: dto.reason.trim(),
              createdAt: currentPayment.created_at || new Date(),
              updatedAt: new Date(),
              transactions: updatedTransactions.map((t) => ({
                id: t.id,
                paymentId: t.paymentId,
                type: t.type,
                amount: typeof t.amount === "number" ? t.amount : new Prisma.Decimal(t.amount).toNumber(),
                paymentMethod: t.paymentMethod,
                transactionReference: t.transactionReference,
                targetTransactionId: t.targetTransactionId,
                refundRequestId: t.refundRequestId,
                notes: t.notes,
                performedBy: t.performedBy,
                createdAt: t.createdAt,
              })),
              adjustments: allAdjustments.map((a) => ({
                id: a.id,
                paymentId: a.paymentId,
                direction: a.direction,
                amount: typeof a.amount === "number" ? a.amount : new Prisma.Decimal(a.amount).toNumber(),
                reason: a.reason,
                appliedBy: a.appliedBy,
                createdAt: a.createdAt,
              })),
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

export const paymentService = new PaymentService();

