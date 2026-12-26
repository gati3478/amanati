# Rulings for USA2Georgia

What a filing through USA2Georgia does by a ruling, where its API would allow another. `usa2georgia.md` beside this file holds what is true of USA2Georgia for anyone. Each ruling carries its date and its reason, so you can test whether the reason still holds.

What is declared is your profile's `[declare]`, for every forwarder (`boxette-rulings.md` § What is declared). A ruling marked **code** here is the skill's, enforced by the scripts: changing it means changing them.

## What is declared

- **The skill's allocation, not the site's AI reading** (code). 19-11-2026. Boxette's carry over (`boxette-rulings.md` § What is declared): item prices after discount plus US sales tax, postage and gift cards as the profile's `[declare]` says, worked out from the invoice as printed. Why: one policy for every forwarder. Rejected: declaring the category, price and quantity the site's AI reads from an uploaded invoice.

## The site's AI

- **Its reading is a cross-check after the declaration, never a gate before it** (code). 19-11-2026. On the yes the script declares, then uploads the invoice as the parcel's record (as at Camex) and prints the AI's reading beside what was declared. A difference is a warning to look at, corrected with an update. Why: the reading exists only once the file is uploaded, which is itself a write; a gate would put that write before the declaration it guards. Rejected: uploading first and declaring only when the two totals agree; never uploading at all.

## The parcel's comment

- **Every filing writes what the box holds as the parcel's comment, never over the user's own** (code). 26-11-2026. Items first, then the order: `<title>[ ×qty], … · <shop> #<orderId>`, the count only above one, as in `Wonderwood, Hinoki, Tears ×2 · scents.example #2925`; several orders, one such part each joined by `; `; a line in another box (`otherParcel`) left out. `create` and `update` write it last, after the declaration and the invoice, and their dry run prints it; `usa2georgia.ts comment` writes it to the parcels on their way that the ledger holds. A parcel with another comment keeps it, with one exception since 26-12-2026: a comment that is word for word what a ledger entry of that parcel gives is the script's own, and a corrected filing replaces it. Why: the app shows a declaration only as its product codes' names (`პარფიუმერია $80.00`), so the card says nothing of what is inside. Why the exception: after a correction the old comment went on naming items the box no longer holds, kept as if the user had written it. Rejected: replacing a comment the user wrote, or one of ours the user changed.

## The first filing

- **No test parcel: the first real order is the first declaration sent.** 19-11-2026. Why: as at Camex; an answer the script does not know is treated as unclear and settled by reading the account back, so a wrong guess costs a read, never a second filing. Rejected: adding, declaring and deleting an invented parcel to see the answers (a made-up customs entry, and a delete that is itself unseen).

## The sheet

- **Code 4901, printed books, is the book category** (code: an add-on's since 14-12-2026, D9 of the v5 plan; the core keeps none). 19-11-2026. Sheet sync types a line filed under it as a book. Rejected: also 4909 (postcards) and 4911 (other printed matter).
