# Claude Code

What Claude Code alone has, for the steps `SKILL.md` leaves to the harness.

- **The skill's folder** is the "Base directory for this skill" line printed when the skill loads; `<scratch>` is the session's scratchpad directory.
- **Long runs.** The Bash tool stops a call after two minutes by default: run the commands of `SKILL.md` § Long runs with `timeout: 600000`, or with `run_in_background`.
- **Questions.** `AskUserQuestion` is the question tool: four questions a call, four options a question. A stop's yes-or-no questions (never more than four) go in one call, each in its own words, its y and n the options with what each does. A typed one (a login's item, an address) and a list longer than four (Boxette's services) are asked as text, before that call.
- **Not set up.** The plugin's session-start hook (`hooks/`) says one line while there is no profile; `setup.ts show` says the same on demand.
- **A terminal of the user's own.** `pass-cli session unlock` and a keyring's prompt for a token read a terminal, which neither the Bash tool nor the `!` prefix has: give the user the command to run in a terminal window.
- **Georgian.** A skill named `georgian`, when the session lists one, is the user's tool for a new phrase.
- **The dashboard refresh** (`reference/dashboard.md`), for a profile with a `[dashboard] url`. Run `dashboard.ts refresh --out <scratch>/dash`: the Artifact tool may refuse a file outside the working folder and the scratchpad. Then three calls and one read:
  1. Upload the `data:` file with the Artifact tool (`url`, `file_path`, `asset: true`); the result gives its `/_blob/…` url.
  2. `ArtifactData` `list` of `datasets`: the seven documents and their versions.
  3. One `ArtifactData` `batch`, an `update` per dataset the `next:` line names, each with `if_version` from the list: `source.url` the upload's url, `updated`, `staleAfterHours` and `fixed` as printed.

  Then read `data/users/me` once (`ArtifactData` `list`). No `check` there, or `check` `passed`, is fine: the page writes it only while the user has the dashboard open, and otherwise only on a fault. A `failed` names what broke: fix it before going on. `runs` lists a query or mark that went wrong. Old uploads stay (a few KB each); delete them whenever.
- **Making the user's own page** (`reference/dashboard.md`), when a refresh ends in `own page: none, and none declined`. Ask once, with the question tool: a private claude.ai page that shows the same dashboard on every device, which everyone the user later shares it with can read whole. On a no, `setup.ts set dashboard.artifact false`, and never ask again. On a yes:
  1. Create an artifact of the Data type (the Artifact tool's `type_url`, or `create_from_type` with the type `list_types` names "Data"), titled "Parcel Dashboard". It starts private.
  2. Upload the refresh's `dashboard.json` as an asset.
  3. One `batch` of `set`s: `dash/meta` (`{title, lang: "en"}`), `dash/look` (the profile's look, else `dashboard/look.json`, as it is), and a `datasets/<id>` for each entry of `dashboard/datasets.json`: its `title` and `description`, `source` `{kind: "file", url: <the upload's>, name: "dashboard.json", format: "json"}`, `updated` `{at: <now>, by: "Claude"}`, `staleAfterHours` 48, `fixed` true.
  4. `set` `files/index.html` to `{text: <the page>}`, the file `dashboard.ts page --out <scratch>/dash` prints (the page with the installed add-ons' panels), from the file (`file_path`) where the tool takes one: never retyped.
  5. `setup.ts set dashboard.url <the artifact's address>`, and give the user the address. Every later refresh is the three calls above.
- **Deploying a changed page.** The page itself says when one is due: "This page is older than its data". Read `files/index.html` from the artifact first (the user may have edited its words there with the pencil; carry those into `dashboard/index.html`), then `update` it with the text of the file `dashboard.ts page --out <scratch>/dash` prints, pinned. A dataset the page gains is `set` from `dashboard/datasets.json` with its `source`. A changed `dashboard/look.json` is `set` as `dash/look`, after reading that document: a `set` clears the style changes the user made on the page (its `tweaks`), so say so when it holds any. The Data type's own check runs only in the user's open page.
- **Installed as a plugin.** Claude Code runs a copy from its plugin cache, keyed by `version` in `.claude-plugin/plugin.json`, so a change reaches it only with a version bump and `claude plugin update amanati@gati3478 --scope <the install's scope>`. Sessions already open run the older copy until restarted. `doctor.ts` says when the installed copy is behind its source.
