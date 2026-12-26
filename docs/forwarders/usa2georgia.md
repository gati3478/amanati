# USA2Georgia: what its site serves

For the maintainer: every address the site's own scripts call, and what no run has shown. The agent reads `plugin/skills/amanati/forwarders/usa2georgia.md`, which a job needs whole; this is not in an installed copy.

## Every address the web app calls

The skill requests only the rows marked ✓. The rest are listed so that none is called by accident. Paths are under the API's address; a write is in bold. Read again on 26-12-2026 from the web app's script, whose one table of addresses this follows; an address that table holds and no code there calls (`account/profile`, or `payments`, `locations` and `shipments` as bare lists) is left out.

| Address | Does |
|---|---|
| ✓ `POST auth/login` | signs in (seen) |
| ✓ `GET auth/me` | reads the account: room code, name, phone (seen) |
| ✓ `GET packages/awaiting`, `warehouse`, `in-transit`, `arrived`, `received` | read a stage's parcels (seen) |
| ✓ `GET shipments/hawb/list` | reads the latest flights, the day each left and the day each is expected, or how each landed (seen) |
| ✓ `GET startup?include=balance` | reads the balance and what the account owes (seen, with nothing owed) |
| `GET packages/summary`, `packages/undeclared` | read the five lists' counts; the parcels not declared (seen, the second empty: a parcel handed over undeclared is not in it) |
| ✓ `GET features` | reads which of the site's newer parts the account has, `customsRequests` among them (seen) |
| ✓ `GET customs/requests?group=&offset=&limit=` | reads what customs asked of the account's parcels, `group` being `waiting`, `checking` or `done`, 50 at most (seen: answered ones only, none waiting) |
| `GET customs/requests/summary`, `customs/requests/<shipment>`, `…/documents/<name>`, `…/declaration` | read the three groups' counts; one request with its texts and fields; its files (the first two seen) |
| `PUT customs/requests/<shipment>/values/<id>`, `POST …/values/<id>/files`, `DELETE …/files/<name>`, `POST …/submit` | **answer** customs: a value, a file, and the send |
| ✓ `GET packages/<id>/declaration`, `…/orders` | read one parcel's stored declaration and its uploaded files (seen) |
| ✓ `GET descriptions`, `GET shippers?filter=` | read the product codes and the shops a declaration names (seen) |
| ✓ `GET packages/<id>` | reads one parcel's detail, of which only its comment is used (seen, `comment` included) |
| `GET packages/<id>/settings`, `…/repacking`, `GET shippers/favorite?country=` | read one parcel's settings, repacking photos; the shops the site suggests (seen) |
| `GET packages/<id>/packing-photos`, `invoices/<id>/pdf`, `transactions/<id>`, `prompts/<id>`, `tickets…`, `config/ui-visibility`, `settings…`, `agreements/…`, `chatbot/…` | read photos of the packing, a freight invoice, a payment, a notice, the support threads, what the site shows, the account's settings, the terms and whether they are accepted, the chat's shops, SMS codes, audio and token |
| `GET locations/branches`, `locations/lockers`, `branch-locker/arrived`, `courier/cities…`, `courier/districts…`, `address-book`, `delivery-addresses`, `places/…`, `payments/gateways`, `payments/cards…`, `payments/orders/<id>`, `calculator/shipping`, `faq`, `intake/schema` | read the pick-up points, the courier's areas, the saved addresses and cards, a payment's state, the price calculator, the help pages |
| `POST tracking/check`, `translate`, `branch-locker/check`, `intake/lookup` | ask, by a POST: the public track page's search, a translation, a locker's fit, a support form's look-up |
| `GET addresses/warehouses`, `GET transactions`, `GET prompts`, `GET prompts/check`, `GET chatbot/history` | read the warehouse addresses, payments, the site's notices, the chat (seen) |
| `POST auth/refresh`, `POST auth/logout` | **renew or end the session** |
| ✓ `POST packages` | **adds a track code** (a filing's first write; sent 21-11-2026) |
| ✓ `POST packages/<id>/declare` | **writes a declaration**, new or corrected (a new one sent 21-11-2026) |
| ✓ `POST packages/<id>/orders` | **uploads an invoice** and has the AI read it (sent 21-11-2026) |
| `DELETE packages/<id>/orders/<name>`, `DELETE packages/<id>` | **delete** an uploaded file, an awaiting parcel |
| ✓ `POST packages/<id>/comment` | **writes a parcel's comment** `{comment}`, the web app trimming it first (never sent) |
| `PUT packages/<id>/settings` | **writes** a parcel's repacking or transport setting |
| `POST prompts/<id>/respond`, `DELETE prompts/<id>` | **answer or delete** a site notice |
| `POST branch-locker/assign`, `POST branch-locker/request`, `PUT courier/address`, `POST courier/request`, `POST courier/web-session` | **choose** a pick-up point, **order** a courier |
| `POST payments/pay`, `POST payments/pay-saved`, `POST payments/cards` and the card routes | **pay** freight, top the balance up, save or delete a card |
| `PUT settings…`, `PUT profile/email`, `PUT profile/mobile`, `POST auth/change-password`, `DELETE auth/terminate`, `POST agreements/accept`, the avatar, address-book and delivery-address routes | **change the account**, up to deleting it |
| `POST auth/register…`, `auth/otp/…`, `auth/forgot-password`, `auth/password-check` | **open an account**, send a code or a reset mail |
| `POST tickets/…`, `POST intake/…`, `POST chatbot/attachments/upload`, `PUT chatbot/language`, the chat's WebSocket | **write to support** or the assistant |
| `GET notifications/unsubscribe?hash=` | **unsubscribes**, though a GET |
| `/api/oauth/v1/authorize` | an OAuth consent screen with scopes for declaring on a customer's behalf: a partner API may exist; none is documented |

## Not known

- **Seen on the first filing** (21-11-2026, one parcel of one item, created with an invoice): the awaiting list showed the parcel once, by its track code, with the declared total as its `price`. The declaration's answer was taken as done, and the declaration read back afterwards was the one sent, after the upload with `analyze: true` as well. The upload's answer carried `order.aiData[].products[]`, one product per invoice line, the two free lines at `0.00`. The raw answers were not logged, so the stand-in is unchanged: it already answers in these shapes.
- **Seen by reads on 26-12-2026**, over the account's received parcels:
  - Every row carries `comment` and `aliasTracking`, strings, empty for none; the row's comment is the detail's (12 of 12). `aliasTracking` is a second track code, another carrier's, on about 1 in 20. No code of one parcel is a code of another. Who sets it is not known.
  - A parcel handed over without ever being declared (one found): `price` "0.00", and a stored declaration with `shipper` null, no products and no files.
  - A stored declaration keeps two items of one code apart.
  - `shippers?filter=` answers the shops whose name starts with the filter, in any case, 30 at most.
  - A second sign-in by the script does not end the first.
  - Customs asked something of about 1 in 20 shipments, every one settled since: mostly "Revenue Service fee", then "Please upload the complete invoice", rarely an ID card, a screenshot of the track page or VAT ahead of release. A request names its shipment and flight, and each ask a parcel by its main code, or none (the ID card's). About 1 in 5 flights carried two of the account's shipments, so a flight's number does not say which one a request is about. The one of a flight still in the flight list came on the day its parcels were handed out from. `noticeStatus` on a parcel's detail is not it: `DONE` on 12 with a request and 12 without.
- **Known from the web app's script only** (26-12-2026): a shop its list lacks is declared as `shipper: -2` with the name typed; a total above 1,000 (`DELAWARE`, `GREECE`), 30,000 (`TURKEY`) or 145,000 (`CHINA`) asks for a confirmation and is still sent; an invoice may be a picture or a PDF; a closed declaration says it "cannot be declared again"; an ask of customs is `waiting`, `rejected`, `ready` (answered, not sent), `checking`, `accepted` or `closed`.
- **A customs request still waiting has not been seen.** The stand-in shapes one after the answered ones, with the script's states.
- Still not known: whether the track code's answer was a success or was settled by the lists (an unclear add prints nothing once the lists show the parcel); any part of a write's answer the script does not read; whether the AI's `price` is a unit's (the web app fills its unit-price field from it; the one product read had a quantity of 1).
- A comment's write: never sent, its shape from the web app's script (26-11-2026); whether the site caps its length (the web app's box sets none).
- What a refusal looks like (a track code already known, a closed declaration): only "a 4xx carrying `{success: false}`" is taken as one, and only a 2xx carrying `{success: true}` as done.
- How long the AI's reading takes: the upload waits two minutes for it.
- How a stored declaration gives a code with a `-1` suffix; whether the site keeps a declaration's items in the order sent; whether an upload with `analyze: true` changes the stored declaration when its reading differs from what was declared (on the first filing the reading's total matched, and the declaration stayed).
- A row in the warehouse or arrived list: both were empty on 19-11-2026. An awaiting row was read through the script on 21-11-2026 and fit the stand-in's shape. The stand-in (`tests/fake-usa2georgia.ts`) shapes them after the in-transit rows, whose fields the web app reads in every list.
- A parcel on its way that is not declared, or owing freight, and whether any list says so beyond an empty `price`; `payable` above zero, and whether it is freight alone. `noticeStatus` (`NONE`, `DONE`) and `declarationClosedState` `REQUEST` on a parcel's detail are unexplained.
- Whether signing in here ends a session of the web app or the phone app, as it does not end another of the script's. The web app's own sign-in clears and resets its cookies; the script sends none.
- Whether the server holds a declaration to the 300 GEL limit or to its own limits.
