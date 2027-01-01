// Tests for the Delete order dialog: focus, the words, one request, and holding its ground while the delete runs.

import { fireEvent, render, screen } from '@testing-library/react' // rendering and events
import { describe, expect, it, vi } from 'vitest' // test API
import { DeleteOrderDialog } from './DeleteOrderDialog.tsx' // the code under test

const NUMBER = 'PF-20261105-ABCD' // the order being deleted

/**
 * Draws the dialog.
 * @param props the props that differ from an idle dialog
 * @return the dialog element
 */
function dialogWith(props: { busy?: boolean; error?: string | null; onConfirm?: () => void; onCancel?: () => void }) {
  return (
    <DeleteOrderDialog number={NUMBER} busy={false} error={null} onConfirm={vi.fn()} onCancel={vi.fn()} {...props} />
  )
}

const dialogElement = () => document.querySelector('dialog') as HTMLDialogElement // the modal box

describe('DeleteOrderDialog', () => {
  it('puts focus on Keep order, names the order and says what stays in the club inbox', () => { // the words
    // catches: focus on the red button, or a text that does not say what is removed and what is not
    render(dialogWith({}))
    expect(screen.getByRole('heading', { name: 'Delete PF-20261105-ABCD?' })).toBeInTheDocument()
    expect(
      screen.getByText(
        "The order and the buyer's details are removed from the store's database. This can't be undone. The order email stays in the club inbox.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep order' })).toHaveFocus()
    expect(dialogElement()).toHaveAccessibleName('Delete PF-20261105-ABCD?')
  })

  it('confirms once for a double click, and shows the failure line', () => { // one request
    // catches: two deletes from one double click, or a silent failure
    const onConfirm = vi.fn()
    const { rerender } = render(dialogWith({ onConfirm }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete order' }))
    rerender(dialogWith({ onConfirm, busy: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Deleting…' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    rerender(dialogWith({ onConfirm, error: "The order wasn't deleted. Try again." }))
    expect(screen.getByRole('alert')).toHaveTextContent("The order wasn't deleted. Try again.")
  })

  it('closes by Keep order, Escape and the backdrop when idle, and never deletes that way', () => { // the ways back
    // catches: a way out that deletes, or one that does nothing
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(dialogWith({ onConfirm, onCancel }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep order' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent(dialogElement(), new Event('close')) // what Escape fires
    expect(onCancel).toHaveBeenCalledTimes(2)
    fireEvent.click(dialogElement()) // the backdrop
    expect(onCancel).toHaveBeenCalledTimes(3)
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('ignores Escape, Keep order and the backdrop while the delete runs', () => { // busy
    // catches: a dialog that closes mid-request and hides the outcome
    const onCancel = vi.fn()
    render(dialogWith({ busy: true, onCancel }))
    const escape = new Event('cancel', { cancelable: true })
    fireEvent(dialogElement(), escape)
    expect(escape.defaultPrevented).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Keep order' }))
    fireEvent.click(dialogElement())
    expect(onCancel).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Keep order' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('opens again with focus on Keep order when a second Escape closes it mid-delete', () => { // Chrome's second Escape
    // catches: the dialog closing without a cancel event and hiding a failed delete
    const onCancel = vi.fn()
    render(dialogWith({ busy: true, onCancel }))
    screen.getByRole('button', { name: 'Deleting…' }).focus() // focus has moved off Keep order
    dialogElement().close() // the browser closes it
    fireEvent(dialogElement(), new Event('close'))
    expect(onCancel).not.toHaveBeenCalled()
    expect(dialogElement().open).toBe(true)
    expect(screen.getByRole('button', { name: 'Keep order' })).toHaveFocus()
  })

  it('gives focus back to what held it when it goes away', () => { // focus return
    // catches: focus dropped to the top of the page after Keep order
    const opener = document.createElement('button') // stands for the row's Delete order
    document.body.append(opener)
    opener.focus()
    const { unmount } = render(dialogWith({}))
    unmount()
    expect(opener).toHaveFocus()
    opener.remove()
  })
})
