export interface CreateMenuItemDto {
  categoryId: string;
  name: string;
  description?: string;
  price: number;
  isAvailable?: boolean;
  imageUrl?: string | null;
  imageStorageId?: string | null;
}

export interface UpdateMenuItemDto {
  categoryId?: string;
  name?: string;
  description?: string | null;
  price?: number;
  isAvailable?: boolean;
  imageUrl?: string | null;
  imageStorageId?: string | null;
}

export interface MenuItemResponse {
  id: string;
  restaurantId: string;
  categoryId: string;
  name: string;
  description: string | null;
  price: number;
  isAvailable: boolean;
  imageUrl?: string | null;
  imageStorageId?: string | null;
  createdAt: Date;
  updatedAt: Date;
  category?: {
    id: string;
    name: string;
    displayOrder: number;
  };
}

