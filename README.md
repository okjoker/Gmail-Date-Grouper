# Gmail Date Grouper

A Chrome extension that injects collapsible date group headers into Gmail's
inbox view — rows like **Today**, **Sep 3**, **Aug 28** act as section dividers
you can collapse and expand.

The extension is entirely local. It makes **no network requests**, uses no
background worker, and stores nothing — so email content is never exfiltrated.

## How it works

- `content.js` reads each email row's date cell from the page DOM, derives a
  group label (a clock time becomes **Today**; a short date like `Sep 3` is used
  as-is), and inserts a header `<tr>` before each new group.
- A debounced `MutationObserver` re-applies grouping as Gmail loads rows, and
  navigation between views (Inbox, Sent, …) re-triggers it.
- Clicking a header's chevron collapses or expands that group. Collapse state is
  in-memory only.

## Permissions

The manifest requests **no** permissions beyond running a content script on
`https://mail.google.com/*` — shown in Chrome as *"Read and change your data on
mail.google.com"*. No `storage`, `tabs`, `webRequest`, `host_permissions`, or
background service worker.
