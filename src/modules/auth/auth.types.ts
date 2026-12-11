import type { UserRole } from "../../generated/prisma/enums.js";

export interface AccessTokenPayload {
  userId: string;
  email: string;
  role: UserRole;
  restaurantId: string | null;
  tokenVersion: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  phone: string;
  role: UserRole;
  restaurantId: string | null;
  tokenVersion: number;
  firstLoginMustChangePassword: boolean;
  isActive: boolean;
}

export interface RegisterCustomerDto {
  email: string;
  phone: string;
  password: string;
}

export interface LoginDto {
  identifier: string;
  password: string;
}

export interface AuthUserResponse {
  id: string;
  email: string;
  phone: string;
  name: string | null;
  role: UserRole;
  restaurantId: string | null;
  avatarUrl: string | null;
  firstLoginMustChangePassword: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  restaurant?: {
    id: string;
    name: string;
    slug: string;
    isActive: boolean;
  } | null;
}

export interface UpdateProfileDto {
  name?: string;
  phone?: string;
}

export interface AuthSessionResult {
  user: AuthUserResponse;
  accessToken: string;
  rawRefreshToken: string;
}

