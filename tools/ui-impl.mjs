/**
 * Small UI builders the page borrows from app.js.
 *
 * `segs(items, current, onPick)` is the console's segmented control: `div.segs` holding
 * `button.opt[data-seg]`, the current one marked `.on` and `aria-pressed`. It is used for
 * the agent filter and the metric pickers, and a no-op for it appended the string
 * "undefined" into those headings.
 */

export function segs(items, current, onPick) {
  const box = el('div', 'segs')
  const list = Array.isArray(items) ? items : []
  box.dataset.kind = list.map(item => item[0]).join('|')
  for (const entry of list) {
    const id = entry[0]
    const name = entry[1]
    const button = el('button', 'opt' + (id === current ? ' on' : ''), name)
    button.type = 'button'
    button.dataset.seg = id
    button.setAttribute('aria-pressed', String(id === current))
    button.onclick = () => {
      for (const other of box.querySelectorAll('.opt')) {
        other.classList.toggle('on', other === button)
        other.setAttribute('aria-pressed', String(other === button))
      }
      if (typeof onPick === 'function') onPick(id)
    }
    box.append(button)
  }
  return box
}