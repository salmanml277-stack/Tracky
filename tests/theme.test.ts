import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { resolveThemeMode } from '../src/theme';

describe('theme preference resolution', () => {
  it('follows the system appearance when set to system', () => {
    assert.equal(resolveThemeMode('system', 'light'), 'light');
    assert.equal(resolveThemeMode('system', 'dark'), 'dark');
  });

  it('keeps an explicit appearance preference regardless of system mode', () => {
    assert.equal(resolveThemeMode('light', 'dark'), 'light');
    assert.equal(resolveThemeMode('dark', 'light'), 'dark');
  });
});
