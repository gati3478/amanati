# USA2Georgia: what its site serves

For the maintainer: every address the site's own scripts call, and what no run has shown. The agent reads `plugin/skills/amanati/forwarders/usa2georgia.md`, which a job needs whole; this is not in an installed copy.

## Every address the web app calls

The skill requests only the rows marked ✓. The rest are listed so that none is called by accident. Paths are under the API's address; a write is in bold.

| Address | Does |
|---|---|
| ✓ `POST auth/login` | signs in (seen) |
| ✓ `GET auth/me` | reads the account: room code, name, phone (seen) |
| ✓ `GET packages/awaiting`, `warehouse`, `in-transit`, `arrived`, `received` | read a stage's parcels (seen) |
| ✓ `GET shipments/hawb/list` | reads the latest flights, the day each left and the day each is expected, or how each landed (seen) |
| ✓ `GET startup?include=balance` | reads the balance and what the account owes (seen, with nothing owed) |
| `GET packages/summary` | reads the five lists' counts (seen) |
| ✓ `GET packages/<id>/declaration`, `…/orders` | read one parcel's stored declaration and its uploaded files (seen) |
| ✓ `GET descriptions`, `GET shippers?filter=` | read the product codes and the shops a declaration names (seen) |
| ✓ `GET packages/<id>` | reads one parcel's detail, of which only its comment is used (seen; `comment` known from the web app's script) |
| `GET packages/<id>/settings`, `…/repacking`, `GET shippers/favorite?country=` | read one parcel's settings, repacking photos; the shops the site suggests (seen) |
| `GET addresses/warehouses`, `GET transactions`, `GET prompts`, `GET prompts/check`, `GET chatbot/history` | read the warehouse addresses, payments, the site's notices, the chat (seen) |
| `POST auth/refresh`, `POST auth/logout` | **renew or end the session** |
| ✓ `POST packages` | **adds a track code** (a filing's first write; never sent) |
| ✓ `POST packages/<id>/declare` | **writes a declaration**, new or corrected (never sent) |
| ✓ `POST packages/<id>/orders` | **uploads an invoice** and has the AI read it (never sent) |
| `DELETE packages/<id>/orders/<name>`, `DELETE packages/<id>` | **delete** an uploaded file, an awaiting parcel |
| ✓ `POST packages/<id>/comment` | **writes a parcel's comment** `{comment}`, the web app trimming it first (never sent) |
| `PUT packages/<id>/settings` | **writes** a parcel's repacking or transport setting |
| `POST prompts/<id>/respond`, `DELETE prompts/<id>` | **answer or delete** a site notice |
| `POST branch-locker/assign`, `POST branch-locker/request`, `PUT courier/address`, `POST courier/request` | **choose** a pick-up point, **order** a courier |
| `POST payments/pay`, `POST payments/pay-saved`, `POST payments/cards` and the card routes | **pay** freight, top the balance up, save or delete a card |
| `PUT settings…`, `PUT profile/email`, `PUT profile/mobile`, `POST auth/change-password`, `DELETE auth/terminate`, the avatar and address-book routes | **change the account**, up to deleting it |
| `POST tickets/…`, `POST intake/…`, `POST chatbot/attachments/upload`, the chat's WebSocket | **write to support** or the assistant |
| `GET notifications/unsubscribe?hash=` | **unsubscribes**, though a GET |
| `/api/oauth/v1/authorize` | an OAuth consent screen with scopes for declaring on a customer's behalf: a partner API may exist; none is documented |

## Not known

- **Seen on the first filing** (21-11-2026, one parcel of one item, created with an invoice): the awaiting list showed the parcel once, by its track code, with the declared total as its `price`. The declaration's answer was taken as done, and the declaration read back afterwards was the one sent, after the upload with `analyze: true` as well. The upload's answer carried `order.aiData[].products[]`, one product per invoice line, the two free lines at `0.00`. The raw answers were not logged, so the stand-in is unchanged: it already answers in these shapes.
- Still not known: whether the track code's answer was a success or was settled by the lists (an unclear add prints nothing once the lists show the parcel); any part of a write's answer the script does not read; whether the AI's `price` is a unit's (the web app fills its unit-price field from it; the one product read had a quantity of 1).
- A comment's write: never sent, its shape from the web app's script (26-11-2026), as is the `comment` field of a parcel's detail; whether the site caps its length (the web app's box sets none).
- What a refusal looks like (a track code already known, a closed declaration): only "a 4xx carrying `{success: false}`" is taken as one, and only a 2xx carrying `{success: true}` as done.
- How long the AI's reading takes: the upload waits two minutes for it.
- The stored declaration of a parcel that was never declared; how a stored declaration gives a code with a `-1` suffix; whether the site keeps a declaration's items in the order sent, or merges two of one code; whether an upload with `analyze: true` changes the stored declaration when its reading differs from what was declared (on the first filing the reading's total matched, and the declaration stayed).
- What the web app does for a shop its list lacks.
- A row in the warehouse or arrived list: both were empty on 19-11-2026. An awaiting row was read through the script on 21-11-2026 and fit the stand-in's shape. The stand-in (`tests/fake-usa2georgia.ts`) shapes them after the in-transit rows, whose fields the web app reads in every list.
- A parcel that is not declared, held at customs, or owing freight, and whether any list says so beyond an empty `price`; `payable` above zero, and whether it is freight alone. `noticeStatus` (`NONE`, `DONE`) and `declarationClosedState` `REQUEST` on a parcel's detail are unexplained.
- Whether signing in here ends a session of the web app or the phone app. The web app's own sign-in clears and resets its cookies; the script sends none.
- Whether the server holds a declaration to the 300 GEL limit or to its own limits.
