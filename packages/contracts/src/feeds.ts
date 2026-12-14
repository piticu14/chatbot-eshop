import { z } from 'zod';
import { AvailabilitySchema, CanonicalProductSchema } from './catalog.ts';

/**
 * Configuration of a CSV product feed (filled in by the merchant in the dashboard, B-12).
 * `columns` maps canonical fields to the CSV header names.
 */
export const CsvFeedConfigSchema = z.strictObject({
  /** Czech Excel exports use ";" (default). */
  delimiter: z.string().length(1).default(';'),
  /** Text encoding, e.g. "windows-1250". Default UTF-8 (a BOM is detected). */
  encoding: z.string().min(1).optional(),
  columns: z.strictObject({
    externalId: z.string().min(1),
    name: z.string().min(1),
    url: z.string().min(1),
    price: z.string().min(1),
    groupId: z.string().min(1).optional(),
    sku: z.string().min(1).optional(),
    ean: z.string().min(1).optional(),
    description: z.string().min(1).optional(),
    imageUrl: z.string().min(1).optional(),
    originalPrice: z.string().min(1).optional(),
    /** Values like "skladem", "in_stock", "ano", or a number of days to dispatch (0 = in stock). */
    availability: z.string().min(1).optional(),
    brand: z.string().min(1).optional(),
    category: z.string().min(1).optional(),
  }),
  /** Separator inside the category column, e.g. "Sport > Běh > Boty". */
  categorySeparator: z.string().min(1).default('>'),
  /** Attribute name → CSV column, e.g. { "Velikost": "velikost" }. */
  attributes: z.record(z.string(), z.string()).default({}),
  /** Extra availability values (lower case) added to the built-in ones. */
  availabilityValues: z.record(z.string(), AvailabilitySchema).default({}),
  vatIncluded: z.boolean().default(true),
});
export type CsvFeedConfig = z.infer<typeof CsvFeedConfigSchema>;
export type CsvFeedConfigInput = z.input<typeof CsvFeedConfigSchema>;

/**
 * One line of our JSON feed (NDJSON: one product object per line, UTF-8). The shop sends canonical
 * fields; language, updatedAt and contentHash are added by us.
 */
export const JsonFeedProductSchema = CanonicalProductSchema.omit({
  language: true,
  updatedAt: true,
  contentHash: true,
});
export type JsonFeedProduct = z.infer<typeof JsonFeedProductSchema>;
