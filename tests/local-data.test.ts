import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimLocalData } from '../app/local-data.ts';

test('a sign-in clears what another member left, but keeps the same member’s draft', () => {
  // Methods sit on the prototype, so Object.keys() lists only stored entries, as with a real Storage.
  class Store {
    [key: string]: unknown;
    getItem(key: string) {
      return Object.hasOwn(this, key) ? this[key] : null;
    }
    setItem(key: string, value: string) {
      this[key] = value;
    }
    removeItem(key: string) {
      delete this[key];
    }
  }
  const localStorage = new Store();
  const sessionStorage = new Store();
  Object.assign(globalThis, { window: { localStorage, sessionStorage }, localStorage });
  const leave = () => {
    localStorage.setItem('micom:draft:inquiry', 'secret');
    localStorage.setItem('micom:author-name', '별명');
    localStorage.setItem('micom:theme', 'dark');
    sessionStorage.setItem('micom:list:/inquiry', '[]');
  };
  leave();
  claimLocalData('a'); // no known owner: treated as someone else's
  assert.deepEqual(Object.keys(localStorage).sort(), ['micom:owner', 'micom:theme']);
  assert.deepEqual(Object.keys(sessionStorage), []);
  leave();
  claimLocalData('a');
  assert.equal(localStorage.getItem('micom:draft:inquiry'), 'secret');
  claimLocalData('b');
  assert.deepEqual(Object.keys(localStorage).sort(), ['micom:owner', 'micom:theme']);
});
