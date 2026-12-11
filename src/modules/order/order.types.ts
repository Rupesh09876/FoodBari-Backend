import type {
  ParentOrderStatus,
  SubOrderStatus,
  PaymentVerificationStatus,
} from "../../generated/prisma/enums.js";

export interface CheckoutItemDto {
  menu_item_id: string;
  quantity: number;
  options?: string[];
}

export interface CheckoutDto {
  address_id: string;
  items: CheckoutItemDto[];
  customer_notes?: string | null;
}

export interface DeliveryAddressSnapshot {
  address_id: string;
  address_line: string;
  landmark: string | null;
  district: string;
  latitude: number;
  longitude: number;
  customer_notes: string | null;
  snapshot_created_at: string;
}

export interface OrderItemResponse {
  id: string;
  menuItemId: string;
  itemNameSnapshot: string;
  unitPriceSnapshot: number;
  quantity: number;
  totalPrice: number;
}

export interface SubOrderResponse {
  id: string;
  parentOrderId?: string;
  restaurantId: string;
  restaurantNameSnapshot: string;
  subOrderStatus: SubOrderStatus;
  subtotalAmount: number;
  deliveryCharge: number;
  totalAmount: number;
  createdAt: Date;
  updatedAt?: Date;
  items?: OrderItemResponse[];
  parentOrderStatus?: ParentOrderStatus;
  customerNotes?: string | null;
  deliveryAddress?: {
    addressLine: string;
    landmark: string | null;
    district: string;
  } | null;
}

export interface RestaurantSubOrdersQueryInput {
  page: number;
  limit: number;
  status?: SubOrderStatus;
  sort?: "asc" | "desc";
}

export interface ParentOrderResponse {
  id: string;
  customerId: string;
  parentOrderStatus: ParentOrderStatus;
  totalAmount: number;
  deliveryAddressSnapshot: DeliveryAddressSnapshot;
  createdAt: Date;
  updatedAt: Date;
  subOrders: SubOrderResponse[];
  payment?: {
    id: string;
    baseExpectedAmount: number;
    verificationStatus: PaymentVerificationStatus;
  } | null;
  whatsappUrl?: string;
}

