import assert from 'node:assert';
import { generateWhatsAppCoordinationUrl } from '../src/utils/whatsapp';

console.log('--- Starting WhatsApp Order Receipt Format Tests ---');

const sampleDetails = {
  orderId: 'a1b2c3d4-e5f6-7a8b-9c0d-e1f2a3b4c5d6',
  orderReference: '#FB-A1B2C3D4',
  totalAmount: 1250,
  subtotalAmount: 1100,
  deliveryChargeTotal: 150,
  discountAmount: 0,
  createdAt: new Date('2026-11-05T12:00:00Z'),
  customerName: 'Pragyan Niraula',
  customerPhone: '+9779804077492',
  deliveryLocation: 'New Baneshwor, Kathmandu',
  subOrders: [
    {
      restaurantName: 'Webnep Kitchen',
      subtotal: 650,
      deliveryFee: 100,
      items: [
        { name: 'Buffalo Wings', quantity: 2, unitPrice: 250, lineTotal: 500 },
        { name: 'Fresh Mint Lemonade', quantity: 1, unitPrice: 150, lineTotal: 150 },
      ],
    },
    {
      restaurantName: 'Himalayan Momo Corner',
      subtotal: 450,
      deliveryFee: 50,
      items: [
        { name: 'Steam Chicken Momo', quantity: 2, unitPrice: 200, lineTotal: 400 },
        { name: 'Extra Achar', quantity: 1, unitPrice: 50, lineTotal: 50 },
      ],
    },
  ],
  paymentStatus: 'PENDING_VERIFICATION',
};

const whatsappUrl = generateWhatsAppCoordinationUrl(sampleDetails);
assert(whatsappUrl.startsWith('https://wa.me/'), 'URL must target https://wa.me/');

const parsedUrl = new URL(whatsappUrl);
const messageText = decodeURIComponent(parsedUrl.searchParams.get('text') || '');

// Verification assertions
assert(messageText.includes('FOODBARI — ORDER RECEIPT'), 'Must include FoodBari receipt header');
assert(messageText.includes('🍽️'), 'Must include plate emoji in receipt header');
assert(messageText.includes('🧾'), 'Must include receipt emoji in receipt header');
assert(messageText.includes('#FB-A1B2C3D4'), 'Must include formatted order reference');
assert(messageText.includes('📋'), 'Must include clipboard emoji for Order Reference');
assert(messageText.includes('🆔'), 'Must include ID emoji for Order ID');
assert(messageText.includes('📅'), 'Must include calendar emoji for Order Date');
assert(messageText.includes('Pragyan Niraula'), 'Must include Customer Name');
assert(messageText.includes('👤'), 'Must include customer icon for Name');
assert(messageText.includes('+9779804077492'), 'Must include Customer Phone');
assert(messageText.includes('📞'), 'Must include phone icon for Phone');
assert(messageText.includes('New Baneshwor, Kathmandu'), 'Must include Delivery Location');
assert(messageText.includes('📍'), 'Must include pin icon for Delivery Location');
assert(messageText.includes('Webnep Kitchen'), 'Must include Restaurant 1');
assert(messageText.includes('Himalayan Momo Corner'), 'Must include Restaurant 2');
assert(messageText.includes('🏪'), 'Must include storefront icon for Restaurant');
assert(messageText.includes('Buffalo Wings'), 'Must include Item 1');
assert(messageText.includes('🍗'), 'Must include meat/chicken emoji for Buffalo Wings');
assert(messageText.includes('🥟'), 'Must include dumpling/momo emoji for Momo');
assert(messageText.includes('🥤'), 'Must include beverage icon for Lemonade');
assert(messageText.includes('Food Subtotal: Rs. 1100.00'), 'Must format Subtotal');
assert(messageText.includes('🍲'), 'Must include food icon for Subtotal');
assert(messageText.includes('Delivery Charges: Rs. 150.00'), 'Must format Delivery Charges');
assert(messageText.includes('🛵'), 'Must include scooter icon for Delivery Charges');
assert(messageText.includes('GRAND TOTAL: Rs. 1250.00'), 'Must format Grand Total');
assert(messageText.includes('⭐'), 'Must include star icon for Grand Total');
assert(messageText.includes('PENDING_VERIFICATION'), 'Must format Payment Status');
assert(messageText.includes('💳'), 'Must include card icon for Payment');
assert(messageText.includes('⏳'), 'Must include hourglass icon for Payment Status');
assert(messageText.includes('📲'), 'Must include mobile icon for Next Step');
assert(messageText.includes('🙏'), 'Must include thank you emoji');
assert(messageText.includes('❤️'), 'Must include heart emoji');

console.log('✔ All WhatsApp order receipt assertions passed successfully!\n');
