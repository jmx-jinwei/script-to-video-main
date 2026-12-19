'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { wrapSubtitleText } = require('../lib/subtitles');

test('English subtitle wrapping keeps words intact', () => {
  const wrapped = wrapSubtitleText(
    'The holiday season is often called Golden Week.',
    420,
    56
  );

  assert.equal(wrapped.includes('Golde\nn'), false);
  assert.equal(wrapped.includes('holida\ny'), false);
});
