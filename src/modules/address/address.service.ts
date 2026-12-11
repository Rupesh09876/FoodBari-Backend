import { prisma } from "../../config/database.js";
import { NotFoundError } from "../../utils/errors.js";
import type {
  CreateAddressDto,
  UpdateAddressDto,
  AddressResponse,
} from "./address.types.js";

function formatAddress(addr: {
  id: string;
  customerId: string;
  addressLine: string;
  landmark: string | null;
  district: string;
  latitude: any;
  longitude: any;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}): AddressResponse {
  return {
    id: addr.id,
    customerId: addr.customerId,
    addressLine: addr.addressLine,
    landmark: addr.landmark,
    district: addr.district,
    latitude: Number(addr.latitude),
    longitude: Number(addr.longitude),
    isDefault: addr.isDefault,
    createdAt: addr.createdAt,
    updatedAt: addr.updatedAt,
  };
}

export class AddressService {
  /**
   * Creates a new delivery address for the authenticated customer.
   */
  async createAddress(
    customerId: string,
    dto: CreateAddressDto
  ): Promise<AddressResponse> {
    const isDefault = dto.isDefault ?? false;

    if (isDefault) {
      const created = await prisma.$transaction(async (tx) => {
        // Clear previous default address for this customer
        await tx.customerAddress.updateMany({
          where: { customerId },
          data: { isDefault: false },
        });

        return tx.customerAddress.create({
          data: {
            customerId,
            addressLine: dto.addressLine.trim(),
            landmark: dto.landmark ? dto.landmark.trim() : null,
            district: dto.district.trim(),
            latitude: dto.latitude,
            longitude: dto.longitude,
            isDefault: true,
          },
        });
      });

      return formatAddress(created);
    }

    const created = await prisma.customerAddress.create({
      data: {
        customerId,
        addressLine: dto.addressLine.trim(),
        landmark: dto.landmark ? dto.landmark.trim() : null,
        district: dto.district.trim(),
        latitude: dto.latitude,
        longitude: dto.longitude,
        isDefault: false,
      },
    });

    return formatAddress(created);
  }

  /**
   * Retrieves all delivery addresses belonging to the authenticated customer.
   * Primary (default) address is sorted first, followed by newest created.
   */
  async getAddresses(customerId: string): Promise<AddressResponse[]> {
    const addresses = await prisma.customerAddress.findMany({
      where: { customerId },
      orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
    });

    return addresses.map(formatAddress);
  }

  /**
   * Updates an address strictly owned by the authenticated customer.
   */
  async updateAddress(
    customerId: string,
    addressId: string,
    dto: UpdateAddressDto
  ): Promise<AddressResponse> {
    // 1. Verify existence and ownership strictly at the database query level
    const existing = await prisma.customerAddress.findFirst({
      where: {
        id: addressId,
        customerId,
      },
    });

    if (!existing) {
      throw new NotFoundError("Address not found", "ADDRESS_NOT_FOUND");
    }

    const updateData: any = {
      ...(dto.addressLine !== undefined
        ? { addressLine: dto.addressLine.trim() }
        : {}),
      ...(dto.landmark !== undefined
        ? { landmark: dto.landmark ? dto.landmark.trim() : null }
        : {}),
      ...(dto.district !== undefined ? { district: dto.district.trim() } : {}),
      ...(dto.latitude !== undefined ? { latitude: dto.latitude } : {}),
      ...(dto.longitude !== undefined ? { longitude: dto.longitude } : {}),
    };

    if (dto.isDefault === true) {
      const updated = await prisma.$transaction(async (tx) => {
        // Clear default status on all other addresses owned by this customer
        await tx.customerAddress.updateMany({
          where: {
            customerId,
            id: { not: addressId },
          },
          data: { isDefault: false },
        });

        return tx.customerAddress.update({
          where: { id: addressId },
          data: {
            ...updateData,
            isDefault: true,
          },
        });
      });

      return formatAddress(updated);
    }

    if (dto.isDefault === false) {
      updateData.isDefault = false;
    }

    const updated = await prisma.customerAddress.update({
      where: { id: addressId },
      data: updateData,
    });

    return formatAddress(updated);
  }

  /**
   * Deletes an address strictly owned by the authenticated customer.
   */
  async deleteAddress(customerId: string, addressId: string): Promise<void> {
    // Verify existence and customer ownership
    const existing = await prisma.customerAddress.findFirst({
      where: {
        id: addressId,
        customerId,
      },
    });

    if (!existing) {
      throw new NotFoundError("Address not found", "ADDRESS_NOT_FOUND");
    }

    await prisma.customerAddress.delete({
      where: { id: addressId },
    });
  }
}

export const addressService = new AddressService();

