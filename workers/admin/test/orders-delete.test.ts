// Tests POST /api/orders/delete: which orders can go, that the step check holds against other admins' writes, and that stock and logs are left alone.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:workers'
import { saveOrder } from '../../api/src/save-order'
import { BUYER, fullRowOf, insertItems, postTo, rowOf, seedItems, seedOrders, stepOf } from './helpers'

const A = 'PF-20261105-AAAA' // First seeded order.
const B = 'PF-20261105-BBBB' // Second seeded order.
const C = 'PF-20261105-CCCC' // Third seeded order.
const EDITED = '2026-11-03T00:00:00.000Z' // The item's modified_at.

beforeEach(async () => {
  await seedItems([]) // Empty shop.
  await insertItems([{ id: 'knot-tying', name: 'Knot Tying', stock: 3, modifiedAt: EDITED }, { id: 'camping', name: 'Camping', status: 'hidden', stock: 7, modifiedAt: EDITED }]) // One Active and one Hidden item.
  await seedOrders([]) // No orders.
})

afterEach(() => vi.restoreAllMocks()) // Spies off.

/**
 * Sends a delete.
 * @param body The JSON body.
 * @param db A stand-in database; the real one when omitted.
 * @return The response.
 */
const remove = (body: unknown, db?: D1Database) => postTo('/api/orders/delete', body, {}, db === undefined ? {} : { env: { DB: db } })

/**
 * Reads the numbers of every stored order.
 * @return The numbers, A to Z.
 */
const orderNumbers = async () => (await env.DB.prepare('SELECT number FROM orders ORDER BY number').all<{ number: string }>()).results.map((row) => row.number) // One column.

/**
 * Reads every stored order line.
 * @return Each line's order row id and item, in that order.
 */
const storedLines = async () => (await env.DB.prepare('SELECT order_id AS orderId, item_id AS itemId FROM order_lines ORDER BY order_id, item_id').all()).results // Also shows orphans.

/**
 * Builds a database that lets another admin write just before the first DELETE of an order runs.
 * @param change What the other admin does.
 * @return A database for `CallOptions.env.DB`; everything else passes through.
 */
function racingBeforeDelete(change: () => Promise<unknown>): D1Database {
  let fired = false // The change happens once.
  /**
   * Wraps the delete statement so the change lands before it runs.
   * @param statement The real prepared statement.
   * @return The wrapped statement, still wrapped after `bind`.
   */
  const delay = (statement: D1PreparedStatement): D1PreparedStatement => {
    /** Runs the change, once. */
    const first = async () => {
      if (!fired) { fired = true; await change() } // The other admin writes now.
    }
    return {
      bind: (...values: unknown[]) => delay(statement.bind(...values)), // Keep wrapping.
      first: async () => { await first(); return statement.first() }, // A one-row read or RETURNING.
      all: async () => { await first(); return statement.all() }, // All rows.
      run: async () => { await first(); return statement.run() }, // A plain write.
    } as unknown as D1PreparedStatement
  }
  return {
    prepare: (sql: string) => (/^DELETE FROM orders/.test(sql) ? delay(env.DB.prepare(sql)) : env.DB.prepare(sql)), // Only the delete waits.
    batch: (statements: D1PreparedStatement[]) => env.DB.batch(statements), // Reads pass through.
  } as unknown as D1Database
}

describe('POST /api/orders/delete', () => {
  it('deletes a cancelled and a handed out order with their lines, and leaves other orders alone', async () => { // Both finished steps, with lines.
    // Catches a delete that misses a step, leaves lines behind or reaches another order.
    await seedOrders([
      { id: 1, number: A, step: 'cancelled', lines: [{ itemId: 'knot-tying' }, { itemId: 'camping' }] },
      { id: 2, number: B, step: 'handed_out', lines: [{ itemId: 'knot-tying' }] },
      { id: 3, number: C, step: 'handed_out', lines: [{ itemId: 'knot-tying' }, { itemId: 'camping' }] },
    ])
    const first = await remove({ number: A, step: 'cancelled' })
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ deletedNumber: A })
    const second = await remove({ number: B.toLowerCase(), step: 'handed_out' }) // Lower case is accepted.
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ deletedNumber: B })
    expect(await orderNumbers()).toEqual([C])
    expect(await storedLines()).toEqual([{ orderId: 3, itemId: 'camping' }, { orderId: 3, itemId: 'knot-tying' }])
  })

  for (const step of ['cancelled', 'handed_out'] as const) { // Both steps that can be deleted.
    it(`changes no item's stock, status or modified_at when a ${step} order goes`, async () => { // Stock stays as it was.
      // Catches a delete that restocks or touches Last changed.
      await seedOrders([{ number: A, step, lines: [{ itemId: 'knot-tying', quantity: 2 }, { itemId: 'camping', quantity: 5 }] }])
      expect((await remove({ number: A, step })).status).toBe(200)
      expect(await fullRowOf('knot-tying')).toMatchObject({ stock: 3, status: 'active', modified_at: EDITED })
      expect(await fullRowOf('camping')).toMatchObject({ stock: 7, status: 'hidden', modified_at: EDITED })
    })
  }

  it('answers 400 for New, Paid and a malformed body, and deletes nothing', async () => { // The rule holds in the Worker.
    // Catches a rule that lives only in the page, or a loose body.
    await seedOrders([{ number: A, step: 'new' }, { number: B, step: 'paid' }, { number: C, step: 'cancelled' }])
    const bad: unknown[] = [
      { number: A, step: 'new' },
      { number: B, step: 'paid' },
      { number: C, step: 'shipped' },
      { number: 'PF-20261105-CCC0', step: 'cancelled' },
      { number: C },
      { step: 'cancelled' },
      { number: C, step: 'cancelled', extra: 1 },
      [],
      null,
    ]
    for (const body of bad) {
      const res = await remove(body)
      expect(res.status, JSON.stringify(body)).toBe(400)
      expect(await res.json()).toEqual({ error: 'invalid' })
    }
    expect(await orderNumbers()).toEqual([A, B, C])
  })

  it('answers 409 with the current order when the step moved, and deletes nothing', async () => { // A stale view.
    // Catches a delete that ignores the step the admin saw.
    await seedOrders([{ id: 1, number: A, step: 'paid', lines: [{ itemId: 'knot-tying', quantity: 2 }] }])
    for (const step of ['handed_out', 'cancelled']) {
      const res = await remove({ number: A, step })
      expect(res.status, step).toBe(409)
      expect(await res.json()).toMatchObject({ error: 'conflict', order: { number: A, step: 'paid', itemCount: 2 } })
    }
    expect(await orderNumbers()).toEqual([A])
    expect(await storedLines()).toEqual([{ orderId: 1, itemId: 'knot-tying' }])
  })

  it('keeps a New or a Paid order whichever finished step the body claims', async () => { // The claim never matches an order still owed.
    // Catches a delete guard that also lets a New order through when the body names a finished step.
    await seedOrders([{ id: 1, number: A, step: 'new', lines: [{ itemId: 'knot-tying' }] }, { id: 2, number: B, step: 'paid', lines: [{ itemId: 'camping' }] }]) // Both steps still owed.
    for (const [number, stored] of [[A, 'new'], [B, 'paid']]) { // Each stored step.
      for (const step of ['handed_out', 'cancelled']) { // Each step the body can claim.
        const res = await remove({ number, step }) // A view that does not match the row.
        expect(res.status, `${stored} claimed ${step}`).toBe(409) // Refused.
        expect(await res.json()).toMatchObject({ error: 'conflict', order: { number, step: stored } }) // The order as it is.
      }
    }
    expect(await orderNumbers()).toEqual([A, B]) // Both stay.
    expect(await storedLines()).toEqual([{ orderId: 1, itemId: 'knot-tying' }, { orderId: 2, itemId: 'camping' }]) // With their lines.
  })

  it('answers 400 to a step or number that only becomes right once converted', async () => { // Odd shapes are not tidied up.
    // Catches a validator that converts, trims or lower-cases the step, or converts the number, before checking it.
    await seedOrders([{ number: C, step: 'cancelled' }]) // A row that a converted value would match.
    const odd: unknown[] = [ // Each becomes a valid delete if it is tidied first.
      { number: C, step: ['cancelled'] }, // A list of one.
      { number: C, step: 'Cancelled' }, // Another case.
      { number: C, step: ' cancelled ' }, // Padded.
      { number: [C], step: 'cancelled' }, // The number in a list.
      [{ number: C, step: 'cancelled' }], // The whole body in a list.
      JSON.stringify({ number: C, step: 'cancelled' }), // The body encoded twice.
    ]
    for (const body of odd) { // One at a time.
      const res = await remove(body) // Sent as JSON.
      expect(res.status, JSON.stringify(body)).toBe(400) // Refused.
    }
    expect(await orderNumbers()).toEqual([C]) // Still there.
  })

  it('answers 409 when a handed out order is set back to Paid just before the delete runs', async () => { // The other write lands in the gap.
    // Catches a read-then-delete, which would remove an order another admin had just reopened.
    await seedOrders([{ number: A, step: 'handed_out' }])
    let reopened = 0 // The other admin's answer.
    const res = await remove({ number: A, step: 'handed_out' }, racingBeforeDelete(async () => {
      reopened = (await postTo('/api/orders/step', { number: A, from: 'handed_out', to: 'paid', restock: false })).status
    }))
    expect(reopened).toBe(200) // The other write landed in the gap.
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'conflict', order: { number: A, step: 'paid' } })
    expect(await stepOf(A)).toBe('paid')
  })

  it('answers 200 for an unknown number and for a second delete', async () => { // A retry is safe.
    // Catches a retry after a lost answer being reported as a failure.
    await seedOrders([{ number: A, step: 'cancelled' }])
    for (const number of [A, A, 'PF-20261105-ZZZZ']) {
      const res = await remove({ number, step: 'cancelled' })
      expect(res.status, number).toBe(200)
      expect(await res.json()).toEqual({ deletedNumber: number })
    }
  })

  it('lets the same request id be saved again after the delete', async () => { // A resend is a new order.
    // Catches a delete that only hides the order, so a resend finds it or hits the unique request id.
    await env.DB.exec("DELETE FROM settings; INSERT INTO settings (id, currency, default_price_cents, order_email_on) VALUES (1, 'MYR', 400, 1)") // The order save needs it.
    const request = { requestId: '3f1c2b9a-8d4e-4f6a-9b1c-2d3e4f5a6b7c', turnstileToken: 'unused', ...BUYER, club: { name: 'Gilead', typed: false }, lines: [{ itemId: 'knot-tying', quantity: 1 }] } // One cart, sent twice.
    const first = await saveOrder(env.DB, request, new Date('2026-11-05T01:00:00.000Z'))
    if (first.kind !== 'saved') throw new Error('first save failed') // A test bug.
    await env.DB.prepare("UPDATE orders SET step = 'cancelled'").run()
    expect((await remove({ number: first.order.number, step: 'cancelled' })).status).toBe(200)
    const again = await saveOrder(env.DB, request, new Date('2026-11-05T02:00:00.000Z'))
    expect(again.kind).toBe('saved')
    expect((await rowOf('knot-tying')).stock).toBe(1) // Two real saves from 3.
  })
})

describe('a delete racing a cancel with restock', () => {
  /**
   * Cancels the Handed out order with restock, as a second admin.
   * @param db A stand-in database; the real one when omitted.
   * @return The response.
   */
  const cancel = (db?: D1Database) => postTo('/api/orders/step', { number: A, from: 'handed_out', to: 'cancelled', restock: true }, {}, db === undefined ? {} : { env: { DB: db } })

  beforeEach(async () => {
    await seedOrders([{ number: A, step: 'handed_out', lines: [{ itemId: 'knot-tying', quantity: 2 }] }]) // One order to fight over.
  })

  it('leaves the stock alone when the delete lands between the cancel\'s read and its write', async () => { // The delete wins.
    // Catches a restock that still runs for an order deleted under it.
    let batches = 0 // The cancel reads in the first batch and writes in the second.
    let deleted = 0 // The delete's answer.
    const db = {
      prepare: (sql: string) => env.DB.prepare(sql), // Real statements.
      batch: async (statements: D1PreparedStatement[]) => {
        batches += 1
        if (batches === 2) deleted = (await remove({ number: A, step: 'handed_out' })).status // Before the cancel writes.
        return env.DB.batch(statements)
      },
    } as unknown as D1Database
    const res = await cancel(db)
    expect(deleted).toBe(200)
    expect(res.status).toBe(404)
    expect(await orderNumbers()).toEqual([])
    expect((await rowOf('knot-tying')).stock).toBe(3)
  })

  it('refuses the delete and restocks once when the cancel lands just before the delete runs', async () => { // The cancel wins.
    // Catches a delete that removes an order whose stock was just put back on a stale view.
    let cancelled = 0 // The cancel's answer.
    const res = await remove({ number: A, step: 'handed_out' }, racingBeforeDelete(async () => {
      cancelled = (await cancel()).status
    }))
    expect(cancelled).toBe(200)
    expect(res.status).toBe(409)
    expect(await stepOf(A)).toBe('cancelled')
    expect((await rowOf('knot-tying')).stock).toBe(5)
  })

  it('answers the cancel 404, not 500, when the delete lands between its write and its read-back', async () => { // Saved, then deleted.
    // Catches a read-back that treats a just-deleted order as impossible.
    let batches = 0 // The cancel reads, writes, then reads back.
    let deleted = 0 // The delete's answer.
    const db = {
      prepare: (sql: string) => env.DB.prepare(sql), // Real statements.
      batch: async (statements: D1PreparedStatement[]) => {
        batches += 1
        if (batches === 3) deleted = (await remove({ number: A, step: 'cancelled' })).status // After the cancel commits.
        return env.DB.batch(statements)
      },
    } as unknown as D1Database
    const res = await cancel(db)
    expect(deleted).toBe(200) // The delete found the order already cancelled.
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'not-found' })
    expect(await orderNumbers()).toEqual([])
    expect((await rowOf('knot-tying')).stock).toBe(5) // Restocked once, by the cancel that committed.
  })
})

describe('logs of a delete', () => {
  it('hold no buyer detail and no order number on success, conflict and a thrown error', async () => { // log, error, warn, info and debug are watched.
    // Catches a debug log of the order, or an error message passed through to the log.
    await seedOrders([{ number: A, step: 'cancelled' }, { number: B, step: 'paid' }])
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info'), vi.spyOn(console, 'debug')] // These five console methods.
    expect((await remove({ number: A, step: 'cancelled' })).status).toBe(200) // Success.
    expect((await remove({ number: B, step: 'cancelled' })).status).toBe(409) // Conflict.
    const leak = new Error(`${BUYER.name} ${BUYER.email} ${BUYER.phone} ${B}`) // What a driver error could carry.
    const failing = { prepare: () => { throw leak }, batch: () => { throw leak } } as unknown as D1Database // A database that throws on any use.
    const res = await remove({ number: B, step: 'cancelled' }, failing)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'server' })
    const logged = JSON.stringify(spies.map((spy) => spy.mock.calls)) // Everything those five printed.
    for (const value of [...Object.values(BUYER), 'Gilead', 'PF-2026']) expect(logged).not.toContain(value)
    expect(spies[1]).toHaveBeenCalledWith('request failed', '/api/orders/delete', 'Error') // The one line, which also shows the spies see the handler's logs.
  })
})
