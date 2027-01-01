// The admin page's calls to the Admin Worker: load a page of items, load the meta, save changes, add and delete, each answer reduced to a kind the screen can act on.

import type {
  AdminClub,
  AdminItem,
  AdminMeta,
  AdminOrder,
  ClubEdit,
  ClubFields,
  ClubOrder,
  ClubRemove,
  DeleteRequest,
  ItemChange,
  OrderDelete,
  NewItem,
  OrderStep,
  PriceSettings,
  PricesChange,
  StepChange,
} from '../../../workers/admin/src/admin-types.ts' // the shared shapes

// The three sorts the Worker offers.
export type ItemSort = 'changed' | 'newest' | 'name'
// What one page request asks.
export type PageRequest = {
  sort: ItemSort // the order
  q: string // search words, empty for none
  category: string | null // one category, null for all
  cursor: string | null // the Worker's cursor, null for the first page
  signal?: AbortSignal // aborts a request a newer one replaces
}
// The result of loading a page.
export type LoadPageResult =
  | { kind: 'ok'; items: AdminItem[]; nextCursor: string | null }
  | { kind: 'signed-out' }
  | { kind: 'error' }
// The result of loading the meta.
export type LoadMetaResult =
  { kind: 'ok'; meta: AdminMeta } | { kind: 'signed-out' } | { kind: 'error' }
// The result of sending changes.
export type SendResult =
  | { kind: 'saved'; items: AdminItem[] }
  | { kind: 'conflict'; items: AdminItem[]; deletedIds: string[] }
  | { kind: 'name-taken'; ids: string[] }
  | { kind: 'signed-out' }
  | { kind: 'error' }
// The result of adding an item.
export type AddResult =
  | { kind: 'added'; item: AdminItem }
  | { kind: 'name-taken' | 'id-taken' | 'signed-out' | 'error' }
// The result of uploading a picture.
export type PictureResult =
  | { kind: 'saved'; item: AdminItem }
  | { kind: 'conflict'; items: AdminItem[]; deletedIds: string[] }
  | { kind: 'signed-out' | 'error' }
// The result of deleting an item.
export type DeleteResult =
  | { kind: 'deleted'; deletedId: string }
  | { kind: 'conflict'; items: AdminItem[] }
  | { kind: 'built-in' | 'signed-out' | 'error' }

/**
 * Checks one value is a row of the Worker's list.
 * @param value anything
 * @return true for an object with every field in the right type
 */
function isAdminItem(value: unknown): value is AdminItem {
  if (typeof value !== 'object' || value === null) return false // not an object
  const row = value as Record<string, unknown> // read by field
  return (
    typeof row.id === 'string' && // the id
    typeof row.name === 'string' && // the name
    typeof row.category === 'string' && // the category
    (row.subcategoryId === null || (Number.isInteger(row.subcategoryId) && (row.subcategoryId as number) > 0)) && // no subcategory or a positive id
    (row.subcategory === null || typeof row.subcategory === 'string') && // no name or a name
    (row.subcategoryId === null) === (row.subcategory === null) && // both set or both null
    (row.image === null || typeof row.image === 'string') && // an R2 key or none
    (row.status === 'active' || row.status === 'hidden') && // the status
    Number.isInteger(row.stock) && // a whole number, never text
    Number.isInteger(row.priceCents) && // whole cents
    typeof row.clubAdded === 'boolean' && // Club-added or built in
    typeof row.createdAt === 'string' && // an ISO time
    typeof row.modifiedAt === 'string' // an ISO time
  )
}

/**
 * Checks a value is a list of rows.
 * @param value anything
 * @return true when every entry is a row
 */
const isItemList = (value: unknown): value is AdminItem[] =>
  Array.isArray(value) && value.every(isAdminItem) // an array of rows

/**
 * Checks a value is a list of texts.
 * @param value anything
 * @return true for an array of strings
 */
const isTextList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string') // strings only

/**
 * Checks a value is the subcategory lists of the meta answer.
 * @param value anything
 * @return true for an object whose every value is a list of `{ id, name }`
 */
const isSubcategoryLists = (value: unknown): boolean => // an object of lists
  typeof value === 'object' && value !== null && !Array.isArray(value) && // a plain object
  Object.values(value).every( // every category's list
    (list) => // one category's list
      Array.isArray(list) && // a list
      list.every( // whose entries
        (entry) => // are
          typeof entry === 'object' && entry !== null && Number.isInteger(entry.id) && typeof entry.name === 'string', // objects with an integer id and a text name
      ),
  ) // each list holds `{ id: integer, name: string }`

/**
 * Reads a field of an unknown answer.
 * @param body the parsed answer
 * @param key the field
 * @return the field's value, or undefined when the answer is not an object
 */
const field = (body: unknown, key: string): unknown =>
  typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)[key]
    : undefined // one level only

/**
 * Tells whether an answer means the Access session has gone.
 * @param response the answer
 * @return true for a blocked redirect (an Access login) or a 403
 */
const isSignedOut = (response: Response): boolean =>
  response.type === 'opaqueredirect' || response.status === 403 // both mean "sign in again"

/**
 * Sends a request without following an Access redirect and reads the JSON answer.
 * @param path the Worker route
 * @param init the extra fetch options
 * @return the status and parsed body, `signed-out`, or null for a network failure
 */
async function call(
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: unknown } | 'signed-out' | null> {
  try {
    const response = await fetch(path, {
      redirect: 'manual',
      credentials: 'same-origin',
      ...init,
    }) // never follow an Access redirect
    if (isSignedOut(response)) return 'signed-out' // the session ended
    return {
      status: response.status,
      body: await response.json().catch(() => null),
    } // the answer, if it is JSON
  } catch {
    return null // a network failure or an aborted request
  }
}

/**
 * Sends a JSON write.
 * @param path the Worker route
 * @param body the JSON body
 * @return as `call`
 */
const post = (path: string, body: unknown, signal?: AbortSignal) =>
  call(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal, // only a write through postWithLimit sets one
  }) // the Worker refuses anything but JSON

const WRITE_TIMEOUT_MS = 15_000 // how long a club or settings write, or an order delete, may wait for its answer

/**
 * Sends a write that gives up after 15 s, so the sheet, form or dialog that waits for it can close again.
 * @param path the Worker route
 * @param body the JSON body
 * @return as `call`; null (the failure line) when the time ran out
 */
async function postWithLimit(path: string, body: unknown) {
  const controller = new AbortController() // stops the request
  const timer = setTimeout(() => controller.abort(), WRITE_TIMEOUT_MS) // the limit
  try {
    return await post(path, body, controller.signal) // the request
  } finally {
    clearTimeout(timer) // answered or failed in time
  }
}

/**
 * Loads one page of items.
 * @param request the sort, search, category and cursor
 * @return the page, signed-out, or error
 */
export async function loadItemPage(
  request: PageRequest,
): Promise<LoadPageResult> {
  const query = new URLSearchParams({ sort: request.sort }) // the sort always goes
  if (request.q !== '') query.set('q', request.q) // an empty search is left out
  if (request.category !== null) query.set('category', request.category) // all categories is left out
  if (request.cursor !== null) query.set('cursor', request.cursor) // the first page has none
  const answer = await call(`/api/items?${query}`, { signal: request.signal }) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null || answer.status !== 200) return { kind: 'error' } // the Worker or the network failed
  const items = field(answer.body, 'items') // the rows
  const nextCursor = field(answer.body, 'nextCursor') // where the next page starts
  if (
    !isItemList(items) ||
    (typeof nextCursor !== 'string' && nextCursor !== null)
  )
    return { kind: 'error' } // a wrong shape is an error
  return { kind: 'ok', items, nextCursor } // the page
}

/**
 * Loads the currency, default price and category list.
 * @return the meta, signed-out, or error
 */
export async function loadMeta(): Promise<LoadMetaResult> {
  const answer = await call('/api/meta') // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null || answer.status !== 200) return { kind: 'error' } // failed
  const body = answer.body // what came back
  if (
    typeof field(body, 'currency') !== 'string' ||
    !Number.isInteger(field(body, 'defaultPriceCents')) ||
    !isTextList(field(body, 'categories')) || // the category names are text
    !isSubcategoryLists(field(body, 'subcategories')) // the picker's lists
  )
    return { kind: 'error' } // a wrong shape is an error
  return { kind: 'ok', meta: body as AdminMeta } // checked above
}

/**
 * Sends the changes in one save.
 * @param changes the changes, each with its `from` and `to`
 * @return saved rows, a conflict, a taken name, signed-out, or error
 */
export async function sendItemChanges(
  changes: ItemChange[],
): Promise<SendResult> {
  const answer = await post('/api/items/changes', { changes }) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const items = field(answer.body, 'items') // the rows it carries
  if (answer.status === 200 && isItemList(items))
    return { kind: 'saved', items } // written
  if (
    answer.status === 409 &&
    field(answer.body, 'error') === 'name-taken' &&
    isTextList(field(answer.body, 'ids'))
  )
    return { kind: 'name-taken', ids: field(answer.body, 'ids') as string[] } // nothing written
  if (
    answer.status === 409 &&
    isItemList(items) &&
    isTextList(field(answer.body, 'deletedIds'))
  )
    return {
      kind: 'conflict',
      items,
      deletedIds: field(answer.body, 'deletedIds') as string[],
    } // nothing written
  return { kind: 'error' } // anything else
}

/**
 * Adds an item; it is saved at once.
 * @param input the name, category and price
 * @return the added row, a refusal kind, signed-out, or error
 */
export async function addItem(input: NewItem): Promise<AddResult> {
  const answer = await post('/api/items', input) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const item = field(answer.body, 'item') // the new row
  if (answer.status === 201 && isAdminItem(item))
    return { kind: 'added', item } // created
  const code = field(answer.body, 'error') // the Worker's code
  if (answer.status === 409 && (code === 'name-taken' || code === 'id-taken'))
    return { kind: code } // the two refusals
  return { kind: 'error' } // anything else
}

/**
 * Deletes a Club-added item the admin saw unchanged.
 * @param request the id and the row as seen
 * @return deleted, a conflict with the current row, built-in, signed-out, or error
 */
export async function deleteItem(
  request: DeleteRequest,
): Promise<DeleteResult> {
  const answer = await post('/api/items/delete', request) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const deletedId = field(answer.body, 'deletedId') // the id on success
  const items = field(answer.body, 'items') // the current rows on a conflict
  if (answer.status === 200 && typeof deletedId === 'string')
    return { kind: 'deleted', deletedId } // gone
  if (answer.status === 409 && isItemList(items))
    return { kind: 'conflict', items } // changed since viewing
  if (answer.status === 400 && field(answer.body, 'error') === 'built-in')
    return { kind: 'built-in' } // never deleted
  return { kind: 'error' } // anything else
}

/**
 * Uploads an item's new picture; it is live at once.
 * @param id the item's id
 * @param seen the picture key the admin saw, null when the item had none
 * @param picture the resized picture, WebP or PNG
 * @return the saved row, a conflict with the current rows, signed-out, or error
 */
export async function uploadPicture(
  id: string,
  seen: string | null,
  picture: Blob,
): Promise<PictureResult> {
  const query = new URLSearchParams({ id, seen: seen ?? '' }) // an empty seen means no picture
  const answer = await call(`/api/items/picture?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': picture.type },
    body: picture,
  }) // the bytes, typed as the Worker expects
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const item = field(answer.body, 'item') // the saved row
  if (answer.status === 200 && isAdminItem(item)) return { kind: 'saved', item } // stored
  const items = field(answer.body, 'items') // the current rows on a conflict
  const deletedIds = field(answer.body, 'deletedIds') // the ids another admin deleted
  if (answer.status === 409 && isItemList(items) && isTextList(deletedIds))
    return { kind: 'conflict', items, deletedIds } // nothing stored
  return { kind: 'error' } // anything else
}

// The 403 line the order and settings screens share.
export const SIGNED_OUT_NOTE =
  'Your sign-in has ended. Open this page in a new tab to sign in, then try again.'

// The order number's shape: PF, a date, and four characters without 0, O, 1, I or L (the Worker's alphabet).
const ORDER_NUMBER = /^PF-\d{8}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/
const STEPS: readonly string[] = ['new', 'paid', 'handed_out', 'cancelled'] // every step

/**
 * Checks a typed text is an order number.
 * @param text the text, already upper-cased
 * @return true for a well-formed number
 */
export const isOrderNumber = (text: string): boolean => ORDER_NUMBER.test(text) // the Worker's pattern

// What one order page request asks.
export type OrderPageRequest = {
  step: OrderStep | null // one step, null for all
  number: string | null // one order number, null for the list
  cursor: string | null // the Worker's cursor, null for the first page
  signal?: AbortSignal // aborts a request a newer one replaces
}
// The result of loading an order page.
export type LoadOrdersResult =
  | { kind: 'ok'; orders: AdminOrder[]; nextCursor: string | null }
  | { kind: 'signed-out' | 'error' }
// The result of a step change.
export type ChangeStepResult =
  | { kind: 'changed'; order: AdminOrder; restocked: number }
  | { kind: 'conflict'; order: AdminOrder }
  | { kind: 'not-found' | 'signed-out' | 'error' }
// The result of deleting an order; `deleted` also when it was already gone.
export type DeleteOrderResult =
  | { kind: 'deleted' }
  | { kind: 'conflict'; order: AdminOrder }
  | { kind: 'signed-out' | 'error' }
// The result of loading or saving the settings.
export type SettingsCallResult =
  | { kind: 'ok' | 'conflict'; orderEmailOn: boolean }
  | { kind: 'signed-out' | 'error' }

/**
 * Checks one value is an order of the Worker's list.
 * @param value anything
 * @return true for an object with every field in the right type
 */
function isAdminOrder(value: unknown): value is AdminOrder {
  if (typeof value !== 'object' || value === null) return false // not an object
  const row = value as Record<string, unknown> // read by field
  const buyer = row.buyer as Record<string, unknown> | null // the details; null is refused below
  return (
    typeof row.number === 'string' && // the order number
    typeof row.createdAt === 'string' && // an ISO time
    typeof row.step === 'string' &&
    STEPS.includes(row.step) && // a known step
    typeof row.currency === 'string' && // the currency code
    Number.isInteger(row.totalCents) && // whole cents
    Number.isInteger(row.itemCount) && // a whole count
    typeof row.club === 'string' && // the club
    typeof buyer === 'object' && // the buyer is an object
    buyer !== null && // never null
    typeof buyer.name === 'string' && // the name
    typeof buyer.email === 'string' && // the email
    typeof buyer.phone === 'string' && // the phone
    Array.isArray(row.lines) &&
    row.lines.every(
      (line: Record<string, unknown>) =>
        typeof line.itemId === 'string' &&
        typeof line.name === 'string' &&
        Number.isInteger(line.quantity) &&
        Number.isInteger(line.priceCents) &&
        typeof line.inShop === 'boolean',
    ) // every line
  )
}

/**
 * Loads one page of orders, or one order by number.
 * @param request the step or number, and the cursor
 * @return the page, signed-out, or error
 */
export async function loadOrderPage(request: OrderPageRequest): Promise<LoadOrdersResult> {
  const query = new URLSearchParams() // the Worker refuses a number together with a step or cursor
  if (request.number !== null) query.set('number', request.number) // a lookup stands alone
  else {
    if (request.step !== null) query.set('step', request.step) // all steps is left out
    if (request.cursor !== null) query.set('cursor', request.cursor) // the first page has none
  }
  const text = query.toString() // the query text
  const answer = await call(`/api/orders${text === '' ? '' : `?${text}`}`, { signal: request.signal }) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null || answer.status !== 200) return { kind: 'error' } // failed
  const list = field(answer.body, 'orders') // the orders
  const nextCursor = field(answer.body, 'nextCursor') // where the next page starts
  if (!Array.isArray(list) || !list.every(isAdminOrder) || (typeof nextCursor !== 'string' && nextCursor !== null))
    return { kind: 'error' } // a wrong shape is an error
  return { kind: 'ok', orders: list, nextCursor } // the page
}

/**
 * Changes an order's step; it is saved at once.
 * @param change the number, the step seen, the step wanted and whether a cancel restocks
 * @return the changed order, a conflict with the current order, not-found for an order that is gone, signed-out, or error
 */
export async function changeOrderStep(change: StepChange): Promise<ChangeStepResult> {
  const answer = await post('/api/orders/step', change) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const order = field(answer.body, 'order') // the order the Worker holds
  const restocked = field(answer.body, 'restocked') // the quantity put back
  if (answer.status === 200 && isAdminOrder(order) && Number.isInteger(restocked))
    return { kind: 'changed', order, restocked: restocked as number } // written
  if (answer.status === 409 && isAdminOrder(order)) return { kind: 'conflict', order } // nothing written
  if (answer.status === 404 && field(answer.body, 'error') === 'not-found') return { kind: 'not-found' } // the Worker's word that the order is gone
  return { kind: 'error' } // anything else
}

/**
 * Deletes a Cancelled or Handed out order and its order lines.
 * @param request the number and the step the admin saw
 * @return deleted (also when already gone), a conflict with the current order, signed-out, or error
 */
export async function deleteOrder(request: OrderDelete): Promise<DeleteOrderResult> {
  const answer = await postWithLimit('/api/orders/delete', request) // the dialog waits, so the wait is limited; a retry is safe
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // no answer
  const order = field(answer.body, 'order') // the current order on a conflict
  if (answer.status === 200 && typeof field(answer.body, 'deletedNumber') === 'string') return { kind: 'deleted' } // gone
  if (answer.status === 409 && isAdminOrder(order)) return { kind: 'conflict', order } // nothing deleted
  return { kind: 'error' } // anything else
}

/**
 * Reads the order email switch out of an answer.
 * @param body the parsed answer
 * @return the switch, or undefined for a wrong shape
 */
const switchOf = (body: unknown): boolean | undefined => {
  const value = field(body, 'orderEmailOn') // the switch
  return typeof value === 'boolean' ? value : undefined // booleans only
}

/**
 * Loads the settings the admin can change.
 * @return the switch, signed-out, or error
 */
export async function loadSettings(): Promise<SettingsCallResult> {
  const answer = await call('/api/settings') // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  const value = answer === null ? undefined : switchOf(answer.body) // the switch
  if (answer === null || answer.status !== 200 || value === undefined) return { kind: 'error' } // failed or wrong shape
  return { kind: 'ok', orderEmailOn: value } // the switch
}

/**
 * Saves the order email switch; it is live at once.
 * @param from the value the admin saw
 * @param to the value the admin wants
 * @return the stored switch, a conflict with the stored switch, signed-out, or error
 */
export async function saveSettings(from: boolean, to: boolean): Promise<SettingsCallResult> {
  const answer = await post('/api/settings', { orderEmailOn: { from, to } }) // the request
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  const value = answer === null ? undefined : switchOf(answer.body) // the switch
  if (answer === null || value === undefined) return { kind: 'error' } // failed or wrong shape
  if (answer.status === 200) return { kind: 'ok', orderEmailOn: value } // written
  if (answer.status === 409) return { kind: 'conflict', orderEmailOn: value } // nothing written
  return { kind: 'error' } // anything else
}

// The result of loading the clubs or writing one: the whole list after a write.
export type ClubCallResult =
  | { kind: 'ok' | 'conflict'; clubs: AdminClub[] }
  | { kind: 'name-taken' | 'signed-out' | 'error' }

/**
 * Checks one value is a club of the Worker's list.
 * @param value anything
 * @return true for an object with every field in the right type
 */
function isAdminClub(value: unknown): value is AdminClub {
  if (typeof value !== 'object' || value === null) return false // not an object
  const row = value as Record<string, unknown> // read by field
  const text = (entry: unknown) => entry === null || typeof entry === 'string' // an optional text
  return (
    Number.isInteger(row.id) && // the club's id
    typeof row.name === 'string' && // the name
    text(row.area) && // optional
    text(row.language) && // optional
    text(row.location) && // optional
    text(row.churchName) // optional
  )
}

/**
 * Reads a club write's answer.
 * @param answer what `call` or `post` gave back
 * @param okStatus the status a write answers with (200, or 201 for Add)
 * @return the list after the write, a conflict with the latest list, a taken name, signed-out, or error
 */
function readClubAnswer(answer: Awaited<ReturnType<typeof call>>, okStatus: number): ClubCallResult {
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed
  const list = field(answer.body, 'clubs') // the whole list, when there is one
  const valid = Array.isArray(list) && list.every(isAdminClub) // a right-shaped list
  if (answer.status === okStatus && valid) return { kind: 'ok', clubs: list } // written
  if (answer.status === 409 && field(answer.body, 'error') === 'name-taken') return { kind: 'name-taken' } // another club has the name
  if (answer.status === 409 && valid) return { kind: 'conflict', clubs: list } // nothing written
  return { kind: 'error' } // anything else
}

/**
 * Loads the clubs in the order buyers see them.
 * @return the list, signed-out, or error
 */
export async function loadClubs(): Promise<ClubCallResult> {
  return readClubAnswer(await call('/api/clubs'), 200) // the request
}

/**
 * Adds a club at the end of the list; it is saved at once.
 * @param fields the club's name and details
 * @return the list, a taken name, signed-out, or error
 */
export async function addClub(fields: ClubFields): Promise<ClubCallResult> {
  return readClubAnswer(await postWithLimit('/api/clubs', fields), 201) // the request
}

/**
 * Renames a club or changes its details; it is saved at once.
 * @param edit the id, the values seen and the values wanted
 * @return the list, a conflict with the latest list, a taken name, signed-out, or error
 */
export async function editClub(edit: ClubEdit): Promise<ClubCallResult> {
  return readClubAnswer(await postWithLimit('/api/clubs/edit', edit), 200) // the request
}

/**
 * Removes a club; it is saved at once.
 * @param remove the id and the values seen
 * @return the list, a conflict with the latest list, signed-out, or error
 */
export async function removeClub(remove: ClubRemove): Promise<ClubCallResult> {
  return readClubAnswer(await postWithLimit('/api/clubs/remove', remove), 200) // the request
}

/**
 * Saves a new club order; it is saved at once.
 * @param order the ids in the order seen and in the order wanted
 * @return the list, a conflict with the latest list, signed-out, or error
 */
export async function moveClubs(order: ClubOrder): Promise<ClubCallResult> {
  return readClubAnswer(await postWithLimit('/api/clubs/order', order), 200) // the request
}

// The result of saving the currency and default price.
export type PricesCallResult =
  | { kind: 'ok' | 'conflict'; prices: PriceSettings }
  | { kind: 'signed-out' | 'error' }

/**
 * Saves the currency and default price; stored item prices and past orders are not rewritten.
 * @param change the changed fields, each with the value seen and the value wanted
 * @return the stored values after a save, a conflict with the stored values, signed-out, or error
 */
export async function savePrices(change: PricesChange): Promise<PricesCallResult> {
  const answer = await postWithLimit('/api/settings/prices', change) // the request, with the 15 s limit
  if (answer === 'signed-out') return { kind: 'signed-out' } // the session ended
  if (answer === null) return { kind: 'error' } // the network failed or the time ran out
  const currency = field(answer.body, 'currency') // the stored currency
  const defaultPriceCents = field(answer.body, 'defaultPriceCents') // the stored price
  if (typeof currency !== 'string' || !Number.isInteger(defaultPriceCents)) return { kind: 'error' } // a wrong shape
  const prices = { currency, defaultPriceCents: defaultPriceCents as number } // checked above
  if (answer.status === 200) return { kind: 'ok', prices } // written
  if (answer.status === 409) return { kind: 'conflict', prices } // nothing written
  return { kind: 'error' } // anything else
}
