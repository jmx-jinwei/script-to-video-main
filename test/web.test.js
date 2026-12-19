'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const sharp = require('sharp');

test('local web editor works offline in an isolated workspace', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's2v-web-'));
  const previous = { ...process.env };
  process.env.S2V_WORKSPACE = root;
  process.env.S2V_NO_BROWSER = '1';
  delete process.env.S2V_LOCAL_ONLY;
  delete process.env.S2V_ALLOWED_ORIGIN;
  t.after(() => {
    for (const key of ['S2V_WORKSPACE', 'S2V_NO_BROWSER', 'S2V_LOCAL_ONLY', 'S2V_ALLOWED_ORIGIN']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  // No local credentials, network service, Office installation or TTS model needed.
  const deps = require('../lib/deps');
  t.mock.method(deps, 'init', () => ({}));
  t.mock.method(deps, 'checkDeps', () => ({ ok: false, paths: {}, missing: ['edge-tts'] }));
  const { startWeb } = require('../lib/web');
  const { createJob, updateJob } = require('../lib/web-jobs');
  const server = await startWeb({ port: 0 });
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (url, opts) => fetch(base + url, opts);
  const json = (url, data, method = 'POST') => request(url, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify(data),
  });

  try {
    await t.test('serves the UI locally, rejects other web origins, and reports its own workspace', async () => {
      assert.equal(server.address().address, '127.0.0.1');
      assert.match(await (await request('/')).text(), /讲解视频生成器/);
      assert.equal((await request('/api/health')).status, 200);
      const health = await (await request('/api/health')).json();
      assert.equal(health.workspace, root);
      assert.equal((await request('/api/settings', { headers: { Origin: 'https://example.org' } })).status, 403);
    });

    await t.test('saved provider secrets never appear in responses or job metadata', async () => {
      const marker = 'unit-test-marker';
      const fields = { label: 'Test', model: 'test', baseUrl: 'https://example.org/v1' };
      const response = await json('/api/settings/providers', { ...fields, apiKey: marker });
      assert.equal(response.status, 200);
      const result = await response.json();
      assert.equal(result.provider.envConfigured, true);
      assert.equal(JSON.stringify(result).includes(marker), false);
      const patch = { ...fields, id: result.provider.id, apiKey: '' };
      const updated = await json('/api/settings/providers', patch);
      assert.equal((await updated.json()).provider.envConfigured, true);
      assert.equal((await json('/api/settings/providers', { ...patch, baseUrl: 'https://example.net' })).status, 400);
      for (const route of ['/api/settings', '/api/options']) {
        assert.equal((await (await request(route)).text()).includes(marker), false);
      }
      const job = createJob({ mode: 'auto', autoApiKey: marker });
      assert.equal(fs.readFileSync(path.join(job.dir, 'job.json'), 'utf8').includes(marker), false);
    });

    await t.test('preserves reordered slides, persists scripts, and rejects incomplete renders', async () => {
      const form = new FormData();
      form.set('inputType', 'images');
      form.set('projectName', '测试项目');
      for (const [name, background] of [['z.png', '#ff0000'], ['a.png', '#0000ff']]) {
        const png = await sharp({ create: { width: 8, height: 8, channels: 3, background } }).png().toBuffer();
        form.append('images', new Blob([png], { type: 'image/png' }), name);
      }
      const response = await request('/api/projects', { method: 'POST', body: form });
      assert.equal(response.status, 202);
      const { id } = await response.json();
      const route = `/api/projects/${id}`;
      let project;
      for (let i = 0; i < 200; i++) {
        project = await (await request(route)).json();
        if (project.status !== 'preparing') break;
        await wait(50);
      }
      assert.equal(project.status, 'uploaded', project.error);
      assert.equal(project.slideCount, 2);
      assert.equal(project.projectName, '测试项目');
      const first = await (await request(project.slides[0].url)).arrayBuffer();
      const pixels = await sharp(Buffer.from(first)).raw().toBuffer();
      assert.deepEqual([...pixels.subarray(0, 3)], [255, 0, 0]);
      const thumbnail = await request(project.slides[0].thumbUrl);
      assert.equal(thumbnail.headers.get('content-type'), 'image/jpeg');
      const saved = await json(route + '/scripts', { scripts: ['第一页', ''] }, 'PUT');
      assert.equal((await saved.json()).filledCount, 1);
      assert.deepEqual((await (await request(route)).json()).scripts, ['第一页', '']);
      assert.equal((await json(route + '/render', {})).status, 400);
    });

    await t.test('parallel audio and cue requests share a single synthesis', async () => {
      const synth = t.mock.method(require('../lib/tts-kokoro'), 'synthesizePreviewMp3', async (_, filename) => {
        await wait(60);
        fs.writeFileSync(filename, 'audio');
        return 1.5;
      });
      const job = createJob({ status: 'uploaded' });
      const body = { text: 'Test.', voice: 'af_heart', voiceProvider: 'kokoro' };
      const [audio, cues] = await Promise.all(['audio', 'cues'].map(part =>
        json(`/api/projects/${job.id}/preview-${part}`, body)
      ));
      assert.equal(await audio.text(), 'audio');
      assert.equal((await cues.json()).cues[0].text, 'Test.');
      assert.equal(synth.mock.callCount(), 1);
    });

    await t.test('video playback honors range requests and download keeps the complete file', async () => {
      const job = createJob({});
      const videoPath = path.join(job.dir, 'video.mp4');
      fs.writeFileSync(videoPath, '0123456789');
      updateJob(job.id, { status: 'done', videoPath });
      const route = `/api/jobs/${job.id}`;
      const video = range => request(route + '/video', { headers: { Range: range } });
      const part = await video('bytes=3-5');
      assert.equal(part.status, 206);
      assert.equal(part.headers.get('content-range'), 'bytes 3-5/10');
      assert.equal(await part.text(), '345');
      assert.equal(await (await video('bytes=-2')).text(), '89');
      assert.equal((await video('bytes=10-')).status, 416);
      assert.equal(await (await request(route + '/download')).text(), '0123456789');
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
