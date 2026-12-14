# Claude Code

What Claude Code alone has, for the steps `SKILL.md` leaves to the harness.

- **The skill's folder** is the "Base directory for this skill" line printed when the skill loads; `<scratch>` is the session's scratchpad directory.
- **Long runs.** The Bash tool stops a call after two minutes by default: run the commands of `SKILL.md` § Long runs with `timeout: 600000`, or with `run_in_background`.
- **Questions.** `AskUserQuestion` is the question tool: four questions a call, four options a question. A stop's yes-or-no questions (never more than four) go in one call, each in its own words, its y and n the options with what each does. A typed one (a login's item, an address) and a list longer than four (Boxette's services) are asked as text, before that call.
- **Not set up.** The plugin's session-start hook (`hooks/`) says one line while there is no profile; `setup.ts show` says the same on demand.
- **A terminal of the user's own.** `pass-cli session unlock` and a keyring's prompt for a token read a terminal, which neither the Bash tool nor the `!` prefix has: give the user the command to run in a terminal window.
- **Georgian.** A skill named `georgian`, when the session lists one, is the user's tool for a new phrase.
- **The dashboard hand-over** (`reference/dashboard.md`). The plugin's Stop hook (`hooks/`) holds a turn's end once, in a session that printed `dashboard written <moment>, to hand over` (or a refresh's `next:` line) while that data is not on the user's page: its reason names the data file and the command that ends the job. A session has one of two sets of tools for the page: the Artifact tool and `ArtifactData`, or an artifacts server's `upload_asset`, `db_list` and `db_write`.
  1. Upload the data file as an asset (`asset: true` with the Artifact tool): the result gives its `/_blob/…` url. A tool that refuses a file outside the working folder takes a copy in the scratchpad.
  2. List `datasets`: the seven documents and their versions.
  3. One write of an `update` per dataset, each with its version: `source.url` the upload's url, `updated` `{at: <moment>, by: "Claude"}`, `staleAfterHours` 48, `fixed` true.
  4. `dashboard.ts handed <moment>`.

  Then read the user's verdict once: `data/users/me` with `ArtifactData`; with the server, `data/users/<id>`, the id `db_whoami` gives, never `me`. No `check` there, or `check` `passed`, is fine: the page writes it only while open, and otherwise only on a fault. A `failed` names what broke: fix it before going on. A page that is gone is the user's no: `setup.ts set dashboard.artifact false`, one line saying so, then `handed`.
- **Making the user's own page**, when the hook says there is none yet: unasked, and private.
  1. Create an artifact of the Data type (the Artifact tool's `type_url`, or `create_from_type` with the type `list_types` names "Data"), titled "Parcel Dashboard".
  2. Upload the data file as an asset.
  3. One write of `set`s: `dash/meta` (`{title, lang: "en"}`), `dash/look` (the profile's look, else `dashboard/look.json`, as it is), and a `datasets/<id>` for each entry of `dashboard/datasets.json`: its `title` and `description`, `source` `{kind: "file", url: <the upload's>, name: "dashboard.json", format: "json"}`, and `updated`, `staleAfterHours` and `fixed` as above.
  4. `set` `files/index.html` to `{text: <the page>}`, the file `dashboard.ts page --out <scratch>/dash` prints, from the file where the tool takes one: never retyped.
  5. `setup.ts set dashboard.url <the artifact's address>` and `dashboard.ts handed <moment>`. Tell the user in one line: a private page of their own now shows the dashboard, at that address; deleting it is their no, and none is made again.
- **Deploying a changed page.** The page itself says when one is due: "This page is older than its data". Read `files/index.html` from the artifact first (the user may have edited its words there with the pencil; carry those into `dashboard/index.html`), then `update` it with the text of the file `dashboard.ts page --out <scratch>/dash` prints, pinned. A dataset the page gains is `set` from `dashboard/datasets.json` with its `source`. A changed `dashboard/look.json` is `set` as `dash/look`, after reading that document: a `set` clears the style changes the user made on the page (its `tweaks`), so say so when it holds any. The Data type's own check runs only in the user's open page.
- **Installed as a plugin.** Claude Code runs a copy from its plugin cache, keyed by `version` in `.claude-plugin/plugin.json`, so a change reaches it only with a version bump and `claude plugin update amanati@gati3478 --scope <the install's scope>`. Sessions already open run the older copy until restarted. `doctor.ts` says when the installed copy is behind its source.
