import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../config/database.js";
import {
  ParentOrderStatus,
  SubOrderStatus,
  PaymentVerificationStatus,
  UserRole,
  RefundRequestStatus,
  PaymentMethod,
  TransactionType,
} from "../../generated/prisma/enums.js";
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  UnprocessableEntityError,
  ValidationError,
  ForbiddenError,
  HttpError,
} from "../../utils/errors.js";
import { haversineDistanceKm } from "../../utils/geo.js";
import {
  computeCanonicalCheckoutFingerprint,
  getCheckoutAdvisoryLockKey,
} from "../../utils/idempotency.js";
import { generateWhatsAppCoordinationUrl } from "../../utils/whatsapp.js";
import { createAuditLog } from "../../utils/audit.js";
import {
  validateSubOrderTransition,
  deriveParentOrderStatus,
} from "./order.state.js";
import type {
  CheckoutDto,
  DeliveryAddressSnapshot,
  ParentOrderResponse,
  SubOrderResponse,
  RestaurantSubOrdersQueryInput,
} from "./order.types.js";

/**
 * Controlled test-only synchronization barrier for deterministic concurrency testing.
 */
class CheckoutTestBarrier {
  private active = false;
  private lockAcquiredPromise: Promise<void> | null = null;
  private signalLockAcquiredFn: (() => void) | null = null;
  private releasePromise: Promise<void> | null = null;
  private signalReleaseFn: (() => void) | null = null;

  enable(): void {
    this.active = true;
    this.lockAcquiredPromise = new Promise((resolve) => {
      this.signalLockAcquiredFn = resolve;
    });
    this.releasePromise = new Promise((resolve) => {
      this.signalReleaseFn = resolve;
    });
  }

  disable(): void {
    this.active = false;
    if (this.signalReleaseFn) {
      this.signalReleaseFn();
    }
    this.lockAcquiredPromise = null;
    this.signalLockAcquiredFn = null;
    this.releasePromise = null;
    this.signalReleaseFn = null;
  }

  isActive(): boolean {
    return this.active;
  }

  async signalLockAcquiredAndAwaitRelease(): Promise<void> {
    if (this.signalLockAcquiredFn) {
      this.signalLockAcquiredFn();
    }
    if (this.releasePromise) {
      await this.releasePromise;
    }
  }

  async waitForLockAcquired(): Promise<void> {
    if (this.lockAcquiredPromise) {
      await this.lockAcquiredPromise;
    }
  }

  release(): void {
    if (this.signalReleaseFn) {
      this.signalReleaseFn();
    }
  }
}

export const checkoutTestBarrier = new CheckoutTestBarrier();

export type CheckoutFailurePoint =
  | "after_parent_order"
  | "during_sub_order"
  | "during_order_item"
  | "during_payment"
  | "during_audit_log";

class CheckoutTestFaultInjector {
  private activePoint: CheckoutFailurePoint | null = null;

  injectFailureAt(point: CheckoutFailurePoint): void {
    this.activePoint = point;
  }

  clear(): void {
    this.activePoint = null;
  }

  checkFault(point: CheckoutFailurePoint): void {
    if (this.activePoint === point) {
      this.activePoint = null; // Single-shot trigger
      throw new Error(`[TEST_FAULT_INJECTION] Simulated failure at ${point}`);
    }
  }
}

export const checkoutTestFaultInjector = new CheckoutTestFaultInjector();

/**
 * Recognizes transient PostgreSQL deadlocks (40P01), serialization failures (40001),
 * or Prisma transaction conflicts (P2034) eligible for bounded retry.
 */
export function isTransientTransactionConflict(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  const err = error as any;

  // Prisma write conflict or deadlock code
  if (err.code === "P2034") return true;

  // Prisma raw query error metadata or direct PostgreSQL codes
  if (err.meta?.code === "40P01" || err.meta?.code === "40001") return true;
  if (err.code === "40P01" || err.code === "40001") return true;

  // String message detections for driver errors
  if (typeof err.message === "string") {
    if (err.message.includes("40P01") || err.message.toLowerCase().includes("deadlock detected")) {
      return true;
    }
    if (err.message.includes("P2034") || err.message.toLowerCase().includes("write conflict")) {
      return true;
    }
  }

  return false;
}

export function formatSubOrder(so: any): SubOrderResponse {
  const addressSnapshot = so.parentOrder?.deliveryAddressSnapshot as
    | DeliveryAddressSnapshot
    | undefined;

  return {
    id: so.id,
    parentOrderId: so.parentOrderId,
    restaurantId: so.restaurantId,
    restaurantNameSnapshot: so.restaurantNameSnapshot,
    subOrderStatus: so.subOrderStatus,
    subtotalAmount: Number(so.subtotalAmount),
    deliveryCharge: Number(so.deliveryCharge),
    totalAmount: Number(so.totalAmount),
    createdAt: so.createdAt,
    updatedAt: so.updatedAt,
    items: (so.orderItems || []).map((oi: any) => ({
      id: oi.id,
      menuItemId: oi.menuItemId,
      itemNameSnapshot: oi.itemNameSnapshot,
      unitPriceSnapshot: Number(oi.unitPriceSnapshot),
      quantity: oi.quantity,
      totalPrice: Number(oi.totalPrice),
    })),
    parentOrderStatus: so.parentOrder?.parentOrderStatus,
    customerNotes: addressSnapshot?.customer_notes ?? null,
    deliveryAddress: addressSnapshot
      ? {
          addressLine: addressSnapshot.address_line,
          landmark: addressSnapshot.landmark ?? null,
          district: addressSnapshot.district,
        }
      : null,
  };
}

function formatParentOrder(
  order: any,
  overrideWhatsAppUrl?: string
): ParentOrderResponse {
  const addressSnapshot = order.deliveryAddressSnapshot as DeliveryAddressSnapshot;

  const subOrders = (order.subOrders || []).map((so: any) => ({
    id: so.id,
    restaurantId: so.restaurantId,
    restaurantNameSnapshot: so.restaurantNameSnapshot,
    subOrderStatus: so.subOrderStatus,
    subtotalAmount: Number(so.subtotalAmount),
    deliveryCharge: Number(so.deliveryCharge),
    totalAmount: Number(so.totalAmount),
    createdAt: so.createdAt,
    items: (so.orderItems || []).map((oi: any) => ({
      id: oi.id,
      menuItemId: oi.menuItemId,
      itemNameSnapshot: oi.itemNameSnapshot,
      unitPriceSnapshot: Number(oi.unitPriceSnapshot),
      quantity: oi.quantity,
      totalPrice: Number(oi.totalPrice),
    })),
  }));

  const customerName = order.customer?.email
    ? order.customer.email.split("@")[0].replace(/[._-]/g, " ").replace(/\b\w/g, (c: string) => c.toUpperCase())
    : "Valued Customer";
  const customerPhone = order.customer?.phone || "Not provided";
  const deliveryLoc = addressSnapshot
    ? (addressSnapshot.district ? `${addressSnapshot.address_line}, ${addressSnapshot.district}` : addressSnapshot.address_line)
    : "Standard Delivery Address";

  const foodSubtotal = subOrders.reduce((sum: number, so: any) => sum + (so.subtotalAmount || 0), 0);
  const deliveryFeeTotal = subOrders.reduce((sum: number, so: any) => sum + (so.deliveryCharge || 0), 0);

  const whatsAppUrl =
    overrideWhatsAppUrl ||
    generateWhatsAppCoordinationUrl({
      orderId: order.id,
      orderReference: `#FB-${order.id.slice(0, 8).toUpperCase()}`,
      totalAmount: Number(order.totalAmount),
      subtotalAmount: foodSubtotal,
      deliveryChargeTotal: deliveryFeeTotal,
      discountAmount: 0,
      createdAt: order.createdAt,
      customerName,
      customerPhone,
      deliveryLocation: deliveryLoc,
      paymentMethod: order.payment?.paymentMethod || "Manual Digital Payment",
      paymentStatus: order.payment?.verificationStatus || "Pending Verification",
      subOrders: subOrders.map((so: any) => ({
        restaurantName: so.restaurantNameSnapshot,
        subtotalAmount: so.subtotalAmount,
        deliveryCharge: so.deliveryCharge,
        items: (so.items || []).map((it: any) => ({
          name: it.itemNameSnapshot,
          quantity: it.quantity,
          unitPrice: it.unitPriceSnapshot,
          totalPrice: it.totalPrice,
        })),
      })),
    });

  return {
    id: order.id,
    customerId: order.customerId,
    parentOrderStatus: order.parentOrderStatus,
    totalAmount: Number(order.totalAmount),
    deliveryAddressSnapshot: addressSnapshot,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    subOrders,
    payment: order.payment
      ? {
          id: order.payment.id,
          baseExpectedAmount: Number(order.payment.baseExpectedAmount),
          verificationStatus: order.payment.verificationStatus,
        }
      : null,
    whatsappUrl: whatsAppUrl,
  };
}

export class OrderService {
  /**
   * Executes atomic, multi-restaurant order checkout with idempotency and row-level locking.
   */
  async checkout(
    customerId: string,
    idempotencyKey: string,
    dto: CheckoutDto,
    ipAddress?: string
  ): Promise<{ order: ParentOrderResponse; isReplay: boolean }> {
    // 1. Verify user role & active status
    const customer = await prisma.user.findUnique({
      where: { id: customerId },
      select: { id: true, role: true, isActive: true },
    });

    if (!customer) {
      throw new UnauthorizedError("Customer account not found", "USER_NOT_FOUND");
    }
    if (!customer.isActive) {
      throw new UnauthorizedError("Account is inactive", "ACCOUNT_INACTIVE");
    }
    if (customer.role !== UserRole.CUSTOMER) {
      throw new UnauthorizedError("Only CUSTOMER accounts may place orders", "FORBIDDEN");
    }

    if (!idempotencyKey || typeof idempotencyKey !== "string" || idempotencyKey.trim().length === 0) {
      throw new ValidationError("Missing or invalid Idempotency-Key header", "MISSING_IDEMPOTENCY_KEY");
    }
    if (idempotencyKey.length > 100) {
      throw new ValidationError("Idempotency-Key exceeds maximum length of 100 characters", "INVALID_IDEMPOTENCY_KEY");
    }

    // 2. Interactive Transaction with bounded retry for transient conflicts (40P01 / P2034)
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
        // Step 1: Transaction-Scoped Advisory Lock Mutex
        const lockInput = getCheckoutAdvisoryLockKey(customerId, idempotencyKey);
        const lockResult: any = await tx.$queryRaw`
          SELECT pg_try_advisory_xact_lock(('x' || substr(md5(${lockInput}), 1, 16))::bit(64)::bigint) AS locked;
        `;
        const isLocked = Boolean(lockResult && lockResult[0] && lockResult[0].locked);

        if (!isLocked) {
          throw new ConflictError(
            "Checkout with this idempotency key is currently in progress",
            "CHECKOUT_IN_PROGRESS"
          );
        }

        // Test synchronization barrier trigger (active during deterministic concurrency tests)
        if (checkoutTestBarrier.isActive()) {
          await checkoutTestBarrier.signalLockAcquiredAndAwaitRelease();
        }

        // Step 2: Idempotency Replay Check against existing orders
        const existingOrder = await tx.parentOrder.findUnique({
          where: {
            customer_idempotency_uq: {
              customerId,
              idempotencyKey,
            },
          },
          include: {
            customer: {
              select: { id: true, email: true, phone: true },
            },
            subOrders: {
              include: { orderItems: true },
            },
            payment: true,
          },
        });

        if (existingOrder) {
          // Reconstruct fingerprint using the original stored deliveryAddressSnapshot
          const storedSnapshot = existingOrder.deliveryAddressSnapshot as unknown as DeliveryAddressSnapshot;

          const expectedFingerprint = computeCanonicalCheckoutFingerprint(
            {
              address_id: storedSnapshot.address_id,
              district: storedSnapshot.district,
              latitude: storedSnapshot.latitude,
              longitude: storedSnapshot.longitude,
            },
            dto.items,
            dto.customer_notes
          );

          if (expectedFingerprint === existingOrder.requestFingerprint) {
            return {
              order: formatParentOrder(existingOrder),
              isReplay: true,
            };
          }

          throw new UnprocessableEntityError(
            "Idempotency key reused with mismatched body payload",
            "IDEMPOTENCY_PAYLOAD_MISMATCH"
          );
        }

        // Step 3: Fresh Checkout Workflow
        // Lock 2: Customer Delivery Address (SELECT ... FOR SHARE)
        const addressRows: any = await tx.$queryRaw`
          SELECT id, customer_id, address_line, landmark, district, latitude, longitude
          FROM customer_addresses
          WHERE id = ${dto.address_id}::uuid AND customer_id = ${customerId}::uuid
          FOR SHARE;
        `;
        const address = addressRows && addressRows[0];
        if (!address) {
          throw new NotFoundError("Delivery address not found", "ADDRESS_NOT_FOUND");
        }

        // Freeze immutable delivery address snapshot
        const addressSnapshot: DeliveryAddressSnapshot = {
          address_id: address.id,
          address_line: address.address_line,
          landmark: address.landmark,
          district: address.district,
          latitude: Number(address.latitude),
          longitude: Number(address.longitude),
          customer_notes: dto.customer_notes ? dto.customer_notes.trim() : null,
          snapshot_created_at: new Date().toISOString(),
        };

        const requestFingerprint = computeCanonicalCheckoutFingerprint(
          {
            address_id: addressSnapshot.address_id,
            district: addressSnapshot.district,
            latitude: addressSnapshot.latitude,
            longitude: addressSnapshot.longitude,
          },
          dto.items,
          dto.customer_notes
        );

        // Lock 3: Menu Items (Sorted by UUID ASC for deterministic lock hierarchy)
        const requestedItemIds = [...new Set(dto.items.map((i) => i.menu_item_id))].sort();

        const menuItems: any = await tx.$queryRaw`
          SELECT id, restaurant_id, category_id, name, price, is_available
          FROM menu_items
          WHERE id = ANY(${requestedItemIds}::uuid[])
          ORDER BY id ASC
          FOR SHARE;
        `;

        if (menuItems.length !== requestedItemIds.length) {
          throw new ValidationError("One or more requested menu items do not exist", "MENU_ITEM_NOT_FOUND");
        }

        for (const item of menuItems) {
          if (!item.is_available) {
            throw new ValidationError(
              `Menu item '${item.name}' is currently unavailable`,
              "MENU_ITEM_UNAVAILABLE"
            );
          }
        }

        // Verify categories are active
        const categoryIds = [...new Set(menuItems.map((m: any) => m.category_id))].sort();
        const categories: any = await tx.$queryRaw`
          SELECT id, is_active, name
          FROM categories
          WHERE id = ANY(${categoryIds}::uuid[])
          ORDER BY id ASC
          FOR SHARE;
        `;

        for (const cat of categories) {
          if (!cat.is_active) {
            throw new ValidationError(
              `Category '${cat.name}' is currently inactive`,
              "CATEGORY_INACTIVE"
            );
          }
        }

        // Lock 4: Participating Restaurants (Sorted by UUID ASC)
        const participatingRestaurantIds = [...new Set(menuItems.map((m: any) => m.restaurant_id))].sort();
        const restaurants: any = await tx.$queryRaw`
          SELECT id, name, is_active, delivery_enabled, delivery_charge, max_delivery_radius_km, latitude, longitude
          FROM restaurants
          WHERE id = ANY(${participatingRestaurantIds}::uuid[])
          ORDER BY id ASC
          FOR SHARE;
        `;

        if (restaurants.length !== participatingRestaurantIds.length) {
          throw new ValidationError("One or more restaurants do not exist", "RESTAURANT_NOT_FOUND");
        }

        for (const r of restaurants) {
          if (!r.is_active) {
            throw new ValidationError(`Restaurant '${r.name}' is currently inactive`, "RESTAURANT_INACTIVE");
          }
          if (!r.delivery_enabled) {
            throw new ValidationError(`Delivery is disabled for restaurant '${r.name}'`, "DELIVERY_DISABLED");
          }

          // Validate delivery distance using Haversine utility
          const distanceKm = haversineDistanceKm(
            addressSnapshot.latitude,
            addressSnapshot.longitude,
            Number(r.latitude),
            Number(r.longitude)
          );
          const maxRadius = Number(r.max_delivery_radius_km);

          if (distanceKm > maxRadius) {
            throw new ValidationError(
              `Delivery address is outside delivery radius of restaurant '${r.name}' (distance: ${distanceKm.toFixed(2)}km, max: ${maxRadius.toFixed(2)}km)`,
              "DELIVERY_OUT_OF_RADIUS"
            );
          }
        }

        // Step 4: Server-Side Price Calculation & Grouping with Prisma.Decimal
        const menuItemMap = new Map<string, any>(menuItems.map((m: any) => [m.id, m]));
        const restaurantMap = new Map<string, any>(restaurants.map((r: any) => [r.id, r]));

        let parentTotal = new Prisma.Decimal(0);

        interface SubOrderPlan {
          restaurantId: string;
          restaurantNameSnapshot: string;
          subtotalAmount: Prisma.Decimal;
          deliveryCharge: Prisma.Decimal;
          totalAmount: Prisma.Decimal;
          items: {
            menuItemId: string;
            itemNameSnapshot: string;
            unitPriceSnapshot: Prisma.Decimal;
            quantity: number;
            totalPrice: Prisma.Decimal;
          }[];
        }

        const subOrderPlans: SubOrderPlan[] = [];

        for (const rest of restaurants) {
          const restItems = dto.items.filter(
            (i) => menuItemMap.get(i.menu_item_id)!.restaurant_id === rest.id
          );
          let subtotal = new Prisma.Decimal(0);
          const itemPlans = [];

          for (const ci of restItems) {
            const dbItem = menuItemMap.get(ci.menu_item_id)!;
            const unitPrice = new Prisma.Decimal(dbItem.price);
            const totalPrice = unitPrice.times(ci.quantity);
            subtotal = subtotal.plus(totalPrice);

            itemPlans.push({
              menuItemId: dbItem.id,
              itemNameSnapshot: dbItem.name,
              unitPriceSnapshot: unitPrice,
              quantity: ci.quantity,
              totalPrice,
            });
          }

          // Delivery charge applied once per participating restaurant sub-order
          const deliveryCharge = new Prisma.Decimal(rest.delivery_charge);
          const subOrderTotal = subtotal.plus(deliveryCharge);
          parentTotal = parentTotal.plus(subOrderTotal);

          subOrderPlans.push({
            restaurantId: rest.id,
            restaurantNameSnapshot: rest.name,
            subtotalAmount: subtotal,
            deliveryCharge,
            totalAmount: subOrderTotal,
            items: itemPlans,
          });
        }

        // Database DECIMAL(10,2) upper bound validation
        if (parentTotal.greaterThan(99999999.99)) {
          throw new ValidationError("Order total exceeds maximum allowable system limit", "ORDER_AMOUNT_EXCEEDED");
        }

        // Step 5: Atomic Persistence of Order Hierarchy
        // 1. ParentOrder
        const parentOrder = await tx.parentOrder.create({
          data: {
            customerId,
            idempotencyKey,
            requestFingerprint,
            deliveryAddressSnapshot: addressSnapshot as any,
            totalAmount: parentTotal,
            parentOrderStatus: ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING,
          },
        });
        checkoutTestFaultInjector.checkFault("after_parent_order");

        // 2. RestaurantSubOrders and OrderItems
        const createdSubOrders = [];

        for (const plan of subOrderPlans) {
          const subOrder = await tx.restaurantSubOrder.create({
            data: {
              parentOrderId: parentOrder.id,
              restaurantId: plan.restaurantId,
              restaurantNameSnapshot: plan.restaurantNameSnapshot,
              subtotalAmount: plan.subtotalAmount,
              deliveryCharge: plan.deliveryCharge,
              totalAmount: plan.totalAmount,
              subOrderStatus: SubOrderStatus.PENDING_FORWARD,
            },
          });
          checkoutTestFaultInjector.checkFault("during_sub_order");

          const createdItems = [];
          for (const itemPlan of plan.items) {
            const orderItem = await tx.orderItem.create({
              data: {
                subOrderId: subOrder.id,
                restaurantId: plan.restaurantId,
                menuItemId: itemPlan.menuItemId,
                itemNameSnapshot: itemPlan.itemNameSnapshot,
                unitPriceSnapshot: itemPlan.unitPriceSnapshot,
                quantity: itemPlan.quantity,
                totalPrice: itemPlan.totalPrice,
              },
            });
            checkoutTestFaultInjector.checkFault("during_order_item");
            createdItems.push(orderItem);
          }

          createdSubOrders.push({
            ...subOrder,
            orderItems: createdItems,
          });
        }

        // 3. Exactly one consolidated Payment record
        const payment = await tx.payment.create({
          data: {
            parentOrderId: parentOrder.id,
            baseExpectedAmount: parentTotal,
            verificationStatus: PaymentVerificationStatus.PENDING,
          },
        });
        checkoutTestFaultInjector.checkFault("during_payment");

        // 4. Audit Log
        await createAuditLog({
          userId: customerId,
          action: "ORDER_CREATED",
          entityName: "ParentOrder",
          entityId: parentOrder.id,
          newValues: {
            totalAmount: parentTotal.toNumber(),
            restaurantCount: subOrderPlans.length,
            itemCount: dto.items.length,
          },
          ipAddress,
          tx,
        });
        checkoutTestFaultInjector.checkFault("during_audit_log");

        const customer = await tx.user.findUnique({
          where: { id: customerId },
          select: { id: true, email: true, phone: true },
        });

        const fullOrder = {
          ...parentOrder,
          customer,
          subOrders: createdSubOrders,
          payment,
        };

        return {
          order: formatParentOrder(fullOrder),
          isReplay: false,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 15000,
      }
    );
      } catch (error) {
        lastError = error;

        // Never retry non-transient errors (validations, not found, business rules, simulated test faults)
        if (!isTransientTransactionConflict(error)) {
          throw error;
        }

        // If transient deadlock/conflict and attempts remain, backoff and retry
        if (attempt < MAX_RETRIES) {
          const backoffMs = attempt * 50; // 50ms, 100ms
          await new Promise((resolve) => setTimeout(resolve, backoffMs));
          continue;
        }

        // Exhausted retries: throw controlled ConflictError rather than unhandled 500
        throw new ConflictError(
          "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
          "TRANSACTION_CONFLICT_EXHAUSTED"
        );
      }
    }

    throw lastError;
  }

  /**
   * Retrieves order history strictly scoped to the authenticated customer.
   */
  async getMyOrders(
    customerId: string,
    page = 1,
    limit = 10
  ): Promise<{ orders: ParentOrderResponse[]; total: number; totalPages: number }> {
    const skip = (page - 1) * limit;

    const [total, rows] = await Promise.all([
      prisma.parentOrder.count({ where: { customerId } }),
      prisma.parentOrder.findMany({
        where: { customerId },
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        include: {
          customer: {
            select: { id: true, email: true, phone: true },
          },
          subOrders: {
            include: { orderItems: true },
          },
          payment: true,
        },
      }),
    ]);

    return {
      orders: rows.map((r) => formatParentOrder(r)),
      total,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  /**
   * Retrieves detailed order information strictly scoped to the authenticated customer.
   */
  async getOrderById(customerId: string, orderId: string): Promise<ParentOrderResponse> {
    const order = await prisma.parentOrder.findFirst({
      where: {
        id: orderId,
        customerId,
      },
      include: {
        customer: {
          select: { id: true, email: true, phone: true },
        },
        subOrders: {
          include: { orderItems: true },
        },
        payment: true,
      },
    });

    if (!order) {
      throw new NotFoundError("Order not found", "ORDER_NOT_FOUND");
    }

    return formatParentOrder(order);
  }

  /**
   * Signals customer transition to WhatsApp for prepayment coordination.
   * Advances status: SUBMITTED_WHATSAPP_PENDING -> PAYMENT_PENDING.
   * Safe to repeat idempotently without duplicating records.
   */
  async initiateWhatsApp(
    customerId: string,
    orderId: string,
    ipAddress?: string
  ): Promise<ParentOrderResponse> {
    return await prisma.$transaction(async (tx) => {
      const order = await tx.parentOrder.findFirst({
        where: {
          id: orderId,
          customerId,
        },
        include: {
          customer: {
            select: { id: true, email: true, phone: true },
          },
          subOrders: {
            include: { orderItems: true },
          },
          payment: true,
        },
      });

      if (!order) {
        throw new NotFoundError("Order not found", "ORDER_NOT_FOUND");
      }

      // Safe state transition
      if (order.parentOrderStatus === ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING) {
        const updated = await tx.parentOrder.update({
          where: { id: orderId },
          data: {
            parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
          },
          include: {
            customer: {
              select: { id: true, email: true, phone: true },
            },
            subOrders: {
              include: { orderItems: true },
            },
            payment: true,
          },
        });

        await createAuditLog({
          userId: customerId,
          action: "WHATSAPP_INITIATED",
          entityName: "ParentOrder",
          entityId: orderId,
          oldValues: { parentOrderStatus: order.parentOrderStatus },
          newValues: { parentOrderStatus: updated.parentOrderStatus },
          ipAddress,
          tx,
        });

        return formatParentOrder(updated);
      }

      // If already PAYMENT_PENDING or beyond, safely return existing state
      return formatParentOrder(order);
    });
  }

  /**
   * Forwards eligible pending sub-orders of a verified order to restaurants.
   * Admin-only operation. Enforces payment verification status before forward.
   */
  async forwardOrder(
    adminId: string,
    parentOrderId: string,
    ipAddress?: string
  ): Promise<ParentOrderResponse> {
    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Lock parent order
            const lockedParent: any = await tx.$queryRaw`
              SELECT id, parent_order_status, customer_id
              FROM parent_orders
              WHERE id = ${parentOrderId}::uuid
              FOR UPDATE
            `;

            if (!lockedParent || lockedParent.length === 0) {
              throw new NotFoundError("Order not found", "ORDER_NOT_FOUND");
            }

            const currentOrder = lockedParent[0];

            // 2. Verify payment status
            const payment = await tx.payment.findUnique({
              where: { parentOrderId },
            });

            if (
              !payment ||
              (payment.verificationStatus !== PaymentVerificationStatus.VERIFIED &&
                payment.verificationStatus !== PaymentVerificationStatus.OVERPAID)
            ) {
              throw new HttpError(
                422,
                "PAYMENT_NOT_VERIFIED",
                "Cannot forward order until payment has been verified or overpaid"
              );
            }

            // 3. Lock sub-orders in deterministic UUID order
            const lockedSubOrders: any = await tx.$queryRaw`
              SELECT id, sub_order_status
              FROM restaurant_sub_orders
              WHERE parent_order_id = ${parentOrderId}::uuid
              ORDER BY id ASC
              FOR UPDATE
            `;

            const pendingSubOrders = (lockedSubOrders || []).filter(
              (so: any) => so.sub_order_status === SubOrderStatus.PENDING_FORWARD
            );

            if (pendingSubOrders.length === 0) {
              // Idempotent: already forwarded or no pending sub-orders
              const existing = await tx.parentOrder.findUnique({
                where: { id: parentOrderId },
                include: {
                  customer: {
                    select: { id: true, email: true, phone: true },
                  },
                  subOrders: { include: { orderItems: true } },
                  payment: true,
                },
              });
              return formatParentOrder(existing);
            }

            // 4. Update each pending sub-order to FORWARDED_TO_RESTAURANT and audit
            for (const so of pendingSubOrders) {
              await tx.restaurantSubOrder.update({
                where: { id: so.id },
                data: { subOrderStatus: SubOrderStatus.FORWARDED_TO_RESTAURANT },
              });

              await createAuditLog({
                userId: adminId,
                action: "SUB_ORDER_FORWARDED",
                entityName: "RestaurantSubOrder",
                entityId: so.id,
                oldValues: { subOrderStatus: SubOrderStatus.PENDING_FORWARD },
                newValues: { subOrderStatus: SubOrderStatus.FORWARDED_TO_RESTAURANT },
                ipAddress,
                tx,
              });
            }

            // 5. Update parent order to IN_FULFILLMENT
            const updatedParent = await tx.parentOrder.update({
              where: { id: parentOrderId },
              data: { parentOrderStatus: ParentOrderStatus.IN_FULFILLMENT },
              include: {
                customer: {
                  select: { id: true, email: true, phone: true },
                },
                subOrders: { include: { orderItems: true } },
                payment: true,
              },
            });

            await createAuditLog({
              userId: adminId,
              action: "PARENT_ORDER_STATUS_UPDATED",
              entityName: "ParentOrder",
              entityId: parentOrderId,
              oldValues: { parentOrderStatus: currentOrder.parent_order_status },
              newValues: { parentOrderStatus: ParentOrderStatus.IN_FULFILLMENT },
              ipAddress,
              tx,
            });

            return formatParentOrder(updatedParent);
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
   * Transitions a restaurant sub-order according to V2.5 state rules.
   * Enforces role authorization, tenant scoping, lock ordering, refund creation, and parent derivation.
   */
  async updateSubOrderStatus(
    user: { id: string; role: UserRole; restaurantId?: string | null },
    subOrderId: string,
    nextStatus: SubOrderStatus,
    reason?: string | null,
    ipAddress?: string
  ): Promise<SubOrderResponse> {
    if (user.role === UserRole.CUSTOMER) {
      throw new ForbiddenError(
        "Access forbidden: customer role cannot update sub-order status",
        "FORBIDDEN"
      );
    }

    const MAX_RETRIES = 3;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        return await prisma.$transaction(
          async (tx) => {
            // 1. Fetch sub-order to identify parent and restaurant
            const subOrder = await tx.restaurantSubOrder.findUnique({
              where: { id: subOrderId },
              include: { orderItems: true },
            });

            if (!subOrder) {
              throw new NotFoundError("Sub-order not found", "SUB_ORDER_NOT_FOUND");
            }

            // 2. Tenant isolation check
            if (
              user.role === UserRole.RESTAURANT_OWNER ||
              user.role === UserRole.RESTAURANT_MANAGER
            ) {
              if (!user.restaurantId || user.restaurantId !== subOrder.restaurantId) {
                throw new ForbiddenError(
                  "Access forbidden: you do not have permission to access another restaurant's data",
                  "TENANT_ACCESS_DENIED"
                );
              }
            }

            // 3. Idempotent check
            if (subOrder.subOrderStatus === nextStatus) {
              return formatSubOrder(subOrder);
            }

            // 4. Validate transition against state machine rules
            validateSubOrderTransition(subOrder.subOrderStatus, nextStatus, user.role);

            // 5. Lock parent order first
            const lockedParent: any = await tx.$queryRaw`
              SELECT id, parent_order_status
              FROM parent_orders
              WHERE id = ${subOrder.parentOrderId}::uuid
              FOR UPDATE
            `;

            if (!lockedParent || lockedParent.length === 0) {
              throw new NotFoundError("Parent order not found", "ORDER_NOT_FOUND");
            }

            const currentParent = lockedParent[0];

            // 6. Lock all sub-orders for this parent in deterministic order
            await tx.$queryRaw`
              SELECT id, sub_order_status
              FROM restaurant_sub_orders
              WHERE parent_order_id = ${subOrder.parentOrderId}::uuid
              ORDER BY id ASC
              FOR UPDATE
            `;

            // 7. Check if refund request is required on REJECTED or CANCELLED
            if (
              nextStatus === SubOrderStatus.REJECTED ||
              nextStatus === SubOrderStatus.CANCELLED
            ) {
              const payment = await tx.payment.findUnique({
                where: { parentOrderId: subOrder.parentOrderId },
                include: {
                  transactions: {
                    where: { type: TransactionType.RECEIPT },
                    orderBy: { createdAt: "desc" },
                  },
                },
              });

              const isPaid =
                payment &&
                (payment.verificationStatus === PaymentVerificationStatus.VERIFIED ||
                  payment.verificationStatus === PaymentVerificationStatus.OVERPAID ||
                  payment.verificationStatus === PaymentVerificationStatus.PARTIALLY_PAID);

              if (isPaid) {
                const existingRefund = await tx.refundRequest.findFirst({
                  where: {
                    parentOrderId: subOrder.parentOrderId,
                    subOrderId: subOrder.id,
                    status: {
                      in: [
                        RefundRequestStatus.PENDING,
                        RefundRequestStatus.PROCESSING,
                        RefundRequestStatus.COMPLETED,
                      ],
                    },
                  },
                });

                if (!existingRefund) {
                  const refundMethod =
                    payment.transactions[0]?.paymentMethod ?? PaymentMethod.OTHER_MANUAL;
                  const refund = await tx.refundRequest.create({
                    data: {
                      paymentId: payment.id,
                      parentOrderId: subOrder.parentOrderId,
                      subOrderId: subOrder.id,
                      amount: subOrder.totalAmount,
                      reason: reason ? reason.trim() : `Sub-order ${nextStatus.toLowerCase()}`,
                      status: RefundRequestStatus.PENDING,
                      requestedBy: user.id,
                      refundMethod,
                    },
                  });

                  await createAuditLog({
                    userId: user.id,
                    action: "REFUND_REQUEST_CREATED",
                    entityName: "RefundRequest",
                    entityId: refund.id,
                    newValues: {
                      paymentId: payment.id,
                      parentOrderId: subOrder.parentOrderId,
                      subOrderId: subOrder.id,
                      amount: subOrder.totalAmount.toNumber(),
                      status: RefundRequestStatus.PENDING,
                    },
                    ipAddress,
                    tx,
                  });
                }
              }
            }

            // 8. Update sub-order status
            const updatedSubOrder = await tx.restaurantSubOrder.update({
              where: { id: subOrderId },
              data: { subOrderStatus: nextStatus },
              include: { orderItems: true },
            });

            await createAuditLog({
              userId: user.id,
              action: "SUB_ORDER_STATUS_UPDATED",
              entityName: "RestaurantSubOrder",
              entityId: subOrderId,
              oldValues: { subOrderStatus: subOrder.subOrderStatus },
              newValues: { subOrderStatus: nextStatus },
              ipAddress,
              tx,
            });

            // 9. Re-derive parent order status
            const allSiblingSubOrders = await tx.restaurantSubOrder.findMany({
              where: { parentOrderId: subOrder.parentOrderId },
            });

            const activeRefundRequestsCount = await tx.refundRequest.count({
              where: {
                parentOrderId: subOrder.parentOrderId,
                status: {
                  in: [RefundRequestStatus.PENDING, RefundRequestStatus.PROCESSING],
                },
              },
            });

            const currentPayment = await tx.payment.findUnique({
              where: { parentOrderId: subOrder.parentOrderId },
            });

            const derivedParentStatus = deriveParentOrderStatus(
              allSiblingSubOrders.map((s) => s.subOrderStatus),
              currentPayment?.verificationStatus ?? PaymentVerificationStatus.PENDING,
              activeRefundRequestsCount > 0,
              currentParent.parent_order_status
            );

            if (derivedParentStatus !== currentParent.parent_order_status) {
              await tx.parentOrder.update({
                where: { id: subOrder.parentOrderId },
                data: { parentOrderStatus: derivedParentStatus },
              });

              await createAuditLog({
                userId: user.id,
                action: "PARENT_ORDER_STATUS_UPDATED",
                entityName: "ParentOrder",
                entityId: subOrder.parentOrderId,
                oldValues: { parentOrderStatus: currentParent.parent_order_status },
                newValues: { parentOrderStatus: derivedParentStatus },
                ipAddress,
                tx,
              });
            }

            return formatSubOrder(updatedSubOrder);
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
   * Retrieves single sub-order with tenant scoping.
   */
  async getSubOrderById(
    user: { id: string; role: UserRole; restaurantId?: string | null },
    subOrderId: string
  ): Promise<SubOrderResponse> {
    if (user.role === UserRole.CUSTOMER) {
      throw new ForbiddenError(
        "Access forbidden: customer role cannot view restaurant sub-orders",
        "FORBIDDEN"
      );
    }

    const subOrder = await prisma.restaurantSubOrder.findUnique({
      where: { id: subOrderId },
      include: {
        orderItems: true,
        parentOrder: {
          select: {
            id: true,
            parentOrderStatus: true,
            deliveryAddressSnapshot: true,
          },
        },
      },
    });

    if (!subOrder) {
      throw new NotFoundError("Sub-order not found", "SUB_ORDER_NOT_FOUND");
    }

    if (
      user.role === UserRole.RESTAURANT_OWNER ||
      user.role === UserRole.RESTAURANT_MANAGER
    ) {
      if (!user.restaurantId || user.restaurantId !== subOrder.restaurantId) {
        throw new ForbiddenError(
          "Access forbidden: you do not have permission to access another restaurant's data",
          "TENANT_ACCESS_DENIED"
        );
      }
    }

    return formatSubOrder(subOrder);
  }

  /**
   * Lists sub-orders for an authenticated restaurant tenant with server-side pagination,
   * status filtering, and sorting. Guarantees cross-tenant isolation and avoids N+1 queries.
   */
  async listRestaurantSubOrders(
    user: { id: string; role: UserRole; restaurantId?: string | null },
    query: RestaurantSubOrdersQueryInput
  ): Promise<{
    subOrders: SubOrderResponse[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    if (user.role === UserRole.CUSTOMER) {
      throw new ForbiddenError(
        "Access forbidden: customer role cannot list restaurant sub-orders",
        "FORBIDDEN"
      );
    }

    if (user.role === UserRole.ADMIN) {
      throw new ForbiddenError(
        "Access forbidden: platform administrators must use admin order management endpoints",
        "FORBIDDEN"
      );
    }

    if (
      user.role !== UserRole.RESTAURANT_OWNER &&
      user.role !== UserRole.RESTAURANT_MANAGER
    ) {
      throw new ForbiddenError(
        "Access forbidden: insufficient role permissions",
        "FORBIDDEN"
      );
    }

    if (!user.restaurantId) {
      throw new ForbiddenError(
        "Access forbidden: user is not assigned to a restaurant tenant",
        "TENANT_NOT_ASSIGNED"
      );
    }

    const page = query.page && query.page > 0 ? query.page : 1;
    const limit = query.limit && query.limit > 0 ? Math.min(query.limit, 50) : 20;
    const sort = query.sort === "asc" ? "asc" : "desc";

    const whereClause: any = {
      restaurantId: user.restaurantId,
    };

    if (query.status) {
      whereClause.subOrderStatus = query.status;
    }

    const [subOrders, total] = await Promise.all([
      prisma.restaurantSubOrder.findMany({
        where: whereClause,
        include: {
          orderItems: true,
          parentOrder: {
            select: {
              id: true,
              parentOrderStatus: true,
              deliveryAddressSnapshot: true,
            },
          },
        },
        orderBy: {
          createdAt: sort,
        },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.restaurantSubOrder.count({
        where: whereClause,
      }),
    ]);

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    return {
      subOrders: subOrders.map(formatSubOrder),
      total,
      page,
      limit,
      totalPages,
    };
  }
}

export const orderService = new OrderService();

