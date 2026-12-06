const express = require('express');

function createApp() {
  const app = express();
  app.use(express.json());

  const users = new Map([
    ['1', { id: '1', name: 'Ada' }],
    ['2', { id: '2', name: 'Grace' }],
  ]);

  // One route for the list and for one user.
  app.get('/users/:id?', (req, res) => {
    const id = req.param('id');
    if (!id) return res.json([...users.values()]);
    const user = users.get(id);
    if (!user) return res.send(404, { error: 'not found' });
    res.json(user);
  });

  app.post('/users', (req, res) => {
    if (!req.body || !req.body.name) return res.json({ error: 'name is required' }, 400);
    const user = { id: String(users.size + 1), name: req.body.name };
    users.set(user.id, user);
    res.json(user, 201);
  });

  app.del('/users/:id', (req, res) => {
    users.delete(req.params.id);
    res.send(204);
  });

  // Static-ish file listing: /files/reports/2026/q1.pdf
  app.get('/files/*', (req, res) => {
    res.json({ path: req.params[0] });
  });

  return app;
}

module.exports = { createApp };
