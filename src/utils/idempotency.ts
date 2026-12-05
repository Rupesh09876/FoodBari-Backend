import crypto from "node:crypto";

export interface CanonicalCartItem {
  menu_item_id: string;
  quantity: number;
}

export interface CanonicalAddressInput {
  address_id: string;
  district: string;
  latitude: number | string;
  longitude: number | string;
}

/**
 * Computes the canonical SHA-256 request fingerprint for checkout idempotency.
 * Ensures:
 * 1. Items are sorted deterministically by menu_item_id ascending.
 * 2. Text fields (district, notes) are trimmed and NFC unicode-normalized.
 * 3. Coordinates are formatted to 6 fixed decimal places.
 * 4. Generates a 64-character lowercase hexadecimal SHA-256 digest.
 */
export function computeCanonicalCheckoutFingerprint(
  address: CanonicalAddressInput,
  items: CanonicalCartItem[],
  customerNotes?: string | null
): string {
  // Sort items deterministically by menu_item_id ascending
  const sortedItems = [...items]
    .sort((a, b) => a.menu_item_id.localeCompare(b.menu_item_id))
    .map((item) => ({
      menu_item_id: item.menu_item_id,
      quantity: item.quantity,
    }));

  const canonicalPayload = JSON.stringify({
    address_id: address.address_id,
    district: address.district.trim().toLowerCase().normalize("NFC"),
    latitude: Number(address.latitude).toFixed(6),
    longitude: Number(address.longitude).toFixed(6),
    items: sortedItems,
    customer_notes: (customerNotes || "").trim().normalize("NFC"),
  });

  return crypto.createHash("sha256").update(canonicalPayload).digest("hex");
}

/**
 * Derives the input string used for PostgreSQL transaction-scoped advisory locking.
 */
export function getCheckoutAdvisoryLockKey(customerId: string, idempotencyKey: string): string {
  return `checkout:${customerId}:${idempotencyKey}`;
}

