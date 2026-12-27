# t3-infinity Agent Rules

## Native Bottom Pill (`NativeBottomPill`) — Universal List-First Rule (Binding)

This rule applies to **all** pill tabs (past, present, and future: Approvals, Questions / Needs you, Active, Waiting, Attention, and any new tab):

1. **Always open the list view first.** Clicking any tab or counter on the pill MUST open the list view first. Never auto-open or jump directly into a single item's detail or action view, even when the tab contains only 1 item (`count === 1`).
2. **Explicit item selection with Back-to-list.** The user clicks an item in the list to open that item's detail or action view. Every detail or action view MUST provide a Back-to-list control (for example, `All (N)`) that returns to the list view, even when `N === 1`.
3. **Reset selection on tab switch or collapse.** Switching tabs or collapsing the pill MUST clear any selected item state so the next click on any tab always opens the list view first.
4. **Regression tests required.** Any change to `src/native-bottom-pill.mjs` or any new pill tab MUST include unit tests in `tests/native-bottom-pill.test.mjs` proving that clicking each tab (with 1 item and with multiple items) opens the list view first and never auto-opens a detail view.
