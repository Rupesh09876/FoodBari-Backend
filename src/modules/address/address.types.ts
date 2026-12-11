export interface CreateAddressDto {
  addressLine: string;
  landmark?: string | null;
  district: string;
  latitude: number;
  longitude: number;
  isDefault?: boolean;
}

export interface UpdateAddressDto {
  addressLine?: string;
  landmark?: string | null;
  district?: string;
  latitude?: number;
  longitude?: number;
  isDefault?: boolean;
}

export interface AddressResponse {
  id: string;
  customerId: string;
  addressLine: string;
  landmark: string | null;
  district: string;
  latitude: number;
  longitude: number;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

