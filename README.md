# Wowhead Coordinate Mapper

A userscript for Firefox that highlights map coordinates (`46, 73`, `/way 46.3 73.9`, `45,2 67,8`) in Wowhead comments and guides. Clicking one shows the point on the right zone map. Built for WoW Forever first; see [DESIGN.md](DESIGN.md) for how it works.

![The popup for "37, 50 in Westfall": a map of Westfall with a pin at those coordinates](screenshot.png)

It needs a Firefox with CSS anchor positioning, which Firefox turned on by default in early 2026.

## Install

1. Install [Violentmonkey](https://violentmonkey.github.io/) in Firefox.
2. Open <https://raw.githubusercontent.com/l1na-forever/wowhead-coord-mapper/main/wowhead-coord-mapper.user.js>. Violentmonkey shows its installer; click **Install**.

Violentmonkey checks that address for new versions, so updates arrive on their own.

## Development

Node 24 and Firefox must be available to develop this extension. To release, bump `@version` in the script and push to `main`; Violentmonkey only updates installed copies when the version goes up.

To try your working copy, open `wowhead-coord-mapper.user.js` in Firefox: drag it onto the tab strip, or open its `file://` URL. Violentmonkey shows its installer.

- **Install** installs a one-off copy.
- **Track external edits** installs it and reinstalls it whenever the file is saved, for as long as both the installer tab and the file's tab stay open. Ticking "Reload tab" also reloads the matching Wowhead tab after each change.

Firefox can be slow to notice changes to a file that hasn't been edited for a while ([Violentmonkey docs](https://violentmonkey.github.io/posts/how-to-edit-scripts-with-your-favorite-editor/)). If it lags, serve the folder instead with `python3 -m http.server 8080 --bind 127.0.0.1` and open `http://localhost:8080/wowhead-coord-mapper.user.js`.

```sh
make                                         # unit tests and benchmark, as CI runs on each push to main and pull request
node --test                                  # unit tests
make check                                   # live Wowhead pages in headless Firefox (node tools/check.mjs); screenshots go to out/
node tools/check.mjs guide                   # only pages whose URL contains "guide"
node tools/check.mjs --out DIR               # save screenshots to DIR instead
make clean                                   # delete out/
node tools/eval.mjs <url> '<expression>'     # print a value from a live page
node tools/bench.mjs                         # time the script on generated pages of 300 and 2,000 comments
```

The tools look for `firefox` on `PATH`; set `FIREFOX=/path/to/firefox` otherwise. They start a separate headless Firefox with a throwaway profile, so they don't touch your normal browser.

## Performance

On a test page with 300 comments, the script finishes its work in under a tenth of a second on a typical desktop PC (measured on an AMD Ryzen 9 5900X).
