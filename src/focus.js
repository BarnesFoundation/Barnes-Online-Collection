const FOCUS_ATTRIBUTE = "is-focused";

let activeElement;
let isUsingKeyboard = false;

const unmark = () => {
  if (activeElement) activeElement.removeAttribute(FOCUS_ATTRIBUTE);
  activeElement = null;
};

const mark = (element) => {
  unmark();
  if (element && element !== document.body) {
    activeElement = element;
    activeElement.setAttribute(FOCUS_ATTRIBUTE, true);
  }
};

// Show the outline on whatever the keyboard moves to: with Tab, the arrow keys, or when opening or
// closing a panel moves the focus.
document.addEventListener("keydown", (e) => {
  isUsingKeyboard = true;

  // After the current event loop, in case the focus stays where it was.
  if (e.key === "Tab") setTimeout(() => mark(document.activeElement), 0);
  if (e.key === "Escape") unmark();
});

document.addEventListener("focusin", (e) => {
  if (isUsingKeyboard) mark(e.target);
});

// Using the mouse or touch acts as an unfocus.
document.addEventListener("mousedown", () => {
  isUsingKeyboard = false;
  unmark();
});
