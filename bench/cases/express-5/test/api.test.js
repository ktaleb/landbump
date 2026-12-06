const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../app');

test('lists users', async () => {
  const res = await request(createApp()).get('/users');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.map((u) => u.name), ['Ada', 'Grace']);
});

test('gets one user', async () => {
  const res = await request(createApp()).get('/users/2');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { id: '2', name: 'Grace' });
});

test('404 for an unknown user', async () => {
  const res = await request(createApp()).get('/users/9');
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { error: 'not found' });
});

test('creates a user', async () => {
  const res = await request(createApp()).post('/users').send({ name: 'Linus' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: '3', name: 'Linus' });
});

test('rejects a user without a name', async () => {
  const res = await request(createApp()).post('/users').send({});
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: 'name is required' });
});

test('deletes a user', async () => {
  const app = createApp();
  const del = await request(app).delete('/users/1');
  assert.equal(del.status, 204);
  const after = await request(app).get('/users/1');
  assert.equal(after.status, 404);
});

test('serves nested file paths', async () => {
  const res = await request(createApp()).get('/files/reports/2026/q1.pdf');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { path: 'reports/2026/q1.pdf' });
});
