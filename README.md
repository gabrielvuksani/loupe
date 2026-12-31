# loupe

loupe finds accessibility and design problems on any web page and works out the exact change that fixes many of them. It is a Chrome extension. If you use a coding agent, loupe can hand it the problem and the fix.

The problems come from fixed rules, not from an AI model, so the same page gives the same answer every time.

## Install

You need Chrome and Node 22 or newer.

```
npx loupe-cli extension
```

This writes a `loupe-extension` folder. To load it:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `loupe-extension` folder.
3. Click the loupe icon in the toolbar to open the side panel.

To update, run the command again in the same place and click the reload button on `chrome://extensions`. Do this whenever you update loupe, so the extension and `serve` stay the same version. If you keep files of your own there, put them next to loupe's folders and not inside them: those folders are replaced.

## Check a page

Nothing else is needed for this.

- **Scan page** checks everything on the page.
- **Inspect element** checks one thing you click, and what is inside it. With the keyboard: press Alt+Shift+L, move with the arrow keys, press Enter to pick and Escape to stop. Hold Shift over another element to see the space between them.
- **Locate** outlines a problem on the page. **Preview fix** tries the change on the page and checks again. Reloading undoes it. If an app moves to another page in the meantime, loupe marks the old results and asks you to check again.
- **Copy for your agent** copies the problems, the fixes and your request as one prompt for any coding agent. A request belongs to the page or element you typed it for.
- **Sideways scroll** outlines what makes a page scroll sideways. **Focus order** numbers the stops of the Tab key. A frame counts as one stop. When loupe cannot know the order, it says why. **Color blindness preview** shows the page with four kinds of color blindness.

## Connect your coding agent

Leave this running in a terminal:

```
npx loupe-cli serve
```

Then choose **Connected** in the panel. There are two ways to work, and you can use both.

**Send from the panel.** Pick your agent (Claude Code, Codex or OpenCode), enter your project's folder, and press Send. loupe starts the agent in that folder and it edits your files. You see what it says, you can stop it, and at the end loupe lists the files that changed while it ran. Then check the page again to see if it worked. Only one agent can work in a folder at a time, for up to 30 minutes. Agents end when `serve` ends. Press Ctrl+C once to let them stop properly, and again to stop them at once. If you force `serve` to quit, for example with `kill -9`, stop the agent yourself.

**Ask from your agent.** Add loupe to it once:

```
claude mcp add --transport http loupe http://127.0.0.1:8792/mcp
codex mcp add loupe --url http://127.0.0.1:8792/mcp
```

For OpenCode, put this in `opencode.json`:

```json
{ "mcp": { "loupe": { "type": "remote", "url": "http://127.0.0.1:8792/mcp", "enabled": true } } }
```

Pick an element in the browser and tell your agent "fix what I picked in loupe". The pick is there for as long as its page and the panel stay open. Agents get these tools:

| Tool | What it does |
|---|---|
| `loupe_get_selection` | Gets the element you picked, its problems, your request, and a picture if there is one |
| `loupe_analyze_url` | Checks a page, including keyboard focus, browser support and Lighthouse scores |
| `loupe_analyze_responsive` | Checks a page in six sizes and themes |
| `loupe_reverify` | Checks a page, tries fixes on it, and checks again |
| `loupe_analyze_element` | Checks an element the agent describes itself |
| `loupe_score_taste` | Keeps the agent's own rating of how the element looks |

The tools that open a page, and **Check sizes and themes** in the panel, use a browser of their own. Get it once:

```
npx loupe-cli install-browser
```

On Linux it may also need `npx playwright install-deps chromium`. loupe says so if that is the case.

That browser is not signed in to anything, so it sees what a visitor sees. If the address answers with an error or leads somewhere else, loupe says so next to the result.

## What it checks

**Accessibility failures.** These set the score. loupe runs [axe-core](https://github.com/dequelabs/axe-core) with its rules for WCAG 2.0, 2.1 and 2.2, levels A and AA. For low text contrast it works out the nearest color that passes. For targets under 24 x 24px it works out the size. It leaves out controls whose size the browser chose and the page did not touch, as WCAG does.

**Notes.** These never touch the score, because only a person can say whether they matter here:

- targets under 44px that pass, vague link text, a manual tab order, and a `div` or `span` acting as a button or link
- many fonts, weights, text colors or accents, near-duplicate font sizes, uneven spacing and long lines
- pairs of colors that look alike with color blindness
- font sizes, colors, spacing and fonts that are not in your design tokens, when an agent passes your project's folder to `loupe_analyze_url`

Design tokens come from the page's CSS variables, including Tailwind v4 themes, and from a `loupe.tokens.json` in your project's folder. Every list is optional, and sizes are in px:

```json
{
  "fontSizes": [14, 16, 20, 32],
  "spacing": [4, 8, 16, 24],
  "colors": ["#111827", "oklch(60% 0.18 260)"],
  "fontFamilies": ["Inter"]
}
```

**Only in loupe's own browser**, listed but not scored:

- controls that look the same with and without keyboard focus
- sideways scrolling at phone, tablet and desktop widths
- animations that never stop when a visitor asked for less motion
- CSS that is missing in the browsers you support, read from your project's browserslist

The panel, the popover on the page and the agent tools all run the same check and give the same score.

**The score** starts at 100. Each kind of accessibility failure takes a share of what is left, by how serious it is. More places cost more, but slowly, so a large site does not sink to 0. A score of 100 means these checks found nothing. It does not mean the page is accessible: no automatic check can say that.

loupe tells you what it could not check, in the panel, on the page and in what it gives an agent. Usually that is text over a picture, or embedded frames.

## Privacy

loupe has no server, no account and no analytics.

- **Standalone:** the checks run in your browser. loupe sends nothing anywhere.
- **Connected:** an element you pick is shared with `serve` on your own computer at once, so an agent there can ask for it. Closing the panel or leaving the page takes it back. What an agent gets:
  - **Send after a scan:** the page's address, score and problems, and your request.
  - **Send with an element:** its text, HTML, styles and problems, and your request.
  - **An agent that asks for your pick:** the same as with an element, and a picture of it if there is one. This can be any agent you added loupe to, not only the one chosen in the panel.

  Agents send what they get to their own AI provider, like everything else you give them.
- What people typed into form fields and editors is left out of the text, the names and the HTML.
  - Copies the page keeps of it go too, of all of it or of one line, wherever they are, also inside an address or JSON. A copy in any other form, such as base64 or a date written another way, is not found. Nor is one of only a part of a line, of one plain word out of several lines, or of one or two characters.
  - The names a site gives its own elements, and the path of an address, lose a copy only when it has a digit or a sign in it. A plain word such as "save" stays in them, and class names always stay, because loupe and your agent find things by those.
- A picture shows what is on your screen, also what is typed there. So when anything is typed on the page, loupe takes no picture by itself. **Add a picture** in the side panel takes one and shows it to you, and you can take it out again. Only the panel keeps it. It also goes when you pick something else, when the pick is checked again, when the panel shows a check of the page instead, when you leave the page, and when you close the panel.
  - Every filled field and editor counts, also one that you cannot see and one that the site filled in, and so do those in frames. Only fields that a site keeps for itself, where nobody can type, do not. When a frame does not answer in time, loupe takes it that something is typed there.
- Editors that keep what is typed in elements of their own, such as Monaco, CodeMirror 5 and Ace, are not form fields, so their text is in what is sent. loupe does not always notice text in those, in an editor that draws on a canvas, such as Google Docs, or in something that only the old CSS property `user-modify` makes editable. Then it can be in a picture without a click.

The extension asks for access to every site because you can use it on any page. It only reads a page when you scan it or pick something on it.

## Security

- Only loupe's own extension can start an agent, and only when you press Send in the side panel. A web page cannot.
- Text from a page is marked as untrusted in every prompt. That helps, but no marking is perfect. Look at what an agent changed before you keep it, above all after checking a page you do not trust.
- `serve` listens on your own computer only. Add `--token` to also require a token that you paste into the panel.
- loupe's checks run apart from the page's own scripts, so a page cannot put an answer of its own in their place.
- loupe's browser will not open addresses that hand out a cloud computer's credentials, not even through a redirect. Your own `localhost` and local network work. To make sure of this it connects directly, so it does not work on networks that need a proxy.
- It keeps the browser's sandbox on. In a container without one, set `LOUPE_NO_SANDBOX=1` and only open pages you trust.

## Work on loupe

```
pnpm install
pnpm test                                    # rules, prompts, panel and daemon
pnpm --filter loupe-cli build                # the CLI and the extension
node packages/connected/dist/bin.js install-browser
pnpm test:integration                        # real browser, real extension, stand-in agents
```

`packages/engine` holds the rules and the check that runs inside a page. `packages/extension` is the Chrome extension. `packages/connected` is the command line tool, published as `loupe-cli`.

Tested on macOS. Linux runs in CI. Windows is not tested.

MIT license.
