# Layout on small windows

The desktop window keeps a 1024px minimum. The rules below also serve touch screens, narrow windows and the
planned owner portal, which reuses these components. They live in `packages/desktop/renderer/src/responsive.css`.

| Width | What changes |
| --- | --- |
| under 900px | The sidebar becomes a drawer opened by the **Menu** button in a top bar. It closes on Escape, on a tap outside, and when a screen is chosen. While closed it is out of the tab order. The till stacks the product list above the sale. Toolbars wrap. |
| under 600px | Tables show one card per row. Each value carries its column name (`data-label`, added by `responsive.ts`). |
| under 480px | Forms, including dialogs, use one column. |
| touch screens, or under 900px | Buttons, selects, text inputs and checkbox rows are at least 44px tall. |

Selected tabs and pills use the brand teal (`--accent`).

For a new screen: use `.table` for tables (give each `<th>` its text), `.form-grid` for forms, `.row` for toolbars,
and run `node scripts/e2e-responsive.mjs` to check it at 360px.

![Drawer at 360px](screenshots/responsive-drawer-360.png)
![Table cards at 360px](screenshots/responsive-table-cards-360.png)
