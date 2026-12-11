import type { UserRole } from "../../generated/prisma/enums.js";

export interface CreateRestaurantDto {
  name: string;
  slug?: string;
  phone: string;
  email: string;
  district: string;
  addressLine: string;
  latitude: number;
  longitude: number;
  maxDeliveryRadiusKm?: number;
  deliveryEnabled?: boolean;
  deliveryCharge?: number;
  isActive?: boolean;
  password?: string;
}

export interface UpdateRestaurantDto {
  name?: string;
  phone?: string;
  email?: string;
  district?: string;
  addressLine?: string;
  latitude?: number;
  longitude?: number;
  maxDeliveryRadiusKm?: number;
  deliveryEnabled?: boolean;
  deliveryCharge?: number;
  isActive?: boolean;
}

export interface ProvisionStaffDto {
  email: string;
  phone: string;
  role: UserRole;
  password?: string;
  firstLoginMustChangePassword?: boolean;
}

export interface RestaurantResponse {
  id: string;
  name: string;
  slug: string;
  phone: string;
  email: string;
  district: string;
  addressLine: string;
  latitude: number;
  longitude: number;
  maxDeliveryRadiusKm: number;
  deliveryEnabled: boolean;
  deliveryCharge: number;
  isActive: boolean;
  logoUrl?: string | null;
  logoStorageId?: string | null;
  coverImageUrl?: string | null;
  coverImageStorageId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: {
    users?: number;
    categories?: number;
    menuItems?: number;
  };
}

export interface StaffResponse {
  id: string;
  email: string;
  phone: string;
  role: UserRole;
  restaurantId: string | null;
  firstLoginMustChangePassword: boolean;
  isActive: boolean;
  logoUrl?: string | null;
  logoStorageId?: string | null;
  coverImageUrl?: string | null;
  coverImageStorageId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

