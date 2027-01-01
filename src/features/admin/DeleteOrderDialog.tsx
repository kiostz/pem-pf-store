// The Delete order dialog: asks before an order is removed for good, with focus on "Keep order" so Enter never deletes by accident.

import { useEffect, useRef } from 'react' // the dialog element and the focus
import { ACTION_BOX } from '@/shared/ui/button-box.ts' // the shared 44 px pill action
import { SHEET_BOX, SOFT_BUTTON } from './admin-boxes.ts' // the sheet shape and the quiet button

/**
 * Draws the dialog.
 * @param number the order to delete
 * @param busy true while the delete runs: Delete order reads "Deleting…" and does nothing
 * @param error a line to show after a failed delete, or null
 * @param onConfirm called by Delete order
 * @param onCancel called by Keep order, Escape and a tap on the backdrop
 * @return a modal dialog
 */
export function DeleteOrderDialog({
  number,
  busy,
  error,
  onConfirm,
  onCancel,
}: {
  number: string // the order number
  busy: boolean // a delete is running
  error: string | null // the failure line
  onConfirm: () => void // Delete order
  onCancel: () => void // Keep order
}) {
  const dialog = useRef<HTMLDialogElement>(null) // the element
  const keep = useRef<HTMLButtonElement>(null) // the safe action

  // Opens as a modal and puts focus on the safe action; returns focus to what held it when this goes away.
  useEffect(() => {
    const element = dialog.current // the dialog
    const opener = document.activeElement as HTMLElement | null // what held focus before
    if (element !== null && !element.open) element.showModal() // modal: traps focus, closes on Escape
    keep.current?.focus() // Keep order first
    return () => {
      if (opener?.isConnected) opener.focus() // back to where the admin was, unless that left the page
    }
  }, [])

  return (
    <dialog
      ref={dialog} // opened above
      aria-labelledby="delete-order-title" // its name
      onCancel={(event) => busy && event.preventDefault()} // Escape does nothing while the delete runs
      onClose={() => {
        if (!busy) onCancel() // Escape closes it natively
        else if (dialog.current && !dialog.current.open) {
          dialog.current.showModal() // a second Escape mid-request: reopen so the outcome is seen
          keep.current?.focus() // focus on the safe action again
        }
      }}
      onClick={(event) => event.target === dialog.current && !busy && onCancel()} // a tap on the backdrop
      className={SHEET_BOX}
    >
      <h2 id="delete-order-title" className="text-lg font-bold">
        {`Delete ${number}?`}
      </h2>
      <p className="text-text-muted mt-2">
        The order and the buyer&apos;s details are removed from the store&apos;s database. This can&apos;t be undone. The order email stays in the
        club inbox.
      </p>
      {error !== null && (
        <p role="alert" className="text-danger mt-3">
          {error}
        </p>
      )}
      {/* Keep order first in reading order and focused; Delete order is the danger action. */}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button
          type="button" // not a form submit
          ref={keep} // focused on open
          aria-disabled={busy} // the answer is on its way
          onClick={() => !busy && onCancel()} // does nothing while busy
          className={`${SOFT_BUTTON} aria-disabled:opacity-60`} // dimmed while the delete runs
        >
          Keep order
        </button>
        <button
          type="button" // not a form submit
          aria-disabled={busy} // a second click is ignored
          onClick={() => !busy && onConfirm()} // does nothing while busy
          className={`${ACTION_BOX} bg-danger text-bg-app px-5 aria-disabled:opacity-60`} // red is for this alone; the page colour as lettering holds contrast in both themes
        >
          {busy ? 'Deleting…' : 'Delete order'}
        </button>
      </div>
    </dialog>
  )
}
