// The client is a single HTML shell plus one module graph. These checks catch the two failures
// that unit tests cannot: a `$('id')` with no matching element, and a tab with no panel.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { TABS } from './tabs.js';

const root = new URL('.', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const app = readFileSync(new URL('app.js', root), 'utf8');

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const used = [...app.matchAll(/\$\('([^']+)'\)/g)].map((match) => match[1]);

describe('client markup contract', () => {
  test('every id referenced by app.js exists in index.html', () => {
    const missing = [...new Set(used)].filter((id) => !ids.includes(id));
    expect(missing).toEqual([]);
  });

  test('index.html has no duplicate ids', () => {
    const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
    expect(duplicates).toEqual([]);
  });

  test('each tab has a tab button and a panel in the documented order', () => {
    const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
    expect(tabs).toEqual(TABS);

    for (const tab of TABS) {
      expect(html).toContain(`id="tab-${tab}"`);
      expect(html).toContain(`id="panel-${tab}"`);
      expect(html).toContain(`aria-controls="panel-${tab}"`);
      expect(html).toContain(`aria-labelledby="tab-${tab}"`);
    }
  });

  test('the player transport exposes every control the app wires', () => {
    for (const control of [
      'shuffle',
      'prev',
      'rewind',
      'play',
      'forward',
      'next',
      'repeat',
      'stop',
      'sleep',
      'mute',
      'volume',
      'seekbar',
    ]) {
      expect(ids).toContain(control);
    }
  });

  test('the shell loads the module entry point once', () => {
    expect(html.match(/<script type="module" src="\/app\.js"><\/script>/g)).toHaveLength(1);
  });
});
