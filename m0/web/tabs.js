// Tab group rules. The player is the default; every section is addressable by hash so a
// reload (or a pasted link) lands on the same group. Pure functions, shared with `bun test`.

// One job per screen. The order is the reading order: listen, choose music, invite,
// check the network and clock, set up the device, then local/private data.
export const TABS = [
  'player',
  'library',
  'room',
  'network',
  'devices',
  'social',
  'settings',
];

// Old links keep working: Sound became Network › Sync.
const ALIASES = { sound: 'network/sync' };
const resolve = (value) => {
  const raw = String(value ?? '').trim().replace(/^#/, '');
  return ALIASES[raw.toLowerCase()] || raw;
};

/** '#Room', 'room', 'ROOM' → 'room'; anything unknown → 'player'. */
export function normaliseTab(value) {
  const raw = resolve(value).split('/')[0].toLowerCase();
  return TABS.includes(raw) ? raw : 'player';
}

export function tabIndex(tab) {
  const index = TABS.indexOf(normaliseTab(tab));
  return index < 0 ? 0 : index;
}

/** Arrow-key movement, wrapping at both ends. */
export function stepTab(tab, delta) {
  const index = tabIndex(tab);
  const next = (index + Number(delta || 0) + TABS.length) % TABS.length;
  return TABS[next];
}

/** '#devices/tone' → 'tone'; no sub-tab → null. */
export function subOf(value) {
  return resolve(value).split('/')[1]?.toLowerCase() || null;
}
