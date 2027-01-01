// Tests for one order row: open and close, the contact links, step saves with their outcomes, and Cancel order and Delete order through their dialogs.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react' // rendering and events
import { useState } from 'react' // a host that keeps the order
import { afterEach, describe, expect, it, vi } from 'vitest' // test API
import { OrderRow } from './OrderRow.tsx' // the code under test
import { ORDER_STEPS } from '../../../workers/admin/src/order-query.ts' // the four steps
import { makeOrder, orderAt } from '@/test/order-fixtures.ts' // order builders

const order = makeOrder({ number: 'PF-20261105-AAAA' }) // a New order with details

/**
 * Stubs fetch for the step route.
 * @param handler answers one POST
 * @return the spy
 */
function stubStep(handler: (body: Record<string, unknown>) => Response | Promise<Response>) {
  const spy = vi.fn((_url: unknown, init?: RequestInit) =>
    Promise.resolve().then(() => handler(JSON.parse(init?.body as string))),
  ) // one answer per call
  vi.stubGlobal('fetch', spy) // the page's fetch
  return spy
}

/**
 * Renders the row inside a list.
 * @param value the order
 * @param onChanged the callback
 * @param onRestocked called after a cancel that put stock back
 * @return the render result
 */
const renderRow = (value = order, onChanged = vi.fn(), onRestocked = vi.fn(), onGone = vi.fn()) => // renders the row in a list
  render(
    <ul>
      {/* the row, with the spies for a change, a restocking cancel and a removal */}
      <OrderRow order={value} onChanged={onChanged} onRestocked={onRestocked} onGone={onGone} />
    </ul>,
  )

afterEach(() => vi.unstubAllGlobals()) // no stub leaks on

describe('OrderRow', () => {
  it('shows the facts collapsed and opens with aria-expanded', () => {
    // Catches a row that hides its number, or a disclosure with no state.
    renderRow()
    const toggle = screen.getByRole('button', { name: /PF-20261105-AAAA/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('Test Buyer')
    expect(toggle).toHaveTextContent('Test Club')
    expect(toggle).toHaveTextContent('3 items · RM 12.00')
    expect(toggle).toHaveTextContent('5 Nov 2026, 10:00 am')
    expect(screen.queryByLabelText('Step')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows the lines and the mailto and tel links when open', () => {
    // Catches contact text that cannot be tapped.
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    expect(screen.getByText('Knot Tying')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'buyer@example.test' })).toHaveAttribute('href', 'mailto:buyer@example.test')
    expect(screen.getByRole('link', { name: '+60 12 000 0000' })).toHaveAttribute('href', 'tel:+60120000000')
  })

  it('always shows the buyer name in the closed row and the contact links in the open row, never "No buyer details"', () => {
    // Catches the removed null-buyer branch coming back, or a closed row without the buyer's name.
    renderRow()
    const toggle = screen.getByRole('button', { name: /PF-20261105-AAAA/ })
    expect(toggle).toHaveTextContent('Test Buyer')
    fireEvent.click(toggle)
    expect(screen.getByText('Test Buyer')).toBeInTheDocument() // still shown once the row is open
    expect(screen.getByRole('link', { name: 'buyer@example.test' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '+60 12 000 0000' })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('No buyer details')
  })

  it('saves a step change, sending from, and says "Step saved."', async () => {
    // Catches a save without the guard value, or no confirmation.
    const onChanged = vi.fn()
    const spy = stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'paid'), restocked: 0 }))
    renderRow(order, onChanged)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    expect(await screen.findByText('Step saved.')).toBeInTheDocument()
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({
      number: 'PF-20261105-AAAA',
      from: 'new',
      to: 'paid',
      restock: false,
    })
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ step: 'paid' }))
  })

  it('shows the conflict with the latest step and takes the latest order', async () => {
    // Catches a silent overwrite of another admin's change.
    const onChanged = vi.fn()
    stubStep(() => Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'paid') }, { status: 409 }))
    renderRow(order, onChanged)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'handed_out' } })
    expect(await screen.findByText('This order has been updated. It is now Paid.')).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ step: 'paid' }))
  })

  it('keeps the old step on a failure and offers Try again', async () => {
    // Catches a select that shows a step that was never saved.
    const onChanged = vi.fn()
    const spy = stubStep(() => Response.json({}, { status: 500 }))
    renderRow(order, onChanged)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    expect(await screen.findByText("The step wasn't saved.")).toBeInTheDocument()
    expect(screen.getByLabelText('Step')).toHaveValue('new')
    expect(onChanged).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
  })

  it('sends once when the step is changed twice before the answer', async () => {
    // Catches a double change that sends two requests.
    let release: (response: Response) => void = () => undefined
    const spy = stubStep(() => new Promise<Response>((resolve) => (release = resolve)))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    const select = screen.getByLabelText('Step')
    fireEvent.change(select, { target: { value: 'paid' } })
    fireEvent.change(select, { target: { value: 'handed_out' } })
    expect(spy).toHaveBeenCalledTimes(1)
    await act(async () => undefined) // the request has reached the stub
    release(Response.json({ order: orderAt('PF-20261105-AAAA', 'paid'), restocked: 0 }))
    expect(await screen.findByText('Step saved.')).toBeInTheDocument()
  })

  it('shows the signed-out line for a 403', async () => {
    // Catches a 403 shown as a plain failure.
    stubStep(() => Response.json({}, { status: 403 }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    expect(
      await screen.findByText('Your sign-in has ended. Open this page in a new tab to sign in, then try again.'),
    ).toBeInTheDocument()
  })

  it('cancels with restock through the dialog and says how many items went back', async () => {
    // Catches a cancel that sends restock false while the box is ticked, or no result line.
    const onChanged = vi.fn()
    const spy = stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 3 }))
    renderRow(order, onChanged)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    const dialog = screen.getByRole('dialog', { hidden: true })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText('Order cancelled. 3 items put back in stock.')).toBeInTheDocument()
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({
      number: 'PF-20261105-AAAA',
      from: 'new',
      to: 'cancelled',
      restock: true,
    })
    expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ step: 'cancelled' }))
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('says only "Order cancelled." when nothing was restocked', async () => {
    // Catches "0 items put back in stock".
    stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 0 }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText('Order cancelled.')).toBeInTheDocument()
  })

  it('closes the dialog on a 409 and shows the conflict on the row', async () => {
    // Catches a refused cancel that leaves the dialog open over a changed order.
    stubStep(() => Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'cancelled') }, { status: 409 }))
    renderRow()
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText('This order has been updated. It is now Cancelled.')).toBeInTheDocument()
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('has no step control and no Cancel order on a cancelled order', () => {
    // Catches a way to reopen a final order.
    renderRow(orderAt('PF-20261105-AAAA', 'cancelled'))
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    expect(screen.queryByLabelText('Step')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel order' })).not.toBeInTheDocument()
  })

  it('shows the step as text and an icon, not colour alone', () => {
    // Catches a status that only a colour carries.
    renderRow(orderAt('PF-20261105-AAAA', 'handed_out'))
    expect(screen.getByText('Handed out')).toBeInTheDocument()
  })

  /** Opens the row and its Cancel dialog; returns the dialog. */
  function openDialog() {
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }))
    return screen.getByRole('dialog', { hidden: true })
  }

  it('sends one request for a real double click on Cancel order in the dialog', async () => {
    // Catches two cancels (and two restocks) from one double click.
    let release: (response: Response) => void = () => undefined
    const spy = stubStep(() => new Promise<Response>((resolve) => (release = resolve)))
    renderRow()
    const confirm = within(openDialog()).getByRole('button', { name: 'Cancel order' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(spy).toHaveBeenCalledTimes(1)
    await act(async () => undefined) // the request has reached the stub
    release(Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 3 }))
    expect(await screen.findByText('Order cancelled. 3 items put back in stock.')).toBeInTheDocument()
  })

  it('calls onRestocked once for a cancel answered with restocked 2', async () => { // a restocking cancel is reported once
    // catches: a cancel that put stock back without telling the Items list
    const onRestocked = vi.fn() // the spy
    stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 2 })) // two went back
    renderRow(order, vi.fn(), onRestocked) // the row
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' })) // confirms the cancel in the dialog
    expect(await screen.findByText('Order cancelled. 2 items put back in stock.')).toBeInTheDocument() // the cancel finished
    expect(onRestocked).toHaveBeenCalledTimes(1) // called once
  })

  it('does not call onRestocked for a cancel with restocked 0', async () => { // a cancel with nothing put back is not reported
    // catches: a reload after a cancel that changed no stock
    const onRestocked = vi.fn() // the spy
    stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 0 })) // nothing went back
    renderRow(order, vi.fn(), onRestocked) // the row
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' })) // confirms the cancel in the dialog
    expect(await screen.findByText('Order cancelled.')).toBeInTheDocument() // the cancel finished
    expect(onRestocked).not.toHaveBeenCalled() // not called
  })

  it('does not call onRestocked for a step change', async () => { // a plain step change is not reported
    // catches: the callback firing on any changed answer, not only a restocking cancel
    const onRestocked = vi.fn() // the spy
    stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'paid'), restocked: 0 })) // a plain step
    renderRow(order, vi.fn(), onRestocked) // the row
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ })) // opens the row
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } }) // picks Paid
    expect(await screen.findByText('Step saved.')).toBeInTheDocument() // the step finished
    expect(onRestocked).not.toHaveBeenCalled() // not called
  })

  it.each([ // the three failing answers
    ['a conflict', () => Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'cancelled') }, { status: 409 })], // a failing answer
    ['a 500', () => Response.json({}, { status: 500 })], // a failing answer
    ['a 403', () => Response.json({}, { status: 403 })], // a failing answer
  ])('does not call onRestocked after %s', async (_name, answer) => { // runs once per failing answer
    // catches: a reload after a cancel that never restocked
    const onRestocked = vi.fn() // the spy
    const spy = stubStep(answer) // the failing answer
    renderRow(order, vi.fn(), onRestocked) // the row
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' })) // confirms the cancel in the dialog
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1)) // called once
    await act(async () => undefined) // the answer is handled
    expect(onRestocked).not.toHaveBeenCalled() // not called
  })

  it('calls onRestocked once for a double click on Cancel order', async () => { // two clicks send and report one cancel
    // catches: two reloads from one double click
    const onRestocked = vi.fn() // the spy
    const spy = stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 3 })) // three went back
    renderRow(order, vi.fn(), onRestocked) // the row
    const confirm = within(openDialog()).getByRole('button', { name: 'Cancel order' }) // confirms the cancel
    fireEvent.click(confirm) // the first click sends the cancel
    fireEvent.click(confirm) // the second click lands while it is in flight and sends nothing
    expect(await screen.findByText('Order cancelled. 3 items put back in stock.')).toBeInTheDocument() // the cancel finished
    expect(spy).toHaveBeenCalledTimes(1) // called once
    expect(onRestocked).toHaveBeenCalledTimes(1) // called once
  })

  it('keeps the dialog open with a failure line when the cancel fails', async () => {
    // Catches a failed cancel with no feedback.
    stubStep(() => Response.json({}, { status: 500 }))
    renderRow()
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText("The order wasn't cancelled. Try again.")).toBeInTheDocument()
    expect(document.querySelector('dialog')).not.toBeNull()
  })

  it('shows the signed-out line in the dialog for a 403 on the cancel', async () => {
    // Catches a 403 on a cancel shown as a plain failure.
    stubStep(() => Response.json({}, { status: 403 }))
    renderRow()
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' }))
    expect(
      await screen.findByText('Your sign-in has ended. Open this page in a new tab to sign in, then try again.'),
    ).toBeInTheDocument()
    expect(document.querySelector('dialog')).not.toBeNull()
  })

  it('closes on a 409 after a dropped first attempt and a retry', async () => {
    // Catches a retry after a network drop that lands on an already-cancelled order and stays stuck.
    let calls = 0
    const spy = vi.fn(() => {
      calls += 1
      return calls === 1
        ? Promise.reject(new TypeError('network'))
        : Promise.resolve(Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'cancelled') }, { status: 409 }))
    })
    vi.stubGlobal('fetch', spy)
    renderRow()
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText("The order wasn't cancelled. Try again.")).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Cancel order' }))
    expect(await screen.findByText('This order has been updated. It is now Cancelled.')).toBeInTheDocument()
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('puts focus on the row header, not the page, after a completed cancel', async () => {
    // Catches focus dropping to the top of the page when the Cancel order button leaves.
    stubStep(() => Response.json({ order: orderAt('PF-20261105-AAAA', 'cancelled'), restocked: 3 }))
    function Host() {
      const [value, setValue] = useState(order)
      return (
        <ul>
          <OrderRow order={value} onChanged={setValue} onGone={vi.fn()} />
        </ul>
      )
    }
    render(<Host />)
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' }))
    await screen.findByText('Order cancelled. 3 items put back in stock.')
    await waitFor(() => expect(screen.getByRole('button', { name: /PF-20261105-AAAA/ })).toHaveFocus())
  })

  const handedOut = orderAt('PF-20261105-AAAA', 'handed_out') // an order that can be deleted
  const deletedAnswer = () => Response.json({ deletedNumber: 'PF-20261105-AAAA' }) // the Worker's success
  const gone = () => Response.json({ error: 'not-found' }, { status: 404 }) // the Worker's answer for a deleted order

  /** Opens the row and its Delete order dialog; returns the dialog. */
  function openDelete() {
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' }))
    return screen.getByRole('dialog', { hidden: true })
  }

  /** Presses Delete order inside the open dialog. */
  const confirmDelete = () => fireEvent.click(within(screen.getByRole('dialog', { hidden: true })).getByRole('button', { name: 'Delete order' }))

  const offered = [['new', false], ['paid', false], ['handed_out', true], ['cancelled', true]] as const // which steps can be deleted

  it('has a rule here for every order step', () => { // the table below is complete
    // catches: a new step that no test decides about
    expect(offered.map(([step]) => step)).toEqual([...ORDER_STEPS])
  })

  it.each(offered)('at %s offers Delete order: %s', (step, shown) => { // one case per step
    // catches: an order still owed offered for deletion, or a finished one that cannot be deleted
    renderRow(orderAt('PF-20261105-AAAA', step))
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    expect(screen.queryByRole('button', { name: 'Delete order' }) !== null).toBe(shown)
  })

  it.each(['handed_out', 'cancelled'] as const)('deletes a %s order once for a double click, and reports it gone', async (step) => { // success
    // catches: a wrong step sent, two requests, or a delete that is never reported
    const onGone = vi.fn()
    const onRestocked = vi.fn()
    const spy = stubStep(deletedAnswer)
    renderRow(orderAt('PF-20261105-AAAA', step), vi.fn(), onRestocked, onGone)
    openDelete()
    confirmDelete()
    fireEvent.click(screen.getByRole('button', { name: 'Deleting…' }))
    await waitFor(() => expect(onGone).toHaveBeenCalledWith('PF-20261105-AAAA', 'deleted'))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][0]).toBe('/api/orders/delete')
    expect(JSON.parse(spy.mock.calls[0][1]?.body as string)).toEqual({ number: 'PF-20261105-AAAA', step })
    expect(onGone).toHaveBeenCalledTimes(1)
    expect(onRestocked).not.toHaveBeenCalled()
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('sends once when Delete order is pressed twice before the dialog redraws', async () => { // two presses in one turn
    // catches: a second request sent while the dialog does not read "Deleting…" yet
    const spy = stubStep(deletedAnswer) // answers every request, so a second one would be counted
    const onGone = vi.fn() // counts the reports
    renderRow(handedOut, vi.fn(), vi.fn(), onGone) // a finished order
    const dialog = openDelete() // the open dialog
    const button = within(dialog).getByRole('button', { name: 'Delete order' }) // the red button
    await act(async () => { // holds the redraw back until both presses are in
      fireEvent.click(button) // first press
      fireEvent.click(button) // second press, on the same drawing
    })
    expect(spy).toHaveBeenCalledTimes(1) // one request
    expect(onGone).toHaveBeenCalledTimes(1) // one report
  })

  it('logs nothing about the buyer through a dropped, refused, conflicting and successful delete', async () => { // every outcome of one dialog
    // catches: an order or an answer written to the console on the way through a delete
    const spies = (['log', 'error', 'warn', 'info', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined)) // these five
    const answers = [ // one per press
      () => Promise.reject(new TypeError('network')), // dropped
      () => Response.json({ error: 'forbidden' }, { status: 403 }), // sign-in ended
      () => Response.json({ error: 'conflict', order: { ...orderAt('PF-20261105-AAAA', 'paid'), buyer: null } }, { status: 409 }), // a wrong shape
      () => Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'cancelled') }, { status: 409 }), // a real conflict, with the buyer in it
      deletedAnswer, // success
    ]
    const spy = stubStep(() => answers[spy.mock.calls.length - 1]()) // answers in turn
    const onGone = vi.fn() // hears the success
    renderRow(handedOut, vi.fn(), vi.fn(), onGone) // the row keeps the same order
    openDelete() // first dialog
    for (const press of [1, 2, 3, 4]) { // the failures and the conflict
      await act(async () => confirmDelete()) // press and let the answer land
      expect(spy).toHaveBeenCalledTimes(press) // it was sent
    }
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' })) // the conflict closed the dialog, so open another
    await act(async () => confirmDelete()) // the success
    expect(onGone).toHaveBeenCalledWith('PF-20261105-AAAA', 'deleted') // the last answer was read
    const logged = JSON.stringify(spies.map((method) => method.mock.calls)) // everything printed
    for (const value of Object.values(order.buyer)) expect(logged).not.toContain(value) // no name, email or phone
    spies.forEach((method) => method.mockRestore()) // the console again
  })

  it('closes the dialog on a 409, shows the current step and puts focus on the row header', async () => { // conflict
    // catches: a refused delete left open over a changed order, or focus lost with the button
    stubStep(() => Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', 'paid') }, { status: 409 }))
    const onGone = vi.fn()
    function Host() {
      const [value, setValue] = useState(handedOut)
      return (
        <ul>
          <OrderRow order={value} onChanged={setValue} onGone={onGone} />
        </ul>
      )
    }
    render(<Host />)
    openDelete()
    confirmDelete()
    expect(await screen.findByText('This order has been updated. It is now Paid.')).toBeInTheDocument()
    expect(document.querySelector('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete order' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /PF-20261105-AAAA/ })).toHaveFocus())
    expect(onGone).not.toHaveBeenCalled()
  })

  it.each([ // the two failures that keep the dialog
    ['a 403', () => Response.json({}, { status: 403 }), 'Your sign-in has ended. Open this page in a new tab to sign in, then try again.'],
    ['a dropped request', () => Promise.reject(new TypeError('network')), "The order wasn't deleted. Try again."],
  ])('keeps the dialog open with its line after %s, and a retry deletes', async (_name, failure, line) => { // retry
    // catches: a failure that closes the dialog, says nothing, or leaves it stuck busy
    let fail = true
    const onGone = vi.fn()
    stubStep(() => (fail ? failure() : deletedAnswer()))
    renderRow(handedOut, vi.fn(), vi.fn(), onGone)
    openDelete()
    confirmDelete()
    expect(await screen.findByText(line)).toBeInTheDocument()
    expect(document.querySelector('dialog')).not.toBeNull()
    expect(onGone).not.toHaveBeenCalled()
    fail = false
    confirmDelete()
    await waitFor(() => expect(onGone).toHaveBeenCalledWith('PF-20261105-AAAA', 'deleted'))
  })

  it('opens a fresh dialog, with no old failure line, after Keep order', async () => { // the way back
    // catches: the last attempt's failure shown on a new try
    stubStep(() => Response.json({}, { status: 500 }))
    renderRow(handedOut)
    openDelete()
    confirmDelete()
    await screen.findByText("The order wasn't deleted. Try again.")
    fireEvent.click(screen.getByRole('button', { name: 'Keep order' }))
    expect(document.querySelector('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' }))
    expect(screen.queryByText("The order wasn't deleted. Try again.")).not.toBeInTheDocument()
  })

  it('reports an order already deleted when a step change answers 404', async () => { // step change on a deleted order
    // catches: a Try again that can never work
    const onGone = vi.fn()
    stubStep(gone)
    renderRow(order, vi.fn(), vi.fn(), onGone)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    fireEvent.change(screen.getByLabelText('Step'), { target: { value: 'paid' } })
    await waitFor(() => expect(onGone).toHaveBeenCalledWith('PF-20261105-AAAA', 'already-deleted'))
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('reports an order already deleted when a cancel answers 404, and closes the dialog', async () => { // cancel on a deleted order
    // catches: a cancel dialog left open over an order that is gone
    const onGone = vi.fn()
    stubStep(gone)
    renderRow(order, vi.fn(), vi.fn(), onGone)
    fireEvent.click(within(openDialog()).getByRole('button', { name: 'Cancel order' }))
    await waitFor(() => expect(onGone).toHaveBeenCalledWith('PF-20261105-AAAA', 'already-deleted'))
    expect(document.querySelector('dialog')).toBeNull()
  })

  /**
   * Renders an opened row that keeps the order the Worker answers, with its step save held.
   * @param start the order shown first
   * @return answers the held save, and the Step select
   */
  function renderHeldSave(start = handedOut) {
    let answer: (response: Response) => void = () => undefined // answers the held save
    stubStep(() => new Promise<Response>((resolve) => (answer = resolve)))
    function Host() {
      const [value, setValue] = useState(start)
      return (
        <ul>
          <OrderRow order={value} onChanged={setValue} onGone={vi.fn()} />
        </ul>
      )
    }
    render(<Host />)
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    return {
      select: screen.getByLabelText('Step'),
      answer: async (response: Response) => {
        await act(async () => undefined) // the request has reached the stub
        await act(async () => answer(response))
      },
    }
  }

  const button = (name: string) => screen.getByRole('button', { name }) // an action on the opened row

  it('opens no Delete order dialog while a step save runs, and offers none once the order is Paid', async () => { // delete during a save
    // catches: a dialog stuck on "Deleting…" with nothing sent, left open over a Paid order
    const save = renderHeldSave()
    fireEvent.change(save.select, { target: { value: 'paid' } })
    const remove = button('Delete order')
    expect(remove).toHaveAttribute('aria-disabled', 'true')
    remove.focus()
    fireEvent.click(remove)
    expect(document.querySelector('dialog')).toBeNull()
    expect(remove).toHaveFocus() // not `disabled`, which would drop it
    await save.answer(Response.json({ order: orderAt('PF-20261105-AAAA', 'paid'), restocked: 0 }))
    expect(document.querySelector('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete order' })).not.toBeInTheDocument()
  })

  it('opens no Cancel dialog while a step save runs, and opens it once the save has answered', async () => { // cancel during a save
    // catches: a Cancel dialog stuck on "Cancelling…" that cannot be closed
    const save = renderHeldSave(order)
    fireEvent.change(save.select, { target: { value: 'paid' } })
    const cancel = button('Cancel order')
    expect(cancel).toHaveAttribute('aria-disabled', 'true')
    cancel.focus()
    fireEvent.click(cancel)
    expect(document.querySelector('dialog')).toBeNull()
    expect(cancel).toHaveFocus()
    await save.answer(Response.json({ order: orderAt('PF-20261105-AAAA', 'paid'), restocked: 0 }))
    expect(button('Cancel order')).toHaveAttribute('aria-disabled', 'false')
    fireEvent.click(button('Cancel order'))
    expect(document.querySelector('dialog')).not.toBeNull()
  })

  it.each(['Delete order', 'Cancel order'])('lets %s work again after a step save fails', async (name) => { // after a failure
    // catches: a button left dead once the save has failed
    const save = renderHeldSave()
    fireEvent.change(save.select, { target: { value: 'paid' } })
    expect(button(name)).toHaveAttribute('aria-disabled', 'true')
    await save.answer(Response.json({}, { status: 500 }))
    expect(button(name)).toHaveAttribute('aria-disabled', 'false')
    fireEvent.click(button(name))
    expect(document.querySelector('dialog')).not.toBeNull()
  })

  it('opens no Delete order dialog while the list loads a new query, and leaves Cancel order as it is', () => { // a dimmed list
    // catches: a delete started on a row that the coming page may take away with its outcome
    render(
      <ul>
        <OrderRow order={handedOut} onChanged={vi.fn()} onGone={vi.fn()} listLoading />
      </ul>,
    )
    fireEvent.click(screen.getByRole('button', { name: /PF-20261105-AAAA/ }))
    expect(button('Delete order')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(button('Delete order'))
    expect(document.querySelector('dialog')).toBeNull()
    expect(button('Cancel order')).toHaveAttribute('aria-disabled', 'false')
  })

  const rowHeader = () => screen.getByRole('button', { name: /PF-20261105-AAAA/ }) // the disclosure button
  const saved = (step: 'new' | 'paid') => Response.json({ order: orderAt('PF-20261105-AAAA', step), restocked: 0 }) // a saved step
  const moved = (step: 'new' | 'cancelled') => // another admin got there first
    Response.json({ error: 'conflict', order: orderAt('PF-20261105-AAAA', step) }, { status: 409 })

  it.each([ // answers that take a focused action off the row
    ['Delete order', 'a saved Paid step', () => saved('paid')],
    ['Delete order', 'a 409 that says New', () => moved('new')],
    ['Cancel order', 'a 409 that says Cancelled', () => moved('cancelled')],
  ])('moves focus from %s to the row header when %s removes the button', async (name, _answer, response) => { // button gone
    // catches: focus dropped to the top of the page with the button that held it
    const save = renderHeldSave()
    fireEvent.change(save.select, { target: { value: 'paid' } })
    button(name).focus()
    await save.answer(response())
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    expect(rowHeader()).toHaveFocus()
  })

  it.each([ // answers that change the step and leave the focused action on the row
    ['Cancel order', 'a saved Paid step', () => saved('paid')],
    ['Delete order', 'a 409 that says Cancelled', () => moved('cancelled')],
  ])('leaves focus on %s when %s keeps the button', async (name, _answer, response) => { // button stays
    // catches: focus pulled to the row header from a button that is still there
    const save = renderHeldSave()
    fireEvent.change(save.select, { target: { value: 'paid' } })
    button(name).focus()
    await save.answer(response())
    expect(button(name)).toHaveFocus()
  })
})
