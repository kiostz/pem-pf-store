// Validates the bodies of the step, delete and settings saves where they enter: strict shape, no surprises reach the database.

import type { OrderDelete, PricesChange, SettingsChange, StepChange } from './admin-types' // The shapes.
import { CURRENCIES } from '../../../src/shared/format/currencies.ts' // The currency list.
import { ORDER_STEPS, parseOrderNumber } from './order-query' // The step list and the number check.
import { MAX_PRICE_CENTS } from './validate-changes' // The price limit.

/**
 * Tells whether a value is a plain object whose keys are exactly the given ones.
 * @param value Anything.
 * @param keys The only keys, all required.
 * @return True for a matching object.
 */
export function hasExactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false // Plain objects only.
  const actual = Object.keys(value) // The keys it has.
  return actual.length === keys.length && keys.every((key) => actual.includes(key)) // No extra, none missing.
}

/**
 * Parses the body of `POST /api/orders/step`.
 * @param body The parsed JSON.
 * @return The change, or null when invalid.
 */
export function parseStepChange(body: unknown): StepChange | null {
  if (!hasExactKeys(body, ['number', 'from', 'to', 'restock'])) return null // Exact shape.
  const number = parseOrderNumber(body.number) // Checked and upper-cased.
  const from = ORDER_STEPS.find((step) => step === body.from) // Exact match.
  const to = ORDER_STEPS.find((step) => step === body.to) // Exact match.
  if (number === null || from === undefined || to === undefined || typeof body.restock !== 'boolean') return null // Each field checked.
  if (from === 'cancelled' || to === from) return null // Cancelled is final; a no-op is refused.
  if (body.restock && to !== 'cancelled') return null // Only a cancel puts stock back.
  return { number, from, to, restock: body.restock } // All checked.
}

/**
 * Parses the body of `POST /api/orders/delete`.
 * @param body The parsed JSON.
 * @return The delete, or null when invalid.
 */
export function parseOrderDelete(body: unknown): OrderDelete | null {
  if (!hasExactKeys(body, ['number', 'step'])) return null // Exact shape.
  const number = parseOrderNumber(body.number) // Checked and upper-cased.
  if (number === null || (body.step !== 'handed_out' && body.step !== 'cancelled')) return null // A New or Paid order is still owed: it is cancelled first.
  return { number, step: body.step } // Both checked.
}

/**
 * Parses the body of `POST /api/settings`.
 * @param body The parsed JSON.
 * @return The change, or null when invalid.
 */
export function parseSettingsChange(body: unknown): SettingsChange | null {
  if (!hasExactKeys(body, ['orderEmailOn'])) return null // Exact shape.
  const pair = body.orderEmailOn // The switch.
  if (!hasExactKeys(pair, ['from', 'to']) || typeof pair.from !== 'boolean' || typeof pair.to !== 'boolean') return null // Two booleans.
  return pair.from === pair.to ? null : { orderEmailOn: { from: pair.from, to: pair.to } } // A no-op is refused.
}

/**
 * Parses the body of `POST /api/settings/prices`.
 * @param body The parsed JSON.
 * @return The change, or null when invalid.
 */
export function parsePricesChange(body: unknown): PricesChange | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null // A plain object.
  const keys = Object.keys(body) // The keys it has.
  if (keys.length === 0 || keys.some((key) => key !== 'currency' && key !== 'defaultPriceCents')) return null // At least one, and no extra.
  const { currency, defaultPriceCents } = body as Record<string, unknown> // The two optional pairs.
  const change: PricesChange = {} // Built field by field.
  if (currency !== undefined) { // The currency pair.
    if (!hasExactKeys(currency, ['from', 'to']) || typeof currency.from !== 'string' || !CURRENCIES.some((code) => code === currency.to) || currency.from === currency.to) return null // From is only compared; to must be listed; a no-op is refused.
    change.currency = { from: currency.from, to: currency.to as string } // Checked.
  }
  if (defaultPriceCents !== undefined) { // The price pair.
    const pair = defaultPriceCents // The pair.
    if (!hasExactKeys(pair, ['from', 'to']) || !Number.isInteger(pair.from) || !Number.isInteger(pair.to) || pair.from === pair.to) return null // Two integers; a no-op is refused.
    if ((pair.to as number) < 0 || (pair.to as number) > MAX_PRICE_CENTS) return null // The new value is capped.
    change.defaultPriceCents = { from: pair.from as number, to: pair.to as number } // Checked.
  }
  return change // Checked.
}
