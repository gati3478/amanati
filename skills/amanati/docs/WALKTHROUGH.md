# A walk-through: from nothing to a first dry run

Made up from end to end: Ana, her mailbox at `provider.test` and her order from `toyshop.example` do not exist. Every command below is run by a test (`tests/walkthrough.test.ts`) against stand-ins of the forwarder, the password manager and the mail server, and must print exactly what this page shows, so the page cannot drift from the scripts. The profile these commands leave is [`sample-profile.toml`](sample-profile.toml).

`$S` is the skill's `scripts` folder. A model drives these commands in conversation, putting each question to the user; a person can type them too, or run `setup.ts` alone for the same questions in one sitting.

## 1. Nothing yet

```console
$ bun $S/setup.ts show
setup: no profile at ~/.config/amanati/profile.toml: begin with `setup.ts add secrets`
```

## 2. The password manager

A command that lacks an answer stops, writes nothing, and states the question under the flag that answers it, with what each answer does. The model puts it to the user in those words.

```console
$ bun $S/setup.ts add secrets
setup: add secrets needs an answer. Put the question to the user, then run it again with every flag.

--manager
  Which password manager holds your logins: proton-pass or 1password?
```

Ana reads Proton Pass through her own session, so `--token n`. (`--token y` makes a read-only token on one vault instead, which is what an unattended run wants: `reference/credentials.md`.)

```console
$ bun $S/setup.ts add secrets --manager proton-pass --token n
The profile is ~/.config/amanati/profile.toml.
```

## 3. A forwarder

Ana has stored her Boxette login in Proton Pass herself, as the item `Boxette` in the vault `Parcels`. No command takes a password. Every answer the command can know it lacks is named in one stop. The first forwarder also asks the two rulings every declaration follows; they are statements to customs, so they are hers to answer.

```console
$ bun $S/setup.ts add forwarder boxette
setup: add forwarder boxette needs 5 answers. Put each question to the user, then run it again with every flag.

--login
  Boxette (boxette.ge): which item in Proton Pass holds your login?
    As <vault>/<item title>; Enter to skip.

--shipping
  Declare the shop's shipping charge as part of a parcel's value?
    The law counts it (Customs Code Art. 44 §6); 18% VAT starts at 300 GEL.
    y  items and shipping
    n  items only

--gift-cards
  Declare what a gift card or store credit paid?
    Customs counts it as price paid.
    y  the full price
    n  only what your card was charged

--insurance-top-up
  When a parcel is worth more than Boxette's insurance covers, pay its extra insurance?
    y  the whole value is insured
    n  the rest stays uninsured

--customs-service
  At 300 GEL or more, have Boxette file the customs declaration?
    y  its customs service is added to that parcel
    n  you clear customs yourself
```

With those, the login is proven by signing in and reading the parcel list. Only then is the last question asked, because its choices are Boxette's own list of services, read from her account (the stand-in's here, so its names and prices are placeholders).

```console
$ bun $S/setup.ts add forwarder boxette --login "Parcels/Boxette" --shipping n --gift-cards n --insurance-top-up y --customs-service y
  ok   Boxette: signed in, 0 parcels read
setup: add forwarder boxette needs an answer. Put the question to the user, then run it again with every flag.

--always-on-services
  Which Boxette services go on every parcel? Its own list and prices.
      2  service 2    $0.00
     39  service 39   $0.00
    113  service 113  $0.00
    201  service 201  $0.00
    203  service 203  $0.00
    209  service 209  $0.00
    Numbers, spaces between; empty for none.
```

The services are answered by Boxette's numbers for them; nothing was written until now.

```console
$ bun $S/setup.ts add forwarder boxette --login "Parcels/Boxette" --shipping n --gift-cards n --insurance-top-up y --customs-service y --always-on-services "113 209"
  ok   Boxette: signed in, 0 parcels read
The profile is ~/.config/amanati/profile.toml.
```

Had Boxette already carried parcels for her, one more question would offer to leave them out of what needs her (`--earlier`).

## 4. A mailbox

The mailbox's server comes from what the provider publishes; the folders to search, from what the server marks. One question is left.

```console
$ bun $S/setup.ts add mailbox ana@provider.test --login "Parcels/Mail"
  ok   provider: 2 folders answer
setup: add mailbox ana@provider.test needs an answer. Put the question to the user, then run it again with every flag.

--archive
  Once an order arrives, move its mail from the inbox to "Everything"?
    y  moved
    n  left where it is
```

```console
$ bun $S/setup.ts add mailbox ana@provider.test --login "Parcels/Mail" --archive n
  ok   provider: 2 folders answer
The profile is ~/.config/amanati/profile.toml.
```

## 5. What was set up

```console
$ bun $S/setup.ts show
~/.config/amanati/profile.toml
secrets: proton-pass, the user's own session
declare: shipping no, gift cards no
forwarder boxette: Boxette, login Parcels/Boxette
mailbox provider: imaps://imap.provider.test:993, searches Everything, Bin, archives nothing
amazon: none
dashboard: the local page; a page of the user's own is not made yet
```

`doctor.ts` now checks every program, sign-in and mailbox, a line each.

## 6. The first dry run

An order has shipped to Ana's Boxette address. Its invoice is transcribed as printed into a spec, [`sample-spec.json`](sample-spec.json): one order of two lines, $6.50 postage, $48.50 paid. Without `--yes`, `create` sends nothing.

```console
$ bun $S/boxette.ts create spec.json
 # description                    printed     −disc      +tax   −credit  declared
 1 სათამაშო                         36.00      0.00      0.00      0.00     36.00
 2 სათამაშო                          6.00      0.00      0.00      0.00      6.00
declared 42.00 USD = 113.40 GEL at NBG 2.7 (line 300)
services 113, 209; additional insurance no
{
 "fromCountryId": 2,
 "deliveryFromFcountryTypeId": 1,
 "trackCode": "1Z999AA10000000001",
 "onlineShop": "toyshop.example",
 "shipmentServiceIds": [
  113,
  209
 ],
 "departIdPreDelivery": 1,
 "addressIdPreDelivery": null,
 "shipmentProducts": [
  {
   "productOrderNum": 1,
   "productCategoryId": 3,
   "productAmount": 1,
   "productPriceUsd": 36,
   "productDescription": "სათამაშო"
  },
  {
   "productOrderNum": 2,
   "productCategoryId": 3,
   "productAmount": 2,
   "productPriceUsd": 6,
   "productDescription": "სათამაშო"
  }
 ],
 "servicePhotoOfContentsComment": "",
 "serviceFunctionalityCheckComment": "",
 "serviceDivideInformation": null,
 "isInsuranceAddPayment": false,
 "invoiceFile": {
  "fileExtension": "pdf",
  "fileContentInBase64": "<24 base64 chars>"
 }
}
nothing sent: on the user's yes, run it again with --yes
```

Postage is left out of the declared value because Ana ruled so in step 3; 113.40 GEL is under the 300 GEL line, so no VAT is due. On her yes, the same command with `--yes` files the parcel, records it in the ledger, and prints the shipment's id.
