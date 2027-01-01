// Tests for the admin API module with fetch stubbed at the boundary: the request each call builds and how each answer maps to a result kind.

import { afterEach, describe, expect, it, vi } from 'vitest' // test API
import {
  addClub,
  addItem,
  changeOrderStep,
  deleteItem,
  deleteOrder,
  editClub,
  loadClubs,
  loadItemPage,
  loadMeta,
  loadOrderPage,
  moveClubs,
  removeClub,
  savePrices,
  sendItemChanges,
  uploadPicture,
} from './admin-api.ts' // the code under test
import { makeClub } from '@/test/club-fixtures.ts' // shared clubs
import { makeItem, meta } from '@/test/item-fixtures.ts' // shared rows
import { makeOrder } from '@/test/order-fixtures.ts' // shared orders

const knot = makeItem({ id: 'knot-tying', name: 'Knot Tying' }) // a valid row

/**
 * Stubs fetch with one answer.
 * @param answer the response, or an error to reject with
 * @return the spy
 */
function stubFetch(answer: Response | Error) {
  const spy = vi.fn(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  ) // answers once per call
  vi.stubGlobal('fetch', spy) // the page's fetch
  return spy
}

/**
 * Makes the response a browser gives for a blocked redirect.
 * @return a response whose type is opaqueredirect
 */
function opaqueRedirect(): Response {
  const response = new Response(null) // an empty response
  Object.defineProperty(response, 'type', { value: 'opaqueredirect' }) // what redirect: 'manual' yields
  return response
}

afterEach(() => vi.unstubAllGlobals()) // no stub leaks on

describe('loadItemPage', () => {
  it('asks for the sort, search, category and cursor in the query, without following redirects', async () => {
    // Catches a filter that never reaches D1, or a load that follows an Access redirect into a login page.
    const spy = stubFetch(Response.json({ items: [knot], nextCursor: 'abc' }))
    const result = await loadItemPage({
      sort: 'newest',
      q: 'knot tying',
      category: 'Honors', // a category filter
      cursor: 'c1',
    })
    expect(result).toEqual({ kind: 'ok', items: [knot], nextCursor: 'abc' })
    const calls = spy.mock.calls as unknown as [string, RequestInit][]
    expect(calls[0][0]).toBe(
      '/api/items?sort=newest&q=knot+tying&category=Honors&cursor=c1', // the filter reaches the query
    )
    expect(calls[0][1]).toMatchObject({ redirect: 'manual' })
  })

  it('leaves out an empty search, category and cursor', async () => {
    // Catches "q=&category=" reaching the Worker, which would answer 400.
    const spy = stubFetch(Response.json({ items: [], nextCursor: null }))
    await loadItemPage({ sort: 'changed', q: '', category: null, cursor: null })
    expect((spy.mock.calls as unknown as [string][])[0][0]).toBe(
      '/api/items?sort=changed',
    )
  })

  it('maps an opaque redirect and a 403 to signed-out, and a 400, a 500, a network error and a wrong shape to error', async () => {
    // Catches an expired session shown as a failure, or a malformed page trusted.
    const body = { items: [knot], nextCursor: null }
    stubFetch(opaqueRedirect())
    expect(
      await loadItemPage({
        sort: 'changed',
        q: '',
        category: null,
        cursor: null,
      }),
    ).toEqual({ kind: 'signed-out' })
    stubFetch(Response.json({ error: 'forbidden' }, { status: 403 }))
    expect(
      await loadItemPage({
        sort: 'changed',
        q: '',
        category: null,
        cursor: null,
      }),
    ).toEqual({ kind: 'signed-out' })
    for (const answer of [
      Response.json({ error: 'invalid' }, { status: 400 }),
      Response.json({ error: 'server' }, { status: 500 }),
      Response.json({
        items: [{ ...knot, priceCents: '4' }],
        nextCursor: null,
      }),
      Response.json({ ...body, nextCursor: 5 }),
      Response.json([knot]),
      new TypeError('Failed to fetch'),
    ]) {
      stubFetch(answer)
      expect(
        await loadItemPage({
          sort: 'changed',
          q: '',
          category: null,
          cursor: null,
        }),
      ).toEqual({ kind: 'error' })
    }
  })
})

describe('isAdminItem through loadItemPage', () => { // the subcategory fields of a row
  /**
   * Builds a page answer.
   * @param items The rows to carry.
   * @return A JSON response with those rows and no next cursor.
   */
  const body = (items: unknown[]) => Response.json({ items, nextCursor: null }) // a page answer
  const query = { sort: 'changed', q: '', category: null, cursor: null } as const // any query

  it('accepts a row with a subcategory pair and refuses a missing, text or half-set one', async () => { // row checks
    // catches: a page that trusts a row without subcategoryId, or one with a name but no id.
    const set = { ...knot, subcategoryId: 5, subcategory: 'Nature' } // both set
    const none = { ...knot, subcategoryId: null, subcategory: null } // neither set
    stubFetch(body([set, none])) // a pair, and null with null
    expect(await loadItemPage(query)).toEqual({ kind: 'ok', items: [set, none], nextCursor: null }) // accepted
    const withoutId: Partial<typeof knot> = { ...knot } // a row from an old Worker
    delete withoutId.subcategoryId // the field is missing
    for (const bad of [withoutId, { ...knot, subcategoryId: '5', subcategory: 'Nature' }, { ...none, subcategoryId: 5 }, { ...none, subcategory: 'Nature' }, { ...knot, subcategoryId: 0, subcategory: 'Nature' }]) { // each is refused
      stubFetch(body([bad])) // the bad row
      expect(await loadItemPage(query), JSON.stringify(bad)).toEqual({ kind: 'error' }) // an error
    } // end of loop
  }) // end of it
}) // end of the row tests

describe('loadMeta', () => {
  it('reads the currency, default price and categories, and refuses a wrong shape', async () => {
    // Catches an Add sheet built from a malformed answer.
    stubFetch(Response.json(meta))
    expect(await loadMeta()).toEqual({ kind: 'ok', meta })
    stubFetch(
      Response.json({
        currency: 'MYR',
        defaultPriceCents: 4.5,
        categories: [],
      }),
    )
    expect(await loadMeta()).toEqual({ kind: 'error' })
    stubFetch(Response.json({}, { status: 403 }))
    expect(await loadMeta()).toEqual({ kind: 'signed-out' })
  })

  it('refuses meta whose subcategories are missing, an array or hold a bad entry', async () => { // subcategories check
    // catches: a picker built from a malformed list, which would crash when opened.
    const withoutList: Partial<typeof meta> = { ...meta } // meta without the list
    delete withoutList.subcategories // the list is missing
    for (const bad of [withoutList, { ...meta, subcategories: [] }, { ...meta, subcategories: { Honors: 'x' } }, { ...meta, subcategories: { Honors: [{ id: '5', name: 'Nature' }] } }, { ...meta, subcategories: { Honors: [{ id: 5 }] } }, { ...meta, subcategories: { Honors: [{ id: 5.5, name: 'Nature' }] } }]) { // each is refused
      stubFetch(Response.json(bad)) // the bad answer
      expect(await loadMeta(), JSON.stringify(bad)).toEqual({ kind: 'error' }) // an error
    } // end of loop
    stubFetch(Response.json(meta)) // a good answer with the three keys
    expect(await loadMeta()).toEqual({ kind: 'ok', meta }) // accepted
  }) // end of it
})

describe('sendItemChanges', () => {
  const changes = [{ id: 'knot-tying', stock: { from: 12, to: 5 } }] // one change

  it('posts the changes as JSON on the same origin without following redirects', async () => {
    // Catches a save without the JSON type the Worker demands, or one that follows a login redirect.
    const spy = stubFetch(Response.json({ items: [knot] }))
    expect(await sendItemChanges(changes)).toEqual({
      kind: 'saved',
      items: [knot],
    })
    expect(spy).toHaveBeenCalledWith(
      '/api/items/changes',
      expect.objectContaining({
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes }),
      }),
    )
  })

  it('maps a 409 conflict to its rows and deleted ids, and a 409 name-taken to its ids', async () => {
    // Catches a refused save shown as saved, or the deleted ids lost.
    stubFetch(
      Response.json(
        { error: 'conflict', items: [knot], deletedIds: ['gone'] },
        { status: 409 },
      ),
    )
    expect(await sendItemChanges(changes)).toEqual({
      kind: 'conflict',
      items: [knot],
      deletedIds: ['gone'],
    })
    stubFetch(
      Response.json(
        { error: 'name-taken', ids: ['knot-tying'] },
        { status: 409 },
      ),
    )
    expect(await sendItemChanges(changes)).toEqual({
      kind: 'name-taken',
      ids: ['knot-tying'],
    })
  })

  it('maps signed-out, a 500, an unreadable answer and a network error', async () => {
    // Catches a failure that reads as success.
    stubFetch(Response.json({}, { status: 403 }))
    expect(await sendItemChanges(changes)).toEqual({ kind: 'signed-out' })
    stubFetch(Response.json({ error: 'server' }, { status: 500 }))
    expect(await sendItemChanges(changes)).toEqual({ kind: 'error' })
    stubFetch(new Response('<html>', { status: 200 }))
    expect(await sendItemChanges(changes)).toEqual({ kind: 'error' })
    stubFetch(new TypeError('Failed to fetch'))
    expect(await sendItemChanges(changes)).toEqual({ kind: 'error' })
  })
})

describe('addItem', () => {
  const input = { name: 'Camp Shirt', category: 'Shirts', subcategoryId: null, priceCents: 2500 } // a new item with no subcategory

  it('posts the item and maps 201, name-taken, id-taken, signed-out and failures', async () => {
    // Catches an Add that cannot tell the two 409s apart, which need different words.
    const spy = stubFetch(Response.json({ item: knot }, { status: 201 }))
    expect(await addItem(input)).toEqual({ kind: 'added', item: knot })
    expect(spy).toHaveBeenCalledWith(
      '/api/items',
      expect.objectContaining({ method: 'POST', body: JSON.stringify(input) }),
    )
    stubFetch(Response.json({ error: 'name-taken' }, { status: 409 }))
    expect(await addItem(input)).toEqual({ kind: 'name-taken' })
    stubFetch(Response.json({ error: 'id-taken' }, { status: 409 }))
    expect(await addItem(input)).toEqual({ kind: 'id-taken' })
    stubFetch(Response.json({}, { status: 403 }))
    expect(await addItem(input)).toEqual({ kind: 'signed-out' })
    stubFetch(Response.json({ error: 'invalid' }, { status: 400 }))
    expect(await addItem(input)).toEqual({ kind: 'error' })
    stubFetch(new TypeError('Failed to fetch'))
    expect(await addItem(input)).toEqual({ kind: 'error' })
  })
})

describe('addItem subcategory', () => { // the Add request's subcategory
  it('posts the body with subcategoryId as given, null included', async () => { // the Add request carries the pick
    // catches: an Add that drops the subcategory pick or turns null into a missing key.
    const spy = stubFetch(Response.json({ item: knot }, { status: 201 })) // the answer
    await addItem({ name: 'Test Patch', category: 'Honors', subcategoryId: 9, priceCents: 450 }) // a pick
    await addItem({ name: 'Camp Hat', category: 'Shirts', subcategoryId: null, priceCents: 450 }) // none
    const bodies = (spy.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => JSON.parse(init.body as string)) // what went out
    expect(bodies).toEqual([ // both bodies
      { name: 'Test Patch', category: 'Honors', subcategoryId: 9, priceCents: 450 }, // a pick of Vocational
      { name: 'Camp Hat', category: 'Shirts', subcategoryId: null, priceCents: 450 }, // None, sent as null
    ]) // both keys present
  })
})

describe('deleteItem', () => {
  const request = {
    id: 'camp-shirt',
    seen: {
      name: 'Camp Shirt',
      category: 'Shirts', // a Shirts item in the delete request
      priceCents: 2500,
      status: 'hidden' as const,
      stock: 0,
      modifiedAt: '2026-11-03T02:00:00.000Z',
    },
  } // a delete request

  it('posts the request and maps deleted, conflict, built-in, signed-out and failures', async () => {
    // Catches a built-in refusal or a changed item read as deleted.
    const spy = stubFetch(Response.json({ deletedId: 'camp-shirt' }))
    expect(await deleteItem(request)).toEqual({
      kind: 'deleted',
      deletedId: 'camp-shirt',
    })
    expect(spy).toHaveBeenCalledWith(
      '/api/items/delete',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify(request),
      }),
    )
    stubFetch(
      Response.json({ error: 'conflict', items: [knot] }, { status: 409 }),
    )
    expect(await deleteItem(request)).toEqual({
      kind: 'conflict',
      items: [knot],
    })
    stubFetch(Response.json({ error: 'built-in' }, { status: 400 }))
    expect(await deleteItem(request)).toEqual({ kind: 'built-in' })
    stubFetch(Response.json({}, { status: 403 }))
    expect(await deleteItem(request)).toEqual({ kind: 'signed-out' })
    stubFetch(Response.json({ error: 'server' }, { status: 500 }))
    expect(await deleteItem(request)).toEqual({ kind: 'error' })
  })

  it('reads a 409 with only the old honors key as an error kind', async () => {
    // Catches a tab left open across the deploy crashing on the old key name.
    stubFetch(Response.json({ error: 'conflict', honors: [knot] }, { status: 409 }))
    expect(await deleteItem(request)).toEqual({ kind: 'error' })
  })
})

describe('uploadPicture', () => {
  const picture = new Blob(['webp-bytes'], { type: 'image/webp' }) // a resized picture
  const withPicture = { ...knot, image: 'items/knot-tying-1a2b3c4d.webp' } // the row after the upload

  it('posts the bytes with the picture type to the picture route, and leaves seen empty for null', async () => {
    // Catches a JSON body or the wrong type (the Worker refuses both), a wrongly encoded seen key, or a followed Access redirect.
    const spy = stubFetch(Response.json({ item: withPicture }))
    await uploadPicture('knot-tying', 'items/knot-tying.webp', picture)
    expect(spy).toHaveBeenCalledWith(
      '/api/items/picture?id=knot-tying&seen=items%2Fknot-tying.webp',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'image/webp' },
        body: picture,
        redirect: 'manual',
        credentials: 'same-origin',
      }),
    )
    await uploadPicture('knot-tying', null, picture)
    expect(spy).toHaveBeenLastCalledWith('/api/items/picture?id=knot-tying&seen=', expect.anything())
  })

  it('maps 200 to saved with the checked row, and a row with a wrong image type to error', async () => {
    // Catches a row of the wrong shape entering the list.
    stubFetch(Response.json({ item: withPicture }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'saved', item: withPicture })
    stubFetch(Response.json({ item: { ...knot, image: 7 } }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
  })

  it('maps 409 to conflict with the rows and deleted ids', async () => {
    // Catches a refused upload shown as saved, or a deleted item left in the list.
    stubFetch(Response.json({ error: 'conflict', items: [withPicture], deletedIds: [] }, { status: 409 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({
      kind: 'conflict',
      items: [withPicture],
      deletedIds: [],
    })
    stubFetch(Response.json({ error: 'conflict', items: [], deletedIds: ['knot-tying'] }, { status: 409 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({
      kind: 'conflict',
      items: [],
      deletedIds: ['knot-tying'],
    })
  })

  it('maps a 403 or a blocked redirect to signed-out, and a 500 or a network failure to error', async () => {
    // Catches an ended session or a dead network read as a save.
    stubFetch(Response.json({}, { status: 403 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'signed-out' })
    stubFetch(opaqueRedirect())
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'signed-out' })
    stubFetch(Response.json({ error: 'server' }, { status: 500 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
    stubFetch(new TypeError('Failed to fetch'))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
  })

  it('maps an answer that is not the Worker\'s shape to error', async () => {
    // Catches a proxy page or a half-formed body (200 with no row, 409 with no list) taken for a saved picture or a conflict.
    stubFetch(new Response('<html>sign in</html>', { status: 200 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
    stubFetch(Response.json({}, { status: 200 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'conflict', items: [withPicture] }, { status: 409 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'conflict', items: [{ ...knot, image: 7 }], deletedIds: [] }, { status: 409 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ item: withPicture }, { status: 400 }))
    expect(await uploadPicture('knot-tying', null, picture)).toEqual({ kind: 'error' })
  })
})

describe('club calls', () => {
  const firstPath = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls[0]![0] // the path of the first request
  const list = [makeClub({ id: 1, name: 'Alpha Club' }), makeClub({ id: 2, name: 'Beta Club', area: 'Klang' })] // a valid list
  const fields = { name: 'Lions', area: null, language: null, location: null, churchName: null } // new club fields

  it('loadClubs reads the list from GET /api/clubs', async () => {
    // Catches a list read from the wrong route or a wrong-shape list that reaches the screen.
    const spy = stubFetch(Response.json({ clubs: list }))
    expect(await loadClubs()).toEqual({ kind: 'ok', clubs: list })
    expect(firstPath(spy)).toBe('/api/clubs')
    stubFetch(Response.json({ clubs: [{ id: '1', name: 'x' }] }))
    expect(await loadClubs()).toEqual({ kind: 'error' })
  })

  it('addClub posts the fields and maps 201, name-taken, 403, network and a bad shape', async () => {
    // Catches a taken name read as a failure, or a session end read as an error.
    const spy = stubFetch(Response.json({ clubs: list }, { status: 201 }))
    expect(await addClub(fields)).toEqual({ kind: 'ok', clubs: list })
    const [path, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/clubs')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual(fields)
    stubFetch(Response.json({ error: 'name-taken' }, { status: 409 }))
    expect(await addClub(fields)).toEqual({ kind: 'name-taken' })
    stubFetch(Response.json({}, { status: 403 }))
    expect(await addClub(fields)).toEqual({ kind: 'signed-out' })
    stubFetch(opaqueRedirect())
    expect(await addClub(fields)).toEqual({ kind: 'signed-out' })
    stubFetch(new Error('offline'))
    expect(await addClub(fields)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ clubs: 'no' }, { status: 201 }))
    expect(await addClub(fields)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'invalid' }, { status: 400 }))
    expect(await addClub(fields)).toEqual({ kind: 'error' })
  })

  it('editClub, removeClub and moveClubs post to their routes and read a 409 with a list as a conflict', async () => {
    // Catches a conflict that is treated as a failure, so the admin never sees the latest list.
    const conflict = Response.json({ error: 'conflict', clubs: list }, { status: 409 })
    const spy = stubFetch(conflict)
    expect(await editClub({ id: 1, from: fields, to: { ...fields, name: 'Lions 2' } })).toEqual({ kind: 'conflict', clubs: list })
    expect(firstPath(spy)).toBe('/api/clubs/edit')
    stubFetch(Response.json({ clubs: list }))
    const remove = stubFetch(Response.json({ clubs: list }))
    expect(await removeClub({ id: 1, seen: fields })).toEqual({ kind: 'ok', clubs: list })
    expect(firstPath(remove)).toBe('/api/clubs/remove')
    const move = stubFetch(Response.json({ clubs: list }))
    expect(await moveClubs({ from: [1, 2], to: [2, 1] })).toEqual({ kind: 'ok', clubs: list })
    expect(firstPath(move)).toBe('/api/clubs/order')
    stubFetch(Response.json({ error: 'conflict' }, { status: 409 }))
    expect(await moveClubs({ from: [1, 2], to: [2, 1] })).toEqual({ kind: 'error' })
  })
})

describe('savePrices', () => {
  const change = { currency: { from: 'MYR', to: 'SGD' } } // a currency-only change

  it('posts the change to /api/settings/prices and maps 200 and 409 to the two values', async () => {
    // Catches a save sent to /api/settings, or a conflict read as a failure so the admin never sees the stored values.
    const spy = stubFetch(Response.json({ currency: 'SGD', defaultPriceCents: 400 }))
    expect(await savePrices(change)).toEqual({ kind: 'ok', prices: { currency: 'SGD', defaultPriceCents: 400 } })
    const [path, init] = spy.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/settings/prices')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual(change)
    stubFetch(Response.json({ error: 'conflict', currency: 'MYR', defaultPriceCents: 600 }, { status: 409 }))
    expect(await savePrices(change)).toEqual({ kind: 'conflict', prices: { currency: 'MYR', defaultPriceCents: 600 } })
  })

  it('maps a 403, a blocked redirect, a network failure, a 400 and a wrong shape', async () => {
    // Catches a session end read as an error, or a wrong-shape answer that reaches the fields.
    stubFetch(Response.json({}, { status: 403 }))
    expect(await savePrices(change)).toEqual({ kind: 'signed-out' })
    stubFetch(opaqueRedirect())
    expect(await savePrices(change)).toEqual({ kind: 'signed-out' })
    stubFetch(new Error('offline'))
    expect(await savePrices(change)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'invalid' }, { status: 400 }))
    expect(await savePrices(change)).toEqual({ kind: 'error' })
    stubFetch(Response.json({ currency: 'SGD', defaultPriceCents: '400' }))
    expect(await savePrices(change)).toEqual({ kind: 'error' })
  })
})

describe('answers from an old Worker and orders without a buyer', () => {
  it('reads an answer that has only the old honors or honor key as an error kind, never a crash', async () => {
    // Catches an admin tab left open across the deploy trusting the old key names.
    stubFetch(Response.json({ honors: [knot], nextCursor: null }))
    expect(await loadItemPage({ sort: 'changed', q: '', category: null, cursor: null })).toEqual({ kind: 'error' })
    stubFetch(Response.json({ honors: [knot] }))
    expect(await sendItemChanges([{ id: 'knot-tying', stock: { from: 1, to: 2 } }])).toEqual({ kind: 'error' })
    stubFetch(Response.json({ honor: knot }, { status: 201 }))
    expect(await addItem({ name: 'Knot Tying', category: 'Honors', subcategoryId: null, priceCents: 400 })).toEqual({ kind: 'error' }) // an answer under the old key is an error
    stubFetch(Response.json({ honor: knot }))
    expect(await uploadPicture('knot-tying', null, new Blob(['x'], { type: 'image/webp' }))).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'conflict', honors: [knot], deletedIds: [] }, { status: 409 }))
    expect(await sendItemChanges([{ id: 'knot-tying', stock: { from: 1, to: 2 } }])).toEqual({ kind: 'error' })
    stubFetch(Response.json({ error: 'conflict', honors: [knot], deletedIds: [] }, { status: 409 }))
    expect(await uploadPicture('knot-tying', null, new Blob(['x'], { type: 'image/webp' }))).toEqual({ kind: 'error' })
  })

  it('reads an order whose buyer is null as an error kind', async () => {
    // Catches a null buyer reaching the order row, which no longer handles it.
    const order = makeOrder({ number: 'PF-20261105-AAAA' })
    stubFetch(Response.json({ orders: [order], nextCursor: null }))
    expect(await loadOrderPage({ step: null, number: null, cursor: null })).toEqual({ kind: 'ok', orders: [order], nextCursor: null })
    stubFetch(Response.json({ orders: [{ ...order, buyer: null }], nextCursor: null }))
    expect(await loadOrderPage({ step: null, number: null, cursor: null })).toEqual({ kind: 'error' })
  })
})

describe('deleteOrder', () => { // the order delete call
  const request = { number: 'PF-20261105-ABCD', step: 'cancelled' as const } // what the row sends
  const order = makeOrder({ number: 'PF-20261105-ABCD', step: 'paid' }) // the order another admin moved

  it('posts the number and the step seen, and reads a deletion', async () => { // the success answer
    // catches: a wrong route or body, or a success read as a failure
    const spy = stubFetch(Response.json({ deletedNumber: 'PF-20261105-ABCD' }))
    expect(await deleteOrder(request)).toEqual({ kind: 'deleted' })
    expect(spy).toHaveBeenCalledWith('/api/orders/delete', expect.objectContaining({ method: 'POST', body: JSON.stringify(request) }))
  })

  it.each([ // each other answer and its kind
    ['a conflict', () => Response.json({ error: 'conflict', order }, { status: 409 }), { kind: 'conflict', order }],
    ['a 403', () => Response.json({ error: 'forbidden' }, { status: 403 }), { kind: 'signed-out' }],
    ['a blocked redirect', () => opaqueRedirect(), { kind: 'signed-out' }],
    ['a 500', () => Response.json({ error: 'server' }, { status: 500 }), { kind: 'error' }],
    ['a dropped request', () => new TypeError('network'), { kind: 'error' }],
    ['a 200 with a wrong shape', () => Response.json({ deleted: true }), { kind: 'error' }],
    ['a 409 with no order', () => Response.json({ error: 'conflict' }, { status: 409 }), { kind: 'error' }],
  ])('maps %s', async (_name, answer, expected) => { // runs once per answer
    // catches: a failed or refused delete read as done
    stubFetch(answer())
    expect(await deleteOrder(request)).toEqual(expected)
  })
})

describe('changeOrderStep for an order that is gone', () => { // the 404 answer
  const change = { number: 'PF-20261105-ABCD', from: 'new' as const, to: 'paid' as const, restock: false } // a step change

  it('reads the Worker\'s 404 as not-found', async () => { // the order was deleted
    // catches: a deleted order shown as a plain failure with a Try again that never works
    stubFetch(Response.json({ error: 'not-found' }, { status: 404 }))
    expect(await changeOrderStep(change)).toEqual({ kind: 'not-found' })
  })

  it('reads a 404 that is not the Worker\'s answer as an error', async () => { // a 404 from somewhere else
    // catches: a row removed because something other than the Worker answered 404
    stubFetch(new Response('Not Found', { status: 404 }))
    expect(await changeOrderStep(change)).toEqual({ kind: 'error' })
  })
})
