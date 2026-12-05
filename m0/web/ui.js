// Sub-tabs inside a panel and the ⌘K command palette. DOM-only, no state of its own beyond
// which sub-tab each panel last showed.

const current = {};

/** Shows one sub-panel of `tab`; returns the name actually shown. */
export function showSub(tab, sub) {
  const bar = document.querySelector(`[data-subtabs="${tab}"]`);
  if (!bar) return null;
  const buttons = [...bar.querySelectorAll('[data-sub]')];
  const pick = buttons.find((b) => b.dataset.sub === sub) || buttons[0];
  for (const b of buttons) {
    const on = b === pick;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    document.getElementById(`sub-${tab}-${b.dataset.sub}`).hidden = !on;
  }
  return (current[tab] = pick.dataset.sub);
}

export const subFor = (tab) => current[tab] || null;

/** Wires every sub-tab bar: click, ←/→, Home/End (APG automatic activation). */
export function initSubtabs(onChange) {
  for (const bar of document.querySelectorAll('[data-subtabs]')) {
    const tab = bar.dataset.subtabs;
    const subs = [...bar.querySelectorAll('[data-sub]')].map((b) => b.dataset.sub);
    const go = (sub, focus) => {
      showSub(tab, sub);
      if (focus) bar.querySelector(`[data-sub="${sub}"]`).focus();
      onChange(tab);
    };
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sub]');
      if (b) go(b.dataset.sub);
    });
    bar.addEventListener('keydown', (e) => {
      const i = subs.indexOf(current[tab]);
      const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: subs.length - 1 }[e.key];
      if (next === undefined) return;
      e.preventDefault();
      go(subs[(next + subs.length) % subs.length], true);
    });
    showSub(tab, subs[0]);
  }
}

/** A filterable list of commands in a <dialog>; `commands` is [{ label, run }]. */
export function initPalette(dialog, input, list, commands) {
  const render = () => {
    const q = input.value.trim().toLowerCase();
    list.textContent = '';
    for (const c of commands().filter((c) => c.label.toLowerCase().includes(q)).slice(0, 12)) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.className = 'row-action';
      b.textContent = c.label;
      b.addEventListener('click', () => { dialog.close(); c.run(); });
      li.append(b);
      list.append(li);
    }
  };
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') list.querySelector('button')?.click();
  });
  return () => {
    input.value = '';
    render();
    dialog.showModal?.();
    input.focus();
  };
}
