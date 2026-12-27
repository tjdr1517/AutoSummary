// Closed native popovers and inactive tabs keep their dialogs in the DOM.
export function visibleDialog(): Element | undefined {
  return [...document.querySelectorAll('[role="dialog"]')].reverse()
    .find(element => element.checkVisibility({ visibilityProperty: true }))
}
