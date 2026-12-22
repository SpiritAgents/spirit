export const OPEN_DIALOG_SELECTOR = [
  '[role="dialog"][data-open]',
  '[role="alertdialog"][data-open]',
  '[data-slot="dialog-content"][data-open]',
  '[data-slot="alert-dialog-content"][data-open]',
].join(", ");

// Check the popup itself. A combobox can keep focus on its trigger, and a
// closing popup stays mounted until its exit animation has finished.
export const OPEN_OVERLAY_SELECTOR = [
  OPEN_DIALOG_SELECTOR,
  '[data-slot="popover-content"][data-open]',
  '[data-slot="menu-content"][data-open]',
  '[data-slot="select-content"][data-open]',
  '[role="menu"][data-open]',
  '[role="listbox"][data-open]',
].join(", ");
