// Tests for the order-paging hook with fetch stubbed at the boundary: the filter, stale answers, Load more and its failures, signed-out, and removing an order.

import { act, renderHook } from '@testing-library/react' // hook rendering
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest' // test API
import { orderAt } from '@/test/order-fixtures.ts' // order builder
import { useOrderPages } from './use-order-pages.ts' // the code under test

const page = (numbers: string[], nextCursor: string | null = null) =>
  Response.json({ orders: numbers.map((number) => orderAt(number, 'new')), nextCursor }) // a page answer

/**
 * Stubs fetch with a handler and returns the requested URLs.
 * @param handler answers one GET
 * @return the list that fills with each URL
 */
function stubOrders(handler: (url: string) => Response | Promise<Response>) {
  const urls: string[] = [] // every URL asked
  vi.stubGlobal('fetch', (url: unknown) => {
    urls.push(String(url)) // record
    return Promise.resolve().then(() => handler(String(url))) // answer
  })
  return urls
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true })) // time moves, and the tests can jump it
afterEach(() => {
  vi.useRealTimers() // the real clock
  vi.unstubAllGlobals() // no stub leaks on
})

describe('useOrderPages', () => {
  it('loads the first page with no cursor and no filter', async () => {
    // Catches a default filter or a cursor on the first page.
    const urls = stubOrders(() => page(['PF-20261105-AAAA'], 'next'))
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    expect(urls).toEqual(['/api/orders'])
    expect(result.current.rows.map((row) => row.number)).toEqual(['PF-20261105-AAAA'])
    expect(result.current.hasMore).toBe(true)
  })

  it('fetches again with no cursor when the step changes, and sends only the number for a lookup', async () => {
    // Catches a step change that continues the old cursor, or a number sent with a step (the Worker refuses both).
    const urls = stubOrders(() => page(['PF-20261105-AAAA'], 'next'))
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => result.current.setStep('paid'))
    await act(async () => undefined)
    act(() => result.current.setNumber('PF-20261105-AAAA'))
    await act(async () => undefined)
    expect(urls).toEqual(['/api/orders', '/api/orders?step=paid', '/api/orders?number=PF-20261105-AAAA'])
  })

  it('ignores a late answer to an old filter', async () => {
    // Catches a slow All answer overwriting the Paid list.
    let release: (response: Response) => void = () => undefined
    stubOrders((url) =>
      url === '/api/orders' ? new Promise<Response>((resolve) => (release = resolve)) : page(['PF-20261104-BBBB']),
    )
    const { result } = renderHook(() => useOrderPages(null))
    act(() => result.current.setStep('paid'))
    await act(async () => undefined)
    await act(async () => release(page(['PF-20261105-AAAA'])))
    expect(result.current.rows.map((row) => row.number)).toEqual(['PF-20261104-BBBB'])
  })

  it('appends the next page without repeats', async () => {
    // Catches an order that moved between pages being listed twice.
    stubOrders((url) =>
      url.includes('cursor=next') ? page(['PF-20261105-AAAA', 'PF-20261104-BBBB']) : page(['PF-20261105-AAAA'], 'next'),
    )
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    await act(async () => result.current.loadMore())
    expect(result.current.rows.map((row) => row.number)).toEqual(['PF-20261105-AAAA', 'PF-20261104-BBBB'])
    expect(result.current.hasMore).toBe(false)
  })

  it('keeps the rows when Load more fails, and tries again', async () => {
    // Catches a failed page wiping the list.
    let fail = true
    stubOrders((url) =>
      url.includes('cursor=next')
        ? fail
          ? Response.json({}, { status: 500 })
          : page(['PF-20261104-BBBB'])
        : page(['PF-20261105-AAAA'], 'next'),
    )
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    await act(async () => result.current.loadMore())
    expect(result.current.pageState).toBe('more-error')
    expect(result.current.rows).toHaveLength(1)
    fail = false
    await act(async () => result.current.loadMore())
    expect(result.current.rows).toHaveLength(2)
  })

  it('reports signed-out for a 403 and error for a 500', async () => {
    // Catches a 403 shown as a plain failure, or a 500 as signed-out.
    stubOrders(() => Response.json({}, { status: 403 }))
    const first = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    expect(first.result.current.pageState).toBe('signed-out')
    stubOrders(() => Response.json({}, { status: 500 }))
    const second = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    expect(second.result.current.pageState).toBe('error')
  })

  it('replaces one order in place', async () => {
    // Catches a changed step that leaves the old row or moves it.
    stubOrders(() => page(['PF-20261105-AAAA', 'PF-20261104-BBBB']))
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => result.current.replaceOrder(orderAt('PF-20261105-AAAA', 'paid')))
    expect(result.current.rows.map((row) => `${row.number}:${row.step}`)).toEqual([
      'PF-20261105-AAAA:paid',
      'PF-20261104-BBBB:new',
    ])
  })

  const numbers = (rows: { number: string }[]) => rows.map((row) => row.number) // the listed numbers

  it('removes one order and keeps the others', async () => { // a plain removal
    // catches: a removal that takes the wrong rows
    const urls = stubOrders(() => page(['PF-20261105-AAAA', 'PF-20261104-BBBB']))
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => result.current.removeOrder('PF-20261105-AAAA'))
    expect(numbers(result.current.rows)).toEqual(['PF-20261104-BBBB'])
    expect(urls).toHaveLength(1)
  })

  it('leaves a removed order out of a first page and a next page that were already on their way', async () => { // late pages
    // catches: a deleted order that comes back with an answer asked before the delete
    let release: (response: Response) => void = () => undefined
    stubOrders((url) =>
      url === '/api/orders' ? page(['PF-20261105-AAAA', 'PF-20261104-BBBB'], 'next') : new Promise<Response>((resolve) => (release = resolve)),
    )
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => void result.current.loadMore())
    await act(async () => undefined)
    act(() => result.current.removeOrder('PF-20261104-BBBB'))
    await act(async () => release(page(['PF-20261104-BBBB', 'PF-20261103-CCCC'])))
    expect(numbers(result.current.rows)).toEqual(['PF-20261105-AAAA', 'PF-20261103-CCCC'])
    act(() => result.current.setStep('paid'))
    await act(async () => undefined) // the first page is asked, before the delete
    act(() => result.current.removeOrder('PF-20261103-CCCC'))
    await act(async () => release(page(['PF-20261103-CCCC', 'PF-20261102-DDDD'])))
    expect(numbers(result.current.rows)).toEqual(['PF-20261102-DDDD'])
  })

  it('loads the first page again when the last row goes and a next page exists', async () => { // the reload
    // catches: "No orders yet." over a list that still has a next page
    let first = true
    const urls = stubOrders(() => {
      const answer = first ? page(['PF-20261105-AAAA'], 'next') : page(['PF-20261104-BBBB'])
      first = false
      return answer
    })
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => result.current.removeOrder('PF-20261105-AAAA'))
    expect(result.current.pageState).toBe('loading')
    await act(async () => undefined)
    expect(urls).toEqual(['/api/orders', '/api/orders'])
    expect(numbers(result.current.rows)).toEqual(['PF-20261104-BBBB'])
    expect(result.current.hasMore).toBe(false)
  })

  it('does not load again when the last row goes and there is no next page', async () => { // nothing more
    // catches: a pointless request, or an empty list stuck loading
    const urls = stubOrders(() => page(['PF-20261105-AAAA']))
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => result.current.removeOrder('PF-20261105-AAAA'))
    await act(async () => undefined)
    expect(urls).toHaveLength(1)
    expect(result.current.pageState).toBe('idle')
    expect(result.current.rows).toEqual([])
  })

  it.each([ // Load more still running, and Load more failed
    ['is running', () => new Promise<Response>(() => undefined)],
    ['has failed', () => Response.json({}, { status: 500 })],
  ])('loads the first page again when the last row goes while Load more %s', async (_name, nextPage) => { // not idle
    // catches: a blank screen with no rows, no line and no button
    let first = true
    const urls = stubOrders((url) => {
      if (url.includes('cursor=')) return nextPage()
      const answer = first ? page(['PF-20261105-AAAA'], 'next') : page(['PF-20261104-BBBB'])
      first = false
      return answer
    })
    const { result } = renderHook(() => useOrderPages(null))
    await act(async () => undefined)
    act(() => void result.current.loadMore())
    await act(async () => undefined)
    act(() => result.current.removeOrder('PF-20261105-AAAA'))
    await act(async () => undefined)
    expect(urls).toEqual(['/api/orders', '/api/orders?cursor=next', '/api/orders'])
    expect(numbers(result.current.rows)).toEqual(['PF-20261104-BBBB'])
    expect(result.current.pageState).toBe('idle')
  })
})
