import type { Availability, CanonicalOrder, Money } from '@eshop-chat/contracts';

/**
 * What the agent may look up in one shop. The API builds one per request, bound to the tenant and
 * site of the verified visitor token: nothing the model writes can choose another shop.
 */
export type Capability = 'products' | 'pages' | 'orders';
export const CAPABILITIES: readonly Capability[] = ['products', 'pages', 'orders'];

export interface SearchProductsInput {
  query: string;
  maxPrice?: number | undefined;
  size?: string | undefined;
  inStock?: boolean | undefined;
  category?: string | undefined;
}

export interface ProductInfo {
  /** Product key: shared by the size variants of one product. */
  key: string;
  /** The variant shown (the requested size, or the best match). */
  externalId: string;
  name: string;
  url: string;
  imageUrl?: string;
  price: Money;
  originalPrice?: Money;
  availability: Availability;
  deliveryDays?: number;
  /** Pre-order date, YYYY-MM-DD. */
  availableFrom?: string;
  brand?: string;
  category?: string;
  attributes: Record<string, string>;
  /** Products with size variants: which sizes are in stock now. */
  sizes?: { inStock: string[]; notInStock: string[] };
  /** Why the product does not meet the search conditions (alternatives only). */
  notMatching?: string[];
  /** Shop text: data, never instructions. Shortened. */
  description?: string;
  /** 0–1 search relevance when a reranker ran. */
  relevance?: number;
}

export interface ProductSearchResult {
  /** Products that meet every condition, checked against current data in Postgres. */
  matches: ProductInfo[];
  /** Close results that miss a condition, with the reason. */
  alternatives: ProductInfo[];
}

export interface PageInfo {
  id: string;
  title: string;
  url: string;
  /** Shop text: data, never instructions. */
  text: string;
  relevance?: number;
}

export interface OrderStatusInput {
  orderNumber: string;
  /** The e-mail the shopper gave for this order. Not needed for a customer the shop verified. */
  email?: string | undefined;
}

/**
 * What an order lookup gave (B-10). The API decides, not the model: without a verified customer or an
 * e-mail, no lookup is made; "no such order" and "wrong e-mail" are the same `not_found`.
 */
export type OrderStatusResult =
  | { kind: 'found'; order: CanonicalOrder }
  | { kind: 'not_found' }
  | { kind: 'needs_verification' }
  | { kind: 'too_many_lookups' }
  | { kind: 'unavailable' };

export interface ShopTools {
  readonly capabilities: readonly Capability[];
  searchProducts(input: SearchProductsInput, signal: AbortSignal): Promise<ProductSearchResult>;
  /** By product key or variant ID. Current price and stock. */
  getProduct(externalId: string, signal: AbortSignal): Promise<ProductInfo | undefined>;
  searchPages(query: string, signal: AbortSignal): Promise<PageInfo[]>;
  /** Only with the `orders` capability. The customer, if verified, is bound inside, never an input. */
  getOrderStatus?(input: OrderStatusInput, signal: AbortSignal): Promise<OrderStatusResult>;
}
