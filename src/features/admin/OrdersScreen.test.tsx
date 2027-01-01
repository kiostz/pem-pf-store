// Tests for the Orders screen with fetch stubbed at the boundary: the filter, the lookup, every list state and its copy, the email-Off note, and what follows a delete: the Deleted note, the list and focus.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react' // rendering and events
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest' // test API
import type { AdminOrder } from '../../../workers/admin/src/admin-types.ts' // the order shape
import { OrdersScreen } from './OrdersScreen.tsx' // the code under test
import { orderAt, orders } from '@/test/order-fixtures.ts' // shared data

type Handler = (url: string) => Response | Promise<Response> // answers one request

const pageOf = (list: AdminOrder[], nextCursor: string | null = null) => Response.json({ orders: list, nextCursor }) // a page answer

/**
 * Stubs fetch for the orders and settings routes.
 * @param pages answers GET /api/orders
 * @param settings answers GET /api/settings
 * @return the requested URLs
 */
function stubApi(pages: Handler = () => pageOf(orders), settings: Handler = () => Response.json({ orderEmailOn: true })) {
  const urls: string[] = [] // every URL asked
  vi.stubGlobal('fetch', (url: unknown) => {
    urls.push(String(url)) // record
    return Promise.resolve().then(() => (String(url).startsWith('/api/settings') ? settings(String(url)) : pages(String(url))))
  })
  return urls
}

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true })) // time moves, and the tests can jump it
afterEach(() => {
  vi.useRealTimers() // the real clock
  vi.unstubAllGlobals() // no stub leaks on
})

describe('OrdersScreen', () => {
  it('lists the orders with their facts and never says honor', async () => {
    // Catches the shop-wide copy rule slipping into an admin screen.
    stubApi()
    const { container } = render(<OrdersScreen number={null} />)
    expect(await screen.findByText('PF-20261105-AAAA')).toBeInTheDocument()
    expect(screen.getByText('PF-20261103-CCCC')).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/honor/i)
    expect(screen.getByLabelText('Order number')).toHaveAttribute('placeholder', 'PF-20261105-ABCD')
  })

  it('filters by step through the select, and says "No Paid orders." for an empty step', async () => {
    // Catches a filter that does not refetch, or a blank empty state.
    const urls = stubApi((url) => (url.includes('step=paid') ? pageOf([]) : pageOf(orders)))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'paid' } })
    expect(await screen.findByText('No Paid orders.')).toBeInTheDocument()
    expect(urls).toContain('/api/orders?step=paid')
  })

  it('says "No orders yet." for an empty shop', async () => {
    // Catches a blank screen with no orders.
    stubApi(() => pageOf([]))
    render(<OrdersScreen number={null} />)
    expect(await screen.findByText('No orders yet.')).toBeInTheDocument()
  })

  it('looks up an order number from the route, with the field filled in', async () => {
    // Catches a link that opens the list instead of the order.
    const urls = stubApi(() => pageOf([orderAt('PF-20261105-ABCD', 'new')]))
    render(<OrdersScreen number="PF-20261105-ABCD" />)
    expect(await screen.findByText('PF-20261105-ABCD')).toBeInTheDocument()
    expect(urls).toContain('/api/orders?number=PF-20261105-ABCD')
    expect(screen.getByLabelText('Order number')).toHaveValue('PF-20261105-ABCD')
    expect(screen.getByRole('button', { name: /PF-20261105-ABCD/ })).toHaveAttribute('aria-expanded', 'true') // the one found order is open
  })

  it('says "No order … found." for an unknown number', async () => {
    // Catches an empty list with no reason.
    stubApi(() => pageOf([]))
    render(<OrdersScreen number="PF-20261105-ABCD" />)
    expect(await screen.findByText('No order PF-20261105-ABCD found.')).toBeInTheDocument()
  })

  it('upper-cases a typed number, refuses a bad one with a hint, and does not fetch it', async () => {
    // Catches a bad entry that costs a 400 round trip.
    const urls = stubApi()
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    const field = screen.getByLabelText('Order number')
    fireEvent.change(field, { target: { value: 'PF-20261105-ABC0' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(screen.getByText('Enter an order number like PF-20261105-ABCD.')).toBeInTheDocument()
    expect(urls.some((url) => url.includes('number='))).toBe(false)
    fireEvent.change(field, { target: { value: 'pf-20261105-abcd' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    await waitFor(() => expect(urls).toContain('/api/orders?number=PF-20261105-ABCD'))
  })

  it('shows skeleton rows only after 300 ms', async () => {
    // Catches a skeleton that flashes on a quick load.
    let release: (response: Response) => void = () => undefined
    stubApi(() => new Promise<Response>((resolve) => (release = resolve)))
    render(<OrdersScreen number={null} />)
    expect(screen.queryAllByTestId('order-skeleton-row')).toHaveLength(0)
    await act(async () => void vi.advanceTimersByTime(300)) // the request reaches the stub and the delay passes
    expect(screen.getAllByTestId('order-skeleton-row')).toHaveLength(6)
    await act(async () => release(pageOf(orders)))
    expect(screen.queryAllByTestId('order-skeleton-row')).toHaveLength(0)
  })

  it('shows the failure line with Try again, and the signed-out line for a 403', async () => {
    // Catches a failure that leaves an empty page.
    let status = 500
    stubApi(() => (status === 500 ? Response.json({}, { status }) : pageOf(orders)))
    render(<OrdersScreen number={null} />)
    expect(await screen.findByText("We couldn't load the orders.")).toBeInTheDocument()
    status = 200
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('PF-20261105-AAAA')).toBeInTheDocument()
  })

  it('shows the signed-out line for a 403', async () => {
    // Catches a 403 shown as a plain failure.
    stubApi(() => Response.json({}, { status: 403 }))
    render(<OrdersScreen number={null} />)
    expect(
      await screen.findByText('Your sign-in has ended. Open this page in a new tab to sign in, then try again.'),
    ).toBeInTheDocument()
  })

  it('loads more, shows "Loading…", and keeps the rows with a failure line when it fails', async () => {
    // Catches a failed second page wiping the list.
    let fail = true
    stubApi((url) =>
      url.includes('cursor=')
        ? fail
          ? Response.json({}, { status: 500 })
          : pageOf([orderAt('PF-20261101-DDDD', 'new')])
        : pageOf(orders, 'next'),
    )
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText("We couldn't load more orders.")).toBeInTheDocument()
    expect(screen.getByText('PF-20261105-AAAA')).toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('PF-20261101-DDDD')).toBeInTheDocument()
  })

  it('shows the Off note with a Settings link only when the email is off', async () => {
    // Catches an admin who does not know orders are not being emailed.
    stubApi(undefined, () => Response.json({ orderEmailOn: false }))
    const off = render(<OrdersScreen number={null} />)
    expect(await screen.findByText('Order emails are off. New orders show only here.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '#/settings')
    off.unmount()
    stubApi()
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    expect(screen.queryByText('Order emails are off. New orders show only here.')).not.toBeInTheDocument()
  })

  it('never shows the old filter\'s rows as current when a filter change fails, and offers Try again', async () => {
    // Catches All-steps orders left under a Paid filter with no way to retry.
    let fail = true
    stubApi((url) => (url.includes('step=paid') ? (fail ? Response.json({}, { status: 500 }) : pageOf([orderAt('PF-20261102-EEEE', 'paid')])) : pageOf(orders)))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'paid' } })
    expect(await screen.findByText("We couldn't load the orders.")).toBeInTheDocument()
    expect(screen.queryByText('PF-20261105-AAAA')).not.toBeInTheDocument()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('PF-20261102-EEEE')).toBeInTheDocument()
  })

  it('offers Try again when a lookup fails after rows were loaded', async () => {
    // Catches a failed lookup that leaves the list on screen with no retry.
    stubApi((url) => (url.includes('number=') ? Response.json({}, { status: 500 }) : pageOf(orders)))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    const field = screen.getByLabelText('Order number')
    fireEvent.change(field, { target: { value: 'PF-20261105-ABCD' } })
    fireEvent.submit(field.closest('form') as HTMLFormElement)
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByText('PF-20261105-AAAA')).not.toBeInTheDocument()
  })

  it('dims the old rows while a new filter loads', async () => {
    // Catches a filter change that gives no sign the list is stale.
    let release: (response: Response) => void = () => undefined
    stubApi((url) => (url.includes('step=paid') ? new Promise<Response>((resolve) => (release = resolve)) : pageOf(orders)))
    render(<OrdersScreen number={null} />)
    const row = await screen.findByText('PF-20261105-AAAA')
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'paid' } })
    const list = row.closest('ul') as HTMLElement
    expect(list).toHaveClass('opacity-50')
    expect(list).toHaveAttribute('aria-busy', 'true')
    await act(async () => undefined) // the request has reached the stub
    await act(async () => release(pageOf([])))
    expect(await screen.findByText('No Paid orders.')).toBeInTheDocument()
  })

  it('shows a not-found line with a way back for a malformed number, and sends nothing', () => {
    // Catches a bad link that costs a 400 and a Try again that fails the same way.
    const urls = stubApi()
    render(<OrdersScreen number="ABC" />)
    expect(screen.getByText("That link isn't an order number.")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'All orders' })).toHaveAttribute('href', '#/orders')
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(urls.some((url) => url.startsWith('/api/orders'))).toBe(false)
  })

  /**
   * Cancels the one open order with restock through its dialog.
   * @param number the order number on the row
   */
  async function cancelOpenOrder(number: string) { // cancels the opened order with restock
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(number) })) // open the row
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel order' })) // the dialog
    const dialog = screen.getByRole('dialog', { hidden: true }) // its box
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' })) // confirm
    await screen.findByText(/^Order cancelled/) // answered
  }

  it('reports onRestocked after a restocking cancel in the list', async () => { // a cancel in the list reaches the shell
    // catches: a list that drops the restock news before it reaches the shell
    const onRestocked = vi.fn() // the spy
    stubApi((url) => (url.startsWith('/api/orders/step') ? Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 2 }) : pageOf(orders))) // answers set for this case
    render(<OrdersScreen number={null} onRestocked={onRestocked} />) // the screen
    await cancelOpenOrder('PF-20261105-AAAA') // the cancel
    expect(onRestocked).toHaveBeenCalledTimes(1) // called once
  })

  it('reports onRestocked after a restocking cancel in a lookup', async () => { // a cancel in a number lookup reaches the shell
    // catches: a lookup screen that does not pass the callback down
    const onRestocked = vi.fn() // the spy
    stubApi((url) => (url.startsWith('/api/orders/step') ? Response.json({ order: orderAt('PF-20261105-ABCD', 'cancelled'), restocked: 1 }) : pageOf([orderAt('PF-20261105-ABCD', 'new')]))) // answers set for this case
    render(<OrdersScreen number="PF-20261105-ABCD" onRestocked={onRestocked} />) // the screen
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel order' })) // the lookup row is already open
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Cancel order' })) // confirm
    await screen.findByText(/^Order cancelled/) // answered
    expect(onRestocked).toHaveBeenCalledTimes(1) // called once
  })

  /**
   * Stubs the list with the delete and step routes.
   * @param pages answers GET /api/orders
   * @return the requested URLs
   */
  function stubDeleting(pages: Handler = () => pageOf(finished)) {
    return stubApi((url) => {
      if (url === '/api/orders/delete') return Response.json({ deletedNumber: 'PF-20261105-AAAA' })
      if (url === '/api/orders/step') return Response.json({ error: 'not-found' }, { status: 404 })
      return pages(url)
    })
  }

  const finished = ['PF-20261105-AAAA', 'PF-20261104-BBBB', 'PF-20261103-CCCC'].map((number) => orderAt(number, 'cancelled')) // three orders that can be deleted
  const header = (number: string) => screen.getByRole('button', { name: new RegExp(number) }) // a row's header

  /**
   * Deletes a listed order through its row and dialog.
   * @param number the order number on the row
   * @param open false when the row is already open
   */
  async function deleteOrderRow(number: string, open = true) {
    await screen.findAllByText(number)
    if (open) fireEvent.click(header(number))
    const row = header(number).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Delete order' }))
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Delete order' }))
    await act(async () => undefined) // the request and its answer
    await act(async () => undefined)
  }

  it('shows the Deleted note in a live region that was already there, and drops it after 4 s', async () => { // the note
    // catches: a note a screen reader never hears, or one that stays
    stubDeleting()
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    const regions = [...document.querySelectorAll('[role="status"]')]
    await deleteOrderRow('PF-20261105-AAAA')
    const note = screen.getByText('Deleted PF-20261105-AAAA.')
    expect(regions).toContain(note.closest('[role="status"]'))
    expect(screen.queryByRole('button', { name: /PF-20261105-AAAA/ })).not.toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(3_800))
    expect(screen.getByText('Deleted PF-20261105-AAAA.')).toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(300))
    expect(screen.queryByText('Deleted PF-20261105-AAAA.')).not.toBeInTheDocument()
  })

  it('replaces the note with a newer one that gets its own 4 s', async () => { // two deletes
    // catches: the first note's timer closing the second note early
    stubDeleting()
    render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261105-AAAA')
    await act(async () => void vi.advanceTimersByTime(3_000))
    await deleteOrderRow('PF-20261104-BBBB')
    expect(screen.queryByText('Deleted PF-20261105-AAAA.')).not.toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(3_000))
    expect(screen.getByText('Deleted PF-20261104-BBBB.')).toBeInTheDocument()
    await act(async () => void vi.advanceTimersByTime(1_100))
    expect(screen.queryByText('Deleted PF-20261104-BBBB.')).not.toBeInTheDocument()
  })

  it('leaves no timer behind after the tab is left', async () => { // unmount
    // catches: a note timer that fires after the screen is gone
    stubDeleting()
    const view = render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261105-AAAA')
    expect(screen.getByText('Deleted PF-20261105-AAAA.')).toBeInTheDocument()
    view.unmount()
    vi.advanceTimersByTime(0) // runs jobs already queued, which the count includes; the note's 4 s timer would still be waiting
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([ // where focus goes after each removal
    ['the next order', 'PF-20261104-BBBB', 'PF-20261103-CCCC'],
    ['the previous order for the last row', 'PF-20261103-CCCC', 'PF-20261104-BBBB'],
  ])('moves focus to %s', async (_name, deleted, focused) => { // neighbour
    // catches: focus lost to the top of the page with the removed row
    stubDeleting()
    render(<OrdersScreen number={null} />)
    await deleteOrderRow(deleted)
    expect(header(focused)).toHaveFocus()
  })

  it('moves focus to the Step filter when no order is left', async () => { // empty list
    // catches: focus lost when the whole list goes
    stubDeleting(() => pageOf([finished[0]]))
    render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261105-AAAA')
    expect(screen.getByLabelText('Step filter')).toHaveFocus()
    expect(screen.getByText('No orders yet.')).toBeInTheDocument()
  })

  it('shows the note and "No order … found." after deleting a looked-up order', async () => { // the lookup
    // catches: a deleted order left on the lookup screen
    stubDeleting(() => pageOf([finished[0]]))
    render(<OrdersScreen number="PF-20261105-AAAA" />)
    await deleteOrderRow('PF-20261105-AAAA', false) // the found row is already open
    expect(screen.getByText('Deleted PF-20261105-AAAA.')).toBeInTheDocument()
    expect(screen.getByText('No order PF-20261105-AAAA found.')).toBeInTheDocument()
  })

  it('still loads more after the last listed order is deleted', async () => { // the cursor holds
    // catches: a delete that loses the next page
    stubDeleting((url) => (url.includes('cursor=next') ? pageOf([orderAt('PF-20261101-DDDD', 'new')]) : pageOf(finished, 'next')))
    render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261103-CCCC')
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('PF-20261101-DDDD')).toBeInTheDocument()
  })

  it('loads the first page again after the only loaded order is deleted, and focuses its first row', async () => { // reload and focus
    // catches: "No orders yet." with orders left, or focus never set once the page has loaded
    let first = true
    stubDeleting(() => {
      const answer = first ? pageOf([finished[0]], 'next') : pageOf([finished[1], finished[2]])
      first = false
      return answer
    })
    render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261105-AAAA')
    await screen.findByText('PF-20261104-BBBB')
    expect(header('PF-20261104-BBBB')).toHaveFocus()
    expect(screen.queryByText('No orders yet.')).not.toBeInTheDocument()
  })

  it('moves focus to the Step filter when that reload fails', async () => { // reload failure
    // catches: focus left nowhere when the first page, loaded again, cannot be read
    let first = true
    stubDeleting(() => {
      const answer = first ? pageOf([finished[0]], 'next') : Response.json({}, { status: 500 })
      first = false
      return answer
    })
    render(<OrdersScreen number={null} />)
    await deleteOrderRow('PF-20261105-AAAA')
    expect(await screen.findByText("We couldn't load the orders.")).toBeInTheDocument()
    expect(screen.getByLabelText('Step filter')).toHaveFocus()
  })

  it('removes an order a step change finds gone, and says it was already deleted', async () => { // another admin deleted it
    // catches: a dead row, or the wrong words for an order this admin did not delete
    stubDeleting(() => pageOf(orders))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    expect(await screen.findByText('PF-20261105-AAAA was already deleted.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /PF-20261105-AAAA/ })).not.toBeInTheDocument()
    expect(header('PF-20261104-BBBB')).toHaveFocus()
  })

  it('does not take focus from where the admin has moved to', async () => { // a late 404
    // catches: a late answer pulling focus out of the field in use
    stubDeleting(() => pageOf(orders))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    screen.getByLabelText('Order number').focus() // the admin starts a lookup before the answer
    await screen.findByText('PF-20261105-AAAA was already deleted.')
    expect(screen.getByLabelText('Order number')).toHaveFocus()
  })

  it('opens no Delete order dialog while a new filter loads, and opens it once the page is in', async () => { // the prop is wired
    // catches: a screen that never tells its rows the list is loading
    let release: (response: Response) => void = () => undefined
    stubDeleting((url) => (url.includes('step=cancelled') ? new Promise<Response>((resolve) => (release = resolve)) : pageOf(finished)))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'cancelled' } })
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' }))
    expect(document.querySelector('dialog')).toBeNull()
    await act(async () => undefined) // the request has reached the stub
    await act(async () => release(pageOf(finished)))
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' }))
    expect(document.querySelector('dialog')).not.toBeNull()
  })

  /**
   * Starts a step change on the first order whose answer is held, then filters that order off the list.
   * @param pages answers the list requests after the first filter change
   * @return answers the held step change with "the order is gone"
   */
  async function loseRowMidSave(pages: Handler) {
    let answer: (response: Response) => void = () => undefined // answers the held step change
    stubApi((url) => {
      if (url === '/api/orders/step') return new Promise<Response>((resolve) => (answer = resolve))
      return url === '/api/orders' ? pageOf(orders) : pages(url)
    })
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'handed_out' } })
    await waitFor(() => expect(screen.queryByText('PF-20261105-AAAA')).not.toBeInTheDocument())
    return async () => {
      await act(async () => answer(Response.json({ error: 'not-found' }, { status: 404 })))
    }
  }

  it('moves focus to the Step filter when the gone order had already left the list', async () => { // no row to start from
    // catches: focus left on the page body because the removed row has no place
    const answerGone = await loseRowMidSave(() => pageOf([orders[2]]))
    await answerGone()
    expect(screen.getByText('PF-20261105-AAAA was already deleted.')).toBeInTheDocument()
    expect(screen.getByLabelText('Step filter')).toHaveFocus()
  })

  /**
   * Runs a callback once, as soon as an order's row has left the page and before React's later effects.
   * @param number the order number
   * @param run called at that moment
   */
  function whenRowLeaves(number: string, run: () => void) {
    const observer = new MutationObserver(() => {
      if (screen.queryByText(number) !== null) return // still listed
      observer.disconnect() // once
      run()
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }

  it('has moved focus by the time the gone row leaves the page', async () => { // no gap without focus
    // catches: a moment with the row gone and focus on the page body, where a key press is lost
    stubDeleting(() => pageOf(orders))
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    let focused: Element | null = null // what had focus at that moment
    whenRowLeaves('PF-20261105-AAAA', () => (focused = document.activeElement))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    await screen.findByText('PF-20261105-AAAA was already deleted.')
    expect(focused).toBe(header('PF-20261104-BBBB'))
  })

  it('moves focus to the Step filter when the answer comes just as the row leaves the list', async () => { // the tightest order of the two answers
    // catches: an answer measured against the old list, which sends focus to an unrelated order
    let answer: (response: Response) => void = () => undefined // answers the held step change
    stubApi((url) => {
      if (url === '/api/orders/step') return new Promise<Response>((resolve) => (answer = resolve))
      return url === '/api/orders' ? pageOf(orders) : pageOf([orders[2]])
    })
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    whenRowLeaves('PF-20261105-AAAA', () => answer(Response.json({ error: 'not-found' }, { status: 404 })))
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'handed_out' } })
    await screen.findByText('PF-20261105-AAAA was already deleted.')
    await waitFor(() => expect(screen.getByLabelText('Step filter')).toHaveFocus())
  })

  it('waits for a running first page before it moves focus for a row that had left', async () => { // a load still running
    // catches: focus moved while the list is still loading
    let release: (response: Response) => void = () => undefined
    const answerGone = await loseRowMidSave((url) =>
      url.includes('step=paid') ? new Promise<Response>((resolve) => (release = resolve)) : pageOf([orders[2]]),
    )
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'paid' } })
    await act(async () => undefined) // the request has reached the stub
    await answerGone()
    expect(screen.getByLabelText('Step filter')).not.toHaveFocus()
    await act(async () => release(pageOf([orders[1]])))
    expect(screen.getByLabelText('Step filter')).toHaveFocus()
  })

  it('waits for a new query loading over listed rows before it moves focus', async () => { // the old rows are still up
    // catches: focus given to a neighbouring row that the coming page then removes
    let answer: (response: Response) => void = () => undefined // answers the held step change
    let release: (response: Response) => void = () => undefined // answers the held page
    stubApi((url) => {
      if (url === '/api/orders/step') return new Promise<Response>((resolve) => (answer = resolve))
      return url === '/api/orders' ? pageOf(orders) : new Promise<Response>((resolve) => (release = resolve))
    })
    render(<OrdersScreen number={null} />)
    await screen.findByText('PF-20261105-AAAA')
    fireEvent.click(header('PF-20261105-AAAA'))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    await act(async () => undefined) // the step change has reached the stub
    fireEvent.change(screen.getByLabelText('Step filter'), { target: { value: 'handed_out' } })
    await act(async () => undefined) // so has the new page's request
    await act(async () => answer(Response.json({ error: 'not-found' }, { status: 404 })))
    expect(document.body).toHaveFocus()
    await act(async () => release(pageOf([orders[2]])))
    expect(header(orders[2].number)).toHaveFocus()
  })
})
