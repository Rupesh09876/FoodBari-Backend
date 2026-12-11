export interface CreateCategoryDto {
  name: string;
  displayOrder?: number;
  isActive?: boolean;
}

export interface UpdateCategoryDto {
  name?: string;
  displayOrder?: number;
  isActive?: boolean;
}

export interface CategoryResponse {
  id: string;
  restaurantId: string;
  name: string;
  displayOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: {
    menuItems: number;
  };
}

