import {
  ParentOrderStatus,
  SubOrderStatus,
  PaymentVerificationStatus,
  UserRole,
} from "../../generated/prisma/enums.js";
import { ValidationError, ForbiddenError } from "../../utils/errors.js";

/**
 * State Transition Rule definition for Restaurant Sub-Orders.
 */
export interface PermittedSubOrderTransition {
  from: SubOrderStatus;
  to: SubOrderStatus;
  allowedRoles: UserRole[];
  eventName: string;
}

/**
 * Authoritative V2.5 Sub-Order Transition Table:
 *
 * Current                   Next                     Allowed Actors
 * PENDING_FORWARD           FORWARDED_TO_RESTAURANT  ADMIN
 * FORWARDED_TO_RESTAURANT   ACCEPTED                 RESTAURANT_OWNER, RESTAURANT_MANAGER
 * FORWARDED_TO_RESTAURANT   REJECTED                 RESTAURANT_OWNER, RESTAURANT_MANAGER
 * ACCEPTED                  PREPARING                RESTAURANT_OWNER, RESTAURANT_MANAGER
 * PREPARING                 READY_FOR_DELIVERY       RESTAURANT_OWNER, RESTAURANT_MANAGER
 * READY_FOR_DELIVERY        OUT_FOR_DELIVERY         RESTAURANT_OWNER, RESTAURANT_MANAGER
 * OUT_FOR_DELIVERY          DELIVERED                RESTAURANT_OWNER, RESTAURANT_MANAGER, ADMIN
 * ACCEPTED                  CANCELLED                RESTAURANT_OWNER, RESTAURANT_MANAGER, ADMIN
 * PREPARING                 CANCELLED                RESTAURANT_OWNER, RESTAURANT_MANAGER, ADMIN
 */
export const PERMITTED_SUB_ORDER_TRANSITIONS: PermittedSubOrderTransition[] = [
  {
    from: SubOrderStatus.PENDING_FORWARD,
    to: SubOrderStatus.FORWARDED_TO_RESTAURANT,
    allowedRoles: [UserRole.ADMIN],
    eventName: "Forward order",
  },
  {
    from: SubOrderStatus.FORWARDED_TO_RESTAURANT,
    to: SubOrderStatus.ACCEPTED,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER],
    eventName: "Accept order",
  },
  {
    from: SubOrderStatus.FORWARDED_TO_RESTAURANT,
    to: SubOrderStatus.REJECTED,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER],
    eventName: "Reject order",
  },
  {
    from: SubOrderStatus.ACCEPTED,
    to: SubOrderStatus.PREPARING,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER],
    eventName: "Start preparation",
  },
  {
    from: SubOrderStatus.PREPARING,
    to: SubOrderStatus.READY_FOR_DELIVERY,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER],
    eventName: "Food packaged",
  },
  {
    from: SubOrderStatus.READY_FOR_DELIVERY,
    to: SubOrderStatus.OUT_FOR_DELIVERY,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER],
    eventName: "Rider departs",
  },
  {
    from: SubOrderStatus.OUT_FOR_DELIVERY,
    to: SubOrderStatus.DELIVERED,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER, UserRole.ADMIN],
    eventName: "Customer receives order",
  },
  {
    from: SubOrderStatus.ACCEPTED,
    to: SubOrderStatus.CANCELLED,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER, UserRole.ADMIN],
    eventName: "Emergency cancellation",
  },
  {
    from: SubOrderStatus.PREPARING,
    to: SubOrderStatus.CANCELLED,
    allowedRoles: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER, UserRole.ADMIN],
    eventName: "Emergency cancellation",
  },
];

/**
 * Validates whether a sub-order state transition is legally permissible for the given actor role.
 */
export function validateSubOrderTransition(
  currentStatus: SubOrderStatus,
  nextStatus: SubOrderStatus,
  role: UserRole
): void {
  // If already at target status, it's idempotent (no-op)
  if (currentStatus === nextStatus) {
    return;
  }

  // Check if current is terminal
  if (
    currentStatus === SubOrderStatus.DELIVERED ||
    currentStatus === SubOrderStatus.REJECTED ||
    currentStatus === SubOrderStatus.CANCELLED
  ) {
    throw new ValidationError(
      `Cannot transition sub-order from terminal status ${currentStatus}`,
      "TERMINAL_STATE_IMMUTABLE"
    );
  }

  const rule = PERMITTED_SUB_ORDER_TRANSITIONS.find(
    (r) => r.from === currentStatus && r.to === nextStatus
  );

  if (!rule) {
    throw new ValidationError(
      `Invalid sub-order state transition from ${currentStatus} to ${nextStatus}`,
      "INVALID_STATUS_TRANSITION"
    );
  }

  if (!rule.allowedRoles.includes(role)) {
    throw new ForbiddenError(
      `Role ${role} is not authorized to transition sub-order from ${currentStatus} to ${nextStatus}`,
      "UNAUTHORIZED_STATUS_TRANSITION"
    );
  }
}

/**
 * Authoritative Parent-Order State Derivation Matrix (FoodBari V2.5).
 * Never trust client-supplied parent status. Derives status strictly from:
 * 1. Array of all sub-order statuses.
 * 2. Payment verification status.
 * 3. Whether active (PENDING or PROCESSING) refund requests exist.
 * 4. Current parent status (to preserve SUBMITTED_WHATSAPP_PENDING vs PAYMENT_PENDING before forwarding).
 */
export function deriveParentOrderStatus(
  subOrderStatuses: SubOrderStatus[],
  paymentStatus: PaymentVerificationStatus,
  hasActiveRefundRequests: boolean,
  currentParentStatus: ParentOrderStatus = ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING
): ParentOrderStatus {
  if (subOrderStatuses.length === 0) {
    return currentParentStatus;
  }

  const total = subOrderStatuses.length;
  const deliveredCount = subOrderStatuses.filter((s) => s === SubOrderStatus.DELIVERED).length;
  const terminalNonDeliveredCount = subOrderStatuses.filter(
    (s) => s === SubOrderStatus.REJECTED || s === SubOrderStatus.CANCELLED
  ).length;
  const activeFulfillmentStatuses: SubOrderStatus[] = [
    SubOrderStatus.FORWARDED_TO_RESTAURANT,
    SubOrderStatus.ACCEPTED,
    SubOrderStatus.PREPARING,
    SubOrderStatus.READY_FOR_DELIVERY,
    SubOrderStatus.OUT_FOR_DELIVERY,
  ];
  const activeFulfillmentCount = subOrderStatuses.filter((s) =>
    activeFulfillmentStatuses.includes(s)
  ).length;
  const pendingForwardCount = subOrderStatuses.filter(
    (s) => s === SubOrderStatus.PENDING_FORWARD
  ).length;

  // 1. All sub-orders are delivered
  if (deliveredCount === total) {
    return ParentOrderStatus.DELIVERED;
  }

  // 2. Some sub-orders are delivered
  if (deliveredCount > 0) {
    if (deliveredCount + terminalNonDeliveredCount === total) {
      // Remaining sub-orders are all rejected or cancelled
      return ParentOrderStatus.PARTIALLY_FULFILLED_CLOSED;
    }
    // Remaining sub-orders are in progress
    return ParentOrderStatus.PARTIALLY_DELIVERED;
  }

  // 3. No sub-orders delivered, but all sub-orders are terminal non-delivered (REJECTED / CANCELLED)
  if (terminalNonDeliveredCount === total) {
    if (paymentStatus === PaymentVerificationStatus.REFUNDED) {
      return ParentOrderStatus.CANCELLED_REFUNDED;
    }
    if (
      hasActiveRefundRequests ||
      paymentStatus === PaymentVerificationStatus.VERIFIED ||
      paymentStatus === PaymentVerificationStatus.OVERPAID ||
      paymentStatus === PaymentVerificationStatus.PARTIALLY_PAID ||
      paymentStatus === PaymentVerificationStatus.PARTIALLY_REFUNDED
    ) {
      return ParentOrderStatus.CANCELLED_REFUND_PENDING;
    }
    return ParentOrderStatus.CANCELLED_NO_PAYMENT;
  }

  // 4. Any sub-order is in active fulfillment
  if (activeFulfillmentCount > 0) {
    return ParentOrderStatus.IN_FULFILLMENT;
  }

  // 5. All non-terminal sub-orders are still pending forward
  if (pendingForwardCount > 0) {
    if (
      paymentStatus === PaymentVerificationStatus.VERIFIED ||
      paymentStatus === PaymentVerificationStatus.OVERPAID
    ) {
      return ParentOrderStatus.PAYMENT_VERIFIED;
    }
    if (
      currentParentStatus === ParentOrderStatus.PAYMENT_PENDING ||
      currentParentStatus === ParentOrderStatus.PAYMENT_VERIFIED ||
      currentParentStatus === ParentOrderStatus.IN_FULFILLMENT
    ) {
      return ParentOrderStatus.PAYMENT_PENDING;
    }
    return currentParentStatus;
  }

  return currentParentStatus;
}
