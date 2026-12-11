import { prisma } from "../../config/database.js";
import { NotFoundError } from "../../utils/errors.js";

export class PublicRestaurantService {
  async getPublicRestaurants(query: {
    page: number;
    limit: number;
    search?: string;
    district?: string;
  }) {
    const skip = (query.page - 1) * query.limit;
    const where: any = {
      isActive: true, // Strictly filter out inactive restaurants from public catalog
    };

    if (query.district) {
      where.district = { contains: query.district, mode: "insensitive" };
    }

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: "insensitive" } },
        { district: { contains: query.search, mode: "insensitive" } },
        { addressLine: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.restaurant.count({ where }),
      prisma.restaurant.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: { name: "asc" },
        select: {
          id: true,
          name: true,
          slug: true,
          phone: true,
          email: true,
          district: true,
          addressLine: true,
          latitude: true,
          longitude: true,
          maxDeliveryRadiusKm: true,
          deliveryEnabled: true,
          deliveryCharge: true,
          logoUrl: true,
          coverImageUrl: true,
          createdAt: true,
        },
      }),
    ]);

    const formatted = rows.map((r) => ({
      ...r,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      maxDeliveryRadiusKm: Number(r.maxDeliveryRadiusKm),
      deliveryCharge: Number(r.deliveryCharge),
      logoUrl: r.logoUrl ?? null,
      coverImageUrl: r.coverImageUrl ?? null,
      image: r.coverImageUrl || r.logoUrl || null,
      coverImage: r.coverImageUrl || null,
    }));

    return {
      restaurants: formatted,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
    };
  }

  async getPublicRestaurantBySlug(slug: string) {
    const restaurant = await prisma.restaurant.findFirst({
      where: {
        slug: slug.toLowerCase().trim(),
        isActive: true, // Inactive restaurants are inaccessible publicly
      },
      select: {
        id: true,
        name: true,
        slug: true,
        phone: true,
        email: true,
        district: true,
        addressLine: true,
        latitude: true,
        longitude: true,
        maxDeliveryRadiusKm: true,
        deliveryEnabled: true,
        deliveryCharge: true,
        logoUrl: true,
        coverImageUrl: true,
        createdAt: true,
      },
    });

    if (!restaurant) {
      throw new NotFoundError(
        `Restaurant '${slug}' not found or is currently inactive`,
        "RESTAURANT_NOT_FOUND"
      );
    }

    return {
      ...restaurant,
      latitude: Number(restaurant.latitude),
      longitude: Number(restaurant.longitude),
      maxDeliveryRadiusKm: Number(restaurant.maxDeliveryRadiusKm),
      deliveryCharge: Number(restaurant.deliveryCharge),
      logoUrl: restaurant.logoUrl ?? null,
      coverImageUrl: restaurant.coverImageUrl ?? null,
      image: restaurant.coverImageUrl || restaurant.logoUrl || null,
      coverImage: restaurant.coverImageUrl || null,
    };
  }

  async getPublicRestaurantCategories(slug: string) {
    const restaurant = await this.getPublicRestaurantBySlug(slug);

    const categories = await prisma.category.findMany({
      where: {
        restaurantId: restaurant.id,
        isActive: true, // Only active categories are surfaced publicly
      },
      orderBy: { displayOrder: "asc" },
      select: {
        id: true,
        name: true,
        displayOrder: true,
      },
    });

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
      },
      categories,
    };
  }

  async getPublicRestaurantMenuItems(
    slug: string,
    query: { categoryId?: string; search?: string }
  ) {
    const restaurant = await this.getPublicRestaurantBySlug(slug);

    const where: any = {
      restaurantId: restaurant.id,
      isAvailable: true, // Strictly filter out unavailable menu items
      category: {
        isActive: true, // Exclude menu items belonging to inactive categories
      },
    };

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query.search) {
      where.name = { contains: query.search, mode: "insensitive" };
    }

    const items = await prisma.menuItem.findMany({
      where,
      orderBy: { name: "asc" },
      select: {
        id: true,
        categoryId: true,
        name: true,
        description: true,
        price: true,
        isAvailable: true,
        imageUrl: true,
        category: {
          select: {
            id: true,
            name: true,
            displayOrder: true,
          },
        },
      },
    });

    const formatted = items.map((i) => ({
      ...i,
      price: Number(i.price),
      imageUrl: i.imageUrl ?? null,
      image: i.imageUrl ?? null,
    }));

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
      },
      menuItems: formatted,
    };
  }
}

export const publicRestaurantService = new PublicRestaurantService();

