import { env } from "../config/env.js";

export interface WhatsAppItemDetail {
  name: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
}

export interface WhatsAppSubOrderDetail {
  restaurantName: string;
  subtotalAmount?: number;
  deliveryCharge?: number;
  items?: WhatsAppItemDetail[];
}

export interface WhatsAppOrderDetails {
  orderId: string;
  orderReference?: string;
  createdAt: Date;
  customerName?: string;
  customerPhone?: string;
  deliveryLocation?: string;
  subOrders: WhatsAppSubOrderDetail[];
  subtotalAmount?: number;
  deliveryChargeTotal?: number;
  discountAmount?: number;
  totalAmount: string | number;
  paymentMethod?: string;
  paymentStatus?: string;
}

/**
 * Helper to select an appropriate food emoji based on item name.
 */
function getFoodEmoji(name: string): string {
  const lower = (name || "").toLowerCase();
  if (lower.includes("burger")) return "🍔";
  if (lower.includes("pizza")) return "🍕";
  if (lower.includes("momo") || lower.includes("dumpling")) return "🥟";
  if (lower.includes("chowmein") || lower.includes("noodle") || lower.includes("pasta") || lower.includes("spaghetti")) return "🍜";
  if (lower.includes("biryani") || lower.includes("rice")) return "🍚";
  if (lower.includes("chicken") || lower.includes("wing") || lower.includes("meat") || lower.includes("roast") || lower.includes("buff") || lower.includes("pork") || lower.includes("mutton") || lower.includes("tikka")) return "🍗";
  if (lower.includes("sandwich") || lower.includes("roll") || lower.includes("wrap") || lower.includes("taco") || lower.includes("hotdog")) return "🥪";
  if (lower.includes("salad") || lower.includes("veg") || lower.includes("paneer")) return "🥗";
  if (lower.includes("soup") || lower.includes("curry") || lower.includes("dal")) return "🍲";
  if (lower.includes("coffee") || lower.includes("tea") || lower.includes("shake") || lower.includes("juice") || lower.includes("drink") || lower.includes("coke") || lower.includes("lassi") || lower.includes("beverage") || lower.includes("lemonade") || lower.includes("soda") || lower.includes("mojito") || lower.includes("water")) return "🥤";
  if (lower.includes("cake") || lower.includes("dessert") || lower.includes("ice cream") || lower.includes("sweet") || lower.includes("pastry")) return "🍰";
  if (lower.includes("fries") || lower.includes("snack") || lower.includes("chips")) return "🍟";
  return "🍽️";
}

/**
 * Generates an authoritative, professional FoodBari WhatsApp order receipt URL.
 * Securely generated on the backend with authenticated customer order data.
 */
export function generateWhatsAppCoordinationUrl(order: WhatsAppOrderDetails): string {
  const cleanPhone = (env.WHATSAPP_ADMIN_PHONE || "").replace(/[^0-9]/g, "");
  const orderRef = order.orderReference || `#FB-${order.orderId.slice(0, 8).toUpperCase()}`;

  const dateObj = new Date(order.createdAt);
  const dateStr = !isNaN(dateObj.getTime())
    ? dateObj.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
    : new Date().toISOString().split("T")[0];

  const custName = order.customerName?.trim() || "Valued Customer";
  const custPhone = order.customerPhone?.trim() || "Not provided";
  const deliveryLoc = order.deliveryLocation?.trim() || "Standard Delivery Address";

  // Build Restaurant-wise items breakdown
  const restaurantSections = (order.subOrders || []).map((so, rIdx) => {
    const itemsLines = (so.items || []).map((it, idx) => {
      const uPrice = it.unitPrice !== undefined ? `Rs. ${Number(it.unitPrice).toLocaleString()}` : "";
      const tPrice = it.totalPrice !== undefined
        ? `Rs. ${Number(it.totalPrice).toLocaleString()}`
        : (it.unitPrice !== undefined ? `Rs. ${(Number(it.unitPrice) * it.quantity).toLocaleString()}` : "");

      const emoji = getFoodEmoji(it.name);
      const priceInfo = uPrice ? `\n      🔢 *Qty:* ${it.quantity} × ${uPrice} = *${tPrice || uPrice}*` : `\n      🔢 *Qty:* ${it.quantity}`;

      return `   ${emoji} *${idx + 1}. ${it.name}*${priceInfo}`;
    }).join("\n\n");

    const rSubtotal = so.subtotalAmount !== undefined ? ` (Subtotal: Rs. ${Number(so.subtotalAmount).toLocaleString()})` : "";
    return `🏪 *Restaurant ${rIdx + 1}: ${so.restaurantName}*${rSubtotal}\n${itemsLines || "   ▫️ No items listed"}`;
  }).join("\n\n────────────────────\n\n");

  // Financial summary
  const subtotal = order.subtotalAmount !== undefined
    ? Number(order.subtotalAmount)
    : (order.subOrders || []).reduce((acc, so) => acc + (so.subtotalAmount || 0), 0);

  const deliveryCharge = order.deliveryChargeTotal !== undefined
    ? Number(order.deliveryChargeTotal)
    : (order.subOrders || []).reduce((acc, so) => acc + (so.deliveryCharge || 0), 0);

  const discount = Number(order.discountAmount || 0);
  const grandTotal = Number(order.totalAmount);
  const pMethod = order.paymentMethod || "Manual Digital Payment (eSewa / Khalti / Bank)";
  const pStatus = order.paymentStatus || "Pending Verification";

  const messageLines = [
    `🍽️ *FOODBARI — ORDER RECEIPT* 🧾`,
    `━━━━━━━━━━━━━━━━━━━━`,
    ``,
    `📋 *Order Reference:* *${orderRef}*`,
    `🆔 *Order ID:* ${order.orderId}`,
    `📅 *Order Date:* ${dateStr}`,
    ``,
    `👤 *CUSTOMER DETAILS*`,
    ` • 👤 *Name:* ${custName}`,
    ` • 📞 *Phone:* ${custPhone}`,
    ` • 📍 *Delivery Location:* ${deliveryLoc}`,
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    `🛒 *ORDER DETAILS*`,
    ``,
    restaurantSections,
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    `💰 *BILL SUMMARY*`,
    ``,
    ` • 🍲 *Food Subtotal: Rs. ${subtotal.toFixed(2)}*`,
    ` • 🛵 *Delivery Charges: Rs. ${deliveryCharge.toFixed(2)}*`,
    ...(discount > 0 ? [` • 🏷️ *Discount: -Rs. ${discount.toFixed(2)}*`] : []),
    ``,
    `⭐ *GRAND TOTAL: Rs. ${grandTotal.toFixed(2)}*`,
    ``,
    `━━━━━━━━━━━━━━━━━━━━`,
    `💳 *PAYMENT INFO*`,
    ` • 💳 *Payment Method:* ${pMethod}`,
    ` • ⏳ *Payment Status:* ${pStatus}`,
    ``,
    `📲 *Next Step:*`,
    `Please reply with your payment screenshot (eSewa / Khalti / Mobile Banking slip) so we can verify and send your order to the kitchen.`,
    ``,
    `🙏 *Thank you for ordering with FoodBari!* ❤️`,
  ];

  const text = messageLines.join("\n");
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
}
