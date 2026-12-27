import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newer } from './updates.js';

test('newer compares release versions part by part', () => {
    assert.equal(newer('1.1.0', '1.0.9'), true);
    assert.equal(newer('v2.0.0', '1.9.9'), true);
    assert.equal(newer('1.0.10', '1.0.9'), true);
    assert.equal(newer('1.0.0', '1.0.0'), false);
    assert.equal(newer('1.0.0', '1.2.0'), false);
    assert.equal(newer('nightly', '1.0.0'), false);
});
