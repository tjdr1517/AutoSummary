export function positionPicker(trigger:HTMLElement, panel:HTMLElement) {
  const rect=trigger.getBoundingClientRect()
  const width=panel.offsetWidth, height=panel.offsetHeight
  const below=rect.bottom+height+8<=innerHeight
  const above=rect.top>=height+8
  // When neither side fits, keep the opposite endpoint visible in the event editor.
  const alignRight=!below && !above && trigger.closest('.event-range > div:first-child')
  const left=alignRight ? rect.right-width : rect.left
  const top=below ? rect.bottom+6 : above ? rect.top-height-6 : (innerHeight-height)/2
  panel.style.left=Math.max(8,Math.min(left,innerWidth-width-8))+'px'
  panel.style.top=Math.max(8,Math.min(top,innerHeight-height-8))+'px'
}
