const assert = require('assert');

const { resolvePodcastMode, resolveSpeakers } = require('../lib/dialogue');
const { speakerVisualStyle, resolveDeskFile } = require('../lib/avatar');
const { tokenizeForKaraoke } = require('../lib/subtitles');

function test(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    console.error(`not ok - ${name}`);
    throw err;
  }
}

test('explicit solo mode is preserved for a single speaker', () => {
  assert.strictEqual(resolvePodcastMode({ podcast: { mode: 'solo' } }, ['A']), 'solo');
});

test('two speakers default to duo mode', () => {
  assert.strictEqual(resolvePodcastMode({ podcast: {} }, ['A', 'B']), 'duo');
});

test('solo portrait speaker gets a larger lower-third position', () => {
  const speakers = resolveSpeakers({
    projectDir: process.cwd(),
    resolution: [1080, 1920],
    voice: 'en-US-GuyNeural',
    rate: '0%',
    pitch: '0Hz',
    podcast: { mode: 'solo', speakers: {}, avatar: {} },
  }, ['A']);
  assert.deepStrictEqual(speakers[0].layout.pos, [0.68, 1]);
  assert.strictEqual(speakers[0].layout.height, 0.38);
});

test('active speaker style has a stronger visual hierarchy than listener style', () => {
  const active = speakerVisualStyle(true);
  const listener = speakerVisualStyle(false);
  assert(active.opacity > listener.opacity);
  assert(active.scale > listener.scale);
  assert(active.glow > listener.glow);
});

test('custom desk paths resolve from the project directory', () => {
  assert.strictEqual(
    resolveDeskFile({ projectDir: 'C:/project' }, 'art/desk.png'),
    'C:/project/art/desk.png'
  );
});

test('karaoke punctuation stays attached to the preceding word', () => {
  const tokens = tokenizeForKaraoke('Welcome to the solo blog.');
  assert.deepStrictEqual(tokens.map(t => t.t), ['Welcome', 'to', 'the', 'solo', 'blog.']);
});
