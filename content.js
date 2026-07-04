/*
 * Gmail Date Grouper — content script
 *
 * Injects collapsible date group headers into Gmail's inbox table.
 * Runs entirely locally: no network requests, no storage, no background worker.
 * Collapse state is held purely in memory.
 */

(() => {
  "use strict";

  const HEADER_CLASS = "gdg-header";
  const COLLAPSED_CLASS = "gdg-collapsed";
  const GROUP_ATTR = "data-gdg-group";
  const DEBOUNCE_MS = 150;

  // Matches a clock time like "11:03 PM" or "3:45 AM" — these are today's emails.
  const TIME_RE = /^\d{1,2}:\d{2}\s*(AM|PM)$/i;

  const chevronSVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M7 10l5 5 5-5z" fill="currentColor"></path>' +
    "</svg>";

  // Labels the user has collapsed. Keyed by label text so state survives
  // Gmail re-rendering the rows underneath us.
  const collapsedGroups = new Set();

  let scheduleTimer = null;
  let mainObserver = null;
  let bodyObserver = null;

  /**
   * Find the date/time label text for an email row.
   * Walks the row's <td> cells right-to-left (the date cell is near the end),
   * returning the first cell whose trimmed text looks like a time or a date.
   */
  function findDateText(row) {
    const cells = row.querySelectorAll("td");
    for (let i = cells.length - 1; i >= 0; i--) {
      const raw = (cells[i].textContent || "").trim();
      if (!raw) continue;

      if (TIME_RE.test(raw)) return "Today";

      // A short date label such as "Sep 3" or "Aug 28", or a compact
      // numeric date like "9/3/25" for older mail.
      if (/^[A-Z][a-z]{2}\s+\d{1,2}$/.test(raw)) return raw;
      if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(raw)) return raw;
    }
    return null;
  }

  /** Build a header <tr> for the given label. Clicks are handled by the
   *  delegated document-level listener, not per-row listeners, so headers
   *  keep working even if Gmail re-renders around them. */
  function createHeaderRow(label, columnCount) {
    const tr = document.createElement("tr");
    tr.className = HEADER_CLASS;
    tr.setAttribute(GROUP_ATTR, label);
    if (collapsedGroups.has(label)) tr.classList.add(COLLAPSED_CLASS);

    const td = document.createElement("td");
    td.colSpan = columnCount || 1;

    const wrap = document.createElement("div");
    wrap.className = "gdg-header-inner";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "gdg-toggle";
    button.setAttribute("aria-label", "Toggle " + label);
    button.innerHTML = chevronSVG;

    const span = document.createElement("span");
    span.className = "gdg-label";
    span.textContent = label;

    wrap.appendChild(button);
    wrap.appendChild(span);
    td.appendChild(wrap);
    tr.appendChild(td);

    return tr;
  }

  /** Toggle a group's collapsed state and remember it by label. */
  function toggleGroup(headerRow) {
    const label = headerRow.getAttribute(GROUP_ATTR);
    const collapsed = headerRow.classList.toggle(COLLAPSED_CLASS);
    if (collapsed) collapsedGroups.add(label);
    else collapsedGroups.delete(label);

    let node = headerRow.nextElementSibling;
    while (node && !node.classList.contains(HEADER_CLASS)) {
      node.style.display = collapsed ? "none" : "";
      node = node.nextElementSibling;
    }
  }

  /** Number of columns in the first real email row, for the header colspan. */
  function columnCountFor(rows) {
    for (const row of rows) {
      const n = row.querySelectorAll("td").length;
      if (n > 0) return n;
    }
    return 1;
  }

  /**
   * Compute the desired sequence of children for a tbody: the existing email
   * rows with a conceptual header before each new date group.
   * Returns tokens: {type:"header", label} | {type:"row", el, label|null}.
   */
  function desiredSequence(rows) {
    const tokens = [];
    let currentLabel = null;
    for (const row of rows) {
      const label = findDateText(row);
      if (label !== null && label !== currentLabel) {
        currentLabel = label;
        tokens.push({ type: "header", label });
      }
      tokens.push({ type: "row", el: row, label: currentLabel });
    }
    return tokens;
  }

  /** True if the tbody's current children already match the desired
   *  header/row sequence, meaning no rebuild is needed. */
  function domMatchesDesired(tbody, tokens) {
    const children = Array.from(tbody.children);
    if (children.length !== tokens.length) return false;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const token = tokens[i];
      if (token.type === "header") {
        if (
          !child.classList.contains(HEADER_CLASS) ||
          child.getAttribute(GROUP_ATTR) !== token.label
        ) {
          return false;
        }
      } else if (child !== token.el) {
        return false;
      }
    }
    return true;
  }

  /** Make row visibility agree with each group's collapsed state.
   *  Cheap pass; only writes style when it differs. */
  function enforceCollapseState(tbody) {
    let collapsed = false;
    for (const child of tbody.children) {
      if (child.classList.contains(HEADER_CLASS)) {
        collapsed = child.classList.contains(COLLAPSED_CLASS);
        continue;
      }
      const want = collapsed ? "none" : "";
      if (child.style.display !== want) child.style.display = want;
    }
  }

  /**
   * (Re)build date group headers inside a tbody. Skips all DOM writes when
   * the existing structure already matches, so headers are not churned out
   * from under the user's cursor.
   */
  function applyDateGrouping(tbody) {
    const rows = Array.from(tbody.children).filter(
      (el) => el.tagName === "TR" && !el.classList.contains(HEADER_CLASS)
    );
    if (rows.length === 0) return;

    const tokens = desiredSequence(rows);

    if (!domMatchesDesired(tbody, tokens)) {
      tbody.querySelectorAll("tr." + HEADER_CLASS).forEach((el) => el.remove());
      const columnCount = columnCountFor(rows);
      for (const token of tokens) {
        if (token.type === "header") continue;
        if (token.label !== null) token.el.setAttribute(GROUP_ATTR, token.label);
      }
      // Insert headers back-to-front so insertBefore anchors stay valid.
      for (let i = tokens.length - 1; i >= 0; i--) {
        const token = tokens[i];
        if (token.type !== "header") continue;
        const anchor = tokens[i + 1] ? tokens[i + 1].el : null;
        tbody.insertBefore(
          createHeaderRow(token.label, columnCount),
          anchor
        );
      }
    }

    enforceCollapseState(tbody);
  }

  /**
   * Detect whether Gmail is rendering a dark theme by sampling the effective
   * background color behind an email row, and mirror that as a .gdg-dark
   * class on <html> so the stylesheet can match the theme.
   */
  function isDarkBackground(el) {
    let node = el;
    while (node && node !== document.documentElement) {
      const bg = getComputedStyle(node).backgroundColor;
      const m = bg.match(
        /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/
      );
      if (m) {
        const alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
        if (alpha > 0.5) {
          const luminance =
            0.2126 * parseFloat(m[1]) +
            0.7152 * parseFloat(m[2]) +
            0.0722 * parseFloat(m[3]);
          return luminance < 128;
        }
      }
      node = node.parentElement;
    }
    return false;
  }

  function updateTheme(main) {
    const sample =
      main.querySelector("table tbody tr:not(." + HEADER_CLASS + ") td") ||
      main;
    document.documentElement.classList.toggle(
      "gdg-dark",
      isDarkBackground(sample)
    );
  }

  /** Apply grouping to every email tbody found in the main pane.
   *  The observer is paused while we mutate so our own header insertions
   *  don't re-trigger it in a feedback loop. */
  function groupAll(main) {
    updateTheme(main);
    if (mainObserver) mainObserver.disconnect();
    try {
      main.querySelectorAll("table tbody").forEach((tbody) => {
        if (tbody.querySelector("tr")) applyDateGrouping(tbody);
      });
    } finally {
      if (mainObserver) {
        mainObserver.observe(main, { childList: true, subtree: true });
      }
    }
  }

  /** Debounced wrapper to batch MutationObserver callbacks. */
  function scheduleGrouping() {
    if (scheduleTimer !== null) clearTimeout(scheduleTimer);
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null;
      const main = document.querySelector('div[role="main"]');
      if (main) groupAll(main);
    }, DEBOUNCE_MS);
  }

  /**
   * Two-stage observation:
   *  Stage 1 — watch body until div[role="main"] appears.
   *  Stage 2 — watch the main pane for row changes.
   */
  function observeMain() {
    const main = document.querySelector('div[role="main"]');
    if (!main) {
      if (bodyObserver) bodyObserver.disconnect();
      bodyObserver = new MutationObserver(() => {
        if (document.querySelector('div[role="main"]')) {
          bodyObserver.disconnect();
          bodyObserver = null;
          observeMain();
        }
      });
      bodyObserver.observe(document.body, { childList: true, subtree: true });
      return;
    }

    if (mainObserver) mainObserver.disconnect();
    mainObserver = new MutationObserver(() => scheduleGrouping());
    mainObserver.observe(main, { childList: true, subtree: true });

    scheduleGrouping();
  }

  /** Re-attach observers when Gmail navigates between views. */
  function hookNavigation() {
    const reobserve = () => {
      // Main pane is often swapped out on navigation; re-resolve it.
      observeMain();
    };

    window.addEventListener("hashchange", reobserve);

    const wrap = (method) => {
      const original = history[method];
      history[method] = function () {
        const result = original.apply(this, arguments);
        reobserve();
        return result;
      };
    };
    wrap("pushState");
    wrap("replaceState");
  }

  /** One delegated, capture-phase click handler so header clicks work even
   *  when Gmail's own handlers or a freshly re-rendered header are involved. */
  function hookClicks() {
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const header = target.closest("tr." + HEADER_CLASS);
        if (!header) return;
        event.preventDefault();
        event.stopPropagation();
        toggleGroup(header);
      },
      true
    );
  }

  function init() {
    hookClicks();
    hookNavigation();
    observeMain();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
